"""Stage 3: hide-surface cleanup, UV atlases, procedural PBR shading, 4K bakes, final materials.

blender -b WORK/s2_geo.blend --python-exit-code 1 --python tools/samurai3d/s3_materials.py -- WORK [res]
Outputs WORK/s3_mat.blend and WORK/textures/*.png
"""
import json
import math
import random
import sys
import time
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector, Matrix

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402
import geo as G  # noqa: E402

A = C.args()
WORK = Path(A[0]).resolve()
RES = int(A[1]) if len(A) > 1 else 4096
SAMPLES_AO = int(A[2]) if len(A) > 2 else 48
TEX = WORK / 'textures'
TEX.mkdir(exist_ok=True)
SRC = WORK / 'tex'
sc = bpy.context.scene
REPORT = {'res': RES}
T0 = time.time()

body = bpy.data.objects['Body']
rig = bpy.data.objects['Rig']
eyes = bpy.data.objects.get('Eyes')
O = {o.name: o for o in bpy.data.objects}


def vgw(ob, vi, names):
    idx = {ob.vertex_groups[n].index for n in names if n in ob.vertex_groups}
    return sum(e.weight for e in ob.data.vertices[vi].groups if e.group in idx)


# ------------------------------------------------------------------ 1. remove hidden body surface
def cleanup_body():
    covers = [o for o in bpy.data.objects if o.type == 'MESH' and o.name not in ('Body', 'Eyes', 'Hat', 'HairCards',
                                                                                    'HairCap', 'Katana', 'Bow')]
    tree, _ = G.bvh_of(covers)
    me = body.data
    covered = [False] * len(me.vertices)
    keep_groups_hand = [g.name for g in body.vertex_groups if g.name.startswith(('hand_', 'thumb', 'index', 'middle', 'ring', 'pinky'))]
    for v in me.vertices:
        p = body.matrix_world @ v.co
        if p.z > 1.425 or p.z < 0.14:
            continue
        if vgw(body, v.index, keep_groups_hand) > 0.05:
            continue
        s = 'l' if p.x > 0 else 'r'
        hb = rig.matrix_world @ rig.data.bones['hand_' + s].head_local
        if (p - hb).length < 0.09:
            continue
        n = (body.matrix_world.to_3x3() @ v.normal).normalized()
        maxd = 0.55 if p.z < 0.95 else 0.16
        hit = tree.ray_cast(p + n * 0.002, n, maxd)
        if hit[0] is None and p.z < 0.95:
            # legs: also accept horizontal rays (skirt surrounds them)
            for d in (Vector((1, 0, 0)), Vector((-1, 0, 0)), Vector((0, 1, 0)), Vector((0, -1, 0))):
                if tree.ray_cast(p, d, 0.6)[0] is None:
                    break
            else:
                hit = (True,)
        covered[v.index] = hit[0] is not None
    bm = bmesh.new()
    bm.from_mesh(me)
    kill = [f for f in bm.faces if all(covered[v.index] for v in f.verts)]
    bmesh.ops.delete(bm, geom=kill, context='FACES')
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context='VERTS')
    bm.to_mesh(me)
    bm.free()
    REPORT['body_faces_removed'] = len(kill)


cleanup_body()

# ------------------------------------------------------------------ 2. per-object masks (R pattern, G blood, B misc)
def set_mask(ob, fn):
    me = ob.data
    if 'Mask' in me.color_attributes:
        me.color_attributes.remove(me.color_attributes['Mask'])
    ca = me.color_attributes.new('Mask', 'FLOAT_COLOR', 'POINT')
    for v in me.vertices:
        p = ob.matrix_world @ v.co
        r, g, b = fn(p, v.index)
        ca.data[v.index].color = (r, g, b, 1.0)


rnd = random.Random(5)


def noise3(p, s=1.0):
    from mathutils import noise
    return noise.noise(p * s)


def m_skirt(p, i):
    th = math.atan2(p.x, -(p.y - 0.02))
    hem = C.smoothstep(0.60, 0.04, p.z)
    band = math.exp(-((th - 0.07) / 0.10) ** 2) * C.smoothstep(0.95, 0.80, p.z) * 0.9 + \
        math.exp(-((th - 0.07) / 0.10) ** 2) * 0.6
    sprays = 0.55 * max(0, noise3(Vector((th * 0.9, 0, p.z * 1.4)), 1.0) + 0.05)
    dens = min(1.0, 0.10 + 0.85 * hem + band + sprays * (1 - 0.4 * hem))
    blood = 0.15 + 0.30 * hem
    return dens, blood, 0.0


def m_top(p, i):
    if p.z < 1.13:
        return 0.97, 0.30, 0.0          # below obi: heavy pattern (ohashori)
    if p.y > 0.0:
        return 0.30, 0.15, 0.0
    return 0.45, 0.20, 0.0


def m_inner(p, i):
    return 0.05, 0.1, 0.0


def m_sleeve(ob):
    s = 'l' if 'L' in ob.name else 'r'
    sh = rig.matrix_world @ rig.data.bones['upperarm_' + s].head_local
    hb = rig.matrix_world @ rig.data.bones['hand_' + s].head_local
    L = (hb - sh).length

    def f(p, i):
        t = (p - sh).dot((hb - sh).normalized()) / L
        low = C.smoothstep(1.25, 0.75, p.z)
        dens = 0.18 + 0.80 * C.smoothstep(0.40, 0.95, t) * (0.6 + 0.4 * low) + 0.25 * low
        return min(1, dens), 0.25 + 0.3 * C.smoothstep(0.6, 1.0, t), 0.0
    return f


def m_collar(p, i):
    return 0.85, 0.2, 1.0


def m_plain(dens, blood):
    return lambda p, i: (dens, blood, 0.0)


