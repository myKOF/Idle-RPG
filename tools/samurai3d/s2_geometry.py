"""Stage 2: garments, armour, hat, hair, weapons on top of the stage-1 body.

blender -b WORK/s1_body.blend --python-exit-code 1 --python tools/samurai3d/s2_geometry.py -- WORK
"""
import json
import math
import random
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402
import geo as G  # noqa: E402

WORK = Path(C.args()[0]).resolve()
ONLY = set(C.args()[1].split(',')) if len(C.args()) > 1 else None
sc = bpy.context.scene
body = bpy.data.objects['Body']
rig = bpy.data.objects['Rig']
eyes = bpy.data.objects.get('Eyes')
BONES = {b.name: b for b in rig.data.bones}


def bone_head(n):
    return rig.matrix_world @ BONES[n].head_local


def bone_tail(n):
    return rig.matrix_world @ BONES[n].tail_local


# ---------------------------------------------------------------- body prep
def bake_body(ob):
    mods = [m for m in ob.modifiers if m.type == 'ARMATURE']
    for m in mods:
        m.show_viewport = False
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(deps)
    me = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=deps)
    old = ob.data
    ob.shape_key_clear() if hasattr(ob, 'shape_key_clear') else None
    ob.data = me
    me.name = ob.name
    for m in list(ob.modifiers):
        if m.type != 'ARMATURE':
            ob.modifiers.remove(m)
    for m in mods:
        m.show_viewport = True
    if old.users == 0:
        bpy.data.meshes.remove(old)


bake_body(body)
if eyes:
    bake_body(eyes)

COL = bpy.data.collections.new('Samurai')
sc.collection.children.link(COL)

MAT = {
    'cloth': G.flat_mat('M_Cloth', (0.86, 0.83, 0.79), 0.85),
    'red': G.flat_mat('M_ClothRed', (0.55, 0.05, 0.06), 0.7),
    'gear': G.flat_mat('M_Gear', (0.85, 0.82, 0.78), 0.5),
    'hair': G.flat_mat('M_Hair', (0.86, 0.86, 0.88), 0.45),
    'dark': G.flat_mat('M_Dark', (0.03, 0.03, 0.03), 0.5, 0.6),
    'obi': G.flat_mat('M_Obi', (0.55, 0.05, 0.06), 0.6),
    'cord': G.flat_mat('M_Cord', (0.45, 0.03, 0.04), 0.55),
    'hat': G.flat_mat('M_Hat', (0.85, 0.80, 0.74), 0.7),
    'plate': G.flat_mat('M_Plate', (0.88, 0.85, 0.80), 0.35),
    'lacing': G.flat_mat('M_Lacing', (0.50, 0.04, 0.05), 0.6),
    'saya': G.flat_mat('M_Saya', (0.88, 0.85, 0.80), 0.3),
    'tsuka': G.flat_mat('M_Tsuka', (0.88, 0.85, 0.80), 0.6),
    'sageo': G.flat_mat('M_Sageo', (0.5, 0.04, 0.05), 0.6),
    'bowlimb': G.flat_mat('M_BowLimb', (0.5, 0.05, 0.05), 0.35),
    'string': G.flat_mat('M_String', (0.85, 0.82, 0.76), 0.6),
}
deps = bpy.context.evaluated_depsgraph_get()
BODY_TREE, _ = G.bvh_of([body], deps)
TORSO_C = Vector((0.0, 0.015, 0.0))
REPORT = {}


def weight(ob, v_index, group):
    g = ob.vertex_groups.get(group)
    if not g:
        return 0.0
    for e in ob.data.vertices[v_index].groups:
        if e.group == g.index:
            return e.weight
    return 0.0


# ---------------------------------------------------------------- kimono top shell
OBI_TOP, OBI_BOT = 1.212, 1.128
TOP_HEM = 0.875
NECK_BACK_Z = 1.445
V_CROSS = Vector((-0.018, 0.0, 1.150))   # crossing point of the collar (under obi top)


