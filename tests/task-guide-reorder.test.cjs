'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createEngine } = require('../scripts/sim/engine');

const boot = save => createEngine({ seed: 1213 }).boot(save);
const plain = value => JSON.parse(JSON.stringify(value));

test('格式13所有進度改用新任務順序，保留獎勵身分並接到第一個未領任務', () => {
  const { ctx: c } = boot();
  const original = plain(c.migrateSave(plain(c.G)));
  const previousIndices = Array.from(c.TASKS, (_, i) => i);
  previousIndices.splice(3, 5, 6, 7, 3, 4, 5);
  assert.deepEqual(Array.from(c.TASKS.slice(3, 8), t => t.type),
    ['forgeFineAuto', 'forgeParts', 'upgradeCount', 'rerollCount', 'skillTier']);
  assert.equal(c.TASKS[2].name, '將全身的裝備替換成精良以上品質');
  assert.equal(c.TASKS[10].name, '將全身的裝備替換成稀有以上品質');
  for (let idx = 0; idx <= c.TASKS.length; idx++) {
    const old = { ...plain(original), saveSchema: 13, taskState: { idx } };
    c.G = c.migrateSave(old);
    const claimed = previousIndices.map(i => i < idx);
    const firstPending = claimed.indexOf(false);
    const panel = c.taskPanelData();
    assert.equal(c.G.saveSchema, 14);
    assert.equal(panel.idx, firstPending < 0 ? claimed.length : firstPending, '原索引 ' + idx);
    assert.deepEqual(Array.from(panel.tasks, t => t.claimed), claimed, '原索引 ' + idx);
    const once = plain(c.G);
    assert.deepEqual(plain(c.migrateSave(plain(once))), once);
    assert.deepEqual({ ...once, taskState: original.taskState }, original);
  }
  assert.equal(c.saveSchemaTooNew({ saveSchema: 14 }, 13), true);
});

test('進度保存並跳過已領的前期任務，未領的熔爐零件獎勵仍可領一次', () => {
  const original = plain(boot().state());
  original.saveSchema = 13;
  original.taskState = { idx: 7 };
  const e = boot(original), c = e.ctx;
  assert.deepEqual(plain(c.G.taskState), { idx: 4, reorderedClaimed: [5, 6, 7] });
  const reopened = boot(JSON.parse(e.saveJson()));
  assert.deepEqual(plain(reopened.ctx.G.taskState), plain(c.G.taskState));
  assert.deepEqual(Array.from(reopened.panel('task').tasks.slice(3, 9), t => t.claimed),
    [true, false, true, true, true, false]);

  c.G.player.gold = 1e10;
  const scrap = c.G.player.scrap;
  assert.equal(e.cmd('newforge.addFurnace').result, null);
  const [first, second] = c.G.newForge.furnaces;
  const key = Object.keys(c.PART_TYPES).find(k => c.PART_TYPES[k].node === 'salvage');
  c.G.factory.partLevels[key] = 1;
  for (const furnace of [first, first, second]) {
    assert.equal(e.cmd('newforge.installPart', { furnaceId: furnace.id, partKey: key }).result, null);
  }
  const before = c.G.inventory.length;
  const goldBeforeClaim = c.G.player.gold;
  const result = e.cmd('task.claim').result;
  assert.equal(result.claimed, 5);
  assert.equal(result.next, 9);
  assert.equal(c.G.inventory.length, before + 1);
  assert.equal(c.G.player.gold, goldBeforeClaim);
  assert.equal(c.G.player.scrap, scrap);
  assert.deepEqual(plain(c.G.taskState), { idx: 8 });
  assert.ok(e.cmd('task.claim').result.err);
  assert.equal(c.G.inventory.length, before + 1);
});
