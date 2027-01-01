import { describe, test, expect } from 'bun:test';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
    sanitizeDents,
    getVehicleDamageEffects,
    isVehicleImmobilized,
    getVehicleRepairQuote,
    MIN_REPAIR_COST,
    MAX_REPAIR_COST,
    TOW_SERVICE_FEE
} from '../js/vehicle-damage.js';
import {
    computeWorldColliderFromEntity,
    resolveVehicleWorldCollision,
    CAR_SPECS
} from '../js/physics.js';
import {
    createGameState,
    applyAutoServiceStateSnapshot,
    resetAutoServiceState
} from '../js/state.js';
import {
    updateAutoServiceBanner,
    getActiveAutoServiceOffer
} from '../js/ui.js';
import { GAME_STATE } from '../js/state.js';
import { replicateAutoServiceState, updateAutoServiceEntities, clearAutoServiceEntities } from '../js/entities.js';
import { MultiplayerClient } from '../js/network.js';
import { World } from '../js/world.js';
import worldMap from '../data/world_map.json';

function makeCar(overrides = {}) {
    return {
        id: 'car_0',
        x: 0,
        y: 0.02,
        z: 0,
        yaw: 0,
        vx: 0,
        vz: 0,
        speed: 0,
        yawRate: 0,
        mass: 1450,
        inertia: 3400,
        width: 2.3,
        length: 4.8,
        axleOffset: CAR_SPECS.axleOffset,
        collisionRadius: CAR_SPECS.collisionRadius,
        dents: [],
        ...overrides
    };
}

