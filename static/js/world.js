import { GAME_STATE, DEFAULT_WALK_PITCH } from './state.js';
import { PhysicsEngine, SEA_SURFACE_Y, SHORE_X, PIER_END_X, DEEP_SEA_X, MIN_SWIM_X, getSeabedHeightAt, getWaterDepthAt } from './physics.js';
import { TextureFactory } from './textures.js';
import { SoundManager } from './audio.js';
import { completePOI, triggerPlayerSpeech, showToast } from './ui.js';
import { Player, updatePromenadeNPCs } from './entities.js';
import { ModelLoader, ModelBuilders, DEFAULT_LANDMARKS, generateDefaultPromenadeProps, computeModelBoundingBox } from './models.js';

// Godzilla model: "godzilla now whit animation" by danielgfj
// (https://sketchfab.com/3d-models/godzilla-now-whit-animation-14cb37465df44a708f908028c2523dcd),
// CC-BY-4.0, baked to a static standing pose for the game.
const GODZILLA_TARGET_HEIGHT = 26;
const GODZILLA_INITIAL_SUBMERGED_DURATION = 4;
const GODZILLA_SUBMERGED_DURATION = 12;
const GODZILLA_RISE_DURATION = 5;
const GODZILLA_SURFACE_DURATION = 38;
const GODZILLA_SINK_DURATION = 4.5;
const GODZILLA_SPLASH_LIFETIME = 3.0;

