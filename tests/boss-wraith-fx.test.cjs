'use strict';
/* 第16隻封魔塔BOSS「冥火女妖」的鬼火特效（js/boss-wraith-fx.js）：兩手常駐鬼火；三招普攻都是遠程鬼火子彈，
   依實際播放的施法動作在出手格從手上發射、飛向玩家；攻擊3 砸到玩家腳下並噴出火柱。只做畫面，命中由模擬層決定。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const cfg = require('../tools/config_tables.cjs');

const data = fs.readFileSync(path.join(root, 'js/data.js'), 'utf8');
const IDS = (() => {
  const at = data.indexOf('bossWraith:'), open = data.indexOf('{', at);
  let depth = 0, end = open;
  for (; end < data.length; end++) { if (data[end] === '{') depth++; else if (data[end] === '}' && --depth === 0) break; }
  return cfg.evalLiteral(data.slice(open, end + 1));
})();
const ctx = { window: undefined, globalThis: null };
ctx.globalThis = ctx;
vm.runInNewContext(fs.readFileSync(path.join(root, 'js/boss-wraith-fx.js'), 'utf8'), ctx);
const { BossWraithFx } = ctx;

const HAND_L = { x: 40, y: -120 }, HAND_R = { x: -30, y: -110 };
const ROOT = { x: 700, y: 300 };
const CHEST = { x: 300, y: 250 }, FOOT = { x: 300, y: 300 };
function fixture(opts) {
  opts = opts || {};
  const played = [], reacted = [];
  const mk = (id, params) => {
    const r = { id, params: Object.assign({}, params), initial: Object.assign({}, params), moves: 0, finished: false, stopped: false,
      move(p) { this.params = Object.assign({}, p); this.moves++; return !this.stopped; },
      finish() { this.finished = true; }, stop() { this.stopped = true; } };
    played.push(r); return r;
  };
  const clipSec = { Walk: 40 / 30, Attack1: 36 / 30, Attack2: 40 / 30, Attack3: 48 / 30, Die: 72 / 30 };
  const boss = {
    id: 'tb-float', npc3d: true, state: 'idle', root: { x: ROOT.x, y: ROOT.y, destroyed: false },
    data: { npcId: 'tower_boss_16' },
    body: { scale: { x: 1 }, npc3d: { attackKey: 'attack1', clips: { attack1: { clip: 'Attack1' }, attack2: { clip: 'Attack2' }, attack3: { clip: 'Attack3' } },
      controller: { pxPerMeter: 80, duration: (c) => clipSec[c], anchorPoint: (n) => ({ Fx_FireL: HAND_L, Fx_FireR: HAND_R })[n] } } }
  };
  const ents = { 'tb-float': boss };
  ents.x = { id: 'x', npc3d: true, state: 'idle', root: { x: 0, y: 0 }, data: { npcId: 'tower_boss_13' }, body: { scale: { x: 1 }, npc3d: {} } };
  const fx = BossWraithFx.create({ vfx: { playFree: mk }, presets: IDS, entities: () => ents, hitReact: (id) => reacted.push(id), random: opts.random,
    screenPosOf: (id) => (id === 'pv-float' ? CHEST : { x: 700, y: 160 }), footOf: (id) => (id === 'pv-float' ? FOOT : { x: 700, y: 300 }) });
  const run = (sec, dt) => { for (let t = 0; t < sec; t += dt || 1 / 60) fx.update(dt || 1 / 60); };
  return { fx, boss, ents, played, reacted, run };
}
const of = (f, id) => f.played.filter((p) => p.id === id);
const pt = (p) => ({ x: p.x, y: p.y });
const at = (a) => ({ x: ROOT.x + a.x, y: ROOT.y + a.y });

test('every boss16 preset id in VFX_COMBAT_DEFAULTS.bossWraith exists and is registered as hardcoded', () => {
  const { variants, ...base } = IDS;
  assert.deepEqual(Object.keys(base), ['ghostfire', 'charge', 'muzzle', 'bolt', 'boltHit', 'orbBig', 'orbBigHit', 'pillar']);
  assert.deepEqual(Object.keys(variants), ['tower_boss_33', 'tower_boss_50']);
  for (const v of Object.values(variants)) assert.deepEqual(Object.keys(v), Object.keys(base), 'each color set replaces every role');
  const ids = Object.values(base).concat(...Object.values(variants).map(v => Object.values(v)));
  assert.equal(new Set(ids).size, 24);
  const doc = fs.readFileSync(path.join(root, 'docs/vfx/VFX_PRESET_USAGE_OUTSIDE_TABLES.md'), 'utf8');
  for (const id of ids) {
    assert.ok(fs.existsSync(path.join(root, 'vfx/presets', id + '.json')), id);
    assert.ok(doc.includes('| `' + id + '` |'), id + ' listed in VFX_PRESET_USAGE_OUTSIDE_TABLES.md');
  }
});

test('the module handles floors 16, 33 and 50 and is wired into the shared boss FX hooks', () => {
  assert.deepEqual(Object.keys(BossWraithFx.NPC_IDS), ['tower_boss_16', 'tower_boss_33', 'tower_boss_50']);
  const src = fs.readFileSync(path.join(root, 'js/battle-renderer.js'), 'utf8');
  assert.match(src, /S\.wraith = bossFxReady && typeof BossWraithFx !== 'undefined' \? BossWraithFx\.create\(bossFxOpts\(VFX_COMBAT_DEFAULTS\.bossWraith\)\) : null;/);
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const i = (f) => html.indexOf('src="js/' + f + '?v=');
  assert.ok(i('boss-wraith-fx.js') > i('data.js') && i('boss-wraith-fx.js') < i('battle-renderer.js'), 'loaded after data.js, before battle-renderer.js');
});

test('both hands burn with ghostfire in front of the body, follow the hands, and go out on death; other bosses are ignored', () => {
  const f = fixture(); f.run(0.1);
  const fire = of(f, IDS.ghostfire);
  assert.equal(fire.length, 2);
  assert.deepEqual(fire.map((g) => pt(g.initial.position)), [at(HAND_L), at(HAND_R)]);
  assert.ok(fire.every((g) => g.params.depthY > f.boss.root.y));
  f.run(0.5); assert.ok(fire.every((g) => g.moves > 5));
  f.boss.state = 'dying'; f.fx.onDeath(f.boss); f.run(0.05);
  assert.ok(fire.every((g) => g.finished));
  assert.equal(f.fx.attack({ sourceId: 'x' }), false);
});

for (const [npcId, label] of [['tower_boss_33', 'second (cyan)'], ['tower_boss_50', 'third (orange-red)']]) test('the ' + label + ' texture set plays its own presets for every role; floor 16 keeps the purple ones', () => {
  const f = fixture(); f.boss.data.npcId = npcId;
  const v = IDS.variants[npcId];
  f.run(0.1);
  assert.equal(of(f, v.ghostfire).length, 2); assert.equal(of(f, IDS.ghostfire).length, 0);
  for (const key of ['attack1', 'attack2', 'attack3']) {
    f.boss.body.npc3d.attackKey = key;
    assert.equal(f.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: true }), true);
    f.fx.onActPlayed(f.boss, 1.4); f.run(4);
  }
  assert.equal(of(f, v.bolt).length, 1); assert.equal(of(f, v.boltHit).length, 1);
  assert.equal(of(f, v.orbBig).length, 2); assert.equal(of(f, v.orbBigHit).length, 2); assert.equal(of(f, v.pillar).length, 1);
  assert.equal(of(f, v.charge).length, 5); assert.equal(of(f, v.muzzle).length, 3);
  for (const id of Object.keys(v)) assert.equal(of(f, IDS[id]).length, 0, 'no purple ' + id);
});

test('attack 1: the right hand charges, then a bolt leaves the right hand at frame 15 and flies to the target chest', () => {
  const f = fixture(); f.boss.body.npc3d.attackKey = 'attack1';
  assert.equal(f.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: true }), true, 'the generic enemy projectile is replaced');
  const k = 0.9 / (36 / 30);                       // clip compressed to 0.9 s
  f.fx.onActPlayed(f.boss, 0.9);
  f.run(3 / 30 * k + 0.03);
  const charge = of(f, IDS.charge); assert.equal(charge.length, 1, 'one hand charges from frame 3');
  assert.deepEqual(pt(charge[0].initial.position), at(HAND_R));
  f.run(15 / 30 * k - 3 / 30 * k - 0.06); assert.equal(of(f, IDS.bolt).length, 0, 'not released before frame 15');
  f.run(0.06);
  const bolt = of(f, IDS.bolt); assert.equal(bolt.length, 1);
  assert.ok(charge[0].finished, 'charge ends at the release');
  assert.equal(of(f, IDS.muzzle).length, 1);
  assert.deepEqual(pt(bolt[0].initial.position), at(HAND_R), 'bolt leaves from the right hand');
  assert.equal(bolt[0].initial.rotation, undefined, 'flames keep rising: the shot is not rotated');
  f.run(0.2);
  assert.ok(bolt[0].params.position.x < at(HAND_R).x, 'the bolt is flying toward the player');
  f.run(2);
  assert.ok(bolt[0].finished);
  const hit = of(f, IDS.boltHit); assert.equal(hit.length, 1);
  assert.deepEqual(pt(hit[0].params.position), CHEST);
  assert.equal(of(f, IDS.pillar).length, 0);
  assert.deepEqual(f.reacted, ['pv-float']);
});

test('attack 2: both hands charge and a slower big orb leaves from between the hands; a miss shows the effect without a hit reaction', () => {
  const f = fixture(); f.boss.body.npc3d.attackKey = 'attack2';
  f.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: false });
  f.fx.onActPlayed(f.boss, 40 / 30); f.run(0.2);
  assert.equal(of(f, IDS.charge).length, 2, 'both hands charge');
  f.run(22 / 30 - 0.2 + 0.03);
  const orb = of(f, IDS.orbBig); assert.equal(orb.length, 1); assert.equal(of(f, IDS.bolt).length, 0);
  assert.deepEqual(pt(orb[0].initial.position), { x: ROOT.x + (HAND_L.x + HAND_R.x) / 2, y: ROOT.y + (HAND_L.y + HAND_R.y) / 2 });
  f.run(4); assert.equal(of(f, IDS.orbBigHit).length, 1); assert.deepEqual(f.reacted, []);
});

test('attack 3: the big orb is slammed at the target feet, where it bursts and a fire pillar erupts', () => {
  const f = fixture(); f.boss.body.npc3d.attackKey = 'attack3';
  f.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: true });
  f.fx.onActPlayed(f.boss, 48 / 30); f.run(34 / 30 - 0.05); assert.equal(of(f, IDS.orbBig).length, 0, 'big orb waits for frame 34');
  f.run(0.08); assert.equal(of(f, IDS.orbBig).length, 1);
  f.run(4);
  const hit = of(f, IDS.orbBigHit), pillar = of(f, IDS.pillar);
  assert.equal(hit.length, 1); assert.equal(pillar.length, 1);
  assert.deepEqual(pt(hit[0].params.position), FOOT); assert.deepEqual(pt(pillar[0].params.position), FOOT);
  assert.deepEqual(f.reacted, ['pv-float']);
});

test('the bolt is faster than the big orb (both scale with the boss on screen)', () => {
  const time = (key, id) => {
    const f = fixture(); f.boss.body.npc3d.attackKey = key;
    f.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: true }); f.fx.onActPlayed(f.boss, 1);
    let t = 0; f.run(1); while (!of(f, id).length && t < 5) { f.run(1 / 60); t += 1 / 60; }
    return t;
  };
  assert.ok(time('attack1', IDS.boltHit) < time('attack2', IDS.orbBigHit));
});

test('if the cast animation never plays, a bolt still flies from the right hand after a short wait so the hit is shown', () => {
  const f = fixture();
  f.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: true });
  f.run(1.7); assert.equal(of(f, IDS.bolt).length, 0);
  f.run(0.2); assert.equal(of(f, IDS.bolt).length, 1);
  f.run(2); assert.deepEqual(f.reacted, ['pv-float']);
});

test('basic attacks are random among the three casts without repeating; skill casts use attack 3', () => {
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const f = fixture({ random: rnd }); const st = f.boss.body.npc3d, basic = [], casts = [];
  for (let i = 0; i < 300; i++) {
    f.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: true });
    f.fx.beforeAct(f.boss); basic.push(st.forceKey); st.attackKey = st.forceKey; f.fx.onActPlayed(f.boss, 1);
    f.fx.beforeAct(f.boss); casts.push(st.forceKey);
  }
  assert.ok(basic.every((k, i) => i === 0 || k !== basic[i - 1]));
  for (const k of ['attack1', 'attack2', 'attack3']) assert.ok(basic.filter((x) => x === k).length > 70, k);
  assert.ok(casts.every((k) => k === 'attack3'));
});

test('clear() stops everything that is in flight', () => {
  const f = fixture();
  f.fx.attack({ sourceId: 'tb-float', targets: ['pv-float'], hit: true }); f.fx.onActPlayed(f.boss, 36 / 30); f.run(0.6);
  f.fx.clear();
  assert.ok(of(f, IDS.bolt).every((b) => b.stopped));
  const s = f.fx._state(); assert.equal(s.shots, 0); assert.equal(s.charges, 0); assert.equal(s.pending, false);
});
