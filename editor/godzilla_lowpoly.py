"""Procedural low-poly Godzilla for Nabka (994 triangles, 5 flat materials, ~56 KB GLB).

Blender Z-up, front = -Y. Exported glTF is Y-up with the model facing +Z,
feet at y = 0, height 0.1057066 (scaled to 26 game units by World.buildGodzilla).

Regenerate static/models/godzilla.glb from the repository root:

    blender -b --factory-startup --python editor/godzilla_lowpoly.py -- static/models/godzilla.glb
"""
import bpy, bmesh, sys, math
from mathutils import Vector

OUT = sys.argv[sys.argv.index('--') + 1]

# ---------- palette (sRGB -> linear) ----------
def lin(c):
    c = c / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

def col(hexv):
    return (lin((hexv >> 16) & 255), lin((hexv >> 8) & 255), lin(hexv & 255), 1.0)

MAT_DEFS = [
    # name, base color, roughness, emissive (linear), metallic
    ("godzilla_hide",  col(0x3a4246), 0.86, (0.085, 0.095, 0.105), 0.0),
    ("godzilla_belly", col(0x4a5052), 0.84, (0.115, 0.125, 0.130), 0.0),
    ("godzilla_plates", col(0xbc5c6e), 0.70, (0.250, 0.072, 0.092), 0.0),
    ("godzilla_claw",  col(0xdcd6c2), 0.55, (0.220, 0.205, 0.175), 0.0),
    ("godzilla_eye",   col(0xffb020), 0.35, (1.0, 0.42, 0.02), 0.0),
]
HIDE, BELLY, PLATE, CLAW, EYE = range(5)

verts = []
faces = []
face_mats = []

def add_vert(p):
    verts.append((p[0], p[1], p[2]))
    return len(verts) - 1

def add_face(ids, mat):
    faces.append(tuple(ids))
    face_mats.append(mat)

def add_quad(a, b, c, d, mat):
    add_face((a, b, c, d), mat)

def add_tri(a, b, c, mat):
    add_face((a, b, c), mat)

def norm2(y, z):
    l = math.hypot(y, z)
    return (y / l, z / l) if l > 1e-9 else (0.0, 1.0)

def lerp(a, b, t):
    return a + (b - a) * t

# ---------- spine: tail tip -> hips -> chest -> neck ----------
# (y, z, half_width x, half_depth along normal)
SPINE = [
    (120.0, 7.5, 1.0, 1.0),
    (110.0, 9.0, 2.8, 2.6),
    (98.0, 11.0, 4.8, 4.3),
    (85.0, 14.0, 7.0, 6.3),
    (72.0, 18.0, 9.4, 8.2),
    (59.0, 23.0, 11.8, 10.0),
    (48.0, 28.5, 13.8, 11.4),
    (39.0, 34.5, 14.6, 12.0),
    (31.0, 40.5, 14.2, 12.2),   # hips
    (22.0, 46.5, 14.4, 12.4),
    (12.0, 54.0, 15.4, 13.0),
    (3.0, 62.0, 16.4, 13.6),    # chest
    (-4.0, 69.0, 15.0, 12.0),   # upper chest
    (-9.0, 74.5, 11.5, 9.4),    # shoulders
    (-13.0, 79.0, 9.6, 8.2),    # neck
    (-16.0, 82.5, 8.0, 7.0),    # neck top
]
SPINE_N = len(SPINE)
SPINE_TAN = []
for i in range(SPINE_N):
    a = SPINE[max(0, i - 1)]
    b = SPINE[min(SPINE_N - 1, i + 1)]
    SPINE_TAN.append(norm2(b[0] - a[0], b[1] - a[1]))

# build spine rings
RINGS = []
RING_SIN = []
RING_SIDES = 8
RING_PHASE = math.radians(22.5)
for i in range(SPINE_N):
    y, z, rx, rp = SPINE[i]
    ty, tz = SPINE_TAN[i]
    ny, nz = tz, -ty
    ids = []
    sins = []
    for k in range(RING_SIDES):
        a = RING_PHASE + k * 2.0 * math.pi / RING_SIDES
        cx = math.cos(a) * rx
        dn = math.sin(a) * rp
        ids.append(add_vert((cx, y + ny * dn, z + nz * dn)))
        sins.append(math.sin(a))
    RINGS.append(ids)
    RING_SIN.append(sins)

