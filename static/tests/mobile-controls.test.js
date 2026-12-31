import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { GAME_STATE } from '../js/state.js';
import {
    bindInputControls,
    clearMovementInput,
    setTurboToggle,
    isTurboActive,
    inputSources,
    syncGameStateKeys,
    TOUCH_DRIVE_STEER_MIN,
    TOUCH_DRIVE_STEER_MAX,
    TOUCH_DRIVE_STEER_RAMP_SEC,
    TOUCH_WALK_TURN_MIN_RATE,
    TOUCH_WALK_TURN_MAX_RATE,
    TOUCH_WALK_TURN_RAMP_SEC,
    TOUCH_WALK_STRAFE_MIN,
    TOUCH_WALK_STRAFE_MAX,
    computeTouchDriveSteer,
    computeTouchWalkTurnRate,
    computeTouchWalkStrafeScale,
    sampleDpadDriveSteer,
    sampleDpadWalkTurn,
    resetDpadTurnSmoothing
} from '../js/input.js';
import { Player, updateWorldVehicles } from '../js/entities.js';
import { PhysicsEngine, stepSingleVehicleDynamics } from '../js/physics.js';
import { World } from '../js/world.js';
import { WALK_SPEED } from '../js/bunnyhop.js';
import { readFileSync } from 'fs';
import { resolve } from 'path';

function createMockElement(id, initialClasses = [], customRect = null) {
    const classSet = new Set(initialClasses);
    const listeners = {};
    let textContent = '';
    const attributes = {};
    const defaultRect = {
        left: 10,
        top: 200,
        width: 200,
        height: 100,
        right: 210,
        bottom: 300
    };
    const rect = customRect || defaultRect;
    return {
        id,
        classList: {
            add: (c) => classSet.add(c),
            remove: (c) => classSet.delete(c),
            contains: (c) => classSet.has(c),
            toggle: (c, force) => {
                if (force === undefined) {
                    if (classSet.has(c)) { classSet.delete(c); return false; }
                    classSet.add(c); return true;
                }
                if (force) classSet.add(c);
                else classSet.delete(c);
                return force;
            }
        },
        get className() {
            return Array.from(classSet).join(' ');
        },
        set className(str) {
            classSet.clear();
            if (str) str.split(/\s+/).filter(Boolean).forEach(c => classSet.add(c));
        },
        get textContent() {
            return textContent;
        },
        set textContent(val) {
            textContent = String(val);
        },
        setAttribute: (k, v) => { attributes[k] = String(v); },
        getAttribute: (k) => attributes[k] ?? null,
        addEventListener: (ev, handler) => {
            listeners[ev] = listeners[ev] || [];
            listeners[ev].push(handler);
        },
        removeEventListener: (ev, handler) => {
            if (!listeners[ev]) return;
            listeners[ev] = listeners[ev].filter(h => h !== handler);
        },
        dispatchEvent: (evName, evObj = {}) => {
            if (listeners[evName]) {
                for (const h of listeners[evName]) h({
                    stopPropagation: () => {},
                    preventDefault: () => {},
                    cancelable: true,
                    ...evObj
                });
            }
        },
        getBoundingClientRect: () => rect,
        querySelectorAll: () => []
    };
}

function setupMockDOM() {
    clearMovementInput();
    const mockElements = {
        'three-canvas': createMockElement('three-canvas'),
        'touch-arrows-zone': createMockElement('touch-arrows-zone', [], {
            left: 10, top: 200, width: 184, height: 100, right: 194, bottom: 300
        }),
        'btn-arrow-left': createMockElement('btn-arrow-left', ['dpad-btn', 'dpad-btn-steer'], {
            left: 10, top: 200, width: 56, height: 100, right: 66, bottom: 300
        }),
        'btn-arrow-up': createMockElement('btn-arrow-up', ['dpad-btn'], {
            left: 76, top: 200, width: 48, height: 40, right: 124, bottom: 240
        }),
        'btn-arrow-down': createMockElement('btn-arrow-down', ['dpad-btn'], {
            left: 76, top: 260, width: 48, height: 40, right: 124, bottom: 300
        }),
        'btn-arrow-right': createMockElement('btn-arrow-right', ['dpad-btn', 'dpad-btn-steer'], {
            left: 134, top: 200, width: 56, height: 100, right: 190, bottom: 300
        }),
        'btn-action-jump': createMockElement('btn-action-jump', ['btn-game'], {
            left: 310, top: 200, width: 70, height: 44, right: 380, bottom: 244
        }),
        'btn-action-sprint': createMockElement('btn-action-sprint', ['btn-game'], {
            left: 236, top: 200, width: 68, height: 44, right: 304, bottom: 244
        }),
        'turbo-label': createMockElement('turbo-label'),
        'btn-action-interact': createMockElement('btn-action-interact', ['btn-game'], {
            left: 275, top: 256, width: 105, height: 44, right: 380, bottom: 300
        }),
        'btn-action-emote': createMockElement('btn-action-emote', ['btn-game'], {
            left: 234, top: 256, width: 36, height: 44, right: 270, bottom: 300
        }),
        'btn-car-gas': createMockElement('btn-car-gas', ['car-pedal', 'car-pedal-gas'], {
            left: 336, top: 190, width: 44, height: 110, right: 380, bottom: 300
        }),
        'btn-car-brake': createMockElement('btn-car-brake', ['car-pedal', 'car-pedal-brake'], {
            left: 266, top: 220, width: 60, height: 80, right: 326, bottom: 300
        }),
        'mobile-car-pedals': createMockElement('mobile-car-pedals', ['hidden'])
    };

    const allButtons = Object.values(mockElements);
    const windowListeners = {};

    globalThis.document = {
        documentElement: { style: { setProperty: () => {} } },
        activeElement: null,
        getElementById: (id) => mockElements[id] || null,
        querySelectorAll: (sel) => {
            if (sel.includes('.dpad-btn') || sel.includes('.car-pedal') || sel.includes('.touch-active')) {
                return allButtons.filter(b => b.classList.contains('touch-active'));
            }
            return [];
        },
        addEventListener: () => {},
        removeEventListener: () => {}
    };

    globalThis.window = {
        innerWidth: 390,
        innerHeight: 844,
        addEventListener: (ev, handler) => {
            windowListeners[ev] = windowListeners[ev] || [];
            windowListeners[ev].push(handler);
        },
        removeEventListener: (ev, handler) => {
            if (!windowListeners[ev]) return;
            windowListeners[ev] = windowListeners[ev].filter(h => h !== handler);
        },
        dispatchEvent: (evName, evObj = {}) => {
            if (windowListeners[evName]) {
                for (const h of windowListeners[evName]) h({
                    stopPropagation: () => {},
                    preventDefault: () => {},
                    cancelable: true,
                    ...evObj
                });
            }
        }
    };

    bindInputControls();
    return { mockElements, windowListeners };
}

