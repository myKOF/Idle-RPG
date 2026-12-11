'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createEngine} = require('../scripts/sim/engine.js');
const ui = fs.readFileSync(path.join(__dirname, '../js/ui.js'), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
function source(name) {
  const start = ui.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name);
  const open = ui.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < ui.length; i++) {
    if (ui[i] === '{') depth++;
    if (ui[i] === '}' && --depth === 0) return ui.slice(start, i + 1);
  }
  assert.fail('unterminated ' + name);
}
function setup() {
  const e = createEngine({seed: 126}).boot(null), c = e.ctx;
  c.setCombatPaused(true); c.location.hostname = 'localhost';
  c.G.player.reincarnations = 5;
  assert.equal(c.forgeSetOperation('enchant'), null);
  c.forgeMode = true; c.forgeFilter = c.G.forge; c.filterKeyword = '';
  c.uiForgePanelSnapshot = () => e.panel('forge');
  const names = ['forgeViewState', 'forgeViewMode', 'extraClassFor',
    'inventoryViewItems', 'inventoryRunesEqual', 'inventoryEnchantsEqual',
    'inventoryGridSnapshotEqual', 'forgeEnchantTargetHTML'];
  if (ui.includes('function forgeViewItemEligible(')) names.push('forgeViewItemEligible');
  vm.runInContext(names.map(source).join('\n'), c);
  return {e, c};
}
function gear(c, rarity = 10) {
  const it = c.makeEquipment(500, {rarity, slot: 'chest'});
  c.G.inventory.push(it);
  return it;
}
function inv(e) { return plain(e.panel('inv', {itemEvaluation: false})); }

for (let rarity = 6; rarity <= 11; rarity++) test('R' + rarity + '精簡背包無明細也正確亮起且可放入附魔格', () => {
  const {e, c} = setup(), it = gear(c, rarity), snapshot = inv(e);
  assert.equal(snapshot.details, null);
  const cell = snapshot.items[0];
  assert.equal(cell.passive, undefined); assert.equal(cell.imprint, undefined);
  assert.equal(cell.affixes, undefined); assert.equal(cell.sockets, undefined);
  assert.doesNotMatch(c.extraClassFor(cell), /forge-na/);
  assert.equal(cell.forgeEnchantEligible, true);
  assert.equal(e.cmd('forge.placeItem', {itemId: it.id}).result, null);
  assert.equal(c.G.forge.slots[0].id, it.id);
});

test('GM混沌全身13件精簡格子可用，不靠點選取得明細才恢復', () => {
  const {e, c} = setup();
  assert.equal(e.cmd('gm.exec', {line: 'equipset chaos 500 0 0 inv'}).result.ok, true);
  const snapshot = inv(e);
  assert.equal(snapshot.details, null); assert.equal(snapshot.items.length, 13);
  snapshot.items.forEach(it => assert.doesNotMatch(c.extraClassFor(it), /forge-na/));
});

test('缺傳奇、鎖定、低品質及製作中的裝備維持置灰，Worker仍以真裝備驗證', () => {
  const {e, c} = setup(), missing = gear(c), locked = gear(c), low = gear(c, 5);
  delete missing.passive; locked.locked = true;
  const snapshot = inv(e);
  snapshot.items.forEach(it => assert.match(c.extraClassFor(it), /forge-na/));
  assert.equal(snapshot.items[0].forgeEnchantEligible, false);
  for (const it of [missing, locked, low]) {
    assert.ok(e.cmd('forge.placeItem', {itemId: it.id}).result);
    assert.ok(c.G.inventory.includes(it));
  }
  const valid = gear(c); c.forgeFilter.crafting = {startedAt: 1};
  assert.match(c.extraClassFor(inv(e).items.find(it => it.id === valid.id)), /forge-na/);
});

test('雙傳奇與僅刻印傳奇都可洗，停用刻印及合法池不足時不可洗', () => {
  const {e, c} = setup(), double = gear(c), onlyImprint = gear(c), inactive = gear(c);
  const keys = Array.from(c.passiveKeysForItem(double));
  double.imprint = {kind: 'legendary', passive: {key: keys[1]}};
  onlyImprint.imprint = {kind: 'legendary', passive: {key: keys[1]}}; delete onlyImprint.passive;
  inactive.imprint = {kind: 'legendary', passive: {key: keys[1]}, inactive: true}; delete inactive.passive;
  assert.deepEqual(inv(e).items.map(it => it.forgeEnchantEligible), [true, true, false]);
  c.passiveKeysForItem = () => [keys[0]];
  assert.deepEqual(inv(e).items.map(it => it.forgeEnchantEligible), [false, true, false]);
});

test('資格改變即重繪格子，明細到達不會改變精簡資格或重繪整包', () => {
  const {e, c} = setup(), it = gear(c), before = inv(e);
  const detailed = plain(e.panel('inv', {itemEvaluation: false, detailIds: [it.id]}));
  assert.equal(c.inventoryGridSnapshotEqual(before, detailed), true);
  assert.equal(detailed.items[0].forgeEnchantEligible, true);
  delete it.passive;
  const after = inv(e);
  assert.equal(c.inventoryGridSnapshotEqual(before, after), false);
  assert.match(c.extraClassFor(after.items[0]), /forge-na/);
});

test('完整穿戴裝備走正式資格，投影不傳完整傳奇資料、不改遊戲狀態且同類不重算', () => {
  const {e, c} = setup();
  for (let i = 0; i < 40; i++) gear(c);
  const original = c.divineForgeItemEligible;
  let calls = 0;
  c.divineForgeItemEligible = (...args) => { calls++; return original(...args); };
  const before = JSON.stringify(c.G), snapshot = inv(e);
  assert.equal(JSON.stringify(c.G), before);
  assert.ok(calls < snapshot.items.length / 2, '同類裝備應共用本次投影資格');
  for (const it of snapshot.items) {
    assert.equal(it.forgeEnchantEligible, true);
    assert.equal(it.passive, undefined); assert.equal(it.affixes, undefined);
  }
  assert.doesNotMatch(c.extraClassFor(c.G.inventory[0]), /forge-na/);
  delete c.G.inventory[0].passive;
  assert.match(c.extraClassFor(c.G.inventory[0]), /forge-na/);
});

test('特效格選前用短標題，選後星形與旁側名稱，提示與深橘命中狀態保留', () => {
  const {c} = setup(), it = gear(c), keys = Array.from(c.passiveKeysForItem(it));
  const f = {slots: [it], enchantTargets: []}, pos = {x: 72.5, y: 37};
  for (const target of [undefined, keys.find(k => k !== it.passive.key), it.passive.key]) {
    f.enchantTargets = [target];
    const html = c.forgeEnchantTargetHTML(f, 0, pos, false);
    if (target) {
      assert.match(html, /is-targeted/);
      assert.match(html, /class="forge-enchant-glyph" aria-hidden="true">✦/);
      assert.ok(html.includes('class="forge-enchant-target-name">' + c.PASSIVE_POOL[target].name));
    } else assert.match(html, /class="forge-enchant-placeholder">傳奇特效/);
    assert.ok(html.includes('data-tip='));
    assert.ok(html.includes(c.PASSIVE_POOL[it.passive.key].name));
    if (target) assert.ok(html.includes(c.PASSIVE_POOL[target].name));
    assert.equal(html.includes(' is-matched'), target === it.passive.key);
  }
});