MASKS = {
    'Skirt': m_skirt, 'SkirtPanel': lambda p, i: (min(1, m_skirt(p, i)[0] + 0.25), m_skirt(p, i)[1], 0.0),
    'KimonoTop': m_top, 'InnerKimono': m_inner, 'CollarOuter': m_collar, 'CollarInner': m_plain(0.0, 0.1),
    'Obi': m_plain(1.0, 0.3), 'Hat': lambda p, i: (0.0, 0.55 + 0.45 * C.smoothstep(1.70, 1.76, p.z), 0.0),
}
for ob in list(bpy.data.objects):
    if ob.type != 'MESH' or ob.name in ('Body', 'Eyes'):
        continue
    if ob.name in MASKS:
        set_mask(ob, MASKS[ob.name])
    elif ob.name.startswith('Sleeve_'):
        set_mask(ob, m_sleeve(ob))
    elif ob.name in ('Katana',):
        set_mask(ob, m_plain(0.0, 0.75))
    elif ob.name in ('Bow',):
        set_mask(ob, m_plain(0.0, 0.35))
    elif ob.name.startswith('Sode_'):
        set_mask(ob, m_plain(0.0, 0.45))
    else:
        set_mask(ob, m_plain(0.0, 0.2))

# ------------------------------------------------------------------ 3. pattern UVs
def copy_uv(ob, src, dst):
    me = ob.data
    if dst in me.uv_layers:
        me.uv_layers.remove(me.uv_layers[dst])
    if src not in me.uv_layers:
        return None
    s = me.uv_layers[src]
    d = me.uv_layers.new(name=dst)
    for i in range(len(me.loops)):
        d.data[i].uv = s.data[i].uv
    return d


def cyl_uv(ob, name, radius=0.15, center=Vector((0, 0.015, 0))):
    me = ob.data
    while me.uv_layers:
        me.uv_layers.remove(me.uv_layers[0])
    uv = me.uv_layers.new(name=name)
    for poly in me.polygons:
        us = []
        for li in poly.loop_indices:
            p = ob.matrix_world @ me.vertices[me.loops[li].vertex_index].co
            th = math.atan2(p.x - center.x, -(p.y - center.y))
            us.append((th * radius, p.z))
        # fix seam
        if max(u for u, _ in us) - min(u for u, _ in us) > math.pi * radius:
            us = [((u + 2 * math.pi * radius) if u < 0 else u, v) for u, v in us]
        for li, (u, v) in zip(poly.loop_indices, us):
            uv.data[li].uv = (u, v)
    return uv


def hat_uv(ob):
    """PatternUV for the hat: (angle/2pi, radial distance) in the hat's own tilted frame."""
    tilt = Matrix.Rotation(math.radians(7.0), 4, 'X') @ Matrix.Rotation(math.radians(-2.5), 4, 'Y')
    inv = tilt.inverted()
    pivot = Vector((0, -0.005, 1.66))
    me = ob.data
    uv = me.uv_layers.new(name='PatternUV')
    for poly in me.polygons:
        us = []
        for li in poly.loop_indices:
            p = inv @ (ob.matrix_world @ me.vertices[me.loops[li].vertex_index].co - pivot)
            th = (math.atan2(p.x, -p.y) / (2 * math.pi)) % 1.0
            us.append([th, math.hypot(p.x, p.y)])
        if max(u for u, _ in us) - min(u for u, _ in us) > 0.5:
            for e in us:
                if e[0] < 0.5:
                    e[0] += 1.0
        for li, (u, v) in zip(poly.loop_indices, us):
            uv.data[li].uv = (u, v)


for ob in list(bpy.data.objects):
    if ob.type != 'MESH' or ob.name in ('Body', 'Eyes', 'HairCards'):
        continue
    if ob.name in ('KimonoTop', 'InnerKimono', 'HairCap'):
        cyl_uv(ob, 'PatternUV')
    elif ob.name == 'Hat':
        copy_uv(ob, 'UVMap', 'LoftUV')
        hat_uv(ob)
    else:
        if copy_uv(ob, 'UVMap', 'PatternUV') is None:
            cyl_uv(ob, 'PatternUV')

def smart_loft_uv(ob):
    me = ob.data
    if 'LoftUV' in me.uv_layers:
        me.uv_layers.remove(me.uv_layers['LoftUV'])
    l = me.uv_layers.new(name='LoftUV')
    me.uv_layers.active = l
    C.set_active(ob)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.003, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode='OBJECT')


for ob in list(bpy.data.objects):
    if ob.type != 'MESH' or ob.name in ('Body', 'Eyes', 'HairCards', 'HairCap'):
        continue
    if ob.name in ('KimonoTop', 'InnerKimono', 'CollarOuter') or ob.name.startswith('Sode_'):
        smart_loft_uv(ob)
    elif 'LoftUV' not in ob.data.uv_layers:
        copy_uv(ob, 'PatternUV', 'LoftUV')

# ------------------------------------------------------------------ 4. group into export objects
PART = {'Skirt': 1, 'SkirtPanel': 2, 'KimonoTop': 3, 'InnerKimono': 4, 'Sleeve_L': 5, 'Sleeve_R': 6,
        'CollarOuter': 7, 'CollarInner': 7, 'Obi': 8, 'ObiCord': 9, 'Hat': 11, 'Sode_L': 12, 'Sode_R': 13, 'ChinCord': 14}
for ob in list(bpy.data.objects):
    if ob.type != 'MESH':
        continue
    code = PART.get(ob.name, 10 if ob.name.startswith(('BowKnot', 'BowLoop', 'BowTail')) else 0)
    at = ob.data.attributes.get('part') or ob.data.attributes.new('part', 'INT', 'POINT')
    at.data.foreach_set('value', [code] * len(ob.data.vertices))


def join_named(names, newname):
    objs = [bpy.data.objects[n] for n in names if n in bpy.data.objects]
    return G.join(objs, newname)


cloth_names = [o.name for o in bpy.data.objects if o.type == 'MESH' and (
    o.name in ('KimonoTop', 'InnerKimono', 'Skirt', 'SkirtPanel', 'Obi', 'ObiCord', 'CollarOuter', 'CollarInner')
    or o.name.startswith(('Sleeve_', 'BowKnot', 'BowLoop', 'BowTail')))]
cloth = join_named(cloth_names, 'Cloth')
gear = join_named(['Hat', 'Sode_L', 'Sode_R', 'ChinCord'], 'Gear')
katana = bpy.data.objects['Katana']
bow = bpy.data.objects['Bow']
hair = bpy.data.objects['HairCards']
cap = bpy.data.objects['HairCap']

