package game

import (
	"context"
	"math"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/vmihailenco/msgpack/v5"
)

func TestAutoServicePricingAndImmobility(t *testing.T) {
	if cost := ComputeRepairCost(nil); cost != 0 {
		t.Fatalf("expected 0 repair cost for undamaged car, got %d", cost)
	}
	if IsVehicleImmobilized("car_0", nil) {
		t.Fatal("undamaged car must not be immobilized")
	}

	// Light dent -> at least 10,000 RUB and mobile.
	light := [][]float64{{0, 1.8, 0.8, 0.12, 0.0, 0.0, 0, -1}}
	lightCost := ComputeRepairCost(light)
	if lightCost < MinRepairCost || lightCost > MaxRepairCost {
		t.Fatalf("light repair cost %d out of [%d,%d]", lightCost, MinRepairCost, MaxRepairCost)
	}
	if IsVehicleImmobilized("car_0", light) {
		t.Fatal("light dent must remain mobile")
	}

	// Single wheel lost (car_0 FL) with moderate total -> still mobile so driver can limp to service.
	oneWheel := [][]float64{{-1.15, 1.5, 1.0, 0.5, 0.0, 0.25, 0, 0}}
	if CountDetachedRoadWheels("car_0", oneWheel) != 1 {
		t.Fatalf("expected 1 wheel lost on car_0, got %d", CountDetachedRoadWheels("car_0", oneWheel))
	}
	if IsVehicleImmobilized("car_0", oneWheel) {
		t.Fatal("single lost wheel should remain mobile")
	}

	// Jimny spare wheel_0 at (-0.025, -2.1875) must NOT count as a lost road wheel.
	jimnySpareHit := [][]float64{{0, -2.2, 1.0, 0.6, 0.0, 0.25, 0, 0}}
	if got := CountDetachedRoadWheels("car_3", jimnySpareHit); got != 0 {
		t.Fatalf("expected 0 road wheels lost for jimny spare hit, got %d", got)
	}
	// Jimny front-left wheel_4 at (-1.1625, 1.4375) + front-right wheel_1 at (1.15, 1.5) -> 2 wheels lost -> immobilized!
	jimnyTwoWheels := [][]float64{
		{-1.16, 1.44, 0.9, 0.5, 0.0, 0.25, 0, 0},
		{1.15, 1.5, 0.9, 0.5, 0.0, 0.25, 0, 0},
	}
	if got := CountDetachedRoadWheels("car_3", jimnyTwoWheels); got != 2 {
		t.Fatalf("expected 2 road wheels lost on jimny, got %d", got)
	}
	if !IsVehicleImmobilized("car_3", jimnyTwoWheels) {
		t.Fatal("car with 2 lost road wheels must be immobilized")
	}

	// Severe damage (>= 0.92) -> max repair cost 100,000 RUB and immobilized.
	severe := [][]float64{
		{0, 1.0, 1.5, 0.6, 1.15, 0.3, 0, 0},
		{0, -1.0, 1.5, 0.6, 0.0, 0.3, 0, 0},
	}
	if ComputeRepairCost(severe) != MaxRepairCost {
		t.Fatalf("expected severe repair cost %d, got %d", MaxRepairCost, ComputeRepairCost(severe))
	}
	if !IsVehicleImmobilized("car_0", severe) {
		t.Fatal("severe wreck must be immobilized")
	}
}

