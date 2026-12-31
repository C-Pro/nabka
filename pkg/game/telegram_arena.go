package game

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// Telegram arena simulation constants.
const (
	maxArenaSpectators     = 24
	arenaSpeechMaxRunes    = 120
	arenaShoutText         = "ХУЙ ВРАГАМ КУБАНИ"
	arenaDummyID           = "arena_dummy"
	arenaDummyName         = "Секундант"
	arenaStandoffSec       = 4.5
	arenaMissSec           = 6.0
	arenaBanHitFlashSec    = 2.0
	arenaBanReturnSec      = 4.5
	arenaRideEndWorldX     = -25.0
	arenaHorseSpeed        = 14.0
	arenaStateTickInterval = 0.1
	arenaMaxPendingRolls   = 8

	// Front-row bench geometry of dynamo_stadium.glb tier 1 (north [10,11], south [-11,-10]).
	arenaSeatLocalX         = 10.55
	arenaSeatBenchTopLocalY = 2.125
	arenaSitHipOffsetY      = 0.485
)

// Arena accent palette mirrors static/js/network.js hashUsernameColor.
var arenaAccentPalette = []string{
	"#38bdf8", "#fbbf24", "#34d399", "#f472b6", "#a78bfa", "#fb7185", "#2dd4bf",
}

// TelegramChatEvent is a sanitized inbound group chat message.
type TelegramChatEvent struct {
	UserID   string
	Username string
	FullName string
	Text     string
}

// TelegramRollOutcome is a parsed /roll result from vldc-bot or /testroll.
type TelegramRollOutcome struct {
	UserID    string
	Username  string
	FullName  string
	Outcome   string // "miss" or "ban"
	Barrel    string
	MuteHours int
	ShoutText string
}

type arenaMember struct {
	ID           string
	DisplayName  string
	Username     string
	AccentHex    string
	X            float64
	Y            float64
	Z            float64
	Yaw          float64
	Pose         string
	SlotIndex    int
	Mustache     bool
	OnHorse      bool
	Speech       string
	SpeechSeq    uint64
	IsDummy      bool
	LastActiveAt time.Time
	origSlot     int
}

type arenaDuel struct {
	id               uint64
	phase            string
	shooterID        string
	opponentID       string
	phaseElapsed     float64
	barrel           string
	muteHours        int
	shoutText        string
	pendingOutcome   string
	pendingShoutText string
	dummyUsed        bool
	opponentReturned bool
}

// TelegramArenaManager owns the authoritative stadium crowd and duel state.
// It is pure: no sockets, HTTP, or goroutines; time is injectable.
type TelegramArenaManager struct {
	stadium      stadiumTransform
	nowFunc      func() time.Time
	started      time.Time
	members      map[string]*arenaMember
	duel         *arenaDuel
	lastRoller   string
	nextDuelID   uint64
	pending      []TelegramRollOutcome
	stateTickAcc float64
}

// NewTelegramArenaManager creates an empty arena manager for the given stadium transform.
func (m *TelegramArenaManager) now() time.Time {
	return m.nowFunc()
}

func NewTelegramArenaManager(stadium stadiumTransform, now func() time.Time) *TelegramArenaManager {
	if now == nil {
		now = time.Now
	}
	return &TelegramArenaManager{
		stadium: stadium,
		nowFunc: now,
		started: now(),
		members: make(map[string]*arenaMember),
	}
}

// stadiumLocalToWorld maps stadium-local (lx, lz) to world (wx, wz) using the landmark transform.
func stadiumLocalToWorld(s stadiumTransform, lx, lz float64) (wx, wz float64) {
	cosR := math.Cos(s.rotY)
	sinR := math.Sin(s.rotY)
	wx = s.x + s.scale*(lx*cosR+lz*sinR)
	wz = s.z + s.scale*(-lx*sinR+lz*cosR)
	return wx, wz
}

