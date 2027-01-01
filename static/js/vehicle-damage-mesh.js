/**
 * Three.js adapter for vehicle destruction: subdivides car shell meshes and
 * bakes deterministic dent records (see vehicle-damage.js) into their geometry.
 *
 * Runs in the browser where the global THREE is available. All structural
 * decisions (which dents exist, wheel loss) come from the pure damage module.
 */

import { deformPoint } from './vehicle-damage.js';

export const MAX_SUBDIV_DEPTH = 4;
export const MAX_EDGE_LENGTH = 0.45;
const WHEEL_NAME_RE = /^wheel_(\d+)$/i;

function getTHREE() {
    if (typeof THREE !== 'undefined') return THREE;
    if (typeof globalThis !== 'undefined' && globalThis.THREE) return globalThis.THREE;
    return null;
}

/**
 * Recursively split triangles until every edge is <= maxEdge (or depth limit).
 * When `attrs` is provided (e.g. `{ uv: { data, size: 2 }, color: { data, size: 3 } }`),
 * attributes are linearly interpolated at edge midpoints and appended to `outAttrs`.
 */
export function subdivideTriangles(soup, maxEdge = MAX_EDGE_LENGTH, maxDepth = MAX_SUBDIV_DEPTH, attrs = null, outAttrs = null) {
    const out = [];
    const maxEdgeSq = maxEdge * maxEdge;
    const attrSpecs = [];
    if (attrs && outAttrs) {
        for (const key of Object.keys(attrs)) {
            const spec = attrs[key];
            if (!spec || !spec.data || !spec.size) continue;
            if (!outAttrs[key]) outAttrs[key] = [];
            attrSpecs.push({ key, data: spec.data, size: spec.size, out: outAttrs[key] });
        }
    }

    const pushAttr = (spec, a, b, c) => {
        for (let k = 0; k < spec.size; k++) spec.out.push(a[k]);
        for (let k = 0; k < spec.size; k++) spec.out.push(b[k]);
        for (let k = 0; k < spec.size; k++) spec.out.push(c[k]);
    };

    const midpoint = (a, b) => a.map((v, i) => (v + b[i]) * 0.5);

    const readTriAttr = (spec, triIdx) => {
        const base = triIdx * 3 * spec.size;
        const a = new Array(spec.size);
        const b = new Array(spec.size);
        const c = new Array(spec.size);
        for (let k = 0; k < spec.size; k++) {
            a[k] = spec.data[base + k];
            b[k] = spec.data[base + spec.size + k];
            c[k] = spec.data[base + spec.size * 2 + k];
        }
        return [a, b, c];
    };

    const split = (ax, ay, az, bx, by, bz, cx, cy, cz, depth, triAttrs) => {
        const ab = (ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2;
        const bc = (bx - cx) ** 2 + (by - cy) ** 2 + (bz - cz) ** 2;
        const ca = (cx - ax) ** 2 + (cy - ay) ** 2 + (cz - az) ** 2;
        const longest = Math.max(ab, bc, ca);
        if (longest <= maxEdgeSq || depth >= maxDepth) {
            out.push(ax, ay, az, bx, by, bz, cx, cy, cz);
            for (let s = 0; s < attrSpecs.length; s++) {
                const [ta, tb, tc] = triAttrs[s];
                pushAttr(attrSpecs[s], ta, tb, tc);
            }
            return;
        }
        if (longest === ab) {
            const mx = (ax + bx) / 2, my = (ay + by) / 2, mz = (az + bz) / 2;
            const leftAttrs = triAttrs.map(([ta, tb, tc]) => [ta, midpoint(ta, tb), tc]);
            const rightAttrs = triAttrs.map(([ta, tb, tc]) => [midpoint(ta, tb), tb, tc]);
            split(ax, ay, az, mx, my, mz, cx, cy, cz, depth + 1, leftAttrs);
            split(mx, my, mz, bx, by, bz, cx, cy, cz, depth + 1, rightAttrs);
        } else if (longest === bc) {
            const mx = (bx + cx) / 2, my = (by + cy) / 2, mz = (bz + cz) / 2;
            const leftAttrs = triAttrs.map(([ta, tb, tc]) => [ta, tb, midpoint(tb, tc)]);
            const rightAttrs = triAttrs.map(([ta, tb, tc]) => [ta, midpoint(tb, tc), tc]);
            split(ax, ay, az, bx, by, bz, mx, my, mz, depth + 1, leftAttrs);
            split(ax, ay, az, mx, my, mz, cx, cy, cz, depth + 1, rightAttrs);
        } else {
            const mx = (cx + ax) / 2, my = (cy + ay) / 2, mz = (cz + az) / 2;
            const leftAttrs = triAttrs.map(([ta, tb, tc]) => [ta, tb, midpoint(tc, ta)]);
            const rightAttrs = triAttrs.map(([ta, tb, tc]) => [midpoint(tc, ta), tb, tc]);
            split(ax, ay, az, bx, by, bz, mx, my, mz, depth + 1, leftAttrs);
            split(mx, my, mz, bx, by, bz, cx, cy, cz, depth + 1, rightAttrs);
        }
    };

    for (let i = 0, triIdx = 0; i + 8 < soup.length; i += 9, triIdx++) {
        const triAttrs = attrSpecs.map(spec => readTriAttr(spec, triIdx));
        split(soup[i], soup[i + 1], soup[i + 2], soup[i + 3], soup[i + 4], soup[i + 5], soup[i + 6], soup[i + 7], soup[i + 8], 0, triAttrs);
    }
    return out;
}

function transformPoint(m, x, y, z, out, offset) {
    const e = m.elements;
    out[offset] = e[0] * x + e[4] * y + e[8] * z + e[12];
    out[offset + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    out[offset + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
}

function matrixDeterminant3(m) {
    const e = m.elements;
    return (
        e[0] * (e[5] * e[10] - e[9] * e[6]) -
        e[4] * (e[1] * e[10] - e[9] * e[2]) +
        e[8] * (e[1] * e[6] - e[5] * e[2])
    );
}

function readAttrTuple(attr, index, size) {
    const out = new Array(size);
    if (size >= 1) out[0] = typeof attr.getX === 'function' ? attr.getX(index) : 0;
    if (size >= 2) out[1] = typeof attr.getY === 'function' ? attr.getY(index) : 0;
    if (size >= 3) out[2] = typeof attr.getZ === 'function' ? attr.getZ(index) : 0;
    if (size >= 4) out[3] = typeof attr.getW === 'function' ? attr.getW(index) : 1;
    return out;
}

function canReadAttr(attr, size) {
    if (!attr || typeof attr.getX !== 'function') return false;
    if (size >= 2 && typeof attr.getY !== 'function') return false;
    if (size >= 3 && typeof attr.getZ !== 'function') return false;
    if (size >= 4 && typeof attr.getW !== 'function') return false;
    return true;
}

function isRoadWheelLocalPos(x, y) {
    // Exclude high-mounted or centerline spare wheels (e.g. jimny.glb tailgate wheel_0).
    return y <= 0.75 && Math.abs(x) >= 0.4;
}

const NO_CHANGE_RESULT = Object.freeze({ changed: false, wheelsLost: Object.freeze([]), wheelsRestored: Object.freeze([]) });

function buildDeformRecord(THREE, mesh, toRoot, maxEdge) {
    const srcGeom = mesh.geometry;
    // Skip multi-material geometries so per-group material assignments are preserved,
    // while still deforming single-material BoxGeometry/fallback meshes that carry groups.
    if (Array.isArray(mesh.material) && Array.isArray(srcGeom.groups) && srcGeom.groups.length > 0) return null;

    const posAttr = srcGeom.attributes.position;
    if (!posAttr || posAttr.itemSize !== 3 || !canReadAttr(posAttr, 3)) return null;
    const index = srcGeom.index;
    const count = index ? index.count : posAttr.count;
    if (!Number.isFinite(count) || count < 3 || count % 3 !== 0) return null;
    if (index) {
        for (let i = 0; i < count; i++) {
            const vi = index.getX(i);
            if (!Number.isInteger(vi) || vi < 0 || vi >= posAttr.count) return null;
        }
    }

    const soup = [];
    const attrs = {};
    const outAttrs = {};

    const uvAttr = srcGeom.attributes.uv;
    if (uvAttr && uvAttr.itemSize === 2 && canReadAttr(uvAttr, 2)) {
        attrs.uv = { data: [], size: 2 };
    }
    const colorAttr = srcGeom.attributes.color;
    if (colorAttr && (colorAttr.itemSize === 3 || colorAttr.itemSize === 4) && canReadAttr(colorAttr, colorAttr.itemSize)) {
        attrs.color = { data: [], size: colorAttr.itemSize };
    }

    const v = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
        const vi = index ? index.getX(i) : i;
        v.fromBufferAttribute(posAttr, vi).applyMatrix4(toRoot);
        soup.push(v.x, v.y, v.z);
        if (attrs.uv) {
            const uv = readAttrTuple(uvAttr, vi, 2);
            attrs.uv.data.push(uv[0], uv[1]);
        }
        if (attrs.color) {
            const col = readAttrTuple(colorAttr, vi, attrs.color.size);
            for (let k = 0; k < attrs.color.size; k++) attrs.color.data.push(col[k]);
        }
    }

    const hasAttrs = Object.keys(attrs).length > 0;
    const subdivided = subdivideTriangles(soup, maxEdge, MAX_SUBDIV_DEPTH, hasAttrs ? attrs : null, hasAttrs ? outAttrs : null);
    const rest = new Float32Array(subdivided);
    const geometry = new THREE.BufferGeometry();
    const localPositions = new Float32Array(rest.length);
    const normals = new Float32Array(rest.length);
    geometry.setAttribute('position', new THREE.BufferAttribute(localPositions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    if (outAttrs.uv && outAttrs.uv.length > 0) {
        geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(outAttrs.uv), 2));
    }
    if (outAttrs.color && outAttrs.color.length > 0) {
        geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(outAttrs.color), attrs.color.size));
    }

    const fromRoot = toRoot.clone().invert();
    mesh.geometry = geometry;
    return {
        mesh,
        geometry,
        ownsGeometry: true,
        fromRoot,
        rest,
        position: geometry.attributes.position,
        normal: geometry.attributes.normal,
        material: mesh.material
    };
}