func TestAutoServiceAbandonedAutoTowZeroClients(t *testing.T) {
	am := NewAutoServiceManager()
	am.AbandonedTowDelaySec = 300.0
	am.BayRepairDurationSec = 1.0
	am.TowLoadDurationSec = 0.5
	am.TowUnloadDurationSec = 0.5

	cars := map[string]*CarState{
		"car_0": {
			CarID: "car_0",
			X:     108.0, Y: 0.02, Z: -38.0,
			Dents: [][]float64{
				{-1.15, 1.5, 1.0, 0.5, 0.0, 0.25, 0, 0},
				{1.15, 1.5, 1.0, 0.5, 0.0, 0.25, 0, 0},
			},
		},
	}

	// Advance 299 seconds: car must still be parked, damaged, and unlocked.
	for i := 0; i < 299; i++ {
		am.Step(1.0, nil, cars)
	}
	if am.IsCarLocked("car_0") || len(cars["car_0"].Dents) == 0 {
		t.Fatalf("expected car_0 untouched before 5 minutes, locked=%v dents=%v", am.IsCarLocked("car_0"), cars["car_0"].Dents)
	}

	// Advance past 300 seconds -> auto-tow triggered even with zero users!
	out := am.Step(2.0, nil, cars)
	if len(out.AutoTowed) != 1 || out.AutoTowed[0] != "car_0" {
		t.Fatalf("expected car_0 auto-towed after 5 minutes, got %+v", out.AutoTowed)
	}
	if !am.IsCarLocked("car_0") {
		t.Fatal("expected car_0 locked while being towed")
	}

	// Step simulation until car is repaired, driven out, and parked cleanly.
	sawRepairedExiting := false
	parked := false
	for i := 0; i < 1200; i++ {
		stepOut := am.Step(0.1, nil, cars)
		for _, snap := range stepOut.RepairedCars {
			if snap.CarID == "car_0" {
				sawRepairedExiting = true
				if len(snap.Dents) != 0 {
					t.Fatalf("expected car_0 dents cleared immediately on repair exit snapshot, got %+v", snap.Dents)
				}
				if len(cars["car_0"].Dents) != 0 {
					t.Fatalf("expected car_0 dents cleared immediately on repair exit, got %+v", cars["car_0"].Dents)
				}
				if phase := am.lockedCars["car_0"]; phase != ServicePhaseExiting {
					t.Fatalf("expected car_0 in phase %q when emitted in RepairedCars, got %q", ServicePhaseExiting, phase)
				}
			}
		}
		for _, snap := range stepOut.ParkedCars {
			if snap.CarID == "car_0" {
				parked = true
			}
		}
		if parked && !am.IsCarLocked("car_0") {
			break
		}
	}
	if !sawRepairedExiting {
		t.Fatal("expected RepairedCars to include car_0 when leaving the service bay")
	}
	if !parked {
		t.Fatalf("expected car_0 to finish tow, repair, drive out and park; state=%+v", am.Snapshot(cars))
	}
	car := cars["car_0"]
	if len(car.Dents) != 0 {
		t.Fatalf("expected repaired car_0 to have no dents, got %+v", car.Dents)
	}
	if math.Hypot(car.X-autoServiceParkingSlots[0].x, car.Z-autoServiceParkingSlots[0].z) > 0.5 {
		t.Fatalf("expected car_0 parked at slot 0 (%v,%v), got (%.2f,%.2f)", autoServiceParkingSlots[0].x, autoServiceParkingSlots[0].z, car.X, car.Z)
	}
}

func TestAutoServiceMultipleCarsParkNeatlyWithoutOverlap(t *testing.T) {
	am := NewAutoServiceManager()
	am.BayRepairDurationSec = 0.5

	dent := [][]float64{{1.0, 0.2, 1.0, 0.3, 0.0, 0.2, 0, 0}}
	cars := map[string]*CarState{
		"car_0": {CarID: "car_0", X: 245, Y: 0.02, Z: -142, Dents: cloneVehicleDents(dent)},
		"car_1": {CarID: "car_1", X: 244, Y: 0.02, Z: -140, Dents: cloneVehicleDents(dent)},
		"car_2": {CarID: "car_2", X: 243, Y: 0.02, Z: -144, Dents: cloneVehicleDents(dent)},
	}

	am.EnqueueDriveInRepair(cars["car_0"])
	am.EnqueueDriveInRepair(cars["car_1"])
	am.EnqueueDriveInRepair(cars["car_2"])

	for i := 0; i < 600; i++ {
		am.Step(0.05, nil, cars)
		if !am.IsActive() {
			break
		}
	}
	if am.IsActive() {
		t.Fatalf("expected all 3 repairs to complete, snap=%+v", am.Snapshot(cars))
	}

	ids := []string{"car_0", "car_1", "car_2"}
	for _, id := range ids {
		if len(cars[id].Dents) != 0 {
			t.Fatalf("expected %s repaired, got dents=%+v", id, cars[id].Dents)
		}
	}
	for i := 0; i < len(ids); i++ {
		for j := i + 1; j < len(ids); j++ {
			d := math.Hypot(cars[ids[i]].X-cars[ids[j]].X, cars[ids[i]].Z-cars[ids[j]].Z)
			if d < 4.5 {
				t.Fatalf("expected distinct non-overlapping parking slots for %s and %s, dist=%.2f", ids[i], ids[j], d)
			}
		}
	}
}

