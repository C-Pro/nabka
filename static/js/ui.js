import {
    GAME_STATE,
    applyPOICompletion,
    startNpcDialogueSession,
    advanceNpcDialogue,
    resolveZoneName,
    startPoliceEncounterState,
    resolvePoliceEncounterState,
    clearPoliceEncounterState,
    endPoliceFineSequenceState,
    getVehicleBanRemainingSec
} from './state.js';
import { SoundManager } from './audio.js';
import { getQuestById, canAcceptQuest, acceptQuest, consumeAbility, hasQuestAbility, isQuestCompleted } from './quests.js';
import { triggerCameraShake } from './camera-effects.js';
import { MultiplayerClient } from './network.js';
import { clearMovementInput } from './input.js';
import { Player } from './entities.js';
import { AUTOSERVICE_BAY, getVehicleRepairQuote } from './vehicle-damage.js';
import { World } from './world.js';

export function substitutePlayerMentions(text, username = (typeof GAME_STATE !== 'undefined' ? GAME_STATE.username : 'Игрок')) {
    if (!text) return '';
    const user = username || (typeof GAME_STATE !== 'undefined' ? GAME_STATE.username : 'Игрок');
    return String(text)
        .replaceAll('@cpro29a', '@' + user)
        .replaceAll('cpro29a', user)
        .replaceAll('@{username}', '@' + user)
        .replaceAll('{username}', user);
}

export function showToast(text, theme = 'sky', durationMs = 1000) {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('toast-container');
    if (!container) return;

    // Enforce limit of max 5 toasts on screen at a time (evict oldest)
    const MAX_TOASTS = 5;
    while (container.children.length >= MAX_TOASTS) {
        const oldest = container.firstElementChild;
        if (oldest._dismissTimer) clearTimeout(oldest._dismissTimer);
        if (oldest._removeTimer) clearTimeout(oldest._removeTimer);
        oldest.remove();
    }

    const toast = document.createElement('div');
    const borderColors = {
        sky: 'border-sky-400 text-sky-200',
        amber: 'border-amber-400 text-amber-200',
        emerald: 'border-emerald-400 text-emerald-200'
    };
    toast.className = `hud-glass px-4 py-2 rounded-xl border-l-4 ${borderColors[theme] || borderColors.sky} text-xs sm:text-sm font-bold shadow-2xl transition-all duration-300`;
    toast.textContent = substitutePlayerMentions(text);
    container.appendChild(toast);

    toast._dismissTimer = setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(-8px)';
        toast._removeTimer = setTimeout(() => toast.remove(), 300);
    }, durationMs);
}

// Wire SoundManager toast callback
SoundManager.onToast = showToast;

export function triggerPlayerSpeech(text) {
    if (typeof document === 'undefined') return;
    const bubble = document.getElementById('player-speech-bubble');
    if (!bubble) return;
    bubble.textContent = substitutePlayerMentions(text);
    bubble.classList.remove('hidden');
    clearTimeout(bubble._timer);
    bubble._timer = setTimeout(() => bubble.classList.add('hidden'), 3800);
}

export function renderStars() {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('wanted-stars');
    if (!container) return;
    container.innerHTML = '';
    for (let i = 1; i <= 5; i++) {
        const star = document.createElement('i');
        star.className = `fa-solid fa-star ${i <= GAME_STATE.stars ? 'text-amber-400' : 'text-slate-600/70'}`;
        container.appendChild(star);
    }
}

export function formatRubles(amount) {
    const n = Number(amount);
    const safe = Number.isFinite(n) ? n : 0;
    const absStr = Math.abs(safe).toLocaleString('ru-RU');
    return safe < 0 ? `-₽ ${absStr}` : `₽ ${absStr}`;
}

export function renderMoneyHUD(amount = GAME_STATE.money) {
    if (typeof document === 'undefined') return;
    const moneyEl = document.getElementById('hud-money');
    if (!moneyEl) return;
    const n = Number(amount);
    const safe = Number.isFinite(n) ? n : 0;
    moneyEl.textContent = formatRubles(safe);
    if (moneyEl.classList) {
        if (safe < 0) {
            moneyEl.classList.remove('text-emerald-400');
            moneyEl.classList.add('text-rose-400');
        } else {
            moneyEl.classList.remove('text-rose-400');
            moneyEl.classList.add('text-emerald-400');
        }
    }
}

export function updatePolicePursuitBanner(isChased, text = null) {
    if (typeof document === 'undefined') return;
    const banner = document.getElementById('police-pursuit-banner');
    if (!banner) return;
    if (banner.classList) {
        banner.classList.toggle('hidden', !isChased);
    }
    if (text !== null && text !== undefined) {
        const textEl = document.getElementById('police-pursuit-text');
        if (textEl) textEl.textContent = String(text);
    }
}

export function completePOI(poiId, message, cashReward) {
    SoundManager.playActionSound('cash');
    const res = applyPOICompletion(GAME_STATE, poiId, cashReward);

    if (typeof document !== 'undefined') {
        renderMoneyHUD(GAME_STATE.money);

        if (res.isNew) {
            const questProgressEl = document.getElementById('quest-progress');
            if (questProgressEl) {
                questProgressEl.textContent = `${res.count} / ${GAME_STATE.totalPOIs}`;
            }
            renderStars();
        }
    }
    showToast(`${message} (+₽${cashReward})`, 'amber');
}

export function openNpcDialogue(npc, playerPos) {
    if ((GAME_STATE.activePoliceEncounter && GAME_STATE.activePoliceEncounter.stage !== 'resolved') ||
        (GAME_STATE.policeFineSequence && GAME_STATE.policeFineSequence.active)) {
        showToast('👮 Сначала ответьте полицейскому!', 'amber', 1500);
        return false;
    }
    SoundManager.ensureInit();
    SoundManager.playActionSound('cash');
    GAME_STATE.activeNpcChat = npc;
    GAME_STATE.keys.w = GAME_STATE.keys.a = GAME_STATE.keys.s = GAME_STATE.keys.d = GAME_STATE.keys.shift = GAME_STATE.keys.space = GAME_STATE.keys.handbrake = false;
    if (typeof document !== 'undefined' && document.pointerLockElement && document.exitPointerLock) {
        document.exitPointerLock();
    }

    if (playerPos && npc.group) {
        const dx = playerPos.x - npc.group.position.x;
        const dz = playerPos.z - npc.group.position.z;
        npc.group.rotation.y = Math.atan2(dx, dz);
    }

    startNpcDialogueSession(npc);

    if (typeof document !== 'undefined') {
        const avatarEl = document.getElementById('npc-avatar-badge');
        const nameEl = document.getElementById('npc-modal-name');
        const badgeEl = document.getElementById('npc-modal-badge');
        const roleEl = document.getElementById('npc-modal-role');
        const closeBtn = document.getElementById('btn-close-npc-chat');
        const lockNotice = document.getElementById('police-dialogue-lock-notice');
        const blocker = document.getElementById('police-modal-blocker');
        const modal = document.getElementById('npc-dialogue-modal');
        if (avatarEl) avatarEl.textContent = npc.persona.emoji;
        if (nameEl) nameEl.textContent = npc.persona.name;
        if (badgeEl) badgeEl.textContent = 'Местный • 25 RUS';
        if (roleEl) roleEl.textContent = npc.persona.role;
        if (closeBtn) {
            closeBtn.disabled = false;
            closeBtn.classList?.remove('hidden', 'opacity-40', 'pointer-events-none');
            closeBtn.removeAttribute?.('aria-disabled');
        }
        if (lockNotice) lockNotice.classList?.add('hidden');
        if (blocker) blocker.classList?.add('hidden');
        if (modal) modal.removeAttribute?.('aria-describedby');

        renderNpcChatHistory(npc);
        renderNpcDialogueOptions(npc);

        modal?.classList?.remove('hidden');
    }
    const poiKey = 'npc_' + (npc.persona.id || npc.persona.name);
    if (!GAME_STATE.completedPOIs.has(poiKey)) {
        completePOI(poiKey, `💬 Разговор на Набке с ${npc.persona.name}`, 300);
    }
}

