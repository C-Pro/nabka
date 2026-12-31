package game

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// TelegramConfig configures the Telegram Bot API polling integration.
type TelegramConfig struct {
	BotToken        string // TELEGRAM_BOT_TOKEN; empty disables polling
	ChatID          string // TELEGRAM_CHAT_ID: numeric ID (e.g. -1001234567890) or @username (e.g. @vldchat)
	RollBotUsername string // TELEGRAM_ROLL_BOT_USERNAME; empty accepts roll results from any sender (for test chats)
	EnableTestRoll  bool   // TELEGRAM_ENABLE_TEST_ROLL=1 enables /testroll [miss|ban]
	APIBaseURL      string // TELEGRAM_API_BASE; default "https://api.telegram.org"
	PollTimeoutSec  int    // default 25
}

var (
	rollCmdRegex            = regexp.MustCompile(`(?i)^/[rрp][оo0][1lл]{2}(?:@[a-z0-9_]+)?(?:\s|$)`)
	testRollRegex           = regexp.MustCompile(`(?i)^/testroll(?:@[a-z0-9_]+)?(?:\s+(miss|ban))?\s*$`)
	vldcMissRegex           = regexp.MustCompile(`(?s)^(.+?):\s*.*🔫\s*MISS!\s*Barrel:\s*([^,\n]+),\s*(\d+)h`)
	vldcBanRegex            = regexp.MustCompile(`(?s)^💥\s*boom!\s+(.+?)\s+😵\s*\[(\d+)h\s+mute\]`)
	vldcFalseStartMuteRegex = regexp.MustCompile(`(?s)^😾\s*Дотыкался,\s+(.+?)\.\s*Пять минут в переноске`)
	arenaPendingRollTTL     = 20 * time.Second
)

type tgUser struct {
	ID        int64  `json:"id"`
	IsBot     bool   `json:"is_bot"`
	FirstName string `json:"first_name"`
	LastName  string `json:"last_name"`
	Username  string `json:"username"`
}

type tgChat struct {
	ID       int64  `json:"id"`
	Type     string `json:"type"`
	Title    string `json:"title"`
	Username string `json:"username"`
}

type tgDice struct {
	Emoji string `json:"emoji"`
	Value int    `json:"value"`
}

type tgMessage struct {
	MessageID int64   `json:"message_id"`
	From      *tgUser `json:"from"`
	Chat      *tgChat `json:"chat"`
	Date      int64   `json:"date"`
	Text      string  `json:"text,omitempty"`
	Dice      *tgDice `json:"dice,omitempty"`
}

type tgUpdate struct {
	UpdateID int64      `json:"update_id"`
	Message  *tgMessage `json:"message,omitempty"`
}

type tgGetUpdatesResponse struct {
	OK          bool       `json:"ok"`
	Result      []tgUpdate `json:"result"`
	ErrorCode   int        `json:"error_code,omitempty"`
	Description string     `json:"description,omitempty"`
}

type pendingRollEntry struct {
	userID    string
	username  string
	fullName  string
	expiresAt time.Time
}

// TelegramBot long-polls the Telegram Bot API and parses group chat + vldc-bot roll results.
type TelegramBot struct {
	cfg     TelegramConfig
	onChat  func(TelegramChatEvent)
	onRoll  func(TelegramRollOutcome)
	apiBase string
	httpCli *http.Client

	mu      sync.Mutex
	pending map[string][]pendingRollEntry
}

// NewTelegramBot creates a bot client with the given config and callbacks.
func NewTelegramBot(cfg TelegramConfig, onChat func(TelegramChatEvent), onRoll func(TelegramRollOutcome)) *TelegramBot {
	apiBase := strings.TrimRight(strings.TrimSpace(cfg.APIBaseURL), "/")
	if apiBase == "" {
		apiBase = "https://api.telegram.org"
	}
	if cfg.PollTimeoutSec <= 0 {
		cfg.PollTimeoutSec = 25
	}
	return &TelegramBot{
		cfg:     cfg,
		onChat:  onChat,
		onRoll:  onRoll,
		apiBase: apiBase,
		httpCli: &http.Client{Timeout: time.Duration(cfg.PollTimeoutSec+15) * time.Second},
		pending: make(map[string][]pendingRollEntry),
	}
}

func tgFullName(u *tgUser) string {
	if u == nil {
		return ""
	}
	return strings.TrimSpace(strings.TrimSpace(u.FirstName) + " " + strings.TrimSpace(u.LastName))
}

func tgUserIDString(u *tgUser) string {
	if u == nil {
		return ""
	}
	return strconv.FormatInt(u.ID, 10)
}

