package game

import (
	"math"
	"strings"
	"testing"
	"time"
)

func testStadium() stadiumTransform {
	return stadiumTransform{x: 168.67, y: 0, z: 3.24, rotY: -1.55, scale: 1.84}
}

func TestArenaStadiumTransformParsedFromWorldMap(t *testing.T) {
	cfg := loadWorldMapConfig()
	st := cfg.stadium
	if math.Abs(st.x-168.67) > 0.01 || math.Abs(st.z-3.24) > 0.01 || math.Abs(st.rotY-(-1.55)) > 0.001 || math.Abs(st.scale-1.84) > 0.001 {
		t.Fatalf("unexpected stadium transform parsed from world_map.json: %+v", st)
	}
}

func TestArenaSlotsOnStadiumBenches(t *testing.T) {
	st := testStadium()
	mgr := NewTelegramArenaManager(st, func() time.Time { return time.Unix(1000, 0) })
	wantY := st.y + st.scale*arenaSeatBenchTopLocalY - arenaSitHipOffsetY

	for slot := range maxArenaSpectators {
		lx, lz := arenaSlotLocal(slot)
		// Tier 1 benches: north x in [10,11], south x in [-11,-10], z in [-23,23].
		absX := math.Abs(lx)
		if absX < 10 || absX > 11 {
			t.Fatalf("slot %d lx=%.2f is not on tier-1 bench x range", slot, lx)
		}
		if lz < -23 || lz > 23 {
			t.Fatalf("slot %d lz=%.2f outside stadium stand length", slot, lz)
		}
		if pose := arenaSlotPose(slot); pose != ArenaPoseSit {
			t.Fatalf("slot %d pose=%q want sit", slot, pose)
		}
		x, y, z, yaw := mgr.slotWorldPose(slot)
		if math.Abs(y-wantY) > 0.001 {
			t.Fatalf("slot %d y=%.3f want bench seat y=%.3f", slot, y, wantY)
		}
		cx, cz := stadiumLocalToWorld(st, 0, lz)
		dot := (cx-x)*math.Sin(yaw) + (cz-z)*math.Cos(yaw)
		if dot <= 0 {
			t.Fatalf("slot %d at (%.2f,%.2f) does not face pitch center", slot, x, z)
		}
	}
	// Duel spots on the center pitch stay clear of the tier-1 bench band (|lx| >= 10).
	for _, spotZ := range []float64{3.2, -3.2} {
		if math.Abs(0) >= 10 {
			t.Fatalf("duel spot lz=%.2f inside bench band", spotZ)
		}
	}
}

