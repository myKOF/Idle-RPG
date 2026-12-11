'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine } = require('../scripts/sim/engine.js');

function openBatch(cached) {
  const c = createEngine({ seed: 4621 }).boot(null).ctx;
  c.G.factory.autoEquip = false;
  c.NEW_FORGE_QUEUE_CAP = 2;
  c.inventoryCapacityWithTalents = () => 8;
  const furnace = c.G.newForge.furnaces[0];
  furnace.qualities.fill(false);
  furnace.qualities[1] = furnace.qualities[2] = true;
  const key = c.RELICS.find(r => r.effect === 'chestXpBronze');
  const def = c.CHESTS[0];
  const equip = rarity => ({ k: 'equip', p: [rarity, rarity], q: [1, 1], w: 100 });
  def.levels[0] = { ...def.levels[0], rolls: 1, drops: [
    equip(1), { k: 'relic', p: [key.id, key.id], q: [1, 1], w: 100 }, equip(2),
    equip(6), { k: 'gem', p: [2, 2], q: [2, 2], w: 100 },
    { k: 'gold', q: [5000000000, 6000000000], w: 100 }
  ] };
  c.chestState(def.id).n = 100;
  c.relicChestDoubleChance = () => 35;
  const calls = {};
  for (const name of ['equipmentAffixPool', 'gemDropPoolForLevel', 'newForgePartBonus', 'itemScore', 'ensureSockets', 'chestGainSalvageXp']) {
    const fn = c[name];
    calls[name] = 0;
    c[name] = (...args) => { calls[name]++; return fn(...args); };
  }
  if (!cached) {
    c.chestOverflowFurnace = () => null;
    // 相同隨機序列，逐件重建候選池、拆解加成和背包評分作為對照。
    for (const [name, n] of [['makeEquipment', 2], ['chestDeliverEquipment', 2], ['randomGemTypeForLevel', 1]]) {
      const fn = c[name];
      c[name] = (...args) => fn(...args.slice(0, n));
    }
  }
  const result = c.chestOpen(def.id, 100);
  assert.ok(result.equip.salvaged > 100);
  assert.equal(result.equip.forge, 2);
  assert.equal(c.G.inventory.length, 8);
  const state = [result, c.G.player, c.G.inventory, c.G.newForge, c.G.factory, c.G.achv, c.LOOT_STATS, c.ri(0, 1000000000)];
  return { calls, state: JSON.parse(JSON.stringify(state)) };
}

test('批次與逐件結算的逐箱獎項、熔爐滿載拆解、背包汰換和後續亂數完全一致', () => {
  const before = openBatch(false), after = openBatch(true);
  assert.deepEqual(after.state, before.state);
  for (const key of Object.keys(before.calls)) {
    assert.ok(after.calls[key] < before.calls[key], key + ' 應減少重算次數');
  }
});

test('大批直接寫入傳輸陣列，保留雙開、不同太古分組、空掉落與零件機率事件', () => {
  function run(direct) {
    const c = createEngine({ seed: 442 }).boot(null).ctx;
    c.G.factory.autoEquip = true;
    c.NEW_FORGE_QUEUE_CAP = 3;
    const furnace = c.G.newForge.furnaces[0];
    furnace.qualities.fill(true);
    c.newForgePartBonus = (_, key) => ({ gemCollector: 75, luckHeart: 40, knowledgeCore: 100, goldSluice: 33 }[key] || 0);
    c.relicChestDoubleChance = () => 42;
    c.relicChestXpMult = () => 1.17;
    const def = c.CHESTS[0];
    def.levels[0] = { ...def.levels[0], need: 47, xp: Array(12).fill(13), rolls: 1, drops: [
      { k: 'equip', p: [4, 4], p2: [0, 3], q: [3, 3], w: 100 },
      { k: 'rune', p: [999999, 999999], q: [1, 1], w: 100 },
      { k: 'gem', p: [2, 2], q: [2, 2], w: 100 },
      { k: 'gold', q: [5000000000, 6000000000], w: 125 },
      { k: 'scrap', q: [0, 1], w: 100 }
    ] };
    c.chestState(def.id).n = 9999;
    if (!direct) c.chestOverflowFurnace = () => null;
    const res = c.runCommand('chest.open', { chestId: def.id, count: 512 }, direct).result;
    if (direct) {
      assert.ok(res.rewardPack);
      c.chestUnpackResult(res);
    }
    assert.ok(res.equip.salvaged > 1000);
    assert.ok(c.G.newForge.queue.length === 3);
    assert.ok(c.G.newForge.queue.every(it => it.id && Array.isArray(it.sockets)));
    assert.ok(Object.values(c.G.equipment).some(it => it && it.id));
    return JSON.parse(JSON.stringify([res.rewards, res.equip, res.doubled, c.G.equipment, c.G.newForge,
      c.G.player, c.G.factory, c.G.achv, c.LOOT_STATS, c.ri(0, 1000000000)]));
  }
  assert.deepEqual(run(true), run(false));
});

test('整數詞條權重查表保留 wpick 的右閉邊界，小數和異常大權重回退', () => {
  const c = createEngine({ seed: 32 }).boot(null).ctx;
  const pairs = [['a', 0], ['b', 2], ['c', 1], ['d', 0], ['e', 3]];
  assert.deepEqual(Array.from(c.equipmentWeightTable(pairs)), ['a', 'b', 'b', 'c', 'e', 'e', 'e']);
  assert.equal(c.equipmentWeightTable([['a', 1.25]]), null);
  assert.equal(c.equipmentWeightTable([['a', 10000000]]), null);
});
