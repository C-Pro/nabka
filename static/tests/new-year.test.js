import { describe, test, expect } from 'bun:test';
import {
    NEW_YEAR_GRACE_PERIOD_MS,
    NEW_YEAR_OFFSETS,
    NEW_YEAR_ZONE_LABELS,
    getNewYearLabel,
    createNewYearEvent,
    getNewYearEvent,
    getNextNewYearEvent,
    NewYearScheduler
} from '../js/new-year.js';
import { MultiplayerClient } from '../js/network.js';

describe('New Year rollover zones and labels', () => {
    test('every integer UTC offset from +14 to -12 has an announcement label', () => {
        expect(NEW_YEAR_OFFSETS.length).toBe(27);
        expect(NEW_YEAR_OFFSETS[0]).toBe(14);
        expect(NEW_YEAR_OFFSETS[NEW_YEAR_OFFSETS.length - 1]).toBe(-12);
        for (let offset = 14; offset >= -12; offset--) {
            const label = getNewYearLabel(offset);
            expect(typeof label).toBe('string');
            expect(label.startsWith('🎆 Новый год')).toBe(true);
        }
    });

    test('labels name Russian regions and destinations beyond Russia', () => {
        expect(getNewYearLabel(12)).toContain('Камчатке');
        expect(getNewYearLabel(11)).toContain('Магадане');
        expect(getNewYearLabel(10)).toContain('Владивостоке');
        expect(getNewYearLabel(9)).toContain('Якутске');
        expect(getNewYearLabel(8)).toContain('Иркутске');
        expect(getNewYearLabel(7)).toContain('Красноярске');
        expect(getNewYearLabel(6)).toContain('Омске');
        expect(getNewYearLabel(5)).toContain('Екатеринбурге');
        expect(getNewYearLabel(4)).toContain('Самаре');
        expect(getNewYearLabel(3)).toContain('Москве');
        expect(getNewYearLabel(2)).toContain('Калининграде');
        expect(getNewYearLabel(14)).toContain('Кирибати');
        expect(getNewYearLabel(0)).toContain('Лондоне');
        expect(getNewYearLabel(-5)).toContain('Чикаго');
        expect(getNewYearLabel(-12)).toContain('Бейкер');
        expect(getNewYearLabel(99)).toBe(null);
        expect(NEW_YEAR_ZONE_LABELS[10]).toBe(getNewYearLabel(10));
    });
});

describe('New Year event timing matches the hourly UTC sweep', () => {
    const cases = [
        [Date.UTC(2026, 11, 31, 9, 59, 59), null],
        [Date.UTC(2026, 11, 31, 10, 0, 0), 14],
        [Date.UTC(2026, 11, 31, 10, 0, 59), 14],
        [Date.UTC(2026, 11, 31, 10, 1, 0), null],
        [Date.UTC(2026, 11, 31, 12, 0, 0), 12],   // Kamchatka
        [Date.UTC(2026, 11, 31, 14, 0, 0), 10],   // Vladivostok
        [Date.UTC(2026, 11, 31, 21, 0, 0), 3],    // Moscow
        [Date.UTC(2027, 0, 1, 0, 0, 0), 0],       // London
        [Date.UTC(2027, 0, 1, 5, 0, 0), -5],      // New York
        [Date.UTC(2027, 0, 1, 12, 0, 0), -12],    // Baker Island
        [Date.UTC(2027, 0, 1, 12, 1, 0), null]
    ];

    test('getNewYearEvent matches expected offsets and grace window', () => {
        for (const [at, expectedOffset] of cases) {
            const event = getNewYearEvent(at);
            if (expectedOffset === null) {
                expect(event).toBe(null);
            } else {
                expect(event).not.toBe(null);
                expect(event.offsetHours).toBe(expectedOffset);
                expect(event.year).toBe(2027);
                expect(event.label).toBe(getNewYearLabel(expectedOffset));
            }
        }
    });

    test('hourly sweep produces 27 distinct zones in descending order', () => {
        const start = Date.UTC(2026, 11, 31, 10, 0, 0);
        const seen = new Set();
        for (let i = 0; i < 27; i++) {
            const event = getNewYearEvent(start + i * 3600 * 1000);
            expect(event).not.toBe(null);
            expect(event.offsetHours).toBe(14 - i);
            seen.add(event.offsetHours);
        }
        expect(seen.size).toBe(27);
    });

    test('createNewYearEvent rejects unknown offsets and non-integer years', () => {
        expect(createNewYearEvent(10, 2027)).toMatchObject({ offsetHours: 10, year: 2027, key: '2027:10' });
        expect(createNewYearEvent(5.5, 2027)).toBe(null);
        expect(createNewYearEvent(99, 2027)).toBe(null);
        expect(createNewYearEvent(10, 'abc')).toBe(null);
        expect(createNewYearEvent(10, 2027.5)).toBe(null);
    });

    test('getNextNewYearEvent respects fired events and strictlyAfter', () => {
        const duringGrace = Date.UTC(2026, 11, 31, 10, 0, 30);
        const fired = new Set();

        const current = getNextNewYearEvent(duringGrace, fired);
        expect(new Date(current.eventTime).getTime()).toBe(Date.UTC(2026, 11, 31, 10, 0, 0));

        fired.add('2027:14');
        const nextAfterFire = getNextNewYearEvent(duringGrace, fired, NEW_YEAR_GRACE_PERIOD_MS, { strictlyAfter: true });
        expect(nextAfterFire.offsetHours).toBe(13);
        expect(new Date(nextAfterFire.eventTime).getTime()).toBe(Date.UTC(2026, 11, 31, 11, 0, 0));

        const afterAll = Date.UTC(2027, 0, 1, 12, 1, 0);
        const nextYear = getNextNewYearEvent(afterAll, fired);
        expect(nextYear.year).toBe(2028);
        expect(new Date(nextYear.eventTime).getTime()).toBe(Date.UTC(2027, 11, 31, 10, 0, 0));
    });
});