func matchesAllowedChat(chat *tgChat, chatID string) bool {
	if chat == nil {
		return false
	}
	target := strings.TrimSpace(chatID)
	if target == "" {
		return false
	}
	if id, err := strconv.ParseInt(target, 10, 64); err == nil {
		return chat.ID == id
	}
	return strings.EqualFold(
		strings.TrimPrefix(strings.TrimSpace(chat.Username), "@"),
		strings.TrimPrefix(target, "@"),
	)
}

func normalizeBotUsername(name string) string {
	return strings.ToLower(strings.TrimPrefix(strings.TrimSpace(name), "@"))
}

func (b *TelegramBot) senderMatchesRollBot(u *tgUser) bool {
	if u == nil {
		return false
	}
	want := normalizeBotUsername(b.cfg.RollBotUsername)
	if want == "" {
		return true
	}
	return normalizeBotUsername(u.Username) == want
}

func (b *TelegramBot) prunePendingLocked(now time.Time) {
	for name, entries := range b.pending {
		kept := entries[:0]
		for _, e := range entries {
			if now.Before(e.expiresAt) {
				kept = append(kept, e)
			}
		}
		if len(kept) == 0 {
			delete(b.pending, name)
		} else {
			b.pending[name] = kept
		}
	}
}

func (b *TelegramBot) addPending(entry pendingRollEntry, now time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.prunePendingLocked(now)
	bs := b.pending[entry.fullName]
	bs = append(bs, entry)
	b.pending[entry.fullName] = bs
}

func (b *TelegramBot) popPending(fullName string, now time.Time) (pendingRollEntry, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.prunePendingLocked(now)
	entries := b.pending[fullName]
	if len(entries) == 0 {
		delete(b.pending, fullName)
		return pendingRollEntry{}, false
	}
	entry := entries[0]
	if len(entries) == 1 {
		delete(b.pending, fullName)
	} else {
		b.pending[fullName] = entries[1:]
	}
	return entry, true
}

func resolveRollActor(fullName string, entry pendingRollEntry, ok bool) TelegramRollOutcome {
	if ok {
		return TelegramRollOutcome{
			UserID:   entry.userID,
			Username: entry.username,
			FullName: entry.fullName,
		}
	}
	// Bot started mid-roll or missed the /roll message: synthesize a stable deterministic ID.
	return TelegramRollOutcome{
		UserID:   "name_" + fnv1aHex(fullName),
		Username: "",
		FullName: fullName,
	}
}

// parseMessage converts one Telegram message into arena chat and roll outcome events.
// It returns chat events and roll outcomes without invoking callbacks.
func (b *TelegramBot) parseMessage(msg *tgMessage, now time.Time) ([]TelegramChatEvent, []TelegramRollOutcome) {
	if msg == nil || msg.Chat == nil || msg.From == nil {
		return nil, nil
	}
	if !matchesAllowedChat(msg.Chat, b.cfg.ChatID) {
		return nil, nil
	}

	text := strings.TrimSpace(msg.Text)

	// 1. /testroll [miss|ban] in explicitly enabled test chats.
	if b.cfg.EnableTestRoll && text != "" {
		if m := testRollRegex.FindStringSubmatch(text); m != nil {
			arg := strings.ToLower(strings.TrimSpace(m[1]))
			if m[1] == "" {
				// Deterministic pseudo-random 1-in-6 ban roll.
				h := fnv1a32(fmt.Sprintf("%d:%d", msg.From.ID, msg.MessageID))
				arg = "miss"
				if h%6 == 0 {
					arg = "ban"
				}
			}
			outcome := TelegramRollOutcome{
				UserID:    tgUserIDString(msg.From),
				Username:  msg.From.Username,
				FullName:  tgFullName(msg.From),
				Outcome:   arg,
				ShoutText: arenaShoutText,
			}
			if arg == "ban" {
				outcome.MuteHours = 0
			}
			return nil, []TelegramRollOutcome{outcome}
		}
	}

	// 2. /roll command or Telegram dice: record pending roll and show roller in arena.
	if (text != "" && rollCmdRegex.MatchString(text)) || msg.Dice != nil {
		fullName := tgFullName(msg.From)
		if fullName != "" {
			b.addPending(pendingRollEntry{
				userID:    tgUserIDString(msg.From),
				username:  msg.From.Username,
				fullName:  fullName,
				expiresAt: now.Add(arenaPendingRollTTL),
			}, now)
		}
		if fullName == "" && msg.Dice == nil {
			return nil, nil
		}
		return []TelegramChatEvent{{
			UserID:   tgUserIDString(msg.From),
			Username: msg.From.Username,
			FullName: fullName,
			Text:     "/roll 🔫",
		}}, nil
	}

	// 3. vldc-bot roll result messages.
	if text != "" && b.senderMatchesRollBot(msg.From) {
		if m := vldcMissRegex.FindStringSubmatch(text); m != nil {
			fullName := strings.TrimSpace(m[1])
			barrel := strings.TrimSpace(m[2])
			hours, _ := strconv.Atoi(m[3])
			entry, ok := b.popPending(fullName, now)
			out := resolveRollActor(fullName, entry, ok)
			out.Outcome = "miss"
			out.Barrel = barrel
			out.MuteHours = hours
			return nil, []TelegramRollOutcome{out}
		}
		if m := vldcBanRegex.FindStringSubmatch(text); m != nil {
			fullName := strings.TrimSpace(m[1])
			hours, _ := strconv.Atoi(m[2])
			entry, ok := b.popPending(fullName, now)
			out := resolveRollActor(fullName, entry, ok)
			out.Outcome = "ban"
			out.MuteHours = hours
			out.ShoutText = arenaShoutText
			return nil, []TelegramRollOutcome{out}
		}
		if m := vldcFalseStartMuteRegex.FindStringSubmatch(text); m != nil {
			fullName := strings.TrimSpace(m[1])
			entry, ok := b.popPending(fullName, now)
			out := resolveRollActor(fullName, entry, ok)
			out.Outcome = "ban"
			out.MuteHours = 0
			out.ShoutText = arenaShoutText
			return nil, []TelegramRollOutcome{out}
		}
	}

	// 4. Bots' own messages are not shown as arena chat.
	if msg.From.IsBot {
		return nil, nil
	}

	// 5. Regular group chat message.
	if text == "" || strings.HasPrefix(text, "/") {
		return nil, nil
	}
	return []TelegramChatEvent{{
		UserID:   tgUserIDString(msg.From),
		Username: msg.From.Username,
		FullName: tgFullName(msg.From),
		Text:     text,
	}}, nil
}