def neck_opening(p):
    """True if point p is inside the neckline opening (to be removed from the shell)."""
    if p.z > 1.50:
        return True
    # back/side: round neckline
    side = abs(p.x)
    if p.y > -0.02:  # back half
        return p.z > NECK_BACK_Z - 0.0 + 0.6 * max(0, side - 0.055) * 0 and side < 0.075 and p.z > NECK_BACK_Z - 0.01
    # front V: edges from neck sides (+-0.072, 1.43) to V_CROSS
    top_z = 1.43
    if p.z > top_z and side < 0.08:
        return True
    lx = V_CROSS.x + (0.074 - V_CROSS.x) * (p.z - V_CROSS.z) / (top_z - V_CROSS.z)
    rx = V_CROSS.x + (-0.074 - V_CROSS.x) * (p.z - V_CROSS.z) / (top_z - V_CROSS.z)
    return p.z > V_CROSS.z and rx < p.x < lx


def make_shell(name, offset_fn, keep_fn, smooth_iter=6):
    me = body.data
    keep_faces = []
    for f in me.polygons:
        c = body.matrix_world @ f.center
        if keep_fn(f, c):
            keep_faces.append(f.index)
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.faces.ensure_lookup_table()
    keep = set(keep_faces)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.index not in keep], context='FACES')
    bm.verts.ensure_lookup_table()
    bm.normal_update()
    # smooth normals / positions to remove anatomy detail
    for _ in range(smooth_iter):
        newpos = {}
        for v in bm.verts:
            if v.is_boundary:
                continue
            nb = [e.other_vert(v).co for e in v.link_edges]
            avg = sum(nb, Vector()) / len(nb)
            newpos[v] = v.co.lerp(avg, 0.5)
        for v, p in newpos.items():
            v.co = p
    bm.normal_update()
    for v in bm.verts:
        n = v.normal.copy()
        v.co = v.co + n * offset_fn(v.co, n)
    out = bpy.data.meshes.new(name)
    bm.to_mesh(out)
    bm.free()
    # strip vertex groups & materials from copy
    ob = bpy.data.objects.new(name, out)
    COL.objects.link(ob)
    for p in out.polygons:
        p.use_smooth = True
    while out.uv_layers:
        out.uv_layers.remove(out.uv_layers[0])
    out.materials.clear()
    return ob


def arm_param(p, side):
    s = 'l' if side > 0 else 'r'
    a, b = bone_head('upperarm_' + s), bone_tail('upperarm_' + s)
    d = b - a
    return (p - a).dot(d) / d.length_squared


def shell_keep(f, c):
    if c.z < TOP_HEM - 0.03 or c.z > 1.52:
        return False
    if abs(c.x) > 0.12 and c.z < 1.22 and arm_param(c, 1 if c.x > 0 else -1) > 0.35:
        return False
    for side in (1, -1):
        if c.x * side > 0.10 and arm_param(c, side) > 0.30:
            return False
    if c.z > 1.15 and abs(c.x) > 0.25:
        return False
    if neck_opening(c):
        return False
    return True


def shell_offset(p, n):
    off = 0.011
    # bust: a bit more so the fabric bridges
    if 1.17 < p.z < 1.33 and p.y < 0:
        off += 0.006
    return off


def flare_below_obi(ob, amount=0.045, hem=TOP_HEM, seed=3):
    fold = G.FoldNoise(seed, harmonics=(7, 11, 16, 23, 29), falloff=0.7)
    me = ob.data
    for v in me.vertices:
        p = v.co
        if p.z < OBI_BOT + 0.01:
            t = C.smoothstep(OBI_BOT + 0.01, hem - 0.03, p.z)
            th = math.atan2(p.x, -(p.y - TORSO_C.y))
            radial = Vector((p.x, p.y - TORSO_C.y, 0)).normalized()
            r = amount * t + 0.012 * t * t * fold(th, 0)
            v.co = p + radial * r
            if p.z < hem + 0.05:
                k = C.smoothstep(hem + 0.05, hem, p.z)
                v.co.z += k * (0.010 * fold(th * 1.7, 2.0) - 0.006)


