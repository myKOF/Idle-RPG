"""Stage 5: exports (GLB/FBX/.blend), review renders, wireframe, turntable, stats report.

blender -b WORK/s4_rig.blend --python-exit-code 1 --python tools/samurai3d/s5_deliver.py -- WORK OUT [steps]
steps: comma list of export,stills,concept,wire,turn,report (default all)
"""
import json
import math
import os
import shutil
import sys
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402

A = C.args()
WORK = Path(A[0]).resolve()
OUT = Path(A[1]).resolve()
STEPS = set((A[2] if len(A) > 2 else 'export,stills,concept,wire,turn,report').split(','))
NAME = 'WhiteSamurai'
for sub in ('model', 'textures', 'renders', 'video'):
    (OUT / sub).mkdir(parents=True, exist_ok=True)
sc = bpy.context.scene
rig = bpy.data.objects['Rig']
MESHES = [o for o in bpy.data.objects if o.type == 'MESH' and o.parent == rig]
ACT = {a.name: a for a in bpy.data.actions}


def set_action(name):
    rig.animation_data_create()
    rig.animation_data.action = ACT[name] if name else None
    if name:
        try:
            slots = rig.animation_data.action_suitable_slots
            if slots:
                rig.animation_data.action_slot = slots[0]
        except Exception:
            pass
    if not name:
        for pb in rig.pose.bones:
            pb.rotation_quaternion = (1, 0, 0, 0)
            pb.location = (0, 0, 0)
    sc.frame_set(1)
    bpy.context.view_layer.update()


# ------------------------------------------------------------------ textures (copy)
def copy_textures():
    for f in sorted((WORK / 'textures').glob('T_*.png')):
        shutil.copyfile(f, OUT / 'textures' / f.name)


# ------------------------------------------------------------------ exports
def export():
    set_action('')
    copy_textures()
    for img in bpy.data.images:
        if img.filepath and 'textures' in img.filepath and img.source == 'FILE':
            img.filepath = str(OUT / 'textures' / Path(img.filepath).name)
    for o in bpy.context.view_layer.objects:
        o.select_set(o == rig or o in MESHES)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.export_scene.gltf(filepath=str(OUT / 'model' / (NAME + '.glb')), export_format='GLB', use_selection=True,
                              export_skins=True, export_animations=False, export_yup=True,
                              export_image_format='AUTO', export_texcoords=True, export_normals=True,
                              export_tangents=True, export_materials='EXPORT')
    bpy.ops.export_scene.fbx(filepath=str(OUT / 'model' / (NAME + '.fbx')), use_selection=True,
                             object_types={'ARMATURE', 'MESH'}, add_leaf_bones=False, bake_anim=False,
                             path_mode='COPY', embed_textures=True, mesh_smooth_type='FACE',
                             use_tspace=True, axis_forward='-Z', axis_up='Y')
    # pack-free source blend referencing the delivered textures
    bpy.ops.wm.save_as_mainfile(filepath=str(OUT / 'model' / (NAME + '.blend')), copy=True)


# ------------------------------------------------------------------ render setup
def setup_render(engine='CYCLES', w=1000, h=1600, samples=128):
    sc.render.engine = engine
    if engine == 'CYCLES':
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
        sc.cycles.samples = samples
        sc.cycles.use_denoising = True
    sc.render.resolution_x, sc.render.resolution_y = w, h
    sc.render.resolution_percentage = 100
    try:
        sc.view_settings.view_transform = 'Khronos PBR Neutral'
    except TypeError:
        sc.view_settings.view_transform = 'Standard'
    sc.view_settings.look = 'None'
    sc.view_settings.exposure = -0.15
    world = sc.world or bpy.data.worlds.new('World')
    sc.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    bg.inputs[0].default_value = (0.022, 0.021, 0.02, 1)
    bg.inputs[1].default_value = 0.5


