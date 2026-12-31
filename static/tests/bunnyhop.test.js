import { describe, test, expect } from 'bun:test';
import {
    WALK_SPEED,
    SPRINT_SPEED,
    AIR_MAX_WISHSPEED,
    AIR_ACCELERATE,
    CASUAL_AIR_BOOST_ACCEL,
    CASUAL_AIR_STEER_RATE,
    computeWishDirection,
    applyAirAcceleration,
    applyCasualAirAcceleration
} from '../js/bunnyhop.js';
import { Player } from '../js/entities.js';
import { GAME_STATE } from '../js/state.js';
import { clearMovementInput } from '../js/input.js';

function createMockPart() {
    return { rotation: { x: 0, y: 0, z: 0 } };
}

function setupPlayerForUpdate(position, velocity) {
    const origTHREE = globalThis.THREE;
    globalThis.THREE = {
        Vector3: class {
            constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
            set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
            copy(p) { this.x = p.x; this.y = p.y; this.z = p.z; return this; }
        }
    };
    Player.position = new globalThis.THREE.Vector3(position.x, position.y, position.z);
    Player.velocity = new globalThis.THREE.Vector3(velocity.x, velocity.y, velocity.z);
    Player.group = {
        visible: true,
        position: { set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
        rotation: { x: 0, y: 0 }
    };
    Player.head = createMockPart();
    Player.leftArm = createMockPart();
    Player.rightArm = createMockPart();
    Player.leftLeg = createMockPart();
    Player.rightLeg = createMockPart();
    Player.isGrounded = true;
    Player.isSwimming = false;
    Player.swimBlend = 0;
    Player.emoteTimer = 0;
    Player.rotationY = 0;
    GAME_STATE.inVehicle = null;
    GAME_STATE.cameraYaw = 0;
    clearMovementInput();
    return () => {
        clearMovementInput();
        Player.isSwimming = false;
        Player.swimBlend = 0;
        Player.isGrounded = true;
        globalThis.THREE = origTHREE;
    };
}

describe('Bunny hop movement helpers', () => {
    test('computeWishDirection maps camera-relative keys onto a unit direction with analog magnitude', () => {
        const forward = computeWishDirection(1, 0, 0);
        expect(forward.x).toBeCloseTo(0, 6);
        expect(forward.z).toBeCloseTo(-1, 6);
        expect(forward.magnitude).toBeCloseTo(1, 6);

        const right = computeWishDirection(0, 1, 0);
        expect(right.x).toBeCloseTo(1, 6);
        expect(right.z).toBeCloseTo(0, 6);

        const diagonal = computeWishDirection(1, 1, 0);
        expect(Math.hypot(diagonal.x, diagonal.z)).toBeCloseTo(1, 6);
        expect(diagonal.magnitude).toBeCloseTo(1, 6);

        const analog = computeWishDirection(0.5, 0, 0);
        expect(Math.hypot(analog.x, analog.z)).toBeCloseTo(1, 6);
        expect(analog.magnitude).toBeCloseTo(0.5, 6);

        const idle = computeWishDirection(0, 0, 0);
        expect(idle.magnitude).toBe(0);
        expect(idle.x).toBe(0);
        expect(idle.z).toBe(0);
    });

    test('applyAirAcceleration accelerates toward the wish direction but never past wishspeed while aligned', () => {
        const velocity = { x: 0, z: 0 };
        const wish = { x: 0, z: -1 };
        for (let i = 0; i < 120; i++) {
            applyAirAcceleration(velocity, wish, WALK_SPEED, AIR_ACCELERATE, 1 / 60);
        }
        const speed = Math.hypot(velocity.x, velocity.z);
        expect(speed).toBeGreaterThan(WALK_SPEED - 0.01);
        expect(speed).toBeLessThanOrEqual(WALK_SPEED + 1e-9);

        // Already faster than wishspeed along the wish direction: no further push.
        const fast = { x: 0, z: -20 };
        applyAirAcceleration(fast, wish, WALK_SPEED, AIR_ACCELERATE, 1 / 60);
        expect(fast.z).toBe(-20);
    });

    test('proper strafing grows speed without a cap; fixed-yaw strafing saturates', () => {
        const dt = 1 / 60;

        // Proper strafe: hold D while turning so the wish direction stays just ahead
        // of the velocity (projection below wishspeed by exactly one tick of accel).
        const velocity = { x: 0, z: -WALK_SPEED };
        let yaw = 0;
        const samples = [];
        for (let i = 0; i < 3600; i++) {
            const speed = Math.hypot(velocity.x, velocity.z);
            const accelDelta = AIR_ACCELERATE * AIR_MAX_WISHSPEED * dt;
            const cosTheta = speed > 0
                ? Math.max(0, Math.min(1, (AIR_MAX_WISHSPEED - accelDelta) / speed))
                : 0;
            const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
            // Rotate velocity direction by +theta to get the optimal wish direction.
            const vLen = speed || 1;
            const vx = velocity.x / vLen;
            const vz = velocity.z / vLen;
            // 2D rotation in (x, z) plane.
            const wishX = vx * cosTheta - vz * sinTheta;
            const wishZ = vz * cosTheta + vx * sinTheta;
            // Hold D: wishDir = (cos yaw, -sin yaw).
            yaw = Math.atan2(-wishZ, wishX);
            const wish = computeWishDirection(0, 1, yaw);
            applyAirAcceleration(velocity, wish, AIR_MAX_WISHSPEED * wish.magnitude, AIR_ACCELERATE, dt);
            if ((i + 1) % 600 === 0) samples.push(Math.hypot(velocity.x, velocity.z));
        }

        // Samples every 10s: speed grows like sqrt(t) with no ceiling.
        expect(samples[0]).toBeGreaterThan(SPRINT_SPEED);
        expect(samples[0]).toBeGreaterThan(30);
        expect(samples[5]).toBeGreaterThan(80);
        expect(samples[5]).toBeGreaterThan(samples[0]);

        // Bad strafe: hold D with fixed camera yaw. Acceleration stops once the
        // velocity projection along the wish direction reaches wishspeed.
        const bad = { x: 0, z: -WALK_SPEED };
        const fixedWish = computeWishDirection(0, 1, 0);
        for (let i = 0; i < 240; i++) {
            applyAirAcceleration(bad, fixedWish, WALK_SPEED, AIR_ACCELERATE, dt);
        }
        const badSpeed = Math.hypot(bad.x, bad.z);
        expect(badSpeed).toBeLessThan(SPRINT_SPEED);
        const before = bad.x;
        applyAirAcceleration(bad, fixedWish, WALK_SPEED, AIR_ACCELERATE, dt);
        expect(bad.x).toBe(before);
    });

    test('casual boost accelerates automatically from rest and grows linearly with no cap', () => {
        const dt = 1 / 60;
        const velocity = { x: 0, z: 0 };
        const wish = computeWishDirection(1, 0, 0);
        applyCasualAirAcceleration(velocity, wish, dt, wish.magnitude);
        expect(Math.hypot(velocity.x, velocity.z)).toBeCloseTo(CASUAL_AIR_BOOST_ACCEL * dt, 6);
        expect(velocity.z).toBeLessThan(0);

        const samples = [];
        for (let i = 0; i < 3600; i++) {
            applyCasualAirAcceleration(velocity, wish, dt, wish.magnitude);
            if ((i + 1) % 600 === 0) samples.push(Math.hypot(velocity.x, velocity.z));
        }
        // Every 10s adds 35 m/s; no ceiling appears.
        expect(samples[0]).toBeGreaterThan(30);
        expect(samples[5]).toBeGreaterThan(samples[0] * 5);
    });

    test('casual boost turns velocity toward the held direction at a bounded rate', () => {
        const dt = 1 / 60;
        const velocity = { x: 0, z: -10 };
        const east = computeWishDirection(0, 1, 0);
        const speedBefore = Math.hypot(velocity.x, velocity.z);
        applyCasualAirAcceleration(velocity, east, dt, 1);
        expect(velocity.x).toBeGreaterThan(0);
        expect(velocity.z).toBeLessThan(0);
        const angleTurned = Math.atan2(velocity.x, -velocity.z);
        expect(angleTurned).toBeCloseTo(CASUAL_AIR_STEER_RATE * dt, 6);
        expect(Math.hypot(velocity.x, velocity.z)).toBeCloseTo(speedBefore + CASUAL_AIR_BOOST_ACCEL * dt, 6);

        // After a second of holding sideways, velocity has aligned with the input and keeps speeding up.
        for (let i = 0; i < 59; i++) {
            applyCasualAirAcceleration(velocity, east, dt, 1);
        }
        expect(velocity.x).toBeGreaterThan(13);
        expect(Math.abs(velocity.z)).toBeLessThan(0.5);
    });
});

describe('Player bunny hop integration', () => {
    test('holding Space jumps again on every landing', () => {
        const cleanup = setupPlayerForUpdate({ x: 0, y: 0, z: 22 }, { x: 0, y: 0, z: 0 });
        try {
            GAME_STATE.keys.space = true;
            let landings = 0;
            let peakY = 0;
            for (let i = 0; i < 180; i++) {
                Player.update(1 / 60, new Map());
                if (Player.isGrounded) landings++;
                peakY = Math.max(peakY, Player.position.y);
            }
            expect(peakY).toBeGreaterThan(0.5);
            expect(landings).toBeGreaterThanOrEqual(2);
        } finally {
            cleanup();
        }
    });

    test('jumping preserves horizontal momentum and air input does not overwrite it', () => {
        const cleanup = setupPlayerForUpdate({ x: 50, y: 1000, z: 0 }, { x: 6, y: 0, z: -6 });
        try {
            Player.isGrounded = false;
            GAME_STATE.keys.w = true;
            for (let i = 0; i < 10; i++) {
                Player.update(1 / 60, new Map());
            }
            expect(Player.velocity.x).toBeCloseTo(6, 6);
            const speed = Math.hypot(Player.velocity.x, Player.velocity.z);
            expect(speed).toBeGreaterThanOrEqual(Math.hypot(6, 6) - 1e-6);
            expect(Player.isGrounded).toBe(false);
        } finally {
            cleanup();
        }
    });

    test('holding Space on ground keeps speed through repeated hops', () => {
        const cleanup = setupPlayerForUpdate({ x: 0, y: 0, z: 22 }, { x: 0, y: 0, z: -WALK_SPEED });
        try {
            const dt = 1 / 60;
            Player.isGrounded = true;
            GAME_STATE.keys.space = true;

            // First tick jumps from the ground and keeps the horizontal speed instead
            // of letting ground movement overwrite it.
            Player.update(dt, new Map());
            expect(Player.isGrounded).toBe(false);
            expect(Player.velocity.y).toBeGreaterThan(9.3);
            const launchSpeed = Math.hypot(Player.velocity.x, Player.velocity.z);
            expect(launchSpeed).toBeCloseTo(WALK_SPEED, 6);

            // No directional input while airborne: momentum stays untouched until landing.
            let landed = false;
            for (let i = 0; i < 120; i++) {
                Player.update(dt, new Map());
                if (Player.isGrounded) { landed = true; break; }
            }
            expect(landed).toBe(true);
            const landingSpeed = Math.hypot(Player.velocity.x, Player.velocity.z);
            expect(landingSpeed).toBeCloseTo(launchSpeed, 6);

            // Space is still held: the next tick hops again before ground friction or
            // ground speed can touch the horizontal velocity.
            Player.update(dt, new Map());
            expect(Player.isGrounded).toBe(false);
            expect(Player.velocity.y).toBeGreaterThan(9.3);
            expect(Math.hypot(Player.velocity.x, Player.velocity.z)).toBeCloseTo(landingSpeed, 6);
        } finally {
            cleanup();
        }
    });

    test('air strafing through Player.update accelerates past sprint speed', () => {
        const cleanup = setupPlayerForUpdate({ x: 50, y: 1000, z: 0 }, { x: 0, y: 0, z: -WALK_SPEED });
        try {
            Player.isGrounded = false;
            GAME_STATE.keys.d = true;
            const dt = 1 / 60;
            for (let i = 0; i < 300; i++) {
                const speed = Math.hypot(Player.velocity.x, Player.velocity.z);
                const accelDelta = AIR_ACCELERATE * AIR_MAX_WISHSPEED * dt;
                const cosTheta = Math.max(0, Math.min(1, (AIR_MAX_WISHSPEED - accelDelta) / speed));
                const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
                const vx = Player.velocity.x / speed;
                const vz = Player.velocity.z / speed;
                const wishX = vx * cosTheta - vz * sinTheta;
                const wishZ = vz * cosTheta + vx * sinTheta;
                GAME_STATE.cameraYaw = Math.atan2(-wishZ, wishX);
                Player.update(dt, new Map());
            }
            const finalSpeed = Math.hypot(Player.velocity.x, Player.velocity.z);
            expect(finalSpeed).toBeGreaterThan(SPRINT_SPEED);
        } finally {
            cleanup();
        }
    });

    test('holding Space + W auto-accelerates in air without turning the camera', () => {
        const cleanup = setupPlayerForUpdate({ x: 50, y: 1000, z: 0 }, { x: 0, y: 0, z: -WALK_SPEED });
        try {
            Player.isGrounded = false;
            GAME_STATE.keys.space = true;
            GAME_STATE.keys.w = true;
            for (let i = 0; i < 180; i++) {
                Player.update(1 / 60, new Map());
            }
            const speed = Math.hypot(Player.velocity.x, Player.velocity.z);
            expect(speed).toBeGreaterThan(WALK_SPEED + 9.5);
            const dirX = Player.velocity.x / speed;
            const dirZ = Player.velocity.z / speed;
            expect(dirX).toBeLessThan(0.01);
            expect(dirZ).toBeCloseTo(-1, 2);
        } finally {
            cleanup();
        }
    });
});