func TestParseServiceRepairRequestValidation(t *testing.T) {
	valid, err := msgpack.Marshal(map[string]any{"type": TypeServiceRepairRequest, "car_id": "car_0", "tow": true})
	if err != nil {
		t.Fatal(err)
	}
	req, err := ParseServiceRepairRequest(valid)
	if err != nil || req.CarID != "car_0" || !req.Tow {
		t.Fatalf("unexpected parse result: req=%+v err=%v", req, err)
	}

	invalidCases := []map[string]any{
		{"type": TypeServiceRepairRequest, "car_id": "", "tow": false},
		{"type": TypeServiceRepairRequest, "car_id": "police_car_0", "tow": true},
		{"type": TypeServiceRepairRequest, "car_id": "tow_truck_0", "tow": true},
		{"type": TypeServiceRepairRequest, "car_id": "car_0"}, // missing tow
		{"type": TypeServiceRepairRequest, "car_id": "car_0", "tow": "true"},
		{"type": TypeServiceRepairRequest, "car_id": "car_0", "tow": nil},
		{"type": TypeServiceRepairRequest, "car_id": nil, "tow": false},
		{"type": TypeServiceRepairRequest, "car_id": "car\x000", "tow": false},
		{"type": TypeServiceRepairRequest, "car_id": strings.Repeat("a", 65), "tow": false},
		{"type": TypeServiceRepairRequest, "car_id": []byte("car_0"), "tow": false}, // bin instead of str
		{"type": TypeServiceRepairRequest, "car_id": string([]byte{0xff, 0xfe}), "tow": false},
	}
	for i, m := range invalidCases {
		raw, _ := msgpack.Marshal(m)
		if _, err := ParseServiceRepairRequest(raw); err == nil {
			t.Fatalf("case %d: expected validation error, got nil", i)
		}
	}
	// Trailing bytes rejected.
	trailing := append(append([]byte{}, valid...), 0x00)
	if _, err := ParseServiceRepairRequest(trailing); err == nil {
		t.Fatal("expected trailing bytes error")
	}
	// Valid tow: false accepted.
	validDriveIn, _ := msgpack.Marshal(map[string]any{"type": TypeServiceRepairRequest, "car_id": "car_0", "tow": false})
	if r, err := ParseServiceRepairRequest(validDriveIn); err != nil || r.CarID != "car_0" || r.Tow {
		t.Fatalf("expected valid tow:false request, got r=%+v err=%v", r, err)
	}
	// Duplicate key rejected (raw fixmap of 4 entries with "tow" twice).
	dup := []byte{0x84}
	encStr := func(s string) []byte {
		b := []byte{byte(0xa0 + len(s))}
		return append(b, s...)
	}
	dup = append(dup, encStr("type")...)
	dup = append(dup, encStr(TypeServiceRepairRequest)...)
	dup = append(dup, encStr("car_id")...)
	dup = append(dup, encStr("car_0")...)
	dup = append(dup, encStr("tow")...)
	dup = append(dup, 0xc3)
	dup = append(dup, encStr("tow")...)
	dup = append(dup, 0xc2)
	if _, err := ParseServiceRepairRequest(dup); err == nil {
		t.Fatal("expected duplicate key error")
	}
}

