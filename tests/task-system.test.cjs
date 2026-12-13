/* 主線任務系統（2026-08-05）回歸測試
   涵蓋：
   1. newGameState 內含 taskState 與新統計欄位（rerolled / gemComposed）
   2. equipSlots 進度：品質/等級門檻與「雙手武器視同佔用主副手」
   3. socketCount / ancientCount / forgeParts 的即時狀態檢查
   4. 累計型進度讀 G.factory.stats（upgradeCount ← stats.upgraded）
   5. taskClaim：未達成拒絕、達成發獎並前進、全部完成
   6. equip 獎勵：makeEquipment 指定品質/等級/太古條數
   7. migrateSave：舊存檔補 taskState 與統計欄位、idx 夾限
   8. composeGems / consumeRerollResources 遞增對應統計 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const contextFiles = [
  'js/util.js', 'js/strings_data.js', 'js/strings.js',
  'js/data.js',
  'js/status.js', 'js/formula.js',
  'js/item.js',
  'js/skills.js',
  'js/skills2.js',
  'js/player.js',
  'js/factory.js',
  'js/newforge.js',
  'js/save.js',
  'js/tasks.js'
];

function loadContext() {
  const context = { console, Math, UI: { dirty: {} }, blog: () => {}, flog: () => {} };
  context.window = context;
  vm.createContext(context);
  contextFiles.forEach((file) => {
    vm.runInContext(read(file), context, { filename: file });
  });
  context.G = context.newGameState();
  return context;
}

function makeItem(c, opts) {
  return c.makeEquipment(1, opts);
}

/* ---- 1. 新開局的預設欄位 ---- */
test('newGameState：taskState 預設 idx 0，stats 含 rerolled / gemComposed', () => {
  const c = loadContext();
  assert.equal(c.G.taskState.idx, 0);
  assert.equal(Object.keys(c.G.taskState).length, 1);
  assert.equal(c.G.factory.stats.rerolled, 0);
  assert.equal(c.G.factory.stats.gemComposed, 0);
  const view = c.taskQuickView();
  assert.equal(view.idx, 0);
  assert.equal(view.ready, false);
});

/* ---- 2. equipSlots 進度與雙手武器 ---- */
test('equipSlots：品質門檻計數，雙手武器視同佔用 weapon 與 weapon2', () => {
  const c = loadContext();
  const eq = c.G.equipment;
  // 穿上 11 件非武器部位（rarity 2）＋一把雙手武器（rarity 3）
  c.SLOT_LIST.forEach((slot) => {
    if (slot === 'weapon' || slot === 'weapon2') return;
    eq[slot] = makeItem(c, { slot: slot.replace(/2$/, ''), rarity: 2, level: 1 });
    eq[slot].slot = slot.replace(/2$/, '');
  });
  eq.weapon = makeItem(c, { slot: 'weapon', rarity: 3, level: 1, weaponType: 'greatsword2h' });
  assert.equal(c.isTwoHandItem(eq.weapon), true);
  assert.equal(eq.weapon2, null);

  // 任意品質：13 格全滿（雙手武器補上 weapon2 那格）
  assert.equal(c.taskProgressFor({ type: 'equipSlots', param: '0|0', count: 13 }), 13);
  // 稀有以上：全部達標
  assert.equal(c.taskProgressFor({ type: 'equipSlots', param: '2|0', count: 13 }), 13);
  // 獨特以上：只有雙手武器（佔 2 格）
  assert.equal(c.taskProgressFor({ type: 'equipSlots', param: '3|0', count: 13 }), 2);
  // 等級門檻：全部 1 級裝，等級 50 門檻應為 0
  assert.equal(c.taskProgressFor({ type: 'equipSlots', param: '0|50', count: 13 }), 0);
});

