import { describe, test, expect } from 'bun:test';
import {
    WALK_SPEED,
    SPRINT_SPEED,
    MAX_BUNNYHOP_SPEED,
    JUMP_SPEED,
    AIR_MAX_WISHSPEED,
    AIR_ACCELERATE,
    CASUAL_AIR_BOOST_ACCEL,
    CASUAL_AIR_STEER_RATE,
    computeWishDirection,
    applyAirAcceleration,
    applyCasualAirAcceleration,
    clampHorizontalSpeed
} from '../js/bunnyhop.js';
import { Player, toggleVehicleDrive } from '../js/entities.js';
import { GAME_STATE } from '../js/state.js';
import { bindInputControls, clearMovementInput, clearJumpAndBrakeInput } from '../js/input.js';
import { PhysicsEngine } from '../js/physics.js';
import { SoundManager } from '../js/audio.js';
import { World } from '../js/world.js';
import { MultiplayerClient } from '../js/network.js';

function createMockPart() {
    return { rotation: { x: 0, y: 0, z: 0 } };
}

function setupPlayerForUpdate(position, velocity) {
    const origTHREE = globalThis.THREE;
    const origPosition = Player.position;
    const origVelocity = Player.velocity;
    const origGroup = Player.group;
    const origHead = Player.head;
    const origLeftArm = Player.leftArm;
    const origRightArm = Player.rightArm;
    const origLeftLeg = Player.leftLeg;
    const origRightLeg = Player.rightLeg;
    const origIsGrounded = Player.isGrounded;
    const origIsSwimming = Player.isSwimming;
    const origSwimBlend = Player.swimBlend;
    const origEmoteTimer = Player.emoteTimer;
    const origRotationY = Player.rotationY;
    const origInVehicle = GAME_STATE.inVehicle;
    const origCameraYaw = GAME_STATE.cameraYaw;
    const origEncounter = GAME_STATE.activePoliceEncounter;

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
    GAME_STATE.activePoliceEncounter = null;
    PhysicsEngine.clear();
    clearMovementInput();
    return () => {
        clearMovementInput();
        PhysicsEngine.clear();
        Player.position = origPosition;
        Player.velocity = origVelocity;
        Player.group = origGroup;
        Player.head = origHead;
        Player.leftArm = origLeftArm;
        Player.rightArm = origRightArm;
        Player.leftLeg = origLeftLeg;
        Player.rightLeg = origRightLeg;
        Player.isGrounded = origIsGrounded;
        Player.isSwimming = origIsSwimming;
        Player.swimBlend = origSwimBlend;
        Player.emoteTimer = origEmoteTimer;
        Player.rotationY = origRotationY;
        GAME_STATE.inVehicle = origInVehicle;
        GAME_STATE.cameraYaw = origCameraYaw;
        GAME_STATE.activePoliceEncounter = origEncounter;
        globalThis.THREE = origTHREE;
    };
}

