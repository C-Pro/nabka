/**
 * Vehicle destruction model.
 *
 * A wrecked car is described by a short list of "dents" in car-local
 * coordinates (x = right, z = forward). Every dent is a small immutable-per-update
 * record canonicalized to wire precision that deterministically deforms the car
 * body mesh, weakens driving, and can knock road wheels off. The same records
 * are synced over the network, so local physics, rendering and remote clients
 * all show the same wreck.
 *
 * Pure math module: no Three.js, no DOM.
 */

export const MAX_DENTS = 8;
export const DENT_FIELDS = 8; // [x, z, r, depth, bend, poleR, nx, nz]
export const MAX_TOTAL_BEND = 1.5; // radians; bounds how far a body can curl around obstacles
export const DENT_MIN_SPEED = 4.0; // approach speed in m/s (~14 km/h) needed to dent the body
export const POLE_MIN_HEIGHT = 2.5;
export const POLE_MAX_FOOTPRINT = 0.7; // half-extent of a narrow vertical obstacle (lamp, sign)

export const IMMOBILIZE_TOTAL_THRESHOLD = 0.92;
export const IMMOBILIZE_WHEEL_COUNT = 2;
export const MIN_REPAIR_COST = 10000;
export const MAX_REPAIR_COST = 100000;
export const TOW_SERVICE_FEE = 5000;
export const AUTOSERVICE_BAY = Object.freeze({ x: 246, z: -142, radius: 14 });
export const AUTOSERVICE_EXIT_POS = Object.freeze({ x: 240, z: -135, yaw: Math.PI });

export const WHEEL_LOCAL_POSITIONS = [
    [-1.15, 1.5],
    [1.15, 1.5],
    [-1.15, -1.5],
    [1.15, -1.5]
];

const DEFAULT_ROAD_WHEELS = Object.freeze(
    WHEEL_LOCAL_POSITIONS.map(([x, z], index) => Object.freeze({ index, x, z }))
);

const ZERO_EFFECTS = Object.freeze({
    total: 0,
    engineFactor: 1,
    maxSpeedFactor: 1,
    dragAdd: 0,
    steerPull: 0,
    immobilized: false
});

const EMPTY_WHEELS_MASK = Object.freeze([false, false, false, false]);
const emptyMasksByMaxIdx = new Map([[3, EMPTY_WHEELS_MASK]]);

function getEmptyWheelsMask(maxIdx) {
    let mask = emptyMasksByMaxIdx.get(maxIdx);
    if (!mask) {
        mask = Object.freeze(new Array(maxIdx + 1).fill(false));
        emptyMasksByMaxIdx.set(maxIdx, mask);
    }
    return mask;
}

const effectsCache = new WeakMap();
const serializedCache = new WeakMap();
const detachedWheelsCache = new WeakMap();

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function smoothstep(edge0, edge1, x) {
    if (edge0 >= edge1) return x >= edge1 ? 1 : 0;
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}

const finiteOr = (v, fallback = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
};

function roundDentValue(v, decimals = 3) {
    const factor = 10 ** decimals;
    const rounded = Math.round(finiteOr(v) * factor) / factor;
    return rounded === 0 ? 0 : rounded;
}

function normalizeNormalPair(nx, nz) {
    let x = finiteOr(nx);
    let z = finiteOr(nz);
    const len = Math.hypot(x, z);
    if (len > 1.0001) {
        x /= len;
        z /= len;
    }
    x = clamp(roundDentValue(x, 3), -1, 1);
    z = clamp(roundDentValue(z, 3), -1, 1);
    const roundedLen = Math.hypot(x, z);
    if (roundedLen > 1.0001) {
        // Round toward zero to preserve unit-bound after decimal rounding.
        x = Math.trunc((x / roundedLen) * 1000) / 1000;
        z = Math.trunc((z / roundedLen) * 1000) / 1000;
        if (x === 0) x = 0;
        if (z === 0) z = 0;
    }
    return [x, z];
}