/* ---- 3. 即時狀態檢查 ---- */
test('socketCount / ancientCount / forgeParts 依現況計算', () => {
  const c = loadContext();
  const eq = c.G.equipment;
  const helmet = makeItem(c, { slot: 'helmet', rarity: 4, level: 1 });
  c.ensureSockets(helmet);
  helmet.sockets = [{ type: 'ruby', level: 1 }, { type: 'ruby', level: 2 }, null];
  helmet.affixes = [
    { key: 'atkPct', roll: 500, ancient: true },
    { key: 'hpPct', roll: 500, ancient: false }
  ];
  delete helmet.ancientCount;
  eq.helmet = helmet;

  assert.equal(c.taskProgressFor({ type: 'socketCount' }), 2);
  assert.equal(c.taskProgressFor({ type: 'ancientCount' }), 1);

  // 熔爐零件：預設熔爐無零件 → 0；裝 2 個 → 2
  assert.equal(c.taskProgressFor({ type: 'forgeParts' }), 0);
  c.G.newForge.furnaces[0].parts.push({ key: 'grinder' }, { key: 'grinder' });
  assert.equal(c.taskProgressFor({ type: 'forgeParts' }), 2);
});

/* ---- 4 + 5. 累計型進度與領獎流程 ---- */
test('taskClaim：未達成拒絕；達成發獎、idx 前進、日誌', () => {
  const c = loadContext();
  const index = c.TASKS.findIndex(t => t.type === 'upgradeCount' && t.count === 10);
  assert.equal(index, 5);
  c.G.taskState.idx = index;
  c.G.factory.stats.upgraded = 9;
  assert.equal(c.taskQuickView().ready, false);
  let r = c.taskClaim();
  assert.ok(r.err, '未達成應回 err');

  c.G.factory.stats.upgraded = 10;
  assert.equal(c.taskQuickView().ready, true);
  const scrapBefore = c.G.player.scrap;
  r = c.taskClaim();
  assert.equal(r.claimed, 6);
  assert.equal(c.G.player.scrap, scrapBefore + 1000);
  assert.equal(c.G.taskState.idx, index + 1);
  assert.equal(c.UI.dirty.task, true);
});

/* 最後一個任務內容由 Task.xlsx 決定；新版尾項為永恆神殿通關及寶石獎勵。 */
test('taskClaim：最後一個任務領完後 quick view 回 idx -1', () => {
  const c = loadContext();
  const last = c.TASKS[c.TASKS.length - 1];
  assert.equal(last.type, 'stageClear', '本測試假設最後一個任務是 stageClear');
  assert.equal(last.rewardType, 'gem', '新版最後一個任務獎勵是寶石');
  c.G.taskState.idx = c.TASKS.length - 1;
  c.G.stage.zone = last.param;
  c.G.zoneProgress[last.param].cleared = last.count;
  const gemsBefore = JSON.parse(JSON.stringify(c.G.player.gems));
  const r = c.taskClaim();
  assert.equal(r.claimed, last.order);
  assert.equal(r.next, null);
  const level = Number(last.rewardParam);
  const added = Object.keys(c.GEM_TYPES).reduce((n, type) =>
    n + (c.G.player.gems[type][level] || 0) - (gemsBefore[type][level] || 0), 0);
  assert.equal(added, last.rewardQty);
  assert.equal(c.taskQuickView().idx, -1);
  // 已領完後再領應拒絕
  assert.ok(c.taskClaim().err);
});

test('taskPanelData：已領/進行中/未來任務的狀態欄位', () => {
  const c = loadContext();
  const index = c.TASKS.findIndex(t => t.type === 'upgradeCount' && t.count === 10);
  assert.ok(index > 0);
  c.G.taskState.idx = index;
  c.G.factory.stats.upgraded = 10;
  const data = c.taskPanelData();
  assert.equal(data.tasks.length, c.TASKS.length);
  assert.equal(data.tasks[0].claimed, true);
  assert.equal(data.tasks[0].prog, c.TASKS[0].count); // 已領一律顯示滿進度
  assert.equal(data.tasks[index].current, true);
  assert.equal(data.tasks[index].ready, true);
  assert.equal(data.tasks[index + 1].claimed, false);
  assert.equal(data.tasks[index + 1].current, false);
  /* 未來任務也回報即時進度：找第一個「強化裝備 20 次」（統計已累計 10 次 → 10/20）。
     位置由 TASKS 反推而不寫死序號——企劃增刪任務（例如 2026-09-29 移除兩個舊技能任務）就會位移。 */
  const upgrade20 = c.TASKS.findIndex((t) => t.type === 'upgradeCount' && t.count === 20);
  assert.ok(upgrade20 > 2, '前提：強化裝備 20 次是還沒輪到的未來任務');
  assert.equal(data.tasks[upgrade20].current, false);
  assert.equal(data.tasks[upgrade20].prog, 10);
});

