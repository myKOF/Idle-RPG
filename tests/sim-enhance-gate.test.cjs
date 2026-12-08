/* 強化門檻（使用者 2026-12-08 定案，寫死在 scripts/sim/policy_interpreter.js 的 enhanceGateOk）：
     依目標等級看使用中那一套身上幾條「強化成功率」詞條：
     +1～+19 不需要、+20～+29 要 1 條、+30～+39 要 2 條、+40 以上要 3 條。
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
  test(name + '：+19 以下不需要；要上 +20 沒有成功率詞條就不強化', () => {
    const lvs = { weapon: 18, helmet: 19, ring: 10 };
    assert.deepEqual(upgraded(mk().decide(state(lvs, false))), ['it-ring', 'it-weapon']);
    assert.deepEqual(upgraded(mk().decide(state(lvs, 1))), ['it-helmet', 'it-ring', 'it-weapon'],
      '身上任一件有 1 條成功率詞條就放行');
  });

  test(name + '：+30 起要 2 條、+40 起要 3 條', () => {
    const lvs = { weapon: 29, helmet: 39, ring: 20 };
    assert.deepEqual(upgraded(mk().decide(state(lvs, 1))), ['it-ring']);
    assert.deepEqual(upgraded(mk().decide(state(lvs, 2))), ['it-ring', 'it-weapon']);
    assert.deepEqual(upgraded(mk().decide(state(lvs, 3))), ['it-helmet', 'it-ring', 'it-weapon']);
  });

  test(name + '：總加成再高也不能代替條數（舊的 +31 要 200% 規則已取代）', () => {
    const lvs = { weapon: 30, ring: 40 };   // 成功率詞條掛在戒指上；戒指 +40 → +41 要 3 條，兩種情況都上不去
    assert.deepEqual(upgraded(mk().decide(state(lvs, 1, 500))), [], '只有 1 條：+30 上不去');
    assert.deepEqual(upgraded(mk().decide(state(lvs, 2, 0))), ['it-weapon']);
  });
}

test('卡在門檻的部位不會讓平均強化的階梯整條停住', () => {
  const p = createPolicy({ name: 'gate-even', decideEveryGameSec: 5, needPanels: ['header', 'inv'],
    rules: [{ id: 'up', cmd: 'item.upgrade', upgradePriority: {
      equippedRarities: 'panels.inv.equipmentRarities', equipment: 'panels.inv.equipment',
      capByRarity: [99, 99, 99, 99, 99, 99], even: { stepLow: 1 } } }] });
  /* 武器卡在 +19（沒有成功率詞條上不去），其他部位 +17：階梯要繼續推其他部位 */
  assert.deepEqual(upgraded(p.decide(state({ weapon: 19, helmet: 17, boots: 17 }, false))), ['it-boots', 'it-helmet']);
});