export function closeNpcDialogue(options = {}) {
    const force = options === true || Boolean(options && options.force);
    const enc = GAME_STATE.activePoliceEncounter;
    const fineActive = Boolean(GAME_STATE.policeFineSequence && GAME_STATE.policeFineSequence.active);
    if (!force && ((enc && enc.stage !== 'resolved') || (fineActive && (!enc || enc.stage !== 'resolved')))) {
        showToast('👮 Сначала ответьте полицейскому!', 'amber', 1500);
        return false;
    }

    const prevEncounter = enc;
    GAME_STATE.activeNpcChat = null;
    clearPoliceEncounterState(GAME_STATE);
    const seqEnd = endPoliceFineSequenceState(GAME_STATE);
    GAME_STATE.keys.w = GAME_STATE.keys.a = GAME_STATE.keys.s = GAME_STATE.keys.d = GAME_STATE.keys.shift = GAME_STATE.keys.space = GAME_STATE.keys.handbrake = false;

    if (prevEncounter && prevEncounter.stage === 'resolved' && prevEncounter.encounter_kind === 'traffic' &&
        !prevEncounter.vehicle_blocked && prevEncounter.car_id && Array.isArray(World?.vehicles)) {
        const targetCar = World.vehicles.find(v => v && v.id === prevEncounter.car_id);
        if (targetCar) {
            targetCar._lastExitTime = 0;
        }
    }

    if (typeof document !== 'undefined') {
        const modal = document.getElementById('npc-dialogue-modal');
        if (modal) {
            modal.classList?.add('hidden');
            modal.removeAttribute?.('aria-describedby');
        }
        const blocker = document.getElementById('police-modal-blocker');
        if (blocker) blocker.classList?.add('hidden');
        const lockNotice = document.getElementById('police-dialogue-lock-notice');
        if (lockNotice) lockNotice.classList?.add('hidden');
        const closeBtn = document.getElementById('btn-close-npc-chat');
        if (closeBtn) {
            closeBtn.disabled = false;
            closeBtn.classList?.remove('hidden', 'opacity-40', 'pointer-events-none');
            closeBtn.removeAttribute?.('aria-disabled');
        }
        const badgeEl = document.getElementById('npc-modal-badge');
        if (badgeEl) badgeEl.textContent = 'Местный • 25 RUS';
        if (seqEnd.ended) {
            const camLabel = document.getElementById('cam-mode-label');
            const activeMode = GAME_STATE.cameraModes?.[GAME_STATE.cameraMode];
            if (camLabel && activeMode) {
                camLabel.textContent = `Камера: ${activeMode.name}`;
            }
        }
    }
    return true;
}

function renderPoliceEncounterHistory(encounter) {
    if (typeof document === 'undefined' || !encounter) return;
    const historyEl = document.getElementById('npc-chat-history');
    if (!historyEl) return;
    if (typeof historyEl.replaceChildren === 'function') {
        historyEl.replaceChildren();
    } else {
        historyEl.innerHTML = '';
        if (Array.isArray(historyEl.children)) historyEl.children.length = 0;
    }

    encounter.chatHistory.forEach(entry => {
        const row = document.createElement('div');
        const bubble = document.createElement('div');
        const senderTag = document.createElement('span');
        const textNode = document.createElement('span');
        textNode.textContent = String(entry.text || '');

        if (entry.role === 'user') {
            row.className = 'flex justify-end';
            bubble.className = 'bg-sky-600/35 border border-sky-400/40 text-white px-3 py-1.5 rounded-xl rounded-br-none max-w-[85%]';
            senderTag.className = 'font-mono-code text-[10px] text-sky-300 block mb-0.5';
            senderTag.textContent = '@' + (GAME_STATE.username || 'Игрок');
        } else {
            row.className = 'flex justify-start';
            bubble.className = 'bg-slate-900/95 border border-blue-500/50 text-slate-100 px-3 py-1.5 rounded-xl rounded-bl-none max-w-[88%]';
            senderTag.className = 'font-bold text-[10px] text-blue-300 block mb-0.5';
            senderTag.textContent = `👮 ${encounter.cop_name}`;
        }

        bubble.appendChild(senderTag);
        bubble.appendChild(textNode);
        row.appendChild(bubble);
        historyEl.appendChild(row);
    });

    historyEl.scrollTop = historyEl.scrollHeight;
}

function renderPoliceEncounterOptions(encounter, onSelectOption) {
    if (typeof document === 'undefined' || !encounter) return;
    const optionsContainer = document.getElementById('npc-options-container');
    if (!optionsContainer) return;
    if (typeof optionsContainer.replaceChildren === 'function') {
        optionsContainer.replaceChildren();
    } else {
        optionsContainer.innerHTML = '';
        if (Array.isArray(optionsContainer.children)) optionsContainer.children.length = 0;
    }

    if (encounter.stage === 'resolved') {
        const closeOptBtn = document.createElement('button');
        closeOptBtn.type = 'button';
        closeOptBtn.className = 'btn-game w-full text-left bg-emerald-950/70 hover:bg-emerald-600/35 text-emerald-200 border border-emerald-400/50 px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-2.5 transition shadow';

        const numBadge = document.createElement('span');
        numBadge.className = 'bg-emerald-500/25 text-emerald-300 border border-emerald-400/40 font-mono-code text-[10px] px-1.5 py-0.5 rounded shrink-0';
        numBadge.textContent = '1';

        const labelSpan = document.createElement('span');
        labelSpan.textContent = (encounter.encounter_kind === 'traffic' && !encounter.vehicle_blocked)
            ? 'Понятно, еду дальше'
            : 'Понятно, иду дальше';

        closeOptBtn.appendChild(numBadge);
        closeOptBtn.appendChild(labelSpan);
        closeOptBtn.addEventListener('click', () => closeNpcDialogue({ force: true }));
        optionsContainer.appendChild(closeOptBtn);
        return;
    }

    const isTraffic = encounter.encounter_kind === 'traffic';
    encounter.options.forEach((opt, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.disabled = encounter.stage !== 'opening';
        btn.className = 'btn-game w-full text-left bg-slate-800/95 hover:bg-blue-600/35 text-sky-200 border border-blue-400/40 px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-2.5 transition shadow';

        const numBadge = document.createElement('span');
        numBadge.className = 'bg-blue-500/25 text-blue-300 border border-blue-400/40 font-mono-code text-[10px] px-1.5 py-0.5 rounded shrink-0';
        numBadge.textContent = String(idx + 1);

        const labelSpan = document.createElement('span');
        let labelText = opt.fine > 0
            ? `${opt.text} (−${Math.abs(opt.fine).toLocaleString('ru-RU')} ₽)`
            : opt.text;
        if (isTraffic) {
            labelText += opt.blocks_vehicle ? ' • запрет авто 5 мин' : ' • без запрета авто';
        }
        labelSpan.textContent = labelText;

        btn.appendChild(numBadge);
        btn.appendChild(labelSpan);
        btn.addEventListener('click', () => {
            if (!GAME_STATE.activePoliceEncounter || GAME_STATE.activePoliceEncounter.stage !== 'opening') {
                return;
            }
            const res = typeof onSelectOption === 'function'
                ? onSelectOption(encounter.encounter_id, opt.index)
                : true;
            if (res === false) return;

            encounter.stage = 'pending';
            encounter.chosenOptionIndex = opt.index;
            encounter.chatHistory.push({ role: 'user', text: opt.text });
            renderPoliceEncounterHistory(encounter);
            if (typeof optionsContainer.querySelectorAll === 'function') {
                optionsContainer.querySelectorAll('button').forEach(b => { b.disabled = true; });
            } else if (Array.isArray(optionsContainer.children)) {
                optionsContainer.children.forEach(b => { b.disabled = true; });
            }
        });
        optionsContainer.appendChild(btn);
    });
}