# atlas UVs: 'UVMap' (first) used for baking. Loft UVs are metric islands; shells get smart projection.
def make_atlas(objs, margin=0.004):
    for ob in objs:
        me = ob.data
        if 'UVMap' in me.uv_layers:
            me.uv_layers.remove(me.uv_layers['UVMap'])
        src = 'LoftUV' if 'LoftUV' in me.uv_layers else 'PatternUV'
        new = me.uv_layers.new(name='UVMap')
        s = me.uv_layers[src]
        for i in range(len(me.loops)):
            new.data[i].uv = s.data[i].uv
        me.uv_layers.active = new
        # move UVMap to index 0 for glTF: rebuild order
        names = [u.name for u in me.uv_layers]
        data = {n: [tuple(me.uv_layers[n].data[i].uv) for i in range(len(me.loops))] for n in names}
        for n in names:
            me.uv_layers.remove(me.uv_layers[n])
        order = ['UVMap'] + [n for n in names if n != 'UVMap']
        for n in order:
            l = me.uv_layers.new(name=n)
            for i, uv in enumerate(data[n]):
                l.data[i].uv = uv
        me.uv_layers.active_index = 0
        for u in me.uv_layers:
            u.active_render = (u.name == 'UVMap')
    # normalise all UVMap coords into 0..1 (uniform) so packing stays in the first tile
    us = []
    for ob in objs:
        l = ob.data.uv_layers['UVMap']
        us += [tuple(d.uv) for d in l.data]
    mnx = min(u for u, _ in us); mny = min(v for _, v in us)
    ext = max(max(u for u, _ in us) - mnx, max(v for _, v in us) - mny) or 1.0
    for ob in objs:
        l = ob.data.uv_layers['UVMap']
        for d in l.data:
            d.uv = ((d.uv[0] - mnx) / ext, (d.uv[1] - mny) / ext)
    for o in bpy.context.view_layer.objects:
        o.select_set(o in objs)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(udim_source='CLOSEST_UDIM', rotate=True, scale=True, margin_method='FRACTION', margin=margin)
    bpy.ops.object.mode_set(mode='OBJECT')


make_atlas([cloth], 0.003)
make_atlas([gear], 0.004)
make_atlas([katana, bow], 0.004)

# hair cap: UV into the dense middle of strand column 0, flowing downwards
me = cap.data
uvc = me.uv_layers.new(name='UVMap') if 'UVMap' not in me.uv_layers else me.uv_layers['UVMap']
for poly in me.polygons:
    for li in poly.loop_indices:
        p = me.vertices[me.loops[li].vertex_index].co
        th = math.atan2(p.x, -p.y)
        uvc.data[li].uv = (0.125 + 0.07 * math.sin(th * 3), 0.2 + (p.z - 1.50) * 2.6)
me.uv_layers.active = uvc
for u in me.uv_layers:
    u.active_render = (u.name == 'UVMap')

# ------------------------------------------------------------------ 5. procedural shaders
class NB:
    def __init__(self, mat):
        mat.use_nodes = True
        self.mat = mat
        self.nt = mat.node_tree
        self.nt.nodes.clear()
        self.x = 0

    def n(self, kind, **kw):
        node = self.nt.nodes.new(kind)
        node.location = (self.x, 0)
        self.x += 30
        for k, v in kw.items():
            if k.startswith('i_'):
                key = k[2:].replace('__', ' ')
                node.inputs[key].default_value = v
            else:
                setattr(node, k, v)
        return node

    def link(self, a, b):
        self.nt.links.new(a, b)

    def math(self, op, a, b=None, clamp=False):
        m = self.n('ShaderNodeMath', operation=op, use_clamp=clamp)
        for i, v in enumerate((a, b)):
            if v is None:
                continue
            if isinstance(v, (int, float)):
                m.inputs[i].default_value = v
            else:
                self.link(v, m.inputs[i])
        return m.outputs[0]

    def mix(self, a, b, fac):
        m = self.n('ShaderNodeMix', data_type='RGBA')
        for sock, v in ((m.inputs[6], a), (m.inputs[7], b), (m.inputs[0], fac)):
            if isinstance(v, (tuple, list)):
                sock.default_value = (*v, 1.0) if len(v) == 3 else v
            elif isinstance(v, (int, float)):
                sock.default_value = v
            else:
                self.link(v, sock)
        return m.outputs[2]

    def mixf(self, a, b, fac):
        m = self.n('ShaderNodeMix', data_type='FLOAT')
        for sock, v in ((m.inputs[2], a), (m.inputs[3], b), (m.inputs[0], fac)):
            if isinstance(v, (int, float)):
                sock.default_value = v
            else:
                self.link(v, sock)
        return m.outputs[0]

    def smooth(self, x, e0, e1):
        m = self.n('ShaderNodeMapRange', interpolation_type='SMOOTHSTEP')
        m.inputs['From Min'].default_value = e0
        m.inputs['From Max'].default_value = e1
        self.link(x, m.inputs['Value'])
        return m.outputs[0]

    def uv(self, name):
        u = self.n('ShaderNodeUVMap', uv_map=name)
        return u.outputs[0]

    def pos(self):
        return self.n('ShaderNodeNewGeometry').outputs['Position']

    def attr(self):
        a = self.n('ShaderNodeVertexColor', layer_name='Mask')
        sep = self.n('ShaderNodeSeparateColor')
        self.link(a.outputs['Color'], sep.inputs[0])
        return sep.outputs[0], sep.outputs[1], sep.outputs[2]

    def scale_vec(self, v, s):
        m = self.n('ShaderNodeVectorMath', operation='SCALE')
        self.link(v, m.inputs[0])
        m.inputs['Scale'].default_value = s
        return m.outputs[0]

    def noise(self, vec, scale, detail=4.0, rough=0.55, dims='3D'):
        t = self.n('ShaderNodeTexNoise', noise_dimensions=dims)
        t.inputs['Scale'].default_value = scale
        t.inputs['Detail'].default_value = detail
        t.inputs['Roughness'].default_value = rough
        self.link(vec, t.inputs['Vector'])
        return t.outputs['Fac']

    def image(self, path, vec, cs='sRGB', interp='Linear'):
        img = bpy.data.images.load(str(path), check_existing=True)
        img.colorspace_settings.name = cs
        t = self.n('ShaderNodeTexImage', image=img, interpolation=interp)
        self.link(vec, t.inputs['Vector'])
        return t

    def finish(self, base, rough, metal, height=None, bump_strength=0.4, bump_dist=0.001, alpha=None):
        bs = self.n('ShaderNodeBsdfPrincipled')
        out = self.n('ShaderNodeOutputMaterial')
        self.link(bs.outputs[0], out.inputs[0])
        for sock, v in ((bs.inputs['Base Color'], base), (bs.inputs['Roughness'], rough), (bs.inputs['Metallic'], metal)):
            if isinstance(v, (int, float)):
                sock.default_value = v
            elif isinstance(v, tuple):
                sock.default_value = (*v, 1)
            else:
                self.link(v, sock)
        if height is not None:
            b = self.n('ShaderNodeBump')
            b.inputs['Strength'].default_value = bump_strength
            b.inputs['Distance'].default_value = bump_dist
            self.link(height, b.inputs['Height'])
            self.link(b.outputs[0], bs.inputs['Normal'])
        if alpha is not None:
            self.link(alpha, bs.inputs['Alpha'])
        # emission tap points for channel bakes
        self.mat['taps'] = 1
        self.taps = {'base': base, 'rough': rough, 'metal': metal}
        self.bsdf = bs
        self.out = out
        TAPS[self.mat.name] = self.taps
        return bs