/* ---- 6. equip 獎勵的太古指定 ---- */
test('makeEquipment：opts.ancientCount 指定太古條數（超過詞條數自然截斷）', () => {
  const c = loadContext();
  for (let i = 0; i < 20; i++) {
    const it = c.makeEquipment(1, { rarity: 4, level: 50, ancientCount: 2 });
    assert.equal(it.rarity, 4);
    assert.equal(it.level, 50);
    assert.equal(c.getItemAncientCount(it), 2);
  }
  // 指定 0 條 → 一定沒有太古
  for (let i = 0; i < 20; i++) {
    const it = c.makeEquipment(1, { rarity: 3, level: 1, ancientCount: 0 });
    assert.equal(c.getItemAncientCount(it), 0);
  }
});

test('任務裝備：5件100級史詩部位全不同，保留太古與直接入包，不可重領', () => {
  const c = loadContext();
  const itemsBefore = Array.from(c.ITEM_TYPES);
  const def = { order: 1, name: 'test', type: 'upgradeCount', count: 1,
    rewardType: 'equip', rewardParam: '4|100|2', rewardQty: 5, rewardLabel: 'test' };
  c.TASKS = [def];
  c.G.factory.stats.upgraded = 1;
  c.G.inventory = [];
  // 整數抽樣固定選下界仍不得重複；詞條浮點抽樣保持正常，不污染其他測試。
  c.ri = (min, max) => min;
  assert.equal(c.taskClaim().claimed, 1);
  const reward = c.G.inventory;
  assert.equal(reward.length, 5);
  assert.equal(new Set(reward.map(it => it.slot)).size, 5);
  for (const it of reward) {
    assert.ok(itemsBefore.includes(it.slot));
    assert.equal(it.rarity, 4);
    assert.equal(it.level, 100);
    assert.equal(c.getItemAncientCount(it), 2);
  }
  assert.equal(c.UI.dirty.inv, true);
  assert.equal(c.UI.dirty.header, true);
  assert.equal(c.UI.dirty.task, true);
  assert.ok(c.taskClaim().err);
  assert.equal(reward.length, 5);
  assert.deepEqual(Array.from(c.ITEM_TYPES), itemsBefore);
});

test('任務裝備：全部11種部位用盡才重抽，超額仍發足且各次任務重新抽樣', () => {
  const c = loadContext();
  const slots = Array.from(c.ITEM_TYPES);
  c.ri = (min, max) => max;
  for (const qty of [0, 1, 5, slots.length, slots.length * 2 + 3]) {
    c.G.inventory = [];
    c.taskGrantReward({ rewardType: 'equip', rewardParam: '4|100|0', rewardQty: qty });
    assert.equal(c.G.inventory.length, qty);
    for (let offset = 0; offset < qty; offset += slots.length) {
      const batch = c.G.inventory.slice(offset, offset + slots.length);
      assert.equal(new Set(batch.map(it => it.slot)).size, batch.length);
      if (batch.length === slots.length) {
        assert.deepEqual(Array.from(batch, it => it.slot).sort(), [...slots].sort());
      }
    }
    for (const it of c.G.inventory) assert.equal(c.getItemAncientCount(it), 0);
    if (qty) assert.equal(c.G.inventory[0].slot, slots[slots.length - 1], '每次發放都重新建池');
  }
  assert.deepEqual(Array.from(c.ITEM_TYPES), slots);
});

test('任務裝備：零等級沿用當前關卡，省略太古時沿用自然生成', () => {
  const c = loadContext();
  c.G.stage.current = 175;
  c.G.inventory = [];
  const originalMakeEquipment = c.makeEquipment;
  const options = [];
  c.makeEquipment = (stage, opts) => {
    options.push({ ...opts });
    return originalMakeEquipment(stage, opts);
  };
  c.taskGrantReward({ rewardType: 'equip', rewardParam: '4|0', rewardQty: 5 });
  assert.equal(c.G.inventory.length, 5);
  assert.equal(new Set(c.G.inventory.map(it => it.slot)).size, 5);
  for (const it of c.G.inventory) {
    assert.equal(it.level, 150);
    assert.equal(it.rarity, 4);
  }
  for (const opts of options) {
    assert.equal(Object.hasOwn(opts, 'ancientCount'), false);
    assert.equal(Object.hasOwn(opts, 'level'), false);
  }
});

