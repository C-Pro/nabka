package game

import (
	"strings"
	"testing"
	"time"

	"github.com/fasthttp/websocket"
)

func readUntilType(t *testing.T, conn *websocket.Conn, wantType string, timeout time.Duration) (map[string]any, error) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		rem := time.Until(deadline)
		if rem <= 0 {
			rem = time.Millisecond
		}
		msg, err := readNextMsg(t, conn, rem)
		if err != nil {
			return nil, err
		}
		if msg["type"] == wantType {
			return msg, nil
		}
	}
}

func TestArenaServerRejectsReservedMessageTypes(t *testing.T) {
	srv, baseURL := startTestServer(t, 5*time.Second)
	srv.Hub().SetSimAutoTick(false)

	conn := connectWS(t, baseURL+"?username=alice")
	defer conn.Close()

	if _, err := readUntilType(t, conn, TypeJoin, 2*time.Second); err != nil {
		t.Fatalf("alice failed to read join: %v", err)
	}

	for _, reserved := range []string{TypeArenaState, TypeArenaEvent} {
		if err := sendMsgPack(t, conn, map[string]any{"type": reserved}); err != nil {
			t.Fatalf("failed to send %s: %v", reserved, err)
		}
		msg, err := readUntilType(t, conn, TypeError, 2*time.Second)
		if err != nil {
			t.Fatalf("expected error for reserved %s: %v", reserved, err)
		}
		msgText := ""
		if s, ok := msg["message"].(string); ok {
			msgText = s
		}
		if !strings.Contains(msgText, "server reserved") {
			t.Fatalf("expected server reserved error for %s, got %+v", reserved, msg)
		}
	}
}

func TestArenaServerLateJoinReceivesBaseline(t *testing.T) {
	srv, baseURL := startTestServer(t, 5*time.Second)
	srv.Hub().SetSimAutoTick(false)

	alice := connectWS(t, baseURL+"?username=alice")
	defer alice.Close()
	if _, err := readUntilType(t, alice, TypeJoin, 2*time.Second); err != nil {
		t.Fatalf("alice failed to read join: %v", err)
	}

	// Populate arena with one Telegram chatter before Bob joins.
	srv.Hub().SubmitTelegramChat(TelegramChatEvent{
		UserID:   "100",
		Username: "alice_tg",
		FullName: "Alice Ivanov",
		Text:     "Привет с Динамо",
	})
	snap := srv.Hub().ArenaSnapshot()
	if len(snap.Members) != 1 || snap.Members[0].ID != "tg_100" {
		t.Fatalf("expected arena member tg_100 before late join, got %+v", snap)
	}

	// Late joiner must receive arena_state baseline after join.
	bob := connectWS(t, baseURL+"?username=bob")
	defer bob.Close()
	arenaMsg, err := readUntilType(t, bob, TypeArenaState, 3*time.Second)
	if err != nil {
		t.Fatalf("bob did not receive arena_state baseline: %v", err)
	}

	if members, ok := arenaMsg["members"].([]any); !ok || len(members) != 1 {
		t.Fatalf("expected 1 member in arena_state baseline, got %+v", arenaMsg)
	}
}

func TestArenaServerBroadcastsEventsAndStateOnTelegramInput(t *testing.T) {
	srv, baseURL := startTestServer(t, 5*time.Second)
	srv.Hub().SetSimAutoTick(false)

	alice := connectWS(t, baseURL+"?username=alice")
	defer alice.Close()
	if _, err := readUntilType(t, alice, TypeJoin, 2*time.Second); err != nil {
		t.Fatalf("alice failed to read join: %v", err)
	}

	hub := srv.Hub()
	hub.SubmitTelegramChat(TelegramChatEvent{UserID: "1", FullName: "Alice", Text: "hello"})
	if evMsg, err := readUntilType(t, alice, TypeArenaEvent, 2*time.Second); err != nil {
		t.Fatalf("expected arena_event chat broadcast: %v", err)
	} else if evMsg["event"] != ArenaEventChat {
		t.Fatalf("unexpected arena event: %+v", evMsg)
	}
	if stateMsg, err := readUntilType(t, alice, TypeArenaState, 2*time.Second); err != nil {
		t.Fatalf("expected arena_state broadcast: %v", err)
	} else if members, ok := stateMsg["members"].([]any); !ok || len(members) != 1 {
		t.Fatalf("unexpected arena_state members: %+v", stateMsg)
	}
}
