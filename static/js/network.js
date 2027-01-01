import { VehicleSnapshotBuffer, resetVehiclePose } from './vehicle-motion.js';
import { serializeDents, deserializeDents, dentsEqual, isVehicleImmobilized } from './vehicle-damage.js';
import { MsgPackCodec } from './msgpack.js';
import {
    GAME_STATE,
    computePedestrianAnim,
    deriveDefaultWsUrl,
    generateRandomVladivostokName,
    getInitialUsername,
    applyJoinBalance,
    applyBalanceUpdate,
    applyPoliceChaseEvent,
    startPoliceFineSequenceState,
    endPoliceFineSequenceState,
    resetPoliceState,
    resetAutoServiceState
} from './state.js';
import { SoundManager } from './audio.js';
import { TextureFactory } from './textures.js';
import { World } from './world.js';
import { Player, toggleVehicleDrive, revalidatePlayerSpawn, replicatePoliceState, clearPoliceEntities, replicateAutoServiceState, clearAutoServiceEntities } from './entities.js';
import {
    showToast,
    triggerPlayerSpeech,
    showLocalLabels,
    renderMoneyHUD,
    openPoliceEncounterModal,
    resolvePoliceEncounterModal,
    closeNpcDialogue,
    updatePolicePursuitBanner
} from './ui.js';
import { ModelLoader, ModelBuilders } from './models.js';
import { triggerCameraShake } from './camera-effects.js';
import { consumeAbility } from './quests.js';
import { getVladivostokDateParts } from './noon-cannon.js';
import { PhysicsEngine, SEA_SURFACE_Y, MIN_SWIM_X, getWaterDepthAt, applyVehicleImpulse, getMinVehicleCircleGap } from './physics.js';

function applyVehicleDents(car, rawDents) {
    if (!car) return;
    const next = deserializeDents(rawDents);
    if (dentsEqual(car.dents, next)) return;
    car.dents = next;
}

export function hashUsernameColor(username) {
    const palette = ['#38bdf8', '#fbbf24', '#34d399', '#f472b6', '#a78bfa', '#fb7185', '#2dd4bf'];
    let h = 0;
    const str = String(username || '');
    for (let i = 0; i < str.length; i++) {
        h = (h * 31 + str.charCodeAt(i)) >>> 0;
    }
    return palette[h % palette.length];
}