/** True when a static world collider describes a narrow vertical obstacle such as a lamp post. */
export function isPoleCollider(col) {
    if (!col) return false;
    const halfW = col.type === 'circle' ? finiteOr(col.radius) : finiteOr(col.halfW);
    const halfD = col.type === 'circle' ? finiteOr(col.radius) : finiteOr(col.halfD);
    const foot = Math.max(Math.abs(halfW), Math.abs(halfD));
    if (foot <= 0.05 || foot > POLE_MAX_FOOTPRINT) return false;
    const boxHeight = Number(col.boxHeight);
    if (Number.isFinite(boxHeight) && boxHeight > 0) {
        return boxHeight >= POLE_MIN_HEIGHT;
    }
    const height = Number(col.height);
    if (!Number.isFinite(height)) return false;
    const minY = finiteOr(col.minY, 0);
    return (height - minY) >= POLE_MIN_HEIGHT;
}

export function getPoleRadius(col) {
    if (!col) return 0.2;
    if (col.type === 'circle') return clamp(finiteOr(col.radius), 0.1, 0.6);
    return clamp(Math.min(finiteOr(col.halfW), finiteOr(col.halfD)), 0.1, 0.6);
}

function toLocalPoint(car, worldX, worldZ) {
    const yaw = finiteOr(car && car.yaw);
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const dx = worldX - finiteOr(car && car.x);
    const dz = worldZ - finiteOr(car && car.z);
    return { x: dx * cos - dz * sin, z: dx * sin + dz * cos };
}

function directionToLocal(car, worldX, worldZ) {
    const yaw = finiteOr(car && car.yaw);
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    return { x: worldX * cos - worldZ * sin, z: worldX * sin + worldZ * cos };
}

function normalizeDentRecord(raw) {
    if (!raw) return null;
    if (Array.isArray(raw)) {
        if (raw.length < DENT_FIELDS) return null;
        for (let i = 0; i < DENT_FIELDS; i++) {
            const v = raw[i];
            if (typeof v !== 'number' || !Number.isFinite(v)) return null;
        }
        const [x, z, r, depth, bend, poleR, nx, nz] = raw;
        return makeDent({ x, z, r, depth, bend, poleR, nx, nz });
    }
    return makeDent(raw);
}

function makeDent({ x, z, r, depth, bend, poleR, nx, nz }) {
    const cx = roundDentValue(x, 3);
    const cz = roundDentValue(z, 3);
    const cr = roundDentValue(r, 3);
    if (cr < 0.15 || cr > 4.5) return null;
    if (Math.abs(cx) > 5 || Math.abs(cz) > 5) return null;
    const [cnx, cnz] = normalizeNormalPair(nx, nz);
    return {
        x: cx,
        z: cz,
        r: cr,
        depth: clamp(roundDentValue(depth, 4), 0, 1.2),
        bend: clamp(roundDentValue(bend, 4), -2, 2),
        poleR: clamp(roundDentValue(poleR, 3), 0, 1),
        nx: cnx,
        nz: cnz
    };
}

/** Sanitize and canonicalize a list of dent records (objects or wire arrays). Returns a fresh array. */
export function sanitizeDents(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const raw of list) {
        const dent = normalizeDentRecord(raw);
        if (dent && out.length < MAX_DENTS) out.push(dent);
    }
    return out;
}

/** Compact wire/state representation: array of [x, z, r, depth, bend, poleR, nx, nz]. */
export function serializeDents(dents) {
    if (!Array.isArray(dents) || dents.length === 0) return undefined;
    const cached = serializedCache.get(dents);
    if (cached) return cached;
    const wire = [];
    for (let i = 0; i < dents.length && wire.length < MAX_DENTS; i++) {
        const d = normalizeDentRecord(dents[i]);
        if (!d) continue;
        wire.push([d.x, d.z, d.r, d.depth, d.bend, d.poleR, d.nx, d.nz]);
    }
    if (wire.length === 0) return undefined;
    serializedCache.set(dents, wire);
    return wire;
}

export function deserializeDents(raw) {
    return sanitizeDents(raw);
}

/** True when two dent lists carry identical canonical geometry (object or wire records). */
export function dentsEqual(a, b) {
    if (a === b) return true;
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        const x = normalizeDentRecord(a[i]);
        const y = normalizeDentRecord(b[i]);
        if (!x || !y) return false;
        if (x.x !== y.x || x.z !== y.z || x.r !== y.r || x.depth !== y.depth ||
            x.bend !== y.bend || x.poleR !== y.poleR || x.nx !== y.nx || x.nz !== y.nz) {
            return false;
        }
    }
    return true;
}

function severityForSpeed(speed) {
    return clamp((speed - DENT_MIN_SPEED) / 22, 0, 1);
}

