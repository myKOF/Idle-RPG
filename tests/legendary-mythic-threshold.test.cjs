'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadRuneEnv, wordItem, slotFor } = require('./helpers/runeword-env.cjs');
const tables = require('../tools/config_tables.cjs');
const root = path.resolve(__dirname, '..');
const plain = value => JSON.parse(JSON.stringify(value));
function gear(c, rarity, slot = 'ring', key = 'experienceTome') {
  const it = c.makeEquipment(100, { rarity, slot, ancientCount: 0 });
  it.passive = { key };
  return it;
}

test('傳奇特效門檻由Excel／CSV參數表驅動，品質門檻為神話', () => {
  const c = loadRuneEnv();
  const csv = tables.csvParse(fs.readFileSync(path.join(root, 'config/CSV/game_parameters.csv'), 'utf8'));
  const xlsx = tables.readXlsxRows(path.join(root, 'config/Excel/game_parameters.xlsx'));
  for (const rows of [csv, xlsx]) {
    const row = rows.find(r => r[2] === '6-裝備' && r[3] === '傳奇特效最低品質');
    assert.ok(row);
    assert.equal(Number(row[6]), 6);
  }
  assert.equal(c.PASSIVE_MIN_RARITY, 6);
  assert.equal(c.RARITIES[6].key, 'mythic');
});

test('全部裝備品質及部位只有神話以上才產生自身傳奇特效', () => {
  const c = loadRuneEnv();
  c.RARITIES.forEach((_, rarity) => {
    c.SLOT_LIST.forEach(slot => {
      const baseSlot = slot === 'weapon2' ? 'weapon' : slot === 'ring2' ? 'ring' : slot;
      const it = c.makeEquipment(100, { rarity, slot: baseSlot, ancientCount: 0 });
      assert.equal(!!it.passive, rarity >= 6, `${rarity}/${slot}`);
    });
  });
});

test('舊低品質特效不參與屬性、重覆優先權或評分，神話特效照常生效', () => {
  const c = loadRuneEnv();
  const low = gear(c, 5), high = gear(c, 6);
  low.legendaryEquipOrder = 1;
  high.legendaryEquipOrder = 2;
  const eq = { ring: low, ring2: high };
  const before = JSON.stringify(eq);
  assert.equal(c.itemPassives(low).length, 0);
  assert.equal(c.equippedPassiveOwners(eq).experienceTome, 'ring2');
  assert.equal(c.computeStats(eq).passives.experienceTome, 20);
  const empty = plain(low); delete empty.passive;
  assert.equal(c.itemScore(low), c.itemScore(empty));
  assert.equal(c.computeStats({ ring: low }).passives.experienceTome, undefined);
  assert.equal(JSON.stringify(eq), before, '聚合及顯示不得修改物品');
});

test('讀檔清除所有裝備容器的低品質特效，保留神話以上且再次載入不變', () => {
  const c = loadRuneEnv(), d = c.newGameState();
  d.inventory = Array.from({ length: 12 }, (_, r) => gear(c, r));
  d.equipmentSets[0].ring = gear(c, 5); d.equipment = d.equipmentSets[0];
  d.equipmentSets[1].ring = gear(c, 5);
  d.factory.conveyor = [gear(c, 5)]; d.factory.synthBuffer = [gear(c, 5)];
  d.forge.slots = [gear(c, 5), null, null, null, null, null];
  d.newForge.queue = [gear(c, 5)];
  d.newForge.furnaces[0].queue = [gear(c, 5)];
  d.newForge.furnaces[0].belt = [gear(c, 5)];
  const expected = new Map();
  function collect(v, cb) { if (!v || typeof v !== 'object') return; if (v.kind === 'equip') cb(v); else Object.values(v).forEach(x => collect(x, cb)); }
  collect(d, it => { it.imprint = { kind: 'legendary', passive: { key: 'sunder' } }; expected.set(it.id, { rarity: it.rarity, affixes: plain(it.affixes) }); });
  const loaded = c.migrateSave(d), found = new Set();
  collect(loaded, it => {
    const old = expected.get(it.id); if (!old) return;
    found.add(it.id);
    assert.equal(!!it.passive, old.rarity >= 6, it.id);
    assert.equal(!!(it.imprint && it.imprint.passive), old.rarity >= 6, it.id + '/imprint');
    assert.deepEqual(plain(it.affixes), old.affixes);
  });
  assert.equal(found.size, expected.size);
  const once = JSON.stringify(loaded); c.migrateSave(loaded); assert.equal(JSON.stringify(loaded), once);
});