TAPS = {}


def blood_layer(nb, col, rough, maskG, pos, scale=3.2, drops=True, seed_off=0.0, halo=True):
    """Dried blood: irregular stains with darker rims + droplets."""
    p2 = nb.n('ShaderNodeVectorMath', operation='ADD')
    nb.link(pos, p2.inputs[0])
    p2.inputs[1].default_value = (seed_off, seed_off * 1.7, -seed_off)
    pv = p2.outputs[0]
    n1 = nb.noise(pv, scale, 6.0, 0.62)
    warp = nb.noise(pv, scale * 4.5, 3.0, 0.5)
    nsum = nb.math('ADD', nb.math('MULTIPLY', n1, 0.85), nb.math('MULTIPLY', warp, 0.15))
    thr = nb.math('SUBTRACT', 0.74, nb.math('MULTIPLY', maskG, 0.20))
    hi = nb.math('ADD', thr, 0.035)
    m = nb.n('ShaderNodeMapRange', interpolation_type='SMOOTHSTEP')
    nb.link(nsum, m.inputs['Value'])
    nb.link(thr, m.inputs['From Min'])
    nb.link(hi, m.inputs['From Max'])
    stain = m.outputs[0]
    # soaked halo (lighter, diffused into fabric)
    halo = nb.n('ShaderNodeMapRange', interpolation_type='SMOOTHSTEP')
    nb.link(nsum, halo.inputs['Value'])
    nb.link(nb.math('SUBTRACT', thr, 0.06), halo.inputs['From Min'])
    nb.link(thr, halo.inputs['From Max'])
    halo_v = nb.math('MULTIPLY', halo.outputs[0], 0.35)
    rim = nb.math('MULTIPLY', nb.math('MULTIPLY', stain, nb.math('SUBTRACT', 1.0, stain)), 3.5, clamp=True)
    inner_var = nb.noise(pv, scale * 14, 4.0, 0.6)
    blood_col = nb.mix((0.16, 0.010, 0.010), (0.075, 0.006, 0.006), nb.math('ADD', nb.math('MULTIPLY', inner_var, 0.6), rim, clamp=True))
    if halo:
        col = nb.mix(col, (0.42, 0.10, 0.09), halo_v)
    col = nb.mix(col, blood_col, nb.math('MULTIPLY', stain, 0.94))
    rough = nb.mixf(rough, 0.42, stain)
    if drops:
        vor = nb.n('ShaderNodeTexVoronoi')
        vor.inputs['Scale'].default_value = 38.0
        vor.inputs['Randomness'].default_value = 1.0
        nb.link(pv, vor.inputs['Vector'])
        dsz = nb.math('MULTIPLY', nb.noise(pv, 1.6, 2.0, 0.5), 0.22)
        dz = nb.math('MULTIPLY', nb.math('SUBTRACT', dsz, 0.06, clamp=True), maskG)
        drop = nb.math('LESS_THAN', vor.outputs['Distance'], dz)
        col = nb.mix(col, (0.11, 0.008, 0.008), drop)
        stain = nb.math('MAXIMUM', stain, drop)
    return col, rough, stain


def mat_cloth_white(mat):
    nb = NB(mat)
    R, Gm, B = nb.attr()
    puv = nb.uv('PatternUV')
    pos = nb.pos()
    tile = nb.image(SRC / 'floral_tile.png', nb.scale_vec(puv, 1 / 0.50), 'Non-Color')
    sep = nb.n('ShaderNodeSeparateColor')
    nb.link(tile.outputs['Color'], sep.inputs[0])
    cov, ident, shade = sep.outputs[0], sep.outputs[1], sep.outputs[2]
    show = nb.smooth(nb.math('SUBTRACT', R, ident), -0.02, 0.03)
    pat = nb.math('MULTIPLY', cov, show)
    # embroidery thread colour: deep red in centres/branches, lighter carmine on petals
    petal = nb.mix((0.10, 0.006, 0.010), (0.36, 0.022, 0.030), shade)
    base_n = nb.noise(pos, 9.0, 3.0, 0.5)
    base = nb.mix((0.70, 0.665, 0.62), (0.78, 0.75, 0.705), base_n)
    # warm grime in folds/hem
    hem = nb.smooth(nb.n('ShaderNodeSeparateXYZ').outputs[2], 0.12, 0.0)
    sepz = nb.n('ShaderNodeSeparateXYZ')
    nb.link(pos, sepz.inputs[0])
    hem = nb.smooth(sepz.outputs[2], 0.10, 0.0)
    base = nb.mix(base, (0.56, 0.50, 0.45), nb.math('MULTIPLY', hem, 0.55))
    col = nb.mix(base, petal, nb.math('MULTIPLY', pat, 0.96))
    # collar trim: red edge stripe along the outer collar (B = 1)
    pu = nb.n('ShaderNodeSeparateXYZ')
    nb.link(puv, pu.inputs[0])
    edge = nb.math('MULTIPLY', nb.math('LESS_THAN', pu.outputs[0], 0.0065), B)
    col = nb.mix(col, (0.45, 0.03, 0.04), edge)
    rough = nb.mixf(0.86, 0.58, pat)
    col, rough, stain = blood_layer(nb, col, rough, Gm, pos)
    fine = nb.noise(nb.scale_vec(puv, 1.0), 900.0, 2.0, 0.6)
    wrin = nb.noise(pos, 14.0, 3.0, 0.55)
    h = nb.math('ADD', nb.math('MULTIPLY', fine, 0.25), nb.math('MULTIPLY', pat, 0.55))
    h = nb.math('ADD', h, nb.math('MULTIPLY', wrin, 2.2))
    nb.finish(col, rough, 0.0, h, 0.35, 0.002)