export function openPoliceEncounterModal(msg, onSelectOption = null) {
    const started = startPoliceEncounterState(GAME_STATE, msg);
    if (!started.started) return false;

    clearMovementInput();

    if (GAME_STATE.inVehicle) {
        GAME_STATE.inVehicle.vx = 0;
        GAME_STATE.inVehicle.vz = 0;
        GAME_STATE.inVehicle.speed = 0;
        GAME_STATE.inVehicle.yawRate = 0;
        GAME_STATE.inVehicle.isAwake = false;
    }
    if (Player && Player.velocity) {
        if (typeof Player.velocity.set === 'function') {
            Player.velocity.set(0, 0, 0);
        } else {
            Player.velocity.x = 0;
            Player.velocity.y = 0;
            Player.velocity.z = 0;
        }
    }

    if (typeof document !== 'undefined') {
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
            document.activeElement.blur();
        }
        if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
            document.exitPointerLock();
        }
    }

    SoundManager.ensureInit?.();
    SoundManager.playPoliceChime?.('stop');

    const encounter = started.encounter;
    if (typeof document !== 'undefined') {
        const avatarEl = document.getElementById('npc-avatar-badge');
        const nameEl = document.getElementById('npc-modal-name');
        const badgeEl = document.getElementById('npc-modal-badge');
        const roleEl = document.getElementById('npc-modal-role');
        const closeBtn = document.getElementById('btn-close-npc-chat');
        const lockNotice = document.getElementById('police-dialogue-lock-notice');
        const blocker = document.getElementById('police-modal-blocker');
        const modal = document.getElementById('npc-dialogue-modal');

        if (avatarEl) avatarEl.textContent = '👮';
        if (nameEl) nameEl.textContent = encounter.cop_name;
        if (badgeEl) badgeEl.textContent = 'ДПС / ППС • 25 RUS';
        if (roleEl) roleEl.textContent = encounter.title;
        if (closeBtn) {
            if (encounter.stage !== 'resolved') {
                closeBtn.disabled = true;
                closeBtn.classList?.add('hidden', 'opacity-40', 'pointer-events-none');
                closeBtn.setAttribute?.('aria-disabled', 'true');
            } else {
                closeBtn.disabled = false;
                closeBtn.classList?.remove('hidden', 'opacity-40', 'pointer-events-none');
                closeBtn.removeAttribute?.('aria-disabled');
            }
        }
        if (lockNotice) {
            lockNotice.classList?.toggle('hidden', encounter.stage === 'resolved');
        }
        if (blocker) {
            blocker.classList?.remove('hidden');
        }

        renderPoliceEncounterHistory(encounter);
        renderPoliceEncounterOptions(encounter, onSelectOption);

        if (modal) {
            modal.classList?.remove('hidden');
            if (encounter.stage !== 'resolved') {
                modal.setAttribute?.('aria-describedby', 'police-dialogue-lock-notice');
            } else {
                modal.removeAttribute?.('aria-describedby');
            }
        }
    }

    return true;
}

export function resolvePoliceEncounterModal(msg) {
    const res = resolvePoliceEncounterState(GAME_STATE, msg);
    if (res.moneyUpdated) {
        renderMoneyHUD(GAME_STATE.money);
    }

    const isLocalTarget = Boolean(GAME_STATE.username && msg && String(msg.target_user || '') === String(GAME_STATE.username));
    if (isLocalTarget && Number(msg.fine) > 0) {
        showToast(`🚨 Штраф полиции: -₽ ${Math.abs(Number(msg.fine)).toLocaleString('ru-RU')}`, 'amber', 3500);
        SoundManager.playPoliceChime?.('fine');
    }
    if (isLocalTarget && msg) {
        if (msg.vehicle_blocked) {
            showToast('🚫 Наложен запрет на эксплуатацию транспортного средства на 5 минут!', 'red', 4500);
        } else if (res.encounter && res.encounter.encounter_kind === 'traffic') {
            showToast('✅ Максимальный штраф оплачен — запрет не наложен, можете уезжать!', 'emerald', 3500);
        }
    }

    if (res.resolved && res.encounter && typeof document !== 'undefined') {
        renderPoliceEncounterHistory(res.encounter);
        const closeBtn = document.getElementById('btn-close-npc-chat');
        if (closeBtn) {
            closeBtn.disabled = false;
            closeBtn.classList?.remove('hidden', 'opacity-40', 'pointer-events-none');
            closeBtn.removeAttribute?.('aria-disabled');
        }
        const lockNotice = document.getElementById('police-dialogue-lock-notice');
        if (lockNotice) lockNotice.classList?.add('hidden');
        const modal = document.getElementById('npc-dialogue-modal');
        if (modal) modal.removeAttribute?.('aria-describedby');
        renderPoliceEncounterOptions(res.encounter, null);
    }
    return res;
}

export function renderNpcChatHistory(npc) {
    if (typeof document === 'undefined') return;
    const historyEl = document.getElementById('npc-chat-history');
    if (!historyEl) return;
    historyEl.innerHTML = '';

    npc.chatHistory.forEach(msg => {
        const row = document.createElement('div');
        const bubble = document.createElement('div');
        const senderTag = document.createElement('span');
        const textNode = document.createElement('span');
        textNode.textContent = msg.text;

        if (msg.role === 'user') {
            row.className = 'flex justify-end';
            bubble.className = 'bg-sky-600/35 border border-sky-400/40 text-white px-3 py-1.5 rounded-xl rounded-br-none max-w-[85%]';
            senderTag.className = 'font-mono-code text-[10px] text-sky-300 block mb-0.5';
            senderTag.textContent = '@' + GAME_STATE.username;
        } else {
            row.className = 'flex justify-start';
            bubble.className = 'bg-slate-900/95 border border-slate-700 text-slate-100 px-3 py-1.5 rounded-xl rounded-bl-none max-w-[88%]';
            senderTag.className = 'font-bold text-[10px] text-amber-400 block mb-0.5';
            senderTag.textContent = `${npc.persona.emoji} ${npc.persona.name}`;
        }

        bubble.appendChild(senderTag);
        bubble.appendChild(textNode);
        row.appendChild(bubble);
        historyEl.appendChild(row);
    });

    historyEl.scrollTop = historyEl.scrollHeight;
}