def bisect_below(ob, z):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
    res = bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(0, 0, z), plane_no=(0, 0, 1),
                                 clear_inner=True)
    bm.to_mesh(ob.data)
    bm.free()


def build_top():
    top = make_shell('KimonoTop', shell_offset, shell_keep, smooth_iter=8)
    bisect_below(top, TOP_HEM)
    flare_below_obi(top)
    # tighten under obi so the obi sits flush: nothing to do (obi is outside)
    G.assign_material_slot(top, MAT['cloth'])
    return top


# ---------------------------------------------------------------- skirt
def skirt_env(z):
    keys = [(1.25, .13, .10), (0.86, .19, .15), (0.55, .235, .19), (0.25, .28, .235), (0.0, .325, .275)]
    for (z0, rx0, ry0), (z1, rx1, ry1) in zip(keys, keys[1:]):
        if z1 <= z <= z0:
            t = (z0 - z) / (z0 - z1)
            t = t * t * (3 - 2 * t) * 0.3 + t * 0.7
            return C.lerp(rx0, rx1, t), C.lerp(ry0, ry1, t)
    return keys[-1][1], keys[-1][2]


_HULL = None
_HULL_Z = {}


def body_hull(c, th, z, dz=0.035, nb=72):
    """Max radial distance of (non-arm) body vertices around angle th within z +- dz."""
    global _HULL
    if _HULL is None:
        arm = [g.index for g in body.vertex_groups if g.name.startswith(('upperarm', 'lowerarm', 'hand', 'thumb', 'index',
                                                                            'middle', 'ring', 'pinky'))]
        pts = []
        for v in body.data.vertices:
            if sum(e.weight for e in v.groups if e.group in arm) > 0.3:
                continue
            p = body.matrix_world @ v.co
            if p.z > 1.3 or abs(p.x) > 0.3:
                continue
            pts.append(p)
        _HULL = pts
    key = round(z, 5)
    sub = _HULL_Z.get(key)
    if sub is None:
        sub = [p for p in _HULL if abs(p.z - z) <= dz]
        _HULL_Z[key] = sub
    best = None
    for p in sub:
        d = Vector((p.x - c.x, p.y - c.y, 0))
        r = d.length
        if r < 1e-4:
            continue
        a = math.atan2(d.x, -d.y)
        da = abs((a - th + math.pi) % (2 * math.pi) - math.pi)
        if da < 0.14:
            proj = r * math.cos(da)
            best = proj if best is None else max(best, proj)
    return best


def build_skirt(seg=120, rings_n=40):
    fold = G.FoldNoise(11, harmonics=(6, 9, 13, 18, 24, 33, 41), falloff=0.78)
    fold2 = G.FoldNoise(29, harmonics=(5, 8, 12, 17), falloff=0.8)
    z_top, z_bot = 1.15, 0.018
    rings = []
    for i in range(rings_n):
        t = i / (rings_n - 1)
        z = z_top + (z_bot - z_top) * (t ** 0.92)
        rx, ry = skirt_env(z)
        c = Vector((0, TORSO_C.y + 0.012 * C.smoothstep(0.9, 0.2, z), z))
        rad = []
        for j in range(seg):
            th = 2 * math.pi * j / seg
            r_env = G.ellipse_r(th, rx, ry)
            r = r_env
            if z > 0.55:
                rb = body_hull(c, th, z)
                if rb is not None:
                    off = 0.007 + 0.022 * C.smoothstep(1.14, 0.86, z)
                    # soft max
                    a, b = rb + off, r_env
                    r = 0.5 * (a + b + math.sqrt((a - b) ** 2 + 0.0004))
            rad.append(r)
        rad = G.circ_smooth(rad, 3)
        amp = 0.002 + 0.024 * C.smoothstep(0.95, 0.0, z) ** 1.3
        ring = []
        for j in range(seg):
            th = 2 * math.pi * j / seg
            f = fold(th, z * 2.5) * 0.75 + fold2(th, z * 1.2) * 0.45
            r = rad[j] + amp * f
            p = c + G.dir_theta(th) * r
            if i == rings_n - 1:
                p.z += 0.006 * fold2(th * 1.7, 1.0)
            ring.append(p)
        rings.append(ring)
    rings = G.hem_turn(rings, depth=0.02, inset=0.007)
    sk = G.loft('Skirt', rings, closed=True, collection=COL)
    G.assign_material_slot(sk, MAT['cloth'])
    return sk


