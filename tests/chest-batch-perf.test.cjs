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
  for (const name of ['equipmentAffixPool', 'gemDropPoolForLevel', 'newForgePartBonus', 'itemScore']) {
    const fn = c[name];
    calls[name] = 0;
    c[name] = (...args) => { calls[name]++; return fn(...args); };
  }
  if (!cached) {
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
  const state = [result, c.G.player, c.G.inventory, c.G.newForge, c.G.factory, c.ri(0, 1000000000)];
  return { calls, state: JSON.parse(JSON.stringify(state)) };
}

test('批次與逐件結算的逐箱獎項、熔爐滿載拆解、背包汰換和後續亂數完全一致', () => {
  const before = openBatch(false), after = openBatch(true);
  assert.deepEqual(after.state, before.state);
  for (const key of Object.keys(before.calls)) {
    assert.ok(after.calls[key] < before.calls[key], key + ' 應減少重算次數');
  }
});
