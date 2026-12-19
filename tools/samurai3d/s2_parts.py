# Armour, hat, hair, weapons. exec'd inside s2_geometry.py (shares its globals).

# ---------------------------------------------------------------- shoulder armour (sode)
def build_sode(side):
    s = 'l' if side > 0 else 'r'
    a, b = bone_head('upperarm_' + s), bone_tail('upperarm_' + s)
    u = (b - a).normalized()
    v = Vector((side, 0.0, 0.75))
    o = (v - u * v.dot(u)).normalized()          # outward-up
    w = u.cross(o).normalized()
    tree, _ = G.bvh_of([OBJ['Sleeve_' + s.upper()], OBJ['KimonoTop'], OBJ['Collars'][0]])
    parts = []
    n_arc = 30
    span = math.radians(112)
    plates = 5
    h, gap = 0.036, 0.0075
    s0 = -0.032
    # radius requirement per arc angle (clear the sleeve)
    def need_r(sv, ang):
        c = a + u * sv
        d = o * math.cos(ang) + w * math.sin(ang)
        hit = tree.ray_cast(c + d * 0.3, -d, 0.3)
        r = 0.3 - hit[3] if hit[0] is not None else 0.08
        return r
    req = []
    for k in range(n_arc + 1):
        ang = -span + 2 * span * k / n_arc
        req.append(max(need_r(sv, ang) for sv in [s0 + i * 0.02 for i in range(12)]))
    req = [max(r, 0.085) for r in req]
    req_s = G.circ_smooth(req, 2) if False else req
    base_r = max(req_s) * 0.35 + 0.65 * (sum(req_s) / len(req_s))
    stack = []
    for pi in range(plates):
        top_s = s0 + pi * (h + gap)
        rings = []
        rows = 4
        for ri in range(rows + 1):
            f = ri / rows
            sv = top_s + h * f
            ring = []
            for k in range(n_arc + 1):
                ang = -span + 2 * span * k / n_arc
                r = max(req_s[k] + 0.008, base_r * 0.86) + 0.004 * pi + 0.010 * f
                # slight crown on each plate (lamellae bulge)
                r += 0.0025 * math.sin(math.pi * f)
                d = o * math.cos(ang) + w * math.sin(ang)
                ring.append(a + u * sv + d * r)
            rings.append(ring)
        stack.append(rings)
        ob = G.loft('Sode_%s_plate%d' % (s.upper(), pi), rings, closed=False, collection=COL)
        G.apply_solidify(ob, 0.0055, 1.0)
        G.assign_material_slot(ob, MAT['plate'])
        parts.append(ob)
    # crown plate (kanmuri-ita): rolls inward over the shoulder top
    rings = []
    for ri in range(6):
        f = ri / 5
        ring = []
        for k in range(n_arc + 1):
            ang = -span + 2 * span * k / n_arc
            r0 = max(req_s[k] + 0.008, base_r * 0.86)
            r = r0 + 0.006 - 0.012 * (f ** 2)
            sv = s0 + 0.004 - 0.012 * math.sin(f * math.pi / 2)
            d = o * math.cos(ang) + w * math.sin(ang)
            ring.append(a + u * sv + d * r)
        rings.append(list(reversed(ring)))
    ob = G.loft('Sode_%s_crown' % s.upper(), rings, closed=False, collection=COL)
    G.apply_solidify(ob, 0.006, 1.0)
    G.assign_material_slot(ob, MAT['plate'])
    parts.append(ob)
    # lacing underlayer (red cords visible between plates)
    rings = []
    for ri in range(3):
        sv = s0 + (plates * (h + gap)) * ri / 2
        ring = []
        for k in range(n_arc + 1):
            ang = -span * 0.98 + 2 * span * 0.98 * k / n_arc
            r = max(req_s[k] + 0.004, base_r * 0.86 - 0.004) + 0.004 * (ri / 2) * plates
            d = o * math.cos(ang) + w * math.sin(ang)
            ring.append(a + u * sv + d * r)
        rings.append(ring)
    ob = G.loft('Sode_%s_lacing' % s.upper(), rings, closed=False, collection=COL)
    G.assign_material_slot(ob, MAT['lacing'])
    parts.append(ob)
    # horizontal lacing cords in each gap
    for pi in range(plates - 1):
        sv = s0 + pi * (h + gap) + h + gap * 0.5
        pts = []
        for k in range(n_arc + 1):
            ang = -span + 2 * span * k / n_arc
            r = max(req_s[k] + 0.008, base_r * 0.86) + 0.004 * pi + 0.008
            d = o * math.cos(ang) + w * math.sin(ang)
            pts.append(a + u * sv + d * r)
        cord = G.tube('Sode_%s_cord%d' % (s.upper(), pi), pts, 0.0028, segs=6, collection=COL, cap=False)
        G.assign_material_slot(cord, MAT['lacing'])
        parts.append(cord)
    return G.join(parts, 'Sode_' + s.upper())