test('任務裝備：領取兩件史詩1級時排除已穿戴的史詩1級頭盔', () => {
  const c = loadContext();
  const helmet = makeItem(c, { slot: 'helmet', rarity: 4, level: 1 });
  c.G.equipment.helmet = helmet;
  c.G.inventory = [];
  c.TASKS = [{ order: 1, name: 'test', type: 'upgradeCount', count: 1,
    rewardType: 'equip', rewardParam: '4|1|0', rewardQty: 2, rewardLabel: 'test' }];
  c.G.factory.stats.upgraded = 1;
  c.ri = (min) => min;

  assert.equal(c.taskClaim().claimed, 1);
  assert.equal(c.G.inventory.length, 2);
  assert.deepEqual(Array.from(c.G.inventory, it => it.slot), ['weapon', 'shoulder']);
  assert.equal(c.G.equipment.helmet, helmet);
  assert.equal(c.taskQuickView().idx, -1);
  assert.ok(c.taskClaim().err);
  assert.equal(c.G.inventory.length, 2);
});

test('任務裝備：背包同品質且等級不低於獎勵才排除，不同品質仍可抽', () => {
  const c = loadContext();
  const owned = [
    makeItem(c, { slot: 'helmet', rarity: 4, level: 50 }),
    makeItem(c, { slot: 'chest', rarity: 4, level: 100 }),
    makeItem(c, { slot: 'shoulder', rarity: 3, level: 100 }),
    makeItem(c, { slot: 'legs', rarity: 5, level: 100 }),
    makeItem(c, { slot: 'boots', rarity: 4, level: 1 })
  ];
  c.G.inventory = owned.slice();
  c.ri = (min) => min;
  const expected = Array.from(c.ITEM_TYPES).filter(slot => !['helmet', 'chest'].includes(slot));

  c.taskGrantReward({ rewardType: 'equip', rewardParam: '4|50|0', rewardQty: expected.length });
  const reward = c.G.inventory.slice(owned.length);
  assert.deepEqual(Array.from(reward, it => it.slot), expected);
  assert.equal(new Set(reward.map(it => it.slot)).size, expected.length);
  owned.forEach((it, i) => assert.equal(c.G.inventory[i], it));
  for (const it of reward) {
    assert.equal(it.rarity, 4);
    assert.equal(it.level, 50);
    assert.equal(c.getItemAncientCount(it), 0);
  }
});

test('任務裝備：較高套級可再給頭盔，非整段等級以實際生成套級判斷', () => {
  const c = loadContext();
  c.G.equipment.helmet = makeItem(c, { slot: 'helmet', rarity: 4, level: 50 });
  c.ri = (min) => min;

  for (const [param, expectedLevel, excludesHelmet] of [
    ['4|1|0', 1, true], ['4|99|0', 50, true], ['4|100|0', 100, false]
  ]) {
    c.G.inventory = [];
    c.taskGrantReward({ rewardType: 'equip', rewardParam: param, rewardQty: c.ITEM_TYPES.length });
    assert.equal(c.G.inventory.length, c.ITEM_TYPES.length);
    assert.equal(c.G.inventory.some(it => it.slot === 'helmet'), !excludesHelmet, param);
    for (const it of c.G.inventory) assert.equal(it.level, expectedLevel);
  }
});

test('任務裝備：關卡決定的套級同樣排除，關卡提升後重新開放該部位', () => {
  const c = loadContext();
  c.G.equipment.helmet = makeItem(c, { slot: 'helmet', rarity: 4, level: 150 });
  c.ri = (min) => min;

  for (const [stage, level, excludesHelmet] of [[175, 150, true], [200, 200, false]]) {
    c.G.stage.current = stage;
    c.G.inventory = [];
    c.taskGrantReward({ rewardType: 'equip', rewardParam: '4|0', rewardQty: c.ITEM_TYPES.length });
    assert.equal(c.G.inventory.length, c.ITEM_TYPES.length);
    assert.equal(c.G.inventory.some(it => it.slot === 'helmet'), !excludesHelmet);
    for (const it of c.G.inventory) assert.equal(it.level, level);
  }
});