export const MultiplayerClient = {
    ws: null,
    serverUrl: deriveDefaultWsUrl(),
    authMode: 'query', // 'query' (Option A) or 'register' (Option B)
    isLocalBridge: false,
    broadcastChannel: null,
    simBotsTimer: null,
    keepAliveTimer: null,
    pingTimer: null,
    serverSupportsPing: true,
    remotePlayers: new Map(), // username -> RemotePlayer object
    onlineUsers: new Set(),
    lastSentState: null,
    sendIntervalMs: 55, // ~18 Hz tick rate
    worldMap: null,
    chatAutoHideTimer: null,
    currentBuildVersion: null,
    sessionTokens: {},
    reconnectTimer: null,
    reconnectAttempts: 0,
    maxReconnectAttempts: 10,
    isReconnecting: false,
    hasEnteredWorld: false,
    handledNoonDates: new Set(),
    lastPoliceStateSequence: 0,
    lastVehicleImpulseSequence: 0,
    _awaitingReconnectBaseline: false,
    _reconnectBaselineFallbackTimer: null,

    setReconnecting(flag) {
        this.isReconnecting = Boolean(flag);
        GAME_STATE.isReconnecting = this.isReconnecting;
    },

    clearReconnectBaselineFallback() {
        if (this._reconnectBaselineFallbackTimer) {
            clearTimeout(this._reconnectBaselineFallbackTimer);
            this._reconnectBaselineFallbackTimer = null;
        }
    },

    finishReconnectBaseline(sendSnapshot = true) {
        this.clearReconnectBaselineFallback();
        if (!this._awaitingReconnectBaseline) return;
        this._awaitingReconnectBaseline = false;
        if (sendSnapshot && GAME_STATE.isConnected) {
            this.sendMoveSnapshot(true);
        }
    },

    getSessionToken(username) {
        if (!username) return '';
        if (this.sessionTokens && this.sessionTokens[username]) {
            return this.sessionTokens[username];
        }
        try {
            if (typeof localStorage !== 'undefined') {
                return localStorage.getItem(`nabka_session_token_${username}`) || '';
            }
        } catch (e) {}
        return '';
    },

    setSessionToken(username, token) {
        if (!username || !token) return;
        if (!this.sessionTokens) this.sessionTokens = {};
        this.sessionTokens[username] = token;
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(`nabka_session_token_${username}`, token);
            }
        } catch (e) {}
    },

    clearSessionToken(username) {
        if (!username) return;
        if (this.sessionTokens) delete this.sessionTokens[username];
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.removeItem(`nabka_session_token_${username}`);
            }
        } catch (e) {}
    },

    safeSend(payload) {
        if (!this.ws || this.ws.readyState !== 1) return false;
        try {
            this.ws.send(payload);
            return true;
        } catch (err) {
            console.warn('WebSocket send failed:', err);
            return false;
        }
    },

    async checkServerVersion(autoReloadOnNewVersion = false) {
        if (typeof fetch === 'undefined') return null;
        try {
            const resp = await fetch('/api/version?t=' + Date.now(), { cache: 'no-store' });
            if (!resp.ok) return null;
            const data = await resp.json();
            if (data && data.version) {
                if (this.currentBuildVersion && this.currentBuildVersion !== data.version) {
                    if (autoReloadOnNewVersion && typeof window !== 'undefined' && window.location) {
                        this.showLoginError('Вышло обновление Набки! Перезагрузка страницы...');
                        setTimeout(() => {
                            if (typeof window !== 'undefined' && window.location && typeof window.location.reload === 'function') {
                                if (!GAME_STATE.isConnected && !this.isReconnecting) {
                                    window.location.reload(true);
                                }
                            }
                        }, 700);
                    }
                } else if (!this.currentBuildVersion) {
                    this.currentBuildVersion = data.version;
                }
                return data.version;
            }
        } catch (e) {}
        return null;
    },

    showChat(focusInput = false) {
        if (typeof document === 'undefined') return;
        const panel = document.getElementById('mp-chat-panel');
        const body = document.getElementById('mp-chat-body');
        const input = document.getElementById('mp-chat-input');
        const icon = document.getElementById('chat-collapse-icon');

        GAME_STATE.chatCollapsed = false;

        if (panel) panel.classList.remove('hidden');
        if (body) body.classList.remove('hidden');
        if (icon) icon.className = 'fa-solid fa-chevron-up';

        if (focusInput && input) {
            this.cancelChatAutoHide();
            input.focus();
        } else {
            this.scheduleChatAutoHide(5000);
        }
    },

    hideChat() {
        if (typeof document === 'undefined') return;
        this.cancelChatAutoHide();
        const panel = document.getElementById('mp-chat-panel');
        const body = document.getElementById('mp-chat-body');
        const input = document.getElementById('mp-chat-input');
        const icon = document.getElementById('chat-collapse-icon');

        GAME_STATE.chatCollapsed = true;

        if (input && document.activeElement === input) {
            input.blur();
        }
        if (panel) panel.classList.add('hidden');
        if (body) body.classList.add('hidden');
        if (icon) icon.className = 'fa-solid fa-chevron-down';
    },

    scheduleChatAutoHide(delayMs = 5000) {
        this.cancelChatAutoHide();
        this.chatAutoHideTimer = setTimeout(() => {
            this.chatAutoHideTimer = null;
            if (typeof document === 'undefined') return;
            const input = document.getElementById('mp-chat-input');
            if (input && document.activeElement === input) {
                return;
            }
            this.hideChat();
        }, delayMs);
    },

    cancelChatAutoHide() {
        if (this.chatAutoHideTimer) {
            clearTimeout(this.chatAutoHideTimer);
            this.chatAutoHideTimer = null;
        }
    },

    initUI(worldMap = null) {
        if (worldMap) this.worldMap = worldMap;
        if (typeof document === 'undefined') return;
        const loginForm = document.getElementById('mp-login-form');
        const usernameInput = document.getElementById('mp-username-input');
        const chatForm = document.getElementById('mp-chat-form');
        const chatInput = document.getElementById('mp-chat-input');
        const btnCollapseChat = document.getElementById('btn-collapse-chat');
        const btnToggleTopChat = document.getElementById('btn-toggle-mp-chat');

        // Gameplay and version checks must use the server serving this page.
        this.serverUrl = deriveDefaultWsUrl();
        this.authMode = 'query';

        // Restore last used username if available, or generate random placeholder name
        let initialName = null;
        try {
            const saved = localStorage.getItem('nabka_username') || localStorage.getItem('nabka_mp_username');
            if (saved && saved.trim()) initialName = saved.trim();
        } catch (e) {}

        const randomPlaceholder = generateRandomVladivostokName();
        const effectiveName = initialName || randomPlaceholder;
        GAME_STATE.username = effectiveName;

        const hUser = document.getElementById('header-username');
        const lTag = document.getElementById('local-nametag-text');
        const helpUser = document.getElementById('help-modal-username');
        if (hUser) hUser.textContent = '@' + effectiveName;
        if (lTag) lTag.textContent = '@' + effectiveName;
        if (helpUser) helpUser.textContent = '@' + effectiveName;

        if (usernameInput) {
            usernameInput.placeholder = `Например: ${randomPlaceholder}`;
            usernameInput.value = initialName ? initialName : randomPlaceholder;
            usernameInput.addEventListener('input', () => {
                const preview = usernameInput.value.trim() || randomPlaceholder;
                if (hUser) hUser.textContent = '@' + preview;
                if (lTag) lTag.textContent = '@' + preview;
                if (helpUser) helpUser.textContent = '@' + preview;
            });
        }

        const connectBtn = document.getElementById('mp-connect-btn');
        if (connectBtn) {
            const unlockOnConnect = () => {
                SoundManager.ensureInit();
            };
            connectBtn.addEventListener('click', unlockOnConnect);
            connectBtn.addEventListener('touchend', unlockOnConnect);
            connectBtn.addEventListener('pointerup', unlockOnConnect);
        }

        if (loginForm) {
            loginForm.addEventListener('submit', (e) => {
                e.preventDefault();
                let rawName = usernameInput ? usernameInput.value.trim() : '';
                if (!rawName) {
                    rawName = usernameInput ? usernameInput.placeholder.replace(/^Например:\s*/, '').trim() : '';
                }
                if (!rawName || rawName.length > 32) {
                    this.showLoginError('Имя должно быть от 1 до 32 символов');
                    return;
                }
                this.connect(rawName, false);
            });
        }

        if (chatForm && chatInput) {
            chatInput.addEventListener('focus', () => {
                this.cancelChatAutoHide();
            });
            chatInput.addEventListener('blur', () => {
                this.scheduleChatAutoHide(5000);
            });
            chatInput.addEventListener('keydown', (e) => {
                if (e.code === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    this.hideChat();
                }
            });
            chatForm.addEventListener('submit', (e) => {
                e.preventDefault();
                const text = chatInput.value.trim();
                if (!text) return;
                this.sendChat(text);
                chatInput.value = '';
                chatInput.blur();
                this.scheduleChatAutoHide(5000);
            });
        }

        const chatPanel = document.getElementById('mp-chat-panel');
        if (chatPanel) {
            chatPanel.addEventListener('mouseenter', () => {
                this.cancelChatAutoHide();
            });
            chatPanel.addEventListener('mouseleave', () => {
                if (chatInput && document.activeElement === chatInput) return;
                this.scheduleChatAutoHide(5000);
            });
        }

        if (btnCollapseChat) {
            btnCollapseChat.addEventListener('click', () => {
                const panel = document.getElementById('mp-chat-panel');
                if (panel && !panel.classList.contains('hidden') && !GAME_STATE.chatCollapsed) {
                    this.hideChat();
                } else {
                    this.showChat(true);
                }
            });
        }

        if (btnToggleTopChat) {
            btnToggleTopChat.addEventListener('click', () => {
                this.showChat(true);
            });
        }

        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible' && GAME_STATE.isConnected) {
                    this.safeSend(MsgPackCodec.encode({ type: 'ping' }));
                    this.sendMoveSnapshot(true);
                }
                if (document.visibilityState === 'visible') {
                    this.checkServerVersion(!GAME_STATE.isConnected && !this.isReconnecting);
                }
            });
        }
        if (typeof window !== 'undefined') {
            window.addEventListener('focus', () => {
                if (GAME_STATE.isConnected) {
                    this.safeSend(MsgPackCodec.encode({ type: 'ping' }));
                    this.sendMoveSnapshot(true);
                }
                this.checkServerVersion(!GAME_STATE.isConnected && !this.isReconnecting);
            });
        }

        this.checkServerVersion(false);
    },

    showLoginError(msg, detail = '') {
        if (typeof document === 'undefined') return;
        const box = document.getElementById('mp-login-error');
        const txt = document.getElementById('mp-login-error-text');
        const det = document.getElementById('mp-login-error-details');
        const diagnostics = document.getElementById('mp-login-error-diagnostics');
        if (diagnostics) diagnostics.classList.toggle('hidden', !detail);
        if (txt) txt.textContent = msg;
        if (det) {
            if (detail) {
                det.textContent = detail;
                det.classList.remove('hidden');
            } else {
                det.textContent = '';
                det.classList.add('hidden');
            }
        }
        if (box) box.classList.remove('hidden');
    },

    hideLoginError() {
        if (typeof document === 'undefined') return;
        const box = document.getElementById('mp-login-error');
        if (box) box.classList.add('hidden');
    },

    setConnectingUI(isConnecting) {
        if (typeof document === 'undefined') return;
        const btn = document.getElementById('mp-connect-btn');
        const txt = document.getElementById('mp-connect-text');
        const icon = document.getElementById('mp-connect-icon');
        if (btn) btn.disabled = isConnecting;
        if (txt && icon) {
            if (isConnecting) {
                txt.textContent = 'ПОДКЛЮЧЕНИЕ К СЕРВЕРУ...';
                icon.className = 'fa-solid fa-circle-notch animate-spin';
            } else {
                txt.textContent = 'ВОЙТИ НА НАБКУ';
                icon.className = 'fa-solid fa-plug-circle-bolt';
            }
        }
    },

    activateSessionUI(username, statusLabel = '') {
        this.setConnectingUI(false);
        GAME_STATE.isConnected = true;
        this.hasEnteredWorld = true;
        GAME_STATE.lastActiveEventAt = performance.now();
        this.onlineUsers.clear();
        this.onlineUsers.add(username);

        if (typeof document !== 'undefined') {
            const hUser = document.getElementById('header-username');
            const lTag = document.getElementById('local-nametag-text');
            const helpUser = document.getElementById('help-modal-username');
            const dot = document.getElementById('net-status-dot');
            const overlay = document.getElementById('mp-login-overlay');
            if (hUser) hUser.textContent = '@' + username;
            if (lTag) lTag.textContent = '@' + username;
            if (helpUser) helpUser.textContent = '@' + username;
            if (dot) dot.className = 'w-2 h-2 rounded-full bg-emerald-400 animate-ping';
            if (overlay) overlay.classList.add('hidden');
        }

        if (Player.group) {
            const torso = Player.group.getObjectByName ? Player.group.getObjectByName('torso') : (Player.group.children && Player.group.children[0]);
            if (torso && torso.material) {
                const tex = TextureFactory.createCustomShirtTexture(username, '#38bdf8');
                if (tex) {
                    tex.flipY = false;
                    torso.material = torso.material.clone();
                    torso.material.map = tex;
                    torso.material.needsUpdate = true;
                }
            }
        }

        this.updateOnlineRosterUI();
        renderMoneyHUD(GAME_STATE.money);
        this.appendChatSystemMessage(statusLabel || `Подключён к серверу Набки как @${username}`);
        if (!this._awaitingReconnectBaseline) {
            this.sendMoveSnapshot(true);
        }

        if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
        this.keepAliveTimer = setInterval(() => {
            if (GAME_STATE.isConnected) {
                this.sendMoveSnapshot(true);
            }
        }, 7000);

        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => {
            if (this.serverSupportsPing && GAME_STATE.isConnected && this.ws && this.ws.readyState === 1) {
                this.safeSend(MsgPackCodec.encode({ type: 'ping' }));
            }
        }, 8000);
    },

    startLocalBridgeMode(username) {
        SoundManager.ensureInit();
        this.hideLoginError();
        this.stopLocalBridgeMode();

        this.isLocalBridge = true;
        GAME_STATE.username = username;
        try {
            localStorage.setItem('nabka_username', username);
            localStorage.setItem('nabka_mp_username', username);
        } catch (e) {}

        this.activateSessionUI(username, `🌐 Локальный MsgPack-мост активирован для @${username} (синхронизация между вкладками + боты Набки)`);

        if (typeof BroadcastChannel !== 'undefined') {
            this.broadcastChannel = new BroadcastChannel('nabka_mp_msgpack_bridge');
            this.broadcastChannel.onmessage = (ev) => {
                if (ev.data instanceof ArrayBuffer) {
                    const decoded = MsgPackCodec.decode(ev.data);
                    if (decoded && decoded.username !== GAME_STATE.username) {
                        this.handleServerMessage(decoded);
                    }
                }
            };
            const joinBuf = MsgPackCodec.encode({ type: 'join', user: username });
            this.broadcastChannel.postMessage(joinBuf);
        }

        const bot1 = 'vvo_drifter';
        const bot2 = 'alisa_25rus';
        this.handleServerMessage(MsgPackCodec.decode(MsgPackCodec.encode({ type: 'join', user: bot1 })));
        this.handleServerMessage(MsgPackCodec.decode(MsgPackCodec.encode({ type: 'join', user: bot2 })));

        setTimeout(() => {
            if (!this.isLocalBridge) return;
            this.handleServerMessage(MsgPackCodec.decode(MsgPackCodec.encode({
                type: 'chat',
                username: bot1,
                from: bot1,
                text: `Салют, @${username}! Го дрифтить вокруг фонтана на Марке! 🏎️💨`
            })));
        }, 1400);

        let simTick = 0;
        this.simBotsTimer = setInterval(() => {
            if (!this.isLocalBridge || !GAME_STATE.isConnected) return;
            simTick += 0.055;

            const b1Angle = simTick * 0.55;
            const b1X = Math.cos(b1Angle) * 12.5;
            const b1Z = Math.sin(b1Angle) * 12.5;
            const b1Vx = -Math.sin(b1Angle) * 12.5 * 0.55;
            const b1Vz = Math.cos(b1Angle) * 12.5 * 0.55;
            const b1Yaw = Math.atan2(b1Vx, b1Vz);

            const b1Packet = MsgPackCodec.encode({
                username: bot1,
                type: 'move',
                mode: 'pedestrian',
                x: b1X,
                y: 0,
                z: b1Z,
                vx: b1Vx,
                vz: b1Vz,
                yaw: b1Yaw,
                anim: 'run'
            });
            this.handleServerMessage(MsgPackCodec.decode(b1Packet));

            const b2Z = -30 + Math.sin(simTick * 0.35) * 22;
            const b2Vz = Math.cos(simTick * 0.35) * 22 * 0.35;
            const b2Packet = MsgPackCodec.encode({
                username: bot2,
                type: 'move',
                mode: 'pedestrian',
                x: -6.5,
                y: 0,
                z: b2Z,
                vx: 0,
                vz: b2Vz,
                yaw: b2Vz >= 0 ? 0 : Math.PI,
                anim: 'walk'
            });
            this.handleServerMessage(MsgPackCodec.decode(b2Packet));
        }, 55);
    },

    stopLocalBridgeMode() {
        this.isLocalBridge = false;
        if (this.simBotsTimer) {
            clearInterval(this.simBotsTimer);
            this.simBotsTimer = null;
        }
        if (this.keepAliveTimer) {
            clearInterval(this.keepAliveTimer);
            this.keepAliveTimer = null;
        }
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
        if (this.broadcastChannel) {
            try { this.broadcastChannel.close(); } catch (e) {}
            this.broadcastChannel = null;
        }
        this.cancelChatAutoHide();
    },

    cleanupOnDisconnect() {
        this.setConnectingUI(false);
        GAME_STATE.isConnected = false;
        this.hasEnteredWorld = false;
        GAME_STATE.isCannonFirePending = false;
        this.lastPoliceStateSequence = 0;
        this.lastVehicleImpulseSequence = 0;
        this._awaitingReconnectBaseline = false;
        this.clearReconnectBaselineFallback();
        this.setReconnecting(false);
        if (Array.isArray(World.vehicles)) {
            World.vehicles.forEach(v => { v.lastImpulseSequence = undefined; });
        }
        clearPoliceEntities();
        clearAutoServiceEntities();
        resetPoliceState(GAME_STATE);
        SoundManager.stopPoliceSiren?.();
        updatePolicePursuitBanner(false);
        closeNpcDialogue({ force: true });
        if (typeof document !== 'undefined') {
            const dot = document.getElementById('net-status-dot');
            if (dot) dot.className = 'w-2 h-2 rounded-full bg-rose-500';
            const overlay = document.getElementById('mp-login-overlay');
            if (overlay) overlay.classList.remove('hidden');
        }

        if (GAME_STATE.inVehicle) {
            toggleVehicleDrive(GAME_STATE.inVehicle, { force: true });
        }
        World.resetVehicles();

        for (const usernameKey of Array.from(this.remotePlayers.keys())) {
            this.removeRemotePlayer(usernameKey);
        }
        this.onlineUsers.clear();
        this.updateOnlineRosterUI();
    },

    connect(username, isFallbackAttempt = false, isReconnect = false) {
        SoundManager.ensureInit();
        this.stopLocalBridgeMode();
        this.hideLoginError();
        this._awaitingReconnectBaseline = false;
        this.clearReconnectBaselineFallback();

        if (!isReconnect) {
            this.reconnectAttempts = 0;
            this.setReconnecting(false);
            this.lastPoliceStateSequence = 0;
            this.lastVehicleImpulseSequence = 0;
            if (Array.isArray(World.vehicles)) {
                World.vehicles.forEach(v => { v.lastImpulseSequence = undefined; });
            }
            clearPoliceEntities();
            clearAutoServiceEntities();
            resetPoliceState(GAME_STATE);
            SoundManager.stopPoliceSiren?.();
            updatePolicePursuitBanner(false);
            closeNpcDialogue({ force: true });
            if (this.reconnectTimer) {
                clearTimeout(this.reconnectTimer);
                this.reconnectTimer = null;
            }
            World.resetVehicles();
        }

        this.setConnectingUI(true);
        this.serverSupportsPing = true;

        if (this.currentBuildVersion) {
            this.checkServerVersion(!GAME_STATE.isConnected && !isReconnect);
        }

        if (this.ws) {
            try {
                this.ws.onopen = null;
                this.ws.onmessage = null;
                this.ws.onerror = null;
                this.ws.onclose = null;
                this.ws.close();
            } catch (e) {}
            this.ws = null;
        }

        GAME_STATE.username = username;
        try {
            localStorage.setItem('nabka_username', username);
            localStorage.setItem('nabka_mp_username', username);
        } catch (e) {}

        const cleanBaseUrl = this.serverUrl.replace(/\?.*$/, '');
        const useRegisterPacket = isFallbackAttempt ? (this.authMode === 'query') : (this.authMode === 'register');
        const token = this.getSessionToken(username);
        const tokenParam = token ? `&token=${encodeURIComponent(token)}` : '';
        const wsUrl = useRegisterPacket
            ? cleanBaseUrl
            : `${cleanBaseUrl}?username=${encodeURIComponent(username)}${tokenParam}`;

        const wsSource = Function.prototype.toString.call((typeof window !== 'undefined' && window.WebSocket) || '');
        const isPatchedByPreview = !wsSource.includes('[native code]');

        let socket;
        try {
            socket = new window.WebSocket(wsUrl);
        } catch (err) {
            this.setConnectingUI(false);
            const canRetry = (this.isReconnecting || isReconnect) && this.reconnectAttempts < this.maxReconnectAttempts;
            if (canRetry) {
                this.setReconnecting(true);
                this.reconnectAttempts++;
                const delay = Math.min(8000, Math.round(500 * Math.pow(1.5, this.reconnectAttempts - 1)));
                if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
                this.reconnectTimer = setTimeout(() => {
                    this.connect(username, false, true);
                }, delay);
                return;
            }
            this.setReconnecting(false);
            this.reconnectAttempts = 0;
            if (this.reconnectTimer) {
                clearTimeout(this.reconnectTimer);
                this.reconnectTimer = null;
            }
            this.cleanupOnDisconnect();
            const hint = isPatchedByPreview
                ? 'Окно превью Gemini перехватывает window.WebSocket. Нажми «Скачать index.html» ниже (теперь файл сохраняется чистым, без перехватчика postMessage) или скопируй код из редактора справа.'
                : `${err.name || 'Error'}: ${err.message || String(err)} (URL: ${wsUrl})`;
            this.showLoginError('Не удалось открыть WebSocket соединение', hint);
            return;
        }

        socket.binaryType = 'arraybuffer';
        socket.isRegistered = false;
        this.ws = socket;
        let openedSuccessfully = false;

        socket.onopen = () => {
            if (this.ws !== socket) return;
            openedSuccessfully = true;

            // Application registration handshake timeout: if server does not accept within 5s, close socket
            if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
            this.handshakeTimer = setTimeout(() => {
                if (this.ws === socket && !socket.isRegistered) {
                    console.warn('Registration handshake timed out');
                    try { socket.close(4008, 'registration handshake timeout'); } catch (e) {}
                }
            }, 5000);

            if (useRegisterPacket) {
                const regObj = {
                    type: 'register',
                    username: username
                };
                if (token) regObj.token = token;
                this.safeSend(MsgPackCodec.encode(regObj));
            }
        };

        socket.onmessage = (event) => {
            if (this.ws !== socket) return;
            if (event.data instanceof ArrayBuffer) {
                try {
                    const msg = MsgPackCodec.decode(event.data);
                    if (msg && typeof msg === 'object') {
                        this.handleServerMessage(msg);
                    }
                } catch (err) {
                    console.warn('MsgPack decode warning:', err);
                }
            } else if (typeof event.data === 'string') {
                try {
                    const msg = JSON.parse(event.data);
                    if (msg && typeof msg === 'object') {
                        this.handleServerMessage(msg);
                    }
                } catch (err) {}
            }
        };

        socket.onerror = () => {
            if (this.ws !== socket) return;
        };

        socket.onclose = (event) => {
            if (this.ws !== socket) return;
            this.ws = null;

            if (this.handshakeTimer) {
                clearTimeout(this.handshakeTimer);
                this.handshakeTimer = null;
            }
            if (this.keepAliveTimer) {
                clearInterval(this.keepAliveTimer);
                this.keepAliveTimer = null;
            }
            if (this.pingTimer) {
                clearInterval(this.pingTimer);
                this.pingTimer = null;
            }
            this.cancelChatAutoHide();

            // 1. Session replaced by another connection (terminal: do not auto-reconnect)
            const isSessionReplaced = event.code === 4408 || (event.reason && event.reason.includes('session replaced'));
            if (isSessionReplaced) {
                this.setReconnecting(false);
                this.reconnectAttempts = 0;
                if (this.reconnectTimer) {
                    clearTimeout(this.reconnectTimer);
                    this.reconnectTimer = null;
                }
                this.cleanupOnDisconnect();
                const diagDetail = `WebSocket CloseCode: 4408 | Reason: "${event.reason || 'session replaced'}" | URL: ${wsUrl}`;
                this.showLoginError('Сессия открыта в другой вкладке или на другом устройстве.', diagDetail);
                return;
            }

            // 2. Initial fallback attempt (Option A vs Option B) on initial failure
            if (!openedSuccessfully && !isFallbackAttempt && event.code !== 4409 && this.reconnectAttempts === 0) {
                this.connect(username, true);
                return;
            }

            // 3. Name is taken by another client / session token mismatch
            const isNameTaken = event.code === 4409 || (event.reason && event.reason.includes('taken'));
            if (isNameTaken) {
                this.clearSessionToken(username);
                this.setReconnecting(false);
                this.reconnectAttempts = 0;
                if (this.reconnectTimer) {
                    clearTimeout(this.reconnectTimer);
                    this.reconnectTimer = null;
                }
                this.cleanupOnDisconnect();
                const diagDetail = `WebSocket CloseCode: ${event.code} | Reason: "${event.reason || 'нет'}" | URL: ${wsUrl}`;
                this.showLoginError(`Имя "@${GAME_STATE.username}" уже занято другим игроком онлайн! Выбери другое.`, diagDetail);
                return;
            }

            // 3. Normal clean closure by user or deliberate close
            if (event.code === 1000 && !this.isReconnecting) {
                this.cleanupOnDisconnect();
                return;
            }

            // 4. Unexpected disconnect during active play: attempt automatic reconnection
            const canRetry = (openedSuccessfully || this.isReconnecting) && this.reconnectAttempts < this.maxReconnectAttempts;
            if (canRetry) {
                GAME_STATE.isConnected = false;
                this.setReconnecting(true);
                this.reconnectAttempts++;

                if (typeof document !== 'undefined') {
                    const dot = document.getElementById('net-status-dot');
                    if (dot) dot.className = 'w-2 h-2 rounded-full bg-amber-400 animate-pulse';
                }

                const delay = Math.min(8000, Math.round(500 * Math.pow(1.5, this.reconnectAttempts - 1)));
                showToast(`🔄 Связь потеряна. Переподключение (${this.reconnectAttempts}/${this.maxReconnectAttempts})...`, 'amber');

                if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
                this.reconnectTimer = setTimeout(() => {
                    this.connect(username, false, true);
                }, delay);
                return;
            }

            // 5. Max retry attempts exhausted or never opened
            this.setReconnecting(false);
            this.reconnectAttempts = 0;
            if (this.reconnectTimer) {
                clearTimeout(this.reconnectTimer);
                this.reconnectTimer = null;
            }

            this.cleanupOnDisconnect();

            const diagDetail = `WebSocket CloseCode: ${event.code} | Reason: "${event.reason || 'нет'}" | URL: ${wsUrl}`;
            if (event.reason) {
                this.showLoginError(`Отключён от сервера: ${event.reason}`, diagDetail);
            } else if (openedSuccessfully) {
                this.showLoginError('Связь с сервером потеряна. Нажми «Войти», чтобы вернуться!', diagDetail);
            } else {
                this.showLoginError('Не удалось открыть WebSocket соединение (сервер недоступен)', diagDetail);
            }

            if (this.currentBuildVersion) {
                setTimeout(() => {
                    this.checkServerVersion(!GAME_STATE.isConnected);
                }, 1200);
            }
        };
    },

    handleServerMessage(msg) {
        if (!msg || typeof msg !== 'object') return;
        const vehicles = World.vehicles;

        switch (msg.type) {
            case 'join': {
                const user = String(msg.user || '');
                if (!user) break;
                if (!this.onlineUsers.has(user)) {
                    this.onlineUsers.add(user);
                    this.updateOnlineRosterUI();
                }
                if (user === GAME_STATE.username) {
                    if (this.ws) {
                        this.ws.isRegistered = true;
                    }
                    if (this.handshakeTimer) {
                        clearTimeout(this.handshakeTimer);
                        this.handshakeTimer = null;
                    }
                    if (msg.token) {
                        this.setSessionToken(user, String(msg.token));
                    }
                    this.lastPoliceStateSequence = 0;
                    this.lastVehicleImpulseSequence = 0;
                    this.lastSentState = null;
                    this._awaitingReconnectBaseline = false;
                    this.clearReconnectBaselineFallback();
                    GAME_STATE.policeStateSequence = -1;
                    GAME_STATE.autoServiceSequence = -1;
                    if (GAME_STATE.serviceLockedCars instanceof Set) {
                        GAME_STATE.serviceLockedCars.clear();
                    }
                    GAME_STATE.autoServiceState = null;
                    if (Array.isArray(World.vehicles)) {
                        for (const car of World.vehicles) {
                            car.snapshotBuffer = null;
                            car.lastImpulseSequence = undefined;
                            car.isServiceControlled = false;
                            car.servicePhase = null;
                            car.targetX = car.targetY = car.targetZ = car.targetYaw = undefined;
                            if (car !== GAME_STATE.inVehicle) {
                                car.netTarget = null;
                                applyVehicleDents(car, undefined);
                            }
                        }
                    }
                    if (this.isReconnecting && GAME_STATE.inVehicle) {
                        applyVehicleDents(GAME_STATE.inVehicle, undefined);
                        this._awaitingReconnectBaseline = true;
                    }
                    if (GAME_STATE.activePoliceEncounter || (GAME_STATE.policeFineSequence && GAME_STATE.policeFineSequence.active)) {
                        closeNpcDialogue({ force: true });
                    } else {
                        endPoliceFineSequenceState(GAME_STATE);
                    }
                    if (GAME_STATE.activePoliceChases instanceof Map) {
                        GAME_STATE.activePoliceChases.clear();
                    }
                    if (GAME_STATE.vehicleBans instanceof Map) {
                        GAME_STATE.vehicleBans.clear();
                    }
                    GAME_STATE.activePoliceChase = null;
                    updatePolicePursuitBanner(false);
                    SoundManager.stopPoliceSiren?.();
                    if (GAME_STATE.policeCars instanceof Map) {
                        for (const pcar of GAME_STATE.policeCars.values()) {
                            pcar.snapshotBuffer = new VehicleSnapshotBuffer();
                            pcar.state = 'patrol';
                            pcar.target_user = '';
                            pcar.target_car_id = '';
                            pcar.siren = false;
                            pcar.lights = false;
                        }
                    }
                    if (Array.isArray(World.vehicles)) {
                        World.vehicles.forEach(v => { v.lastImpulseSequence = undefined; });
                    }
                    if (msg.money !== undefined && msg.money !== null) {
                        const balRes = applyJoinBalance(GAME_STATE, msg);
                        if (balRes.updated) {
                            renderMoneyHUD(GAME_STATE.money);
                        }
                    }
                    this.activateSessionUI(user);
                    if (Array.isArray(msg.roster)) {
                        const rosterSet = new Set(msg.roster.map(String));
                        this.onlineUsers = rosterSet;
                        this.updateOnlineRosterUI();

                        // Prune remote players that left while client was disconnected
                        for (const existingUser of Array.from(this.remotePlayers.keys())) {
                            if (!rosterSet.has(existingUser)) {
                                this.removeRemotePlayer(existingUser);
                            }
                        }

                        // Reconcile parked vehicles whose driver left during disconnect
                        if (typeof World !== 'undefined' && Array.isArray(World.vehicles)) {
                            for (const car of World.vehicles) {
                                if (car.remoteDriver && !rosterSet.has(car.remoteDriver)) {
                                    car.remoteDriver = null;
                                    car.netTarget = null;
                                    car.snapshotBuffer = null;
                                    car.vx = car.vz = car.yawRate = car.speed = 0;
                                    car.isAwake = false;
                                    car.isDrifting = false;
                                }
                            }
                        }
                    }
                    if (this.isReconnecting) {
                        showToast(`🟢 Соединение с Набкой восстановлено!`, 'emerald');
                        this.setReconnecting(false);
                        this.reconnectAttempts = 0;
                        if (this.reconnectTimer) {
                            clearTimeout(this.reconnectTimer);
                            this.reconnectTimer = null;
                        }
                    } else {
                        showToast(`🌐 Ты на Спортивной набережной как @${user}!`, 'emerald');
                    }
                    showLocalLabels(1500);
                    if (this.worldMap && revalidatePlayerSpawn(this.worldMap, this.remotePlayers)) {
                        this.sendMoveSnapshot(true);
                    }
                } else {
                    showToast(`🟢 @${user} подключился к Набке!`, 'sky');
                    this.appendChatSystemMessage(`🟢 @${user} вышел на Набку`);
                    this.getOrCreateRemotePlayer(user);
                    this.sendMoveSnapshot(true);
                }
                break;
            }
            case 'leave': {
                const user = String(msg.user || '');
                const reason = String(msg.reason || 'left');
                if (!user) break;
                this.onlineUsers.delete(user);
                this.removeRemotePlayer(user);
                this.updateOnlineRosterUI();
                const reasonRu = reason.includes('30s') ? 'соединение не отвечает' : (reason === 'slow consumer' ? 'медленное соединение' : 'вышел');
                showToast(`🔴 @${user} покинул Набку (${reasonRu})`, 'amber');
                this.appendChatSystemMessage(`🔴 @${user} покинул Набку (${reasonRu})`);
                break;
            }
            case 'move': {
                if (msg.mode === 'driving' && msg.car_id) {
                    const car = vehicles.find(v => v.id === msg.car_id);
                    const driver = String(msg.username || '');

                    // Reconcile vehicle conflict: if another player is authoritative driver for our currently occupied car
                    if (car && GAME_STATE.inVehicle === car && driver && driver !== GAME_STATE.username) {
                        showToast(`⚠️ Машина занята игроком @${driver}!`, 'amber');
                        toggleVehicleDrive(car, (force) => this.sendMoveSnapshot(force), { force: true });
                    }

                    // Accept authoritative damage and immobilized pose reconciliation for our own vehicle.
                    if (car && car === GAME_STATE.inVehicle && (!driver || driver === GAME_STATE.username)) {
                        applyVehicleDents(car, msg.dents);
                        if (isVehicleImmobilized(car)) {
                            const srvX = Number(msg.x);
                            const srvZ = Number(msg.z);
                            if (Number.isFinite(srvX) && Number.isFinite(srvZ) && Math.hypot((car.x || 0) - srvX, (car.z || 0) - srvZ) > 0.5) {
                                const srvY = (msg.y !== undefined && Number.isFinite(Number(msg.y)))
                                    ? Number(msg.y)
                                    : ((car.spawnY !== undefined && Number.isFinite(car.spawnY)) ? car.spawnY : 0.02);
                                car.x = srvX;
                                car.y = srvY;
                                car.z = srvZ;
                                if (Number.isFinite(Number(msg.yaw))) car.yaw = Number(msg.yaw);
                                car.vx = car.vz = car.yawRate = car.speed = 0;
                                car.isDrifting = false;
                                car.group?.position?.set(car.x, car.y, car.z);
                                if (car.group?.rotation) car.group.rotation.y = car.yaw;
                                resetVehiclePose(car);
                            }
                        }
                    }

                    if (!driver) {
                        if (car && GAME_STATE.inVehicle !== car) {
                            if (car.remoteDriver) {
                                const prevRp = this.remotePlayers.get(car.remoteDriver);
                                if (prevRp && prevRp.carId === car.id) {
                                    prevRp.carId = null;
                                    prevRp.mode = 'pedestrian';
                                    prevRp.group.visible = true;
                                }
                                car.remoteDriver = null;
                                car.netTarget = null;
                            }
                            const parkedY = (msg.y !== undefined && Number.isFinite(Number(msg.y)))
                                ? Number(msg.y)
                                : ((car.spawnY !== undefined && Number.isFinite(car.spawnY)) ? car.spawnY : 0.02);
                            car.group.position.set(Number(msg.x) || 0, parkedY, Number(msg.z) || 0);
                            car.group.rotation.y = Number(msg.yaw) || 0;
                            car.x = car.group.position.x;
                            car.y = car.group.position.y;
                            car.z = car.group.position.z;
                            car.yaw = car.group.rotation.y;
                            car.vx = car.vz = car.yawRate = car.speed = 0;
                            car.isAwake = false;
                            car.isDrifting = false;
                            car.tractionLoss = 0;
                            car.snapshotBuffer = null;
                            applyVehicleDents(car, msg.dents);
                            resetVehiclePose(car);
                            if (car.headBeam) {
                                car.headBeam.intensity = msg.lights ? 1.8 : 0;
                            }
                        }
                        break;
                    }
                }

                const user = String(msg.username || '');
                if (!user || user === GAME_STATE.username) break;
                if (!this.onlineUsers.has(user)) {
                    this.onlineUsers.add(user);
                    this.updateOnlineRosterUI();
                }
                const rp = this.getOrCreateRemotePlayer(user);
                rp.applyNetworkMove(msg);
                break;
            }
            case 'chat': {
                const sender = String(msg.from || msg.username || 'Игрок');
                const text = String(msg.text || '');
                if (!text) break;
                if (!this.onlineUsers.has(sender)) {
                    this.onlineUsers.add(sender);
                    this.updateOnlineRosterUI();
                }
                this.appendChatMessage(sender, text);
                SoundManager.playActionSound('cash');

                if (sender === GAME_STATE.username) {
                    triggerPlayerSpeech(text);
                } else {
                    const rp = this.getOrCreateRemotePlayer(sender);
                    rp.triggerSpeech(text);
                }
                break;
            }
            case 'cannon_shot': {
                const reason = String(msg.reason || 'fortress');
                const user = String(msg.user || '');

                if (typeof SoundManager.playCannonShotWithRetry === 'function') {
                    SoundManager.playCannonShotWithRetry(30000);
                } else {
                    SoundManager.playCannonShot();
                }
                triggerCameraShake(1.6);

                if (reason === 'noon') {
                    this.handledNoonDates.add(getVladivostokDateParts().dateString);
                    showToast('🕛 12:00 — Традиционный полуденный выстрел Владивостокской крепости! 💥⚓', 'amber', 5000);
                    this.appendChatMessage('Владивосток', '💥 12:00 — Традиционный полуденный выстрел пушки!');
                } else if (reason === 'fortress') {
                    if (user === GAME_STATE.username) {
                        consumeAbility('can_fire_fortress_cannon', GAME_STATE);
                        GAME_STATE.isCannonFirePending = false;
                        triggerPlayerSpeech('ОГО! ВОТ ЭТО БАБАХНУЛО! 💥⚓');
                        showToast('💥 Залп из пушки Владивостокской крепости произведён!', 'amber', 5000);
                    } else if (user) {
                        showToast(`💥 @${user} пальнул из пушки Владивостокской крепости!`, 'amber', 4000);
                        this.appendChatMessage('Крепость', `💥 @${user} пальнул из музейной пушки!`);
                    }
                }
                break;
            }
            case 'error': {
                const errText = String(msg.message || 'Ошибка протокола');
                const op = String(msg.op || '');

                if (op === 'cannon_fire' || errText.includes('cannon') || errText.includes('fortress') || errText.includes('пушк')) {
                    GAME_STATE.isCannonFirePending = false;
                    showToast(`⚠️ Крепость: ${errText}`, 'amber');
                    break;
                }

                if (op === 'police_dialogue_choice' || errText.toLowerCase().includes('police encounter')) {
                    if (GAME_STATE.activePoliceEncounter) {
                        closeNpcDialogue({ force: true });
                    }
                    showToast(`⚠️ ${errText}`, 'amber');
                    break;
                }

                if (op === 'move' && (errText.includes('запрет') || errText.includes('полицией') || errText.includes('ДПС'))) {
                    if (GAME_STATE.inVehicle) {
                        toggleVehicleDrive(GAME_STATE.inVehicle, null, { force: true, silent: true, skipSnapshot: true });
                    }
                    showToast(`🚫 ${errText}`, 'red', 3500);
                    break;
                }

                if (errText.includes('unknown message type')) {
                    if (GAME_STATE.isCannonFirePending) {
                        GAME_STATE.isCannonFirePending = false;
                        showToast('⚠️ Сервер не поддерживает пушечный залп', 'amber');
                        break;
                    }
                    // Older server deployment does not support TypePing; fall back to move heartbeat silently
                    this.serverSupportsPing = false;
                    break;
                }
                showToast(`⚠️ Сервер: ${errText}`, 'amber');
                break;
            }
            case 'pong': {
                // Heartbeat response from server
                break;
            }
            case 'balance_update': {
                const res = applyBalanceUpdate(GAME_STATE, msg);
                if (res.updated) {
                    renderMoneyHUD(GAME_STATE.money);
                    if (res.delta < 0) {
                        showToast(`💸 Списано: -₽ ${Math.abs(res.delta).toLocaleString('ru-RU')}`, 'amber', 3000);
                    }
                }
                break;
            }
            case 'police_state': {
                const seq = Number(msg.sequence);
                if (Number.isFinite(seq) && (this.lastPoliceStateSequence || 0) > 0 && seq <= this.lastPoliceStateSequence) {
                    break;
                }
                if (Number.isFinite(seq)) {
                    this.lastPoliceStateSequence = seq;
                }
                replicatePoliceState(msg);
                if (this._awaitingReconnectBaseline) {
                    // Wait for autoservice_state before releasing reconnect barrier; fallback for older servers.
                    this.clearReconnectBaselineFallback();
                    this._reconnectBaselineFallbackTimer = setTimeout(() => {
                        this._reconnectBaselineFallbackTimer = null;
                        this.finishReconnectBaseline(true);
                    }, 500);
                }
                break;
            }
            case 'autoservice_state': {
                replicateAutoServiceState(msg);
                if (this._awaitingReconnectBaseline) {
                    this.finishReconnectBaseline(true);
                }
                break;
            }
            case 'service_repair_result': {
                if (msg.money !== undefined && msg.money !== null) {
                    GAME_STATE.money = Number(msg.money);
                    renderMoneyHUD(GAME_STATE.money);
                }
                const text = String(msg.message || (msg.accepted ? 'Автомобиль принят в Автосервис «Темп»' : 'Ремонт недоступен'));
                showToast(msg.accepted ? `🔧 ${text}` : `⚠️ ${text}`, msg.accepted ? 'emerald' : 'amber', 4000);
                if (msg.accepted && msg.car_id && GAME_STATE.inVehicle && GAME_STATE.inVehicle.id === msg.car_id) {
                    const car = GAME_STATE.inVehicle;
                    const hasServerExit = Number.isFinite(Number(msg.exit_x)) && Number.isFinite(Number(msg.exit_z));
                    const exitPos = hasServerExit
                        ? {
                            x: Number(msg.exit_x),
                            z: Number(msg.exit_z),
                            yaw: Number.isFinite(Number(msg.exit_yaw)) ? Number(msg.exit_yaw) : (car.yaw || 0)
                        }
                        : (msg.tow
                            ? { x: car.x + Math.cos(car.yaw || 0) * 2.8, z: car.z - Math.sin(car.yaw || 0) * 2.8, yaw: car.yaw || 0 }
                            : { x: 240, z: -135, yaw: Math.PI });
                    toggleVehicleDrive(car, null, { force: true, silent: true, skipSnapshot: true, exitPos });
                }
                break;
            }
            case 'police_encounter_start': {
                if (msg.target_user && GAME_STATE.username && String(msg.target_user) !== String(GAME_STATE.username)) {
                    break;
                }
                openPoliceEncounterModal(msg, (encId, optIdx) => this.sendPoliceDialogueChoice(encId, optIdx));
                break;
            }
            case 'police_encounter_result': {
                resolvePoliceEncounterModal(msg);
                break;
            }
            case 'police_fine_stop': {
                if (msg.target_user && GAME_STATE.username && String(msg.target_user) !== String(GAME_STATE.username)) {
                    break;
                }
                const seqRes = startPoliceFineSequenceState(GAME_STATE, msg);
                if (!seqRes.active) break;

                if (GAME_STATE.keys) {
                    GAME_STATE.keys.w = GAME_STATE.keys.a = GAME_STATE.keys.s = GAME_STATE.keys.d = GAME_STATE.keys.shift = GAME_STATE.keys.space = GAME_STATE.keys.handbrake = false;
                }
                if (GAME_STATE.joystickVector) {
                    GAME_STATE.joystickVector.x = 0;
                    GAME_STATE.joystickVector.y = 0;
                }
                GAME_STATE.joystickSprint = false;

                if (GAME_STATE.inVehicle) {
                    toggleVehicleDrive(GAME_STATE.inVehicle, null, {
                        force: true,
                        silent: true,
                        skipSnapshot: true,
                        exitPos: { x: msg.exit_x, z: msg.exit_z, yaw: msg.exit_yaw }
                    });
                } else if (Number.isFinite(Number(msg.exit_x)) && Number.isFinite(Number(msg.exit_z)) && Player && Player.position) {
                    const ex = Number(msg.exit_x);
                    const ez = Number(msg.exit_z);
                    if (typeof Player.position.set === 'function') {
                        Player.position.set(ex, 0, ez);
                    } else {
                        Player.position.x = ex;
                        Player.position.y = 0;
                        Player.position.z = ez;
                    }
                    if (Player.velocity) {
                        if (typeof Player.velocity.set === 'function') Player.velocity.set(0, 0, 0);
                        else { Player.velocity.x = 0; Player.velocity.y = 0; Player.velocity.z = 0; }
                    }
                    if (Number.isFinite(Number(msg.exit_yaw))) {
                        Player.rotationY = Number(msg.exit_yaw);
                    }
                    if (Player.group) {
                        Player.group.visible = true;
                        if (Player.group.position && typeof Player.group.position.set === 'function') {
                            Player.group.position.set(ex, 0, ez);
                        }
                        if (Player.group.rotation) {
                            Player.group.rotation.y = Player.rotationY || 0;
                        }
                    }
                }

                if (typeof document !== 'undefined') {
                    const camLabel = document.getElementById('cam-mode-label');
                    if (camLabel) camLabel.textContent = 'Камера: ДПС (Вид сверху)';
                }
                updatePolicePursuitBanner(false);
                SoundManager.stopPoliceSiren?.();
                if (msg.stage === 'approaching') {
                    SoundManager.ensureInit?.();
                    SoundManager.playPoliceChime?.('stop');
                    showToast('🚔 Вас остановил патруль ДПС! Выйдите из машины и дождитесь инспектора.', 'red', 4500);
                }
                break;
            }
            case 'police_chase': {
                const chaseRes = applyPoliceChaseEvent(GAME_STATE, msg);
                if (chaseRes.isLocalTarget) {
                    renderMoneyHUD(GAME_STATE.money);
                    updatePolicePursuitBanner(chaseRes.chased);
                    if (chaseRes.status === 'started') {
                        if (msg.reason === 'collision') {
                            showToast('🚨 Столкновение с патрулём! Полиция начала погоню!', 'amber', 3500);
                        } else {
                            showToast('🚨 Полиция начала погоню! Сбавьте скорость (<= 40 км/ч) или остановитесь.', 'amber', 3500);
                        }
                    } else if (chaseRes.status === 'stopped') {
                        if (!chaseRes.chased) SoundManager.stopPoliceSiren?.();
                        if (Number(msg.fine) > 0) {
                            SoundManager.playPoliceChime?.('fine');
                            triggerCameraShake(1.0);
                            showToast(`🚨 ДПС остановили вас! Штраф: -₽ ${Math.abs(Number(msg.fine)).toLocaleString('ru-RU')}`, 'amber', 4000);
                        }
                    } else if (chaseRes.status === 'evaded') {
                        if (!chaseRes.chased) SoundManager.stopPoliceSiren?.();
                        if (msg.reason === 'target_exited') {
                            showToast('🏃 Вы выскочили из машины! Поблизости могут быть пешие полицейские!', 'amber', 4000);
                        } else {
                            SoundManager.playPoliceChime?.('evade');
                            showToast('🚓 Вы ушли от погони ДПС!', 'emerald', 3000);
                        }
                    }
                }
                break;
            }
            case 'vehicle_impulse': {
                if (msg.target_user && GAME_STATE.username && String(msg.target_user) !== String(GAME_STATE.username)) {
                    break;
                }
                const seq = Number(msg.sequence);
                if (Number.isFinite(seq) && (this.lastVehicleImpulseSequence || 0) > 0 && seq <= this.lastVehicleImpulseSequence) {
                    break;
                }
                if (Number.isFinite(seq)) {
                    this.lastVehicleImpulseSequence = seq;
                }
                let targetCar = (GAME_STATE.inVehicle && GAME_STATE.inVehicle.id === msg.car_id)
                    ? GAME_STATE.inVehicle
                    : null;
                if (!targetCar && Array.isArray(World.vehicles)) {
                    targetCar = World.vehicles.find(v => v.id === msg.car_id && !v.remoteDriver) || null;
                }
                if (targetCar) {
                    const pcar = GAME_STATE.policeCars?.get(msg.police_car_id);
                    if (pcar?._initialized && pcar.snapshotBuffer?.samples?.length > 0 &&
                        getMinVehicleCircleGap(targetCar, pcar) > 0.35) {
                        targetCar._pendingServerPoliceImpulse = { msg, expiresAt: Date.now() + 220 };
                        break;
                    }
                    const impRes = applyVehicleImpulse(targetCar, msg);
                    const dvMag = Math.hypot(impRes.dvx || 0, impRes.dvz || 0);
                    if (impRes.applied && dvMag > 2.0) {
                        SoundManager.playCrashSound?.(Math.min(35, dvMag * 1.5));
                        triggerCameraShake(0.9);
                    }
                }
                break;
            }
        }
    },

    hashColor(username) {
        return hashUsernameColor(username);
    },

    getOrCreateRemotePlayer(username) {
        if (this.remotePlayers.has(username)) {
            return this.remotePlayers.get(username);
        }

        const accentHex = this.hashColor(username);
        const accentColorInt = parseInt(accentHex.replace('#', '0x'), 16);

        let group, head, leftArm, rightArm, leftLeg, rightLeg;
        let tagWrapper = null;
        let speechBubble = null;

        if (typeof THREE !== 'undefined' && World.scene) {
            group = ModelLoader.instantiate('models/player.glb', () => ModelBuilders.player(username, accentHex));
            group.position.set(0, 0, 18);
            group.rotation.order = 'YXZ';

            const shirtTex = TextureFactory.createCustomShirtTexture(username, accentHex);
            const torso = group.getObjectByName ? group.getObjectByName('torso') : null;
            if (torso && torso.material) {
                if (torso.material.map && torso.material.map.flipY === false) {
                    shirtTex.flipY = false;
                }
                torso.material = torso.material.clone();
                torso.material.map = shirtTex;
                torso.material.needsUpdate = true;
            }
            ['capCrown', 'capVisor', 'leftLeg_shoe', 'rightLeg_shoe'].forEach(nodeName => {
                const n = group.getObjectByName ? group.getObjectByName(nodeName) : null;
                if (n && n.material) {
                    n.material = n.material.clone();
                    n.material.color.setHex(accentColorInt);
                }
            });

            head = (group.getObjectByName && group.getObjectByName('head')) || new THREE.Group();
            leftArm = (group.getObjectByName && group.getObjectByName('leftArm')) || new THREE.Group();
            rightArm = (group.getObjectByName && group.getObjectByName('rightArm')) || new THREE.Group();
            leftLeg = (group.getObjectByName && group.getObjectByName('leftLeg')) || new THREE.Group();
            rightLeg = (group.getObjectByName && group.getObjectByName('rightLeg')) || new THREE.Group();

            World.scene.add(group);
        } else {
            // Headless stub for unit tests without Three.js
            head = { rotation: { x: 0, y: 0, z: 0 } };
            group = {
                visible: true,
                position: {
                    x: 0, y: 0, z: 18,
                    set(x, y, z) { this.x = x; this.y = y; this.z = z; },
                    copy(p) { this.x = p.x; this.y = p.y; this.z = p.z; }
                },
                rotation: { y: 0 }
            };
            leftArm = { rotation: { x: 0 } };
            rightArm = { rotation: { x: 0 } };
            leftLeg = { rotation: { x: 0 } };
            rightLeg = { rotation: { x: 0 } };
        }

        if (typeof document !== 'undefined') {
            const labelsContainer = document.getElementById('remote-players-labels-container');
            tagWrapper = document.createElement('div');
            tagWrapper.className = 'absolute top-0 left-0 -translate-x-1/2 -translate-y-full transition-opacity duration-150 flex flex-col items-center';

            const badge = document.createElement('div');
            badge.className = 'bg-slate-950/85 border border-emerald-400/60 px-2.5 py-0.5 rounded-full shadow-lg flex items-center gap-1.5';
            const dot = document.createElement('span');
            dot.className = 'w-2 h-2 rounded-full bg-emerald-400';
            const nameSpan = document.createElement('span');
            nameSpan.className = 'font-mono-code font-bold text-xs text-white tracking-tight';
            nameSpan.textContent = '@' + username;
            badge.appendChild(dot);
            badge.appendChild(nameSpan);

            speechBubble = document.createElement('div');
            speechBubble.className = 'hidden mt-1 bg-white text-slate-900 font-bold text-xs px-2.5 py-1 rounded-lg shadow-md max-w-[220px] text-center break-words';

            tagWrapper.appendChild(badge);
            tagWrapper.appendChild(speechBubble);
            if (labelsContainer) labelsContainer.appendChild(tagWrapper);
        }

        const rp = {
            username,
            accentHex,
            group,
            head,
            leftArm,
            rightArm,
            leftLeg,
            rightLeg,
            tagWrapper,
            speechBubble,
            lastSpeechText: '',
            mode: 'pedestrian',
            carId: null,
            anim: 'idle',
            swimBlend: 0,
            swimCycle: 0,
            walkCycle: 0,
            renderPosition: { x: 0, y: 0, z: 18 },
            target: {
                x: 0,
                y: 0,
                z: 18,
                vx: 0,
                vz: 0,
                yaw: Math.PI,
                timestamp: performance.now()
            },
            applyNetworkMove(msg) {
                const now = performance.now();
                const vehicles = World.vehicles;
                if (msg.mode === 'driving' && msg.car_id) {
                    if (this.carId && this.carId !== msg.car_id) {
                        const prevCar = vehicles.find(v => v.id === this.carId);
                        if (prevCar && prevCar.remoteDriver === this.username) {
                            prevCar.remoteDriver = null;
                            prevCar.netTarget = null;
                            prevCar.snapshotBuffer = null;
                            prevCar.vx = prevCar.vz = prevCar.yawRate = prevCar.speed = 0;
                            prevCar.isAwake = false;
                            resetVehiclePose(prevCar);
                        }
                    }
                    this.mode = 'driving';
                    this.carId = String(msg.car_id);
                    this.group.visible = false;

                    const car = vehicles.find(v => v.id === this.carId);
                    if (car) {
                        if (GAME_STATE.inVehicle === car && this.username !== GAME_STATE.username) {
                            showToast(`⚠️ Машина занята игроком @${this.username}!`, 'amber');
                            toggleVehicleDrive(car, (force) => MultiplayerClient.sendMoveSnapshot(force), { force: true });
                        }
                        if (car.remoteDriver !== this.username || !car.snapshotBuffer) {
                            car.snapshotBuffer = new VehicleSnapshotBuffer();
                        }
                        if (!car.snapshotBuffer.push(msg, now)) return;
                        car.remoteDriver = this.username;
                        applyVehicleDents(car, msg.dents);
                        car.netTarget = {
                            x: Number(msg.x) || 0,
                            y: (msg.y !== undefined && Number.isFinite(Number(msg.y)))
                                ? Number(msg.y)
                                : ((car.spawnY !== undefined && Number.isFinite(car.spawnY)) ? car.spawnY : 0.02),
                            z: Number(msg.z) || 0,
                            speed: Number(msg.speed) || 0,
                            yaw: Number(msg.yaw) || 0,
                            drift: Boolean(msg.drift),
                            lights: msg.lights !== undefined ? Boolean(msg.lights) : true,
                            timestamp: now
                        };
                        this.target.x = car.netTarget.x;
                        this.target.y = car.netTarget.y;
                        this.target.z = car.netTarget.z;
                    }
                } else {
                    if (this.carId) {
                        const prevCar = vehicles.find(v => v.id === this.carId);
                        if (prevCar && prevCar.remoteDriver === this.username) {
                            prevCar.remoteDriver = null;
                            prevCar.netTarget = null;
                            prevCar.snapshotBuffer = null;
                            prevCar.vx = prevCar.vz = prevCar.yawRate = prevCar.speed = 0;
                            prevCar.isAwake = false;
                            resetVehiclePose(prevCar);
                        }
                        this.carId = null;
                    }
                    const wasHidden = !this.group.visible;
                    this.mode = 'pedestrian';
                    this.group.visible = true;
                    this.anim = ['idle', 'walk', 'run', 'jump', 'swim', 'emote'].includes(msg.anim) ? msg.anim : 'idle';
                    this.target.x = Number(msg.x) || 0;
                    this.target.y = Number(msg.y) || 0;
                    this.target.z = Number(msg.z) || 0;
                    this.target.vx = Number(msg.vx) || 0;
                    this.target.vz = Number(msg.vz) || 0;
                    this.target.yaw = Number(msg.yaw) || 0;
                    this.target.timestamp = now;

                    if (wasHidden) {
                        this.group.position.set(this.target.x, this.target.y, this.target.z);
                        this.renderPosition = { x: this.target.x, y: this.target.y, z: this.target.z };
                        this.group.rotation.y = this.target.yaw;
                    }
                }
            },
            triggerSpeech(text) {
                this.lastSpeechText = text;
                if (!this.speechBubble) return;
                this.speechBubble.textContent = text;
                this.speechBubble.classList.remove('hidden');
                clearTimeout(this.speechBubble._timer);
                this.speechBubble._timer = setTimeout(() => {
                    this.speechBubble.classList.add('hidden');
                }, 4200);
            },
            update(dt) {
                const vehicles = World.vehicles;
                if (this.mode === 'driving' && this.carId) {
                    const car = vehicles.find(v => v.id === this.carId);
                    if (car) {
                        this.group.position.copy(car.group.position);
                    }
                    return;
                }

                const ageSec = Math.min(0.25, (performance.now() - this.target.timestamp) / 1000);
                const pBounds = World.worldMap?.bounds?.player || { minX: MIN_SWIM_X, maxX: 294, minZ: -170, maxZ: 170 };
                const minXBound = pBounds.minX ?? MIN_SWIM_X;
                const predX = Math.max(minXBound, Math.min(pBounds.maxX, this.target.x + this.target.vx * ageSec));
                const predZ = Math.max(pBounds.minZ, Math.min(pBounds.maxZ, this.target.z + this.target.vz * ageSec));

                this.renderPosition.x += (predX - this.renderPosition.x) * Math.min(1, dt * 14);
                this.renderPosition.y += (this.target.y - this.renderPosition.y) * Math.min(1, dt * 14);
                this.renderPosition.z += (predZ - this.renderPosition.z) * Math.min(1, dt * 14);

                let yawDiff = this.target.yaw - this.group.rotation.y;
                yawDiff = Math.atan2(Math.sin(yawDiff), Math.cos(yawDiff));
                this.group.rotation.y += yawDiff * Math.min(1, dt * 14);

                const supportY = PhysicsEngine.getSupportHeightAt(this.target.x, this.target.z, this.target.y, 0.42, vehicles);
                const waterDepth = getWaterDepthAt(this.target.x, this.target.z);
                const onPier = supportY > SEA_SURFACE_Y + 0.5 && this.target.y >= supportY - 0.15;
                const inWater = !onPier && this.target.y <= SEA_SURFACE_Y + 0.35 && waterDepth > 0;
                const targetSwim = !inWater || waterDepth <= 1.1 ? 0
                    : waterDepth >= 1.6 ? 1 : (waterDepth - 1.1) / 0.5;
                this.swimBlend += (targetSwim - this.swimBlend) * Math.min(1, dt * 5.0);
                if (Math.abs(targetSwim - this.swimBlend) < 0.002) this.swimBlend = targetSwim;
                const pronePitch = 1.35 * this.swimBlend;
                const torsoY = 1.15;
                const pitchCos = Math.cos(pronePitch);
                const pitchSin = Math.sin(pronePitch);
                const forwardX = Math.sin(this.group.rotation.y);
                const forwardZ = Math.cos(this.group.rotation.y);
                this.group.position.set(this.renderPosition.x - forwardX * (torsoY * pitchSin), this.renderPosition.y + torsoY * (1 - pitchCos), this.renderPosition.z - forwardZ * (torsoY * pitchSin));
                this.group.rotation.x = pronePitch;
                this.head.rotation.x = -0.42 * this.swimBlend;

                if (this.anim === 'emote' && this.swimBlend === 0) {
                    const t = performance.now() * 0.012;
                    this.leftArm.rotation.x = Math.PI * 0.75 + Math.sin(t) * 0.5;
                    this.rightArm.rotation.x = Math.PI * 0.75 + Math.cos(t) * 0.5;
                    this.leftLeg.rotation.x = Math.sin(t) * 0.35;
                    this.rightLeg.rotation.x = -Math.sin(t) * 0.35;
                } else if (this.anim === 'jump' && !inWater && this.swimBlend < 0.05) {
                    this.leftArm.rotation.x = -0.6;
                    this.rightArm.rotation.x = -0.6;
                    this.leftLeg.rotation.x = 0.4;
                    this.rightLeg.rotation.x = -0.3;
                    this.leftArm.rotation.z = this.rightArm.rotation.z = 0;
                    this.leftLeg.rotation.z = this.rightLeg.rotation.z = 0;
                } else {
                    let baseLegX = 0;
                    let baseArmX = 0;
                    if (this.anim === 'run' || this.anim === 'walk') {
                        const isRun = this.anim === 'run';
                        this.walkCycle += dt * (isRun ? 15 : 9.5);
                        const swing = Math.sin(this.walkCycle) * (isRun ? 0.85 : 0.55);
                        baseLegX = swing;
                        baseArmX = -swing * 0.8;
                    } else {
                        baseArmX = Math.sin(performance.now() * 0.003) * 0.04;
                        baseLegX = 0;
                    }

                    if (this.swimBlend > 0) {
                        this.swimCycle += dt * (Math.hypot(this.target.vx, this.target.vz) > 0.01 ? 4.0 : 2.2);
                        const sweep = Math.sin(this.swimCycle);
                        const kick = Math.sin(this.swimCycle + Math.PI / 2);
                        const blend = this.swimBlend;
                        const swimArmX = -0.55 + sweep * 0.4;
                        const swimLegX = 0.2 + kick * 0.3;
                        this.leftArm.rotation.x = baseArmX * (1 - blend) + swimArmX * blend;
                        this.rightArm.rotation.x = (-baseArmX) * (1 - blend) + swimArmX * blend;
                        this.leftLeg.rotation.x = baseLegX * (1 - blend) + swimLegX * blend;
                        this.rightLeg.rotation.x = (-baseLegX) * (1 - blend) + swimLegX * blend;
                        this.leftArm.rotation.z = (0.35 + sweep * 0.35) * blend;
                        this.rightArm.rotation.z = -this.leftArm.rotation.z;
                        this.leftLeg.rotation.z = (0.2 + kick * 0.2) * blend;
                        this.rightLeg.rotation.z = -this.leftLeg.rotation.z;
                    } else {
                        this.leftArm.rotation.x = baseArmX;
                        this.rightArm.rotation.x = -baseArmX;
                        this.leftLeg.rotation.x = baseLegX;
                        this.rightLeg.rotation.x = -baseLegX;
                        this.leftArm.rotation.z = this.rightArm.rotation.z = 0;
                        this.leftLeg.rotation.z = this.rightLeg.rotation.z = 0;
                    }
                }
            }
        };

        this.remotePlayers.set(username, rp);
        this.updateOnlineRosterUI();
        return rp;
    },

    removeRemotePlayer(username) {
        const rp = this.remotePlayers.get(username);
        if (!rp) return;
        if (rp.carId) {
            const car = World.vehicles.find(v => v.id === rp.carId);
            if (car && car.remoteDriver === username) {
                car.remoteDriver = null;
                car.netTarget = null;
                car.snapshotBuffer = null;
                car.vx = car.vz = car.yawRate = car.speed = 0;
                car.isAwake = false;
                car.isDrifting = false;
                car.tractionLoss = 0;
                resetVehiclePose(car);
            }
        }
        if (rp.group) {
            if (World.scene && typeof World.scene.remove === 'function') {
                World.scene.remove(rp.group);
            }
            if (typeof rp.group.traverse === 'function') {
                rp.group.traverse(child => {
                    if (child.geometry && typeof child.geometry.dispose === 'function') {
                        child.geometry.dispose();
                    }
                    if (child.material) {
                        if (Array.isArray(child.material)) {
                            child.material.forEach(mat => {
                                if (mat.map && typeof mat.map.dispose === 'function') mat.map.dispose();
                                if (typeof mat.dispose === 'function') mat.dispose();
                            });
                        } else {
                            if (child.material.map && typeof child.material.map.dispose === 'function') {
                                child.material.map.dispose();
                            }
                            if (typeof child.material.dispose === 'function') {
                                child.material.dispose();
                            }
                        }
                    }
                });
            }
        }
        if (rp.tagWrapper) rp.tagWrapper.remove();
        this.remotePlayers.delete(username);
    },

    updateOnlineRosterUI() {
        if (typeof document === 'undefined') return;
        const count = Math.max(1, this.onlineUsers.size);
        const badge = document.getElementById('online-count-badge');
        const mobileBadge = document.getElementById('online-count-mobile');
        if (badge) badge.textContent = String(count);
        if (mobileBadge) mobileBadge.textContent = String(count);

        const bar = document.getElementById('mp-online-users-bar');
        if (!bar) return;
        const users = Array.from(this.onlineUsers);
        const rosterKey = `${GAME_STATE.username || ''}::${users.join(',')}`;
        if (this._lastRenderedRosterKey === rosterKey && bar.childElementCount === users.length) return;
        this._lastRenderedRosterKey = rosterKey;
        bar.innerHTML = '';
        users.forEach(user => {
            const chip = document.createElement('button');
            chip.type = 'button';
            const isMe = user === GAME_STATE.username;
            chip.className = isMe
                ? 'bg-sky-500/25 border border-sky-400/50 text-sky-200 px-2 py-0.5 rounded-full text-[10px] font-mono-code font-bold shrink-0'
                : 'bg-slate-800/90 hover:bg-slate-700 border border-emerald-400/40 text-emerald-300 px-2 py-0.5 rounded-full text-[10px] font-mono-code font-bold shrink-0';
            chip.textContent = '@' + user;
            if (!isMe) {
                chip.title = `Упомянуть @${user} в чате`;
                chip.addEventListener('click', () => {
                    const input = document.getElementById('mp-chat-input');
                    this.showChat(true);
                    if (input) {
                        if (!input.value.startsWith(`@${user} `)) {
                            input.value = `@${user} ` + input.value;
                        }
                        input.focus();
                    }
                });
            }
            bar.appendChild(chip);
        });
    },

    appendChatMessage(sender, text) {
        if (typeof document === 'undefined') return;
        this.showChat(false);
        const list = document.getElementById('mp-chat-messages');
        if (!list) return;
        const row = document.createElement('div');
        row.className = 'leading-relaxed break-words';

        const nameEl = document.createElement('span');
        nameEl.className = sender === GAME_STATE.username
            ? 'font-mono-code font-bold text-sky-400 mr-1'
            : 'font-mono-code font-bold text-emerald-400 mr-1';
        nameEl.textContent = `@${sender}:`;

        const textEl = document.createElement('span');
        textEl.className = 'text-slate-100';
        textEl.textContent = text;

        row.appendChild(nameEl);
        row.appendChild(textEl);
        list.appendChild(row);
        while (list.children.length > 60) {
            list.removeChild(list.firstChild);
        }
        list.scrollTop = list.scrollHeight;
    },

    appendChatSystemMessage(text) {
        if (typeof document === 'undefined') return;
        this.showChat(false);
        const list = document.getElementById('mp-chat-messages');
        if (!list) return;
        const row = document.createElement('div');
        row.className = 'text-[11px] sm:text-xs font-mono-code text-amber-300/90 leading-relaxed';
        row.textContent = text;
        list.appendChild(row);
        list.scrollTop = list.scrollHeight;
    },

    sendChat(text) {
        const trimmed = String(text || '').trim().slice(0, 500);
        if (!trimmed) return;

        if (this.isLocalBridge) {
            const outMsg = {
                username: GAME_STATE.username,
                type: 'chat',
                from: GAME_STATE.username,
                text: trimmed
            };
            const encoded = MsgPackCodec.encode(outMsg);
            if (this.broadcastChannel) {
                this.broadcastChannel.postMessage(encoded);
            }
            this.handleServerMessage(MsgPackCodec.decode(encoded));
            GAME_STATE.lastActiveEventAt = performance.now();
            return;
        }

        if (!this.ws || this.ws.readyState !== 1) return;
        const payload = {
            type: 'chat',
            text: trimmed
        };
        this.safeSend(MsgPackCodec.encode(payload));
        GAME_STATE.lastActiveEventAt = performance.now();
    },

    sendCannonFire() {
        if (this.isLocalBridge) {
            const outMsg = {
                type: 'cannon_shot',
                user: GAME_STATE.username,
                reason: 'fortress'
            };
            const encoded = MsgPackCodec.encode(outMsg);
            if (this.broadcastChannel) {
                this.broadcastChannel.postMessage(encoded);
            }
            this.handleServerMessage(MsgPackCodec.decode(encoded));
            GAME_STATE.lastActiveEventAt = performance.now();
            return;
        }

        if (!this.ws || this.ws.readyState !== 1) {
            GAME_STATE.isCannonFirePending = false;
            showToast('⚠️ Нет соединения с сервером', 'amber');
            return;
        }

        // Flush current position so server receives accurate coordinates
        this.sendMoveSnapshot(true);

        const payload = {
            type: 'cannon_fire'
        };
        const ok = this.safeSend(MsgPackCodec.encode(payload));
        if (!ok) {
            GAME_STATE.isCannonFirePending = false;
        }
        GAME_STATE.lastActiveEventAt = performance.now();
    },

    sendPoliceDialogueChoice(encounterId, optionIndex) {
        if (!encounterId || typeof encounterId !== 'string') return false;
        const optIdx = Number(optionIndex);
        if (!Number.isInteger(optIdx) || optIdx < 0 || optIdx > 15) return false;

        const enc = GAME_STATE.activePoliceEncounter;
        if (enc && enc.encounter_id === encounterId && (enc.stage === 'pending' || enc.stage === 'resolved')) {
            return false;
        }

        if (!this.ws || this.ws.readyState !== 1) {
            showToast('⚠️ Нет соединения с сервером', 'amber');
            return false;
        }

        if (enc && enc.encounter_id === encounterId) {
            enc.stage = 'pending';
        }
        const ok = this.safeSend(MsgPackCodec.encode({
            type: 'police_dialogue_choice',
            encounter_id: encounterId,
            option_index: optIdx
        }));
        if (!ok && enc && enc.encounter_id === encounterId) {
            enc.stage = 'opening';
            return false;
        }
        GAME_STATE.lastActiveEventAt = performance.now();
        return ok;
    },

    getLocalPedestrianAnim() {
        return computePedestrianAnim({
            emoteTimer: Player.emoteTimer,
            isGrounded: Player.isGrounded,
            isSwimming: Boolean(Player.isSwimming),
            vx: Player.velocity ? Player.velocity.x : 0,
            vz: Player.velocity ? Player.velocity.z : 0
        });
    },

    sendServiceRepairRequest(carId, tow = false) {
        if (!GAME_STATE.isConnected) {
            showToast('⚠️ Нет соединения с сервером', 'amber');
            return false;
        }
        if (!this.ws || this.ws.readyState !== 1) return false;
        this.safeSend(MsgPackCodec.encode({
            type: 'service_repair_request',
            car_id: String(carId || ''),
            tow: Boolean(tow)
        }));
        return true;
    },

    sendMoveSnapshot(force = false) {
        if (this._awaitingReconnectBaseline) return;
        if (!GAME_STATE.isConnected) return;
        if (!this.isLocalBridge && (!this.ws || this.ws.readyState !== 1)) return;
        if (!Player.position || !Player.velocity) return;

        const now = performance.now();
        const heartbeatDue = (now - GAME_STATE.lastPacketSentAt) >= 15000;
        if (!force && !heartbeatDue && now - GAME_STATE.lastPacketSentAt < this.sendIntervalMs) return;

        if (GAME_STATE.inVehicle) {
            const car = GAME_STATE.inVehicle;
            const isBoostActive = Boolean(GAME_STATE.keys.shift || GAME_STATE.joystickSprint);
            const isDrifting = (car.isDrifting !== undefined) ? Boolean(car.isDrifting) : (Math.abs(car.speed) > 7.5 && (GAME_STATE.keys.space || GAME_STATE.keys.handbrake || isBoostActive));

            const state = {
                type: 'move',
                mode: 'driving',
                car_id: car.id,
                x: Number((car.x ?? car.group.position.x).toFixed(3)),
                y: Number((car.y ?? car.group.position.y).toFixed(3)),
                z: Number((car.z ?? car.group.position.z).toFixed(3)),
                speed: Number(car.speed.toFixed(2)),
                vx: car.vx || 0,
                vz: car.vz || 0,
                yaw_rate: car.yawRate || 0,
                yaw: Number((car.yaw ?? car.group.rotation.y).toFixed(3)),
                drift: Boolean(isDrifting),
                lights: Boolean(GAME_STATE.headlightsOn)
            };
            const dents = serializeDents(car.dents);
            if (dents) state.dents = dents;

            const prevDents = this.lastSentState ? this.lastSentState.dents : undefined;
            const dentsChanged = !dentsEqual(prevDents, dents);

            const changed = force || heartbeatDue || !this.lastSentState ||
                this.lastSentState.mode !== 'driving' ||
                Math.abs(this.lastSentState.x - state.x) > 0.02 ||
                Math.abs(this.lastSentState.z - state.z) > 0.02 ||
                Math.abs(this.lastSentState.yaw - state.yaw) > 0.015 ||
                Math.abs((this.lastSentState.vx || 0) - state.vx) > 0.05 ||
                Math.abs((this.lastSentState.vz || 0) - state.vz) > 0.05 ||
                Math.abs((this.lastSentState.yaw_rate || 0) - state.yaw_rate) > 0.01 ||
                this.lastSentState.lights !== state.lights ||
                this.lastSentState.drift !== state.drift ||
                dentsChanged;

            if (changed) {
                if (this.isLocalBridge) {
                    if (this.broadcastChannel) {
                        this.broadcastChannel.postMessage(MsgPackCodec.encode({ ...state, username: GAME_STATE.username }));
                    }
                } else {
                    this.safeSend(MsgPackCodec.encode(state));
                }
                this.lastSentState = state;
                GAME_STATE.lastPacketSentAt = now;
                GAME_STATE.lastActiveEventAt = now;
            }
        } else {
            const anim = this.getLocalPedestrianAnim();
            const state = {
                type: 'move',
                mode: 'pedestrian',
                x: Number(Player.position.x.toFixed(3)),
                y: Number(Player.position.y.toFixed(3)),
                z: Number(Player.position.z.toFixed(3)),
                vx: Number(Player.velocity.x.toFixed(2)),
                vz: Number(Player.velocity.z.toFixed(2)),
                yaw: Number(Player.rotationY.toFixed(3)),
                anim: anim
            };

            const changed = force || heartbeatDue || !this.lastSentState ||
                this.lastSentState.mode !== 'pedestrian' ||
                this.lastSentState.anim !== state.anim ||
                Math.abs(this.lastSentState.x - state.x) > 0.02 ||
                Math.abs(this.lastSentState.y - state.y) > 0.02 ||
                Math.abs(this.lastSentState.z - state.z) > 0.02 ||
                Math.abs((this.lastSentState.vx || 0) - state.vx) > 0.05 ||
                Math.abs((this.lastSentState.vz || 0) - state.vz) > 0.05 ||
                Math.abs(this.lastSentState.yaw - state.yaw) > 0.02;

            if (changed) {
                if (this.isLocalBridge) {
                    if (this.broadcastChannel) {
                        this.broadcastChannel.postMessage(MsgPackCodec.encode({ ...state, username: GAME_STATE.username }));
                    }
                } else {
                    this.safeSend(MsgPackCodec.encode(state));
                }
                this.lastSentState = state;
                GAME_STATE.lastPacketSentAt = now;
                GAME_STATE.lastActiveEventAt = now;
            }
        }
    },

    update(dt) {
        this.sendMoveSnapshot(false);
        this.remotePlayers.forEach(rp => rp.update(dt));
    }
};

export function showChatBox(focusInput = false) {
    MultiplayerClient.showChat(focusInput);
}

export function hideChatBox() {
    MultiplayerClient.hideChat();
}

export function scheduleChatAutoHide(delayMs = 5000) {
    MultiplayerClient.scheduleChatAutoHide(delayMs);
}
