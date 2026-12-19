"""Stage 1: MakeHuman female anatomy + game_engine rig + eyes.

blender -b --python-exit-code 1 --python tools/samurai3d/s1_body.py -- OUT_DIR
"""
import json
import sys
from pathlib import Path

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402

OUT = Path(C.args()[0]).resolve()
OUT.mkdir(parents=True, exist_ok=True)

HS, TS = C.enable_mpfb()
C.clear_scene()

MACRO = TS.get_default_macro_info_dict()
MACRO.update(gender=0.0, age=0.47, muscle=0.50, weight=0.36, proportions=1.0, height=0.62,
             cupsize=0.55, firmness=0.6)
MACRO['race'] = {'asian': 0.55, 'caucasian': 0.45, 'african': 0.0}
body = HS.create_human(macro_detail_dict=MACRO)
body.name = 'Body'

# Facial / body detail targets: slimmer elegant build, longer neck, fine jaw.
TARGETS = {
    'neck/neck-scale-vert-incr': 0.35,
    'neck/neck-scale-horiz-decr': 0.25,
    'torso/measure-waist-circ-decr': 0.35,
    'chin/chin-prominent-decr': 0.2,
    'chin/chin-width-decr': 0.35,
    'head/head-scale-horiz-decr': 0.15,
    'nose/nose-scale-horiz-decr': 0.3,
    'mouth/mouth-lowerlip-volume-incr': 0.4,
    'mouth/mouth-upperlip-volume-incr': 0.3,
    'cheek/l-cheek-bones-incr': 0.3,
    'cheek/r-cheek-bones-incr': 0.3,
    'arms/r-lowerarm-scale-horiz-decr': 0.2,
    'arms/l-lowerarm-scale-horiz-decr': 0.2,
}
applied = {}
for name, value in TARGETS.items():
    path = None
    for root in [C.MPFB_SRC / 'mpfb' / 'data' / 'targets']:
        cand = list(root.glob(name.split('/')[0] + '/' + name.split('/')[1] + '.target.gz'))
        if cand:
            path = cand[0]
    if path is None:
        applied[name] = 'missing'
        continue
    try:
        TS.load_target(body, str(path), weight=value, name=path.name.replace('.target.gz', ''))
        applied[name] = value
    except Exception as exc:  # keep going, report
        applied[name] = 'error: %s' % exc

rig = HS.add_builtin_rig(body, 'game_engine')
rig.name = 'Rig'
eyes_file = C.MAKEHUMAN_DATA / 'eyes' / 'low-poly' / 'low-poly.mhclo'
eyes = None
try:
    eyes = HS.add_mhclo_asset(str(eyes_file), body, asset_type='Eyes', subdiv_levels=0,
                              material_type='MAKESKIN')
    eyes.name = 'Eyes'
except Exception as exc:
    print('EYES FAILED', exc)

bpy.context.view_layer.update()
info = {
    'macro': {k: v for k, v in MACRO.items()},
    'targets': applied,
    'vertices': len(body.data.vertices),
    'bones': {b.name: {'head': [round(x, 4) for x in b.head_local],
                       'tail': [round(x, 4) for x in b.tail_local],
                       'parent': b.parent.name if b.parent else None} for b in rig.data.bones},
    'bbox': [list(body.matrix_world @ __import__('mathutils').Vector(c)) for c in body.bound_box],
    'groups': [g.name for g in body.vertex_groups][:400],
}
(OUT / 'body-info.json').write_text(json.dumps(info, indent=1, default=str))
bpy.ops.wm.save_as_mainfile(filepath=str(OUT / 's1_body.blend'))
print('S1 DONE', len(body.data.vertices), 'bones', len(rig.data.bones))