describe('Автосервис «Темп» damage, pricing, colliders & state', () => {
    test('pricing spans 10,000..100,000 RUB and tow adds 5,000 RUB surcharge', () => {
        const clean = makeCar();
        expect(getVehicleRepairQuote(clean).damaged).toBe(false);
        expect(getVehicleRepairQuote(clean).repairCost).toBe(0);
        expect(isVehicleImmobilized(clean)).toBe(false);

        const light = makeCar({ dents: sanitizeDents([[0, 1.8, 0.8, 0.12, 0, 0, 0, -1]]) });
        const qLight = getVehicleRepairQuote(light);
        expect(qLight.damaged).toBe(true);
        expect(qLight.immobilized).toBe(false);
        expect(qLight.repairCost).toBeGreaterThanOrEqual(MIN_REPAIR_COST);
        expect(qLight.repairCost).toBeLessThanOrEqual(MAX_REPAIR_COST);
        expect(qLight.totalWithTow).toBe(qLight.repairCost + TOW_SERVICE_FEE);

        const severe = makeCar({
            dents: sanitizeDents([
                [0, 1.0, 1.5, 0.6, 1.15, 0.3, 0, 0],
                [0, -1.0, 1.5, 0.6, 0.0, 0.3, 0, 0]
            ])
        });
        const qSevere = getVehicleRepairQuote(severe);
        expect(qSevere.repairCost).toBe(MAX_REPAIR_COST);
        expect(qSevere.totalWithTow).toBe(MAX_REPAIR_COST + TOW_SERVICE_FEE);
        expect(qSevere.immobilized).toBe(true);
        const eff = getVehicleDamageEffects(severe);
        expect(eff.engineFactor).toBe(0);
        expect(eff.maxSpeedFactor).toBe(0);
    });

    test('losing two road wheels immobilizes the car while one lost wheel stays drivable', () => {
        const oneWheel = makeCar({ dents: sanitizeDents([[-1.15, 1.5, 1.0, 0.5, 0, 0.25, 0, 0]]) });
        expect(isVehicleImmobilized(oneWheel)).toBe(false);

        const twoWheels = makeCar({
            dents: sanitizeDents([
                [-1.15, 1.5, 0.9, 0.5, 0, 0.25, 0, 0],
                [1.15, 1.5, 0.9, 0.5, 0, 0.25, 0, 0]
            ])
        });
        expect(isVehicleImmobilized(twoWheels)).toBe(true);
    });

    test('autoservice_temp compound colliders keep the west bay open and block walls', () => {
        const lm = worldMap.landmarks.find(l => l.id === 'autoservice_temp');
        expect(lm).toBeDefined();
        const cols = computeWorldColliderFromEntity(lm, 'landmarks');
        expect(Array.isArray(cols)).toBe(true);
        expect(cols.length).toBe(3);

        // Car inside open drive-in bay (248, -142) does NOT collide.
        const inBay = makeCar({ x: 248, z: -142, yaw: -Math.PI / 2 });
        expect(resolveVehicleWorldCollision(inBay, cols, null)).toBe(false);

        // Car hitting north wing wall (250, -148) DOES collide.
        const hitNorth = makeCar({ x: 250, z: -147.2, yaw: 0, vz: -5 });
        expect(resolveVehicleWorldCollision(hitNorth, cols, null)).toBe(true);

        // Car hitting east back wall (257.5, -142) DOES collide.
        const hitEast = makeCar({ x: 257.2, z: -142, yaw: -Math.PI / 2, vx: 5 });
        expect(resolveVehicleWorldCollision(hitEast, cols, null)).toBe(true);
    });

    test('applyAutoServiceStateSnapshot enforces sequence order and tracks locked cars', () => {
        const st = createGameState();
        const r1 = applyAutoServiceStateSnapshot(st, {
            type: 'autoservice_state',
            sequence: 5,
            tow_truck: { id: 'tow_truck_0', x: 200, y: 0.02, z: -142, yaw: 0, speed: 11, state: 'en_route', beacon: true },
            active_cars: [{ car_id: 'car_0', phase: 'queued', x: 100, y: 0.02, z: -38, yaw: 0, speed: 0 }],
            locked_cars: ['car_0'],
            queue_len: 1
        });
        expect(r1.applied).toBe(true);
        expect(st.serviceLockedCars.has('car_0')).toBe(true);

        // Stale sequence is ignored.
        const rOld = applyAutoServiceStateSnapshot(st, {
            type: 'autoservice_state',
            sequence: 4,
            locked_cars: []
        });
        expect(rOld.applied).toBe(false);
        expect(st.serviceLockedCars.has('car_0')).toBe(true);

        resetAutoServiceState(st);
        expect(st.serviceLockedCars.size).toBe(0);
    });

    test('replicateAutoServiceState clears dents immediately when car enters exiting phase', () => {
        const origVehicles = World.vehicles;
        const origSeq = GAME_STATE.autoServiceSequence;
        try {
            clearAutoServiceEntities();
            const car = makeCar({
                id: 'car_0',
                x: 250.5,
                y: 0.02,
                z: -142.0,
                dents: sanitizeDents([
                    [-1.15, 1.5, 0.9, 0.5, 0.2, 0.25, 0, 0],
                    [1.15, 1.5, 0.9, 0.5, 0.2, 0.25, 0, 0]
                ])
            });
            World.vehicles = [car];

            // While repairing in the bay, dents remain until repair finishes.
            replicateAutoServiceState({
                type: 'autoservice_state',
                sequence: 1,
                active_cars: [{ car_id: 'car_0', phase: 'repairing', x: 250.5, y: 0.02, z: -142.0, yaw: -Math.PI / 2, speed: 0 }],
                locked_cars: ['car_0'],
                queue_len: 0
            });
            expect(car.dents.length).toBeGreaterThan(0);

            // As soon as the car starts exiting the bay, dents are cleared immediately.
            replicateAutoServiceState({
                type: 'autoservice_state',
                sequence: 2,
                active_cars: [{ car_id: 'car_0', phase: 'exiting', x: 249.5, y: 0.02, z: -142.0, yaw: -Math.PI / 2, speed: 5 }],
                locked_cars: ['car_0'],
                queue_len: 0
            });
            expect(car.isServiceControlled).toBe(true);
            expect(car.servicePhase).toBe('exiting');
            expect(car.dents).toEqual([]);
        } finally {
            clearAutoServiceEntities();
            World.vehicles = origVehicles;
            GAME_STATE.autoServiceSequence = origSeq;
        }
    });

    test('updateAutoServiceBanner offers repair at bay and towing when immobilized', () => {
        const origInVehicle = GAME_STATE.inVehicle;
        const origLocked = GAME_STATE.serviceLockedCars;
        GAME_STATE.serviceLockedCars = new Set();
        try {
            const drivableAtBay = makeCar({
                id: 'car_0', x: 247, z: -142,
                dents: sanitizeDents([[0, 1.8, 0.8, 0.25, 0, 0, 0, -1]])
            });
            GAME_STATE.inVehicle = drivableAtBay;
            updateAutoServiceBanner({ playerPos: { x: 247, z: -142 }, vehicles: [drivableAtBay] });
            expect(getActiveAutoServiceOffer()?.tow).toBe(false);

            const brokenFar = makeCar({
                id: 'car_1', x: 50, z: 50,
                dents: sanitizeDents([
                    [-1.15, 1.5, 0.9, 0.5, 0, 0.25, 0, 0],
                    [1.15, 1.5, 0.9, 0.5, 0, 0.25, 0, 0]
                ])
            });
            GAME_STATE.inVehicle = brokenFar;
            updateAutoServiceBanner({ playerPos: { x: 50, z: 50 }, vehicles: [brokenFar] });
            expect(getActiveAutoServiceOffer()?.tow).toBe(true);
            expect(getActiveAutoServiceOffer()?.quote.totalWithTow).toBe(getActiveAutoServiceOffer()?.quote.repairCost + TOW_SERVICE_FEE);

            GAME_STATE.serviceLockedCars = new Set(['car_1']);
            updateAutoServiceBanner({ playerPos: { x: 50, z: 50 }, vehicles: [brokenFar] });
            expect(getActiveAutoServiceOffer()).toBeNull();
        } finally {
            GAME_STATE.inVehicle = origInVehicle;
            GAME_STATE.serviceLockedCars = origLocked;
        }
    });

    test('immobilized car already inside the bay offers direct repair without tow surcharge (M4) and 12m tow range', () => {
        const origInVehicle = GAME_STATE.inVehicle;
        const origLocked = GAME_STATE.serviceLockedCars;
        GAME_STATE.serviceLockedCars = new Set();
        try {
            const brokenAtBay = makeCar({
                id: 'car_0', x: 249, z: -142,
                dents: sanitizeDents([
                    [-1.15, 1.5, 0.9, 0.5, 0, 0.25, 0, 0],
                    [1.15, 1.5, 0.9, 0.5, 0, 0.25, 0, 0]
                ])
            });
            GAME_STATE.inVehicle = brokenAtBay;
            updateAutoServiceBanner({ playerPos: { x: 249, z: -142 }, vehicles: [brokenAtBay] });
            expect(getActiveAutoServiceOffer()?.tow).toBe(false);

            // Pedestrian 11m away from immobilized car gets tow offer (aligned with server 12m limit).
            GAME_STATE.inVehicle = null;
            const brokenFar = makeCar({
                id: 'car_1', x: 50, z: 50,
                dents: sanitizeDents([
                    [-1.15, 1.5, 0.9, 0.5, 0, 0.25, 0, 0],
                    [1.15, 1.5, 0.9, 0.5, 0, 0.25, 0, 0]
                ])
            });
            updateAutoServiceBanner({ playerPos: { x: 61, z: 50 }, vehicles: [brokenFar] });
            expect(getActiveAutoServiceOffer()?.tow).toBe(true);
        } finally {
            GAME_STATE.inVehicle = origInVehicle;
            GAME_STATE.serviceLockedCars = origLocked;
        }
    });

    test('reconnect join clears stale local service locks and waits for autoservice_state (H1)', () => {
        const origVehicles = World.vehicles;
        const origSeq = GAME_STATE.autoServiceSequence;
        const origUser = GAME_STATE.username;
        const origInVehicle = GAME_STATE.inVehicle;
        const origConnected = GAME_STATE.isConnected;
        const origAwaiting = MultiplayerClient._awaitingReconnectBaseline;
        const origMpReconn = MultiplayerClient.isReconnecting;
        const origSend = MultiplayerClient.safeSend;
        const sent = [];
        try {
            clearAutoServiceEntities();
            const car = makeCar({ id: 'car_0', x: 248, y: 0.02, z: -142 });
            car.isServiceControlled = true;
            car.servicePhase = 'exiting';
            car.targetX = 234;
            GAME_STATE.serviceLockedCars.add('car_0');
            GAME_STATE.username = 'reconn_user';
            GAME_STATE.inVehicle = car;
            GAME_STATE.isConnected = true;
            MultiplayerClient.isReconnecting = true;
            MultiplayerClient.safeSend = (buf) => sent.push(buf);
            World.vehicles = [car];

            MultiplayerClient.handleServerMessage({ type: 'join', user: 'reconn_user', roster: ['reconn_user'] });
            expect(GAME_STATE.serviceLockedCars.size).toBe(0);
            expect(car.isServiceControlled).toBe(false);
            expect(car.servicePhase).toBeNull();
            expect(MultiplayerClient._awaitingReconnectBaseline).toBe(true);

            // autoservice_state releases reconnect barrier.
            MultiplayerClient.handleServerMessage({
                type: 'autoservice_state',
                sequence: 1,
                tow_truck: { id: 'tow_truck_0', x: 234, y: 0.02, z: -154.5, yaw: -Math.PI / 2, speed: 0, state: 'idle', beacon: false },
                active_cars: [],
                locked_cars: [],
                queue_len: 0
            });
            expect(MultiplayerClient._awaitingReconnectBaseline).toBe(false);
        } finally {
            MultiplayerClient.clearReconnectBaselineFallback();
            clearAutoServiceEntities();
            World.vehicles = origVehicles;
            GAME_STATE.autoServiceSequence = origSeq;
            GAME_STATE.username = origUser;
            GAME_STATE.inVehicle = origInVehicle;
            GAME_STATE.isConnected = origConnected;
            MultiplayerClient._awaitingReconnectBaseline = origAwaiting;
            MultiplayerClient.isReconnecting = origMpReconn;
            MultiplayerClient.safeSend = origSend;
        }
    });

    test('loaded towed car tracks interpolated truck pose rigidly (M9) and preserves y=0 (M6)', () => {
        const origVehicles = World.vehicles;
        const origSeq = GAME_STATE.autoServiceSequence;
        try {
            clearAutoServiceEntities();
            const car = makeCar({ id: 'car_2', spawnY: 0.13, x: 100, y: 0.13, z: -38 });
            World.vehicles = [car];
            replicateAutoServiceState({
                type: 'autoservice_state',
                sequence: 1,
                tow_truck: { id: 'tow_truck_0', x: 150, y: 0, z: -38, yaw: 0, speed: 11, state: 'returning', target_car_id: 'car_2', beacon: true },
                active_cars: [{ car_id: 'car_2', phase: 'towing', x: 0, y: 0, z: 0, yaw: 0, speed: 0 }],
                locked_cars: ['car_2'],
                queue_len: 0
            });
            expect(GAME_STATE.towTruck.targetY).toBe(0);
            GAME_STATE.towTruck.targetX = 160;
            GAME_STATE.towTruck.targetYaw = Math.PI / 2;
            updateAutoServiceEntities(0.016, 0.4);
            const t = GAME_STATE.towTruck;
            expect(car.x).toBeCloseTo(t.x + Math.sin(t.yaw) * -1.3, 6);
            expect(car.z).toBeCloseTo(t.z + Math.cos(t.yaw) * -1.3, 6);
            expect(car.y).toBeCloseTo(0.9375 + 0.13, 6);
            expect(car.yaw).toBeCloseTo(t.yaw, 6);
        } finally {
            clearAutoServiceEntities();
            World.vehicles = origVehicles;
            GAME_STATE.autoServiceSequence = origSeq;
        }
    });

    test('bundled main.css positions #autoservice-banner above #interaction-prompt (M8)', () => {
        const css = readFileSync(join(import.meta.dir, '..', 'css', 'main.css'), 'utf8');
        expect(css).toContain('#autoservice-banner');
        expect(css).toContain('max-width: 94vw');
        expect(css).toContain('12.25rem');
    });

    test('Blockbench GLB assets exist and tow_truck contains beacon nodes', () => {
        for (const name of ['autoservice_temp.glb', 'tow_truck.glb']) {
            const p = join(import.meta.dir, '..', 'models', name);
            expect(existsSync(p)).toBe(true);
            const buf = readFileSync(p);
            expect(buf.length).toBeGreaterThan(10000);
            expect(buf.toString('ascii', 0, 4)).toBe('glTF');
            if (name === 'tow_truck.glb') {
                const jsonLen = buf.readUInt32LE(12);
                const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
                const names = gltf.nodes.map(n => n.name);
                expect(names).toContain('beacon_left');
                expect(names).toContain('beacon_right');
            }
        }
    });
});
