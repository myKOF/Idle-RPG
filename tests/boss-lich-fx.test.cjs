'use strict';
/* 第13隻封魔塔BOSS「骸骨巫妖」的法術特效（js/boss-lich-fx.js）：只做畫面、依實際播放的施法動作在出手格發射子彈。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const cfg = require('../tools/config_tables.cjs');

const data = fs.readFileSync(path.join(root, 'js/data.js'), 'utf8');
const IDS = (() => {
  const at = data.indexOf('bossLich:'), open = data.indexOf('{', at);
  let depth = 0, end = open;
  for (; end < data.length; end++) { if (data[end] === '{') depth++; else if (data[end] === '}' && --depth === 0) break; }
  return cfg.evalLiteral(data.slice(open, end + 1));
})();
const ctx = { window: undefined, globalThis: null };
ctx.globalThis = ctx;
vm.runInNewContext(fs.readFileSync(path.join(root, 'js/boss-lich-fx.js'), 'utf8'), ctx);
const { BossLichFx } = ctx;

const ORB = { x: 40, y: -150 }, STAFF = { x: -40, y: -175 };
function fixture(opts) {
  opts = opts || {};
  const played = [], reacted = [];
  const mk = (id, params) => {
    const r = { id, params: Object.assign({}, params), initial: Object.assign({}, params), moves: 0, finished: false, stopped: false,
      move(p) { this.params = Object.assign({}, p); this.moves++; return !this.stopped; },
      finish() { this.finished = true; }, stop() { this.stopped = true; } };
    played.push(r); return r;
  };
  const clipSec = { Walk: 40 / 30, Attack1: 52 / 30, Attack2: 58 / 30, Attack3: 66 / 30, Die: 3 };
  const lich = {
    id: 'tb-float', npc3d: true, state: 'idle', root: { x: 700, y: 300, destroyed: false },
    data: { npcId: 'tower_boss_13' },
    body: { scale: { x: 1 }, npc3d: { attackKey: 'attack1', clips: { attack1: { clip: 'Attack1' }, attack2: { clip: 'Attack2' }, attack3: { clip: 'Attack3' } },
      controller: { pxPerMeter: 58, duration: (c) => clipSec[c], anchorPoint: (n) => ({ Fx_Orb: ORB, Fx_Staff: STAFF })[n] } } }
  };
  const ents = { 'tb-float': lich };
  ents.x = { id: 'x', npc3d: true, state: 'idle', root: { x: 0, y: 0 }, data: { npcId: 'tower_boss_5' }, body: { scale: { x: 1 }, npc3d: {} } };
  const fx = BossLichFx.create({ vfx: { playFree: mk }, presets: IDS, entities: () => ents, hitReact: (id) => reacted.push(id), random: opts.random,
    screenPosOf: (id) => (id === 'pv-float' ? { x: 300, y: 250 } : { x: 700, y: 160 }), footOf: (id) => (id === 'pv-float' ? { x: 300, y: 300 } : { x: 700, y: 300 }) });
  const run = (sec, dt) => { for (let t = 0; t < sec; t += dt || 1 / 60) fx.update(dt || 1 / 60); };
  return { fx, lich, ents, played, reacted, run };
}
const of = (f, id) => f.played.filter((p) => p.id === id);
/* 物件來自 vm 的另一個 realm：比較純量內容 */
const pt = (p) => ({ x: p.x, y: p.y });

test('every boss-lich preset id in VFX_COMBAT_DEFAULTS exists as a preset file and is registered as hardcoded', () => {
  const { variants, ...base } = IDS;
  assert.deepEqual(Object.keys(variants), ['tower_boss_30', 'tower_boss_47']);
  for (const v of Object.values(variants)) assert.deepEqual(Object.keys(v), Object.keys(base), 'each texture set replaces every role');
  const ids = Object.values(base).concat(...Object.values(variants).map(v => Object.values(v)));
  assert.equal(new Set(ids).size, 21);
  const doc = fs.readFileSync(path.join(root, 'docs/vfx/VFX_PRESET_USAGE_OUTSIDE_TABLES.md'), 'utf8');
  for (const id of ids) {
    assert.ok(fs.existsSync(path.join(root, 'vfx/presets', id + '.json')), id);
    assert.ok(doc.includes('| `' + id + '` |'), id + ' listed in VFX_PRESET_USAGE_OUTSIDE_TABLES.md');
  }
});

test('the orb glows at Fx_Orb in front of the body, follows it, and stops on death; other bosses are not handled', () => {
  const f = fixture(); f.run(0.1);
  const glow = of(f, IDS.orbGlow);
  assert.equal(glow.length, 1);
  assert.deepEqual(pt(glow[0].initial.position), { x: 700 + ORB.x, y: 300 + ORB.y });
  assert.ok(glow[0].params.depthY > f.lich.root.y);
  f.run(0.5); assert.ok(glow[0].moves > 5);
  f.lich.state = 'dying'; f.fx.onDeath(f.lich); f.run(0.05);
  assert.ok(glow[0].finished);
  assert.equal(f.fx.attack({ sourceId: 'x' }), false);
});