OBJ['Sode_L'] = build_sode(1)
OBJ['Sode_R'] = build_sode(-1)

# ---------------------------------------------------------------- hair cap
HEAD_C = Vector((0.0, -0.012, 1.615))


def build_hair_cap():
    def keep(f, c):
        g_head = False
        rel = c - HEAD_C
        if c.z < 1.50:
            return False
        if c.z > 1.645 and not (c.y < -0.075 and c.z < 1.672):
            return True
        if c.y > -0.005 and c.z > 1.515:
            return True
        # sides above ears
        if abs(c.x) > 0.062 and c.z > 1.60 and c.y > -0.06:
            return True
        return False
    cap = make_shell('HairCap', lambda p, n: 0.0055, keep, smooth_iter=4)
    G.assign_material_slot(cap, MAT['hair'])
    return cap


OBJ['HairCap'] = build_hair_cap()

# ---------------------------------------------------------------- hat (kasa)
HAT = {}


def build_hat():
    R = 0.30
    seg, nr = 80, 16
    tilt = Matrix.Rotation(math.radians(7.0), 4, 'X') @ Matrix.Rotation(math.radians(-2.5), 4, 'Y')
    pivot = Vector((0, -0.005, 1.66))
    inv = tilt.inverted()
    pts = [body.matrix_world @ v.co for v in body.data.vertices if (body.matrix_world @ v.co).z > 1.55]
    pts += [OBJ['HairCap'].matrix_world @ v.co for v in OBJ['HairCap'].data.vertices]
    pts_l = [inv @ (p - pivot) for p in pts]
    H = 0.15
    while True:
        def zprof(r, H=H):
            return -H * (r / R) ** 0.93
        need = -1.0
        for q in pts_l:
            r = math.hypot(q.x, q.y)
            if r < R:
                need = max(need, q.z + 0.010 - zprof(r))
        apex = need
        front = tilt @ Vector((0, -R, apex + zprof(R))) + pivot
        if front.z <= 1.556 or H > 0.26:
            break
        H += 0.005
    HAT['H'] = H
    HAT['front_brim_z'] = front.z
    REPORT['hat'] = {'R': R, 'H': H, 'front_brim_z': front.z}
    HAT['apex_local'] = apex
    rings = []
    radii = [0.004] + [R * (k / nr) ** 1.0 for k in range(1, nr + 1)]
    for r in radii:
        rings.append([Vector((r * math.sin(2 * math.pi * j / seg), -r * math.cos(2 * math.pi * j / seg), apex + zprof(r)))
                      for j in range(seg)])
    # rolled rim
    for k, (dr, dz) in enumerate([(0.004, -0.004), (0.003, -0.009), (-0.004, -0.011)]):
        rings.append([Vector((p.x * (R + dr) / R, p.y * (R + dr) / R, apex + zprof(R) + dz)) for p in rings[nr]])
    # underside back to near apex
    for r in reversed(radii[2:]):
        rings.append([Vector((r * math.sin(2 * math.pi * j / seg), -r * math.cos(2 * math.pi * j / seg), apex + zprof(r) - 0.008))
                      for j in range(seg)])
    hat = G.loft('Hat', rings, closed=True, collection=COL)
    # head ring (atama-wa) under the hat
    ring_pts = []
    rr = 0.088
    for j in range(41):
        a2 = 2 * math.pi * j / 40
        x, y = rr * math.sin(a2) * 1.0, -rr * math.cos(a2) * 1.12
        rl = math.hypot(x, y)
        ring_pts.append(Vector((x, y, apex + zprof(rl) - 0.025)))
    ring_ob = G.tube('HatRing', ring_pts, 0.008, segs=8, collection=COL, cap=False, scale2=[(1.0, 1.9)] * len(ring_pts))
    # struts from ring to underside
    struts = []
    for j in range(6):
        a2 = 2 * math.pi * j / 6 + 0.3
        p1 = Vector((rr * math.sin(a2), -rr * 1.12 * math.cos(a2), 0))
        p1.z = apex + zprof(p1.length) - 0.02
        p2 = p1 * 1.0
        p2.z = apex + zprof(p1.length) - 0.009
        struts.append(G.tube('HatStrut', [p1, p2], 0.004, segs=6, collection=COL))
    hat = G.join([hat, ring_ob] + struts, 'Hat')
    for v in hat.data.vertices:
        v.co = (tilt @ v.co) + pivot
    G.assign_material_slot(hat, MAT['hat'])
    HAT['tilt'] = tilt
    HAT['pivot'] = pivot
    HAT['ring_local_z'] = apex + zprof(rr) - 0.025
    return hat


