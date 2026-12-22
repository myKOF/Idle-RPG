"""Geometry helpers for the samurai build (lofts, ribbons, tubes, ray rings)."""
import math
import random

import bpy
import bmesh
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

FRONT = Vector((0, -1, 0))


def bvh_of(objs, deps=None):
    deps = deps or bpy.context.evaluated_depsgraph_get()
    bm = bmesh.new()
    for ob in objs:
        ev = ob.evaluated_get(deps)
        me = ev.to_mesh()
        tmp = bmesh.new()
        tmp.from_mesh(me)
        tmp.transform(ob.matrix_world)
        m = bpy.data.meshes.new('_tmp')
        tmp.to_mesh(m)
        bm.from_mesh(m)
        bpy.data.meshes.remove(m)
        tmp.free()
        ev.to_mesh_clear()
    bm.verts.ensure_lookup_table()
    tree = BVHTree.FromBMesh(bm)
    return tree, bm


def loft(name, rings, closed=True, uv_scale=1.0, collection=None, cap_start=False, cap_end=False):
    """rings: list of lists of Vector (same count). Returns object with UV 'UVMap'
    (u = arc length around, v = arc length along) in metres * uv_scale."""
    n = len(rings[0])
    verts = []
    for r in rings:
        verts.extend(r)
    faces = []
    seg = n if closed else n - 1
    for i in range(len(rings) - 1):
        for j in range(seg):
            j2 = (j + 1) % n
            faces.append((i * n + j, i * n + j2, (i + 1) * n + j2, (i + 1) * n + j))
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    me.update()
    # UVs: duplicate seam column by computing per-loop
    uv = me.uv_layers.new(name='UVMap')
    # arc lengths
    vacc = [0.0]
    for i in range(1, len(rings)):
        d = sum((rings[i][j] - rings[i - 1][j]).length for j in range(n)) / n
        vacc.append(vacc[-1] + d)
    uacc = []
    for i, r in enumerate(rings):
        acc = [0.0]
        for j in range(1, n + 1):
            if j == n and not closed:
                break
            acc.append(acc[-1] + (r[j % n] - r[j - 1]).length)
        uacc.append(acc)
    fi = 0
    for i in range(len(rings) - 1):
        for j in range(seg):
            j2 = j + 1
            poly = me.polygons[fi]
            coords = [(uacc[i][j], vacc[i]), (uacc[i][j2], vacc[i]),
                      (uacc[i + 1][j2], vacc[i + 1]), (uacc[i + 1][j], vacc[i + 1])]
            for k, li in enumerate(poly.loop_indices):
                uv.data[li].uv = (coords[k][0] * uv_scale, -coords[k][1] * uv_scale)
            fi += 1
    ob = bpy.data.objects.new(name, me)
    (collection or bpy.context.scene.collection).objects.link(ob)
    for p in me.polygons:
        p.use_smooth = True
    return ob


def ribbon(name, centers, widths, normals, binormals=None, rows=1, collection=None):
    """Flat strip along centers. Side vector = normal x tangent (or binormals)."""
    rings = []
    for i, c in enumerate(centers):
        t = (centers[min(i + 1, len(centers) - 1)] - centers[max(i - 1, 0)]).normalized()
        side = binormals[i] if binormals else normals[i].cross(t).normalized()
        w = widths[i]
        if isinstance(w, tuple):
            w0, w1 = w
        else:
            w0, w1 = -w / 2, w / 2
        rings.append([c + side * (w0 + (w1 - w0) * k / rows) for k in range(rows + 1)])
    return loft(name, rings, closed=False, collection=collection)


