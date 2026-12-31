import { describe, test, expect } from 'bun:test';
import {
    isPoleCollider,
    getPoleRadius,
    registerVehicleImpact,
    registerCrashDamage,
    getVehicleDamageEffects,
    getDetachedWheels,
    deformVehiclePoint,
    sanitizeDents,
    serializeDents,
    deserializeDents,
    dentsEqual,
    MAX_DENTS,
    DENT_MIN_SPEED
} from '../js/vehicle-damage.js';
import {
    resolveVehicleWorldCollision,
    stepVehicleDynamics,
    createVehiclePhysicsWorld,
    CAR_SPECS
} from '../js/physics.js';

function makeCar(overrides = {}) {
    const mass = overrides.mass || 1450;
    const length = overrides.length || 4.8;
    const width = overrides.width || 2.3;
    const yawInertia = mass * (width * width + length * length) / 12;
    return {
        id: overrides.id || 'car_test',
        x: overrides.x || 0,
        y: overrides.y || 0.02,
        z: overrides.z || 0,
        yaw: overrides.yaw || 0,
        vx: overrides.vx || 0,
        vz: overrides.vz || 0,
        speed: overrides.speed || 0,
        yawRate: overrides.yawRate || 0,
        mass,
        yawInertia,
        width,
        length,
        axleOffset: overrides.axleOffset || CAR_SPECS.axleOffset,
        collisionRadius: overrides.collisionRadius || CAR_SPECS.collisionRadius,
        isAwake: overrides.isAwake !== undefined ? overrides.isAwake : true,
        tractionLoss: 0,
        dents: overrides.dents || [],
        ...overrides
    };
}

function lampCollider(x, z) {
    return {
        type: 'box',
        category: 'props',
        model: 'models/street_lamp.glb',
        x,
        z,
        halfW: 0.42,
        halfD: 0.4,
        minY: 0,
        height: 5.72,
        boxHeight: 5.72,
        name: 'Фонарь'
    };
}

