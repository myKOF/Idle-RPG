'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createEngine } = require('../scripts/sim/engine');
const { useTaskFormat13 } = require('./helpers/task-v13.cjs');
const plain = value => JSON.parse(JSON.stringify(value));
const boot = save => createEngine({ seed: 1211 }).boot(save);

test('第二項使用10個屬性投點獎勵十萬金幣，前後任務保持', () => {
  const c = boot().ctx;
  assert.equal(c.TASKS.length, 62);
  assert.deepEqual(plain(c.TASKS[1]), { order: 2, name: '使用10個屬性投點', type: 'attributePoints',
    count: 10, rewardType: 'gold', rewardQty: 100000, rewardLabel: '金幣+100000',
    guideNote: '點擊屬性點數按鈕進行點數投放。\n新手建議投放力量及體質' });
  assert.equal(c.TASKS[0].name, '將全身的裝備穿滿');
  assert.equal(c.TASKS[2].name, '將全身的裝備替換成精良以上品質');
  assert.equal(c.G.saveSchema, 14);
});

test('進度只計目前有效分配，跨屬性加總，非法或未分配點數不計且純讀', () => {
  const c = boot().ctx, p = c.G.player, goal = c.TASKS[1];
  p.level = 100;
  for (const [allocations, want] of [[{}, 0], [{ hpFlat: 9 }, 9], [{ hpFlat: 6, agi: 4 }, 10],
    [{ hpFlat: 10, missing: 100, agi: -5, str: 1.5 }, 10], [{ hpFlat: 12 }, 12]]) {
    p.attributeAllocations = allocations;
    const before = plain(c.G);
    assert.equal(c.taskProgressFor(goal), want);
    assert.deepEqual(plain(c.G), before);
  }
  p.level = 1; p.attributeAllocations = { hpFlat: 100 };
  assert.equal(c.taskProgressFor(goal), c.attributePointBudget(p), '外部資料不能超出權威預算');
});

test('真Worker循序領取、9與10點邊界、退點回落、十萬獎勵及存讀防重領', () => {
  const e = boot(), c = e.ctx, p = c.G.player;
  p.level = 30;
  assert.ok(e.cmd('task.claim').result.err, '不能跳過第一項');
  for (const slot of c.SLOT_LIST) c.activeEquipment()[slot] = c.makeEquipment(1, {
    slot: slot.startsWith('weapon') ? 'weapon' : slot.replace(/2$/, ''), weaponType: 'dagger', rarity: 0, level: 1 });
  assert.equal(e.cmd('task.claim').result.claimed, 1);
  assert.equal(c.G.taskState.idx, 1);
  const gold = p.gold;
  assert.equal(e.panel('task').tasks[1].ready, false, '可用點數不算使用');
  e.cmd('player.adjustAttribute', { key: 'hpFlat', delta: 9 });
  assert.equal(c.taskQuickView().prog, 9);
  assert.ok(e.cmd('task.claim').result.err);
  e.cmd('player.adjustAttribute', { key: 'agi', delta: 1 });
  assert.equal(e.panel('task').tasks[1].ready, true);
  e.cmd('player.adjustAttribute', { key: 'agi', delta: -1 });
  assert.equal(c.taskQuickView().ready, false);
  assert.ok(e.cmd('task.claim').result.err);
  e.cmd('player.adjustAttribute', { key: 'hpFlat', delta: 0 });
  assert.equal(c.taskQuickView().prog, 0, '重置單項不累計舊投點');
  e.cmd('player.adjustAttribute', { key: 'hpFlat', delta: 10 });
  const waiting = boot(JSON.parse(e.saveJson()));
  assert.equal(waiting.ctx.taskQuickView().ready, true);
  assert.equal(waiting.ctx.G.taskState.idx, 1);
  assert.equal(e.cmd('task.claim').result.claimed, 2);
  assert.equal(p.gold, gold + 100000);
  assert.equal(c.G.taskState.idx, 2);
  assert.ok(e.cmd('task.claim').result.err);
  const loaded = boot(JSON.parse(e.saveJson()));
  assert.equal(loaded.ctx.G.player.gold, gold + 100000);
  assert.equal(loaded.ctx.G.taskState.idx, 2);
  assert.ok(loaded.cmd('task.claim').result.err);
  assert.equal(loaded.ctx.G.player.gold, gold + 100000);
});

test('格式12全部62個合法索引保持原任務身份、已領+10標記及其他資料，重讀冪等', () => {
  const c = boot().ctx;
  useTaskFormat13(c);
  const previous = Array.from(c.TASKS).filter(t => t.type !== 'attributePoints');
  for (const ahead of [false, true]) for (let idx = 0; idx <= previous.length; idx++) {
    const data = plain(c.migrateSave(c.newGameState())); data.saveSchema = 12; data.taskState = { idx };
    if (ahead) data.taskState.enhance10AlreadyClaimed = true;
    const before = plain(data), out = c.migrateSave(data), want = idx > 1 ? idx + 1 : idx;
    assert.equal(out.saveSchema, 13);
    assert.equal(out.taskState.idx, want, '舊索引' + idx);
    assert.equal(!!out.taskState.enhance10AlreadyClaimed, ahead);
    if (idx > 1 && idx < previous.length) assert.equal(c.TASKS[want].name, previous[idx].name);
    const after = plain(out); delete after.taskState; delete after.saveSchema;
    delete before.taskState; delete before.saveSchema; assert.deepEqual(after, before);
    const once = plain(out); assert.deepEqual(plain(c.migrateSave(out)), once);
  }
});

test('格式0～11先完成歷史鏈再插入投點任務，舊版拒讀格式13', () => {
  const c = boot().ctx;
  useTaskFormat13(c);
  const history = c.SAVE_SCHEMA_MIGRATIONS.filter(m => m.to <= 12);
  for (let from = 0; from <= 11; from++) for (let idx = 0; idx <= 61; idx++) {
    const old = { saveSchema: from, taskState: { idx } }, expected = plain(old);
    c.applySaveSchemaMigrations(expected, from, { version: 12, migrations: history });
    c.applySaveSchemaMigrations(old, from);
    assert.equal(old.taskState.idx, expected.taskState.idx > 1 ? expected.taskState.idx + 1 : expected.taskState.idx);
    assert.equal(!!old.taskState.enhance10AlreadyClaimed, !!expected.taskState.enhance10AlreadyClaimed);
    const once = plain(old); c.applySaveSchemaMigrations(old, 13); assert.deepEqual(old, once);
  }
  assert.equal(c.saveSchemaTooNew({ saveSchema: 13 }, 12), true);
});

test('投點任務導引前往角色頁並高亮投點按鈕', () => {
  let tab, selector;
  const button = { getClientRects: () => [{}], matches: () => false, closest: () => null,
    focus() {}, scrollIntoView() {}, classList: { add() {}, remove() {} } };
  const panel = { hidden: false, querySelectorAll: value => { selector = value; return [button]; } };
  const ctx = { UI: {}, $id: id => id === 'ui-shell' ? { classList: { contains: () => false } } : panel,
    document: { querySelector: () => button }, getComputedStyle: () => ({ visibility: 'visible' }),
    closeQuestModal() {}, switchTab: value => { tab = value; }, window: { addEventListener() {}, removeEventListener() {} },
    MutationObserver: class { observe() {} disconnect() {} } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../js/quest-guide.js'), 'utf8'), ctx);
  ctx.QuestGuide.follow(boot().ctx.TASKS[1]);
  assert.equal(tab, 'char'); assert.equal(selector, '#attribute-points');
});