describe('Mobile Controls - Directional Arrow Buttons (D-Pad)', () => {
    let originalDocument;
    let originalWindow;
    let mockElements;
    let windowListeners;

    beforeEach(() => {
        originalDocument = globalThis.document;
        originalWindow = globalThis.window;
        const res = setupMockDOM();
        mockElements = res.mockElements;
        windowListeners = res.windowListeners;
    });

    afterEach(() => {
        clearMovementInput();
        globalThis.document = originalDocument;
        globalThis.window = originalWindow;
    });

    test('touching up arrow activates forward movement (key W) and applies touch-active class', () => {
        const zone = mockElements['touch-arrows-zone'];
        const upBtn = mockElements['btn-arrow-up'];

        // Up position: clientX: 100, clientY: 220
        zone.dispatchEvent('touchstart', {
            changedTouches: [{ identifier: 1, clientX: 100, clientY: 220 }]
        });

        expect(GAME_STATE.keys.w).toBe(true);
        expect(GAME_STATE.keys.s).toBe(false);
        expect(GAME_STATE.keys.a).toBe(false);
        expect(GAME_STATE.keys.d).toBe(false);
        expect(upBtn.classList.contains('touch-active')).toBe(true);

        zone.dispatchEvent('touchend', {
            changedTouches: [{ identifier: 1, clientX: 100, clientY: 220 }]
        });

        expect(GAME_STATE.keys.w).toBe(false);
        expect(upBtn.classList.contains('touch-active')).toBe(false);
    });

    test('touching down arrow activates backward movement (key S)', () => {
        const zone = mockElements['touch-arrows-zone'];
        const downBtn = mockElements['btn-arrow-down'];

        // Down position: clientX: 100, clientY: 280
        zone.dispatchEvent('touchstart', {
            changedTouches: [{ identifier: 2, clientX: 100, clientY: 280 }]
        });

        expect(GAME_STATE.keys.s).toBe(true);
        expect(GAME_STATE.keys.w).toBe(false);
        expect(downBtn.classList.contains('touch-active')).toBe(true);

        zone.dispatchEvent('touchend', {
            changedTouches: [{ identifier: 2, clientX: 100, clientY: 280 }]
        });

        expect(GAME_STATE.keys.s).toBe(false);
        expect(downBtn.classList.contains('touch-active')).toBe(false);
    });

    test('touching left arrow activates strafe/steer left (key A)', () => {
        const zone = mockElements['touch-arrows-zone'];
        const leftBtn = mockElements['btn-arrow-left'];

        // Left position: clientX: 35, clientY: 250
        zone.dispatchEvent('touchstart', {
            changedTouches: [{ identifier: 3, clientX: 35, clientY: 250 }]
        });

        expect(GAME_STATE.keys.a).toBe(true);
        expect(leftBtn.classList.contains('touch-active')).toBe(true);

        zone.dispatchEvent('touchend', {
            changedTouches: [{ identifier: 3, clientX: 35, clientY: 250 }]
        });

        expect(GAME_STATE.keys.a).toBe(false);
        expect(leftBtn.classList.contains('touch-active')).toBe(false);
    });

    test('touching right arrow activates strafe/steer right (key D)', () => {
        const zone = mockElements['touch-arrows-zone'];
        const rightBtn = mockElements['btn-arrow-right'];

        // Right position: clientX: 160, clientY: 250
        zone.dispatchEvent('touchstart', {
            changedTouches: [{ identifier: 4, clientX: 160, clientY: 250 }]
        });

        expect(GAME_STATE.keys.d).toBe(true);
        expect(rightBtn.classList.contains('touch-active')).toBe(true);

        zone.dispatchEvent('touchend', {
            changedTouches: [{ identifier: 4, clientX: 160, clientY: 250 }]
        });

        expect(GAME_STATE.keys.d).toBe(false);
        expect(rightBtn.classList.contains('touch-active')).toBe(false);
    });

    test('a corner press stays cardinal until dragged, then tracks eight directions and neutral', () => {
        const zone = mockElements['touch-arrows-zone'];
        const finger = (event, clientX, clientY) => zone.dispatchEvent(event, {
            changedTouches: [{ identifier: 12, clientX, clientY }]
        });
        const active = () => [...'wasd'].filter(key => GAME_STATE.keys[key]).join('');
        finger('touchstart', 35, 212);
        finger('touchmove', 37, 214);
        expect(active()).toBe('a');
        finger('touchmove', 55, 215);
        expect(active()).toBe('wa');
        finger('touchmove', 160, 215);
        expect(active()).toBe('wd');
        finger('touchmove', 102, 250);
        expect(active()).toBe('');
        finger('touchmove', 35, 212);
        expect(active()).toBe('wa');
        finger('touchcancel', 35, 212);
        finger('touchmove', 160, 250);
        expect(active()).toBe('');
    });

    test('diagonal touch activates two directions simultaneously (Up + Left)', () => {
        const zone = mockElements['touch-arrows-zone'];
        const upBtn = mockElements['btn-arrow-up'];
        const leftBtn = mockElements['btn-arrow-left'];

        // Overlapping boundary between Up and Left: clientX: 70, clientY: 235
        zone.dispatchEvent('touchstart', {
            changedTouches: [{ identifier: 5, clientX: 70, clientY: 235 }]
        });

        expect(GAME_STATE.keys.w).toBe(true);
        expect(GAME_STATE.keys.a).toBe(true);
        expect(GAME_STATE.keys.s).toBe(false);
        expect(GAME_STATE.keys.d).toBe(false);
        expect(upBtn.classList.contains('touch-active')).toBe(true);
        expect(leftBtn.classList.contains('touch-active')).toBe(true);

        zone.dispatchEvent('touchend', {
            changedTouches: [{ identifier: 5, clientX: 70, clientY: 235 }]
        });

        expect(GAME_STATE.keys.w).toBe(false);
        expect(GAME_STATE.keys.a).toBe(false);
    });

    test('alternating rapidly between forward and left does NOT leave left button stuck', () => {
        const zone = mockElements['touch-arrows-zone'];
        const leftBtn = mockElements['btn-arrow-left'];
        const upBtn = mockElements['btn-arrow-up'];

        // 1. Press forward
        zone.dispatchEvent('touchstart', {
            changedTouches: [{ identifier: 8, clientX: 100, clientY: 220 }]
        });
        expect(GAME_STATE.keys.w).toBe(true);
        expect(GAME_STATE.keys.a).toBe(false);

        // 2. Slide or tap left
        zone.dispatchEvent('touchmove', {
            changedTouches: [{ identifier: 8, clientX: 35, clientY: 250 }]
        });
        expect(GAME_STATE.keys.a).toBe(true);
        expect(GAME_STATE.keys.w).toBe(false);

        // 3. Slide back to forward
        zone.dispatchEvent('touchmove', {
            changedTouches: [{ identifier: 8, clientX: 100, clientY: 220 }]
        });
        expect(GAME_STATE.keys.w).toBe(true);
        expect(GAME_STATE.keys.a).toBe(false);

        // 4. End touch completely
        zone.dispatchEvent('touchend', {
            changedTouches: [{ identifier: 8, clientX: 100, clientY: 220 }]
        });
        globalThis.window.dispatchEvent('touchend', { touches: [] });

        // CRITICAL CHECK: Character must NOT spin; key A and key W must both be false!
        expect(GAME_STATE.keys.a).toBe(false);
        expect(GAME_STATE.keys.w).toBe(false);
        expect(leftBtn.classList.contains('touch-active')).toBe(false);
        expect(upBtn.classList.contains('touch-active')).toBe(false);
    });

    test('reconcileActiveTouches clears all inputs when all fingers leave the screen', () => {
        const zone = mockElements['touch-arrows-zone'];
        const leftBtn = mockElements['btn-arrow-left'];

        zone.dispatchEvent('touchstart', {
            changedTouches: [{ identifier: 9, clientX: 35, clientY: 250 }]
        });
        expect(GAME_STATE.keys.a).toBe(true);

        // Global touchend with 0 touches remaining
        globalThis.window.dispatchEvent('touchend', { touches: [] });

        expect(GAME_STATE.keys.a).toBe(false);
        expect(leftBtn.classList.contains('touch-active')).toBe(false);
    });

    test('sliding outside the d-pad projects radially onto the edge and keeps movement active', () => {
        const zone = mockElements['touch-arrows-zone'];
        const rect = zone.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const active = () => [...'wasd'].filter(key => GAME_STATE.keys[key]).join('');
        const activeClasses = () => [
            mockElements['btn-arrow-up'].classList.contains('touch-active'),
            mockElements['btn-arrow-left'].classList.contains('touch-active'),
            mockElements['btn-arrow-down'].classList.contains('touch-active'),
            mockElements['btn-arrow-right'].classList.contains('touch-active')
        ];
        const edgePoint = (x, y) => {
            const nx = (x - cx) / rect.width;
            const ny = (y - cy) / rect.height;
            const scale = 0.5 / Math.max(Math.abs(nx), Math.abs(ny));
            return { x: cx + (x - cx) * scale, y: cy + (y - cy) * scale };
        };
        const finger = (event, clientX, clientY) => zone.dispatchEvent(event, {
            changedTouches: [{ identifier: 21, clientX, clientY }]
        });

        const cases = [
            { x: cx, y: rect.top - 150, expected: 'w' },
            { x: cx, y: rect.bottom + 150, expected: 's' },
            { x: rect.left - 160, y: cy, expected: 'a' },
            { x: rect.right + 200, y: cy, expected: 'd' },
            { x: cx + rect.width * 2, y: cy - rect.height * 2, expected: 'wd' },
            { x: cx - rect.width * 2, y: cy + rect.height * 2, expected: 'as' },
            { x: cx + rect.width * 1.5, y: cy - rect.height * 0.2, expected: 'd' }
        ];

        finger('touchstart', cx, rect.top + 20);
        for (const { x, y, expected } of cases) {
            const edge = edgePoint(x, y);
            finger('touchmove', edge.x, edge.y);
            const edgeActive = active();
            const edgeClasses = activeClasses();

            finger('touchmove', x, y);
            expect(active()).toBe(expected);
            expect(active()).toBe(edgeActive);
            expect(activeClasses()).toEqual(edgeClasses);
        }

        // Slide back to center deadzone -> neutral
        finger('touchmove', cx, cy);
        expect(active()).toBe('');
        expect(activeClasses()).toEqual([false, false, false, false]);

        // Sweep outside again, then release outside -> clears everything
        finger('touchmove', rect.right + 180, rect.top - 180);
        expect(active()).toBe('wd');
        finger('touchend', rect.right + 180, rect.top - 180);
        expect(active()).toBe('');
        expect(activeClasses()).toEqual([false, false, false, false]);
    });

    test('mouse drag outside the d-pad keeps direction active until mouseup', () => {
        const upBtn = mockElements['btn-arrow-up'];
        const rightBtn = mockElements['btn-arrow-right'];
        const active = () => [...'wasd'].filter(key => GAME_STATE.keys[key]).join('');

        upBtn.dispatchEvent('mousedown', { button: 0, clientX: 100, clientY: 220 });
        expect(active()).toBe('w');

        globalThis.window.dispatchEvent('mousemove', { buttons: 1, clientX: 420, clientY: 250 });
        expect(active()).toBe('d');
        expect(upBtn.classList.contains('touch-active')).toBe(false);
        expect(rightBtn.classList.contains('touch-active')).toBe(true);

        globalThis.window.dispatchEvent('mouseup', { button: 0, clientX: 420, clientY: 250 });
        expect(active()).toBe('');
        expect(rightBtn.classList.contains('touch-active')).toBe(false);
    });
});