OBJ['Hat'] = build_hat()


def build_chin_cord():
    tilt, pivot = HAT['tilt'], HAT['pivot']
    pts = []
    n = 25
    for k in range(n):
        f = k / (n - 1)
        a2 = math.pi * f  # from right temple (-x) under chin to left temple
        x = -0.074 * math.cos(a2)
        zlocal = HAT['ring_local_z'] - 0.005
        top = tilt @ Vector((x, -0.02, zlocal)) + pivot
        bottom = Vector((0.0, -0.062, 1.488))
        side_dip = math.sin(a2)
        p = top.lerp(Vector((x * 0.55, -0.045, 1.50)), side_dip ** 0.6)
        if 0.3 < f < 0.7:
            p = p.lerp(bottom, (1 - abs(f - 0.5) / 0.2) * 0.8)
        # keep outside the skin
        hit = BODY_TREE.find_nearest(p)
        if hit[0] is not None:
            d = p - hit[0]
            if d.dot(hit[1]) < 0.004:
                p = hit[0] + hit[1] * 0.004
        pts.append(p)
    cord = G.tube('ChinCord', pts, 0.0019, segs=6, collection=COL, cap=False)
    G.assign_material_slot(cord, MAT['lacing'])
    return cord


OBJ['ChinCord'] = build_chin_cord()

# ---------------------------------------------------------------- weapons
def frame_from(origin, xdir, updir):
    x = xdir.normalized()
    z = (updir - x * updir.dot(x)).normalized()
    y = z.cross(x)
    return Matrix(((x.x, y.x, z.x, origin.x), (x.y, y.y, z.y, origin.y), (x.z, y.z, z.z, origin.z), (0, 0, 0, 1)))


def lathe_along(name, prof, segs=16, curve=0.0, length_total=1.0):
    """prof: list of (x, ry, rz). Axis along local +X; sori bends towards +Z."""
    pts, sx = [], []
    for x, ry, rz in prof:
        bend = curve * (x / length_total) ** 2 if x > 0 else 0.0
        pts.append(Vector((x, 0, bend)))
        sx.append((ry, rz))
    rings = []
    for (x, ry, rz), p in zip(prof, pts):
        ring = []
        for j in range(segs):
            a2 = 2 * math.pi * j / segs
            ring.append(p + Vector((0, math.cos(a2) * ry, math.sin(a2) * rz)))
        rings.append(ring)
    return G.loft(name, rings, closed=True, collection=COL)