// yawToward returns the yaw angle for a +Z-forward character to face from one point to another.
func yawToward(fromX, fromZ, toX, toZ float64) float64 {
	return math.Atan2(toX-fromX, toZ-fromZ)
}

// arenaSlotLocal returns the stadium-local seat position on tier 1 of the
// north (slots 0..11, +X) or south (slots 12..23, -X) stand bleachers.
// Slots fill outward from the center of the pitch length.
func arenaSlotLocal(slot int) (lx, lz float64) {
	side := slot / 12
	idx := slot % 12
	lx = arenaSeatLocalX
	if side == 1 {
		lx = -arenaSeatLocalX
	}
	spacing := 41.0 / 11.0
	offset := spacing/2.0 + float64(idx/2)*spacing
	if idx%2 == 1 {
		offset = -offset
	}
	return lx, offset
}

func arenaSlotPose(slot int) string {
	return ArenaPoseSit
}

func (m *TelegramArenaManager) slotWorldPose(slot int) (x, y, z, yaw float64) {
	lx, lz := arenaSlotLocal(slot)
	x, z = stadiumLocalToWorld(m.stadium, lx, lz)
	cx, cz := stadiumLocalToWorld(m.stadium, 0, lz)
	yaw = yawToward(x, z, cx, cz)
	y = m.stadium.y + m.stadium.scale*arenaSeatBenchTopLocalY - arenaSitHipOffsetY
	return x, y, z, yaw
}

// duelSpots returns shooter and opponent world poses on the center pitch.
func (m *TelegramArenaManager) duelSpots() (shooterX, shooterZ, opponentX, opponentZ, shooterYaw, opponentYaw float64) {
	shooterX, shooterZ = stadiumLocalToWorld(m.stadium, 0, 3.2)
	opponentX, opponentZ = stadiumLocalToWorld(m.stadium, 0, -3.2)
	shooterYaw = yawToward(shooterX, shooterZ, opponentX, opponentZ)
	opponentYaw = yawToward(opponentX, opponentZ, shooterX, shooterZ)
	return
}

func (m *TelegramArenaManager) rideDirection() (dx, dz, yaw float64) {
	dx = math.Sin(m.stadium.rotY)
	dz = math.Cos(m.stadium.rotY)
	yaw = math.Atan2(dx, dz)
	return
}

func fnv1a32(s string) uint32 {
	h := uint32(2166136261)
	for i := 0; i < len(s); i++ {
		h ^= uint32(s[i])
		h *= 16777619
	}
	return h
}

func fnv1aHex(s string) string {
	return fmt.Sprintf("%08x", fnv1a32(s))
}

func arenaAccentHex(name string) string {
	return arenaAccentPalette[int(fnv1a32(name))%len(arenaAccentPalette)]
}

func sanitizeArenaText(raw string, maxRunes int) string {
	if !utf8.ValidString(raw) {
		raw = strings.ToValidUTF8(raw, "")
	}
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		switch {
		case r == '\r' || r == '\n' || r == '\t':
			b.WriteRune(' ')
		case r < 32 || r == 127:
			// drop other control runes
		default:
			b.WriteRune(r)
		}
	}
	s := strings.TrimSpace(b.String())
	if maxRunes > 0 && utf8.RuneCountInString(s) > maxRunes {
		s = strings.TrimSpace(string([]rune(s)[:maxRunes]))
	}
	return s
}

func arenaMemberIDForEvent(userID, fullName string) string {
	uid := strings.TrimSpace(userID)
	if uid != "" {
		return "tg_" + uid
	}
	return "tg_name_" + fnv1aHex(fullName)
}

func resolveArenaDisplayName(fullName, username, userID string) string {
	name := sanitizeArenaText(fullName, arenaSpeechMaxRunes)
	if name == "" {
		name = sanitizeArenaText(username, arenaSpeechMaxRunes)
	}
	if name == "" {
		if uid := strings.TrimSpace(userID); uid != "" {
			name = "tg_" + uid
		} else {
			name = "tg_" + fnv1aHex(fullName)
		}
	}
	return name
}

