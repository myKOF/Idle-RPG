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

test('DEFENSE-TIP-1 同級普通敵人攻擊作基準，物魔tips顯示包含相減的總減傷率', () => {
  const c = load();
  c.DEF_REDUCTION_CONST = 1000000;
  c.monsterStatsFor = (level, elite, boss, bonus) => {
    assert.equal(level, 10);
    assert.equal(elite, false);
    assert.equal(boss, false);
    assert.equal(bonus, 0);
    return { atk: 300 };
  };
  const st = stats();
  assert.match(tip(c, st, '物理防禦'), /color:#ffd700[^>]*>目前同級減傷率：33\.3399%/);
  assert.match(tip(c, st, '魔法防禦'), /目前同級減傷率：66\.6733%/);
  const preview = stats({ def: 200, mdef: 100 });
  assert.match(tip(c, preview, '物理防禦'), /66\.6733%/);
  assert.match(tip(c, preview, '魔法防禦'), /33\.3399%/);
  assert.equal(st.def, 100, '裝備預覽不修改原屬性');
});

test('DEFENSE-TIP-2 真正普通怪成長公式取自身等級，額外怪物等級與執行期狀態不影響估算', () => {
  const c = load();
  c.monsterPowerLevelBonus = () => { throw Error('面板不得讀取執行期怪物等級加成'); };
  const enemy = c.monsterStatsFor(10, false, false, 0);
  c.DEF_REDUCTION_CONST = 1000000;
  const expected = 1 - Math.max(1, enemy.atk - 100) * 1000000 / (100 + 1000000) / enemy.atk;
  assert.ok(Math.abs(c.sameLevelDefenseReduction(100, 10) - expected) < 1e-12);
  assert.notEqual(c.sameLevelDefenseReduction(100, 10), c.sameLevelDefenseReduction(100, 100));
});

test('DEFENSE-TIP-3 近100%仍截斷四位不顯示完全免傷；零防／零基準安全', () => {
  const c = load();
  c.DEF_REDUCTION_CONST = 1000000;
  c.monsterStatsFor = () => ({ atk: 300 });
  assert.match(tip(c, stats({ def: 1e12 }), '物理防禦'), /目前同級減傷率：99\.9999%/);
  assert.doesNotMatch(tip(c, stats({ def: 1e30 }), '物理防禦'), /目前同級減傷率：100/);
  assert.match(tip(c, stats({ def: 0 }), '物理防禦'), /目前同級減傷率：0\.0000%/);
  c.monsterStatsFor = () => ({ atk: 0 });
  assert.match(tip(c, stats(), '物理防禦'), /目前同級減傷率：0\.0000%/);
});

test('DEFENSE-TIP-4 堅韌／物魔承傷摘要與防禦tips共用總減傷率，增防buff使用相同基準', () => {
  const c = load();
  const ui = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
  const start = ui.indexOf('function calculateCombatRatingSummary(');
  const end = ui.indexOf('\nfunction ', start + 1);
  vm.runInContext(ui.slice(start, end), c);
  c.DEF_REDUCTION_CONST = 1000000;
  c.monsterStatsFor = () => ({ atk: 300 });
  c.combatPlayerOfBattleSnapshot = () => null;
  const st = stats();
  const summary = c.calculateCombatRatingSummary(st, {}, {});
  assert.ok(Math.abs(summary.rPhysDef * 100 - 33.3399993334) < 1e-9);
  assert.ok(Math.abs(summary.rMagicDef * 100 - 66.67333200026662) < 1e-9);
  assert.ok(Math.abs(summary.physAbsorb - 1500.15) < 1e-9);
  assert.ok(Math.abs(summary.magicAbsorb - 3000.6) < 1e-9);
  c.combatPlayerOfBattleSnapshot = () => ({ hp: 1000, effects: {} });
  c.buffVal = () => 100;
  const buffed = c.calculateCombatRatingSummary(st, {}, {});
  assert.equal(buffed.rPhysDef, c.sameLevelDefenseReduction(200, st.level));
  assert.equal(buffed.rMagicDef, c.sameLevelDefenseReduction(400, st.level));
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