function hasRequiredThreeCapabilities(THREE) {
    return Boolean(
        THREE &&
        typeof THREE.Matrix4 === 'function' &&
        typeof THREE.BufferGeometry === 'function' &&
        typeof THREE.BufferAttribute === 'function' &&
        typeof THREE.Vector3 === 'function' &&
        typeof THREE.Quaternion === 'function'
    );
}

/** Prepare a freshly created car mesh for permanent deformation. Safe to call once per car. */
export function prepareVehicleMesh(car, options = {}) {
    const THREE = getTHREE();
    if (!hasRequiredThreeCapabilities(THREE)) return null;
    if (!car || !car.group || typeof car.group.traverse !== 'function' || typeof car.group.updateMatrixWorld !== 'function') return null;
    if (car._deform) return car._deform;
    const probeMat = new THREE.Matrix4();
    const probeVec = new THREE.Vector3();
    if (typeof probeMat.copy !== 'function' || typeof probeMat.invert !== 'function' ||
        typeof probeMat.multiplyMatrices !== 'function' || typeof probeMat.clone !== 'function' ||
        typeof probeVec.fromBufferAttribute !== 'function' || typeof probeVec.applyMatrix4 !== 'function') {
        return null;
    }

    const maxEdge = Number.isFinite(options.maxEdge) && options.maxEdge > 0.1 ? options.maxEdge : MAX_EDGE_LENGTH;
    const group = car.group;
    group.updateMatrixWorld(true);
    const rootInv = new THREE.Matrix4().copy(group.matrixWorld).invert();
    const records = [];
    const wheels = new Map();
    const roadWheels = [];
    group.traverse((node) => {
        if (!node || !node.isMesh || !node.geometry || !node.geometry.attributes || !node.geometry.attributes.position) return;
        if (!node.matrixWorld || typeof node.matrixWorld.clone !== 'function' || !Array.isArray(node.matrixWorld.elements) && !ArrayBuffer.isView(node.matrixWorld.elements)) return;
        const posAttr = node.geometry.attributes.position;
        if (!canReadAttr(posAttr, 3)) return;
        if (node.geometry.index && typeof node.geometry.index.getX !== 'function') return;

        const toRoot = new THREE.Matrix4().multiplyMatrices(rootInv, node.matrixWorld);
        if (!toRoot || (!Array.isArray(toRoot.elements) && !ArrayBuffer.isView(toRoot.elements))) return;

        const wheelMatch = typeof node.name === 'string' ? WHEEL_NAME_RE.exec(node.name) : null;
        if (wheelMatch) {
            const e = toRoot.elements;
            const localX = Number(e[12]) || 0;
            const localY = Number(e[13]) || 0;
            const localZ = Number(e[14]) || 0;
            if (!isRoadWheelLocalPos(localX, localY)) {
                // Spare wheels stay rigidly mounted and are neither deformed nor detached.
                return;
            }
            if (!node.position || typeof node.position.clone !== 'function' || !node.quaternion || typeof node.quaternion.clone !== 'function') return;
            const index = Number(wheelMatch[1]);
            wheels.set(index, {
                index,
                mesh: node,
                parent: node.parent,
                position: node.position.clone(),
                quaternion: node.quaternion.clone(),
                detached: false
            });
            roadWheels.push({ index, x: localX, z: localZ });
            return;
        }
        const rec = buildDeformRecord(THREE, node, toRoot, maxEdge);
        if (rec) records.push(rec);
    });
    roadWheels.sort((a, b) => a.index - b.index);
    const initialDents = Array.isArray(car.dents) ? car.dents : [];
    const state = { records, wheels, roadWheels: Object.freeze(roadWheels), applied: null, wheelsApplied: null, lastLostMaskRef: null };
    car._deform = state;
    writeDeformation(state, initialDents);
    state.applied = initialDents;
    return state;
}

