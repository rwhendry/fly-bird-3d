"""Build the Swift Home game assets in Blender (headless).

Usage:
  blender -b --python build_assets.py -- <out_dir> [asset ...]

Each asset is exported as <out_dir>/<name>.glb and a preview render <out_dir>/<name>.png.
Coordinates: Blender +Y is "forward" (becomes three.js -Z), Z is up, X is right.
"""
import bpy, bmesh, math, random, sys, os
from mathutils import Vector, Matrix, noise

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0] if argv else "out")
ONLY = set(argv[1:])
os.makedirs(OUT, exist_ok=True)


# ---------------------------------------------------------------- helpers
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def lin(h):
    h = h.lstrip("#")
    out = []
    for i in (0, 2, 4):
        c = int(h[i:i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return tuple(out)


_mats = {}


def mat(name, hexc, rough=0.92, metal=0.0, emit=None, strength=1.0):
    key = (name, hexc, emit)
    if key in _mats and _mats[key].name in bpy.data.materials:
        return _mats[key]
    m = bpy.data.materials.new(name)
    try:
        if not m.node_tree:
            m.use_nodes = True
    except Exception:
        pass
    b = m.node_tree.nodes.get("Principled BSDF")
    b.inputs["Base Color"].default_value = (*lin(hexc), 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emit:
        b.inputs["Emission Color"].default_value = (*lin(emit), 1)
        b.inputs["Emission Strength"].default_value = strength
    m.diffuse_color = (*lin(emit or hexc), 1)
    _mats[key] = m
    return m


def make_obj(name, bm, mats, parent=None, loc=(0, 0, 0)):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = False
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    for m in mats:
        me.materials.append(m)
    ob.location = loc
    if parent:
        ob.parent = parent
    return ob


def tm(loc=(0, 0, 0), scale=(1, 1, 1), rot=None):
    m = Matrix.Translation(Vector(loc))
    if rot:
        m = m @ rot
    return m @ Matrix.Diagonal((*scale, 1))


def setmat(faces, idx):
    for f in faces:
        f.material_index = idx


def new_faces_since(bm, n):
    bm.faces.ensure_lookup_table()
    return [bm.faces[i] for i in range(n, len(bm.faces))]


def sphere(bm, loc, scale, u=10, v=7, m=0):
    n = len(bm.faces)
    bmesh.ops.create_uvsphere(bm, u_segments=u, v_segments=v, radius=1, matrix=tm(loc, scale))
    fs = new_faces_since(bm, n)
    setmat(fs, m)
    return fs


def cone(bm, loc, r1, r2, depth, segs=8, m=0, rot=None, cap=True):
    n = len(bm.faces)
    bmesh.ops.create_cone(bm, cap_ends=cap, cap_tris=False, segments=segs, radius1=r1, radius2=r2,
                          depth=depth, matrix=tm(loc, rot=rot))
    fs = new_faces_since(bm, n)
    setmat(fs, m)
    return fs


def box(bm, loc, size, m=0, rot=None):
    n = len(bm.faces)
    bmesh.ops.create_cube(bm, size=1, matrix=tm(loc, size, rot))
    fs = new_faces_since(bm, n)
    setmat(fs, m)
    return fs


def prism(bm, pts, z0, z1, m=0):
    top = [bm.verts.new((x, y, z1)) for x, y in pts]
    bot = [bm.verts.new((x, y, z0)) for x, y in pts]
    fs = [bm.faces.new(top), bm.faces.new(list(reversed(bot)))]
    k = len(pts)
    for i in range(k):
        j = (i + 1) % k
        fs.append(bm.faces.new([bot[i], bot[j], top[j], top[i]]))
    setmat(fs, m)
    return fs


def ring(bm, radius, tube, segs, tsegs, m=0, jitter=0.0, y=0.0, squash=1.0, rng=None):
    """Torus around the Y axis (lying in the XZ plane), centred on (0, y, 0)."""
    rng = rng or random
    rows = []
    for i in range(segs):
        a = 2 * math.pi * i / segs
        row = []
        for j in range(tsegs):
            b = 2 * math.pi * j / tsegs
            rr = radius + tube * math.cos(b)
            p = Vector((rr * math.cos(a), y + tube * math.sin(b) * squash, rr * math.sin(a)))
            if jitter:
                p += Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-1, 1))) * jitter
            row.append(bm.verts.new(p))
        rows.append(row)
    fs = []
    for i in range(segs):
        for j in range(tsegs):
            a, b = rows[i][j], rows[(i + 1) % segs][j]
            c, d = rows[(i + 1) % segs][(j + 1) % tsegs], rows[i][(j + 1) % tsegs]
            fs.append(bm.faces.new([a, b, c, d]))
    setmat(fs, m)
    return fs