describe('vehicle destruction model', () => {
    test('identifies narrow tall pole colliders and ignores walls and low props', () => {
        expect(isPoleCollider(lampCollider(0, 0))).toBe(true);
        expect(isPoleCollider({ type: 'circle', radius: 0.28, minY: 0, height: 7.65 })).toBe(true);
        expect(isPoleCollider({ type: 'box', halfW: 5, halfD: 2, minY: 0, height: 4 })).toBe(false);
        expect(isPoleCollider({ type: 'box', halfW: 1, halfD: 0.3, minY: 0, height: 0.7 })).toBe(false);
        expect(isPoleCollider(null)).toBe(false);
        expect(getPoleRadius(lampCollider(0, 0))).toBeCloseTo(0.4, 3);
    });

    test('low-speed contact below threshold does not dent the car', () => {
        const car = makeCar();
        const changed = registerVehicleImpact(car, {
            kind: 'collider',
            collider: lampCollider(1.4, 0),
            relativeSpeed: DENT_MIN_SPEED - 0.5,
            contactX: 1.15,
            contactZ: 0,
            nx: -1,
            nz: 0
        }, -1, 0);
        expect(changed).toBe(false);
        expect(car.dents).toEqual([]);
    });

    test('side pole hit wraps the car around the pole and cripples driving', () => {
        const car = makeCar({ x: 0, z: 0, yaw: 0 });
        const changed = registerVehicleImpact(car, {
            kind: 'collider',
            collider: lampCollider(1.43, 0.2),
            relativeSpeed: 18,
            contactX: 1.15,
            contactZ: 0.2,
            nx: -1,
            nz: 0
        }, -1, 0);
        expect(changed).toBe(true);
        expect(car.dents.length).toBe(1);
        const dent = car.dents[0];
        expect(dent.poleR).toBeGreaterThan(0.1);
        expect(dent.bend).toBeGreaterThan(0.3); // pole on +x side curls the body toward +x
        expect(dent.depth).toBeGreaterThan(0.2);

        // Both ends curl toward the pole side, forming the wrapped C-shape.
        const frontTip = deformVehiclePoint(0, 0.65, 2.4, car.dents);
        const rearTip = deformVehiclePoint(0, 0.65, -2.4, car.dents);
        expect(frontTip.x).toBeGreaterThan(0.2);
        expect(rearTip.x).toBeGreaterThan(0.2);
        expect(frontTip.y).toBeCloseTo(0.65, 5);

        // Side panel next to the post gets punched away from the pole axis (hugging cavity).
        const distBefore = Math.hypot(1.15 - dent.x, dent.z - dent.z);
        const side = deformVehiclePoint(1.15, 0.65, dent.z, car.dents);
        const distAfter = Math.hypot(side.x - dent.x, side.z - dent.z);
        expect(distAfter).toBeGreaterThan(distBefore + 0.05);

        // Far side of the car at the dent station stays untouched.
        const leftSide = deformVehiclePoint(-1.15, 0.65, dent.z, car.dents);
        expect(leftSide.x).toBeCloseTo(-1.15, 3);

        const effects = getVehicleDamageEffects(car);
        expect(effects.engineFactor).toBeLessThan(0.9);
        expect(effects.maxSpeedFactor).toBeLessThan(0.95);
        expect(effects.steerPull).toBeGreaterThan(0);
    });

    test('heavy side pole hit knocks off the nearest wheel only', () => {
        const car = makeCar();
        registerVehicleImpact(car, {
            kind: 'collider',
            collider: lampCollider(1.43, 1.5),
            relativeSpeed: 26,
            contactX: 1.15,
            contactZ: 1.5,
            nx: -1,
            nz: 0
        }, -1, 0);
        expect(getDetachedWheels(car)).toEqual([false, true, false, false]);
    });

    test('car-to-car crash dents both cars inward along the push normal', () => {
        const carA = makeCar({ id: 'a', x: 0, z: 0 });
        const carB = makeCar({ id: 'b', x: 0, z: 3.6 });
        const events = [{ carA, carB, impulse: 4000, contactX: 0, contactZ: 1.8, nx: 0, nz: 1, relativeSpeed: 12 }];
        const changed = registerCrashDamage(events);
        expect(changed).toHaveLength(2);
        expect(carA.dents.length).toBe(1);
        expect(carB.dents.length).toBe(1);
        expect(carA.dents[0].poleR).toBe(0);
        // A hit from the front: bumper is crushed backward toward the car centre.
        const aBumper = deformVehiclePoint(0, 0.65, 2.3, carA.dents);
        expect(aBumper.z).toBeLessThan(2.3);
        // B hit from behind: trunk is crushed forward toward the car centre.
        const bTrunk = deformVehiclePoint(0, 0.65, -2.3, carB.dents);
        expect(bTrunk.z).toBeGreaterThan(-2.3);
    });

    test('dents are capped, merge repeats, serialize and sanitize for the wire', () => {
        const car = makeCar();
        for (let i = 0; i < 12; i++) {
            registerVehicleImpact(car, {
                kind: 'collider',
                collider: lampCollider(-2.5 + i * 0.9, 0),
                relativeSpeed: 16,
                contactX: -2.5 + i * 0.9,
                contactZ: 0,
                nx: 1,
                nz: 0
            }, 1, 0);
        }
        expect(car.dents.length).toBeLessThanOrEqual(MAX_DENTS);
        expect(car.dents.length).toBeGreaterThan(1);

        const wire = serializeDents(car.dents);
        expect(wire.length).toBe(car.dents.length);
        for (const row of wire) {
            expect(row.length).toBe(8);
            for (const v of row) expect(Number.isFinite(v)).toBe(true);
        }
        const decoded = deserializeDents(wire);
        expect(dentsEqual(car.dents, decoded)).toBe(true);
        expect(dentsEqual(car.dents, [])).toBe(false);

        // Out-of-bounds records are dropped, excess capped.
        expect(sanitizeDents([[99, 0, 1, 0.2, 0, 0, 0, 0]])).toHaveLength(0);
        expect(deserializeDents(Array(20).fill(wire[0])).length).toBe(MAX_DENTS);
        expect(deserializeDents(undefined)).toEqual([]);

        // Repeating the same pole contact merges into one dent instead of piling up.
        const single = makeCar();
        for (let i = 0; i < 3; i++) {
            registerVehicleImpact(single, {
                kind: 'collider',
                collider: lampCollider(1.43, 0.1),
                relativeSpeed: 18,
                contactX: 1.15,
                contactZ: 0.1,
                nx: -1,
                nz: 0
            }, -1, 0);
        }
        expect(single.dents.length).toBe(1);
    });

    test('empty or missing dent lists leave points untouched', () => {
        expect(deformVehiclePoint(1, 2, 3, [])).toEqual({ x: 1, y: 2, z: 3 });
        expect(getVehicleDamageEffects(makeCar())).toMatchObject({ total: 0, engineFactor: 1, steerPull: 0 });
        expect(getDetachedWheels(makeCar())).toEqual([false, false, false, false]);
    });

    test('damaged cars accelerate slower, top out lower, and pull sideways', () => {
        const healthy = makeCar({ yaw: 0 });
        const wrecked = makeCar({
            yaw: 0,
            dents: sanitizeDents([[1.43, 0.2, 1.8, 0.55, 0.9, 0.4, 0, 0]])
        });
        const input = { throttle: 1, steer: 0, handbrake: false, boost: false };
        for (let i = 0; i < 20; i++) {
            stepVehicleDynamics(healthy, input, 0.1);
            stepVehicleDynamics(wrecked, input, 0.1);
        }
        expect(wrecked.vz).toBeLessThan(healthy.vz * 0.75);
        expect(Math.abs(wrecked.yaw)).toBeGreaterThan(0.1);
        expect(Math.abs(healthy.yaw)).toBeLessThan(0.001);
    });
});

describe('destruction physics events', () => {
    test('static pole collision emits an impact event and damages the car', () => {
        const car = makeCar({ x: 1.0, z: 0, vx: 12, vz: 0 });
        const pole = lampCollider(2.2, 0);
        const events = [];
        const hit = resolveVehicleWorldCollision(car, [pole], null, events);
        expect(hit).toBe(true);
        const impact = events.find(e => e.kind === 'collider');
        expect(impact).toBeDefined();
        expect(impact.car).toBe(car);
        expect(impact.collider).toBe(pole);
        expect(impact.relativeSpeed).toBeGreaterThan(DENT_MIN_SPEED);
        expect(impact.impulse).toBeGreaterThan(0);

        const damaged = registerCrashDamage(events);
        expect(damaged).toContain(car);
        expect(car.dents.length).toBe(1);
        expect(car.dents[0].poleR).toBeGreaterThan(0);
    });

    test('world physics step surfaces static obstacle crashes', () => {
        const world = createVehiclePhysicsWorld();
        const car = makeCar({ x: 0, z: 2, vz: 14, speed: 14, isAwake: true });
        const pole = { type: 'box', halfW: 0.3, halfD: 0.3, x: 0, z: 5.0, minY: 0, height: 6 };
        const events = world.step([car], 0.05, [pole], null, null, null);
        const impact = events.find(e => e.kind === 'collider' && e.car === car);
        expect(impact).toBeDefined();
        const damaged = registerCrashDamage(events);
        expect(damaged).toContain(car);
        expect(car.dents.length).toBeGreaterThan(0);
    });
});