def studio():
    for ob in list(sc.objects):
        if ob.name.startswith('Studio'):
            bpy.data.objects.remove(ob, do_unlink=True)

    def light(name, loc, energy, size, color=(1, 1, 1), target=(0, 0, 1.1)):
        ld = bpy.data.lights.new(name, 'AREA')
        ld.energy, ld.size, ld.color = energy, size, color
        ob = bpy.data.objects.new(name, ld)
        sc.collection.objects.link(ob)
        ob.location = loc
        ob.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    light('StudioKey', (-2.2, -3.0, 3.4), 640, 2.6, (1.0, 0.96, 0.92))
    light('StudioFill', (2.8, -2.4, 1.6), 170, 3.0, (0.9, 0.94, 1.0))
    light('StudioRim', (1.6, 3.2, 2.9), 700, 2.0)
    light('StudioRim2', (-2.1, 2.9, 1.6), 320, 2.0)
    me = bpy.data.meshes.new('StudioFloor')
    s = 8
    me.from_pydata([(-s, -s, 0), (s, -s, 0), (s, s, 0), (-s, s, 0)], [], [(0, 1, 2, 3)])
    fl = bpy.data.objects.new('StudioFloor', me)
    sc.collection.objects.link(fl)
    m = bpy.data.materials.new('StudioFloorMat')
    m.use_nodes = True
    bs = m.node_tree.nodes['Principled BSDF']
    bs.inputs['Base Color'].default_value = (0.025, 0.024, 0.023, 1)
    bs.inputs['Roughness'].default_value = 0.75
    me.materials.append(m)


def camera(az, el, target_z, ortho=None, lens=None, dist=6.0):
    cam = sc.camera
    if cam is None or not cam.name.startswith('Studio'):
        cd = bpy.data.cameras.new('StudioCam')
        cam = bpy.data.objects.new('StudioCam', cd)
        sc.collection.objects.link(cam)
        sc.camera = cam
    azr, elr = math.radians(az), math.radians(el)
    tgt = Vector((0, 0, target_z))
    d = Vector((math.sin(azr) * math.cos(elr), -math.cos(azr) * math.cos(elr), math.sin(elr)))
    if ortho:
        cam.data.type = 'ORTHO'
        cam.data.ortho_scale = ortho
        cam.location = tgt + d * dist
    else:
        cam.data.type = 'PERSP'
        cam.data.lens = lens
        cam.data.sensor_fit = 'VERTICAL'
        cam.data.sensor_height = 24
        cam.location = tgt + d * dist
    cam.rotation_euler = (tgt - cam.location).to_track_quat('-Z', 'Y').to_euler()
    return cam


def still(path):
    sc.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    print('RENDERED', path)


def stills():
    setup_render('CYCLES', 1000, 1600, 160)
    studio()
    set_action('')
    for name, az in (('front', 0), ('side_left', 90), ('back', 180), ('side_right', -90), ('three_quarter', 35)):
        camera(az, 3, 1.0, ortho=2.3)
        still(OUT / 'renders' / ('%s_Apose_%s.png' % (NAME, name)))
    camera(0, 2, 1.56, ortho=0.62)
    sc.render.resolution_x, sc.render.resolution_y = 1400, 1400
    set_action('Pose_Concept')
    still(OUT / 'renders' / ('%s_closeup_face.png' % NAME))
    camera(25, 6, 1.32, ortho=1.1)
    still(OUT / 'renders' / ('%s_closeup_upper.png' % NAME))
    camera(-20, 0, 0.55, ortho=1.2)
    still(OUT / 'renders' / ('%s_closeup_skirt.png' % NAME))


def concept():
    setup_render('CYCLES', 1036, 1940, 192)
    studio()
    set_action('Pose_Concept')
    for name, az in (('front', 6), ('side', 90), ('back', 186)):
        camera(az, 2, 0.98, lens=85, dist=7.7)
        still(OUT / 'renders' / ('%s_concept_pose_%s.png' % (NAME, name)))


def wire():
    setup_render('BLENDER_EEVEE', 1000, 1600)
    studio()
    set_action('')
    flat = bpy.data.materials.new('WireBase')
    flat.use_nodes = True
    flat.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.30, 0.31, 0.33, 1)
    flat.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.8
    line = bpy.data.materials.new('WireLine')
    line.use_nodes = True
    lb = line.node_tree.nodes['Principled BSDF']
    lb.inputs['Base Color'].default_value = (0, 0, 0, 1)
    lb.inputs['Emission Color'].default_value = (0.55, 0.85, 1.0, 1)
    lb.inputs['Emission Strength'].default_value = 1.2
    saved = {}
    copies = []
    for o in MESHES:
        saved[o.name] = list(o.data.materials)
        o.data.materials.clear()
        o.data.materials.append(flat)
        c = o.copy()
        c.data = o.data.copy()
        c.data.materials.clear()
        c.data.materials.append(line)
        sc.collection.objects.link(c)
        w = c.modifiers.new('Wire', 'WIREFRAME')
        w.thickness = 0.0016
        w.use_even_offset = False
        w.use_relative_offset = False
        w.offset = 0.6
        copies.append(c)
    for name, az, z, s in (('front', 0, 1.0, 2.3), ('back', 180, 1.0, 2.3), ('side', 90, 1.0, 2.3),
                           ('head', 20, 1.45, 0.9)):
        camera(az, 3, z, ortho=s)
        still(OUT / 'renders' / ('%s_wireframe_%s.png' % (NAME, name)))
    for c in copies:
        bpy.data.objects.remove(c, do_unlink=True)
    for o in MESHES:
        o.data.materials.clear()
        for m in saved[o.name]:
            o.data.materials.append(m)