func TestHubAutoServiceDriveInRepairAndTowWS(t *testing.T) {
	_, wsURL := startTestServer(t, 5*time.Second)

	driver := connectWS(t, wsURL+"?username=svc_driver")
	defer driver.Close()

	// Drive a lightly damaged car into «Автосервис Темп» bay.
	lightDents := [][]float64{{0, 1.8, 0.8, 0.25, 0.0, 0.0, 0, -1}}
	if err := sendMsgPack(t, driver, map[string]any{
		"type": "move", "mode": "driving", "car_id": "car_0",
		"x": 247.0, "y": 0.02, "z": -142.0, "speed": 0.0, "yaw": -math.Pi / 2,
		"drift": false, "lights": true, "dents": lightDents,
	}); err != nil {
		t.Fatal(err)
	}

	// Drain until autoservice_state shows baseline.
	time.Sleep(80 * time.Millisecond)

	// Request drive-in repair (tow: false).
	if err := sendMsgPack(t, driver, map[string]any{
		"type": TypeServiceRepairRequest, "car_id": "car_0", "tow": false,
	}); err != nil {
		t.Fatal(err)
	}

	var gotResult map[string]any
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		m, err := readNextMsg(t, driver, time.Until(deadline))
		if err != nil {
			t.Fatalf("timeout waiting for service_repair_result: %v", err)
		}
		if m["type"] == TypeServiceRepairResult {
			gotResult = m
			break
		}
	}
	if gotResult == nil || gotResult["accepted"] != true {
		t.Fatalf("expected accepted service_repair_result, got %+v", gotResult)
	}
	if fee, ok := asInt64(gotResult["tow_fee"]); !ok || fee != 0 {
		t.Fatalf("expected integer 0 tow_fee for drive-in repair, got %v (ok=%v)", gotResult["tow_fee"], ok)
	}
	if _, ok := asInt64(gotResult["exit_x"]); !ok {
		if _, isFloat := gotResult["exit_x"].(float64); !isFloat {
			t.Fatalf("expected authoritative exit_x on drive-in result, got %+v", gotResult)
		}
	}

	// Late joiner baseline must include autoservice_state immediately after police_state with car_0 locked.
	late := connectWS(t, wsURL+"?username=svc_late")
	defer late.Close()
	sawServiceState := false
	sawPoliceBeforeService := false
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		m, err := readNextMsg(t, late, time.Until(deadline))
		if err != nil {
			break
		}
		if m["type"] == TypePoliceState {
			sawPoliceBeforeService = true
			continue
		}
		if m["type"] == TypeAutoServiceState {
			if !sawPoliceBeforeService {
				t.Fatal("expected police_state before autoservice_state in late-join baseline")
			}
			locked, _ := m["locked_cars"].([]any)
			foundCar0 := false
			for _, v := range locked {
				if v == "car_0" {
					foundCar0 = true
				}
			}
			if !foundCar0 {
				t.Fatalf("expected car_0 in late-join locked_cars, got %+v", m["locked_cars"])
			}
			sawServiceState = true
			break
		}
	}
	if !sawServiceState {
		t.Fatal("expected late joiner to receive autoservice_state baseline")
	}

	// Ensure hub simulation also runs with 0 clients without panicking.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	hub := NewHub(ctx)
	defer hub.Stop()
	hub.SetSimAutoTick(false)
	hub.StepSimulation(0.1)
}