func (m *TelegramArenaManager) usedSlots() map[int]bool {
	used := make(map[int]bool, len(m.members))
	for _, mem := range m.members {
		if mem.origSlot >= 0 && mem.origSlot < maxArenaSpectators {
			used[mem.origSlot] = true
		}
	}
	return used
}

func (m *TelegramArenaManager) assignSlot() int {
	used := m.usedSlots()
	for i := 0; i < maxArenaSpectators; i++ {
		if !used[i] {
			return i
		}
	}
	return -1
}

func (m *TelegramArenaManager) inActiveDuel(memberID string) bool {
	if m.duel == nil {
		return false
	}
	return memberID == m.duel.shooterID || memberID == m.duel.opponentID
}

func (m *TelegramArenaManager) ensureMember(userID, username, fullName string) *arenaMember {
	id := arenaMemberIDForEvent(userID, fullName)
	if mem, ok := m.members[id]; ok {
		if dn := resolveArenaDisplayName(fullName, username, userID); dn != mem.DisplayName {
			mem.DisplayName = dn
			mem.AccentHex = arenaAccentHex(dn)
		}
		if username != "" {
			mem.Username = username
		}
		mem.LastActiveAt = m.now()
		return mem
	}

	// Evict the oldest non-dueling spectator when full.
	if len(m.members) >= maxArenaSpectators {
		var oldest *arenaMember
		for _, cand := range m.members {
			if cand.IsDummy || m.inActiveDuel(cand.ID) {
				continue
			}
			if oldest == nil ||
				cand.LastActiveAt.Before(oldest.LastActiveAt) ||
				(cand.LastActiveAt.Equal(oldest.LastActiveAt) && cand.ID < oldest.ID) {
				oldest = cand
			}
		}
		if oldest != nil {
			delete(m.members, oldest.ID)
		}
	}

	slot := m.assignSlot()
	displayName := resolveArenaDisplayName(fullName, username, userID)
	now := m.now()
	mem := &arenaMember{
		ID:           id,
		DisplayName:  displayName,
		Username:     username,
		AccentHex:    arenaAccentHex(displayName),
		Pose:         arenaSlotPose(slot),
		SlotIndex:    slot,
		IsDummy:      false,
		LastActiveAt: now,
		origSlot:     slot,
	}
	if slot >= 0 {
		mem.X, mem.Y, mem.Z, mem.Yaw = m.slotWorldPose(slot)
	} else {
		// Should not happen unless all 24 slots are occupied by active duelists/dummies.
		mem.SlotIndex = len(m.members)
		mem.origSlot = mem.SlotIndex
		mem.X, mem.Y, mem.Z, mem.Yaw = m.slotWorldPose(mem.SlotIndex % maxArenaSpectators)
	}
	m.members[id] = mem
	return mem
}

func (m *TelegramArenaManager) ensureDummy() *arenaMember {
	if mem, ok := m.members[arenaDummyID]; ok {
		return mem
	}
	shooterX, shooterZ, opponentX, opponentZ, _, _ := m.duelSpots()
	_ = shooterX
	_ = shooterZ
	now := m.now()
	mem := &arenaMember{
		ID:           arenaDummyID,
		DisplayName:  arenaDummyName,
		AccentHex:    arenaAccentHex(arenaDummyName),
		Pose:         ArenaPoseDuel,
		SlotIndex:    -1,
		IsDummy:      true,
		LastActiveAt: now,
		origSlot:     -1,
		X:            opponentX,
		Y:            0,
		Z:            opponentZ,
	}
	m.members[arenaDummyID] = mem
	return mem
}

func (m *TelegramArenaManager) returnMemberToSlot(mem *arenaMember) {
	if mem == nil {
		return
	}
	if mem.IsDummy || mem.origSlot < 0 {
		delete(m.members, mem.ID)
		return
	}
	slot := mem.origSlot
	mem.X, mem.Y, mem.Z, mem.Yaw = m.slotWorldPose(slot)
	mem.Pose = arenaSlotPose(slot)
	mem.SlotIndex = slot
	mem.OnHorse = false
	mem.Mustache = false
	if mem.Speech != "" {
		mem.Speech = ""
		mem.SpeechSeq++
	}
}

