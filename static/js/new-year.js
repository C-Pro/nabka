/**
 * New Year rollover schedule and announcements.
 *
 * Every hour during the worldwide New Year sweep one integer UTC offset crosses
 * midnight on January 1, starting with UTC+14 and ending with UTC-12. The server
 * broadcasts `new_year` messages for the arrival; this module mirrors the same
 * schedule so offline and local-bridge sessions still get announcements, and
 * maps each UTC offset to a Russian region / world destination label.
 */

export const NEW_YEAR_GRACE_PERIOD_MS = 60 * 1000;

export const NEW_YEAR_ZONE_LABELS = {
    14: '🎆 Новый год на острове Рождества (Кирибати) — самый первый в мире!',
    13: '🎆 Новый год в Самоа и Тонга!',
    12: '🎆 Новый год на Камчатке и Чукотке, а также в Новой Зеландии!',
    11: '🎆 Новый год в Магадане, на Сахалине и в Восточной Австралии!',
    10: '🎆 Новый год во Владивостоке и Хабаровске!',
    9: '🎆 Новый год в Якутске, Чите, Японии и Корее!',
    8: '🎆 Новый год в Иркутске, Улан-Удэ и Китае!',
    7: '🎆 Новый год в Красноярске, Новосибирске и Таиланде!',
    6: '🎆 Новый год в Омске и Бангладеш!',
    5: '🎆 Новый год в Екатеринбурге, Челябинске и Казахстане!',
    4: '🎆 Новый год в Самаре, Саратове и Дубае!',
    3: '🎆 Новый год в Москве, Санкт-Петербурге и Турции!',
    2: '🎆 Новый год в Калининграде и Египте!',
    1: '🎆 Новый год в Берлине, Париже и Риме!',
    0: '🎆 Новый год в Лондоне и Лиссабоне!',
    '-1': '🎆 Новый год на Азорских островах!',
    '-2': '🎆 Новый год на Фернанду-ди-Норонья!',
    '-3': '🎆 Новый год в Рио-де-Жанейро и Буэнос-Айресе!',
    '-4': '🎆 Новый год в Нью-Йорке и Каракасе!',
    '-5': '🎆 Новый год в Чикаго, Боготе и Лиме!',
    '-6': '🎆 Новый год в Мехико и Хьюстоне!',
    '-7': '🎆 Новый год в Денвере!',
    '-8': '🎆 Новый год в Лос-Анджелесе и Сиэтле!',
    '-9': '🎆 Новый год на Аляске!',
    '-10': '🎆 Новый год на Гавайях!',
    '-11': '🎆 Новый год в Американском Самоа!',
    '-12': '🎆 Новый год на островах Бейкер и Хауленд — последний в мире!'
};

export const NEW_YEAR_OFFSETS = Object.keys(NEW_YEAR_ZONE_LABELS)
    .map(Number)
    .sort((a, b) => b - a);

const HOUR_MS = 3600 * 1000;

export function getNewYearLabel(offsetHours) {
    const label = NEW_YEAR_ZONE_LABELS[Number(offsetHours)];
    return typeof label === 'string' ? label : null;
}

export function newYearEventKey(year, offsetHours) {
    return `${year}:${offsetHours}`;
}

/**
 * UTC timestamp when January 1 00:00 local time occurs for the given integer offset.
 */
export function newYearEventUtcTimestamp(year, offsetHours) {
    return Date.UTC(year, 0, 1, 0, 0, 0, 0) - offsetHours * HOUR_MS;
}

export function createNewYearEvent(offsetHours, year) {
    const offset = Number(offsetHours);
    const y = Number(year);
    const label = getNewYearLabel(offset);
    if (!Number.isInteger(offset) || !Number.isInteger(y) || !label) return null;
    return {
        offsetHours: offset,
        year: y,
        key: newYearEventKey(y, offset),
        eventTime: newYearEventUtcTimestamp(y, offset),
        label
    };
}

/**
 * Returns the New Year event currently due (within grace of its local midnight).
 * Mirrors the server's hour calculation so fallback scheduling matches broadcasts.
 */
export function getNewYearEvent(now = Date.now(), gracePeriodMs = NEW_YEAR_GRACE_PERIOD_MS) {
    const nowMs = Number(now);
    if (!Number.isFinite(nowMs)) return null;
    for (const offsetHours of NEW_YEAR_OFFSETS) {
        const localYear = new Date(nowMs + offsetHours * HOUR_MS).getUTCFullYear();
        const event = createNewYearEvent(offsetHours, localYear);
        if (!event) continue;
        if (nowMs >= event.eventTime && nowMs < event.eventTime + gracePeriodMs) {
            return event;
        }
    }
    return null;
}