# tail tip cap
tip_y, tip_z, _, _ = SPINE[0]
ty, tz = SPINE_TAN[0]
tip = add_vert((0.0, tip_y + ty * 4.0, tip_z + tz * 4.0))
for k in range(RING_SIDES):
    add_tri(tip, RINGS[0][k], RINGS[0][(k + 1) % RING_SIDES], HIDE)

# spine segments (assign belly material to front/lower-facing faces)
for i in range(SPINE_N - 1):
    a = RINGS[i]
    b = RINGS[i + 1]
    for k in range(RING_SIDES):
        k2 = (k + 1) % RING_SIDES
        s = (RING_SIN[i][k] + RING_SIN[i][k2] + RING_SIN[i + 1][k] + RING_SIN[i + 1][k2]) / 4.0
        mat = BELLY if s < -0.55 else HIDE
        add_quad(a[k], a[k2], b[k2], b[k], mat)

# neck top cap (hidden inside head)
top = SPINE[-1]
neck_center = add_vert((0.0, top[0], top[1] + 0.5))
for k in range(RING_SIDES):
    add_tri(neck_center, RINGS[-1][k], RINGS[-1][(k + 1) % RING_SIDES], HIDE)

# ---------- limbs ----------
def vertical_rings(points, sides=6, phase=math.radians(30)):
    """points: [(x, y, z, rx, ry), ...] -> list of ring lists"""
    rings = []
    for (x, y, z, rx, ry) in points:
        ids = []
        for k in range(sides):
            a = phase + k * 2.0 * math.pi / sides
            ids.append(add_vert((x + math.cos(a) * rx, y + math.sin(a) * ry, z)))
        rings.append(ids)
    return rings

def bridge(rings, sides, mat_fn, close_top=False, close_bottom=False, cap_mat=None):
    for i in range(len(rings) - 1):
        a, b = rings[i], rings[i + 1]
        for k in range(sides):
            k2 = (k + 1) % sides
            add_quad(a[k], a[k2], b[k2], b[k], mat_fn(i, k))
    if close_top:
        r = rings[0]
        c = add_vert(tuple(sum(verts[v][j] for v in r) / sides for j in range(3)))
        for k in range(sides):
            add_tri(c, r[k], r[(k + 1) % sides], cap_mat)
    if close_bottom:
        r = rings[-1]
        c = add_vert(tuple(sum(verts[v][j] for v in r) / sides for j in range(3)))
        for k in range(sides):
            add_tri(c, r[k], r[(k + 1) % sides], cap_mat)

def pyramid(base_center, dir_tip, half_u, half_v, u_axis, v_axis, mat):
    """4-sided spike: 4 base corners + tip (base left open/hidden)."""
    bc = Vector(base_center)
    tipv = Vector(dir_tip)
    ua = Vector(u_axis) * half_u
    va = Vector(v_axis) * half_v
    c0 = add_vert(bc + ua + va)
    c1 = add_vert(bc - ua + va)
    c2 = add_vert(bc - ua - va)
    c3 = add_vert(bc + ua - va)
    t = add_vert(tipv)
    add_tri(c0, c1, t, mat)
    add_tri(c1, c2, t, mat)
    add_tri(c2, c3, t, mat)
    add_tri(c3, c0, t, mat)

