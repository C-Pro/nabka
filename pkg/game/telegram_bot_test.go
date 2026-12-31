package game

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func makeTGMessage(userID int64, username, first, last string, chatID int64, chatUsername, text string) *tgMessage {
	return &tgMessage{
		MessageID: userID + 1000,
		From: &tgUser{
			ID:        userID,
			FirstName: first,
			LastName:  last,
			Username:  username,
		},
		Chat: &tgChat{
			ID:       chatID,
			Type:     "supergroup",
			Username: chatUsername,
		},
		Text: text,
	}
}

func TestTelegramBotParseRollCommandsAndVldcResults(t *testing.T) {
	bot := NewTelegramBot(TelegramConfig{ChatID: "-100123", RollBotUsername: "vldc-bot"}, nil, nil)
	now := time.Date(2026, 2, 3, 4, 5, 6, 0, time.UTC)

	alice := func(text string) *tgMessage {
		return makeTGMessage(100, "alice", "Alice", "Ivanov", -100123, "", text)
	}
	fromBot := func(text string) *tgMessage {
		m := makeTGMessage(999, "vldc-bot", "vldc", "bot", -100123, "", text)
		m.From.IsBot = true
		return m
	}

	// /roll command registers pending and emits chat bubble.
	for _, cmd := range []string{"/roll", "/р0л1", "/roll@nyan_bot"} {
		chats, rolls := bot.parseMessage(alice(cmd), now)
		if len(rolls) != 0 {
			t.Fatalf("command %q unexpectedly produced roll %+v", cmd, rolls)
		}
		if len(chats) != 1 || chats[0].Text != "/roll 🔫" {
			t.Fatalf("command %q did not emit /roll bubble: %+v", cmd, chats)
		}
	}

	// Exact vldc-bot MISS result correlates with pending Alice entry.
	chats, rolls := bot.parseMessage(fromBot("Alice Ivanov: 😕🔫 MISS! Barrel: 🔘⚪️⚪️⚪️⚪️⚪️, 32h"), now.Add(2*time.Second))
	if len(chats) != 0 || len(rolls) != 1 {
		t.Fatalf("expected single miss roll, got chats=%+v rolls=%+v", chats, rolls)
	}
	miss := rolls[0]
	if miss.Outcome != "miss" || miss.Barrel != "🔘⚪️⚪️⚪️⚪️⚪️" || miss.MuteHours != 32 || miss.UserID != "100" || miss.Username != "alice" || miss.FullName != "Alice Ivanov" {
		t.Fatalf("unexpected MISS outcome: %+v", miss)
	}

	// Exact vldc-bot ban result.
	bot.parseMessage(alice("/roll"), now)
	_, rolls = bot.parseMessage(fromBot("💥 boom! Alice Ivanov 😵 [16h mute]"), now)
	if len(rolls) != 1 || rolls[0].Outcome != "ban" || rolls[0].MuteHours != 16 || rolls[0].UserID != "100" {
		t.Fatalf("unexpected ban outcome: %+v", rolls)
	}

	// False-start mute message maps to ban with 0 hours.
	bot.parseMessage(alice("/roll"), now)
	_, rolls = bot.parseMessage(fromBot("😾 Дотыкался, Alice Ivanov. Пять минут в переноске, без почестей и гусарских дней."), now)
	if len(rolls) != 1 || rolls[0].Outcome != "ban" || rolls[0].MuteHours != 0 {
		t.Fatalf("unexpected false-start outcome: %+v", rolls)
	}

	// Telegram dice message also registers pending and emits /roll bubble.
	diceMsg := alice("")
	diceMsg.Dice = &tgDice{Emoji: "🎲", Value: 4}
	chats, rolls = bot.parseMessage(diceMsg, now)
	if len(chats) != 1 || chats[0].Text != "/roll 🔫" || len(rolls) != 0 {
		t.Fatalf("dice message handling unexpected: chats=%+v rolls=%+v", chats, rolls)
	}
	_, rolls = bot.parseMessage(fromBot("Alice Ivanov: 🎲🔫 MISS! Barrel: ⚪️⚪️⚪️⚪️⚪️⚪️, 1h"), now)
	if len(rolls) != 1 || rolls[0].Outcome != "miss" || rolls[0].UserID != "100" {
		t.Fatalf("dice pending correlation failed: %+v", rolls)
	}

	// Missing pending entry (bot started mid-roll) falls back to deterministic hash ID.
	_, rolls = bot.parseMessage(fromBot("💥 boom! Unknown User 😵 [16h mute]"), now)
	if len(rolls) != 1 {
		t.Fatalf("expected fallback roll, got %+v", rolls)
	}
	wantID := "name_" + fnv1aHex("Unknown User")
	if rolls[0].UserID != wantID || rolls[0].Outcome != "ban" {
		t.Fatalf("fallback roll = %+v, want UserID %q", rolls[0], wantID)
	}

	// Pending entries older than 20s expire and fall back to hash ID.
	bot.parseMessage(alice("/roll"), now)
	_, rolls = bot.parseMessage(fromBot("💥 boom! Alice Ivanov 😵 [16h mute]"), now.Add(25*time.Second))
	if len(rolls) != 1 || rolls[0].UserID != wantIDPrefix("Alice Ivanov") {
		t.Fatalf("expired pending should use hash fallback, got %+v", rolls)
	}
}