// HandleChat registers or updates a chatter and emits a chat arena event.
func (m *TelegramArenaManager) HandleChat(ev TelegramChatEvent) []OutboundArenaEventMsg {
	text := sanitizeArenaText(ev.Text, arenaSpeechMaxRunes)
	if text == "" {
		return nil
	}
	mem := m.ensureMember(ev.UserID, strings.TrimPrefix(strings.TrimSpace(ev.Username), "@"), ev.FullName)
	mem.Speech = text
	mem.SpeechSeq++
	mem.LastActiveAt = m.now()
	return []OutboundArenaEventMsg{
		{
			Type:        TypeArenaEvent,
			Event:       ArenaEventChat,
			MemberID:    mem.ID,
			DisplayName: mem.DisplayName,
			Text:        text,
		},
	}
}

// HandleRollOutcome starts a duel immediately or queues it while another duel is active.
func (m *TelegramArenaManager) HandleRollOutcome(ev TelegramRollOutcome) []OutboundArenaEventMsg {
	if ev.Outcome != "ban" {
		ev.Outcome = "miss"
	}
	if m.duel != nil {
		if len(m.pending) >= arenaMaxPendingRolls {
			m.pending = append(m.pending[1:], ev)
		} else {
			m.pending = append(m.pending, ev)
		}
		return nil
	}
	return m.startDuel(ev)
}

func (m *TelegramArenaManager) startDuel(ev TelegramRollOutcome) []OutboundArenaEventMsg {
	shooter := m.ensureMember(ev.UserID, strings.TrimPrefix(strings.TrimSpace(ev.Username), "@"), ev.FullName)

	var opponent *arenaMember
	if m.lastRoller != "" && m.lastRoller != shooter.ID {
		if cand, ok := m.members[m.lastRoller]; ok && !cand.IsDummy {
			opponent = cand
		}
	}
	if opponent == nil {
		var latest *arenaMember
		for _, cand := range m.members {
			if cand.ID == shooter.ID || cand.IsDummy {
				continue
			}
			if latest == nil ||
				cand.LastActiveAt.After(latest.LastActiveAt) ||
				(cand.LastActiveAt.Equal(latest.LastActiveAt) && cand.ID < latest.ID) {
				latest = cand
			}
		}
		opponent = latest
	}
	if opponent == nil {
		opponent = m.ensureDummy()
	}

	m.lastRoller = shooter.ID
	shooterX, shooterZ, opponentX, opponentZ, shooterYaw, opponentYaw := m.duelSpots()

	shooter.X, shooter.Y, shooter.Z, shooter.Yaw = shooterX, 0, shooterZ, shooterYaw
	shooter.Pose = ArenaPoseDuel
	shooter.OnHorse = false
	shooter.Mustache = false
	shooter.Speech = ""
	shooter.SpeechSeq++

	opponent.X, opponent.Y, opponent.Z, opponent.Yaw = opponentX, 0, opponentZ, opponentYaw
	opponent.Pose = ArenaPoseDuel
	opponent.OnHorse = false
	opponent.Mustache = false
	opponent.Speech = ""
	opponent.SpeechSeq++

	m.nextDuelID++
	m.duel = &arenaDuel{
		id:             m.nextDuelID,
		phase:          ArenaDuelStandoff,
		shooterID:      shooter.ID,
		opponentID:     opponent.ID,
		phaseElapsed:   0,
		barrel:         ev.Barrel,
		muteHours:      ev.MuteHours,
		pendingOutcome: ev.Outcome,
		dummyUsed:      opponent.IsDummy,
	}
	m.stateTickAcc = 0

	return []OutboundArenaEventMsg{
		{
			Type:        TypeArenaEvent,
			Event:       ArenaEventDuelStart,
			MemberID:    shooter.ID,
			DisplayName: shooter.DisplayName,
			OpponentID:  opponent.ID,
			Barrel:      ev.Barrel,
			MuteHours:   ev.MuteHours,
		},
	}
}

