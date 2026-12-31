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

/** Recursively split triangles until every edge is <= maxEdge (or depth limit). */
export function subdivideTriangles(soup, maxEdge = MAX_EDGE_LENGTH, maxDepth = MAX_SUBDIV_DEPTH) {
    const out = [];
    const maxEdgeSq = maxEdge * maxEdge;
    const split = (ax, ay, az, bx, by, bz, cx, cy, cz, depth) => {
        const ab = (ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2;
        const bc = (bx - cx) ** 2 + (by - cy) ** 2 + (bz - cz) ** 2;
        const ca = (cx - ax) ** 2 + (cy - ay) ** 2 + (cz - az) ** 2;
        const longest = Math.max(ab, bc, ca);
        if (longest <= maxEdgeSq || depth >= maxDepth) {
            out.push(ax, ay, az, bx, by, bz, cx, cy, cz);
            return;
        }
        if (longest === ab) {
            const mx = (ax + bx) / 2, my = (ay + by) / 2, mz = (az + bz) / 2;
            split(ax, ay, az, mx, my, mz, cx, cy, cz, depth + 1);
            split(mx, my, mz, bx, by, bz, cx, cy, cz, depth + 1);
        } else if (longest === bc) {
            const mx = (bx + cx) / 2, my = (by + cy) / 2, mz = (bz + cz) / 2;
            split(ax, ay, az, bx, by, bz, mx, my, mz, depth + 1);
            split(ax, ay, az, mx, my, mz, cx, cy, cz, depth + 1);
        } else {
            const mx = (cx + ax) / 2, my = (cy + ay) / 2, mz = (cz + az) / 2;
            split(ax, ay, az, bx, by, bz, mx, my, mz, depth + 1);
            split(mx, my, mz, bx, by, bz, cx, cy, cz, depth + 1);
        }
    };
    for (let i = 0; i + 8 < soup.length; i += 9) {
        split(soup[i], soup[i + 1], soup[i + 2], soup[i + 3], soup[i + 4], soup[i + 5], soup[i + 6], soup[i + 7], soup[i + 8], 0);
    }
    return out;
}

function transformPoint(m, x, y, z, out, offset) {
    const e = m.elements;
    out[offset] = e[0] * x + e[4] * y + e[8] * z + e[12];
    out[offset + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    out[offset + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
}

function transformNormal(m, x, y, z, out, offset) {
    const e = m.elements;
    let nx = e[0] * x + e[4] * y + e[8] * z;
    let ny = e[1] * x + e[5] * y + e[9] * z;
    let nz = e[2] * x + e[6] * y + e[10] * z;
    const len = Math.hypot(nx, ny, nz) || 1;
    out[offset] = nx / len;
    out[offset + 1] = ny / len;
    out[offset + 2] = nz / len;
}

function buildDeformRecord(THREE, mesh, toRoot, maxEdge) {
    const posAttr = mesh.geometry.attributes.position;
    const index = mesh.geometry.index;
    const count = index ? index.count : posAttr.count;
    const soup = [];
    const v = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
        const vi = index ? index.getX(i) : i;
        v.fromBufferAttribute(posAttr, vi).applyMatrix4(toRoot);
        soup.push(v.x, v.y, v.z);
    }
    const subdivided = subdivideTriangles(soup, maxEdge);
    const rest = new Float32Array(subdivided);
    const geometry = new THREE.BufferGeometry();
    const localPositions = new Float32Array(rest.length);
    const normals = new Float32Array(rest.length);
    geometry.setAttribute('position', new THREE.BufferAttribute(localPositions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    const fromRoot = toRoot.clone().invert();
    mesh.geometry = geometry;
    return {
        mesh,
        geometry,
        fromRoot,
        rest,
        rootDeformed: new Float32Array(rest.length),
        position: geometry.attributes.position,
        normal: geometry.attributes.normal,
        material: mesh.material
    };
}

/** Prepare a freshly created car mesh for permanent deformation. Safe to call once per car. */
export function prepareVehicleMesh(car, options = {}) {
    const THREE = getTHREE();
    if (!THREE || typeof THREE.Matrix4 !== 'function' || typeof THREE.BufferGeometry !== 'function') return null;
    if (!car || !car.group || typeof car.group.traverse !== 'function' || typeof car.group.updateMatrixWorld !== 'function') return null;
    if (car._deform) return car._deform;
    const maxEdge = Number.isFinite(options.maxEdge) && options.maxEdge > 0.1 ? options.maxEdge : MAX_EDGE_LENGTH;
    const group = car.group;
    group.updateMatrixWorld(true);
    const rootInv = new THREE.Matrix4().copy(group.matrixWorld).invert();
    const records = [];
    const wheels = new Map();
    group.traverse((node) => {
        if (!node || !node.isMesh || !node.geometry || !node.geometry.attributes || !node.geometry.attributes.position) return;
        if (!node.matrixWorld || typeof node.matrixWorld.clone !== 'function') return;
        const posAttr = node.geometry.attributes.position;
        if (typeof posAttr.getX !== 'function') return;
        if (node.geometry.index && typeof node.geometry.index.getX !== 'function') return;
        const wheelMatch = typeof node.name === 'string' ? WHEEL_NAME_RE.exec(node.name) : null;
        if (wheelMatch) {
            if (!node.position || typeof node.position.clone !== 'function' || !node.quaternion || typeof node.quaternion.clone !== 'function') return;
            wheels.set(Number(wheelMatch[1]), {
                mesh: node,
                parent: node.parent,
                position: node.position.clone(),
                quaternion: node.quaternion.clone(),
                detached: false
            });
            return;
        }
        const toRoot = new THREE.Matrix4().multiplyMatrices(rootInv, node.matrixWorld);
        records.push(buildDeformRecord(THREE, node, toRoot, maxEdge));
    });
    const state = { records, wheels, applied: null, wheelsApplied: null };
    car._deform = state;
    writeDeformation(state, Array.isArray(car.dents) ? car.dents : []);
    return state;
}

function writeDeformation(state, dents) {
    const tmp = [0, 0, 0];
    const normalTmp = [0, 0, 0];
    for (const rec of state.records) {
        const { rest, rootDeformed, position, normal, fromRoot } = rec;
        const posOut = position.array;
        const normOut = normal.array;
        for (let i = 0; i < rest.length; i += 3) {
            deformPoint(tmp, rest[i], rest[i + 1], rest[i + 2], dents);
            rootDeformed[i] = tmp[0];
            rootDeformed[i + 1] = tmp[1];
            rootDeformed[i + 2] = tmp[2];
            transformPoint(fromRoot, tmp[0], tmp[1], tmp[2], posOut, i);
        }
        for (let i = 0; i + 8 < rootDeformed.length; i += 9) {
            const ax = rootDeformed[i], ay = rootDeformed[i + 1], az = rootDeformed[i + 2];
            const bx = rootDeformed[i + 3], by = rootDeformed[i + 4], bz = rootDeformed[i + 5];
            const cx = rootDeformed[i + 6], cy = rootDeformed[i + 7], cz = rootDeformed[i + 8];
            const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
            const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
            const nx = e1y * e2z - e1z * e2y;
            const ny = e1z * e2x - e1x * e2z;
            const nz = e1x * e2y - e1y * e2x;
            transformNormal(fromRoot, nx, ny, nz, normalTmp, 0);
            for (let k = 0; k < 3; k++) {
                normOut[i + k * 3] = normalTmp[0];
                normOut[i + k * 3 + 1] = normalTmp[1];
                normOut[i + k * 3 + 2] = normalTmp[2];
            }
        }
        position.needsUpdate = true;
        normal.needsUpdate = true;
        rec.geometry.boundingSphere = null;
        rec.geometry.boundingBox = null;
    }
}

const tmpWorldPos = { x: 0, y: 0, z: 0 };

/**
 * Bake the car's current dent list into its meshes and detach wheels that were
 * knocked off. Returns `{ changed, wheelsLost }` where wheelsLost lists freshly
 * detached wheels with their world transforms (caller puts them in the scene).
 */
export function applyVehicleDamageMesh(car, lostWheels = null) {
    const state = car && car._deform;
    if (!state) return { changed: false, wheelsLost: [] };
    const THREE = getTHREE();
    const dents = Array.isArray(car.dents) ? car.dents : [];
    let changed = false;
    if (state.applied !== dents) {
        state.applied = dents;
        writeDeformation(state, dents);
        changed = true;
    }
    const lostMask = Array.isArray(lostWheels) ? lostWheels : [false, false, false, false];
    const wheelsKey = lostMask.map(Boolean).join(',');
    const wheelsLost = [];
    if (state.wheelsApplied !== wheelsKey) {
        state.wheelsApplied = wheelsKey;
        for (let i = 0; i < lostMask.length; i++) {
            const wheel = state.wheels.get(i);
            if (!wheel) continue;
            const shouldBeLost = Boolean(lostMask[i]);
            if (shouldBeLost && !wheel.detached) {
                if (THREE && car.group && typeof car.group.updateMatrixWorld === 'function') {
                    car.group.updateMatrixWorld(true);
                    const p = new THREE.Vector3();
                    const q = new THREE.Quaternion();
                    wheel.mesh.getWorldPosition(p);
                    wheel.mesh.getWorldQuaternion(q);
                    wheelsLost.push({ index: i, mesh: wheel.mesh, x: p.x, y: p.y, z: p.z, quaternion: q });
                }
                wheel.detached = true;
                if (wheel.mesh.parent && typeof wheel.mesh.parent.remove === 'function') {
                    wheel.mesh.parent.remove(wheel.mesh);
                }
            } else if (!shouldBeLost && wheel.detached) {
                wheel.detached = false;
                if (wheel.mesh.parent && typeof wheel.mesh.parent.remove === 'function' && wheel.mesh.parent !== wheel.parent) {
                    wheel.mesh.parent.remove(wheel.mesh);
                }
                if (wheel.parent && typeof wheel.parent.add === 'function') {
                    wheel.parent.add(wheel.mesh);
                }
                if (wheel.mesh.position && wheel.position && typeof wheel.mesh.position.copy === 'function') {
                    wheel.mesh.position.copy(wheel.position);
                    wheel.mesh.quaternion.copy(wheel.quaternion);
                }
            }
        }
    }
    return { changed, wheelsLost };
}

/** Restore a car to pristine condition (used when a vehicle is reset to spawn). */
export function restoreVehicleMesh(car) {
    const state = car && car._deform;
    if (!state) return;
    for (const [, wheel] of state.wheels) {
        if (wheel.detached) {
            if (wheel.mesh.parent && typeof wheel.mesh.parent.remove === 'function' && wheel.mesh.parent !== wheel.parent) {
                wheel.mesh.parent.remove(wheel.mesh);
            }
            if (wheel.parent && typeof wheel.parent.add === 'function') {
                wheel.parent.add(wheel.mesh);
            }
            if (wheel.mesh.position && wheel.position && typeof wheel.mesh.position.copy === 'function') {
                wheel.mesh.position.copy(wheel.position);
                wheel.mesh.quaternion.copy(wheel.quaternion);
            }
            wheel.detached = false;
        }
    }
    car.dents = [];
    state.applied = null;
    state.wheelsApplied = null;
    applyVehicleDamageMesh(car, [false, false, false, false]);
}