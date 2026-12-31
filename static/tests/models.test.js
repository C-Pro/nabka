import { describe, test, expect, beforeAll } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseGLB, cloneModelHierarchy, ModelLoader, DEFAULT_LANDMARKS, computeModelBoundingBox } from '../js/models.js';
import { exportObjectToGLB } from '../../editor/export_glb.js';
import { createJDMCar } from '../js/entities.js';
import { TextureFactory } from '../js/textures.js';

const STATIC_DIR = resolve(import.meta.dir, '..');
const MODELS_DIR = join(STATIC_DIR, 'models');
const WORLD_MAP_PATH = join(STATIC_DIR, 'data', 'world_map.json');

function installMockThree() {
    class Color {
        constructor(r = 0xffffff, g, b) {
            this.r = 1;
            this.g = 1;
            this.b = 1;
            if (typeof g === 'number' && typeof b === 'number') {
                this.setRGB(r, g, b);
            } else {
                this.set(r);
            }
        }
        set(c) {
            if (c && typeof c === 'object') {
                if (typeof c.r === 'number') this.r = c.r;
                if (typeof c.g === 'number') this.g = c.g;
                if (typeof c.b === 'number') this.b = c.b;
            } else if (typeof c === 'number') {
                this.r = ((c >> 16) & 255) / 255;
                this.g = ((c >> 8) & 255) / 255;
                this.b = (c & 255) / 255;
            }
            return this;
        }
        setHex(hex) {
            return this.set(hex);
        }
        setRGB(r, g, b) {
            this.r = r;
            this.g = g;
            this.b = b;
            return this;
        }
        getHex() {
            return (Math.round(this.r * 255) << 16) | (Math.round(this.g * 255) << 8) | Math.round(this.b * 255);
        }
        clone() {
            const c = new Color();
            c.r = this.r;
            c.g = this.g;
            c.b = this.b;
            return c;
        }
    }

    class Vector3 {
        constructor(x = 0, y = 0, z = 0) {
            this.x = x;
            this.y = y;
            this.z = z;
        }
        set(x, y, z) {
            this.x = x;
            this.y = y;
            this.z = z;
            return this;
        }
        setScalar(s) {
            this.x = s;
            this.y = s;
            this.z = s;
            return this;
        }
        copy(v) {
            this.x = v.x;
            this.y = v.y;
            this.z = v.z;
            return this;
        }
        fromArray(arr) {
            this.x = arr[0] || 0;
            this.y = arr[1] || 0;
            this.z = arr[2] || 0;
            return this;
        }
        lengthSq() {
            return this.x * this.x + this.y * this.y + this.z * this.z;
        }
    }

    class Quaternion {
        constructor(x = 0, y = 0, z = 0, w = 1) {
            this.x = x;
            this.y = y;
            this.z = z;
            this.w = w;
        }
        set(x, y, z, w) {
            this.x = x;
            this.y = y;
            this.z = z;
            this.w = w;
            return this;
        }
        copy(q) {
            this.x = q.x;
            this.y = q.y;
            this.z = q.z;
            this.w = q.w;
            return this;
        }
        fromArray(arr) {
            this.x = arr[0] || 0;
            this.y = arr[1] || 0;
            this.z = arr[2] || 0;
            this.w = arr[3] !== undefined ? arr[3] : 1;
            return this;
        }
        setFromEuler(euler) {
            const c1 = Math.cos((euler.x || 0) / 2);
            const c2 = Math.cos((euler.y || 0) / 2);
            const c3 = Math.cos((euler.z || 0) / 2);
            const s1 = Math.sin((euler.x || 0) / 2);
            const s2 = Math.sin((euler.y || 0) / 2);
            const s3 = Math.sin((euler.z || 0) / 2);
            this.x = s1 * c2 * c3 + c1 * s2 * s3;
            this.y = c1 * s2 * c3 - s1 * c2 * s3;
            this.z = c1 * c2 * s3 + s1 * s2 * c3;
            this.w = c1 * c2 * c3 - s1 * s2 * s3;
            return this;
        }
    }

    class Euler {
        constructor(x = 0, y = 0, z = 0) {
            this.x = x;
            this.y = y;
            this.z = z;
        }
        copy(e) {
            this.x = e.x;
            this.y = e.y;
            this.z = e.z;
            return this;
        }
        setFromQuaternion(q) {
            const sinr = 2 * (q.w * q.x + q.y * q.z);
            const cosr = 1 - 2 * (q.x * q.x + q.y * q.y);
            this.x = Math.atan2(sinr, cosr);
            const sinp = 2 * (q.w * q.y - q.z * q.x);
            this.y = Math.abs(sinp) >= 1 ? Math.sign(sinp) * (Math.PI / 2) : Math.asin(sinp);
            const siny = 2 * (q.w * q.z + q.x * q.y);
            const cosy = 1 - 2 * (q.y * q.y + q.z * q.z);
            this.z = Math.atan2(siny, cosy);
            return this;
        }
    }

    class Matrix4 {
        constructor() {
            this.elements = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        }
        fromArray(arr) {
            this.elements = arr.slice();
            return this;
        }
        decompose(position, quaternion, scale) {
            const e = this.elements;
            let sx = Math.hypot(e[0], e[1], e[2]);
            const sy = Math.hypot(e[4], e[5], e[6]);
            const sz = Math.hypot(e[8], e[9], e[10]);
            const det = e[0] * (e[5] * e[10] - e[6] * e[9])
                - e[4] * (e[1] * e[10] - e[2] * e[9])
                + e[8] * (e[1] * e[6] - e[2] * e[5]);
            if (det < 0) sx = -sx;
            position.set(e[12], e[13], e[14]);
            scale.set(sx, sy, sz);
            const m11 = e[0] / sx, m12 = e[4] / sy, m13 = e[8] / sz;
            const m21 = e[1] / sx, m22 = e[5] / sy, m23 = e[9] / sz;
            const m31 = e[2] / sx, m32 = e[6] / sy, m33 = e[10] / sz;
            const trace = m11 + m22 + m33;
            let qx, qy, qz, qw;
            if (trace > 0) {
                const s = 0.5 / Math.sqrt(trace + 1.0);
                qw = 0.25 / s;
                qx = (m32 - m23) * s;
                qy = (m13 - m31) * s;
                qz = (m21 - m12) * s;
            } else if (m11 > m22 && m11 > m33) {
                const s = 2.0 * Math.sqrt(1.0 + m11 - m22 - m33);
                qw = (m32 - m23) / s;
                qx = 0.25 * s;
                qy = (m12 + m21) / s;
                qz = (m13 + m31) / s;
            } else if (m22 > m33) {
                const s = 2.0 * Math.sqrt(1.0 + m22 - m11 - m33);
                qw = (m13 - m31) / s;
                qx = (m12 + m21) / s;
                qy = 0.25 * s;
                qz = (m23 + m32) / s;
            } else {
                const s = 2.0 * Math.sqrt(1.0 + m33 - m11 - m22);
                qw = (m21 - m12) / s;
                qx = (e[2] / sx + e[8] / sz) / s;
                qy = (e[6] / sy + e[9] / sz) / s;
                qz = 0.25 * s;
            }
            quaternion.set(qx, qy, qz, qw);
            return this;
        }
    }

    class Object3D {
        constructor() {
            this.name = '';
            this.children = [];
            this.parent = null;
            this.userData = {};
            this.visible = true;
            this.castShadow = false;
            this.receiveShadow = false;
            this.position = new Vector3(0, 0, 0);
            const rawEuler = new Euler(0, 0, 0);
            const rawQuat = new Quaternion(0, 0, 0, 1);
            let syncing = false;
            this.rotation = new Proxy(rawEuler, {
                set(target, prop, value) {
                    target[prop] = value;
                    if (!syncing && (prop === 'x' || prop === 'y' || prop === 'z')) {
                        syncing = true;
                        rawQuat.setFromEuler(target);
                        syncing = false;
                    }
                    return true;
                }
            });
            this.quaternion = new Proxy(rawQuat, {
                set(target, prop, value) {
                    target[prop] = value;
                    if (!syncing && (prop === 'x' || prop === 'y' || prop === 'z' || prop === 'w')) {
                        syncing = true;
                        rawEuler.setFromQuaternion(target);
                        syncing = false;
                    }
                    return true;
                }
            });
            this.scale = new Vector3(1, 1, 1);
        }
        add(...objs) {
            for (const o of objs) {
                if (!o) continue;
                o.parent = this;
                this.children.push(o);
            }
            return this;
        }
        remove(obj) {
            const idx = this.children.indexOf(obj);
            if (idx >= 0) {
                this.children.splice(idx, 1);
                obj.parent = null;
            }
            return this;
        }
        traverse(cb) {
            cb(this);
            for (const c of this.children) {
                c.traverse(cb);
            }
        }
        getObjectByName(name) {
            if (this.name === name) return this;
            for (const c of this.children) {
                const found = c.getObjectByName(name);
                if (found) return found;
            }
            return null;
        }
        clone(recursive = true) {
            const c = new this.constructor();
            c.name = this.name;
            c.position.copy(this.position);
            c.quaternion.copy(this.quaternion);
            c.scale.copy(this.scale);
            c.visible = this.visible;
            c.castShadow = this.castShadow;
            c.receiveShadow = this.receiveShadow;
            c.userData = { ...this.userData };
            if (recursive) {
                for (const child of this.children) {
                    c.add(child.clone(true));
                }
            }
            return c;
        }
    }

    class Group extends Object3D {
        constructor() {
            super();
            this.isGroup = true;
            this.type = 'Group';
        }
    }

    class BufferAttribute {
        constructor(array, itemSize) {
            this.array = array;
            this.itemSize = itemSize;
            this.count = array ? array.length / itemSize : 0;
        }
        getX(i) { return this.array[i * this.itemSize]; }
        getY(i) { return this.array[i * this.itemSize + 1]; }
        getZ(i) { return this.array[i * this.itemSize + 2]; }
        setXYZ(i, x, y, z) {
            this.array[i * this.itemSize] = x;
            this.array[i * this.itemSize + 1] = y;
            this.array[i * this.itemSize + 2] = z;
            return this;
        }
    }

    class BufferGeometry {
        constructor() {
            this.attributes = {};
            this.index = null;
        }
        setAttribute(name, attr) {
            this.attributes[name] = attr;
            return this;
        }
        getAttribute(name) {
            return this.attributes[name] || null;
        }
        setIndex(attr) {
            this.index = attr instanceof BufferAttribute ? attr : new BufferAttribute(attr, 1);
            return this;
        }
        getIndex() {
            return this.index;
        }
        computeVertexNormals() {
            const pos = this.getAttribute('position');
            if (pos && !this.getAttribute('normal')) {
                this.setAttribute('normal', new BufferAttribute(new Float32Array(pos.count * 3), 3));
            }
        }
        rotateX() { return this; }
        rotateY() { return this; }
        rotateZ() { return this; }
        translate() { return this; }
        scale() { return this; }
        clone() {
            const g = new BufferGeometry();
            for (const [k, v] of Object.entries(this.attributes)) {
                g.setAttribute(k, new BufferAttribute(v.array.slice(), v.itemSize));
            }
            if (this.index) {
                g.setIndex(new BufferAttribute(this.index.array.slice(), 1));
            }
            return g;
        }
    }

    class Material {
        constructor(opts = {}) {
            this.name = opts.name || '';
            this.color = new Color(opts.color !== undefined ? opts.color : 0xffffff);
            this.roughness = opts.roughness !== undefined ? opts.roughness : 0.7;
            this.metalness = opts.metalness !== undefined ? opts.metalness : 0.0;
            this.transparent = Boolean(opts.transparent);
            this.opacity = opts.opacity !== undefined ? opts.opacity : 1.0;
            this.side = opts.side || 0;
            this.map = opts.map || null;
            this.normalMap = opts.normalMap || null;
            this.normalScale = opts.normalScale || null;
            this.envMap = opts.envMap || null;
            this.envMapIntensity = opts.envMapIntensity;
            this.depthWrite = opts.depthWrite;
            this.emissive = new Color(opts.emissive !== undefined ? opts.emissive : 0x000000);
            this.emissiveIntensity = opts.emissiveIntensity !== undefined ? opts.emissiveIntensity : 1.0;
        }
        clone() {
            return new this.constructor({
                name: this.name,
                color: this.color.getHex(),
                roughness: this.roughness,
                metalness: this.metalness,
                transparent: this.transparent,
                opacity: this.opacity,
                side: this.side,
                map: this.map,
                emissive: this.emissive.getHex(),
                emissiveIntensity: this.emissiveIntensity
            });
        }
    }

    class MeshStandardMaterial extends Material {
        constructor(opts) {
            super(opts);
            this.isMeshStandardMaterial = true;
        }
    }

    class MeshBasicMaterial extends Material {
        constructor(opts) {
            super(opts);
            this.isMeshBasicMaterial = true;
        }
    }

    class Mesh extends Object3D {
        constructor(geometry = new BufferGeometry(), material = new MeshStandardMaterial()) {
            super();
            this.isMesh = true;
            this.type = 'Mesh';
            this.geometry = geometry;
            this.material = material;
        }
        clone(recursive = true) {
            const m = super.clone(recursive);
            m.geometry = this.geometry ? this.geometry.clone() : null;
            m.material = this.material ? this.material.clone() : null;
            return m;
        }
    }

    class Points extends Object3D {
        constructor(geometry = new BufferGeometry(), material = new PointsMaterial()) {
            super();
            this.isPoints = true;
            this.type = 'Points';
            this.geometry = geometry;
            this.material = material;
        }
    }

    class PointsMaterial extends Material {
        constructor(opts = {}) {
            super(opts);
            this.size = opts.size !== undefined ? opts.size : 1;
        }
    }

    class Texture {
        constructor(image = null) {
            this.image = image;
            this.flipY = true;
            this.needsUpdate = false;
            this.wrapS = 1001;
            this.wrapT = 1001;
            this.repeat = { x: 1, y: 1, set(x, y) { this.x = x; this.y = y; } };
            this.offset = { x: 0, y: 0 };
        }
    }

    class CubeTexture extends Texture {
        constructor(images) {
            super(images);
            this.images = images;
        }
    }

    class CylinderGeometry extends BufferGeometry {}
    class ConeGeometry extends BufferGeometry {}
    class RingGeometry extends BufferGeometry {}
    class SphereGeometry extends BufferGeometry {}
    class PlaneGeometry extends BufferGeometry {}
    class BoxGeometry extends BufferGeometry {}

    class Scene extends Object3D {
        constructor() {
            super();
            this.background = new Color(0);
            this.fog = { color: new Color(0), density: 0.002 };
        }
    }
    class Light extends Object3D {
        constructor(color = 0xffffff, intensity = 1.0) {
            super();
            this.color = new Color(color);
            this.intensity = intensity;
        }
    }
    class DirectionalLight extends Light {}
    class PointLight extends Light {}
    class AmbientLight extends Light {}
    class SpotLight extends Light {
        constructor(color, intensity = 1.0) {
            super(color, intensity);
            this.target = new Object3D();
        }
    }
    class HemisphereLight extends Light {
        constructor(skyColor, groundColor, intensity = 1.0) {
            super(skyColor, intensity);
            this.groundColor = new Color(groundColor);
        }
    }

    globalThis.THREE = {
        Color,
        Vector3,
        Vector2: class { constructor(x, y) { this.x = x; this.y = y; } },
        Quaternion,
        Euler,
        Matrix4,
        Object3D,
        Group,
        Mesh,
        Points,
        Scene,
        Light,
        DirectionalLight,
        PointLight,
        SpotLight,
        AmbientLight,
        HemisphereLight,
        BufferGeometry,
        BufferAttribute,
        CylinderGeometry,
        ConeGeometry,
        RingGeometry,
        SphereGeometry,
        PlaneGeometry,
        BoxGeometry,
        MeshStandardMaterial,
        MeshBasicMaterial,
        PointsMaterial,
        Texture,
        CanvasTexture: Texture,
        CubeTexture,
        FrontSide: 0,
        DoubleSide: 2,
        RepeatWrapping: 1000,
        ClampToEdgeWrapping: 1001,
        MirroredRepeatWrapping: 1002
    };
}