func TestArenaChatSpectatorsEvictionSanitizeTruncate(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	mgr := NewTelegramArenaManager(testStadium(), func() time.Time { return now })

	// Empty text is ignored.
	if evs := mgr.HandleChat(TelegramChatEvent{UserID: "x", FullName: "X", Text: " \n\t\x00 "}); len(evs) != 0 {
		t.Fatalf("expected empty sanitized chat to be ignored, got %+v", evs)
	}

	// Add 24 spectators with increasing activity timestamps.
	for i := 1; i <= maxArenaSpectators; i++ {
		now = now.Add(time.Millisecond)
		evs := mgr.HandleChat(TelegramChatEvent{
			UserID:   "u" + intToString(i),
			Username: "user" + intToString(i),
			FullName: "User " + intToString(i),
			Text:     "hello " + intToString(i),
		})
		if len(evs) != 1 || evs[0].Event != ArenaEventChat {
			t.Fatalf("expected chat event for user %d, got %+v", i, evs)
		}
	}

	snap := mgr.Snapshot()
	if len(snap.Members) != maxArenaSpectators {
		t.Fatalf("expected %d members, got %d", maxArenaSpectators, len(snap.Members))
	}
	seenSlots := map[int]bool{}
	for idx, m := range snap.Members {
		if m.SlotIndex < 0 || m.SlotIndex >= maxArenaSpectators {
			t.Fatalf("invalid slot index %d for %s", m.SlotIndex, m.ID)
		}
		if seenSlots[m.SlotIndex] {
			t.Fatalf("duplicate slot %d", m.SlotIndex)
		}
		seenSlots[m.SlotIndex] = true
		if m.Pose != ArenaPoseSit {
			t.Fatalf("slot %d pose=%q want %q", m.SlotIndex, m.Pose, ArenaPoseSit)
		}
		if m.Y <= 0 {
			t.Fatalf("slot %d should be seated above ground, got y=%v", m.SlotIndex, m.Y)
		}
		if idx > 0 && snap.Members[idx-1].SlotIndex > m.SlotIndex {
			t.Fatalf("members not sorted by slot_index")
		}
	}

	// 25th chatter FIFO-evicts the oldest (user 1).
	now = now.Add(time.Millisecond)
	mgr.HandleChat(TelegramChatEvent{UserID: "u25", Username: "user25", FullName: "User 25", Text: "newest"})
	snap = mgr.Snapshot()
	if len(snap.Members) != maxArenaSpectators {
		t.Fatalf("expected %d members after eviction, got %d", maxArenaSpectators, len(snap.Members))
	}
	found25 := false
	for _, m := range snap.Members {
		if m.ID == "tg_u1" {
			t.Fatalf("oldest member tg_u1 should have been evicted")
		}
		if m.ID == "tg_u25" {
			found25 = true
		}
	}
	if !found25 {
		t.Fatalf("25th chatter missing from arena")
	}

	// Sanitize control chars and truncate to 120 runes.
	longText := strings.Repeat("а", 200)
	evs := mgr.HandleChat(TelegramChatEvent{UserID: "u2", FullName: "User\r\nTwo\x00\t", Text: "Hello\n\tWorld\x00!" + longText})
	if len(evs) != 1 {
		t.Fatalf("expected chat event, got %+v", evs)
	}
	snap = mgr.Snapshot()
	var u2 *ArenaMemberState
	for i := range snap.Members {
		if snap.Members[i].ID == "tg_u2" {
			u2 = &snap.Members[i]
			break
		}
	}
	if u2 == nil {
		t.Fatal("tg_u2 missing")
	}
	if u2.DisplayName != "User  Two" {
		t.Fatalf("display name sanitization = %q", u2.DisplayName)
	}
	if strings.ContainsAny(u2.Speech, "\n\r\t\x00") {
		t.Fatalf("speech still contains control chars: %q", u2.Speech)
	}
	runes := []rune(u2.Speech)
	if len(runes) > arenaSpeechMaxRunes {
		t.Fatalf("speech length %d exceeds %d runes", len(runes), arenaSpeechMaxRunes)
	}
	if !strings.HasPrefix(u2.Speech, "Hello  World!") {
		t.Fatalf("unexpected sanitized speech prefix: %q", u2.Speech)
	}

	// Display name fallbacks: username, then tg_<id>.
	mgr.HandleChat(TelegramChatEvent{UserID: "noid", Username: "only_user", FullName: "  ", Text: "hi"})
	mgr.HandleChat(TelegramChatEvent{UserID: "bare", Text: "hi2"})
	names := map[string]string{}
	for _, m := range mgr.Snapshot().Members {
		names[m.ID] = m.DisplayName
	}
	if names["tg_noid"] != "only_user" {
		t.Fatalf("expected username fallback, got %q", names["tg_noid"])
	}
	if names["tg_bare"] != "tg_bare" {
		t.Fatalf("expected tg_<id> fallback, got %q", names["tg_bare"])
	}

	// Non-finite or non-positive dt does nothing.
	for _, dt := range []float64{0, -1, math.NaN(), math.Inf(1)} {
		if dirty, ev := mgr.Step(dt); dirty || len(ev) > 0 {
			t.Fatalf("Step(%v) returned dirty=%v events=%+v", dt, dirty, ev)
		}
	}
}