export function renderNpcDialogueOptions(npc) {
    if (typeof document === 'undefined') return;
    const optionsContainer = document.getElementById('npc-options-container');
    if (!optionsContainer) return;
    optionsContainer.innerHTML = '';

    const isMikhalych = npc.persona && (npc.persona.id === 'captain_mikhalych' || npc.persona.name === 'Капитан Михалыч');

    if (npc.chatStage === 'opening') {
        npc.persona.options.forEach((opt, idx) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn-game w-full text-left bg-slate-800/95 hover:bg-sky-600/35 text-sky-200 border border-sky-400/35 px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-2.5 transition shadow';

            const numBadge = document.createElement('span');
            numBadge.className = 'bg-sky-500/25 text-sky-300 border border-sky-400/40 font-mono-code text-[10px] px-1.5 py-0.5 rounded shrink-0';
            numBadge.textContent = String(idx + 1);

            const labelSpan = document.createElement('span');
            labelSpan.textContent = opt.question;

            btn.appendChild(numBadge);
            btn.appendChild(labelSpan);
            btn.addEventListener('click', () => selectNpcFollowUpOption(idx));
            optionsContainer.appendChild(btn);
        });

        // Quest option for Captain Mikhalych
        if (isMikhalych) {
            const questBtn = document.createElement('button');
            questBtn.type = 'button';
            questBtn.className = 'btn-game w-full text-left bg-amber-950/60 hover:bg-amber-600/35 text-amber-200 border border-amber-400/50 px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-2.5 transition shadow';

            const numBadge = document.createElement('span');
            numBadge.className = 'bg-amber-500/25 text-amber-300 border border-amber-400/40 font-mono-code text-[10px] px-1.5 py-0.5 rounded shrink-0';
            numBadge.textContent = '4';

            const labelSpan = document.createElement('span');
            const hasAbility = hasQuestAbility('can_fire_fortress_cannon', GAME_STATE);
            const isCompleted = isQuestCompleted('captain_cannon', GAME_STATE);

            if (hasAbility) {
                labelSpan.textContent = '⚓ Где там пушка, капитан?';
                questBtn.addEventListener('click', () => selectCaptainCannonStatus(npc, 'pending'));
            } else if (!isCompleted) {
                labelSpan.textContent = '⚓ Пальнуть из пушки на крепости (50 000 ₽)';
                questBtn.addEventListener('click', () => selectCaptainCannonPrompt(npc, false));
            } else {
                // Quest was completed previously and fired; offer to fire again!
                labelSpan.textContent = '⚓ Пальнуть из пушки ещё разок (50 000 ₽)';
                questBtn.addEventListener('click', () => selectCaptainCannonPrompt(npc, true));
            }

            questBtn.appendChild(numBadge);
            questBtn.appendChild(labelSpan);
            optionsContainer.appendChild(questBtn);
        }
    } else if (npc.chatStage === 'quest_offer') {
        const acceptBtn = document.createElement('button');
        acceptBtn.type = 'button';
        acceptBtn.className = 'btn-game w-full text-left bg-emerald-950/70 hover:bg-emerald-600/35 text-emerald-200 border border-emerald-400/50 px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-2.5 transition shadow';

        const num1 = document.createElement('span');
        num1.className = 'bg-emerald-500/25 text-emerald-300 border border-emerald-400/40 font-mono-code text-[10px] px-1.5 py-0.5 rounded shrink-0';
        num1.textContent = '1';

        const text1 = document.createElement('span');
        text1.textContent = '[Заплатить 50 000 ₽] По рукам, капитан! Вот деньги.';

        acceptBtn.appendChild(num1);
        acceptBtn.appendChild(text1);
        acceptBtn.addEventListener('click', () => selectCaptainCannonAccept(npc));
        optionsContainer.appendChild(acceptBtn);

        const declineBtn = document.createElement('button');
        declineBtn.type = 'button';
        declineBtn.className = 'btn-game w-full text-left bg-slate-800/95 hover:bg-slate-700 text-slate-300 border border-slate-600 px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-2.5 transition shadow';

        const num2 = document.createElement('span');
        num2.className = 'bg-slate-500/25 text-slate-300 border border-slate-400/40 font-mono-code text-[10px] px-1.5 py-0.5 rounded shrink-0';
        num2.textContent = '2';

        const text2 = document.createElement('span');
        text2.textContent = 'Ого, дороговато... В другой раз.';

        declineBtn.appendChild(num2);
        declineBtn.appendChild(text2);
        declineBtn.addEventListener('click', () => selectCaptainCannonDecline(npc));
        optionsContainer.appendChild(declineBtn);
    } else {
        npc.persona.goodbyes.forEach((byeText, idx) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn-game w-full text-left bg-amber-500/15 hover:bg-amber-500/30 text-amber-200 border border-amber-400/40 px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-2.5 transition shadow';

            const numBadge = document.createElement('span');
            numBadge.className = 'bg-amber-500/25 text-amber-300 border border-amber-400/40 font-mono-code text-[10px] px-1.5 py-0.5 rounded shrink-0';
            numBadge.textContent = String(idx + 1);

            const labelSpan = document.createElement('span');
            labelSpan.textContent = byeText;

            btn.appendChild(numBadge);
            btn.appendChild(labelSpan);
            btn.addEventListener('click', () => selectNpcGoodbyeOption(byeText));
            optionsContainer.appendChild(btn);
        });
    }
}

export function selectCaptainCannonPrompt(npc, isRepeat = false) {
    if (!npc) return;
    const quest = getQuestById('captain_cannon');
    if (!quest) return;

    const userText = (isRepeat && quest.dialogue.repeatPromptQuestion)
        ? quest.dialogue.repeatPromptQuestion
        : quest.dialogue.promptQuestion;

    const offerText = (isRepeat && quest.dialogue.repeatOfferAnswer)
        ? quest.dialogue.repeatOfferAnswer
        : quest.dialogue.offerAnswer;

    npc.chatHistory.push({ role: 'user', text: userText });
    npc.chatHistory.push({ role: 'model', text: offerText });
    npc.chatStage = 'quest_offer';
    triggerPlayerSpeech(userText);
    SoundManager.playActionSound('cash');
    renderNpcChatHistory(npc);
    renderNpcDialogueOptions(npc);
}

export function selectCaptainCannonAccept(npc) {
    if (!npc) return;
    const quest = getQuestById('captain_cannon');
    if (!quest) return;
    const res = acceptQuest('captain_cannon', GAME_STATE);
    if (res.ok) {
        const isRepeat = (res.completions && res.completions > 1);
        const replyText = (isRepeat && quest.dialogue.repeatSuccessAnswer)
            ? quest.dialogue.repeatSuccessAnswer
            : quest.dialogue.successAnswer;

        npc.chatHistory.push({ role: 'user', text: quest.dialogue.acceptOptionText });
        npc.chatHistory.push({ role: 'model', text: replyText });
        npc.chatStage = 'answered';
        triggerPlayerSpeech(quest.dialogue.acceptOptionText);
        SoundManager.playActionSound('cash');
        renderMoneyHUD(GAME_STATE.money);
        const toastMsg = isRepeat
            ? '💰 Ты снова заплатил 50 000 ₽ капитану Михалычу! Повторный залп готов.'
            : '💰 Ты заплатил 50 000 ₽ капитану Михалычу! Разрешение на выстрел получено.';
        showToast(toastMsg, 'amber');
    } else if (res.reason === 'ABILITY_ALREADY_ACTIVE' || res.reason === 'ALREADY_COMPLETED') {
        npc.chatHistory.push({ role: 'user', text: quest.dialogue.acceptOptionText });
        npc.chatHistory.push({ role: 'model', text: quest.dialogue.alreadyCompletedAnswer });
        npc.chatStage = 'answered';
        triggerPlayerSpeech(quest.dialogue.acceptOptionText);
        showToast('ℹ️ Разрешение на выстрел уже активно! Иди к пушке на Батарейной.', 'sky');
    } else {
        npc.chatHistory.push({ role: 'user', text: quest.dialogue.acceptOptionText });
        npc.chatHistory.push({ role: 'model', text: quest.dialogue.insufficientFundsAnswer });
        npc.chatStage = 'answered';
        triggerPlayerSpeech(quest.dialogue.acceptOptionText);
        showToast('❌ Недостаточно денег! Требуется 50 000 ₽.', 'amber');
    }
    renderNpcChatHistory(npc);
    renderNpcDialogueOptions(npc);
}

export function selectCaptainCannonDecline(npc) {
    if (!npc) return;
    const quest = getQuestById('captain_cannon');
    if (!quest) return;
    npc.chatHistory.push({ role: 'user', text: quest.dialogue.declineOptionText });
    npc.chatHistory.push({ role: 'model', text: quest.dialogue.declineAnswer });
    npc.chatStage = 'answered';
    triggerPlayerSpeech(quest.dialogue.declineOptionText);
    renderNpcChatHistory(npc);
    renderNpcDialogueOptions(npc);
}

export function selectCaptainCannonStatus(npc, status) {
    if (!npc) return;
    const quest = getQuestById('captain_cannon');
    if (!quest) return;
    const userText = status === 'pending' ? 'Где там пушка, капитан?' : 'Капитан, ну как тебе мой выстрел?';
    const answerText = status === 'pending' ? quest.dialogue.pendingShotAnswer : quest.dialogue.firedAnswer;
    npc.chatHistory.push({ role: 'user', text: userText });
    npc.chatHistory.push({ role: 'model', text: answerText });
    npc.chatStage = 'answered';
    triggerPlayerSpeech(userText);
    renderNpcChatHistory(npc);
    renderNpcDialogueOptions(npc);
}

export function selectNpcFollowUpOption(optionIndex) {
    const npc = GAME_STATE.activeNpcChat;
    const chosen = advanceNpcDialogue(npc, optionIndex);
    if (!chosen) return;

    triggerPlayerSpeech(chosen.question);
    SoundManager.playActionSound('cash');
    renderNpcChatHistory(npc);
    renderNpcDialogueOptions(npc);
}

