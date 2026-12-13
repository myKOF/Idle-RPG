const test = require('node:test');
const { readExpanded } = require('./helpers/str-expand.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { csvParse } = require('../tools/config_tables.cjs');

const root = path.resolve(__dirname, '..');
// 預期倍率讀來源表，避免以待測的currentZoneDef反算自身結果。
const zoneRows = csvParse(fs.readFileSync(path.join(root, 'config/CSV/Zones.csv'), 'utf8'));
const zoneRewardColumn = zoneRows[0].indexOf('經驗金幣獎勵倍率');
assert.ok(zoneRewardColumn >= 0, 'Zones來源表缺少獎勵倍率欄');
const zoneRewardMultipliers = Object.fromEntries(zoneRows.slice(1)
  .filter(row => row[1]).map(row => [row[1], Number(row[zoneRewardColumn])]));

// vm 沙箱物件與本 realm 原型不同，深度比較前先 JSON 正規化
const plain = (v) => JSON.parse(JSON.stringify(v));

/* ---- vm 沙箱：載入遊戲邏輯（依需求增減檔案；hostname 可模擬外服） ---- */
function loadContext(files, hostname) {
  const context = {
    console,
    Math: Object.create(Math),
    UI: { dirty: {}, sel: null },
    document: { addEventListener() {}, getElementById() { return null; } },
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {}, key() { return null; }, length: 0 },
    location: { hostname: hostname || '127.0.0.1', reload() {} },
    setTimeout() {}, clearTimeout() {},
    Date, JSON,
  };
  context.window = context;
  context.flog = () => {};
  context.blog = () => {};
  vm.createContext(context);
  files.forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  });
  return context;
}

const LOGIC_FILES = ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/item.js', 'js/player.js', 'js/factory.js', 'js/newforge.js'];

function freshG(context) {
  context.G = context.newGameState();
  context.G.factory.autoEquip = false; // 測試預設關閉自動換裝，聚焦路由邏輯
  return context.G;
}

/* ============ 1. 常數（合併版） ============ */

test('合併版常數：零件格 3~8、熔爐上限 12/轉生連動、統一大圖；專屬材料表已刪除', () => {
  const c = loadContext(['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js']);
  assert.equal(c.NEW_FORGE_MAX, 12);
  assert.equal(c.NEW_FORGE_BASE_FURNACES, 2);
  assert.equal(c.NEW_FORGE_FURNACE_PER_REINC, 1);
  assert.equal(c.NEW_FORGE_PART_SLOTS_INITIAL, 3);
  assert.equal(c.NEW_FORGE_PART_SLOTS_MAX, 8, '零件格上限應提升為 8');
  assert.equal(c.NEW_FORGE_FURNACE_QUEUE_CAP, 9999, '每爐專屬佇列上限（+N 顯示封頂同值）');
  assert.equal(c.NEW_FORGE_SLOT_COST_A, 10000);
  assert.equal(c.NEW_FORGE_SLOT_COST_B, 10000);
  assert.equal(c.NEW_FORGE_SLOT_COST_C, 2);
  assert.equal(c.NEW_FORGE_SLOT_COST_D, 3);
  assert.equal(c.NEW_FORGE_IMAGE, 'images/furnace_LV1.png');
  assert.ok(fs.existsSync(path.join(root, 'images/furnace_LV1.png')), '缺少 furnace_LV1.png');
  // 專屬材料/產出/配方表已全數移除（拆解改用舊分解槽規則）
  assert.equal(c.NEW_FORGE_MATERIALS, undefined);
  assert.equal(c.NEW_FORGE_SALVAGE_YIELD, undefined);
  assert.equal(c.NEW_FORGE_CRAFT_RECIPES, undefined);
  assert.equal(c.NEW_FORGE_SMELT_RECIPES, undefined);
});

/* ============ 2. 公式 ============ */

test('newForgeMaxFurnaces：0轉=2、每轉+1、上限12', () => {
  const c = loadContext(['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js']);
  assert.equal(c.newForgeMaxFurnaces(0), 2);
  assert.equal(c.newForgeMaxFurnaces(1), 3);
  assert.equal(c.newForgeMaxFurnaces(5), 7);
  assert.equal(c.newForgeMaxFurnaces(10), 12);
  assert.equal(c.newForgeMaxFurnaces(99), 12);
});

test('newForgePartSlotCost：(a＋b×零件解鎖數量^c)×熔爐數量^d', () => {
  const c = loadContext(['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js']);
  // 2座熔爐、解鎖第4格時零件解鎖數量=4： (10000 + 10000×4^2)×2^3 = 1360000
  assert.equal(c.newForgePartSlotCost(0, 3, 2), 1360000);
  // 2座、解鎖第5格時零件解鎖數量=5： (10000 + 10000×5^2)×2^3 = 2080000
  assert.equal(c.newForgePartSlotCost(0, 4, 2), 2080000);
  // 轉生不再影響費用；3座、解鎖第4格： (10000 + 10000×4^2)×3^3 = 4590000
  assert.equal(c.newForgePartSlotCost(99, 3, 3), 4590000);
  // 解鎖第8格：1座 → (10000 + 10000×8^2)×1^3 = 650000
  assert.equal(c.newForgePartSlotCost(0, 7, 1), 650000);
});

/* ============ 3. 裝備導入（全服一律進熔爐佇列） ============ */

test('pushConveyor：一律進總佇列；「總量」（總佇列＋各爐專屬）滿載丟棄', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  assert.equal(c.pushConveyor(c.makeEquipment(10, { rarity: 0, level: 10 })), true);
  assert.equal(G.newForge.queue.length, 1);
  assert.equal(G.factory.conveyor.length, 0);
  // 滿載 → 丟棄（回 false），舊輸送帶不再收件
  G.newForge.queue.length = c.NEW_FORGE_QUEUE_CAP;
  assert.equal(c.pushConveyor(c.makeEquipment(10, { rarity: 0, level: 10 })), false);
  assert.equal(G.factory.conveyor.length, 0);
  assert.equal(G.newForge.queue.length, c.NEW_FORGE_QUEUE_CAP);
  // 上限以總量計：總佇列＋各爐專屬佇列合計達上限即拒收
  G.newForge.queue.length = c.NEW_FORGE_QUEUE_CAP - 5000;
  G.newForge.furnaces[0].queue.length = 5000;
  assert.equal(c.newForgeTotalQueued(), c.NEW_FORGE_QUEUE_CAP);
  assert.equal(c.pushConveyor(c.makeEquipment(10, { rarity: 0, level: 10 })), false);
});