def fbm(x, y, z, oct=3):
    v, amp, f = 0.0, 1.0, 1.0
    for _ in range(oct):
        v += amp * noise.noise(Vector((x * f, y * f, z * f)))
        amp *= 0.5
        f *= 2.1
    return v


def finish(bm):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)


# ---------------------------------------------------------------- preview + export
def render_preview(name, cam_loc, target, lens=50, size=(720, 540), world="#9db4c6"):
    sc = bpy.context.scene
    sc.render.engine = "BLENDER_WORKBENCH"
    sh = sc.display.shading
    sh.light = "STUDIO"
    sh.color_type = "MATERIAL"
    sh.show_shadows = True
    sh.show_cavity = True
    sh.cavity_type = "BOTH"
    sh.background_type = "VIEWPORT"
    sh.background_color = lin(world)
    sc.render.resolution_x, sc.render.resolution_y = size
    sc.render.film_transparent = False
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    sc.collection.objects.link(cam)
    cam.data.lens = lens
    cam.location = cam_loc
    d = Vector(target) - Vector(cam_loc)
    cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    sc.camera = cam
    sc.render.filepath = os.path.join(OUT, name + ".png")
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam)


def export(name):
    bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, name + ".glb"), export_format="GLB",
                              export_apply=True, export_yup=True, use_selection=False)


