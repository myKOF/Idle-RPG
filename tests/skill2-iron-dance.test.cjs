const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const table = require('./helpers/skill-table.cjs');

function setup(lv = 10) {
  const c = { console, Math: Object.create(Math), setTimeout() {}, clearTimeout() {},
    document: { addEventListener() {}, getElementById() { return null; }, querySelectorAll() { return []; } },
    UI: { dirty: {} }, blog() {}, floatText() {}, trackDps() {}, recordRunDamage() {} };
  c.window = c;
  vm.createContext(c);
  for (const name of ['util', 'strings_data', 'strings', 'data', 'status', 'formula', 'battlefield', 'combat', 'skills', 'skills2', 'legendary']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/' + name + '.js'), 'utf8'), c, { filename: name });
  }
  const levels = [1, 0, 0, 0, lv, 0, 0];
  c.G = { player: { skillMastery: { level: 480, xp: 0 }, gold: 0, skills2: { levels: { dualdance: levels } }, loadout: [] }, stage: { current: 1 } };
  const st = { atk: 100, matk: 9999, hp: 10000, mp: 10000, level: 10, aspd: 2, cdr: 0,
    critRate: 0, critDmg: 150, hit: 100, tenacity: 0, passives: {}, elemAtk: null,
    elemDmgPct: 0, elemDmgUp: {}, totalDmgPct: 0, globalDmgRed: 0 };
  const p = { hp: 10000, mp: 10000, shield: 5000, shieldMax: 5000, skillCds: {}, buffs: {}, dots: [], effects: {}, pos: { x: 0, y: 0 } };
  c.FIELD = { player: p };
  c.getStats = () => st;
  c.bfPlayerPos = () => p.pos;
  c.enemyEventFloatTarget = e => e.name;
  c.sgLegend = () => ({});
  c.sgUlt = () => null;
  c.sgHitOne = () => ({ dmg: 0, miss: false, killed: false });
  const events = [];
  c.playCombatVfx = event => events.push(event);
  c.chance = () => false;
  c.GT = 0;
  c.resetSkill2RT();
  function enemy(maxHp = 10000, x = 30) {
    return { name: 'E', hp: maxHp, maxHp, def: 999, mdef: 999, level: 10,
      effects: {}, buffs: {}, dots: [], resist: {}, ctrlRes: 0, pos: { x, y: 0 } };
  }
  function cast(pool) {
    c.sgCastDualdance(p, st, c.SKILLS2.dualdance, levels, pool, pool[0], 'mv-float', { dmg: 0, killed: false }, false);
  }
  return { c, p, st, levels, events, enemy, cast };
}
const bleed = e => e.dots.find(d => d.sid === 'sgIronBleed');
const jump = e => bleed(e).dps * bleed(e).interval;
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);
/* 鐵血之舞倍率讀 Skills2 表（使用者會調整；曾為自身 100+10×Lv%、敵方 50+5×Lv%）。
   OWN＝物攻 atk 時自身每跳；FOE＝敵人每跳＝自身 × 敵方比例。 */
const T5 = JSON.parse(table.row('dualdance', 5)['效果參數(JSON)']);
const PCT = lv => table.fx('dualdance', 5, 'pct', lv), EPCT = lv => table.fx('dualdance', 5, 'enemyPct', lv);
const OWN = (lv, atk = 100) => atk * PCT(lv) / 100, FOE = (lv, atk = 100) => OWN(lv, atk) * EPCT(lv) / 100;

test('鐵血：來源、升級步幅與滿級說明同步，備註算例不進入說明', () => {
  const { c } = setup();
  for (const [k, v] of Object.entries(T5)) assert.equal(c.SKILLS2.dualdance.tiers[4].fx[k], v, '表內 ' + k + ' 原樣進入 fx');
  assert.equal(c.sgVal(c.SKILLS2.dualdance.tiers[4].fx, 'pct', 10), PCT(10));
  assert.equal(c.sgVal(c.SKILLS2.dualdance.tiers[4].fx, 'enemyPct', 10), EPCT(10));
  assert.equal(c.describeSkill2Tier('dualdance', 4, 10),
    `施放雙刀亂舞時使你流血：每 0.35 秒造成 ${PCT(10)}% 物理傷害並持續 ${T5.sec} 秒，附近的敵人也會受到你 ${EPCT(10)}% 的流血效果。`);
  assert.doesNotMatch(c.describeSkill2Tier('dualdance', 4, 10), /最大生命|%\*|備註/);
  assert.equal(c.STATUS.sgIronBleed.dmgSource, 'skill');
  assert.equal(c.STATUS.sgIronBleed.dmg, 100);
  for (let lv = 1; lv < 10; lv++) {
    const fx = c.SKILLS2.dualdance.tiers[4].fx;
    assert.ok(Math.abs(c.sgVal(fx, 'pct', lv + 1) - c.sgVal(fx, 'pct', lv) - T5.pctPer) < 1e-9);
    assert.ok(Math.abs(c.sgVal(fx, 'enemyPct', lv + 1) - c.sgVal(fx, 'enemyPct', lv) - T5.enemyPctPer) < 1e-9);
  }
});

for (const [lv, own, foe] of [1, 5, 10].map(lv => [lv, OWN(lv), FOE(lv)])) {
  test(`鐵血Lv.${lv}：敵方比例乘自身物攻流血基準`, () => {
    const h = setup(lv), e = h.enemy(); h.cast([e]);
    close(jump(h.p), own); close(jump(e), foe);
    for (const ent of [h.p, e]) {
      assert.equal(bleed(ent).interval, .35);
      assert.equal(bleed(ent).until, 3);
      assert.equal(bleed(ent).sourceKey, 'skill2:dualdance');
      const ui = h.c.statusEntries(ent).find(s => s.sid === 'sgIronBleed');
      close(ui.dps, bleed(ent).dps);
      assert.equal(ui.remain, 3);
    }
  });
}

