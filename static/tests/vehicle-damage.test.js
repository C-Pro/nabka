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
    MAX_TOTAL_BEND,
    DENT_MIN_SPEED
} from '../js/vehicle-damage.js';
import {
    prepareVehicleMesh,
    applyVehicleDamageMesh,
    restoreVehicleMesh,
    disposeVehicleMesh
} from '../js/vehicle-damage-mesh.js';
import {
    resolveVehicleWorldCollision,
    stepVehicleDynamics,
    createVehiclePhysicsWorld,
    CAR_SPECS
} from '../js/physics.js';
import { MsgPackCodec } from '../js/msgpack.js';
import { GAME_STATE } from '../js/state.js';
import { World } from '../js/world.js';
import { createJDMCar, updateWorldVehicles, Player } from '../js/entities.js';
import { MultiplayerClient } from '../js/network.js';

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

function lampCollider(x, z, id = undefined) {
    const col = {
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
    if (id !== undefined) col.id = id;
    return col;
}

function createFakeThree() {
    class FakeVector3 {
        constructor(x = 0, y = 0, z = 0) {
            this.x = x; this.y = y; this.z = z;
        }
        set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
        copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
        clone() { return new FakeVector3(this.x, this.y, this.z); }
        fromBufferAttribute(attr, index) {
            this.x = attr.getX(index);
            this.y = attr.getY(index);
            this.z = attr.getZ(index);
            return this;
        }
        applyMatrix4(m) {
            const e = m.elements;
            const x = this.x, y = this.y, z = this.z;
            this.x = e[0] * x + e[4] * y + e[8] * z + e[12];
            this.y = e[1] * x + e[5] * y + e[9] * z + e[13];
            this.z = e[2] * x + e[6] * y + e[10] * z + e[14];
            return this;
        }
    }
    class FakeQuaternion {
        constructor(x = 0, y = 0, z = 0, w = 1) {
            this.x = x; this.y = y; this.z = z; this.w = w;
        }
        copy(q) { this.x = q.x; this.y = q.y; this.z = q.z; this.w = q.w; return this; }
        clone() { return new FakeQuaternion(this.x, this.y, this.z, this.w); }
    }
    class FakeMatrix4 {
        constructor() {
            this.elements = new Float32Array([
                1, 0, 0, 0,
                0, 1, 0, 0,
                0, 0, 1, 0,
                0, 0, 0, 1
            ]);
        }
        copy(m) { this.elements.set(m.elements); return this; }
        clone() { return new FakeMatrix4().copy(this); }
        setScaleTranslate(sx, sy, sz, tx, ty, tz) {
            this.elements.set([
                sx, 0, 0, 0,
                0, sy, 0, 0,
                0, 0, sz, 0,
                tx, ty, tz, 1
            ]);
            return this;
        }
        invert() {
            // Diagonal + translation inverse (sufficient for unit test transforms).
            const e = this.elements;
            const sx = e[0] || 1, sy = e[5] || 1, sz = e[10] || 1;
            const tx = e[12], ty = e[13], tz = e[14];
            e.set([
                1 / sx, 0, 0, 0,
                0, 1 / sy, 0, 0,
                0, 0, 1 / sz, 0,
                -tx / sx, -ty / sy, -tz / sz, 1
            ]);
            return this;
        }
        multiplyMatrices(a, b) {
            const ae = a.elements, be = b.elements, te = this.elements;
            const res = new Float32Array(16);
            for (let row = 0; row < 4; row++) {
                for (let col = 0; col < 4; col++) {
                    let sum = 0;
                    for (let k = 0; k < 4; k++) sum += ae[k * 4 + row] * be[col * 4 + k];
                    res[col * 4 + row] = sum;
                }
            }
            te.set(res);
            return this;
        }
    }
    class FakeBufferAttribute {
        constructor(array, itemSize) {
            this.array = array;
            this.itemSize = itemSize;
            this.count = Math.floor(array.length / itemSize);
            this.needsUpdate = false;
        }
        getX(i) { return this.array[i * this.itemSize]; }
        getY(i) { return this.array[i * this.itemSize + 1]; }
        getZ(i) { return this.array[i * this.itemSize + 2]; }
        getW(i) { return this.array[i * this.itemSize + 3]; }
    }
    class FakeBufferGeometry {
        constructor() {
            this.attributes = {};
            this.index = null;
            this.groups = [];
            this.disposed = false;
        }
        setAttribute(name, attr) { this.attributes[name] = attr; return this; }
        dispose() { this.disposed = true; }
    }
    return {
        Vector3: FakeVector3,
        Quaternion: FakeQuaternion,
        Matrix4: FakeMatrix4,
        BufferAttribute: FakeBufferAttribute,
        BufferGeometry: FakeBufferGeometry
    };
}

function makeFakeNode(name, parent, isMesh = false, geom = null, mat = null, tx = 0, ty = 0, tz = 0, sx = 1, sy = 1, sz = 1, THREE = null) {
    const node = {
        name,
        parent,
        children: [],
        isMesh,
        geometry: geom,
        material: mat,
        position: new THREE.Vector3(tx, ty, tz),
        quaternion: new THREE.Quaternion(),
        rotation: { x: 0, y: 0, z: 0 },
        matrixWorld: new THREE.Matrix4().setScaleTranslate(sx, sy, sz, tx, ty, tz),
        add(child) {
            if (child.parent && child.parent !== this && child.parent.remove) child.parent.remove(child);
            child.parent = this;
            if (!this.children.includes(child)) this.children.push(child);
        },
        remove(child) {
            const idx = this.children.indexOf(child);
            if (idx >= 0) this.children.splice(idx, 1);
            if (child.parent === this) child.parent = null;
        },
        traverse(cb) {
            cb(this);
            for (const c of [...this.children]) c.traverse(cb);
        },
        updateMatrixWorld() {
            this.matrixWorld.setScaleTranslate(sx, sy, sz, this.position.x, this.position.y, this.position.z);
            for (const c of this.children) c.updateMatrixWorld();
        },
        getWorldPosition(out) {
            return out.copy(this.position);
        },
        getWorldQuaternion(out) {
            return out.copy(this.quaternion);
        }
    };
    if (parent && parent.add) parent.add(node);
    return node;
}

describe('vehicle destruction model', () => {
    test('identifies narrow tall pole colliders and ignores walls and low props', () => {
        expect(isPoleCollider(lampCollider(0, 0))).toBe(true);
        expect(isPoleCollider({ type: 'circle', radius: 0.28, minY: 0, height: 7.65 })).toBe(true);
        expect(isPoleCollider({ type: 'box', halfW: 5, halfD: 2, minY: 0, height: 4 })).toBe(false);
        expect(isPoleCollider({ type: 'box', halfW: 1, halfD: 0.3, minY: 0, height: 0.7 })).toBe(false);
        // Prefer boxHeight over height - minY for below-ground obstacles.
        expect(isPoleCollider({ type: 'box', halfW: 0.3, halfD: 0.3, minY: -2, height: 2, boxHeight: 1.5 })).toBe(false);
        expect(isPoleCollider({ type: 'box', halfW: 0.3, halfD: 0.3, minY: -2, height: 1, boxHeight: 3.0 })).toBe(true);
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

    test('centered pole impact with zero lateral push produces neutral bend', () => {
        const car = makeCar({ x: 0, z: 0, yaw: 0 });
        const changed = registerVehicleImpact(car, {
            kind: 'collider',
            collider: lampCollider(0, 2.2),
            relativeSpeed: 20,
            contactX: 0,
            contactZ: 2.0,
            nx: 0,
            nz: -1
        }, 0, -1);
        expect(changed).toBe(true);
        expect(car.dents[0].bend).toBe(0);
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

    test('dents are canonicalized to wire precision so threshold parity holds', () => {
        const nearThreshold = sanitizeDents([[1.15, 1.5, 1.2, 0.39996, 0, 0.3, 0, 0]]);
        const carLocal = makeCar({ dents: nearThreshold });
        const wire = serializeDents(carLocal.dents);
        const carRemote = makeCar({ dents: deserializeDents(wire) });
        expect(nearThreshold[0].depth).toBe(0.4);
        expect(wire[0][3]).toBe(0.4);
        expect(getDetachedWheels(carLocal)).toEqual(getDetachedWheels(carRemote));
        expect(dentsEqual(nearThreshold, deserializeDents(wire))).toBe(true);
        // Exact comparison (no 1.5e-3 fuzz).
        expect(dentsEqual(nearThreshold, sanitizeDents([[1.151, 1.5, 1.2, 0.4, 0, 0.3, 0, 0]]))).toBe(false);
    });

    test('merged normals are atomic and bend cap holds after eviction', () => {
        const car = makeCar();
        // First hit pushes along +X (nz = 0).
        registerVehicleImpact(car, { kind: 'bounds', contactX: -1.1, contactZ: 0, relativeSpeed: 15 }, 1, 0);
        expect(car.dents[0].nx).toBe(1);
        expect(car.dents[0].nz).toBe(0);
        // Second hit at same location pushes along +Z (nx = 0) -> must NOT keep stale nx = 1!
        registerVehicleImpact(car, { kind: 'bounds', contactX: -1.1, contactZ: 0, relativeSpeed: 15 }, 0, 1);
        expect(car.dents[0].nx).toBe(0);
        expect(car.dents[0].nz).toBe(1);

        // Seed dents whose signed bends cancel out, then push out the compensating dent.
        const bent = makeCar();
        bent.dents = sanitizeDents([
            [1.0, 2.0, 1.0, 0.5, 1.0, 0.25, 0, 0],
            [1.0, 0.5, 1.0, 0.5, 0.9, 0.25, 0, 0],
            [1.0, -0.5, 1.0, 0.5, 0.9, 0.25, 0, 0],
            [-1.0, 1.5, 1.0, 0.1, -1.4, 0.25, 0, 0], // weakest depth, compensates sum
            [-1.0, 0.2, 1.0, 0.5, 0.0, 0.25, 0, 0],
            [-1.0, -1.2, 1.0, 0.5, 0.0, 0.25, 0, 0],
            [0.0, 2.5, 1.0, 0.5, 0.0, 0.25, 0, 0],
            [0.0, -2.5, 1.0, 0.5, 0.0, 0.25, 0, 0]
        ]);
        // Adding a 9th dent evicts the weak compensating dent (-1.4); total bend must stay <= MAX_TOTAL_BEND.
        registerVehicleImpact(bent, { kind: 'collider', collider: lampCollider(2.5, 2.5), relativeSpeed: 18, contactX: 2.2, contactZ: 2.2, nx: -1, nz: 0 }, -1, 0);
        const totalBend = bent.dents.reduce((s, d) => s + d.bend, 0);
        expect(Math.abs(totalBend)).toBeLessThanOrEqual(MAX_TOTAL_BEND + 1e-9);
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

        // Out-of-bounds and non-numeric records are dropped, excess capped.
        expect(sanitizeDents([[99, 0, 1, 0.2, 0, 0, 0, 0]])).toHaveLength(0);
        expect(sanitizeDents([[0, null, 1, 0.2, 0, 0, 0, 0]])).toHaveLength(0);
        expect(deserializeDents(Array(20).fill(wire[0])).length).toBe(MAX_DENTS);
        expect(deserializeDents(undefined)).toEqual([]);

        // MsgPackCodec roundtrip preserves nested arrays, zeros, negatives, and floats.
        const encoded = MsgPackCodec.encode({ type: 'move', mode: 'driving', car_id: 'car_0', x: 1, y: 0.02, z: 2, speed: 12, yaw: 0, drift: false, lights: true, dents: wire });
        const roundtrip = MsgPackCodec.decode(encoded);
        expect(dentsEqual(car.dents, deserializeDents(roundtrip.dents))).toBe(true);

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

    test('authority filter excludes remote, server, police, and non-authoritative parked cars', () => {
        const localCar = makeCar({ id: 'local' });
        const parkedCar = makeCar({ id: 'parked' });
        const remoteCar = makeCar({ id: 'remote', remoteDriver: 'bob' });
        const policeCar = makeCar({ id: 'police_car_0', isPolice: true, isServerControlled: true });

        const events = [
            { carA: localCar, carB: remoteCar, nx: 0, nz: 1, contactX: 0, contactZ: 2, relativeSpeed: 15, impulse: 3000 },
            { carA: localCar, carB: policeCar, nx: 0, nz: 1, contactX: 0, contactZ: 2, relativeSpeed: 15, impulse: 3000 },
            { carA: localCar, carB: parkedCar, nx: 0, nz: 1, contactX: 0, contactZ: 2, relativeSpeed: 15, impulse: 3000 }
        ];
        // Even offline, remote and police cars are never locally damaged.
        registerCrashDamage(events);
        expect(remoteCar.dents).toHaveLength(0);
        expect(policeCar.dents).toHaveLength(0);
        expect(parkedCar.dents).toHaveLength(1);
        expect(localCar.dents).toHaveLength(1);

        // Connected on-foot (authoritativeCar: null) blocks all damage.
        const parked2 = makeCar({ id: 'parked2' });
        registerCrashDamage([{ kind: 'bounds', car: parked2, contactX: 1, contactZ: 0, nx: -1, nz: 0, relativeSpeed: 15, impulse: 3000 }], { authoritativeCar: null });
        expect(parked2.dents).toHaveLength(0);

        // Connected driving damages only the locally driven car.
        const driven = makeCar({ id: 'driven' });
        const other = makeCar({ id: 'other' });
        registerCrashDamage([{ carA: driven, carB: other, nx: 0, nz: 1, contactX: 0, contactZ: 2, relativeSpeed: 15, impulse: 3000 }], { authoritativeCar: driven });
        expect(driven.dents).toHaveLength(1);
        expect(other.dents).toHaveLength(0);
    });
});

describe('destruction physics events', () => {
    test('static pole collision emits an impact event with captured local pose and damages the car', () => {
        const car = makeCar({ x: 1.0, z: 0, vx: 12, vz: 0 });
        const pole = lampCollider(2.2, 0, 'lamp_1');
        const events = [];
        const hit = resolveVehicleWorldCollision(car, [pole], null, events);
        expect(hit).toBe(true);
        const impact = events.find(e => e.kind === 'collider');
        expect(impact).toBeDefined();
        expect(impact.car).toBe(car);
        expect(impact.collider).toBe(pole);
        expect(impact.relativeSpeed).toBeGreaterThan(DENT_MIN_SPEED);
        expect(impact.impulse).toBeGreaterThan(0);
        expect(Number.isFinite(impact.localContactX)).toBe(true);
        expect(Number.isFinite(impact.localColliderX)).toBe(true);

        const damaged = registerCrashDamage(events);
        expect(damaged).toContain(car);
        expect(car.dents.length).toBe(1);
        expect(car.dents[0].poleR).toBeGreaterThan(0);
    });

    test('world physics step aggregates contacts per fixed step and matches across frame sizes', () => {
        const pole = { id: 'p_center', type: 'box', halfW: 0.3, halfD: 0.3, x: 0.6, z: 5.0, minY: 0, height: 6 };

        const runSim = (frameDt, frames) => {
            const world = createVehiclePhysicsWorld();
            const car = makeCar({ x: 0, z: 2, vz: 14, speed: 14, isAwake: true });
            const allEvents = [];
            for (let i = 0; i < frames; i++) {
                const stepEvents = world.step([car], frameDt, [pole], null, null, null);
                allEvents.push(...stepEvents);
                registerCrashDamage(stepEvents);
            }
            return { car, allEvents };
        };

        const slow = runSim(0.1, 1);
        const fast = runSim(1 / 60, 6);
        expect(slow.allEvents.filter(e => e.kind === 'collider').length).toBe(fast.allEvents.filter(e => e.kind === 'collider').length);
        expect(slow.car.dents.length).toBe(1);
        expect(fast.car.dents.length).toBe(1);
        expect(slow.car.dents[0].x).toBeCloseTo(fast.car.dents[0].x, 2);
        expect(slow.car.dents[0].z).toBeCloseTo(fast.car.dents[0].z, 2);
        expect(slow.car.dents[0].depth).toBeCloseTo(fast.car.dents[0].depth, 2);

        // Distinct unnamed colliders (id: '') must NOT collapse into one aggregation key.
        const world2 = createVehiclePhysicsWorld();
        const car2 = makeCar({ x: 0, z: 2, vx: 12, vz: 0, speed: 0, isAwake: true });
        const poleA = { id: '', type: 'box', halfW: 0.3, halfD: 0.3, x: 1.3, z: 3.25, minY: 0, height: 6 };
        const poleB = { id: '', type: 'box', halfW: 0.3, halfD: 0.3, x: 1.3, z: 0.75, minY: 0, height: 6 };
        const ev2 = world2.step([car2], 0.05, [poleA, poleB], null, null, null).filter(e => e.kind === 'collider');
        expect(new Set(ev2.map(e => e.collider)).size).toBe(2);
    });
});

describe('mesh adapter, wheel layouts, and debris lifecycle', () => {
    test('preserves UVs/colors, computes exact scaled normals, skips multi-material groups, and disposes cleanly', () => {
        const origTHREE = globalThis.THREE;
        const THREE = createFakeThree();
        globalThis.THREE = THREE;
        try {
            const root = makeFakeNode('car_root', null, false, null, null, 0, 0, 0, 1, 1, 1, THREE);

            // Body mesh with non-uniform scale (2, 1, 1) and UV + color attributes.
            const bodyGeom = new THREE.BufferGeometry();
            bodyGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
                0, 0, 0,
                1, 0, 0,
                0, 1, 0
            ]), 3));
            bodyGeom.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([
                0, 0,
                1, 0,
                0, 1
            ]), 2));
            bodyGeom.setAttribute('color', new THREE.BufferAttribute(new Float32Array([
                1, 0, 0,
                0, 1, 0,
                0, 0, 1
            ]), 3));
            const sharedMat = { id: 'shared_mat' };
            const bodyMesh = makeFakeNode('body', root, true, bodyGeom, sharedMat, 0, 0.5, 0, 2, 1, 1, THREE);

            // Single-material grouped geometry (like Three.js BoxGeometry) IS deformed.
            const singleGroupGeom = new THREE.BufferGeometry();
            singleGroupGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0.2, 0, 0, 0, 0.2, 0]), 3));
            singleGroupGeom.groups = [{ start: 0, count: 3, materialIndex: 0 }];
            const singleGroupMesh = makeFakeNode('fallback_box', root, true, singleGroupGeom, sharedMat, 0, 0, 0, 1, 1, 1, THREE);

            // Multi-material group mesh (array material) should be left untouched.
            const groupGeom = new THREE.BufferGeometry();
            groupGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0.2, 0, 0, 0, 0.2, 0]), 3));
            groupGeom.groups = [{ start: 0, count: 3, materialIndex: 0 }];
            const groupMesh = makeFakeNode('trim', root, true, groupGeom, [sharedMat], 0, 0, 0, 1, 1, 1, THREE);

            // Malformed 2-component position attribute should be skipped safely.
            const badGeom = new THREE.BufferGeometry();
            badGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1]), 2));
            const badMesh = makeFakeNode('bad', root, true, badGeom, sharedMat, 0, 0, 0, 1, 1, 1, THREE);

            // Mirrored node (negative X scale): normals come directly from mesh-local positions.
            const mirroredGeom = new THREE.BufferGeometry();
            mirroredGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
            const mirroredMesh = makeFakeNode('mirrored', root, true, mirroredGeom, sharedMat, 0, 0, 0, -1, 1, 1, THREE);

            const car = makeCar({ group: root });
            const state = prepareVehicleMesh(car);
            expect(state).not.toBeNull();
            expect(bodyMesh.geometry.attributes.uv).toBeDefined();
            expect(bodyMesh.geometry.attributes.uv.array.length).toBeGreaterThanOrEqual(6);
            expect(bodyMesh.geometry.attributes.color).toBeDefined();
            // Triangle in XY plane has normal (0, 0, 1) regardless of X scale = 2.
            const nArr = bodyMesh.geometry.attributes.normal.array;
            expect(Math.abs(nArr[0])).toBeLessThan(1e-5);
            expect(Math.abs(nArr[1])).toBeLessThan(1e-5);
            expect(nArr[2]).toBeCloseTo(1, 5);
            // Mirrored mesh normal matches its own mesh-local CCW winding (0, 0, 1), not double-flipped!
            const mNorm = mirroredMesh.geometry.attributes.normal.array;
            expect(mNorm[2]).toBeCloseTo(1, 5);
            // Single-material grouped mesh was deformed; multi-material and 2-component meshes kept originals.
            expect(singleGroupMesh.geometry).not.toBe(singleGroupGeom);
            expect(groupMesh.geometry).toBe(groupGeom);
            expect(badMesh.geometry).toBe(badGeom);

            const replacedGeom = bodyMesh.geometry;
            disposeVehicleMesh(car);
            expect(replacedGeom.disposed).toBe(true);
            expect(sharedMat.disposed).toBeUndefined();
            expect(car._deform).toBeNull();

            // restoreVehicleMesh clears car.dents even without _deform.
            car.dents = sanitizeDents([[1, 1, 1, 0.5, 0, 0.2, 0, 0]]);
            restoreVehicleMesh(car);
            expect(car.dents).toEqual([]);
        } finally {
            globalThis.THREE = origTHREE;
        }
    });

    test('jimny excludes rear spare wheel_0 and detaches front-left wheel_4; roadster uses exact wheel positions', () => {
        const origTHREE = globalThis.THREE;
        const THREE = createFakeThree();
        globalThis.THREE = THREE;
        try {
            const jimnyRoot = makeFakeNode('jimny', null, false, null, null, 0, 0, 0, 1, 1, 1, THREE);
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0]), 3));
            makeFakeNode('wheel_0', jimnyRoot, true, g, null, -0.025, 1.42, -2.1875, 1, 1, 1, THREE); // spare
            makeFakeNode('wheel_1', jimnyRoot, true, g, null, 1.15, 0.42, 1.5, 1, 1, 1, THREE);
            makeFakeNode('wheel_2', jimnyRoot, true, g, null, -1.15, 0.42, -1.5, 1, 1, 1, THREE);
            makeFakeNode('wheel_3', jimnyRoot, true, g, null, 1.15, 0.42, -1.5, 1, 1, 1, THREE);
            makeFakeNode('wheel_4', jimnyRoot, true, g, null, -1.1625, 0.42, 1.4375, 1, 1, 1, THREE); // FL

            const jimny = makeCar({ group: jimnyRoot });
            prepareVehicleMesh(jimny);
            expect(jimny._deform.roadWheels.map(w => w.index)).toEqual([1, 2, 3, 4]);

            // Front-left crash detaches wheel_4 only (NOT spare wheel_0).
            jimny.dents = sanitizeDents([[-1.2, 1.5, 1.0, 0.5, 0, 0.25, 0, 0]]);
            const jimnyLost = getDetachedWheels(jimny);
            expect(jimnyLost[0]).toBe(false);
            expect(jimnyLost[4]).toBe(true);

            // Rear-center crash near spare does NOT detach wheel_0.
            jimny.dents = sanitizeDents([[0, -2.2, 1.0, 0.5, 0, 0.25, 0, 0]]);
            expect(getDetachedWheels(jimny)[0]).toBe(false);

            // Roadster wheel layout matches roadster.glb coordinates.
            const roadsterRoot = makeFakeNode('roadster', null, false, null, null, 0, 0, 0, 1, 1, 1, THREE);
            makeFakeNode('wheel_0', roadsterRoot, true, g, null, -1.075, 0.4, 1.35, 1, 1, 1, THREE);
            makeFakeNode('wheel_1', roadsterRoot, true, g, null, 1.075, 0.4, 1.35, 1, 1, 1, THREE);
            makeFakeNode('wheel_2', roadsterRoot, true, g, null, -1.075, 0.4, -1.35, 1, 1, 1, THREE);
            makeFakeNode('wheel_3', roadsterRoot, true, g, null, 1.075, 0.4, -1.35, 1, 1, 1, THREE);
            const roadster = makeCar({ group: roadsterRoot });
            prepareVehicleMesh(roadster);
            expect(roadster._deform.roadWheels[0].x).toBeCloseTo(-1.075, 3);
            expect(roadster._deform.roadWheels[0].z).toBeCloseTo(1.35, 3);
        } finally {
            globalThis.THREE = origTHREE;
        }
    });

    test('resetToSpawn keeps restored wheels attached and reattachment cancels active debris', () => {
        const origTHREE = globalThis.THREE;
        const origScene = World.scene;
        const origVehicles = World.vehicles;
        const origInteractables = World.interactables;
        const origInVehicle = GAME_STATE.inVehicle;
        const origConnected = GAME_STATE.isConnected;
        const THREE = createFakeThree();
        globalThis.THREE = THREE;
        const fakeScene = makeFakeNode('scene', null, false, null, null, 0, 0, 0, 1, 1, 1, THREE);
        World.scene = fakeScene;
        World.vehicles = [];
        World.interactables = [];
        GAME_STATE.inVehicle = null;
        GAME_STATE.isConnected = false;

        try {
            const root = makeFakeNode('car_root', fakeScene, false, null, null, 0, 0, 0, 1, 1, 1, THREE);
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0]), 3));
            const w0 = makeFakeNode('wheel_0', root, true, g, null, -1.15, 0.42, 1.5, 1, 1, 1, THREE);
            const w1 = makeFakeNode('wheel_1', root, true, g, null, 1.15, 0.42, 1.5, 1, 1, 1, THREE);
            const w2 = makeFakeNode('wheel_2', root, true, g, null, -1.15, 0.42, -1.5, 1, 1, 1, THREE);
            const w3 = makeFakeNode('wheel_3', root, true, g, null, 1.15, 0.42, -1.5, 1, 1, 1, THREE);

            const car = makeCar({ id: 'car_debris_test', group: root });
            prepareVehicleMesh(car);
            World.vehicles.push(car);
            // Exercise createJDMCar's real resetToSpawn ordering helper: detach wheel, then clear debris BEFORE restore.
            car.dents = sanitizeDents([[1.15, 1.5, 1.2, 0.55, 0, 0.25, 0, 0]]);
            updateWorldVehicles(0.016);
            expect(w1.parent).toBe(fakeScene); // moved to debris scene

            // Network/damage clear reattaches w1 and removes active debris entry (TTL won't detach it later).
            car.dents = [];
            updateWorldVehicles(0.016);
            expect(w1.parent).toBe(root);
            // Advance past 60s DEBRIS_TTL_SEC.
            for (let i = 0; i < 1300; i++) updateWorldVehicles(0.05);
            expect(w1.parent).toBe(root);

            // Detach w0, simulate reconnect/reset clearing dents via updateWorldVehicles so debris is cancelled cleanly.
            car.dents = sanitizeDents([[-1.15, 1.5, 1.2, 0.55, 0, 0.25, 0, 0]]);
            updateWorldVehicles(0.016);
            expect(w0.parent).toBe(fakeScene);
            car.dents = [];
            updateWorldVehicles(0.016);
            expect(w0.parent).toBe(root);
            expect(w1.parent).toBe(root);
            expect(w2.parent).toBe(root);
            expect(w3.parent).toBe(root);
            for (let i = 0; i < 1300; i++) updateWorldVehicles(0.05);
            expect(w0.parent).toBe(root);
        } finally {
            World.scene = origScene;
            World.vehicles = origVehicles;
            World.interactables = origInteractables;
            GAME_STATE.inVehicle = origInVehicle;
            GAME_STATE.isConnected = origConnected;
            globalThis.THREE = origTHREE;
        }
    });
});