test('外服 hostname：導入與 tick 行為與本地一致（本地服限定已解除）', () => {
  const c = loadContext(LOGIC_FILES, 'mygame.github.io');
  const G = freshG(c);
  assert.equal(typeof c.newForgeHostAvailable, 'undefined', '本地服閘門應移除');
  assert.equal(c.pushConveyor(c.makeEquipment(10, { rarity: 0, level: 10 })), true);
  assert.equal(G.newForge.queue.length, 1);
  assert.equal(G.factory.conveyor.length, 0);
  c.newForgeTick(2.1); // 路由應執行
  assert.equal(G.newForge.queue.length, 0, '外服 tick 應正常處理佇列');
});

/* ---- 離線補算：上線時依離線秒數推算應分解件數並給予產出 ---- */
test('離線補算：產能＝離線秒數÷2 秒，超過產能的留在佇列、產出入帳', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  const fu = G.newForge.furnaces[0];
  fu.timer = c.NEW_FORGE_INTERVAL;
  for (let i = 0; i < 100; i++) c.pushConveyor(c.makeEquipment(10, { rarity: 0, level: 10 }));
  const scrap0 = G.player.scrap, gold0 = G.player.gold;
  const sum = c.newForgeOfflineCatchup(60); // 60 秒 ÷ 2 秒 ＝ 30 件
  assert.equal(sum.salvaged, 30, '60 秒、1 座熔爐、速度 1 倍應分解 30 件');
  assert.equal(G.newForge.stats.salvaged, 30);
  assert.equal(G.player.scrap - scrap0, sum.scrap);
  assert.equal(G.player.gold - gold0, sum.gold);
  assert.ok(sum.scrap > 0, '分解應有碎片產出');
  const left = G.newForge.queue.length + fu.queue.length + fu.belt.length;
  assert.equal(left, 70, '未處理完的裝備仍在佇列／傳送帶');
});

test('離線補算：佇列比產能少時全數分解；未勾選品質保留入包不計分解', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  const fu = G.newForge.furnaces[0];
  for (let i = 0; i < 5; i++) c.pushConveyor(c.makeEquipment(10, { rarity: 0, level: 10 }));
  for (let i = 0; i < 3; i++) c.pushConveyor(c.makeEquipment(10, { rarity: 3, level: 10 })); // 預設未勾
  const sum = c.newForgeOfflineCatchup(3600);
  assert.equal(sum.salvaged, 5);
  assert.equal(G.newForge.stats.kept, 3);
  assert.equal(G.newForge.queue.length + fu.queue.length + fu.belt.length, 0);
});

test('離線補算：停用的熔爐不作業、離線秒數為 0 不動作', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  G.newForge.furnaces[0].enabled = false;
  c.pushConveyor(c.makeEquipment(10, { rarity: 0, level: 10 }));
  assert.equal(c.newForgeOfflineCatchup(3600).salvaged, 0);
  G.newForge.furnaces[0].enabled = true;
  assert.equal(c.newForgeOfflineCatchup(0).salvaged, 0);
});

test('離線結算接線：save.js 呼叫熔爐補算、離線摘要顯示熔爐彙總', () => {
  const save = readExpanded(path.join(root, 'js/save.js'));
  assert.match(save, /newForgeOfflineCatchup\(elapsed\)/);
  assert.ok(save.indexOf('newForgeOfflineCatchup(elapsed)') < save.indexOf('function processOfflineKill'),
    '補算必須在離線掉落入佇列之前，只處理離線前既有的裝備');
  const ui = readExpanded(path.join(root, 'js/ui.js'));
  assert.match(ui, /sum\.forge/);
});

/* ============ 4. 熔爐結構與品質路由 ============ */

test('預設熔爐：單傳送帶結構、品質勾選預設普通~傳說、零件格 3', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  assert.equal(G.newForge.furnaces.length, 1);
  assert.equal(G.newForge.intake, undefined, '導入開關已移除');
  assert.equal(G.player.forgeMats, undefined, '專屬材料計數已移除');
  const fu = G.newForge.furnaces[0];
  assert.equal(fu.enabled, true);
  assert.ok(Array.isArray(fu.queue), '每爐應有專屬佇列');
  assert.ok(Array.isArray(fu.belt));
  assert.equal(fu.qualities.length, c.RARITIES.length);
  assert.deepEqual(plain(fu.qualities.slice(0, 6)), [true, false, false, false, false, false]);
  assert.equal(fu.qualities[6], false);
  assert.equal(fu.qualities[7], false);
  assert.equal(fu.qualities[8], false);
  assert.equal(fu.partSlots, 3);
  assert.ok(Array.isArray(fu.parts));
});

test('新增熔爐會複製上一座熔爐的品質勾選，且不共用同一個陣列', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  G.player.reincarnations = 2;
  const first = G.newForge.furnaces[0];
  first.qualities[1] = true;
  first.qualities[4] = true;
  first.qualities[0] = false;

  assert.equal(c.addNewForgeFurnace(), null);
  const second = G.newForge.furnaces[1];
  assert.deepEqual(plain(second.qualities), plain(first.qualities));
  assert.notEqual(second.qualities, first.qualities);

  second.qualities[2] = true;
  assert.equal(c.addNewForgeFurnace(), null);
  const third = G.newForge.furnaces[2];
  assert.deepEqual(plain(third.qualities), plain(second.qualities));
});