def build_front_panel(skirt_ob, th0=-0.42, th1=0.07, rings_n=38, seg=26):
    """Overlapping front panel (left over right) giving the centre seam line."""
    fold = G.FoldNoise(11, harmonics=(6, 9, 13, 18, 24, 33, 41), falloff=0.78)
    tree, _ = G.bvh_of([skirt_ob])
    rings = []
    for i in range(rings_n):
        t = i / (rings_n - 1)
        z = 1.14 + (0.022 - 1.14) * (t ** 0.92)
        ring = []
        for j in range(seg):
            th = th0 + (th1 - th0) * j / (seg - 1)
            c = Vector((0, 0.02, z))
            d = G.dir_theta(th)
            hit = tree.ray_cast(c, d, 0.6)
            r = (hit[0] - c).length if hit[0] else 0.25
            edge = C.smoothstep(seg - 4, seg - 1, j)
            ring.append(c + d * (r + 0.0045 + 0.002 * edge))
        rings.append(ring)
    # roll the free edge under (fake thickness)
    for i, ring in enumerate(rings):
        p = ring[-1]
        q = ring[-2]
        tang = (p - q).normalized()
        inward = Vector((-p.x, 0.02 - p.y, 0)).normalized()
        ring.append(p + tang * 0.002 + inward * 0.005)
    panel = G.loft('SkirtPanel', rings, closed=False, collection=COL)
    G.assign_material_slot(panel, MAT['cloth'])
    return panel


# ---------------------------------------------------------------- obi + cords
def ring_around(z, off, seg=96, tree=None, center=None):
    tree = tree or BODY_TREE
    c = center or Vector((0, TORSO_C.y, z))
    pts = []
    for j in range(seg):
        th = 2 * math.pi * j / seg
        r = G.ray_radius(tree, c, th, 0.5) or 0.15
        pts.append(r)
    pts = G.circ_smooth(pts, 4, 0.3)
    return [c + G.dir_theta(2 * math.pi * j / seg) * (pts[j] + off) for j in range(seg)]


def convex_radii(rs):
    n = len(rs)
    pts = [(rs[j] * math.sin(2 * math.pi * j / n), -rs[j] * math.cos(2 * math.pi * j / n)) for j in range(n)]
    # monotone chain hull
    P = sorted(pts)
    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lo, hi = [], []
    for p in P:
        while len(lo) >= 2 and cross(lo[-2], lo[-1], p) <= 0:
            lo.pop()
        lo.append(p)
    for p in reversed(P):
        while len(hi) >= 2 and cross(hi[-2], hi[-1], p) <= 0:
            hi.pop()
        hi.append(p)
    hull = lo[:-1] + hi[:-1]
    out = []
    for j in range(n):
        th = 2 * math.pi * j / n
        d = (math.sin(th), -math.cos(th))
        best = 0.0
        for k in range(len(hull)):
            a, b = hull[k], hull[(k + 1) % len(hull)]
            # ray-segment intersection from origin
            ex, ey = b[0] - a[0], b[1] - a[1]
            den = d[0] * ey - d[1] * ex
            if abs(den) < 1e-9:
                continue
            t = (a[0] * ey - a[1] * ex) / den
            u = (a[0] * d[1] - a[1] * d[0]) / den
            if t > 0 and -1e-6 <= u <= 1 + 1e-6:
                best = max(best, t)
        out.append(best if best > 0 else rs[j])
    return G.circ_smooth(out, 2, 0.25)


