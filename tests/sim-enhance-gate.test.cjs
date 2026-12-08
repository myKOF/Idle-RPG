/* 強化門檻（使用者 2026-11-29，寫死在 scripts/sim/policy_interpreter.js 的 enhanceGateOk）：
     ① 強化到 +15 以上（超過 +14）要身上至少 1 條「強化成功率」詞條
     ② 強化到 +25 以上要 2 條（使用者 2026-12-08，與首飾規劃同一把尺）
     ③ 強化到 +31 以上（超過 +30）要強化成功率總加成超過 200%
   一般版（upgradePriority）與 ROI 版（upgradeByRoi）兩個強化規則都要守。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createPolicy } = require(path.join(__dirname, '..', 'scripts/sim/policy.js'));

const EQ = (lvs, succAffix) => {
  const eq = {};
  for (const [slot, lv] of Object.entries(lvs)) {
    eq[slot] = { id: 'it-' + slot, rarity: 5, level: 50, upgrade: lv,
      affixes: (succAffix && slot === 'ring')
        ? Array.from({ length: Number(succAffix) }, () => ({ key: 'enhanceSuccess', roll: 100 }))   // true＝1 條
        : [{ key: 'atkFlat', roll: 100 }] };
  }
  return eq;
};
const rarities = (lvs) => Object.fromEntries(Object.keys(lvs).map((k) => [k, 5]));
function state(lvs, succAffix, totalPct) {
  return { gameTimeSec: 100, view: {},
    panels: {
      header: { stats: { enhanceSuccess: totalPct || 0 } },
      inv: { equipment: EQ(lvs, succAffix), equipmentRarities: rarities(lvs) },
      eval: { resources: { upgradesAffordable: 99 }, slotUpgrades: {} }
    } };
}
const upgraded = (cmds) => cmds.filter((c) => c.name === 'item.upgrade').map((c) => c.args.itemId).sort();

const priority = () => createPolicy({ name: 'gate-priority', decideEveryGameSec: 5, needPanels: ['header', 'inv'],
  rules: [{ id: 'up', cmd: 'item.upgrade', upgradePriority: {
    equippedRarities: 'panels.inv.equipmentRarities', equipment: 'panels.inv.equipment', capByRarity: [99, 99, 99, 99, 99, 99] } }] });
const roi = () => createPolicy({ name: 'gate-roi', decideEveryGameSec: 5, needPanels: ['header', 'inv', 'eval'],
  rules: [{ id: 'up', cmd: 'item.upgrade', upgradeByRoi: {
    equippedRarities: 'panels.inv.equipmentRarities', equipment: 'panels.inv.equipment',
    affordPath: 'panels.eval.resources.upgradesAffordable', slotUpgrades: 'panels.eval.slotUpgrades',
    capByRarity: [99, 99, 99, 99, 99, 99], maxPerDecision: 10 } }] });

for (const [name, mk] of [['一般版 upgradePriority', priority], ['ROI 版 upgradeByRoi', roi]]) {
  test(name + '：+14 以下照常；要上 +15 沒有成功率詞條就不強化', () => {
    const lvs = { weapon: 13, helmet: 14, ring: 10 };
    assert.deepEqual(upgraded(mk().decide(state(lvs, false))), ['it-ring', 'it-weapon']);
    assert.deepEqual(upgraded(mk().decide(state(lvs, true))), ['it-helmet', 'it-ring', 'it-weapon'],
      '身上任一件有成功率詞條就放行');
  });

  test(name + '：要上 +31 必須總加成超過 200%（剛好 200% 不算）', () => {
    const lvs = { weapon: 30, ring: 29 };
    assert.deepEqual(upgraded(mk().decide(state(lvs, 2, 150))), ['it-ring']);
    assert.deepEqual(upgraded(mk().decide(state(lvs, 2, 200))), ['it-ring']);
    assert.deepEqual(upgraded(mk().decide(state(lvs, 2, 201))), ['it-ring', 'it-weapon']);
  });

  test(name + '：要上 +25 必須有 2 條成功率詞條', () => {
    const lvs = { weapon: 24, ring: 23 };
    assert.deepEqual(upgraded(mk().decide(state(lvs, 1))), ['it-ring'], '只有 1 條：+24 是上限');
    assert.deepEqual(upgraded(mk().decide(state(lvs, 2))), ['it-ring', 'it-weapon']);
  });
}

test('卡在門檻的部位不會讓平均強化的階梯整條停住', () => {
  const p = createPolicy({ name: 'gate-even', decideEveryGameSec: 5, needPanels: ['header', 'inv'],
    rules: [{ id: 'up', cmd: 'item.upgrade', upgradePriority: {
      equippedRarities: 'panels.inv.equipmentRarities', equipment: 'panels.inv.equipment',
      capByRarity: [99, 99, 99, 99, 99, 99], even: { stepLow: 1 } } }] });
  /* 武器卡在 +14（沒有成功率詞條上不去），其他部位 +12：階梯要繼續推其他部位 */
  assert.deepEqual(upgraded(p.decide(state({ weapon: 14, helmet: 12, boots: 12 }, false))), ['it-boots', 'it-helmet']);
});