test('品質派發：勾選品質進該爐專屬佇列（總佇列遞減）、未勾/上鎖/神鑄創世保留入包；專屬佇列滿載留總佇列', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  const fu = G.newForge.furnaces[0];
  fu.qualities[1] = true;
  const a = c.makeEquipment(10, { rarity: 0, level: 10 });      // 勾選 → 專屬佇列
  const b = c.makeEquipment(10, { rarity: 6, level: 10 });      // 神話未勾 → 保留
  const lk = c.makeEquipment(10, { rarity: 0, level: 10 });     // 上鎖 → 保留
  lk.locked = true;
  const gf = c.makeEquipment(10, { rarity: 9, level: 10 });     // 神鑄創世 → 保留
  G.newForge.queue.push(a, b, lk, gf);
  c.newForgeRouteQueue();
  assert.equal(fu.queue.length, 1, '派發進該爐專屬佇列');
  assert.equal(fu.queue[0].id, a.id);
  assert.equal(G.inventory.length, 3);
  assert.equal(G.newForge.stats.kept, 3);
  assert.equal(G.newForge.queue.length, 0, '派發後總佇列遞減');
  // 傳送帶自專屬佇列補位
  c.newForgeRefillBelt(fu);
  assert.equal(fu.belt.length, 1);
  assert.equal(fu.belt[0].id, a.id);
  assert.equal(fu.queue.length, 0);
  // 專屬佇列滿載 → 留總佇列等待（FIFO）
  fu.queue.length = c.NEW_FORGE_FURNACE_QUEUE_CAP;
  const w = c.makeEquipment(10, { rarity: 1, level: 10 });
  G.newForge.queue.push(w);
  c.newForgeRouteQueue();
  assert.equal(G.newForge.queue.length, 1, '專屬佇列滿載時應留在總佇列');
  assert.equal(G.newForge.queue[0].id, w.id);
});

test('多熔爐派發：裝備進勾選該品質的熔爐專屬佇列；停用熔爐跳過', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  G.player.reincarnations = 3; // 允許 5 座
  const fu1 = G.newForge.furnaces[0];
  assert.equal(c.addNewForgeFurnace(), null);
  const fu2 = G.newForge.furnaces[1];
  // fu1 只收精良、fu2 只收普通
  fu1.qualities = fu1.qualities.map(() => false); fu1.qualities[1] = true;
  fu2.qualities = fu2.qualities.map(() => false); fu2.qualities[0] = true;
  const common = c.makeEquipment(10, { rarity: 0, level: 10 });
  const fine = c.makeEquipment(10, { rarity: 1, level: 10 });
  G.newForge.queue.push(common, fine);
  c.newForgeRouteQueue();
  assert.equal(fu2.queue.length, 1);
  assert.equal(fu2.queue[0].id, common.id);
  assert.equal(fu1.queue.length, 1);
  assert.equal(fu1.queue[0].id, fine.id);
  // 停用 fu2 → 普通品質無人收 → 保留入包
  fu2.enabled = false;
  const common2 = c.makeEquipment(10, { rarity: 0, level: 10 });
  G.newForge.queue.push(common2);
  c.newForgeRouteQueue();
  assert.equal(fu2.queue.length, 1, '停用熔爐不收件');
  assert.ok(G.inventory.some((x) => x && x.id === common2.id), '無熔爐可收時保留入包');
});

test('派發平均分流：同設定多爐依（帶＋專屬佇列）負載較少者優先，各爐數量獨立且加總守恆', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  G.player.reincarnations = 2; // 允許 4 座
  c.addNewForgeFurnace();
  c.addNewForgeFurnace(); // 3 座同預設設定（普通~傳說）
  const fu1 = G.newForge.furnaces[0];
  const fu2 = G.newForge.furnaces[1];
  const fu3 = G.newForge.furnaces[2];
  // 重現回報情境：1 號爐帶滿、後面兩座全空、佇列大排長龍
  while (fu1.belt.length < c.NEW_FORGE_BELT_CAP) fu1.belt.push(c.makeEquipment(5, { rarity: 0, level: 5 }));
  for (let i = 0; i < 20; i++) G.newForge.queue.push(c.makeEquipment(5, { rarity: 0, level: 5 }));
  c.newForgeRouteQueue();
  assert.equal(G.newForge.queue.length, 0, '派發後總佇列遞減');
  assert.equal(fu1.queue.length, 0, '滿載爐（負載 30）不搶件');
  assert.equal(fu2.queue.length, 10, '空爐平均分流');
  assert.equal(fu3.queue.length, 10);
  // 續派 70 件：先補平 fu2/fu3 至負載 30，之後三爐輪流——負載均衡且加總守恆
  for (let i = 0; i < 70; i++) G.newForge.queue.push(c.makeEquipment(5, { rarity: 0, level: 5 }));
  c.newForgeRouteQueue();
  const load = (f) => f.queue.length + f.belt.length;
  assert.equal(fu1.queue.length + fu2.queue.length + fu3.queue.length, 90, '各爐專屬佇列加總＝總派發量');
  assert.equal(load(fu1), 40);
  assert.equal(load(fu2), 40);
  assert.equal(load(fu3), 40);
});

/* ============ 5. 入爐拆解（沿用舊分解槽規則＋該爐零件加成） ============ */

test('入爐拆解：doSalvage 依裝備分解與淘金濾網規則產出並取回鑲嵌寶石', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  c.rnd = () => 1;                 // 固定化：碎片/金幣可精確斷言
  c.chance = (p) => p >= 100;      // 機率事件只在 ≥100% 成立
  const fu = G.newForge.furnaces[0];
  const it = c.makeEquipment(10, { rarity: 3, level: 10 });
  it.sockets = [{ type: 'ruby', level: 2 }, null];
  fu.belt.push(it);
  const scrapBefore = G.player.scrap;
  G.factory.partLevels.goldSluice = 1;
  assert.equal(c.newForgeInstallPart(fu.id, 'goldSluice'), null);
  const goldBefore = G.player.gold;
  c.newForgeConsumeOne(fu);
  assert.equal(fu.belt.length, 0);
  const salv = c.RARITIES[3].salv;
  // 裝備等級改造後生成等級為套級（10 → 1 級裝）；拆解公式以實際 it.level 驗算
  const expScrap = Math.max(1, Math.round((2 + it.level * 0.6) * salv * 1));
  assert.equal(G.player.scrap - scrapBefore, expScrap, '碎片依 salvageResult 公式');
  const expectedBaseGold = Math.round((3 + it.level) * salv * 10);
  const expectedExtraGold = Math.round(c.monsterStatsFor(G.stage.current, false, false).gold *
    zoneRewardMultipliers[G.stage.zone] * c.PART_TYPES.goldSluice.base / 100);   // 淘金濾網 T1 讀表（使用者調整：3% → 6%）
  assert.equal(G.player.gold - goldBefore, expectedBaseGold + expectedExtraGold, '裝備分解金幣與淘金濾網額外金幣應分開計算');
  assert.equal(G.player.gems.ruby[2], 1, '鑲嵌寶石應取回');
  assert.equal(G.newForge.stats.salvaged, 1);
  assert.equal(G.factory.stats.salvaged, 1, '沿用 doSalvage → 工廠統計同步累計');
});