describe('Mobile Controls - Turbo / Nitro Toggle', () => {
    let originalDocument;
    let originalWindow;
    let mockElements;

    beforeEach(() => {
        originalDocument = globalThis.document;
        originalWindow = globalThis.window;
        const res = setupMockDOM();
        mockElements = res.mockElements;
    });

    afterEach(() => {
        clearMovementInput();
        globalThis.document = originalDocument;
        globalThis.window = originalWindow;
    });

    test('tapping turbo button toggles nitro/sprint ON and applies turbo-active styling', () => {
        const sprintBtn = mockElements['btn-action-sprint'];
        const turboLabel = mockElements['turbo-label'];

        expect(GAME_STATE.keys.shift).toBe(false);
        expect(isTurboActive()).toBe(false);

        // First tap: toggle ON
        sprintBtn.dispatchEvent('touchstart');
        expect(isTurboActive()).toBe(true);
        expect(GAME_STATE.keys.shift).toBe(true);
        expect(sprintBtn.classList.contains('turbo-active')).toBe(true);
        expect(sprintBtn.getAttribute('aria-pressed')).toBe('true');
        expect(turboLabel.textContent).toBe('Турбо: ВКЛ');

        // Second tap: toggle OFF
        sprintBtn.dispatchEvent('touchstart');
        expect(isTurboActive()).toBe(false);
        expect(GAME_STATE.keys.shift).toBe(false);
        expect(sprintBtn.classList.contains('turbo-active')).toBe(false);
        expect(sprintBtn.getAttribute('aria-pressed')).toBe('false');
        expect(turboLabel.textContent).toBe('Турбо');
    });

    test('driving with turbo toggled ON maintains nitro while gas pedal is pressed', () => {
        const sprintBtn = mockElements['btn-action-sprint'];
        const gasBtn = mockElements['btn-car-gas'];
        const zone = mockElements['touch-arrows-zone'];

        // 1. Toggle Turbo ON with left thumb
        sprintBtn.dispatchEvent('touchstart');
        expect(GAME_STATE.keys.shift).toBe(true);

        // 2. Left thumb presses gas pedal
        gasBtn.dispatchEvent('touchstart');
        expect(GAME_STATE.keys.w).toBe(true);
        expect(GAME_STATE.keys.shift).toBe(true); // Nitro MUST stay active!

        // 3. Right thumb steers right
        zone.dispatchEvent('touchstart', {
            changedTouches: [{ identifier: 15, clientX: 160, clientY: 250 }]
        });
        expect(GAME_STATE.keys.w).toBe(true);
        expect(GAME_STATE.keys.shift).toBe(true);
        expect(GAME_STATE.keys.d).toBe(true);

        // 4. Release steering and gas
        zone.dispatchEvent('touchend', {
            changedTouches: [{ identifier: 15, clientX: 160, clientY: 250 }]
        });
        gasBtn.dispatchEvent('touchend');

        expect(GAME_STATE.keys.w).toBe(false);
        expect(GAME_STATE.keys.d).toBe(false);
        expect(GAME_STATE.keys.shift).toBe(true); // Turbo remains toggled until tapped off

        // 5. Tap turbo again to toggle OFF
        sprintBtn.dispatchEvent('touchstart');
        expect(GAME_STATE.keys.shift).toBe(false);
    });

    test('clearMovementInput resets turbo toggle state', () => {
        setTurboToggle(true);
        expect(GAME_STATE.keys.shift).toBe(true);
        expect(isTurboActive()).toBe(true);

        clearMovementInput();
        expect(GAME_STATE.keys.shift).toBe(false);
        expect(isTurboActive()).toBe(false);
    });
});