test('詳情與比較卡隱藏低品質殘留特效，高品質新增特效不用比較綠字', () => {
  const c = loadRuneEnv(), low = gear(c, 5), high = gear(c, 6);
  assert.doesNotMatch(c.itemDetailHTML(low), /class="it-passive/);
  assert.match(c.itemDetailHTML(high, low), /class="it-passive">/);
  assert.doesNotMatch(c.itemDetailHTML(high, low), /class="it-passive" style="color: #4ade80/);
  assert.doesNotMatch(c.itemDetailHTML(low, high), /class="it-passive/);
  low.imprint = { kind: 'legendary', passive: { key: 'sunder' } };
  assert.doesNotMatch(c.itemDetailHTML(low), /【破甲】/);
  high.imprint = plain(low.imprint);
  assert.match(c.itemDetailHTML(high), /class="it-imprint" style="color:var\(--ancient-affix-color\)">【破甲】/);
});

test('太古與傳奇共用深橘色，重覆與停用仍保留灰字', () => {
  const c = loadRuneEnv(), css = fs.readFileSync(path.join(root, 'css/style.css'), 'utf8');
  assert.match(css, /--ancient-affix-color:\s*#fb923c/);
  assert.match(css, /\.ancient-affix \.act-btn-tooltip\s*\{\s*color: var\(--ancient-affix-color\)/);
  assert.match(css, /\.it-passive\s*\{[^}]*color: var\(--ancient-affix-color\)/);
  const a = gear(c, 6), b = gear(c, 6);
  a.legendaryEquipOrder = 1; b.legendaryEquipOrder = 2;
  assert.match(c.itemDetailHTML(b, null, { equipment: { ring: a, ring2: b } }), /it-passive-repeated" style="color: #6b7280/);
  const inactive = gear(c, 6, 'ring', 'shadowTracker');
  assert.match(c.itemDetailHTML(inactive), /it-passive-inactive" style="color: #6b7280/);
});

test('混合合成從史詩升到傳奇不補特效，從傳奇升到神話才補上', () => {
  for (const rarity of [4, 5]) {
    const c = loadRuneEnv(), it = c.makeEquipment(100, { rarity, slot: 'ring', ancientCount: 0 });
    c.SYNTHESIS_ENABLED = true;
    c.G.factory.synthBuffer = [it];
    const key = Object.keys(c.ENCHANTS)[0];
    c.G.factory.synth.bookChoice = key; c.G.factory.synth.minGemLevel = 1;
    c.G.player.books[key] = 1;
    c.totalGemsOfLevel = () => 1; c.takeGemOfLevel = () => {};
    c.getStats = () => ({ gemEff: 0, hybridMutation: 0 });
    c.chance = () => true; c.partBonus = () => 0; c.applyEnchantTo = () => {};
    c.flog = () => {}; c.addToInventory = () => {}; c.G.factory.autoEquip = false;
    assert.equal(c.tryHybridSynthesis(), true);
    assert.equal(it.rarity, rarity + 1);
    assert.equal(!!it.passive, rarity === 5);
  }
});

test('符文真言附帶特效維持原品質規則，文字同樣使用深橘色', () => {
  const c = loadRuneEnv();
  const word = c.RUNEWORDS.find(w => w.legend && w.legend.length);
  const it = wordItem(c, word.id, { rarity: 5 });
  const st = c.computeStats({ [slotFor(c, it)]: it });
  for (const key of word.legend) assert.equal(st.legendaryEffects[key], true);
  const lines = c.rwDescribeEntries(word).filter(e => e.kind === 'legend');
  assert.ok(lines.length);
  lines.forEach(e => assert.equal(e.color, 'var(--ancient-affix-color, #fb923c)'));
});