def mat_obi(mat):
    nb = NB(mat)
    R, Gm, B = nb.attr()
    puv = nb.uv('PatternUV')
    pos = nb.pos()
    tile = nb.image(SRC / 'floral_tile.png', nb.scale_vec(puv, 1 / 0.25), 'Non-Color')
    sep = nb.n('ShaderNodeSeparateColor')
    nb.link(tile.outputs['Color'], sep.inputs[0])
    col = nb.mix((0.42, 0.028, 0.035), (0.20, 0.010, 0.016), nb.math('MULTIPLY', sep.outputs[0], 0.75))
    # woven sheen lines
    w = nb.n('ShaderNodeTexWave', wave_type='BANDS', bands_direction='Y')
    w.inputs['Scale'].default_value = 140.0
    nb.link(puv, w.inputs['Vector'])
    col = nb.mix(col, (0.55, 0.05, 0.06), nb.math('MULTIPLY', w.outputs['Fac'], 0.18))
    rough = nb.mixf(0.48, 0.62, sep.outputs[0])
    col, rough, _ = blood_layer(nb, col, rough, Gm, pos, drops=False, halo=False)
    h = nb.math('ADD', nb.math('MULTIPLY', sep.outputs[0], 0.6), nb.math('MULTIPLY', w.outputs['Fac'], 0.2))
    nb.finish(col, rough, 0.0, h, 0.35, 0.0015)


def mat_cord(mat, colr=(0.40, 0.022, 0.03)):
    nb = NB(mat)
    R, Gm, B = nb.attr()
    puv = nb.uv('PatternUV')
    pos = nb.pos()
    w = nb.n('ShaderNodeTexWave', wave_type='BANDS', bands_direction='DIAGONAL')
    w.inputs['Scale'].default_value = 260.0
    nb.link(puv, w.inputs['Vector'])
    col = nb.mix(colr, (colr[0] * 1.45, colr[1] * 1.5, colr[2] * 1.4), w.outputs['Fac'])
    col, rough, _ = blood_layer(nb, col, 0.55, Gm, pos, drops=False, halo=False)
    nb.finish(col, rough, 0.0, w.outputs['Fac'], 0.5, 0.001)


def mat_hat(mat):
    nb = NB(mat)
    R, Gm, B = nb.attr()
    puv = nb.uv('PatternUV')       # (angle 0..1, radius m)
    pos = nb.pos()
    s = nb.n('ShaderNodeSeparateXYZ')
    nb.link(puv, s.inputs[0])
    ang, rad = s.outputs[0], s.outputs[1]
    # spokes (48) and concentric rings (every 3.2 cm)
    spoke = nb.math('ABSOLUTE', nb.math('SUBTRACT', nb.math('FRACT', nb.math('MULTIPLY', ang, 48.0)), 0.5))
    spoke = nb.smooth(spoke, 0.47, 0.495)
    ring = nb.math('ABSOLUTE', nb.math('SUBTRACT', nb.math('FRACT', nb.math('MULTIPLY', rad, 1 / 0.032)), 0.5))
    ring = nb.smooth(ring, 0.44, 0.49)
    lines = nb.math('MAXIMUM', spoke, ring)
    # woven straw strips: checker in (angle*384, radius/6mm)
    cv = nb.n('ShaderNodeCombineXYZ')
    nb.link(nb.math('MULTIPLY', ang, 384.0), cv.inputs[0])
    nb.link(nb.math('MULTIPLY', rad, 1 / 0.0065), cv.inputs[1])
    chk = nb.n('ShaderNodeTexChecker')
    chk.inputs['Scale'].default_value = 1.0
    nb.link(cv.outputs[0], chk.inputs['Vector'])
    weave = chk.outputs['Fac']
    fib = nb.noise(cv.outputs[0], 3.0, 4.0, 0.6)
    base = nb.mix((0.70, 0.65, 0.59), (0.78, 0.74, 0.68), nb.math('ADD', nb.math('MULTIPLY', weave, 0.5), nb.math('MULTIPLY', fib, 0.5)))
    col = nb.mix(base, (0.50, 0.30, 0.28), nb.math('MULTIPLY', lines, 0.7))
    # aged edge
    edge = nb.smooth(rad, 0.27, 0.30)
    col = nb.mix(col, (0.66, 0.60, 0.53), nb.math('MULTIPLY', edge, 0.5))
    col, rough, _ = blood_layer(nb, col, 0.72, Gm, pos, scale=4.0, seed_off=3.3)
    h = nb.math('ADD', nb.math('MULTIPLY', weave, 0.4), nb.math('MULTIPLY', lines, -0.6))
    h = nb.math('ADD', h, nb.math('MULTIPLY', fib, 0.3))
    nb.finish(col, rough, 0.0, h, 0.5, 0.0012)