export function selectNpcGoodbyeOption(byeText) {
    if (!GAME_STATE.activeNpcChat) return;
    triggerPlayerSpeech(byeText);
    SoundManager.playActionSound('cash');
    closeNpcDialogue();
}

export function getLabelDistanceMetrics(distFromCamera) {
    if (distFromCamera > 50) {
        return { visible: false, opacity: '0', zIndex: 0 };
    }
    let opacity = 1.0;
    if (distFromCamera > 10) {
        opacity = 1.0 - ((distFromCamera - 10) / 40) * 0.4;
    }
    const zIndex = Math.max(1, Math.round((100 - distFromCamera) * 100));
    return { visible: true, opacity: opacity.toFixed(3), zIndex };
}

export const LOCAL_LABEL_INITIAL_DURATION_MS = 1500;
export const LOCAL_LABEL_EXIT_VEHICLE_DURATION_MS = 2500;

let localLabelsVisibleUntil = (typeof performance !== 'undefined' && performance.now)
    ? performance.now() + LOCAL_LABEL_INITIAL_DURATION_MS
    : (Date.now() + LOCAL_LABEL_INITIAL_DURATION_MS);

export function showLocalLabels(durationMs = LOCAL_LABEL_INITIAL_DURATION_MS) {
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    localLabelsVisibleUntil = Math.max(localLabelsVisibleUntil, now + durationMs);
}

export function hideLocalLabels() {
    localLabelsVisibleUntil = 0;
}

export function isLocalLabelsVisible() {
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    return now < localLabelsVisibleUntil;
}

let _scratchVec = null;
function getScratchVec() {
    if (!_scratchVec && typeof THREE !== 'undefined' && THREE.Vector3) {
        _scratchVec = new THREE.Vector3();
    }
    return _scratchVec;
}

let _cachedDoc = null;
let _cachedContainer = null;
let _cachedContainerWidth = 0;
let _cachedContainerHeight = 0;
let _cachedNametag = null;
let _cachedNametagPill = null;
let _cachedPlayerBubble = null;
let _cachedDunyaTag = null;
let _cachedPetPill = null;
let _cachedDunyaBubble = null;
let _cachedZoneEl = null;
let _cachedCoordsEl = null;
let _lastCoordsText = '';
let _lastZoneText = '';

let _cachedRadarDoc = null;
let _cachedRadarCanvas = null;
let _cachedRadarCtx = null;
let _lastRadarDrawTime = 0;
let _lastRadarPx = 999999;
let _lastRadarPz = 999999;
let _lastRadarYaw = 999999;