func (m *TelegramArenaManager) finishDuel(events []OutboundArenaEventMsg) []OutboundArenaEventMsg {
	m.duel = nil
	m.stateTickAcc = 0
	if len(m.pending) > 0 {
		next := m.pending[0]
		m.pending = m.pending[1:]
		events = append(events, m.startDuel(next)...)
	}
	return events
}

// Step advances any active duel by dt seconds. Returns whether state should broadcast and any transition events.
func (m *TelegramArenaManager) Step(dt float64) (bool, []OutboundArenaEventMsg) {
	if !IsFinite(dt) || dt <= 0 {
		return false, nil
	}
	if m.duel == nil {
		if len(m.pending) > 0 {
			next := m.pending[0]
			m.pending = m.pending[1:]
			events := m.startDuel(next)
			return true, events
		}
		return false, nil
	}

	// Broadcast cadence: 10 Hz while any duel/ride is active.
	m.stateTickAcc += dt
	tickDirty := false
	if m.stateTickAcc >= arenaStateTickInterval {
		m.stateTickAcc -= arenaStateTickInterval
		tickDirty = true
	}

	stateChanged := false
	var events []OutboundArenaEventMsg
	duel := m.duel
	duel.phaseElapsed += dt
	shooter := m.members[duel.shooterID]
	opponent := m.members[duel.opponentID]

	switch duel.phase {
	case ArenaDuelStandoff:
		if duel.phaseElapsed >= arenaStandoffSec {
			duel.phaseElapsed = 0
			stateChanged = true
			if duel.pendingOutcome == "ban" {
				duel.phase = ArenaDuelBan
				duel.shoutText = arenaShoutText
				if shooter != nil {
					shooter.Mustache = true
					shooter.OnHorse = true
					shooter.Pose = ArenaPoseRide
					shooter.Speech = arenaShoutText
					shooter.SpeechSeq++
					dx, dz, yaw := m.rideDirection()
					_ = dx
					_ = dz
					shooter.Yaw = yaw
				}
				name := ""
				if shooter != nil {
					name = shooter.DisplayName
				}
				events = append(events,
					OutboundArenaEventMsg{
						Type:        TypeArenaEvent,
						Event:       ArenaEventDuelBan,
						MemberID:    duel.shooterID,
						DisplayName: name,
						OpponentID:  duel.opponentID,
						Barrel:      duel.barrel,
						MuteHours:   duel.muteHours,
					},
					OutboundArenaEventMsg{
						Type:        TypeArenaEvent,
						Event:       ArenaEventHorseExit,
						MemberID:    duel.shooterID,
						DisplayName: name,
						Text:        arenaShoutText,
						OpponentID:  duel.opponentID,
						MuteHours:   duel.muteHours,
					},
				)
			} else {
				duel.phase = ArenaDuelMiss
				if shooter != nil {
					speech := "Щёлк! Осечка…"
					if duel.barrel != "" {
						speech = speech + " " + duel.barrel
					}
					shooter.Speech = speech
					shooter.SpeechSeq++
				}
				name := ""
				if shooter != nil {
					name = shooter.DisplayName
				}
				events = append(events, OutboundArenaEventMsg{
					Type:        TypeArenaEvent,
					Event:       ArenaEventDuelMiss,
					MemberID:    duel.shooterID,
					DisplayName: name,
					Text:        "Щёлк! Осечка…",
					OpponentID:  duel.opponentID,
					Barrel:      duel.barrel,
					MuteHours:   duel.muteHours,
				})
			}
		}

	case ArenaDuelMiss:
		if duel.phaseElapsed >= arenaMissSec {
			if shooter != nil {
				m.returnMemberToSlot(shooter)
			}
			if opponent != nil {
				m.returnMemberToSlot(opponent)
			}
			return true, m.finishDuel(events)
		}

	case ArenaDuelBan:
		// Opponent returns to their seat after the gunshot choreography.
		if !duel.opponentReturned && duel.phaseElapsed >= arenaBanReturnSec {
			duel.opponentReturned = true
			stateChanged = true
			if opponent != nil {
				m.returnMemberToSlot(opponent)
			}
		}
		// After the gunshot flash pause, the rider gallops along local +Z.
		if duel.phaseElapsed > arenaBanHitFlashSec {
			if shooter == nil {
				return true, m.finishDuel(events)
			}
			dx, dz, yaw := m.rideDirection()
			shooter.X += dx * arenaHorseSpeed * dt
			shooter.Z += dz * arenaHorseSpeed * dt
			shooter.Yaw = yaw
			if shooter.X <= arenaRideEndWorldX {
				delete(m.members, shooter.ID)
				return true, m.finishDuel(events)
			}
		}
	}

	return tickDirty || stateChanged || len(events) > 0, events
}

