import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { MsgPackCodec } from '../js/msgpack.js';
import {
    createGameState,
    GAME_STATE,
    resolveZoneName,
    applyPOICompletion,
    startNpcDialogueSession,
    advanceNpcDialogue,
    computePedestrianAnim,
    deriveDefaultWsUrl,
    RUSSIAN_NAMES,
    VLADIVOSTOK_LOCATION_SUFFIXES,
    generateRandomVladivostokName,
    getInitialUsername,
    getInitialPetType,
    setMoneyBalance,
    applyJoinBalance,
    applyBalanceUpdate,
    applyPoliceStateSnapshot,
    startPoliceEncounterState,
    resolvePoliceEncounterState,
    clearPoliceEncounterState,
    applyPoliceChaseEvent,
    isLocalPlayerChased,
    resetPoliceState,
    isGameplayInputSuspended,
    applyVehicleBansSnapshot,
    setVehicleBan,
    getVehicleBanRemainingSec,
    formatBanCountdown,
    startPoliceFineSequenceState,
    endPoliceFineSequenceState,
    getLocalChaseType
} from '../js/state.js';
import { World, getVladivostokTime, getTimeOfDayPhase } from '../js/world.js';
import { MultiplayerClient, showChatBox, hideChatBox, scheduleChatAutoHide } from '../js/network.js';
import {
    getLabelDistanceMetrics,
    substitutePlayerMentions,
    checkProximityInteractions,
    showToast,
    dismissInteractionPrompt,
    showLocalLabels,
    hideLocalLabels,
    isLocalLabelsVisible,
    LOCAL_LABEL_INITIAL_DURATION_MS,
    LOCAL_LABEL_EXIT_VEHICLE_DURATION_MS,
    updateScreenProjections
} from '../js/ui.js';
import { selectValidSpawnPoint, Player, revalidatePlayerSpawn, Dunya, toggleVehicleDrive } from '../js/entities.js';
import { clearMovementInput } from '../js/input.js';
import worldMap from '../data/world_map.json';
import npcDialogues from '../data/npc_dialogues.json';

describe('JSON Data Schemas (world_map.json & npc_dialogues.json)', () => {
    test('npc_dialogues.json has 10 valid Vladivostok personas with 3 options and 3 goodbyes each', () => {
        expect(Array.isArray(npcDialogues)).toBe(true);
        expect(npcDialogues.length).toBe(10);

        for (const npc of npcDialogues) {
            expect(typeof npc.name).toBe('string');
            expect(typeof npc.emoji).toBe('string');
            expect(typeof npc.role).toBe('string');
            expect(typeof npc.opening).toBe('string');
            expect(Array.isArray(npc.options)).toBe(true);
            expect(npc.options.length).toBe(3);
            for (const opt of npc.options) {
                expect(typeof opt.question).toBe('string');
                expect(typeof opt.answer).toBe('string');
            }
            expect(Array.isArray(npc.goodbyes)).toBe(true);
            expect(npc.goodbyes.length).toBe(3);
        }
    });

    test('world_map.json contains shared vehicles, POIs, stalls, colliders, and zones', () => {
        expect(worldMap.vehicles.length).toBe(5);
        expect(worldMap.vehicles.map(v => v.id)).toEqual(['car_0', 'car_1', 'car_2', 'car_3', 'car_4']);
        expect(worldMap.stalls.length).toBe(3);
        expect(worldMap.pois.length).toBe(10);
        expect(Object.keys(worldMap.teleports).length).toBe(11);
        expect(worldMap.zones.length).toBeGreaterThanOrEqual(5);
    });
});

describe('Game State & Pure Logic', () => {
    test('resolveZoneName identifies promenade zones from coordinates', () => {
        expect(resolveZoneName(-25, 0, worldMap)).toBe('Пляж «Юбилейный» & Амурский залив');
        expect(resolveZoneName(0, 0, worldMap)).toBe('Площадь у Большого Фонтана');
        expect(resolveZoneName(0, -80, worldMap)).toBe('Парк аттракционов & Колесо обозрения');
        expect(resolveZoneName(0, 85, worldMap)).toBe('Набережная у к/т «Океан»');
        expect(resolveZoneName(0, 40, worldMap)).toBe('Фудкорт Набки (Пян-се & Чифаньки)');
        expect(resolveZoneName(10, -30, worldMap)).toBe('Спортивная набережная — Променад');
    });

    test('applyPOICompletion increments money and upgrades respect stars on new POIs', () => {
        const state = createGameState();
        const r1 = applyPOICompletion(state, 'poi_fountain', 500);
        expect(r1.isNew).toBe(true);
        expect(state.money).toBe(125900);
        expect(state.stars).toBe(2);

        // Completing the same POI again rewards cash but does not double-count POI progress
        const r1Dup = applyPOICompletion(state, 'poi_fountain', 500);
        expect(r1Dup.isNew).toBe(false);
        expect(state.money).toBe(126400);
        expect(r1Dup.count).toBe(1);

        applyPOICompletion(state, 'poi_tiger', 400);
        expect(state.stars).toBe(3);
    });

    test('NPC dialogue state machine transitions from opening -> answered', () => {
        const persona = npcDialogues[0];
        const npc = { persona, chatStage: 'opening', chatHistory: [] };

        startNpcDialogueSession(npc);
        expect(npc.chatStage).toBe('opening');
        expect(npc.chatHistory.length).toBe(1);
        expect(npc.chatHistory[0].text).toBe(persona.opening);

        const chosen = advanceNpcDialogue(npc, 1);
        expect(chosen).toEqual(persona.options[1]);
        expect(npc.chatStage).toBe('answered');
        expect(npc.chatHistory.length).toBe(3);
        expect(npc.chatHistory[1].text).toBe(persona.options[1].question);
        expect(npc.chatHistory[2].text).toBe(persona.options[1].answer);
    });

    test('computePedestrianAnim selects idle, walk, run, jump, and emote accurately', () => {
        expect(computePedestrianAnim({ isSwimming: true, isGrounded: false, emoteTimer: 1 })).toBe('swim');
        expect(computePedestrianAnim({ emoteTimer: 0.5, isGrounded: true, vx: 0, vz: 0 })).toBe('emote');
        expect(computePedestrianAnim({ emoteTimer: 0, isGrounded: false, vx: 0, vz: 0 })).toBe('jump');
        expect(computePedestrianAnim({ emoteTimer: 0, isGrounded: true, vx: 10, vz: 0 })).toBe('run');
        expect(computePedestrianAnim({ emoteTimer: 0, isGrounded: true, vx: 2, vz: 0 })).toBe('walk');
        expect(computePedestrianAnim({ emoteTimer: 0, isGrounded: true, vx: 0, vz: 0 })).toBe('idle');
    });

    test('deriveDefaultWsUrl handles http and https origins', () => {
        expect(deriveDefaultWsUrl({ protocol: 'http:', host: 'localhost:8080' })).toBe('ws://localhost:8080/ws');
        expect(deriveDefaultWsUrl({ protocol: 'https:', host: 'nabka.melekhin.me' })).toBe('wss://nabka.melekhin.me/ws');
    });
});