function writeDeformation(state, dents) {
    const tmp = [0, 0, 0];
    for (const rec of state.records) {
        const { rest, position, normal, fromRoot } = rec;
        const posOut = position.array;
        const normOut = normal.array;
        for (let i = 0; i < rest.length; i += 3) {
            deformPoint(tmp, rest[i], rest[i + 1], rest[i + 2], dents);
            transformPoint(fromRoot, tmp[0], tmp[1], tmp[2], posOut, i);
        }
        // Compute flat face normals directly in mesh-local deformed space so
        // non-uniform and mirrored node scales match the rendered winding directly.
        for (let i = 0; i + 8 < posOut.length; i += 9) {
            const ax = posOut[i], ay = posOut[i + 1], az = posOut[i + 2];
            const bx = posOut[i + 3], by = posOut[i + 4], bz = posOut[i + 5];
            const cx = posOut[i + 6], cy = posOut[i + 7], cz = posOut[i + 8];
            const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
            const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
            let nx = e1y * e2z - e1z * e2y;
            let ny = e1z * e2x - e1x * e2z;
            let nz = e1x * e2y - e1y * e2x;
            const len = Math.hypot(nx, ny, nz) || 1;
            nx /= len;
            ny /= len;
            nz /= len;
            for (let k = 0; k < 3; k++) {
                normOut[i + k * 3] = nx;
                normOut[i + k * 3 + 1] = ny;
                normOut[i + k * 3 + 2] = nz;
            }
        }
        position.needsUpdate = true;
        normal.needsUpdate = true;
        rec.geometry.boundingSphere = null;
        rec.geometry.boundingBox = null;
    }
}