/**
 * Earliest New Year event not yet fired whose grace window has not expired.
 * With `strictlyAfter`, events already at or before `now` are skipped, which is
 * what the scheduler timer wants so a suppressed event cannot cause a busy loop.
 */
export function getNextNewYearEvent(
    now = Date.now(),
    firedEvents = null,
    gracePeriodMs = NEW_YEAR_GRACE_PERIOD_MS,
    { strictlyAfter = false } = {}
) {
    const nowMs = Number(now);
    if (!Number.isFinite(nowMs)) return null;
    const baseYear = new Date(nowMs).getUTCFullYear();
    let best = null;
    for (const year of [baseYear - 1, baseYear, baseYear + 1]) {
        for (const offsetHours of NEW_YEAR_OFFSETS) {
            const event = createNewYearEvent(offsetHours, year);
            if (!event) continue;
            if (strictlyAfter) {
                if (event.eventTime <= nowMs) continue;
            } else if (event.eventTime + gracePeriodMs <= nowMs) {
                continue;
            }
            if (firedEvents) {
                const fired = typeof firedEvents.has === 'function'
                    ? firedEvents.has(event.key)
                    : Boolean(firedEvents[event.key]);
                if (fired) continue;
            }
            if (!best || event.eventTime < best.eventTime) best = event;
        }
    }
    return best;
}

export class NewYearScheduler {
    constructor(options = {}) {
        this.getNow = options.getNow || (() => Date.now());
        this.pageOpenedAt = options.pageOpenedAt !== undefined ? options.pageOpenedAt : this.getNow();
        this.onAnnounce = options.onAnnounce || null;
        this.gracePeriodMs = options.gracePeriodMs || NEW_YEAR_GRACE_PERIOD_MS;
        this.firedEvents = options.firedEvents instanceof Set ? options.firedEvents : new Set(options.firedEvents || []);
        this.shouldRun = options.shouldRun || null;
        this.timerId = null;
        this.intervalId = null;
        this.boundCheck = this.checkAndFire.bind(this);
        this.started = false;
    }

    checkAndFire() {
        if (typeof this.shouldRun === 'function' && !this.shouldRun()) {
            this.scheduleNextTimer();
            return;
        }
        const now = this.getNow();
        const event = getNewYearEvent(now, this.gracePeriodMs);
        if (event) {
            const alreadyFired = this.firedEvents.has
                ? this.firedEvents.has(event.key)
                : Boolean(this.firedEvents[event.key]);
            if (!alreadyFired && this.pageOpenedAt <= event.eventTime) {
                if (typeof this.firedEvents.add === 'function') {
                    this.firedEvents.add(event.key);
                } else {
                    this.firedEvents[event.key] = true;
                }
                if (typeof this.onAnnounce === 'function') {
                    try {
                        this.onAnnounce(event);
                    } catch (err) {
                        console.warn('Error during New Year onAnnounce callback:', err);
                    }
                }
            }
        }
        this.scheduleNextTimer();
    }

    scheduleNextTimer() {
        if (!this.started) return;
        if (this.timerId !== null) {
            clearTimeout(this.timerId);
            this.timerId = null;
        }
        const now = this.getNow();
        const next = getNextNewYearEvent(now, this.firedEvents, this.gracePeriodMs, { strictlyAfter: true });
        if (!next) return;
        const delay = Math.max(0, next.eventTime - now);
        this.timerId = setTimeout(this.boundCheck, delay);
    }

    start() {
        if (this.started) return;
        this.started = true;
        this.checkAndFire();
        if (typeof setInterval !== 'undefined') {
            this.intervalId = setInterval(this.boundCheck, 1500);
        }
        if (typeof document !== 'undefined' && document.addEventListener) {
            document.addEventListener('visibilitychange', this.boundCheck);
        }
        if (typeof window !== 'undefined' && window.addEventListener) {
            window.addEventListener('focus', this.boundCheck);
            window.addEventListener('pageshow', this.boundCheck);
        }
    }

    dispose() {
        this.started = false;
        if (this.timerId !== null) {
            clearTimeout(this.timerId);
            this.timerId = null;
        }
        if (this.intervalId !== null) {
            clearInterval(this.intervalId);
            this.intervalId = null;
        }
        if (typeof document !== 'undefined' && document.removeEventListener) {
            document.removeEventListener('visibilitychange', this.boundCheck);
        }
        if (typeof window !== 'undefined' && window.removeEventListener) {
            window.removeEventListener('focus', this.boundCheck);
            window.removeEventListener('pageshow', this.boundCheck);
        }
    }
}