'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createEngine } = require('../scripts/sim/engine');

function boot(enabledTypes) {
  const engine = createEngine({ seed: 412 }).boot();
  const c = engine.ctx;
  for (const [type, gem] of Object.entries(c.GEM_TYPES)) gem.enabled = enabledTypes.includes(type);
  c.G.player.gems = {};
  c.G.stage.current = 250;
  c.Math.random = () => 0.99;
  return engine;
}

function completeRerollTask(c) {
  const index = c.TASKS.findIndex(task => task.type === 'rerollCount' && task.rewardType === 'gem');
  assert.ok(index >= 0, 'Task 表應有洗煉獎勵寶石');
  const task = c.TASKS[index];
  c.G.taskState.idx = index;
  c.G.factory.stats.rerolled = task.count;
  return { index, task };
}

test('封魔塔寶石依結算開始時的角色等級選種類，完整與部分獎勵照給原定階級及數量', () => {
  for (const [level, reincarnations, scale, expected] of [
    [100, 0, 1, 'ruby'], [101, 0, 1, 'coreFire'], [1, 1, 0.5, 'coreFire'], [100, 0, 0.5, null]
  ]) {
    const c = boot(expected ? ['ruby', 'coreFire'] : ['coreFire']).ctx;
    Object.assign(c.G.player, { level, reincarnations });
    const drop = c.towerBossDropFor(1);
    c.towerBossDropFor = () => ({ ...drop, equipmentRates: [], gemRates: [400, 0, 200] });
    const loot = [];
    c.recordLootGem = (...event) => loot.push(event);
    // 這場經驗剛好升級，依本場結算前的等級抽寶石。
    const earnsLevel = level === 100 && scale === 1;
    if (earnsLevel) c.G.player.xp = c.xpForLevel(level) - 1;
    const rewards = c.grantTowerBossRewards(1, false, earnsLevel ? 1 : 0, [], scale);
    if (earnsLevel) assert.equal(c.G.player.level, 101);
    assert.deepEqual(Object.keys(c.G.player.gems), expected ? [expected] : []);
    assert.equal(loot.length, expected ? 6 * scale : 0);
    if (expected) {
      assert.equal(c.gemCount(expected, 1), 4 * scale);
      assert.equal(c.gemCount(expected, 3), 2 * scale);
      assert.ok(loot.every(([type, tier, n, source]) => type === expected && [1, 3].includes(tier) && n === 1 && source === 'tower'));
      assert.match(rewards.join(''), new RegExp(c.GEM_TYPES[expected].name));
    } else {
      assert.doesNotMatch(rewards.join(''), /💎/);
    }
  }
});

test('Worker 批次開箱依開箱結算開始時的角色等級選種類，保留階級、輪數及雙開戒倍率', () => {
  for (const [level, reincarnations, expected] of [[200, 0, 'ruby'], [201, 0, 'wardFire'], [1, 1, 'wardFire'], [200, 0, null]]) {
    const e = boot(expected ? ['ruby', 'wardFire'] : ['wardFire']);
    const c = e.ctx;
    Object.assign(c.G.player, { level, reincarnations });
    if (level === 200) c.G.player.xp = c.xpForLevel(level) - 1;
    const chest = c.CHESTS[0];
    chest.levels[0] = { ...chest.levels[0], rolls: 2, drops: [
      { k: 'xp', q: [1, 1], w: 100 },
      { k: 'gem', p: [4, 4], q: [3, 3], w: 100 },
      { k: 'gold', q: [5, 5], w: 100 }
    ] };
    c.chestState(chest.id).n = 2;
    c.relicChestDoubleChance = () => 100;

    const result = e.cmd('chest.open', { chestId: chest.id, count: 2 }).result;
    assert.equal(result.opened, 2);
    assert.equal(result.doubled, 2);
    assert.equal(c.chestState(chest.id).n, 0);
    if (level === 200) assert.equal(c.G.player.level, 201);
    assert.equal(result.rewards.filter(reward => reward.k === 'gold').reduce((sum, reward) => sum + reward.n, 0), 40);
    const gems = JSON.parse(JSON.stringify(result.rewards.filter(reward => reward.k === 'gem')));
    assert.deepEqual(gems, expected ? Array.from({ length: 24 }, (_, i) => ({ k: 'gem', type: expected, lv: 4, n: 1, opening: Math.floor(i / 12) })) : []);
    assert.deepEqual(Object.keys(c.G.player.gems), expected ? [expected] : []);
    if (expected) assert.equal(c.gemCount(expected, 4), 24);
  }
});

test('Task 任意寶石以角色等級抽選，201 級邊界與轉生後皆能抽到火抗寶石', () => {
  for (const [level, reincarnations, expected] of [[200, 0, 'ruby'], [201, 0, 'wardFire'], [1, 1, 'wardFire']]) {
    const e = boot(['ruby', 'wardFire']);
    const c = e.ctx;
    const { task } = completeRerollTask(c);
    Object.assign(c.G.player, { level, reincarnations });

    assert.equal(e.cmd('task.claim').result.claimed, task.order);
    assert.deepEqual(Object.keys(c.G.player.gems), [expected]);
    assert.equal(c.gemCount(expected, Number(task.rewardParam)), task.rewardQty);
  }
});

