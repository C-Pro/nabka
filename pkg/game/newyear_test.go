package game

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/fasthttp/websocket"
	"github.com/vmihailenco/msgpack/v5"
)

func TestCurrentNewYearEventZones(t *testing.T) {
	cases := []struct {
		at     time.Time
		offset int
		year   int
		ok     bool
	}{
		{time.Date(2026, 12, 31, 9, 59, 59, 0, time.UTC), 0, 0, false},
		{time.Date(2026, 12, 31, 10, 0, 0, 0, time.UTC), 14, 2027, true},
		{time.Date(2026, 12, 31, 10, 0, 59, 0, time.UTC), 14, 2027, true},
		{time.Date(2026, 12, 31, 10, 1, 0, 0, time.UTC), 0, 0, false},
		{time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC), 12, 2027, true}, // Kamchatka
		{time.Date(2026, 12, 31, 14, 0, 0, 0, time.UTC), 10, 2027, true}, // Vladivostok
		{time.Date(2026, 12, 31, 21, 0, 0, 0, time.UTC), 3, 2027, true},  // Moscow
		{time.Date(2026, 12, 31, 23, 0, 0, 0, time.UTC), 1, 2027, true},  // Berlin
		{time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC), 0, 2027, true},     // London
		{time.Date(2027, 1, 1, 5, 0, 0, 0, time.UTC), -5, 2027, true},    // New York
		{time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC), -12, 2027, true},  // Baker Island
		{time.Date(2027, 1, 1, 12, 0, 59, 0, time.UTC), -12, 2027, true},
		{time.Date(2027, 1, 1, 12, 1, 0, 0, time.UTC), 0, 0, false},
		{time.Date(2027, 1, 2, 0, 0, 0, 0, time.UTC), 0, 0, false},
	}
	for _, tc := range cases {
		offset, year, ok := currentNewYearEvent(tc.at, newYearGraceWindow)
		if ok != tc.ok || offset != tc.offset || year != tc.year {
			t.Errorf("currentNewYearEvent(%s) = (%d, %d, %v), want (%d, %d, %v)",
				tc.at.Format(time.RFC3339), offset, year, ok, tc.offset, tc.year, tc.ok)
		}
	}
}

func TestNewYearEventCoversEveryHour(t *testing.T) {
	start := time.Date(2026, 12, 31, 10, 0, 0, 0, time.UTC)
	seen := make(map[int]struct{})
	for i := 0; i <= newYearMaxOffset-newYearMinOffset; i++ {
		at := start.Add(time.Duration(i) * time.Hour)
		offset, year, ok := currentNewYearEvent(at, newYearGraceWindow)
		if !ok {
			t.Fatalf("expected an event at %s", at.Format(time.RFC3339))
		}
		if year != 2027 {
			t.Fatalf("expected year 2027 at %s, got %d", at.Format(time.RFC3339), year)
		}
		if _, dup := seen[offset]; dup {
			t.Fatalf("offset %d fired twice", offset)
		}
		seen[offset] = struct{}{}
		if want := newYearMaxOffset - i; offset != want {
			t.Fatalf("at %s want offset %d, got %d", at.Format(time.RFC3339), want, offset)
		}
	}
	if len(seen) != newYearMaxOffset-newYearMinOffset+1 {
		t.Fatalf("expected %d distinct zones, got %d", newYearMaxOffset-newYearMinOffset+1, len(seen))
	}
}

func TestNextNewYearEventTime(t *testing.T) {
	fired := make(map[string]struct{})

	beforeFirst := time.Date(2026, 12, 31, 9, 59, 59, 0, time.UTC)
	if got, want := nextNewYearEventTime(beforeFirst, fired, newYearGraceWindow), time.Date(2026, 12, 31, 10, 0, 0, 0, time.UTC); !got.Equal(want) {
		t.Fatalf("before first event: got %s want %s", got, want)
	}

	// Inside grace of an unfired event, the target stays at that event (firing immediately).
	duringGrace := time.Date(2026, 12, 31, 10, 0, 30, 0, time.UTC)
	if got, want := nextNewYearEventTime(duringGrace, fired, newYearGraceWindow), time.Date(2026, 12, 31, 10, 0, 0, 0, time.UTC); !got.Equal(want) {
		t.Fatalf("inside grace: got %s want %s", got, want)
	}
	if d := nextNewYearDelay(duringGrace, fired); d != 0 {
		t.Fatalf("inside grace: delay = %s, want 0", d)
	}

	// Once fired, the next target is the following hour's zone.
	fired[newYearEventKey(2027, 14)] = struct{}{}
	if got, want := nextNewYearEventTime(duringGrace, fired, newYearGraceWindow), time.Date(2026, 12, 31, 11, 0, 0, 0, time.UTC); !got.Equal(want) {
		t.Fatalf("after firing: got %s want %s", got, want)
	}

	// After the last zone's grace expires, the world counts down to next year.
	afterLast := time.Date(2027, 1, 1, 12, 1, 0, 0, time.UTC)
	if got, want := nextNewYearEventTime(afterLast, fired, newYearGraceWindow), time.Date(2027, 12, 31, 10, 0, 0, 0, time.UTC); !got.Equal(want) {
		t.Fatalf("after all zones: got %s want %s", got, want)
	}
}