func wantIDPrefix(fullName string) string {
	return "name_" + fnv1aHex(fullName)
}

func TestTelegramBotRollBotUsernameFiltering(t *testing.T) {
	now := time.Now()
	cfg := TelegramConfig{ChatID: "-100123", RollBotUsername: "@Vldc-Bot"}
	bot := NewTelegramBot(cfg, nil, nil)

	user := makeTGMessage(100, "alice", "Alice", "Ivanov", -100123, "", "/roll")
	bot.parseMessage(user, now)

	// Spoofed sender without matching username is ignored.
	spoof := makeTGMessage(200, "someone", "Someone", "Else", -100123, "", "💥 boom! Alice Ivanov 😵 [16h mute]")
	_, rolls := bot.parseMessage(spoof, now)
	if len(rolls) != 0 {
		t.Fatalf("expected non-roll-bot sender to be rejected, got %+v", rolls)
	}

	// Matching sender (case-insensitive, with/without @) is accepted.
	good := makeTGMessage(300, "vldc-bot", "vldc", "bot", -100123, "", "💥 boom! Alice Ivanov 😵 [16h mute]")
	good.From.IsBot = true
	_, rolls = bot.parseMessage(good, now)
	if len(rolls) != 1 || rolls[0].Outcome != "ban" {
		t.Fatalf("expected matching roll bot accepted, got %+v", rolls)
	}

	// Empty RollBotUsername accepts roll results from any sender.
	anyBot := NewTelegramBot(TelegramConfig{ChatID: "-100123"}, nil, nil)
	anyBot.parseMessage(user, now)
	_, rolls = anyBot.parseMessage(spoof, now)
	if len(rolls) != 1 {
		t.Fatalf("expected any sender accepted when RollBotUsername empty, got %+v", rolls)
	}
}

func TestTelegramBotEnableTestRoll(t *testing.T) {
	bot := NewTelegramBot(TelegramConfig{ChatID: "-100123", EnableTestRoll: true}, nil, nil)
	now := time.Now()
	msg := func(text string) *tgMessage {
		return makeTGMessage(77, "tester", "Test", "User", -100123, "", text)
	}

	_, rolls := bot.parseMessage(msg("/testroll miss"), now)
	if len(rolls) != 1 || rolls[0].Outcome != "miss" || rolls[0].UserID != "77" {
		t.Fatalf("/testroll miss unexpected: %+v", rolls)
	}
	_, rolls = bot.parseMessage(msg("/testroll ban"), now)
	if len(rolls) != 1 || rolls[0].Outcome != "ban" || rolls[0].MuteHours != 0 {
		t.Fatalf("/testroll ban unexpected: %+v", rolls)
	}
	// Bare /testroll is deterministic for the same message ID.
	bare := msg("/testroll")
	_, r1 := bot.parseMessage(bare, now)
	_, r2 := bot.parseMessage(bare, now)
	if len(r1) != 1 || len(r2) != 1 || r1[0].Outcome != r2[0].Outcome {
		t.Fatalf("bare /testroll not deterministic: %+v vs %+v", r1, r2)
	}
	if r1[0].Outcome != "miss" && r1[0].Outcome != "ban" {
		t.Fatalf("bare /testroll outcome=%q", r1[0].Outcome)
	}

	// Disabled test roll is treated as an unknown slash command (ignored).
	disabled := NewTelegramBot(TelegramConfig{ChatID: "-100123"}, nil, nil)
	_, rolls = disabled.parseMessage(msg("/testroll ban"), now)
	if len(rolls) != 0 {
		t.Fatalf("expected /testroll ignored when disabled, got %+v", rolls)
	}
}