test('熔爐零件加成：碎片熔煉爐 +100% 使該爐拆解碎片翻倍（其他爐不受影響）', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  c.rnd = () => 1;
  c.chance = (p) => p >= 100;
  const fu = G.newForge.furnaces[0];
  // 基準：無零件拆解
  const it1 = c.makeEquipment(10, { rarity: 2, level: 10 });
  const base = c.doSalvage(it1, true);
  // 該爐裝 1 顆 +100% 碎片熔煉爐（perTier 20 × T5 = 100）
  G.factory.parts.push({ id: 'sf', key: 'scrapForge', tier: 5, val: 100, name: '碎片熔煉爐 T5' });
  assert.equal(c.newForgeInstallPart(fu.id, 'scrapForge'), null);
  const it2 = c.makeEquipment(10, { rarity: 2, level: 10 });
  const boosted = c.newForgeSalvage(it2, fu);
  assert.equal(boosted.scrap, base.scrap * 2, '爐上零件應套用於該爐拆解');
  // 手動 doSalvage（無 bonus 參數）不吃熔爐零件加成
  const it3 = c.makeEquipment(10, { rarity: 2, level: 10 });
  assert.equal(c.doSalvage(it3, true).scrap, base.scrap);
});

test('新增零件效果：知識核心、寶石採集器、幸運之心與熔爐核心', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  c.rnd = () => 1;
  c.chance = () => true;
  const logs = [];
  c.flog = (message) => logs.push(String(message));
  G.stage.current = 10;
  const it = c.makeEquipment(10, { rarity: 2, level: 10 });
  const beforeScrap = G.player.scrap;
  const beforeGold = G.player.gold;
  const beforeXp = G.player.xp;
  const result = c.doSalvage(it, false, (key) => ({
    goldSluice: 3,
    gemCollector: 3,
    knowledgeCore: 3,
    luckHeart: 100
  }[key] || 0));
  assert.ok(result.scrap > 0);
  assert.ok(G.player.scrap > beforeScrap);
  assert.ok(G.player.gold > beforeGold);
  assert.ok(G.player.xp > beforeXp, '知識核心應直接給予當前關卡敵人經驗百分比');
  assert.equal(c.totalGemsOfLevel(1), 3, '幸運之心應連同寶石採集器產物一起乘三');
  assert.match(logs.join('\n'), /金幣x/);
  assert.match(logs.join('\n'), /經驗\+/);

  G.factory.partLevels.scrapForge = 1;
  G.factory.partLevels.furnaceCore = 1;
  const fu = { parts: [{ key: 'scrapForge' }, { key: 'furnaceCore' }, { key: 'furnaceCore' }] };
  /* 零件 T1 數值讀表（使用者調整：熔爐核心 5% → 7.5%） */
  const forgeT1 = c.PART_TYPES.scrapForge.base, coreT1 = c.PART_TYPES.furnaceCore.base;
  assert.ok(Math.abs(c.newForgePartBonus(fu, 'scrapForge') - forgeT1 * (1 + 2 * coreT1 / 100)) < 1e-9, '兩顆 T1 熔爐核心放大碎片熔煉爐效果');
  assert.equal(c.newForgePartBonus(fu, 'furnaceCore'), 2 * coreT1, '熔爐核心本身不應自我放大，且多顆直接疊加');
});

test('淘金濾網依當前地圖怪物金幣給額外產出，裝備分解金幣不套地圖倍率', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  c.rnd = () => 1;
  c.chance = () => false;
  G.stage.current = 50;
  const bonus = (key) => key === 'goldSluice' ? 3 : 0;
  const items = [{ rarity: 0, level: 1, affixes: [] }, { rarity: 5, level: 500, affixes: [] }];
  for (const [zone, rewardMult] of Object.entries(zoneRewardMultipliers)) {
    assert.ok(Number.isFinite(rewardMult) && rewardMult > 0, zone + '來源倍率應有效');
    assert.equal(c.ZONES[zone].rewardMult, rewardMult, zone + '執行資料與來源一致');
    G.stage.zone = zone;
    const expectedExtraGold = Math.round(c.monsterStatsFor(50, false, false).gold * rewardMult * 0.03);
    for (const item of items) {
      const label = zone + ' R' + item.rarity + ' Lv.' + item.level;
      const expectedBaseGold = Math.round((3 + item.level) * c.RARITIES[item.rarity].salv * 10);
      const beforeBase = G.player.gold;
      const base = c.doSalvage(item, true);
      assert.equal(base.gold, expectedBaseGold, label + '未裝零件只給裝備分解金幣');
      assert.equal(G.player.gold - beforeBase, expectedBaseGold, label + '基礎金幣入帳');
      const beforeBoosted = G.player.gold;
      const boosted = c.doSalvage(item, true, bonus);
      assert.equal(boosted.gold, expectedBaseGold + expectedExtraGold, label + '兩種金幣分開相加');
      assert.equal(boosted.gold - base.gold, expectedExtraGold, label + '額外金幣只依關卡及地圖');
      assert.equal(G.player.gold - beforeBoosted, boosted.gold, label + '回傳與實際入帳一致');
    }
  }
});

/* ============ 6. 熔爐數量＝轉生連動 ============ */