describe('Mobile Controls - Car Pedals & Multi-Touch', () => {
    let originalDocument;
    let originalWindow;
    let mockElements;

    beforeEach(() => {
        originalDocument = globalThis.document;
        originalWindow = globalThis.window;
        const res = setupMockDOM();
        mockElements = res.mockElements;
    });

    afterEach(() => {
        clearMovementInput();
        globalThis.document = originalDocument;
        globalThis.window = originalWindow;
    });

    test('holding gas pedal while pressing left then right maintains gas engagement continuously', () => {
        const gasBtn = mockElements['btn-car-gas'];
        const leftBtn = mockElements['btn-arrow-left'];
        const rightBtn = mockElements['btn-arrow-right'];
        const zone = mockElements['touch-arrows-zone'];

        // 1. Hold gas pedal down with left thumb
        gasBtn.dispatchEvent('touchstart');
        expect(GAME_STATE.keys.w).toBe(true);
        expect(gasBtn.classList.contains('touch-active')).toBe(true);

        // 2. Press left arrow with right thumb
        zone.dispatchEvent('touchstart', {
            changedTouches: [{ identifier: 10, clientX: 35, clientY: 250 }]
        });
        expect(GAME_STATE.keys.w).toBe(true);
        expect(GAME_STATE.keys.a).toBe(true);
        expect(GAME_STATE.keys.d).toBe(false);

        // 3. Move to right arrow
        zone.dispatchEvent('touchmove', {
            changedTouches: [{ identifier: 10, clientX: 160, clientY: 250 }]
        });
        expect(GAME_STATE.keys.w).toBe(true);
        expect(GAME_STATE.keys.a).toBe(false);
        expect(GAME_STATE.keys.d).toBe(true);

        // 4. Release steering arrow
        zone.dispatchEvent('touchend', {
            changedTouches: [{ identifier: 10, clientX: 160, clientY: 250 }]
        });
        expect(GAME_STATE.keys.w).toBe(true);
        expect(GAME_STATE.keys.d).toBe(false);

        // 5. Release gas pedal
        gasBtn.dispatchEvent('touchend');
        expect(GAME_STATE.keys.w).toBe(false);
    });

    test('holding gas while sliding steering finger far outside the d-pad keeps gas and steering active', () => {
        const gasBtn = mockElements['btn-car-gas'];
        const zone = mockElements['touch-arrows-zone'];
        const rect = zone.getBoundingClientRect();

        gasBtn.dispatchEvent('touchstart');
        zone.dispatchEvent('touchstart', {
            changedTouches: [{ identifier: 11, clientX: 35, clientY: 250 }]
        });
        expect(GAME_STATE.keys.w).toBe(true);
        expect(GAME_STATE.keys.a).toBe(true);
        expect(GAME_STATE.keys.d).toBe(false);

        zone.dispatchEvent('touchmove', {
            changedTouches: [{ identifier: 11, clientX: rect.left - 180, clientY: 250 }]
        });
        expect(GAME_STATE.keys.w).toBe(true);
        expect(GAME_STATE.keys.a).toBe(true);
        expect(GAME_STATE.keys.d).toBe(false);

        zone.dispatchEvent('touchmove', {
            changedTouches: [{ identifier: 11, clientX: rect.right + 180, clientY: 250 }]
        });
        expect(GAME_STATE.keys.w).toBe(true);
        expect(GAME_STATE.keys.a).toBe(false);
        expect(GAME_STATE.keys.d).toBe(true);

        zone.dispatchEvent('touchend', {
            changedTouches: [{ identifier: 11, clientX: rect.right + 180, clientY: 250 }]
        });
        expect(GAME_STATE.keys.w).toBe(true);
        expect(GAME_STATE.keys.a).toBe(false);
        expect(GAME_STATE.keys.d).toBe(false);

        gasBtn.dispatchEvent('touchend');
        expect(GAME_STATE.keys.w).toBe(false);
    });
});

