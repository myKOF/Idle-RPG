"""Stage 4: helper bones, skin weights, deformation test action, concept pose.

blender -b WORK/s3_mat.blend --python-exit-code 1 --python tools/samurai3d/s4_rig.py -- WORK
"""
import json
import math
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector, Matrix, Quaternion
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402

WORK = Path(C.args()[0]).resolve()
sc = bpy.context.scene
rig = bpy.data.objects['Rig']
body = bpy.data.objects['Body']
REPORT = {}

# reference full body (before hidden-surface removal) for weight transfer
with bpy.data.libraries.load(str(WORK / 's2_geo.blend'), link=False) as (src, dst):
    dst.objects = ['Body']
ref = dst.objects[0]
ref.name = 'BodyRef'
sc.collection.objects.link(ref)
for m in list(ref.modifiers):
    ref.modifiers.remove(m)
ref.parent = None


def bh(n):
    return rig.matrix_world @ rig.data.bones[n].head_local


def bt(n):
    return rig.matrix_world @ rig.data.bones[n].tail_local


# ------------------------------------------------------------------ helper bones
C.set_active(rig)
bpy.ops.object.mode_set(mode='EDIT')
eb = rig.data.edit_bones


def add_bone(name, head, tail, parent, deform=True):
    b = eb.new(name)
    b.head, b.tail = head, tail
    b.parent = eb[parent]
    b.use_deform = deform
    b.roll = 0.0
    return b


SKIRT_ANG = [('F', 0), ('FL', 45), ('L', 90), ('BL', 135), ('B', 180), ('BR', 225), ('R', 270), ('FR', 315)]
SKIRT_Z = [0.93, 0.66, 0.36, 0.05]
SKIRT_R = [0.12, 0.17, 0.22, 0.27]
for key, deg in SKIRT_ANG:
    th = math.radians(deg)
    d = Vector((math.sin(th), -math.cos(th), 0))
    prev = 'pelvis'
    for i in range(3):
        h = Vector((0, 0.015, SKIRT_Z[i])) + d * SKIRT_R[i] * (0.85 if abs(math.cos(th)) > 0.6 else 1.0)
        t = Vector((0, 0.015, SKIRT_Z[i + 1])) + d * SKIRT_R[i + 1] * (0.85 if abs(math.cos(th)) > 0.6 else 1.0)
        name = 'skirt_%s_%02d' % (key, i + 1)
        add_bone(name, h, t, prev)
        if i > 0:
            eb[name].use_connect = True
        prev = name

for s in ('l', 'r'):
    sh, el, wr = bh('upperarm_' + s), bh('lowerarm_' + s), bh('hand_' + s)
    c = el.lerp(wr, 0.45)
    add_bone('sleeve_%s_01' % s, c, c + Vector((0, 0, -0.15)), 'lowerarm_' + s)
    add_bone('sleeve_%s_02' % s, c + Vector((0, 0, -0.15)), c + Vector((0, 0, -0.32)), 'sleeve_%s_01' % s)
    eb['sleeve_%s_02' % s].use_connect = True
    c2 = sh.lerp(el, 0.6)
    add_bone('sleeve_%s_up' % s, c2, c2 + Vector((0, 0, -0.14)), 'upperarm_' + s)

HAIR = {
    'hair_FL': ([(0.075, -0.070, 1.58), (0.085, -0.085, 1.45), (0.09, -0.11, 1.32)], 'head'),
    'hair_FR': ([(-0.075, -0.070, 1.58), (-0.085, -0.085, 1.45), (-0.09, -0.11, 1.32)], 'head'),
    'hair_BL': ([(0.06, 0.07, 1.60), (0.09, 0.13, 1.40), (0.10, 0.16, 1.18), (0.10, 0.17, 0.96)], 'head'),
    'hair_BC': ([(0.0, 0.08, 1.60), (0.0, 0.14, 1.40), (0.0, 0.17, 1.18), (0.0, 0.17, 0.94)], 'head'),
    'hair_BR': ([(-0.06, 0.07, 1.60), (-0.09, 0.13, 1.40), (-0.10, 0.16, 1.18), (-0.10, 0.17, 0.96)], 'head'),
    'hair_SL': ([(0.085, 0.0, 1.58), (0.14, 0.03, 1.38), (0.17, 0.05, 1.12), (0.19, 0.06, 0.70)], 'head'),
    'hair_SR': ([(-0.085, 0.0, 1.58), (-0.14, 0.03, 1.38), (-0.16, 0.05, 1.15)], 'head'),
}
for key, (pts, parent) in HAIR.items():
    prev = parent
    for i in range(len(pts) - 1):
        name = '%s_%02d' % (key, i + 1)
        add_bone(name, Vector(pts[i]), Vector(pts[i + 1]), prev)
        if i > 0:
            eb[name].use_connect = True
        prev = name