export const World = {
    scene: null,
    camera: null,
    renderer: null,
    clock: null,
    sunLight: null,
    ambientLight: null,
    hemiLight: null,
    skyDomeMesh: null,
    oceanMesh: null,
    seabedMesh: null,
    fishes: [],
    jellyfish: [],
    starfish: [],
    laminaria: [],
    ferrisWheelGroup: null,
    fountainParticles: null,
    driftSmokeParticles: null,
    westShoreMeshes: [],
    interactables: [],
    vehicles: [],
    npcs: [],
    seagulls: [],
    distantTankers: [],
    godzilla: null,
    godzillaSplash: null,
    worldLabels: [],
    landmarkGroups: [],
    stallGroups: [],
    propGroups: [],
    streetLightsActive: false,
    stadiumLightsActive: false,
    streetLightPoolSlots: [],
    streetLightSources: [],
    worldMap: null,
    sunMesh: null,
    currentTimePhase: null,
    forcedPhase: null,
    lastClockUpdateTime: 0,

    resetVehicles() {
        if (Array.isArray(this.vehicles)) {
            for (const v of this.vehicles) {
                if (typeof v.resetToSpawn === 'function') {
                    v.resetToSpawn();
                }
            }
        }
    },

    initThreeScene() {
        const container = document.getElementById('game-canvas-container');
        const canvas = document.getElementById('three-canvas');

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x1e2942);
        this.scene.fog = new THREE.FogExp2(0xd97746, 0.0022);

        this.camera = new THREE.PerspectiveCamera(60, container.clientWidth / container.clientHeight, 0.2, 700);

        this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
        this.renderer.setSize(container.clientWidth, container.clientHeight);
        this.renderer.setPixelRatio(Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 1.5));
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.0;

        this.clock = new THREE.Clock();

        const skyGeo = new THREE.SphereGeometry(480, 36, 24);
        const skyMat = (TextureFactory.createProceduralSkyMaterial && TextureFactory.createProceduralSkyMaterial()) || new THREE.MeshBasicMaterial({
            map: TextureFactory.createSkyDomeTexture(0),
            side: THREE.BackSide,
            fog: false,
            depthWrite: false
        });
        this.skyDomeMesh = new THREE.Mesh(skyGeo, skyMat);
        this.scene.add(this.skyDomeMesh);

        this.ambientLight = new THREE.AmbientLight(0xffedd5, 0.45);
        this.scene.add(this.ambientLight);

        this.hemiLight = new THREE.HemisphereLight(0x7dd3fc, 0x1e293b, 0.35);
        this.scene.add(this.hemiLight);

        this.sunLight = new THREE.DirectionalLight(0xff9e5e, 1.15);
        this.sunLight.position.set(-140, 85, -40);
        this.sunLight.castShadow = true;
        this.sunLight.shadow.mapSize.width = 1024;
        this.sunLight.shadow.mapSize.height = 1024;
        this.sunLight.shadow.bias = -0.0004;
        this.sunLight.shadow.camera.near = 10;
        this.sunLight.shadow.camera.far = 350;
        const d = 110;
        this.sunLight.shadow.camera.left = -d;
        this.sunLight.shadow.camera.right = d;
        this.sunLight.shadow.camera.top = d;
        this.sunLight.shadow.camera.bottom = -d;
        this.scene.add(this.sunLight);

        this.sunMesh = null;
    },

    registerWorldLabel(text, x, y, z) {
        if (typeof document === 'undefined') return;
        const container = document.getElementById('world-labels-container');
        if (!container) return;
        const el = document.createElement('div');
        el.className = 'absolute top-0 left-0 -translate-x-1/2 -translate-y-full bg-slate-950/75 border border-slate-600/60 text-slate-100 text-[11px] font-bold px-2 py-0.5 rounded-md shadow whitespace-nowrap transition-opacity duration-150';
        el.textContent = text;
        container.appendChild(el);
        const item = { el, pos: new THREE.Vector3(x, y, z) };
        this.worldLabels.push(item);
        return item;
    },

    registerPOIInteractables(worldMap) {
        if (!worldMap || !Array.isArray(worldMap.pois)) return;
        worldMap.pois.forEach(poi => {
            this.interactables.push({
                id: poi.id,
                name: poi.name,
                prompt: poi.prompt,
                x: poi.x,
                z: poi.z,
                radius: poi.radius,
                onInteract: () => {
                    if (poi.restoreHealth) GAME_STATE.health = 100;
                    if (poi.restoreStamina) GAME_STATE.stamina = 100;
                    completePOI(poi.id, poi.toast, poi.reward);
                    triggerPlayerSpeech(poi.speech);
                }
            });
            if (poi.label) {
                this.registerWorldLabel(poi.label.text, poi.label.x, poi.label.y, poi.label.z);
            }
        });
    },

    buildVladivostokNabka(worldMap) {
        this.worldMap = worldMap;
        this.terrainMeshes = [];
        this.landmarkGroups = [];
        this.stallGroups = [];
        this.propGroups = [];
        this.hillGroups = [];
        this.interactables = [];
        this.seagulls = [];
        this.distantTankers = [];
        this.godzilla = null;
        this.godzillaSplash = null;
        this.fishes = [];
        this.jellyfish = [];
        this.starfish = [];
        this.laminaria = [];
        this.seabedMesh = null;
        this.oceanMesh = null;
        this.worldLabels = [];
        if (typeof document !== 'undefined') {
            const labelContainer = document.getElementById('world-labels-container');
            if (labelContainer) labelContainer.innerHTML = '';
        }
        PhysicsEngine.clear();

        const defaultTerrain = [
            { id: 'ocean', name: 'Амурский залив (Океан)', type: 'ocean', x: -178, y: -1.6, z: 0, width: 320, height: 0.1, depth: 440, color: 0x0369a1 },
            { id: 'beach', name: 'Пляж Юбилейный', type: 'beach', x: -22, y: -1.1, z: 0, width: 14, height: 1.2, depth: 340, color: 0x94826a },
            { id: 'promenade', name: 'Плиточный променад Набки', type: 'promenade', x: 0, y: -0.5, z: 0, width: 30, height: 1.0, depth: 340, color: 0xcbd5e1 },
            { id: 'road', name: 'Асфальтовая дорога', type: 'road', x: 23, y: -0.5, z: 0, width: 16, height: 0.95, depth: 340, color: 0x1e293b },
            { id: 'east_ground', name: 'Восточный городской квартал', type: 'ground', x: 53, y: -0.5, z: 0, width: 45, height: 1.1, depth: 340, color: 0x334155 }
        ];
        const terrainList = (worldMap && Array.isArray(worldMap.terrain) && worldMap.terrain.length > 0)
            ? worldMap.terrain
            : defaultTerrain;

        for (const slab of terrainList) {
            const w = slab.width || 30;
            const h = slab.height || 1.0;
            const d = slab.depth || 340;
            let mesh;

            if (slab.type === 'ocean' || slab.id === 'ocean') {
                const westX = Math.min(-1800, (slab.x || 0) - (w || 320) / 2);
                const eastX = -15;
                const oceanWidth = eastX - westX;
                const oceanDepth = Math.max(3600, (d || 1200) * 3);
                const oceanGeo = new THREE.PlaneGeometry(oceanWidth, oceanDepth, 96, 96);
                oceanGeo.rotateX(-Math.PI / 2);
                const oceanMat = new THREE.MeshStandardMaterial({
                    color: slab.color ?? 0x0369a1,
                    normalMap: TextureFactory.createWaterNormalTexture(),
                    normalScale: new THREE.Vector2(0.75, 0.75),
                    envMap: TextureFactory.createSkyReflectionCubeTexture(),
                    envMapIntensity: 1.3,
                    transparent: true,
                    opacity: 0.70,
                    roughness: 0.12,
                    metalness: 0.18,
                    side: THREE.DoubleSide,
                    depthWrite: false
                });
                oceanMat.userData = oceanMat.userData || {};
                oceanMat.userData.uWaveTime = { value: 0 };
                oceanMat.userData.uOceanMeshPosX = { value: westX + oceanWidth / 2 };
                oceanMat.userData.uOceanDepth = { value: oceanDepth };
                oceanMat.userData.uWestX = { value: westX };
                oceanMat.onBeforeCompile = (shader) => {
                    shader.uniforms.uWaveTime = oceanMat.userData.uWaveTime;
                    shader.uniforms.uOceanMeshPosX = oceanMat.userData.uOceanMeshPosX;
                    shader.uniforms.uOceanDepth = oceanMat.userData.uOceanDepth;
                    shader.uniforms.uWestX = oceanMat.userData.uWestX;
                    shader.vertexShader = `
                        uniform float uWaveTime;
                        uniform float uOceanMeshPosX;
                        uniform float uOceanDepth;
                        uniform float uWestX;
                    ` + shader.vertexShader;
                    shader.vertexShader = shader.vertexShader.replace(
                        '#include <begin_vertex>',
                        `#include <begin_vertex>
                        float vx = position.x;
                        float vz = position.z;
                        float worldX = uOceanMeshPosX + vx;
                        float shoreFade = clamp((-24.0 - worldX) / 5.0, 0.0, 1.0);
                        float halfDepth = uOceanDepth * 0.5;
                        float farFadeZ = clamp((halfDepth - abs(vz)) / 150.0, 0.0, 1.0);
                        float farFadeX = clamp((worldX - uWestX) / 150.0, 0.0, 1.0);
                        float waveFade = shoreFade * farFadeX * farFadeZ;
                        float waveY = waveFade * (sin(vx * 0.08 + uWaveTime * 1.8) * 0.22 + cos(vz * 0.06 + uWaveTime * 1.4) * 0.18);
                        transformed.y += waveY;`
                    );
                };
                mesh = new THREE.Mesh(oceanGeo, oceanMat);
                this.oceanMesh = mesh;
                mesh.position.set(westX + oceanWidth / 2, SEA_SURFACE_Y, slab.z || 0);
            } else if (slab.type === 'beach' || slab.id === 'beach') {
                continue;
            } else if (slab.type === 'promenade' || slab.id === 'promenade') {
                const promTex = TextureFactory.createPromenadeTileTexture();
                const promGeo = new THREE.BoxGeometry(w, h, d);
                const promMat = new THREE.MeshStandardMaterial({ map: promTex, roughness: 0.65 });
                mesh = new THREE.Mesh(promGeo, promMat);
            } else if (slab.type === 'road' || slab.type === 'road_x' || slab.id === 'road') {
                const isX = slab.type === 'road_x' || (w > d && d <= 30);
                const roadTex = TextureFactory.createAsphaltRoadTexture(isX ? 'x' : 'z');
                if (roadTex) {
                    if (isX) {
                        roadTex.repeat.set(Math.max(1, Math.round(w / 14)), 1);
                    } else {
                        roadTex.repeat.set(1, Math.max(1, Math.round(d / 14)));
                    }
                }
                const roadGeo = new THREE.BoxGeometry(w, h, d);
                const roadMat = new THREE.MeshStandardMaterial({
                    map: roadTex,
                    color: (roadTex ? 0xffffff : (slab.color ?? 0x1e293b)),
                    roughness: 0.82
                });
                mesh = new THREE.Mesh(roadGeo, roadMat);
            } else if (slab.type === 'sidewalk') {
                const swTex = TextureFactory.createSidewalkTileTexture();
                if (swTex) {
                    swTex.repeat.set(Math.max(1, Math.round(w / 3)), Math.max(1, Math.round(d / 3)));
                }
                const swGeo = new THREE.BoxGeometry(w, h, d);
                const swMat = new THREE.MeshStandardMaterial({
                    map: swTex,
                    color: (swTex ? 0xffffff : (slab.color ?? 0xcbd5e1)),
                    roughness: 0.72
                });
                mesh = new THREE.Mesh(swGeo, swMat);
            } else if (slab.type === 'grass' || slab.type === 'lawn' || slab.type === 'park') {
                const grassTex = TextureFactory.createGrassTexture();
                if (grassTex) {
                    grassTex.repeat.set(Math.max(1, Math.round(w / 8)), Math.max(1, Math.round(d / 8)));
                }
                const grassGeo = new THREE.BoxGeometry(w, h, d);
                const grassMat = new THREE.MeshStandardMaterial({
                    map: grassTex,
                    color: (grassTex ? 0xffffff : (slab.color ?? 0x2e7d32)),
                    roughness: 0.92
                });
                mesh = new THREE.Mesh(grassGeo, grassMat);
            } else if (slab.type === 'plaza') {
                const plazaTex = TextureFactory.createPlazaPavingTexture();
                if (plazaTex) {
                    plazaTex.repeat.set(Math.max(1, Math.round(w / 6)), Math.max(1, Math.round(d / 6)));
                }
                const plazaGeo = new THREE.BoxGeometry(w, h, d);
                const plazaMat = new THREE.MeshStandardMaterial({
                    map: plazaTex,
                    color: (plazaTex ? 0xffffff : (slab.color ?? 0xa8a29e)),
                    roughness: 0.68
                });
                mesh = new THREE.Mesh(plazaGeo, plazaMat);
            } else {
                const boxGeo = new THREE.BoxGeometry(w, h, d);
                const boxMat = new THREE.MeshStandardMaterial({
                    color: slab.color ?? 0x334155,
                    roughness: 0.85
                });
                mesh = new THREE.Mesh(boxGeo, boxMat);
            }

            if (mesh !== this.oceanMesh) mesh.position.set(slab.x || 0, slab.y ?? -0.5, slab.z || 0);
            if (slab.rotY !== undefined) {
                mesh.rotation.y = slab.rotY;
            }
            mesh.receiveShadow = true;
            mesh.userData = {
                editorCategory: 'terrain',
                editorId: slab.id,
                configRef: slab
            };
            this.scene.add(mesh);
            this.terrainMeshes.push(mesh);
            if (mesh !== this.oceanMesh) {
                if (typeof mesh.updateMatrix === 'function') mesh.updateMatrix();
                mesh.matrixAutoUpdate = false;
            }
        }

        this.buildSeabed();
        this.buildUnderwaterEcosystem();

        this.buildSeasideBalustrade();
        this.buildLandmarks(worldMap);
        this.buildStreetFoodRow(worldMap ? worldMap.stalls : []);
        this.buildPierAndYachts(worldMap ? worldMap.sailboats : []);
        this.buildPromenadeProps(worldMap ? worldMap.props : null);
        this.registerPOIInteractables(worldMap);
        this.buildVladivostokSopkiAndBayHorizon(worldMap);
        this.buildGodzilla(worldMap && worldMap.godzilla ? worldMap.godzilla : null);
        this.initSeagullsAndDriftParticles();
        this.initStreetLightPool(4);
    },

    buildSeabed() {
        const westX = -800;
        const eastX = -15;
        const width = eastX - westX;
        const centerX = (westX + eastX) / 2;
        const seabedDepth = 2400;
        const geometry = new THREE.PlaneGeometry(width, seabedDepth, 96, 24);
        geometry.rotateX(-Math.PI / 2);
        const positions = geometry.attributes.position;
        for (let i = 0; i < positions.count; i++) {
            positions.setY(i, getSeabedHeightAt(centerX + positions.getX(i), positions.getZ(i)));
        }
        positions.needsUpdate = true;
        geometry.computeVertexNormals();
        const material = new THREE.MeshStandardMaterial({ color: 0x8a846b, roughness: 0.95, side: THREE.DoubleSide });
        this.seabedMesh = new THREE.Mesh(geometry, material);
        this.seabedMesh.name = 'seabedMesh';
        this.seabedMesh.position.x = centerX;
        this.seabedMesh.receiveShadow = true;
        this.seabedMesh.castShadow = false;
        if (typeof this.seabedMesh.updateMatrix === 'function') this.seabedMesh.updateMatrix();
        this.seabedMesh.matrixAutoUpdate = false;
        this.scene.add(this.seabedMesh);
        this.terrainMeshes.push(this.seabedMesh);
    },

    buildUnderwaterEcosystem() {
        const unit = (i, salt) => {
            const n = Math.sin((i + 1) * 127.1 + salt * 311.7) * 43758.5453;
            return n - Math.floor(n);
        };
        const positionFor = (i, salt, minX = DEEP_SEA_X, maxX = -25) => {
            const x = minX + unit(i, salt) * (maxX - minX);
            const nearBeach = i % 4 !== 0 || x > PIER_END_X;
            const z = nearBeach ? -40 + unit(i, salt + 1) * 120 : -110 + unit(i, salt + 1) * 265;
            return { x, z };
        };
        const add = (url, builder, x, y, z) => {
            const group = ModelLoader.instantiate(url, builder);
            group.position.set(x, y, z);
            if (typeof group.traverse === 'function') {
                group.traverse(c => {
                    if (c.isMesh) {
                        c.castShadow = false;
                    }
                });
            }
            this.scene.add(group);
            return group;
        };
        for (const [species, count, salt, minOffset, maxOffset] of [
            ['kambala', 14, 1, 0.18, 0.45],
            ['terpug', 18, 2, 0.8, 2.6],
            ['okun', 18, 3, 0.7, 3.0]
        ]) {
            for (let i = 0; i < count; i++) {
                const { x, z } = positionFor(i, salt);
                const offset = minOffset + unit(i, salt + 2) * (maxOffset - minOffset);
                const y = Math.min(SEA_SURFACE_Y - 0.45, getSeabedHeightAt(x, z) + offset);
                const group = add(`models/fish_${species}.glb`, () => ModelBuilders[`fish_${species}`](), x, y, z);
                this.fishes.push({ group, species, x, z, offset, phase: unit(i, salt + 3) * Math.PI * 2, speed: 0.45 + unit(i, salt + 4) * 0.45, tailFin: group.getObjectByName('tailFin') });
            }
        }
        for (let i = 0; i < 16; i++) {
            const { x, z } = positionFor(i, 4, -68, -30);
            const seabedY = getSeabedHeightAt(x, z);
            const y = Math.min(SEA_SURFACE_Y - 0.6, seabedY + Math.max(1.0, getWaterDepthAt(x, z) * 0.5));
            const group = add('models/jellyfish.glb', () => ModelBuilders.jellyfish(), x, y, z);
            group.traverse(obj => {
                if (obj.isMesh && obj.material) {
                    obj.material = obj.material.clone();
                    obj.material.transparent = true;
                    obj.material.opacity = 0.82;
                }
            });
            this.jellyfish.push({ group, x, z, y, phase: unit(i, 5) * Math.PI * 2, bell: group.getObjectByName('bell'), tentacles: group.getObjectByName('tentacles') });
        }
        for (const [species, salt] of [['amur', 6], ['patiria', 7]]) {
            for (let i = 0; i < 18; i++) {
                const { x, z } = positionFor(i, salt);
                const group = add(`models/starfish_${species}.glb`, () => ModelBuilders[`starfish_${species}`](), x, getSeabedHeightAt(x, z) + 0.02, z);
                group.rotation.z = Math.atan((getSeabedHeightAt(x + 0.1, z) - getSeabedHeightAt(x - 0.1, z)) / 0.2);
                group.rotation.y = unit(i, salt + 2) * Math.PI * 2;
                if (typeof group.updateMatrix === 'function') group.updateMatrix();
                group.matrixAutoUpdate = false;
                this.starfish.push({ group, species });
            }
        }
        for (let i = 0; i < 24; i++) {
            const { x, z } = positionFor(i, 8, -70, -31);
            const group = add('models/laminaria.glb', () => ModelBuilders.laminaria(), x, getSeabedHeightAt(x, z), z);
            const blades = [];
            group.traverse(node => { if (node.name?.startsWith('blade_')) blades.push(node); });
            this.laminaria.push({ group, phase: unit(i, 9) * Math.PI * 2, blades });
        }
    },

    buildSeasideBalustrade() {
        const pillarMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.5 });
        for (let z = -140; z <= 140; z += 10) {
            if (Math.abs(z) < 12 || (z > 40 && z < 56)) continue;

            const post = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.3, 0.7), pillarMat);
            post.position.set(-14.6, 0.65, z);
            post.castShadow = true;
            if (typeof post.updateMatrix === 'function') post.updateMatrix();
            post.matrixAutoUpdate = false;
            this.scene.add(post);

            const cap = new THREE.Mesh(new THREE.SphereGeometry(0.38, 10, 10), pillarMat);
            cap.position.set(-14.6, 1.4, z);
            cap.castShadow = false;
            if (typeof cap.updateMatrix === 'function') cap.updateMatrix();
            cap.matrixAutoUpdate = false;
            this.scene.add(cap);

            if (z + 10 <= 140 && !(Math.abs(z + 5) < 12) && !(z + 5 > 40 && z + 5 < 56)) {
                const rail = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.2, 10), pillarMat);
                rail.position.set(-14.6, 1.05, z + 5);
                rail.castShadow = false;
                if (typeof rail.updateMatrix === 'function') rail.updateMatrix();
                rail.matrixAutoUpdate = false;
                this.scene.add(rail);
            }
        }
    },

    attachFountainParticles(group) {
        const dropCount = 120;
        const dropGeo = new THREE.BufferGeometry();
        const positions = new Float32Array(dropCount * 3);
        const velocities = [];

        for (let i = 0; i < dropCount; i++) {
            const angle = Math.random() * Math.PI * 2;
            const radius = Math.random() * 1.8;
            positions[i * 3] = Math.cos(angle) * radius;
            positions[i * 3 + 1] = 1.5 + Math.random() * 5.5;
            positions[i * 3 + 2] = Math.sin(angle) * radius;
            velocities.push({
                vx: Math.cos(angle) * (0.04 + Math.random() * 0.06),
                vy: 0.12 + Math.random() * 0.12,
                vz: Math.sin(angle) * (0.04 + Math.random() * 0.06)
            });
        }
        dropGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        const dropMat = new THREE.PointsMaterial({ color: 0xe0f2fe, size: 0.38, transparent: true, opacity: 0.85 });
        this.fountainParticles = new THREE.Points(dropGeo, dropMat);
        this.fountainParticles.name = 'fountainParticles';
        this.fountainParticles.userData.velocities = velocities;
        group.add(this.fountainParticles);
    },

    attachBoundingBoxCordon(group, localBox, scale = 1) {
        if (!group || typeof THREE === 'undefined') return null;

        const existing = group.getObjectByName('bounding_box_cordon');
        if (existing) {
            group.remove(existing);
        }

        if (!localBox) return null;
        const minX = localBox.minX;
        const maxX = localBox.maxX;
        const minZ = localBox.minZ;
        const maxZ = localBox.maxZ;
        if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minZ) || !Number.isFinite(maxZ)) return null;

        const width = maxX - minX;
        const depth = maxZ - minZ;
        if (width <= 0 || depth <= 0) return null;

        const s = (Number.isFinite(scale) && scale > 0) ? scale : 1;

        // Human-scale world dimensions converted to group local coordinates
        const localPoleH = 1.15 / s;
        const localPoleR = 0.035 / s;
        const localBaseR = 0.16 / s;
        const localBaseH = 0.045 / s;
        const localCapR = 0.045 / s;

        const localRibbonH = 0.15 / s;
        const localTopY = 0.90 / s;
        const localBottomY = 0.48 / s;

        const cordon = new THREE.Group();
        cordon.name = 'bounding_box_cordon';
        cordon.userData = { isCordon: true, noCollide: true };

        // Shared geometries and materials for stanchion poles
        const baseGeo = new THREE.CylinderGeometry(localBaseR * 0.85, localBaseR, localBaseH, 12);
        const postGeo = new THREE.CylinderGeometry(localPoleR, localPoleR, localPoleH, 8);
        const capGeo = new THREE.SphereGeometry(localCapR, 8, 8);

        const darkMat = new THREE.MeshStandardMaterial({
            color: 0x18181b,
            roughness: 0.85,
            metalness: 0.2
        });

        const poleTex = (TextureFactory.createHazardPoleTexture && TextureFactory.createHazardPoleTexture()) || null;
        const poleMat = poleTex
            ? new THREE.MeshStandardMaterial({ map: poleTex, roughness: 0.4, metalness: 0.1 })
            : new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.4, metalness: 0.1 });

        const ribbonTex = (TextureFactory.createPoliceRibbonTexture && TextureFactory.createPoliceRibbonTexture()) || null;
        const ribbonMat = ribbonTex
            ? new THREE.MeshStandardMaterial({ map: ribbonTex, roughness: 0.35, metalness: 0.05, side: THREE.DoubleSide })
            : new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.35, side: THREE.DoubleSide });

        function createPole(px, pz) {
            const poleGroup = new THREE.Group();
            poleGroup.position.set(px, 0, pz);
            poleGroup.userData = { isCordon: true, noCollide: true };

            const baseMesh = new THREE.Mesh(baseGeo, darkMat);
            baseMesh.position.y = localBaseH / 2;
            baseMesh.userData = { isCordon: true, noCollide: true };
            poleGroup.add(baseMesh);

            const postMesh = new THREE.Mesh(postGeo, poleMat);
            postMesh.position.y = localBaseH + localPoleH / 2;
            postMesh.userData = { isCordon: true, noCollide: true };
            poleGroup.add(postMesh);

            const capMesh = new THREE.Mesh(capGeo, darkMat);
            capMesh.position.y = localBaseH + localPoleH + localCapR * 0.65;
            capMesh.userData = { isCordon: true, noCollide: true };
            poleGroup.add(capMesh);

            return poleGroup;
        }

        // 4 sides around the bounding box perimeter
        const sides = [
            // North: along X at Z = minZ
            { x0: minX, z0: minZ, x1: maxX, z1: minZ, len: width, cx: (minX + maxX) / 2, cz: minZ, rotY: 0 },
            // East: along Z at X = maxX
            { x0: maxX, z0: minZ, x1: maxX, z1: maxZ, len: depth, cx: maxX, cz: (minZ + maxZ) / 2, rotY: Math.PI / 2 },
            // South: along X at Z = maxZ
            { x0: maxX, z0: maxZ, x1: minX, z1: maxZ, len: width, cx: (minX + maxX) / 2, cz: maxZ, rotY: 0 },
            // West: along Z at X = minX
            { x0: minX, z0: maxZ, x1: minX, z1: minZ, len: depth, cx: minX, cz: (minZ + maxZ) / 2, rotY: Math.PI / 2 }
        ];

        // 1. Place evenly-spaced stanchion poles along each side
        for (const side of sides) {
            const worldSideLen = side.len * s;
            const numSegs = Math.max(1, Math.round(worldSideLen / 3.8));
            for (let i = 0; i < numSegs; i++) {
                const t = i / numSegs;
                const px = side.x0 + (side.x1 - side.x0) * t;
                const pz = side.z0 + (side.z1 - side.z0) * t;
                cordon.add(createPole(px, pz));
            }
        }

        // 2. Build dual-tier yellow/black banded hazard ribbons on each of the 4 sides
        for (const side of sides) {
            const worldSideLen = side.len * s;
            const uRepeats = Math.max(1, Math.round((worldSideLen / 2.0) * 10) / 10);

            function buildRibbonQuad(yCenter) {
                const geo = new THREE.PlaneGeometry(side.len, localRibbonH);
                const uvAttr = geo.getAttribute('uv');
                if (uvAttr) {
                    for (let i = 0; i < uvAttr.count; i++) {
                        uvAttr.setX(i, uvAttr.getX(i) * uRepeats);
                    }
                    uvAttr.needsUpdate = true;
                }
                const mesh = new THREE.Mesh(geo, ribbonMat);
                mesh.position.set(side.cx, yCenter, side.cz);
                mesh.rotation.y = side.rotY;
                mesh.userData = { isCordon: true, noCollide: true };
                return mesh;
            }

            cordon.add(buildRibbonQuad(localTopY));
            cordon.add(buildRibbonQuad(localBottomY));
        }

        cordon.matrixAutoUpdate = false;
        if (typeof cordon.traverse === 'function') {
            cordon.traverse(child => {
                if (child.isMesh) {
                    child.castShadow = false;
                    child.receiveShadow = false;
                }
                if (typeof child.updateMatrix === 'function') child.updateMatrix();
                child.matrixAutoUpdate = false;
            });
        }

        group.add(cordon);
        return cordon;
    },

    attachBoundingBoxFence(group, localBox, scale = 1) {
        if (!group || typeof THREE === 'undefined') return null;

        const existing = group.getObjectByName('bounding_box_fence');
        if (existing) {
            group.remove(existing);
        }

        if (!localBox) return null;
        const minX = localBox.minX;
        const maxX = localBox.maxX;
        const minZ = localBox.minZ;
        const maxZ = localBox.maxZ;
        if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minZ) || !Number.isFinite(maxZ)) return null;

        const width = maxX - minX;
        const depth = maxZ - minZ;
        if (width <= 0 || depth <= 0) return null;

        const s = (Number.isFinite(scale) && scale > 0) ? scale : 1;

        // Human-scale world dimensions converted to group local coordinates
        const localPostH = 1.35 / s;
        const localPostR = 0.08 / s;
        const localCapR = 0.10 / s;

        const localRailH = 0.06 / s;
        const localRailW = 0.05 / s;
        const localTopRailY = 1.15 / s;
        const localBottomRailY = 0.20 / s;

        const localPicketH = 1.05 / s;
        const localPicketR = 0.02 / s;
        const localSpearH = 0.12 / s;
        const localSpearR = 0.035 / s;

        const fence = new THREE.Group();
        fence.name = 'bounding_box_fence';
        fence.userData = { isFence: true, noCollide: true };

        // Shared materials & geometries for wrought iron park fence
        const ironMat = new THREE.MeshStandardMaterial({
            color: 0x18181b,
            roughness: 0.45,
            metalness: 0.85
        });

        const postGeo = new THREE.CylinderGeometry(localPostR * 0.9, localPostR, localPostH, 8);
        const capGeo = new THREE.SphereGeometry(localCapR, 8, 8);
        const picketGeo = new THREE.CylinderGeometry(localPicketR, localPicketR, localPicketH, 6);
        const spearGeo = new THREE.CylinderGeometry(0, localSpearR, localSpearH, 6);

        function createPost(px, pz) {
            const postGroup = new THREE.Group();
            postGroup.position.set(px, 0, pz);
            postGroup.userData = { isFence: true, noCollide: true };

            const shaft = new THREE.Mesh(postGeo, ironMat);
            shaft.position.y = localPostH / 2;
            shaft.userData = { isFence: true, noCollide: true };
            postGroup.add(shaft);

            const cap = new THREE.Mesh(capGeo, ironMat);
            cap.position.y = localPostH + localCapR * 0.65;
            cap.userData = { isFence: true, noCollide: true };
            postGroup.add(cap);

            return postGroup;
        }

        function createPicket(px, pz) {
            const picketGroup = new THREE.Group();
            picketGroup.position.set(px, 0, pz);
            picketGroup.userData = { isFence: true, noCollide: true };

            const shaft = new THREE.Mesh(picketGeo, ironMat);
            shaft.position.y = localBottomRailY + localPicketH / 2;
            shaft.userData = { isFence: true, noCollide: true };
            picketGroup.add(shaft);

            const spear = new THREE.Mesh(spearGeo, ironMat);
            spear.position.y = localBottomRailY + localPicketH + localSpearH / 2;
            spear.userData = { isFence: true, noCollide: true };
            picketGroup.add(spear);

            return picketGroup;
        }

        // 4 sides around the bounding box perimeter
        const sides = [
            // North: along X at Z = minZ
            { x0: minX, z0: minZ, x1: maxX, z1: minZ, len: width, cx: (minX + maxX) / 2, cz: minZ, isX: true },
            // East: along Z at X = maxX
            { x0: maxX, z0: minZ, x1: maxX, z1: maxZ, len: depth, cx: maxX, cz: (minZ + maxZ) / 2, isX: false },
            // South: along X at Z = maxZ
            { x0: maxX, z0: maxZ, x1: minX, z1: maxZ, len: width, cx: (minX + maxX) / 2, cz: maxZ, isX: true },
            // West: along Z at X = minX
            { x0: minX, z0: maxZ, x1: minX, z1: minZ, len: depth, cx: minX, cz: (minZ + maxZ) / 2, isX: false }
        ];

        for (const side of sides) {
            const worldSideLen = side.len * s;

            // 1. Posts every ~2.5m
            const numPosts = Math.max(1, Math.round(worldSideLen / 2.5));
            for (let i = 0; i < numPosts; i++) {
                const t = i / numPosts;
                const px = side.x0 + (side.x1 - side.x0) * t;
                const pz = side.z0 + (side.z1 - side.z0) * t;
                fence.add(createPost(px, pz));
            }

            // 2. Dual horizontal rails (top and bottom)
            const railGeo = side.isX
                ? new THREE.BoxGeometry(side.len, localRailH, localRailW)
                : new THREE.BoxGeometry(localRailW, localRailH, side.len);

            const topRail = new THREE.Mesh(railGeo, ironMat);
            topRail.position.set(side.cx, localTopRailY, side.cz);
            topRail.userData = { isFence: true, noCollide: true };
            fence.add(topRail);

            const bottomRail = new THREE.Mesh(railGeo, ironMat);
            bottomRail.position.set(side.cx, localBottomRailY, side.cz);
            bottomRail.userData = { isFence: true, noCollide: true };
            fence.add(bottomRail);

            // 3. Vertical iron pickets with pointed spearheads every ~0.35m
            const numPickets = Math.max(1, Math.round(worldSideLen / 0.35));
            for (let i = 1; i < numPickets; i++) {
                const t = i / numPickets;
                const px = side.x0 + (side.x1 - side.x0) * t;
                const pz = side.z0 + (side.z1 - side.z0) * t;
                const nearPost = (i % Math.round(numPickets / numPosts)) === 0;
                if (!nearPost) {
                    fence.add(createPicket(px, pz));
                }
            }
        }

        fence.matrixAutoUpdate = false;
        if (typeof fence.traverse === 'function') {
            fence.traverse(child => {
                if (child.isMesh) {
                    child.castShadow = false;
                    child.receiveShadow = false;
                }
                if (typeof child.updateMatrix === 'function') child.updateMatrix();
                child.matrixAutoUpdate = false;
            });
        }

        group.add(fence);
        return fence;
    },

    attachStadiumFloodlights(group) {
        if (!group || typeof THREE === 'undefined') return null;

        const towers = [
            { key: 'nw', x: 14.5, y: 18.06, z: -23.5 },
            { key: 'ne', x: 14.5, y: 18.06, z: 23.5 },
            { key: 'sw', x: -14.5, y: 18.06, z: -23.5 },
            { key: 'se', x: -14.5, y: 18.06, z: 23.5 }
        ];

        towers.forEach(t => {
            const bankNode = group.getObjectByName(`floodlight_bank_${t.key}`);
            const posX = bankNode ? bankNode.position.x : t.x;
            const posY = bankNode ? bankNode.position.y : t.y;
            const posZ = bankNode ? bankNode.position.z : t.z;

            // SpotLight aimed downwards onto the stadium pitch
            if (!group.getObjectByName(`stadium_floodlight_${t.key}`)) {
                const spot = new THREE.SpotLight(0xfffaed, 2.5, 85, Math.PI / 4, 0.5, 1.2);
                spot.name = `stadium_floodlight_${t.key}`;
                spot.position.set(posX, posY, posZ);
                spot.castShadow = false;

                const target = new THREE.Object3D();
                target.name = `stadium_floodlight_target_${t.key}`;
                target.position.set(0, 0.5, posZ * 0.35);
                spot.target = target;

                group.add(spot);
                group.add(target);
            }

            // Omnidirectional radiant glow at mast top
            if (!group.getObjectByName(`stadium_pointlight_${t.key}`)) {
                const pt = new THREE.PointLight(0xfffaed, 1.8, 40, 1.4);
                pt.name = `stadium_pointlight_${t.key}`;
                pt.position.set(posX, posY, posZ);
                pt.castShadow = false;
                group.add(pt);
            }

            if (bankNode && bankNode.material) {
                if (!bankNode.userData._hasClonedMat) {
                    bankNode.material = bankNode.material.clone();
                    bankNode.userData._hasClonedMat = true;
                }
                if (bankNode.material.emissive !== undefined) {
                    bankNode.material.emissive = new THREE.Color(0xfffbeb);
                }
            }
        });

        // Add illuminated field pool decal across the pitch and running track
        if (!group.getObjectByName('stadium_pitch_pool') && TextureFactory && TextureFactory.createLightPoolTexture) {
            const poolTex = TextureFactory.createLightPoolTexture('rgba(255, 252, 235, 0.45)', 'rgba(254, 240, 138, 0)');
            if (poolTex) {
                const poolGeo = new THREE.PlaneGeometry(32, 54);
                poolGeo.rotateX(-Math.PI / 2);
                const poolMat = new THREE.MeshBasicMaterial({
                    map: poolTex,
                    transparent: true,
                    depthWrite: false,
                    blending: THREE.AdditiveBlending
                });
                const poolMesh = new THREE.Mesh(poolGeo, poolMat);
                poolMesh.name = 'stadium_pitch_pool';
                poolMesh.position.set(0, 0.52, 0);
                poolMesh.userData = { noCollide: true };
                group.add(poolMesh);
            }
        }

        const lightsOn = (this.currentTimePhase === 'sunset' || this.currentTimePhase === 'dusk' || this.currentTimePhase === 'night');
        this.setStadiumFloodlights(lightsOn);
        return group;
    },

    resolveLandmarkFallbackBuilder(lm) {
        const id = lm.id || '';
        const model = lm.model || '';
        if (ModelBuilders[id]) return () => ModelBuilders[id]();
        if (id.startsWith('bridge_pylon') || model.includes('bridge_pylon')) return () => ModelBuilders.bridge_pylon();
        const baseName = model.replace(/^.*\/|\.glb$/g, '');
        if (ModelBuilders[baseName]) return () => ModelBuilders[baseName]();
        return () => new THREE.Group();
    },

    buildLandmarks(worldMap) {
        const landmarks = (worldMap && Array.isArray(worldMap.landmarks)) ? worldMap.landmarks : DEFAULT_LANDMARKS;
        for (const lm of landmarks) {
            if (!lm) continue;
            const fallbackFn = this.resolveLandmarkFallbackBuilder(lm);
            const group = ModelLoader.instantiate(lm.model, fallbackFn) || fallbackFn();
            const localBox = (group.userData && group.userData.boundingBox) || computeModelBoundingBox(group);
            group.position.set(lm.x || 0, lm.y || 0, lm.z || 0);
            group.rotation.y = lm.rotY || 0;
            if (lm.scale !== undefined && lm.scale !== 1) {
                group.scale.setScalar(lm.scale);
            }
            const computedCollider = PhysicsEngine.addModelCollider(lm, 'landmarks', localBox);
            group.userData = {
                ...group.userData,
                boundingBox: localBox,
                computedCollider,
                editorCategory: 'landmarks',
                editorId: lm.id,
                configRef: lm
            };

            if (lm.hasFountainParticles || lm.id === 'fountain') {
                this.attachFountainParticles(group);
            }
            if (lm.isFerrisWheel || lm.id === 'ferris_wheel') {
                const wheelNode = group.getObjectByName ? group.getObjectByName('ferrisWheelGroup') : null;
                if (wheelNode) this.ferrisWheelGroup = wheelNode;
            }
            if (lm.id === 'fountain' || lm.id === 'ferris_wheel' || lm.isFerrisWheel || lm.hasFountainParticles || lm.hasPoliceTape || lm.hasBoundingBoxCordon) {
                this.attachBoundingBoxCordon(group, localBox, lm.scale || 1);
            }
            if (lm.id === 'oceanarium' || lm.hasFence || lm.hasBoundingBoxFence) {
                this.attachBoundingBoxFence(group, localBox, lm.scale || 1);
            }
            if (lm.id === 'dynamo_stadium') {
                this.attachStadiumFloodlights(group);
            }
            if (lm.label && lm.label.text) {
                this.registerWorldLabel(lm.label.text, lm.label.x, lm.label.y, lm.label.z);
            }

            if (!lm.isFerrisWheel && lm.id !== 'ferris_wheel' && !lm.hasFountainParticles && lm.id !== 'fountain') {
                if (typeof group.updateMatrix === 'function') group.updateMatrix();
                group.matrixAutoUpdate = false;
            }
            this.scene.add(group);
            this.landmarkGroups.push(group);
        }
    },

    buildCentralFountain(x, z) {
        const group = ModelLoader.instantiate('models/fountain.glb', () => ModelBuilders.fountain());
        group.position.set(x, 0, z);
        this.attachFountainParticles(group);
        this.scene.add(group);
        return group;
    },

    buildBronzeTigerStatue(x, z) {
        const group = ModelLoader.instantiate('models/tiger_statue.glb', () => ModelBuilders.tiger_statue());
        group.position.set(x, 0, z);
        if (typeof group.updateMatrix === 'function') group.updateMatrix();
        group.matrixAutoUpdate = false;
        this.scene.add(group);
        return group;
    },

    buildStreetFoodRow(stalls = []) {
        stalls.forEach(s => {
            const modelUrl = s.model || `models/stall_${s.id}.glb`;
            const group = ModelLoader.instantiate(modelUrl, () => ModelBuilders.stall(s));
            const localBox = (group.userData && group.userData.boundingBox) || computeModelBoundingBox(group);
            group.position.set(s.x || 0, s.y || 0, s.z || 0);
            group.rotation.y = s.rotY || 0;
            if (s.scale !== undefined && s.scale !== 1) {
                group.scale.setScalar(s.scale);
            }
            const computedCollider = PhysicsEngine.addModelCollider(s, 'stalls', localBox);
            group.userData = {
                ...group.userData,
                boundingBox: localBox,
                computedCollider,
                editorCategory: 'stalls',
                editorId: s.id,
                configRef: s
            };
            if (typeof group.updateMatrix === 'function') group.updateMatrix();
            group.matrixAutoUpdate = false;
            this.scene.add(group);
            this.stallGroups.push(group);

            this.interactables.push({
                id: s.id,
                name: s.title,
                prompt: s.prompt,
                x: s.x - 3.6,
                z: s.z,
                radius: 4.5,
                onInteract: () => {
                    GAME_STATE.health = 100;
                    GAME_STATE.stamina = 100;
                    completePOI(s.id === 'pyanse' ? 'pyanse' : s.id, `🥟 ${s.title}: Здоровье и бодрость @${GAME_STATE.username || 'Игрок'} полностью восстановлены!`, s.reward);
                    triggerPlayerSpeech(s.speech);
                }
            });
        });
        this.registerWorldLabel('🥟 Стритфуд «Пян-се» (★ 4.6)', 9.5, 6.2, 28);
    },

    buildPierAndYachts(boatPositions = []) {
        boatPositions.forEach((entry, idx) => {
            const isArray = Array.isArray(entry);
            const bx = isArray ? entry[0] : (entry.x || 0);
            const by = isArray ? -1.1 : (entry.y !== undefined ? entry.y : -1.1);
            const bz = isArray ? entry[1] : (entry.z || 0);
            const rotY = (!isArray && entry.rotY !== undefined) ? entry.rotY : 0;
            const scale = (!isArray && entry.scale !== undefined) ? entry.scale : 1;
            const sailColor = idx % 2 === 0 ? 0xffffff : 0x38bdf8;
            const defaultModel = idx % 2 === 0 ? 'models/sailboat_white.glb' : 'models/sailboat_blue.glb';
            const modelUrl = (!isArray && entry.model) ? entry.model : defaultModel;

            const boat = ModelLoader.instantiate(modelUrl, () => ModelBuilders.sailboat(sailColor));
            const localBox = (boat.userData && boat.userData.boundingBox) || computeModelBoundingBox(boat);
            boat.position.set(bx, by, bz);
            boat.rotation.y = rotY;
            if (scale !== 1) boat.scale.setScalar(scale);
            boat.userData = {
                ...boat.userData,
                boundingBox: localBox,
                editorCategory: 'sailboats',
                editorId: `sailboat_${idx}`,
                editorIndex: idx,
                configRef: entry
            };
            if (typeof boat.updateMatrix === 'function') boat.updateMatrix();
            boat.matrixAutoUpdate = false;
            this.scene.add(boat);
        });
    },

    buildFerrisWheel(x, z) {
        const supportGroup = ModelLoader.instantiate('models/ferris_wheel.glb', () => ModelBuilders.ferris_wheel());
        supportGroup.position.set(x, 0, z);
        const wheelNode = supportGroup.getObjectByName ? supportGroup.getObjectByName('ferrisWheelGroup') : null;
        if (wheelNode) this.ferrisWheelGroup = wheelNode;
        this.scene.add(supportGroup);
        return supportGroup;
    },

    buildDynamoStadium(x, z) {
        const group = ModelLoader.instantiate('models/dynamo_stadium.glb', () => ModelBuilders.dynamo_stadium());
        group.position.set(x, 0, z);
        if (typeof group.updateMatrix === 'function') group.updateMatrix();
        group.matrixAutoUpdate = false;
        this.scene.add(group);
        this.registerWorldLabel('🏟️ Стадион «Динамо» (Фокина, 1 • ★ 4.1)', x - 8, 14.5, z);
        return group;
    },

    buildOceanCinema(x, z) {
        const group = ModelLoader.instantiate('models/ocean_cinema.glb', () => ModelBuilders.ocean_cinema());
        group.position.set(x, 0, z);
        if (typeof group.updateMatrix === 'function') group.updateMatrix();
        group.matrixAutoUpdate = false;
        this.scene.add(group);
        this.registerWorldLabel('🎬 К/Т «Океан IMAX» (Набережная, 3 • ★ 4.7)', x - 10, 18.5, z);
        return group;
    },

    buildPromenadeProps(propsList = null) {
        const props = Array.isArray(propsList) ? propsList : generateDefaultPromenadeProps();
        const sharedGroundPools = {};
        const groundPool = (kind, size, inner, outer) => {
            if (sharedGroundPools[kind]) return sharedGroundPools[kind];
            const tex = TextureFactory.createLightPoolTexture(inner, outer);
            if (!tex) return null;
            const geo = new THREE.PlaneGeometry(size, size);
            geo.rotateX(-Math.PI / 2);
            const mat = new THREE.MeshBasicMaterial({
                map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
            });
            return (sharedGroundPools[kind] = { tex, geo, mat });
        };
        for (const p of props) {
            if (!p) continue;
            const isBench = p.type === 'bench' || (p.model && p.model.includes('bench'));
            const isRoadLamp = p.type === 'road_lamp' || (p.model && p.model.includes('road_lamp'));
            const isStreetLamp = !isBench && !isRoadLamp;

            const defaultModel = isBench
                ? 'models/bench.glb'
                : (isRoadLamp ? 'models/road_lamp.glb' : 'models/street_lamp.glb');
            const fallbackFn = isBench
                ? () => ModelBuilders.bench()
                : (isRoadLamp ? () => ModelBuilders.road_lamp() : () => ModelBuilders.street_lamp());

            const obj = ModelLoader.instantiate(p.model || defaultModel, fallbackFn);
            const localBox = (obj.userData && obj.userData.boundingBox) || computeModelBoundingBox(obj);
            obj.position.set(p.x || 0, p.y !== undefined ? p.y : (isBench ? 0.325 : 0), p.z || 0);
            obj.rotation.y = p.rotY || 0;
            if (p.scale !== undefined && p.scale !== 1) {
                obj.scale.setScalar(p.scale);
            }

            // Real illumination for lamps
            if (isStreetLamp) {
                // Warm golden light for promenade lamp
                if (!obj.getObjectByName('lamp_point_light')) {
                    const light = new THREE.PointLight(0xfef08a, 1.4, 22, 1.8);
                    light.position.set(0, 5.2, 0);
                    light.name = 'lamp_point_light';
                    light.castShadow = false;
                    obj.add(light);
                }
                // Emissive warm glow on globe if supported by material type
                obj.traverse((child) => {
                    if (child.isMesh && child.material && (child.name === 'globe' || (child.material.color && child.material.color.getHex() === 0xfde68a))) {
                        if (child.material.emissive !== undefined && !child.material.isMeshBasicMaterial) {
                            child.material.emissive = new THREE.Color(0xfef08a);
                            child.material.emissiveIntensity = 1.0;
                        }
                    }
                });
                // Soft ground light pool decal
                if (!obj.getObjectByName('lamp_ground_pool') && TextureFactory && TextureFactory.createLightPoolTexture) {
                    const pool = groundPool('street', 14, 'rgba(255, 212, 132, 0.45)', 'rgba(255, 212, 132, 0)');
                    if (pool) {
                        const poolMesh = new THREE.Mesh(pool.geo, pool.mat);
                        poolMesh.name = 'lamp_ground_pool';
                        poolMesh.position.set(0, 0.02, 0);
                        poolMesh.userData = { noCollide: true };
                        obj.add(poolMesh);
                    }
                }
            } else if (isRoadLamp) {
                // Bright high-altitude light for highway road lamp
                if (!obj.getObjectByName('road_lamp_point_light')) {
                    const light = new THREE.PointLight(0xfffbeb, 2.2, 36, 1.4);
                    light.position.set(2.4, 8.2, 0);
                    light.name = 'road_lamp_point_light';
                    light.castShadow = false;
                    obj.add(light);
                }
                // Wide roadway light pool decal
                if (!obj.getObjectByName('road_lamp_ground_pool') && TextureFactory && TextureFactory.createLightPoolTexture) {
                    const pool = groundPool('road', 20, 'rgba(255, 221, 153, 0.45)', 'rgba(255, 221, 153, 0)');
                    if (pool) {
                        const poolMesh = new THREE.Mesh(pool.geo, pool.mat);
                        poolMesh.name = 'road_lamp_ground_pool';
                        poolMesh.position.set(2.4, 0.02, 0);
                        poolMesh.userData = { noCollide: true };
                        obj.add(poolMesh);
                    }
                }
            }

            const computedCollider = p.hasCollider !== false
                ? PhysicsEngine.addModelCollider(p, 'props', localBox)
                : null;
            obj.userData = {
                ...obj.userData,
                boundingBox: localBox,
                computedCollider,
                editorCategory: 'props',
                editorId: p.id,
                configRef: p
            };
            if (typeof obj.updateMatrix === 'function') obj.updateMatrix();
            obj.matrixAutoUpdate = false;
            this.scene.add(obj);
            this.propGroups.push(obj);
        }

        const lightsOn = (this.currentTimePhase === 'sunset' || this.currentTimePhase === 'dusk' || this.currentTimePhase === 'night');
        this.setStreetLights(lightsOn);
    },

    buildOceanarium(x, z) {
        const group = ModelLoader.instantiate('models/oceanarium.glb', () => ModelBuilders.oceanarium());
        const localBox = (group.userData && group.userData.boundingBox) || computeModelBoundingBox(group);
        this.attachBoundingBoxFence(group, localBox, 1);
        group.position.set(x, 0, z);
        if (typeof group.updateMatrix === 'function') group.updateMatrix();
        group.matrixAutoUpdate = false;
        this.scene.add(group);
        return group;
    },

    buildGoogleMapsAuthenticPOIs() {
        const ids = ['arbat_paving', 'supra_restaurant', 'fortress_museum', 'olympiets_complex', 'azimut_hotel', 'yacht_club_pier', 'yacht_club_boathouse'];
        const landmarks = DEFAULT_LANDMARKS.filter(l => ids.includes(l.id));
        this.buildLandmarks({ landmarks });
    },

    buildVladivostokSopkiAndBayHorizon(worldMap) {
        const createGreenSopka = (h, categoryKey, idx) => {
            const x = h.x || 0;
            const y = h.y !== undefined ? h.y : -0.5;
            const z = h.z || 0;
            const radius = h.r || 32;
            const rx = h.rx !== undefined ? h.rx : radius;
            const rz = h.rz !== undefined ? h.rz : radius;
            const height = h.h || 48;
            const label = h.label || '';

            const hillGroup = ModelLoader.instantiate('models/sopka.glb', () => ModelBuilders.sopka(32, 48));
            const localBox = (hillGroup.userData && hillGroup.userData.boundingBox) || computeModelBoundingBox(hillGroup);
            hillGroup.position.set(x, y, z);
            if (h.rotY !== undefined) {
                hillGroup.rotation.y = h.rotY;
            }
            hillGroup.scale.set(rx / 32, height / 48, rz / 32);
            const computedCollider = PhysicsEngine.addModelCollider(h, 'hills', localBox);
            hillGroup.userData = {
                ...hillGroup.userData,
                boundingBox: localBox,
                computedCollider,
                editorCategory: `hills.${categoryKey}`,
                editorSubGroup: categoryKey,
                editorIndex: idx,
                editorId: `${categoryKey}_${idx}`,
                configRef: h
            };
            if (typeof hillGroup.updateMatrix === 'function') hillGroup.updateMatrix();
            hillGroup.matrixAutoUpdate = false;
            if (typeof hillGroup.traverse === 'function') {
                hillGroup.traverse(c => {
                    if (c.isMesh) c.castShadow = false;
                    if (typeof c.updateMatrix === 'function') c.updateMatrix();
                    c.matrixAutoUpdate = false;
                });
            }
            this.scene.add(hillGroup);
            this.hillGroups.push(hillGroup);

            if (label) {
                this.registerWorldLabel(label, x, y + height + 3.5, z);
            }
        };

        const hills = (worldMap && worldMap.hills) || {};
        (hills.east || []).forEach((h, idx) => createGreenSopka(h, 'east', idx));
        (hills.north || []).forEach((h, idx) => createGreenSopka(h, 'north', idx));
        (hills.south || []).forEach((h, idx) => createGreenSopka(h, 'south', idx));

        this.westShoreMeshes = [];
        const westShoreRidgeData = hills.westShoreRidge || [];

        const westShoreMat = new THREE.MeshBasicMaterial({
            color: 0x64748b,
            transparent: true,
            opacity: 0.34,
            fog: false
        });
        const westShoreSecondLayerMat = new THREE.MeshBasicMaterial({
            color: 0x475569,
            transparent: true,
            opacity: 0.24,
            fog: false
        });
        this.westShoreMeshes.push(westShoreMat, westShoreSecondLayerMat);

        westShoreRidgeData.forEach((peak, idx) => {
            const distSopka = new THREE.Mesh(
                new THREE.ConeGeometry(peak.r, peak.h, 10),
                idx % 2 === 0 ? westShoreMat : westShoreSecondLayerMat
            );
            distSopka.scale.set(0.45, 1.0, 1.35);
            distSopka.position.set(-345 - (idx % 3) * 18, peak.h * 0.42 - 2.0, peak.z);
            this.scene.add(distSopka);
        });
        this.registerWorldLabel('🌫️ Западный берег Амурского залива (Песчаный • 20 км)', -290, 26, -35);

        const tankerSpecs = (worldMap && worldMap.tankers) || [];
        tankerSpecs.forEach((spec, idx) => {
            const ship = ModelLoader.instantiate(spec.model || 'models/tanker.glb', () => ModelBuilders.tanker(spec.hullColor));
            const hullNode = ship.getObjectByName ? ship.getObjectByName('hull') : null;
            if (hullNode && hullNode.material && spec.hullColor !== undefined) {
                hullNode.material = hullNode.material.clone();
                hullNode.material.color.setHex(spec.hullColor);
            }
            ship.position.set(spec.x || 0, spec.y !== undefined ? spec.y : -1.35, spec.z || 0);
            ship.scale.setScalar(spec.scale || 1);
            ship.rotation.y = spec.rotY !== undefined ? spec.rotY : (spec.dir > 0 ? 0 : Math.PI);
            ship.userData = {
                editorCategory: 'tankers',
                editorId: `tanker_${idx}`,
                configRef: spec
            };
            this.scene.add(ship);

            this.distantTankers.push({
                group: ship,
                speed: spec.speed,
                dir: spec.dir,
                baseX: spec.x
            });
        });
    },

    buildGodzilla(spec = null) {
        const config = spec && typeof spec === 'object' ? spec : {};
        const x = Number.isFinite(Number(config.x)) ? Number(config.x) : -62;
        const z = Number.isFinite(Number(config.z)) ? Number(config.z) : -55;
        const speed = Number.isFinite(Number(config.speed)) ? Number(config.speed) : 1.15;
        const dir = Number(config.dir) < 0 ? -1 : 1;
        const raw = ModelLoader.instantiate('models/godzilla.glb', () => ModelBuilders.godzilla()) || ModelBuilders.godzilla();
        raw.traverse ? raw.traverse(node => {
            if (!node.isMesh || !node.material) return;
            const materials = Array.isArray(node.material) ? node.material : [node.material];
            for (const mat of materials) {
                if (mat && mat.map && mat.emissive) {
                    mat.emissiveMap = mat.map;
                    mat.emissive.setHex(0xffffff);
                    mat.emissiveIntensity = 0.55;
                    mat.needsUpdate = true;
                }
                node.castShadow = false;
            }
        }) : null;
        const box = (raw.userData && raw.userData.boundingBox) || computeModelBoundingBox(raw);
        const minX = box ? box.minX : -0.036;
        const maxX = box ? box.maxX : 0.026;
        const minY = box ? box.minY : -0.146;
        const maxY = box ? box.maxY : 0.042;
        const minZ = box ? box.minZ : -0.112;
        const maxZ = box ? box.maxZ : 0.006;
        const modelHeight = Math.max(0.001, maxY - minY);
        const targetHeight = Number.isFinite(Number(config.height)) && Number(config.height) > 0
            ? Number(config.height)
            : GODZILLA_TARGET_HEIGHT;
        const modelScale = targetHeight / modelHeight;
        const centerX = (minX + maxX) / 2;
        const centerZ = (minZ + maxZ) / 2;

        const body = new THREE.Group();
        body.name = 'godzillaModel';
        body.add(raw);
        body.scale.setScalar(modelScale);
        body.position.set(-centerX * modelScale, -minY * modelScale, -centerZ * modelScale);

        const group = new THREE.Group();
        group.name = 'godzilla';
        group.add(body);

        const seabedY = getSeabedHeightAt(x, z);
        const hiddenY = SEA_SURFACE_Y - targetHeight - 2.0;
        group.position.set(x, hiddenY, z);
        group.rotation.y = dir > 0 ? 0 : Math.PI;
        group.visible = false;
        group.userData = {
            editorCategory: 'godzilla',
            editorId: 'godzilla',
            configRef: config
        };
        this.scene.add(group);

        const label = this.registerWorldLabel('🦖 Годзилла в заливе', x, -200, z);

        this.godzilla = {
            group,
            model: raw,
            config,
            speed,
            dir,
            x,
            scale: modelScale,
            targetHeight,
            label,
            minZ: -140,
            maxZ: 90,
            surfaceBaseY: seabedY,
            hiddenY,
            sinkFromY: seabedY,
            phase: 'submerged',
            phaseTime: 0,
            phaseDuration: GODZILLA_INITIAL_SUBMERGED_DURATION,
            emergeCount: 0,
            splashTriggered: false
        };
    },

    startGodzillaSplash(x, z) {
        if (!this.scene) return null;
        const splash = { age: 0, rings: [], particles: null, velocities: null };

        for (let i = 0; i < 2; i++) {
            const ring = new THREE.Mesh(
                new THREE.RingGeometry(1.0, 1.28, 32),
                new THREE.MeshBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.72 - i * 0.18, side: THREE.DoubleSide, depthWrite: false })
            );
            ring.name = `godzillaSplashRing_${i}`;
            ring.rotation.x = -Math.PI / 2;
            ring.position.set(x, SEA_SURFACE_Y + 0.08 + i * 0.03, z);
            this.scene.add(ring);
            splash.rings.push(ring);
        }

        const count = 110;
        const positions = new Float32Array(count * 3);
        const velocities = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
            const angle = (i / count) * Math.PI * 2 + ((i * 37) % 11) * 0.05;
            const radius = 2 + ((i * 53) % 91) / 10;
            positions[i * 3] = x + Math.cos(angle) * radius;
            positions[i * 3 + 1] = SEA_SURFACE_Y + 0.2 + ((i * 17) % 7) * 0.25;
            positions[i * 3 + 2] = z + Math.sin(angle) * radius;
            const speed = 4 + ((i * 29) % 70) / 10;
            velocities[i * 3] = Math.cos(angle) * speed;
            velocities[i * 3 + 1] = 5 + ((i * 13) % 90) / 10;
            velocities[i * 3 + 2] = Math.sin(angle) * speed;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        const particles = new THREE.Points(geo, new THREE.PointsMaterial({
            color: 0xe0f2fe,
            size: 1.1,
            transparent: true,
            opacity: 0.9,
            depthWrite: false
        }));
        particles.name = 'godzillaSplashParticles';
        this.scene.add(particles);
        splash.particles = particles;
        splash.velocities = velocities;
        this.godzillaSplash = splash;
        return splash;
    },

    updateGodzillaSplash(dt) {
        const splash = this.godzillaSplash;
        if (!splash) return;
        splash.age += dt;
        const t = Math.min(1, splash.age / GODZILLA_SPLASH_LIFETIME);
        splash.rings.forEach((ring, idx) => {
            const s = 2.5 + t * (16 + idx * 5);
            ring.scale.set(s, s, s);
            if (ring.material) ring.material.opacity = Math.max(0, (0.72 - idx * 0.18) * (1 - t));
        });
        if (splash.particles) {
            const attr = splash.particles.geometry.attributes.position;
            const vel = splash.velocities;
            const drag = Math.max(0, 1 - dt * 0.7);
            for (let i = 0; i < attr.count; i++) {
                const vx = vel[i * 3] * drag;
                const vy = vel[i * 3 + 1] - 9.8 * dt;
                const vz = vel[i * 3 + 2] * drag;
                vel[i * 3] = vx;
                vel[i * 3 + 1] = vy;
                vel[i * 3 + 2] = vz;
                attr.setXYZ(
                    i,
                    attr.getX(i) + vx * dt,
                    Math.max(SEA_SURFACE_Y, attr.getY(i) + vy * dt),
                    attr.getZ(i) + vz * dt
                );
            }
            attr.needsUpdate = true;
            if (splash.particles.material) {
                splash.particles.material.opacity = Math.max(0, 0.9 * (1 - t));
            }
        }
        if (splash.age >= GODZILLA_SPLASH_LIFETIME) {
            splash.rings.forEach(ring => { this.scene.remove(ring); });
            if (splash.particles) this.scene.remove(splash.particles);
            this.godzillaSplash = null;
        }
    },

    updateGodzilla(time, dt, playerPos = null) {
        const entity = this.godzilla;
        if (!entity || !entity.group) return;
        const group = entity.group;
        entity.phaseTime += dt;
        const seabedY = getSeabedHeightAt(group.position.x, group.position.z);

        if (entity.phase === 'submerged') {
            group.visible = false;
            if (entity.label) entity.label.pos.set(group.position.x, -200, group.position.z);
            if (playerPos && Number.isFinite(Number(playerPos.z))) {
                group.position.z = Math.max(entity.minZ + 10, Math.min(entity.maxZ - 5, Number(playerPos.z)));
            }
            const nearPlayer = playerPos
                && Number.isFinite(Number(playerPos.x))
                && Number.isFinite(Number(playerPos.z))
                && Math.hypot(playerPos.x - group.position.x, playerPos.z - group.position.z) < 75;
            if (entity.phaseTime >= entity.phaseDuration || (nearPlayer && entity.phaseTime >= 0.8)) {
                entity.phase = 'rising';
                entity.phaseTime = 0;
                entity.emergeCount += 1;
                entity.splashTriggered = false;
                group.visible = true;
                group.position.y = entity.hiddenY;
                showToast('🦖 Залив вздымается — Годзилла выходит из воды!', 'amber');
            }
        } else if (entity.phase === 'rising') {
            const t = Math.min(1, entity.phaseTime / GODZILLA_RISE_DURATION);
            const ease = t * t * (3 - 2 * t);
            group.position.y = entity.hiddenY + (seabedY - entity.hiddenY) * ease;
            group.rotation.y = entity.dir > 0 ? 0 : Math.PI;
            group.rotation.z = Math.sin(time * 0.8) * 0.025 * (1 - t * 0.35);
            group.rotation.x = Math.sin(time * 1.1) * 0.02;
            if (!entity.splashTriggered && group.position.y + entity.targetHeight >= SEA_SURFACE_Y - 0.8) {
                entity.splashTriggered = true;
                this.startGodzillaSplash(group.position.x, group.position.z);
                const listener = playerPos || (this.camera && this.camera.position) || { x: 0, z: 0 };
                SoundManager.playGodzillaEmergence({
                    sourcePos: { x: group.position.x, z: group.position.z },
                    listenerPos: listener,
                    cameraYaw: GAME_STATE.cameraYaw || 0
                });
            }
            if (entity.label) entity.label.pos.set(group.position.x, group.position.y + entity.targetHeight + 3, group.position.z);
            if (t >= 1) {
                group.position.y = seabedY;
                entity.phase = 'surfaced';
                entity.phaseTime = 0;
            }
        } else if (entity.phase === 'surfaced') {
            group.position.z += entity.dir * entity.speed * dt;
            if (group.position.z > entity.maxZ) {
                group.position.z = entity.maxZ;
                entity.dir = -1;
            } else if (group.position.z < entity.minZ) {
                group.position.z = entity.minZ;
                entity.dir = 1;
            }
            const baseY = getSeabedHeightAt(group.position.x, group.position.z);
            group.position.y = baseY + Math.abs(Math.sin(time * 1.25)) * 0.35;
            group.rotation.y = entity.dir > 0 ? 0 : Math.PI;
            group.rotation.z = Math.sin(time * 0.7) * 0.022;
            group.rotation.x = Math.sin(time * 0.55) * 0.018;
            if (entity.label) entity.label.pos.set(group.position.x, group.position.y + entity.targetHeight + 3, group.position.z);
            if (entity.phaseTime >= GODZILLA_SURFACE_DURATION) {
                entity.phase = 'sinking';
                entity.phaseTime = 0;
                entity.sinkFromY = baseY;
            }
        } else if (entity.phase === 'sinking') {
            const t = Math.min(1, entity.phaseTime / GODZILLA_SINK_DURATION);
            const ease = t * t * (3 - 2 * t);
            const fromY = Number.isFinite(entity.sinkFromY) ? entity.sinkFromY : seabedY;
            group.position.y = fromY + (entity.hiddenY - fromY) * ease;
            group.rotation.z = Math.sin(time * 0.7) * 0.02;
            if (entity.label) entity.label.pos.set(group.position.x, group.position.y + entity.targetHeight + 3, group.position.z);
            if (t >= 1) {
                entity.phase = 'submerged';
                entity.phaseTime = 0;
                entity.phaseDuration = GODZILLA_SUBMERGED_DURATION;
                group.position.y = entity.hiddenY;
                group.visible = false;
            }
        }

        this.updateGodzillaSplash(dt);
    },

    initSeagullsAndDriftParticles() {
        for (let i = 0; i < 26; i++) {
            const bird = ModelLoader.instantiate('models/seagull.glb', () => ModelBuilders.seagull());
            bird.scale.setScalar(1.25);

            const leftWingPivot = (bird.getObjectByName && bird.getObjectByName('leftWing')) || new THREE.Group();
            const rightWingPivot = (bird.getObjectByName && bird.getObjectByName('rightWing')) || new THREE.Group();

            const overPromenade = i < 14;
            const centerX = overPromenade ? (-12 + (i % 4) * 6.5) : (-34 - (i % 4) * 14);
            const centerZ = -105 + i * 8.5;
            const altitude = overPromenade ? (5.2 + (i % 4) * 1.8) : (8.5 + (i % 5) * 2.4);
            this.scene.add(bird);

            this.seagulls.push({
                group: bird,
                leftWing: leftWingPivot,
                rightWing: rightWingPivot,
                cx: centerX,
                cz: centerZ,
                y: altitude,
                radius: overPromenade ? (7 + (i % 4) * 3.5) : (12 + (i % 4) * 5),
                angle: i * 0.75,
                speed: 0.65 + (i % 4) * 0.18
            });
        }

        const smokeCount = 80;
        const smokeGeo = new THREE.BufferGeometry();
        const smokePos = new Float32Array(smokeCount * 3);
        const smokeData = [];
        for (let i = 0; i < smokeCount; i++) {
            smokePos[i * 3] = 0;
            smokePos[i * 3 + 1] = -50;
            smokePos[i * 3 + 2] = 0;
            smokeData.push({ life: 0, vx: 0, vy: 0, vz: 0 });
        }
        smokeGeo.setAttribute('position', new THREE.BufferAttribute(smokePos, 3));
        const smokeMat = new THREE.PointsMaterial({
            color: 0xe2e8f0,
            size: 1.35,
            transparent: true,
            opacity: 0.55
        });
        this.driftSmokeParticles = new THREE.Points(smokeGeo, smokeMat);
        this.driftSmokeParticles.userData.pool = smokeData;
        this.driftSmokeParticles.userData.cursor = 0;
        this.scene.add(this.driftSmokeParticles);
    },

    spawnDriftSmoke(x, z) {
        if (!this.driftSmokeParticles) return;
        const posAttr = this.driftSmokeParticles.geometry.attributes.position;
        const pool = this.driftSmokeParticles.userData.pool;
        const idx = this.driftSmokeParticles.userData.cursor;
        this.driftSmokeParticles.userData.cursor = (idx + 1) % pool.length;

        posAttr.setXYZ(idx, x + (Math.random() - 0.5) * 1.2, 0.25, z + (Math.random() - 0.5) * 1.2);
        pool[idx].life = 1.0;
        pool[idx].vx = (Math.random() - 0.5) * 1.6;
        pool[idx].vy = 0.9 + Math.random() * 0.8;
        pool[idx].vz = (Math.random() - 0.5) * 1.6;
        posAttr.needsUpdate = true;
    },

    initStreetLightPool(capacity = 4) {
        if (!this.scene || !Array.isArray(this.propGroups) || typeof THREE === 'undefined') return;

        // Clean up previous pool if re-initializing
        if (Array.isArray(this.streetLightPoolSlots)) {
            for (const slot of this.streetLightPoolSlots) {
                if (slot && slot.parent && typeof slot.parent.remove === 'function') {
                    slot.parent.remove(slot);
                }
            }
        }
        this.streetLightPoolSlots = [];
        this.streetLightSources = [];
        this._forceStreetLightPoolRefresh = true;
        this._streetLightPoolWasActive = false;

        if (typeof this.scene.updateMatrixWorld === 'function') {
            this.scene.updateMatrixWorld(true);
        }

        for (const obj of this.propGroups) {
            if (!obj) continue;
            const ptLight = (typeof obj.getObjectByName === 'function')
                ? (obj.getObjectByName('lamp_point_light') || obj.getObjectByName('road_lamp_point_light'))
                : null;
            if (!ptLight) continue;

            const worldPos = new THREE.Vector3();
            if (typeof ptLight.getWorldPosition === 'function') {
                ptLight.getWorldPosition(worldPos);
            } else {
                worldPos.set(obj.position.x, (obj.position.y || 0) + 5.2, obj.position.z);
            }

            const origColor = (ptLight.color && typeof ptLight.color.clone === 'function')
                ? ptLight.color.clone()
                : (ptLight.color || new THREE.Color(0xfef08a));

            this.streetLightSources.push({
                light: ptLight,
                parent: ptLight.parent,
                worldPos,
                x: obj.position.x,
                z: obj.position.z,
                color: origColor,
                intensity: ptLight.intensity || 1.4,
                distance: ptLight.distance || 22,
                decay: ptLight.decay || 1.8,
                distanceSq: 0,
                selected: false
            });

            // Remove individual point light from lamp group so it does not count in forward light list
            if (ptLight.parent && typeof ptLight.parent.remove === 'function') {
                ptLight.parent.remove(ptLight);
            }
        }

        // Create a fixed capacity of permanent PointLight instances
        // Their visible flag stays true forever so NUM_POINT_LIGHTS is strictly constant in WebGL shaders!
        for (let i = 0; i < capacity; i++) {
            const slotLight = new THREE.PointLight(0xfffbeb, 0, 36, 1.4);
            slotLight.castShadow = false;
            slotLight.visible = true;
            this.scene.add(slotLight);
            this.streetLightPoolSlots.push(slotLight);
        }
    },

    updateStreetLightPool(enabled, playerPos) {
        if (!Array.isArray(this.streetLightPoolSlots)) return;

        // If streetlights are off or no player position, mute all slots to intensity 0
        if (!enabled || !playerPos) {
            if (this._streetLightPoolWasActive !== false) {
                for (const slot of this.streetLightPoolSlots) {
                    if (slot) slot.intensity = 0;
                }
            }
            this._streetLightPoolWasActive = false;
            return;
        }

        const px = playerPos.x;
        const pz = playerPos.z;
        const maxDistSq = 45 * 45; // 45m radius

        if (this._streetLightPoolWasActive !== true || this._forceStreetLightPoolRefresh ||
            Math.hypot(px - (this._lastPoolPx ?? 999999), pz - (this._lastPoolPz ?? 999999)) >= 1.5) {
            for (const src of this.streetLightSources) {
                const dx = src.x - px;
                const dz = src.z - pz;
                src.distanceSq = dx * dx + dz * dz;
                src.selected = false;
            }

            for (const slot of this.streetLightPoolSlots) {
                let nearest = null;
                let nearestDistSq = maxDistSq;
                for (const src of this.streetLightSources) {
                    if (!src.selected && src.distanceSq < nearestDistSq) {
                        nearest = src;
                        nearestDistSq = src.distanceSq;
                    }
                }
                slot._poolSource = nearest;
                slot.baseIntensity = nearest ? nearest.intensity : 0;
                if (nearest) {
                    nearest.selected = true;
                    slot.position.copy(nearest.worldPos);
                    slot.color.copy(nearest.color);
                    slot.distance = nearest.distance;
                    slot.decay = nearest.decay;
                }
            }
            this._lastPoolPx = px;
            this._lastPoolPz = pz;
            this._forceStreetLightPoolRefresh = false;
        }
        for (const slot of this.streetLightPoolSlots) {
            const src = slot._poolSource;
            if (!src) { slot.intensity = 0; continue; }
            const dist = Math.hypot(src.x - px, src.z - pz);
            const t = Math.max(0, Math.min(1, (45 - dist) / 15));
            slot.intensity = slot.baseIntensity * (dist <= 30 ? 1 : t * t * (3 - 2 * t));
        }
        this._streetLightPoolWasActive = true;
    },

    setStreetLights(enabled) {
        this.streetLightsActive = Boolean(enabled);
        this._forceStreetLightPoolRefresh = true;
        if (!Array.isArray(this.propGroups)) return;

        for (const obj of this.propGroups) {
            if (!obj) continue;
            const ptLight = obj.getObjectByName('lamp_point_light') || obj.getObjectByName('road_lamp_point_light');
            if (ptLight) {
                ptLight.visible = this.streetLightsActive;
            }
            const groundPool = obj.getObjectByName('lamp_ground_pool') || obj.getObjectByName('road_lamp_ground_pool');
            if (groundPool) {
                groundPool.visible = this.streetLightsActive;
            }

            obj.traverse((child) => {
                if (!child.isMesh || !child.material) return;
                if (child.name === 'globe') {
                    if (child.material.emissive !== undefined && !child.material.isMeshBasicMaterial) {
                        child.material.emissiveIntensity = this.streetLightsActive ? 1.0 : 0.0;
                    } else if (child.material.color) {
                        child.material.color.setHex(this.streetLightsActive ? 0xfef08a : 0x94a3b8);
                    }
                } else if (child.name === 'ledPanel') {
                    if (child.material.color) {
                        child.material.color.setHex(this.streetLightsActive ? 0xffffff : 0x475569);
                    }
                }
            });
        }

        if (typeof this.updateStreetLightPool === 'function') {
            const playerPos = (typeof Player !== 'undefined' && Player?.position) ? Player.position : (this.player?.position || null);
            this.updateStreetLightPool(this.streetLightsActive, playerPos);
        }

        this.setStadiumFloodlights(this.streetLightsActive);
    },

    setStadiumFloodlights(enabled) {
        this.stadiumLightsActive = Boolean(enabled);
        const stadiumGroup = this.landmarkGroups?.find(g => g.userData?.editorId === 'dynamo_stadium' || g.name === 'dynamo_stadium')
            || (this.scene && this.scene.getObjectByName && (this.scene.getObjectByName('dynamo_stadium') || (Array.isArray(this.scene.children) && this.scene.children.find(c => c.name === 'dynamo_stadium'))));
        if (!stadiumGroup) return;

        stadiumGroup.traverse((child) => {
            if (child.name?.startsWith('stadium_floodlight_') || child.name?.startsWith('stadium_pointlight_') || child.name === 'stadium_pitch_pool') {
                child.visible = this.stadiumLightsActive;
            }
            if (child.name?.startsWith('floodlight_bank_')) {
                if (child.material && child.material.emissive !== undefined) {
                    if (!child.material.emissive.isColor || child.material.emissive.getHex() === 0) {
                        child.material.emissive = new THREE.Color(0xfffbeb);
                    }
                    child.material.emissiveIntensity = this.stadiumLightsActive ? 2.5 : 0.0;
                }
            }
        });
    },

    warmupShaders() {
        if (!this.renderer || typeof this.renderer.compile !== 'function' || !this.scene || !this.camera) return;
        const culling = [];
        const streetLightsActive = this.streetLightsActive;
        const stadiumLightsActive = this.stadiumLightsActive;
        try {
            this.scene.traverse((obj) => {
                culling.push([obj, obj.frustumCulled]);
                obj.frustumCulled = false;
            });
            // Pre-compile day lighting state
            this.setStadiumFloodlights(false);
            this.setStreetLights(false);
            this.renderer.compile(this.scene, this.camera);

            // Pre-compile night lighting state (SpotLights and PointLights active)
            this.setStadiumFloodlights(true);
            this.setStreetLights(true);
            this.renderer.compile(this.scene, this.camera);

        } catch (e) {
            console.warn('Shader warmup failed or skipped:', e);
        } finally {
            for (const [obj, wasCulled] of culling) obj.frustumCulled = wasCulled;
            this.setStreetLights(streetLightsActive);
            this.setStadiumFloodlights(stadiumLightsActive);
        }
    },

    applyTimeOfDay(timeOrPhase, explicitTimeString = null) {
        let phase = 'day';
        let timeString = explicitTimeString;

        if (typeof timeOrPhase === 'string') {
            phase = timeOrPhase;
            this.forcedPhase = phase;
            if (!timeString) {
                const defaults = { dawn: '06:15', day: '13:30', sunset: '19:45', dusk: '21:15', night: '23:30' };
                timeString = defaults[phase] || '12:00';
            }
        } else if (typeof timeOrPhase === 'number') {
            phase = getTimeOfDayPhase(timeOrPhase);
            if (!timeString) {
                const h = Math.floor(timeOrPhase);
                const m = Math.floor((timeOrPhase - h) * 60);
                timeString = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
            }
        } else if (timeOrPhase === null) {
            this.forcedPhase = null;
        }

        const clockEl = (typeof document !== 'undefined') ? document.getElementById('hud-clock') : null;
        if (clockEl && timeString && clockEl.textContent !== timeString) {
            clockEl.textContent = timeString;
        }
        if (phase === this.currentTimePhase &&
            this._appliedPhasePropCount === (this.propGroups?.length || 0) &&
            this._appliedPhaseLandmarkCount === (this.landmarkGroups?.length || 0) &&
            this._appliedPhaseScene === this.scene) return;

        const sunPos = new THREE.Vector3();
        let skyTopColor = 0x0284c7;
        let skyHorizonColor = 0x7dd3fc;
        let skyGroundColor = 0x1e293b;
        let sunColorHex = 0xffffff;
        let glowColorHex = 0xfef08a;
        let sunGlow = 1.0;
        let starIntensity = 0.0;
        if (this.sunLight) {
            this.sunLight.castShadow = true;
            if (this.sunLight.shadow) {
                const isNight = (phase === 'night');
                this.sunLight.shadow.autoUpdate = !isNight;
                if (!isNight) {
                    this.sunLight.shadow.needsUpdate = true;
                }
            }
        }

        if (phase === 'dawn') {
            // Dawn mode: Red sky on the east (+X), blue sky on the west (-X), sun rising in east
            if (this.scene && this.scene.background && this.scene.background.setHex) this.scene.background.setHex(0x1e1b4b);
            if (this.scene && this.scene.fog && this.scene.fog.color) {
                this.scene.fog.color.setHex(0x312e81);
                this.scene.fog.density = 0.0020;
            }

            sunPos.set(240, 32, -20);
            if (this.sunLight) {
                this.sunLight.position.copy(sunPos);
                this.sunLight.color.setHex(0xff7043);
                this.sunLight.intensity = 1.0;
            }
            if (this.ambientLight) {
                this.ambientLight.color.setHex(0xffd1b3);
                this.ambientLight.intensity = 0.45;
            }
            if (this.hemiLight) {
                this.hemiLight.color.setHex(0xff8a65);
                this.hemiLight.groundColor.setHex(0x1e293b);
                this.hemiLight.intensity = 0.35;
            }

            skyTopColor = 0x1e1b4b;
            skyHorizonColor = 0x312e81;
            skyGroundColor = 0x0f172a;
            sunColorHex = 0xff7043;
            glowColorHex = 0xff3300;
            sunGlow = 1.25;
            starIntensity = 0.25;

            const westTint = 0x1e293b;
            const westOpacity = 0.30;
            this.westShoreMeshes.forEach((m, idx) => {
                if (m && m.color) m.color.setHex(westTint);
                if (m) m.opacity = idx === 0 ? westOpacity : westOpacity * 0.72;
            });
        } else if (phase === 'sunset') {
            // Sunset mode: Sun setting over mountains on the west (-X) across Amur Bay
            if (this.scene && this.scene.background && this.scene.background.setHex) this.scene.background.setHex(0x1e2942);
            if (this.scene && this.scene.fog && this.scene.fog.color) {
                this.scene.fog.color.setHex(0xd97746);
                this.scene.fog.density = 0.0022;
            }

            sunPos.set(-260, 26, -20);
            if (this.sunLight) {
                this.sunLight.position.copy(sunPos);
                this.sunLight.color.setHex(0xff7a33);
                this.sunLight.intensity = 1.15;
            }
            if (this.ambientLight) {
                this.ambientLight.color.setHex(0xffd5b8);
                this.ambientLight.intensity = 0.50;
            }
            if (this.hemiLight) {
                this.hemiLight.color.setHex(0xfb923c);
                this.hemiLight.groundColor.setHex(0x1e293b);
                this.hemiLight.intensity = 0.35;
            }

            skyTopColor = 0x1e2942;
            skyHorizonColor = 0xd97746;
            skyGroundColor = 0x1e293b;
            sunColorHex = 0xff7a33;
            glowColorHex = 0xf97316;
            sunGlow = 1.45;
            starIntensity = 0.0;

            const westTint = 0x581c87;
            const westOpacity = 0.45;
            this.westShoreMeshes.forEach((m, idx) => {
                if (m && m.color) m.color.setHex(westTint);
                if (m) m.opacity = idx === 0 ? westOpacity : westOpacity * 0.72;
            });
        } else if (phase === 'day') {
            // Day mode: Balanced maritime coastal daylight, rich natural colors without highlight blowout
            if (this.scene && this.scene.background && this.scene.background.setHex) this.scene.background.setHex(0x0284c7);
            if (this.scene && this.scene.fog && this.scene.fog.color) {
                this.scene.fog.color.setHex(0xbae6fd);
                this.scene.fog.density = 0.0014;
            }

            sunPos.set(-70, 180, -35);
            if (this.sunLight) {
                this.sunLight.position.copy(sunPos);
                this.sunLight.color.setHex(0xfffaed);
                this.sunLight.intensity = 0.95;
            }
            if (this.ambientLight) {
                this.ambientLight.color.setHex(0xe0f2fe);
                this.ambientLight.intensity = 0.35;
            }
            if (this.hemiLight) {
                this.hemiLight.color.setHex(0xbae6fd);
                this.hemiLight.groundColor.setHex(0x334155);
                this.hemiLight.intensity = 0.35;
            }

            skyTopColor = 0x0284c7;
            skyHorizonColor = 0x7dd3fc;
            skyGroundColor = 0x1e293b;
            sunColorHex = 0xffffff;
            glowColorHex = 0xfef08a;
            sunGlow = 1.0;
            starIntensity = 0.0;

            const westTint = 0x38bdf8;
            const westOpacity = 0.36;
            this.westShoreMeshes.forEach((m, idx) => {
                if (m && m.color) m.color.setHex(westTint);
                if (m) m.opacity = idx === 0 ? westOpacity : westOpacity * 0.72;
            });
        } else if (phase === 'dusk') {
            // Dusk / Twilight mode
            if (this.scene && this.scene.background && this.scene.background.setHex) this.scene.background.setHex(0x0c0a2a);
            if (this.scene && this.scene.fog && this.scene.fog.color) {
                this.scene.fog.color.setHex(0x1e1b4b);
                this.scene.fog.density = 0.0025;
            }

            sunPos.set(-260, -15, -20);
            if (this.sunLight) {
                this.sunLight.position.copy(sunPos);
                this.sunLight.color.setHex(0x818cf8);
                this.sunLight.intensity = 0.30;
            }
            if (this.ambientLight) {
                this.ambientLight.color.setHex(0x4338ca);
                this.ambientLight.intensity = 0.38;
            }
            if (this.hemiLight) {
                this.hemiLight.color.setHex(0x6366f1);
                this.hemiLight.groundColor.setHex(0x0f172a);
                this.hemiLight.intensity = 0.25;
            }

            skyTopColor = 0x0c0a2a;
            skyHorizonColor = 0x1e1b4b;
            skyGroundColor = 0x070b16;
            sunColorHex = 0x818cf8;
            glowColorHex = 0x4338ca;
            sunGlow = 0.2;
            starIntensity = 0.55;

            const westTint = 0x312e81;
            const westOpacity = 0.30;
            this.westShoreMeshes.forEach((m, idx) => {
                if (m && m.color) m.color.setHex(westTint);
                if (m) m.opacity = idx === 0 ? westOpacity : westOpacity * 0.72;
            });
        } else {
            // Night mode
            if (this.scene && this.scene.background && this.scene.background.setHex) this.scene.background.setHex(0x050811);
            if (this.scene && this.scene.fog && this.scene.fog.color) {
                this.scene.fog.color.setHex(0x070b16);
                this.scene.fog.density = 0.0028;
            }

            sunPos.set(-140, -40, -40);
            if (this.sunLight) {
                this.sunLight.position.copy(sunPos);
                this.sunLight.color.setHex(0x38bdf8);
                this.sunLight.intensity = 0.18;
            }
            if (this.ambientLight) {
                this.ambientLight.color.setHex(0x1e293b);
                this.ambientLight.intensity = 0.28;
            }
            if (this.hemiLight) {
                this.hemiLight.color.setHex(0x38bdf8);
                this.hemiLight.groundColor.setHex(0x020617);
                this.hemiLight.intensity = 0.20;
            }

            skyTopColor = 0x050811;
            skyHorizonColor = 0x070b16;
            skyGroundColor = 0x020617;
            sunColorHex = 0x38bdf8;
            glowColorHex = 0x1e293b;
            sunGlow = 0.0;
            starIntensity = 0.85;

            const westTint = 0x0f172a;
            const westOpacity = 0.35;
            this.westShoreMeshes.forEach((m, idx) => {
                if (m && m.color) m.color.setHex(westTint);
                if (m) m.opacity = idx === 0 ? westOpacity : westOpacity * 0.72;
            });
        }

        if (this.oceanMesh?.material) {
            const oceanMaterial = this.oceanMesh.material;
            oceanMaterial.envMapIntensity = { dawn: 0.9, day: 1.3, sunset: 0.9, dusk: 0.45, night: 0.15 }[phase] ?? 0.15;
            oceanMaterial.color.setHex(phase === 'night' ? 0x022c44 : 0x0369a1);
        }

        // Only turn on street lights when sun sets (sunset, dusk, night)
        const lightsOn = (phase === 'sunset' || phase === 'dusk' || phase === 'night');
        this.setStreetLights(lightsOn);

        if (this.sunMesh) {
            this.sunMesh.visible = false;
        }

        if (this.skyDomeMesh && this.skyDomeMesh.material) {
            if (this.skyDomeMesh.material.uniforms) {
                const u = this.skyDomeMesh.material.uniforms;
                u.sunPosition.value.copy(sunPos);
                u.topColor.value.setHex(skyTopColor);
                u.horizonColor.value.setHex(skyHorizonColor);
                u.groundColor.value.setHex(skyGroundColor);
                u.sunColor.value.setHex(sunColorHex);
                u.sunsetGlowColor.value.setHex(glowColorHex);
                u.sunGlowIntensity.value = sunGlow;
                u.isDawn.value = (phase === 'dawn') ? 1.0 : 0.0;
                u.starIntensity.value = starIntensity;
                this.currentTimePhase = phase;
            } else if (this.currentTimePhase !== phase) {
                if (this.skyDomeMesh.material.map) this.skyDomeMesh.material.map.dispose();
                this.skyDomeMesh.material.map = TextureFactory.createSkyDomeTexture(phase);
                this.skyDomeMesh.material.needsUpdate = true;
                this.currentTimePhase = phase;
            }
        }
        if (this.scene?.background?.getHex && this.scene?.fog?.color?.getHex) {
            this.airAtmosphere = {
                skyColor: this.scene.background.getHex(),
                fogColor: this.scene.fog.color.getHex(),
                fogDensity: this.scene.fog.density,
                ambientIntensity: this.ambientLight?.intensity
            };
        }
        this.currentTimePhase = phase;
        this._appliedPhasePropCount = this.propGroups?.length || 0;
        this._appliedPhaseLandmarkCount = this.landmarkGroups?.length || 0;
        this._appliedPhaseScene = this.scene;
    },

    updateUnderwaterAtmosphere(camera) {
        if (!this.scene || !camera) return;
        const wasUnderwater = Boolean(this.isUnderwater);
        const underwater = camera.position.x < SHORE_X && camera.position.y < SEA_SURFACE_Y + (wasUnderwater ? 0.1 : -0.1);
        this.isUnderwater = underwater;
        if (underwater) {
            if (!wasUnderwater && !this.airAtmosphere) {
                this.airAtmosphere = {
                    skyColor: this.scene.background?.getHex(),
                    fogColor: this.scene.fog?.color?.getHex(),
                    fogDensity: this.scene.fog?.density,
                    ambientIntensity: this.ambientLight?.intensity
                };
            }
            this.scene.fog?.color?.setHex(0x19748b);
            if (this.scene.fog) this.scene.fog.density = 0.045;
            this.scene.background?.setHex(0x19748b);
            if (this.ambientLight) this.ambientLight.intensity = 1.15;
        } else if (this.airAtmosphere) {
            this.scene.background?.setHex(this.airAtmosphere.skyColor);
            this.scene.fog?.color?.setHex(this.airAtmosphere.fogColor);
            if (this.scene.fog) this.scene.fog.density = this.airAtmosphere.fogDensity;
            if (this.ambientLight) this.ambientLight.intensity = this.airAtmosphere.ambientIntensity;
        }
        if (this.skyDomeMesh) this.skyDomeMesh.visible = !underwater;
    },

    updateVladivostokClockAndTimeOfDay() {
        const vvo = getVladivostokTime();
        this.applyTimeOfDay(vvo.decimalHour, vvo.timeString);
    },

    cycleWeather() {
        const phases = ['dawn', 'day', 'sunset', 'dusk', 'night'];
        const currentIdx = phases.indexOf(this.currentTimePhase);
        const nextPhase = phases[(currentIdx + 1) % phases.length];
        this.applyTimeOfDay(nextPhase);
    },

    cycleCameraMode() {
        if (GAME_STATE.policeFineSequence && GAME_STATE.policeFineSequence.active) {
            return;
        }
        GAME_STATE.cameraMode = (GAME_STATE.cameraMode + 1) % GAME_STATE.cameraModes.length;
        const mode = GAME_STATE.cameraModes[GAME_STATE.cameraMode];
        GAME_STATE.cameraDistance = mode.dist;
        document.getElementById('cam-mode-label').textContent = `Камера: ${mode.name}`;
        showToast(`🎥 Ракурс камеры: ${mode.name}`, 'sky');
    },

    toggleCarHeadlights() {
        if (!GAME_STATE.inVehicle) return;
        GAME_STATE.headlightsOn = !GAME_STATE.headlightsOn;
        const car = GAME_STATE.inVehicle;
        if (car.headBeam) {
            car.headBeam.intensity = GAME_STATE.headlightsOn ? 1.8 : 0;
            car.headBeam.visible = true;
        }
        SoundManager.playActionSound('car');
        showToast(GAME_STATE.headlightsOn ? '💡 Фары JDM включены' : '🌑 Фары выключены', 'amber');
    },

    animateEnvironment(time, dt, playerPos) {
        if (!this.forcedPhase && (!this.lastClockUpdateTime || performance.now() - this.lastClockUpdateTime > 1000)) {
            this.lastClockUpdateTime = performance.now();
            this.updateVladivostokClockAndTimeOfDay();
        }

        if (typeof this.updateStreetLightPool === 'function') {
            this.updateStreetLightPool(this.streetLightsActive, playerPos);
        }

        if (this.fountainParticles) {
            const posAttr = this.fountainParticles.geometry.attributes.position;
            const vels = this.fountainParticles.userData.velocities;
            for (let i = 0; i < vels.length; i++) {
                let px = posAttr.getX(i);
                let py = posAttr.getY(i);
                let pz = posAttr.getZ(i);

                px += vels[i].vx * (dt * 60);
                py += vels[i].vy * (dt * 60);
                pz += vels[i].vz * (dt * 60);
                vels[i].vy -= 0.0052 * (dt * 60);

                if (py < 0.85) {
                    const angle = Math.random() * Math.PI * 2;
                    const nozzleRing = (i % 3 === 0) ? 0.35 : 1.75;
                    px = Math.cos(angle) * nozzleRing;
                    py = 1.45;
                    pz = Math.sin(angle) * nozzleRing;
                    const speedSpread = 0.035 + Math.random() * 0.055;
                    vels[i].vx = Math.cos(angle) * speedSpread;
                    vels[i].vy = 0.14 + Math.random() * 0.13 + Math.sin(time * 2.5) * 0.03;
                    vels[i].vz = Math.sin(angle) * speedSpread;
                }

                posAttr.setXYZ(i, px, py, pz);
            }
            posAttr.needsUpdate = true;
        }

        if (this.ferrisWheelGroup) {
            this.ferrisWheelGroup.rotation.z += dt * 0.22;
        }

        if (this.driftSmokeParticles) {
            const posAttr = this.driftSmokeParticles.geometry.attributes.position;
            const pool = this.driftSmokeParticles.userData.pool;
            for (let i = 0; i < pool.length; i++) {
                if (pool[i].life > 0) {
                    pool[i].life -= dt * 1.2;
                    const sx = posAttr.getX(i) + pool[i].vx * dt;
                    const sy = posAttr.getY(i) + pool[i].vy * dt;
                    const sz = posAttr.getZ(i) + pool[i].vz * dt;
                    posAttr.setXYZ(i, sx, pool[i].life > 0 ? sy : -50, sz);
                }
            }
            posAttr.needsUpdate = true;
        }

        if (this.oceanMesh) {
            if (this.oceanMesh.material?.userData?.uWaveTime) {
                this.oceanMesh.material.userData.uWaveTime.value = time;
            }
            if (this.oceanMesh.material?.normalMap) {
                this.oceanMesh.material.normalMap.offset.x = (time * 0.02) % 1.0;
                this.oceanMesh.material.normalMap.offset.y = (time * 0.015) % 1.0;
            }
            if (!this.oceanMesh.material?.userData?.uWaveTime && this.oceanMesh.geometry?.attributes?.position) {
                const pos = this.oceanMesh.geometry.attributes.position;
                const meshPosX = this.oceanMesh.position.x;
                const westX = this.oceanMesh.material?.userData?.uWestX?.value ?? -1800;
                const halfDepth = (this.oceanMesh.material?.userData?.uOceanDepth?.value ?? 3600) * 0.5;
                for (let i = 0; i < pos.count; i++) {
                    const vx = pos.getX(i);
                    const vz = pos.getZ(i);
                    const worldX = meshPosX + vx;
                    const shoreFade = Math.max(0, Math.min(1, (-24 - worldX) / 5));
                    const farFadeX = Math.max(0, Math.min(1, (worldX - westX) / 150));
                    const farFadeZ = Math.max(0, Math.min(1, (halfDepth - Math.abs(vz)) / 150));
                    const waveFade = shoreFade * farFadeX * farFadeZ;
                    const waveY = waveFade * (Math.sin(vx * 0.08 + time * 1.8) * 0.22 + Math.cos(vz * 0.06 + time * 1.4) * 0.18);
                    pos.setY(i, waveY);
                }
                pos.needsUpdate = true;
            }
        }

        const camera = this.camera;
        const aboveWaterFarFromSea = camera && camera.position.y >= SEA_SURFACE_Y && camera.position.x > SHORE_X + 60;
        const ecosystemVisible = (group, x = group.position.x, z = group.position.z, driftRadius = 0) => {
            if (!camera || aboveWaterFarFromSea) return false;
            const dx = x - camera.position.x;
            const dy = group.position.y - camera.position.y;
            const dz = z - camera.position.z;
            return dx * dx + dy * dy + dz * dz <= (25 + driftRadius) ** 2;
        };
        this.fishes.forEach(fish => {
            fish.group.visible = ecosystemVisible(fish.group, fish.x, fish.z, 3.6);
            if (!fish.group.visible) return;
            const phase = time * fish.speed + fish.phase;
            const x = Math.max(MIN_SWIM_X + 2, Math.min(SHORE_X - 3, fish.x + Math.sin(phase) * 2.8));
            const z = fish.z + Math.cos(phase * 0.7) * 2.2;
            fish.group.position.set(x, Math.min(SEA_SURFACE_Y - 0.45, getSeabedHeightAt(x, z) + fish.offset + Math.sin(time * 2 + fish.phase) * 0.05), z);
            const dx = Math.cos(phase) * fish.speed * 2.8;
            const dz = -Math.sin(phase * 0.7) * fish.speed * 1.54;
            fish.group.rotation.y = Math.atan2(dx, dz);
            if (fish.tailFin) fish.tailFin.rotation.y = Math.sin(time * 8 + fish.phase) * 0.35;
        });
        this.jellyfish.forEach(jelly => {
            jelly.group.visible = ecosystemVisible(jelly.group, jelly.x, jelly.z, 1.2);
            if (!jelly.group.visible) return;
            const x = jelly.x + Math.sin(time * 0.3 + jelly.phase) * 0.8;
            const z = jelly.z + Math.cos(time * 0.25 + jelly.phase) * 0.8;
            jelly.group.position.set(x, Math.min(SEA_SURFACE_Y - 0.5, Math.max(getSeabedHeightAt(x, z) + 0.5, jelly.y + Math.sin(time * 1.1 + jelly.phase) * 0.25)), z);
            if (jelly.bell) jelly.bell.scale.set(1 + Math.sin(time * 2 + jelly.phase) * 0.1, 1 - Math.sin(time * 2 + jelly.phase) * 0.12, 1 + Math.sin(time * 2 + jelly.phase) * 0.1);
            if (jelly.tentacles) jelly.tentacles.rotation.z = Math.sin(time * 1.5 + jelly.phase) * 0.12;
        });
        this.laminaria.forEach(kelp => {
            kelp.group.visible = ecosystemVisible(kelp.group);
            if (!kelp.group.visible) return;
            kelp.blades.forEach((blade, index) => { blade.rotation.z = Math.sin(time * 1.1 + kelp.phase + index * 0.5) * 0.12; });
        });
        this.starfish.forEach(starfish => { starfish.group.visible = ecosystemVisible(starfish.group); });

        SoundManager.updateSpatialAmbience(playerPos, Boolean(Player.isSwimming || Player.swimBlend > 0.45));

        this.seagulls.forEach((b, idx) => {
            b.angle += b.speed * dt;
            const bx = b.cx + Math.cos(b.angle) * b.radius;
            const bz = b.cz + Math.sin(b.angle) * b.radius;
            b.group.position.set(bx, b.y + Math.sin(time * 2.2 + idx) * 0.55, bz);
            const dx = -Math.sin(b.angle);
            const dz = Math.cos(b.angle);
            b.group.rotation.y = Math.atan2(dx, dz);
            const glidePhase = Math.sin(time * 0.9 + idx);
            const flap = glidePhase > -0.2 ? Math.sin(time * 8.5 + idx) * 0.48 : 0.08;
            b.leftWing.rotation.z = flap;
            b.rightWing.rotation.z = -flap;
        });

        this.distantTankers.forEach((ship, idx) => {
            ship.group.position.z += ship.dir * ship.speed * dt;
            ship.group.position.y = -1.35 + Math.sin(time * 0.9 + idx) * 0.12;
            ship.group.rotation.z = Math.sin(time * 0.7 + idx) * 0.015;
            if (ship.group.position.z > 210) ship.dir = -1;
            if (ship.group.position.z < -210) ship.dir = 1;
            ship.group.rotation.y = ship.dir > 0 ? 0 : Math.PI;
        });

        this.updateGodzilla(time, dt, playerPos);

        updatePromenadeNPCs({
            npcs: this.npcs,
            dt,
            playerPos,
            inVehicle: !!GAME_STATE.inVehicle,
            vehicles: this.vehicles,
            activeChatNpc: GAME_STATE.activeNpcChat
        });
    },

    updateThirdPersonCamera(dt = 0.016, player) {
        const mode = GAME_STATE.cameraModes[GAME_STATE.cameraMode];
        const targetBase = GAME_STATE.inVehicle ? GAME_STATE.inVehicle.group.position : player.position;

        if (GAME_STATE.inVehicle) {
            const car = GAME_STATE.inVehicle.group;
            const targetCarCamYaw = car.rotation.y + Math.PI;
            const yawDiff = Math.atan2(Math.sin(targetCarCamYaw - GAME_STATE.cameraYaw), Math.cos(targetCarCamYaw - GAME_STATE.cameraYaw));
            GAME_STATE.cameraYaw += yawDiff * Math.min(1, dt * 14);
            GAME_STATE.cameraPitch += (0.28 - GAME_STATE.cameraPitch) * Math.min(1, dt * 10);
        } else {
            const timeSinceMouse = performance.now() - GAME_STATE.lastMouseMoveTime;
            if (timeSinceMouse > 1000) {
                const targetWalkYaw = player.rotationY + Math.PI;
                const yawDiff = Math.atan2(Math.sin(targetWalkYaw - GAME_STATE.cameraYaw), Math.cos(targetWalkYaw - GAME_STATE.cameraYaw));
                GAME_STATE.cameraYaw += yawDiff * Math.min(1, dt * 3.2);
                GAME_STATE.cameraPitch += (DEFAULT_WALK_PITCH - GAME_STATE.cameraPitch) * Math.min(1, dt * 3.5);
            }
        }

        if (GAME_STATE.cameraMode === 3) {
            player.group.visible = false;
            if (GAME_STATE.inVehicle) {
                const car = GAME_STATE.inVehicle.group;
                const seatOffset = new THREE.Vector3(-0.45, 1.38, 0.15).applyAxisAngle(new THREE.Vector3(0, 1, 0), car.rotation.y);
                const camPos = car.position.clone().add(seatOffset);
                this.camera.position.copy(camPos);
                const forwardDir = new THREE.Vector3(Math.sin(car.rotation.y), -0.04, Math.cos(car.rotation.y));
                this.camera.lookAt(camPos.clone().add(forwardDir.multiplyScalar(25)));
            } else {
                const eyePos = new THREE.Vector3(targetBase.x, targetBase.y + 2.35, targetBase.z);
                this.camera.position.copy(eyePos);
                const lookDir = new THREE.Vector3(
                    -Math.sin(GAME_STATE.cameraYaw) * Math.cos(GAME_STATE.cameraPitch),
                    -Math.sin(GAME_STATE.cameraPitch - 0.25),
                    -Math.cos(GAME_STATE.cameraYaw) * Math.cos(GAME_STATE.cameraPitch)
                );
                this.camera.lookAt(eyePos.clone().add(lookDir.multiplyScalar(20)));
            }
            return;
        }

        const dist = GAME_STATE.inVehicle ? GAME_STATE.cameraDistance * 1.25 : GAME_STATE.cameraDistance;

        const swimBlend = (player && player.swimBlend !== undefined) ? player.swimBlend : (Player.swimBlend || 0);
        const normalHeight = mode.heightOffset ?? 2.6;
        const swimHeight = 0.35;
        const effectiveHeightOffset = GAME_STATE.inVehicle ? 1.45 : (normalHeight * (1 - swimBlend) + swimHeight * swimBlend);
        const lookTarget = new THREE.Vector3(targetBase.x, targetBase.y, targetBase.z);
        lookTarget.y = targetBase.y + effectiveHeightOffset;

        const horizDist = dist * Math.cos(GAME_STATE.cameraPitch);
        const vertDist = dist * Math.sin(GAME_STATE.cameraPitch);

        const camX = lookTarget.x + Math.sin(GAME_STATE.cameraYaw) * horizDist;
        const camZ = lookTarget.z + Math.cos(GAME_STATE.cameraYaw) * horizDist;
        let desiredCamY = lookTarget.y + vertDist;
        const submergedWeight = Math.max(0, Math.min(1, (swimBlend - 0.05) / 0.9));
        if (!GAME_STATE.inVehicle && submergedWeight > 0) {
            const submergedCamY = Math.min(SEA_SURFACE_Y - 0.45, lookTarget.y + vertDist * 0.25);
            desiredCamY = (1 - submergedWeight) * desiredCamY + submergedWeight * submergedCamY;
        }
        const camY = Math.max(getSeabedHeightAt(camX, camZ) + 0.45, desiredCamY);

        this.camera.position.lerp(new THREE.Vector3(camX, camY, camZ), GAME_STATE.inVehicle ? 0.35 : 0.22);
        this.camera.position.y = Math.max(this.camera.position.y, getSeabedHeightAt(this.camera.position.x, this.camera.position.z) + 0.45);
        this.camera.lookAt(lookTarget);
    }
};