func TestAutoServiceTowFeeInsufficientFundsLockAndModelsHTTP(t *testing.T) {
	srv, wsURL := startTestServer(t, 5*time.Second)

	// 1. Verify embedded GLB models serve HTTP 200.
	httpBase := strings.TrimSuffix(strings.Replace(wsURL, "ws://", "http://", 1), "/ws")
	transport := &http.Transport{DisableKeepAlives: true}
	client := &http.Client{Transport: transport, Timeout: 3 * time.Second}
	t.Cleanup(transport.CloseIdleConnections)
	for _, p := range []string{"/models/autoservice_temp.glb", "/models/tow_truck.glb"} {
		resp, err := client.Get(httpBase + p)
		if err != nil {
			t.Fatalf("GET %s failed: %v", p, err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("GET %s status = %d, want 200", p, resp.StatusCode)
		}
	}

	// 2. Player-requested tow charges repairCost + 5000, locks car against driving moves,
	//    and rejects a second severe tow when the remaining balance is insufficient.
	driver := connectWS(t, wsURL+"?username=tow_driver")
	defer driver.Close()

	severe := [][]float64{
		{-1.15, 1.5, 1.0, 0.5, 0.0, 0.25, 0, 0},
		{1.15, 1.5, 1.0, 0.5, 0.0, 0.25, 0, 0},
	}
	wantRepair := ComputeRepairCost(severe)
	wantTotal := wantRepair + TowServiceFee

	if err := sendMsgPack(t, driver, map[string]any{
		"type": "move", "mode": "driving", "car_id": "car_0",
		"x": 108.0, "y": 0.02, "z": -38.0, "speed": 0.0, "yaw": 0.0,
		"drift": false, "lights": true, "dents": severe,
	}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(60 * time.Millisecond)

	// Funded tow succeeds and charges repairCost + TowServiceFee.
	if err := sendMsgPack(t, driver, map[string]any{
		"type": TypeServiceRepairRequest, "car_id": "car_0", "tow": true,
	}); err != nil {
		t.Fatal(err)
	}
	var towRes map[string]any
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		m, err := readNextMsg(t, driver, time.Until(deadline))
		if err != nil {
			t.Fatalf("timeout waiting for tow acceptance: %v", err)
		}
		if m["type"] == TypeServiceRepairResult {
			towRes = m
			break
		}
	}
	if towRes == nil || towRes["accepted"] != true {
		t.Fatalf("expected accepted tow result, got %+v", towRes)
	}
	if gotFee, ok := asInt64(towRes["tow_fee"]); !ok || gotFee != TowServiceFee {
		t.Fatalf("expected tow_fee=%d, got %v", TowServiceFee, towRes["tow_fee"])
	}
	if gotTotal, ok := asInt64(towRes["total_cost"]); !ok || gotTotal != wantTotal {
		t.Fatalf("expected total_cost=%d, got %v", wantTotal, towRes["total_cost"])
	}
	remaining := DefaultInitialMoney - wantTotal

	// Attempting to drive locked car_0 returns an error message.
	if err := sendMsgPack(t, driver, map[string]any{
		"type": "move", "mode": "driving", "car_id": "car_0",
		"x": 110.0, "y": 0.02, "z": -38.0, "speed": 5.0, "yaw": 0.0,
		"drift": false, "lights": true,
	}); err != nil {
		t.Fatal(err)
	}
	sawLockErr := false
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		m, err := readNextMsg(t, driver, time.Until(deadline))
		if err != nil {
			break
		}
		if m["type"] == TypeError && m["op"] == TypeMove {
			sawLockErr = true
			break
		}
	}
	if !sawLockErr {
		t.Fatal("expected TypeError when attempting to drive service-locked car_0")
	}

	// Second severe tow exceeds remaining balance -> rejected without mutating balance or locking car_1.
	if err := sendMsgPack(t, driver, map[string]any{
		"type": "move", "mode": "driving", "car_id": "car_1",
		"x": 108.0, "y": 0.02, "z": -38.0, "speed": 0.0, "yaw": 0.0,
		"drift": false, "lights": true, "dents": severe,
	}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(60 * time.Millisecond)

	if err := sendMsgPack(t, driver, map[string]any{
		"type": TypeServiceRepairRequest, "car_id": "car_1", "tow": true,
	}); err != nil {
		t.Fatal(err)
	}
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		m, err := readNextMsg(t, driver, time.Until(deadline))
		if err != nil {
			t.Fatalf("timeout waiting for insufficient-funds rejection: %v", err)
		}
		if m["type"] == TypeServiceRepairResult {
			if m["accepted"] != false {
				t.Fatalf("expected insufficient-funds rejection, got %+v", m)
			}
			break
		}
	}
	snap := srv.Hub().Snapshot()
	if snap.Accounts["tow_driver"] != remaining {
		t.Fatalf("expected balance untouched on rejection (%d), got %d", remaining, snap.Accounts["tow_driver"])
	}
	for _, cid := range snap.AutoService.LockedCars {
		if cid == "car_1" {
			t.Fatalf("expected car_1 unlocked after insufficient-funds rejection, locked=%+v", snap.AutoService.LockedCars)
		}
	}
}