def tube(name, pts, radii, segs=8, collection=None, cap=True, up=Vector((0, 0, 1)), scale2=None,
         twist=0.0):
    """Generalised tube along polyline. radii scalar per point; scale2 = (sx, sy) ellipse per point."""
    rings = []
    prev_x = None
    for i, p in enumerate(pts):
        t = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        if prev_x is None:
            x = t.cross(up)
            if x.length < 1e-3:
                x = t.cross(Vector((0, 1, 0)))
            x.normalize()
        else:
            x = (prev_x - t * prev_x.dot(t)).normalized()
        prev_x = x
        y = t.cross(x).normalized()
        r = radii[i] if isinstance(radii, (list, tuple)) else radii
        sx, sy = scale2[i] if scale2 else (1.0, 1.0)
        ring = []
        for j in range(segs):
            a = 2 * math.pi * j / segs + twist * i
            ring.append(p + x * (math.cos(a) * r * sx) + y * (math.sin(a) * r * sy))
        rings.append(ring)
    ob = loft(name, rings, closed=True, collection=collection)
    if cap:
        me = ob.data
        bm = bmesh.new()
        bm.from_mesh(me)
        bm.verts.ensure_lookup_table()
        n = segs
        for idx in (list(range(n)), list(range(len(bm.verts) - n, len(bm.verts)))):
            vs = [bm.verts[k] for k in idx]
            try:
                f = bm.faces.new(vs if idx[0] != 0 else list(reversed(vs)))
                f.smooth = True
            except ValueError:
                pass
        bm.to_mesh(me)
        bm.free()
    return ob


def ellipse_r(theta, rx, ry):
    s, c = math.sin(theta), math.cos(theta)
    return rx * ry / math.sqrt((ry * s) ** 2 + (rx * c) ** 2)


def dir_theta(theta):
    # theta 0 = front (-Y), +90 deg = character's left (+X)
    return Vector((math.sin(theta), -math.cos(theta), 0))


def ray_radius(tree, center, theta, maxd=0.6):
    d = dir_theta(theta)
    hit = tree.ray_cast(center, d, maxd)
    if hit[0] is None:
        return None
    return (hit[0] - center).length


def circ_smooth(vals, iters=2, k=0.25):
    n = len(vals)
    for _ in range(iters):
        vals = [vals[i] * (1 - 2 * k) + k * (vals[i - 1] + vals[(i + 1) % n]) for i in range(n)]
    return vals


class FoldNoise:
    """1D periodic smooth noise around a circle (sum of random harmonics)."""

    def __init__(self, seed, harmonics=(5, 9, 13, 17, 23, 31), falloff=0.75):
        rnd = random.Random(seed)
        self.terms = []
        amp = 1.0
        for h in harmonics:
            self.terms.append((h, rnd.uniform(0, 2 * math.pi), amp * rnd.uniform(0.6, 1.0)))
            amp *= falloff
        self.norm = sum(t[2] for t in self.terms)

    def __call__(self, theta, phase=0.0):
        return sum(a * math.sin(h * theta + p + phase * (1 + h * 0.05)) for h, p, a in self.terms) / self.norm


def apply_solidify(ob, thickness, offset=-1.0, rim=True):
    m = ob.modifiers.new('Solidify', 'SOLIDIFY')
    m.thickness = thickness
    m.offset = offset
    m.use_rim = rim
    m.use_even_offset = False
    bpy.context.view_layer.objects.active = ob
    for o in bpy.context.view_layer.objects:
        o.select_set(o == ob)
    bpy.ops.object.modifier_apply(modifier=m.name)


def join(objs, name):
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = name
    ob.data.name = name
    return ob


def assign_material_slot(ob, mat):
    ob.data.materials.clear()
    ob.data.materials.append(mat)


def flat_mat(name, rgb, rough=0.7, metal=0.0):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    bs = m.node_tree.nodes.get('Principled BSDF')
    bs.inputs['Base Color'].default_value = (*rgb, 1)
    bs.inputs['Roughness'].default_value = rough
    bs.inputs['Metallic'].default_value = metal
    m.diffuse_color = (*rgb, 1)
    return m


def set_attr_float(ob, name, values, domain='POINT'):
    me = ob.data
    at = me.attributes.get(name) or me.attributes.new(name, 'FLOAT', domain)
    at.data.foreach_set('value', values)


def hem_turn(rings, depth=0.018, inset=0.006, center_fn=None, steps=2):
    """Append rings folding the last ring back inward/upward (hem turn-up) for fake thickness."""
    last = rings[-1]
    prev = rings[-2]
    out = []
    for s in range(1, steps + 1):
        f = s / steps
        ring = []
        for j, p in enumerate(last):
            up = (prev[j] - p).normalized()
            # inward = towards centre of ring
            c = sum(last, Vector()) / len(last)
            inward = (c - p)
            inward = (inward - up * inward.dot(up)).normalized()
            ring.append(p + inward * inset * min(1, f * 2) + up * depth * f)
        out.append(ring)
    return rings + out