describe('Bunny hop movement helpers', () => {
    test('MAX_BUNNYHOP_SPEED is 1.5x sprint speed and clampHorizontalSpeed scales proportionally', () => {
        expect(MAX_BUNNYHOP_SPEED).toBeCloseTo(SPRINT_SPEED * 1.5, 6);
        expect(MAX_BUNNYHOP_SPEED).toBeCloseTo(21.75, 6);

        const vel = { x: 30, z: -40 };
        clampHorizontalSpeed(vel, MAX_BUNNYHOP_SPEED);
        expect(Math.hypot(vel.x, vel.z)).toBeCloseTo(MAX_BUNNYHOP_SPEED, 6);
        expect(vel.x / vel.z).toBeCloseTo(30 / -40, 6);
    });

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

    test('proper strafing accelerates past sprint and caps at MAX_BUNNYHOP_SPEED; fixed-yaw strafing saturates below sprint', () => {
        const dt = 1 / 60;

        // Proper strafe: hold D while turning so the wish direction stays just ahead
        // of the velocity (projection below wishspeed by exactly one tick of accel).
        const velocity = { x: 0, z: -WALK_SPEED };
        let yaw = 0;
        for (let i = 0; i < 3600; i++) {
            const speed = Math.hypot(velocity.x, velocity.z);
            const accelDelta = AIR_ACCELERATE * AIR_MAX_WISHSPEED * dt;
            const cosTheta = speed > 0
                ? Math.max(0, Math.min(1, (AIR_MAX_WISHSPEED - accelDelta) / speed))
                : 0;
            const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
            const vLen = speed || 1;
            const vx = velocity.x / vLen;
            const vz = velocity.z / vLen;
            const wishX = vx * cosTheta - vz * sinTheta;
            const wishZ = vz * cosTheta + vx * sinTheta;
            yaw = Math.atan2(-wishZ, wishX);
            const wish = computeWishDirection(0, 1, yaw);
            applyAirAcceleration(velocity, wish, AIR_MAX_WISHSPEED * wish.magnitude, AIR_ACCELERATE, dt);
            expect(Math.hypot(velocity.x, velocity.z)).toBeLessThanOrEqual(MAX_BUNNYHOP_SPEED + 1e-9);
        }

        expect(Math.hypot(velocity.x, velocity.z)).toBeCloseTo(MAX_BUNNYHOP_SPEED, 5);
        expect(Math.hypot(velocity.x, velocity.z)).toBeGreaterThan(SPRINT_SPEED);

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

    test('casual boost ramps smoothly from rest to walk speed and caps at MAX_BUNNYHOP_SPEED', () => {
        const dt = 1 / 60;
        const velocity = { x: 0, z: 0 };
        const wish = computeWishDirection(1, 0, 0);

        // Standing start ramps at baseSpeed (WALK_SPEED) instead of crawling at 3.5 m/s^2.
        applyCasualAirAcceleration(velocity, wish, dt, wish.magnitude);
        expect(Math.hypot(velocity.x, velocity.z)).toBeCloseTo(WALK_SPEED * dt, 6);
        expect(velocity.z).toBeLessThan(0);

        for (let i = 0; i < 59; i++) {
            applyCasualAirAcceleration(velocity, wish, dt, wish.magnitude);
        }
        expect(Math.hypot(velocity.x, velocity.z)).toBeGreaterThanOrEqual(WALK_SPEED - 0.1);

        for (let i = 0; i < 3600; i++) {
            applyCasualAirAcceleration(velocity, wish, dt, wish.magnitude);
            expect(Math.hypot(velocity.x, velocity.z)).toBeLessThanOrEqual(MAX_BUNNYHOP_SPEED + 1e-9);
        }
        expect(Math.hypot(velocity.x, velocity.z)).toBeCloseTo(MAX_BUNNYHOP_SPEED, 5);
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
    test('holding Space re-jumps immediately on landing with no 1-frame grounded gap', () => {
        const cleanup = setupPlayerForUpdate({ x: 0, y: 0, z: 22 }, { x: 0, y: 0, z: 0 });
        try {
            GAME_STATE.keys.space = true;
            let reJumps = 0;
            let groundedFrames = 0;
            let peakY = 0;
            let prevVy = 0;
            for (let i = 0; i < 180; i++) {
                Player.update(1 / 60, new Map());
                if (Player.isGrounded) groundedFrames++;
                if (prevVy < 0 && Player.velocity.y > JUMP_SPEED - 0.5) reJumps++;
                prevVy = Player.velocity.y;
                peakY = Math.max(peakY, Player.position.y);
            }
            expect(peakY).toBeGreaterThan(0.5);
            expect(reJumps).toBeGreaterThanOrEqual(2);
            expect(groundedFrames).toBe(0);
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

    test('holding Space on ground keeps speed through repeated hops without grounded frames', () => {
        const cleanup = setupPlayerForUpdate({ x: 0, y: 0, z: 22 }, { x: 0, y: 0, z: -WALK_SPEED });
        try {
            const dt = 1 / 60;
            Player.isGrounded = true;
            GAME_STATE.keys.space = true;

            Player.update(dt, new Map());
            expect(Player.isGrounded).toBe(false);
            expect(Player.velocity.y).toBeGreaterThan(9.3);
            const launchSpeed = Math.hypot(Player.velocity.x, Player.velocity.z);
            expect(launchSpeed).toBeCloseTo(WALK_SPEED, 6);

            let reJumped = false;
            let prevVy = Player.velocity.y;
            for (let i = 0; i < 120; i++) {
                Player.update(dt, new Map());
                expect(Player.isGrounded).toBe(false);
                if (prevVy < 0 && Player.velocity.y > JUMP_SPEED - 0.5) {
                    reJumped = true;
                    break;
                }
                prevVy = Player.velocity.y;
            }
            expect(reJumped).toBe(true);
            expect(Math.hypot(Player.velocity.x, Player.velocity.z)).toBeCloseTo(launchSpeed, 6);
        } finally {
            cleanup();
        }
    });

    test('air strafing through Player.update accelerates past sprint speed and caps at MAX_BUNNYHOP_SPEED', () => {
        const cleanup = setupPlayerForUpdate({ x: 50, y: 2000, z: 0 }, { x: 0, y: 0, z: -WALK_SPEED });
        try {
            Player.isGrounded = false;
            GAME_STATE.keys.d = true;
            const dt = 1 / 60;
            for (let i = 0; i < 600; i++) {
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
                expect(Math.hypot(Player.velocity.x, Player.velocity.z)).toBeLessThanOrEqual(MAX_BUNNYHOP_SPEED + 1e-9);
            }
            const finalSpeed = Math.hypot(Player.velocity.x, Player.velocity.z);
            expect(finalSpeed).toBeGreaterThan(SPRINT_SPEED);
            expect(finalSpeed).toBeCloseTo(MAX_BUNNYHOP_SPEED, 5);
        } finally {
            cleanup();
        }
    });

    test('holding Space + W auto-accelerates in air and caps at MAX_BUNNYHOP_SPEED', () => {
        const cleanup = setupPlayerForUpdate({ x: 50, y: 1000, z: 0 }, { x: 0, y: 0, z: -WALK_SPEED });
        try {
            Player.isGrounded = false;
            GAME_STATE.keys.space = true;
            GAME_STATE.keys.w = true;
            for (let i = 0; i < 400; i++) {
                Player.update(1 / 60, new Map());
                expect(Math.hypot(Player.velocity.x, Player.velocity.z)).toBeLessThanOrEqual(MAX_BUNNYHOP_SPEED + 1e-9);
            }
            const speed = Math.hypot(Player.velocity.x, Player.velocity.z);
            expect(speed).toBeCloseTo(MAX_BUNNYHOP_SPEED, 5);
            const dirX = Player.velocity.x / speed;
            const dirZ = Player.velocity.z / speed;
            expect(dirX).toBeLessThan(0.01);
            expect(dirZ).toBeCloseTo(-1, 2);
        } finally {
            cleanup();
        }
    });

    test('standing start with Space + W reaches walk speed in ~1s and caps at MAX_BUNNYHOP_SPEED', () => {
        const cleanup = setupPlayerForUpdate({ x: 50, y: 1000, z: 0 }, { x: 0, y: 0, z: 0 });
        try {
            Player.isGrounded = false;
            GAME_STATE.keys.space = true;
            GAME_STATE.keys.w = true;
            for (let i = 0; i < 60; i++) {
                Player.update(1 / 60, new Map());
            }
            expect(Math.hypot(Player.velocity.x, Player.velocity.z)).toBeGreaterThanOrEqual(WALK_SPEED - 0.1);
            for (let i = 0; i < 420; i++) {
                Player.update(1 / 60, new Map());
            }
            expect(Math.hypot(Player.velocity.x, Player.velocity.z)).toBeCloseTo(MAX_BUNNYHOP_SPEED, 5);
        } finally {
            cleanup();
        }
    });

    test('jumping and auto-hop are disabled in shallow and deep water', () => {
        const origPlay = SoundManager.playActionSound;
        let jumpSoundCalls = 0;
        SoundManager.playActionSound = (type) => {
            if (type === 'jump') jumpSoundCalls++;
        };

        try {
            for (const pos of [
                { x: -24, y: -1.628, z: 22 },
                { x: -27, y: -1.5, z: 22 },
                { x: -50, y: -2.6, z: 22 }
            ]) {
                const cleanup = setupPlayerForUpdate(pos, { x: 0, y: 0, z: 0 });
                try {
                    Player.isGrounded = true;
                    Player.isSwimming = pos.x <= -50;
                    Player.swimBlend = pos.x <= -50 ? 1 : 0;
                    jumpSoundCalls = 0;

                    Player.jump();
                    expect(Player.velocity.y).toBe(0);
                    expect(jumpSoundCalls).toBe(0);

                    GAME_STATE.keys.space = true;
                    GAME_STATE.keys.w = true;
                    for (let i = 0; i < 60; i++) {
                        Player.update(1 / 60, new Map());
                    }
                    expect(jumpSoundCalls).toBe(0);
                    expect(Player.velocity.y).toBe(0);
                    expect(Math.hypot(Player.velocity.x, Player.velocity.z)).toBeLessThanOrEqual(WALK_SPEED + 1e-6);
                } finally {
                    cleanup();
                }
            }
        } finally {
            SoundManager.playActionSound = origPlay;
        }
    });

    test('jumping is still allowed on a pier above water', () => {
        const cleanup = setupPlayerForUpdate({ x: -35, y: 0.3, z: 0 }, { x: 0, y: 0, z: 0 });
        try {
            PhysicsEngine.addBoxCollider(-35, 0, 20, 10, 0.3, true, 'pier', 0, -0.3, 'pier');
            Player.isGrounded = true;
            expect(Player.isInWater()).toBe(false);
            Player.jump();
            expect(Player.isGrounded).toBe(false);
            expect(Player.velocity.y).toBeCloseTo(JUMP_SPEED, 6);
        } finally {
            cleanup();
        }
    });

    test('collision substepping prevents tunneling and reconciles blocked velocity', () => {
        const cleanup = setupPlayerForUpdate({ x: 50, y: 0.5, z: 0 }, { x: MAX_BUNNYHOP_SPEED, y: 0, z: 0 });
        try {
            PhysicsEngine.addBoxCollider(51.2, 0, 1.0, 20, 5.0, false, 'wall', 0, 0, 'wall');
            Player.isGrounded = false;
            GAME_STATE.keys.space = true;
            GAME_STATE.keys.d = true;
            // With dt=0.05 at 21.75 m/s a single step moves 1.0875m, enough to jump past thin walls without substepping.
            Player.update(0.05, new Map());
            expect(Player.position.x).toBeLessThan(50.7);
            expect(Math.abs(Player.velocity.x)).toBeLessThan(MAX_BUNNYHOP_SPEED * 0.5);

            // Second frame pressed directly into the wall drops velocity to 0 instead of accumulating phantom speed.
            Player.velocity.x = MAX_BUNNYHOP_SPEED;
            Player.update(0.05, new Map());
            expect(Player.position.x).toBeLessThan(50.7);
            expect(Math.abs(Player.velocity.x)).toBeLessThan(1.0);
        } finally {
            cleanup();
        }
    });

    test('map boundary clamp zeroes outward velocity', () => {
        const cleanup = setupPlayerForUpdate({ x: 293.9, y: 0.5, z: 0 }, { x: MAX_BUNNYHOP_SPEED, y: 0, z: 0 });
        try {
            Player.isGrounded = false;
            GAME_STATE.keys.space = true;
            GAME_STATE.keys.d = true;
            Player.update(1 / 60, new Map());
            expect(Player.position.x).toBeCloseTo(294, 6);
            expect(Player.velocity.x).toBe(0);
        } finally {
            cleanup();
        }
    });

    test('active police encounter stops mid-air bunny-hop drift', () => {
        const cleanup = setupPlayerForUpdate({ x: 50, y: 10, z: 0 }, { x: 0, y: 0, z: -MAX_BUNNYHOP_SPEED });
        try {
            Player.isGrounded = false;
            GAME_STATE.activePoliceEncounter = { encounter_id: 'enc_1', stage: 'opening' };
            Player.update(1 / 60, new Map());
            expect(Player.velocity.x).toBe(0);
            expect(Player.velocity.z).toBe(0);
        } finally {
            cleanup();
        }
    });

    test('ControlLeft and KeyB activate handbrake without setting space or jumping', () => {
        const origDocument = globalThis.document;
        const origWindow = globalThis.window;
        const origConnected = GAME_STATE.isConnected;
        const listeners = {};
        const cleanup = setupPlayerForUpdate({ x: 0, y: 0, z: 22 }, { x: 0, y: 0, z: 0 });
        try {
            GAME_STATE.isConnected = true;
            globalThis.document = {
                documentElement: { style: { setProperty: () => {} } },
                activeElement: null,
                getElementById: () => null,
                querySelectorAll: () => [],
                addEventListener: () => {},
                removeEventListener: () => {}
            };
            globalThis.window = {
                innerWidth: 1280,
                innerHeight: 720,
                addEventListener: (ev, fn) => {
                    listeners[ev] = listeners[ev] || [];
                    listeners[ev].push(fn);
                },
                removeEventListener: () => {}
            };
            bindInputControls();

            const dispatch = (ev, code, extra = {}) => {
                for (const fn of listeners[ev] || []) {
                    fn({ code, preventDefault: () => {}, stopPropagation: () => {}, ...extra });
                }
            };

            dispatch('keydown', 'ControlLeft');
            expect(GAME_STATE.keys.handbrake).toBe(true);
            expect(GAME_STATE.keys.space).toBe(false);
            expect(Player.isGrounded).toBe(true);
            expect(Player.velocity.y).toBe(0);

            dispatch('keydown', 'ControlRight');
            dispatch('keyup', 'ControlLeft');
            expect(GAME_STATE.keys.handbrake).toBe(true);
            dispatch('keydown', 'Numpad0');
            dispatch('keyup', 'ControlRight');
            expect(GAME_STATE.keys.handbrake).toBe(true);
            dispatch('keydown', 'KeyB');
            dispatch('keyup', 'Numpad0');
            expect(GAME_STATE.keys.handbrake).toBe(true);
            dispatch('keyup', 'KeyB');
            expect(GAME_STATE.keys.handbrake).toBe(false);

            dispatch('keydown', 'ControlLeft');
            dispatch('keydown', 'Space');
            expect(GAME_STATE.keys.space).toBe(true);
            expect(GAME_STATE.keys.handbrake).toBe(true);
            expect(Player.isGrounded).toBe(false);
            expect(Player.velocity.y).toBeCloseTo(JUMP_SPEED, 6);
            dispatch('keyup', 'Space');
            expect(GAME_STATE.keys.space).toBe(false);
            expect(GAME_STATE.keys.handbrake).toBe(true);
            dispatch('keyup', 'ControlLeft');
            expect(GAME_STATE.keys.handbrake).toBe(false);
        } finally {
            GAME_STATE.isConnected = origConnected;
            globalThis.document = origDocument;
            globalThis.window = origWindow;
            cleanup();
        }
    });

    test('descending across shoreline into water at dt=0.05 does not auto-hop', () => {
        const origPlay = SoundManager.playActionSound;
        let jumpSoundCalls = 0;
        SoundManager.playActionSound = (type) => {
            if (type === 'jump') jumpSoundCalls++;
        };
        const cleanup = setupPlayerForUpdate({ x: -22.1, y: -0.84, z: 22 }, { x: 0, y: -11, z: 0 });
        try {
            Player.isGrounded = false;
            GAME_STATE.keys.space = true;
            Player.update(0.05, new Map());
            expect(Player.isInWater()).toBe(true);
            expect(Player.velocity.y).toBe(0);
            expect(jumpSoundCalls).toBe(0);
        } finally {
            SoundManager.playActionSound = origPlay;
            cleanup();
        }
    });

    test('first-frame wall impact and diagonal slide remove inward normal velocity immediately', () => {
        // Head-on impact late in the frame (moves 0.18m before touching wall at x = 50.7)
        const cleanup = setupPlayerForUpdate({ x: 50.0, y: 0.5, z: 0 }, { x: MAX_BUNNYHOP_SPEED, y: 0, z: 0 });
        try {
            PhysicsEngine.addBoxCollider(51.2, 0, 1.0, 20, 5.0, false, 'wall', 0, 0, 'wall');
            Player.isGrounded = false;
            Player.update(1 / 60, new Map());
            expect(Player.position.x).toBeLessThan(50.25);
            expect(Math.abs(Player.velocity.x)).toBeLessThan(1e-6);
        } finally {
            cleanup();
        }

        // Diagonal wall slide preserves tangential Z velocity while zeroing normal X velocity
        const cleanup2 = setupPlayerForUpdate({ x: 50.0, y: 0.5, z: 0 }, { x: 10, y: 0, z: -10 });
        try {
            PhysicsEngine.addBoxCollider(51.2, 0, 1.0, 20, 5.0, false, 'wall', 0, 0, 'wall');
            Player.isGrounded = false;
            Player.update(0.05, new Map());
            expect(Math.abs(Player.velocity.x)).toBeLessThan(1e-6);
            expect(Player.velocity.z).toBeCloseTo(-10, 4);
        } finally {
            cleanup2();
        }
    });

    test('NPC push is applied once per update regardless of collision substeps', () => {
        const origNpcs = World.npcs;
        const cleanup = setupPlayerForUpdate({ x: 50.0, y: 0.0, z: 0 }, { x: MAX_BUNNYHOP_SPEED, y: 0, z: 0 });
        try {
            const npc = { group: { position: { x: 51.0, y: 0, z: 0 } } };
            World.npcs = [npc];
            Player.isGrounded = false;
            Player.update(0.05, new Map());
            // At 21.75 m/s and dt=0.05 (4 substeps), NPC must move at most 0.08, never 0.32.
            const npcMoved = Math.hypot(npc.group.position.x - 51.0, npc.group.position.z);
            expect(npcMoved).toBeGreaterThan(0);
            expect(npcMoved).toBeLessThanOrEqual(0.08 + 1e-6);
        } finally {
            World.npcs = origNpcs;
            cleanup();
        }
    });

    test('casual boost piecewise ramp matches across 20, 60, and 120 Hz without overshooting baseSpeed', () => {
        const wish = computeWishDirection(1, 0, 0);
        const runFor = (hz, baseSpeed) => {
            const dt = 1 / hz;
            const velocity = { x: 0, z: 0 };
            for (let i = 0; i < hz * 2; i++) {
                applyCasualAirAcceleration(velocity, wish, dt, 1, CASUAL_AIR_BOOST_ACCEL, CASUAL_AIR_STEER_RATE, MAX_BUNNYHOP_SPEED, baseSpeed);
            }
            return Math.hypot(velocity.x, velocity.z);
        };
        const w20 = runFor(20, WALK_SPEED);
        const w60 = runFor(60, WALK_SPEED);
        const w120 = runFor(120, WALK_SPEED);
        expect(w20).toBeCloseTo(w60, 5);
        expect(w60).toBeCloseTo(w120, 5);

        const s20 = runFor(20, SPRINT_SPEED);
        const s60 = runFor(60, SPRINT_SPEED);
        const s120 = runFor(120, SPRINT_SPEED);
        expect(s20).toBeCloseTo(s60, 5);
        expect(s60).toBeCloseTo(s120, 5);
        // After 1s of sprint ramp (14.5) + 1s of boost (3.5) = 18.0 m/s exactly.
        expect(s60).toBeCloseTo(SPRINT_SPEED + CASUAL_AIR_BOOST_ACCEL, 5);
    });

    test('vehicle enter/exit clears held Space/handbrake sources and ignores key auto-repeat', () => {
        const origDocument = globalThis.document;
        const origWindow = globalThis.window;
        const origConnected = GAME_STATE.isConnected;
        const listeners = {};
        const cleanup = setupPlayerForUpdate({ x: 0, y: 0, z: 22 }, { x: 0, y: 0, z: 0 });
        try {
            GAME_STATE.isConnected = true;
            globalThis.document = {
                documentElement: { style: { setProperty: () => {} } },
                activeElement: null,
                getElementById: () => null,
                querySelectorAll: () => [],
                addEventListener: () => {},
                removeEventListener: () => {}
            };
            globalThis.window = {
                innerWidth: 1280,
                innerHeight: 720,
                addEventListener: (ev, fn) => {
                    listeners[ev] = listeners[ev] || [];
                    listeners[ev].push(fn);
                },
                removeEventListener: () => {}
            };
            bindInputControls();

            const dispatch = (ev, code, extra = {}) => {
                for (const fn of listeners[ev] || []) {
                    fn({ code, preventDefault: () => {}, stopPropagation: () => {}, ...extra });
                }
            };

            const mockCar = {
                id: 'car_0',
                name: 'Mark II',
                group: { position: { x: 0, y: 0, z: 20 }, rotation: { y: 0 } },
                speed: 0, vx: 0, vz: 0, yawRate: 0, tractionLoss: 0
            };

            // Hold Space while entering car -> cleared immediately
            dispatch('keydown', 'Space');
            expect(GAME_STATE.keys.space).toBe(true);
            toggleVehicleDrive(mockCar, null, { force: true, silent: true, skipSnapshot: true });
            expect(GAME_STATE.inVehicle).toBe(mockCar);
            expect(GAME_STATE.keys.space).toBe(false);
            expect(GAME_STATE.keys.handbrake).toBe(false);

            // Re-press Space + alt-brake while driving, then exit -> cleared and repeat does not resurrect
            dispatch('keydown', 'Space');
            dispatch('keydown', 'ControlLeft');
            expect(GAME_STATE.keys.space).toBe(true);
            expect(GAME_STATE.keys.handbrake).toBe(true);
            toggleVehicleDrive(mockCar, null, { force: true, silent: true, skipSnapshot: true });
            expect(GAME_STATE.inVehicle).toBeNull();
            expect(GAME_STATE.keys.space).toBe(false);
            expect(GAME_STATE.keys.handbrake).toBe(false);

            dispatch('keydown', 'Space', { repeat: true });
            dispatch('keydown', 'ControlLeft', { repeat: true });
            dispatch('keydown', 'KeyW');
            expect(GAME_STATE.keys.space).toBe(false);
            expect(GAME_STATE.keys.handbrake).toBe(false);

            // Also verify helper directly
            clearJumpAndBrakeInput();
            expect(GAME_STATE.keys.space).toBe(false);
            expect(GAME_STATE.keys.handbrake).toBe(false);
        } finally {
            GAME_STATE.isConnected = origConnected;
            globalThis.document = origDocument;
            globalThis.window = origWindow;
            cleanup();
        }
    });

    test('remote prediction clamps to player bounds and sendMoveSnapshot detects velocity-only changes', () => {
        const origWorldMap = World.worldMap;
        const origSend = MultiplayerClient.safeSend;
        const origWs = MultiplayerClient.ws;
        const origConnected = GAME_STATE.isConnected;
        const origLastSent = MultiplayerClient.lastSentState;
        const origLastPacketAt = GAME_STATE.lastPacketSentAt;
        const sent = [];
        const cleanup = setupPlayerForUpdate({ x: 50, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
        try {
            World.worldMap = { bounds: { player: { minX: -72, maxX: 294, minZ: -170, maxZ: 170 } } };
            const rp = MultiplayerClient.getOrCreateRemotePlayer('pred_tester');
            try {
                rp.mode = 'pedestrian';
                rp.group.visible = true;
                rp.target = {
                    x: 294,
                    y: 0,
                    z: 170,
                    vx: MAX_BUNNYHOP_SPEED,
                    vz: MAX_BUNNYHOP_SPEED,
                    yaw: 0,
                    timestamp: performance.now() - 250
                };
                rp.renderPosition = { x: 294, y: 0, z: 170 };
                rp.update(0.05);
                expect(rp.renderPosition.x).toBeLessThanOrEqual(294);
                expect(rp.renderPosition.z).toBeLessThanOrEqual(170);
            } finally {
                MultiplayerClient.removeRemotePlayer('pred_tester');
            }

            // Velocity-only change triggers sendMoveSnapshot
            GAME_STATE.isConnected = true;
            GAME_STATE.inVehicle = null;
            GAME_STATE.lastPacketSentAt = performance.now() - 100;
            MultiplayerClient.ws = { readyState: 1 };
            MultiplayerClient.safeSend = (payload) => { sent.push(payload); return true; };
            MultiplayerClient.lastSentState = {
                type: 'move',
                mode: 'pedestrian',
                x: 50,
                y: 0,
                z: 0,
                vx: 10,
                vz: 0,
                yaw: 0,
                anim: 'jump'
            };
            Player.isGrounded = false;
            Player.velocity.set(0, 0, 0);
            MultiplayerClient.sendMoveSnapshot(false);
            expect(sent.length).toBe(1);
        } finally {
            World.worldMap = origWorldMap;
            MultiplayerClient.safeSend = origSend;
            MultiplayerClient.ws = origWs;
            GAME_STATE.isConnected = origConnected;
            MultiplayerClient.lastSentState = origLastSent;
            GAME_STATE.lastPacketSentAt = origLastPacketAt;
            cleanup();
        }
    });
});