test('熔爐上限：0轉2座、轉生後遞增、cap 12；移除熔爐帶內容退回', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  assert.equal(c.addNewForgeFurnace(), null); // 第 2 座
  assert.match(String(c.addNewForgeFurnace()), /轉生|上限/, '0轉第3座應被拒');
  G.player.reincarnations = 1;
  assert.equal(c.addNewForgeFurnace(), null); // 1轉 → 3 座
  assert.match(String(c.addNewForgeFurnace()), /轉生|上限/);
  G.player.reincarnations = 99;
  for (let i = G.newForge.furnaces.length; i < 12; i++) assert.equal(c.addNewForgeFurnace(), null);
  assert.match(String(c.addNewForgeFurnace()), /上限/);
  // 移除：帶上裝備退回背包、專屬佇列回總佇列重新派發
  const fu = G.newForge.furnaces[11];
  const it = c.makeEquipment(10, { rarity: 0, level: 10 });
  const qit = c.makeEquipment(10, { rarity: 1, level: 10 });
  fu.belt.push(it);
  fu.queue.push(qit);
  c.removeNewForgeFurnace(fu.id);
  assert.equal(G.newForge.furnaces.length, 11);
  assert.ok(G.inventory.some((x) => x && x.id === it.id), '帶上裝備退回背包');
  assert.ok(G.newForge.queue.some((x) => x && x.id === qit.id), '專屬佇列回總佇列');
});

/* ============ 7. 零件格解鎖（上限 8） ============ */

test('零件格：初始3、金幣逐格解鎖至8；金幣不足/已滿拒絕', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  const fu = G.newForge.furnaces[0];
  const cost = c.newForgePartSlotCost(0, 3, 1); // (10000＋10000×4^2)×1^3
  assert.equal(cost, 170000);
  G.player.gold = cost - 1;
  assert.match(String(c.unlockNewForgePartSlot(fu.id)), /金幣不足/);
  assert.equal(fu.partSlots, 3);
  G.player.gold = cost + 5;
  assert.equal(c.unlockNewForgePartSlot(fu.id), null);
  assert.equal(fu.partSlots, 4);
  assert.equal(G.player.gold, 5);
  G.player.gold = 1e30;
  while (fu.partSlots < 8) assert.equal(c.unlockNewForgePartSlot(fu.id), null);
  assert.equal(fu.partSlots, 8);
  assert.match(String(c.unlockNewForgePartSlot(fu.id)), /上限/);
});

test('帶尾 +N＝各爐專屬佇列真實件數（獨立非共用）；品質取消/停用時退回總佇列重新派發', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  G.player.reincarnations = 1;
  c.addNewForgeFurnace();
  const fu1 = G.newForge.furnaces[0];
  const fu2 = G.newForge.furnaces[1];
  // 兩座同設定：10 件平均分流 → 各自 5 件（不再各顯示 10）
  for (let i = 0; i < 10; i++) G.newForge.queue.push(c.makeEquipment(5, { rarity: 0, level: 5 }));
  c.newForgeRouteQueue();
  assert.equal(fu1.queue.length, 5);
  assert.equal(fu2.queue.length, 5);
  assert.equal(G.newForge.queue.length, 0, '總佇列派發後遞減——各爐加總＝總量，不重複計數');
  // 共用計數已移除（+N 由 UI 直讀 fu.queue.length）
  assert.equal(typeof c.newForgePendingCounts, 'undefined');
  // 取消 fu2 的普通勾選 → 健檢把不符項退回總佇列
  fu2.qualities[0] = false;
  c.newForgeReturnUnroutable(fu2);
  assert.equal(fu2.queue.length, 0);
  assert.equal(G.newForge.queue.length, 5, '不符品質退回總佇列重新派發');
  // 停用 fu1 → 專屬佇列全退回
  fu1.enabled = false;
  c.newForgeReturnUnroutable(fu1);
  assert.equal(fu1.queue.length, 0);
  assert.equal(G.newForge.queue.length, 10);
});

/* ============ 8. 零件安裝（共用零件池、升級同步） ============ */

function mkPart(c, id, key, tier) {
  const pt = c.PART_TYPES[key];
  // 零件數值改由 game_parameters 的 base + perLevel × (T−1) 推導；此物件只覆蓋舊存檔遷移。
  return { id, key, tier, val: c.partValueForLevel(key, tier), name: pt.name + ' T' + tier };
}

test('零件自由裝配：依類型安裝目前等級、同型可重複裝滿、不佔用零件庫、多爐共用', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  G.player.reincarnations = 1;
  c.addNewForgeFurnace();
  const fu1 = G.newForge.furnaces[0];
  const fu2 = G.newForge.furnaces[1];
  // 新模型不再消耗零件庫存；所有零件初始 T1，直接使用全域可用等級。
  G.factory.partLevels.speedGear = 5;
  G.factory.partLevels.gemCollector = 3;
  // 依類型安裝：取目前可用最高階（T5）
  assert.equal(c.newForgeInstallPart(fu1.id, 'speedGear'), null);
  assert.equal(fu1.parts[0].key, 'speedGear');
  assert.equal(fu1.parts[0].key, 'speedGear', '熔爐只保存零件種類');
  assert.equal(Object.keys(fu1.parts[0]).length, 1);
  // 同型重複裝滿（不限數量）
  assert.equal(c.newForgeInstallPart(fu1.id, 'speedGear'), null);
  assert.equal(c.newForgeInstallPart(fu1.id, 'speedGear'), null);
  assert.match(String(c.newForgeInstallPart(fu1.id, 'speedGear')), /已滿/, '僅零件格數為上限');
  // 不佔用零件庫：另一爐照樣可裝、零件池原封不動
  assert.equal(c.newForgeInstallPart(fu2.id, 'speedGear'), null);
  assert.equal(G.factory.parts.length, 0, '新熔爐不再維護可消耗的零件庫存');
  // 非分解槽零件拒絕；所有分解零件初始即有 T1 可裝配
  assert.match(String(c.newForgeInstallPart(fu2.id, 'luckCore')), /無法安裝/);
  assert.equal(c.newForgeInstallPart(fu2.id, 'gemCollector'), null);
  // 卸下（依格位索引）：僅移除該種類槽位
  assert.equal(c.newForgeUninstallPart(fu1.id, 1), true);
  assert.equal(fu1.parts.length, 2);
  assert.equal(G.factory.parts.length, 0);
});