for side in (-1.0, 1.0):
    # ---- leg ----
    sx = side
    leg_pts = [
        (sx * 8.4, 12.5, 44.5, 9.6, 10.6),
        (sx * 10.2, 4.5, 34.0, 8.9, 9.6),
        (sx * 11.2, -5.5, 24.5, 6.8, 7.6),
        (sx * 10.8, -0.5, 15.5, 5.8, 6.6),
        (sx * 10.4, 4.5, 8.0, 5.9, 6.6),
    ]
    leg_rings = vertical_rings(leg_pts, sides=6)
    bridge(leg_rings, 6, lambda i, k: HIDE)

    # ---- foot (wedge) ----
    x0 = sx * 10.4
    bl0 = add_vert((x0 - 6.4, -12.0, 0.0))
    br0 = add_vert((x0 + 6.2, -12.0, 0.0))
    br1 = add_vert((x0 + 5.4, 6.0, 0.0))
    bl1 = add_vert((x0 - 5.4, 6.0, 0.0))
    tl0 = add_vert((x0 - 4.4, -7.5, 8.5))
    tr0 = add_vert((x0 + 4.4, -7.5, 8.5))
    tr1 = add_vert((x0 + 4.6, 6.8, 11.0))
    tl1 = add_vert((x0 - 4.6, 6.8, 11.0))
    add_quad(bl0, br0, br1, bl1, HIDE)
    add_quad(bl0, tl0, tr0, br0, HIDE)
    add_quad(br0, tr0, tr1, br1, HIDE)
    add_quad(bl1, br1, tr1, tl1, HIDE)
    add_quad(bl0, bl1, tl1, tl0, HIDE)
    add_quad(tl0, tl1, tr1, tr0, HIDE)

    # three toes (bone claws pointing forward)
    for dx in (-4.2, 0.0, 4.2):
        tx = x0 + dx
        base_c = (tx, -10.8, 3.0)
        tip_p = (tx + dx * 0.18, -16.8, 0.7)
        pyramid(base_c, tip_p, 1.6, 1.8, (1, 0, 0), (0, 0, 1), CLAW)

    # ---- arm ----
    arm_pts = [
        (sx * 14.0, -5.0, 64.0, 6.8, 7.2),
        (sx * 17.6, -8.0, 53.0, 5.6, 6.0),
        (sx * 17.2, -19.0, 45.0, 4.8, 5.1),
        (sx * 16.4, -24.0, 40.5, 4.9, 5.1),
    ]
    arm_rings = vertical_rings(arm_pts, sides=6)
    bridge(arm_rings, 6, lambda i, k: HIDE)
    # hand cap so the wrist is closed
    r = arm_rings[-1]
    c = add_vert(tuple(sum(verts[v][j] for v in r) / 6.0 for j in range(3)))
    for k in range(6):
        add_tri(c, r[k], r[(k + 1) % 6], HIDE)

    # three hand claws pointing forward/down
    for dx in (-3.0, 0.0, 3.0):
        base_c = (sx * 16.4 + dx * 0.8, -25.4, 39.4)
        tip_p = (sx * 16.4 + dx * 1.2, -31.6, 34.2)
        pyramid(base_c, tip_p, 1.5, 1.6, (1, 0, 0), (0, 0.55, -0.8), CLAW)

# ---------- head ----------
def head_ring(y, cz, rx, rz, sides=6, phase=math.radians(30)):
    ids = []
    for k in range(sides):
        a = phase + k * 2.0 * math.pi / sides
        ids.append(add_vert((math.cos(a) * rx, y, cz + math.sin(a) * rz)))
    return ids

HB = head_ring(-15.5, 84.5, 6.8, 5.8)
HM = head_ring(-24.0, 85.8, 7.4, 5.4)   # brow
HS = head_ring(-32.0, 83.8, 5.6, 3.8)   # snout
HT = head_ring(-38.0, 82.2, 4.2, 2.8)   # tip
H6 = 6
for a, b in ((HB, HM), (HM, HS), (HS, HT)):
    for k in range(H6):
        k2 = (k + 1) % H6
        add_quad(a[k], a[k2], b[k2], b[k], HIDE)
# snout tip cap
c = add_vert((0.0, -40.2, 81.6))
for k in range(H6):
    add_tri(c, HT[k], HT[(k + 1) % H6], HIDE)

# lower jaw
JB = head_ring(-17.5, 80.0, 6.0, 3.1)
JM = head_ring(-27.0, 79.6, 4.9, 2.6)
JF = head_ring(-35.5, 80.0, 3.4, 1.8)
for a, b in ((JB, JM), (JM, JF)):
    for k in range(H6):
        k2 = (k + 1) % H6
        mat = BELLY if k in (4, 5, 0) else HIDE
        add_quad(a[k], a[k2], b[k2], b[k], mat)
c = add_vert((0.0, -37.5, 80.0))
for k in range(H6):
    add_tri(c, JF[k], JF[(k + 1) % H6], HIDE)

# teeth along upper jaw (small white spikes pointing down)
def tooth3(base_c, tip_p, half, mat=CLAW):
    base_c = Vector(base_c); tip_p = Vector(tip_p)
    a = add_vert((base_c.x - half, base_c.y + half * 0.7, base_c.z))
    b = add_vert((base_c.x + half, base_c.y + half * 0.7, base_c.z))
    c2 = add_vert((base_c.x, base_c.y - half, base_c.z))
    t = add_vert(tip_p)
    add_tri(a, b, t, mat)
    add_tri(b, c2, t, mat)
    add_tri(c2, a, t, mat)