def build_obi(top):
    tree, _ = G.bvh_of([top, body])
    rings = []
    zs = [OBI_BOT - 0.004, OBI_BOT, OBI_BOT + 0.01, (OBI_BOT + OBI_TOP) / 2, OBI_TOP - 0.01, OBI_TOP, OBI_TOP + 0.004]
    offs = [0.002, 0.008, 0.010, 0.011, 0.010, 0.008, 0.002]
    base = [ring_around(z, 0.0, 96, tree) for z in zs]
    # use max radius over obi height for a stiff band
    seg = 96
    rmax = []
    for j in range(seg):
        rmax.append(max((b[j] - Vector((0, TORSO_C.y, b[j].z))).length for b in base[1:-1]))
    rmax = convex_radii(rmax)
    for k, z in enumerate(zs):
        ring = []
        for j in range(seg):
            th = 2 * math.pi * j / seg
            r = rmax[j] * 0.97 + offs[k] + ((base[k][j] - Vector((0, TORSO_C.y, z))).length) * 0.03
            ring.append(Vector((0, TORSO_C.y, z)) + G.dir_theta(th) * r)
        rings.append(ring)
    obi = G.loft('Obi', rings, closed=True, collection=COL)
    G.assign_material_slot(obi, MAT['obi'])
    OBI_R[:] = rmax
    return obi


OBI_R = []


def obi_point(th, z, extra=0.0):
    seg = len(OBI_R)
    j = (th % (2 * math.pi)) / (2 * math.pi) * seg
    j0 = int(j) % seg
    f = j - int(j)
    r = OBI_R[j0] * (1 - f) + OBI_R[(j0 + 1) % seg] * f
    return Vector((0, TORSO_C.y, z)) + G.dir_theta(th) * (r * 0.97 + 0.011 + extra)


def build_cords():
    parts = []
    # obijime: thin cord round the middle of the obi
    pts = [obi_point(2 * math.pi * k / 72, (OBI_TOP + OBI_BOT) / 2 + 0.002, 0.004) for k in range(73)]
    parts.append(G.tube('ObiCord', pts, 0.0045, segs=8, collection=COL, cap=False))
    # bow at character's right hip (theta ~ -60deg) below obi
    th = math.radians(-62)
    knot = obi_point(th, OBI_BOT - 0.005, 0.018)
    out = G.dir_theta(th)
    side = Vector((0, 0, 1)).cross(out).normalized()
    parts.append(G.tube('BowKnot', [knot - side * 0.012, knot + side * 0.012], 0.013, segs=10,
                        collection=COL, scale2=[(1, 0.7), (1, 0.7)]))
    for sgn in (1, -1):
        loop = []
        for k in range(15):
            a = math.pi * 2 * k / 14
            loop.append(knot + out * (0.012 + 0.006 * math.sin(a)) + side * sgn * (0.012 + 0.045 * (1 - math.cos(a)) / 2)
                        + Vector((0, 0, 0.022 * math.sin(a) * (1 if sgn > 0 else 0.8))))
        parts.append(G.tube('BowLoop', loop, 0.0055, segs=8, collection=COL, cap=False,
                            scale2=[(1.6, 0.6)] * len(loop)))
    # two long hanging tails down the right thigh
    for k, (dx, length) in enumerate([(-0.01, 0.42), (0.016, 0.33)]):
        pts = []
        for i in range(16):
            t = i / 15
            p = knot + side * dx + Vector((0, 0, -length * t)) + out * (0.01 + 0.04 * t)
            p += side * 0.012 * math.sin(t * 5 + k)
            pts.append(p)
        parts.append(G.tube('BowTail', pts, 0.006, segs=8, collection=COL, scale2=[(1.5, 0.55)] * 16))
    for o in parts:
        G.assign_material_slot(o, MAT['cord'])
    return parts


