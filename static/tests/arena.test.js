import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { MsgPackCodec } from '../js/msgpack.js';
import { createGameState, applyArenaStateSnapshot, applyArenaEvent } from '../js/state.js';
import { ModelBuilders } from '../js/models.js';

function installMockThree() {
    class Vec {
        constructor(x = 0, y = 0, z = 0) {
            this.x = x;
            this.y = y;
            this.z = z;
        }
        set(x, y, z) {
            this.x = x;
            this.y = y;
            this.z = z;
            return this;
        }
        setScalar(s) {
            this.x = this.y = this.z = s;
            return this;
        }
    }
    class Obj3D {
        constructor() {
            this.name = '';
            this.children = [];
            this.parent = null;
            this.position = new Vec();
            this.rotation = { x: 0, y: 0, z: 0 };
            this.scale = new Vec(1, 1, 1);
            this.visible = true;
            this.castShadow = false;
            this.receiveShadow = false;
        }
        add(...objs) {
            for (const o of objs) {
                if (!o) continue;
                o.parent = this;
                this.children.push(o);
            }
        }
        getObjectByName(name) {
            if (this.name === name) return this;
            for (const child of this.children) {
                const found = child.getObjectByName ? child.getObjectByName(name) : null;
                if (found) return found;
            }
            return undefined;
        }
    }
    class Mesh extends Obj3D {
        constructor(geometry, material) {
            super();
            this.geometry = geometry;
            this.material = material;
        }
    }
    class Geometry {
        constructor(...args) {
            this.args = args;
        }
    }
    class Material {
        constructor(params = {}) {
            Object.assign(this, params);
        }
    }
    globalThis.THREE = {
        Group: Obj3D,
        Mesh,
        BoxGeometry: Geometry,
        CylinderGeometry: Geometry,
        ConeGeometry: Geometry,
        SphereGeometry: Geometry,
        MeshStandardMaterial: Material
    };
}