function reattachWheel(wheel) {
    if (!wheel || !wheel.detached) return false;
    wheel.detached = false;
    if (wheel.mesh.parent && typeof wheel.mesh.parent.remove === 'function' && wheel.mesh.parent !== wheel.parent) {
        wheel.mesh.parent.remove(wheel.mesh);
    }
    if (wheel.parent && typeof wheel.parent.add === 'function') {
        wheel.parent.add(wheel.mesh);
    }
    if (wheel.mesh.position && wheel.position && typeof wheel.mesh.position.copy === 'function') {
        wheel.mesh.position.copy(wheel.position);
    }
    if (wheel.mesh.quaternion && wheel.quaternion && typeof wheel.mesh.quaternion.copy === 'function') {
        wheel.mesh.quaternion.copy(wheel.quaternion);
    }
    return true;
}

/**
 * Bake the car's current dent list into its meshes and detach wheels that were
 * knocked off. Returns `{ changed, wheelsLost, wheelsRestored }`.
 */
export function applyVehicleDamageMesh(car, lostWheels = null) {
    const state = car && car._deform;
    if (!state) return NO_CHANGE_RESULT;
    const dents = Array.isArray(car.dents) ? car.dents : [];
    const lostMask = Array.isArray(lostWheels) ? lostWheels : null;
    if (state.applied === dents && state.lastLostMaskRef === lostMask) {
        return NO_CHANGE_RESULT;
    }
    const THREE = getTHREE();
    let changed = false;
    if (state.applied !== dents) {
        state.applied = dents;
        writeDeformation(state, dents);
        changed = true;
    }
    const effectiveMask = lostMask || [false, false, false, false];
    state.lastLostMaskRef = lostMask;
    let wheelsKey = '';
    for (const [index] of state.wheels) {
        wheelsKey += `${index}:${effectiveMask[index] ? 1 : 0},`;
    }
    let wheelsLost = null;
    let wheelsRestored = null;
    if (state.wheelsApplied !== wheelsKey) {
        state.wheelsApplied = wheelsKey;
        for (const [index, wheel] of state.wheels) {
            const shouldBeLost = Boolean(effectiveMask[index]);
            if (shouldBeLost && !wheel.detached) {
                if (THREE && typeof THREE.Vector3 === 'function' && typeof THREE.Quaternion === 'function' &&
                    car.group && typeof car.group.updateMatrixWorld === 'function' &&
                    typeof wheel.mesh.getWorldPosition === 'function' &&
                    typeof wheel.mesh.getWorldQuaternion === 'function') {
                    car.group.updateMatrixWorld(true);
                    const p = new THREE.Vector3();
                    const q = new THREE.Quaternion();
                    wheel.mesh.getWorldPosition(p);
                    wheel.mesh.getWorldQuaternion(q);
                    if (!wheelsLost) wheelsLost = [];
                    wheelsLost.push({ index, mesh: wheel.mesh, x: p.x, y: p.y, z: p.z, quaternion: q });
                }
                wheel.detached = true;
                if (wheel.mesh.parent && typeof wheel.mesh.parent.remove === 'function') {
                    wheel.mesh.parent.remove(wheel.mesh);
                }
            } else if (!shouldBeLost && wheel.detached) {
                if (reattachWheel(wheel)) {
                    if (!wheelsRestored) wheelsRestored = [];
                    wheelsRestored.push({ index, mesh: wheel.mesh });
                }
            }
        }
    }
    if (!changed && !wheelsLost && !wheelsRestored) return NO_CHANGE_RESULT;
    return {
        changed,
        wheelsLost: wheelsLost || [],
        wheelsRestored: wheelsRestored || []
    };
}