beforeAll(() => {
    installMockThree();
});

describe('GLB 2.0 Exporter & Loader Interoperability', () => {
    test('third-person camera follows a submerged swimmer below the sea surface', async () => {
        const { World } = await import('../js/world.js');
        const { updateThirdPersonCamera } = await import('../js/main.js');
        const { Player } = await import('../js/entities.js');
        const { GAME_STATE } = await import('../js/state.js');
        const { SEA_SURFACE_Y, getSeabedHeightAt } = await import('../js/physics.js');
        const originalCamera = World.camera;
        const originalPosition = Player.position;
        const originalSwimming = Player.isSwimming;
        const originalBlend = Player.swimBlend;
        const originalState = {
            cameraMode: GAME_STATE.cameraMode,
            cameraYaw: GAME_STATE.cameraYaw,
            cameraPitch: GAME_STATE.cameraPitch,
            cameraDistance: GAME_STATE.cameraDistance,
            lastMouseMoveTime: GAME_STATE.lastMouseMoveTime,
            inVehicle: GAME_STATE.inVehicle
        };
        try {
            const position = new globalThis.THREE.Vector3(-80, SEA_SURFACE_Y - 1.5, 0);
            Player.position = position;
            Player.isSwimming = true;
            Player.swimBlend = 1;
            GAME_STATE.inVehicle = null;
            GAME_STATE.cameraMode = 0;
            GAME_STATE.cameraYaw = 0;
            GAME_STATE.cameraPitch = 0.56;
            GAME_STATE.cameraDistance = 5;
            GAME_STATE.lastMouseMoveTime = performance.now();
            World.camera = {
                position: {
                    x: position.x, y: 2, z: position.z,
                    lerp(target, alpha) {
                        this.x += (target.x - this.x) * alpha;
                        this.y += (target.y - this.y) * alpha;
                        this.z += (target.z - this.z) * alpha;
                    }
                },
                lookAt() {}
            };

            for (let frame = 0; frame < 40; frame++) updateThirdPersonCamera(0.016);

            expect(World.camera.position.y).toBeLessThan(SEA_SURFACE_Y);
            expect(World.camera.position.y).toBeGreaterThanOrEqual(getSeabedHeightAt(World.camera.position.x, World.camera.position.z) + 0.45);
        } finally {
            World.camera = originalCamera;
            Player.position = originalPosition;
            Player.isSwimming = originalSwimming;
            Player.swimBlend = originalBlend;
            Object.assign(GAME_STATE, originalState);
        }
    });

    test('water textures and ocean material use animated normals and sky reflections', async () => {
        const { TextureFactory } = await import('../js/textures.js');
        const { World } = await import('../js/world.js');
        const originalDoc = globalThis.document;
        const originalScene = World.scene;
        const originalAmbientLight = World.ambientLight;
        const originalAirAtmosphere = World.airAtmosphere;
        const originalIsUnderwater = World.isUnderwater;
        const originalOceanMesh = World.oceanMesh;
        const originals = {};
        let normalPixels;
        globalThis.document = {
            getElementById: () => null,
            createElement: () => ({
                width: 0, height: 0,
                getContext: () => ({
                    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
                    putImageData: (image) => { normalPixels = image.data; },
                    createLinearGradient: () => ({ addColorStop() {} }),
                    createRadialGradient: () => ({ addColorStop() {} }),
                    fillRect() {}
                })
            })
        };
        try {
            const normal = TextureFactory.createWaterNormalTexture();
            const reflection = TextureFactory.createSkyReflectionCubeTexture();
            expect(normal.image.width).toBe(256);
            expect(normal.image.height).toBe(256);
            expect(normal.repeat.x).toBe(24);
            expect(normal.repeat.y).toBe(96);
            expect(normal.wrapS).toBe(globalThis.THREE.RepeatWrapping);
            expect(normalPixels[2]).toBeGreaterThanOrEqual(230);
            expect(reflection.images).toHaveLength(6);
            expect(reflection.images.every(face => face.width === 64 && face.height === 64)).toBe(true);
            expect(reflection.needsUpdate).toBe(true);

            for (const name of ['buildSeabed', 'buildUnderwaterEcosystem', 'buildSeasideBalustrade', 'buildLandmarks', 'buildStreetFoodRow', 'buildPierAndYachts', 'buildPromenadeProps', 'registerPOIInteractables', 'buildVladivostokSopkiAndBayHorizon', 'initSeagullsAndDriftParticles']) {
                originals[name] = World[name];
                World[name] = () => {};
            }
            World.scene = new globalThis.THREE.Scene();
            World.buildVladivostokNabka({ terrain: [{ id: 'ocean', type: 'ocean', x: -178, width: 320, depth: 440 }] });
            const material = World.oceanMesh.material;
            expect(material.normalMap.image.width).toBe(256);
            expect(material.envMap.images).toHaveLength(6);
            expect(material.normalScale.x).toBe(0.75);
            expect(material.envMapIntensity).toBe(1.3);
            expect(material.opacity).toBe(0.70);
            expect(material.depthWrite).toBe(false);

            World.ambientLight = new globalThis.THREE.AmbientLight(0xffffff, 0.4);
            World.scene.background.setHex(0x87ceeb);
            World.scene.fog.color.setHex(0x9fc5d1);
            World.scene.fog.density = 0.003;
            World.airAtmosphere = { skyColor: 0x87ceeb, fogColor: 0x9fc5d1, fogDensity: 0.003, ambientIntensity: 0.4 };
            World.isUnderwater = false;
            World.updateUnderwaterAtmosphere({ position: { x: -40, y: -2 } });
            expect(World.scene.fog.color.getHex()).toBe(0x19748b);
            expect(World.scene.fog.density).toBe(0.045);
            expect(World.ambientLight.intensity).toBe(1.15);
            World.updateUnderwaterAtmosphere({ position: { x: -40, y: 0 } });
            expect(World.scene.background.getHex()).toBe(0x87ceeb);
            expect(World.scene.fog.density).toBe(0.003);
            expect(World.ambientLight.intensity).toBe(0.4);
        } finally {
            Object.assign(World, originals);
            World.scene = originalScene;
            World.ambientLight = originalAmbientLight;
            World.airAtmosphere = originalAirAtmosphere;
            World.isUnderwater = originalIsUnderwater;
            World.oceanMesh = originalOceanMesh;
            globalThis.document = originalDoc;
        }
    });
    test('round-trips a multi-node hierarchy with named children, transforms, and PBR materials through GLB binary format', async () => {
        const root = new THREE.Group();
        root.name = 'test_vehicle';

        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
            0, 0, 0,
            1, 0, 0,
            0, 1, 0
        ]), 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([
            0, 0, 1,
            0, 0, 1,
            0, 0, 1
        ]), 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([
            0, 0,
            1, 0,
            0, 1
        ]), 2));
        geo.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2]), 1));

        const mat = new THREE.MeshStandardMaterial({
            color: 0x38bdf8,
            roughness: 0.35,
            metalness: 0.8
        });

        const bodyMesh = new THREE.Mesh(geo, mat);
        bodyMesh.name = 'chassis';
        bodyMesh.position.set(2.5, 1.25, -4.0);
        bodyMesh.scale.set(1.5, 1.0, 2.0);
        root.add(bodyMesh);

        const wheelNode = new THREE.Group();
        wheelNode.name = 'wheel_0';
        wheelNode.position.set(-1.1, 0.4, 1.4);
        const wheelMesh = new THREE.Mesh(geo.clone(), new THREE.MeshBasicMaterial({ color: 0xfbbf24 }));
        wheelNode.add(wheelMesh);
        root.add(wheelNode);

        const glbBytes = exportObjectToGLB(root);
        expect(glbBytes).toBeInstanceOf(Uint8Array);
        expect(glbBytes.byteLength).toBeGreaterThan(100);

        // Verify GLB magic ("glTF" = 0x46546C67) and version 2
        const dv = new DataView(glbBytes.buffer, glbBytes.byteOffset, glbBytes.byteLength);
        expect(dv.getUint32(0, true)).toBe(0x46546C67);
        expect(dv.getUint32(4, true)).toBe(2);
        expect(dv.getUint32(8, true)).toBe(glbBytes.byteLength);

        // Parse back with parseGLB
        const parsed = await parseGLB(glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength));
        expect(parsed).toBeTruthy();

        const parsedChassis = parsed.getObjectByName('chassis');
        expect(parsedChassis).toBeTruthy();
        expect(parsedChassis.position.x).toBeCloseTo(2.5, 4);
        expect(parsedChassis.position.y).toBeCloseTo(1.25, 4);
        expect(parsedChassis.position.z).toBeCloseTo(-4.0, 4);
        expect(parsedChassis.scale.x).toBeCloseTo(1.5, 4);
        expect(parsedChassis.scale.z).toBeCloseTo(2.0, 4);

        const parsedWheel = parsed.getObjectByName('wheel_0');
        expect(parsedWheel).toBeTruthy();
        expect(parsedWheel.position.x).toBeCloseTo(-1.1, 4);
        expect(parsedWheel.position.y).toBeCloseTo(0.4, 4);
        expect(parsedWheel.position.z).toBeCloseTo(1.4, 4);
    });

    test('exported .glb files in static/models/ have valid headers and parse cleanly', async () => {
        expect(existsSync(MODELS_DIR)).toBe(true);
        const files = readdirSync(MODELS_DIR).filter(f => f.endsWith('.glb')).sort();
        expect(files.length).toBeGreaterThanOrEqual(35);

        for (const file of files) {
            const fullPath = join(MODELS_DIR, file);
            const buf = readFileSync(fullPath);
            expect(buf.byteLength).toBeGreaterThan(100);

            const arrayBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
            const dv = new DataView(arrayBuffer);
            expect(dv.getUint32(0, true)).toBe(0x46546C67); // 'glTF'
            expect(dv.getUint32(4, true)).toBe(2);

            const model = await parseGLB(arrayBuffer);
            expect(model).toBeTruthy();

            let meshCount = 0;
            model.traverse((obj) => {
                if (obj.isMesh) {
                    meshCount++;
                    const pos = obj.geometry.getAttribute('position');
                    expect(pos).toBeTruthy();
                    expect(pos.count).toBeGreaterThan(0);
                }
            });
            expect(meshCount).toBeGreaterThan(0);
        }
    });

    test('underwater GLBs load with nodes needed for animation', async () => {
        const required = {
            fish_kambala: ['tailFin'],
            fish_terpug: ['tailFin'],
            fish_okun: ['tailFin'],
            jellyfish: ['bell', 'tentacles'],
            starfish_amur: [],
            starfish_patiria: [],
            laminaria: ['blade_0']
        };
        for (const [name, nodes] of Object.entries(required)) {
            const file = `${name}.glb`;
            expect(existsSync(join(MODELS_DIR, file))).toBe(true);
            const buf = readFileSync(join(MODELS_DIR, file));
            const model = await parseGLB(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
            expect(model).toBeTruthy();
            for (const node of nodes) expect(model.getObjectByName(node)).toBeTruthy();
        }
    });

    test('godzilla.glb is a low-poly model (<=1000 triangles) and World scripts its emergence from the sea', async () => {
        const file = join(MODELS_DIR, 'godzilla.glb');
        expect(existsSync(file)).toBe(true);
        const buf = readFileSync(file);
        const model = await parseGLB(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
        expect(model).toBeTruthy();
        let meshCount = 0;
        let vertexCount = 0;
        let triangleCount = 0;
        model.traverse(obj => {
            if (obj.isMesh) {
                meshCount++;
                const geo = obj.geometry;
                const positionCount = geo?.attributes?.position?.count || 0;
                vertexCount += positionCount;
                triangleCount += geo?.index ? geo.index.count / 3 : positionCount / 3;
            }
        });
        expect(meshCount).toBeGreaterThanOrEqual(1);
        expect(triangleCount).toBeGreaterThan(500);
        expect(triangleCount).toBeLessThanOrEqual(1000);
        expect(vertexCount).toBeLessThanOrEqual(2500);
        expect(model.userData.boundingBox.height).toBeCloseTo(0.106, 2);

        const { ModelBuilders } = await import('../js/models.js');
        expect(ModelBuilders.godzilla().getObjectByName('headPivot')).toBeTruthy();

        const { World } = await import('../js/world.js');
        const { getSeabedHeightAt, SEA_SURFACE_Y } = await import('../js/physics.js');
        const originalScene = World.scene;
        const originalGodzilla = World.godzilla;
        const originalSplash = World.godzillaSplash;
        const cacheKey = 'models/godzilla.glb';
        const hadCache = ModelLoader.cache.has(cacheKey);
        const previousCache = ModelLoader.cache.get(cacheKey);
        try {
            ModelLoader.cache.set(cacheKey, model);
            World.scene = new globalThis.THREE.Scene();
            World.godzillaSplash = null;
            World.buildGodzilla({ x: -62, z: -55, height: 26, speed: 2, dir: 1 });
            const entity = World.godzilla;
            expect(entity).toBeTruthy();
            expect(entity.group.parent).toBe(World.scene);
            expect(entity.phase).toBe('submerged');
            expect(entity.group.visible).toBe(false);
            expect(entity.group.position.x).toBe(-62);
            expect(entity.group.position.z).toBe(-55);
            expect(entity.group.position.y).toBeCloseTo(SEA_SURFACE_Y - 26 - 2, 3);
            expect(entity.targetHeight).toBeCloseTo(26, 3);
            expect(entity.hiddenY).toBeLessThan(getSeabedHeightAt(-62, -55));

            World.updateGodzilla(0, 4.1, { x: 0, z: 22 });
            expect(entity.phase).toBe('rising');
            expect(entity.group.visible).toBe(true);
            expect(entity.emergeCount).toBe(1);

            World.updateGodzilla(1, 1.0, { x: 0, z: 22 });
            expect(World.godzillaSplash).toBeTruthy();
            expect(World.godzillaSplash.rings.length).toBe(2);
            expect(entity.group.position.y).toBeGreaterThan(entity.hiddenY);

            World.updateGodzilla(2, 4.5, { x: 0, z: 22 });
            expect(entity.phase).toBe('surfaced');
            expect(entity.group.position.y).toBeCloseTo(getSeabedHeightAt(-62, entity.group.position.z), 3);

            const zBefore = entity.group.position.z;
            World.updateGodzilla(3, 1.0, { x: 0, z: 22 });
            expect(entity.group.position.z).toBeGreaterThan(zBefore);
            expect(entity.group.position.y).toBeGreaterThanOrEqual(getSeabedHeightAt(-62, entity.group.position.z));

            World.updateGodzilla(4, 38.1, { x: 0, z: 22 });
            expect(entity.phase).toBe('sinking');
            World.updateGodzilla(5, 5.0, { x: 0, z: 22 });
            expect(entity.phase).toBe('submerged');
            expect(entity.group.visible).toBe(false);
            expect(entity.group.position.y).toBeCloseTo(entity.hiddenY, 3);
            expect(World.godzillaSplash).toBeNull();
        } finally {
            World.scene = originalScene;
            World.godzilla = originalGodzilla;
            World.godzillaSplash = originalSplash;
            if (hadCache) ModelLoader.cache.set(cacheKey, previousCache);
            else ModelLoader.cache.delete(cacheKey);
        }
    });

    test('procedural underwater fallbacks preserve animation nodes', async () => {
        const { ModelBuilders } = await import('../js/models.js');
        for (const species of ['fish_kambala', 'fish_terpug', 'fish_okun']) {
            expect(ModelBuilders[species]().getObjectByName('tailFin')).toBeTruthy();
        }
        const jellyfish = ModelBuilders.jellyfish();
        expect(jellyfish.getObjectByName('bell')).toBeTruthy();
        expect(jellyfish.getObjectByName('tentacles')).toBeTruthy();
        expect(ModelBuilders.laminaria().getObjectByName('blade_0')).toBeTruthy();
        expect(ModelBuilders.starfish_amur()).toBeTruthy();
        expect(ModelBuilders.starfish_patiria()).toBeTruthy();
    });

    test('underwater ecosystem creates species at seabed-relative depths', async () => {
        const { World, getUnderwaterEcosystem } = await import('../js/world.js');
        const { getSeabedHeightAt, SEA_SURFACE_Y } = await import('../js/physics.js');
        World.scene = new globalThis.THREE.Scene();
        World.fishes = [];
        World.jellyfish = [];
        World.starfish = [];
        World.laminaria = [];
        World.buildUnderwaterEcosystem();
        const ecosystem = getUnderwaterEcosystem();
        expect(ecosystem.fishes.length).toBe(50);
        expect(ecosystem.jellyfish.length).toBe(16);
        expect(ecosystem.starfish.length).toBe(36);
        expect(ecosystem.laminaria.length).toBe(24);
        for (const fish of ecosystem.fishes) {
            expect(fish.group.position.y).toBeGreaterThan(getSeabedHeightAt(fish.group.position.x, fish.group.position.z));
            expect(fish.group.position.y).toBeLessThan(SEA_SURFACE_Y);
        }
        for (const star of ecosystem.starfish) {
            expect(star.group.position.y).toBeCloseTo(getSeabedHeightAt(star.group.position.x, star.group.position.z) + 0.02, 3);
        }
    });

    test('animated models preserve named sub-nodes required by game animations (ferrisWheelGroup, wheels, legL/legR, wingL/wingR)', async () => {
        const readModel = async (name) => {
            const buf = readFileSync(join(MODELS_DIR, name));
            return parseGLB(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
        };

        const ferris = await readModel('ferris_wheel.glb');
        expect(ferris.getObjectByName('ferrisWheelGroup')).toBeTruthy();

        const car0 = await readModel('car_0.glb');
        expect(car0.getObjectByName('chassis')).toBeTruthy();
        expect(car0.getObjectByName('wheel_0')).toBeTruthy();
        expect(car0.getObjectByName('wheel_3')).toBeTruthy();
        expect(car0.getObjectByName('headlight_0')).toBeTruthy();
        expect(car0.getObjectByName('taillight_0')).toBeTruthy();

        const player = await readModel('player.glb');
        expect(player.getObjectByName('leftLeg')).toBeTruthy();
        expect(player.getObjectByName('rightLeg')).toBeTruthy();
        expect(player.getObjectByName('leftArm')).toBeTruthy();
        expect(player.getObjectByName('rightArm')).toBeTruthy();

        const seagull = await readModel('seagull.glb');
        expect(seagull.getObjectByName('leftWing')).toBeTruthy();
        expect(seagull.getObjectByName('rightWing')).toBeTruthy();
    });

    test('cloneModelHierarchy clones materials and geometry independently for instancing', async () => {
        const buf = readFileSync(join(MODELS_DIR, 'car_0.glb'));
        const template = await parseGLB(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
        ModelLoader.cache.set('models/car_0.glb', template);

        const instA = ModelLoader.instantiate('models/car_0.glb');
        const instB = ModelLoader.instantiate('models/car_0.glb');
        expect(instA).not.toBe(instB);

        const bodyA = instA.getObjectByName('chassis');
        const bodyB = instB.getObjectByName('chassis');
        expect(bodyA).toBeTruthy();
        expect(bodyB).toBeTruthy();
        expect(bodyA.material).not.toBe(bodyB.material);

        bodyA.material.color.set(0xff0000);
        expect(bodyB.material.color.getHex()).not.toBe(0xff0000);
    });

    test('world_map.json landmarks, stalls, vehicles, and props reference existing .glb models', () => {
        const worldMap = JSON.parse(readFileSync(WORLD_MAP_PATH, 'utf8'));
        expect(Array.isArray(worldMap.landmarks)).toBe(true);
        expect(worldMap.landmarks.length).toBeGreaterThanOrEqual(DEFAULT_LANDMARKS.length);
        expect(Array.isArray(worldMap.props)).toBe(true);
        expect(worldMap.props.length).toBeGreaterThan(0);

        const checkModelRef = (modelPath) => {
            expect(typeof modelPath).toBe('string');
            const fullPath = join(STATIC_DIR, modelPath);
            expect(existsSync(fullPath)).toBe(true);
        };

        for (const lm of worldMap.landmarks) {
            checkModelRef(lm.model);
        }
        for (const stall of worldMap.stalls) {
            checkModelRef(stall.model || `models/stall_${stall.id}.glb`);
        }
        for (const veh of worldMap.vehicles) {
            checkModelRef(veh.model || `models/${veh.id}.glb`);
        }
        for (const prop of worldMap.props) {
            checkModelRef(prop.model);
        }
        expect(worldMap.godzilla).toBeTruthy();
        checkModelRef('models/godzilla.glb');
    });

    test('computes local 3D boundingBox on model load from GLB geometry for all models', async () => {
        const files = readdirSync(MODELS_DIR).filter(f => f.endsWith('.glb')).sort();
        for (const file of files) {
            const buf = readFileSync(join(MODELS_DIR, file));
            const arrayBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
            const model = await parseGLB(arrayBuffer);

            const bbox = model.userData.boundingBox;
            expect(bbox).toBeTruthy();
            expect(Number.isFinite(bbox.minX)).toBe(true);
            expect(Number.isFinite(bbox.maxX)).toBe(true);
            expect(Number.isFinite(bbox.minY)).toBe(true);
            expect(Number.isFinite(bbox.maxY)).toBe(true);
            expect(Number.isFinite(bbox.minZ)).toBe(true);
            expect(Number.isFinite(bbox.maxZ)).toBe(true);
            expect(bbox.width).toBeGreaterThan(0);
            expect(bbox.height).toBeGreaterThan(0);
            expect(bbox.depth).toBeGreaterThan(0);

            ModelLoader.cache.set(`models/${file}`, model);
            const inst = ModelLoader.instantiate(`models/${file}`);
            expect(inst.userData.boundingBox).toBeTruthy();
            expect(inst.userData.boundingBox.width).toBeCloseTo(bbox.width, 3);
            expect(inst.userData.boundingBox.height).toBeCloseTo(bbox.height, 3);
            expect(inst.userData.boundingBox.depth).toBeCloseTo(bbox.depth, 3);
        }
    });

    test('physics fallback bounding boxes match geometry computed from every .glb file', async () => {
        const { DEFAULT_MODEL_BOUNDS } = await import('../js/physics.js');
        const files = readdirSync(MODELS_DIR).filter(f => f.endsWith('.glb')).sort();
        const mismatches = [];
        for (const file of files) {
            const buf = readFileSync(join(MODELS_DIR, file));
            const model = await parseGLB(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
            const actual = model.userData.boundingBox;
            const expected = DEFAULT_MODEL_BOUNDS[`models/${file}`];
            if (!expected) {
                mismatches.push(`${file}: missing ${JSON.stringify(actual)}`);
                continue;
            }
            for (const k of ['minX', 'maxX', 'minY', 'maxY', 'minZ', 'maxZ']) {
                if (Math.abs(expected[k] - actual[k]) > 0.01) {
                    mismatches.push(`${file}: ${k} expected ${expected[k]} got ${actual[k]}`);
                }
            }
        }
        expect(mismatches).toEqual([]);
    });

    test('attachBoundingBoxCordon places police ribbon and poles around fountain and ferris wheel matching bounding box', async () => {
        const { World } = await import('../js/world.js');
        const bufFountain = readFileSync(join(MODELS_DIR, 'fountain.glb'));
        const fountainModel = await parseGLB(bufFountain.buffer.slice(bufFountain.byteOffset, bufFountain.byteOffset + bufFountain.byteLength));
        const localBoxFountain = fountainModel.userData.boundingBox;
        expect(localBoxFountain).toBeTruthy();

        const cordon = World.attachBoundingBoxCordon(fountainModel, localBoxFountain, 1.95);
        expect(cordon).toBeTruthy();
        expect(cordon.name).toBe('bounding_box_cordon');
        expect(fountainModel.getObjectByName('bounding_box_cordon')).toBe(cordon);

        // Verify corner poles are placed at the 4 corners of localBoxFountain
        const polePositions = [];
        cordon.traverse((child) => {
            if (child.isGroup && child.children.length === 3 && child !== cordon) {
                polePositions.push({ x: child.position.x, z: child.position.z });
            }
        });
        expect(polePositions.length).toBeGreaterThanOrEqual(20);

        const hasCornerNW = polePositions.some(p => Math.abs(p.x - localBoxFountain.minX) < 0.01 && Math.abs(p.z - localBoxFountain.minZ) < 0.01);
        const hasCornerNE = polePositions.some(p => Math.abs(p.x - localBoxFountain.maxX) < 0.01 && Math.abs(p.z - localBoxFountain.minZ) < 0.01);
        const hasCornerSE = polePositions.some(p => Math.abs(p.x - localBoxFountain.maxX) < 0.01 && Math.abs(p.z - localBoxFountain.maxZ) < 0.01);
        const hasCornerSW = polePositions.some(p => Math.abs(p.x - localBoxFountain.minX) < 0.01 && Math.abs(p.z - localBoxFountain.maxZ) < 0.01);
        expect(hasCornerNW).toBe(true);
        expect(hasCornerNE).toBe(true);
        expect(hasCornerSE).toBe(true);
        expect(hasCornerSW).toBe(true);

        // Verify computeModelBoundingBox skips the cordon and preserves exact model bounds
        const recalculatedBox = computeModelBoundingBox(fountainModel);
        expect(recalculatedBox.width).toBeCloseTo(localBoxFountain.width, 3);
        expect(recalculatedBox.height).toBeCloseTo(localBoxFountain.height, 3);
        expect(recalculatedBox.depth).toBeCloseTo(localBoxFountain.depth, 3);
    });

    test('attachBoundingBoxFence places wrought iron park fence around oceanarium matching its bounding box', async () => {
        const { World } = await import('../js/world.js');
        const bufOceanarium = readFileSync(join(MODELS_DIR, 'oceanarium.glb'));
        const oceanariumModel = await parseGLB(bufOceanarium.buffer.slice(bufOceanarium.byteOffset, bufOceanarium.byteOffset + bufOceanarium.byteLength));
        const localBoxOceanarium = oceanariumModel.userData.boundingBox;
        expect(localBoxOceanarium).toBeTruthy();

        const fence = World.attachBoundingBoxFence(oceanariumModel, localBoxOceanarium, 1.0);
        expect(fence).toBeTruthy();
        expect(fence.name).toBe('bounding_box_fence');
        expect(oceanariumModel.getObjectByName('bounding_box_fence')).toBe(fence);

        // Verify corner posts are placed at the 4 corners of localBoxOceanarium
        const postPositions = [];
        fence.traverse((child) => {
            if (child.isGroup && child.children.length === 2 && child !== fence) {
                postPositions.push({ x: child.position.x, z: child.position.z });
            }
        });
        expect(postPositions.length).toBeGreaterThanOrEqual(16);

        const hasCornerNW = postPositions.some(p => Math.abs(p.x - localBoxOceanarium.minX) < 0.05 && Math.abs(p.z - localBoxOceanarium.minZ) < 0.05);
        const hasCornerNE = postPositions.some(p => Math.abs(p.x - localBoxOceanarium.maxX) < 0.05 && Math.abs(p.z - localBoxOceanarium.minZ) < 0.05);
        const hasCornerSE = postPositions.some(p => Math.abs(p.x - localBoxOceanarium.maxX) < 0.05 && Math.abs(p.z - localBoxOceanarium.maxZ) < 0.05);
        const hasCornerSW = postPositions.some(p => Math.abs(p.x - localBoxOceanarium.minX) < 0.05 && Math.abs(p.z - localBoxOceanarium.maxZ) < 0.05);
        expect(hasCornerNW).toBe(true);
        expect(hasCornerNE).toBe(true);
        expect(hasCornerSE).toBe(true);
        expect(hasCornerSW).toBe(true);

        // All fence components must be marked noCollide
        fence.traverse((child) => {
            if (child !== fence) {
                expect(child.userData && child.userData.noCollide).toBe(true);
            }
        });

        // Verify computeModelBoundingBox skips the fence and preserves original bounds
        const recalculatedBox = computeModelBoundingBox(oceanariumModel);
        expect(recalculatedBox.width).toBeCloseTo(localBoxOceanarium.width, 3);
        expect(recalculatedBox.height).toBeCloseTo(localBoxOceanarium.height, 3);
        expect(recalculatedBox.depth).toBeCloseTo(localBoxOceanarium.depth, 3);
    });

    test('road_lamp.glb has small pole-only bounding box ignoring cantilever outreach arm', async () => {
        const bufLamp = readFileSync(join(MODELS_DIR, 'road_lamp.glb'));
        const lampModel = await parseGLB(bufLamp.buffer.slice(bufLamp.byteOffset, bufLamp.byteOffset + bufLamp.byteLength));
        const bbox = lampModel.userData.boundingBox;
        expect(bbox).toBeTruthy();

        // Small base footprint around pole (~0.56m x 0.56m), ignoring overhead arm extending 2.4m
        expect(bbox.width).toBeCloseTo(0.56, 2);
        expect(bbox.depth).toBeCloseTo(0.56, 2);
        expect(bbox.minX).toBeCloseTo(-0.28, 2);
        expect(bbox.maxX).toBeCloseTo(0.28, 2);
        expect(bbox.minZ).toBeCloseTo(-0.28, 2);
        expect(bbox.maxZ).toBeCloseTo(0.28, 2);
    });

    test('roadster is metallic gray, forrester is red, and subaru wrx is blue in world_map.json and 3D models', async () => {
        const worldMap = JSON.parse(readFileSync(WORLD_MAP_PATH, 'utf8'));
        const roadsterDef = worldMap.vehicles.find(v => v.id === 'car_1');
        const forresterDef = worldMap.vehicles.find(v => v.id === 'car_2');
        const wrxDef = worldMap.vehicles.find(v => v.id === 'car_4');

        expect(roadsterDef).toBeTruthy();
        expect(forresterDef).toBeTruthy();
        expect(wrxDef).toBeTruthy();

        // 1. world_map.json color hex values
        expect(roadsterDef.colorHex).toBe(9741240); // 0x94a3b8 (Metallic Gray)
        expect(forresterDef.colorHex).toBe(14427686); // 0xdc2626 (Vivid Red)
        expect(wrxDef.colorHex).toBe(1920728); // 0x1d4ed8 (Subaru World Rally Blue)

        // 2. Parsed .glb materials and clamped metalness
        const bufRoadster = readFileSync(join(MODELS_DIR, 'roadster.glb'));
        const roadsterModel = await parseGLB(bufRoadster.buffer.slice(bufRoadster.byteOffset, bufRoadster.byteOffset + bufRoadster.byteLength));
        let roadsterBodyMat = null;
        roadsterModel.traverse((c) => {
            if (c.isMesh && c.material && (c.material.name === 'mat_body' || c.name === 'chassis')) roadsterBodyMat = c.material;
        });
        expect(roadsterBodyMat).toBeTruthy();
        // Gray tone: R, G, B channels are close and bright (> 0.65)
        expect(roadsterBodyMat.color.r).toBeGreaterThan(0.65);
        expect(roadsterBodyMat.color.g).toBeGreaterThan(0.65);
        expect(roadsterBodyMat.color.b).toBeGreaterThan(0.65);
        expect(Math.abs(roadsterBodyMat.color.r - roadsterBodyMat.color.g)).toBeLessThan(0.1);
        expect(roadsterBodyMat.metalness).toBeLessThanOrEqual(0.6); // Clamped so it doesn't appear pitch black without IBL

        const bufForrester = readFileSync(join(MODELS_DIR, 'forrester.glb'));
        const forresterModel = await parseGLB(bufForrester.buffer.slice(bufForrester.byteOffset, bufForrester.byteOffset + bufForrester.byteLength));
        let forresterBodyMat = null;
        forresterModel.traverse((c) => {
            if (c.isMesh && c.material && (c.material.name === 'mat_body' || c.name === 'chassis')) forresterBodyMat = c.material;
        });
        expect(forresterBodyMat).toBeTruthy();
        // Red tone: R channel dominant over G and B
        expect(forresterBodyMat.color.r).toBeGreaterThan(0.75);
        expect(forresterBodyMat.color.g).toBeLessThan(0.3);
        expect(forresterBodyMat.color.b).toBeLessThan(0.3);

        const bufWrx = readFileSync(join(MODELS_DIR, 'impreza_wrx.glb'));
        const wrxModel = await parseGLB(bufWrx.buffer.slice(bufWrx.byteOffset, bufWrx.byteOffset + bufWrx.byteLength));
        let wrxBodyMat = null;
        let wrxGoldMat = null;
        wrxModel.traverse((c) => {
            if (c.isMesh && c.material) {
                if (c.material.name === 'mat_body' || c.name === 'chassis') wrxBodyMat = c.material;
                if (c.material.name === 'mat_gold') wrxGoldMat = c.material;
            }
        });
        expect(wrxBodyMat).toBeTruthy();
        // Rally Blue: B channel dominant over R
        expect(wrxBodyMat.color.b).toBeGreaterThan(0.75);
        expect(wrxBodyMat.color.r).toBeLessThan(0.25);
        expect(wrxGoldMat).toBeTruthy();
        expect(wrxGoldMat.color.r).toBeGreaterThan(0.75);
    });

    test('street lights only turn on when sun sets (sunset, dusk, night) and daylight illumination is balanced', async () => {
        const { World } = await import('../js/world.js');

        // Create a mock scene with lights
        const scene = new globalThis.THREE.Scene();
        const sunLight = new globalThis.THREE.DirectionalLight(0xfffaed, 1.0);
        const ambientLight = new globalThis.THREE.AmbientLight(0xe0f2fe, 0.4);
        const hemiLight = new globalThis.THREE.HemisphereLight(0xbae6fd, 0x334155, 0.35);
        scene.add(sunLight);
        scene.add(ambientLight);
        scene.add(hemiLight);

        World.scene = scene;
        World.sunLight = sunLight;
        World.ambientLight = ambientLight;
        World.hemiLight = hemiLight;
        World.westShoreMeshes = [];

        // Build a mock promenade lamp with point light and pool decal
        const lamp = new globalThis.THREE.Group();
        const ptLight = new globalThis.THREE.PointLight(0xfef08a, 1.4);
        ptLight.name = 'lamp_point_light';
        lamp.add(ptLight);

        const poolGeo = new globalThis.THREE.BufferGeometry();
        const poolMesh = new globalThis.THREE.Mesh(poolGeo, new globalThis.THREE.MeshBasicMaterial());
        poolMesh.name = 'lamp_ground_pool';
        lamp.add(poolMesh);

        const globeMat = new globalThis.THREE.MeshStandardMaterial({ color: 0xfef08a });
        globeMat.emissive = new globalThis.THREE.Color(0xfef08a);
        const globeMesh = new globalThis.THREE.Mesh(new globalThis.THREE.BufferGeometry(), globeMat);
        globeMesh.name = 'globe';
        lamp.add(globeMesh);

        World.propGroups = [lamp];

        // 1. Daylight: lights must be OFF, sun light not blown out
        World.applyTimeOfDay('day');
        expect(World.streetLightsActive).toBe(false);
        expect(ptLight.visible).toBe(false);
        expect(poolMesh.visible).toBe(false);
        expect(globeMat.emissiveIntensity).toBe(0.0);
        // Daylight intensity is balanced (not blown out > 1.0)
        expect(World.sunLight.intensity).toBeLessThanOrEqual(1.0);
        expect(World.ambientLight.intensity).toBeLessThanOrEqual(0.45);

        // 2. Dawn: lights must be OFF
        World.applyTimeOfDay('dawn');
        expect(World.streetLightsActive).toBe(false);
        expect(ptLight.visible).toBe(false);
        expect(poolMesh.visible).toBe(false);

        // 3. Sunset: sun sets -> lights turn ON!
        World.applyTimeOfDay('sunset');
        expect(World.streetLightsActive).toBe(true);
        expect(ptLight.visible).toBe(true);
        expect(poolMesh.visible).toBe(true);
        expect(globeMat.emissiveIntensity).toBe(1.0);

        // 4. Dusk: lights ON
        World.applyTimeOfDay('dusk');
        expect(World.streetLightsActive).toBe(true);
        expect(ptLight.visible).toBe(true);
        expect(poolMesh.visible).toBe(true);

        // 5. Night: lights ON
        World.applyTimeOfDay('night');
        expect(World.streetLightsActive).toBe(true);
        expect(ptLight.visible).toBe(true);
        expect(poolMesh.visible).toBe(true);

        // 6. Transition back to day: lights turn OFF again
        World.applyTimeOfDay('day');
        expect(World.streetLightsActive).toBe(false);
        expect(ptLight.visible).toBe(false);
        expect(poolMesh.visible).toBe(false);
    });

    test('ModelLoader.preloadAll includes models/berik.glb alongside models/dunya.glb', async () => {
        const loadedUrls = [];
        const originalLoad = ModelLoader.load;
        ModelLoader.load = async (url) => {
            loadedUrls.push(url);
            return new globalThis.THREE.Group();
        };
        try {
            await ModelLoader.preloadAll({ landmarks: [], stalls: [], vehicles: [], props: [] });
            expect(loadedUrls).toContain('models/berik.glb');
            expect(loadedUrls).toContain('models/dunya.glb');
            expect(loadedUrls).toContain('models/player.glb');
            expect(loadedUrls).toContain('models/police_officer.glb');
            expect(loadedUrls).toContain('models/police_car.glb');
            for (const name of ['fish_kambala', 'fish_terpug', 'fish_okun', 'jellyfish', 'starfish_amur', 'starfish_patiria', 'laminaria']) {
                expect(loadedUrls).toContain(`models/${name}.glb`);
            }
        } finally {
            ModelLoader.load = originalLoad;
        }
    });

    test('createJDMCar initializes simulation, group, and spawn height from configured y and resetToSpawn preserves it', () => {
        const car = createJDMCar('Suzuki Jimny', 0xf59e0b, 40.05, 10.5, 0, null, 'car_jimny', null, 0.27);
        expect(car.headBeam.intensity).toBe(0);
        expect(car.headBeam.visible).toBe(true);
        expect(car.y).toBe(0.27);
        expect(car.spawnY).toBe(0.27);
        expect(car.group.position.y).toBe(0.27);

        // Move car during gameplay
        car.y = 1.5;
        car.group.position.y = 1.5;

        // Reset to spawn must restore configured height
        car.resetToSpawn();
        expect(car.y).toBe(0.27);
        expect(car.group.position.y).toBe(0.27);
    });

    test('promenade lamps share one texture, geometry, and material per pool type', async () => {
        const { World } = await import('../js/world.js');
        const world = Object.create(World);
        world.scene = new globalThis.THREE.Scene();
        world.propGroups = [];
        world.landmarkGroups = [];
        const originalInstantiate = ModelLoader.instantiate;
        const originalTexture = TextureFactory.createLightPoolTexture;
        let textures = 0;
        ModelLoader.instantiate = () => {
            const obj = new globalThis.THREE.Group();
            obj.userData.boundingBox = {};
            return obj;
        };
        TextureFactory.createLightPoolTexture = () => ({ id: ++textures });
        try {
            world.buildPromenadeProps([
                { type: 'street_lamp', x: 0, z: 0, hasCollider: false },
                { type: 'street_lamp', x: 4, z: 0, hasCollider: false },
                { type: 'road_lamp', x: 20, z: 0, hasCollider: false },
                { type: 'road_lamp', x: 25, z: 0, hasCollider: false }
            ]);
            const pools = world.propGroups.map((obj, i) => obj.getObjectByName(i < 2 ? 'lamp_ground_pool' : 'road_lamp_ground_pool'));
            expect(textures).toBe(2);
            expect(pools.every(Boolean)).toBe(true);
            expect(pools[0].geometry).toBe(pools[1].geometry);
            expect(pools[0].material).toBe(pools[1].material);
            expect(pools[2].geometry).toBe(pools[3].geometry);
            expect(pools[2].material).toBe(pools[3].material);
            expect(pools[0].geometry).not.toBe(pools[2].geometry);
        } finally {
            ModelLoader.instantiate = originalInstantiate;
            TextureFactory.createLightPoolTexture = originalTexture;
        }
    });

    test('buildVladivostokSopkiAndBayHorizon scales mountains with independent rx and rz axes', async () => {
        const { World } = await import('../js/world.js');
        const scene = new globalThis.THREE.Scene();
        World.scene = scene;
        World.hillGroups = [];
        World.westShoreMeshes = [];

        const testMap = {
            hills: {
                east: [
                    { x: 10, y: -0.5, z: 20, rx: 64, rz: 16, h: 96, rotY: 0.5 }
                ]
            }
        };

        World.buildVladivostokSopkiAndBayHorizon(testMap);
        expect(World.hillGroups.length).toBe(1);

        const mountain = World.hillGroups[0];
        // Base sopka model has radius 32, height 48
        // scale.x = rx / 32 = 64 / 32 = 2.0
        // scale.y = h / 48 = 96 / 48 = 2.0
        // scale.z = rz / 32 = 16 / 32 = 0.5
        expect(mountain.scale.x).toBeCloseTo(2.0, 3);
        expect(mountain.scale.y).toBeCloseTo(2.0, 3);
        expect(mountain.scale.z).toBeCloseTo(0.5, 3);
        expect(mountain.rotation.y).toBeCloseTo(0.5, 3);
    });

    test('dynamo_stadium floodlights activate at night, illuminating pitch and stands', async () => {
        const { World } = await import('../js/world.js');
        const { ModelBuilders } = await import('../js/models.js');

        const originalDoc = globalThis.document;
        globalThis.document = {
            getElementById: () => null,
            createElement: () => ({
                width: 0,
                height: 0,
                getContext: () => ({
                    createRadialGradient: () => ({ addColorStop: () => {} }),
                    fillRect: () => {},
                    strokeRect: () => {},
                    fillText: () => {},
                    fillStyle: '',
                    strokeStyle: '',
                    lineWidth: 1
                })
            })
        };

        try {
            const scene = new globalThis.THREE.Scene();
            World.scene = scene;
            World.landmarkGroups = [];
            World.propGroups = [];
            World.currentTimePhase = 'day';

            // Instantiate stadium group using fallback builder (which includes floodlight masts & banks)
            const stadium = ModelBuilders.dynamo_stadium();
            stadium.name = 'dynamo_stadium';
            stadium.userData = { editorId: 'dynamo_stadium' };
            scene.add(stadium);
            World.landmarkGroups.push(stadium);

            // Attach stadium floodlights
            World.attachStadiumFloodlights(stadium);

            const nwSpot = stadium.getObjectByName('stadium_floodlight_nw');
            const neSpot = stadium.getObjectByName('stadium_floodlight_ne');
            const swSpot = stadium.getObjectByName('stadium_floodlight_sw');
            const seSpot = stadium.getObjectByName('stadium_floodlight_se');

            const nwPt = stadium.getObjectByName('stadium_pointlight_nw');
            const nePt = stadium.getObjectByName('stadium_pointlight_ne');
            const swPt = stadium.getObjectByName('stadium_pointlight_sw');
            const sePt = stadium.getObjectByName('stadium_pointlight_se');

            const pitchPool = stadium.getObjectByName('stadium_pitch_pool');
            const nwBank = stadium.getObjectByName('floodlight_bank_nw');

            expect(nwSpot).toBeTruthy();
            expect(neSpot).toBeTruthy();
            expect(swSpot).toBeTruthy();
            expect(seSpot).toBeTruthy();
            expect(nwPt).toBeTruthy();
            expect(nePt).toBeTruthy();
            expect(swPt).toBeTruthy();
            expect(sePt).toBeTruthy();
            expect(pitchPool).toBeTruthy();
            expect(nwBank).toBeTruthy();

            // 1. Day / Dawn: floodlights must be OFF
            World.applyTimeOfDay('day');
            expect(World.stadiumLightsActive).toBe(false);
            expect(nwSpot.visible).toBe(false);
            expect(seSpot.visible).toBe(false);
            expect(nwPt.visible).toBe(false);
            expect(pitchPool.visible).toBe(false);
            expect(nwBank.material.emissiveIntensity).toBe(0.0);

            World.applyTimeOfDay('dawn');
            expect(World.stadiumLightsActive).toBe(false);
            expect(nwSpot.visible).toBe(false);

            // 2. Sunset: sun sets -> stadium floodlights turn ON!
            World.applyTimeOfDay('sunset');
            expect(World.stadiumLightsActive).toBe(true);
            expect(nwSpot.visible).toBe(true);
            expect(neSpot.visible).toBe(true);
            expect(swSpot.visible).toBe(true);
            expect(seSpot.visible).toBe(true);
            expect(nwPt.visible).toBe(true);
            expect(pitchPool.visible).toBe(true);
            expect(nwBank.material.emissiveIntensity).toBe(2.5);

            // 3. Dusk: floodlights remain ON
            World.applyTimeOfDay('dusk');
            expect(World.stadiumLightsActive).toBe(true);
            expect(nwSpot.visible).toBe(true);
            expect(pitchPool.visible).toBe(true);

            // 4. Night: floodlights illuminate stadium brightly
            World.applyTimeOfDay('night');
            expect(World.stadiumLightsActive).toBe(true);
            expect(nwSpot.visible).toBe(true);
            expect(seSpot.visible).toBe(true);
            expect(pitchPool.visible).toBe(true);
            expect(nwBank.material.emissiveIntensity).toBe(2.5);

            // 5. Back to day: floodlights turn OFF
            World.applyTimeOfDay('day');
            expect(World.stadiumLightsActive).toBe(false);
            expect(nwSpot.visible).toBe(false);
            expect(seSpot.visible).toBe(false);
            expect(pitchPool.visible).toBe(false);
            expect(nwBank.material.emissiveIntensity).toBe(0.0);
        } finally {
            World.scene = null;
            World.sunLight = null;
            World.ambientLight = null;
            World.hemiLight = null;
            World.westShoreMeshes = [];
            World.stadiumSpotlights = [];
            World.stadiumLightPools = [];
            World.stadiumEmissiveMeshes = [];
            World.stadiumLightsActive = false;
            globalThis.document = originalDoc;
        }
    });

    test('police_officer model and exported GLB preserve articulated limb sub-nodes', async () => {
        const { ModelBuilders } = await import('../js/models.js');
        const built = ModelBuilders.police_officer();
        for (const nodeName of ['torso', 'head', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg']) {
            expect(built.getObjectByName(nodeName)).toBeTruthy();
        }

        const buf = readFileSync(join(MODELS_DIR, 'police_officer.glb'));
        const parsed = await parseGLB(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
        for (const nodeName of ['torso', 'head', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg']) {
            expect(parsed.getObjectByName(nodeName)).toBeTruthy();
        }
        expect(parsed.userData.boundingBox.minY).toBeCloseTo(0, 2);
    });

    test('police_car model and exported GLB preserve car nodes and emissive lightbar materials', async () => {
        const { ModelBuilders } = await import('../js/models.js');
        const built = ModelBuilders.police_car();
        const requiredNodes = [
            'chassis', 'cabin',
            'headlight_0', 'headlight_1',
            'taillight_0', 'taillight_1',
            'wheel_0', 'wheel_1', 'wheel_2', 'wheel_3',
            'lightbar_red', 'lightbar_blue'
        ];
        for (const nodeName of requiredNodes) {
            expect(built.getObjectByName(nodeName)).toBeTruthy();
        }

        const buf = readFileSync(join(MODELS_DIR, 'police_car.glb'));
        const parsed = await parseGLB(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
        for (const nodeName of requiredNodes) {
            expect(parsed.getObjectByName(nodeName)).toBeTruthy();
        }

        const redBar = parsed.getObjectByName('lightbar_red');
        const blueBar = parsed.getObjectByName('lightbar_blue');
        expect(redBar.material.isMeshStandardMaterial).toBe(true);
        expect(blueBar.material.isMeshStandardMaterial).toBe(true);
        expect(redBar.material.emissive.getHex()).toBeGreaterThan(0);
        expect(blueBar.material.emissive.getHex()).toBeGreaterThan(0);
        expect(redBar.material.emissiveIntensity).toBeGreaterThan(1.0);
        expect(blueBar.material.emissiveIntensity).toBeGreaterThan(1.0);
        expect(parsed.userData.boundingBox.minY).toBeCloseTo(0, 2);
    });
});