function enforceTotalBendLimit(list, newestIndex) {
    let totalBend = 0;
    for (const d of list) totalBend += d.bend;
    if (Math.abs(totalBend) <= MAX_TOTAL_BEND) return;

    // First cap the newest dent so prior severe wraps remain intact when possible.
    if (newestIndex >= 0 && newestIndex < list.length) {
        const newest = list[newestIndex];
        const others = totalBend - newest.bend;
        if (Math.abs(others) <= MAX_TOTAL_BEND) {
            const budget = Math.max(0, MAX_TOTAL_BEND - Math.abs(others));
            const capped = roundDentValue(Math.sign(newest.bend) * Math.min(Math.abs(newest.bend), budget), 4);
            list[newestIndex] = { ...newest, bend: capped };
            return;
        }
        if (Math.sign(newest.bend) === Math.sign(totalBend)) {
            list[newestIndex] = { ...newest, bend: 0 };
        }
    }

    // Evicting or replacing a compensating bend can leave older dents above the cap.
    totalBend = 0;
    for (const d of list) totalBend += d.bend;
    const excessSign = Math.sign(totalBend);
    if (excessSign === 0 || Math.abs(totalBend) <= MAX_TOTAL_BEND) return;

    let sameSignSum = 0;
    let oppSignSum = 0;
    for (const d of list) {
        if (Math.sign(d.bend) === excessSign) sameSignSum += Math.abs(d.bend);
        else oppSignSum += Math.abs(d.bend);
    }
    const maxSameSign = Math.max(0, MAX_TOTAL_BEND + oppSignSum);
    const scale = sameSignSum > 0 ? Math.min(1, maxSameSign / sameSignSum) : 1;
    for (let i = 0; i < list.length; i++) {
        const d = list[i];
        if (Math.sign(d.bend) === excessSign) {
            // Truncate toward zero so rounding never pushes the sum back over MAX_TOTAL_BEND.
            const scaled = Math.trunc(d.bend * scale * 10000) / 10000;
            list[i] = { ...d, bend: scaled === 0 ? 0 : scaled };
        }
    }
}

function appendDent(car, dent) {
    const existing = Array.isArray(car.dents) ? car.dents : [];
    const next = existing.slice();
    const isPole = dent.poleR > 0;
    // Merge repeated contacts against the same obstacle instead of piling up dents.
    let mergedIndex = -1;
    for (let i = 0; i < next.length; i++) {
        const cur = next[i];
        if ((cur.poleR > 0) !== isPole) continue;
        if (Math.hypot(cur.x - dent.x, cur.z - dent.z) <= 0.6) { mergedIndex = i; break; }
    }
    if (mergedIndex >= 0) {
        const cur = next[mergedIndex];
        const bend = Math.abs(dent.bend) >= Math.abs(cur.bend) ? dent.bend : cur.bend;
        // Pick the complete normal vector atomically so zero components are preserved.
        const useNewNormal = Math.hypot(dent.nx, dent.nz) > 1e-4;
        const merged = makeDent({
            x: dent.x,
            z: dent.z,
            r: Math.max(cur.r, dent.r),
            depth: Math.max(cur.depth, dent.depth),
            bend,
            poleR: Math.max(cur.poleR, dent.poleR),
            nx: useNewNormal ? dent.nx : cur.nx,
            nz: useNewNormal ? dent.nz : cur.nz
        });
        if (!merged) return false;
        next[mergedIndex] = merged;
    } else {
        next.push(dent);
        while (next.length > MAX_DENTS) {
            // Drop the least damaging dent (never the newest one).
            let weakest = 0;
            let weakestScore = Infinity;
            for (let i = 0; i < next.length - 1; i++) {
                const score = next[i].depth + Math.abs(next[i].bend) * 0.25;
                if (score < weakestScore) { weakestScore = score; weakest = i; }
            }
            next.splice(weakest, 1);
        }
    }
    const newestIndex = mergedIndex >= 0 ? mergedIndex : next.length - 1;
    enforceTotalBendLimit(next, newestIndex);
    car.dents = next;
    return true;
}

function isExternalVehicle(car) {
    return Boolean(car && (car.remoteDriver || car.isServerControlled || car.isPolice));
}

