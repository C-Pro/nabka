/**
 * Fireworks particle effects over the Amur Bay for New Year rollover events.
 *
 * Each announcement launches a handful of shells: a bright rocket rises from the
 * bay, then bursts into an additive-blended particle sphere, ring, or willow.
 * All resources live in a scene-attached group and are disposed after the show.
 */

const FIREWORK_PALETTE = [
    0xff3b4e, 0xffc93c, 0x47dcff, 0xff5fd2,
    0x7cff6b, 0xfff2cc, 0xff8a3c, 0xa78bfa
];

const SHELL_ASCENT_SEC = 0.9;
const MAX_UPDATE_DT = 0.1;

let fireworksSystem = null;

function randomRange(min, max) {
    return min + Math.random() * (max - min);
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function ensureSystem(scene) {
    if (fireworksSystem && fireworksSystem.scene === scene) return fireworksSystem;
    disposeFireworks();
    const group = new THREE.Group();
    group.name = 'new_year_fireworks';
    scene.add(group);
    fireworksSystem = { scene, group, shells: [] };
    return fireworksSystem;
}

function makeRocket(shell) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
        shell.x, shell.startY, shell.z
    ]), 3));
    const material = new THREE.PointsMaterial({
        color: shell.paletteHex,
        size: 0.9,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        sizeAttenuation: true,
        fog: false
    });
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    shell.system.group.add(points);
    shell.rocket = { points, geometry, material };
    shell.rocketStartY = shell.startY;
}

function removeRocket(shell) {
    if (!shell.rocket) return;
    shell.system.group.remove(shell.rocket.points);
    shell.rocket.geometry.dispose();
    shell.rocket.material.dispose();
    shell.rocket = null;
}

function fillBurstParticles(shell) {
    const count = shell.kind === 'willow' ? 110 : 84;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    const baseColor = new THREE.Color(shell.paletteHex);
    const accentA = new THREE.Color(0xfff2cc);
    const accentB = new THREE.Color(0xffffff);
    const color = new THREE.Color();

    for (let i = 0; i < count; i++) {
        let dx, dy, dz, speed;
        if (shell.kind === 'ring') {
            const angle = (i / count) * Math.PI * 2 + Math.random() * 0.1;
            const tiltX = shell.ringTiltX;
            const tiltZ = shell.ringTiltZ;
            // Circle in XZ plane, tilted so the ring reads from the promenade.
            const cx = Math.cos(angle);
            const cz = Math.sin(angle);
            const cy = 0;
            dx = cx * Math.cos(tiltZ) - cy * Math.sin(tiltZ);
            let y1 = cx * Math.sin(tiltZ) + cy * Math.cos(tiltZ);
            dy = y1 * Math.cos(tiltX) - cz * Math.sin(tiltX);
            dz = y1 * Math.sin(tiltX) + cz * Math.cos(tiltX);
            speed = 9.5 + Math.random() * 1.5;
        } else {
            const u = Math.random() * 2 - 1;
            const theta = Math.random() * Math.PI * 2;
            const r = Math.sqrt(Math.max(0, 1 - u * u));
            dx = r * Math.cos(theta);
            dz = r * Math.sin(theta);
            dy = u;
            if (shell.kind === 'willow') {
                dy = u * 0.65 - 0.15;
                speed = 4.5 + Math.random() * 4.5;
            } else {
                speed = 7.5 + Math.random() * 8.5;
            }
        }
        velocities[i * 3] = dx * speed;
        velocities[i * 3 + 1] = dy * speed;
        velocities[i * 3 + 2] = dz * speed;

        if (shell.kind === 'willow') {
            color.copy(baseColor).lerp(accentA, 0.35 + Math.random() * 0.35);
        } else if (Math.random() < 0.22) {
            color.copy(Math.random() < 0.5 ? accentA : accentB);
        } else {
            color.copy(baseColor);
        }
        // Subtle per-particle brightness variation keeps the sphere from looking flat.
        const bright = 0.75 + Math.random() * 0.35;
        colors[i * 3] = color.r * bright;
        colors[i * 3 + 1] = color.g * bright;
        colors[i * 3 + 2] = color.b * bright;
    }

    return { positions, colors, velocities, count };
}

function createBurst(shell) {
    const { positions, colors, velocities, count } = fillBurstParticles(shell);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const material = new THREE.PointsMaterial({
        size: shell.kind === 'willow' ? 1.55 : 1.2,
        vertexColors: true,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        sizeAttenuation: true,
        fog: false
    });
    const points = new THREE.Points(geometry, material);
    points.position.set(shell.x, shell.apexY, shell.z);
    points.frustumCulled = false;
    shell.system.group.add(points);
    shell.burst = {
        points,
        geometry,
        material,
        positions,
        colors,
        baseColors: colors.slice(),
        velocities,
        count,
        age: 0,
        life: shell.kind === 'willow' ? 2.5 : 1.75,
        gravity: shell.kind === 'willow' ? 7.5 : 5.2,
        drag: shell.kind === 'willow' ? 0.75 : 0.95
    };
}

function removeBurst(shell) {
    if (!shell.burst) return;
    shell.system.group.remove(shell.burst.points);
    shell.burst.geometry.dispose();
    shell.burst.material.dispose();
    shell.burst = null;
}