def build_katana():
    L_saya = 0.745
    prof_saya = [(0.006, 0.0148, 0.0175), (0.008, 0.0162, 0.0190), (0.028, 0.0162, 0.0190), (0.030, 0.0150, 0.0178),
                 (0.20, 0.0146, 0.0172), (0.45, 0.0140, 0.0165), (0.68, 0.0133, 0.0156), (0.708, 0.0136, 0.0160),
                 (0.712, 0.0141, 0.0165), (0.738, 0.0134, 0.0152), (0.745, 0.008, 0.009), (0.7462, 0.001, 0.001)]
    saya = lathe_along('KatanaSaya', prof_saya, 16, curve=0.022, length_total=L_saya)
    prof_tsuka = [(-0.001, 0.0118, 0.0150), (-0.012, 0.0122, 0.0155), (-0.014, 0.0115, 0.0146),
                  (-0.06, 0.0122, 0.0153), (-0.14, 0.0118, 0.0148), (-0.22, 0.0124, 0.0157),
                  (-0.252, 0.0122, 0.0154), (-0.254, 0.0128, 0.0160), (-0.272, 0.0126, 0.0158),
                  (-0.278, 0.0095, 0.0118), (-0.2805, 0.002, 0.002)]
    tsuka = lathe_along('KatanaTsuka', prof_tsuka, 14)
    # tsuba: elliptical disc in local YZ plane at x=0
    rings = []
    for x, k in [(-0.004, 0.25), (-0.0045, 0.98), (-0.003, 1.0), (0.003, 1.0), (0.0045, 0.98), (0.004, 0.25)]:
        rings.append([Vector((x, 0.035 * k * math.cos(2 * math.pi * j / 32), 0.039 * k * math.sin(2 * math.pi * j / 32)))
                      for j in range(32)])
    tsuba = G.loft('KatanaTsuba', rings, closed=True, collection=COL)
    # kurikata knob + sageo cord
    kuri = G.tube('Kurikata', [Vector((0.095, -0.016, 0)), Vector((0.095, -0.026, 0))], 0.006, segs=8, collection=COL,
                  scale2=[(1.6, 1.0), (1.6, 1.0)])
    parts = [saya, tsuka, tsuba, kuri]
    G.assign_material_slot(tsuba, MAT['dark'])
    for o in (saya, kuri):
        G.assign_material_slot(o, MAT['saya'])
    G.assign_material_slot(tsuka, MAT['tsuka'])
    # world frame (worn at the left hip, held at the koiguchi; matches concept front view)
    T = Vector((0.035, -0.205, 0.935))
    tip = Vector((0.455, 0.115, 0.575))
    fr = frame_from(T, tip - T, Vector((0, 0, 1)))
    kat = G.join(parts, 'Katana')
    for v in kat.data.vertices:
        v.co = fr @ v.co
    # sageo: from the kurikata, wraps once, hangs down with two tassels
    k_world = fr @ Vector((0.095, -0.03, 0.0))
    pts = []
    for i in range(14):
        a2 = 2 * math.pi * i / 13
        pts.append(fr @ Vector((0.085 + 0.022 * i / 13, -0.021 * math.cos(a2), 0.024 * math.sin(a2))))
    wrap = G.tube('SageoWrap', pts, 0.0028, segs=6, collection=COL, cap=False)
    hang = []
    start = pts[-1]
    end = Vector((0.055, -0.205, 0.665))
    for i in range(18):
        f = i / 17
        p = start.lerp(end, f) + Vector((0, -0.01 * math.sin(math.pi * f), 0)) + Vector((0.012 * math.sin(f * 7), 0, 0)) * f
        hang.append(p)
    hang_ob = G.tube('SageoHang', hang, 0.0032, segs=6, collection=COL, cap=False)
    tassels = []
    for k, off in enumerate([Vector((-0.012, 0, 0)), Vector((0.014, 0.004, -0.012))]):
        top = end + off
        knot = G.tube('TasselKnot', [top + Vector((0, 0, 0.012)), top], 0.0065, segs=8, collection=COL)
        fringe_pts = [top - Vector((0, 0, 0.002 + 0.06 * i / 5)) for i in range(6)]
        fringe = G.tube('TasselFringe', fringe_pts, [0.006, 0.0068, 0.0078, 0.0088, 0.0095, 0.009],
                        segs=10, collection=COL)
        tassels += [knot, fringe]
        # connecting cord
        tassels.append(G.tube('TasselCord', [end, top + Vector((0, 0, 0.012))], 0.0022, segs=5, collection=COL))
    cords = G.join([wrap, hang_ob] + tassels, 'KatanaCords')
    G.assign_material_slot(cords, MAT['sageo'])
    kat = G.join([kat, cords], 'Katana')
    HAT['katana_frame'] = fr
    return kat


OBJ['Katana'] = build_katana()