# ================================================================ assets
def build_bird():
    """Kit, a young swift with a red scarf. Wings are separate objects pivoting at the shoulder."""
    root = bpy.data.objects.new("bird", None)
    bpy.context.scene.collection.objects.link(root)
    M = [mat("plumage", "#3d63a8", 0.8), mat("belly", "#f4e9d8"), mat("beak", "#f3a43a", 0.6),
         mat("eye", "#0e1119", 0.25), mat("glint", "#ffffff", 0.2), mat("scarf", "#e8513a", 0.8),
         mat("wingtip", "#243b6e", 0.85), mat("cheek", "#f28e7e"), mat("wing", "#3459a0", 0.8)]

    bm = bmesh.new()
    body = sphere(bm, (0, 0, 0), (0.3, 0.7, 0.28), 12, 8, 0)
    head = sphere(bm, (0, 0.6, 0.12), (0.31, 0.3, 0.29), 14, 9, 0)
    for f in body + head:
        c = f.calc_center_median()
        if c.z < -0.07 or (c.y > 0.7 and c.z < 0.06):
            f.material_index = 1
    cone(bm, (0, 0.95, 0.07), 0.08, 0.0, 0.2, 6, 2, rot=Matrix.Rotation(-math.pi / 2, 4, "X"))
    for s in (-1, 1):
        sphere(bm, (s * 0.2, 0.76, 0.18), (0.085, 0.07, 0.095), 10, 7, 3)
        sphere(bm, (s * 0.255, 0.8, 0.22), (0.028, 0.025, 0.028), 6, 4, 4)
        sphere(bm, (s * 0.235, 0.7, 0.04), (0.06, 0.035, 0.04), 6, 4, 7)
        pts = [(s * 0.06, -0.52), (s * 0.34, -1.3), (s * 0.22, -1.33), (s * 0.0, -0.8)]
        if s < 0:
            pts.reverse()
        prism(bm, pts, -0.03, 0.015, 6)
    finish(bm)
    make_obj("body", bm, M, root)

    bm = bmesh.new()
    rng = random.Random(3)
    fs = ring(bm, 0.27, 0.065, 14, 5, 5, 0.008, rng=rng)
    for v in {v for f in fs for v in f.verts}:
        v.co = Vector((v.co.x, v.co.y + 0.4, v.co.z * 0.92 + 0.07))
    finish(bm)
    make_obj("scarf", bm, M, root)

    # scarf tail lies along the back; the game flutters it
    bm = bmesh.new()
    pts = [(0.07, 0.0), (-0.07, 0.0), (-0.13, -0.62), (-0.03, -0.55), (0.02, -0.7), (0.06, -0.12)]
    prism(bm, pts, -0.02, 0.02, 5)
    finish(bm)
    make_obj("scarf_tail", bm, M, root, loc=(0.05, 0.36, 0.33))

    # crescent wings with a feathered trailing edge
    lead = [(0.0, 0.2), (0.45, 0.27), (0.95, 0.16), (1.4, -0.1), (1.85, -0.5)]
    trail = [(1.68, -0.52), (1.6, -0.42), (1.42, -0.46), (1.3, -0.34), (1.12, -0.38), (1.0, -0.27),
             (0.8, -0.31), (0.68, -0.21), (0.46, -0.26), (0.32, -0.18), (0.0, -0.24)]
    tipr = [(1.05, 0.12), (1.4, -0.1), (1.85, -0.5), (1.68, -0.52), (1.6, -0.42), (1.42, -0.46),
            (1.3, -0.34), (1.12, -0.38), (1.0, -0.27)]
    for side, nm in ((-1, "wing_L"), (1, "wing_R")):
        bm = bmesh.new()
        pts = [(side * x, y) for x, y in lead + trail]
        if side < 0:
            pts.reverse()
        prism(bm, pts, -0.03, 0.03, 8)
        tip = [(side * x, y) for x, y in tipr]
        if side < 0:
            tip.reverse()
        prism(bm, tip, -0.034, 0.034, 6)
        # thin the tips: pull outer vertices toward z=0
        for v in bm.verts:
            t = min(1, abs(v.co.x) / 1.85)
            v.co.z *= (1 - 0.6 * t)
        finish(bm)
        make_obj(nm, bm, M, root, loc=(side * 0.2, 0.12, 0.08))
    return root


def slab_grid(bm, x0, x1, z0, z1, cell, hole_r, disp, jitter, mat_fn, y=0.0, cellz=None, snap_r=0.0):
    cellz = cellz or cell
    nx, nz = int(round((x1 - x0) / cell)), int(round((z1 - z0) / cellz))
    vs = {}

    def skipped(i, k):
        if not (0 <= i < nx and 0 <= k < nz):
            return False
        return math.hypot(x0 + (i + 0.5) * cell, z0 + (k + 0.5) * cellz) < hole_r

    def V(i, k):
        if (i, k) not in vs:
            x, z = x0 + i * cell, z0 + k * cellz
            edge = i in (0, nx) or k in (0, nz)
            on_hole = any(skipped(i + di, k + dk) for di in (-1, 0) for dk in (-1, 0))
            jx = 0 if edge or on_hole else random.uniform(-jitter, jitter)
            jz = 0 if edge or on_hole else random.uniform(-jitter, jitter)
            x, z = x + jx, z + jz
            r = math.hypot(x, z)
            if snap_r and on_hole and r > 1e-6:
                x, z = x / r * snap_r, z / r * snap_r
            vs[(i, k)] = bm.verts.new((x, y + disp(x, z), z))
        return vs[(i, k)]

    fs = []
    for i in range(nx):
        for k in range(nz):
            cx, cz = x0 + (i + 0.5) * cell, z0 + (k + 0.5) * cellz
            if skipped(i, k):
                continue
            f = bm.faces.new([V(i, k), V(i + 1, k), V(i + 1, k + 1), V(i, k + 1)])
            f.normal_update()
            f.material_index = mat_fn(f, cx, cz)
            fs.append(f)
    return fs