/**
 * Register one impact on a car.
 * `pushNx`/`pushNz` are the world-space direction in which the obstacle pushes the car.
 * When `impact` contains pre-captured car-local contact/normal/collider fields, those
 * are used directly so multi-substep frames evaluate damage against the impact pose.
 */
export function registerVehicleImpact(car, impact, pushNx, pushNz, localOverride = null) {
    if (!car || !impact) return false;
    const speed = Math.abs(finiteOr(impact.relativeSpeed));
    const severity = severityForSpeed(speed);
    if (severity <= 0.02) return false;

    const hasLocalContact = localOverride
        && Number.isFinite(localOverride.contactX) && Number.isFinite(localOverride.contactZ);
    const localContact = hasLocalContact
        ? { x: localOverride.contactX, z: localOverride.contactZ }
        : toLocalPoint(car, finiteOr(impact.contactX, finiteOr(car.x)), finiteOr(impact.contactZ, finiteOr(car.z)));

    const hasLocalPush = localOverride
        && Number.isFinite(localOverride.nx) && Number.isFinite(localOverride.nz);
    const localPush = hasLocalPush
        ? { x: localOverride.nx, z: localOverride.nz }
        : directionToLocal(car, finiteOr(pushNx), finiteOr(pushNz));

    const collider = impact.collider;
    const pole = impact.kind === 'collider' && isPoleCollider(collider);

    if (pole) {
        const hasLocalPole = localOverride
            && Number.isFinite(localOverride.colliderX) && Number.isFinite(localOverride.colliderZ);
        const poleLocal = hasLocalPole
            ? { x: localOverride.colliderX, z: localOverride.colliderZ }
            : toLocalPoint(car, finiteOr(collider.x), finiteOr(collider.z));
        const halfWidth = Math.max(0.8, finiteOr(car.width, 2.3) / 2);
        const lateralRatio = clamp(Math.abs(poleLocal.x) / halfWidth, 0, 1);
        let side = 0;
        if (Math.abs(poleLocal.x) > 0.08) {
            side = Math.sign(poleLocal.x);
        } else if (Math.abs(localPush.x) > 0.08) {
            side = Math.sign(localPush.x);
        }
        // Continuous lateral weighting avoids discontinuous jumps or biased centered bends.
        const lateralFactor = smoothstep(0.05, 1.0, lateralRatio) * 0.75 + 0.25 * lateralRatio;
        const bend = side === 0 ? 0 : side * Math.min(1.15, 1.15 * severity * lateralFactor);
        const depth = 0.12 + 0.5 * severity;
        const r = 0.9 + 1.15 * severity;
        const dent = makeDent({
            x: poleLocal.x,
            z: poleLocal.z,
            r,
            depth,
            bend,
            poleR: getPoleRadius(collider),
            nx: 0,
            nz: 0
        });
        if (!dent) return false;
        return appendDent(car, dent);
    }

    // Wider obstacles (cars, walls, stalls, benches): local crush dent along the push normal.
    const depth = 0.08 + 0.42 * severity;
    const r = 0.75 + 0.9 * severity;
    const dent = makeDent({
        x: localContact.x,
        z: localContact.z,
        r,
        depth,
        bend: 0,
        poleR: 0,
        nx: localPush.x,
        nz: localPush.z
    });
    if (!dent) return false;
    return appendDent(car, dent);
}

/**
 * Apply crash damage for physics collision events (car-vs-world and car-vs-car).
 * Excludes external/remote/server/police vehicles. When `options.authoritativeCar`
 * is provided (including `null` while connected on foot), only that vehicle may
 * accumulate persistent damage. Returns the array of cars whose dent list changed.
 */