func TestAutoServiceTowRoadGraphClearOfWorldColliders(t *testing.T) {
	cfg := loadWorldMapConfig()
	for i, e := range towRoadEdges {
		a := towRoadNodes[e[0]]
		b := towRoadNodes[e[1]]
		if !segmentClearOfWorldColliders(a.x, a.z, b.x, b.z, TowTruckRadius, cfg.colliders) {
			t.Errorf("road edge %d (%d: %.1f,%.1f) -> (%d: %.1f,%.1f) intersects world collider", i, e[0], a.x, a.z, e[1], b.x, b.z)
		}
	}
}

func TestAutoServiceSlowConsumerRepairNoPanic(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	hub := NewHub(ctx)
	defer hub.Stop()
	hub.SetSimAutoTick(false)

	// Buffer size 3 accommodates join + police_state + autoservice_state baseline.
	driver := &Client{Username: "tight_svc", send: make(chan []byte, 3)}
	if !hub.Register(driver) {
		t.Fatal("failed to register driver")
	}
	hub.BroadcastDrivingMove(driver, &OutboundDrivingMoveMsg{
		Type: TypeMove, Mode: ModeDriving, CarID: "car_0",
		X: 247, Y: 0.02, Z: -142, Yaw: -math.Pi / 2,
		Dents: [][]float64{{0, 1.8, 0.8, 0.25, 0, 0, 0, -1}},
	}, nil)
	// Do NOT drain driver.send so it is saturated when the repair request triggers broadcasts.
	hub.RequestVehicleService(driver, &ServiceRepairRequest{CarID: "car_0", Tow: false})
	snap := hub.Snapshot()
	if _, exists := snap.Users["tight_svc"]; exists {
		t.Fatalf("expected evicted driver removed with no orphan user state, got %+v", snap.Users["tight_svc"])
	}
	wantCost := ComputeRepairCost([][]float64{{0, 1.8, 0.8, 0.25, 0, 0, 0, -1}})
	if got := snap.Accounts["tight_svc"]; got != DefaultInitialMoney-wantCost {
		t.Fatalf("expected exactly one deduction (%d), got %d", DefaultInitialMoney-wantCost, got)
	}
	foundLocked := false
	for _, cid := range snap.AutoService.LockedCars {
		if cid == "car_0" {
			foundLocked = true
		}
	}
	if !foundLocked {
		t.Fatalf("expected car_0 locked after saturated-consumer repair, got %+v", snap.AutoService.LockedCars)
	}
}