describe('NewYearScheduler lifecycle and eligibility', () => {
    const vladivostokMidnight = Date.UTC(2026, 11, 31, 14, 0, 0);

    test('announces each hourly zone once and does not repeat within grace', () => {
        let now = vladivostokMidnight - 5000;
        const announced = [];
        const fired = new Set();
        const scheduler = new NewYearScheduler({
            getNow: () => now,
            pageOpenedAt: now,
            firedEvents: fired,
            onAnnounce: (event) => announced.push(event)
        });

        scheduler.start();
        expect(announced.length).toBe(0);

        now = vladivostokMidnight;
        scheduler.checkAndFire();
        expect(announced.length).toBe(1);
        expect(announced[0].offsetHours).toBe(10);
        expect(announced[0].label).toContain('Владивостоке');
        expect(fired.has('2027:10')).toBe(true);

        now = vladivostokMidnight + 30000;
        scheduler.checkAndFire();
        expect(announced.length).toBe(1);

        now = vladivostokMidnight + 3600 * 1000; // UTC+9 zone
        scheduler.checkAndFire();
        expect(announced.length).toBe(2);
        expect(announced[1].offsetHours).toBe(9);

        scheduler.dispose();
        expect(scheduler.started).toBe(false);
        expect(scheduler.timerId).toBeNull();
        expect(scheduler.intervalId).toBeNull();
    });

    test('suppresses retroactive announcement when page opened after midnight', () => {
        const now = vladivostokMidnight + 10000;
        const announced = [];
        const scheduler = new NewYearScheduler({
            getNow: () => now,
            pageOpenedAt: vladivostokMidnight + 5000,
            onAnnounce: (event) => announced.push(event)
        });

        scheduler.start();
        scheduler.checkAndFire();
        expect(announced.length).toBe(0);
        scheduler.dispose();
    });

    test('waits for shouldRun before announcing inside grace window', () => {
        let now = vladivostokMidnight;
        let allowed = false;
        const announced = [];
        const scheduler = new NewYearScheduler({
            getNow: () => now,
            pageOpenedAt: vladivostokMidnight - 1000,
            shouldRun: () => allowed,
            onAnnounce: (event) => announced.push(event)
        });

        scheduler.start();
        expect(announced.length).toBe(0);

        allowed = true;
        now = vladivostokMidnight + 20000;
        scheduler.checkAndFire();
        expect(announced.length).toBe(1);
        expect(announced[0].offsetHours).toBe(10);

        scheduler.checkAndFire();
        expect(announced.length).toBe(1);
        scheduler.dispose();
    });
});

describe('MultiplayerClient celebrateNewYear', () => {
    test('records the event key and accepts server payload fields', () => {
        MultiplayerClient.handledNewYearEvents.clear();
        const before = MultiplayerClient.handledNewYearEvents.size;
        const ok = MultiplayerClient.celebrateNewYear({ offset_hours: 10, year: 2027 });
        expect(ok).toBe(true);
        expect(MultiplayerClient.handledNewYearEvents.size).toBe(before + 1);
        expect(MultiplayerClient.handledNewYearEvents.has('2027:10')).toBe(true);
        expect(MultiplayerClient.celebrateNewYear({ offset_hours: 99, year: 2027 })).toBe(false);
        expect(MultiplayerClient.celebrateNewYear(null)).toBe(false);
    });
});