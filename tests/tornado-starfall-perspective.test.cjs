'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const Core = require('../js/vfx-core.js'), Runtime = require('../js/vfx-runtime.js');
const { extractFunction } = require('./helpers/battle-scene.cjs');
const read = id => JSON.parse(fs.readFileSync(path.join(__dirname, '../vfx/presets', id + '.json'), 'utf8'));
const tornadoIds = ['field-fire-tornado', 'field-water-tornado', 'fire-tornado',
  'fire-tornado-inferno', 'fire-tornado-infinite', 'ground-tornado-fire',
  'ground-tornado-water', 'ground-tornado-wind'];

function camera() {
  const source = fs.readFileSync(path.join(__dirname, '../js/battle-renderer.js'), 'utf8');
  const c = { Math, S: { layers: { world: { x: 17, y: -29 } }, persp: null } };
  vm.createContext(c);
  for (const name of ['perspectiveLayout', 'airScreenPose', 'projectedWarp', 'depthScaleOf', 'projectBillboardTransform']) {
    vm.runInContext(extractFunction(source, name), c);
  }
  return c;
}

function capture() {
  const nodes = [];
  return { nodes, createNode(spec) { const n = { spec, poses: [], alive: true }; nodes.push(n); return n; },
    updateNode(n, t) { n.visible = t.visible !== false; if (n.visible) n.poses.push({ ...t }); },
    destroyNode(n) { n.alive = false; }, destroy() {} };
}
function setup(presets) {
  const backends = Object.fromEntries(['fx', 'zone', 'air', 'billboard', 'enemyAir'].map(k => [k, capture()]));
  const rt = Runtime.create({ core: Core, resolver: { has: () => true, resolve: id => id },
    ...Object.fromEntries(Object.entries(backends).map(([k, v]) => [k + 'Backend', v])),
    ctx: { playerPos: () => ({ x: 350, y: 300 }), posOf: () => ({ x: 160, y: 220 }),
      footOf: () => ({ x: 160, y: 240 }) } });
  rt.registerPresets(presets);
  return { rt, backends };
}

for (const id of tornadoIds) test(id + ' 整份保形、保持遠近縮放與權威場域移動', () => {
  const p = read(id), c = camera();
  assert.equal(Core.validatePreset(p).ok, true);
  for (const layer of p.layers.filter(l => l.type !== 'empty')) {
    assert.equal(layer.perspective, false, layer.id + ' 必須整份退出透視網格');
    assert.notEqual(layer.cameraDepth, false, layer.id + ' 保留鏡頭遠近縮放');
  }
  for (const role of ['field', 'ground']) {
    const { rt, backends: b } = setup([p]);
    const still = setup([p]);
    try {
      const variant = id.includes('water') ? 'water-tornado' : id.includes('wind') ? 'elite-ground' : 'pillar';
      const spec = { fxKind: variant === 'pillar' ? 'impact' : 'aura', variant, dur: .35,
        area: { id, x: 160, y: 240, r: 56, speed: 72, moveA: 0 }, vfx: { [role]: id } };
      assert.equal(rt.tryPlay(spec), true);
      still.rt.tryPlay({ ...spec, area: { ...spec.area, speed: 0 } });
      rt.update(.2);
      still.rt.update(.2);
      assert.ok(b.billboard.nodes.some(n => n.visible), role + ' 必須走保形層');
      for (const k of ['fx', 'zone', 'air', 'enemyAir']) assert.equal(b[k].nodes.length, 0, k);
      const column = b.billboard.nodes.find(n => n.visible && n.spec.kind !== 'particle');
      rt.tryPlay({ ...spec, area: { ...spec.area, x: 160 + 72 * .2 } });
      rt.update(.1); still.rt.update(.1);
      const after = column.poses.at(-1);
      const reference = still.backends.billboard.nodes.find(n => n.visible && n.spec.kind !== 'particle');
      assert.ok(Math.abs(after.x - reference.poses.at(-1).x - 72 * .3) < 1e-8,
        '相同動畫相位的移動位差仍依權威速度連續推算');
      for (const fov of [1, .82, .62]) for (const x of [40, 350, 660]) for (const y of [100, 580]) {
        c.S.persp = { layout: c.perspectiveLayout(700, 680, fov) };
        const foot = c.projectBillboardTransform({ x, y, sortY: y, scaleX: 1, scaleY: 1 });
        for (const node of b.billboard.nodes.filter(n => n.visible)) {
          const raw = node.poses.at(-1);
          assert.equal(raw.sortY, after.sortY, '每層共用柱腳遠近錨點');
          const t = { ...raw, x: x + raw.x - after.x, y: y + raw.y - raw.sortY, sortY: y };
          const out = c.projectBillboardTransform(t), k = foot.scaleX;
          assert.ok(Math.abs(out.x - foot.x - (t.x - x) * k) < 1e-8, '柱身不受高度影響橫向歪斜');
          assert.ok(Math.abs(out.y - foot.y - (t.y - y) * k) < 1e-8);
          assert.ok(Math.abs(out.scaleX - t.scaleX * k) < 1e-8);
          assert.ok(Math.abs(out.scaleY - t.scaleY * k) < 1e-8, '兩軸同比縮放');
          assert.equal(out.rotation, raw.rotation, '保留素材旋轉動畫');
        }
      }
      rt.update(3);
      assert.equal(rt.stats().grounds, 0);
      assert.equal(rt.stats().billboard.activeEffects, 0);
    } finally { rt.destroy(); still.rt.destroy(); }
  }
});

