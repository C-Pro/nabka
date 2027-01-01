import { GAME_STATE, isGameplayInputSuspended } from './state.js';
import { SoundManager } from './audio.js';
import { World } from './world.js';
import { Player, Dunya, toggleVehicleDrive } from './entities.js';
import { MultiplayerClient, showChatBox, hideChatBox } from './network.js';
import { showToast, closeNpcDialogue, dismissInteractionPrompt, triggerAutoServiceAction } from './ui.js';

export function triggerCurrentInteraction() {
    if (isGameplayInputSuspended()) return;
    dismissInteractionPrompt();
    if (GAME_STATE.inVehicle) {
        toggleVehicleDrive(GAME_STATE.inVehicle, (force) => MultiplayerClient.sendMoveSnapshot(force));
    } else if (GAME_STATE.nearestInteractable) {
        GAME_STATE.nearestInteractable.onInteract();
    } else {
        Player.emote(MultiplayerClient);
    }
}

export const inputSources = {
    keyboard: { w: false, a: false, s: false, d: false, shift: false, space: false, handbrake: false },
    dpad: { w: false, a: false, s: false, d: false },
    pedals: { gas: false, brake: false },
    touchButtons: { shift: false, space: false }
};

export const TOUCH_DRIVE_STEER_MIN = 0.18;
export const TOUCH_DRIVE_STEER_MAX = 0.95;
export const TOUCH_DRIVE_STEER_RAMP_SEC = 0.90;

export const TOUCH_WALK_TURN_MIN_RATE = 0.55; // rad/s (~32 deg/s)
export const TOUCH_WALK_TURN_MAX_RATE = 1.75; // rad/s (~100 deg/s)
export const TOUCH_WALK_TURN_RAMP_SEC = 0.75;
export const TOUCH_WALK_STRAFE_MIN = 0.30;
export const TOUCH_WALK_STRAFE_MAX = 0.85;

function easeQuadRamp(holdSeconds, minVal, maxVal, rampSec) {
    const h = (Number.isFinite(holdSeconds) && holdSeconds > 0) ? holdSeconds : 0;
    if (h >= rampSec) return maxVal;
    const u = h / rampSec;
    return minVal + (maxVal - minVal) * (u * u);
}

export function computeTouchDriveSteer(holdSeconds) {
    return easeQuadRamp(holdSeconds, TOUCH_DRIVE_STEER_MIN, TOUCH_DRIVE_STEER_MAX, TOUCH_DRIVE_STEER_RAMP_SEC);
}

export function computeTouchWalkTurnRate(holdSeconds) {
    return easeQuadRamp(holdSeconds, TOUCH_WALK_TURN_MIN_RATE, TOUCH_WALK_TURN_MAX_RATE, TOUCH_WALK_TURN_RAMP_SEC);
}

export function computeTouchWalkStrafeScale(holdSeconds) {
    return easeQuadRamp(holdSeconds, TOUCH_WALK_STRAFE_MIN, TOUCH_WALK_STRAFE_MAX, TOUCH_WALK_TURN_RAMP_SEC);
}

export function getDpadHorizontalDir() {
    if (inputSources.keyboard.a || inputSources.keyboard.d) return 0;
    if (Math.abs(GAME_STATE.joystickVector?.x || 0) > 0.05) return 0;
    const left = Boolean(inputSources.dpad.a);
    const right = Boolean(inputSources.dpad.d);
    if (left === right) return 0;
    return left ? 1 : -1;
}

const dpadTurnRamp = {
    walkDir: 0,
    walkHoldSec: 0,
    driveDir: 0,
    driveHoldSec: 0
};

export function resetDpadTurnSmoothing(mode = 'all') {
    if (mode === 'all' || mode === 'walk') {
        dpadTurnRamp.walkDir = 0;
        dpadTurnRamp.walkHoldSec = 0;
    }
    if (mode === 'all' || mode === 'drive') {
        dpadTurnRamp.driveDir = 0;
        dpadTurnRamp.driveHoldSec = 0;
    }
}

export function sampleDpadDriveSteer(dt) {
    const dir = getDpadHorizontalDir();
    if (dir === 0) {
        resetDpadTurnSmoothing('drive');
        return 0;
    }
    if (dir !== dpadTurnRamp.driveDir) {
        dpadTurnRamp.driveDir = dir;
        dpadTurnRamp.driveHoldSec = 0;
    }
    const steer = dir * computeTouchDriveSteer(dpadTurnRamp.driveHoldSec);
    if (Number.isFinite(dt) && dt > 0) {
        dpadTurnRamp.driveHoldSec += dt;
    }
    return steer;
}