describe('Telegram arena state helpers', () => {
    test('applyArenaStateSnapshot applies watched sequence and preserves member identity', () => {
        const state = createGameState();
        const r1 = applyArenaStateSnapshot(state, {
            type: 'arena_state',
            sequence: 1,
            sample_time_ms: 100,
            members: [
                {
                    id: 'tg_1', display_name: 'Alice', username: 'alice', accent_hex: '#38bdf8',
                    x: 150.5, y: 0, z: -4.5, yaw: 1.57, pose: 'sit', slot_index: 0,
                    mustache: false, on_horse: false, speech: 'Привет', speech_seq: 1, is_dummy: false
                },
                {
                    id: 'tg_2', display_name: 'Bob', accent_hex: '#fbbf24',
                    x: 160, y: 0, z: 5, yaw: 0.2, pose: 'stand', slot_index: 1,
                    mustache: false, on_horse: false, speech_seq: 0, is_dummy: false
                }
            ],
            duel: {
                duel_id: 1, phase: 'standoff', shooter_id: 'tg_1', opponent_id: 'tg_2',
                phase_elapsed_sec: 0.3, barrel: '🔘⚪️', mute_hours: 0
            }
        });
        expect(r1.applied).toBe(true);
        expect(r1.addedIds).toEqual(['tg_1', 'tg_2']);
        expect(r1.removedIds).toEqual([]);
        expect(state.arenaStateSequence).toBe(1);
        expect(state.arenaMembers.size).toBe(2);
        expect(state.arenaMembers.get('tg_1').display_name).toBe('Alice');
        expect(state.arenaDuel.phase).toBe('standoff');
        expect(state.arenaDuel.shooter_id).toBe('tg_1');

        const prevAlice = state.arenaMembers.get('tg_1');
        const r2 = applyArenaStateSnapshot(state, {
            type: 'arena_state',
            sequence: 2,
            members: [
                {
                    id: 'tg_1', display_name: 'Alice', username: 'alice', accent_hex: '#38bdf8',
                    x: 162.78, y: 0, z: 3.36, yaw: 0.5, pose: 'duel', slot_index: 0,
                    mustache: true, on_horse: true, speech: 'ХУЙ ВРАГАМ КУБАНИ', speech_seq: 2, is_dummy: false
                },
                {
                    id: 'tg_3', display_name: 'Carol', accent_hex: '#34d399',
                    x: 140, y: 0, z: -20, yaw: 0.1, pose: 'stand', slot_index: 2,
                    mustache: false, on_horse: false, speech_seq: 0, is_dummy: false
                }
            ]
        });
        expect(r2.applied).toBe(true);
        expect(r2.addedIds).toEqual(['tg_3']);
        expect(r2.removedIds).toEqual(['tg_2']);
        expect(r2.speechUpdates.length).toBe(1);
        expect(r2.speechUpdates[0].id).toBe('tg_1');
        expect(r2.speechUpdates[0].speech).toBe('ХУЙ ВРАГАМ КУБАНИ');
        expect(state.arenaMembers.get('tg_1')).toBe(prevAlice);
        expect(prevAlice.pose).toBe('duel');
        expect(prevAlice.mustache).toBe(true);
        expect(prevAlice.on_horse).toBe(true);
        expect(state.arenaMembers.has('tg_2')).toBe(false);
        expect(state.arenaMembers.size).toBe(2);
        expect(state.arenaDuel).toBe(null);
    });

    test('applyArenaStateSnapshot rejects stale sequences and invalid messages', () => {
        const state = createGameState();
        expect(applyArenaStateSnapshot(state, null).applied).toBe(false);
        applyArenaStateSnapshot(state, { type: 'arena_state', sequence: 5, members: [] });
        expect(state.arenaStateSequence).toBe(5);

        const stale = applyArenaStateSnapshot(state, {
            type: 'arena_state',
            sequence: 5,
            members: [{ id: 'tg_x', display_name: 'X', x: 1, z: 1 }]
        });
        expect(stale.applied).toBe(false);
        expect(stale.reason).toBe('STALE_SEQUENCE');
        expect(state.arenaMembers.has('tg_x')).toBe(false);

        const older = applyArenaStateSnapshot(state, { type: 'arena_state', sequence: 4, members: [] });
        expect(older.applied).toBe(false);

        const newer = applyArenaStateSnapshot(state, { type: 'arena_state', sequence: 6, members: [] });
        expect(newer.applied).toBe(true);
        expect(state.arenaStateSequence).toBe(6);
    });

    test('applyArenaEvent normalizes all event kinds', () => {
        const state = createGameState();

        const chat = applyArenaEvent(state, {
            type: 'arena_event', event: 'chat', member_id: 'tg_1', display_name: 'Alice', text: 'Привет'
        });
        expect(chat).toEqual({
            event: 'chat', memberId: 'tg_1', displayName: 'Alice', text: 'Привет',
            opponentId: '', barrel: '', muteHours: 0
        });

        const start = applyArenaEvent(state, {
            type: 'arena_event', event: 'duel_start', member_id: 'tg_1', display_name: 'Alice',
            opponent_id: 'tg_2', barrel: '🔘⚪️', mute_hours: 0
        });
        expect(start.event).toBe('duel_start');
        expect(start.opponentId).toBe('tg_2');
        expect(start.barrel).toBe('🔘⚪️');

        const miss = applyArenaEvent(state, {
            type: 'arena_event', event: 'duel_miss', member_id: 'tg_1', display_name: 'Alice',
            text: 'Щёлк! Осечка…', opponent_id: 'tg_2', barrel: '⚪️⚪️', mute_hours: 32
        });
        expect(miss.event).toBe('duel_miss');
        expect(miss.text).toBe('Щёлк! Осечка…');
        expect(miss.muteHours).toBe(32);

        const ban = applyArenaEvent(state, {
            type: 'arena_event', event: 'duel_ban', member_id: 'tg_1', display_name: 'Alice',
            opponent_id: 'tg_2', mute_hours: 16
        });
        expect(ban.event).toBe('duel_ban');
        expect(ban.muteHours).toBe(16);

        const exit = applyArenaEvent(state, {
            type: 'arena_event', event: 'horse_exit', member_id: 'tg_1', display_name: 'Alice',
            text: 'ХУЙ ВРАГАМ КУБАНИ', opponent_id: 'tg_2', mute_hours: 16
        });
        expect(exit.event).toBe('horse_exit');
        expect(exit.text).toBe('ХУЙ ВРАГАМ КУБАНИ');

        expect(applyArenaEvent(state, null)).toBe(null);
    });
});