test('任務裝備：副手與第二戒指歸同部位，只檢查啟用套裝而非檢視套裝', () => {
  const c = loadContext();
  c.G.equipActive = 1;
  c.G.equipment = c.G.equipmentSets[1];
  c.G.equipView = 2;
  c.G.equipment.weapon2 = makeItem(c, { slot: 'weapon', weaponType: 'sword1h', rarity: 4, level: 50 });
  c.G.equipment.ring2 = makeItem(c, { slot: 'ring', rarity: 4, level: 50 });
  c.G.equipmentSets[0].helmet = makeItem(c, { slot: 'helmet', rarity: 4, level: 50 });
  c.G.equipmentSets[2].chest = makeItem(c, { slot: 'chest', rarity: 4, level: 50 });
  c.G.inventory = [];
  c.ri = (min) => min;
  const expected = Array.from(c.ITEM_TYPES).filter(slot => !['weapon', 'ring'].includes(slot));

  c.taskGrantReward({ rewardType: 'equip', rewardParam: '4|50|0', rewardQty: expected.length });
  assert.deepEqual(Array.from(c.G.inventory, it => it.slot), expected);
  assert.equal(c.G.equipActive, 1);
  assert.equal(c.G.equipView, 2);
});

test('任務裝備：剩餘候選池用盡後只補符合的部位，仍發足表定件數', () => {
  const c = loadContext();
  const slots = Array.from(c.ITEM_TYPES);
  for (const remaining of [['boots', 'amulet'], ['ring']]) {
    c.G.inventory = slots.filter(slot => !remaining.includes(slot))
      .map(slot => makeItem(c, { slot, rarity: 4, level: 50 }));
    const before = c.G.inventory.length;
    c.ri = (min) => min;
    const qty = slots.length * 2 + 3;

    c.taskGrantReward({ rewardType: 'equip', rewardParam: '4|50|2', rewardQty: qty });
    const reward = c.G.inventory.slice(before);
    assert.equal(reward.length, qty);
    for (let i = 0; i < reward.length; i++) {
      assert.equal(reward[i].slot, remaining[i % remaining.length]);
      assert.equal(reward[i].rarity, 4);
      assert.equal(reward[i].level, 50);
      assert.equal(c.getItemAncientCount(reward[i]), 2);
    }
  }
  assert.deepEqual(Array.from(c.ITEM_TYPES), slots);
});

test('任務裝備：全部部位都已具備時回完整池，仍不放回抽樣且發足件數', () => {
  const c = loadContext();
  const slots = Array.from(c.ITEM_TYPES);
  c.G.inventory = slots.map(slot => makeItem(c, { slot, rarity: 4, level: 100 }));
  const before = c.G.inventory.length;
  c.ri = (min, max) => max;
  const qty = slots.length * 2 + 3;

  c.taskGrantReward({ rewardType: 'equip', rewardParam: '4|50|0', rewardQty: qty });
  const reward = c.G.inventory.slice(before);
  assert.equal(reward.length, qty);
  for (let offset = 0; offset < qty; offset += slots.length) {
    const batch = reward.slice(offset, offset + slots.length);
    assert.deepEqual(Array.from(batch, it => it.slot), slots.slice().reverse().slice(0, batch.length));
    assert.equal(new Set(batch.map(it => it.slot)).size, batch.length);
  }
});

test('任務裝備：連續領獎會重新檢查背包，新獎勵不再抽上一批已給部位', () => {
  const c = loadContext();
  c.G.inventory = [];
  c.ri = (min) => min;
  const def = { rewardType: 'equip', rewardParam: '4|50|0', rewardQty: 2 };

  c.taskGrantReward(def);
  assert.deepEqual(Array.from(c.G.inventory, it => it.slot), ['weapon', 'helmet']);
  c.taskGrantReward(def);
  assert.deepEqual(Array.from(c.G.inventory, it => it.slot), ['weapon', 'helmet', 'shoulder', 'chest']);
  c.taskGrantReward({ ...def, rewardParam: '4|100|0' });
  assert.deepEqual(Array.from(c.G.inventory.slice(4), it => it.slot), ['weapon', 'helmet']);
});