export function sampleDpadWalkTurn(dt) {
    const dir = getDpadHorizontalDir();
    if (dir === 0) {
        resetDpadTurnSmoothing('walk');
        return { dir: 0, turnRate: 0, strafeScale: 0 };
    }
    if (dir !== dpadTurnRamp.walkDir) {
        dpadTurnRamp.walkDir = dir;
        dpadTurnRamp.walkHoldSec = 0;
    }
    const holdSec = dpadTurnRamp.walkHoldSec;
    const result = {
        dir,
        turnRate: computeTouchWalkTurnRate(holdSec),
        strafeScale: computeTouchWalkStrafeScale(holdSec)
    };
    if (Number.isFinite(dt) && dt > 0) {
        dpadTurnRamp.walkHoldSec += dt;
    }
    return result;
}

let isTurboToggled = false;

export function setTurboToggle(active) {
    isTurboToggled = Boolean(active);
    inputSources.touchButtons.shift = isTurboToggled;
    syncGameStateKeys();
    if (typeof document !== 'undefined') {
        const btn = document.getElementById('btn-action-sprint');
        if (btn) {
            btn.classList.toggle('turbo-active', isTurboToggled);
            btn.setAttribute('aria-pressed', isTurboToggled ? 'true' : 'false');
            const label = document.getElementById('turbo-label');
            if (label) {
                label.textContent = isTurboToggled ? 'Турбо: ВКЛ' : 'Турбо';
            }
        }
    }
}

export function isTurboActive() {
    return isTurboToggled;
}

export function syncGameStateKeys() {
    GAME_STATE.keys.w = Boolean(inputSources.keyboard.w || inputSources.dpad.w || inputSources.pedals.gas);
    GAME_STATE.keys.s = Boolean(inputSources.keyboard.s || inputSources.dpad.s || inputSources.pedals.brake);
    GAME_STATE.keys.a = Boolean(inputSources.keyboard.a || inputSources.dpad.a);
    GAME_STATE.keys.d = Boolean(inputSources.keyboard.d || inputSources.dpad.d);
    GAME_STATE.keys.shift = Boolean(inputSources.keyboard.shift || inputSources.touchButtons.shift);
    GAME_STATE.keys.space = Boolean(inputSources.keyboard.space || inputSources.touchButtons.space);
    GAME_STATE.keys.handbrake = Boolean(inputSources.keyboard.handbrake);
}

let dpadResetFn = null;
let cameraTouchId = null;

let activeBrakeKeys = new Set();
const ALT_HANDBRAKE_CODES = ['ControlRight', 'ControlLeft', 'Numpad0', 'KeyB'];
const PREVENTED_GAMEPLAY_CODES = [
    'KeyW', 'KeyA', 'KeyS', 'KeyD',
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
    'Space', 'ControlRight', 'Numpad0', 'KeyB'
];

export function clearJumpAndBrakeInput() {
    activeBrakeKeys.clear();
    inputSources.keyboard.space = false;
    inputSources.keyboard.handbrake = false;
    inputSources.touchButtons.space = false;
    syncGameStateKeys();
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
        document.getElementById('btn-action-jump')?.classList?.remove('touch-active');
    }
}

export function clearMovementInput() {
    activeBrakeKeys.clear();
    inputSources.keyboard.w = false;
    inputSources.keyboard.a = false;
    inputSources.keyboard.s = false;
    inputSources.keyboard.d = false;
    inputSources.keyboard.shift = false;
    inputSources.keyboard.space = false;
    inputSources.keyboard.handbrake = false;
    inputSources.dpad.w = false;
    inputSources.dpad.a = false;
    inputSources.dpad.s = false;
    inputSources.dpad.d = false;
    resetDpadTurnSmoothing();
    inputSources.pedals.gas = false;
    inputSources.pedals.brake = false;
    inputSources.touchButtons.shift = false;
    inputSources.touchButtons.space = false;
    setTurboToggle(false);
    GAME_STATE.keys.w = false;
    GAME_STATE.keys.a = false;
    GAME_STATE.keys.s = false;
    GAME_STATE.keys.d = false;
    GAME_STATE.keys.shift = false;
    GAME_STATE.keys.space = false;
    GAME_STATE.keys.handbrake = false;
    GAME_STATE.joystickVector.x = 0;
    GAME_STATE.joystickVector.y = 0;
    GAME_STATE.joystickSprint = false;
    GAME_STATE.isDraggingCamera = false;
    cameraTouchId = null;
    if (typeof dpadResetFn === 'function') {
        dpadResetFn();
    }
    if (typeof document !== 'undefined') {
        if (typeof document.querySelectorAll === 'function') {
            const activeTouchEls = document.querySelectorAll('.dpad-btn.touch-active, .car-pedal.touch-active, .touch-active');
            activeTouchEls.forEach(el => el.classList?.remove('touch-active'));
        }
        const touchControlIds = [
            'btn-arrow-up',
            'btn-arrow-down',
            'btn-arrow-left',
            'btn-arrow-right',
            'btn-car-gas',
            'btn-car-brake',
            'btn-action-jump',
            'btn-action-sprint'
        ];
        if (typeof document.getElementById === 'function') {
            touchControlIds.forEach(id => {
                document.getElementById(id)?.classList?.remove('touch-active');
            });
        }
        if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
            document.exitPointerLock();
        }
    }
}

