'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
function load() {
  const c = { console, Math: Object.create(Math) };
  vm.createContext(c);
  for (const file of ['util', 'strings_data', 'strings', 'data', 'status', 'formula']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'js', file + '.js'), 'utf8'), c, { filename: file });
  }
  return c;
}
const stats = (extra = {}) => ({ level: 10, def: 100, mdef: 200, hp: 1000,
  base: { def: 100, mdef: 200 }, A: { defFlat: 0, mdefFlat: 0, defPct: 0 }, ...extra });
function tip(c, st, label) {
  return c.STAT_GROUPS.find(g => g.title === '防禦屬性').rows.find(row => row[0].includes(label))[2](st);
}

test('DEFENSE-TIP-1 物魔tips顯示固定常數a的比例減傷率，不再依同級怪物攻擊力估算', () => {
  const c = load();
  c.DEF_REDUCTION_CONST = 5000000;
  c.monsterStatsFor = () => { throw Error('防禦減傷率不得依賴同級怪物攻擊力'); };
  const st = stats({ def: 4550000, mdef: 3330000 });
  assert.match(tip(c, st, '物理防禦'), /color:#ffd700[^>]*>目前同級減傷率：47\.6439%/);
  assert.match(tip(c, st, '魔法防禦'), /目前同級減傷率：39\.9759%/);
  const preview = stats({ def: 5000000, mdef: 1250000 });
  assert.match(tip(c, preview, '物理防禦'), /50\.0000%/);
  assert.match(tip(c, preview, '魔法防禦'), /20\.0000%/);
  assert.equal(st.def, 4550000, '裝備預覽不修改原屬性');
});

test('DEFENSE-TIP-2 防禦減傷率不受角色或敵人等級影響，亦不讀取怪物成長公式', () => {
  const c = load();
  c.monsterStatsFor = () => { throw Error('防禦減傷率不得讀取怪物屬性'); };
  c.monsterPowerLevelBonus = () => { throw Error('面板不得讀取執行期怪物等級加成'); };
  c.DEF_REDUCTION_CONST = 5000000;
  const expected = 4550000 / (4550000 + 5000000);
  assert.ok(Math.abs(c.sameLevelDefenseReduction(4550000, 10) - expected) < 1e-12);
  assert.equal(c.sameLevelDefenseReduction(4550000, 10), c.sameLevelDefenseReduction(4550000, 1000));
});

test('DEFENSE-TIP-3 近100%仍截斷四位不顯示完全免傷；零防／負防安全', () => {
  const c = load();
  c.DEF_REDUCTION_CONST = 5000000;
  assert.match(tip(c, stats({ def: 1e14 }), '物理防禦'), /目前同級減傷率：99\.9999%/);
  assert.doesNotMatch(tip(c, stats({ def: 1e30 }), '物理防禦'), /目前同級減傷率：100/);
  assert.match(tip(c, stats({ def: 0 }), '物理防禦'), /目前同級減傷率：0\.0000%/);
  assert.match(tip(c, stats({ def: -500 }), '物理防禦'), /目前同級減傷率：0\.0000%/);
});

test('DEFENSE-TIP-4 堅韌／物魔承傷摘要與防禦tips共用固定常數a的比例減傷率，增防buff使用相同公式', () => {
  const c = load();
  const ui = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
  const start = ui.indexOf('function calculateCombatRatingSummary(');
  const end = ui.indexOf('\nfunction ', start + 1);
  vm.runInContext(ui.slice(start, end), c);
  c.DEF_REDUCTION_CONST = 5000000;
  c.monsterStatsFor = () => { throw Error('堅韌估算不得依賴同級怪物攻擊力'); };
  c.combatPlayerOfBattleSnapshot = () => null;
  const st = stats({ def: 5000000, mdef: 15000000 });
  const summary = c.calculateCombatRatingSummary(st, {}, {});
  assert.ok(Math.abs(summary.rPhysDef - 0.5) < 1e-12);
  assert.ok(Math.abs(summary.rMagicDef - 0.75) < 1e-12);
  assert.ok(Math.abs(summary.physAbsorb - 2000) < 1e-9);
  assert.ok(Math.abs(summary.magicAbsorb - 4000) < 1e-9);
  c.combatPlayerOfBattleSnapshot = () => ({ hp: 1000, effects: {} });
  c.buffVal = () => 100;
  const buffed = c.calculateCombatRatingSummary(st, {}, {});
  assert.equal(buffed.rPhysDef, c.defReduction(10000000));
  assert.equal(buffed.rMagicDef, c.defReduction(30000000));
});

test('Worker 攻防摘要採用實際戰鬥組態，增益到期即停止投影', () => {
  const { createEngine } = require('../scripts/sim/engine.js');
  const engine = createEngine({ seed: 20261210 }).boot(null);
  const c = engine.ctx;
  const player = c.FIELD.player;
  assert.ok(player);
  c.applyBuff(player, 'legendaryGuardRed', 20, 1);
  c.applyBuff(player, 'defUp', 40, 1);
  c.applyBuff(player, 'atkUp', 30, 1);
  const active = engine.panel('battle').combatRating;
  assert.equal(active.guard, 0.2);
  assert.equal(active.sanctuaryPool, c.playerDefCfg(player).dmgRed / 100);
  assert.equal(active.def, c.playerDefCfg(player).def);
  assert.equal(active.atk, c.playerAtkCfg(player).atk);
  assert.ok(active.atk > active.baseAtk);
  c.skill2EarthguardLevels = () => [0, 0, 0, 0, 1];
  player.mp = c.getStats().mp;
  const manaBefore = player.mp;
  assert.ok(engine.panel('battle').combatRating.manaShield > 0);
  assert.equal(player.mp, manaBefore, '讀取面板不能扣除法力');
  player.mp = 0;
  c.GT += 2;
  const expired = engine.panel('battle').combatRating;
  assert.equal(expired.guard, 0);
  assert.equal(expired.sanctuaryPool, 0);
  assert.equal(expired.def, expired.baseDef);
  assert.equal(expired.atk, expired.baseAtk);
  assert.equal(expired.manaShield, 0);
});