/** Restore a car to pristine condition (used when a vehicle is reset to spawn). */
export function restoreVehicleMesh(car) {
    if (!car) return NO_CHANGE_RESULT;
    car.dents = [];
    const state = car._deform;
    if (!state) return NO_CHANGE_RESULT;
    const wheelsRestored = [];
    for (const [index, wheel] of state.wheels) {
        if (reattachWheel(wheel)) {
            wheelsRestored.push({ index, mesh: wheel.mesh });
        }
    }
    state.applied = null;
    state.wheelsApplied = null;
    state.lastLostMaskRef = null;
    const res = applyVehicleDamageMesh(car, [false, false, false, false]);
    if (wheelsRestored.length > 0) {
        return {
            changed: res.changed,
            wheelsLost: res.wheelsLost ? res.wheelsLost.slice() : [],
            wheelsRestored: (res.wheelsRestored || []).concat(wheelsRestored)
        };
    }
    return res;
}

/**
 * Dispose adapter-owned replacement BufferGeometry instances on permanent
 * vehicle/world teardown. Does not dispose shared materials or wheel meshes.
 */
export function disposeVehicleMesh(car) {
    const state = car && car._deform;
    if (!state) return;
    for (const [, wheel] of state.wheels) {
        reattachWheel(wheel);
    }
    for (const rec of state.records) {
        if (rec && rec.ownsGeometry && rec.geometry && typeof rec.geometry.dispose === 'function') {
            rec.geometry.dispose();
        }
    }
    car._deform = null;
}