/* ---- 7. 舊存檔遷移 ---- */
test('migrateSave：舊存檔補 taskState / 統計欄位；idx 夾限', () => {
  const c = loadContext();
  const oldSave = { version: 1, player: { level: 10 }, equipment: {}, inventory: [] };
  const migrated = c.migrateSave(oldSave);
  assert.equal(migrated.taskState.idx, 0);
  assert.equal(migrated.factory.stats.rerolled, 0);
  assert.equal(migrated.factory.stats.gemComposed, 0);

  const c2 = loadContext();
  const weird = { version: 1, player: { level: 10 }, equipment: {}, inventory: [], taskState: { idx: 999 } };
  const migrated2 = c2.migrateSave(weird);
  assert.equal(migrated2.taskState.idx, c2.TASKS.length); // 超出上限＝全部領完
  const c3 = loadContext();
  const bad = { version: 1, player: { level: 10 }, equipment: {}, inventory: [], taskState: { idx: 'x' } };
  assert.equal(c3.migrateSave(bad).taskState.idx, 0);
});

/* ---- 8. 掛勾遞增 ---- */
test('composeGems 與 consumeRerollResources 遞增對應統計', () => {
  const c = loadContext();
  const type = Object.keys(c.GEM_TYPES)[0];
  c.addGem(type, 1, 3);
  c.G.player.gold = 10000000;
  const err = c.composeGems(type, 1);
  assert.equal(err, null);
  assert.equal(c.G.factory.stats.gemComposed, 1);
  assert.equal(c.taskProgressFor({ type: 'composeCount' }), 1);

  c.consumeRerollResources({ gold: 0, essence: 0 });
  c.consumeRerollResources({ gold: 0, essence: 0 });
  assert.equal(c.G.factory.stats.rerolled, 2);
  assert.equal(c.taskProgressFor({ type: 'rerollCount' }), 2);
});

/* ---- stageClear / skillLevel 進度 ---- */
test('stageClear 讀 zoneClearedStage；每個任務目標類型都有進度計算（skillLevel 已移除）', () => {
  const c = loadContext();
  c.G.stage.zone = 'desert';
  c.G.stage.best = 21; // 已通關 20
  assert.equal(c.taskProgressFor({ type: 'stageClear', param: 'desert', count: 20 }), 20);
  // 非當前地圖走 zoneProgress
  c.G.stage.zone = 'Icefield';
  c.G.zoneProgress.desert.best = 31;
  assert.equal(c.taskProgressFor({ type: 'stageClear', param: 'desert', count: 30 }), 30);

  /* 2026-09-29 舊技能系統移除：skillLevel 目標類型連同兩個舊技能任務（再生術／魔法屏障）一併刪除。
     taskProgressFor 對不認得的類型回 0，所以「任務表引用了沒有對應 case 的類型」會變成永遠達不成、
     卡死整條任務鏈——這裡守住任務表用到的每個類型都有 case。 */
  const src = read('js/tasks.js');
  const types = Array.from(new Set(c.TASKS.map((t) => t.type)));
  assert.ok(!types.includes('skillLevel'), '任務表不得再有 skillLevel 目標');
  assert.doesNotMatch(src, /case 'skillLevel'/);
  types.forEach((type) => {
    assert.match(src, new RegExp("case '" + type + "'"), '任務類型 ' + type + ' 在 taskProgressFor 沒有對應 case');
  });
});

/* ---- stageClear：地圖最後一關（best 被上限夾住，只有 cleared 分得出來）---- */
test('stageClear：荒漠第 200 關（＝上限）打贏才算達成，只到 199 關不算', () => {
  const c = loadContext();
  const goal = { type: 'stageClear', param: 'desert', count: 200 };
  c.G.stage.zone = 'desert';
  // 打贏第 199 關：best 前進到 200（＝上限），cleared 199
  c.G.stage.best = 200;
  c.G.zoneProgress.desert.cleared = 199;
  assert.equal(c.taskProgressFor(goal), 199, 'best 已到上限，但只通關 199 關');
  // 打贏第 200 關：best 仍被夾在 200，cleared 才前進
  c.G.zoneProgress.desert.cleared = 200;
  assert.equal(c.taskProgressFor(goal), 200);
});