# ---------------------------------------------------------------- collar
def build_collars(top):
    tree, _ = G.bvh_of([top])
    path = []
    # right panel bottom -> up right V edge -> around back -> down left V edge (left over right)
    n_side = 18
    def front_edge(s, frac):
        z = V_CROSS.z + (1.43 - V_CROSS.z) * frac
        x = V_CROSS.x + (s * 0.074 - V_CROSS.x) * frac
        return x, z
    for k in range(n_side):
        x, z = front_edge(-1, k / (n_side - 1))
        path.append((x, z, 'f'))
    for k in range(1, 16):
        a = math.pi * k / 16  # around back from right side to left side
        x = -0.074 * math.cos(a)
        z = 1.43 + (NECK_BACK_Z + 0.012 - 1.43) * math.sin(a)
        path.append((x, z, 'b'))
    for k in range(n_side):
        x, z = front_edge(1, 1 - k / (n_side - 1))
        path.append((x, z, 'f'))
    centers, normals = [], []
    for x, z, w in path:
        origin = Vector((x, -0.3 if w == 'f' else 0.3, z))
        direction = Vector((0, 1 if w == 'f' else -1, 0))
        hit = BODY_TREE.ray_cast(origin, direction, 0.6)
        if hit[0] is None:
            hit = BODY_TREE.find_nearest(Vector((x, 0, z)))
        nrm = hit[1].normalized()
        if nrm.dot(-direction) < 0:
            nrm = -nrm
        # sit just outside the kimono shell
        th = tree.ray_cast(hit[0] + nrm * 0.001, nrm, 0.05)
        off = (th[3] if th[0] is not None else 0.012) + 0.002
        centers.append(hit[0] + nrm * off)
        normals.append(nrm)
    # smooth path
    for _ in range(3):
        centers = [centers[0]] + [(centers[i - 1] + centers[i] * 2 + centers[i + 1]) / 4 for i in range(1, len(centers) - 1)] + [centers[-1]]
    outer_c, outer_w, outer_n, inner_c = [], [], [], []
    prev = None
    for i, c in enumerate(centers):
        t = (centers[min(i + 1, len(centers) - 1)] - centers[max(i - 1, 0)]).normalized()
        side = normals[i].cross(t).normalized()
        ref = prev if prev is not None else Vector((-1, 0, -0.3))
        if side.dot(ref) < 0:
            side = -side
        prev = side
        outer_n.append(normals[i])
        outer_c.append(c + normals[i] * 0.006)
        inner_c.append(c + normals[i] * 0.003 - side * 0.012)
        outer_w.append(side)
    def strip(name, cs, sides, nrm, w0, w1, lift_back=0.0):
        rings = []
        for i, c in enumerate(cs):
            row = []
            for k in range(4):
                f = k / 3
                w = w0 + (w1 - w0) * f
                p = c + sides[i] * w + nrm[i] * (0.003 * math.sin(math.pi * f))
                if path[i][2] == 'b':
                    p += Vector((0, 0, lift_back * f)) + nrm[i] * 0.004 * f
                row.append(p)
            rings.append(row)
        ob = G.loft(name, rings, closed=False, collection=COL)
        return ob
    outer = strip('CollarOuter', outer_c, outer_w, outer_n, -0.004, 0.048, lift_back=0.0)
    inner = strip('CollarInner', inner_c, outer_w, outer_n, -0.006, 0.016)
    G.apply_solidify(outer, 0.004, -1)
    G.assign_material_slot(outer, MAT['cloth'])
    G.assign_material_slot(inner, MAT['red'])
    return [outer, inner]


def build_inner_layer():
    """Under-kimono (juban) visible inside the V."""
    def keep(f, c):
        if not (V_CROSS.z - 0.03 < c.z < 1.46):
            return False
        if c.y > 0.05 or abs(c.x) > 0.12:
            return False
        neck = 1.408 + 0.55 * abs(c.x) + 0.25 * max(0.0, c.y + 0.02)
        return c.z < neck
    ob = make_shell('InnerKimono', lambda p, n: 0.007, keep, smooth_iter=6)
    # clean, tilted neckline (lower at the front)
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    n = Vector((0, -0.32, 1)).normalized()
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, 1.432),
                           plane_no=n, clear_outer=True)
    bm.to_mesh(ob.data)
    bm.free()
    G.assign_material_slot(ob, MAT['cloth'])
    return ob


