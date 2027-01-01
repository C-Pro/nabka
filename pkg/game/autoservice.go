package game

import (
	"math"
	"sort"
	"strings"
)

// AutoService «Автосервис Темп» shared coordinates, timing, and pricing constants.
const (
	AutoServiceID           = "autoservice_temp"
	TowTruckID              = "tow_truck_0"
	AutoServiceBuildingX    = 252.0
	AutoServiceBuildingZ    = -142.0
	AutoServiceBayX         = 250.5
	AutoServiceBayY         = 0.02
	AutoServiceBayZ         = -142.0
	AutoServiceZoneX        = 246.0
	AutoServiceZoneZ        = -142.0
	AutoServiceZoneRadius   = 14.0
	AutoServiceExitX        = 240.0
	AutoServiceExitZ        = -135.0
	AutoServiceExitYaw      = math.Pi
	AutoServiceDoorClearX   = 242.0
	TowTruckHomeX           = 234.0
	TowTruckHomeY           = 0.02
	TowTruckHomeZ           = -154.5
	TowTruckHomeYaw         = -math.Pi / 2
	TowTruckFlatbedOffset   = -1.3
	TowTruckFlatbedY        = 0.95
	TowTruckFlatbedDeckY    = 0.9375
	TowTruckRadius          = 1.5
	AutoServiceStagingX     = 240.0
	AutoServiceStagingZ     = -149.0
	TowTruckCruiseSpeed     = 11.0
	TowTruckApproachSpeed   = 5.5
	ExitingCarSpeed         = 5.0
	ParkingClearanceRadius  = 3.6
	ParkingCircleAxle       = 1.25
	ParkingCircleRadius     = 1.15
	ParkingCircleMargin     = 0.35
	ImmobilizeTotalThresh   = 0.92
	ImmobilizeWheelCount    = 2
	MinRepairCost           = int64(10000)
	MaxRepairCost           = int64(100000)
	TowServiceFee           = int64(5000)
	DefaultAbandonedTowSec  = 300.0
	DefaultBayRepairSec     = 3.5
	DefaultTowLoadSec       = 2.0
	DefaultTowUnloadSec     = 1.5
	AutoServicePlayerTowMax = 12.0
)

// Tow truck states.
const (
	TowStateIdle          = "idle"
	TowStateEnRoute       = "en_route"
	TowStateLoading       = "loading"
	TowStateReturning     = "returning"
	TowStateUnloading     = "unloading"
	TowStateReturningHome = "returning_home"
)

// Active service car phases.
const (
	ServicePhaseQueued    = "queued"
	ServicePhaseTowing    = "towing"
	ServicePhaseRepairing = "repairing"
	ServicePhaseExiting   = "exiting"
)

type wheelPos2D struct {
	x float64
	z float64
}

type parkingSlot struct {
	x   float64
	z   float64
	yaw float64
}

var defaultRoadWheels = []wheelPos2D{
	{-1.15, 1.5},
	{1.15, 1.5},
	{-1.15, -1.5},
	{1.15, -1.5},
}

var roadsterRoadWheels = []wheelPos2D{
	{-1.075, 1.35},
	{1.075, 1.35},
	{-1.075, -1.35},
	{1.075, -1.35},
}

// Jimny excludes rear-mounted spare wheel_0 and uses road wheels 1..4.
var jimnyRoadWheels = []wheelPos2D{
	{1.15, 1.5},
	{-1.15, -1.5},
	{1.15, -1.5},
	{-1.1625, 1.4375},
}

// Impreza WRX GLB uses wheel X coordinates ±1.1375.
var imprezaRoadWheels = []wheelPos2D{
	{-1.1375, 1.5},
	{1.1375, 1.5},
	{-1.1375, -1.5},
	{1.1375, -1.5},
}

var autoServiceParkingSlots = []parkingSlot{
	// Primary courtyard row (north edge)
	{234.0, -129.5, 0},
	{228.0, -129.5, 0},
	{222.0, -129.5, 0},
	{216.0, -129.5, 0},
	{210.0, -129.5, 0},
	{204.0, -129.5, 0},
	// Overflow row 2
	{234.0, -135.5, 0},
	{228.0, -135.5, 0},
	{222.0, -135.5, 0},
	{216.0, -135.5, 0},
	{210.0, -135.5, 0},
	{204.0, -135.5, 0},
	// Overflow row 3 (south side)
	{222.0, -151.5, 0},
	{216.0, -151.5, 0},
	{210.0, -151.5, 0},
	{204.0, -151.5, 0},
}