describe('HTML Structure & Layout Separation Verification', () => {
    test('Jump button and D-pad are separated and cleanly laid out in static/index.html', () => {
        const html = readFileSync(resolve(import.meta.dir, '../index.html'), 'utf-8');

        // Virtual joystick zone should be completely removed
        expect(html.includes('id="touch-joystick-zone"')).toBe(false);
        expect(html.includes('id="joystick-knob"')).toBe(false);

        // Arrow buttons container present
        expect(html.includes('id="touch-arrows-zone"')).toBe(true);
        expect(html.includes('id="btn-arrow-up"')).toBe(true);
        expect(html.includes('id="btn-arrow-down"')).toBe(true);
        expect(html.includes('id="btn-arrow-left"')).toBe(true);
        expect(html.includes('id="btn-arrow-right"')).toBe(true);

        // Jump button is placed in the upper action row with sprint, NOT in the bottom row
        const sprintIndex = html.indexOf('id="btn-action-sprint"');
        const jumpIndex = html.indexOf('id="btn-action-jump"');
        const interactIndex = html.indexOf('id="btn-action-interact"');

        expect(jumpIndex).toBeGreaterThan(0);
        expect(sprintIndex).toBeGreaterThan(0);
        expect(interactIndex).toBeGreaterThan(jumpIndex); // Jump precedes Interact in DOM hierarchy (upper row)

        // Turbo toggle attributes
        expect(html.includes('aria-pressed="false"')).toBe(true);
        expect(html.includes('id="turbo-icon"')).toBe(true);
        expect(html.includes('id="turbo-label"')).toBe(true);

        // Pedals container and order
        expect(html.includes('id="mobile-car-pedals"')).toBe(true);
        const brakeIndex = html.indexOf('id="btn-car-brake"');
        const gasIndex = html.indexOf('id="btn-car-gas"');
        expect(brakeIndex).toBeGreaterThan(0);
        expect(gasIndex).toBeGreaterThan(brakeIndex);
    });
});