func (b *TelegramBot) processUpdate(upd tgUpdate, now time.Time) {
	m := upd.Message
	if m == nil {
		return
	}
	chats, rolls := b.parseMessage(m, now)
	for _, chat := range chats {
		if b.onChat != nil {
			b.onChat(chat)
		}
	}
	for _, roll := range rolls {
		if b.onRoll != nil {
			b.onRoll(roll)
		}
	}
}

func (b *TelegramBot) sanitizedError(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	if tok := strings.TrimSpace(b.cfg.BotToken); tok != "" {
		msg = strings.ReplaceAll(msg, tok, "[redacted]")
	}
	return msg
}

func (b *TelegramBot) fetchUpdates(ctx context.Context, offset int64) ([]tgUpdate, error) {
	q := url.Values{}
	q.Set("timeout", strconv.Itoa(b.cfg.PollTimeoutSec))
	if offset > 0 {
		q.Set("offset", strconv.FormatInt(offset, 10))
	}
	q.Set("allowed_updates", `["message"]`)
	endpoint := fmt.Sprintf("%s/bot%s/getUpdates?%s", b.apiBase, b.cfg.BotToken, q.Encode())

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	resp, err := b.httpCli.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return nil, fmt.Errorf("telegram getUpdates http status %d", resp.StatusCode)
	}

	var parsed tgGetUpdatesResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&parsed); err != nil {
		return nil, fmt.Errorf("telegram getUpdates decode: %w", err)
	}
	if !parsed.OK {
		return nil, fmt.Errorf("telegram getUpdates not ok: code=%d description=%s", parsed.ErrorCode, parsed.Description)
	}
	return parsed.Result, nil
}

func pollBackoffStep(step int) time.Duration {
	switch step {
	case 0:
		return time.Second
	case 1:
		return 2 * time.Second
	case 2:
		return 5 * time.Second
	default:
		return 10 * time.Second
	}
}

// Run long-polls Telegram until ctx is cancelled, forwarding parsed events to callbacks.
// Never blocks the hub: callbacks are expected to be non-blocking submit functions.
func (b *TelegramBot) Run(ctx context.Context) {
	if strings.TrimSpace(b.cfg.BotToken) == "" || strings.TrimSpace(b.cfg.ChatID) == "" {
		return
	}
	var offset int64
	backoffStep := 0
	for {
		if ctx.Err() != nil {
			return
		}
		updates, err := b.fetchUpdates(ctx, offset)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			slog.Warn("Telegram poll failed", "error", b.sanitizedError(err), "retry_in", pollBackoffStep(backoffStep).String())
			delay := pollBackoffStep(backoffStep)
			if backoffStep < 3 {
				backoffStep++
			}
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
			continue
		}
		backoffStep = 0
		now := time.Now()
		for _, upd := range updates {
			if upd.UpdateID >= offset {
				offset = upd.UpdateID + 1
			}
			b.processUpdate(upd, now)
		}
	}
}