func roadWheelsForCar(carID string) []wheelPos2D {
	switch carID {
	case "car_1":
		return roadsterRoadWheels
	case "car_3":
		return jimnyRoadWheels
	case "car_4":
		return imprezaRoadWheels
	default:
		return defaultRoadWheels
	}
}

func clampF(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// ComputeVehicleDamageTotal matches static/js/vehicle-damage.js severity calculation.
func ComputeVehicleDamageTotal(dents [][]float64) float64 {
	if len(dents) == 0 {
		return 0
	}
	total := 0.0
	for _, d := range dents {
		if len(d) < 5 {
			continue
		}
		depth := d[3]
		bend := d[4]
		if !IsFinite(depth) {
			depth = 0
		}
		if !IsFinite(bend) {
			bend = 0
		}
		total += clampF((depth/0.6)*0.55+(math.Abs(bend)/1.15)*0.45, 0, 1)
	}
	if total > 1 {
		return 1
	}
	return total
}

// CountDetachedRoadWheels matches static/js/vehicle-damage.js wheel detachment logic.
func CountDetachedRoadWheels(carID string, dents [][]float64) int {
	if len(dents) == 0 {
		return 0
	}
	wheels := roadWheelsForCar(carID)
	lost := make([]bool, len(wheels))
	for _, d := range dents {
		if len(d) < 4 || !IsFinite(d[3]) || d[3] < 0.4 {
			continue
		}
		dx, dz, r := d[0], d[1], d[2]
		if !IsFinite(dx) || !IsFinite(dz) || !IsFinite(r) {
			continue
		}
		thresh := r * 0.95
		for i, w := range wheels {
			if lost[i] {
				continue
			}
			if math.Hypot(w.x-dx, w.z-dz) <= thresh {
				lost[i] = true
			}
		}
	}
	count := 0
	for _, l := range lost {
		if l {
			count++
		}
	}
	return count
}

// IsVehicleImmobilized reports whether a car is broken beyond mobility.
func IsVehicleImmobilized(carID string, dents [][]float64) bool {
	if len(dents) == 0 {
		return false
	}
	if CountDetachedRoadWheels(carID, dents) >= ImmobilizeWheelCount {
		return true
	}
	return ComputeVehicleDamageTotal(dents) >= ImmobilizeTotalThresh
}

// ComputeRepairCost returns 0 for undamaged cars, otherwise 10000..100000 RUB rounded to 500.
func ComputeRepairCost(dents [][]float64) int64 {
	if len(dents) == 0 {
		return 0
	}
	total := ComputeVehicleDamageTotal(dents)
	raw := float64(MinRepairCost) + float64(MaxRepairCost-MinRepairCost)*total
	rounded := int64(math.Round(raw/500.0)) * 500
	if rounded < MinRepairCost {
		return MinRepairCost
	}
	if rounded > MaxRepairCost {
		return MaxRepairCost
	}
	return rounded
}

// --- Road-network graph for tow truck routing ---

type roadNode struct {
	x float64
	z float64
}

var towRoadNodes = []roadNode{
	// Avenue x=23 (Naberezhnaya)
	{23, -150}, // 0
	{23, -80},  // 1
	{23, -38},  // 2
	{23, 82},   // 3
	{23, 132},  // 4
	// Avenue x=108 (Pogranichnaya)
	{108, -150}, // 5
	{108, -80},  // 6
	{108, -38},  // 7
	{108, 82},   // 8
	{108, 132},  // 9
	// Avenue x=175 (1-ya Morskaya)
	{175, -150}, // 10
	{175, -142}, // 11
	{175, -80},  // 12
	{175, -38},  // 13
	{175, 82},   // 14
	{175, 132},  // 15
	// AutoService courtyard & approach
	{204, -142}, // 16
	{228, -142}, // 17
	{228, -154}, // 18
	// East road extensions
	{210, 132}, // 19
	{238, -38}, // 20
}

var towRoadEdges = [][2]int{
	// N-S avenues (excluding x=175 Dynamo Stadium segment)
	{0, 1}, {1, 2}, {2, 3}, {3, 4},
	{5, 6}, {6, 7}, {7, 8}, {8, 9},
	{10, 11}, {11, 12}, {12, 13}, {14, 15},
	// E-W cross streets (north perimeter on z=-150 avoids fortress_museum; excluding Ocean Cinema segment)
	{0, 5}, {5, 10},
	{1, 6}, {6, 12},
	{2, 7}, {7, 13}, {13, 20},
	{3, 8}, {8, 14},
	{4, 9}, {15, 19},
	// Service apron
	{11, 16}, {16, 17}, {17, 18},
}

func nearestRoadNode(x, z float64, colliders []worldCollider) int {
	bestClear := -1
	bestClearDist := math.Inf(1)
	bestAny := 0
	bestAnyDist := math.Inf(1)
	for i, n := range towRoadNodes {
		d := math.Hypot(n.x-x, n.z-z)
		if d < bestAnyDist {
			bestAnyDist = d
			bestAny = i
		}
		if d < bestClearDist && segmentClearOfWorldColliders(x, z, n.x, n.z, TowTruckRadius, colliders) {
			bestClearDist = d
			bestClear = i
		}
	}
	if bestClear >= 0 {
		return bestClear
	}
	return bestAny
}

func planTowRoute(startX, startZ, goalX, goalZ float64, colliders []worldCollider) []waypoint2D {
	// Direct path only when very close AND clear of world colliders.
	if math.Hypot(goalX-startX, goalZ-startZ) <= 22.0 &&
		segmentClearOfWorldColliders(startX, startZ, goalX, goalZ, TowTruckRadius, colliders) {
		return []waypoint2D{{goalX, goalZ}}
	}
	startIdx := nearestRoadNode(startX, startZ, colliders)
	goalIdx := nearestRoadNode(goalX, goalZ, colliders)

	n := len(towRoadNodes)
	adj := make([][]int, n)
	for _, e := range towRoadEdges {
		adj[e[0]] = append(adj[e[0]], e[1])
		adj[e[1]] = append(adj[e[1]], e[0])
	}

	dist := make([]float64, n)
	prev := make([]int, n)
	used := make([]bool, n)
	for i := range dist {
		dist[i] = math.Inf(1)
		prev[i] = -1
	}
	dist[startIdx] = 0

	for step := 0; step < n; step++ {
		u := -1
		best := math.Inf(1)
		for i := 0; i < n; i++ {
			if !used[i] && dist[i] < best {
				best = dist[i]
				u = i
			}
		}
		if u < 0 || u == goalIdx {
			break
		}
		used[u] = true
		for _, v := range adj[u] {
			w := math.Hypot(towRoadNodes[v].x-towRoadNodes[u].x, towRoadNodes[v].z-towRoadNodes[u].z)
			if dist[u]+w < dist[v] {
				dist[v] = dist[u] + w
				prev[v] = u
			}
		}
	}

	var rev []waypoint2D
	for cur := goalIdx; cur != -1; cur = prev[cur] {
		rev = append(rev, waypoint2D{towRoadNodes[cur].x, towRoadNodes[cur].z})
		if cur == startIdx {
			break
		}
	}
	route := make([]waypoint2D, 0, len(rev)+1)
	for i := len(rev) - 1; i >= 0; i-- {
		route = append(route, rev[i])
	}
	// Append final goal point if distinct from last road node.
	if len(route) == 0 || math.Hypot(goalX-route[len(route)-1].x, goalZ-route[len(route)-1].z) > 1.0 {
		route = append(route, waypoint2D{goalX, goalZ})
	}
	return route
}

// --- Domain manager ---

type towJob struct {
	carID  string
	auto   bool
	target waypoint2D
}

type exitingCar struct {
	carID     string
	slot      parkingSlot
	waypoints []waypoint2D
	wpIdx     int
	yaw       float64
	x, z      float64
}

type towTruckState struct {
	id          string
	x, y, z     float64
	yaw         float64
	speed       float64
	state       string
	targetCarID string
	beacon      bool
	waypoints   []waypoint2D
	wpIdx       int
	timer       float64
}

// AutoServiceStepOutput collects authoritative events emitted by AutoServiceManager.Step.
// RepairedCars and ParkedCars preserve immutable transition snapshots so large simulation
// steps never lose intermediate exiting poses.
type AutoServiceStepOutput struct {
	StateChanged bool
	RepairedCars []CarState
	ParkedCars   []CarState
	AutoTowed    []string
}

func cloneCarStateSnapshot(car *CarState) CarState {
	cp := *car
	cp.Dents = cloneVehicleDents(car.Dents)
	return cp
}

// AutoServiceManager owns authoritative tow-truck dispatch, bay repair, 5-minute
// abandoned wreck recovery, and post-repair parking slot allocation.
type AutoServiceManager struct {
	AbandonedTowDelaySec float64
	BayRepairDurationSec float64
	TowLoadDurationSec   float64
	TowUnloadDurationSec float64

	worldCfg           worldMapConfig
	simTimeSec         float64
	truck              towTruckState
	towQueue           []towJob
	bayQueue           []string
	bayCarID           string
	bayTimer           float64
	bayRepairedEmitted bool
	exitingCars        []*exitingCar
	abandonedSince     map[string]float64
	lockedCars         map[string]string // carID -> phase
	dirty              bool
	broadcastAccum     float64
	lastBroadcastAt    float64
}

// NewAutoServiceManager initializes an idle tow truck at «Автосервис Темп».
func NewAutoServiceManager() *AutoServiceManager {
	return NewAutoServiceManagerWithWorld(loadWorldMapConfig())
}

// NewAutoServiceManagerWithWorld initializes AutoService using the shared world configuration.
func NewAutoServiceManagerWithWorld(cfg worldMapConfig) *AutoServiceManager {
	if cfg.vehicleGroundY == nil {
		cfg.vehicleGroundY = make(map[string]float64)
	}
	return &AutoServiceManager{
		AbandonedTowDelaySec: DefaultAbandonedTowSec,
		BayRepairDurationSec: DefaultBayRepairSec,
		TowLoadDurationSec:   DefaultTowLoadSec,
		TowUnloadDurationSec: DefaultTowUnloadSec,
		worldCfg:             cfg,
		truck: towTruckState{
			id:    TowTruckID,
			x:     TowTruckHomeX,
			y:     TowTruckHomeY,
			z:     TowTruckHomeZ,
			yaw:   TowTruckHomeYaw,
			state: TowStateIdle,
		},
		abandonedSince: make(map[string]float64),
		lockedCars:     make(map[string]string),
	}
}

func (am *AutoServiceManager) groundYForCar(carID string) float64 {
	if am != nil && am.worldCfg.vehicleGroundY != nil {
		if y, ok := am.worldCfg.vehicleGroundY[carID]; ok && IsFinite(y) {
			return y
		}
	}
	return AutoServiceBayY
}

// IsCarLocked reports whether a car is currently under AutoService control.
func (am *AutoServiceManager) IsCarLocked(carID string) bool {
	if am == nil || carID == "" {
		return false
	}
	_, ok := am.lockedCars[carID]
	return ok
}

// LockedCarIDs returns a sorted slice of currently locked car IDs.
func (am *AutoServiceManager) LockedCarIDs() []string {
	out := make([]string, 0, len(am.lockedCars))
	for cid := range am.lockedCars {
		out = append(out, cid)
	}
	sort.Strings(out)
	return out
}

// IsActive reports whether any tow, repair, queue, or exit animation is in progress.
func (am *AutoServiceManager) IsActive() bool {
	return am.truck.state != TowStateIdle ||
		len(am.towQueue) > 0 ||
		len(am.bayQueue) > 0 ||
		am.bayCarID != "" ||
		len(am.exitingCars) > 0
}

// EnqueueDriveInRepair locks a car at the service bay and schedules immediate bay repair.
func (am *AutoServiceManager) EnqueueDriveInRepair(car *CarState) bool {
	if car == nil || car.CarID == "" || am.IsCarLocked(car.CarID) {
		return false
	}
	car.Driver = ""
	car.Speed = 0
	car.VX, car.VZ, car.YawRate = 0, 0, 0
	car.Drift = false
	delete(am.abandonedSince, car.CarID)
	// Stage queued drive-in cars clear of the bay exit corridor when the bay is busy.
	if (am.bayCarID != "" || am.isBayDoorBlocked() || len(am.bayQueue) > 0) &&
		car.X >= AutoServiceDoorClearX && math.Abs(car.Z-AutoServiceBayZ) < 4.5 {
		car.X = AutoServiceStagingX
		car.Y = am.groundYForCar(car.CarID)
		car.Z = AutoServiceStagingZ
		car.Yaw = 0
	}
	am.bayQueue = append(am.bayQueue, car.CarID)
	am.lockedCars[car.CarID] = ServicePhaseQueued
	am.dirty = true
	return true
}

// EnqueueTow locks an immobilized car and dispatches (or queues) the tow truck.
func (am *AutoServiceManager) EnqueueTow(car *CarState, auto bool) bool {
	if car == nil || car.CarID == "" || am.IsCarLocked(car.CarID) {
		return false
	}
	car.Driver = ""
	car.Speed = 0
	car.VX, car.VZ, car.YawRate = 0, 0, 0
	car.Drift = false
	delete(am.abandonedSince, car.CarID)
	am.towQueue = append(am.towQueue, towJob{
		carID:  car.CarID,
		auto:   auto,
		target: waypoint2D{car.X, car.Z},
	})
	am.lockedCars[car.CarID] = ServicePhaseQueued
	am.dirty = true
	return true
}

func (am *AutoServiceManager) isBayDoorBlocked() bool {
	for _, ex := range am.exitingCars {
		if ex.x >= AutoServiceDoorClearX {
			return true
		}
	}
	return false
}

func vehiclesOverlap(x1, z1, yaw1, x2, z2, yaw2 float64) bool {
	s1, c1 := math.Sin(yaw1), math.Cos(yaw1)
	s2, c2 := math.Sin(yaw2), math.Cos(yaw2)
	minDist := 2*ParkingCircleRadius + ParkingCircleMargin
	minDistSq := minDist * minDist
	offsets := [3]float64{-ParkingCircleAxle, 0, ParkingCircleAxle}
	for _, o1 := range offsets {
		ax := x1 + s1*o1
		az := z1 + c1*o1
		for _, o2 := range offsets {
			bx := x2 + s2*o2
			bz := z2 + c2*o2
			dx := ax - bx
			dz := az - bz
			if dx*dx+dz*dz < minDistSq {
				return true
			}
		}
	}
	return false
}

func (am *AutoServiceManager) isSlotFree(s parkingSlot, cars map[string]*CarState, excludeCarID string) bool {
	for _, ex := range am.exitingCars {
		if ex.carID == excludeCarID {
			continue
		}
		if vehiclesOverlap(ex.slot.x, ex.slot.z, ex.slot.yaw, s.x, s.z, s.yaw) {
			return false
		}
	}
	for cid, c := range cars {
		if c == nil || cid == excludeCarID {
			continue
		}
		if vehiclesOverlap(c.X, c.Z, c.Yaw, s.x, s.z, s.yaw) {
			return false
		}
	}
	return true
}

func (am *AutoServiceManager) allocateParkingSlot(cars map[string]*CarState, excludeCarID string) (parkingSlot, bool) {
	for _, slot := range autoServiceParkingSlots {
		if am.isSlotFree(slot, cars, excludeCarID) {
			return slot, true
		}
	}
	return parkingSlot{}, false
}

func moveTowards(x, z, yaw, tx, tz, speed, dt float64) (nx, nz, nyaw float64, arrived bool) {
	dx := tx - x
	dz := tz - z
	dist := math.Hypot(dx, dz)
	if dist <= 0.25 {
		return tx, tz, yaw, true
	}
	desiredYaw := math.Atan2(dx, dz)
	diff := math.Atan2(math.Sin(desiredYaw-yaw), math.Cos(desiredYaw-yaw))
	maxTurn := 3.5 * dt
	if math.Abs(diff) <= maxTurn {
		nyaw = desiredYaw
	} else {
		nyaw = yaw + math.Copysign(maxTurn, diff)
	}
	nyaw = NormalizeYaw(nyaw)

	step := speed * dt
	if step >= dist {
		return tx, tz, desiredYaw, true
	}
	return x + (dx/dist)*step, z + (dz/dist)*step, nyaw, false
}

// Step advances the tow truck, abandoned-wreck monitor, bay repairs, and autonomous exits.
func (am *AutoServiceManager) Step(dt float64, users map[string]*UserState, cars map[string]*CarState) AutoServiceStepOutput {
	var out AutoServiceStepOutput
	if dt <= 0 || !IsFinite(dt) {
		return out
	}

	remaining := dt
	for remaining > 1e-6 {
		stepDt := math.Min(0.05, remaining)
		am.stepTick(stepDt, cars, &out)
		remaining -= stepDt
	}

	am.broadcastAccum += dt
	if am.dirty || (am.IsActive() && am.broadcastAccum >= 0.1) {
		out.StateChanged = true
		am.dirty = false
		am.broadcastAccum = 0
		am.lastBroadcastAt = am.simTimeSec
	}
	return out
}

func (am *AutoServiceManager) stepTick(dt float64, cars map[string]*CarState, out *AutoServiceStepOutput) {
	am.simTimeSec += dt

	// 1. Monitor abandoned immobilized cars (runs even when 0 users are online).
	carIDs := make([]string, 0, len(cars))
	for cid := range cars {
		if strings.HasPrefix(cid, "police_car") || strings.HasPrefix(cid, "tow_truck") {
			continue
		}
		carIDs = append(carIDs, cid)
	}
	sort.Strings(carIDs)

	for _, cid := range carIDs {
		car := cars[cid]
		if car == nil || am.IsCarLocked(cid) || car.Driver != "" || !IsVehicleImmobilized(cid, car.Dents) {
			delete(am.abandonedSince, cid)
			continue
		}
		since, tracked := am.abandonedSince[cid]
		if !tracked {
			am.abandonedSince[cid] = am.simTimeSec
			continue
		}
		if am.simTimeSec-since >= am.AbandonedTowDelaySec {
			if am.EnqueueTow(car, true) {
				out.AutoTowed = append(out.AutoTowed, cid)
			}
		}
	}
	// Drop stale entries for removed cars.
	for cid := range am.abandonedSince {
		if _, exists := cars[cid]; !exists {
			delete(am.abandonedSince, cid)
		}
	}

	// 2. Step tow truck state machine.
	am.stepTowTruck(dt, cars)

	// 3. Step bay repair & queueing.
	am.stepBay(dt, cars, out)

	// 4. Step autonomously exiting cars toward their allocated parking slots.
	am.stepExitingCars(dt, cars, out)
}

func (am *AutoServiceManager) stepTowTruck(dt float64, cars map[string]*CarState) {
	t := &am.truck
	switch t.state {
	case TowStateIdle:
		t.speed = 0
		t.beacon = false
		if len(am.towQueue) > 0 {
			job := am.towQueue[0]
			am.towQueue = am.towQueue[1:]
			t.targetCarID = job.carID
			t.beacon = true
			if car := cars[job.carID]; car != nil {
				job.target = waypoint2D{car.X, car.Z}
			}
			t.waypoints = planTowRoute(t.x, t.z, job.target.x, job.target.z, am.worldCfg.colliders)
			t.wpIdx = 0
			t.state = TowStateEnRoute
			am.dirty = true
		}

	case TowStateEnRoute:
		t.beacon = true
		if car := cars[t.targetCarID]; car == nil {
			t.targetCarID = ""
			t.waypoints = planTowRoute(t.x, t.z, TowTruckHomeX, TowTruckHomeZ, am.worldCfg.colliders)
			t.wpIdx = 0
			t.state = TowStateReturningHome
			am.dirty = true
			return
		}
		if t.wpIdx >= len(t.waypoints) {
			t.state = TowStateLoading
			t.timer = am.TowLoadDurationSec
			t.speed = 0
			am.lockedCars[t.targetCarID] = ServicePhaseTowing
			am.dirty = true
			return
		}
		wp := t.waypoints[t.wpIdx]
		spd := TowTruckCruiseSpeed
		if t.wpIdx == len(t.waypoints)-1 {
			spd = TowTruckApproachSpeed
		}
		nx, nz, nyaw, arrived := moveTowards(t.x, t.z, t.yaw, wp.x, wp.z, spd, dt)
		t.x, t.z, t.yaw, t.speed = nx, nz, nyaw, spd
		if arrived {
			t.wpIdx++
		}

	case TowStateLoading:
		t.beacon = true
		t.speed = 0
		t.timer -= dt
		if t.timer <= 0 {
			t.waypoints = planTowRoute(t.x, t.z, AutoServiceBayX-6.5, AutoServiceBayZ, am.worldCfg.colliders)
			t.wpIdx = 0
			t.state = TowStateReturning
			am.dirty = true
		}

	case TowStateReturning:
		t.beacon = true
		if t.wpIdx < len(t.waypoints) {
			wp := t.waypoints[t.wpIdx]
			spd := TowTruckCruiseSpeed
			if t.wpIdx == len(t.waypoints)-1 {
				spd = TowTruckApproachSpeed
			}
			nx, nz, nyaw, arrived := moveTowards(t.x, t.z, t.yaw, wp.x, wp.z, spd, dt)
			t.x, t.z, t.yaw, t.speed = nx, nz, nyaw, spd
			if arrived {
				t.wpIdx++
			}
		} else {
			t.speed = 0
			t.state = TowStateUnloading
			t.timer = am.TowUnloadDurationSec
			am.dirty = true
		}
		// Carry towed vehicle on flatbed deck.
		if car := cars[t.targetCarID]; car != nil {
			car.X = t.x + math.Sin(t.yaw)*TowTruckFlatbedOffset
			car.Y = TowTruckFlatbedDeckY + am.groundYForCar(car.CarID)
			car.Z = t.z + math.Cos(t.yaw)*TowTruckFlatbedOffset
			car.Yaw = t.yaw
			car.Speed = 0
			car.VX, car.VZ, car.YawRate = 0, 0, 0
			car.Driver = ""
		}

	case TowStateUnloading:
		t.beacon = true
		t.speed = 0
		if t.timer > 0 {
			t.timer -= dt
		}
		// Keep payload on the flatbed until timer expires AND the bay/entrance are completely clear.
		if car := cars[t.targetCarID]; car != nil {
			car.X = t.x + math.Sin(t.yaw)*TowTruckFlatbedOffset
			car.Y = TowTruckFlatbedDeckY + am.groundYForCar(car.CarID)
			car.Z = t.z + math.Cos(t.yaw)*TowTruckFlatbedOffset
			car.Yaw = t.yaw
			car.Speed = 0
			car.VX, car.VZ, car.YawRate = 0, 0, 0
			car.Driver = ""
		}
		if t.timer <= 0 && am.bayCarID == "" && !am.isBayDoorBlocked() && len(am.bayQueue) == 0 {
			cid := t.targetCarID
			t.targetCarID = ""
			if car := cars[cid]; car != nil {
				car.Speed = 0
				car.VX, car.VZ, car.YawRate = 0, 0, 0
				car.Driver = ""
				// Enqueue at front so stepBay remains the sole owner of bay-center placement.
				am.bayQueue = append([]string{cid}, am.bayQueue...)
				am.lockedCars[cid] = ServicePhaseQueued
			} else {
				delete(am.lockedCars, cid)
			}
			if len(am.towQueue) > 0 {
				job := am.towQueue[0]
				am.towQueue = am.towQueue[1:]
				t.targetCarID = job.carID
				if car := cars[job.carID]; car != nil {
					job.target = waypoint2D{car.X, car.Z}
				}
				t.waypoints = planTowRoute(t.x, t.z, job.target.x, job.target.z, am.worldCfg.colliders)
				t.wpIdx = 0
				t.state = TowStateEnRoute
			} else {
				t.waypoints = []waypoint2D{{TowTruckHomeX, TowTruckHomeZ}}
				t.wpIdx = 0
				t.state = TowStateReturningHome
			}
			am.dirty = true
		}

	case TowStateReturningHome:
		t.beacon = false
		if len(am.towQueue) > 0 {
			job := am.towQueue[0]
			am.towQueue = am.towQueue[1:]
			t.targetCarID = job.carID
			t.beacon = true
			if car := cars[job.carID]; car != nil {
				job.target = waypoint2D{car.X, car.Z}
			}
			t.waypoints = planTowRoute(t.x, t.z, job.target.x, job.target.z, am.worldCfg.colliders)
			t.wpIdx = 0
			t.state = TowStateEnRoute
			am.dirty = true
			return
		}
		if t.wpIdx >= len(t.waypoints) {
			t.x, t.y, t.z, t.yaw, t.speed = TowTruckHomeX, TowTruckHomeY, TowTruckHomeZ, TowTruckHomeYaw, 0
			t.state = TowStateIdle
			am.dirty = true
			return
		}
		wp := t.waypoints[t.wpIdx]
		nx, nz, nyaw, arrived := moveTowards(t.x, t.z, t.yaw, wp.x, wp.z, TowTruckApproachSpeed, dt)
		t.x, t.z, t.yaw, t.speed = nx, nz, nyaw, TowTruckApproachSpeed
		if arrived {
			t.wpIdx++
		}
	}
}

func (am *AutoServiceManager) stepBay(dt float64, cars map[string]*CarState, out *AutoServiceStepOutput) {
	if am.bayCarID == "" {
		if len(am.bayQueue) == 0 || am.isBayDoorBlocked() {
			return
		}
		cid := am.bayQueue[0]
		am.bayQueue = am.bayQueue[1:]
		car := cars[cid]
		if car == nil {
			delete(am.lockedCars, cid)
			am.dirty = true
			return
		}
		am.bayCarID = cid
		am.bayTimer = am.BayRepairDurationSec
		am.bayRepairedEmitted = false
		am.lockedCars[cid] = ServicePhaseRepairing
		car.X = AutoServiceBayX
		car.Y = am.groundYForCar(cid)
		car.Z = AutoServiceBayZ
		car.Yaw = -math.Pi / 2
		car.Speed = 0
		car.VX, car.VZ, car.YawRate = 0, 0, 0
		car.Driver = ""
		am.dirty = true
		return
	}

	if am.bayTimer > 0 {
		am.bayTimer -= dt
		if am.bayTimer > 0 {
			return
		}
	}

	cid := am.bayCarID
	car := cars[cid]
	if car == nil {
		am.bayCarID = ""
		am.bayRepairedEmitted = false
		delete(am.lockedCars, cid)
		am.dirty = true
		return
	}

	// Repair completes: clear all dents immediately and emit snapshot once.
	car.Dents = nil
	if !am.bayRepairedEmitted {
		am.bayRepairedEmitted = true
		out.RepairedCars = append(out.RepairedCars, cloneCarStateSnapshot(car))
	}

	slot, ok := am.allocateParkingSlot(cars, cid)
	if !ok {
		// All parking slots are occupied; keep car cleanly repaired inside the bay until one opens.
		return
	}

	am.bayCarID = ""
	am.bayRepairedEmitted = false
	am.exitingCars = append(am.exitingCars, &exitingCar{
		carID: cid,
		slot:  slot,
		x:     AutoServiceBayX,
		z:     AutoServiceBayZ,
		yaw:   -math.Pi / 2,
		waypoints: []waypoint2D{
			{slot.x, AutoServiceBayZ},
			{slot.x, slot.z},
		},
		wpIdx: 0,
	})
	am.lockedCars[cid] = ServicePhaseExiting
	am.dirty = true
}

func (am *AutoServiceManager) stepExitingCars(dt float64, cars map[string]*CarState, out *AutoServiceStepOutput) {
	kept := am.exitingCars[:0]
	for _, ex := range am.exitingCars {
		car := cars[ex.carID]
		if car == nil {
			delete(am.lockedCars, ex.carID)
			am.dirty = true
			continue
		}
		groundY := am.groundYForCar(ex.carID)
		if ex.wpIdx < len(ex.waypoints) {
			wp := ex.waypoints[ex.wpIdx]
			nx, nz, nyaw, arrived := moveTowards(ex.x, ex.z, ex.yaw, wp.x, wp.z, ExitingCarSpeed, dt)
			ex.x, ex.z, ex.yaw = nx, nz, nyaw
			car.X = nx
			car.Y = groundY
			car.Z = nz
			car.Yaw = nyaw
			car.Speed = ExitingCarSpeed
			car.VX = math.Sin(nyaw) * ExitingCarSpeed
			car.VZ = math.Cos(nyaw) * ExitingCarSpeed
			car.Driver = ""
			if arrived {
				ex.wpIdx++
			}
			kept = append(kept, ex)
			continue
		}
		// Recheck reserved parking slot on arrival in case another player parked there mid-exit.
		if !am.isSlotFree(ex.slot, cars, ex.carID) {
			if newSlot, ok := am.allocateParkingSlot(cars, ex.carID); ok {
				ex.slot = newSlot
				ex.waypoints = []waypoint2D{{newSlot.x, newSlot.z}}
				ex.wpIdx = 0
				am.dirty = true
			} else {
				car.Speed = 0
				car.VX, car.VZ, car.YawRate = 0, 0, 0
			}
			kept = append(kept, ex)
			continue
		}
		// Final parking alignment!
		car.X = ex.slot.x
		car.Y = groundY
		car.Z = ex.slot.z
		car.Yaw = ex.slot.yaw
		car.Speed = 0
		car.VX, car.VZ, car.YawRate = 0, 0, 0
		car.Drift = false
		car.Driver = ""
		car.Dents = nil
		delete(am.lockedCars, ex.carID)
		out.ParkedCars = append(out.ParkedCars, cloneCarStateSnapshot(car))
		am.dirty = true
	}
	am.exitingCars = kept
}

// Snapshot returns an immutable snapshot for inspection/tests.
func (am *AutoServiceManager) Snapshot(cars map[string]*CarState) AutoServiceSnapshot {
	snap := AutoServiceSnapshot{
		TowTruck: TowTruckSnapshot{
			ID:          am.truck.id,
			X:           am.truck.x,
			Y:           am.truck.y,
			Z:           am.truck.z,
			Yaw:         am.truck.yaw,
			Speed:       am.truck.speed,
			State:       am.truck.state,
			TargetCarID: am.truck.targetCarID,
			Beacon:      am.truck.beacon,
		},
		ActiveCars: make([]AutoServiceActiveCar, 0, len(am.lockedCars)),
		LockedCars: am.LockedCarIDs(),
		QueueLen:   len(am.towQueue) + len(am.bayQueue),
	}
	for _, cid := range snap.LockedCars {
		ac := AutoServiceActiveCar{
			CarID: cid,
			Phase: am.lockedCars[cid],
		}
		if c := cars[cid]; c != nil {
			ac.X = c.X
			ac.Y = c.Y
			ac.Z = c.Z
			ac.Yaw = c.Yaw
			ac.Speed = c.Speed
		}
		snap.ActiveCars = append(snap.ActiveCars, ac)
	}
	return snap
}

// StateMsg builds the outbound wire message for autoservice_state broadcasts.
func (am *AutoServiceManager) StateMsg(seq uint64, cars map[string]*CarState) OutboundAutoServiceStateMsg {
	snap := am.Snapshot(cars)
	return OutboundAutoServiceStateMsg{
		Type:       TypeAutoServiceState,
		Sequence:   seq,
		TowTruck:   snap.TowTruck,
		ActiveCars: snap.ActiveCars,
		LockedCars: snap.LockedCars,
		QueueLen:   snap.QueueLen,
	}
}
