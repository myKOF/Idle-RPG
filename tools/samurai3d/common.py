"""Shared helpers for the white samurai (白衣女武士) Blender build.

All scripts run in Blender 5.x background mode:
  blender -b --python-exit-code 1 --python tools/samurai3d/<stage>.py -- <args>
"""
import importlib
import math
import sys
from pathlib import Path

import bpy
import addon_utils
from mathutils import Vector

MPFB_SRC = Path('D:/MyGame/Codex-Tools/mpfb2/src')
MAKEHUMAN_DATA = Path('D:/MyGame/MakeHuman/makehuman/data')


def args():
    if '--' in sys.argv:
        return sys.argv[sys.argv.index('--') + 1:]
    return []


def enable_mpfb():
    repos = bpy.context.preferences.extensions.repos
    repo = repos.get('Samurai MakeHuman Source') if hasattr(repos, 'get') else None
    if repo is None:
        repo = repos.new(name='Samurai MakeHuman Source', module='samurai_makehuman',
                         custom_directory=str(MPFB_SRC))
    name = 'bl_ext.samurai_makehuman.mpfb'
    addon_utils.enable(name, default_set=True, persistent=False)
    hs = importlib.import_module(name + '.services.humanservice').HumanService
    ts = importlib.import_module(name + '.services.targetservice').TargetService
    return hs, ts


def clear_scene():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    for block in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.armatures,
                  bpy.data.curves, bpy.data.node_groups):
        for item in list(block):
            if item.users == 0:
                block.remove(item)


def mesh_object(name, verts, faces, collection=None, smooth=True):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], [tuple(f) for f in faces])
    me.update()
    ob = bpy.data.objects.new(name, me)
    (collection or bpy.context.scene.collection).objects.link(ob)
    for p in me.polygons:
        p.use_smooth = smooth
    return ob


def set_active(ob):
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)


def apply_modifiers(ob):
    set_active(ob)
    for m in list(ob.modifiers):
        if m.type == 'ARMATURE':
            continue
        bpy.ops.object.modifier_apply(modifier=m.name)


def tri_count(ob):
    deps = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(deps)
    me = ev.to_mesh()
    me.calc_loop_triangles()
    n = len(me.loop_triangles)
    ev.to_mesh_clear()
    return n


def frame_basis(direction, up=Vector((0, 0, 1))):
    d = Vector(direction).normalized()
    x = d.cross(up)
    if x.length < 1e-4:
        x = d.cross(Vector((0, 1, 0)))
    x.normalize()
    y = x.cross(d).normalized()
    return x, y, d


def smoothstep(e0, e1, x):
    t = max(0.0, min(1.0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)


def lerp(a, b, t):
    return a + (b - a) * t