func TestAutoServiceProximityAndPoliceRestrictions(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	hub := NewHub(ctx)
	defer hub.Stop()
	hub.SetSimAutoTick(false)

	// Setup an immobilized abandoned car via driver A who then leaves.
	a := &Client{Username: "setup_a", send: make(chan []byte, 32)}
	hub.Register(a)
	severe := [][]float64{
		{-1.15, 1.5, 1.0, 0.5, 0, 0.25, 0, 0},
		{1.15, 1.5, 1.0, 0.5, 0, 0.25, 0, 0},
	}
	hub.BroadcastDrivingMove(a, &OutboundDrivingMoveMsg{
		Type: TypeMove, Mode: ModeDriving, CarID: "car_0",
		X: 108, Y: 0.02, Z: -38, Dents: severe,
	}, nil)
	hub.Unregister(a, "left")

	// New client B has NO h.users state yet -> MUST be rejected (H3).
	b := &Client{Username: "no_move_b", send: make(chan []byte, 32)}
	hub.Register(b)
	hub.RequestVehicleService(b, &ServiceRepairRequest{CarID: "car_0", Tow: true})
	snap := hub.Snapshot()
	if len(snap.AutoService.LockedCars) != 0 {
		t.Fatalf("expected pre-first-move client rejected, locked=%+v", snap.AutoService.LockedCars)
	}

	// Client B driving car_1 next to car_0 -> MUST be rejected (H3).
	hub.BroadcastDrivingMove(b, &OutboundDrivingMoveMsg{
		Type: TypeMove, Mode: ModeDriving, CarID: "car_1",
		X: 109, Y: 0.02, Z: -38,
	}, nil)
	hub.RequestVehicleService(b, &ServiceRepairRequest{CarID: "car_0", Tow: true})
	snap = hub.Snapshot()
	if len(snap.AutoService.LockedCars) != 0 {
		t.Fatalf("expected driver of another car rejected, locked=%+v", snap.AutoService.LockedCars)
	}
}

func TestAutoServiceHubZeroClientRecoveryAndIdleReconnectBaseline(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	hub := NewHub(ctx)
	defer hub.Stop()
	hub.SetSimAutoTick(false)

	// Client drives an immobilized wreck, then disconnects (0 clients online).
	c := &Client{Username: "abandoner", send: make(chan []byte, 32)}
	hub.Register(c)
	severe := [][]float64{
		{-1.15, 1.5, 1.0, 0.5, 0, 0.25, 0, 0},
		{1.15, 1.5, 1.0, 0.5, 0, 0.25, 0, 0},
	}
	hub.BroadcastDrivingMove(c, &OutboundDrivingMoveMsg{
		Type: TypeMove, Mode: ModeDriving, CarID: "car_2", // Forester spawnY = 0.13
		X: 204, Y: 0.13, Z: -142, Dents: severe,
	}, nil)
	hub.Unregister(c, "left")

	// Advance simulation > 5 minutes with ZERO clients connected.
	for i := 0; i < 60; i++ {
		hub.StepSimulation(6.0)
	}
	snap := hub.Snapshot()
	car2 := snap.Cars["car_2"]
	if len(car2.Dents) != 0 {
		t.Fatalf("expected car_2 auto-towed & repaired with 0 clients, dents=%+v", car2.Dents)
	}
	if math.Abs(car2.Y-0.13) > 1e-4 {
		t.Fatalf("expected Forester ground Y 0.13 preserved after service, got %.4f", car2.Y)
	}
	if len(snap.AutoService.LockedCars) != 0 {
		t.Fatalf("expected car_2 unlocked after auto-recovery, locked=%+v", snap.AutoService.LockedCars)
	}

	// Reconnecting client MUST receive an idle autoservice_state baseline (H1).
	reconn := &Client{Username: "reconn", send: make(chan []byte, 32)}
	hub.Register(reconn)
	sawIdleSvc := false
	timeout := time.After(time.Second)
	for !sawIdleSvc {
		select {
		case raw := <-reconn.send:
			var m map[string]any
			if err := msgpack.Unmarshal(raw, &m); err == nil && m["type"] == TypeAutoServiceState {
				locked, _ := m["locked_cars"].([]any)
				if len(locked) != 0 {
					t.Fatalf("expected empty locked_cars on idle baseline, got %+v", locked)
				}
				sawIdleSvc = true
			}
		case <-timeout:
			t.Fatal("timed out waiting for idle autoservice_state baseline on reconnect")
		}
	}
}