for (const [npcId, label] of [['tower_boss_30', 'second (frost)'], ['tower_boss_47', 'third (blood)']]) test('the ' + label + ' texture set plays its own presets for every role; floor 13 keeps the purple ones', () => {
  const f = fixture(); f.lich.data.npcId = npcId;
  const v = IDS.variants[npcId];
  f.run(0.1);
  assert.equal(of(f, v.orbGlow).length, 1); assert.equal(of(f, IDS.orbGlow).length, 0);
  for (const [key, bolt, hit] of [['attack1', v.bolt, v.boltHit], ['attack3', v.orbBig, v.orbBigHit]]) {
    f.lich.body.npc3d.attackKey = key;
    assert.equal(f.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: true }), true);
    f.fx.onActPlayed(f.lich, 1.2); f.run(4);
    assert.equal(of(f, bolt).length, 1, key); assert.equal(of(f, hit).length, 1, key);
  }
  assert.equal(of(f, v.charge).length, 2); assert.equal(of(f, v.muzzle).length, 2);
  for (const id of ['orbGlow', 'charge', 'muzzle', 'bolt', 'boltHit', 'orbBig', 'orbBigHit']) assert.equal(of(f, IDS[id]).length, 0, 'no purple ' + id);
});

test('attack 1 charges at the orb, then fires a bolt from the orb at the release frame that homes onto the target', () => {
  const f = fixture(); f.lich.body.npc3d.attackKey = 'attack1';
  assert.equal(f.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: true }), true, 'the generic enemy projectile is replaced');
  const k = 0.8 / (52 / 30);                         // clip compressed to 0.8 s
  f.fx.onActPlayed(f.lich, 0.8);
  f.run(6 / 30 * k + 0.03);
  const charge = of(f, IDS.charge); assert.equal(charge.length, 1, 'charge starts at frame 6');
  assert.deepEqual(pt(charge[0].initial.position), { x: 740, y: 150 });
  f.run(24 / 30 * k - 6 / 30 * k - 0.06); assert.equal(of(f, IDS.bolt).length, 0, 'not released before frame 24');
  f.run(0.06);
  const bolt = of(f, IDS.bolt); assert.equal(bolt.length, 1);
  assert.ok(charge[0].finished, 'charge ends at the release');
  assert.equal(of(f, IDS.muzzle).length, 1);
  assert.deepEqual(pt(bolt[0].initial.position), { x: 740, y: 150 }, 'bolt leaves from the orb');
  f.run(2);
  assert.ok(bolt[0].finished);
  const hit = of(f, IDS.boltHit); assert.equal(hit.length, 1);
  assert.deepEqual(pt(hit[0].params.position), { x: 300, y: 250 });
  assert.deepEqual(f.reacted, ['pv-float']);
});

test('attack 2 fires from the staff skull; attack 3 fires the big orb; a miss plays the effect without a hit reaction', () => {
  const f = fixture(); f.lich.body.npc3d.attackKey = 'attack2';
  f.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: false });
  f.fx.onActPlayed(f.lich, 58 / 30); f.run(1.05);
  const bolt = of(f, IDS.bolt); assert.equal(bolt.length, 1);
  assert.deepEqual(pt(bolt[0].initial.position), { x: 700 + STAFF.x, y: 300 + STAFF.y });
  f.run(2); assert.equal(of(f, IDS.boltHit).length, 1); assert.deepEqual(f.reacted, []);
  const g = fixture(); g.lich.body.npc3d.attackKey = 'attack3';
  g.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: true });
  g.fx.onActPlayed(g.lich, 66 / 30); g.run(1.2); assert.equal(of(g, IDS.orbBig).length, 0, 'big orb waits for frame 38');
  g.run(0.12); assert.equal(of(g, IDS.orbBig).length, 1); assert.equal(of(g, IDS.bolt).length, 0);
  g.run(3); assert.equal(of(g, IDS.orbBigHit).length, 1); assert.deepEqual(g.reacted, ['pv-float']);
});

test('if the cast animation never plays, the bolt still flies after a short wait so the hit is shown', () => {
  const f = fixture();
  f.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: true });
  f.run(1.7); assert.equal(of(f, IDS.bolt).length, 0);
  f.run(0.2); assert.equal(of(f, IDS.bolt).length, 1);
  f.run(2); assert.deepEqual(f.reacted, ['pv-float']);
});

test('basic attacks are random among the three casts without repeating; skill casts use the levitating cast', () => {
  let seed = 11; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const f = fixture({ random: rnd }); const st = f.lich.body.npc3d, basic = [], casts = [];
  for (let i = 0; i < 300; i++) {
    f.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: true });
    f.fx.beforeAct(f.lich); basic.push(st.forceKey); st.attackKey = st.forceKey; f.fx.onActPlayed(f.lich, 1);
    f.fx.beforeAct(f.lich); casts.push(st.forceKey);
  }
  assert.ok(basic.every((k, i) => i === 0 || k !== basic[i - 1]));
  for (const k of ['attack1', 'attack2', 'attack3']) assert.ok(basic.filter((x) => x === k).length > 70, k);
  assert.ok(casts.every((k) => k === 'attack3'));
});

test('clear() stops everything that is in flight', () => {
  const f = fixture();
  f.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: true }); f.fx.onActPlayed(f.lich, 52 / 30); f.run(0.9);
  f.fx.clear();
  const s = f.fx._state();
  assert.equal(s.bolts + s.charges + s.glows + s.timers.length, 0);
  assert.ok(of(f, IDS.bolt).every((b) => b.stopped));
});

test('the release frames match the BOSS13 clips and the script loads before the renderer', () => {
  assert.equal(Math.round(BossLichFx.KEY.attack1.release * 30), 24);
  assert.equal(Math.round(BossLichFx.KEY.attack2.release * 30), 30);
  assert.equal(Math.round(BossLichFx.KEY.attack3.release * 30), 38);
  assert.equal(BossLichFx.KEY.attack2.from, 'Fx_Staff');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const at = (file) => html.indexOf('src="js/' + file + '?v=');
  assert.ok(at('boss-lich-fx.js') > 0 && at('boss-lich-fx.js') < at('battle-renderer.js'));
});