def build_gate_rock():
    """Chapter I: a sandstone sea wall with a natural round arch. Hole radius = 1 at the origin."""
    random.seed(11)
    M = [mat("sand_a", "#d8a274"), mat("sand_b", "#c68862"), mat("sand_c", "#ad7355"),
         mat("moss", "#86a65a"), mat("rim", "#a06b52"), mat("kelp", "#5d7d3e"),
         mat("nest", "#8a6a44"), mat("egg", "#cfe3ea")]

    def disp(x, z):
        r = math.hypot(x, z)
        rough = -(fbm(x * 0.16, z * 0.16, 0.5) * 1.4)
        t = min(1.0, max(0.0, (r - 1.75) / 1.6))
        t = t * t * (3 - 2 * t)
        return -0.2 + (rough + 0.2) * t

    def mf(f, cx, cz):
        if f.normal.z > 0.42:
            return 3
        return int(math.floor((cz + fbm(cx * 0.08, 1.3, 2) * 2.0) / 2.4)) % 3

    bm = bmesh.new()
    slab_grid(bm, -18, 18, -12, 16.5, 1.5, 1.3, disp, 0.32, mf, snap_r=1.72)
    rng = random.Random(4)
    fs = ring(bm, 1.42, 0.46, 24, 7, 4, 0.09, y=-0.2, squash=1.5, rng=rng)
    for f in fs:
        f.normal_update()
    finish(bm)
    for f in bm.faces:
        if f.material_index == 4 and f.normal.z > 0.5:
            f.material_index = 3
    # kelp hanging under the arch
    for i in range(6):
        a = math.pi * (1.22 + 0.56 * i / 5)
        x, z = 1.6 * math.cos(a), 1.6 * math.sin(a)
        ln = 0.8 + rng.random() * 0.7
        cone(bm, (x, -0.55, z - ln / 2), 0.09, 0.015, ln, 5, 5)
    # a nest with two eggs on top of the arch: other birds live here too
    cone(bm, (0.55, -0.6, 2.05), 0.38, 0.24, 0.22, 9, 6)
    for dx in (-0.08, 0.1):
        sphere(bm, (0.55 + dx, -0.6, 2.2), (0.09, 0.08, 0.11), 7, 5, 7)
    finish(bm)
    make_obj("gate_rock", bm, M)