test('追獵龍捲保形、連續旋轉、按權威半徑移動並隨場域事件停止回收', () => {
  const p = read('en-ground-tornado-wind');
  assert.equal(Core.validatePreset(p).ok, true);
  const { rt, backends: b } = setup([p]);
  try {
    const spec = { fxKind: 'aura', variant: 'elite-ground', cat: 'enemy', dur: .3,
      area: { id: 'chasing-tornado', x: 160, y: 240, r: 58, speed: 72, moveA: 0 }, vfx: { field: p.id } };
    assert.equal(rt.tryPlay(spec), true);
    rt.update(.1);
    assert.ok(b.billboard.nodes.length > 0);
    for (const k of ['fx', 'zone', 'air', 'enemyAir']) assert.equal(b[k].nodes.length, 0, k);
    const bands = b.billboard.nodes.filter(n => n.spec.assetUrl.includes('slash_03'));
    assert.ok(bands.length >= 6, '多層風帶形成上寬下窄的漏斗');
    const top = bands.reduce((a, n) => a.poses.at(-1).y < n.poses.at(-1).y ? a : n);
    const before = { ...top.poses.at(-1) };
    assert.equal(before.sortY, 240, '頂部與底部共用腳點作遠近錨點');
    rt.update(.2);
    const after = top.poses.at(-1);
    assert.ok(Math.abs(after.rotation - before.rotation) > .1, '風帶實際旋轉');
    assert.ok(Math.abs(after.x - before.x - 72 * .2) < 1e-8, '沿模擬速度連續移動');
    // 只有縮放隨判定半徑改變，不把整根風柱轉向追擊方向。
    const enlarged = { ...spec, area: { ...spec.area, x: 181.6, r: 116, speed: 0 } };
    rt.tryPlay(enlarged);
    rt.update(.1);
    assert.ok(Math.abs(top.poses.at(-1).y - 240) > Math.abs(after.y - 240),
      '判定半徑增大時風柱按比例平滑放大');
    // 敵方場域送短期續播事件，七秒後不再續報；不是把整段技能壽命當成每拍租期。
    for (let i = 0; i < 66; i++) { rt.tryPlay(enlarged); rt.update(.1); }
    assert.equal(rt.stats().grounds, 1);
    for (let i = 0; i < 30; i++) rt.update(.1);
    assert.equal(rt.stats().grounds, 0, '權威場域不再續報後回收');
    assert.equal(rt.stats().billboard.activeEffects, 0);
  } finally { rt.destroy(); }
});

test('風帶跨過Preset循環邊界時保持旋轉連續', () => {
  const p = read('en-ground-tornado-wind'), b = capture();
  const rt = Core.createRuntime({ backend: b, resolver: { resolve: id => id } });
  rt.registerPreset(p); rt.play(p.id, { seed: 4 });
  try {
    for (let i = 0; i < 199; i++) rt.update(.01);
    const band = b.nodes.find(n => n.spec.assetUrl.includes('slash_03'));
    const before = band.poses.at(-1).rotation;
    rt.update(.02);
    const after = band.poses.at(-1).rotation;
    const delta = Math.atan2(Math.sin(after - before), Math.cos(after - before));
    assert.ok(delta > 0 && delta < .3, '跨兩秒邊界不歸零或倒轉');
  } finally { rt.destroy(); }
});