test('加速齒輪只按表成長：T1為25%、T10為250%，提示與實際速度一致且可堆疊', () => {
  const c = loadContext(LOGIC_FILES);
  const G = freshG(c);
  const fu = G.newForge.furnaces[0];
  G.factory.parts = [{ id: 'sg-legacy', key: 'speedGear', tier: 1 }];
  G.factory.installed.salvage = ['sg-legacy'];
  for (const [level, bonus, speed] of [[1, 25, 1.25], [10, 250, 3.5]]) {
    G.factory.partLevels.speedGear = level;
    fu.parts = [{ key: 'speedGear' }];
    assert.equal(c.partValueForLevel('speedGear', level), bonus);
    assert.equal(c.partDesc({ key: 'speedGear', level }), '分解速度 +' + bonus + '%');
    assert.equal(c.partBonus('salvage', 'speedGear'), bonus, '舊分解槽也只使用表內效果');
    assert.equal(c.newForgePartRawBonus(fu, 'speedGear'), bonus);
    assert.equal(c.newForgeFurnaceSpeed(fu), speed);
    fu.parts.push({ key: 'speedGear' });
    assert.equal(c.newForgeFurnaceSpeed(fu), 1 + bonus * 2 / 100, '同型零件效果應堆疊');
  }
  G.factory.partLevels.furnaceCore = 1;
  fu.parts.push({ key: 'furnaceCore' });
  assert.equal(c.newForgeFurnaceSpeed(fu), 1 + 500 * (1 + c.partValueForLevel('furnaceCore', 1) / 100) / 100, '核心仍放大加速齒輪');
});

test('sanitize：舊 id 陣列轉成只含 key、無效項剔除、超量截斷', () => {
  const c = loadContext(LOGIC_FILES.concat(['js/save.js']));
  const state = c.newGameState();
  const p1 = mkPart(c, 'p1', 'speedGear', 3);
  state.factory.parts.push(p1);
  const fu1 = state.newForge.furnaces[0];
  // 舊版存檔形狀：parts 為零件 id 字串陣列（ghost 失效）＋壞物件
  fu1.parts = ['p1', 'ghost', { bogus: 1 }, { key: 'scrapForge', tier: 2, val: 40, name: '碎片熔煉爐 T2' }];
  c.migrateSave(state);
  assert.equal(fu1.parts.length, 2);
  assert.equal(fu1.parts[0].key, 'speedGear', '舊 id 應轉為只含 key 的資料');
  assert.equal(Object.keys(fu1.parts[0]).length, 1);
  assert.equal(fu1.parts[1].key, 'scrapForge', '合法零件保留且移除階級快照');
  assert.equal(Object.keys(fu1.parts[1]).length, 1);
  // 超量截斷（partSlots=3）
  fu1.parts = [1, 2, 3, 4, 5].map(() => ({ key: 'speedGear', tier: 1, val: 25, name: 'x' }));
  c.migrateSave(state);
  assert.equal(fu1.parts.length, 3);
});

test('舊存檔零件改名／刪除：熔爐只保留新 key 並清掉已下架零件', () => {
  const c = loadContext(LOGIC_FILES.concat(['js/save.js']));
  const state = c.newGameState();
  state.factory.partLevels.fortuneChip = 4;
  state.factory.partLevels.archivist = 2;
  state.factory.partLevels.bookScavenger = 7;
  state.newForge.furnaces[0].parts = [
    { key: 'fortuneChip', tier: 4 },
    { key: 'archivist', tier: 2 },
    { key: 'bookScavenger', tier: 7 }
  ];
  c.migrateSave(state);
  assert.deepEqual(JSON.parse(JSON.stringify(state.newForge.furnaces[0].parts)), [{ key: 'luckHeart' }, { key: 'knowledgeCore' }]);
  assert.equal(state.factory.partLevels.luckHeart, 4);
  assert.equal(state.factory.partLevels.knowledgeCore, 2);
  assert.equal(state.factory.partLevels.bookScavenger, undefined);
  assert.equal(state.factory.partLevels.fortuneChip, undefined);
  assert.equal(state.factory.partLevels.archivist, undefined);
});

/* ============ 9. 存檔遷移（合併版） ============ */

test('合併前存檔：intake/forgeMats 移除、舊輸送帶併入佇列、公告旗標設為未讀、舊分解槽安裝解除', () => {
  const c = loadContext(LOGIC_FILES.concat(['js/save.js']));
  const state = c.newGameState();
  // 模擬合併前形狀
  delete state.newForge.noticeShown;
  delete state.newForge.tabSeen;
  state.newForge.intake = true;
  state.player.forgeMats = { slag: 5, ironShard: 3 };
  const convA = c.makeEquipment(10, { rarity: 0, level: 10 });
  const convB = c.makeEquipment(10, { rarity: 1, level: 10 });
  state.factory.conveyor.push(convA, convB);
  state.factory.installed.salvage = ['x1', 'x2'];
  c.migrateSave(state);
  assert.equal(state.newForge.intake, undefined, '導入開關欄位應移除');
  assert.equal(state.player.forgeMats, undefined, '專屬材料計數應移除');
  assert.equal(state.factory.conveyor.length, 0, '舊輸送帶滯留裝備應併入佇列');
  const qIds = state.newForge.queue.map((x) => x && x.id);
  assert.ok(qIds.includes(convA.id) && qIds.includes(convB.id));
  assert.equal(state.newForge.noticeShown, false, '合併前存檔應觸發改版公告');
  assert.equal(state.newForge.tabSeen, false, '頁籤應閃爍至玩家切頁');
  assert.equal(state.factory.installed.salvage.length, 0, '舊分解槽零件安裝應解除');
});

test('無 newForge 的更舊存檔（外服舊熔爐玩家）：建立結構且公告未讀', () => {
  const c = loadContext(LOGIC_FILES.concat(['js/save.js']), 'mygame.github.io');
  const state = c.newGameState();
  delete state.newForge;
  const convA = c.makeEquipment(10, { rarity: 0, level: 10 });
  state.factory.conveyor.push(convA);
  c.migrateSave(state);
  assert.ok(state.newForge && Array.isArray(state.newForge.furnaces));
  assert.equal(state.newForge.noticeShown, false);
  assert.equal(state.newForge.tabSeen, false);
  assert.ok(state.newForge.queue.some((x) => x && x.id === convA.id), '輸送帶裝備併入佇列');
});