func TestAutoServiceExclusiveBayImprezaWheelsAndLargeStepSnapshots(t *testing.T) {
	// M3: Impreza WRX wheel X coordinates match GLB (±1.1375).
	imp := roadWheelsForCar("car_4")
	if math.Abs(imp[0].x+1.1375) > 1e-6 || math.Abs(imp[1].x-1.1375) > 1e-6 {
		t.Fatalf("expected impreza wheel X ±1.1375, got %+v", imp)
	}

	// H4: Tow truck arriving while bay is occupied must NOT place towed car inside bay center.
	am := NewAutoServiceManager()
	am.BayRepairDurationSec = 10.0
	am.TowLoadDurationSec = 0.2
	am.TowUnloadDurationSec = 0.2
	dent := [][]float64{{-1.15, 1.5, 1.0, 0.5, 0, 0.25, 0, 0}, {1.15, 1.5, 1.0, 0.5, 0, 0.25, 0, 0}}
	cars := map[string]*CarState{
		"car_0": {CarID: "car_0", X: 245, Y: 0.02, Z: -142, Dents: cloneVehicleDents(dent)},
		"car_3": {CarID: "car_3", X: 244, Y: 0.27, Z: -142, Dents: cloneVehicleDents(dent)},
	}
	am.EnqueueDriveInRepair(cars["car_0"])
	am.Step(0.1, nil, cars) // car_0 enters bay
	am.EnqueueTow(cars["car_3"], false)
	for i := 0; i < 60; i++ {
		am.Step(0.1, nil, cars)
		if am.truck.state == TowStateUnloading {
			break
		}
	}
	if am.truck.state != TowStateUnloading {
		t.Fatalf("expected tow truck waiting in unloading state, got %s", am.truck.state)
	}
	if math.Hypot(cars["car_3"].X-AutoServiceBayX, cars["car_3"].Z-AutoServiceBayZ) < 1.0 {
		t.Fatalf("expected towed car_3 kept off occupied bay center, got (%.2f,%.2f)", cars["car_3"].X, cars["car_3"].Z)
	}
	if math.Abs(cars["car_3"].Y-(TowTruckFlatbedDeckY+0.27)) > 1e-4 {
		t.Fatalf("expected Jimny flatbed Y %.4f, got %.4f", TowTruckFlatbedDeckY+0.27, cars["car_3"].Y)
	}

	// M1: 3-circle overlap rejects close longitudinal alignment (3.8m) while allowing side-by-side (6m).
	if !vehiclesOverlap(0, 0, 0, 0, 3.8, 0) {
		t.Fatal("expected vehicles 3.8m apart longitudinally to overlap")
	}
	if vehiclesOverlap(0, 0, 0, 6.0, 0, 0) {
		t.Fatal("expected vehicles 6.0m apart laterally to NOT overlap")
	}

	// Large-step transition snapshot caveat: single huge Step preserves distinct Repaired vs Parked poses.
	am2 := NewAutoServiceManager()
	am2.BayRepairDurationSec = 0.2
	cars2 := map[string]*CarState{
		"car_0": {CarID: "car_0", X: 245, Y: 0.02, Z: -142, Dents: cloneVehicleDents(dent)},
	}
	am2.EnqueueDriveInRepair(cars2["car_0"])
	out := am2.Step(30.0, nil, cars2)
	if len(out.RepairedCars) != 1 || len(out.ParkedCars) != 1 {
		t.Fatalf("expected both RepairedCars and ParkedCars snapshots, got repaired=%d parked=%d", len(out.RepairedCars), len(out.ParkedCars))
	}
	if math.Hypot(out.RepairedCars[0].X-AutoServiceBayX, out.RepairedCars[0].Z-AutoServiceBayZ) > 0.5 {
		t.Fatalf("expected repaired snapshot at bay center, got (%.2f,%.2f)", out.RepairedCars[0].X, out.RepairedCars[0].Z)
	}
	if math.Hypot(out.ParkedCars[0].X-autoServiceParkingSlots[0].x, out.ParkedCars[0].Z-autoServiceParkingSlots[0].z) > 0.5 {
		t.Fatalf("expected parked snapshot at slot 0, got (%.2f,%.2f)", out.ParkedCars[0].X, out.ParkedCars[0].Z)
	}
}