for side in (-1.0, 1.0):
    for (ty, tx, tz, length) in [
        (-29.8, 5.3, 81.0, 2.8),
        (-33.2, 4.6, 80.2, 2.6),
        (-36.0, 3.8, 79.8, 2.2),
    ]:
        tooth3((side * tx, ty, tz), (side * (tx - 0.2), ty - 0.2, tz - length), 0.55)

# eyes (amber diamonds)
for side in (-1.0, 1.0):
    ec = Vector((side * 6.35, -26.5, 87.2))
    u = Vector((side * 0.45, -0.3, 0.15)) * 1.1
    v = Vector((side * 0.25, -0.35, 0.45)) * 0.8
    w = Vector((side * 0.4, 0.55, 0.25)) * 0.9
    top_i = add_vert(ec + Vector((0, 0, 0.85)))
    bot_i = add_vert(ec - Vector((0, 0, 0.75)))
    ring = [add_vert(ec + u), add_vert(ec + v), add_vert(ec - u), add_vert(ec - v)]
    for k in range(4):
        k2 = (k + 1) % 4
        add_tri(ring[k], ring[k2], top_i, EYE)
        add_tri(ring[k2], ring[k], bot_i, EYE)

# brow ridges (dark wedges over the eyes)
for side in (-1.0, 1.0):
    b0 = (side * 3.4, -24.5, 88.8)
    b1 = (side * 7.5, -23.5, 89.6)
    b2 = (side * 7.2, -29.0, 88.0)
    b3 = (side * 3.8, -28.4, 87.4)
    t0 = (side * 6.2, -26.0, 91.8)
    t1 = (side * 6.2, -29.2, 90.6)
    v0 = add_vert(b0); v1 = add_vert(b1); v2 = add_vert(b2); v3 = add_vert(b3)
    vt0 = add_vert(t0); vt1 = add_vert(t1)
    add_tri(v0, v1, vt0, HIDE)
    add_quad(v1, v2, vt1, vt0, HIDE)
    add_tri(v2, v3, vt1, HIDE)
    add_quad(v3, v0, vt0, vt1, HIDE)

# ---------- dorsal plates along the back and tail ----------
def spine_at(t):
    """t in [0, SPINE_N-1] (0 = tail tip, N-1 = neck top)"""
    i = int(math.floor(t))
    i = max(0, min(SPINE_N - 2, i))
    f = t - i
    a, b = SPINE[i], SPINE[i + 1]
    y = lerp(a[0], b[0], f)
    z = lerp(a[1], b[1], f)
    rx = lerp(a[2], b[2], f)
    rp = lerp(a[3], b[3], f)
    ty, tz = norm2(b[0] - a[0], b[1] - a[1])
    return y, z, rx, rp, ty, tz

def add_fin(base_y, base_z, rp, ty, tz, x_off, height, base_len, thick, lean, mat, shape='jagged'):
    ny, nz = tz, -ty  # outward dorsal normal
    by = base_y + ny * rp * 0.86
    bz = base_z + nz * rp * 0.86
    if shape == 'jagged':
        # maple-leaf-like fin: front shoulder, notch, tall leaning tip, back spike
        pts = [
            (base_len * 0.50, 0.0),
            (base_len * 0.24 - height * 0.10 * lean, height * 0.40),
            (base_len * 0.02 - height * 0.18 * lean, height * 0.56),
            (-base_len * 0.10 - height * 0.42 * lean, height),
            (-base_len * 0.38 - height * 0.12 * lean, height * 0.46),
            (-base_len * 0.50, 0.0),
        ]
    else:
        # smaller side spike
        pts = [
            (base_len * 0.50, 0.0),
            (-base_len * 0.12 - height * 0.42 * lean, height),
            (-base_len * 0.50, 0.0),
        ]
    left = []
    right = []
    for (s, h) in pts:
        py = by + ty * s + ny * h
        pz = bz + tz * s + nz * h
        left.append(add_vert((x_off - thick * 0.5, py, pz)))
        right.append(add_vert((x_off + thick * 0.5, py, pz)))
    # fan cap from a point just inside the base
    fan_l = add_vert((x_off - thick * 0.5, by + ny * height * 0.06, bz + nz * height * 0.06))
    fan_r = add_vert((x_off + thick * 0.5, by + ny * height * 0.06, bz + nz * height * 0.06))
    npts = len(pts)
    for i in range(npts):
        j = (i + 1) % npts
        add_tri(fan_l, left[i], left[j], mat)
        add_tri(fan_r, right[j], right[i], mat)
    # rim quads along the outer edges (skip base edge hidden in body)
    for i in range(1, npts - 1):
        add_quad(left[i], left[i + 1], right[i + 1], right[i], mat)