def turntable(frames=150):
    setup_render('BLENDER_EEVEE', 720, 1080)
    try:
        sc.eevee.taa_render_samples = 48
        sc.eevee.use_raytracing = True
        sc.eevee.use_shadows = True
    except Exception:
        pass
    studio()
    set_action('')
    pivot = bpy.data.objects.new('StudioTurn', None)
    sc.collection.objects.link(pivot)
    camera(0, 6, 1.0, lens=50, dist=5.2)
    bpy.context.view_layer.update()  # 新建物件的 matrix_world 要更新後才是真值
    cam = sc.camera
    cam_world = cam.matrix_world.copy()
    cam.parent = pivot
    cam.matrix_world = cam_world
    for ln in [o for o in sc.objects if o.name.startswith('StudioRim') or o.name.startswith('StudioKey') or o.name.startswith('StudioFill')]:
        mw = ln.matrix_world.copy()
        ln.parent = pivot
        ln.matrix_world = mw
    pivot.rotation_euler = (0, 0, 0)
    pivot.keyframe_insert('rotation_euler', frame=1)
    pivot.rotation_euler = (0, 0, 2 * math.pi)
    pivot.keyframe_insert('rotation_euler', frame=frames + 1)
    try:
        for fc in pivot.animation_data.action.layers[0].strips[0].channelbags[0].fcurves:
            for k in fc.keyframe_points:
                k.interpolation = 'LINEAR'
    except Exception:
        for fc in pivot.animation_data.action.fcurves:
            for k in fc.keyframe_points:
                k.interpolation = 'LINEAR'
    sc.frame_start, sc.frame_end = 1, frames
    sc.render.fps = 30
    # 先輸出 PNG 序列（Blender 直接寫 MP4 在背景模式下整片黑），再由 encode_turntable.py 用 ffmpeg 合成
    sc.render.image_settings.file_format = 'PNG'
    sc.render.image_settings.color_mode = 'RGB'
    sc.render.filepath = str(OUT / 'video' / 'frames' / 'turn_####')
    bpy.ops.render.render(animation=True)
    print('RENDERED turntable')


def report():
    set_action('')
    deps = bpy.context.evaluated_depsgraph_get()
    rows = []
    total = 0
    for o in MESHES:
        me = o.evaluated_get(deps).to_mesh()
        me.calc_loop_triangles()
        t = len(me.loop_triangles)
        rows.append({'object': o.name, 'triangles': t, 'vertices': len(o.data.vertices),
                     'materials': [m.name for m in o.data.materials if m],
                     'max_influences': max((len(v.groups) for v in o.data.vertices), default=0)})
        total += t
        o.evaluated_get(deps).to_mesh_clear()
    tex = []
    for f in sorted((OUT / 'textures').glob('*.png')):
        img = bpy.data.images.load(str(f))
        tex.append({'file': f.name, 'size': list(img.size), 'kb': round(f.stat().st_size / 1024)})
        bpy.data.images.remove(img)
    mats = sorted({m for r in rows for m in r['materials']})
    files = {p.name: round(p.stat().st_size / 1024 / 1024, 2) for p in (OUT / 'model').glob('*') if p.is_file()}
    rep = {
        'triangles_total': total, 'triangle_limit': 100000, 'objects': rows,
        'materials': mats, 'draw_calls_estimate': sum(len(r['materials']) for r in rows),
        'bones_total': len(rig.data.bones), 'deform_bones': sum(1 for b in rig.data.bones if b.use_deform),
        'helper_bones': [b.name for b in rig.data.bones if b.name.startswith(('skirt_', 'sleeve_', 'hair_', 'weapon_', 'hat'))],
        'textures': tex, 'model_files_mb': files, 'actions_in_blend': [a.name for a in bpy.data.actions],
    }
    (OUT / 'report.json').write_text(json.dumps(rep, indent=1, ensure_ascii=False))
    print('REPORT', total, len(mats))


if 'export' in STEPS:
    export()
if 'stills' in STEPS:
    stills()
if 'concept' in STEPS:
    concept()
if 'wire' in STEPS:
    wire()
if 'turn' in STEPS:
    turntable()
if 'report' in STEPS:
    report()
print('S5 DONE')