# weapons / hat sockets
kat = bpy.data.objects['Katana']
kv = [kat.matrix_world @ v.co for v in kat.data.vertices]
tsuba = Vector((0.035, -0.205, 0.935))
tip = Vector((0.455, 0.115, 0.575))
add_bone('weapon_katana', tsuba, tsuba + (tip - tsuba).normalized() * 0.25, 'pelvis')
bow = bpy.data.objects['Bow']
bv = [bow.matrix_world @ v.co for v in bow.data.vertices]
bc = sum(bv, Vector()) / len(bv)
bmin = min(bv, key=lambda p: p.z)
bmax = max(bv, key=lambda p: p.z)
add_bone('weapon_bow', bc, bc + (bmax - bmin).normalized() * 0.3, 'spine_03')
add_bone('hat', bh('head') + Vector((0, 0, 0.13)), bh('head') + Vector((0, 0, 0.25)), 'head')
bpy.ops.object.mode_set(mode='OBJECT')
BONES = [b.name for b in rig.data.bones]

# ------------------------------------------------------------------ weights
def clear_groups(ob):
    ob.vertex_groups.clear()


def transfer_from_ref(ob, vert_filter=None):
    """Copy body weights onto ob (nearest face interpolated), via a temporary modifier."""
    for g in ref.vertex_groups:
        if g.name in BONES and g.name not in ob.vertex_groups:
            ob.vertex_groups.new(name=g.name)
    m = ob.modifiers.new('wt', 'DATA_TRANSFER')
    m.object = ref
    m.use_vert_data = True
    m.data_types_verts = {'VGROUP_WEIGHTS'}
    m.vert_mapping = 'POLYINTERP_NEAREST'
    m.layers_vgroup_select_src = 'ALL'
    m.layers_vgroup_select_dst = 'NAME'
    C.set_active(ob)
    bpy.ops.object.datalayout_transfer(modifier=m.name)
    bpy.ops.object.modifier_apply(modifier=m.name)
    # keep only deform bones
    for g in list(ob.vertex_groups):
        if g.name not in BONES:
            ob.vertex_groups.remove(g)


def weights_of(ob, vi):
    return {ob.vertex_groups[e.group].name: e.weight for e in ob.data.vertices[vi].groups}


def set_weights(ob, vi, wd):
    v = ob.data.vertices[vi]
    for e in list(v.groups):
        ob.vertex_groups[e.group].remove([vi])
    tot = sum(wd.values())
    if tot <= 0:
        return
    for n, w in wd.items():
        if w / tot < 0.004:
            continue
        g = ob.vertex_groups.get(n) or ob.vertex_groups.new(name=n)
        g.add([vi], w / tot, 'REPLACE')


def blend(a, b, t):
    out = {}
    for k in set(a) | set(b):
        out[k] = a.get(k, 0) * (1 - t) + b.get(k, 0) * t
    return out


def part_codes(ob):
    at = ob.data.attributes.get('part')
    if at is None:
        return [0] * len(ob.data.vertices)
    vals = [0] * len(at.data)
    at.data.foreach_get('value', vals)
    return vals