test('zoneClearedStage：舊存檔沒有 cleared 時以 best-1 回推，進度不倒退', () => {
  const c = loadContext();
  c.G.stage.zone = 'Icefield';
  delete c.G.zoneProgress.desert.cleared;
  c.G.zoneProgress.desert.best = 151;
  assert.equal(c.zoneClearedStage('desert'), 150);
  // markZoneCleared 只增不減
  c.markZoneCleared('desert', 120);
  assert.equal(c.zoneClearedStage('desert'), 150);
  c.markZoneCleared('desert', 180);
  assert.equal(c.zoneClearedStage('desert'), 180);
});

/* ---- towerFloor / forgePartLevel ---- */
test('towerFloor 讀 G.tower.highest；forgePartLevel 讀零件等級最高值', () => {
  const c = loadContext();
  const towerGoal = { type: 'towerFloor', count: 5 };
  assert.equal(c.taskProgressFor(towerGoal), 0); // 開局未挑戰高塔
  c.G.tower.highest = 5;
  assert.equal(c.taskProgressFor(towerGoal), 5);

  const partGoal = { type: 'forgePartLevel', count: 3 };
  assert.equal(c.taskProgressFor(partGoal), 1); // 開局零件皆 1 級
  c.G.factory.partLevels.goldSluice = 3;
  assert.equal(c.taskProgressFor(partGoal), 3);
  // 零件等級是全域的：沒裝在熔爐上也算（與 forgeParts 不同）
  assert.equal(c.taskProgressFor({ type: 'forgeParts' }), 0);
});

test('migrateSave：舊存檔補 zoneProgress.cleared（由 best-1 回推）', () => {
  const c = loadContext();
  const old = {
    version: 1, player: { level: 10 }, equipment: {}, inventory: [],
    stage: { current: 100, best: 120, zone: 'desert' },
    zoneProgress: { desert: { current: 100, best: 120 } }
  };
  const m = c.migrateSave(old);
  assert.equal(m.zoneProgress.desert.cleared, 100);
  assert.equal(m.zoneProgress.Icefield.cleared, 0); // 未開的地圖補 0
  // 已有 cleared 的存檔不被 best-1 蓋掉（打贏最後一關的情形）
  const c2 = loadContext();
  const saved = {
    version: 1, player: { level: 10 }, equipment: {}, inventory: [],
    stage: { current: 200, best: 200, zone: 'desert' },
    zoneProgress: { desert: { current: 200, best: 200, cleared: 200 } }
  };
  assert.equal(c2.migrateSave(saved).zoneProgress.desert.cleared, 100);
});

test('migrateSave：地圖改名後將舊 plains/desert 進度搬到荒漠/冰原，且重複讀檔不再搬移', () => {
  const c = loadContext();
  const old = {
    version: 1,
    player: { level: 10 },
    equipment: {},
    inventory: [],
    stage: { current: 460, best: 460, zone: 'undead_mountains' },
    zoneProgress: {
      plains: { current: 200, best: 200, cleared: 200 },
      desert: { current: 300, best: 300, cleared: 300 },
      swamp: { current: 400, best: 400, cleared: 400 },
      undead_mountains: { current: 460, best: 460, cleared: 459 }
    }
  };

  const migrated = c.migrateSave(old);
  assert.equal(migrated.zoneProgress.plains, undefined);
  assert.equal(migrated.zoneProgress.desert.best, 100);
  assert.equal(migrated.zoneProgress.desert.cleared, 100);
  assert.equal(migrated.zoneProgress.Icefield.best, 150);
  assert.equal(migrated.zoneProgress.Icefield.cleared, 150);
  assert.equal(migrated.zoneProgress.swamp.best, 300);
  assert.equal(migrated.zoneProgress.undead_mountains.best, 400);
  assert.equal(migrated.stage.zone, 'undead_mountains');

  const again = c.migrateSave(migrated);
  assert.deepEqual(again.zoneProgress.desert, migrated.zoneProgress.desert);
  assert.deepEqual(again.zoneProgress.Icefield, migrated.zoneProgress.Icefield);
});