test('鐵血：血量、魔攻、敵方防禦與BOSS最大生命減幅不改基值；物攻等比例成長', () => {
  const h = setup();
  const normal = h.enemy(10000), boss = h.enemy(1e12); boss.isBoss = true;
  h.c.bossPctHpFactor = () => .001;
  h.cast([normal, boss]);
  close(jump(normal), FOE(10)); close(jump(boss), FOE(10));
  h.st.hp = 1e9; h.st.matk = 1; h.st.atk = 250;
  h.cast([normal, boss]);
  close(jump(h.p), OWN(10, 250)); close(jump(normal), FOE(10, 250)); close(jump(boss), FOE(10, 250));
});

test('鐵血：狂戰士減損與敵傷分別套用，減損至零仍可傷敵', () => {
  for (const cut of [25, 100]) {
    const h = setup(), e = h.enemy();
    h.c.sgLegend = () => ({ danceIronAmp: { pct: 25, reducePct: cut } });
    h.cast([e]);
    close(jump(h.p), OWN(10) * (1 - cut / 100));
    close(jump(e), FOE(10) * 1.25);
  }
});

test('鐵血：正式施放入口在滿級套用雙方表定物理流血', () => {
  const h = setup(), e = h.enemy();
  h.levels.fill(10, 0, 4);
  assert.ok(h.c.castSkill2(h.p, [e], 'dualdance', 'mv-float'));
  close(jump(h.p), OWN(10)); close(jump(e), FOE(10));
  assert.ok(h.p.mp < 10000);
});

test('鐵血：範圍、未習得、重施刷新與自身直扣生命保留', () => {
  const h = setup(), near = h.enemy(10000, 30), far = h.enemy(10000, 200), dead = h.enemy(0);
  /* 每跳防禦／抗性減免（343b058b）由 dot-mitigation.test.cjs 守；這裡只驗流血基值與直扣生命。 */
  h.c.dotMitigationCtx = () => ({ ok: false });
  h.cast([near, far, dead]);
  assert.ok(bleed(near)); assert.equal(bleed(far), undefined); assert.equal(bleed(dead), undefined);
  h.c.GT = .34; h.c.tickStatuses(h.p, .34);
  assert.equal(h.p.hp, 10000);
  h.c.GT = .35; h.c.tickStatuses(h.p, .01);
  close(h.p.hp, 10000 - OWN(10)); assert.equal(h.p.shield, 5000);
  h.c.GT = 1; h.cast([near]);
  assert.equal(h.p.dots.length, 1); assert.equal(near.dots.length, 1);
  assert.equal(bleed(h.p).until, 4);
  h.levels[4] = 0; h.p.dots = []; near.dots = []; h.cast([near]);
  assert.equal(h.p.dots.length, 0); assert.equal(near.dots.length, 0);
});

test('鐵血：正式DOT逐跳結算、到期移除、狀態特效與主體特效來源保持', () => {
  const h = setup(), e = h.enemy();
  h.c.dotMitigationCtx = () => ({ ok: false });   /* 減免另由 dot-mitigation.test.cjs 守 */
  h.cast([e]);
  assert.ok(h.events.length > 0);
  assert.ok(h.events.every(s => s.vfx.attack === table.vfx('dualdance', 1, '攻擊特效')));
  h.c.GT = .35; h.c.tickStatuses(e, .35); close(e.hp, 10000 - FOE(10));
  const before = h.p.hp;
  h.c.GT = 3; h.c.tickStatuses(h.p, 0);
  assert.equal(h.p.dots.length, 0); assert.equal(h.p.hp, before);
  assert.equal(h.c.statusEntries(h.p).find(s => s.sid === 'sgIronBleed'), undefined);
});

test('鐵血：原生Worker載入同一配置並轉送施放視覺事件，狀態投影與計算一致', () => {
  const { createEngine } = require('../scripts/sim/engine.js');
  const engine = createEngine({ seed: 42 }).boot();
  const c = engine.ctx, p = c.FIELD.player;
  c.G.player.level = 1000;
  c.G.player.skills2.levels.dualdance = [10, 10, 10, 10, 10, 0, 0];
  const st = { ...c.getStats(), atk: 100, hp: 10000, mp: 10000, critRate: 0, totalDmgPct: 0 };
  c.getStats = () => st;
  p.hp = 10000; p.mp = 10000;
  const e = { name: 'worker-target', hp: 1e9, maxHp: 1e9, level: 1, def: 0, mdef: 0,
    effects: {}, buffs: {}, dots: [], resist: {}, pos: { x: 30, y: 0 } };
  c.bfPlayerPos = () => ({ x: 0, y: 0 });
  assert.ok(c.castSkill2(p, [e], 'dualdance', 'mv-float'));
  close(jump(p), OWN(10)); close(jump(e), FOE(10));
  const ownUI = c.statusEntries(p).find(s => s.sid === 'sgIronBleed');
  close(ownUI.dps * .35, OWN(10));
  assert.equal(ownUI.remain, 3);
  const vfx = c.shimDrainUrgentVisualEvents().filter(s => s.kind === 'vfx' && s.variant === 'dual-slash');
  assert.ok(vfx.length >= 2);
  assert.ok(vfx.every(s => s.vfx.attack === table.vfx('dualdance', 1, '攻擊特效')));
  assert.equal(engine.outbox().filter(s => s.type === 'ERROR').length, 0);
});