export function updateScreenProjections({ camera, playerPos, dunya, worldLabels, npcs, remotePlayers, policeCops = [], policeCars = [] }) {
    if (typeof document !== 'undefined' && _cachedDoc !== document) {
        _cachedDoc = document;
        _cachedContainer = null;
        _cachedContainerWidth = 0;
        _cachedContainerHeight = 0;
        _cachedNametag = null;
        _cachedNametagPill = null;
        _cachedPlayerBubble = null;
        _cachedDunyaTag = null;
        _cachedPetPill = null;
        _cachedDunyaBubble = null;
        _cachedZoneEl = null;
        _cachedCoordsEl = null;
    }

    if (!_cachedContainer && typeof document !== 'undefined') {
        _cachedContainer = document.getElementById('game-canvas-container');
    }
    const container = _cachedContainer;
    if (!container || !camera) return;

    // Refresh dimensions on initial read or when resized
    if (_cachedContainerWidth === 0 || _cachedContainerHeight === 0) {
        const winW = (typeof window !== 'undefined' && window.innerWidth) || 1280;
        const winH = (typeof window !== 'undefined' && window.innerHeight) || 720;
        _cachedContainerWidth = container.clientWidth || winW;
        _cachedContainerHeight = container.clientHeight || winH;
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('resize', () => {
                if (_cachedContainer) {
                    _cachedContainerWidth = _cachedContainer.clientWidth || window.innerWidth;
                    _cachedContainerHeight = _cachedContainer.clientHeight || window.innerHeight;
                }
            }, { passive: true });
        }
    }
    const width = _cachedContainerWidth;
    const height = _cachedContainerHeight;

    const showLocal = isLocalLabelsVisible() && !GAME_STATE.inVehicle;

    if (!_cachedNametag && typeof document !== 'undefined') {
        _cachedNametag = document.getElementById('player-nametag');
        _cachedNametagPill = document.getElementById('player-nametag-pill');
        _cachedPlayerBubble = document.getElementById('player-speech-bubble');
    }
    const nametag = _cachedNametag;
    const nametagPill = _cachedNametagPill;
    const playerBubble = _cachedPlayerBubble;
    const hasPlayerBubble = Boolean(playerBubble && !playerBubble.classList.contains('hidden'));

    const scratch = getScratchVec();
    const hasFullScratch = Boolean(scratch && typeof scratch.set === 'function' && typeof scratch.project === 'function');
    const hasCopyScratch = Boolean(scratch && typeof scratch.copy === 'function' && typeof scratch.project === 'function');

    if (nametag) {
        if (!GAME_STATE.isConnected || (!showLocal && !hasPlayerBubble)) {
            nametag.style.opacity = '0';
            nametag.style.display = 'none';
        } else {
            const playerDist = camera.position.distanceTo(playerPos);
            const pMetrics = getLabelDistanceMetrics(playerDist);
            const headY = (playerPos.y || 0) + (GAME_STATE.inVehicle ? 2.4 : 2.95);
            let headWorldPos;
            if (hasFullScratch) {
                headWorldPos = scratch.set(playerPos.x, headY, playerPos.z).project(camera);
            } else {
                headWorldPos = playerPos.clone().add(new THREE.Vector3(0, GAME_STATE.inVehicle ? 2.4 : 2.95, 0)).project(camera);
            }

            if (pMetrics.visible && headWorldPos.z < 1) {
                const sx = (headWorldPos.x * 0.5 + 0.5) * width;
                const sy = (-headWorldPos.y * 0.5 + 0.5) * height;
                nametag.style.display = '';
                nametag.style.transform = `translate3d(${sx}px, ${sy}px, 0) translate(-50%, -100%)`;
                nametag.style.opacity = pMetrics.opacity;
                nametag.style.zIndex = pMetrics.zIndex;
                if (nametagPill) {
                    nametagPill.style.display = showLocal ? '' : 'none';
                }
            } else {
                nametag.style.opacity = '0';
                nametag.style.display = 'none';
            }
        }
    }

    if (!_cachedDunyaTag && typeof document !== 'undefined') {
        _cachedDunyaTag = document.getElementById('dunya-nametag');
        _cachedPetPill = document.getElementById('pet-nametag-pill');
        _cachedDunyaBubble = document.getElementById('dunya-speech-bubble');
    }
    const dunyaTag = _cachedDunyaTag;
    const petPill = _cachedPetPill;
    const dunyaBubble = _cachedDunyaBubble;
    const hasDunyaBubble = Boolean(dunyaBubble && !dunyaBubble.classList.contains('hidden'));

    if (dunyaTag && dunya && dunya.group) {
        if (!GAME_STATE.isConnected || (!showLocal && !hasDunyaBubble)) {
            dunyaTag.style.opacity = '0';
            dunyaTag.style.display = 'none';
        } else {
            const dunyaDist = camera.position.distanceTo(dunya.position);
            const dMetrics = getLabelDistanceMetrics(dunyaDist);
            const headYOffset = 1.05 - (dunya.lieDownProgress || 0) * 0.22;
            let dunyaHeadPos;
            if (hasFullScratch) {
                dunyaHeadPos = scratch.set(dunya.position.x, dunya.position.y + headYOffset, dunya.position.z).project(camera);
            } else {
                dunyaHeadPos = dunya.position.clone().add(new THREE.Vector3(0, headYOffset, 0)).project(camera);
            }
            if (dMetrics.visible && dunyaHeadPos.z < 1 && GAME_STATE.cameraMode !== 3) {
                const dxScreen = (dunyaHeadPos.x * 0.5 + 0.5) * width;
                const dyScreen = (-dunyaHeadPos.y * 0.5 + 0.5) * height;
                dunyaTag.style.display = '';
                dunyaTag.style.transform = `translate3d(${dxScreen}px, ${dyScreen}px, 0) translate(-50%, -100%)`;
                dunyaTag.style.opacity = dMetrics.opacity;
                dunyaTag.style.zIndex = dMetrics.zIndex;
                if (petPill) {
                    petPill.style.display = showLocal ? '' : 'none';
                }
            } else {
                dunyaTag.style.opacity = '0';
                dunyaTag.style.display = 'none';
            }
        }
    }

    worldLabels.forEach(item => {
        const dist = camera.position.distanceTo(item.pos);
        const metrics = getLabelDistanceMetrics(dist);
        if (!metrics.visible) {
            item.el.style.opacity = '0';
            item.el.style.display = 'none';
            return;
        }
        let p;
        if (hasCopyScratch) {
            p = scratch.copy(item.pos).project(camera);
        } else {
            p = item.pos.clone().project(camera);
        }
        if (p.z < 1) {
            const lx = (p.x * 0.5 + 0.5) * width;
            const ly = (-p.y * 0.5 + 0.5) * height;
            item.el.style.display = '';
            item.el.style.transform = `translate3d(${lx}px, ${ly}px, 0) translate(-50%, -100%)`;
            item.el.style.opacity = metrics.opacity;
            item.el.style.zIndex = metrics.zIndex;
        } else {
            item.el.style.opacity = '0';
            item.el.style.display = 'none';
        }
    });

    npcs.forEach(npc => {
        if (!npc.labelEl) return;
        const dist = camera.position.distanceTo(npc.group.position);
        const metrics = getLabelDistanceMetrics(dist);
        if (!metrics.visible || GAME_STATE.inVehicle) {
            npc.labelEl.style.opacity = '0';
            npc.labelEl.style.display = 'none';
            return;
        }
        let npcHead;
        if (hasFullScratch) {
            npcHead = scratch.set(npc.group.position.x, npc.group.position.y + 2.35, npc.group.position.z).project(camera);
        } else {
            npcHead = npc.group.position.clone().add(new THREE.Vector3(0, 2.35, 0)).project(camera);
        }
        if (npcHead.z < 1) {
            const nx = (npcHead.x * 0.5 + 0.5) * width;
            const ny = (-npcHead.y * 0.5 + 0.5) * height;
            npc.labelEl.style.display = '';
            npc.labelEl.style.transform = `translate3d(${nx}px, ${ny}px, 0) translate(-50%, -100%)`;
            npc.labelEl.style.opacity = metrics.opacity;
            npc.labelEl.style.zIndex = metrics.zIndex;
        } else {
            npc.labelEl.style.opacity = '0';
            npc.labelEl.style.display = 'none';
        }
    });

    remotePlayers.forEach(rp => {
        if (!rp.tagWrapper) return;
        const dist = camera.position.distanceTo(rp.group.position);
        const metrics = getLabelDistanceMetrics(dist);
        if (!metrics.visible) {
            rp.tagWrapper.style.opacity = '0';
            rp.tagWrapper.style.display = 'none';
            return;
        }
        const anchorY = (rp.group.position.y || 0) + (rp.mode === 'driving' ? 2.45 : 2.95);
        let worldAnchor;
        if (hasFullScratch) {
            worldAnchor = scratch.set(rp.group.position.x, anchorY, rp.group.position.z).project(camera);
        } else {
            worldAnchor = rp.group.position.clone().add(new THREE.Vector3(0, rp.mode === 'driving' ? 2.45 : 2.95, 0)).project(camera);
        }
        if (worldAnchor.z < 1) {
            const rx = (worldAnchor.x * 0.5 + 0.5) * width;
            const ry = (-worldAnchor.y * 0.5 + 0.5) * height;
            rp.tagWrapper.style.display = '';
            rp.tagWrapper.style.transform = `translate3d(${rx}px, ${ry}px, 0) translate(-50%, -100%)`;
            rp.tagWrapper.style.opacity = metrics.opacity;
            rp.tagWrapper.style.zIndex = metrics.zIndex;
        } else {
            rp.tagWrapper.style.opacity = '0';
            rp.tagWrapper.style.display = 'none';
        }
    });

    const projectPoliceItem = (item, offsetY, isCar = false) => {
        if (!item || !item.labelEl) return;
        const pos = (item.group && item.group.position) || item.renderPosition || item;
        if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) return;
        const posY = Number(pos.y) || 0;
        const dist = camera.position.distanceTo(pos);
        const metrics = getLabelDistanceMetrics(dist);
        if (!metrics.visible) {
            if (!item._isHidden) {
                item.labelEl.style.opacity = '0';
                item.labelEl.style.display = 'none';
                item._isHidden = true;
            }
            return;
        }
        if (isCar && item.labelTextEl) {
            let labelText = '🚓 ДПС';
            if (item.state === 'chase') {
                labelText = '🚓 ДПС • ПОГОНЯ!';
            } else if (item.state === 'fine_stop') {
                labelText = '🚓 ДПС • ОФОРМЛЕНИЕ';
            }
            if (item._lastLabelText !== labelText) {
                item.labelTextEl.textContent = labelText;
                item._lastLabelText = labelText;
            }
        }
        let worldAnchor;
        if (hasFullScratch) {
            worldAnchor = scratch.set(pos.x, posY + offsetY, pos.z).project(camera);
        } else if (typeof THREE !== 'undefined' && THREE.Vector3 && typeof THREE.Vector3.prototype?.project === 'function') {
            worldAnchor = new THREE.Vector3(pos.x, posY + offsetY, pos.z).project(camera);
        } else if (typeof camera.project === 'function') {
            worldAnchor = camera.project({ x: pos.x, y: posY + offsetY, z: pos.z });
        } else {
            worldAnchor = { x: 0, y: 0, z: 0.5 };
        }
        if (worldAnchor.z < 1) {
            item._isHidden = false;
            const sx = (worldAnchor.x * 0.5 + 0.5) * width;
            const sy = (-worldAnchor.y * 0.5 + 0.5) * height;
            item.labelEl.style.display = '';
            item.labelEl.style.transform = `translate3d(${sx}px, ${sy}px, 0) translate(-50%, -100%)`;
            item.labelEl.style.opacity = metrics.opacity;
            item.labelEl.style.zIndex = metrics.zIndex;
        } else {
            if (!item._isHidden) {
                item.labelEl.style.opacity = '0';
                item.labelEl.style.display = 'none';
                item._isHidden = true;
            }
        }
    };

    if (policeCops && typeof policeCops.forEach === 'function') {
        policeCops.forEach(cop => projectPoliceItem(cop, 2.55, false));
    }
    if (policeCars && typeof policeCars.forEach === 'function') {
        policeCars.forEach(car => projectPoliceItem(car, 2.35, true));
    }
}

const _radarMedia = (typeof window !== 'undefined' && typeof window.matchMedia === 'function')
    ? window.matchMedia('(min-width: 640px)')
    : null;