function createMockPart() {
    return { rotation: { x: 0, y: 0, z: 0 } };
}

function setupPlayerFixture(position = { x: 0, y: 0, z: 22 }, velocity = { x: 0, y: 0, z: 0 }) {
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
    const origWalkCycle = Player.walkCycle;
    const origEmoteTimer = Player.emoteTimer;
    const origRotationY = Player.rotationY;
    const origInVehicle = GAME_STATE.inVehicle;
    const origCameraYaw = GAME_STATE.cameraYaw;
    const origLastMouseMoveTime = GAME_STATE.lastMouseMoveTime;
    const origIsDraggingCamera = GAME_STATE.isDraggingCamera;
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
    Player.walkCycle = 0;
    Player.emoteTimer = 0;
    Player.rotationY = Math.PI;
    GAME_STATE.inVehicle = null;
    GAME_STATE.cameraYaw = 0;
    GAME_STATE.lastMouseMoveTime = 0;
    GAME_STATE.isDraggingCamera = false;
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
        Player.walkCycle = origWalkCycle;
        Player.emoteTimer = origEmoteTimer;
        Player.rotationY = origRotationY;
        GAME_STATE.inVehicle = origInVehicle;
        GAME_STATE.cameraYaw = origCameraYaw;
        GAME_STATE.lastMouseMoveTime = origLastMouseMoveTime;
        GAME_STATE.isDraggingCamera = origIsDraggingCamera;
        GAME_STATE.activePoliceEncounter = origEncounter;
        globalThis.THREE = origTHREE;
    };
}