func TestTelegramBotChatFilteringAndSanitizedEvents(t *testing.T) {
	now := time.Now()

	// Numeric chat ID exact match.
	numBot := NewTelegramBot(TelegramConfig{ChatID: "-100123"}, nil, nil)
	chats, _ := numBot.parseMessage(makeTGMessage(1, "u", "Ivan", "Petrov", -100123, "", "Привет с Динамо!"), now)
	if len(chats) != 1 || chats[0].Text != "Привет с Динамо!" || chats[0].UserID != "1" || chats[0].FullName != "Ivan Petrov" {
		t.Fatalf("numeric chat chat event unexpected: %+v", chats)
	}
	chats, _ = numBot.parseMessage(makeTGMessage(1, "u", "Ivan", "Petrov", -999, "", "ignored"), now)
	if len(chats) != 0 {
		t.Fatalf("message from other chat should be ignored, got %+v", chats)
	}

	// @username chat ID match (case-insensitive).
	userBot := NewTelegramBot(TelegramConfig{ChatID: "@vldchat"}, nil, nil)
	chats, _ = userBot.parseMessage(makeTGMessage(1, "u", "Ivan", "Petrov", -555, "VLDCHAT", "hello"), now)
	if len(chats) != 1 {
		t.Fatalf("expected @username chat accepted, got %+v", chats)
	}
	chats, _ = userBot.parseMessage(makeTGMessage(1, "u", "Ivan", "Petrov", -555, "other", "hello"), now)
	if len(chats) != 0 {
		t.Fatalf("expected other username chat rejected, got %+v", chats)
	}

	// Bot messages, unknown slash commands, and empty text do not appear as arena chat.
	botMsg := makeTGMessage(2, "somebot", "Some", "Bot", -100123, "", "bot announcement")
	botMsg.From.IsBot = true
	if chats, _ := numBot.parseMessage(botMsg, now); len(chats) != 0 {
		t.Fatalf("bot message should not be arena chat: %+v", chats)
	}
	if chats, _ := numBot.parseMessage(makeTGMessage(1, "u", "Ivan", "Petrov", -100123, "", "/unknown"), now); len(chats) != 0 {
		t.Fatalf("unknown slash command should be ignored: %+v", chats)
	}
	if chats, _ := numBot.parseMessage(makeTGMessage(1, "u", "Ivan", "Petrov", -100123, "", "   "), now); len(chats) != 0 {
		t.Fatalf("empty text should be ignored: %+v", chats)
	}
}

func TestTelegramBotLongPollingOffsetChatFilterAndCleanExit(t *testing.T) {
	var mu sync.Mutex
	var seenOffsets []string
	callCount := 0

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/botTESTTOKEN/getUpdates") {
			t.Errorf("unexpected path %q", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		q := r.URL.Query()
		if q.Get("allowed_updates") != `["message"]` {
			t.Errorf("allowed_updates=%q", q.Get("allowed_updates"))
		}
		mu.Lock()
		callCount++
		call := callCount
		seenOffsets = append(seenOffsets, q.Get("offset"))
		mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		switch call {
		case 1:
			_ = json.NewEncoder(w).Encode(tgGetUpdatesResponse{
				OK: true,
				Result: []tgUpdate{{
					UpdateID: 10,
					Message:  makeTGMessage(55, "alice", "Alice", "Ivanov", -100123, "", "Привет"),
				}},
			})
		case 2:
			if q.Get("offset") != "11" {
				t.Errorf("expected offset=11 on second poll, got %q", q.Get("offset"))
			}
			_ = json.NewEncoder(w).Encode(tgGetUpdatesResponse{
				OK: true,
				Result: []tgUpdate{{
					UpdateID: 11,
					Message:  makeTGMessage(55, "alice", "Alice", "Ivanov", -100123, "", "/testroll ban"),
				}},
			})
		default:
			// Wait until the client cancels the request.
			<-r.Context().Done()
		}
	}))
	defer srv.Close()

	chatCh := make(chan TelegramChatEvent, 4)
	rollCh := make(chan TelegramRollOutcome, 4)
	cfg := TelegramConfig{
		BotToken:       "TESTTOKEN",
		ChatID:         "-100123",
		EnableTestRoll: true,
		APIBaseURL:     srv.URL,
		PollTimeoutSec: 1,
	}
	bot := NewTelegramBot(cfg, func(ev TelegramChatEvent) {
		chatCh <- ev
	}, func(ev TelegramRollOutcome) {
		rollCh <- ev
	})

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		bot.Run(ctx)
	}()

	select {
	case chat := <-chatCh:
		if chat.Text != "Привет" || chat.UserID != "55" {
			t.Fatalf("unexpected chat event: %+v", chat)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for chat event from long polling")
	}

	select {
	case roll := <-rollCh:
		if roll.Outcome != "ban" || roll.UserID != "55" {
			t.Fatalf("unexpected roll outcome: %+v", roll)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for roll event from long polling")
	}

	cancel()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("TelegramBot.Run did not exit on context cancel")
	}

	mu.Lock()
	defer mu.Unlock()
	if len(seenOffsets) < 2 {
		t.Fatalf("expected at least 2 polls, got offsets %v", seenOffsets)
	}
	if seenOffsets[0] != "" {
		t.Fatalf("first poll should omit offset, got %q", seenOffsets[0])
	}
	if seenOffsets[1] != "11" {
		t.Fatalf("second poll offset=%q want 11", seenOffsets[1])
	}
}

func TestTelegramBotLongPollingExitsWithoutConfigOrOnCancel(t *testing.T) {
	// Empty token/chat: Run returns immediately without network calls.
	bot := NewTelegramBot(TelegramConfig{}, nil, nil)
	done := make(chan struct{})
	go func() {
		defer close(done)
		bot.Run(context.Background())
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("Run with empty config should return immediately")
	}

	// Pre-cancelled context returns immediately even with config.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	bot2 := NewTelegramBot(TelegramConfig{BotToken: "tok", ChatID: "1", APIBaseURL: "http://127.0.0.1:1"}, nil, nil)
	done2 := make(chan struct{})
	go func() {
		defer close(done2)
		bot2.Run(ctx)
	}()
	select {
	case <-done2:
	case <-time.After(time.Second):
		t.Fatal("Run with cancelled context should return immediately")
	}
}