export function bindInputControls(worldMap = {}) {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const canvas = document.getElementById('three-canvas');

    const unlockAudio = () => {
        SoundManager.ensureInit();
        if (SoundManager.ctx && SoundManager.ctx.state === 'running') {
            window.removeEventListener('mousedown', unlockAudio);
            window.removeEventListener('keydown', unlockAudio);
            window.removeEventListener('touchstart', unlockAudio);
            window.removeEventListener('touchend', unlockAudio);
            window.removeEventListener('pointerup', unlockAudio);
            window.removeEventListener('click', unlockAudio);
        }
    };
    window.addEventListener('mousedown', unlockAudio);
    window.addEventListener('keydown', unlockAudio);
    window.addEventListener('touchstart', unlockAudio, { passive: true });
    window.addEventListener('touchend', unlockAudio, { passive: true });
    window.addEventListener('pointerup', unlockAudio, { passive: true });
    window.addEventListener('click', unlockAudio, { passive: true });

    const questBody = document.getElementById('quest-details-body');
    const questIcon = document.getElementById('quest-toggle-icon');
    const syncQuestCollapse = () => {
        if (!questBody || !questIcon) return;
        if (GAME_STATE.questCollapsed && window.innerWidth < 640) {
            questBody.classList.add('hidden');
            questIcon.className = 'fa-solid fa-chevron-down';
        } else {
            questBody.classList.remove('hidden');
            questIcon.className = 'fa-solid fa-chevron-up';
        }
    };
    syncQuestCollapse();
    const btnToggleQuest = document.getElementById('btn-toggle-quest');
    if (btnToggleQuest) {
        btnToggleQuest.addEventListener('click', (e) => {
            e.stopPropagation();
            GAME_STATE.questCollapsed = !GAME_STATE.questCollapsed;
            syncQuestCollapse();
        });
    }

    const handleCycleCamera = () => {
        World.cycleCameraMode();
        if (Player.group) Player.group.visible = true;
    };

    const handleToggleHeadlights = () => {
        World.toggleCarHeadlights();
        MultiplayerClient.sendMoveSnapshot(true);
    };

    window.addEventListener('focusin', (e) => {
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
            clearMovementInput();
        }
    });

    const handleLoseFocus = () => {
        clearMovementInput();
        GAME_STATE.isDraggingCamera = false;
        if (typeof document !== 'undefined' && document.pointerLockElement && typeof document.exitPointerLock === 'function') {
            document.exitPointerLock();
        }
    };
    window.addEventListener('blur', handleLoseFocus);
    if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                handleLoseFocus();
            }
        });
    }

    window.addEventListener('keydown', (e) => {
        const helpModal = document.getElementById('help-modal');
        if (isGameplayInputSuspended()) {
            clearMovementInput();
            if (e.code === 'Escape') {
                if (helpModal && !helpModal.classList.contains('hidden')) {
                    helpModal.classList.add('hidden');
                    return;
                }
                const chatInput = document.getElementById('mp-chat-input');
                if (chatInput && document.activeElement === chatInput) {
                    e.preventDefault();
                    hideChatBox();
                    return;
                }
                if (document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA')) {
                    document.activeElement.blur();
                }
                if (GAME_STATE.activeNpcChat || GAME_STATE.activePoliceEncounter || (GAME_STATE.policeFineSequence && GAME_STATE.policeFineSequence.active)) {
                    e.preventDefault?.();
                    closeNpcDialogue();
                }
                return;
            }
            if (GAME_STATE.activeNpcChat || GAME_STATE.activePoliceEncounter) {
                const activeEl = document.activeElement;
                const isTextFocused = Boolean(
                    activeEl && (
                        activeEl.tagName === 'INPUT' ||
                        activeEl.tagName === 'TEXTAREA' ||
                        activeEl.isContentEditable
                    )
                );
                if (e.repeat || isTextFocused) return;
                const getOptionButtons = () => {
                    if (typeof document.querySelectorAll === 'function') {
                        return document.querySelectorAll('#npc-options-container button');
                    }
                    const container = document.getElementById?.('npc-options-container');
                    return (container && Array.isArray(container.children)) ? container.children : [];
                };
                if (e.code === 'Digit1' || e.code === 'Numpad1') {
                    const btns = getOptionButtons();
                    if (btns[0]) btns[0].click();
                } else if (e.code === 'Digit2' || e.code === 'Numpad2') {
                    const btns = getOptionButtons();
                    if (btns[1]) btns[1].click();
                } else if (e.code === 'Digit3' || e.code === 'Numpad3') {
                    const btns = getOptionButtons();
                    if (btns[2]) btns[2].click();
                } else if (e.code === 'Digit4' || e.code === 'Numpad4') {
                    const btns = getOptionButtons();
                    if (btns[3]) btns[3].click();
                }
            }
            return;
        }
        if (!GAME_STATE.isConnected) return;

        if (e.code === 'Enter' || e.code === 'KeyC') {
            e.preventDefault();
            clearMovementInput();
            showChatBox(true);
            return;
        }

        const code = e.code;
        if (PREVENTED_GAMEPLAY_CODES.includes(code)) {
            e.preventDefault();
        }
        if (code === 'KeyW' || code === 'ArrowUp') inputSources.keyboard.w = true;
        if (code === 'KeyS' || code === 'ArrowDown') inputSources.keyboard.s = true;
        if (code === 'KeyA' || code === 'ArrowLeft') inputSources.keyboard.a = true;
        if (code === 'KeyD' || code === 'ArrowRight') inputSources.keyboard.d = true;
        if (code === 'ShiftLeft' || code === 'ShiftRight') inputSources.keyboard.shift = true;
        if (code === 'Space') {
            if (!e.repeat) {
                inputSources.keyboard.space = true;
                syncGameStateKeys();
                Player.jump(MultiplayerClient);
            }
        } else if (ALT_HANDBRAKE_CODES.includes(code)) {
            if (!e.repeat) {
                activeBrakeKeys.add(code);
                inputSources.keyboard.handbrake = true;
                syncGameStateKeys();
            }
        } else {
            syncGameStateKeys();
        }
        if (code === 'KeyE') {
            if (e.repeat) return;
            triggerCurrentInteraction();
        }
        if (code === 'KeyF') Player.emote(MultiplayerClient);
        if (code === 'KeyV') handleCycleCamera();
        if (code === 'KeyH') handleToggleHeadlights();
        if (code === 'KeyR' && !e.repeat && !(e.ctrlKey || e.metaKey || e.altKey)) triggerAutoServiceAction(false);
        if (code === 'KeyT' && !e.repeat && !(e.ctrlKey || e.metaKey || e.altKey)) triggerAutoServiceAction(true);
    });

    window.addEventListener('keyup', (e) => {
        if (isGameplayInputSuspended()) {
            clearMovementInput();
            return;
        }
        const code = e.code;
        if (PREVENTED_GAMEPLAY_CODES.includes(code)) {
            e.preventDefault();
        }
        if (code === 'KeyW' || code === 'ArrowUp') inputSources.keyboard.w = false;
        if (code === 'KeyS' || code === 'ArrowDown') inputSources.keyboard.s = false;
        if (code === 'KeyA' || code === 'ArrowLeft') inputSources.keyboard.a = false;
        if (code === 'KeyD' || code === 'ArrowRight') inputSources.keyboard.d = false;
        if (code === 'ShiftLeft' || code === 'ShiftRight') inputSources.keyboard.shift = false;
        if (code === 'Space') {
            inputSources.keyboard.space = false;
            syncGameStateKeys();
        } else if (ALT_HANDBRAKE_CODES.includes(code)) {
            activeBrakeKeys.delete(code);
            inputSources.keyboard.handbrake = activeBrakeKeys.size > 0;
            syncGameStateKeys();
        } else {
            syncGameStateKeys();
        }
    });

    if (canvas) {
        const requestLock = () => {
            if (canvas.requestPointerLock) {
                canvas.requestPointerLock();
            }
        };

        const btnLock = document.getElementById('btn-pointer-lock');
        if (btnLock) btnLock.addEventListener('click', requestLock);

        canvas.addEventListener('mousedown', (e) => {
            if (isGameplayInputSuspended()) {
                GAME_STATE.isDraggingCamera = false;
                return;
            }
            if (e.button === 0) {
                GAME_STATE.isDraggingCamera = true;
            }
        });
        window.addEventListener('mouseup', () => {
            GAME_STATE.isDraggingCamera = false;
        });

        document.addEventListener('pointerlockchange', () => {
            GAME_STATE.pointerLocked = (document.pointerLockElement === canvas);
            const btnText = document.getElementById('pointer-lock-text');
            if (btnText) {
                btnText.textContent = GAME_STATE.pointerLocked ? 'Мышь захвачена (ESC — выход)' : 'Захват мыши (GTA Камера)';
            }
        });

        window.addEventListener('mousemove', (e) => {
            if (isGameplayInputSuspended()) {
                GAME_STATE.isDraggingCamera = false;
                return;
            }
            if (GAME_STATE.pointerLocked || GAME_STATE.isDraggingCamera) {
                GAME_STATE.lastMouseMoveTime = performance.now();
                const sensitivity = 0.0032;
                GAME_STATE.cameraYaw -= e.movementX * sensitivity;
                GAME_STATE.cameraPitch = Math.max(0.08, Math.min(1.18, GAME_STATE.cameraPitch + e.movementY * sensitivity));
            }
        });

        canvas.addEventListener('wheel', (e) => {
            if (isGameplayInputSuspended()) return;
            e.preventDefault();
            GAME_STATE.cameraDistance = Math.max(4.2, Math.min(16, GAME_STATE.cameraDistance + e.deltaY * 0.006));
        }, { passive: false });

        cameraTouchId = null;
        let lastTouchX = 0;
        let lastTouchY = 0;

        canvas.addEventListener('touchstart', (e) => {
            if (isGameplayInputSuspended()) {
                cameraTouchId = null;
                return;
            }
            if (cameraTouchId !== null) return;
            for (let i = 0; i < e.changedTouches.length; i++) {
                const t = e.changedTouches[i];
                cameraTouchId = t.identifier;
                lastTouchX = t.clientX;
                lastTouchY = t.clientY;
                GAME_STATE.lastMouseMoveTime = performance.now();
                break;
            }
        }, { passive: true });

        canvas.addEventListener('touchmove', (e) => {
            if (isGameplayInputSuspended()) {
                cameraTouchId = null;
                return;
            }
            if (cameraTouchId === null) return;
            for (let i = 0; i < e.changedTouches.length; i++) {
                const t = e.changedTouches[i];
                if (t.identifier === cameraTouchId) {
                    GAME_STATE.lastMouseMoveTime = performance.now();
                    const dx = t.clientX - lastTouchX;
                    const dy = t.clientY - lastTouchY;
                    lastTouchX = t.clientX;
                    lastTouchY = t.clientY;
                    GAME_STATE.cameraYaw -= dx * 0.0055;
                    GAME_STATE.cameraPitch = Math.max(0.08, Math.min(1.15, GAME_STATE.cameraPitch + dy * 0.0055));
                    break;
                }
            }
        }, { passive: true });

        const releaseCameraTouch = (e) => {
            if (cameraTouchId === null) return;
            for (let i = 0; i < e.changedTouches.length; i++) {
                if (e.changedTouches[i].identifier === cameraTouchId) {
                    cameraTouchId = null;
                    break;
                }
            }
        };
        const handleCameraTouchEnd = (e) => {
            SoundManager.ensureInit();
            releaseCameraTouch(e);
        };
        canvas.addEventListener('touchend', handleCameraTouchEnd, { passive: true });
        canvas.addEventListener('touchcancel', releaseCameraTouch, { passive: true });
    }

    const arrowsZone = document.getElementById('touch-arrows-zone');
    const btnUp = document.getElementById('btn-arrow-up');
    const btnDown = document.getElementById('btn-arrow-down');
    const btnLeft = document.getElementById('btn-arrow-left');
    const btnRight = document.getElementById('btn-arrow-right');

    if (arrowsZone) {
        const touchMap = new Map();
        let mousePress = null;

        const updateDpadState = () => {
            if (isGameplayInputSuspended()) {
                touchMap.clear();
                mousePress = null;
                inputSources.dpad.w = false;
                inputSources.dpad.s = false;
                inputSources.dpad.a = false;
                inputSources.dpad.d = false;
                resetDpadTurnSmoothing();
                syncGameStateKeys();
                btnUp?.classList.remove('touch-active');
                btnDown?.classList.remove('touch-active');
                btnLeft?.classList.remove('touch-active');
                btnRight?.classList.remove('touch-active');
                return;
            }

            const activeDirs = new Set(mousePress?.dirs);
            for (const { dirs } of touchMap.values()) {
                for (const d of dirs) activeDirs.add(d);
            }

            const isUp = activeDirs.has('up');
            const isDown = activeDirs.has('down');
            const isLeft = activeDirs.has('left');
            const isRight = activeDirs.has('right');

            inputSources.dpad.w = isUp;
            inputSources.dpad.s = isDown;
            inputSources.dpad.a = isLeft;
            inputSources.dpad.d = isRight;
            if (isLeft === isRight) {
                resetDpadTurnSmoothing();
            }
            syncGameStateKeys();

            btnUp?.classList.toggle('touch-active', isUp);
            btnDown?.classList.toggle('touch-active', isDown);
            btnLeft?.classList.toggle('touch-active', isLeft);
            btnRight?.classList.toggle('touch-active', isRight);
        };

        dpadResetFn = () => {
            touchMap.clear();
            mousePress = null;
            inputSources.dpad.w = false;
            inputSources.dpad.s = false;
            inputSources.dpad.a = false;
            inputSources.dpad.d = false;
            resetDpadTurnSmoothing();
            btnUp?.classList.remove('touch-active');
            btnDown?.classList.remove('touch-active');
            btnLeft?.classList.remove('touch-active');
            btnRight?.classList.remove('touch-active');
        };

        // Normalize both axes so the wide steering buttons still give eight equal sectors.
        // Points outside the pad project radially from the center onto the pad edge, which
        // scales (x, y) by a positive factor and preserves the active direction sector.
        const padDirections = ({ clientX, clientY }) => {
            const rect = arrowsZone.getBoundingClientRect();
            const dirs = [];
            if (!rect.width || !rect.height ||
                !Number.isFinite(clientX) || !Number.isFinite(clientY)) return dirs;

            const x = (clientX - rect.left) / rect.width - 0.5;
            const y = (clientY - rect.top) / rect.height - 0.5;
            if (Math.hypot(x, y) < 0.08) return dirs;
            const diagonal = Math.tan(Math.PI / 8);
            if (Math.abs(x) > Math.abs(y) * diagonal) dirs.push(x < 0 ? 'left' : 'right');
            if (Math.abs(y) > Math.abs(x) * diagonal) dirs.push(y < 0 ? 'up' : 'down');
            return dirs;
        };

        const buttons = [[btnLeft, 'left'], [btnRight, 'right'], [btnUp, 'up'], [btnDown, 'down']];
        const startPress = (point, direction) => {
            const { clientX, clientY } = point;
            const button = direction || buttons.find(([el]) => {
                if (!el) return false;
                const r = el.getBoundingClientRect();
                return clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
            })?.[1];
            return { clientX, clientY, dragging: false, dirs: button ? [button] : padDirections(point) };
        };

        const movePress = (press, point) => {
            // Ignore finger jitter until a deliberate slide, then track even back over the start.
            if (!press.dragging && Math.hypot(point.clientX - press.clientX, point.clientY - press.clientY) < 7) return;
            press.dragging = true;
            press.dirs = padDirections(point);
        };

        let lastDpadTouchTime = -Infinity;

        arrowsZone.addEventListener('touchstart', (e) => {
            lastDpadTouchTime = performance.now();
            if (isGameplayInputSuspended()) return;
            e.stopPropagation();
            if (e.cancelable) e.preventDefault();
            SoundManager.ensureInit();
            for (let i = 0; i < e.changedTouches.length; i++) {
                const t = e.changedTouches[i];
                touchMap.set(t.identifier, startPress(t));
            }
            updateDpadState();
        }, { passive: false });

        arrowsZone.addEventListener('touchmove', (e) => {
            lastDpadTouchTime = performance.now();
            if (isGameplayInputSuspended()) return;
            e.stopPropagation();
            if (e.cancelable) e.preventDefault();
            for (let i = 0; i < e.changedTouches.length; i++) {
                const t = e.changedTouches[i];
                const press = touchMap.get(t.identifier);
                if (press) movePress(press, t);
            }
            updateDpadState();
        }, { passive: false });

        const endArrowTouch = (e) => {
            lastDpadTouchTime = performance.now();
            e.stopPropagation();
            SoundManager.ensureInit();
            for (let i = 0; i < e.changedTouches.length; i++) {
                touchMap.delete(e.changedTouches[i].identifier);
            }
            updateDpadState();
        };

        arrowsZone.addEventListener('touchend', endArrowTouch, { passive: true });
        arrowsZone.addEventListener('touchcancel', endArrowTouch, { passive: true });

        // Global touch reconciliation so no finger ID or directional key can EVER be stuck
        const reconcileActiveTouches = (e) => {
            lastDpadTouchTime = performance.now();
            if (!e.touches || e.touches.length === 0) {
                touchMap.clear();
                mousePress = null;
                inputSources.dpad.w = false;
                inputSources.dpad.s = false;
                inputSources.dpad.a = false;
                inputSources.dpad.d = false;
                inputSources.pedals.gas = false;
                inputSources.pedals.brake = false;
                inputSources.touchButtons.space = false;
                resetDpadTurnSmoothing();
                syncGameStateKeys();
                btnUp?.classList.remove('touch-active');
                btnDown?.classList.remove('touch-active');
                btnLeft?.classList.remove('touch-active');
                btnRight?.classList.remove('touch-active');
                document.getElementById('btn-car-gas')?.classList.remove('touch-active');
                document.getElementById('btn-car-brake')?.classList.remove('touch-active');
                document.getElementById('btn-action-jump')?.classList.remove('touch-active');
                return;
            }
            const liveIds = new Set();
            for (let i = 0; i < e.touches.length; i++) {
                liveIds.add(e.touches[i].identifier);
            }
            let changed = false;
            for (const id of touchMap.keys()) {
                if (!liveIds.has(id)) {
                    touchMap.delete(id);
                    changed = true;
                }
            }
            if (changed) {
                updateDpadState();
            }
        };

        window.addEventListener('touchend', reconcileActiveTouches, { passive: true });
        window.addEventListener('touchcancel', reconcileActiveTouches, { passive: true });

        for (const [button, direction] of buttons) {
            button?.addEventListener('mousedown', (e) => {
                if (e.button !== 0 || e.sourceCapabilities?.firesTouchEvents) return;
                if (performance.now() - lastDpadTouchTime < 600 || isGameplayInputSuspended()) return;
                e.stopPropagation();
                e.preventDefault();
                SoundManager.ensureInit();
                mousePress = startPress(e, direction);
                updateDpadState();
            });
        }

        window.addEventListener('mousemove', (e) => {
            if (!mousePress) return;
            if (e.buttons & 1) movePress(mousePress, e);
            else mousePress = null;
            updateDpadState();
        });
        window.addEventListener('mouseup', () => {
            if (!mousePress) return;
            mousePress = null;
            updateDpadState();
        });
    }

    const bindHoldButton = (btnId, onDown, onUp) => {
        const el = document.getElementById(btnId);
        if (!el) return;
        const handleDown = (e) => {
            if (isGameplayInputSuspended()) return;
            e.stopPropagation();
            if (e.cancelable) e.preventDefault();
            SoundManager.ensureInit();
            el.classList.add('touch-active');
            onDown();
        };
        const handleUp = (e) => {
            e.stopPropagation();
            SoundManager.ensureInit();
            el.classList.remove('touch-active');
            onUp();
        };
        el.addEventListener('touchstart', handleDown, { passive: false });
        el.addEventListener('touchend', handleUp, { passive: true });
        el.addEventListener('touchcancel', handleUp, { passive: true });
        el.addEventListener('mousedown', handleDown);
        el.addEventListener('mouseup', handleUp);
        el.addEventListener('mouseleave', handleUp);
    };

    bindHoldButton(
        'btn-action-jump',
        () => {
            inputSources.touchButtons.space = true;
            syncGameStateKeys();
            Player.jump(MultiplayerClient);
        },
        () => {
            inputSources.touchButtons.space = false;
            syncGameStateKeys();
        }
    );

    // Nitro / Turbo toggle button for mobile mode (tap to toggle ON/OFF)
    const btnSprint = document.getElementById('btn-action-sprint');
    if (btnSprint) {
        let lastSprintTouch = 0;
        btnSprint.addEventListener('touchstart', (e) => {
            if (isGameplayInputSuspended()) return;
            if (e.cancelable) e.preventDefault();
            e.stopPropagation();
            lastSprintTouch = performance.now();
            SoundManager.ensureInit();
            setTurboToggle(!isTurboToggled);
        }, { passive: false });

        btnSprint.addEventListener('click', (e) => {
            if (isGameplayInputSuspended()) return;
            if (performance.now() - lastSprintTouch < 500) return;
            e.stopPropagation();
            SoundManager.ensureInit();
            setTurboToggle(!isTurboToggled);
        });
    }

    bindHoldButton(
        'btn-car-gas',
        () => {
            inputSources.pedals.gas = true;
            syncGameStateKeys();
        },
        () => {
            inputSources.pedals.gas = false;
            syncGameStateKeys();
        }
    );
    bindHoldButton(
        'btn-car-brake',
        () => {
            inputSources.pedals.brake = true;
            syncGameStateKeys();
        },
        () => {
            inputSources.pedals.brake = false;
            syncGameStateKeys();
        }
    );

    const btnCam = document.getElementById('btn-cam-mode');
    if (btnCam) {
        btnCam.addEventListener('click', () => {
            if (isGameplayInputSuspended()) return;
            handleCycleCamera();
        });
    }

    const btnPet = document.getElementById('btn-pet-toggle');
    const syncPetButton = (petType) => {
        const iconEl = document.getElementById('pet-toggle-icon');
        const labelEl = document.getElementById('pet-toggle-label');
        if (btnPet) {
            const isCat = petType === 'cat';
            if (iconEl) iconEl.textContent = isCat ? '🐱' : '🐶';
            if (labelEl) labelEl.textContent = isCat ? 'Берик' : 'Дуня';
            btnPet.title = isCat
                ? 'Питомец: кот Берик (нажми, чтобы выбрать болонку Дуню)'
                : 'Питомец: болонка Дуня (нажми, чтобы выбрать кота Берика)';
        }
    };
    syncPetButton(GAME_STATE.petType);

    if (btnPet) {
        btnPet.addEventListener('click', (e) => {
            e.stopPropagation();
            const nextType = GAME_STATE.petType === 'cat' ? 'dog' : 'cat';
            GAME_STATE.petType = nextType;
            if (typeof localStorage !== 'undefined') {
                try {
                    localStorage.setItem('nabka_pet_type', nextType);
                } catch (err) {}
            }
            Dunya.setPetType(nextType);
            syncPetButton(nextType);
            showToast(nextType === 'cat' ? '🐾 Твой спутник: кот Берик!' : '🐾 Твой спутник: болонка Дуня!');
        });
    }

    const btnEmote = document.getElementById('btn-action-emote');
    if (btnEmote) {
        btnEmote.addEventListener('click', () => {
            if (isGameplayInputSuspended()) return;
            Player.emote(MultiplayerClient);
        });
    }

    const btnInteract = document.getElementById('btn-action-interact');
    if (btnInteract) {
        btnInteract.addEventListener('click', () => {
            if (isGameplayInputSuspended()) return;
            triggerCurrentInteraction();
        });
    }

    const btnInteractTrigger = document.getElementById('btn-interact-trigger');
    if (btnInteractTrigger) {
        btnInteractTrigger.addEventListener('click', () => {
            if (isGameplayInputSuspended()) return;
            triggerCurrentInteraction();
        });
    }

    const btnAutoService = document.getElementById('btn-autoservice-action');
    if (btnAutoService) {
        btnAutoService.addEventListener('click', () => {
            if (isGameplayInputSuspended()) return;
            triggerAutoServiceAction();
        });
    }

    const btnHeadlightsMobile = document.getElementById('btn-headlights-mobile');
    if (btnHeadlightsMobile) {
        btnHeadlightsMobile.addEventListener('click', () => {
            if (isGameplayInputSuspended()) return;
            handleToggleHeadlights();
        });
    }

    const btnCloseNpc = document.getElementById('btn-close-npc-chat');
    if (btnCloseNpc) btnCloseNpc.addEventListener('click', () => closeNpcDialogue());

    const helpModal = document.getElementById('help-modal');
    const btnHelp = document.getElementById('btn-help');
    const btnCloseHelp = document.getElementById('btn-close-help');
    const btnStartPlay = document.getElementById('btn-start-play');
    if (helpModal) {
        if (btnHelp) {
            btnHelp.addEventListener('click', () => {
                if ((GAME_STATE.activePoliceEncounter && GAME_STATE.activePoliceEncounter.stage !== 'resolved') ||
                    (GAME_STATE.policeFineSequence && GAME_STATE.policeFineSequence.active)) {
                    showToast('👮 Сначала ответьте полицейскому!', 'amber', 1500);
                    return;
                }
                clearMovementInput();
                helpModal.classList.remove('hidden');
            });
        }
        if (btnCloseHelp) {
            btnCloseHelp.addEventListener('click', () => {
                clearMovementInput();
                helpModal.classList.add('hidden');
            });
        }
        if (btnStartPlay) {
            btnStartPlay.addEventListener('click', () => {
                clearMovementInput();
                helpModal.classList.add('hidden');
            });
        }
    }

    const updateAppViewportHeight = () => {
        if (typeof window === 'undefined' || typeof document === 'undefined') return;
        const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
        document.documentElement.style.setProperty('--app-height', `${vh}px`);
    };

    const handleViewportResize = () => {
        updateAppViewportHeight();
        const container = document.getElementById('game-canvas-container');
        if (!container || !World.renderer || !World.camera) return;
        World.camera.aspect = container.clientWidth / Math.max(1, container.clientHeight);
        World.camera.updateProjectionMatrix();
        World.renderer.setSize(container.clientWidth, container.clientHeight);
        syncQuestCollapse();
    };
    updateAppViewportHeight();
    window.addEventListener('resize', handleViewportResize);
    if (typeof window !== 'undefined' && window.visualViewport) {
        window.visualViewport.addEventListener('resize', handleViewportResize);
    }
    window.addEventListener('orientationchange', () => {
        setTimeout(handleViewportResize, 150);
    });
}