export function registerCrashDamage(events, options = {}) {
    const changed = new Set();
    if (!Array.isArray(events)) return [];
    const hasAuthFilter = options && Object.prototype.hasOwnProperty.call(options, 'authoritativeCar') && options.authoritativeCar !== undefined;
    const canDamage = (car) => {
        if (!car || isExternalVehicle(car)) return false;
        if (hasAuthFilter && car !== options.authoritativeCar) return false;
        return true;
    };
    for (const ev of events) {
        if (!ev) continue;
        if (ev.car && (ev.kind === 'collider' || ev.kind === 'bounds')) {
            if (!canDamage(ev.car)) continue;
            const localOverride = Number.isFinite(ev.localContactX) ? {
                contactX: ev.localContactX,
                contactZ: ev.localContactZ,
                nx: ev.localNx,
                nz: ev.localNz,
                colliderX: ev.localColliderX,
                colliderZ: ev.localColliderZ
            } : null;
            if (registerVehicleImpact(ev.car, ev, ev.nx, ev.nz, localOverride)) changed.add(ev.car);
        } else if (ev.carA && ev.carB) {
            const nx = finiteOr(ev.nx);
            const nz = finiteOr(ev.nz);
            // Event normal points from carA to carB: B pushes A along -n, A pushes B along +n.
            if (canDamage(ev.carA)) {
                const localA = Number.isFinite(ev.localContactAX) ? {
                    contactX: ev.localContactAX,
                    contactZ: ev.localContactAZ,
                    nx: ev.localPushAX,
                    nz: ev.localPushAZ
                } : null;
                if (registerVehicleImpact(ev.carA, ev, -nx, -nz, localA)) changed.add(ev.carA);
            }
            if (canDamage(ev.carB)) {
                const localB = Number.isFinite(ev.localContactBX) ? {
                    contactX: ev.localContactBX,
                    contactZ: ev.localContactBZ,
                    nx: ev.localPushBX,
                    nz: ev.localPushBZ
                } : null;
                if (registerVehicleImpact(ev.carB, ev, nx, nz, localB)) changed.add(ev.carB);
            }
        }
    }
    return Array.from(changed);
}

/** Driving penalty derived from the current dent list. Cached per immutable dent array. */
export function getVehicleDamageEffects(car) {
    const dents = car && car.dents;
    if (!Array.isArray(dents) || dents.length === 0) return ZERO_EFFECTS;
    const lost = getDetachedWheels(car);
    let lostCount = 0;
    for (let i = 0; i < lost.length; i++) {
        if (lost[i]) lostCount++;
    }
    let base = effectsCache.get(dents);
    if (!base) {
        let total = 0;
        let bendSum = 0;
        let wrapped = false;
        for (const d of dents) {
            total += clamp((finiteOr(d.depth) / 0.6) * 0.55 + (Math.abs(finiteOr(d.bend)) / 1.15) * 0.45, 0, 1);
            bendSum += finiteOr(d.bend);
            if (Math.abs(finiteOr(d.bend)) > 0.45 || finiteOr(d.depth) > 0.45) wrapped = true;
        }
        total = Math.min(1, total);
        base = Object.freeze({
            total,
            engineFactor: Math.max(0.15, 1 - 0.62 * total - (wrapped ? 0.12 : 0)),
            maxSpeedFactor: Math.max(0.25, 1 - 0.55 * total),
            dragAdd: 0.6 + 2.2 * total,
            steerPull: clamp(bendSum * 0.5, -0.65, 0.65),
            immobilized: false
        });
        effectsCache.set(dents, base);
    }
    const immobilized = lostCount >= IMMOBILIZE_WHEEL_COUNT || base.total >= IMMOBILIZE_TOTAL_THRESHOLD;
    if (!immobilized) return base;
    return {
        total: base.total,
        engineFactor: 0,
        maxSpeedFactor: 0,
        dragAdd: 4.5,
        steerPull: base.steerPull,
        immobilized: true
    };
}

/** True when a car is broken beyond mobility (lost >= 2 road wheels or severity >= 0.92). */
export function isVehicleImmobilized(car) {
    return Boolean(getVehicleDamageEffects(car).immobilized);
}

/** Compute repair cost (10,000..100,000 RUB rounded to 500) and tow quote matching Go server. */
export function getVehicleRepairQuote(car) {
    const dents = car && car.dents;
    if (!Array.isArray(dents) || dents.length === 0) {
        return {
            damaged: false,
            severity: 0,
            immobilized: false,
            repairCost: 0,
            towFee: TOW_SERVICE_FEE,
            totalWithTow: TOW_SERVICE_FEE
        };
    }
    const effects = getVehicleDamageEffects(car);
    const raw = MIN_REPAIR_COST + (MAX_REPAIR_COST - MIN_REPAIR_COST) * effects.total;
    const repairCost = clamp(Math.round(raw / 500) * 500, MIN_REPAIR_COST, MAX_REPAIR_COST);
    return {
        damaged: true,
        severity: effects.total,
        immobilized: Boolean(effects.immobilized),
        repairCost,
        towFee: TOW_SERVICE_FEE,
        totalWithTow: repairCost + TOW_SERVICE_FEE
    };
}