def mat_plate(mat):
    nb = NB(mat)
    R, Gm, B = nb.attr()
    puv = nb.uv('PatternUV')    # u around arc (m), v along plate (m)
    pos = nb.pos()
    s = nb.n('ShaderNodeSeparateXYZ')
    nb.link(puv, s.inputs[0])
    u, v = s.outputs[0], s.outputs[1]
    # paired lacing holes/cords crossing plate edges every 2.4 cm
    col_u = nb.math('ABSOLUTE', nb.math('SUBTRACT', nb.math('FRACT', nb.math('MULTIPLY', u, 1 / 0.024)), 0.5))
    cord_u = nb.smooth(col_u, 0.10, 0.06)
    vv = nb.math('ABSOLUTE', v)
    near_top = nb.smooth(vv, 0.011, 0.004)
    near_bot = nb.smooth(vv, 0.025, 0.033)
    lace = nb.math('MULTIPLY', cord_u, nb.math('MAXIMUM', near_top, near_bot))
    var = nb.noise(pos, 22.0, 4.0, 0.55)
    base = nb.mix((0.70, 0.67, 0.62), (0.79, 0.765, 0.72), var)
    col = nb.mix(base, (0.42, 0.025, 0.035), lace)
    rough = nb.mixf(0.26, 0.55, lace)
    scratch = nb.noise(nb.scale_vec(pos, 1.0), 180.0, 2.0, 0.7)
    rough = nb.mixf(rough, 0.45, nb.math('MULTIPLY', scratch, 0.35))
    col, rough, _ = blood_layer(nb, col, rough, Gm, pos, scale=3.6, seed_off=1.1)
    h = nb.math('ADD', nb.math('MULTIPLY', lace, 0.8), nb.math('MULTIPLY', scratch, 0.08))
    nb.finish(col, rough, 0.0, h, 0.4, 0.0015)


def mat_saya(mat):
    nb = NB(mat)
    R, Gm, B = nb.attr()
    pos = nb.pos()
    var = nb.noise(pos, 30.0, 3.0, 0.5)
    col = nb.mix((0.72, 0.69, 0.645), (0.79, 0.77, 0.73), var)
    col, rough, _ = blood_layer(nb, col, 0.22, Gm, pos, scale=7.0, seed_off=5.5)
    h = nb.noise(pos, 300.0, 2.0, 0.5)
    nb.finish(col, rough, 0.0, h, 0.05, 0.001)


def mat_tsuka(mat):
    nb = NB(mat)
    R, Gm, B = nb.attr()
    puv = nb.uv('PatternUV')    # u around (~9 cm), v along (~0.28 m)
    pos = nb.pos()
    s = nb.n('ShaderNodeSeparateXYZ')
    nb.link(puv, s.inputs[0])
    u, v = s.outputs[0], s.outputs[1]
    a = nb.math('FRACT', nb.math('ADD', nb.math('MULTIPLY', u, 1 / 0.086), nb.math('MULTIPLY', v, 1 / 0.026)))
    b = nb.math('FRACT', nb.math('SUBTRACT', nb.math('MULTIPLY', u, 1 / 0.086), nb.math('MULTIPLY', v, 1 / 0.026)))
    ca = nb.smooth(nb.math('ABSOLUTE', nb.math('SUBTRACT', a, 0.5)), 0.30, 0.22)
    cb = nb.smooth(nb.math('ABSOLUTE', nb.math('SUBTRACT', b, 0.5)), 0.30, 0.22)
    cord = nb.math('MAXIMUM', ca, cb)
    same = nb.noise(pos, 700.0, 2.0, 0.6)
    skin = nb.mix((0.86, 0.84, 0.79), (0.93, 0.92, 0.88), same)
    col = nb.mix(skin, (0.34, 0.018, 0.026), cord)
    # metal fittings at both ends (fuchi / kashira)
    vv = nb.math('ABSOLUTE', v)
    ends = nb.math('MAXIMUM', nb.smooth(vv, 0.016, 0.012), nb.smooth(vv, 0.252, 0.256))
    col = nb.mix(col, (0.70, 0.69, 0.66), ends)
    metal = nb.mixf(0.0, 1.0, ends)
    rough = nb.mixf(nb.mixf(0.65, 0.55, cord), 0.32, ends)
    col, rough, _ = blood_layer(nb, col, rough, Gm, pos, scale=9.0, drops=False, seed_off=2.2)
    h = nb.math('ADD', cord, nb.math('MULTIPLY', same, 0.2))
    nb.finish(col, rough, metal, h, 0.6, 0.0015)


def mat_iron(mat):
    nb = NB(mat)
    R, Gm, B = nb.attr()
    pos = nb.pos()
    pit = nb.noise(pos, 260.0, 4.0, 0.7)
    col = nb.mix((0.030, 0.028, 0.026), (0.085, 0.078, 0.07), pit)
    rough = nb.mixf(0.45, 0.70, pit)
    nb.finish(col, rough, 0.85, pit, 0.25, 0.001)


def mat_bow(mat):
    nb = NB(mat)
    R, Gm, B = nb.attr()
    puv = nb.uv('PatternUV')
    pos = nb.pos()
    s = nb.n('ShaderNodeSeparateXYZ')
    nb.link(puv, s.inputs[0])
    v = nb.math('ABSOLUTE', s.outputs[1])
    band = nb.math('ABSOLUTE', nb.math('SUBTRACT', nb.math('FRACT', nb.math('MULTIPLY', v, 1 / 0.17)), 0.5))
    band = nb.smooth(band, 0.44, 0.465)
    wrap = nb.n('ShaderNodeTexWave', wave_type='BANDS', bands_direction='Y')
    wrap.inputs['Scale'].default_value = 900.0
    nb.link(puv, wrap.inputs['Vector'])
    var = nb.noise(pos, 18.0, 3.0, 0.5)
    lac = nb.mix((0.36, 0.025, 0.03), (0.50, 0.045, 0.05), var)
    rattan = nb.mix((0.78, 0.71, 0.60), (0.86, 0.80, 0.70), wrap.outputs['Fac'])
    col = nb.mix(lac, rattan, band)
    rough = nb.mixf(0.28, 0.6, band)
    col, rough, _ = blood_layer(nb, col, rough, Gm, pos, scale=6.0, drops=False, seed_off=4.4, halo=False)
    h = nb.math('MULTIPLY', band, nb.math('ADD', 0.6, nb.math('MULTIPLY', wrap.outputs['Fac'], 0.4)))
    nb.finish(col, rough, 0.0, h, 0.5, 0.0015)


def mat_flat(mat, colr, rough):
    nb = NB(mat)
    pos = nb.pos()
    h = nb.noise(pos, 400.0, 2.0, 0.5)
    nb.finish(colr, rough, 0.0, h, 0.1, 0.0005)