export function drawGTARadar({ playerPos, interactables, npcs, dunya, remotePlayers, policeCops = [], policeCars = [] }) {
    if (typeof document !== 'undefined' && _cachedRadarDoc !== document) {
        _cachedRadarDoc = document;
        _cachedRadarCanvas = null;
        _cachedRadarCtx = null;
        _lastRadarDrawTime = 0;
        _lastRadarPx = 999999;
        _lastRadarPz = 999999;
        _lastRadarYaw = 999999;
    }

    // Skip drawing when radar container is hidden (screen width < 640px)
    if (_radarMedia && !_radarMedia.matches) return;

    if (!_cachedRadarCanvas && typeof document !== 'undefined') {
        _cachedRadarCanvas = document.getElementById('radar-canvas');
        if (_cachedRadarCanvas) {
            _cachedRadarCtx = _cachedRadarCanvas.getContext('2d');
        }
    }
    const canvas = _cachedRadarCanvas;
    if (!canvas) return;

    const px = playerPos.x;
    const pz = playerPos.z;
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

    // Throttle radar redrawing when player and camera are stationary (up to 20fps or on motion)
    const moved = Math.abs(px - _lastRadarPx) > 0.08 || Math.abs(pz - _lastRadarPz) > 0.08 || Math.abs(GAME_STATE.cameraYaw - _lastRadarYaw) > 0.015;
    if (!moved && now - _lastRadarDrawTime < 50) return;
    _lastRadarDrawTime = now;
    _lastRadarPx = px;
    _lastRadarPz = pz;
    _lastRadarYaw = GAME_STATE.cameraYaw;

    const ctx = _cachedRadarCtx || canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const scale = 1.15;

    ctx.clearRect(0, 0, w, h);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(GAME_STATE.cameraYaw);

    ctx.fillStyle = '#0369a1';
    ctx.fillRect((-220 - px) * scale, (-220 - pz) * scale, 205 * scale, 440 * scale);

    ctx.fillStyle = '#475569';
    ctx.fillRect((-15 - px) * scale, (-180 - pz) * scale, 30 * scale, 360 * scale);

    ctx.fillStyle = '#1e293b';
    ctx.fillRect((15 - px) * scale, (-180 - pz) * scale, 16 * scale, 360 * scale);

    ctx.fillStyle = '#334155';
    ctx.fillRect((31 - px) * scale, (-180 - pz) * scale, 263 * scale, 360 * scale);

    ctx.fillStyle = '#92400e';
    ctx.fillRect((-48 - px) * scale, (44 - pz) * scale, 33 * scale, 8 * scale);

    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.arc((0 - px) * scale, (0 - pz) * scale, 9 * scale, 0, Math.PI * 2);
    ctx.fill();

    interactables.forEach(poi => {
        const bx = (poi.x - px) * scale;
        const bz = (poi.z - pz) * scale;
        const isBannedCar = Boolean(poi.isCar && getVehicleBanRemainingSec(GAME_STATE, poi.id) > 0);
        ctx.fillStyle = poi.isCar ? (isBannedCar ? '#ef4444' : '#10b981') : (GAME_STATE.completedPOIs.has(poi.id) ? '#94a3b8' : '#fbbf24');
        ctx.beginPath();
        ctx.arc(bx, bz, poi.isCar ? 4.5 : 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#000';
        ctx.lineWidth = 1.5;
        ctx.stroke();
    });

    npcs.forEach(npc => {
        const nx = (npc.group.position.x - px) * scale;
        const nz = (npc.group.position.z - pz) * scale;
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(nx, nz, 3, 0, Math.PI * 2);
        ctx.fill();
    });

    if (dunya && dunya.group) {
        const dxRadar = (dunya.position.x - px) * scale;
        const dzRadar = (dunya.position.z - pz) * scale;
        ctx.fillStyle = dunya.petType === 'cat' ? '#38bdf8' : '#f43f5e';
        ctx.beginPath();
        ctx.arc(dxRadar, dzRadar, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.stroke();
    }

    remotePlayers.forEach(rp => {
        const rx = (rp.group.position.x - px) * scale;
        const rz = (rp.group.position.z - pz) * scale;
        ctx.fillStyle = '#10b981';
        ctx.beginPath();
        ctx.arc(rx, rz, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
    });

    const flashRed = Math.floor(now / 150) % 2 === 0;
    if (policeCops && typeof policeCops.forEach === 'function') {
        policeCops.forEach(cop => {
            const pos = (cop.group && cop.group.position) || cop.renderPosition || cop;
            if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) return;
            const cxBlip = (pos.x - px) * scale;
            const czBlip = (pos.z - pz) * scale;
            const chasingFoot = cop.state === 'chase';
            ctx.fillStyle = chasingFoot ? (flashRed ? '#ef4444' : '#3b82f6') : '#2563eb';
            ctx.beginPath();
            ctx.arc(cxBlip, czBlip, chasingFoot ? 4.8 : 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.4;
            ctx.stroke();
        });
    }

    if (policeCars && typeof policeCars.forEach === 'function') {
        policeCars.forEach(car => {
            const pos = (car.group && car.group.position) || car;
            if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) return;
            const vxBlip = (pos.x - px) * scale;
            const vzBlip = (pos.z - pz) * scale;
            const activePursuit = Boolean(car.state === 'chase' || car.state === 'fine_stop' || car.siren);
            ctx.fillStyle = activePursuit ? (flashRed ? '#ef4444' : '#3b82f6') : '#1d4ed8';
            ctx.beginPath();
            ctx.arc(vxBlip, vzBlip, activePursuit ? 6 : 5.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = activePursuit ? '#ffffff' : '#93c5fd';
            ctx.lineWidth = 1.6;
            ctx.stroke();
        });
    }

    // «Автосервис Темп» static radar marker
    {
        const sx = (252 - px) * scale;
        const sz = (-142 - pz) * scale;
        ctx.fillStyle = '#ea580c';
        ctx.fillRect(sx - 5, sz - 5, 10, 10);
        if (typeof ctx.strokeRect === 'function') {
            ctx.strokeStyle = '#facc15';
            ctx.lineWidth = 1.5;
            ctx.strokeRect(sx - 5, sz - 5, 10, 10);
        }
    }
    // Tow truck radar blip
    if (GAME_STATE.towTruck && Number.isFinite(GAME_STATE.towTruck.x) && Number.isFinite(GAME_STATE.towTruck.z)) {
        const tx = (GAME_STATE.towTruck.x - px) * scale;
        const tz = (GAME_STATE.towTruck.z - pz) * scale;
        const activeTow = GAME_STATE.towTruck.beacon;
        ctx.fillStyle = activeTow ? (flashRed ? '#facc15' : '#f97316') : '#f59e0b';
        ctx.beginPath();
        ctx.arc(tx, tz, activeTow ? 5.5 : 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#18181b';
        ctx.lineWidth = 1.4;
        ctx.stroke();
    }

    ctx.restore();
}

let activePromptKey = null;
let activePromptTimer = null;

export function dismissInteractionPrompt() {
    if (activePromptTimer) {
        clearTimeout(activePromptTimer);
        activePromptTimer = null;
    }
    activePromptKey = null;
    if (typeof document !== 'undefined') {
        const promptEl = document.getElementById('interaction-prompt');
        if (promptEl) promptEl.classList.add('hidden');
    }
}

export function checkProximityInteractions({ playerPos, npcs, interactables, dunya, worldMap, promptDurationMs = 1000 }) {
    let closest = null;
    let minDist = Infinity;

    if (!GAME_STATE.inVehicle) {
        for (const npc of npcs) {
            const dNpc = Math.hypot(playerPos.x - npc.group.position.x, playerPos.z - npc.group.position.z);
            if (dNpc < 3.6 && dNpc < minDist) {
                minDist = dNpc;
                closest = {
                    id: npc.id,
                    isNpc: true,
                    npcRef: npc,
                    prompt: `Поговорить: ${npc.persona.emoji} ${npc.persona.name} (Набка)`,
                    onInteract: () => openNpcDialogue(npc, playerPos)
                };
            }
        }
    }

    for (const item of interactables) {
        if (GAME_STATE.inVehicle && item.carRef !== GAME_STATE.inVehicle) continue;
        if (item.carRef && item.carRef._lastExitTime && (Date.now() - item.carRef._lastExitTime < 3000)) continue;
        const d = Math.hypot(playerPos.x - item.x, playerPos.z - item.z);
        if (d < item.radius && d < minDist) {
            minDist = d;
            closest = item;
        }
    }

    if (closest && closest.id === 'fortress' && !GAME_STATE.inVehicle && hasQuestAbility('can_fire_fortress_cannon', GAME_STATE)) {
        const targetX = closest.x;
        const targetZ = closest.z;
        const targetRadius = closest.radius || 6;
        closest = {
            id: 'fortress_cannon',
            name: closest.name,
            prompt: 'Пальнуть из пушки Владивостокской крепости! 💥 [E]',
            onInteract: () => {
                if (!hasQuestAbility('can_fire_fortress_cannon', GAME_STATE)) return;
                if (GAME_STATE.isCannonFirePending) return;
                const currentDist = Math.hypot(playerPos.x - targetX, playerPos.z - targetZ);
                if (currentDist > targetRadius) return;
                dismissInteractionPrompt();

                if (MultiplayerClient && MultiplayerClient.isLocalBridge) {
                    MultiplayerClient.sendCannonFire();
                } else if (MultiplayerClient && MultiplayerClient.ws && MultiplayerClient.ws.readyState === 1) {
                    GAME_STATE.isCannonFirePending = true;
                    MultiplayerClient.sendCannonFire();
                } else {
                    showToast('⚠️ Нет соединения с сервером', 'amber');
                }
            }
        };
    }

    if (!closest && !GAME_STATE.inVehicle && dunya && dunya.group) {
        const petCooldown = Boolean(dunya._lastPetTime && (Date.now() - dunya._lastPetTime < 15000));
        if (!petCooldown) {
            const dDunya = Math.hypot(playerPos.x - dunya.position.x, playerPos.z - dunya.position.z);
            if (dDunya < 2.5) {
                const isCat = dunya.petType === 'cat';
                const petName = isCat ? 'Кот Берик' : 'Мальтийская болонка Дуня';
                const petPrompt = isCat ? 'Погладить кота Берика 🐾🤍 (+Вайб)' : 'Погладить болонку Дуню 🐾🤍 (+Вайб)';
                closest = {
                    id: 'dunya_pet',
                    name: petName,
                    prompt: petPrompt,
                    onInteract: () => {
                        dunya._lastPetTime = Date.now();
                        dismissInteractionPrompt();
                        const currentUsername = GAME_STATE.username || 'Игрок';
                        if (isCat) {
                            dunya.hopAndBark(`Мур-р-р! Люблю @${currentUsername}! 🐾💖`);
                            triggerPlayerSpeech('Хороший мальчик, Берик! 🐾🤍');
                            completePOI('dunya_pet', '🐾 Ты погладил кота Берика на Набке!', 250);
                        } else {
                            dunya.hopAndBark(`Тяф! Люблю @${currentUsername}! 🐾💖`);
                            triggerPlayerSpeech('Хорошая девочка, Дуня! 🐾🤍');
                            completePOI('dunya_pet', '🐾 Ты погладил мальтийскую болонку Дуню на Набке!', 250);
                        }
                    }
                };
            }
        }
    }

    GAME_STATE.nearestInteractable = closest;
    if (typeof document !== 'undefined') {
        const promptEl = document.getElementById('interaction-prompt');
        const promptText = document.getElementById('interaction-text');

        if (promptEl && promptText) {
            if (GAME_STATE.inVehicle) {
                if (activePromptKey !== null) {
                    dismissInteractionPrompt();
                }
            } else if (closest) {
                const targetKey = closest.id || closest.name || 'target';
                if (activePromptKey !== targetKey) {
                    activePromptKey = targetKey;
                    if (activePromptTimer) {
                        clearTimeout(activePromptTimer);
                    }
                    promptText.textContent = substitutePlayerMentions(closest.prompt);
                    promptEl.classList.remove('hidden');
                    activePromptTimer = setTimeout(() => {
                        promptEl.classList.add('hidden');
                        activePromptTimer = null;
                    }, promptDurationMs);
                }
            } else {
                if (activePromptKey !== null) {
                    dismissInteractionPrompt();
                }
            }
        }

        if (typeof document !== 'undefined' && _cachedDoc !== document) {
            _cachedDoc = document;
            _cachedZoneEl = null;
            _cachedCoordsEl = null;
        }

        const x = playerPos.x;
        const z = playerPos.z;
        const roundX = Math.round(x);
        const roundZ = Math.round(z);
        const coordsText = `X: ${roundX} | Z: ${roundZ}`;
        if (coordsText !== _lastCoordsText) {
            _lastCoordsText = coordsText;
            if (!_cachedCoordsEl) _cachedCoordsEl = document.getElementById('coords-display');
            if (_cachedCoordsEl) _cachedCoordsEl.textContent = coordsText;
        }

        const zone = resolveZoneName(x, z, worldMap);
        if (zone !== _lastZoneText) {
            _lastZoneText = zone;
            if (!_cachedZoneEl) _cachedZoneEl = document.getElementById('location-zone-label');
            if (_cachedZoneEl) _cachedZoneEl.textContent = zone;
        }
    }
}

let activeAutoServiceOffer = null;

export function getActiveAutoServiceOffer() {
    return activeAutoServiceOffer;
}

export function triggerAutoServiceAction(wantTow = null) {
    const offer = activeAutoServiceOffer;
    if (!offer || !offer.car) return false;
    if (wantTow !== null && Boolean(wantTow) !== Boolean(offer.tow)) return false;
    MultiplayerClient.sendServiceRepairRequest(offer.car.id, offer.tow);
    return true;
}

export function updateAutoServiceBanner({ playerPos, vehicles } = {}) {
    activeAutoServiceOffer = null;
    if (!Array.isArray(vehicles) || !playerPos) return;

    const lockedSet = GAME_STATE.serviceLockedCars instanceof Set ? GAME_STATE.serviceLockedCars : null;
    let targetCar = null;
    let isAtBay = false;

    if (GAME_STATE.inVehicle) {
        targetCar = GAME_STATE.inVehicle;
        isAtBay = Math.hypot((targetCar.x || 0) - AUTOSERVICE_BAY.x, (targetCar.z || 0) - AUTOSERVICE_BAY.z) <= AUTOSERVICE_BAY.radius;
    } else {
        let bestDist = Infinity;
        for (const car of vehicles) {
            if (!car || car.remoteDriver || car.isServiceControlled) continue;
            if (lockedSet && lockedSet.has(car.id)) continue;
            const quote = getVehicleRepairQuote(car);
            if (!quote.damaged) continue;
            const dPlayer = Math.hypot((playerPos.x || 0) - (car.x || 0), (playerPos.z || 0) - (car.z || 0));
            const carAtBay = Math.hypot((car.x || 0) - AUTOSERVICE_BAY.x, (car.z || 0) - AUTOSERVICE_BAY.z) <= AUTOSERVICE_BAY.radius;
            const maxDist = 12;
            if (dPlayer <= maxDist && (carAtBay || quote.immobilized) && dPlayer < bestDist) {
                bestDist = dPlayer;
                targetCar = car;
                isAtBay = carAtBay;
            }
        }
    }

    if (targetCar && !targetCar.isServiceControlled && !(lockedSet && lockedSet.has(targetCar.id))) {
        const quote = getVehicleRepairQuote(targetCar);
        if (quote.damaged) {
            if (isAtBay) {
                activeAutoServiceOffer = {
                    car: targetCar,
                    tow: false,
                    quote,
                    title: '🔧 Автосервис «Темп»',
                    subtitle: `Ремонт автомобиля: ${formatRubles(quote.repairCost)}`,
                    buttonLabel: 'Починить (R)'
                };
            } else if (quote.immobilized) {
                activeAutoServiceOffer = {
                    car: targetCar,
                    tow: true,
                    quote,
                    title: '🚛 Машина не на ходу! Эвакуатор «Автосервис Темп»',
                    subtitle: `Ремонт ${formatRubles(quote.repairCost)} + эвакуатор ${formatRubles(quote.towFee)} = ${formatRubles(quote.totalWithTow)}`,
                    buttonLabel: 'Вызвать эвакуатор (T)'
                };
            }
        }
    }

    if (typeof document === 'undefined') return;
    const banner = document.getElementById('autoservice-banner');
    const titleEl = document.getElementById('autoservice-title');
    const subEl = document.getElementById('autoservice-subtitle');
    const btnEl = document.getElementById('btn-autoservice-action');
    if (!banner || !titleEl || !subEl || !btnEl) return;

    if (!activeAutoServiceOffer) {
        banner.classList.add('hidden');
        return;
    }
    titleEl.textContent = activeAutoServiceOffer.title;
    subEl.textContent = activeAutoServiceOffer.subtitle;
    btnEl.textContent = activeAutoServiceOffer.buttonLabel;
    banner.classList.remove('hidden');
}