/**
 * Deterministic boolean mask indexed by wheel node index (wheel_0..wheel_N)
 * knocked off by the dents. Uses car._deform.roadWheels when available so
 * model-specific layouts (e.g. jimny spare wheel_0 / front-left wheel_4 and
 * roadster wheelbase) match the rendered vehicle.
 */
export function getDetachedWheels(car) {
    const dents = car && car.dents;
    const roadWheels = (car && car._deform && Array.isArray(car._deform.roadWheels))
        ? car._deform.roadWheels
        : (car && Array.isArray(car.roadWheels) ? car.roadWheels : DEFAULT_ROAD_WHEELS);
    let maxIdx = 3;
    for (let i = 0; i < roadWheels.length; i++) {
        if (roadWheels[i].index > maxIdx) maxIdx = roadWheels[i].index;
    }
    if (!Array.isArray(dents) || dents.length === 0) {
        return getEmptyWheelsMask(maxIdx);
    }
    let byLayout = detachedWheelsCache.get(dents);
    if (!byLayout) {
        byLayout = new WeakMap();
        detachedWheelsCache.set(dents, byLayout);
    }
    const cached = byLayout.get(roadWheels);
    if (cached) return cached;

    const lost = new Array(maxIdx + 1).fill(false);
    for (const d of dents) {
        if (finiteOr(d.depth) < 0.4) continue;
        const r = finiteOr(d.r);
        for (let i = 0; i < roadWheels.length; i++) {
            const w = roadWheels[i];
            if (lost[w.index]) continue;
            if (Math.hypot(w.x - finiteOr(d.x), w.z - finiteOr(d.z)) <= r * 0.95) {
                lost[w.index] = true;
            }
        }
    }
    Object.freeze(lost);
    byLayout.set(roadWheels, lost);
    return lost;
}

/**
 * Deform one car-local point by every dent. Writes the result into `out` (length >= 3).
 * `out` may alias the input values; pass fresh numbers via arguments.
 */
export function deformPoint(out, x, y, z, dents) {
    if (Array.isArray(dents)) {
        for (const d of dents) {
            const bend = finiteOr(d.bend);
            if (bend !== 0) {
                const band = Math.max(0.8, finiteOr(d.r) * 1.3);
                const dz = z - finiteOr(d.z);
                const profile = smoothstep(band * 0.08, band, Math.abs(dz));
                // Ends curl around the dent pivot in opposite directions, forming a C-shape.
                const theta = -bend * (dz >= 0 ? 1 : -1) * profile;
                if (theta !== 0) {
                    const dx = x - finiteOr(d.x);
                    const dzp = z - finiteOr(d.z);
                    const c = Math.cos(theta);
                    const s = Math.sin(theta);
                    x = finiteOr(d.x) + dx * c - dzp * s;
                    z = finiteOr(d.z) + dx * s + dzp * c;
                }
            }
            const r = finiteOr(d.r);
            const cx = finiteOr(d.x);
            const cz = finiteOr(d.z);
            const dx = x - cx;
            const dz = z - cz;
            const dist = Math.hypot(dx, dz);
            if (dist >= r) continue;
            const w = 1 - smoothstep(r * 0.55, r, dist);
            if (w <= 0) continue;
            const poleR = finiteOr(d.poleR);
            if (poleR > 0) {
                // Pole punches into the body: vertices near the axis are pushed
                // radially away from the pole, leaving a rounded cavity that hugs
                // the pole (the wrapped C-shape around the post).
                const base = Math.max(poleR, dist);
                const targetDist = base + finiteOr(d.depth) * w;
                if (dist > 1e-4) {
                    const scale = targetDist / dist;
                    x = cx + dx * scale;
                    z = cz + dz * scale;
                } else {
                    x = cx + targetDist;
                }
            } else {
                const depth = finiteOr(d.depth) * w;
                x += finiteOr(d.nx) * depth;
                z += finiteOr(d.nz) * depth;
            }
        }
    }
    out[0] = x;
    out[1] = y;
    out[2] = z;
    return out;
}

/** Convenience wrapper returning a fresh { x, y, z } point. */
export function deformVehiclePoint(x, y, z, dents) {
    const out = [x, y, z];
    deformPoint(out, x, y, z, dents);
    return { x: out[0], y: out[1], z: out[2] };
}