describe('MsgPack codec Go-parity arena payloads', () => {
    test('round-trips arena_state with Cyrillic, zero slot_index, booleans, and float coords', () => {
        const msg = {
            type: 'arena_state',
            sequence: 12,
            sample_time_ms: 5400.5,
            members: [
                {
                    id: 'tg_42',
                    display_name: 'Alice Ivanov',
                    username: 'alice_ivanov',
                    accent_hex: '#38bdf8',
                    x: 162.78,
                    y: 0,
                    z: 3.36,
                    yaw: -1.55,
                    pose: 'ride',
                    slot_index: 0,
                    mustache: true,
                    on_horse: true,
                    speech: 'ХУЙ ВРАГАМ КУБАНИ',
                    speech_seq: 3,
                    is_dummy: false
                },
                {
                    id: 'arena_dummy',
                    display_name: 'Секундант',
                    accent_hex: '#fb7185',
                    x: 174.56,
                    y: 0,
                    z: 3.12,
                    yaw: 1.57,
                    pose: 'duel',
                    slot_index: -1,
                    mustache: false,
                    on_horse: false,
                    speech_seq: 0,
                    is_dummy: true
                }
            ],
            duel: {
                duel_id: 1,
                phase: 'ban',
                shooter_id: 'tg_42',
                opponent_id: 'arena_dummy',
                phase_elapsed_sec: 0.6,
                barrel: '🔘⚪️⚪️⚪️⚪️⚪️',
                mute_hours: 16,
                shout_text: 'ХУЙ ВРАГАМ КУБАНИ'
            }
        };
        const buf = MsgPackCodec.encode(msg);
        const bytes = new Uint8Array(buf);
        expect(bytes.includes(0xcb)).toBe(true);
        const decoded = MsgPackCodec.decode(buf);
        expect(decoded).toEqual(msg);
        expect(decoded.members[0].slot_index).toBe(0);
        expect(decoded.members[0].mustache).toBe(true);
        expect(decoded.members[0].on_horse).toBe(true);
        expect(decoded.members[0].speech).toBe('ХУЙ ВРАГАМ КУБАНИ');
        expect(decoded.members[1].is_dummy).toBe(true);
    });

    test('round-trips arena_event payloads', () => {
        const messages = [
            { type: 'arena_event', event: 'chat', member_id: 'tg_1', display_name: 'Alice Ivanov', text: 'Привет', sequence: 1 },
            { type: 'arena_event', event: 'duel_start', member_id: 'tg_1', display_name: 'Alice Ivanov', opponent_id: 'tg_2', sequence: 2 },
            { type: 'arena_event', event: 'duel_miss', member_id: 'tg_1', display_name: 'Alice Ivanov', text: 'Щёлк! Осечка…', opponent_id: 'tg_2', barrel: '⚪️⚪️', mute_hours: 32, sequence: 3 },
            { type: 'arena_event', event: 'duel_ban', member_id: 'tg_1', display_name: 'Alice Ivanov', opponent_id: 'tg_2', mute_hours: 16, sequence: 4 },
            { type: 'arena_event', event: 'horse_exit', member_id: 'tg_1', display_name: 'Alice Ivanov', text: 'ХУЙ ВРАГАМ КУБАНИ', opponent_id: 'tg_2', mute_hours: 16, sequence: 5 }
        ];
        for (const msg of messages) {
            expect(MsgPackCodec.decode(MsgPackCodec.encode(msg))).toEqual(msg);
        }
    });
});

describe('Arena procedural props', () => {
    let previousThree;

    beforeEach(() => {
        previousThree = globalThis.THREE;
        installMockThree();
    });

    afterEach(() => {
        if (previousThree === undefined) {
            delete globalThis.THREE;
        } else {
            globalThis.THREE = previousThree;
        }
    });

    test('ModelBuilders.horse builds named rig with four gallop legs', () => {
        const horse = ModelBuilders.horse();
        expect(horse.name).toBe('horse');
        expect(horse.getObjectByName('horse_body')).toBeTruthy();
        expect(horse.getObjectByName('horse_saddle')).toBeTruthy();
        expect(horse.getObjectByName('horse_mane')).toBeTruthy();
        expect(horse.getObjectByName('horse_tail')).toBeTruthy();
        for (const legName of ['frontLeftLeg', 'frontRightLeg', 'backLeftLeg', 'backRightLeg']) {
            const leg = horse.getObjectByName(legName);
            expect(leg).toBeTruthy();
            expect(leg.position.y).toBe(0.85);
        }
    });

    test('ModelBuilders.mustache builds handlebar mustache parts', () => {
        const mustache = ModelBuilders.mustache();
        expect(mustache.name).toBe('mustache');
        expect(mustache.getObjectByName('mustache_bridge')).toBeTruthy();
        expect(mustache.getObjectByName('mustache_wing_0')).toBeTruthy();
        expect(mustache.getObjectByName('mustache_tip_1')).toBeTruthy();
    });

    test('ModelBuilders.revolver builds barrel, cylinder, and grip', () => {
        const revolver = ModelBuilders.revolver();
        expect(revolver.name).toBe('revolver');
        expect(revolver.getObjectByName('revolver_barrel')).toBeTruthy();
        expect(revolver.getObjectByName('revolver_cylinder')).toBeTruthy();
        expect(revolver.getObjectByName('revolver_grip')).toBeTruthy();
    });
});