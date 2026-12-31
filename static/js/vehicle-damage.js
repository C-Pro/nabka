/**
 * Vehicle destruction model.
 *
 * A wrecked car is described by a short list of "dents" in car-local
 * coordinates (x = right, z = forward). Every dent is a small immutable-per-update
 * record that deterministically deforms the car body mesh, weakens driving,
 * and can knock wheels off. The same records are synced over the network, so
 * local physics, rendering and remote clients all show the same wreck.
 *
 * Pure math module: no Three.js, no DOM.
 */

export const MAX_DENTS = 8;
export const DENT_FIELDS = 8; // [x, z, r, depth, bend, poleR, nx, nz]
export const MAX_TOTAL_BEND = 1.5; // radians; bounds how far a body can curl around obstacles
export const DENT_MIN_SPEED = 4.0; // approach speed in m/s (~14 km/h) needed to dent the body
export const POLE_MIN_HEIGHT = 2.5;
export const POLE_MAX_FOOTPRINT = 0.7; // half-extent of a narrow vertical obstacle (lamp, sign)

export const WHEEL_LOCAL_POSITIONS = [
    [-1.15, 1.5],
    [1.15, 1.5],
    [-1.15, -1.5],
    [1.15, -1.5]
];

const ZERO_EFFECTS = Object.freeze({
    total: 0,
    engineFactor: 1,
    maxSpeedFactor: 1,
    dragAdd: 0,
    steerPull: 0
});

const effectsCache = new WeakMap();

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

/** True when a static world collider describes a narrow vertical obstacle such as a lamp post. */
export function isPoleCollider(col) {
    if (!col) return false;
    const halfW = col.type === 'circle' ? finiteOr(col.radius) : finiteOr(col.halfW);
    const halfD = col.type === 'circle' ? finiteOr(col.radius) : finiteOr(col.halfD);
    const foot = Math.max(Math.abs(halfW), Math.abs(halfD));
    if (foot <= 0.05 || foot > POLE_MAX_FOOTPRINT) return false;
    const minY = finiteOr(col.minY, 0);
    const height = Math.max(finiteOr(col.height), finiteOr(col.boxHeight, 0));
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
        const [x, z, r, depth, bend, poleR, nx, nz] = raw.map(v => Number(v));
        return makeDent({ x, z, r, depth, bend, poleR, nx, nz });
    }
    return makeDent(raw);
}

function makeDent({ x, z, r, depth, bend, poleR, nx, nz }) {
    const dent = {
        x: finiteOr(x),
        z: finiteOr(z),
        r: finiteOr(r),
        depth: finiteOr(depth),
        bend: finiteOr(bend),
        poleR: finiteOr(poleR),
        nx: finiteOr(nx),
        nz: finiteOr(nz)
    };
    if (dent.r < 0.15 || dent.r > 4.5) return null;
    if (Math.abs(dent.x) > 5 || Math.abs(dent.z) > 5) return null;
    dent.depth = clamp(dent.depth, 0, 1.2);
    dent.bend = clamp(dent.bend, -2, 2);
    dent.poleR = clamp(dent.poleR, 0, 1);
    const nLen = Math.hypot(dent.nx, dent.nz);
    if (nLen > 1.0001) {
        dent.nx /= nLen;
        dent.nz /= nLen;
    }
    return dent;
}

/** Sanitize a list of dent records (objects or wire arrays). Returns a fresh array. */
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
    const round = (v, p = 3) => Math.round(finiteOr(v) * 10 ** p) / 10 ** p;
    return dents.slice(0, MAX_DENTS).map(d => [
        round(d.x), round(d.z), round(d.r), round(d.depth, 4),
        round(d.bend, 4), round(d.poleR), round(d.nx), round(d.nz)
    ]);
}

export function deserializeDents(raw) {
    return sanitizeDents(raw);
}

/** True when two dent lists carry identical geometry (object or wire records). */
export function dentsEqual(a, b) {
    if (a === b) return true;
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        const x = normalizeDentRecord(a[i]);
        const y = normalizeDentRecord(b[i]);
        if (!x || !y) return false;
        if (x.x !== y.x || x.z !== y.z || x.r !== y.r || x.depth !== y.depth ||
            x.bend !== y.bend || x.poleR !== y.poleR || x.nx !== y.nx || x.nz !== y.nz) {
            // Wire serialization rounds to 3-4 decimals; treat that as equal.
            const eps = 1.5e-3;
            if (Math.abs(x.x - y.x) > eps || Math.abs(x.z - y.z) > eps || Math.abs(x.r - y.r) > eps ||
                Math.abs(x.depth - y.depth) > eps || Math.abs(x.bend - y.bend) > eps ||
                Math.abs(x.poleR - y.poleR) > eps || Math.abs(x.nx - y.nx) > eps || Math.abs(x.nz - y.nz) > eps) {
                return false;
            }
        }
    }
    return true;
}

