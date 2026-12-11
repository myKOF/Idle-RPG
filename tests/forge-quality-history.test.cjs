'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createEngine } = require('../scripts/sim/engine.js');
const plain = value => JSON.parse(JSON.stringify(value));

function setup() {
  const e = createEngine({seed: 125}).boot(null), c = e.ctx;
  c.setCombatPaused(true);
  c.location.hostname = 'localhost';
  c.G.player.reincarnations = 10;
  c.G.factory.autoEquip = false;
  c.G.forge.seenRarity = 7;
  return {e, c};
}
function gear(c, rarity = 10) {
  return c.makeEquipment(300, {rarity, slot: 'chest', ancientCount: 0});
}
// 執行正式畫面中的品質按鈕更新區段，驗證Worker快照實際控制頁籤顯示。
const ui = fs.readFileSync(path.join(__dirname, '../js/ui.js'), 'utf8');
const qualityStart = ui.indexOf("document.querySelectorAll('[data-forge-quality]').forEach");
const qualityEnd = ui.indexOf('  var gemMode =', qualityStart);
assert.ok(qualityStart >= 0 && qualityEnd > qualityStart);
function visibleQualities(snapshot, c) {
  const buttons = [6, 7, 10].map(rarity => ({
    rarity, classList: {toggle() {}}, setAttribute() {},
    getAttribute: () => String(rarity)
  }));
  vm.runInNewContext(ui.slice(qualityStart, qualityEnd), {
    f: snapshot.forge, RARITIES: c.RARITIES, equippedForge: false, pending: false,
    setTextIfChanged() {}, document: {querySelectorAll: () => buttons}
  });
  return buttons.filter(b => !b.hidden).map(b => b.rarity);
}

for (const line of [
  'equip chaos 300 chest 1',
  'equip chaosGodforged 300 chest 1',
  'equipset chaos 300 0 0 inv',
  'equipset chaosGodforged 300 0 0 wear'
]) test('GM取得立即顯示混沌頁並持久化：' + line, () => {
  const {e, c} = setup();
  c.UI.dirty.forge = false;
  const res = e.cmd('gm.exec', {line});
  assert.equal(res.ok, true);
  assert.equal(res.result.ok, true, res.result.message);
  assert.equal(c.G.forge.seenRarity, 10);
  assert.equal(c.UI.dirty.forge, true);
  assert.deepEqual(visibleQualities(e.panel('forge'), c), [6, 7, 10]);
  if (line.endsWith('wear')) assert.equal(c.G.equipment.chest.rarity, 11);
  else assert.ok(c.G.inventory.some(it => it.rarity >= 10));
  // 即使後來沒有留下該品質裝備，歷史紀錄仍應保留。
  c.G.inventory = [];
  for (const set of c.G.equipmentSets) Object.keys(set).forEach(k => { set[k] = null; });
  const reopened = createEngine({seed: 126}).boot(JSON.parse(e.saveJson()));
  assert.equal(reopened.panel('forge').forge.seenRarity, 10);
});

test('直接進熔爐的混沌裝備在入爐前記錄，分解後頁籤仍可見', () => {
  const {e, c} = setup(), it = gear(c), fu = c.G.newForge.furnaces[0];
  fu.qualities.fill(false); fu.qualities[10] = true;
  assert.equal(c.pushConveyor(it), true);
  assert.equal(c.G.forge.seenRarity, 10);
  assert.equal(c.G.inventory.length, 0);
  c.newForgeRouteQueue(); c.newForgeRefillBelt(fu); c.newForgeConsumeOne(fu);
  assert.equal(c.newForgeTotalQueued(), 0);
  assert.equal(c.G.newForge.stats.salvaged, 1);
  assert.deepEqual(visibleQualities(e.panel('forge'), c), [6, 7, 10]);
});