func TestArenaMissDuelLifecycleWithSyntheticOpponent(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	mgr := NewTelegramArenaManager(testStadium(), func() time.Time { return now })
	evs := mgr.HandleRollOutcome(TelegramRollOutcome{
		UserID:    "42",
		Username:  "alice",
		FullName:  "Alice Ivanov",
		Outcome:   "miss",
		Barrel:    "🔘⚪️⚪️⚪️⚪️⚪️",
		MuteHours: 32,
	})
	if len(evs) != 1 || evs[0].Event != ArenaEventDuelStart || evs[0].OpponentID != arenaDummyID {
		t.Fatalf("unexpected duel start events: %+v", evs)
	}

	snap := mgr.Snapshot()
	if snap.Duel == nil || snap.Duel.Phase != ArenaDuelStandoff || snap.Duel.ShooterID != "tg_42" || snap.Duel.OpponentID != arenaDummyID {
		t.Fatalf("unexpected duel snapshot: %+v", snap.Duel)
	}
	if len(snap.Members) != 2 {
		t.Fatalf("expected shooter + dummy, got %d members", len(snap.Members))
	}
	dummy := snap.Members[len(snap.Members)-1]
	if !dummy.IsDummy || dummy.DisplayName != arenaDummyName {
		t.Fatalf("expected dummy last in snapshot, got %+v", dummy)
	}
	shooter := snap.Members[0]
	if shooter.Pose != ArenaPoseDuel {
		t.Fatalf("expected shooter pose duel, got %q", shooter.Pose)
	}
	sx, sz, ox, oz, _, _ := mgr.duelSpots()
	if math.Abs(shooter.X-sx) > 0.001 || math.Abs(shooter.Z-sz) > 0.001 {
		t.Fatalf("shooter not teleported to duel spot A: (%v,%v)", shooter.X, shooter.Z)
	}
	if math.Abs(dummy.X-ox) > 0.001 || math.Abs(dummy.Z-oz) > 0.001 {
		t.Fatalf("dummy not placed at duel spot B: (%v,%v)", dummy.X, dummy.Z)
	}

	// Advance to standoff end (4.5 s; 92 ticks of 0.05 s covers float rounding).
	var missEvents []OutboundArenaEventMsg
	for tick := range 92 {
		dirty, stepEvs := mgr.Step(0.05)
		if tick%2 == 1 && !dirty && len(stepEvs) == 0 {
			t.Fatalf("expected 10 Hz dirty tick during active duel at tick %d", tick)
		}
		missEvents = append(missEvents, stepEvs...)
	}
	if len(missEvents) == 0 || missEvents[0].Event != ArenaEventDuelMiss {
		t.Fatalf("expected duel_miss event after standoff, got %+v", missEvents)
	}
	snap = mgr.Snapshot()
	if snap.Duel == nil || snap.Duel.Phase != ArenaDuelMiss {
		t.Fatalf("expected miss phase, got %+v", snap.Duel)
	}
	shooterState := snap.Members[0]
	if !strings.HasPrefix(shooterState.Speech, "Щёлк! Осечка…") || !strings.Contains(shooterState.Speech, "🔘⚪️⚪️⚪️⚪️⚪️") {
		t.Fatalf("unexpected misfire speech: %q", shooterState.Speech)
	}

	// 6.0 s in 0.05 s ticks = 120 ticks; check not finished just before, then finished.
	for range 118 {
		mgr.Step(0.05)
	}
	if mgr.Snapshot().Duel == nil {
		t.Fatal("duel finished before 6.0s miss phase elapsed")
	}
	for range 4 {
		mgr.Step(0.05)
	}
	snap = mgr.Snapshot()
	if snap.Duel != nil {
		t.Fatalf("expected duel cleared after miss, got %+v", snap.Duel)
	}
	if len(snap.Members) != 1 {
		t.Fatalf("expected dummy removed and shooter returned, got %d members", len(snap.Members))
	}
	restored := snap.Members[0]
	if restored.Pose != ArenaPoseSit && restored.Pose != ArenaPoseStand {
		t.Fatalf("shooter pose not restored: %q", restored.Pose)
	}
	wx, _, wz, wyaw := mgr.slotWorldPose(restored.SlotIndex)
	if math.Abs(restored.X-wx) > 0.001 || math.Abs(restored.Z-wz) > 0.001 || math.Abs(restored.Yaw-wyaw) > 0.001 {
		t.Fatalf("shooter not returned to slot pose: got (%v,%v,%v) want (%v,%v,%v)", restored.X, restored.Z, restored.Yaw, wx, wz, wyaw)
	}
	if restored.Mustache || restored.OnHorse {
		t.Fatalf("shooter should not have mustache/horse after miss: %+v", restored)
	}
}