def skirt_chain_weights(p):
    th = math.degrees(math.atan2(p.x, -(p.y - 0.015))) % 360
    k0 = int(th // 45) % 8
    k1 = (k0 + 1) % 8
    f = (th - k0 * 45) / 45
    f = f * f * (3 - 2 * f)
    out = {}
    z = p.z
    # along chain: bones span SKIRT_Z segments
    for (key, _), wk in ((SKIRT_ANG[k0], 1 - f), (SKIRT_ANG[k1], f)):
        for i in range(3):
            z0, z1 = SKIRT_Z[i], SKIRT_Z[i + 1]
            c = (z0 + z1) / 2
            half = (z0 - z1) / 2
            w = max(0.0, 1 - abs(z - c) / (half * 1.6))
            if w > 0:
                out['skirt_%s_%02d' % (key, i + 1)] = out.get('skirt_%s_%02d' % (key, i + 1), 0) + w * wk
    return out


# Cloth
cloth = bpy.data.objects['Cloth']
clear_groups(cloth)
transfer_from_ref(cloth)
codes = part_codes(cloth)
for v in cloth.data.vertices:
    p = cloth.matrix_world @ v.co
    code = codes[v.index]
    base = weights_of(cloth, v.index)
    if code in (1, 2):           # skirt / front panel
        chain = skirt_chain_weights(p)
        t = C.smoothstep(0.96, 0.80, p.z)
        # upper skirt: pelvis dominated (no leg pull through the fabric)
        upper = {'pelvis': 1.0}
        upper = blend(upper, base, 0.25) if p.z > 0.9 else upper
        set_weights(cloth, v.index, blend(upper, chain, t))
    elif code in (5, 6):         # sleeves
        s = 'l' if code == 5 else 'r'
        sh, el, wr = bh('upperarm_' + s), bh('lowerarm_' + s), bh('hand_' + s)
        axis_pt = None
        # closest point on the arm polyline
        best = None
        for a, b in ((sh, el), (el, wr)):
            d = b - a
            t = max(0, min(1, (p - a).dot(d) / d.length_squared))
            q = a + d * t
            if best is None or (p - q).length < (p - best).length:
                best = q
        drop = max(0.0, best.z - p.z)
        hang = C.smoothstep(0.04, 0.16, drop)
        along = (p - sh).dot((wr - sh).normalized()) / (wr - sh).length
        arm = {k: w for k, w in base.items() if k.startswith(('upperarm', 'lowerarm', 'hand', 'clavicle', 'spine'))}
        if not arm:
            arm = {'lowerarm_' + s: 1.0}
        h1 = C.smoothstep(0.10, 0.24, drop)
        helper = {('sleeve_%s_01' % s): 1 - h1, ('sleeve_%s_02' % s): h1}
        if along < 0.55:
            k = C.smoothstep(0.30, 0.55, along)
            helper = blend({('sleeve_%s_up' % s): 1.0}, helper, k)
        set_weights(cloth, v.index, blend(arm, helper, hang))
    elif code == 10:             # bow knot + tails at the right hip
        hz = C.smoothstep(1.10, 0.80, p.z)
        set_weights(cloth, v.index, blend({'pelvis': 1.0}, {'thigh_r': 0.6, 'pelvis': 0.4}, hz))
    else:
        # torso garments: drop finger/hand influences, soften leg pull on the peplum
        wd = {k: w for k, w in base.items() if not k.startswith(('index', 'middle', 'ring', 'pinky', 'thumb'))}
        if p.z < 1.0:
            legs = sum(w for k, w in wd.items() if k.startswith(('thigh', 'calf')))
            if legs > 0:
                for k in list(wd):
                    if k.startswith(('thigh', 'calf')):
                        wd[k] *= 0.35
                wd['pelvis'] = wd.get('pelvis', 0) + legs * 0.65
        set_weights(cloth, v.index, wd)

# Gear
gear = bpy.data.objects['Gear']
clear_groups(gear)
codes = part_codes(gear)
for v in gear.data.vertices:
    p = gear.matrix_world @ v.co
    code = codes[v.index]
    if code == 11:
        set_weights(gear, v.index, {'hat': 1.0})
    elif code == 14:
        set_weights(gear, v.index, {'head': 1.0})
    else:
        s = 'l' if p.x > 0 else 'r'
        a, b = bh('upperarm_' + s), bt('upperarm_' + s)
        sv = (p - a).dot((b - a).normalized())
        k = C.smoothstep(-0.03, 0.05, sv)
        set_weights(gear, v.index, {'upperarm_' + s: 0.45 + 0.55 * k, 'clavicle_' + s: 0.55 * (1 - k)})

# Hair
hair = bpy.data.objects['HairCards']
cap = bpy.data.objects['HairCap']
segs = []
for b in rig.data.bones:
    if b.name.startswith('hair_'):
        segs.append((b.name, rig.matrix_world @ b.head_local, rig.matrix_world @ b.tail_local))
head_c = Vector((0, -0.01, 1.62))
for ob in (hair,):
    clear_groups(ob)
    for v in ob.data.vertices:
        p = ob.matrix_world @ v.co
        d_head = (p - head_c).length
        if d_head < 0.115 and p.z > 1.50:
            set_weights(ob, v.index, {'head': 1.0})
            continue
        ds = []
        for n, a, b in segs:
            d = b - a
            t = max(0, min(1, (p - a).dot(d) / d.length_squared))
            ds.append(((p - (a + d * t)).length, n))
        ds.sort()
        (d0, n0), (d1, n1) = ds[0], ds[1]
        w0, w1 = 1 / (d0 + 0.01) ** 2, 1 / (d1 + 0.01) ** 2
        wd = {n0: w0, n1: w1}
        hk = C.smoothstep(0.17, 0.10, d_head)
        set_weights(ob, v.index, blend(wd, {'head': 1.0}, hk))
clear_groups(cap)
cap.vertex_groups.new(name='head').add(list(range(len(cap.data.vertices))), 1.0, 'REPLACE')

for ob, bone in ((kat, 'weapon_katana'), (bow, 'weapon_bow')):
    clear_groups(ob)
    ob.vertex_groups.new(name=bone).add(list(range(len(ob.data.vertices))), 1.0, 'REPLACE')

# parent + armature modifiers, limit 4 influences, normalise
for ob in (cloth, gear, hair, cap, kat, bow, body, bpy.data.objects.get('Eyes')):
    if ob is None:
        continue
    mw = ob.matrix_world.copy()
    ob.parent = rig
    ob.matrix_world = mw
    if not any(m.type == 'ARMATURE' for m in ob.modifiers):
        m = ob.modifiers.new('Armature', 'ARMATURE')
        m.object = rig
    for m in ob.modifiers:
        if m.type == 'ARMATURE':
            m.object = rig
    C.set_active(ob)
    bpy.ops.object.vertex_group_limit_total(limit=4)
    bpy.ops.object.vertex_group_normalize_all(lock_active=False)
bpy.data.objects.remove(ref, do_unlink=True)

# ------------------------------------------------------------------ poses / actions
C.set_active(rig)
bpy.ops.object.mode_set(mode='POSE')
PB = rig.pose.bones


def reset():
    for pb in PB:
        pb.rotation_mode = 'QUATERNION'
        pb.rotation_quaternion = (1, 0, 0, 0)
        pb.location = (0, 0, 0)
    bpy.context.view_layer.update()


def aim(name, target_dir, twist=0.0):
    pb = PB[name]
    bpy.context.view_layer.update()
    M = pb.matrix.copy()
    cur = M.to_3x3().col[1].normalized()
    q = cur.rotation_difference(Vector(target_dir).normalized())
    R = q.to_matrix().to_4x4()
    head = M.translation.copy()
    N = R @ M
    if twist:
        N = Matrix.Rotation(twist, 4, Vector(target_dir).normalized()) @ N
    N.translation = head
    pb.matrix = N
    bpy.context.view_layer.update()


def rot_world(name, axis, deg):
    pb = PB[name]
    bpy.context.view_layer.update()
    M = pb.matrix.copy()
    head = M.translation.copy()
    N = Matrix.Rotation(math.radians(deg), 4, Vector(axis)) @ M
    N.translation = head
    pb.matrix = N
    bpy.context.view_layer.update()


def key_all(frame):
    for pb in PB:
        pb.keyframe_insert('rotation_quaternion', frame=frame)
        pb.keyframe_insert('location', frame=frame)


def hang_helpers():
    for s in ('l', 'r'):
        aim('sleeve_%s_up' % s, (0, 0.05, -1))
        aim('sleeve_%s_01' % s, (0, 0.08, -1))
        aim('sleeve_%s_02' % s, (0, 0.05, -1))


def concept_pose():
    reset()
    # head bowed, hips slightly shifted
    rot_world('pelvis', (0, 1, 0), 2.0)
    rot_world('spine_03', (1, 0, 0), -2.0)
    rot_world('neck_01', (1, 0, 0), 6.0)
    rot_world('head', (1, 0, 0), 7.0)
    # right arm hangs relaxed, a little forward
    aim('upperarm_r', (-0.18, -0.10, -1.0))
    aim('lowerarm_r', (-0.10, -0.35, -1.0))
    aim('hand_r', (-0.05, -0.30, -1.0))
    # left hand rests on the scabbard mouth at the left hip
    aim('upperarm_l', (0.25, -0.18, -1.0))
    aim('lowerarm_l', (-0.55, -0.75, -0.35))
    aim('hand_l', (-0.75, -0.55, -0.10))
    for f in ('index', 'middle', 'ring', 'pinky'):
        for i, ang in ((1, 35), (2, 40), (3, 25)):
            pb = PB['%s_%02d_l' % (f, i)]
            pb.rotation_quaternion = Quaternion((1, 0, 0), math.radians(ang)) @ Quaternion()
            pb2 = PB['%s_%02d_r' % (f, i)]
            pb2.rotation_quaternion = Quaternion((1, 0, 0), math.radians(ang * 0.6))
    hang_helpers()
    for k in ('hair_FL_01', 'hair_FR_01'):
        rot_world(k, (1, 0, 0), -4)


def walk_test(frames=24):
    act = bpy.data.actions.new('AnimTest_Walk')
    rig.animation_data_create()
    rig.animation_data.action = act
    for i in range(0, frames + 1, 3):
        reset()
        ph = 2 * math.pi * i / frames
        aim('upperarm_l', (0.25, -0.05, -1.0))
        aim('upperarm_r', (-0.25, -0.05, -1.0))
        rot_world('upperarm_l', (1, 0, 0), 18 * math.sin(ph))
        rot_world('upperarm_r', (1, 0, 0), -18 * math.sin(ph))
        rot_world('thigh_l', (1, 0, 0), -26 * math.sin(ph))
        rot_world('thigh_r', (1, 0, 0), 26 * math.sin(ph))
        rot_world('calf_l', (1, 0, 0), 28 * max(0, math.sin(ph + 1.2)))
        rot_world('calf_r', (1, 0, 0), 28 * max(0, math.sin(ph + 1.2 + math.pi)))
        rot_world('spine_02', (0, 0, 1), 6 * math.sin(ph))
        # skirt chains follow the legs (front/back) at 60%
        for key, deg in SKIRT_ANG:
            side = math.sin(math.radians(deg))
            front = -math.cos(math.radians(deg))
            leg = -26 * math.sin(ph) * (0.5 + 0.5 * side) + 26 * math.sin(ph) * (0.5 - 0.5 * side)
            rot_world('skirt_%s_01' % key, (1, 0, 0), 0.55 * leg)
        hang_helpers()
        key_all(i + 1)
    return act


act_walk = walk_test()
concept_pose()
act_c = bpy.data.actions.new('Pose_Concept')
rig.animation_data.action = act_c
key_all(1)
for a in (act_walk, act_c):
    a.use_fake_user = True
rig.animation_data.action = None
reset()
bpy.ops.object.mode_set(mode='OBJECT')

# ------------------------------------------------------------------ report
def count_tris(ob):
    deps = bpy.context.evaluated_depsgraph_get()
    me = ob.evaluated_get(deps).to_mesh()
    me.calc_loop_triangles()
    n = len(me.loop_triangles)
    ob.evaluated_get(deps).to_mesh_clear()
    return n


tris = {o.name: count_tris(o) for o in bpy.data.objects if o.type == 'MESH' and o.parent == rig}
REPORT['tris'] = tris
REPORT['total_tris'] = sum(tris.values())
REPORT['bones'] = len(rig.data.bones)
REPORT['deform_bones'] = sum(1 for b in rig.data.bones if b.use_deform)
REPORT['materials'] = sorted({m.name for o in bpy.data.objects if o.parent == rig for m in o.data.materials if m})
(WORK / 's4-report.json').write_text(json.dumps(REPORT, indent=1))
bpy.ops.wm.save_as_mainfile(filepath=str(WORK / 's4_rig.blend'))
print('S4 DONE', REPORT['total_tris'], REPORT['bones'])