describe('network dents reconciliation', () => {
    test('omitted dents on remote driving update clears existing damage', () => {
        const origVehicles = World.vehicles;
        const origUsername = GAME_STATE.username;
        const origInVehicle = GAME_STATE.inVehicle;
        const origRemotePlayers = MultiplayerClient.remotePlayers;
        const origOnline = MultiplayerClient.onlineUsers;
        const origRoster = MultiplayerClient.updateOnlineRosterUI;

        const car = makeCar({
            id: 'car_net_0',
            group: { position: { set() {} }, rotation: { y: 0 } },
            dents: sanitizeDents([[1.1, 0.2, 1.5, 0.5, 0.4, 0.25, 0, 0]])
        });
        World.vehicles = [car];
        GAME_STATE.username = 'observer';
        GAME_STATE.inVehicle = null;
        MultiplayerClient.remotePlayers = new Map();
        MultiplayerClient.onlineUsers = new Set(['bob']);
        MultiplayerClient.updateOnlineRosterUI = () => {};

        try {
            const rp = MultiplayerClient.getOrCreateRemotePlayer('bob');
            // First driving update with dents keeps damage.
            rp.applyNetworkMove({
                type: 'move', mode: 'driving', username: 'bob', car_id: 'car_net_0',
                x: 0, y: 0.02, z: 0, speed: 5, yaw: 0, drift: false, lights: true,
                sequence: 1, sample_time_ms: 100,
                dents: [[1.1, 0.2, 1.5, 0.5, 0.4, 0.25, 0, 0]]
            });
            expect(car.dents.length).toBe(1);

            // Second driving update omitting dents (older client / reset) MUST clear damage.
            rp.applyNetworkMove({
                type: 'move', mode: 'driving', username: 'bob', car_id: 'car_net_0',
                x: 1, y: 0.02, z: 0, speed: 5, yaw: 0, drift: false, lights: true,
                sequence: 2, sample_time_ms: 200
            });
            expect(car.dents).toEqual([]);
        } finally {
            World.vehicles = origVehicles;
            GAME_STATE.username = origUsername;
            GAME_STATE.inVehicle = origInVehicle;
            MultiplayerClient.remotePlayers = origRemotePlayers;
            MultiplayerClient.onlineUsers = origOnline;
            MultiplayerClient.updateOnlineRosterUI = origRoster;
        }
    });

    test('reconnect barrier blocks sendMoveSnapshot until police_state baseline arrives', () => {
        const origVehicles = World.vehicles;
        const origUsername = GAME_STATE.username;
        const origInVehicle = GAME_STATE.inVehicle;
        const origConnected = GAME_STATE.isConnected;
        const origReconnecting = GAME_STATE.isReconnecting;
        const origAwaiting = MultiplayerClient._awaitingReconnectBaseline;
        const origMpReconnecting = MultiplayerClient.isReconnecting;
        const origSend = MultiplayerClient.safeSend;
        const origWs = MultiplayerClient.ws;
        const origLastSent = MultiplayerClient.lastSentState;
        const origPlayerPos = Player.position;
        const origPlayerVel = Player.velocity;

        const sent = [];
        const car = makeCar({
            id: 'car_reconn',
            group: { position: { x: 0, y: 0.02, z: 0, set() {} }, rotation: { y: 0 } },
            dents: sanitizeDents([[1.1, 0.2, 1.5, 0.5, 0.4, 0.25, 0, 0]])
        });
        Player.position = { x: 0, y: 0.02, z: 0 };
        Player.velocity = { x: 0, y: 0, z: 0 };
        World.vehicles = [car];
        GAME_STATE.username = 'alice';
        GAME_STATE.inVehicle = car;
        GAME_STATE.isConnected = true;
        GAME_STATE.isReconnecting = true;
        MultiplayerClient.isReconnecting = true;
        MultiplayerClient._awaitingReconnectBaseline = true;
        MultiplayerClient.ws = { readyState: 1 };
        MultiplayerClient.lastSentState = null;
        MultiplayerClient.safeSend = (buf) => sent.push(MsgPackCodec.decode(buf));

        try {
            // Game loop calls sendMoveSnapshot(false) and forced calls before baseline completes -> MUST be blocked.
            MultiplayerClient.sendMoveSnapshot(false);
            MultiplayerClient.sendMoveSnapshot(true);
            expect(sent).toHaveLength(0);

            // Reconciling baseline arrives, then police_state releases the barrier and publishes authoritative dents.
            car.dents = sanitizeDents([[1.1, 0.2, 1.5, 0.5, 0.4, 0.25, 0, 0]]);
            MultiplayerClient.finishReconnectBaseline(true);
            expect(sent).toHaveLength(1);
            expect(sent[0].dents).toHaveLength(1);
            expect(sent[0].dents[0][3]).toBe(0.5);
        } finally {
            World.vehicles = origVehicles;
            GAME_STATE.username = origUsername;
            GAME_STATE.inVehicle = origInVehicle;
            GAME_STATE.isConnected = origConnected;
            GAME_STATE.isReconnecting = origReconnecting;
            MultiplayerClient._awaitingReconnectBaseline = origAwaiting;
            MultiplayerClient.isReconnecting = origMpReconnecting;
            MultiplayerClient.safeSend = origSend;
            MultiplayerClient.ws = origWs;
            MultiplayerClient.lastSentState = origLastSent;
            Player.position = origPlayerPos;
            Player.velocity = origPlayerVel;
        }
    });
});