function angleDiff(a, b) {
    return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

describe('Mobile Controls - Touchscreen Turn Sensitivity & Smoothing', () => {
    let originalDocument;
    let originalWindow;
    let mockElements;

    beforeEach(() => {
        originalDocument = globalThis.document;
        originalWindow = globalThis.window;
        const res = setupMockDOM();
        mockElements = res.mockElements;
        resetDpadTurnSmoothing();
    });

    afterEach(() => {
        clearMovementInput();
        globalThis.document = originalDocument;
        globalThis.window = originalWindow;
    });

    test('ramp curves increase monotonically from gentle minimum to cap and handle invalid input', () => {
        expect(computeTouchDriveSteer(0)).toBe(TOUCH_DRIVE_STEER_MIN);
        expect(computeTouchDriveSteer(-1)).toBe(TOUCH_DRIVE_STEER_MIN);
        expect(computeTouchDriveSteer(NaN)).toBe(TOUCH_DRIVE_STEER_MIN);
        expect(computeTouchDriveSteer(TOUCH_DRIVE_STEER_RAMP_SEC * 0.5)).toBeGreaterThan(TOUCH_DRIVE_STEER_MIN);
        expect(computeTouchDriveSteer(TOUCH_DRIVE_STEER_RAMP_SEC * 0.5)).toBeLessThan(TOUCH_DRIVE_STEER_MAX);
        expect(computeTouchDriveSteer(TOUCH_DRIVE_STEER_RAMP_SEC)).toBeCloseTo(TOUCH_DRIVE_STEER_MAX, 6);
        expect(computeTouchDriveSteer(5)).toBe(TOUCH_DRIVE_STEER_MAX);

        expect(computeTouchWalkTurnRate(0)).toBe(TOUCH_WALK_TURN_MIN_RATE);
        expect(computeTouchWalkTurnRate(-0.5)).toBe(TOUCH_WALK_TURN_MIN_RATE);
        expect(computeTouchWalkTurnRate(TOUCH_WALK_TURN_RAMP_SEC * 0.5)).toBeGreaterThan(TOUCH_WALK_TURN_MIN_RATE);
        expect(computeTouchWalkTurnRate(TOUCH_WALK_TURN_RAMP_SEC)).toBeCloseTo(TOUCH_WALK_TURN_MAX_RATE, 6);
        expect(computeTouchWalkTurnRate(10)).toBe(TOUCH_WALK_TURN_MAX_RATE);

        expect(computeTouchWalkStrafeScale(0)).toBe(TOUCH_WALK_STRAFE_MIN);
        expect(computeTouchWalkStrafeScale(TOUCH_WALK_TURN_RAMP_SEC * 0.5)).toBeGreaterThan(TOUCH_WALK_STRAFE_MIN);
        expect(computeTouchWalkStrafeScale(TOUCH_WALK_TURN_RAMP_SEC)).toBeCloseTo(TOUCH_WALK_STRAFE_MAX, 6);
        expect(computeTouchWalkStrafeScale(10)).toBe(TOUCH_WALK_STRAFE_MAX);
    });

    test('sampling resets on release, reversal, clearMovementInput, and yields to keyboard input', () => {
        const dt = 0.1;
        inputSources.dpad.a = true;
        syncGameStateKeys();

        const first = sampleDpadDriveSteer(dt);
        expect(first).toBeCloseTo(TOUCH_DRIVE_STEER_MIN, 6);
        const second = sampleDpadDriveSteer(dt);
        expect(second).toBeGreaterThan(first);
        sampleDpadDriveSteer(0.5);
        expect(sampleDpadDriveSteer(dt)).toBeGreaterThan(second);

        // Direction reversal resets gently to minimum magnitude on opposite sign
        inputSources.dpad.a = false;
        inputSources.dpad.d = true;
        syncGameStateKeys();
        expect(sampleDpadDriveSteer(dt)).toBeCloseTo(-TOUCH_DRIVE_STEER_MIN, 6);

        // Physical keyboard overrides D-pad smoothing
        inputSources.keyboard.d = true;
        syncGameStateKeys();
        expect(sampleDpadDriveSteer(dt)).toBe(0);
        expect(sampleDpadWalkTurn(dt)).toEqual({ dir: 0, turnRate: 0, strafeScale: 0 });
        inputSources.keyboard.d = false;
        syncGameStateKeys();

        // After keyboard release, D-pad restarts from gentle minimum
        expect(sampleDpadDriveSteer(dt)).toBeCloseTo(-TOUCH_DRIVE_STEER_MIN, 6);

        // Walk ramp also resets on clearMovementInput
        const w1 = sampleDpadWalkTurn(0.2);
        expect(w1.dir).toBe(-1);
        expect(w1.turnRate).toBeCloseTo(TOUCH_WALK_TURN_MIN_RATE, 6);
        const w2 = sampleDpadWalkTurn(0.2);
        expect(w2.turnRate).toBeGreaterThan(w1.turnRate);

        clearMovementInput();
        expect(sampleDpadDriveSteer(dt)).toBe(0);
        expect(sampleDpadWalkTurn(dt)).toEqual({ dir: 0, turnRate: 0, strafeScale: 0 });
    });

    test('driving with D-pad turns much more gently on short holds while still turning fully when held', () => {
        const dt = 0.02;
        const makeCar = () => ({
            x: 0, y: 0, z: 0, vx: 0, vz: 15, yaw: 0, yawRate: 0, speed: 15,
            tractionLoss: 0, isDrifting: false, isBraking: false, isAwake: true,
            mass: 1500, width: 1.9, length: 4.4
        });

        const dpadCar = makeCar();
        const kbdCar = makeCar();
        inputSources.dpad.a = true;
        syncGameStateKeys();

        // Short 0.25s hold (~13 steps of 0.02s)
        const shortSteps = 13;
        for (let i = 0; i < shortSteps; i++) {
            const steer = sampleDpadDriveSteer(dt);
            stepSingleVehicleDynamics(dpadCar, { throttle: 0, steer, handbrake: false, boost: false }, dt);
            stepSingleVehicleDynamics(kbdCar, { throttle: 0, steer: 1, handbrake: false, boost: false }, dt);
        }
        expect(dpadCar.yaw).toBeGreaterThan(0);
        expect(dpadCar.yaw).toBeLessThan(kbdCar.yaw * 0.5);

        // Continue holding up to 1.2s total: D-pad reaches a full sharp turn
        for (let i = shortSteps; i < 60; i++) {
            const steer = sampleDpadDriveSteer(dt);
            stepSingleVehicleDynamics(dpadCar, { throttle: 0, steer, handbrake: false, boost: false }, dt);
        }
        expect(dpadCar.yaw).toBeGreaterThan(1.0);

        // Reversing direction immediately restarts at TOUCH_DRIVE_STEER_MIN magnitude
        inputSources.dpad.a = false;
        inputSources.dpad.d = true;
        syncGameStateKeys();
        expect(sampleDpadDriveSteer(dt)).toBeCloseTo(-TOUCH_DRIVE_STEER_MIN, 6);
    });

    test('updateWorldVehicles applies gentle D-pad steer while leaving keyboard steer at full 1.0', () => {
        const origVehicles = World.vehicles;
        const origInVehicle = GAME_STATE.inVehicle;
        const makeVehicle = () => ({
            id: 'car-test',
            x: 0, y: 0, z: 0, vx: 0, vz: 15, yaw: 0, yawRate: 0, speed: 15,
            tractionLoss: 0, isDrifting: false, isBraking: false, isAwake: true,
            mass: 1500, width: 1.9, length: 4.4,
            group: { position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, rotation: { y: 0 } },
            wheels: []
        });

        try {
            const dpadCar = makeVehicle();
            World.vehicles = [dpadCar];
            GAME_STATE.inVehicle = dpadCar;
            const zone = mockElements['touch-arrows-zone'];
            zone.dispatchEvent('touchstart', {
                changedTouches: [{ identifier: 30, clientX: 35, clientY: 250 }]
            });
            for (let i = 0; i < 12; i++) {
                updateWorldVehicles(0.02, {});
            }

            clearMovementInput();
            const kbdCar = makeVehicle();
            World.vehicles = [kbdCar];
            GAME_STATE.inVehicle = kbdCar;
            inputSources.keyboard.a = true;
            syncGameStateKeys();
            for (let i = 0; i < 12; i++) {
                updateWorldVehicles(0.02, {});
            }

            expect(dpadCar.yaw).toBeGreaterThan(0);
            expect(dpadCar.yaw).toBeLessThan(kbdCar.yaw * 0.5);
        } finally {
            World.vehicles = origVehicles;
            GAME_STATE.inVehicle = origInVehicle;
            clearMovementInput();
        }
    });

    test('walking with pure D-pad left pivots smoothly in place with camera locked and zero sideways burst', () => {
        const teardown = setupPlayerFixture();
        try {
            const zone = mockElements['touch-arrows-zone'];
            zone.dispatchEvent('touchstart', {
                changedTouches: [{ identifier: 31, clientX: 35, clientY: 250 }]
            });

            // 0.25s hold (25 frames @ 0.01s)
            for (let i = 0; i < 25; i++) {
                Player.update(0.01, null);
            }

            expect(GAME_STATE.cameraYaw).toBeGreaterThan(0.10);
            expect(GAME_STATE.cameraYaw).toBeLessThan(0.25);
            expect(Math.abs(angleDiff(Player.rotationY, GAME_STATE.cameraYaw + Math.PI))).toBeLessThan(0.01);
            expect(Math.hypot(Player.velocity.x, Player.velocity.z)).toBeLessThan(0.05);
        } finally {
            teardown();
        }
    });

    test('walking with D-pad up+left turns forward smoothly without snapping 45 degrees', () => {
        const teardown = setupPlayerFixture();
        try {
            const zone = mockElements['touch-arrows-zone'];
            // Diagonal up-left touch
            zone.dispatchEvent('touchstart', {
                changedTouches: [{ identifier: 32, clientX: 70, clientY: 235 }]
            });
            expect(GAME_STATE.keys.w).toBe(true);
            expect(GAME_STATE.keys.a).toBe(true);

            for (let i = 0; i < 30; i++) {
                Player.update(0.01, null);
            }

            expect(GAME_STATE.cameraYaw).toBeGreaterThan(0.12);
            expect(GAME_STATE.cameraYaw).toBeLessThan(0.35);
            expect(Math.abs(angleDiff(Player.rotationY, GAME_STATE.cameraYaw + Math.PI))).toBeLessThan(0.01);
            expect(Player.position.z).toBeLessThan(22);
            expect(Player.position.x).toBeLessThan(0);
        } finally {
            teardown();
        }
    });

    test('walking with D-pad left during manual camera drag keeps cameraYaw fixed and attenuates strafe speed', () => {
        const teardown = setupPlayerFixture();
        try {
            GAME_STATE.lastMouseMoveTime = performance.now();
            const startYaw = GAME_STATE.cameraYaw;
            const zone = mockElements['touch-arrows-zone'];
            zone.dispatchEvent('touchstart', {
                changedTouches: [{ identifier: 33, clientX: 35, clientY: 250 }]
            });

            Player.update(0.016, null);
            const firstSpeed = Math.hypot(Player.velocity.x, Player.velocity.z);
            expect(GAME_STATE.cameraYaw).toBe(startYaw);
            expect(firstSpeed).toBeCloseTo(WALK_SPEED * TOUCH_WALK_STRAFE_MIN, 2);
            expect(Player.velocity.x).toBeLessThan(0);

            for (let i = 0; i < 30; i++) {
                Player.update(0.016, null);
            }
            const rampedSpeed = Math.hypot(Player.velocity.x, Player.velocity.z);
            expect(GAME_STATE.cameraYaw).toBe(startYaw);
            expect(rampedSpeed).toBeGreaterThan(firstSpeed);
            expect(rampedSpeed).toBeLessThanOrEqual(WALK_SPEED * TOUCH_WALK_STRAFE_MAX + 0.01);
        } finally {
            teardown();
        }
    });

    test('walking with physical keyboard A keeps instant full-speed strafe and does not rotate cameraYaw', () => {
        const teardown = setupPlayerFixture();
        try {
            const startYaw = GAME_STATE.cameraYaw;
            inputSources.keyboard.a = true;
            syncGameStateKeys();

            Player.update(0.016, null);
            expect(GAME_STATE.cameraYaw).toBe(startYaw);
            expect(Math.hypot(Player.velocity.x, Player.velocity.z)).toBeCloseTo(WALK_SPEED, 3);
            expect(Player.velocity.x).toBeLessThan(0);
        } finally {
            teardown();
        }
    });
});