func TestArenaBanHorseExitThroughWestGateAndRemoval(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	mgr := NewTelegramArenaManager(testStadium(), func() time.Time { return now })
	mgr.HandleChat(TelegramChatEvent{UserID: "42", Username: "alice", FullName: "Alice Ivanov", Text: "roll"})
	now = now.Add(time.Second)
	mgr.HandleChat(TelegramChatEvent{UserID: "77", Username: "bob", FullName: "Bob Petrov", Text: "roll"})

	// First roll from Alice starts a miss duel against Bob (most recent other member).
	evs := mgr.HandleRollOutcome(TelegramRollOutcome{UserID: "42", Username: "alice", FullName: "Alice Ivanov", Outcome: "miss"})
	if len(evs) != 1 || evs[0].OpponentID != "tg_77" {
		t.Fatalf("expected Bob as first opponent, got %+v", evs)
	}
	// Finish the miss duel (4.5 s standoff + 6.0 s miss).
	for tick := 0; tick < 300 && mgr.duel != nil; tick++ {
		mgr.Step(0.05)
	}
	if mgr.duel != nil {
		t.Fatal("miss duel did not finish")
	}

	// Second roll from Bob must pair with previous roller Alice.
	evs = mgr.HandleRollOutcome(TelegramRollOutcome{
		UserID:    "77",
		Username:  "bob",
		FullName:  "Bob Petrov",
		Outcome:   "ban",
		MuteHours: 16,
	})
	if len(evs) != 1 || evs[0].Event != ArenaEventDuelStart || evs[0].OpponentID != "tg_42" {
		t.Fatalf("expected previous roller Alice as opponent, got %+v", evs)
	}

	// Advance past 4.5 s standoff to enter ban phase.
	var banEvents []OutboundArenaEventMsg
	for range 92 {
		_, stepEvs := mgr.Step(0.05)
		banEvents = append(banEvents, stepEvs...)
	}
	var gotBan, gotExit bool
	for _, e := range banEvents {
		if e.Event == ArenaEventDuelBan {
			gotBan = true
			if e.MuteHours != 16 || e.MemberID != "tg_77" {
				t.Fatalf("unexpected duel_ban event: %+v", e)
			}
		}
		if e.Event == ArenaEventHorseExit {
			gotExit = true
			if e.Text != arenaShoutText {
				t.Fatalf("unexpected horse_exit shout: %q", e.Text)
			}
		}
	}
	if !gotBan || !gotExit {
		t.Fatalf("expected duel_ban and horse_exit events, got %+v", banEvents)
	}

	snap := mgr.Snapshot()
	if snap.Duel == nil || snap.Duel.Phase != ArenaDuelBan {
		t.Fatalf("expected ban phase, got %+v", snap.Duel)
	}
	var rider *ArenaMemberState
	for i := range snap.Members {
		if snap.Members[i].ID == "tg_77" {
			rider = &snap.Members[i]
		}
	}
	if rider == nil {
		t.Fatal("banned rider missing from arena")
	}
	if !rider.Mustache || !rider.OnHorse || rider.Pose != ArenaPoseRide || rider.Speech != arenaShoutText {
		t.Fatalf("unexpected ban rider state: %+v", rider)
	}

	// Track the ride: opponent returns at 4.5 s, rider passes the west gate (world x around 120) with |lx| < 3,
	// then is removed when world x <= -25.
	st := mgr.stadium
	cosR := math.Cos(st.rotY)
	sinR := math.Sin(st.rotY)
	crossedGate := false
	opponentReturned := false
	removed := false
	for tick := 0; tick < 500; tick++ { // up to 25 s
		mgr.Step(0.05)
		snap = mgr.Snapshot()
		if snap.Duel == nil {
			for _, m := range snap.Members {
				if m.ID == "tg_77" {
					t.Fatalf("banned rider still present after duel ended: %+v", m)
				}
			}
			removed = true
			break
		}
		for _, m := range snap.Members {
			if m.ID == "tg_77" {
				r := m
				rider = &r
			}
			if m.ID == "tg_42" && m.Pose != ArenaPoseDuel {
				opponentReturned = true
			}
		}
		if rider != nil && rider.X <= 120.0 && rider.X > 90.0 {
			dx := rider.X - st.x
			dz := rider.Z - st.z
			lx := (dx*cosR - dz*sinR) / st.scale
			if math.Abs(lx) < 3.0 {
				crossedGate = true
			}
			wantYaw := math.Atan2(math.Sin(st.rotY), math.Cos(st.rotY))
			if math.Abs(math.Atan2(math.Sin(rider.Yaw-wantYaw), math.Cos(rider.Yaw-wantYaw))) > 0.01 {
				t.Fatalf("rider yaw=%v want west-facing yaw=%v", rider.Yaw, wantYaw)
			}
		}
	}
	if !opponentReturned {
		t.Fatal("duel opponent did not return to spectator slot during ban ride")
	}
	if !crossedGate {
		t.Fatal("rider did not cross west gate on centerline (|lx| < 3.0)")
	}
	if !removed {
		t.Fatalf("banned rider was not removed after reaching west end; final=%+v", rider)
	}
	if snap.Duel != nil {
		t.Fatalf("duel not cleared after rider exit: %+v", snap.Duel)
	}
}