test('Task 空池與未解鎖的固定種保留領取資格，達門檻後發足原定階級與數量', () => {
  for (const fixed of [false, true]) {
    const e = boot(fixed ? ['ruby', 'wardFire'] : ['wardFire']);
    const c = e.ctx;
    const { index, task } = completeRerollTask(c);
    const tier = Number(task.rewardParam);
    if (fixed) c.TASKS[index] = { ...task, rewardParam: `${tier}|wardFire` };
    c.G.player.level = 200;

    assert.equal(c.taskQuickView().ready, false);
    assert.equal(e.panel('task').tasks[index].ready, false);
    assert.match(e.cmd('task.claim').result.err, /獎勵尚未解鎖/);
    assert.equal(c.G.taskState.idx, index);
    assert.deepEqual(Object.keys(c.G.player.gems), []);

    c.G.player.level = 201;
    assert.equal(c.taskQuickView().ready, true);
    assert.equal(e.panel('task').tasks[index].ready, true);
    assert.equal(e.cmd('task.claim').result.claimed, task.order);
    assert.equal(c.G.taskState.idx, index + 1);
    assert.deepEqual(Object.keys(c.G.player.gems), ['wardFire']);
    assert.equal(c.gemCount('wardFire', tier), task.rewardQty);
  }
});

test('任務欄與總覽在目標達成後提示獎勵未解鎖，達等級才顯示領取', () => {
  const e = boot(['wardFire']);
  const c = e.ctx;
  completeRerollTask(c);
  const hints = {};
  const bar = { style: {}, classList: { toggle() {} }, setAttribute(key, value) { hints[key] = value; } };
  const list = { contains: () => false };
  c.$id = id => id === 'quest-bar' ? bar : list;
  c.document = { activeElement: null };
  c.uiRenderingSuspended = () => false;
  c.peekUiPanelData = () => e.panel('task');
  c.pendingUiButtonAttributes = () => '';
  c.viewState = () => {
    const { idx, prog, ready } = c.taskQuickView();
    return { taskIdx: idx, taskProg: prog, taskReady: ready };
  };
  const ui = fs.readFileSync(require.resolve('../js/ui.js'), 'utf8');
  for (const name of ['renderQuestBar', 'renderQuestModal']) {
    const source = ui.match(new RegExp('function ' + name + '\\(\\) \\{[\\s\\S]*?\\n\\}'));
    vm.runInContext(source[0], c);
  }

  c.G.player.level = 200;
  c.renderQuestBar();
  c.renderQuestModal();
  assert.match(hints['data-tt-desc'], /獎勵尚未解鎖/);
  assert.match(list.innerHTML, /獎勵尚未解鎖/);
  assert.doesNotMatch(list.innerHTML, /data-quest-claim/);

  c.G.player.level = 201;
  c.renderQuestBar();
  c.renderQuestModal();
  assert.match(hints['data-tt-desc'], /點擊領取獎勵/);
  assert.match(list.innerHTML, /data-quest-claim/);
});

test('手動拆解與一鍵拆解依玩家等級新增寶石，原裝備的已鑲寶石照常返還', () => {
  const e = boot(['wardFire']);
  const c = e.ctx;
  const loot = [];
  c.recordLootGem = (...event) => loot.push(event);
  c.relicValue = key => key === 'salvageGemChance' ? 100 : 0;
  const item = () => c.makeEquipment(250, { slot: 'helmet', level: 250, rarity: 0 });
  const socketed = item();
  socketed.sockets = [{ type: 'wardFire', level: 2 }];
  c.G.inventory.push(socketed);

  c.G.player.level = 200;
  assert.ok(e.cmd('item.salvage', { itemId: socketed.id }).result.scrap > 0);
  assert.equal(c.gemCount('wardFire', 2), 1);
  assert.equal(c.gemCount('wardFire', 1), 0);
  assert.deepEqual(loot, []);

  c.G.player.level = 201;
  c.G.inventory.push(item(), item());
  assert.equal(e.cmd('item.salvageBulk', {}).result.count, 2);
  assert.equal(c.gemCount('wardFire', 1), 2);
  assert.deepEqual(loot, [['wardFire', 1, 1, 'factory'], ['wardFire', 1, 1, 'factory']]);
});

test('熔爐即時與離線補算走相同採集門檻，幸運之心照常增加合資格掉落', () => {
  const e = boot(['coreFire']);
  const c = e.ctx;
  const furnace = c.G.newForge.furnaces[0];
  furnace.parts.push({ key: 'gemCollector' }, { key: 'luckHeart' });
  c.chance = probability => probability > 0;
  const item = () => c.makeEquipment(250, { slot: 'helmet', level: 250, rarity: 0 });
  const loot = [];
  c.recordLootGem = (...event) => loot.push(event);

  c.G.player.level = 100;
  furnace.belt.push(item());
  c.newForgeConsumeOne(furnace);
  assert.equal(c.G.newForge.stats.salvaged, 1);
  assert.equal(c.gemCount('coreFire', 1), 0);
  assert.deepEqual(loot, []);

  c.G.player.level = 101;
  furnace.belt.push(item());
  assert.equal(c.newForgeOfflineCatchup(60).salvaged, 1);
  assert.equal(c.gemCount('coreFire', 1), 3);
  assert.deepEqual(loot, [['coreFire', 1, 3, 'factory']]);
});