func TestNewYearBroadcast(t *testing.T) {
	srv, wsURL := startTestServer(t, 5*time.Second)
	simTime := time.Date(2026, 12, 31, 13, 0, 0, 0, time.UTC) // well before UTC+10 midnight
	srv.Hub().SetNowFunc(func() time.Time { return simTime })

	aliceConn := connectWS(t, wsURL+"?username=alice")
	defer aliceConn.Close()
	_, _ = readNextMsgSkipPolice(t, aliceConn, 2*time.Second) // join

	bobConn := connectWS(t, wsURL+"?username=bob")
	defer bobConn.Close()
	_, _ = readNextMsgSkipPolice(t, bobConn, 2*time.Second)   // join
	_, _ = readNextMsgSkipPolice(t, aliceConn, 2*time.Second) // bob's join

	simTime = time.Date(2026, 12, 31, 14, 0, 0, 0, time.UTC) // 00:00 Vladivostok, Jan 1
	if !srv.Hub().TickNewYear() {
		t.Fatal("expected TickNewYear to fire at 00:00 UTC+10")
	}

	aliceMsg, err := readNextMsgSkipPolice(t, aliceConn, 2*time.Second)
	if err != nil {
		t.Fatalf("alice read failed: %v", err)
	}
	offset, _ := asInt64(aliceMsg["offset_hours"])
	year, _ := asInt64(aliceMsg["year"])
	if aliceMsg["type"] != TypeNewYear || offset != 10 || year != 2027 {
		t.Fatalf("unexpected alice new_year message: %+v", aliceMsg)
	}

	bobMsg, err := readNextMsgSkipPolice(t, bobConn, 2*time.Second)
	if err != nil {
		t.Fatalf("bob read failed: %v", err)
	}
	if bobMsg["type"] != TypeNewYear || fmt.Sprint(bobMsg["offset_hours"]) != "10" {
		t.Fatalf("unexpected bob new_year message: %+v", bobMsg)
	}

	// Same zone within the grace window is deduplicated.
	simTime = time.Date(2026, 12, 31, 14, 0, 30, 0, time.UTC)
	if srv.Hub().TickNewYear() {
		t.Fatal("expected duplicate event for the same zone to be suppressed")
	}

	// Next hourly zone (UTC+9) fires once.
	simTime = time.Date(2026, 12, 31, 15, 0, 0, 0, time.UTC)
	if !srv.Hub().TickNewYear() {
		t.Fatal("expected TickNewYear to fire at 00:00 UTC+9")
	}
	aliceNext, err := readNextMsgSkipPolice(t, aliceConn, 2*time.Second)
	if err != nil {
		t.Fatalf("alice next read failed: %v", err)
	}
	nextOffset, _ := asInt64(aliceNext["offset_hours"])
	if aliceNext["type"] != TypeNewYear || nextOffset != 9 {
		t.Fatalf("unexpected next new_year message: %+v", aliceNext)
	}
	_, _ = readNextMsgSkipPolice(t, bobConn, 2*time.Second)

	// Outside any midnight window, nothing fires.
	hub := NewHub(context.Background())
	defer hub.Stop()
	hub.SetNowFunc(func() time.Time { return time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC) })
	if hub.TickNewYear() {
		t.Fatal("expected no event outside New Year's Eve")
	}
}

func TestNewYearServerReserved(t *testing.T) {
	_, wsURL := startTestServer(t, 5*time.Second)

	conn := connectWS(t, wsURL+"?username=alice")
	defer conn.Close()
	_, _ = readNextMsgSkipPolice(t, conn, 2*time.Second) // join

	reservedMsg, _ := msgpack.Marshal(map[string]any{
		"type":         TypeNewYear,
		"offset_hours": 10,
		"year":         2027,
	})
	if err := conn.WriteMessage(websocket.BinaryMessage, reservedMsg); err != nil {
		t.Fatalf("write failed: %v", err)
	}

	reply, err := readNextMsgSkipPolice(t, conn, 2*time.Second)
	if err != nil || reply["type"] != TypeError || !strings.Contains(fmt.Sprint(reply["message"]), "server reserved") {
		t.Fatalf("expected server reserved error, got: %+v (err: %v)", reply, err)
	}
}