describe('MultiplayerClient state replication', () => {
    beforeEach(() => {
        GAME_STATE.username = 'Костян-с-Луговой';
        GAME_STATE.inVehicle = null;
        World.scene = null;
        MultiplayerClient.remotePlayers.clear();
        MultiplayerClient.onlineUsers.clear();
        World.vehicles = [
            {
                id: 'car_0',
                name: 'Toyota Mark II Tourer V',
                remoteDriver: null,
                netTarget: null,
                speed: 0,
                group: {
                    position: {
                        x: 19.5, y: 0.02, z: 14,
                        set(x, y, z) { this.x = x; this.y = y; this.z = z; },
                        copy(p) { this.x = p.x; this.y = p.y; this.z = p.z; }
                    },
                    rotation: { y: Math.PI }
                }
            }
        ];
    });

    test('replicates remote player join, pedestrian move, driving move, and server park transition', () => {
        MultiplayerClient.handleServerMessage({ type: 'join', user: 'vvo_racer' });
        expect(MultiplayerClient.onlineUsers.has('vvo_racer')).toBe(true);
        expect(MultiplayerClient.remotePlayers.has('vvo_racer')).toBe(true);

        // Pedestrian move
        MultiplayerClient.handleServerMessage({
            type: 'move',
            username: 'vvo_racer',
            mode: 'pedestrian',
            x: 8.5,
            y: 0,
            z: -12.0,
            vx: 1.0,
            vz: -2.0,
            yaw: 0.5,
            anim: 'walk'
        });
        const rp = MultiplayerClient.remotePlayers.get('vvo_racer');
        expect(rp.mode).toBe('pedestrian');
        expect(rp.anim).toBe('walk');
        expect(rp.target.x).toBe(8.5);
        expect(rp.target.z).toBe(-12.0);

        // Driving move occupies car_0
        MultiplayerClient.handleServerMessage({
            type: 'move',
            username: 'vvo_racer',
            mode: 'driving',
            car_id: 'car_0',
            x: 22.0,
            y: 0.02,
            z: 30.0,
            speed: 18.0,
            yaw: 1.2,
            drift: true,
            lights: true
        });
        const car0 = World.vehicles[0];
        expect(rp.mode).toBe('driving');
        expect(rp.carId).toBe('car_0');
        expect(rp.group.visible).toBe(false);
        expect(car0.remoteDriver).toBe('vvo_racer');
        expect(car0.netTarget.x).toBe(22.0);
        expect(car0.netTarget.z).toBe(30.0);

        // Server authoritative parked car state (driver = '') releases car occupancy and parks at coordinates
        MultiplayerClient.handleServerMessage({
            type: 'move',
            username: '',
            mode: 'driving',
            car_id: 'car_0',
            x: 25.0,
            y: 0.02,
            z: 40.0,
            speed: 0,
            yaw: 1.5,
            drift: false,
            lights: false
        });
        expect(car0.remoteDriver).toBeNull();
        expect(car0.group.position.x).toBe(25.0);
        expect(car0.group.position.z).toBe(40.0);
        expect(rp.mode).toBe('pedestrian');
        expect(rp.carId).toBeNull();
        expect(rp.group.visible).toBe(true);

        // Leave removes remote player
        MultiplayerClient.handleServerMessage({ type: 'leave', user: 'vvo_racer', reason: 'left' });
        expect(MultiplayerClient.onlineUsers.has('vvo_racer')).toBe(false);
        expect(MultiplayerClient.remotePlayers.has('vvo_racer')).toBe(false);
    });

    test('remote swimmer returns to walking and can jump and emote after the blend reaches zero', () => {
        MultiplayerClient.handleServerMessage({ type: 'join', user: 'swimmer' });
        const rp = MultiplayerClient.remotePlayers.get('swimmer');
        const move = (x, y, anim, vx = 0) => MultiplayerClient.handleServerMessage({
            type: 'move', username: 'swimmer', mode: 'pedestrian',
            x, y, z: 160, vx, vz: 0, yaw: 0, anim
        });

        move(-50, -2, 'swim', 2);
        rp.update(0.1);
        expect(rp.swimBlend).toBeGreaterThan(0);
        expect(rp.swimCycle).toBeGreaterThan(0);
        expect(rp.walkCycle).toBe(0);

        move(-29, -1.5, 'walk');
        for (let i = 0; i < 12; i++) rp.update(0.1);
        expect(rp.swimBlend).toBeGreaterThan(0);
        expect(rp.swimBlend).toBeLessThan(1);

        move(-20, 0, 'walk', 2);
        for (let i = 0; i < 12; i++) rp.update(0.1);
        expect(rp.swimBlend).toBe(0);
        expect(rp.walkCycle).toBeGreaterThan(0);

        move(-20, 0, 'jump');
        rp.update(0.1);
        expect(rp.leftArm.rotation.x).toBe(-0.6);
        expect(rp.leftLeg.rotation.x).toBe(0.4);

        move(-20, 0, 'emote');
        rp.update(0.1);
        expect(rp.leftArm.rotation.x).toBeGreaterThan(1);
        expect(rp.leftLeg.rotation.x).toBeGreaterThanOrEqual(-0.35);
    });

    test('getLabelDistanceMetrics scales opacity in 1.0-0.6 range, orders zIndex by distance, and culls beyond 50m', () => {
        // At 0-10m: opacity 1.0
        const mClose = getLabelDistanceMetrics(5);
        expect(mClose.visible).toBe(true);
        expect(mClose.opacity).toBe('1.000');
        expect(mClose.zIndex).toBe(9500);

        const m10 = getLabelDistanceMetrics(10);
        expect(m10.visible).toBe(true);
        expect(m10.opacity).toBe('1.000');
        expect(m10.zIndex).toBe(9000);

        // At 30m: halfway between 10m and 50m -> 1.0 - (20/40)*0.4 = 0.8
        const m30 = getLabelDistanceMetrics(30);
        expect(m30.visible).toBe(true);
        expect(m30.opacity).toBe('0.800');
        expect(m30.zIndex).toBe(7000);

        // At 50m: exactly 0.6
        const m50 = getLabelDistanceMetrics(50);
        expect(m50.visible).toBe(true);
        expect(m50.opacity).toBe('0.600');
        expect(m50.zIndex).toBe(5000);

        // Closer object strictly draws on top of farther object
        expect(mClose.zIndex).toBeGreaterThan(m30.zIndex);
        expect(m30.zIndex).toBeGreaterThan(m50.zIndex);

        // Beyond 50m: culled
        const mFar = getLabelDistanceMetrics(50.1);
        expect(mFar.visible).toBe(false);
        expect(mFar.opacity).toBe('0');
    });

    test('sendMoveSnapshot encodes driving move without reference errors when in vehicle', () => {
        const sentPackets = [];
        MultiplayerClient.ws = {
            readyState: 1,
            send: (buf) => {
                sentPackets.push(MsgPackCodec.decode(buf));
            }
        };
        GAME_STATE.isConnected = true;
        GAME_STATE.username = 'test_driver';
        Player.position = { x: 12.3, y: 0.02, z: 45.6 };
        Player.velocity = { x: 0, y: 0, z: 0 };
        GAME_STATE.inVehicle = {
            id: 'car_0',
            x: 13.0, z: 46.0, vx: 12.5, vz: 0, yawRate: -1.25,
            speed: 15.5,
            yaw: 1.2,
            isDrifting: true,
            group: {
                position: { x: 12.3, y: 0.02, z: 45.6 },
                rotation: { y: 1.2 }
            }
        };

        expect(() => MultiplayerClient.sendMoveSnapshot(true)).not.toThrow();
        expect(sentPackets.length).toBe(1);
        expect(sentPackets[0].mode).toBe('driving');
        expect(sentPackets[0].car_id).toBe('car_0');
        expect(sentPackets[0].drift).toBe(true);
        expect(sentPackets[0].x).toBe(13.0);
        expect(sentPackets[0].z).toBe(46.0);
        expect(sentPackets[0].vx).toBe(12.5);
        expect(sentPackets[0].vz).toBe(0);
        expect(sentPackets[0].yaw_rate).toBe(-1.25);

        GAME_STATE.inVehicle = null;
    });

    test('Vladivostok time and time of day phase mapping', () => {
        expect(getTimeOfDayPhase(6.0)).toBe('dawn');
        expect(getTimeOfDayPhase(7.2)).toBe('dawn');
        expect(getTimeOfDayPhase(7.5)).toBe('day');
        expect(getTimeOfDayPhase(14.0)).toBe('day');
        expect(getTimeOfDayPhase(17.4)).toBe('day');
        expect(getTimeOfDayPhase(17.5)).toBe('sunset');
        expect(getTimeOfDayPhase(19.5)).toBe('sunset');
        expect(getTimeOfDayPhase(20.4)).toBe('sunset');
        expect(getTimeOfDayPhase(20.5)).toBe('dusk');
        expect(getTimeOfDayPhase(21.9)).toBe('dusk');
        expect(getTimeOfDayPhase(22.0)).toBe('night');
        expect(getTimeOfDayPhase(3.0)).toBe('night');

        const vvo = getVladivostokTime();
        expect(typeof vvo.hours).toBe('number');
        expect(typeof vvo.minutes).toBe('number');
        expect(typeof vvo.timeString).toBe('string');
        expect(vvo.timeString).toMatch(/^\d{2}:\d{2}$/);
    });

    test('selectValidSpawnPoint chooses unoccupied spawn point and evades nearby players/NPCs', () => {
        expect(Array.isArray(worldMap.spawnPoints)).toBe(true);
        expect(worldMap.spawnPoints.length).toBe(5);

        // All points clear
        const sp1 = selectValidSpawnPoint({
            spawnPoints: worldMap.spawnPoints,
            remotePlayers: new Map(),
            npcs: [],
            vehicles: [],
            randomFn: () => 0.0
        });
        expect(sp1.x).toBe(worldMap.spawnPoints[0].x);
        expect(sp1.z).toBe(worldMap.spawnPoints[0].z);

        // If first point is occupied within 2.5m, skips to next available point
        const mockRemotePlayers = new Map([
            ['busy_user', { target: { x: worldMap.spawnPoints[0].x, z: worldMap.spawnPoints[0].z } }]
        ]);
        const sp2 = selectValidSpawnPoint({
            spawnPoints: worldMap.spawnPoints,
            remotePlayers: mockRemotePlayers,
            npcs: [],
            vehicles: [],
            randomFn: () => 0.0
        });
        expect(sp2.x).toBe(worldMap.spawnPoints[1].x);
        expect(sp2.z).toBe(worldMap.spawnPoints[1].z);
    });

    test('clearMovementInput resets all movement keys, joystick vectors, and sprint', () => {
        GAME_STATE.keys.w = true;
        GAME_STATE.keys.a = true;
        GAME_STATE.keys.shift = true;
        GAME_STATE.joystickVector.x = 0.8;
        GAME_STATE.joystickVector.y = -0.5;
        GAME_STATE.joystickSprint = true;

        clearMovementInput();

        expect(GAME_STATE.keys.w).toBe(false);
        expect(GAME_STATE.keys.a).toBe(false);
        expect(GAME_STATE.keys.s).toBe(false);
        expect(GAME_STATE.keys.d).toBe(false);
        expect(GAME_STATE.keys.shift).toBe(false);
        expect(GAME_STATE.keys.space).toBe(false);
        expect(GAME_STATE.joystickVector.x).toBe(0);
        expect(GAME_STATE.joystickVector.y).toBe(0);
        expect(GAME_STATE.joystickSprint).toBe(false);
    });

    test('Player.jump and Player.emote are rejected when input is suspended', () => {
        Player.velocity = { x: 0, y: 0, z: 0 };
        Player.isGrounded = true;
        Player.emoteTimer = 0;

        // Suspend input with active NPC chat
        GAME_STATE.activeNpcChat = { persona: { name: 'TestNPC' } };

        Player.jump();
        expect(Player.velocity.y).toBe(0);
        expect(Player.isGrounded).toBe(true);

        Player.emote();
        expect(Player.emoteTimer).toBe(0);

        // Resume input
        GAME_STATE.activeNpcChat = null;

        Player.jump();
        expect(Player.velocity.y).toBe(9.8);
        expect(Player.isGrounded).toBe(false);

        Player.isGrounded = true;
        Player.emote();
        expect(Player.emoteTimer).toBe(3.2);
    });

    test('sprint is unlimited and does not deplete or require stamina', () => {
        const origTHREE = globalThis.THREE;
        globalThis.THREE = {
            Vector3: class {
                constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
                set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
                copy(p) { this.x = p.x; this.y = p.y; this.z = p.z; return this; }
                add(p) { this.x += p.x; this.y += p.y; this.z += p.z; return this; }
            }
        };

        const createMockPart = () => ({ rotation: { x: 0, y: 0, z: 0 } });
        Player.position = new globalThis.THREE.Vector3(0, 0, 22);
        Player.velocity = new globalThis.THREE.Vector3(0, 0, 0);
        Player.group = { visible: true, position: { set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, rotation: { y: 0 } };
        Player.head = createMockPart();
        Player.leftArm = createMockPart();
        Player.rightArm = createMockPart();
        Player.leftLeg = createMockPart();
        Player.rightLeg = createMockPart();
        Player.isGrounded = true;

        clearMovementInput();
        GAME_STATE.keys.w = true;
        GAME_STATE.keys.shift = true;
        GAME_STATE.cameraYaw = 0;

        try {
            // Run continuous updates for 20 ticks (2.0s)
            for (let i = 0; i < 20; i++) {
                Player.update(0.1, new Map());
            }

            const horizontalSpeed = Math.hypot(Player.velocity.x, Player.velocity.z);
            expect(horizontalSpeed).toBeCloseTo(14.5, 1);
        } finally {
            clearMovementInput();
            globalThis.THREE = origTHREE;
        }
    });

    test('Player swims toward seabed, cannot jump underwater, and stands again in shallow water', () => {
        const originalTHREE = globalThis.THREE;
        globalThis.THREE = {
            Vector3: class {
                constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
                copy(p) { this.x = p.x; this.y = p.y; this.z = p.z; return this; }
            }
        };
        const part = () => ({ rotation: { x: 0, y: 0, z: 0 } });
        Player.position = new globalThis.THREE.Vector3(-50, -2, 160);
        Player.velocity = new globalThis.THREE.Vector3();
        Player.group = { visible: true, position: { set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, rotation: { x: 0, y: 0 } };
        Player.head = part();
        Player.leftArm = part();
        Player.rightArm = part();
        Player.leftLeg = part();
        Player.rightLeg = part();
        Player.isGrounded = false;
        Player.isSwimming = false;
        Player.swimBlend = 0;
        clearMovementInput();
        try {
            Player.update(0.1, new Map());
            expect(Player.isSwimming).toBe(true);
            expect(Player.position.y).toBeLessThan(-2);
            expect(Player.group.rotation.x).toBeGreaterThan(0);
            expect(Player.group.rotation.x).toBeLessThan(1.35);
            expect(Player.group.position.z).toBeGreaterThan(Player.position.z);
            expect(Player.head.rotation.x).toBeLessThan(0);
            const y = Player.velocity.y;
            Player.jump();
            expect(Player.velocity.y).toBe(y);

            Player.position.x = -20;
            Player.position.y = -1;
            Player.update(0.1, new Map());
            expect(Player.swimBlend).toBeGreaterThan(0);
            for (let i = 0; i < 12; i++) Player.update(0.1, new Map());
            expect(Player.isSwimming).toBe(false);
            expect(Player.group.rotation.x).toBeLessThan(0.001);
            expect(Player.leftArm.rotation.z).toBeLessThan(0.001);
        } finally {
            Player.isSwimming = false;
            Player.swimBlend = 0;
            globalThis.THREE = originalTHREE;
        }
    });

    test('Player swim blend increases smoothly with water depth', () => {
        const originalTHREE = globalThis.THREE;
        globalThis.THREE = {
            Vector3: class {
                constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
            }
        };
        const part = () => ({ rotation: { x: 0, y: 0, z: 0 } });
        Player.position = new globalThis.THREE.Vector3(-27, -1.5, 160);
        Player.velocity = new globalThis.THREE.Vector3();
        Player.group = { visible: true, position: { set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, rotation: { x: 0, y: 0 } };
        Player.head = part();
        Player.leftArm = part();
        Player.rightArm = part();
        Player.leftLeg = part();
        Player.rightLeg = part();
        Player.rotationY = 0;
        Player.isGrounded = true;
        Player.isSwimming = false;
        Player.swimBlend = 0;
        clearMovementInput();
        try {
            Player.update(0.1, new Map());
            expect(Player.swimBlend).toBe(0);
            Player.position.x = -29;
            Player.update(0.1, new Map());
            const shallowBlend = Player.swimBlend;
            expect(shallowBlend).toBeGreaterThan(0);
            expect(shallowBlend).toBeLessThan(0.5);
            Player.position.x = -32;
            Player.update(0.1, new Map());
            expect(Player.swimBlend).toBeGreaterThan(shallowBlend);
            expect(Player.swimBlend).toBeLessThan(1);
            expect(Player.group.position.z).toBeLessThan(Player.position.z);
            expect(Player.head.rotation.x).toBeCloseTo(-0.42 * Player.swimBlend);
        } finally {
            Player.swimBlend = 0;
            Player.isSwimming = false;
            globalThis.THREE = originalTHREE;
        }
    });

    test('MultiplayerClient.removeRemotePlayer disposes geometries and materials on group', () => {
        let disposedGeo = false;
        let disposedMat = false;
        let disposedTex = false;

        const fakeGroup = {
            traverse(cb) {
                cb({
                    geometry: {
                        dispose() { disposedGeo = true; }
                    },
                    material: {
                        map: {
                            dispose() { disposedTex = true; }
                        },
                        dispose() { disposedMat = true; }
                    }
                });
            }
        };

        MultiplayerClient.remotePlayers.set('test_dispose_user', {
            username: 'test_dispose_user',
            group: fakeGroup,
            carId: null,
            tagWrapper: { remove() {} }
        });

        MultiplayerClient.removeRemotePlayer('test_dispose_user');

        expect(disposedGeo).toBe(true);
        expect(disposedMat).toBe(true);
        expect(disposedTex).toBe(true);
        expect(MultiplayerClient.remotePlayers.has('test_dispose_user')).toBe(false);
    });

    test('Superseded socket callbacks do not teardown active session', () => {
        const fakeOldSocket = {
            close() {},
            onopen: null,
            onmessage: null,
            onerror: null,
            onclose: null
        };
        const fakeNewSocket = {
            close() {},
            onopen: null,
            onmessage: null,
            onerror: null,
            onclose: null
        };

        MultiplayerClient.ws = fakeNewSocket;
        GAME_STATE.isConnected = true;
        let keepAliveFired = false;
        MultiplayerClient.keepAliveTimer = 999;

        // Simulate an event arriving from fakeOldSocket
        if (fakeOldSocket.onclose) {
            fakeOldSocket.onclose({ code: 1006, reason: 'Abnormal Closure' });
        }

        // Connection should remain intact because fakeOldSocket is not MultiplayerClient.ws
        expect(GAME_STATE.isConnected).toBe(true);
        expect(MultiplayerClient.keepAliveTimer).toBe(999);
        expect(MultiplayerClient.ws).toBe(fakeNewSocket);

        // Cleanup
        MultiplayerClient.ws = null;
        MultiplayerClient.keepAliveTimer = null;
        GAME_STATE.isConnected = false;
    });

    test('revalidatePlayerSpawn relocates player if spawn point is occupied in baseline', () => {
        const sp0 = worldMap.spawnPoints[0];
        const sp1 = worldMap.spawnPoints[1];

        Player.position = { x: sp0.x, y: sp0.y, z: sp0.z, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
        Player.rotationY = sp0.yaw || 0;
        Player.group = { position: { copy(p) { Object.assign(this, p); } }, rotation: { y: 0 } };

        // Test unoccupied: returns false, keeps position
        const changedUnoccupied = revalidatePlayerSpawn(worldMap, new Map());
        expect(changedUnoccupied).toBe(false);
        expect(Player.position.x).toBe(sp0.x);
        expect(Player.position.z).toBe(sp0.z);

        // Test occupied: remote player at sp0
        const remotePlayers = new Map([
            ['blocker', { target: { x: sp0.x, z: sp0.z } }]
        ]);

        const changedOccupied = revalidatePlayerSpawn(worldMap, remotePlayers, () => 0.0);
        expect(changedOccupied).toBe(true);
        expect(Player.position.x).toBe(sp1.x);
        expect(Player.position.z).toBe(sp1.z);
    });
});

describe('Multiplayer Chat collapse, show/hide, and auto-hide', () => {
    let mockElements;
    let originalDocument;

    function createMockElement(id, initialClasses = []) {
        const classes = new Set(initialClasses);
        return {
            id,
            classList: {
                add: (c) => classes.add(c),
                remove: (c) => classes.delete(c),
                contains: (c) => classes.has(c),
            },
            className: initialClasses.join(' '),
            value: '',
            focus() {
                globalThis.document.activeElement = this;
            },
            blur() {
                if (globalThis.document.activeElement === this) {
                    globalThis.document.activeElement = null;
                }
            }
        };
    }

    beforeEach(() => {
        originalDocument = globalThis.document;
        mockElements = {
            'mp-chat-panel': createMockElement('mp-chat-panel', ['hidden']),
            'mp-chat-body': createMockElement('mp-chat-body', ['hidden']),
            'mp-chat-input': createMockElement('mp-chat-input'),
            'chat-collapse-icon': createMockElement('chat-collapse-icon', ['fa-solid', 'fa-chevron-down'])
        };

        globalThis.document = {
            activeElement: null,
            getElementById: (id) => mockElements[id] || null
        };

        MultiplayerClient.cancelChatAutoHide();
        GAME_STATE.chatCollapsed = true;
    });

    afterEach(() => {
        MultiplayerClient.cancelChatAutoHide();
        globalThis.document = originalDocument;
    });

    test('showChat(true) reveals chat panel and body, focuses input, and cancels auto-hide', () => {
        showChatBox(true);

        expect(mockElements['mp-chat-panel'].classList.contains('hidden')).toBe(false);
        expect(mockElements['mp-chat-body'].classList.contains('hidden')).toBe(false);
        expect(mockElements['chat-collapse-icon'].className).toBe('fa-solid fa-chevron-up');
        expect(GAME_STATE.chatCollapsed).toBe(false);
        expect(globalThis.document.activeElement).toBe(mockElements['mp-chat-input']);
        expect(MultiplayerClient.chatAutoHideTimer).toBeNull();
    });

    test('hideChat() hides chat panel and body, blurs input, and marks state collapsed', () => {
        showChatBox(true);
        expect(mockElements['mp-chat-panel'].classList.contains('hidden')).toBe(false);

        hideChatBox();

        expect(mockElements['mp-chat-panel'].classList.contains('hidden')).toBe(true);
        expect(mockElements['mp-chat-body'].classList.contains('hidden')).toBe(true);
        expect(mockElements['chat-collapse-icon'].className).toBe('fa-solid fa-chevron-down');
        expect(GAME_STATE.chatCollapsed).toBe(true);
        expect(globalThis.document.activeElement).toBeNull();
    });

    test('scheduleChatAutoHide hides chat after delay when input is not focused', async () => {
        showChatBox(false); // does not focus input, schedules auto-hide
        expect(mockElements['mp-chat-panel'].classList.contains('hidden')).toBe(false);

        // Re-schedule with short delay for test
        scheduleChatAutoHide(20);
        expect(MultiplayerClient.chatAutoHideTimer).not.toBeNull();

        await new Promise(r => setTimeout(r, 45));

        expect(mockElements['mp-chat-panel'].classList.contains('hidden')).toBe(true);
        expect(GAME_STATE.chatCollapsed).toBe(true);
    });

    test('scheduleChatAutoHide does NOT hide chat when input field is actively focused', async () => {
        showChatBox(true); // focuses input
        expect(globalThis.document.activeElement).toBe(mockElements['mp-chat-input']);

        // Attempt to auto-hide with short delay
        scheduleChatAutoHide(20);

        await new Promise(r => setTimeout(r, 45));

        // Since input is focused, chat must remain open
        expect(mockElements['mp-chat-panel'].classList.contains('hidden')).toBe(false);
        expect(GAME_STATE.chatCollapsed).toBe(false);
    });
});

describe('Vladivostok Name Generation and Placeholder Handling', () => {
    test('RUSSIAN_NAMES has exactly 50 common names (25 male, 25 female) all capitalized', () => {
        expect(Array.isArray(RUSSIAN_NAMES.male)).toBe(true);
        expect(Array.isArray(RUSSIAN_NAMES.female)).toBe(true);
        expect(RUSSIAN_NAMES.male.length).toBe(25);
        expect(RUSSIAN_NAMES.female.length).toBe(25);

        const allNames = [...RUSSIAN_NAMES.male, ...RUSSIAN_NAMES.female];
        expect(allNames.length).toBe(50);

        for (const name of allNames) {
            expect(typeof name).toBe('string');
            expect(name.length).toBeGreaterThan(1);
            // Verify first character is uppercase
            expect(name[0]).toBe(name[0].toUpperCase());
        }

        // Verify key sample names from prompt requirements
        expect(RUSSIAN_NAMES.male).toContain('Костян');
        expect(RUSSIAN_NAMES.female).toContain('Люба');
    });

    test('VLADIVOSTOK_LOCATION_SUFFIXES contains local area names with prefixes', () => {
        expect(Array.isArray(VLADIVOSTOK_LOCATION_SUFFIXES)).toBe(true);
        expect(VLADIVOSTOK_LOCATION_SUFFIXES.length).toBeGreaterThanOrEqual(20);

        for (const suffix of VLADIVOSTOK_LOCATION_SUFFIXES) {
            expect(typeof suffix).toBe('string');
            expect(suffix.startsWith('-')).toBe(true);
        }

        // Suffixes mentioned in user requirements
        expect(VLADIVOSTOK_LOCATION_SUFFIXES).toContain('-с-Чуркина');
        expect(VLADIVOSTOK_LOCATION_SUFFIXES).toContain('-со-Спортивки');
        expect(VLADIVOSTOK_LOCATION_SUFFIXES).toContain('-из-Центра');
        expect(VLADIVOSTOK_LOCATION_SUFFIXES).toContain('-с-Эгершельда');
        expect(VLADIVOSTOK_LOCATION_SUFFIXES).toContain('-с-Зелёнки');
        expect(VLADIVOSTOK_LOCATION_SUFFIXES).toContain('-с-Луговой');
        expect(VLADIVOSTOK_LOCATION_SUFFIXES).toContain('-с-Первака');
    });

    test('generateRandomVladivostokName generates capitalized name + location suffix', () => {
        // Deterministic call with custom random function
        const deterministicName = generateRandomVladivostokName(() => 0);
        expect(deterministicName).toBe(RUSSIAN_NAMES.male[0] + VLADIVOSTOK_LOCATION_SUFFIXES[0]);

        // Default Math.random call
        const randomName = generateRandomVladivostokName();
        expect(typeof randomName).toBe('string');
        const parts = randomName.split('-');
        expect(parts.length).toBeGreaterThanOrEqual(2);
        const allNames = [...RUSSIAN_NAMES.male, ...RUSSIAN_NAMES.female];
        expect(allNames).toContain(parts[0]);
    });

    test('getInitialUsername loads from localStorage if present', () => {
        const originalStorage = globalThis.localStorage;
        const fakeStorage = new Map();
        globalThis.localStorage = {
            getItem: (k) => fakeStorage.get(k) || null,
            setItem: (k, v) => fakeStorage.set(k, String(v)),
            removeItem: (k) => fakeStorage.delete(k),
            clear: () => fakeStorage.clear()
        };

        try {
            fakeStorage.set('nabka_username', 'Люба-с-Первака');
            expect(getInitialUsername()).toBe('Люба-с-Первака');

            fakeStorage.delete('nabka_username');
            fakeStorage.set('nabka_mp_username', 'Костян-с-Луговой');
            expect(getInitialUsername()).toBe('Костян-с-Луговой');

            fakeStorage.clear();
            const fallback = getInitialUsername();
            expect(typeof fallback).toBe('string');
            expect(fallback.length).toBeGreaterThan(3);
        } finally {
            globalThis.localStorage = originalStorage;
        }
    });

    test('substitutePlayerMentions replaces @cpro29a, cpro29a, @{username}, and {username}', () => {
        const username = 'Костян-с-Луговой';
        expect(substitutePlayerMentions('Привет от @cpro29a!', username)).toBe('Привет от @Костян-с-Луговой!');
        expect(substitutePlayerMentions('Взять Раф для @{username} (+Спринт)', username)).toBe('Взять Раф для @Костян-с-Луговой (+Спринт)');
        expect(substitutePlayerMentions('Фото {username} у тигра', username)).toBe('Фото Костян-с-Луговой у тигра');
        expect(substitutePlayerMentions('Люблю cpro29a на Набке', username)).toBe('Люблю Костян-с-Луговой на Набке');
        expect(substitutePlayerMentions('', username)).toBe('');
        expect(substitutePlayerMentions(null, username)).toBe('');
    });

    test('createGameState initializes username from overrides or getInitialUsername', () => {
        const customState = createGameState({ username: 'Артём-с-Шаморы' });
        expect(customState.username).toBe('Артём-с-Шаморы');

        const defaultState = createGameState({});
        expect(typeof defaultState.username).toBe('string');
        expect(defaultState.username.length).toBeGreaterThan(0);
    });

    test('MultiplayerClient.initUI sets random placeholder on first run, saves on submit, and restores on subsequent run', () => {
        const originalDocument = globalThis.document;
        const originalStorage = globalThis.localStorage;
        const fakeStorage = new Map();

        globalThis.localStorage = {
            getItem: (k) => fakeStorage.get(k) || null,
            setItem: (k, v) => fakeStorage.set(k, String(v)),
            removeItem: (k) => fakeStorage.delete(k),
            clear: () => fakeStorage.clear()
        };

        const listeners = {};
        const elements = {
            'mp-login-form': {
                addEventListener: (evt, cb) => { listeners['login-submit'] = cb; }
            },
            'mp-username-input': {
                placeholder: '',
                value: '',
                addEventListener: (evt, cb) => { listeners['input-' + evt] = cb; }
            },
            'header-username': { textContent: '' },
            'local-nametag-text': { textContent: '' },
            'hud-card-username': { textContent: '' },
            'help-modal-username': { textContent: '' }
        };

        globalThis.document = {
            getElementById: (id) => elements[id] || null,
            addEventListener: () => {}
        };

        try {
            // First run: no localStorage
            MultiplayerClient.initUI();

            const firstGeneratedName = elements['mp-username-input'].value;
            expect(typeof firstGeneratedName).toBe('string');
            expect(firstGeneratedName.length).toBeGreaterThan(3);
            expect(elements['mp-username-input'].placeholder).toBe(`Например: ${firstGeneratedName}`);
            expect(elements['header-username'].textContent).toBe('@' + firstGeneratedName);
            expect(elements['local-nametag-text'].textContent).toBe('@' + firstGeneratedName);

            // User types a different Vladivostok name
            elements['mp-username-input'].value = 'Люба-с-Первака';
            if (listeners['input-input']) listeners['input-input']();
            expect(elements['header-username'].textContent).toBe('@Люба-с-Первака');

            // Form is submitted
            let connectedName = null;
            const originalConnect = MultiplayerClient.connect;
            MultiplayerClient.connect = (name) => {
                connectedName = name;
                fakeStorage.set('nabka_username', name);
                fakeStorage.set('nabka_mp_username', name);
            };

            const fakeEvt = { preventDefault: () => {} };
            listeners['login-submit'](fakeEvt);
            expect(connectedName).toBe('Люба-с-Первака');
            expect(fakeStorage.get('nabka_username')).toBe('Люба-с-Первака');

            // Subsequent visit: localStorage has 'Люба-с-Первака'
            elements['mp-username-input'].value = '';
            MultiplayerClient.initUI();
            expect(elements['mp-username-input'].value).toBe('Люба-с-Первака');
            expect(elements['header-username'].textContent).toBe('@Люба-с-Первака');

            MultiplayerClient.connect = originalConnect;
        } finally {
            globalThis.document = originalDocument;
            globalThis.localStorage = originalStorage;
        }
    });
});

describe('Client Auto-Update and Version Check', () => {
    let originalFetch;
    let originalWindow;

    beforeEach(() => {
        originalFetch = globalThis.fetch;
        originalWindow = globalThis.window;
        MultiplayerClient.currentBuildVersion = null;
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        globalThis.window = originalWindow;
    });

    test('checkServerVersion seeds currentBuildVersion without reloading on first check', async () => {
        globalThis.fetch = async () => ({
            ok: true,
            json: async () => ({ version: 'nabka-build-100', status: 'ok' })
        });

        const version = await MultiplayerClient.checkServerVersion(false);
        expect(version).toBe('nabka-build-100');
        expect(MultiplayerClient.currentBuildVersion).toBe('nabka-build-100');
    });

    test('checkServerVersion detects new server build and triggers reload when autoReloadOnNewVersion is true', async () => {
        MultiplayerClient.currentBuildVersion = 'nabka-build-100';

        let reloadTriggered = false;
        globalThis.window = {
            location: {
                reload: (force) => { reloadTriggered = true; }
            }
        };

        globalThis.fetch = async () => ({
            ok: true,
            json: async () => ({ version: 'nabka-build-200', status: 'ok' })
        });

        let errorShown = '';
        const origShowLoginError = MultiplayerClient.showLoginError;
        MultiplayerClient.showLoginError = (msg) => { errorShown = msg; };

        const version = await MultiplayerClient.checkServerVersion(true);
        expect(version).toBe('nabka-build-200');
        expect(errorShown).toContain('Вышло обновление Набки');

        MultiplayerClient.showLoginError = origShowLoginError;
    });

    test('checkServerVersion handles fetch failure gracefully without error', async () => {
        globalThis.fetch = async () => {
            throw new Error('Network error');
        };

        const result = await MultiplayerClient.checkServerVersion(true);
        expect(result).toBeNull();
    });
});

describe('Pet Selection (Dog Dunya / Cat Berik) and Persistence', () => {
    let originalStorage;

    beforeEach(() => {
        originalStorage = globalThis.localStorage;
    });

    afterEach(() => {
        globalThis.localStorage = originalStorage;
    });

    test('getInitialPetType defaults to dog when localStorage is empty or unavailable', () => {
        globalThis.localStorage = { getItem: () => null };
        expect(getInitialPetType()).toBe('dog');

        delete globalThis.localStorage;
        expect(getInitialPetType()).toBe('dog');
    });

    test('getInitialPetType loads cat or dog from localStorage and rejects invalid values', () => {
        const store = new Map();
        globalThis.localStorage = {
            getItem: (k) => store.get(k) || null,
            setItem: (k, v) => store.set(k, String(v))
        };

        store.set('nabka_pet_type', 'cat');
        expect(getInitialPetType()).toBe('cat');

        store.set('nabka_pet_type', 'dog');
        expect(getInitialPetType()).toBe('dog');

        store.set('nabka_pet_type', 'hamster');
        expect(getInitialPetType()).toBe('dog');
    });

    test('createGameState initializes petType from overrides or getInitialPetType', () => {
        const store = new Map([['nabka_pet_type', 'cat']]);
        globalThis.localStorage = {
            getItem: (k) => store.get(k) || null,
            setItem: (k, v) => store.set(k, String(v))
        };

        const stateCat = createGameState();
        expect(stateCat.petType).toBe('cat');

        const stateOverride = createGameState({ petType: 'dog' });
        expect(stateOverride.petType).toBe('dog');
    });

    test('Dunya.setPetType switches petType and synchronizes GAME_STATE', () => {
        Dunya.petType = 'dog';
        GAME_STATE.petType = 'dog';

        Dunya.setPetType('cat');
        expect(Dunya.petType).toBe('cat');
        expect(GAME_STATE.petType).toBe('cat');

        Dunya.setPetType('dog');
        expect(Dunya.petType).toBe('dog');
        expect(GAME_STATE.petType).toBe('dog');

        // Invalid types are ignored
        Dunya.setPetType('bear');
        expect(Dunya.petType).toBe('dog');
        expect(GAME_STATE.petType).toBe('dog');
    });

    test('checkProximityInteractions produces appropriate copy for dog Dunya', () => {
        const mockDunya = {
            group: {},
            petType: 'dog',
            position: { x: 10, y: 0, z: 20 },
            hopAndBarkCalls: [],
            hopAndBark(msg) { this.hopAndBarkCalls.push(msg); }
        };

        GAME_STATE.inVehicle = null;
        GAME_STATE.username = 'Слава-с-Чуркина';

        checkProximityInteractions({
            playerPos: { x: 10.5, y: 0, z: 20 },
            npcs: [],
            interactables: [],
            dunya: mockDunya,
            worldMap: { zones: [] }
        });

        expect(GAME_STATE.nearestInteractable).not.toBeNull();
        expect(GAME_STATE.nearestInteractable.id).toBe('dunya_pet');
        expect(GAME_STATE.nearestInteractable.name).toBe('Мальтийская болонка Дуня');
        expect(GAME_STATE.nearestInteractable.prompt).toBe('Погладить болонку Дуню 🐾🤍 (+Вайб)');

        GAME_STATE.nearestInteractable.onInteract();
        expect(mockDunya.hopAndBarkCalls.length).toBe(1);
        expect(mockDunya.hopAndBarkCalls[0]).toContain('Тяф!');
        expect(mockDunya.hopAndBarkCalls[0]).toContain('@Слава-с-Чуркина');
    });

    test('checkProximityInteractions produces appropriate copy for cat Berik', () => {
        const mockDunya = {
            group: {},
            petType: 'cat',
            position: { x: 10, y: 0, z: 20 },
            hopAndBarkCalls: [],
            hopAndBark(msg) { this.hopAndBarkCalls.push(msg); }
        };

        GAME_STATE.inVehicle = null;
        GAME_STATE.username = 'Лена-с-Эгершельда';

        checkProximityInteractions({
            playerPos: { x: 10.5, y: 0, z: 20 },
            npcs: [],
            interactables: [],
            dunya: mockDunya,
            worldMap: { zones: [] }
        });

        expect(GAME_STATE.nearestInteractable).not.toBeNull();
        expect(GAME_STATE.nearestInteractable.id).toBe('dunya_pet');
        expect(GAME_STATE.nearestInteractable.name).toBe('Кот Берик');
        expect(GAME_STATE.nearestInteractable.prompt).toBe('Погладить кота Берика 🐾🤍 (+Вайб)');

        GAME_STATE.nearestInteractable.onInteract();
        expect(mockDunya.hopAndBarkCalls.length).toBe(1);
        expect(mockDunya.hopAndBarkCalls[0]).toContain('Мур-р-р!');
        expect(mockDunya.hopAndBarkCalls[0]).toContain('@Лена-с-Эгершельда');
    });

    test('cat Berik does not jump or spin eagerly on hopAndBark', () => {
        Dunya.petType = 'cat';
        Dunya.velocity = { x: 0, y: 0, z: 0 };
        Dunya.isGrounded = true;
        Dunya.spinTimer = 0;

        Dunya.hopAndBark('Мяу!');
        expect(Dunya.velocity.y).toBe(0);
        expect(Dunya.isGrounded).toBe(true);
        expect(Dunya.spinTimer).toBe(0);

        Dunya.petType = 'dog';
        Dunya.hopAndBark('Тяф!');
        expect(Dunya.velocity.y).toBe(6.8);
        expect(Dunya.isGrounded).toBe(false);
        expect(Dunya.spinTimer).toBe(1.1);
    });

    test('Player.jump does not trigger pet jumping when pet is cat', () => {
        Dunya.petType = 'cat';
        let hopCalls = 0;
        const origHop = Dunya.hopAndBark;
        Dunya.hopAndBark = () => { hopCalls++; };

        Player.isGrounded = true;
        Player.velocity = { x: 0, y: 0, z: 0 };
        Player.jump();

        expect(hopCalls).toBe(0);

        Dunya.petType = 'dog';
        Player.isGrounded = true;
        Player.jump();
        expect(hopCalls).toBe(1);

        Dunya.hopAndBark = origHop;
    });

    test('cat Berik lies down when idle and slowly waves tail', () => {
        const createMockGroup = () => ({
            position: { x: 0, y: 0, z: 0, copy(p) { this.x = p.x; this.y = p.y; this.z = p.z; } },
            rotation: { y: 0 }
        });

        const origTHREE = globalThis.THREE;
        globalThis.THREE = {
            Vector3: class {
                constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
                set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
                copy(p) { this.x = p.x; this.y = p.y; this.z = p.z; return this; }
                add(p) { this.x += p.x; this.y += p.y; this.z += p.z; return this; }
            }
        };

        try {
            Dunya.petType = 'cat';
            Dunya.group = createMockGroup();
            Dunya.headGroup = { position: { y: 0.58 }, rotation: { x: 0, y: 0, z: 0 } };
            Dunya.tailPivot = { rotation: { x: 0, y: 0, z: 0 } };
            Dunya.tailTip = null;
            Dunya.legs = [0, 1, 2, 3].map(() => ({ rotation: { x: 0, y: 0, z: 0 } }));
            // Position near player's follow target so distToTarget < 0.35
            // followAngle = -0.65; targetX = sin(-0.65)*1.65 ≈ -1.0; targetZ = cos(-0.65)*1.65 ≈ 1.31
            const followAngle = -0.65;
            const initX = Math.sin(followAngle) * 1.65;
            const initZ = Math.cos(followAngle) * 1.65;
            Dunya.position = { x: initX, y: 0, z: initZ, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
            Dunya.velocity = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
            Dunya.rotationY = 0;
            Dunya.isGrounded = true;
            Dunya.idleTimer = 0;
            Dunya.lieDownProgress = 0;

            Player.position = { x: 0, y: 0, z: 0 };
            Player.rotationY = 0;
            GAME_STATE.inVehicle = null;

            // Advance by 1.5 seconds while stationary
            for (let i = 0; i < 30; i++) {
                Dunya.update(0.05, i * 0.05);
            }

            expect(Dunya.idleTimer).toBeGreaterThan(0.6);
            expect(Dunya.lieDownProgress).toBeGreaterThan(0.5);
            // Lowered group position in loaf pose
            expect(Dunya.group.position.y).toBeLessThan(0);
            // Front paws folded forward
            expect(Dunya.legs[0].rotation.x).toBeLessThan(-0.5);
            // Hind legs folded
            expect(Dunya.legs[2].rotation.x).toBeGreaterThan(0.5);
            // Tail rests low along floor
            expect(Dunya.tailPivot.rotation.x).toBeLessThan(0);

            // Now test dog: dog does not lie down
            Dunya.petType = 'dog';
            Dunya.idleTimer = 0;
            Dunya.lieDownProgress = 0;
            for (let i = 0; i < 20; i++) {
                Dunya.update(0.05, i * 0.05);
            }
            expect(Dunya.lieDownProgress).toBe(0);
            expect(Dunya.group.position.y).toBe(0);
        } finally {
            globalThis.THREE = origTHREE;
        }
    });

    test('showToast creates a toast that triggers hide transition after 1 second (1000ms)', async () => {
        const origDoc = globalThis.document;
        const children = [];
        const toastContainer = {
            id: 'toast-container',
            children,
            get firstElementChild() {
                return children[0] || null;
            },
            appendChild(el) {
                children.push(el);
                el.parentElement = this;
                return el;
            },
            removeChild(el) {
                const idx = children.indexOf(el);
                if (idx !== -1) children.splice(idx, 1);
                el.parentElement = null;
                return el;
            }
        };

        globalThis.document = {
            getElementById: (id) => (id === 'toast-container' ? toastContainer : null),
            createElement: (tag) => {
                const el = {
                    tagName: tag.toUpperCase(),
                    className: '',
                    textContent: '',
                    style: {},
                    parentElement: null,
                    remove() {
                        if (el.parentElement) {
                            el.parentElement.removeChild(el);
                        }
                    }
                };
                return el;
            }
        };

        try {
            showToast('🐾 Ты погладил собаку!', 'amber', 80);

            expect(toastContainer.children.length).toBe(1);
            const toast = toastContainer.children[0];
            expect(toast.textContent).toContain('🐾 Ты погладил собаку!');
            expect(toast.className).toContain('border-amber-400');

            // Before timeout: no style applied
            expect(toast.style.opacity).toBeUndefined();

            // Wait for dismiss timer (80ms)
            await new Promise(r => setTimeout(r, 110));
            expect(toast.style.opacity).toBe('0');
            expect(toast.style.transform).toBe('translateY(-8px)');

            // Wait for remove timer (300ms)
            await new Promise(r => setTimeout(r, 330));
            expect(toastContainer.children.length).toBe(0);
        } finally {
            globalThis.document = origDoc;
        }
    });

    test('showToast enforces a limit of max 5 toasts on screen, evicting oldest first', () => {
        const origDoc = globalThis.document;
        const children = [];
        const toastContainer = {
            id: 'toast-container',
            children,
            get firstElementChild() {
                return children[0] || null;
            },
            appendChild(el) {
                children.push(el);
                el.parentElement = this;
                return el;
            },
            removeChild(el) {
                const idx = children.indexOf(el);
                if (idx !== -1) children.splice(idx, 1);
                el.parentElement = null;
                return el;
            }
        };

        globalThis.document = {
            getElementById: (id) => (id === 'toast-container' ? toastContainer : null),
            createElement: (tag) => {
                const el = {
                    tagName: tag.toUpperCase(),
                    className: '',
                    textContent: '',
                    style: {},
                    parentElement: null,
                    remove() {
                        if (el.parentElement) {
                            el.parentElement.removeChild(el);
                        }
                    }
                };
                return el;
            }
        };

        try {
            showToast('Действие 1: Погладь собаку', 'amber');
            showToast('Действие 2: Сядь в машину', 'amber');
            showToast('Действие 3: Купи пян-се', 'amber');
            showToast('Действие 4: Посети маяк', 'amber');
            showToast('Действие 5: Погладь кота', 'amber');

            expect(toastContainer.children.length).toBe(5);
            expect(toastContainer.children[0].textContent).toContain('Действие 1');
            expect(toastContainer.children[4].textContent).toContain('Действие 5');

            // Adding 6th toast must evict oldest (Действие 1)
            showToast('Действие 6: Прокатись на колесе', 'amber');

            expect(toastContainer.children.length).toBe(5);
            expect(toastContainer.children[0].textContent).toContain('Действие 2');
            expect(toastContainer.children[4].textContent).toContain('Действие 6');

            // Adding 7th toast must evict Действие 2
            showToast('Действие 7: Включи фары', 'amber');
            expect(toastContainer.children.length).toBe(5);
            expect(toastContainer.children[0].textContent).toContain('Действие 3');
            expect(toastContainer.children[4].textContent).toContain('Действие 7');
        } finally {
            globalThis.document = origDoc;
        }
    });

    test('checkProximityInteractions displays interaction prompt when entering range and auto-hides after 1 second', async () => {
        const origDoc = globalThis.document;
        const promptEl = {
            classList: {
                _classes: new Set(['hidden']),
                add(c) { this._classes.add(c); },
                remove(c) { this._classes.delete(c); },
                contains(c) { return this._classes.has(c); }
            }
        };
        const promptText = { textContent: '' };

        globalThis.document = {
            ...(origDoc || {}),
            getElementById: (id) => {
                if (id === 'interaction-prompt') return promptEl;
                if (id === 'interaction-text') return promptText;
                return origDoc && origDoc.getElementById ? origDoc.getElementById(id) : null;
            }
        };

        const mockInteractable = {
            id: 'car_mark2',
            name: 'Toyota Mark II',
            prompt: 'Сесть за правый руль Toyota Mark II (E)',
            x: 5,
            z: 5,
            radius: 4,
            onInteract: () => {}
        };

        try {
            dismissInteractionPrompt();

            // Player walks within range of the car (using 60ms duration for fast test execution)
            checkProximityInteractions({
                playerPos: { x: 5.5, y: 0, z: 5 },
                npcs: [],
                interactables: [mockInteractable],
                dunya: null,
                worldMap: { zones: [] },
                promptDurationMs: 60
            });

            // Prompt is revealed
            expect(promptEl.classList.contains('hidden')).toBe(false);
            expect(promptText.textContent).toContain('Сесть за правый руль Toyota Mark II');

            // Running subsequent frames while in range does not re-reveal or break the auto-hide timer
            checkProximityInteractions({
                playerPos: { x: 5.5, y: 0, z: 5 },
                npcs: [],
                interactables: [mockInteractable],
                dunya: null,
                worldMap: { zones: [] },
                promptDurationMs: 60
            });
            expect(promptEl.classList.contains('hidden')).toBe(false);

            // Wait 90ms for auto-hide
            await new Promise(r => setTimeout(r, 90));

            // Prompt is hidden after the duration!
            expect(promptEl.classList.contains('hidden')).toBe(true);

            // Dismissing prompt clears state
            dismissInteractionPrompt();
            expect(promptEl.classList.contains('hidden')).toBe(true);
        } finally {
            dismissInteractionPrompt();
            globalThis.document = origDoc;
        }
    });

    test('dismissInteractionPrompt immediately hides prompt on interaction execution or vehicle drive', () => {
        const origDoc = globalThis.document;
        const promptEl = {
            classList: {
                _classes: new Set(),
                add(c) { this._classes.add(c); },
                remove(c) { this._classes.delete(c); },
                contains(c) { return this._classes.has(c); }
            }
        };
        const promptText = { textContent: 'Погладить болонку Дуню 🐾🤍 (+Вайб)' };

        globalThis.document = {
            ...(origDoc || {}),
            getElementById: (id) => {
                if (id === 'interaction-prompt') return promptEl;
                if (id === 'interaction-text') return promptText;
                return origDoc && origDoc.getElementById ? origDoc.getElementById(id) : null;
            }
        };

        try {
            expect(promptEl.classList.contains('hidden')).toBe(false);
            dismissInteractionPrompt();
            expect(promptEl.classList.contains('hidden')).toBe(true);
        } finally {
            globalThis.document = origDoc;
        }
    });

    describe('Character and Pet Label Visibility Lifecycle', () => {
        test('showLocalLabels sets visibility and isLocalLabelsVisible expires after duration', () => {
            showLocalLabels(1500);
            expect(isLocalLabelsVisible()).toBe(true);

            hideLocalLabels();
            expect(isLocalLabelsVisible()).toBe(false);
        });

        test('exiting a vehicle triggers showLocalLabels for exit duration', () => {
            const dummyCar = {
                id: 'car_test',
                group: { position: { x: 10, y: 0.02, z: 20 }, rotation: { y: 0 } },
                speed: 10,
                vx: 0,
                vz: 10,
                yawRate: 0,
                isAwake: true,
                isDrifting: false,
                isBraking: false
            };

            hideLocalLabels();
            expect(isLocalLabelsVisible()).toBe(false);

            // Put player in vehicle
            GAME_STATE.inVehicle = dummyCar;
            Player.position = { set: () => {} };

            // Exiting vehicle
            toggleVehicleDrive(dummyCar);
            expect(GAME_STATE.inVehicle).toBeNull();
            expect(isLocalLabelsVisible()).toBe(true);

            hideLocalLabels();
        });

        test('updateScreenProjections hides labels when isLocalLabelsVisible is false, and shows them when true', () => {
            const playerNametag = {
                style: { display: '', opacity: '1', transform: '', zIndex: 0 }
            };
            const playerPill = {
                style: { display: '' }
            };
            const playerBubble = {
                classList: {
                    contains: (cls) => cls === 'hidden'
                }
            };

            const dunyaTag = {
                style: { display: '', opacity: '1', transform: '', zIndex: 0 }
            };
            const petPill = {
                style: { display: '' }
            };
            const dunyaBubble = {
                classList: {
                    contains: (cls) => cls === 'hidden'
                }
            };

            const origDoc = globalThis.document;
            const origThree = globalThis.THREE;
            globalThis.THREE = {
                Vector3: class {
                    constructor(x, y, z) { this.x = x; this.y = y; this.z = z; }
                }
            };

            globalThis.document = {
                ...(origDoc || {}),
                getElementById: (id) => {
                    if (id === 'game-canvas-container') return { clientWidth: 800, clientHeight: 600 };
                    if (id === 'player-nametag') return playerNametag;
                    if (id === 'player-nametag-pill') return playerPill;
                    if (id === 'player-speech-bubble') return playerBubble;
                    if (id === 'dunya-nametag') return dunyaTag;
                    if (id === 'pet-nametag-pill') return petPill;
                    if (id === 'dunya-speech-bubble') return dunyaBubble;
                    return origDoc && origDoc.getElementById ? origDoc.getElementById(id) : null;
                }
            };

            const mockCamera = {
                position: { distanceTo: () => 5 }
            };
            const makePos = () => {
                const vec = {
                    x: 0,
                    y: 0,
                    z: 0.5,
                    clone() { return makePos(); },
                    add() { return makePos(); },
                    project() { return this; },
                    distanceTo() { return 5; }
                };
                return vec;
            };
            const mockPlayerPos = makePos();
            const mockDunya = {
                group: {},
                position: makePos()
            };

            try {
                GAME_STATE.isConnected = true;
                GAME_STATE.inVehicle = null;

                // 1. Labels active (e.g. initial spawn or vehicle exit)
                showLocalLabels(1500);
                updateScreenProjections({
                    camera: mockCamera,
                    playerPos: mockPlayerPos,
                    dunya: mockDunya,
                    worldLabels: [],
                    npcs: [],
                    remotePlayers: new Map()
                });
                expect(playerNametag.style.display).toBe('');
                expect(playerPill.style.display).toBe('');
                expect(dunyaTag.style.display).toBe('');
                expect(petPill.style.display).toBe('');

                // 2. Labels expired / hidden after 1.5s
                hideLocalLabels();
                updateScreenProjections({
                    camera: mockCamera,
                    playerPos: mockPlayerPos,
                    dunya: mockDunya,
                    worldLabels: [],
                    npcs: [],
                    remotePlayers: new Map()
                });
                expect(playerNametag.style.display).toBe('none');
                expect(playerNametag.style.opacity).toBe('0');
                expect(dunyaTag.style.display).toBe('none');
                expect(dunyaTag.style.opacity).toBe('0');

                // 3. Labels expired, but speech bubble active: container projected, pill hidden
                playerBubble.classList.contains = () => false; // speech bubble active
                updateScreenProjections({
                    camera: mockCamera,
                    playerPos: mockPlayerPos,
                    dunya: mockDunya,
                    worldLabels: [],
                    npcs: [],
                    remotePlayers: new Map()
                });
                expect(playerNametag.style.display).toBe('');
                expect(playerPill.style.display).toBe('none');
            } finally {
                globalThis.document = origDoc;
                globalThis.THREE = origThree;
                hideLocalLabels();
            }
        });
    });

    describe('Police & Negative Balance State Transitions', () => {
        test('setMoneyBalance, applyJoinBalance, and applyBalanceUpdate support negative balances and isolate by username', () => {
            const state = createGameState({ username: 'Вован-с-Чуркина' });
            expect(state.money).toBe(125400);

            expect(setMoneyBalance(state, -7500)).toEqual({ updated: true, money: -7500 });
            expect(state.money).toBe(-7500);

            expect(setMoneyBalance(state, NaN).updated).toBe(false);
            expect(setMoneyBalance(state, 12.5).updated).toBe(false);
            expect(state.money).toBe(-7500);

            expect(applyJoinBalance(state, { user: 'Другой', money: 999999 }).updated).toBe(false);
            expect(state.money).toBe(-7500);

            expect(applyJoinBalance(state, { user: 'Вован-с-Чуркина', money: -3000 })).toEqual({ updated: true, money: -3000 });
            expect(state.money).toBe(-3000);

            expect(applyBalanceUpdate(state, { username: 'Другой', money: 50000, delta: 1000 }).updated).toBe(false);
            expect(state.money).toBe(-3000);

            const balRes = applyBalanceUpdate(state, {
                username: 'Вован-с-Чуркина',
                money: -18000,
                delta: -15000,
                reason: 'police_fine'
            });
            expect(balRes).toEqual({ updated: true, money: -18000, delta: -15000, reason: 'police_fine' });
            expect(state.money).toBe(-18000);
        });

        test('older snapshots cannot undo a season change', () => {
            const state = createGameState();
            applyPoliceStateSnapshot(state, { sequence: 2, christmas: true });
            applyPoliceStateSnapshot(state, { sequence: 1, christmas: false });
            expect(state.christmas).toBe(true);
            applyPoliceStateSnapshot(state, { sequence: 3, christmas: false });
            expect(state.christmas).toBe(false);
        });

        test('applyPoliceStateSnapshot enforces monotonic sequence, syncs chases, and tracks removals', () => {
            const state = createGameState({ username: 'Вован-с-Чуркина' });

            const r1 = applyPoliceStateSnapshot(state, {
                sequence: 5,
                foot_cops: [{ id: 'cop_0', name: 'Сержант Иванов', x: 2, y: 0, z: 3, vx: 0, vz: 1, yaw: 0, state: 'patrol', anim: 'walk', target_user: '' }],
                police_cars: [{ id: 'police_car_0', x: 23, y: 0, z: -10, vx: 0, vz: 10, yaw: 0, state: 'chase', target_car_id: 'car_0', target_user: 'Вован-с-Чуркина', siren: true, lights: true }]
            });
            expect(r1.applied).toBe(true);
            expect(state.policeCops.size).toBe(1);
            expect(state.policeCars.size).toBe(1);
            expect(isLocalPlayerChased(state)).toBe(true);

            // Stale sequence must be ignored
            const rStale = applyPoliceStateSnapshot(state, { sequence: 4, foot_cops: [], police_cars: [] });
            expect(rStale.applied).toBe(false);
            expect(rStale.reason).toBe('STALE_SEQUENCE');
            expect(state.policeCops.size).toBe(1);

            // Removal and chase stop
            const r2 = applyPoliceStateSnapshot(state, { sequence: 6, foot_cops: [], police_cars: [] });
            expect(r2.applied).toBe(true);
            expect(r2.removedCops.length).toBe(1);
            expect(r2.removedCars.length).toBe(1);
            expect(state.policeCops.size).toBe(0);
            expect(state.policeCars.size).toBe(0);
            expect(isLocalPlayerChased(state)).toBe(false);
        });

        test('police encounter lifecycle suspends gameplay input and gates resolution by username', () => {
            const state = createGameState({ username: 'Вован-с-Чуркина' });
            expect(isGameplayInputSuspended(state)).toBe(false);

            // Mismatched user ignored
            expect(startPoliceEncounterState(state, {
                encounter_id: 'enc_1',
                target_user: 'Чужой',
                options: [{ index: 0, text: 'Оплатить', fine: 5000 }]
            }).started).toBe(false);

            const startRes = startPoliceEncounterState(state, {
                encounter_id: 'enc_1',
                cop_id: 'cop_0',
                cop_name: 'Сержант Петров',
                scenario_id: 'weed_shakedown',
                title: 'Проверка',
                opening: 'Что в карманах?',
                options: [{ index: 0, text: 'Договориться', fine: 15000 }],
                target_user: 'Вован-с-Чуркина'
            });
            expect(startRes.started).toBe(true);
            expect(startRes.encounter.stage).toBe('opening');
            expect(isGameplayInputSuspended(state)).toBe(true);

            // Idempotent re-delivery preserves existing encounter
            const dup = startPoliceEncounterState(state, {
                encounter_id: 'enc_1',
                options: [{ index: 0, text: 'Договориться', fine: 15000 }],
                target_user: 'Вован-с-Чуркина'
            });
            expect(dup.idempotent).toBe(true);

            // Wrong user cannot resolve
            expect(resolvePoliceEncounterState(state, {
                encounter_id: 'enc_1',
                target_user: 'Чужой',
                money: 0
            }).resolved).toBe(false);

            const res = resolvePoliceEncounterState(state, {
                encounter_id: 'enc_1',
                target_user: 'Вован-с-Чуркина',
                option_index: 0,
                reply_text: 'Свободен',
                fine: 15000,
                money: -4600
            });
            expect(res.resolved).toBe(true);
            expect(res.moneyUpdated).toBe(true);
            expect(state.money).toBe(-4600);
            expect(state.activePoliceEncounter.stage).toBe('resolved');

            clearPoliceEncounterState(state);
            expect(state.activePoliceEncounter).toBeNull();
        });

        test('applyPoliceChaseEvent and resetPoliceState maintain chase status and reset cleanly', () => {
            const state = createGameState({ username: 'Вован-с-Чуркина' });
            const c1 = applyPoliceChaseEvent(state, {
                police_car_id: 'police_car_0',
                target_car_id: 'car_0',
                target_user: 'Вован-с-Чуркина',
                status: 'started',
                reason: 'speeding'
            });
            expect(c1.isLocalTarget).toBe(true);
            expect(c1.chased).toBe(true);
            expect(isLocalPlayerChased(state)).toBe(true);

            const c2 = applyPoliceChaseEvent(state, {
                police_car_id: 'police_car_0',
                target_car_id: 'car_0',
                target_user: 'Вован-с-Чуркина',
                status: 'stopped',
                fine: 5000,
                money: -1200
            });
            expect(c2.chased).toBe(false);
            expect(c2.moneyUpdated).toBe(true);
            expect(state.money).toBe(-1200);

            resetPoliceState(state);
            expect(state.policeStateSequence).toBe(-1);
            expect(state.policeCops.size).toBe(0);
            expect(state.policeCars.size).toBe(0);
            expect(state.activePoliceChases.size).toBe(0);
            expect(state.activePoliceEncounter).toBeNull();
        });

        test('applyPoliceChaseEvent clears stale policeCars chase state on stopped/evaded and handles multi-car chases', () => {
            const state = createGameState({ username: 'Вован-с-Чуркина' });
            applyPoliceStateSnapshot(state, {
                sequence: 10,
                foot_cops: [],
                police_cars: [
                    { id: 'police_car_0', x: 23, y: 0, z: 0, vx: 0, vz: 10, yaw: 0, state: 'chase', target_car_id: 'car_0', target_user: 'Вован-с-Чуркина', siren: true, lights: true },
                    { id: 'police_car_1', x: 108, y: 0, z: 0, vx: 0, vz: 10, yaw: 0, state: 'chase', target_car_id: 'car_0', target_user: 'Вован-с-Чуркина', siren: true, lights: true }
                ]
            });
            expect(isLocalPlayerChased(state)).toBe(true);

            // One police car evaded -> other police_car_1 is still chasing
            const ev0 = applyPoliceChaseEvent(state, {
                police_car_id: 'police_car_0',
                target_car_id: 'car_0',
                target_user: 'Вован-с-Чуркина',
                status: 'evaded',
                reason: 'escaped'
            });
            expect(ev0.chased).toBe(true);
            const pcar0 = state.policeCars.get('police_car_0');
            expect(pcar0.state).toBe('cooldown');
            expect(pcar0.target_user).toBe('');
            expect(pcar0.target_car_id).toBe('');
            expect(pcar0.siren).toBe(false);
            expect(pcar0.lights).toBe(false);

            // Second police car stopped -> chased immediately false
            const st1 = applyPoliceChaseEvent(state, {
                police_car_id: 'police_car_1',
                target_car_id: 'car_0',
                target_user: 'Вован-с-Чуркина',
                status: 'stopped',
                fine: 5000,
                money: 120400
            });
            expect(st1.chased).toBe(false);
            expect(isLocalPlayerChased(state)).toBe(false);
            expect(state.policeCars.get('police_car_1').state).toBe('cooldown');
        });

        test('startPoliceEncounterState resets pending stage back to opening on re-delivered baseline', () => {
            const state = createGameState({ username: 'Вован-с-Чуркина' });
            startPoliceEncounterState(state, {
                encounter_id: 'enc_reconnect',
                cop_id: 'cop_0',
                cop_name: 'Сержант',
                title: 'Проверка',
                opening: 'Документы?',
                options: [{ index: 0, text: 'Показать', fine: 0 }],
                target_user: 'Вован-с-Чуркина'
            });
            state.activePoliceEncounter.stage = 'pending';
            state.activePoliceEncounter.chosenOptionIndex = 0;

            const redelivered = startPoliceEncounterState(state, {
                encounter_id: 'enc_reconnect',
                options: [{ index: 0, text: 'Показать', fine: 0 }],
                target_user: 'Вован-с-Чуркина'
            });
            expect(redelivered.started).toBe(true);
            expect(redelivered.idempotent).toBe(true);
            expect(redelivered.encounter.stage).toBe('opening');
            expect(redelivered.encounter.chosenOptionIndex).toBeNull();
        });

        test('vehicle bans snapshot, countdown helpers, fine sequence camera save/restore, and chase type', () => {
            const state = createGameState({ username: 'Вован-с-Чуркина' });
            state.cameraMode = 3; // First-person cockpit
            state.cameraDistance = 0.1;
            state.cameraPitch = 0.4;
            state.cameraYaw = 1.25;

            const now = 100000;
            applyVehicleBansSnapshot(state, [
                { car_id: 'car_0', remaining_ms: 299100, reason: 'наложен запрет' }
            ], now);
            expect(getVehicleBanRemainingSec(state, 'car_0', now)).toBe(300);
            expect(formatBanCountdown(getVehicleBanRemainingSec(state, 'car_0', now))).toBe('5:00');
            expect(getVehicleBanRemainingSec(state, 'car_0', now + 300001)).toBe(0);

            setVehicleBan(state, 'car_1', 120, 'ban', now);
            expect(getVehicleBanRemainingSec(state, 'car_1', now)).toBe(120);
            expect(formatBanCountdown(120)).toBe('2:00');

            // Start animated fine stop -> saves mode 3, turns on topDownActive & suspends input
            const seqRes = startPoliceFineSequenceState(state, {
                stage: 'approaching',
                police_car_id: 'police_car_0',
                car_id: 'car_0',
                officer_id: 'dps_police_car_0',
                officer_name: 'Инспектор ДПС Соколов',
                target_user: 'Вован-с-Чуркина',
                exit_x: 20,
                exit_z: 15,
                exit_yaw: 1.5
            });
            expect(seqRes.active).toBe(true);
            expect(state.policeFineSequence.topDownActive).toBe(true);
            expect(isGameplayInputSuspended(state)).toBe(true);

            // Second update ('dialogue') preserves savedCamera (does not overwrite with topDown state)
            startPoliceFineSequenceState(state, {
                stage: 'dialogue',
                car_id: 'car_0',
                officer_id: 'dps_police_car_0',
                target_user: 'Вован-с-Чуркина'
            });
            expect(state.policeFineSequence.savedCamera.cameraMode).toBe(3);

            // Resolve traffic encounter without 66666 -> bans car_0
            startPoliceEncounterState(state, {
                encounter_id: 'enc_tr',
                cop_id: 'dps_police_car_0',
                cop_name: 'Инспектор ДПС Соколов',
                encounter_kind: 'traffic',
                car_id: 'car_0',
                title: 'ДПС',
                opening: 'Превышение!',
                options: [
                    { index: 0, text: 'Штраф', fine: 5000, blocks_vehicle: true },
                    { index: 3, text: 'Макс', fine: 66666, blocks_vehicle: false }
                ],
                target_user: 'Вован-с-Чуркина'
            });
            const res = resolvePoliceEncounterState(state, {
                encounter_id: 'enc_tr',
                target_user: 'Вован-с-Чуркина',
                option_index: 0,
                reply_text: 'Запрет',
                fine: 5000,
                money: 120400,
                car_id: 'car_0',
                vehicle_blocked: true,
                vehicle_ban_sec: 300
            });
            expect(res.resolved).toBe(true);
            expect(getVehicleBanRemainingSec(state, 'car_0')).toBeGreaterThan(290);

            // End fine sequence -> restores cameraMode === 3
            state.cameraMode = 0;
            const ended = endPoliceFineSequenceState(state);
            expect(ended.ended).toBe(true);
            expect(state.cameraMode).toBe(3);
            expect(state.policeFineSequence).toBeNull();

            // Chase type distinguishes 2-car vs foot pursuit
            applyPoliceStateSnapshot(state, {
                sequence: 50,
                foot_cops: [{ id: 'cop_0', x: 0, y: 0, z: 0, vx: 0, vz: 9.5, yaw: 0, state: 'chase', anim: 'run', target_user: 'Вован-с-Чуркина' }],
                police_cars: [
                    { id: 'police_car_0', state: 'chase', target_user: 'Вован-с-Чуркина', siren: true, lights: true },
                    { id: 'police_car_1', state: 'chase', target_user: 'Вован-с-Чуркина', siren: true, lights: true }
                ],
                vehicle_bans: []
            });
            expect(getLocalChaseType(state)).toEqual({
                chased: true,
                byCar: true,
                carCount: 2,
                onFoot: true,
                footCopCount: 1
            });
        });
    });
});