test('已合併存檔：公告旗標保留原值，不重複觸發', () => {
  const c = loadContext(LOGIC_FILES.concat(['js/save.js']));
  const seen = c.newGameState(); // 新局：noticeShown=true
  c.migrateSave(seen);
  assert.equal(seen.newForge.noticeShown, true);
  assert.equal(seen.newForge.tabSeen, true);
  const pending = c.newGameState(); // 已收到公告但尚未按確認/切頁就存檔
  pending.newForge.noticeShown = false;
  pending.newForge.tabSeen = false;
  c.migrateSave(pending);
  assert.equal(pending.newForge.noticeShown, false, '未讀狀態應維持');
  assert.equal(pending.newForge.tabSeen, false);
});

test('V2 存檔（lines 形狀）→ V3：品質承接拆解線、帶上裝備回佇列、超額熔爐裁減', () => {
  const c = loadContext(LOGIC_FILES.concat(['js/save.js']));
  const state = c.newGameState();
  const beltItem = c.makeEquipment(10, { rarity: 1, level: 10 });
  const craftItem = c.makeEquipment(10, { rarity: 1, level: 10 });
  state.player.reincarnations = 0; // 上限 2 座
  state.newForge.furnaces = [
    { id: 1, ftype: 'smith', lines: [{ id: 'l1', filter: 'salvage', enabled: true,
      salvage: { actions: ['keep', 'salvage', 'keep', 'keep', 'keep', 'keep', 'keep', 'keep', 'keep'], conds: [] },
      craft: { recipe: 0 }, smelt: { product: 'ironIngot' },
      belt: [{ kind: 'salv', item: beltItem }, { kind: 'craft', item: craftItem, recipe: 0 }, { kind: 'smelt', product: 'ironIngot' }], timer: 0 }] },
    { id: 2, ftype: 'rune', lines: [] },
    { id: 3, ftype: 'smith', lines: [] },
  ];
  state.newForge.nextId = 4;
  c.migrateSave(state);
  assert.ok(state.newForge.furnaces.length <= 2, '0轉超額熔爐應裁減');
  const fu = state.newForge.furnaces[0];
  assert.equal(fu.lines, undefined, 'V2 lines 應移除');
  assert.equal(fu.qualities[0], false);
  assert.equal(fu.qualities[1], true, '拆解線 salvage 設定應轉為勾選');
  assert.equal(fu.partSlots, 3);
  // 帶上裝備（salv+craft）回佇列；smelt 批次（材料系統已移除）直接捨棄不致錯
  const qIds = state.newForge.queue.map((x) => x.id);
  assert.ok(qIds.includes(beltItem.id));
  assert.ok(qIds.includes(craftItem.id));
});

test('V3 淨化：qualities 補長度且神鑄創世恆 false、partSlots 夾 3~8、壞帶項剔除、專屬佇列補建/超量回總佇列', () => {
  const c = loadContext(LOGIC_FILES.concat(['js/save.js']));
  const state = c.newGameState();
  const fu = state.newForge.furnaces[0];
  fu.qualities = [true, 'x', true];
  fu.qualities[8] = true;
  fu.partSlots = 99;
  fu.belt = [null, { bogus: 1 }, c.makeEquipment(5, { rarity: 0, level: 5 })];
  delete fu.queue; // 合併前存檔：熔爐無專屬佇列欄位
  c.migrateSave(state);
  assert.equal(fu.qualities.length, c.RARITIES.length);
  assert.equal(fu.qualities[8], false, '神鑄創世不可勾選');
  assert.equal(fu.partSlots, 8, 'partSlots 上限應為 8');
  assert.equal(fu.belt.length, 1, '壞帶項應剔除、裝備保留');
  assert.ok(Array.isArray(fu.queue), '專屬佇列應補建');
  // 專屬佇列超量 → 尾端回總佇列
  for (let i = 0; i < c.NEW_FORGE_FURNACE_QUEUE_CAP + 5; i++) fu.queue.push(c.makeEquipment(5, { rarity: 0, level: 5 }));
  const globalBefore = state.newForge.queue.length;
  c.migrateSave(state);
  assert.equal(fu.queue.length, c.NEW_FORGE_FURNACE_QUEUE_CAP);
  assert.equal(state.newForge.queue.length, globalBefore + 5, '超量退回總佇列');
});

/* ============ 10. 接線靜態檢查 ============ */