def build_bow():
    L = 1.48
    n = 64
    pts2 = []
    for i in range(n + 1):
        s = i / n
        d = 0.125 * math.sin(math.pi * s) ** 0.85
        d -= 0.030 * (math.exp(-((s - 0.0) / 0.07) ** 2) + math.exp(-((s - 1.0) / 0.07) ** 2))
        pts2.append((s, d))
    # local frame: Y_local along chord (bottom->top), X_local = bulge side
    def width(s):
        return 0.0165 if abs(s - 0.36) < 0.045 else 0.0145 - 0.0075 * abs(s - 0.4) ** 1.2
    verts_path = [Vector((d, s * L, 0)) for s, d in pts2]
    radii = []
    sc2 = []
    for s, d in pts2:
        wv = width(s)
        radii.append(1.0)
        grip = abs(s - 0.36) < 0.045
        sc2.append((wv * (1.05 if grip else 0.8), wv * (1.25 if grip else 1.0)))
    limb = G.tube('BowLimb', verts_path, radii, segs=8, collection=COL, scale2=sc2, up=Vector((0, 0, 1)))
    tip0 = verts_path[0]
    tip1 = verts_path[-1]
    string = G.tube('BowString', [tip0 + Vector((-0.004, 0.012, 0)), tip1 + Vector((-0.004, -0.012, 0))], 0.0016,
                    segs=5, collection=COL)
    G.assign_material_slot(limb, MAT['bowlimb'])
    G.assign_material_slot(string, MAT['string'])
    bow = G.join([limb, string], 'Bow')
    # world placement: chord from bottom tip to top tip, bulge towards character's left (+X)
    bottom = Vector((-0.200, 0.215, 0.520))
    top = Vector((0.255, 0.165, 1.885))
    yv = (top - bottom).normalized()
    xv = Vector((1, 0, 0))
    xv = (xv - yv * xv.dot(yv)).normalized()
    zv = xv.cross(yv)
    scale = (top - bottom).length / L
    M = Matrix(((xv.x, yv.x, zv.x, bottom.x), (xv.y, yv.y, zv.y, bottom.y), (xv.z, yv.z, zv.z, bottom.z), (0, 0, 0, 1)))
    for v in bow.data.vertices:
        v.co = M @ Vector((v.co.x, v.co.y * scale, v.co.z))
    # push back until clear of hat, hair-free back, armour and skirt
    others = [OBJ['Hat'], OBJ['Skirt'], OBJ['KimonoTop'], OBJ['Sode_L'], OBJ['Obi']]
    for it in range(30):
        tree, _ = G.bvh_of(others)
        btree, _ = G.bvh_of([bow])
        if not btree.overlap(tree):
            break
        for v in bow.data.vertices:
            v.co.y += 0.008
    REPORT['bow_push_y'] = it * 0.008
    return bow


OBJ['Bow'] = build_bow()


# ---------------------------------------------------------------- hair cards
def sample_surface(ob, n, filt, seed):
    rnd = random.Random(seed)
    me = ob.data
    me.calc_loop_triangles()
    tris = []
    for t in me.loop_triangles:
        c = ob.matrix_world @ t.center
        if filt(c):
            tris.append((t, t.area))
    if not tris:
        return []
    total = sum(a for _, a in tris)
    out = []
    for _ in range(n):
        x = rnd.uniform(0, total)
        acc = 0
        for t, a in tris:
            acc += a
            if acc >= x:
                break
        vs = [ob.matrix_world @ me.vertices[i].co for i in t.vertices]
        r1, r2 = rnd.random(), rnd.random()
        if r1 + r2 > 1:
            r1, r2 = 1 - r1, 1 - r2
        p = vs[0] + (vs[1] - vs[0]) * r1 + (vs[2] - vs[0]) * r2
        out.append((p, (ob.matrix_world.to_3x3() @ t.normal).normalized()))
    return out


