'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadRuneEnv } = require('./helpers/runeword-env.cjs');
const { createEngine } = require('../scripts/sim/engine.js');
const { makeRng } = require('../scripts/sim/rng.js');
const plain = value => JSON.parse(JSON.stringify(value));

function equipStats(c, cap, luck = 0) {
  const it = c.makeEquipment(100, { rarity: 6, slot: 'amulet', level: 100, ancientCount: 0 });
  it.affixes = [
    { key: 'affixCap', val: cap, ancient: false },
    { key: 'luck', val: luck, ancient: false }
  ];
  c.G.equipment.amulet = it;
  c.markStatsDirty();
  assert.ok(Math.abs(c.getStats().affixCap - cap) < 0.1);
  assert.ok(Math.abs(c.getStats().luck - luck) < 1);
}

function prepare(c, rarity = 6) {
  c.G.player.reincarnations = 5;
  c.G.player.gold = 1e12;
  c.G.player.dust = 1000;
  for (let i = 0; i < 6; i++) {
    const it = c.makeEquipment(100, { rarity, slot: 'helmet', level: 100, ancientCount: 0 });
    c.G.inventory.push(it);
    assert.equal(c.forgePlaceItem(it.id), null);
  }
  assert.equal(c.forgeSetStones(999), null);
  assert.equal(c.forgeRateInfo().total, 100);
}

// 只固定強度擲骰；部位、詞條池與太古條數仍走正式生成流程和種子亂數。
function pinStrengthDice(c, branch = 0.4, within = 0.4) {
  const original = c.rollAffixStrength;
  c.rollAffixStrength = function (cap) {
    const random = c.Math.random;
    const values = [branch, within];
    c.Math.random = () => {
      assert.ok(values.length > 0, '強度擲骰不應額外消耗亂數');
      return values.shift();
    };
    try { return original(cap); } finally { c.Math.random = random; }
  };
}

function assertStrengths(it, expected) {
  const normal = it.affixes.filter(a => !a.ancient);
  assert.ok(normal.length > 0);
  assert.ok(normal.every(a => a.roll === expected), '普通詞條強度：' + normal.map(a => a.roll));
  assert.ok(it.affixes.filter(a => a.ancient).every(a => a.roll === 1000));
}

for (const [rarity, output] of [[6, 8], [7, 9], [10, 11]]) {
  test('裝備神鑄品質' + rarity + '沿用洗煉高值偏向，詞條上限率可超過100%', () => {
    const made = [];
    for (const [cap, branch, expected] of [[0, 0.4, 200], [100, 0.4, 700], [100, 0.3, 200], [800, 0.3, 700]]) {
      const c = loadRuneEnv();
      prepare(c, rarity);
      equipStats(c, cap, 4000);
      c.Math.random = makeRng(8);
      pinStrengthDice(c, branch);
      const rate = c.forgeRateInfo().total;
      const gold = c.G.player.gold, dust = c.G.player.dust, info = c.forgeRateInfo();
      assert.equal(c.doForge(), null);
      const it = c.G.inventory[0];
      assert.equal(it.rarity, output);
      assert.equal(it.level, 100);
      assertStrengths(it, expected);
      assert.equal(rate, 100);
      assert.equal(c.G.player.gold, gold - info.cost);
      assert.equal(c.G.player.dust, dust - info.materialCost);
      made.push(plain(it.affixes.map(a => ({ key: a.key, ancient: a.ancient }))));
    }
    made.slice(1).forEach(affixes => assert.deepEqual(affixes, made[0]));
  });
}

test('一般產裝不自動套用角色詞條上限率，也不改變原亂數結果', () => {
  const results = [];
  for (const cap of [0, 800]) {
    const c = loadRuneEnv();
    equipStats(c, cap, 4000);
    c.Math.random = makeRng(8);
    const it = c.makeEquipment(100, { rarity: 6, slot: 'helmet', level: 100 });
    const result = plain(it);
    delete result.id; // uid包含真實時間，不屬於種子決定的產出內容。
    results.push(result);
  }
  assert.deepEqual(results[1], results[0]);
});

test('神鑄失敗不產出裝備，也不觸發詞條強度擲骰', () => {
  const c = loadRuneEnv();
  prepare(c);
  equipStats(c, 800);
  c.chance = () => false;
  c.rollAffixStrength = () => assert.fail('失敗不得生成詞條');
  assert.equal(c.doForge(), null);
  assert.ok(c.G.inventory.every(it => it.rarity === 6));
});

test('正式Worker三秒結算採用當時穿戴屬性，產物強度存讀保留', () => {
  const e = createEngine({ seed: 8 }).boot(null), c = e.ctx;
  c.setCombatPaused(true);
  prepare(c);
  equipStats(c, 0);
  assert.ok(!c.runCommand('forge.start', {}).err);
  e.stepSeconds(2.9);
  assert.equal(c.G.inventory.length, 0);
  equipStats(c, 100);
  c.Math.random = makeRng(8);
  pinStrengthDice(c);
  e.stepSeconds(0.1);
  const it = c.G.inventory[0];
  assert.equal(it.rarity, 8);
  assertStrengths(it, 700);
  const saved = e.saveJson();
  const loaded = createEngine({ seed: 8 }).boot(JSON.parse(saved));
  assert.deepEqual(plain(loaded.ctx.G.inventory[0].affixes), plain(it.affixes));
});