def mat_skin(mat):
    nb = NB(mat)
    uvv = nb.uv('UVMap')
    pos = nb.pos()
    mt = C.MPFB_SRC / 'mpfb' / 'data' / 'textures'
    lips = nb.image(mt / 'mpfb_lips.jpg', uvv, 'Non-Color').outputs['Color']
    lids = nb.image(mt / 'mpfb_eyelids.jpg', uvv, 'Non-Color').outputs['Color']
    nails = nb.image(mt / 'mpfb_fingernails.jpg', uvv, 'Non-Color').outputs['Color']
    blot = nb.noise(pos, 45.0, 5.0, 0.6)
    base = nb.mix((0.66, 0.50, 0.45), (0.74, 0.57, 0.52), blot)
    lipf = nb.math('MULTIPLY', nb.n('ShaderNodeRGBToBW').outputs[0], 1.0)
    bw = nb.n('ShaderNodeRGBToBW')
    nb.link(lips, bw.inputs[0])
    lipm = nb.smooth(bw.outputs[0], 0.15, 0.7)
    col = nb.mix(base, (0.26, 0.012, 0.022), lipm)
    bw2 = nb.n('ShaderNodeRGBToBW')
    nb.link(lids, bw2.inputs[0])
    col = nb.mix(col, (0.48, 0.33, 0.32), nb.math('MULTIPLY', bw2.outputs[0], 0.6))
    bw3 = nb.n('ShaderNodeRGBToBW')
    nb.link(nails, bw3.inputs[0])
    col = nb.mix(col, (0.80, 0.62, 0.60), nb.math('MULTIPLY', bw3.outputs[0], 0.7))
    # tabi socks on the feet
    sz = nb.n('ShaderNodeSeparateXYZ')
    nb.link(pos, sz.inputs[0])
    feet = nb.smooth(sz.outputs[2], 0.125, 0.105)
    weave = nb.noise(pos, 600.0, 2.0, 0.6)
    col = nb.mix(col, nb.mix((0.80, 0.78, 0.74), (0.86, 0.84, 0.80), weave), feet)
    rough = nb.mixf(nb.mixf(0.52, 0.30, lipm), 0.88, feet)
    pores = nb.noise(pos, 900.0, 2.0, 0.6)
    nb.finish(col, rough, 0.0, pores, 0.12, 0.0004)


BUILDERS = {
    'M_Cloth': mat_cloth_white, 'M_ClothRed': lambda m: mat_cord(m, (0.42, 0.02, 0.03)),
    'M_Obi': mat_obi, 'M_Cord': mat_cord, 'M_Hat': mat_hat, 'M_Plate': mat_plate,
    'M_Lacing': lambda m: mat_cord(m, (0.40, 0.022, 0.03)), 'M_Saya': mat_saya, 'M_Tsuka': mat_tsuka,
    'M_Dark': mat_iron, 'M_Sageo': lambda m: mat_cord(m, (0.42, 0.02, 0.03)), 'M_BowLimb': mat_bow,
    'M_String': lambda m: mat_flat(m, (0.80, 0.76, 0.68), 0.6),
}
for name, fn in BUILDERS.items():
    m = bpy.data.materials.get(name)
    if m:
        fn(m)
skin = bpy.data.materials.new('M_SkinProc')
mat_skin(skin)
body.data.materials.clear()
body.data.materials.append(skin)

# ------------------------------------------------------------------ 6. bake
sc.render.engine = 'CYCLES'
prefs = bpy.context.preferences.addons['cycles'].preferences
for kind in ('OPTIX', 'CUDA'):
    try:
        prefs.compute_device_type = kind
        prefs.get_devices()
        for d in prefs.devices:
            d.use = True
        break
    except Exception:
        continue
sc.cycles.device = 'GPU'
sc.render.bake.margin = 12
sc.render.bake.use_clear = True


def new_image(name, res, noncolor, alpha=False):
    if name in bpy.data.images:
        bpy.data.images.remove(bpy.data.images[name])
    img = bpy.data.images.new(name, res, res, alpha=alpha, float_buffer=False)
    img.colorspace_settings.name = 'Non-Color' if noncolor else 'sRGB'
    return img


def set_bake_target(mats, img):
    for m in mats:
        nt = m.node_tree
        node = nt.nodes.get('BAKE_TARGET') or nt.nodes.new('ShaderNodeTexImage')
        node.name = 'BAKE_TARGET'
        node.image = img
        uvn = nt.nodes.get('BAKE_UV') or nt.nodes.new('ShaderNodeUVMap')
        uvn.name = 'BAKE_UV'
        uvn.uv_map = 'UVMap'
        nt.links.new(uvn.outputs[0], node.inputs['Vector'])
        for n in nt.nodes:
            n.select = False
        node.select = True
        nt.nodes.active = node