def build_gate_ruin():
    """Chapter II: a drowned townhouse facade with a round window, shutters and a lantern."""
    random.seed(21)
    M = [mat("mortar", "#4c3f45"), mat("brick_a", "#b8604a"), mat("brick_b", "#a14f40"),
         mat("brick_c", "#c97b5e"), mat("stone", "#cbbfae"), mat("stone_d", "#a59a8b"),
         mat("ivy", "#4f7a45"), mat("shutter", "#3f6c78"), mat("lamp", "#ffcf7a", emit="#ffb24a", strength=4.0),
         mat("iron", "#2a2a30", 0.6, 0.4), mat("plaster", "#e0d1bb"), mat("glass", "#1c2a3a", 0.3)]
    bm = bmesh.new()
    # mortar backing
    slab_grid(bm, -16, 16, -10, 14, 2.0, 1.5, lambda x, z: 0.06, 0.0, lambda f, cx, cz: 0, snap_r=1.4)
    # bricks (front faces only, staggered)
    bw, bh = 0.9, 0.42
    row = 0
    z = -10.0
    while z < 14:
        off = (bw / 2 + 0.03) if row % 2 else 0
        x = -16.0 + off
        while x < 16:
            cx, cz = x + bw / 2, z + bh / 2
            if math.hypot(cx, cz) > 1.45:
                y = -random.uniform(0.02, 0.09)
                v = [bm.verts.new((x, y, z)), bm.verts.new((x + bw, y, z)),
                     bm.verts.new((x + bw, y, z + bh)), bm.verts.new((x, y, z + bh))]
                f = bm.faces.new(v)
                r = random.random()
                f.material_index = 1 if r < 0.45 else 2 if r < 0.8 else 3
                # plaster patches
                if fbm(cx * 0.18, cz * 0.18, 7) > 0.35:
                    f.material_index = 10
            x += bw + 0.06
        z += bh + 0.06
        row += 1
    # stone window ring made of wedge blocks
    n = 14
    for i in range(n):
        a0, a1 = 2 * math.pi * i / n + 0.02, 2 * math.pi * (i + 1) / n - 0.02
        pts = []
        for a in (a0, a1):
            pts.append((1.0 * math.cos(a), 1.0 * math.sin(a)))
        for a in (a1, a0):
            pts.append((1.5 * math.cos(a), 1.5 * math.sin(a)))
        fs = []
        top = [bm.verts.new((x, -0.35, z)) for x, z in pts]
        bot = [bm.verts.new((x, 0.25, z)) for x, z in pts]
        fs.append(bm.faces.new(top))
        fs.append(bm.faces.new(list(reversed(bot))))
        for j in range(4):
            k = (j + 1) % 4
            fs.append(bm.faces.new([bot[j], bot[k], top[k], top[j]]))
        setmat(fs, 4 if i % 2 else 5)
    # keystone
    box(bm, (0, -0.42, 1.55), (0.38, 0.3, 0.5), 4)
    # sill + flower box
    box(bm, (0, -0.5, -1.62), (2.2, 0.5, 0.18), 5)
    box(bm, (0, -0.65, -1.85), (1.6, 0.45, 0.32), 7)
    for i in range(6):
        sphere(bm, (-0.65 + i * 0.26, -0.7, -1.62), (0.14, 0.14, 0.12), 6, 4, 6)
    # shutters either side
    for s in (-1, 1):
        box(bm, (s * 2.15, -0.12, 0), (0.75, 0.08, 2.4), 7)
        for k in range(5):
            box(bm, (s * 2.15, -0.18, -0.9 + k * 0.45), (0.6, 0.04, 0.08), 9)
    # lantern on an iron bracket above the window
    box(bm, (0.0, -0.55, 2.3), (0.08, 1.0, 0.08), 9)
    box(bm, (0.0, -1.0, 2.05), (0.04, 0.04, 0.5), 9)
    box(bm, (0.0, -1.0, 1.65), (0.32, 0.32, 0.42), 8)
    cone(bm, (0.0, -1.0, 1.95), 0.26, 0.02, 0.22, 4, 9)
    # ivy cascading down one side
    rng = random.Random(5)
    for i in range(40):
        x = -3.2 + rng.gauss(0, 0.5)
        z = 3.5 - rng.random() * 5.5
        sphere(bm, (x, -0.12, z), (0.22, 0.1, 0.2), 6, 4, 6)
    # decorative dark windows further out
    for (x, z) in [(-6.5, 3.0), (6.5, 3.0), (-6.5, -3.0), (6.5, -3.0), (0, 6.0), (-6.5, 9), (6.5, 9)]:
        box(bm, (x, -0.05, z), (1.3, 0.12, 1.9), 11)
        box(bm, (x, -0.12, z - 1.05), (1.6, 0.2, 0.16), 5)
    finish(bm)
    make_obj("gate_ruin", bm, M)