for (const [autoEquip, count] of [[false, 1], [false, 3], [true, 3]]) test('寶箱滿載即拆／批次暫存／自動穿裝記錄品質：autoEquip=' + autoEquip + '，件數=' + count, () => {
  const {e, c} = setup(), fu = c.G.newForge.furnaces[0], def = c.CHESTS[0];
  c.G.factory.autoEquip = autoEquip;
  c.NEW_FORGE_QUEUE_CAP = 0;
  fu.qualities.fill(false); fu.qualities[10] = true;
  def.levels[0] = {...def.levels[0], rolls: 1, drops: [
    {k: 'equip', p: [10, 10], q: [count, count], w: 100}
  ]};
  c.chestState(def.id).n = 1;
  const result = c.chestOpen(def.id, 1);
  assert.equal(c.G.forge.seenRarity, 10);
  assert.equal(c.G.inventory.length, 0);
  assert.equal(c.newForgeTotalQueued(), 0);
  if (autoEquip) assert.ok(Object.values(c.G.equipment).some(Boolean));
  else assert.equal(result.equip.salvaged, count);
  assert.deepEqual(visibleQualities(e.panel('forge'), c), [6, 7, 10]);
});

const containers = {
  inventory: (d, it) => d.inventory.push(it),
  equipment: (d, it) => { d.equipment.chest = it; },
  equipmentSets: (d, it) => { d.equipmentSets[1].chest = it; },
  forge: (d, it) => { d.forge.slots[0] = it; },
  conveyor: (d, it) => d.factory.conveyor.push(it),
  synthBuffer: (d, it) => d.factory.synthBuffer.push(it),
  queue: (d, it) => d.newForge.queue.push(it),
  furnaceQueue: (d, it) => d.newForge.furnaces[0].queue.push(it),
  belt: (d, it) => d.newForge.furnaces[0].belt.push(it)
};
for (const [name, place] of Object.entries(containers)) test('讀檔補掃現有混沌裝備，修補舊的整數紀錄：' + name, () => {
  const {c} = setup(), data = c.newGameState(), it = gear(c);
  data.player.reincarnations = 10;
  data.forge.seenRarity = 7;
  place(data, it);
  const loaded = c.migrateSave(data);
  assert.equal(loaded.forge.seenRarity, 10);
  const once = JSON.stringify(loaded);
  c.migrateSave(loaded);
  assert.equal(JSON.stringify(loaded), once, '重複讀檔不得再次變更');
});

test('舊GM存檔實際重開，面板與混沌頁籤同步修復', () => {
  const {e, c} = setup();
  e.cmd('gm.exec', {line: 'equipset chaos 300 0 0 wear'});
  const saved = JSON.parse(e.saveJson());
  saved.forge.seenRarity = 6; // 模擬舊版GM發裝後未記錄。
  const reopened = createEngine({seed: 127}).boot(saved);
  assert.equal(reopened.ctx.G.forge.seenRarity, 10);
  assert.deepEqual(visibleQualities(reopened.panel('forge'), reopened.ctx), [6, 7, 10]);
});

test('神鑄品質只開對應基底，讀檔保留歷史最高紀錄與預設省略值', () => {
  const {c} = setup();
  for (const [rarity, expected] of [[6, 6], [8, 6], [7, 7], [9, 7], [10, 10], [11, 10]]) {
    const data = c.newGameState();
    data.inventory.push(gear(c, rarity));
    c.forgeMigrateState(data, true);
    assert.equal(data.forge.seenRarity || 6, expected);
    if (expected === 6) assert.equal(Object.hasOwn(data.forge, 'seenRarity'), false);
  }
  for (const version of [1, 2]) {
    const data = c.newGameState();
    data.forge.version = version; data.forge.seenRarity = 10;
    data.inventory.push(gear(c, 7));
    c.forgeMigrateState(data, true);
    assert.equal(data.forge.seenRarity, 10);
  }
});

test('品質取得只標記上升，較低品質不重新整理；面板讀取不掃描裝備', () => {
  const {e, c} = setup();
  c.G.forge.seenRarity = 10; c.UI.dirty.forge = false;
  c.forgeNoteRarity(gear(c, 7));
  assert.equal(c.G.forge.seenRarity, 10); assert.equal(c.UI.dirty.forge, false);
  c.G.forge.seenRarity = 7; c.G.inventory.push(gear(c));
  const before = plain(c.G);
  c.forgeScanSeenRarity = () => { throw Error('面板不應補掃'); };
  for (let i = 0; i < 3; i++) {
    assert.equal(e.panel('forge').forge.seenRarity, 7);
    c.forgeState();
  }
  assert.deepEqual(plain(c.G), before);
});
