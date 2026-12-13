'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createEngine } = require('../scripts/sim/engine');
const { useTaskFormat13 } = require('./helpers/task-v13.cjs');
const plain = value => JSON.parse(JSON.stringify(value));
function schema() {
  const ctx = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../js/save-schema.js'), 'utf8'), ctx);
  return ctx;
}
function previousLayout(tasks) {
  const old = Array.from(tasks).filter(t=>t.type!=='attributePoints').filter(t=>t.type!=='defenseBoth');
  old.splice(14, 0, old.splice(23, 1)[0]);
  return old;
}
function claimedNames(c) {
  return Array.from(c.taskPanelData().tasks).filter(t => t.claimed && !['defenseBoth','attributePoints'].includes(c.TASKS[t.idx].type)).map(t => c.TASKS[t.idx].name).sort();
}

test('格式9全部53個合法索引保存已領任務身份；只重新排列未領任務，不發獎', () => {
  const e = createEngine({ seed: 490 }).boot(), c = e.ctx;
  useTaskFormat13(c);
  const old = previousLayout(c.TASKS);
  assert.equal(c.TASKS[15].type, 'composeCount'); assert.equal(c.TASKS[24].param, '0|0|10');
  for (let idx = 0; idx <= 52; idx++) {
    const saved = plain(c.migrateSave(c.newGameState())); saved.saveSchema = 9; saved.taskState = { idx };
    const before = plain(saved); c.G = c.migrateSave(saved);
    let want = idx > 14 && idx < 24 ? idx - 1 : idx;if(want>24)want++;if(want>26)want++;if(want>1)want++;
    assert.equal(c.G.saveSchema, 13); assert.equal(c.G.taskState.idx, want, '舊索引' + idx);
    assert.deepEqual(claimedNames(c), old.slice(0, idx).map(t => t.name).sort(), '已領身份' + idx);
    if (![1,14,24,25].includes(idx) && idx < 52) assert.equal(c.TASKS[want].name, old[idx].name, '下一項' + idx);
    const after = plain(c.G); delete before.taskState; delete before.saveSchema; delete after.taskState; delete after.saveSchema;
    assert.deepEqual(after, before, '遷移不發獎／改其他狀態');
    const once = plain(c.G); c.G = c.migrateSave(plain(c.G)); assert.deepEqual(plain(c.G), once);
  }
});

test('已領過+10的舊玩家到第24項自動略過，不重領金幣；面板與ACK下一任務一致', () => {
  const e = createEngine({ seed: 491 }).boot(), c = e.ctx;
  const saved = plain(e.state()); saved.saveSchema = 9; saved.taskState = { idx: 23 };
  e.ctx.G = c.migrateSave(saved);
  for (const slot of c.SLOT_LIST) c.activeEquipment()[slot] = c.makeEquipment(1, { slot: slot.startsWith('weapon') ? 'weapon' : slot.replace(/2$/, ''), weaponType: 'dagger', rarity: 3, level: 1 });
  const gold = c.G.player.gold;
  assert.equal(c.taskQuickView().idx, 23);
  assert.equal(c.taskPanelData().tasks[24].claimed, true, '已領+10在未輪到時也應顯示已領');
  const result = e.cmd('task.claim').result;
  assert.equal(result.claimed, 24); assert.equal(result.next, 26);
  assert.equal(c.G.taskState.idx, 25); assert.equal(c.G.player.gold, gold);
  assert.equal(c.taskPanelData().tasks[24].claimed, true);
  const again = createEngine({ seed: 492 }).boot(JSON.parse(e.saveJson()));
  assert.equal(again.ctx.G.taskState.idx, 25); assert.equal(again.ctx.G.player.gold, gold);
});

test('尚未領+10的舊玩家與新局仍需完成第24項，且獎勵只發一次', () => {
  for (const oldIdx of [null, 14]) {
    const e = createEngine({ seed: 493 }).boot(), c = e.ctx;
    if (oldIdx !== null) {
      const saved = plain(e.state()); saved.saveSchema = 9; saved.taskState = { idx: oldIdx }; c.G = c.migrateSave(saved);
    }
    assert.equal(!!c.G.taskState.enhance10AlreadyClaimed, false);
    c.G.taskState.idx = 24;
    assert.ok(e.cmd('task.claim').result.err);
    for (const slot of c.SLOT_LIST) {
      const it = c.makeEquipment(1, { slot: slot.startsWith('weapon') ? 'weapon' : slot.replace(/2$/, ''), weaponType: 'dagger', rarity: 3, level: 1 }); it.upgrade = 10; c.activeEquipment()[slot] = it;
    }
    const gold = c.G.player.gold;
    assert.equal(e.cmd('task.claim').result.claimed, 25); assert.equal(c.G.player.gold, gold + 500000);
    assert.equal(c.G.taskState.idx, 25);
    e.cmd('task.claim'); assert.equal(c.G.player.gold, gold + 500000);
  }
});

test('格式0～8先完整跑歷史遷移再移動任務，已領集合相同且讀檔冪等', () => {
  const s = schema();
  const format13 = { version: 13, migrations: s.SAVE_SCHEMA_MIGRATIONS.filter(m => m.to <= 13) };
  for (let from = 0; from <= 8; from++) for (let idx = 0; idx <= 40; idx++) {
    const old = { saveSchema: from, taskState: { idx } };
    const expected = plain(old);
    s.applySaveSchemaMigrations(expected, from, { version: 9, migrations: s.SAVE_SCHEMA_MIGRATIONS.filter(m => m.to <= 9) });
    const oldIndex = expected.taskState.idx;
    s.applySaveSchemaMigrations(old, from, format13);
    assert.equal(old.taskState.idx, (()=>{let v=oldIndex>14&&oldIndex<24?oldIndex-1:oldIndex;if(v>24)v++;if(v>26)v++;if(v>1)v++;return v;})());
    assert.equal(!!old.taskState.enhance10AlreadyClaimed, oldIndex > 14 && oldIndex < 24);
    const once = plain(old); s.applySaveSchemaMigrations(old, 13, format13); assert.deepEqual(old, once);
  }
});

test('中段已領身份隨真正Worker存檔往返保存，未到達新位置不會提早清除', () => {
  const e = createEngine({ seed: 494 }).boot(), saved = plain(e.state());
  saved.saveSchema = 9; saved.taskState = { idx: 17 };
  const migrated = createEngine({ seed: 494 }).boot(saved);
  assert.equal(migrated.ctx.G.taskState.idx, 17);
  assert.equal(migrated.panel('task').tasks[24].claimed, true);
  const again = createEngine({ seed: 494 }).boot(JSON.parse(migrated.saveJson()));
  assert.equal(again.ctx.G.saveSchema, 14); assert.equal(again.ctx.G.taskState.idx, 17);
  assert.equal(again.panel('task').tasks[24].claimed, true);
});