def build_gate_hull():
    """Chapter III: the side of a wrecked ship with a brass porthole glowing from inside."""
    random.seed(31)
    M = [mat("tar", "#1e1716"), mat("wood_a", "#6b4a36"), mat("wood_b", "#5a3d2e"), mat("wood_c", "#7d5940"),
         mat("brass", "#c9a24a", 0.35, 0.8), mat("glow", "#ffd98a", emit="#ffbe5c", strength=5.0),
         mat("barnacle", "#c7c2b0"), mat("rope", "#b99868"), mat("paint", "#9b3b30")]
    bm = bmesh.new()
    slab_grid(bm, -16, 16, -10, 14, 2.0, 1.5, lambda x, z: 0.1, 0.0, lambda f, cx, cz: 0, snap_r=1.3)
    ph = 0.55
    z = -10.0
    row = 0
    while z < 14:
        x = -16.0 + random.uniform(-2, 0)
        while x < 16:
            ln = random.uniform(2.5, 5.5)
            x1 = min(x + ln, 16)
            # split around the porthole
            segs = []
            if abs(z + ph / 2) < 1.5 and x < 1.5 and x1 > -1.5:
                half = math.sqrt(max(0.0, 1.5 ** 2 - (z + ph / 2) ** 2)) if abs(z + ph / 2) < 1.5 else 0
                if x < -half:
                    segs.append((x, -half))
                if x1 > half:
                    segs.append((half, x1))
            else:
                segs.append((x, x1))
            y = -random.uniform(0.0, 0.08)
            mi = 8 if row in (14, 15) else random.choice([1, 1, 2, 3])
            for a, b in segs:
                v = [bm.verts.new((a + 0.03, y, z + 0.03)), bm.verts.new((b - 0.03, y, z + 0.03)),
                     bm.verts.new((b - 0.03, y - 0.04, z + ph - 0.03)), bm.verts.new((a + 0.03, y - 0.04, z + ph - 0.03))]
                f = bm.faces.new(v)
                f.material_index = mi
            x = x1 + 0.05
        z += ph
        row += 1
    rng = random.Random(6)
    ring(bm, 1.22, 0.24, 28, 8, 4, 0.0, y=-0.15, squash=1.0, rng=rng)
    ring(bm, 1.03, 0.06, 28, 5, 5, 0.0, y=-0.05, rng=rng)
    for i in range(10):
        a = 2 * math.pi * i / 10
        sphere(bm, (1.5 * math.cos(a), -0.36, 1.5 * math.sin(a)), (0.07, 0.07, 0.07), 6, 4, 4)
    # barnacles low on the hull
    for i in range(70):
        x, z = rng.uniform(-9, 9), rng.uniform(-9, -2.2)
        if math.hypot(x, z) > 1.8:
            sphere(bm, (x, -0.1, z), (rng.uniform(0.06, 0.16),) * 3, 5, 3, 6)
    # a hanging rope ladder to one side
    for s in (-2.6, -1.9):
        box(bm, (s, -0.25, 1.0), (0.06, 0.06, 6.0), 7)
    for k in range(10):
        box(bm, (-2.25, -0.27, -1.6 + k * 0.55), (0.8, 0.07, 0.07), 7)
    finish(bm)
    make_obj("gate_hull", bm, M)


