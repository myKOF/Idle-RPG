'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
function loadContext() {
  const c = { console, Math: Object.create(Math) };
  vm.createContext(c);
  for (const file of ['util', 'strings_data', 'strings', 'data', 'status', 'formula']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'js', file + '.js'), 'utf8'), c, { filename: file });
  }
  c.rnd = () => 1;
  c.chance = (p) => p >= 100;
  return c;
}
function resolve(c, attack, defense) {
  const target = { hp: 1e12, shield: 0, effects: {}, dots: [] };
  return c.resolveHit({}, target,
    { atk: 0, matk: 0, dmgType: 'both', level: 1, hit: 100, critRate: 0, ...attack },
    { def: 0, mdef: 0, dodge: 0, pRes: 0, mRes: 0, resist: {}, ...defense }).dmg;
}
function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, actual + ' != ' + expected);
}

test('DEFENSE-1 使用者範例：300攻／100防／a=1000000，承傷199.980002、總減傷33.339999%', () => {
  const c = loadContext();
  c.DEF_REDUCTION_CONST = 1000000;
  near(c.playerDamageAfterDefense(300, 100), 199.98000199980002);
  near(c.playerDefenseReduction(300, 100) * 100, 33.3399993334);
  assert.equal(resolve(c, { atk: 300, dmgType: 'phys' }, { def: 100, isPlayer: true }), 200);
});

test('DEFENSE-2 正攻擊的攻防差至少1；相等、低於防禦或差不足1均不歸零', () => {
  const c = loadContext();
  c.DEF_REDUCTION_CONST = 1000000;
  for (const attack of [50, 100, 100.25, 101]) {
    near(c.playerDamageAfterDefense(attack, 100), 0.9999000099990001);
    assert.equal(resolve(c, { atk: attack, dmgType: 'phys' }, { def: 100, isPlayer: true }), 1);
  }
  near(c.playerDamageAfterDefense(102, 100), 1.9998000199980002);
  assert.ok(c.playerDamageAfterDefense(1, 1e30) > 0, '極高防禦的比例計算不因相減失去精度而歸零');
});

test('DEFENSE-3 物魔各扣同類防禦；both的零攻擊段不憑空增加傷害', () => {
  const c = loadContext();
  c.DEF_REDUCTION_CONST = 1000000;
  const defense = { def: 100, mdef: 200, isPlayer: true };
  assert.equal(resolve(c, { atk: 300, dmgType: 'phys' }, defense), 200);
  assert.equal(resolve(c, { atk: 300, dmgType: 'magic' }, defense), 100);
  assert.equal(resolve(c, { atk: 300, matk: 300 }, defense), 300);
  assert.equal(resolve(c, { atk: 50, matk: 0 }, defense), 1);
  assert.equal(resolve(c, { atk: 0, matk: 50 }, defense), 1);
  assert.equal(c.playerDamageAfterDefense(0, 100), 0);
  assert.equal(c.playerDamageAfterDefense(-1, 100), 0);
  assert.equal(c.playerDefenseReduction(0, 100), 0, '無攻擊時不除以零');
  assert.equal(c.playerDamageAfterDefense(300, -100), 300, '負防禦不增加傷害');
});

test('DEFENSE-4 比例段僅依防禦與a，忽略雙方等級；來源a固定為使用者Excel現值', () => {
  const c = loadContext();
  assert.equal(c.DEF_REDUCTION_CONST, 5000000);
  assert.equal(c.defReduction(5000000, 1, 1000), 0.5);
  assert.equal(c.defReduction(5000000, 1000, 1), 0.5);
  near(c.defReduction(4550000), 4550000 / (4550000 + 5000000));
  assert.equal(c.defReduction(0), 0);
  assert.equal(c.defReduction(-100), 0);
  c.DEF_REDUCTION_CONST = 1000000;
  near(c.defReduction(100), 0.00009999000099990002);
  for (const levels of [[1, 1000], [1000, 1], [100, 100]]) {
    assert.equal(resolve(c, { atk: 300, dmgType: 'phys', level: levels[0] },
      { def: 100, level: levels[1], isPlayer: true }), 200);
  }
});

test('DEFENSE-5 先破甲與穿透再將同一有效防禦用於相減與比例段；抗性在其後', () => {
  const c = loadContext();
  c.DEF_REDUCTION_CONST = 100;
  c.penIgnoreRatio = () => 0.5;
  c.physicalResistanceReduction = () => 0.2;
  c.magicResistanceReduction = () => 0.4;
  const defense = { def: 100, mdef: 200, isPlayer: true };
  // 有效物防25：(300−25)×100/125×0.8=176；有效魔防50：(300−50)×100/150×0.6=100。
  assert.equal(resolve(c, { atk: 300, pen: 350, sunder: 50, dmgType: 'phys' }, defense), 176);
  assert.equal(resolve(c, { atk: 300, pen: 350, sunder: 50, dmgType: 'magic' }, defense), 100);
  assert.equal(resolve(c, { atk: 300, matk: 300, pen: 350, mPen: 350, sunder: 50 }, defense), 276);
});

test('DEFENSE-6 敵人承傷不新增定值相減；雙方DoT與敵方元素附傷只套新比例段', () => {
  const c = loadContext();
  c.DEF_REDUCTION_CONST = 100;
  assert.equal(resolve(c, { atk: 300, dmgType: 'phys' }, { def: 100 }), 150);
  assert.equal(resolve(c, { atk: 300, dmgType: 'magic' }, { mdef: 100 }), 150);
  assert.equal(resolve(c, { atk: 300, dmgType: 'phys' }, { def: 100, isPlayer: true }), 100);
  for (const isPlayer of [false, true]) {
    near(c.dotDamageAfterMitigation(300, { level: 1 }, { def: 100, level: 1000, isPlayer }), 150);
    near(c.dotDamageAfterMitigation(300, { level: 1000 }, { mdef: 100, level: 1, isPlayer }, { magic: true }), 150);
  }
  assert.equal(resolve(c, { atk: 0, dmgType: 'magic', elemAtk: { fire: 300 } }, { mdef: 100, isPlayer: true }), 150);
});

test('DEFENSE-7 正式Worker載入新公式，混合傷害與面板tips一致；快取兩端同步', () => {
  const { createEngine } = require('../scripts/sim/engine');
  const e = createEngine({ seed: 100 }).boot(null), c = e.ctx;
  c.rnd = () => 1;
  c.chance = (p) => p >= 100;
  c.DEF_REDUCTION_CONST = 5000000;
  assert.equal(resolve(c, { atk: 300, matk: 300 }, { def: 100, mdef: 200, isPlayer: true }), 300);
  c.monsterStatsFor = () => { throw Error('面板防禦減傷率不得依賴同級怪物攻擊力'); };
  const st = c.playerPanelStats({ def: 4550000, mdef: 3330000, level: 100 });
  near(c.sameLevelDefenseReduction(st.def, st.level), 4550000 / (4550000 + 5000000));
  assert.match(c.defenseReductionDesc(st, 'def'), /47\.6439%/);
  const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const worker = fs.readFileSync(path.join(root, 'js/worker/sim.worker.js'), 'utf8');
  for (const file of ['data', 'formula']) {
    const mainVersion = index.match(new RegExp('js/' + file + '\\.js\\?v=([^"<]+)'))[1];
    assert.ok(worker.includes('../' + file + '.js?v=' + mainVersion));
  }
});