# center row from neck to tail
CENTER_T = [14.2, 13.6, 12.9, 12.1, 11.2, 10.25, 9.25, 8.2, 7.1, 5.95, 4.8, 3.6]
CENTER_H = [9.5, 14.5, 18.5, 21.0, 19.5, 17.0, 13.8, 10.8, 8.0, 5.6, 3.6, 2.0]
CENTER_L = [5.6, 6.8, 7.6, 7.8, 7.6, 7.2, 6.8, 6.4, 6.0, 5.6, 5.0, 4.2]
for t, h, bl in zip(CENTER_T, CENTER_H, CENTER_L):
    y, z, rx, rp, ty, tz = spine_at(t)
    add_fin(y, z, rp, ty, tz, 0.0, h, bl, thick=max(0.7, h * 0.07), lean=0.55, mat=PLATE, shape='jagged')

# flanking rows (smaller, offset to the sides)
SIDE_T = [13.7, 12.95, 12.1, 11.15, 10.15, 9.1, 8.0, 6.85]
SIDE_H = [8.5, 11.5, 13.0, 12.2, 10.5, 8.4, 6.3, 4.4]
SIDE_L = [4.6, 5.2, 5.6, 5.6, 5.4, 5.2, 5.0, 4.6]
for t, h, bl in zip(SIDE_T, SIDE_H, SIDE_L):
    y, z, rx, rp, ty, tz = spine_at(t)
    for side in (-1.0, 1.0):
        add_fin(y, z, rp, ty, tz, side * rx * 0.56, h, bl, thick=max(0.55, h * 0.06), lean=0.55, mat=PLATE, shape='spike')

# ---------- normalize to original glb transform ----------
TARGET_H = 0.1057066023349762
min_v = [min(v[i] for v in verts) for i in range(3)]
max_v = [max(v[i] for v in verts) for i in range(3)]
raw_h = max_v[2] - min_v[2]
scale = TARGET_H / raw_h
cx = (min_v[0] + max_v[0]) * 0.5
for i in range(len(verts)):
    x, y, z = verts[i]
    verts[i] = ((x - cx) * scale, y * scale, (z - min_v[2]) * scale)

# ---------- build Blender mesh ----------
bpy.ops.wm.read_factory_settings(use_empty=True)
mesh = bpy.data.meshes.new("godzillaBody")
mesh.from_pydata(verts, [], faces)
mesh.validate(verbose=False)
mesh.update()

for name, rgba, rough, emis, metal in MAT_DEFS:
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = rgba
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    # emission color + strength (<=1 keeps emissiveFactor exact in glTF)
    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (emis[0], emis[1], emis[2], 1.0)
        bsdf.inputs["Emission Strength"].default_value = 1.0
    elif "Emission" in bsdf.inputs:
        bsdf.inputs["Emission"].default_value = (emis[0], emis[1], emis[2], 1.0)
        bsdf.inputs["Emission Strength"].default_value = 1.0
    mat.diffuse_color = rgba
    mesh.materials.append(mat)

for poly, mi in zip(mesh.polygons, face_mats):
    poly.material_index = mi
    poly.use_smooth = False

bm = bmesh.new()
bm.from_mesh(mesh)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(mesh)
bm.free()
mesh.update()

body = bpy.data.objects.new("godzillaBody", mesh)
bpy.context.collection.objects.link(body)
root = bpy.data.objects.new("godzilla", None)
bpy.context.collection.objects.link(root)
body.parent = root

# stats
mesh.calc_loop_triangles()
print("GENERATED tris", len(mesh.loop_triangles), "faces", len(mesh.polygons), "verts", len(mesh.vertices),
      "bbox", tuple(round(x, 5) for x in (max_v[0] - min_v[0], max_v[1] - min_v[1], raw_h)),
      "scaled_size", (round((max_v[0] - min_v[0]) * scale, 5), round((max_v[1] - min_v[1]) * scale, 5), round(TARGET_H, 5)))

bpy.ops.export_scene.gltf(
    filepath=OUT,
    export_format='GLB',
    export_yup=True,
    export_apply=True,
    export_materials='EXPORT',
    export_normals=True,
    export_texcoords=False,
    export_extras=True,
)
print("EXPORTED", OUT)