def build_sea_stack():
    random.seed(41)
    M = [mat("sand_a", "#d29a72"), mat("sand_b", "#b97d5d"), mat("sand_c", "#9a654f"), mat("moss", "#7a9a52"),
         mat("nest", "#8a6a44")]
    bm = bmesh.new()
    segs, rows, h = 9, 10, 12.0
    rings = []
    for k in range(rows + 1):
        z = -2 + h * k / rows
        r = 2.3 - 1.1 * (k / rows) + 0.25 * math.sin(k * 1.7)
        row = []
        for i in range(segs):
            a = 2 * math.pi * i / segs + k * 0.12
            rr = r * (1 + 0.18 * fbm(math.cos(a), math.sin(a), z * 0.3))
            row.append(bm.verts.new((rr * math.cos(a), rr * math.sin(a), z + random.uniform(-0.2, 0.2))))
        rings.append(row)
    for k in range(rows):
        for i in range(segs):
            j = (i + 1) % segs
            f = bm.faces.new([rings[k][i], rings[k][j], rings[k + 1][j], rings[k + 1][i]])
            f.material_index = (k // 2) % 3
    cap = bm.faces.new(list(reversed(rings[-1])))
    cap.material_index = 3
    for i in range(5):
        a = 2 * math.pi * i / 5
        cone(bm, (0.7 * math.cos(a), 0.7 * math.sin(a), h - 1.8), 0.3, 0.0, 0.6, 4, 3)
    finish(bm)
    return make_obj("sea_stack", bm, M)


def build_ruin_tower():
    random.seed(51)
    M = [mat("stone", "#cbbfae"), mat("stone_d", "#a59a8b"), mat("dark", "#1f2630"), mat("roof", "#7a3f36"),
         mat("ivy", "#4f7a45"), mat("bell", "#c9a24a", 0.35, 0.8)]
    bm = bmesh.new()
    w, h = 2.6, 11.0
    # tower walls as stacked blocks for a hand-built look
    z = -2.0
    k = 0
    while z < h:
        bh = 0.9
        jag = z > h - 2.5
        for s in range(4):
            rot = Matrix.Rotation(s * math.pi / 2, 4, "Z")
            if jag and random.random() < 0.45:
                continue
            p = rot @ Vector((0, -w / 2, 0))
            box(bm, (p.x, p.y, z + bh / 2), (w + 0.12 if s % 2 == 0 else 0.3, 0.3 if s % 2 == 0 else w + 0.12, bh - 0.04),
                (k + s) % 2, None)
        z += bh
        k += 1
    # arched openings (dark insets) on each face
    for s in range(4):
        rot = Matrix.Rotation(s * math.pi / 2, 4, "Z")
        for zz in (2.5, 6.5):
            p = rot @ Vector((0, -w / 2 - 0.17, zz))
            box(bm, tuple(p), (0.8 if s % 2 == 0 else 0.06, 0.06 if s % 2 == 0 else 0.8, 1.6), 2)
    # a bell hanging in the broken belfry
    cone(bm, (0, 0, h - 2.2), 0.5, 0.25, 0.7, 10, 5)
    box(bm, (0, 0, h - 1.6), (w, 0.15, 0.15), 1)
    rng = random.Random(8)
    for i in range(30):
        s = rng.choice((-1, 1))
        sphere(bm, (s * (w / 2 + 0.2), rng.uniform(-1, 1), rng.uniform(-1, 6)), (0.12, 0.35, 0.35), 6, 4, 4)
    finish(bm)
    make_obj("ruin_tower", bm, M)


def build_mast():
    random.seed(61)
    M = [mat("wood_a", "#6b4a36"), mat("sail", "#e3d6bd", 0.95), mat("rope", "#b99868"), mat("sail_d", "#c9b998")]
    bm = bmesh.new()
    cone(bm, (0, 0, 4.5), 0.22, 0.14, 13.0, 8, 0)
    box(bm, (0, 0, 8.6), (5.0, 0.18, 0.18), 0)
    box(bm, (0, 0, 5.2), (3.6, 0.16, 0.16), 0)
    # torn sail: a grid with missing cells, gently billowed
    sx0, sx1, sz0, sz1 = -2.3, 2.3, 5.4, 8.5
    nx, nz = 8, 6
    vs = {}

    def V(i, k):
        if (i, k) not in vs:
            x = sx0 + (sx1 - sx0) * i / nx
            z = sz0 + (sz1 - sz0) * k / nz
            y = -0.6 * math.sin(math.pi * i / nx) * math.sin(math.pi * (k + 0.5) / (nz + 1))
            vs[(i, k)] = bm.verts.new((x * (0.85 + 0.15 * k / nz), y, z))
        return vs[(i, k)]
    for i in range(nx):
        for k in range(nz):
            if (i > 4 and k < 2) or (i == 6 and k == 2) or (i == 1 and k == 0):
                continue
            f = bm.faces.new([V(i, k), V(i + 1, k), V(i + 1, k + 1), V(i, k + 1)])
            f.material_index = 1 if (i + k) % 3 else 3
    # rigging lines
    for s in (-1, 1):
        box(bm, (s * 1.6, 0, 3.6), (0.05, 0.05, 10.5), 2, Matrix.Rotation(s * 0.42, 4, "Y"))
    finish(bm)
    make_obj("mast", bm, M)


def build_lighthouse():
    random.seed(71)
    M = [mat("white", "#efe8dc"), mat("red", "#c23f35"), mat("rock", "#5d4a44"), mat("iron", "#2a2a30", 0.6, 0.4),
         mat("lamp", "#fff1c2", emit="#ffe08a", strength=8.0), mat("moss", "#4f6a3a"), mat("window", "#ffcf7a", emit="#ffb24a", strength=3.0)]
    bm = bmesh.new()
    # rocky island
    for i in range(14):
        a = 2 * math.pi * i / 14
        r = random.uniform(2.5, 5)
        sphere(bm, (r * math.cos(a), r * math.sin(a), random.uniform(-1, 0.5)), (random.uniform(1.5, 2.6),) * 3, 7, 5, 2 if i % 3 else 5)
    # striped tower
    bands = 6
    H = 16.0
    for k in range(bands):
        z0, z1 = 1 + H * k / bands, 1 + H * (k + 1) / bands
        r0, r1 = 2.4 - 0.8 * k / bands, 2.4 - 0.8 * (k + 1) / bands
        cone(bm, (0, 0, (z0 + z1) / 2), r0, r1, z1 - z0, 14, k % 2, cap=False)
    # lit windows
    for k in range(3):
        a = 0.6 + k * 2.1
        z = 4 + k * 4.5
        r = 2.4 - 0.8 * (z - 1) / H
        box(bm, (r * math.cos(a), r * math.sin(a), z), (0.35, 0.35, 0.6), 6, Matrix.Rotation(a, 4, "Z"))
    # gallery, lamp room and roof
    cone(bm, (0, 0, H + 1.15), 2.3, 2.3, 0.3, 16, 3)
    cone(bm, (0, 0, H + 2.3), 1.2, 1.2, 2.0, 12, 4)
    for i in range(8):
        a = 2 * math.pi * i / 8
        box(bm, (1.22 * math.cos(a), 1.22 * math.sin(a), H + 2.3), (0.08, 0.08, 2.0), 3)
    cone(bm, (0, 0, H + 3.8), 1.5, 0.1, 1.2, 12, 1)
    box(bm, (0, 0, H + 4.6), (0.1, 0.1, 0.8), 3)
    finish(bm)
    make_obj("lighthouse", bm, M)


ASSETS = {
    "bird": (build_bird, (3.2, 2.6, 1.8), (0, 0.05, 0.05), 50),
    "gate_rock": (build_gate_rock, (4.5, -13, 3.5), (0, 0, 0.6), 35),
    "gate_ruin": (build_gate_ruin, (4.5, -13, 3.5), (0, 0, 0.6), 35),
    "gate_hull": (build_gate_hull, (4.5, -13, 3.5), (0, 0, 0.6), 35),
    "sea_stack": (build_sea_stack, (14, -18, 8), (0, 0, 4.5), 40),
    "ruin_tower": (build_ruin_tower, (14, -18, 8), (0, 0, 4.5), 40),
    "mast": (build_mast, (12, -16, 7), (0, 0, 5), 40),
    "lighthouse": (build_lighthouse, (24, -30, 14), (0, 0, 8), 40),
}

for name, (fn, cam, tgt, lens) in ASSETS.items():
    if ONLY and name not in ONLY:
        continue
    reset()
    _mats.clear()
    fn()
    export(name)
    render_preview(name, cam, tgt, lens)
    print("BUILT", name)
