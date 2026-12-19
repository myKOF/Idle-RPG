"""Render orthographic/perspective review views of a samurai .blend.

blender -b BLEND --python tools/samurai3d/render_views.py -- OUT_PREFIX [engine] [res] [views]
views: comma list of front,side,back,left,threeq,face,concept
"""
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402

a = C.args()
OUT = Path(a[0]).resolve()
ENGINE = a[1] if len(a) > 1 else 'EEVEE'
RES = int(a[2]) if len(a) > 2 else 900
VIEWS = (a[3] if len(a) > 3 else 'front,side,back').split(',')
OUT.parent.mkdir(parents=True, exist_ok=True)

sc = bpy.context.scene
for ob in list(sc.objects):
    if ob.name.startswith(('ReviewCam', 'ReviewLight', 'ReviewFloor')):
        bpy.data.objects.remove(ob, do_unlink=True)

if ENGINE == 'CYCLES':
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
    sc.cycles.samples = 96
    sc.cycles.use_denoising = True
elif ENGINE == 'WORKBENCH':
    sc.render.engine = 'BLENDER_WORKBENCH'
    sc.display.shading.light = 'STUDIO'
    sc.display.shading.color_type = 'MATERIAL'
else:
    sc.render.engine = 'BLENDER_EEVEE'
    try:
        sc.eevee.taa_render_samples = 32
        sc.eevee.use_shadows = True
        sc.eevee.use_raytracing = True
    except Exception:
        pass

sc.render.resolution_x = int(RES * 0.62)
sc.render.resolution_y = RES
sc.render.film_transparent = False
try:
    sc.view_settings.view_transform = 'Khronos PBR Neutral'
except TypeError:
    sc.view_settings.view_transform = 'Standard'
sc.view_settings.look = 'None'
sc.view_settings.exposure = -0.15
ACTION = a[4] if len(a) > 4 else ''
rig = bpy.data.objects.get('Rig')
if rig and ACTION:
    rig.animation_data_create()
    rig.animation_data.action = bpy.data.actions[ACTION]
    try:
        rig.animation_data.action_slot = rig.animation_data.action_suitable_slots[0]
    except Exception:
        pass
    sc.frame_set(int(a[5]) if len(a) > 5 else 1)

world = sc.world or bpy.data.worlds.new('World')
sc.world = world
world.use_nodes = True
bg = world.node_tree.nodes.get('Background')
bg.inputs[0].default_value = (0.035, 0.032, 0.03, 1)
bg.inputs[1].default_value = 0.6


def light(name, kind, loc, energy, size=1.0, color=(1, 1, 1)):
    ld = bpy.data.lights.new(name, kind)
    ld.energy = energy
    ld.color = color
    if kind == 'AREA':
        ld.size = size
    ob = bpy.data.objects.new(name, ld)
    sc.collection.objects.link(ob)
    ob.location = loc
    d = Vector((0, 0, 1.1)) - Vector(loc)
    ob.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    return ob


light('ReviewLightKey', 'AREA', (-2.2, -3.0, 3.2), 650, 2.5, (1.0, 0.97, 0.93))
light('ReviewLightFill', 'AREA', (2.8, -2.2, 1.6), 180, 3.0, (0.9, 0.93, 1.0))
light('ReviewLightRim', 'AREA', (1.5, 3.2, 2.8), 700, 2.0)
light('ReviewLightRim2', 'AREA', (-2.0, 2.8, 1.5), 300, 2.0)

floor_me = bpy.data.meshes.new('ReviewFloor')
s = 6
floor_me.from_pydata([(-s, -s, 0), (s, -s, 0), (s, s, 0), (-s, s, 0)], [], [(0, 1, 2, 3)])
floor = bpy.data.objects.new('ReviewFloor', floor_me)
sc.collection.objects.link(floor)
fm = bpy.data.materials.new('ReviewFloorMat')
fm.use_nodes = True
fm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.03, 0.028, 0.026, 1)
fm.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.8
floor_me.materials.append(fm)

cam_d = bpy.data.cameras.new('ReviewCam')
cam = bpy.data.objects.new('ReviewCam', cam_d)
sc.collection.objects.link(cam)
sc.camera = cam

VIEW = {
    # name: (azimuth deg around Z from -Y front, elevation, ortho_scale, target z, lens or None)
    'front': (0, 0, 2.25, 1.0, None),
    'side': (90, 0, 2.25, 1.0, None),      # character's left side (camera at +X)
    'right': (-90, 0, 2.25, 1.0, None),
    'back': (180, 0, 2.25, 1.0, None),
    'threeq': (35, 6, 2.25, 1.0, None),
    'face': (0, 4, 0.55, 1.58, None),
    'faceup': (0, -12, 0.6, 1.56, None),
    'upper': (0, 2, 1.15, 1.35, None),
    'lower': (0, 2, 1.2, 0.55, None),
    'concept': (8, 3, 2.25, 1.02, 85),
}
for v in VIEWS:
    az, el, scale, tz, lens = VIEW[v]
    r = 6.0
    azr, elr = math.radians(az), math.radians(el)
    pos = Vector((r * math.sin(azr) * math.cos(elr), -r * math.cos(azr) * math.cos(elr),
                  tz + r * math.sin(elr)))
    cam.location = pos
    cam.rotation_euler = (Vector((0, 0, tz)) - pos).to_track_quat('-Z', 'Y').to_euler()
    if lens:
        cam_d.type = 'PERSP'
        cam_d.lens = lens
        cam_d.sensor_fit = 'VERTICAL'
        cam_d.sensor_height = 24
        # distance so that 2.25 m fits vertically
        dist = 2.15 * lens / 24
        cam.location = Vector((0, 0, tz)) + (pos - Vector((0, 0, tz))).normalized() * dist
    else:
        cam_d.type = 'ORTHO'
        cam_d.ortho_scale = scale
    if v in ('face', 'faceup'):
        sc.render.resolution_x = RES
    else:
        sc.render.resolution_x = int(RES * 0.62)
    sc.render.filepath = str(OUT) + '_' + v + '.png'
    bpy.ops.render.render(write_still=True)
    print('RENDERED', sc.render.filepath)