export function getUnderwaterEcosystem() {
    return {
        fishes: World.fishes,
        jellyfish: World.jellyfish,
        starfish: World.starfish,
        laminaria: World.laminaria,
        seabedMesh: World.seabedMesh,
        oceanMesh: World.oceanMesh
    };
}

export function getVladivostokTime(date = new Date()) {
    try {
        const formatter = new Intl.DateTimeFormat('en-US', {
            timeZone: 'Asia/Vladivostok',
            hour: 'numeric',
            minute: 'numeric',
            second: 'numeric',
            hour12: false
        });
        const parts = formatter.formatToParts(date);
        let hours = 0, minutes = 0, seconds = 0;
        for (const p of parts) {
            if (p.type === 'hour') hours = parseInt(p.value, 10);
            if (p.type === 'minute') minutes = parseInt(p.value, 10);
            if (p.type === 'second') seconds = parseInt(p.value, 10);
        }
        if (hours === 24) hours = 0;
        const timeString = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
        const decimalHour = hours + minutes / 60 + seconds / 3600;
        return { hours, minutes, seconds, timeString, decimalHour };
    } catch (e) {
        const utc = date.getTime() + (date.getTimezoneOffset() * 60000);
        const vvoDate = new Date(utc + (10 * 3600000));
        const hours = vvoDate.getHours();
        const minutes = vvoDate.getMinutes();
        const seconds = vvoDate.getSeconds();
        const timeString = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
        const decimalHour = hours + minutes / 60 + seconds / 3600;
        return { hours, minutes, seconds, timeString, decimalHour };
    }
}

export function getTimeOfDayPhase(decimalHour) {
    if (decimalHour >= 5.0 && decimalHour < 7.5) {
        return 'dawn';
    } else if (decimalHour >= 7.5 && decimalHour < 17.5) {
        return 'day';
    } else if (decimalHour >= 17.5 && decimalHour < 20.5) {
        return 'sunset';
    } else if (decimalHour >= 20.5 && decimalHour < 22.0) {
        return 'dusk';
    } else {
        return 'night';
    }
}