function severityForSpeed(speed) {
    return clamp((speed - DENT_MIN_SPEED) / 22, 0, 1);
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
        next[mergedIndex] = {
            x: dent.x,
            z: dent.z,
            r: Math.max(cur.r, dent.r),
            depth: Math.max(cur.depth, dent.depth),
            bend,
            poleR: Math.max(cur.poleR, dent.poleR),
            nx: dent.nx || cur.nx,
            nz: dent.nz || cur.nz
        };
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
    let totalBend = 0;
    for (const d of next) totalBend += d.bend;
    if (Math.abs(totalBend) > MAX_TOTAL_BEND) {
        const newest = next[newestIndex];
        const others = totalBend - newest.bend;
        const budget = Math.max(0, MAX_TOTAL_BEND - Math.abs(others));
        const capped = Math.sign(newest.bend) * Math.min(Math.abs(newest.bend), budget);
        next[newestIndex] = { ...newest, bend: capped };
    }
    car.dents = next;
}

/**
 * Register one impact on a car.
 * `pushNx`/`pushNz` are the world-space direction in which the obstacle pushes the car.
 */
export function registerVehicleImpact(car, impact, pushNx, pushNz) {
    if (!car || !impact) return false;
    const speed = Math.abs(finiteOr(impact.relativeSpeed));
    const severity = severityForSpeed(speed);
    if (severity <= 0.02) return false;

    const contactX = finiteOr(impact.contactX, finiteOr(car.x));
    const contactZ = finiteOr(impact.contactZ, finiteOr(car.z));
    const localContact = toLocalPoint(car, contactX, contactZ);
    const localPush = directionToLocal(car, finiteOr(pushNx), finiteOr(pushNz));
    const collider = impact.collider;
    const pole = impact.kind === 'collider' && isPoleCollider(collider);

    if (pole) {
        const poleLocal = toLocalPoint(car, finiteOr(collider.x), finiteOr(collider.z));
        const halfWidth = Math.max(0.8, finiteOr(car.width, 2.3) / 2);
        const lateralRatio = clamp(Math.abs(poleLocal.x) / halfWidth, 0, 1);
        const side = Math.abs(poleLocal.x) > 0.35
            ? Math.sign(poleLocal.x)
            : (Math.sign(localPush.x) || 1);
        const lateralFactor = Math.abs(poleLocal.x) > 0.35 ? 0.45 + 0.55 * lateralRatio : 0.35;
        const bend = side * Math.min(1.15, 1.15 * severity * lateralFactor);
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
        appendDent(car, dent);
        return true;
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
    appendDent(car, dent);
    return true;
}

/**
 * Apply crash damage for physics collision events (car-vs-world and car-vs-car).
 * Returns the array of cars whose dent list changed.
 */
export function registerCrashDamage(events) {
    const changed = new Set();
    if (!Array.isArray(events)) return [];
    for (const ev of events) {
        if (!ev) continue;
        if (ev.car && (ev.kind === 'collider' || ev.kind === 'bounds')) {
            if (registerVehicleImpact(ev.car, ev, ev.nx, ev.nz)) changed.add(ev.car);
        } else if (ev.carA && ev.carB) {
            const nx = finiteOr(ev.nx);
            const nz = finiteOr(ev.nz);
            // Event normal points from carA to carB: B pushes A along -n, A pushes B along +n.
            if (registerVehicleImpact(ev.carA, ev, -nx, -nz)) changed.add(ev.carA);
            if (registerVehicleImpact(ev.carB, ev, nx, nz)) changed.add(ev.carB);
        }
    }
    return Array.from(changed);
}

/** Driving penalty derived from the current dent list. Cached per immutable dent array. */
export function getVehicleDamageEffects(car) {
    const dents = car && car.dents;
    if (!Array.isArray(dents) || dents.length === 0) return ZERO_EFFECTS;
    let effects = effectsCache.get(dents);
    if (effects) return effects;
    let total = 0;
    let bendSum = 0;
    let wrapped = false;
    for (const d of dents) {
        total += clamp((finiteOr(d.depth) / 0.6) * 0.55 + (Math.abs(finiteOr(d.bend)) / 1.15) * 0.45, 0, 1);
        bendSum += finiteOr(d.bend);
        if (Math.abs(finiteOr(d.bend)) > 0.45 || finiteOr(d.depth) > 0.45) wrapped = true;
    }
    total = Math.min(1, total);
    effects = Object.freeze({
        total,
        engineFactor: Math.max(0.15, 1 - 0.62 * total - (wrapped ? 0.12 : 0)),
        maxSpeedFactor: Math.max(0.25, 1 - 0.55 * total),
        dragAdd: 0.6 + 2.2 * total,
        steerPull: clamp(bendSum * 0.5, -0.65, 0.65)
    });
    effectsCache.set(dents, effects);
    return effects;
}

/** Deterministic set of wheel indices (wheel_0..wheel_3) knocked off by the dents. */
export function getDetachedWheels(car) {
    const lost = [false, false, false, false];
    const dents = car && car.dents;
    if (!Array.isArray(dents)) return lost;
    for (const d of dents) {
        if (finiteOr(d.depth) < 0.4) continue;
        const r = finiteOr(d.r);
        for (let i = 0; i < WHEEL_LOCAL_POSITIONS.length; i++) {
            if (lost[i]) continue;
            const [wx, wz] = WHEEL_LOCAL_POSITIONS[i];
            if (Math.hypot(wx - finiteOr(d.x), wz - finiteOr(d.z)) <= r * 0.95) lost[i] = true;
        }
    }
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