// StateMsg builds a complete arena snapshot with non-nil Members sorted by slot (dummy last).
func (m *TelegramArenaManager) StateMsg(seq uint64) OutboundArenaStateMsg {
	members := make([]ArenaMemberState, 0, len(m.members))
	for _, mem := range m.members {
		members = append(members, ArenaMemberState{
			ID:          mem.ID,
			DisplayName: mem.DisplayName,
			Username:    mem.Username,
			AccentHex:   mem.AccentHex,
			X:           mem.X,
			Y:           mem.Y,
			Z:           mem.Z,
			Yaw:         mem.Yaw,
			Pose:        mem.Pose,
			SlotIndex:   mem.SlotIndex,
			Mustache:    mem.Mustache,
			OnHorse:     mem.OnHorse,
			Speech:      mem.Speech,
			SpeechSeq:   mem.SpeechSeq,
			IsDummy:     mem.IsDummy,
		})
	}
	sort.SliceStable(members, func(i, j int) bool {
		a, b := members[i], members[j]
		if a.IsDummy != b.IsDummy {
			return !a.IsDummy
		}
		if a.SlotIndex != b.SlotIndex {
			return a.SlotIndex < b.SlotIndex
		}
		return a.ID < b.ID
	})

	var duelCopy *ArenaDuelState
	if m.duel != nil {
		shout := ""
		if m.duel.phase == ArenaDuelBan {
			shout = m.duel.shoutText
		}
		duelCopy = &ArenaDuelState{
			DuelID:          m.duel.id,
			Phase:           m.duel.phase,
			ShooterID:       m.duel.shooterID,
			OpponentID:      m.duel.opponentID,
			PhaseElapsedSec: m.duel.phaseElapsed,
			Barrel:          m.duel.barrel,
			MuteHours:       m.duel.muteHours,
			ShoutText:       shout,
		}
	}

	sampleMS := float64(time.Duration(0))
	if !m.started.IsZero() {
		sampleMS = math.Max(0, float64(m.nowFunc().Sub(m.started))/float64(time.Millisecond))
	}
	return OutboundArenaStateMsg{
		Type:         TypeArenaState,
		Sequence:     seq,
		SampleTimeMS: sampleMS,
		Members:      members,
		Duel:         duelCopy,
	}
}

// Snapshot returns the current state without sequence assignment (for tests/inspection).
func (m *TelegramArenaManager) Snapshot() OutboundArenaStateMsg {
	return m.StateMsg(0)
}

// HasActivity reports whether any member or duel exists.
func (m *TelegramArenaManager) HasActivity() bool {
	return len(m.members) > 0 || m.duel != nil
}

// SetNowFunc replaces the manager clock (used by Hub.SetNowFunc for deterministic tests).
func (m *TelegramArenaManager) SetNowFunc(fn func() time.Time) {
	if fn == nil {
		fn = time.Now
	}
	m.nowFunc = fn
}