def route_emission(mats, key):
    saved = {}
    for m in mats:
        nt = m.node_tree
        out = [n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL'][0]
        em = nt.nodes.get('BAKE_EMIT') or nt.nodes.new('ShaderNodeEmission')
        em.name = 'BAKE_EMIT'
        taps = TAPS.get(m.name)
        v = taps[key] if taps else None
        for l in list(em.inputs['Color'].links):
            nt.links.remove(l)
        if v is None or isinstance(v, (int, float)):
            val = float(v or 0.0)
            em.inputs['Color'].default_value = (val, val, val, 1)
        elif isinstance(v, tuple):
            em.inputs['Color'].default_value = (*v, 1)
        else:
            nt.links.new(v, em.inputs['Color'])
        saved[m.name] = out.inputs['Surface'].links[0].from_socket if out.inputs['Surface'].links else None
        nt.links.new(em.outputs[0], out.inputs['Surface'])
    return saved


def restore_surface(mats, saved):
    for m in mats:
        nt = m.node_tree
        out = [n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL'][0]
        src = saved.get(m.name)
        if src is not None:
            nt.links.new(src, out.inputs['Surface'])


def bake_set(tag, objs, res, ao=True):
    mats = []
    for o in objs:
        for m in o.data.materials:
            if m and m not in mats:
                mats.append(m)
    for o in bpy.context.view_layer.objects:
        o.select_set(o in objs)
    bpy.context.view_layer.objects.active = objs[0]
    results = {}
    for key, btype, noncolor in (('base', 'EMIT', False), ('rough', 'EMIT', True), ('metal', 'EMIT', True),
                                 ('normal', 'NORMAL', True), ('ao', 'AO', True)):
        if key == 'ao' and not ao:
            continue
        img = new_image('%s_%s' % (tag, key), res, noncolor)
        set_bake_target(mats, img)
        saved = None
        if btype == 'EMIT':
            saved = route_emission(mats, key)
            sc.cycles.samples = 4
        elif btype == 'AO':
            sc.cycles.samples = SAMPLES_AO
        else:
            sc.cycles.samples = 4
        t = time.time()
        bpy.ops.object.bake(type=btype, normal_space='TANGENT', uv_layer='UVMap', margin=12)
        if saved is not None:
            restore_surface(mats, saved)
        path = TEX / ('T_%s_%s.png' % (tag, {'base': 'BaseColor', 'rough': 'Roughness', 'metal': 'Metallic',
                                             'normal': 'Normal', 'ao': 'AO'}[key]))
        img.filepath_raw = str(path)
        img.file_format = 'PNG'
        img.save()
        results[key] = img
        print('BAKED', tag, key, '%.1fs' % (time.time() - t))
    return results


bakes = {}
bakes['Cloth'] = bake_set('Cloth', [cloth], RES)
bakes['Gear'] = bake_set('Gear', [gear], RES)
bakes['Weapons'] = bake_set('Weapons', [katana, bow], max(1024, RES // 2))
bakes['Skin'] = bake_set('Skin', [body], RES)

# hair maps (derived from the strand atlas, no bake)
import shutil
shutil.copyfile(SRC / 'hair_strands.png', TEX / 'T_Hair_BaseColor.png')
hs = bpy.data.images.load(str(TEX / 'T_Hair_BaseColor.png'))

# ------------------------------------------------------------------ 7. final materials
def gltf_settings_group():
    g = bpy.data.node_groups.get('glTF Material Output')
    if g:
        return g
    g = bpy.data.node_groups.new('glTF Material Output', 'ShaderNodeTree')
    g.interface.new_socket('Occlusion', in_out='INPUT', socket_type='NodeSocketFloat')
    g.interface.new_socket('Thickness', in_out='INPUT', socket_type='NodeSocketFloat')
    return g


def final_material(name, maps, double_sided=True):
    m = bpy.data.materials.new(name)
    nb = NB(m)
    uvn = nb.n('ShaderNodeUVMap', uv_map='UVMap').outputs[0]
    def tex(img):
        t = nb.n('ShaderNodeTexImage', image=img)
        nb.link(uvn, t.inputs['Vector'])
        return t
    bs = nb.n('ShaderNodeBsdfPrincipled')
    out = nb.n('ShaderNodeOutputMaterial')
    nb.link(bs.outputs[0], out.inputs[0])
    nb.link(tex(maps['base']).outputs['Color'], bs.inputs['Base Color'])
    nb.link(tex(maps['rough']).outputs['Color'], bs.inputs['Roughness'])
    nb.link(tex(maps['metal']).outputs['Color'], bs.inputs['Metallic'])
    nm = nb.n('ShaderNodeNormalMap', uv_map='UVMap')
    nb.link(tex(maps['normal']).outputs['Color'], nm.inputs['Color'])
    nb.link(nm.outputs[0], bs.inputs['Normal'])
    if 'ao' in maps:
        grp = nb.n('ShaderNodeGroup', node_tree=gltf_settings_group())
        sep = nb.n('ShaderNodeSeparateColor')
        nb.link(tex(maps['ao']).outputs['Color'], sep.inputs[0])
        nb.link(sep.outputs[0], grp.inputs['Occlusion'])
    m.use_backface_culling = not double_sided
    return m


def assign(objs, mat):
    for o in objs:
        o.data.materials.clear()
        o.data.materials.append(mat)


assign([cloth], final_material('MI_Cloth', bakes['Cloth']))
assign([gear], final_material('MI_Gear', bakes['Gear']))
wmat = final_material('MI_Weapons', bakes['Weapons'], double_sided=False)
assign([katana, bow], wmat)
assign([body], final_material('MI_Skin', bakes['Skin'], double_sided=False))

# hair: alpha clip (glTF MASK via 1 - (a < cutoff))
hm = bpy.data.materials.new('MI_Hair')
nb = NB(hm)
uvn = nb.n('ShaderNodeUVMap', uv_map='UVMap').outputs[0]
t = nb.n('ShaderNodeTexImage', image=hs)
nb.link(uvn, t.inputs['Vector'])
bs = nb.n('ShaderNodeBsdfPrincipled')
out = nb.n('ShaderNodeOutputMaterial')
nb.link(bs.outputs[0], out.inputs[0])
nb.link(t.outputs['Color'], bs.inputs['Base Color'])
lt = nb.math('LESS_THAN', t.outputs['Alpha'], 0.40)
nb.link(nb.math('SUBTRACT', 1.0, lt), bs.inputs['Alpha'])
bs.inputs['Roughness'].default_value = 0.42
hm.use_backface_culling = False
try:
    hm.surface_render_method = 'DITHERED'
except Exception:
    pass
assign([hair], hm)
cm = bpy.data.materials.new('MI_HairCap')
nb = NB(cm)
uvn = nb.n('ShaderNodeUVMap', uv_map='UVMap').outputs[0]
t = nb.n('ShaderNodeTexImage', image=hs)
nb.link(uvn, t.inputs['Vector'])
bs = nb.n('ShaderNodeBsdfPrincipled')
out = nb.n('ShaderNodeOutputMaterial')
nb.link(bs.outputs[0], out.inputs[0])
mul = nb.mix(t.outputs['Color'], (0.78, 0.78, 0.80), 0.35)
nb.link(mul, bs.inputs['Base Color'])
bs.inputs['Roughness'].default_value = 0.5
assign([cap], cm)
if eyes:
    eyes.data.materials[0].name = 'MI_Eyes'

# tidy: drop helper layers from export objects except UVMap(+PatternUV kept for re-bakes in .blend)
for m in list(bpy.data.materials):
    if m.users == 0:
        bpy.data.materials.remove(m)
REPORT['seconds'] = time.time() - T0
(WORK / 's3-report.json').write_text(json.dumps(REPORT, indent=1))
bpy.ops.wm.save_as_mainfile(filepath=str(WORK / 's3_mat.blend'))
print('S3 DONE', REPORT)