def build_hair():
    outer_objs = [OBJ[k] for k in ('KimonoTop', 'InnerKimono', 'Obi', 'Sleeve_L', 'Sleeve_R',
                                   'Skirt', 'ObiCord') if k in OBJ] + list(OBJ['Collars']) + list(cords)
    OUT_TREE, _ = G.bvh_of(outer_objs)

    def collide(p, margin):
        hit = BODY_TREE.find_nearest(p, 0.35)
        if hit[0] is None:
            return p
        b, n = hit[0], hit[1].normalized()
        if (p - b).dot(n) < -0.03:
            n = -n
        g = OUT_TREE.ray_cast(b + n * 0.001, n, 0.22)
        req = (g[3] + 0.001 if g[0] is not None else 0.0) + margin
        h = (p - b).dot(n)
        if h < req:
            p = p + n * (req - h)
        return p

    groups = [
        # name, count, filter, length range, width range, margin, seed, columns
        ('front', 64, lambda c: c.y < -0.03 and 0.040 < abs(c.x) < 0.09 and 1.59 < c.z < 1.69, (0.34, 0.50), (0.012, 0.020), 0.010, 1),
        ('side', 96, lambda c: -0.035 < c.y < 0.03 and abs(c.x) > 0.055 and 1.56 < c.z < 1.70, (0.42, 0.62), (0.014, 0.024), 0.012, 2),
        ('back_in', 120, lambda c: c.y > 0.0 and 1.52 < c.z < 1.70, (0.55, 0.74), (0.024, 0.034), 0.006, 3),
        ('back_out', 150, lambda c: c.y > 0.01 and 1.55 < c.z < 1.71, (0.58, 0.80), (0.022, 0.032), 0.016, 4),
        ('long_left', 8, lambda c: c.x > 0.05 and c.y > -0.01 and 1.56 < c.z < 1.66, (0.95, 1.10), (0.010, 0.016), 0.020, 5),
    ]
    cap = OBJ['HairCap']
    cards = []
    rnd = random.Random(77)
    for gname, count, filt, lr, wr, margin, seed in groups:
        roots = sample_surface(cap, count, filt, seed)
        for ri, (root, nrm) in enumerate(roots):
            L = rnd.uniform(*lr)
            npt = 16 if L < 0.5 else 20
            seg = L / (npt - 1)
            d0 = (nrm * 0.25 + Vector((0, 0, -1))).normalized()
            if gname == 'front':
                d0 = (nrm * 0.7 + Vector((0, -0.25, -1))).normalized()
            pts = [root + d0 * seg * i for i in range(npt)]
            for it in range(70):
                for i in range(1, npt):
                    pts[i] = pts[i] + Vector((0, 0, -0.006))
                    if gname == 'front':
                        pts[i] += Vector((0, -0.0015, 0))
                    if gname == 'long_left':
                        pts[i] += Vector((0.0012, 0.0005, 0))
                for i in range(1, npt):
                    if 1.22 < pts[i].z < 1.52 and abs(pts[i].x) > 0.125 and gname != 'long_left':
                        pts[i].x = math.copysign(0.125, pts[i].x)
                for i in range(1, npt):
                    d = pts[i] - pts[i - 1]
                    if i == 1:
                        d = d.normalized() * 0.5 + d0 * 0.5
                    pts[i] = pts[i - 1] + d.normalized() * seg
                    pts[i] = collide(pts[i], margin + 0.004 * (i / npt))
            # waviness + clump noise
            ph = rnd.uniform(0, 6.28)
            fr = rnd.uniform(9, 16)
            amp = rnd.uniform(0.004, 0.011)
            side_ref = None
            final = []
            for i, p in enumerate(pts):
                s = i / (npt - 1)
                t = (pts[min(i + 1, npt - 1)] - pts[max(i - 1, 0)]).normalized()
                hit = BODY_TREE.find_nearest(p, 0.5)
                out = (p - hit[0]).normalized() if hit[0] is not None else nrm
                side = t.cross(out).normalized()
                if side_ref is not None and side.dot(side_ref) < 0:
                    side = -side
                side_ref = side
                q = p + side * amp * math.sin(fr * s * L + ph) * s + out * 0.004 * math.sin(fr * 0.7 * s * L + ph * 1.3) * s
                final.append((collide(q, margin * 0.7), side, out))
            w0 = rnd.uniform(*wr)
            col = rnd.randrange(4)
            cards.append((final, w0, col, gname))
    # build one mesh
    verts, faces, uvs = [], [], []
    for final, w0, col, gname in cards:
        n = len(final)
        base = len(verts)
        twist = rnd.uniform(-0.35, 0.35)
        for i, (p, side, out) in enumerate(final):
            s = i / (n - 1)
            w = w0 * (0.75 + 0.45 * math.sin(math.pi * min(1, s * 1.6))) * (1 - 0.72 * s ** 1.6)
            sd = (side * math.cos(twist * s) + out * math.sin(twist * s)).normalized()
            curl = out * (w * 0.18)
            verts.append(p - sd * w * 0.5 + curl)
            verts.append(p + sd * w * 0.5 + curl)
            v = 1.0 - s
            uvs.append(((col + 0.04) / 4, v))
            uvs.append(((col + 0.96) / 4, v))
        for i in range(n - 1):
            a = base + i * 2
            faces.append((a, a + 1, a + 3, a + 2))
    me = bpy.data.meshes.new('HairCards')
    me.from_pydata([tuple(v) for v in verts], [], faces)
    me.update()
    uvl = me.uv_layers.new(name='UVMap')
    for poly in me.polygons:
        for li in poly.loop_indices:
            uvl.data[li].uv = uvs[me.loops[li].vertex_index]
        poly.use_smooth = True
    ob = bpy.data.objects.new('HairCards', me)
    COL.objects.link(ob)
    G.assign_material_slot(ob, MAT['hair'])
    REPORT['hair_cards'] = len(cards)
    return ob


OBJ['HairCards'] = build_hair()