test('地爆天星本體與紅色爆炸走billboard，落地預警仍留在地板', () => {
  const ids = ['proj-starfall', 'burst-fire-shockwave', 'burst-fire', 'ground-starfall-shadow'];
  const { rt, backends: b } = setup(ids.map(read));
  try {
    assert.equal(rt.tryPlay({ fxKind: 'rain', variant: 'meteor-starfall', hit: false, travelMs: [1400],
      sizeMult: 3, targets: ['enemy'], area: { x: 350, y: 300, fixedLanding: true },
      vfx: { projectile: 'proj-starfall' } }), true);
    rt.update(.2);
    assert.ok(b.billboard.nodes.length > 0, '巨型彈體整份共用投影');
    assert.equal(b.air.nodes.length, 0, '不能逐圖層各自取遠近而扭曲紅色外暈');
    rt.clear();
    const before = b.billboard.nodes.length;
    assert.equal(rt.tryPlay({ fxKind: 'nova', variant: 'starfall-burst', hit: false,
      targets: ['enemy'], area: { x: 350, y: 300, r: 600 }, vfx: { attack: 'burst-fire-shockwave' } }), true);
    rt.update(.2);
    assert.ok(b.billboard.nodes.length > before);
    assert.equal(b.fx.nodes.length, 0);
    const burst = b.billboard.nodes.find(n => n.visible && n.spec.assetUrl.includes('light_03'));
    assert.equal(burst.poses.at(-1).rotation, 0, '環狀爆炸不朝第一個敵人旋轉');
    rt.clear();
    rt.tryPlay({ fxKind: 'impact', variant: 'starfall-impact', targets: ['enemy'], vfx: { hit: 'burst-fire' } });
    rt.update(.1);
    assert.ok(rt.stats().billboard.activeEffects > 0 && b.billboard.nodes.some(n => n.visible),
      '逐目標的紅色爆點也走保形層（允許重用節點池）');
    assert.equal(b.fx.nodes.length, 0);
    rt.clear();
    rt.tryPlay({ fxKind: 'aura', variant: 'starfall-shadow', dur: 5,
      area: { id: 'shadow', x: 350, y: 300, r: 600 }, vfx: { ground: 'ground-starfall-shadow' } });
    rt.update(.2);
    assert.ok(b.zone.nodes.length > 0, '地面預警仍表達地板範圍');
  } finally { rt.destroy(); }
});

test('普通飛行物保留空中路徑，整份選擇保形的彈體才用billboard', () => {
  const normal = read('proj-knife'), locked = read('proj-starfall');
  const { rt, backends: b } = setup([normal, locked]);
  try {
    rt.tryPlay({ fxKind: 'projectile', targets: ['enemy'], travelMs: [500], vfx: { projectile: normal.id } });
    rt.update(.1);
    assert.ok(b.air.nodes.length > 0);
    assert.equal(b.billboard.nodes.length, 0);
  } finally { rt.destroy(); }
});

test('實際鏡頭投影在左右及遠近保持風柱直立、紅暈寬高比與旋轉', () => {
  const c = camera();
  for (const fov of [1, .82, .62]) for (const x of [40, 350, 660]) for (const y of [100, 580]) {
    c.S.persp = { layout: c.perspectiveLayout(700, 680, fov) };
    const base = { x, y, sortY: y, rotation: .23, scaleX: 2, scaleY: .7, perspective: false };
    const foot = c.projectBillboardTransform(base), top = c.projectBillboardTransform({ ...base, y: y - 180 });
    assert.ok(Math.abs(top.x - foot.x) < 1e-8, '風柱軸心保持垂直');
    assert.equal(top.scaleX, foot.scaleX, '整份只有一個遠近倍率');
    assert.ok(Math.abs(foot.scaleX / foot.scaleY - 2 / .7) < 1e-8);
    assert.equal(foot.rotation, .23, '鏡頭不改變素材方向');
    assert.ok(Math.abs(foot.y - top.y - 180 * foot.scaleX / 2) < 1e-8);
  }
});