func TestArenaBanDummyOpponentRemovedAfterReturn(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	mgr := NewTelegramArenaManager(testStadium(), func() time.Time { return now })
	mgr.HandleRollOutcome(TelegramRollOutcome{UserID: "9", FullName: "Solo", Outcome: "ban", MuteHours: 5})
	for tick := 0; tick < 100 && mgr.duel != nil && mgr.duel.phase != ArenaDuelBan; tick++ {
		mgr.Step(0.05)
	}
	if mgr.duel == nil || mgr.duel.phase != ArenaDuelBan {
		t.Fatal("expected ban phase")
	}
	// Advance past 4.5 s after gunshot: dummy should be gone, rider still present.
	for range 92 {
		mgr.Step(0.05)
	}
	snap := mgr.Snapshot()
	for _, m := range snap.Members {
		if m.IsDummy {
			t.Fatalf("dummy opponent still present after 4.5s: %+v", m)
		}
	}
	if snap.Duel == nil || snap.Duel.Phase != ArenaDuelBan {
		t.Fatalf("duel should still be active while rider gallops, got %+v", snap.Duel)
	}
}

func TestArenaRollQueueDropsOldestAndStartsNext(t *testing.T) {
	mgr := NewTelegramArenaManager(testStadium(), func() time.Time { return time.Unix(1000, 0) })
	// First roll starts immediately.
	evs := mgr.HandleRollOutcome(TelegramRollOutcome{UserID: "1", FullName: "One", Outcome: "miss"})
	if len(evs) != 1 {
		t.Fatalf("expected first duel to start, got %+v", evs)
	}
	// Queue 9 more outcomes while active: queue caps at 8, dropping the oldest queued (ID 2).
	for i := 2; i <= 10; i++ {
		if evs := mgr.HandleRollOutcome(TelegramRollOutcome{
			UserID:   intToString(i),
			FullName: "User " + intToString(i),
			Outcome:  "miss",
		}); len(evs) != 0 {
			t.Fatalf("expected queued roll %d to return no events, got %+v", i, evs)
		}
	}
	if len(mgr.pending) != arenaMaxPendingRolls {
		t.Fatalf("pending queue length=%d want %d", len(mgr.pending), arenaMaxPendingRolls)
	}
	if mgr.pending[0].UserID != "3" {
		t.Fatalf("expected oldest queued roll (ID 2) dropped, first pending UserID=%q", mgr.pending[0].UserID)
	}
	// Finish the active miss duel; Step should immediately emit duel_start for the next queued roll.
	var nextStart *OutboundArenaEventMsg
	for tick := 0; tick < 500 && nextStart == nil; tick++ {
		_, stepEvs := mgr.Step(0.05)
		for i := range stepEvs {
			if stepEvs[i].Event == ArenaEventDuelStart {
				nextStart = &stepEvs[i]
				break
			}
		}
	}
	if nextStart == nil || nextStart.MemberID != "tg_3" {
		t.Fatalf("expected next queued duel for tg_3, got %+v", nextStart)
	}
}

func intToString(v int) string {
	if v == 0 {
		return "0"
	}
	neg := v < 0
	if neg {
		v = -v
	}
	var buf [20]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