test('index.html/ui.js/main.js/factory.js/gm.js 接線（合併版）', () => {
  const html = readExpanded(path.join(root, 'index.html'));
  const forgeTab=html.match(/<button\b[^>]*data-tab="newforge"[^>]*>[\s\S]*?<\/button>/)?.[0];
  assert.ok(forgeTab,'應有新熔爐頁籤');
  assert.match(forgeTab.replace(/<[^>]+>/g,''),/熔爐/,'圖示包在span中仍有正確標籤');
  assert.doesNotMatch(forgeTab.slice(0,forgeTab.indexOf('>')),/\bhidden\b|display:\s*none/,'熔爐頁籤不應隱藏');
  assert.ok(!/data-tab="factory"/.test(html), '舊熔爐頁籤應移除');
  assert.ok(!/id="tab-factory"/.test(html), '舊熔爐分頁區段應移除');
  assert.match(html, /<section id="tab-newforge" class="tab">/);
  /* P5c（c67753b）起 newforge.js 只由 Worker 的 importScripts 載入，
     index.html 不再載入——主執行緒對它零呼叫。改為驗證兩件事：
     主執行緒不載、Worker 有載。 */
  assert.ok(!/<script src="js\/newforge\.js"><\/script>/.test(html),
    'newforge.js 屬模擬層，主執行緒不應載入');
  const worker = readExpanded(path.join(root, 'js/worker/sim.worker.js'));
  assert.match(worker, /importScripts\([\s\S]*'\.\.\/newforge\.js(\?v=[^']*)?'/);
  assert.ok(!/nf-intake/.test(html), '導入開關應移除');
  assert.ok(!/nf-return-queue/.test(html), '佇列退回按鈕應移除');
  assert.ok(!/nf-mats/.test(html), '材料庫存區應移除');
  assert.ok(!/flt-sel/.test(html), '舊篩選節點應移除');
  assert.match(html, /id="forge-rebuild-modal"/, '應有改版公告彈窗');
  assert.match(html, /id="forge-rebuild-ok"/);
  assert.ok(!/id="up-enabled"/.test(html), '強化節點界面應被刪除');
  assert.match(html, /id="enc-books"/, '附魔書庫存應搬入熔爐分頁保留');

  const layoutCss = fs.readFileSync(path.join(root, 'css/style.css'), 'utf8');
  assert.match(layoutCss, /\.nf-part-upgrades\s*\{[\s\S]*?margin:\s*0 24px 12px;/,
    '零件升級區左右內縮須與熔爐 panel 內容區對齊');
  assert.match(layoutCss, /#ui-shell \.factory-flow \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\) !important;/,
    '附魔書庫存節點應使用完整寬度，不被三欄版面壓縮');
  assert.match(layoutCss, /#ui-shell #enc-books \{[\s\S]*?width: 100%;/,
    '附魔書庫存內容應填滿節點寬度');

  const ui = readExpanded(path.join(root, 'js/ui.js'));
  assert.match(ui, /UI\.tab === 'newforge'/);
  assert.match(ui, /function renderNewForge/);
  assert.match(ui, /function nfPartSlotsHTML\(fu, nf, factory, player\)/,
    '熔爐已裝零件提示必須接收工坊快照中的全域等級');
  assert.match(ui, /var partLevels = \(nf && nf\.partLevels\) \|\| \(factory && factory\.partLevels\) \|\| \{\};/,
    '熔爐已裝零件提示必須使用上方零件升級的目前等級');
  assert.match(ui, /nfPartSlotsHTML\(fu, nf, factory, player\)/,
    '熔爐渲染必須把工坊快照傳入零件格提示');
  assert.match(ui, /newforge: \['newforge', 'factory', 'header'\]/, '熔爐頁應訂閱三份 Worker panel');
  assert.match(ui, /var newForgeSnapshot = uiNewForgePanelSnapshot\(\);[\s\S]*var factorySnapshot = uiFactoryPanelSnapshot\(\);[\s\S]*var headerSnapshot = uiHeaderPanelSnapshot\(\);/);
  assert.doesNotMatch(ui, /function renderNewForge\(\) \{\s*var nf = G\.newForge;/, '熔爐渲染不得直接讀 G.newForge');
  [
    'addFurnace', 'removeFurnace', 'installPart', 'uninstallPart', 'unlockPartSlot',
    'setQuality', 'setEnabled', 'markTabSeen', 'markNoticeShown'
  ].forEach((name) => {
    assert.match(ui, new RegExp(`sendUiCommand\\('newforge\\.${name}'`), `應送出 newforge.${name}`);
  });
  assert.match(ui, /keys: \[furnacePendingKey\(/, '每座熔爐應以 furnaceId 單飛');
  assert.match(ui, /fmtFull\(nf\.queueCount !== undefined \? nf\.queueCount : \(nf\.queue \? nf\.queue\.length : 0\)\)/, '佇列顯示應使用輕量摘要數量');
  assert.ok(!/newForgeHostAvailable/.test(ui), '本地服閘門應移除');
  assert.ok(!/renderFactory/.test(ui), '舊生產線渲染應移除');
  assert.match(ui, /function updateForgeTabGlow/, '應有頁籤閃爍控制');
  assert.match(ui, /function showForgeRebuildNotice/, '應有改版公告彈窗控制');
  assert.match(ui, /nf-glow/);
  assert.match(ui, /data-nf-qual/, '應有品質勾選面板');
  assert.match(ui, /newForgePartSlotCost/, '零件格解鎖應顯示公式成本');
  assert.match(ui, /data-nf-partinstall-key/, '零件列表應可點擊安裝');
  assert.match(ui, /nf-parts-list'\)\s*\|\|\s*t\.closest\('\.nf-parts-row/, '點擊零件界面外任意處應收起零件列表');
  assert.match(ui, /belt\.slice\(0, NEW_FORGE_BELT_SHOW\)/, '帶顯示上限應用顯示常數');
  assert.ok(!/由右至左/.test(ui), '「由右至左」文字應移除');
  assert.ok(!/newForgePendingCounts/.test(ui), '共用計數已移除，+N 直讀各爐專屬佇列');
  /* P5 起品質變更／停用改送指令，退回總佇列的健檢在 Worker 的 COMMAND_IMPL 內執行
     （newForgeReturnUnroutable 屬 INTERNAL_ONLY，ui.js 不得直接呼叫）。 */
  assert.match(ui, /sendUiCommand\('newforge\.setQuality'/, '品質變更應送指令');
  assert.match(ui, /sendUiCommand\('newforge\.setEnabled'/, '啟用切換應送指令');
  const workerSrc = readExpanded(path.join(root, 'js/worker/sim.worker.js'));
  assert.match(workerSrc, /newForgeReturnUnroutable/, '退回總佇列的健檢應在 Worker 端');
  assert.match(ui, /data-nf-more/, '帶尾應有固定 +N 區');

  const css = fs.readFileSync(path.join(root, 'css/style.css'), 'utf8');
  assert.match(css, /\.tab-btn\.nf-glow/, '應有頁籤閃爍樣式');

  /* P5b（c568008）起主執行緒沒有模擬迴圈，newForgeTick 由 Worker 的 simStep 驅動；
     改版公告也改由 Worker 隨 BOOTED 的 notices 送出，不再由 main.js 觸發。 */
  const main = readExpanded(path.join(root, 'js/main.js'));
  assert.ok(!/newForgeTick/.test(main), '主執行緒不應再跑模擬 tick');
  assert.match(workerSrc, /newForgeTick/, '熔爐 tick 應由 Worker 驅動');
  assert.match(ui, /showForgeRebuildNotice/, '改版公告由 UI 依 Worker 通知顯示');

  const factory = readExpanded(path.join(root, 'js/factory.js'));
  assert.match(factory, /newForgeTryIntake/);
  assert.match(factory, /function doSalvage\(it, silent, bonus(?:, [^)]*)?\)/, '分解應支援零件加成來源參數');   // 之後又加了 batch、rates 參數

  const gm = readExpanded(path.join(root, 'js/gm.js'));
  assert.ok(!/nfmat/.test(gm), 'nfmat 指令應移除');
});
