import { PhysicsEngine } from './physics.js';

function mesh(parent, geometry, color, x, y, z, lit = false) {
    const material = lit ? new THREE.MeshBasicMaterial({ color }) : new THREE.MeshStandardMaterial({ color });
    const part = new THREE.Mesh(geometry, material);
    part.position.set(x, y, z);
    parent.add(part);
    return part;
}

export function dressOfficer(head, enabled) {
    if (!head?.children) return;
    for (const part of head.children) {
        if (part.name.startsWith('cap')) part.visible = !enabled;
    }
    let costume = head.getObjectByName('Santa');
    if (!costume && enabled) {
        costume = new THREE.Group();
        costume.name = 'Santa';
        head.add(costume);
        const ball = new THREE.SphereGeometry(1, 12, 8);
        const fluff = (x, y, z, w, h, d) =>
            mesh(costume, ball, 0xfffafa, x, y, z).scale.set(w, h, d);
        fluff(0, .24, 0, .47, .115, .46);
        const hat = mesh(costume, new THREE.ConeGeometry(.41, .65, 16), 0xdf1230, .09, .54, 0);
        hat.rotation.z = -.31;
        fluff(.22, .84, 0, .115, .115, .115);
        for (let i = -2; i <= 2; i++) {
            fluff(i * .105, -.24 + Math.abs(i) * .052, .282, .105, .24 - Math.abs(i) * .044, .095);
        }
    }
    if (costume) costume.visible = enabled;
}

function buildTree(root, plaza) {
    const tree = new THREE.Group();
    tree.name = 'christmas_tree';
    tree.position.set(plaza.x, .04, plaza.z);
    root.add(tree);
    mesh(tree, new THREE.CylinderGeometry(1.6, 2, 1.3, 16), 0x9d1835, 0, .65, 0);
    mesh(tree, new THREE.CylinderGeometry(2.03, 2.03, .16, 16), 0xffc440, 0, .42, 0);
    const bulbs = [];
    const ornaments = [];
    for (let tier = 0; tier < 6; tier++) {
        const r = 4.6 - tier * .64;
        const y = 1.25 + tier * 1.71;
        const height = tier === 5 ? 3.4 : 5;
        mesh(tree, new THREE.ConeGeometry(r, height, 24), tier % 2 ? 0x086147 : 0x074b39, 0, y + height / 2, 0);
        const count = Math.floor(13 * r);
        for (let i = 0; i < count; i++) {
            const a = i * Math.PI * 2 / count + tier;
            const dy = .55 + .26 * Math.cos(a * 6);
            const radius = r * (1 - dy / height) + .08;
            bulbs.push([radius * Math.cos(a), y + dy, radius * Math.sin(a)]);
            if (i % 4 === 0) ornaments.push([r * Math.cos(a), y, r * Math.sin(a)]);
        }
    }
    const colors = [0xff304c, 0xffce42, 0x53deff, 0xfff5db];
    function strand(points, size, material) {
        const batch = new THREE.InstancedMesh(new THREE.SphereGeometry(size, 10, 8), material, points.length);
        points.forEach(([x, y, z], i) => {
            batch.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, y, z));
            batch.setColorAt(i, new THREE.Color(colors[i % colors.length]));
        });
        tree.add(batch);
    }
    strand(ornaments, .225, new THREE.MeshStandardMaterial({ roughness: .24 }));
    const lights = new THREE.MeshBasicMaterial();
    strand(bulbs, .118, lights);
    const star = new THREE.Shape();
    for (let i = 0; i < 10; i++) {
        const a = i * Math.PI / 5;
        const r = i % 2 ? .46 : 1;
        const x = r * Math.sin(a), y = r * Math.cos(a);
        if (i === 0) star.moveTo(x, y);
        else star.lineTo(x, y);
    }
    star.closePath();
    const topper = mesh(tree, new THREE.ExtrudeGeometry(star, {
        depth: .18, bevelThickness: .07, bevelSize: .04, bevelSegments: 1
    }), 0xffda52, 0, 13.8, 0, true);
    return time => {
        lights.color.setScalar(.82 + .18 * Math.sin(time * 2.5));
        topper.rotation.y = time * .55;
    };
}

function buildSnow(root, terrain) {
    let seed = 1225;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const patches = [];
    for (const slab of terrain) {
        if (!['promenade', 'plaza', 'grass', 'sidewalk', 'road'].includes(slab.type)) continue;
        const top = slab.y + slab.height / 2;
        if (Math.abs(top) > .1) continue;
        for (let i = 0; i < slab.width * slab.depth / 115; i++) {
            const x = slab.x + (random() - .5) * (slab.width - 3);
            const z = slab.z + (random() - .5) * (slab.depth - 3);
            for (let j = 0; j < 4; j++) {
                patches.push(new THREE.Matrix4().makeScale(.45 + random(), .06, .4 + random())
                    .setPosition(x + random() - .5, top, z + random() - .5));
            }
        }
    }
    const drifts = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 9, 6),
        new THREE.MeshStandardMaterial({ color: 0xeaf6ff }), patches.length);
    patches.forEach((matrix, i) => drifts.setMatrixAt(i, matrix));
    root.add(drifts);

    const seeds = Float32Array.from({ length: 5400 }, () => random() * 50);
    const positions = new THREE.BufferAttribute(new Float32Array(seeds.length), 3);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', positions);
    const snow = new THREE.Points(geometry, new THREE.PointsMaterial({
        size: .085, transparent: true, opacity: .84, depthWrite: false
    }));
    snow.frustumCulled = false;
    root.add(snow);
    // Wrap in world coordinates so flakes don't follow the camera when driving.
    const wrap = (v, center) => v - 50 * Math.floor((v - center + 25) / 50);
    return (time, pos) => {
        for (let i = 0; i < seeds.length; i += 3) {
            const y = seeds[i + 1] - time * (1.2 + seeds[i] * .022);
            positions.setXYZ(i / 3, wrap(seeds[i] + time * .7 + .45 * Math.sin(time + seeds[i]), pos.x),
                y - 20 * Math.floor(y / 20), wrap(seeds[i + 2] + time * .25, pos.z));
        }
        positions.needsUpdate = true;
    };
}

let winter;
export function updateChristmas(enabled, scene, map, time, pos) {
    if (!enabled) {
        if (winter) {
            scene.remove(winter.root);
            winter.root.traverse(obj => {
                obj.geometry?.dispose();
                obj.material?.dispose();
                if (obj.isInstancedMesh) obj.dispose?.();
            });
            const index = PhysicsEngine.colliders.findIndex(c => c.id === 'christmas_tree');
            if (index >= 0) PhysicsEngine.colliders.splice(index, 1);
            winter = null;
        }
        return;
    }
    if (!winter) {
        const plaza = map.terrain.find(t => t.id === 'plaza_fountain');
        if (!plaza) return;
        const root = new THREE.Group();
        winter = { root, tree: buildTree(root, plaza), snow: buildSnow(root, map.terrain) };
        PhysicsEngine.addCircleCollider(plaza.x, plaza.z, 2, 14, false, 'Ёлка', 0, 'christmas_tree');
        scene.add(root);
    }
    winter.tree(time);
    winter.snow(time, pos);
}