function updateBurst(shell, dt) {
    const burst = shell.burst;
    burst.age += dt;
    const remaining = 1 - burst.age / burst.life;
    if (remaining <= 0) {
        removeBurst(shell);
        return;
    }
    const damp = Math.exp(-burst.drag * dt);
    const { positions, colors, baseColors, velocities, count, gravity } = burst;
    for (let i = 0; i < count; i++) {
        const ix = i * 3;
        const iy = ix + 1;
        const iz = ix + 2;
        velocities[ix] *= damp;
        velocities[iy] = (velocities[iy] - gravity * dt) * damp;
        velocities[iz] *= damp;
        positions[ix] += velocities[ix] * dt;
        positions[iy] += velocities[iy] * dt;
        positions[iz] += velocities[iz] * dt;
    }
    // Additive blending fades particles by darkening their vertex color to black.
    const fade = Math.pow(remaining, 1.45);
    for (let i = 0; i < count * 3; i++) {
        colors[i] = baseColors[i] * fade;
    }
    burst.geometry.attributes.position.needsUpdate = true;
    burst.geometry.attributes.color.needsUpdate = true;
}

function updateRocket(shell, elapsedSinceStart) {
    if (!shell.rocket) return;
    const progress = clamp(elapsedSinceStart / SHELL_ASCENT_SEC, 0, 1);
    const eased = 1 - (1 - progress) * (1 - progress);
    const y = shell.startY + (shell.apexY - shell.startY) * eased;
    const sway = Math.sin(progress * Math.PI) * 1.2 * shell.sway;
    shell.rocket.material.opacity = 0.65 + 0.35 * Math.sin(progress * Math.PI * 7);
    const posAttr = shell.rocket.geometry.attributes.position;
    posAttr.setXYZ(0, shell.x + sway, y, shell.z);
    posAttr.needsUpdate = true;

    if (progress >= 1) {
        removeRocket(shell);
        createBurst(shell);
        shell.exploded = true;
    }
}

/**
 * Launch a show of New Year fireworks over the bay near the given world anchor.
 * Coordinates follow world units: the bay lies west (negative X) of the promenade.
 */
export function launchFireworks(scene, options = {}) {
    if (!scene || typeof THREE === 'undefined') return 0;
    const system = ensureSystem(scene);
    const anchorX = Number.isFinite(Number(options.x)) ? Number(options.x) : 0;
    const anchorZ = Number.isFinite(Number(options.z)) ? Number(options.z) : 0;
    const shells = Math.max(1, Math.min(18, Number(options.shells) || 9));
    const duration = Math.max(1, Math.min(12, Number(options.duration) || 6.5));
    const centerZ = clamp(anchorZ, -110, 110);
    const launchBaseX = clamp(anchorX - 34, -95, -24);

    for (let i = 0; i < shells; i++) {
        const kindRoll = Math.random();
        const kind = kindRoll < 0.62 ? 'sphere' : (kindRoll < 0.82 ? 'ring' : 'willow');
        system.shells.push({
            system,
            delay: (i / shells) * duration + Math.random() * 0.35,
            elapsed: 0,
            kind,
            x: launchBaseX - Math.random() * 45,
            z: clamp(centerZ + randomRange(-55, 55), -140, 140),
            startY: 1.6,
            apexY: 24 + Math.random() * 20,
            sway: randomRange(-1, 1),
            ringTiltX: randomRange(-0.55, 0.55),
            ringTiltZ: randomRange(-0.55, 0.55),
            paletteHex: FIREWORK_PALETTE[Math.floor(Math.random() * FIREWORK_PALETTE.length)],
            started: false,
            exploded: false,
            rocket: null,
            burst: null
        });
    }
    return shells;
}

export function updateFireworks(scene, dt) {
    if (!scene || !fireworksSystem || fireworksSystem.scene !== scene) return;
    const system = fireworksSystem;
    const step = clamp(Number(dt) || 0, 0, MAX_UPDATE_DT);
    if (step <= 0) return;

    for (const shell of system.shells) {
        shell.elapsed += step;
        if (!shell.started) {
            if (shell.elapsed < shell.delay) continue;
            shell.started = true;
            shell.rocketElapsed = shell.elapsed - shell.delay;
            makeRocket(shell);
        }
        if (!shell.exploded) {
            shell.rocketElapsed += step;
            updateRocket(shell, shell.rocketElapsed);
            if (!shell.exploded) continue;
        }
        if (shell.burst) {
            updateBurst(shell, step);
        }
    }

    system.shells = system.shells.filter(shell => !(shell.exploded && !shell.burst));
    if (system.shells.length === 0) {
        disposeFireworks();
    }
}

export function disposeFireworks() {
    if (!fireworksSystem) return;
    const { scene, group, shells } = fireworksSystem;
    for (const shell of shells) {
        removeBurst(shell);
        removeRocket(shell);
    }
    if (scene) scene.remove(group);
    group.clear?.();
    fireworksSystem = null;
}

export function getActiveFireworkCount() {
    return fireworksSystem ? fireworksSystem.shells.length : 0;
}