# ---------------------------------------------------------------- sleeves
def build_sleeve(side, rings_n=34, seg=48, seed=5):
    s = 'l' if side > 0 else 'r'
    p0 = bone_head('upperarm_' + s)
    elbow = bone_head('lowerarm_' + s)
    wrist = bone_head('hand_' + s)
    fold = G.FoldNoise(seed + side, harmonics=(3, 5, 7, 11), falloff=0.7)
    # path along arm (through elbow), slightly beyond wrist
    def arm_pt(t):
        if t < 0.55:
            return p0.lerp(elbow, t / 0.55)
        return elbow.lerp(wrist, (t - 0.55) / 0.45)
    rings = []
    for i in range(rings_n):
        t = -0.04 + 1.07 * i / (rings_n - 1)
        c = arm_pt(max(0, min(1.0, t)))
        if t > 1.0:
            c = wrist + (wrist - elbow).normalized() * (t - 1.0) * 0.45
        if t < 0:
            c = p0 + (p0 - elbow).normalized() * (-t) * 0.4
        u = (arm_pt(min(1, t + 0.02)) - arm_pt(max(0, t - 0.02))).normalized()
        f = u.cross(Vector((0, 0, 1))).normalized()     # horizontal, perpendicular to arm
        if f.dot(Vector((0, -1, 0))) < 0:
            f = -f
        # arm radius in the vertical slice plane
        sin_tilt = math.sqrt(max(0.05, 1 - u.z ** 2))
        r_arm = (0.062 - 0.02 * max(0, t)) + 0.012
        r_top = r_arm / max(0.55, sin_tilt)
        drop = r_top + (0.32 - r_top) * C.smoothstep(0.02, 0.85, t) + 0.04 * C.smoothstep(0.8, 1.03, t)
        w_top = r_arm + 0.012 + 0.03 * C.smoothstep(0.6, 1.03, t)
        w_bot = 0.022 + 0.06 * C.smoothstep(0.3, 1.03, t)
        zc = (r_top - drop) / 2
        h = (r_top + drop) / 2
        ring = []
        for j in range(seg):
            phi = 2 * math.pi * j / seg
            zz = zc + h * math.cos(phi)
            k = C.smoothstep(r_top, -drop, zz)
            w = C.lerp(w_top, w_bot, k ** 0.8)
            ff = w * math.sin(phi)
            # vertical folds in the hanging part
            ff += 0.012 * k * fold(phi * 2 + t * 3, t)
            zz += 0.01 * k * fold(phi + 1.3, t * 2) * C.smoothstep(0.3, 1.0, t)
            ring.append(c + f * ff + Vector((0, 0, zz)))
        rings.append(ring)
    rings = G.hem_turn(rings, depth=0.018, inset=0.006)
    ob = G.loft('Sleeve_' + s.upper(), rings, closed=True, collection=COL)
    G.assign_material_slot(ob, MAT['cloth'])
    return ob


# ---------------------------------------------------------------- run
OBJ = {}
top = build_top()
OBJ['KimonoTop'] = top
OBJ['InnerKimono'] = build_inner_layer()
skirt = build_skirt()
OBJ['Skirt'] = skirt
OBJ['SkirtPanel'] = build_front_panel(skirt)
OBJ['Obi'] = build_obi(top)
cords = build_cords()
OBJ['Collars'] = build_collars(top)
OBJ['Sleeve_L'] = build_sleeve(1)
OBJ['Sleeve_R'] = build_sleeve(-1)

exec(open(Path(__file__).resolve().parent / 's2_parts.py', encoding='utf-8').read())

tris = {}
for ob in COL.all_objects:
    if ob.type == 'MESH':
        tris[ob.name] = C.tri_count(ob)
tris['Body'] = C.tri_count(body)
if eyes:
    tris['Eyes'] = C.tri_count(eyes)
REPORT['tris'] = tris
REPORT['total'] = sum(tris.values())
(WORK / 's2-report.json').write_text(json.dumps(REPORT, indent=1))
print('S2 TOTAL TRIS', REPORT['total'])
bpy.ops.wm.save_as_mainfile(filepath=str(WORK / 's2_geo.blend'))
