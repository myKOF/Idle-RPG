'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine } = require('../scripts/sim/engine.js');

function setup() {
  const e = createEngine({ seed: 8 }).boot(null), c = e.ctx, g = c.G;
  c.setCombatPaused(true);
  c.addMerchantInvitations(1);
  assert.equal(e.cmd('merchant.open').result, null);
  g.player.gold = 1e9;
  g.factory.autoEquip = false;
  const equipment = c.makeEquipment(100, { rarity: 6, level: 100, slot: 'helmet', ancientCount: 1 });
  const stock = { kind: 'equipment', equipment, price: 1234, sold: false };
  c.gemShop().items = [stock];
  return { e, c, g, stock, equipment };
}
function buy(s, index = 0) {
  const result = s.e.cmd('gem.shopBuy', { index });
  assert.equal(result.ok, true);
  return result.result;
}

test('商人裝備以原實體進掉落佇列，扣款一次、重購不重複發放，存讀保持', () => {
  const s = setup(), { c, g, stock, equipment } = s;
  const original = JSON.stringify(equipment), gold = g.player.gold, price = c.merchantItemPrice(stock);
  assert.equal(buy(s), null);
  assert.equal(g.newForge.queue.at(-1), equipment);
  assert.equal(JSON.stringify(equipment), original);
  assert.equal(g.inventory.length, 0);
  assert.equal(g.player.gold, gold - price);
  assert.equal(stock.sold, true);
  assert.equal(c.UI.dirty.newforge, true);
  const count = c.newForgeTotalQueued(), after = g.player.gold;
  assert.ok(buy(s));
  assert.equal(c.newForgeTotalQueued(), count);
  assert.equal(g.player.gold, after);
  const loaded = createEngine({ seed: 8 }).boot(JSON.parse(s.e.saveJson())).ctx;
  assert.equal(loaded.G.newForge.queue[0].id, equipment.id);
  assert.equal(loaded.gemShop().items[0].sold, true);
});

test('背包已滿仍可購買入爐，不覆蓋背包內容', () => {
  const s = setup(), { c, g, equipment } = s;
  const full = Array(c.inventoryCapacityWithTalents()).fill({ id: 'kept', locked: true });
  g.inventory = full;
  assert.equal(buy(s), null);
  assert.equal(g.inventory, full);
  assert.equal(g.inventory.length, c.inventoryCapacityWithTalents());
  assert.equal(g.newForge.queue[0], equipment);
});

test('購入裝備沿用品質勾選進爐，實際拆解給資源', () => {
  const s = setup(), { c, g, equipment } = s;
  const fu = g.newForge.furnaces[0];
  fu.enabled = true; fu.qualities[equipment.rarity] = true;
  assert.equal(buy(s), null);
  c.newForgeRouteQueue();
  assert.equal(fu.queue[0], equipment);
  c.newForgeRefillBelt(fu);
  const scrap = g.player.scrap, salvaged = g.newForge.stats.salvaged;
  c.newForgeConsumeOne(fu);
  assert.ok(g.player.scrap > scrap);
  assert.equal(g.newForge.stats.salvaged, salvaged + 1);
});

test('購入裝備未勾選品質時沿用掉落保留入包', () => {
  const s = setup(), { c, g, equipment } = s;
  g.newForge.furnaces.forEach(fu => { fu.qualities[equipment.rarity] = false; });
  assert.equal(buy(s), null);
  c.newForgeRouteQueue();
  assert.equal(g.newForge.queue.length, 0);
  assert.equal(g.inventory[0], equipment);
});

test('購入裝備沿用掉落自動穿裝，先穿空部位再判斷拆解', () => {
  const s = setup(), { c, g, equipment } = s;
  g.factory.autoEquip = true;
  g.equipment.helmet = null;
  g.newForge.furnaces[0].qualities[equipment.rarity] = true;
  assert.equal(buy(s), null);
  c.newForgeRouteQueue();
  assert.equal(g.equipment.helmet, equipment);
  assert.equal(c.newForgeTotalQueued(), 0);
  assert.equal(g.inventory.length, 0);
});

test('總佇列含專屬佇列滿載時不扣款不售出，清出容量可買原商品', () => {
  const s = setup(), { c, g, stock, equipment } = s;
  c.NEW_FORGE_QUEUE_CAP = 2;
  g.newForge.queue.push({ id: 'queued' });
  g.newForge.furnaces[0].queue.push({ id: 'reserved' });
  const logs = [];
  c.flog = msg => logs.push(msg);
  const gold = g.player.gold;
  assert.ok(buy(s));
  assert.equal(g.player.gold, gold);
  assert.equal(stock.sold, false);
  assert.equal(c.newForgeTotalQueued(), 2);
  assert.deepEqual(logs, [], '商品仍保留時不得記錄裝備已丟棄');
  g.newForge.queue.pop();
  assert.equal(buy(s), null);
  assert.equal(g.newForge.queue.at(-1), equipment);
  assert.equal(stock.sold, true);
});

test('全買略過滿爐裝備並繼續購買寶石符文，之後可重試裝備', () => {
  const s = setup(), { c, g, stock } = s;
  const gem = { kind: 'gem', type: 'ruby', lv: 1, price: 100, sold: false };
  const rune = { kind: 'rune', runeId: c.RUNES[0].id, price: 200, sold: false };
  c.gemShop().items = [stock, gem, rune];
  c.NEW_FORGE_QUEUE_CAP = 1;
  g.newForge.queue.push({ id: 'queued' });
  const gold = g.player.gold;
  const result = s.e.cmd('gem.shopBuyAll');
  assert.equal(result.ok, true);
  assert.equal(result.result.bought, 2);
  assert.equal(result.result.spent, c.merchantItemPrice(gem) + c.merchantItemPrice(rune));
  assert.equal(g.player.gold, gold - result.result.spent);
  assert.equal(stock.sold, false);
  assert.equal(gem.sold, true); assert.equal(rune.sold, true);
  g.newForge.queue.pop();
  assert.equal(s.e.cmd('gem.shopBuyAll').result.bought, 1);
  assert.equal(g.newForge.queue[0], stock.equipment);
});

test('未載入新熔爐時沿用掉落輸送帶後備，滿載不扣款或標售出', () => {
  const s = setup(), { c, g, stock, equipment } = s;
  g.newForge = null;
  c.conveyorCap = () => 1;
  g.factory.conveyor.push({ id: 'queued' });
  const logs = [];
  c.flog = msg => logs.push(msg);
  const gold = g.player.gold;
  assert.ok(buy(s));
  assert.equal(g.player.gold, gold);
  assert.equal(stock.sold, false);
  assert.deepEqual(logs, [], '後備滿載拒絕交易不得記錄裝備已丟棄');
  g.factory.conveyor.pop();
  assert.equal(buy(s), null);
  assert.equal(g.factory.conveyor[0], equipment);
});
