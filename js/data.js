'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
var CHAOS_IDX = 10;
var CHAOS_GODFORGED_IDX = 11;
var MAX_RARITY_IDX = 11; // R0～R11 依詞條強度排序
var REROLL_CHAOS_ESSENCE_COST = 27;
var REROLL_CHAOS_GODFORGED_ESSENCE_COST = 36;
var DIVINE_FORGE = {
  equipUnlock: 2,
  ancientUnlock: 3,
  gemUnlock: 4,
  imprintUnlock: 5,
  equipMythicRate: 35,
  equipGenesisRate: 25,
  equipChaosRate: 15,
  singleMythicRate: 40,
  singleGenesisRate: 30,
  singleChaosRate: 20,
  gemRate: 15,
  equipStoneRate: 5,
  singleStoneRate: 1,
  ancientSecondEssenceMult: 3,
  ancientEssenceThreshold1: 50,
  ancientEssenceMult1: 2,
  ancientEssenceThreshold2: 75,
  ancientEssenceMult2: 4,
  equipMythicGold: 20000000,
  equipGenesisGold: 100000000,
  equipChaosGold: 500000000,
  ancientMythicGold: 10000000,
  ancientGenesisGold: 50000000,
  ancientChaosGold: 250000000,
  imprintMythicGold: 30000000,
  imprintGenesisGold: 150000000,
  imprintChaosGold: 750000000,
  gemGold: 50000000,
  equipCount: 6,
  singleCount: 1,
  gemPerType: 3,
  failMin: 3,
  failMax: 4,
  gemValue: 0.75,
  sacredValue: 1.7,
  socketValue: 1.4,
  refundRate: 0.5,
  sacredAffixWeight: 10,
  ancientAffixWeight: 25,
  sacredSocketWeight: 8,
  extraAffixWeight: 30,
  extraAncientWeight: 5,
  legendaryWeight: 4,
  refundWeight: 18
};
var DIVINE_FORGE_MODES = { equip: 2154, ancient: 2155, gem: 2156, imprint: 2157 };
function divineForgeBaseRarity(r) { return r === 8 ? 6 : r === 9 ? 7 : r === 11 ? 10 : r; }
function rarityRank(r) { return r; }
// 僅用於維持重編前以品質編號計算的費用／附魔係數；排序與篩選一律使用新編號。
function legacyRarityIndex(r) { return r === 8 ? 11 : r >= 9 ? r - 1 : r; }
function divineForgeOutputRarity(r) { return r === 6 ? 8 : r === 7 ? 9 : r === 10 ? 11 : null; }
function divineForgeUnlock(mode) { return DIVINE_FORGE[mode + 'Unlock']; }
function divineForgeSlotCount(mode) { return mode === 'equip' ? DIVINE_FORGE.equipCount : mode === 'gem' ? DIVINE_FORGE.gemPerType * 2 : DIVINE_FORGE.singleCount; }
var ANCIENT_FORGE_LIMIT = 2;
function divineForgeAncientOrders(it) {
  if (!it) return '';
  if (typeof it.ancientForgeOrders === 'string') return it.ancientForgeOrders;
  var orders = {};
  function note(a) { if (a && a.ancient && (a.ancientForgeOrder === 1 || a.ancientForgeOrder === 2)) orders[a.ancientForgeOrder] = true; }
  (it.affixes || []).forEach(note);
  if (it.imprint && !it.imprint.inactive) note(it.imprint.affix);
  return (orders[1] ? '1' : '') + (orders[2] ? '2' : '');
}
function divineForgeAncientCount(it) {
  if (!it) return 0;
  var orders = divineForgeAncientOrders(it);
  return Math.max(Math.floor(Number(it.ancientForgeCount) || 0), orders.indexOf('2') >= 0 ? 2 : orders ? 1 : 0);
}
function ancientForgeAffixClass(order) {
  return order === 1 ? ' ancient-forged-first' : order === 2 ? ' ancient-forged-second' : '';
}
function divineForgeAncientCandidates(it) {
  var imprint = it.imprint;
  var out = (it.affixes || []).filter(function (a, index) {
    return !a.ancient && !(imprint && !imprint.inactive && imprint.kind === 'ancientAffix' && imprint.index === index);
  });
  if (imprint && imprint.affix && !imprint.affix.ancient) out.push(imprint.affix);
  return out;
}
function divineForgeItemEligible(it, mode) {
  if (!it || it.kind === 'gem') return false;
  var r = divineForgeBaseRarity(it.rarity);
  if (r !== 6 && r !== 7 && r !== 10) return false;
  if (mode === 'equip') return !isGodforgedRarity(it.rarity);
  if (mode === 'ancient') return divineForgeAncientCount(it) < ANCIENT_FORGE_LIMIT && (!it.affixes || divineForgeAncientCandidates(it).length > 0);
  return mode === 'imprint';
}
function divineForgeMaterialKey(mode) { return mode === 'ancient' ? 'ancientEssence' : 'dust'; }
function divineForgeMaterialName(mode) { return STR(mode === 'ancient' ? 13 : 100); }
function divineForgeMaterialOwned(mode, player) {
  return Math.max(0, Math.floor(Number(player && player[divineForgeMaterialKey(mode)]) || 0));
}
function divineForgeMaterialCost(f, units, total) {
  if (f.operation !== 'ancient') return units;
  var first = (f.slots || []).filter(Boolean)[0];
  var mult = divineForgeAncientCount(first) >= 1 ? DIVINE_FORGE.ancientSecondEssenceMult : 1;
  if (total >= DIVINE_FORGE.ancientEssenceThreshold2) mult *= DIVINE_FORGE.ancientEssenceMult2;
  else if (total >= DIVINE_FORGE.ancientEssenceThreshold1) mult *= DIVINE_FORGE.ancientEssenceMult1;
  return Math.ceil(units * mult);
}
function divineForgeRateInfo(f, owned) {
  var mode = f && f.operation;
  if (!DIVINE_FORGE_MODES[mode]) return null;
  var first = (f.slots || []).filter(Boolean)[0];
  if (!first) return null;
  var tier = divineForgeBaseRarity(first.rarity);
  var suffix = tier === 6 ? 'Mythic' : tier === 7 ? 'Genesis' : 'Chaos';
  var base = mode === 'gem' ? DIVINE_FORGE.gemRate : DIVINE_FORGE[(mode === 'equip' ? 'equip' : 'single') + suffix + 'Rate'];
  var per = mode === 'equip' ? DIVINE_FORGE.equipStoneRate : DIVINE_FORGE.singleStoneRate;
  var max = Math.max(0, Math.ceil((100 - base) / per));
  // stones保存成功率增量的份數；materialCost才是依精鑄次數與最終成功率計算的實際消耗。
  var low = 0, high = max, available = Math.max(0, Math.floor(Number(owned) || 0));
  while (low < high) {
    var mid = Math.ceil((low + high) / 2);
    if (divineForgeMaterialCost(f, mid, clamp(base + mid * per, 0, 100)) <= available) low = mid;
    else high = mid - 1;
  }
  var stones = Math.min(low, Math.max(0, Math.floor(Number(f.stones) || 0)));
  var total = clamp(base + stones * per, 0, 100);
  return { mode: mode, base: base, per: per, maxStones: max, affordableStones: low, stones: stones, dust: stones * per,
    materialCost: divineForgeMaterialCost(f, stones, total),
    total: total, cost: mode === 'gem' ? DIVINE_FORGE.gemGold : DIVINE_FORGE[mode + suffix + 'Gold'] };
}

function isGodforgedRarity(rarity) { return rarity === 8 || rarity === 9 || rarity === 11; }
function isForgeableEquipmentRarity(rarity) { return rarity === 6 || rarity === 7 || rarity === 10; }
function forgeBaseRateFor(rarity) { var r = divineForgeBaseRarity(rarity); return DIVINE_FORGE[r === 6 ? 'equipMythicRate' : r === 7 ? 'equipGenesisRate' : 'equipChaosRate']; }
function forgeGoldCostFor(rarity) { var r = divineForgeBaseRarity(rarity); return DIVINE_FORGE[r === 6 ? 'equipMythicGold' : r === 7 ? 'equipGenesisGold' : 'equipChaosGold']; }
function forgeDustRateFor() { return DIVINE_FORGE.equipStoneRate; }
/* ============ 遊戲資料定義 ============ */

/* ---- 稀有度（12 階）----
   依 game_parameters「表-稀有度」名稱讀取數值；神鑄品質沿用對應基礎品質的外觀與配方家族。
   編號隨強度遞增；舊存檔由 save.js 的 equipmentRarityVersion 遷移一次。 */
var RARITIES = [
  { key: 'common', name: '普通', color: '#9aa5b1', mult: 1.0, affix: [1, 1], sockets: 0, enchants: 0, runeSlots: 0, salv: 1.0 },
  { key: 'uncommon', name: '精良', color: '#4ade80', mult: 1.5, affix: [2, 2], sockets: 1, enchants: 1, runeSlots: 0, salv: 1.7 },
  { key: 'rare', name: '稀有', color: '#38bdf8', mult: 2, affix: [2, 2], sockets: 1, enchants: 1, runeSlots: 0, salv: 2.8 },
  { key: 'unique', name: '獨特', color: '#ffd700', mult: 2.8, affix: [3, 3], sockets: 1, enchants: 1, runeSlots: 0, salv: 4.5 },
  { key: 'epic', name: '史詩', color: '#c084fc', mult: 4, affix: [4, 4], sockets: 2, enchants: 2, runeSlots: 1, salv: 7.5 },
  { key: 'legendary', name: '傳說', color: '#fb923c', mult: 5, affix: [5, 5], sockets: 2, enchants: 2, runeSlots: 1, salv: 12 },
  { key: 'mythic', name: '神話', color: '#f87171', mult: 6.5, affix: [6, 6], sockets: 2, enchants: 2, runeSlots: 2, salv: 19 },
  { key: 'genesis', name: '創世', color: '#b8860b', mult: 8, affix: [7, 7], sockets: 3, enchants: 3, runeSlots: 3, salv: 24.5 },
  { key: 'mythicGodforged', baseRarity: 6, name: STR(2158), color: '#78bfff', mult: 9.5, affix: [7, 7], sockets: 3, enchants: 2, runeSlots: 3, salv: 28.5 },
  { key: 'godforged', name: '神鑄創世', color: '#f5c542', mult: 12, affix: [8, 8], sockets: 3, enchants: 3, runeSlots: 3, salv: 45 },
  { key: 'chaos', name: '混沌', color: '#c084fc', mult: 16, affix: [9, 9], sockets: 4, enchants: 3, runeSlots: 4, salv: 67.5 },
  { key: 'chaosGodforged', name: '神鑄混沌', color: '#ff6bcb', mult: 23, affix: [10, 10], sockets: 4, enchants: 3, runeSlots: 4, salv: 101.25 }
];
var PASSIVE_MIN_RARITY = 5; // 傳說級（含）以上附帶傳奇特效
var MAX_AFFIXES = 10; // 單件裝備詞條數安全硬上限（目前稀有度表最高 10 條）
var EQUIP_TIER_SIZE = 50; // 裝備等級分段大小：來源等級 1~49 → 1 級裝，之後每 50 級一套（50/100/150…；equipmentTierLevel → formula.js §6）
var REROLL_ESSENCE_LEVEL_DIVISOR = 50; // 洗煉精華費用的裝備等級除數（參數表「7-洗煉／精華費用」d）
var REROLL_ESSENCE_COST = { 6: 9, 7: 14, 9: 20, 10: REROLL_CHAOS_ESSENCE_COST, 11: REROLL_CHAOS_GODFORGED_ESSENCE_COST }; // 神話／創世／神鑄與混沌系列洗煉精華費用

/* ---- 太古詞條與太古精華 ---- */
// 太古詞條產生率表（2026-07-23 改版）：裝備產出時依「詞條數量」擲骰決定太古詞條條數，
// 位置隨機決定後永久固定（洗煉不變位置）。權重 %，索引 = 太古條數（0~N）。
// 表外詞條數量（0/1 或 >10）一律 0 條。擲骰 rollAncientAffixCount → js/formula.js §6。
var ANCIENT_COUNT_WEIGHTS = {
  2: [92, 7.5, 0.5],
  3: [78.10000000000001, 19.2, 2.4, 0.3],
  4: [72.1136, 22.118399999999998, 4.608, 0.96, 0.2],
  5: [53.837362, 33.734898, 9.11754, 2.4642, 0.666, 0.18],
  6: [49.993825599999994, 32.8178384, 11.316495999999999, 3.90224, 1.3456, 0.464, 0.16],
  7: [36.76497232906253, 38.49187956468749, 15.094854731249995, 5.919550874999999, 2.3213924999999995, 0.9103499999999999, 0.357, 0.13999999999999999],
  8: [31.631675870386633, 38.43484863416891, 16.85738975182847, 7.3935919964159975, 3.242803507199999, 1.4222822399999997, 0.6238079999999999, 0.27359999999999995, 0.12],
  9: [25.40754342879985, 39.28797478390151, 18.619893262512562, 8.824593963276097, 4.182272020509998, 1.9821194409999996, 0.9393931, 0.44520999999999994, 0.211, 0.1],
  10: [18.159999999999986, 40.96, 20.48, 10.24, 5.12, 2.56, 1.28, 0.64, 0.32, 0.16, 0.08]
};
var ANCIENT_ESSENCE_SALVAGE_CHANCE = { 4: 0.5, 5: 1, 6: 10, 7: 100, 8: 100, 9: 0, 10: 0, 11: 0 };
var AFFIX_MAX_VALUE_MULT = 1.2;       // 詞條最大值：一般詞條上限／基準值的倍率
var ANCIENT_AFFIX_VALUE_MULT = 1.35;  // 太古倍率：太古詞條再乘的倍率
var ANCIENT_LUCK_WEIGHT_MULT = 0.5;
var ANCIENT_LUCK_WEIGHT_DENOM = 4000;

/* ---- 轉生系統 ----
   生命、法力、四維各自在原始總值完成後套用最終倍率（參數表「1-轉生對照表」a／b／c 欄，索引＝轉生次數）。
   法力倍率同時套用在技能法力消耗（skills2ManaMultiplier）。 */
var MAX_LEVEL = 1000;             // 角色等級上限（升級所需經驗 參數 d）
var REINCARNATION_LEVEL = 1000;   // 可轉生等級：達此級可轉生（system_unlock 表「轉生」）
var REINCARNATION_MAX = 10;

/* ---- Demo 版（Steam 封測）：數值倍率與開放範圍 ----
   版本旗標 GAME_EDITION 在 js/game-edition.js（網頁與正式版是 'full'；桌面版 --demo 或 demo 打包由外殼改成 'demo'）。
   以下常數只在 demo 版生效，正式版一律不讀；數值來源是 game_parameters「11-Demo版」（tools/apply_params.cjs）。 */
var DEMO_ENEMY_XP_MULT = 1.5;        // 打敵人得到的玩家經驗倍率（野外、離線、封魔塔 BOSS）
var DEMO_MASTERY_XP_MULT = 5;        // 打敵人得到的技能熟練度經驗倍率
var DEMO_SKILL_GOLD_MULT = 0.5;      // 技能升級（含終極進化）金幣消耗倍率
var DEMO_SKILL_MANA_MULT = 0.5;      // 技能表定法力消耗倍率（含終極進化與反擊觸發）
var DEMO_CHEST_FORGE_XP_MULT = 2;    // 熔爐寶箱的鍛造經驗倍率
var DEMO_MAX_LEVEL = 1000;           // 角色等級上限（不超過 MAX_LEVEL）
var DEMO_REINCARNATION_OPEN = 0;     // 1＝開放轉生；0＝確認視窗的轉生按鈕置灰（未開放）
var DEMO_OPEN_ZONE_COUNT = 2;        // 依 ZONE_LIST（Zones 表順序）開放前幾張地圖
var DEMO_TOWER_MAX_FLOOR = 50;       // 封魔塔開放到第幾層
var DEMO_NOT_OPEN_STR = 2564;        // String 表「未開放」（置灰按鈕的提示與 Worker 拒絕訊息共用）
function isDemoEdition() { return typeof GAME_EDITION !== 'undefined' && GAME_EDITION === 'demo'; }
function demoMult(value) { return isDemoEdition() ? (Number(value) || 0) : 1; }
/* 角色等級上限：demo 版取 DEMO_MAX_LEVEL（不超過 MAX_LEVEL，升級經驗表只到那裡） */
function playerMaxLevel() {
  if (!isDemoEdition()) return MAX_LEVEL;
  return Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(DEMO_MAX_LEVEL) || MAX_LEVEL)));
}
function demoReincarnationClosed() { return isDemoEdition() && !(Number(DEMO_REINCARNATION_OPEN) > 0); }
/* 地圖是否在 demo 開放範圍內（正式版一律 true）。ZONE_LIST 在本檔後段定義，呼叫時已存在。 */
function demoZoneOpen(zoneKey) {
  if (!isDemoEdition()) return true;
  var idx = ZONE_LIST.indexOf(zoneKey);
  return idx >= 0 && idx < Math.floor(Number(DEMO_OPEN_ZONE_COUNT) || 0);
}
/* 封魔塔開放的最高樓層（正式版＝TOWER_MAX_FLOOR） */
function towerOpenMaxFloor() {
  if (!isDemoEdition()) return TOWER_MAX_FLOOR;
  return Math.max(0, Math.min(TOWER_MAX_FLOOR, Math.floor(Number(DEMO_TOWER_MAX_FLOOR) || 0)));
}
var REINCARNATION_RANKS =['冒險者', '勇者', '大劍師', '破世者', '不朽者', '王者', '大主宰', '神聖尊者', '大聖王', '至高主宰', '位面創世神', '神位1階', '神位2階', '神位3階', '神位4階', '神位5階', '神位6階', '神位7階', '神位8階', '神位9階', '神位終階'];
var REINCARNATION_HP_MULTIPLIERS = [1, 1.5, 2.5, 3.5, 5, 7, 9, 11, 15, 19, 25, 60, 100, 150, 200, 300, 450, 650, 800, 1200, 2500];
var REINCARNATION_MP_MULTIPLIERS = [1, 1.5, 2.5, 3.5, 5, 7, 9, 11, 15, 19, 25, 60, 100, 150, 200, 300, 450, 650, 800, 1200, 2500];
var REINCARNATION_STAT_MULTIPLIERS = [1, 1.5, 2.5, 3.5, 5, 7, 9, 11, 15, 19, 25, 60, 100, 150, 200, 300, 450, 650, 800, 1200, 2500];
// 升級經驗基礎增加值：升級所需經驗在括號外再加此值（依轉生次數；轉生 0 次為 0，1~20 次見轉生對照表 參數 e）。
var REINCARNATION_EXP_BASE_ADD = [0, 800000, 1500000, 3000000, 6000000, 25000000, 48000000, 80000000, 156000000, 252000000, 584000000, 768000000, 1536000000, 3072000000, 6144000000, 12288000000, 24576000000, 49152000000, 98304000000, 196608000000, 393216000000];
var REINCARNATION_EXP_MULTIPLIERS = [1, 50.11872336272722, 501.18723362727246, 5011.872336272725, 63095.7344480193, 1000000, 15848931.924611142, 251188643.1509582, 6309573444.801943, 251188643150.95822, 1e14, 1e15, 1e17, 1e19, 1e21, 1e23, 1e25, 1e27, 1e29, 1e32, 1e36];

/* ---- 天堂威能（轉生後依轉數開放） ----
   等級上限由 TALENT_MAX_LEVEL 定義；升級消耗金幣＝goldBase × goldGrow^(目標等級-1)（威能表「升級金幣基數／倍率」），效果為 per × 等級。
   首次點亮累加 threat；整轉滿級不另加倍率。
   「額外」字樣 = 於對應總值上乘算；沒寫「額外」= 與現有同類加成相加。 */
var TALENT_MAX_LEVEL = 10;
var TALENT_POINT_GOLD_COMPAT = 100000; // 舊存檔剩餘的轉生威能點折算金幣（每點）；升級費用見威能表「升級金幣基數／倍率」
var TALENT_IMPLEMENTED_REINCARNATIONS = 10;
var TALENT_TREES = {
  1: [
    { id: 't1_str', name: '力量淬鍊', emoji: '💪', stat: 'strPct', per: 2, threat: 2, goldBase: 100000, goldGrow: 2, desc: '力量總值額外提高' },
    { id: 't1_agi', name: '迅捷淬鍊', emoji: '🪽', stat: 'agiPct', per: 2, threat: 2, goldBase: 100000, goldGrow: 2, desc: '敏捷總值額外提高' },
    { id: 't1_int', name: '奧術淬鍊', emoji: '🔮', stat: 'intPct', per: 2, threat: 2, goldBase: 100000, goldGrow: 2, desc: '智力總值額外提高' },
    { id: 't1_vit', name: '鋼骨淬鍊', emoji: '🦴', stat: 'vitPct', per: 2, threat: 2, goldBase: 100000, goldGrow: 2, desc: '體質總值額外提高' },
    { id: 't1_def', name: '物防鍛體', emoji: '🛡️', stat: 'defPct', per: 2, threat: 2, goldBase: 100000, goldGrow: 2, desc: '物理防禦總值額外提高' },
    { id: 't1_mdef', name: '魔防鍛體', emoji: '🔰', stat: 'mdefPct', per: 2, threat: 2, goldBase: 100000, goldGrow: 2, desc: '魔法防禦總值額外提高' },
    { id: 't1_pres', name: '物理抗性', emoji: '🪨', stat: 'pRes', per: 2, threat: 2, goldBase: 100000, goldGrow: 2, desc: '物理抗性總值額外提高' },
    { id: 't1_mres', name: '魔法抗性', emoji: '🌌', stat: 'mRes', per: 2, threat: 2, goldBase: 100000, goldGrow: 2, desc: '魔法抗性總值額外提高' }
  ],
  2: [
    { id: 't2_crit', name: '致命直覺', emoji: '🎯', stat: 'critRate', per: 5, threat: 3, goldBase: 400000, goldGrow: 2, desc: '爆擊率提高' },
    { id: 't2_critdmg', name: '致命裂痕', emoji: '💥', stat: 'critDmg', per: 50, threat: 4, goldBase: 400000, goldGrow: 2, desc: '爆擊傷害提高' },
    { id: 't2_evasion', name: '幻影步', emoji: '👻', stat: 'evasion', per: 20, threat: 2, goldBase: 400000, goldGrow: 2, desc: '閃避率提高' },
    { id: 't2_hit', name: '洞察弱點', emoji: '👁️', stat: 'hit', per: 20, threat: 2, goldBase: 400000, goldGrow: 2, desc: '命中率提高' },
    { id: 't2_hp', name: '生命洪流', emoji: '❤️', stat: 'hpPct', per: 3, threat: 3, goldBase: 400000, goldGrow: 2, desc: '生命總值額外提高' },
    { id: 't2_shield', name: '護盾脈衝', emoji: '🔵', stat: 'shieldEff', per: 3, threat: 3, goldBase: 400000, goldGrow: 2, desc: '護盾總值額外提高' },
    { id: 't2_normalred', name: '獵人本能', emoji: '🐺', stat: 'normalDmgRed', per: 2, threat: 2, goldBase: 400000, goldGrow: 2, desc: '對普通敵人抗性額外提高' },
    { id: 't2_elitered', name: '鎮壓意志', emoji: '🦁', stat: 'eliteDmgRed', per: 2, threat: 2, goldBase: 400000, goldGrow: 2, desc: '對菁英敵人抗性額外提高' }
  ],
  3: [
    { id: 't3_normal', name: '清場法則', emoji: '⚔️', stat: 'normalDmg', per: 3, threat: 2, goldBase: 1500000, goldGrow: 2, desc: '對普通敵人傷害額外提高' },
    { id: 't3_elite', name: '破菁法則', emoji: '🗡️', stat: 'eliteDmg', per: 2, threat: 2, goldBase: 1500000, goldGrow: 2, desc: '對菁英傷害額外提高' },
    { id: 't3_boss', name: '弒王法則', emoji: '👑', stat: 'bossDmg', per: 2, threat: 2, goldBase: 1500000, goldGrow: 2, desc: '對 BOSS 傷害額外提高' },
    { id: 't3_allres', name: '全域適應', emoji: '🧿', stat: 'elemRes', per: 2, threat: 3, goldBase: 1500000, goldGrow: 2, desc: '全屬性抗性額外提高' },
    { id: 't3_def', name: '重甲共鳴', emoji: '🛡️', stat: 'defPct', per: 3, threat: 3, goldBase: 1500000, goldGrow: 2, desc: '物理防禦總值額外提高' },
    { id: 't3_mdef', name: '魔鎧共鳴', emoji: '🔰', stat: 'mdefPct', per: 3, threat: 3, goldBase: 1500000, goldGrow: 2, desc: '魔法防禦總值額外提高' },
    { id: 't3_allres2', name: '傷害緩衝', emoji: '🌫️', stat: 'globalDmgRed', per: 2, threat: 3, goldBase: 1500000, goldGrow: 2, desc: '全局減傷額外提高' }
  ],
  4: [
    { id: 't4_phys', name: '武技穿透', emoji: '⚔️', stat: 'pPen', per: 160, threat: 3, goldBase: 6000000, goldGrow: 2, desc: '物理穿透提高' },
    { id: 't4_magic', name: '法術穿透', emoji: '✨', stat: 'mPen', per: 160, threat: 3, goldBase: 6000000, goldGrow: 2, desc: '魔法穿透提高' },
    { id: 't4_def', name: '不屈意志', emoji: '🛡️', stat: 'ccRed', per: 3, threat: 3, goldBase: 6000000, goldGrow: 2, desc: '控制時間縮減提高' },
    { id: 't4_special', name: '點金昇華', emoji: '💰', stat: 'goldBonus', per: 5, threat: 3, goldBase: 6000000, goldGrow: 2, desc: '金幣加成提高' },
    { id: 't4_passive', name: '智慧昇華', emoji: '📖', stat: 'xpBonus', per: 5, threat: 3, goldBase: 6000000, goldGrow: 2, desc: '經驗加成提高' },
    { id: 't4_normalred', name: '獵人壁壘', emoji: '🐺', stat: 'normalDmgRed', per: 2, threat: 3, goldBase: 6000000, goldGrow: 2, desc: '對普通敵人抗性額外提高' },
    { id: 't4_elitered', name: '鎮壓壁壘', emoji: '🦁', stat: 'eliteDmgRed', per: 2, threat: 3, goldBase: 6000000, goldGrow: 2, desc: '對菁英敵人抗性額外提高' }
  ],
  5: [
    { id: 't5_fire', name: '烈焰共鳴', emoji: '🔥', stat: 'elemFire', per: 4, threat: 4, goldBase: 25000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't5_ice', name: '寒霜共鳴', emoji: '❄️', stat: 'elemIce', per: 4, threat: 4, goldBase: 25000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't5_lightning', name: '雷霆共鳴', emoji: '⚡', stat: 'elemLightning', per: 4, threat: 4, goldBase: 25000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't5_poison', name: '毒脈共鳴', emoji: '☠️', stat: 'elemPoison', per: 4, threat: 4, goldBase: 25000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't5_light', name: '聖輝共鳴', emoji: '🌟', stat: 'elemLight', per: 4, threat: 4, goldBase: 25000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't5_dark', name: '暗影共鳴', emoji: '🌑', stat: 'elemDark', per: 4, threat: 4, goldBase: 25000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't5_earth', name: '磐岩共鳴', emoji: '🪨', stat: 'elemEarth', per: 4, threat: 4, goldBase: 25000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't5_wind', name: '疾風共鳴', emoji: '💨', stat: 'elemWind', per: 4, threat: 4, goldBase: 25000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't5_allres', name: '全域壁壘', emoji: '🧿', stat: 'elemRes', per: 3, threat: 4, goldBase: 25000000, goldGrow: 2, desc: '全屬性抗性額外提高' },
    { id: 't5_global', name: '傷害偏折', emoji: '🌀', stat: 'globalDmgRed', per: 2, threat: 4, goldBase: 25000000, goldGrow: 2, desc: '全局減傷額外提高' }
  ],
  6: [
    { id: 't6_vsfire', name: '滅焰打擊', emoji: '🔥', stat: 'dmgVsFire', per: 20, threat: 4, goldBase: 100000000, goldGrow: 2, desc: '對火屬性敵人傷害提高' },
    { id: 't6_vsice', name: '碎冰打擊', emoji: '❄️', stat: 'dmgVsIce', per: 20, threat: 4, goldBase: 100000000, goldGrow: 2, desc: '對冰屬性敵人傷害提高' },
    { id: 't6_vslightning', name: '斷雷打擊', emoji: '⚡', stat: 'dmgVsLightning', per: 20, threat: 4, goldBase: 100000000, goldGrow: 2, desc: '對電屬性敵人傷害提高' },
    { id: 't6_vspoison', name: '淨毒打擊', emoji: '☠️', stat: 'dmgVsPoison', per: 20, threat: 4, goldBase: 100000000, goldGrow: 2, desc: '對毒屬性敵人傷害提高' },
    { id: 't6_vsdark', name: '驅暗打擊', emoji: '🌑', stat: 'dmgVsDark', per: 20, threat: 4, goldBase: 100000000, goldGrow: 2, desc: '對暗屬性敵人傷害提高' },
    { id: 't6_vslight', name: '蝕聖打擊', emoji: '🌟', stat: 'dmgVsLight', per: 20, threat: 4, goldBase: 100000000, goldGrow: 2, desc: '對聖屬性敵人傷害提高' },
    { id: 't6_vsearth', name: '裂地打擊', emoji: '🪨', stat: 'dmgVsEarth', per: 20, threat: 4, goldBase: 100000000, goldGrow: 2, desc: '對地屬性敵人傷害提高' },
    { id: 't6_vswind', name: '破風打擊', emoji: '💨', stat: 'dmgVsWind', per: 20, threat: 4, goldBase: 100000000, goldGrow: 2, desc: '對風屬性敵人傷害提高' },
    { id: 't6_boss', name: '弒王進階', emoji: '👑', stat: 'bossDmg', per: 5, threat: 6, goldBase: 100000000, goldGrow: 2, desc: '對 BOSS 傷害額外提高' },
    { id: 't6_bossred', name: '屠龍血鎧', emoji: '🐉', stat: 'bossDmgRed', per: 3, threat: 5, goldBase: 100000000, goldGrow: 2, desc: '對 BOSS 敵人抗性額外提高' }
  ],
  7: [
    { id: 't7_patk', name: '武力賁張', emoji: '🗡️', stat: 'patkPct', per: 5, threat: 8, goldBase: 400000000, goldGrow: 2, desc: '物理攻擊總值額外提高' },
    { id: 't7_matk', name: '奧能賁張', emoji: '🪄', stat: 'matkPct', per: 4, threat: 8, goldBase: 400000000, goldGrow: 2, desc: '魔法攻擊總值額外提高' },
    { id: 't7_allres', name: '萬象壁壘', emoji: '🌈', stat: 'elemRes', per: 3, threat: 4, goldBase: 400000000, goldGrow: 2, desc: '全屬性抗性額外提高' },
    { id: 't7_evasion', name: '無影迷蹤', emoji: '💨', stat: 'evasion', per: 30, threat: 4, goldBase: 400000000, goldGrow: 2, desc: '閃避率提高' },
    { id: 't7_hit', name: '天眼鎖定', emoji: '🎯', stat: 'hit', per: 30, threat: 4, goldBase: 400000000, goldGrow: 2, desc: '命中率提高' },
    { id: 't7_global', name: '絕對偏折', emoji: '🕳️', stat: 'globalDmgRed', per: 4, threat: 5, goldBase: 400000000, goldGrow: 2, desc: '全局減傷額外提高' },
    { id: 't7_totaldmg', name: '破壞本源', emoji: '☄️', stat: 'totalDmgPct', per: 4, threat: 8, goldBase: 400000000, goldGrow: 2, desc: '總傷害額外增加' }
  ],
  8: [
    { id: 't8_rvsfire', name: '禦焰之心', emoji: '🔥', stat: 'resVsFire', per: 4, threat: 7, goldBase: 1500000000, goldGrow: 2, desc: '對火屬性敵人抗性額外提高' },
    { id: 't8_rvsice', name: '禦冰之心', emoji: '❄️', stat: 'resVsIce', per: 4, threat: 7, goldBase: 1500000000, goldGrow: 2, desc: '對冰屬性敵人抗性額外提高' },
    { id: 't8_rvslightning', name: '禦雷之心', emoji: '⚡', stat: 'resVsLightning', per: 4, threat: 7, goldBase: 1500000000, goldGrow: 2, desc: '對電屬性敵人抗性額外提高' },
    { id: 't8_rvspoison', name: '禦毒之心', emoji: '☠️', stat: 'resVsPoison', per: 4, threat: 7, goldBase: 1500000000, goldGrow: 2, desc: '對毒屬性敵人抗性額外提高' },
    { id: 't8_rvsdark', name: '禦暗之心', emoji: '🌑', stat: 'resVsDark', per: 4, threat: 7, goldBase: 1500000000, goldGrow: 2, desc: '對暗屬性敵人抗性額外提高' },
    { id: 't8_rvslight', name: '禦聖之心', emoji: '🌟', stat: 'resVsLight', per: 4, threat: 7, goldBase: 1500000000, goldGrow: 2, desc: '對聖屬性敵人抗性額外提高' },
    { id: 't8_rvsearth', name: '禦地之心', emoji: '🪨', stat: 'resVsEarth', per: 4, threat: 7, goldBase: 1500000000, goldGrow: 2, desc: '對地屬性敵人抗性額外提高' },
    { id: 't8_rvswind', name: '禦風之心', emoji: '💨', stat: 'resVsWind', per: 4, threat: 7, goldBase: 1500000000, goldGrow: 2, desc: '對風屬性敵人抗性額外提高' },
    { id: 't8_boss', name: '弒王極意', emoji: '👑', stat: 'bossDmg', per: 4, threat: 10, goldBase: 1500000000, goldGrow: 2, desc: '對 BOSS 傷害額外提高' },
    { id: 't8_bossred', name: '屠龍聖鎧', emoji: '🐉', stat: 'bossDmgRed', per: 4, threat: 10, goldBase: 1500000000, goldGrow: 2, desc: '對 BOSS 敵人抗性額外提高' }
  ],
  9: [
    { id: 't9_fire', name: '烈焰霸體', emoji: '🔥', stat: 'elemFire', per: 8, threat: 10, goldBase: 6000000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't9_ice', name: '寒霜霸體', emoji: '❄️', stat: 'elemIce', per: 8, threat: 10, goldBase: 6000000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't9_lightning', name: '雷霆霸體', emoji: '⚡', stat: 'elemLightning', per: 8, threat: 10, goldBase: 6000000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't9_poison', name: '毒脈霸體', emoji: '☠️', stat: 'elemPoison', per: 8, threat: 10, goldBase: 6000000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't9_light', name: '聖輝霸體', emoji: '🌟', stat: 'elemLight', per: 8, threat: 10, goldBase: 6000000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't9_dark', name: '暗影霸體', emoji: '🌑', stat: 'elemDark', per: 8, threat: 10, goldBase: 6000000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't9_earth', name: '磐岩霸體', emoji: '🪨', stat: 'elemEarth', per: 8, threat: 10, goldBase: 6000000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't9_wind', name: '疾風霸體', emoji: '💨', stat: 'elemWind', per: 8, threat: 10, goldBase: 6000000000, goldGrow: 2, desc: '攻擊時額外附加' },
    { id: 't9_pres', name: '不壞金身', emoji: '🪨', stat: 'pRes', per: 4, threat: 12, goldBase: 6000000000, goldGrow: 2, desc: '物理抗性總值額外提高' },
    { id: 't9_mres', name: '不滅法身', emoji: '🌌', stat: 'mRes', per: 4, threat: 12, goldBase: 6000000000, goldGrow: 2, desc: '魔法抗性總值額外提高' }
  ],
  10: [
    { id: 't10_str', name: '力量超昇', emoji: '💪', stat: 'strPct', per: 5, threat: 12, goldBase: 25000000000, goldGrow: 2, desc: '力量總值額外提高' },
    { id: 't10_agi', name: '迅捷超昇', emoji: '🪽', stat: 'agiPct', per: 5, threat: 12, goldBase: 25000000000, goldGrow: 2, desc: '敏捷總值額外提高' },
    { id: 't10_int', name: '奧術超昇', emoji: '🔮', stat: 'intPct', per: 5, threat: 12, goldBase: 25000000000, goldGrow: 2, desc: '智力總值額外提高' },
    { id: 't10_vit', name: '鋼骨超昇', emoji: '🦴', stat: 'vitPct', per: 5, threat: 12, goldBase: 25000000000, goldGrow: 2, desc: '體質總值額外提高' },
    { id: 't10_bossred', name: '屠龍神鎧', emoji: '🐉', stat: 'bossDmgRed', per: 5, threat: 12, goldBase: 25000000000, goldGrow: 2, desc: '對 BOSS 敵人抗性額外提高' },
    { id: 't10_gemeff', name: '寶石共鳴', emoji: '💎', stat: 'gemEff', per: 5, threat: 25, goldBase: 25000000000, goldGrow: 2, desc: '寶石鑲嵌效率提高' },
    { id: 't10_totaldmg', name: '毀滅本源', emoji: '☄️', stat: 'totalDmgPct', per: 10, threat: 35, goldBase: 25000000000, goldGrow: 2, desc: '總傷害額外增幅' }
  ]
};

/* ---- 每波敵人數量（依敵種各自擲骰）----
   小怪／菁英群／BOSS 三種**分開**設定：同樣出 16 隻，小怪還打得動，菁英根本打不了，
   BOSS 又佔 2×2 格、棋盤放不下。權重只看相對大小，總和不必湊 100，權重 0 不會被抽中。
   數量上限為棋盤總格數（BF_COLS×BF_ROWS）。
   表本體在 ZONE_ENCOUNTER（Zones 表的出怪欄位，見下方），按地圖與關卡區間挑表：
   formula.js fieldCountTableFor。 */

/* ---- 戰場站位（敵方棋盤）----
   敵方固定 BF_COLS 行 × BF_ROWS 列，我方是棋盤左側的單一單位。
   距離＝普攻與技能的選敵依據，數字越小越近：
     距離 = BF_DIST_PER_COL×(行-1) + (中央列 ? BF_DIST_CENTER_ROW : BF_DIST_OUTER_ROW)
   4×4 的結果即規格表：
          c1 c2 c3 c4
       r1  2  4  6  8
       r2  1  3  5  7      ← 我方在左側，對齊中央兩列
       r3  1  3  5  7
       r4  2  4  6  8
   格位判定與選敵邏輯 → js/battlefield.js */
var BF_COLS = 10;               // 敵方棋盤行數（由左至右，越右越遠）
var BF_ROWS = 10;               // 敵方棋盤列數
var BF_DIST_PER_COL = 1;       // 每往右一行增加的距離
var BF_DIST_CENTER_ROW = 1;    // 中央列的基礎距離
var BF_DIST_OUTER_ROW = 1;     // 外側列的基礎距離
var BF_BOSS_W = 2;             // BOSS 佔格寬（行）
var BF_BOSS_H = 2;             // BOSS 佔格高（列）

/* ---- 野外 BOSS ----
   每 FIELD_BOSS_STAGE_INTERVAL 階出現一次，優先於菁英階段（BOSS 階必同時是菁英階）；
   固定單一敵人、佔 BF_BOSS_W×BF_BOSS_H 格、免疫控場（isBoss → formula.js §3）。
   倍率語意比照菁英：相對於同階段普通怪；攻速為絕對值不是倍率。
   每個 BOSS 每張地圖只能打一次：該關通關後不再出 BOSS，退回菁英規則（isFieldBossDefeated）。 */
var FIELD_BOSS_STAGE_INTERVAL = 50;
var FIELD_BOSS_HP_MULT = 15;      // 生命倍率
var FIELD_BOSS_ATK_MULT = 4;      // 攻擊倍率
var FIELD_BOSS_DEF_MULT = 2;      // 物理／魔法防禦倍率
var FIELD_BOSS_REWARD_MULT = 10;  // 金幣與經驗倍率
var FIELD_BOSS_DODGE_ADD = 2;     // 閃避加成（百分點）
var FIELD_BOSS_ASPD = 1.5;        // 攻速（次/秒，絕對值）
var FIELD_BOSS_DROP_MULT = 3;     // 掉落倍率：裝備與材料統一乘此值（比照 ELITE_DROP_MULT）

/* ---- 野外怪物命中／閃避分段成長 ----
   rate 是該等級區間「每級增加值」；未填 max 代表從 min 起套用至無限。 */
var FIELD_MONSTER_HIT_BASE = 100;
var FIELD_MONSTER_HIT_GROWTH = [{ min: 1, max: 49, rate: 0.5 },
  { min: 50, max: 99, rate: 0.7 },
  { min: 100, max: 149, rate: 1 },
  { min: 150, max: 199, rate: 1.4 },
  { min: 200, max: 299, rate: 1.8 },
  { min: 300, rate: 2 }];
/* 野外怪物成長：各項 = (a + 關卡 × b) × c^(關卡-1)。金幣與經驗沒有 b（係數為 1）。
   原本這些係數內嵌在 formula.js 的 monsterStatsFor 算式裡，套用參數表時靠正規式
   錨定「var hp = (…」這種程式碼片段改寫；改成具名欄位後錨點綁的是欄位名。 */
var FIELD_MONSTER_GROWTH = {
  hpA: 20, hpB: 16, hpC: 1.055,
  atkA: 2, atkB: 2, atkC: 1.035,
  defA: 2, defB: 0.5, defC: 1.03,
  goldA: 350, goldC: 1.017,
  xpA: 120, xpC: 1.06,
  aspd: 1
};
/* 野外菁英倍率（相對同階段普通怪）。BOSS 用的是同區的 FIELD_BOSS_*。 */
var FIELD_ELITE = { hpMult: 4, atkMult: 2, rewardMult: 2, dodgeAdd: 1.5, aspd: 1 };
/* ---- 菁英群組（參數表「4-菁英群組」；整個物件由 apply_params 重建，註解請寫在物件外）----
   菁英不再單隻出現，而是成「群」：每群數隻，可能全是菁英、也可能由菁英帶著小兵。
   出現時機有兩種：
     菁英關（階段為 10 的倍數）  每一波都是菁英群，群數看 ZONE_ENCOUNTER 的 eliteCount
     普通關                       每一波有 ZONE_ENCOUNTER eliteChance% 的機率改成菁英群，群數看 normalGroupCount
   普通關／菁英群的機率、群成員數、純菁英群機率不在這裡：寫在 Zones 表，見 ZONE_ENCOUNTER。
     normalGroupCount    [群數, 權重]（普通關遇到菁英時一次出幾群）
   leaders＝混合群的帶隊菁英數；minionHp／minionAtk／minionReward＝小兵相對普通怪的倍率。
   skillDmgPct／cdPct＝菁英技能的傷害與冷卻倍率（%）；firstCastMax＝進場後第一次施放最久等幾秒；
   maxZones＝同時存在的場域上限；summonCap＝每隻怪物一生最多召喚幾隻；linkBeam＝0 時不畫鏈結線。
   高級敵人（2026-10-13）：advChance＝[普通關%, 菁英關%]，每隻菁英升級成高級菁英的機率；advHp／advAtk／advReward＝高級菁英相對普通怪的生命／攻擊／金幣經驗倍率；
   sizeElite／sizeAdv／sizeBoss／sizeTower[下限, 上限]＝體型倍率（封魔塔 BOSS 依順序從下限長到上限）；repoMin／repoMax＝跑位間隔（秒）；repoSpeed＝跑位時的移動速度倍率。
   每種敵人帶哪些技能不在這裡：NPC 表（專屬技能＋隨機技能數量）與 Skills2 表（類別＝enemy）。
   封魔塔 BOSS 的玩家技能（2026-10-15，js/elite_boss.js；參數表「封魔塔BOSS玩家技能」一列）：
   psDmgPct 技能傷害倍率、psTickPct 持續場域／領域跳動再折扣、psAreaPct 範圍半徑倍率、psBuffPct 玩家式增益轉 BOSS 增益的強度、
   psCtrlPct 控場秒數倍率、psShieldPct 護盾量倍率、psReviveHpPct 復活生命倍率、psPassiveGap 被動反應最短間隔（秒）。 */
var ELITE_GROUP = {
  normalGroupCount: [[1, 75], [2, 22], [3, 3]],
  leaders: 1, minionHp: 1, minionAtk: 1, minionReward: 1,
  skillDmgPct: 100, cdPct: 100, firstCastMax: 3.5, maxZones: 100, summonCap: 10, linkBeam: 1,
  advChance: [6, 20], advHp: 8, advAtk: 3, advReward: 4,
  sizeElite: 1, sizeAdv: 1.1, sizeBoss: 1.3, sizeTower: [3, 4],
  repoMin: 4, repoMax: 8, repoSpeed: 1.6,
  psDmgPct: 25, psTickPct: 20, psAreaPct: 60, psBuffPct: 25, psCtrlPct: 50, psShieldPct: 15, psReviveHpPct: 40, psPassiveGap: 4
};
var MONSTER_DEFAULT_HIT = 100;   // 怪物固定命中（怪物資料未提供 hit 時的預設；參數表「3-戰鬥核心／怪物固定戰鬥值」）
var FIELD_MONSTER_DODGE_BASE = 5;
var FIELD_MONSTER_DODGE_GROWTH = [{ min: 1, max: 49, rate: 0.5 },
  { min: 50, max: 99, rate: 0.65 },
  { min: 100, max: 149, rate: 0.8 },
  { min: 150, max: 199, rate: 1 },
  { min: 200, max: 299, rate: 1.2 },
  { min: 300, rate: 1.5 }];

/* ---- 裝備部位 ----
   SLOT_LIST = 裝備欄位（13 欄，含雙武器/雙戒指）；ITEM_TYPES = 物品種類（11 種）。
   武器/戒指類物品可裝入主/副兩個欄位（slotTypeOf 對應）。 */
var SLOT_LIST = ['weapon', 'weapon2', 'helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'ring2', 'amulet'];
var ITEM_TYPES = ['weapon', 'helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'];
// 欄位 → 物品種類
function slotTypeOf(slotKey) {
  if (slotKey === 'weapon2') return 'weapon';
  if (slotKey === 'ring2') return 'ring';
  return slotKey;
}
// 物品種類 → 可裝入的欄位
function equipSlotsForType(type) {
  if (type === 'weapon') return ['weapon', 'weapon2'];
  if (type === 'ring') return ['ring', 'ring2'];
  return [type];
}

/* ---- 武器類型系統（2026-07-23 武器改造）----
   武器大類三種：oneHand＝單手武器、twoHand＝雙手武器（裝在主手並同時佔據副手，
   副手不可再裝備）、offHand＝副手武器（只能裝在副手）。
   各類型實際可裝欄位以 slots 定義：單手武器中**僅單手匕首可雙持**（主/副手皆可、一次兩把），
   單手劍/單手魔杖/單手魔劍皆僅限主手。
   詞條暫沿用現行 weapon 部位詞條池（AFFIX_POOL slots:['weapon']），待後續分類型改造。 */
var WEAPON_CATEGORIES = {
  oneHand: { name: STR(14) },
  twoHand: { name: STR(15) },
  offHand: { name: STR(883) }
};
var DEFAULT_WEAPON_TYPE = 'sword1h'; // 舊存檔武器補默認類型（僅主手；裝在副手欄的舊武器由存檔整理改補匕首，保持位置合法）
/* 雙手武器補償（佔主手＋副手兩格；2026-08-05 調整）：
   詞條數值 ×2、特效數值 ×2、詞條數 +1、附魔欄 +1、鑲孔數 ×1.75（捨去）。
   數值倍率由 affixValue／passiveValue 讀取時套用；數量加成套用點：
   產出 makeEquipment、附魔 enchantCapFor、鑲孔 socketCountFor、詞條硬上限 maxAffixesFor，
   舊存檔既有雙手武器由 normalizeTwoHandItemCounts（migrateSave 逐件呼叫）補齊。 */
var TWO_HAND_AFFIX_VALUE_MULT = 2.0;
var TWO_HAND_EFFECT_VALUE_MULT = 2.0;
var TWO_HAND_BONUS_AFFIXES = 1;
var TWO_HAND_BONUS_ENCHANTS = 1;
var TWO_HAND_SOCKET_MULT = 1.75;
var WEAPON_TYPES = {
  sword1h:      { name: STR(884),   cat: 'oneHand', hands: 1, slots: ['weapon'], emoji: '🗡️', basenames: [STR(885), STR(886), STR(887)] },
  dagger1h:     { name: STR(888), cat: 'oneHand', hands: 1, slots: ['weapon', 'weapon2'], emoji: '🔪', basenames: [STR(889), STR(890), STR(891)] },
  wand1h:       { name: STR(892), cat: 'oneHand', hands: 1, slots: ['weapon'], emoji: '🪄', basenames: [STR(893), STR(894), STR(895)] },
  magicSword1h: { name: STR(896), cat: 'oneHand', hands: 1, slots: ['weapon'], emoji: '⚔️', basenames: [STR(897), STR(898), STR(899)] },
  greatsword2h: { name: STR(900), cat: 'twoHand', hands: 2, slots: ['weapon'], emoji: '🗡️', basenames: [STR(901), STR(902), STR(903)] },
  axe2h:        { name: STR(904),   cat: 'twoHand', hands: 2, slots: ['weapon'], emoji: '🪓', basenames: [STR(905), STR(906), STR(907)] },
  staff2h:      { name: STR(908), cat: 'twoHand', hands: 2, slots: ['weapon'], emoji: '🦯', basenames: [STR(909), STR(910), STR(911)] },
  magicSword2h: { name: STR(912), cat: 'twoHand', hands: 2, slots: ['weapon'], emoji: '⚔️', basenames: [STR(913), STR(914), STR(915)] },
  shield:       { name: STR(916),     cat: 'offHand', hands: 1, slots: ['weapon2'], emoji: '🛡️', basenames: [STR(917), STR(918), STR(919)] },
  focus:        { name: STR(920),     cat: 'offHand', hands: 1, slots: ['weapon2'], emoji: '⚜️', basenames: [STR(921), STR(922), STR(923)] },
  spellbook:    { name: STR(924),   cat: 'offHand', hands: 1, slots: ['weapon2'], emoji: '📖', basenames: [STR(925), STR(926), STR(927)] },
  orb:          { name: STR(928),   cat: 'offHand', hands: 1, slots: ['weapon2'], emoji: '🔮', basenames: [STR(928), STR(929), STR(930)] }
};
// 武器類型專屬圖示；沒有 weaponType 的舊物品由 UI 退回 SLOT_INFO 的通用圖示。
var WEAPON_TYPE_ICONS = {
  sword1h: 'equipment/icon_weapon_sword1h.png',
  dagger1h: 'equipment/icon_weapon_dagger1h.png',
  wand1h: 'equipment/icon_weapon_wand1h.png',
  magicSword1h: 'equipment/icon_weapon_magic_sword1h.png',
  greatsword2h: 'equipment/icon_weapon_greatsword2h.png',
  axe2h: 'equipment/icon_weapon_axe2h.png',
  staff2h: 'equipment/icon_weapon_staff2h.png',
  magicSword2h: 'equipment/icon_weapon_magic_sword2h.png',
  shield: 'equipment/icon_weapon_shield.png',
  focus: 'equipment/icon_weapon_focus.png',
  spellbook: 'equipment/icon_weapon_spellbook.png',
  orb: 'equipment/icon_weapon_orb.png'
};
function weaponIconForItem(it) {
  if (!it || !WEAPON_TYPES[it.weaponType]) return null;
  return WEAPON_TYPE_ICONS[it.weaponType] || null;
}
/* 裝備圖統一放 images/equipment/。以基底名的 STR 編號對應專屬圖；
   舊名稱映射保持，未列入的舊物品沿用 SLOT_INFO.icon。
   新圖來源及匯出見 tools/equipment-ui/export-equipment-art.cjs。 */
var EQUIP_NAME_ICON_BY_STR = {
  938: 'helmet_leather', 939: 'helmet_iron',
  942: 'shoulder_cloth', 943: 'shoulder_iron',
  946: 'chest_cloth', 947: 'chest_mail',
  950: 'belt_rope', 952: 'belt_chain',
  954: 'gloves_cloth', 955: 'gloves_leather',
  958: 'wrist_cloth', 959: 'wrist_leather',
  962: 'legs_cloth',
  965: 'boots_straw', 966: 'boots_leather', 967: 'boots_wind',
  968: 'ring_bronze', 969: 'ring_silver',
  971: 'amulet_wood', 972: 'amulet_silver',
  2244: 'dawnweave_helmet',
  2245: 'dawnweave_shoulder',
  2246: 'dawnweave_chest',
  2247: 'dawnweave_belt',
  2248: 'dawnweave_gloves',
  2249: 'dawnweave_wrist',
  2250: 'dawnweave_legs',
  2251: 'dawnweave_boots',
  2252: 'ivorypilgrim_helmet',
  2253: 'ivorypilgrim_shoulder',
  2254: 'ivorypilgrim_chest',
  2255: 'ivorypilgrim_belt',
  2256: 'ivorypilgrim_gloves',
  2257: 'ivorypilgrim_wrist',
  2258: 'ivorypilgrim_legs',
  2259: 'ivorypilgrim_boots',
  2260: 'amberhunt_helmet',
  2261: 'amberhunt_shoulder',
  2262: 'amberhunt_chest',
  2263: 'amberhunt_belt',
  2264: 'amberhunt_gloves',
  2265: 'amberhunt_wrist',
  2266: 'amberhunt_legs',
  2267: 'amberhunt_boots',
  2268: 'redwanderer_helmet',
  2269: 'redwanderer_shoulder',
  2270: 'redwanderer_chest',
  2271: 'redwanderer_belt',
  2272: 'redwanderer_gloves',
  2273: 'redwanderer_wrist',
  2274: 'redwanderer_legs',
  2275: 'redwanderer_boots',
  2276: 'blackoath_helmet',
  2277: 'blackoath_shoulder',
  2278: 'blackoath_chest',
  2279: 'blackoath_belt',
  2280: 'blackoath_gloves',
  2281: 'blackoath_wrist',
  2282: 'blackoath_legs',
  2283: 'blackoath_boots',
  2284: 'frostbastion_helmet',
  2285: 'frostbastion_shoulder',
  2286: 'frostbastion_chest',
  2287: 'frostbastion_belt',
  2288: 'frostbastion_gloves',
  2289: 'frostbastion_wrist',
  2290: 'frostbastion_legs',
  2291: 'frostbastion_boots',
  2292: 'ring_sunseal',
  2293: 'ring_amberleaf',
  2294: 'ring_moonpearl',
  2295: 'ring_rubyfang',
  2296: 'ring_mossknot',
  2297: 'ring_sapphiretide',
  2298: 'ring_violetcrown',
  2299: 'ring_obsidianeye',
  2300: 'amulet_dawncompass',
  2301: 'amulet_amberacorn',
  2302: 'amulet_ivorymoon',
  2303: 'amulet_rubycrest',
  2304: 'amulet_verdantkey',
  2305: 'amulet_stormvial'
};
var EQUIP_NAME_ICONS = null;
function equipNameIconForItem(it) {
  if (!it || typeof it.name !== 'string') return null;
  if (!EQUIP_NAME_ICONS) {
    EQUIP_NAME_ICONS = [];
    for (var id in EQUIP_NAME_ICON_BY_STR) EQUIP_NAME_ICONS.push([STR(+id), 'equipment/icon_' + EQUIP_NAME_ICON_BY_STR[id] + '.png']);
    EQUIP_NAME_ICONS.sort(function (a, b) { return b[0].length - a[0].length; });
  }
  for (var i = 0; i < EQUIP_NAME_ICONS.length; i++) {
    if (it.name.indexOf(EQUIP_NAME_ICONS[i][0]) >= 0) return EQUIP_NAME_ICONS[i][1];
  }
  return null;
}
/* 物品圖示檔（相對 images/）：武器類型圖 → 名稱專屬圖 → 部位通用圖；皆無回空字串。 */
function equipIconFile(it) {
  var info = it && SLOT_INFO[it.slot];
  return weaponIconForItem(it) || equipNameIconForItem(it) || (info && info.icon) || '';
}
/* 武器專屬特殊能力（預留架構，尚未實裝）：
   之後每種武器類型掛專屬能力，規劃結構 {key: {name, desc, base, ...}}（比照 GODFORGE_POOL）；
   裝備欄位 it.weaponAbility 已預留（null＝無），實際能力池與數值待設計後填入。 */
var WEAPON_ABILITY_POOL = {
  sword1h: {}, dagger1h: {}, wand1h: {}, magicSword1h: {},
  greatsword2h: {}, axe2h: {}, staff2h: {}, magicSword2h: {},
  shield: {}, focus: {}, spellbook: {}, orb: {}
};
// 取武器類型定義（非武器或未知類型回 null）
function weaponDef(it) {
  if (!it || slotTypeOf(it.slot || '') !== 'weapon') return null;
  return WEAPON_TYPES[it.weaponType] || null;
}
// 是否為雙手武器（裝上時同時佔據主手＋副手）
function isTwoHandItem(it) {
  var wd = weaponDef(it);
  return !!wd && wd.cat === 'twoHand';
}
/* 修羅亂舞（雙刀亂舞超神進化）目前是否生效。判定本體在 js/skills2.js skills2AsuraDualWield
  （讀 G＝Worker 端權威）；本檔比它早載入，因此以 typeof 取用，未載入時視為沒生效。
   override＝主執行緒以面板快照算好的值：主執行緒沒有 G，自己算一定得到「沒生效」。 */
function asuraDualWieldOn(override) {
  if (override !== undefined && override !== null) return !!override;
  return typeof skills2AsuraDualWield === 'function' && skills2AsuraDualWield();
}
// 該欄位是否被雙手武器連帶佔用（＝副手欄且主手裝著雙手武器；修羅亂舞生效時不算佔用）
function slotBlockedByTwoHand(eq, slotKey, asuraOverride) {
  if (slotKey !== 'weapon2' || !eq || !isTwoHandItem(eq.weapon)) return false;
  return !asuraDualWieldOn(asuraOverride);
}
// 物品「實例」→ 可裝入的欄位：武器依類型定義，其餘同 equipSlotsForType
function equipSlotsForItem(it, asuraOverride) {
  if (!it) return [];
  var wd = weaponDef(it);
  if (!wd) return equipSlotsForType(it.slot);
  var slots = wd.slots.slice();
  /* 修羅亂舞：雙手武器多一個可裝欄位（副手）。沒生效時維持原本的「只能主手」，
     因此卸下超神進化之後就再也裝不進副手；已經在裡面的那件會留著但不計入屬性
    （js/formula.js computeStats），資料不會遺失，重新選回來就立刻恢復。 */
  if (wd.cat === 'twoHand' && slots.indexOf('weapon2') < 0 && asuraDualWieldOn(asuraOverride)) {
    slots.push('weapon2');
  }
  return slots;
}
function inferWeaponTypeFromName(name) {
  if (!name || typeof name !== 'string') return null;
  for (var k in WEAPON_TYPES) {
    var wt = WEAPON_TYPES[k];
    if (wt.name && name.indexOf(wt.name) >= 0) return k;
    if (Array.isArray(wt.basenames)) {
      for (var i = 0; i < wt.basenames.length; i++) {
        if (name.indexOf(wt.basenames[i]) >= 0) return k;
      }
    }
  }
  return null;
}

// 舊存檔相容：武器補上類型與特殊能力預留欄位。
// preferType 可指定補的類型（存檔整理對「裝在副手欄」的舊武器傳 dagger1h，保持位置合法；其餘預設單手劍）。
function ensureWeaponMeta(it, preferType) {
  if (!it || typeof it !== 'object' || slotTypeOf(it.slot || '') !== 'weapon') return it;
  if (!WEAPON_TYPES[it.weaponType] || (it.weaponType === 'sword1h' && !preferType)) {
    var inferred = inferWeaponTypeFromName(it.name);
    if (inferred) {
      it.weaponType = inferred;
    } else if (!WEAPON_TYPES[it.weaponType]) {
      it.weaponType = WEAPON_TYPES[preferType] ? preferType : DEFAULT_WEAPON_TYPE;
    }
  }
  if (it.weaponAbility === undefined) it.weaponAbility = null;
  return it;
}
// 物品種類顯示名：副手專用武器標明副手，其餘武器用具體類型、非武器用部位名。
function itemTypeLabel(it) {
  var wd = weaponDef(it);
  if (wd) return wd.cat === 'offHand' ? STR(2579, wd.name) : wd.name;
  return (SLOT_INFO[it.slot] || {}).name || it.slot;
}

var SLOT_INFO = {
  weapon: { name: STR(931), emoji: '⚔️', icon: 'equipment/icon_weapon.png' },
  weapon2: { name: STR(16), emoji: '🗡️', icon: 'equipment/icon_weapon.png' },
  helmet: { name: STR(17), emoji: '🪖', icon: 'equipment/icon_helmet.png' },
  shoulder: { name: STR(932), emoji: '🦾', icon: 'equipment/icon_shoulder.png' },
  chest: { name: STR(18), emoji: '🛡️', icon: 'equipment/icon_chest.png' },
  belt: { name: STR(19), emoji: '🪢', icon: 'equipment/icon_belt.png' },
  gloves: { name: STR(933), emoji: '🧤', icon: 'equipment/icon_gloves.png' },
  wrist: { name: STR(934), emoji: '🦾', icon: 'equipment/icon_wrist.png' },
  legs: { name: STR(20), emoji: '👖', icon: 'equipment/icon_legs_armor.png' },
  boots: { name: STR(21), emoji: '🥾', icon: 'equipment/icon_legs.png' },
  ring: { name: STR(22), emoji: '💍', icon: 'equipment/icon_ring.png' },
  ring2: { name: STR(935), emoji: '💍', icon: 'equipment/icon_ring.png' },
  amulet: { name: STR(23), emoji: '📿', icon: 'equipment/icon_amulet.png' }
};
var SLOT_BASENAMES = {
  weapon: [STR(885), STR(886), STR(905), STR(936), STR(937)],
  helmet: [STR(2244), STR(2252), STR(2260), STR(2268), STR(2276), STR(2284)],
  shoulder: [STR(2245), STR(2253), STR(2261), STR(2269), STR(2277), STR(2285)],
  chest: [STR(2246), STR(2254), STR(2262), STR(2270), STR(2278), STR(2286)],
  belt: [STR(2247), STR(2255), STR(2263), STR(2271), STR(2279), STR(2287)],
  gloves: [STR(2248), STR(2256), STR(2264), STR(2272), STR(2280), STR(2288)],
  wrist: [STR(2249), STR(2257), STR(2265), STR(2273), STR(2281), STR(2289)],
  legs: [STR(2250), STR(2258), STR(2266), STR(2274), STR(2282), STR(2290)],
  boots: [STR(2251), STR(2259), STR(2267), STR(2275), STR(2283), STR(2291)],
  ring: [STR(2292), STR(2293), STR(2294), STR(2295), STR(2296), STR(2297), STR(2298), STR(2299)],
  amulet: [STR(2300), STR(2301), STR(2302), STR(2303), STR(2304), STR(2305)]
};
var RARITY_PREFIX = [STR(974), STR(975), STR(976), STR(977), STR(978), STR(979), STR(980), STR(981), STR(2159), STR(982), STR(983), STR(984)];
// 新舊名稱共用同一辨識規則，讀檔與品質提升時先移除既有前綴。
var RARITY_PREFIX_PATTERN = new RegExp('^(?:' + RARITY_PREFIX.join('|') + '|神鑄混沌的|混沌的|神鑄創世的|神鑄神話的|粗糙的|堅實的|精工的|奇異的|大師級|傳世的|神鑄的|創世的|普通的|精良的|稀有的|獨特的|史詩的|傳說的|神話的)');
var ACCESSORY_SLOTS = ['ring', 'amulet'];

/* ---- 神鑄系統（Divine Forge）----
   六芒星法陣放入 6 件「同品質」裝備（限傳說/神話/創世）鑄造下一品質裝備；
   失敗隨機消耗 3 件、其餘退回背包。魔塵每個 +5% 成功率，最多 6 個。 */
/* 屬性數值上限（單一來源）：computeStats 夾限、面板顯示、提示文字、apply_params 一律引用此表。
   改上限只需改這裡（或參數表「2-屬性上限」→ apply_params 寫入此表），夾限與 tip 會一起同步。 */
var STAT_CAPS = {
  // 穿透（pPen/mPen）不設上限：實際忽略防禦% 改由 penIgnorePct 的遞減曲線收斂，最高 100%（formula.js §3）。
  // 吸血／吸魔是定值（每次對敵人造成傷害固定回復的量），不設上限；與每秒回復無關（formula.js §3）。
  critRate: 0, pPen: 0, mPen: 0, cdr: 60, castSpeed: 50,
  lifesteal: 0, manaSteal: 0, blockRate: 50, blockDmgRed: 50,
  evasion: 0, tenacity: 80, ctrlRes: 80,
  ccRed: 60, moveSpeed: 50, luck: 0, hybridMutation: 60, enrageThreshold: 30,
  affixCap: 0, doubleHit: 45, stun: 30
  // 註：全局減傷上限＝GLOBAL_DMG_RED_CAP（由「2-屬性派生/全局減傷」控制）；此處不重複。
};

var PRIMARY_STAT_EFFECTS = {
  strAtk: 1,
  strDef: 0.1,
  strHpRegen: 0.03, // 生命恢復/秒每點力量
  agiCritRate: 0,
  agiCritDmg: 0.3,    // 暴擊傷害%每點敏捷
  agiAspdPct: 0,
  agiEvasion: 0.02,
  agiHit: 0.02,     // 命中率每點敏捷
  intMp: 1.5,
  intMpRegen: 0.01,
  intMatk: 1,
  intMdef: 0,
  vitHp: 5,
  vitDef: 0.5,
  vitMdef: 0.5,
  vitHpRegen: 0.06, // 生命恢復/秒每點體質
  vitMpRegen: 0.02  // 法力恢復/秒每點體質
};
// 攻防派生係數（參數表「2-屬性派生」22~25 列）：
// 攻擊 = (base + 定值 + flatMult×定值×reincBase^轉生次數 + 主屬性×係數) × (1 + 對應攻擊%)
// 防禦 = (base + 定值 + flatMult×定值×reincBase^轉生次數 + 主屬性×係數 + 體質×係數) × (1 + 共用對應攻擊%)
var DERIVED_COEF = {
  atkBase: 20, atkFlatMult: 1.2, atkReincBase: 2,
  matkBase: 16, matkFlatMult: 1.2, matkReincBase: 2,
  defBase: 3, defFlatMult: 0.5, defReincBase: 1.5,
  mdefBase: 2, mdefFlatMult: 0.5, mdefReincBase: 1.5,
  /* 以下原本是 computeStats 裡的內嵌字面值，套用參數表時靠「錨定程式碼片段」改寫
     （例如錨點 'st.base.mp = '）。那種錨點綁的是程式碼長相，任何一次重構都可能讓它
     0 命中，而套用參數只會安靜地少套幾個值。收進這裡之後錨點改綁欄位名。 */
  hpBase: 500, hpPerLevel: 30,
  mpBase: 200, mpPerLevel: 10,
  mpRegenBase: 1,
  critRateBase: 5, critDmgBase: 150,
  hitBase: 100
};
/* 升級所需經驗 = 係數 × 等級^次方 + 常數（再乘轉生倍率、加轉生基礎值）。
   參數表「1-成長經驗／升級所需經驗」的 a / b / c。 */
var XP_LEVEL_COEF = { a: 10, b: 2.6, c: 40 };
/* 等級基礎四維 = 基底 +（等級-1）× 每級增加。參數表「1-成長經驗／等級基礎四維」的 a / b。 */
var PRIMARY_STAT_GROWTH = { base: 5, perLevel: 2 };
// 連擊數係數（參數表「2-屬性派生／連擊數」：a＝觸發率 b＝暴擊 c＝攻速 d＝冷卻縮減）：
// 每次攻擊命中有 trigger% 機率追加「連擊數」次；三項有效溢出各取 max(0.01, 係數·ln(溢出%)) 後相加（formula.js comboHitsTotal）。
// critAt＝暴擊門檻（完全爆擊 100%，不在參數表）；aspdAt／cdrAt 只在 ASPD_CAP／STAT_CAPS.cdr 為 0（無上限）時當門檻。
var COMBO_HITS_COEF = { trigger: 25, crit: 0.5, aspd: 0.65, cdr: 0.8, critAt: 100, aspdAt: 5, cdrAt: 60 };
var ASPD_BASE = 0.86;
var ASPD_MIN = 0.2;
var ASPD_CAP = 5;
var BLOCK_DMG_RED_BASE = 30;
var GODFORGED_IDX = 9;                       // 神鑄創世稀有度索引
var EQUIP_SET_UNLOCK_LEVELS = [1, 1, 1]; // 第 1/2/3 套裝備的解鎖等級（system_unlock 表；預設全解鎖）
var EQUIP_SET_UNLOCK_REINCARNATIONS = [0, 0, 0]; // 第 1/2/3 套裝備的最低轉生數（預設全解鎖）
var FORGE_UNLOCK_LEVEL = 1;               // 神鑄系統解鎖等級（條件一：等級 ≥ 此值）；解鎖後永久保留
var TALENT_UNLOCK_LEVEL = 1;                  // 天堂威能解鎖等級（system_unlock 表；與轉生次數須同時滿足）
var TALENT_UNLOCK_REINCARNATION = 1;          // 天堂威能解鎖所需轉生次數（system_unlock 表）
var FORGE_UNLOCK_REINCARNATION = DIVINE_FORGE.equipUnlock; // 新版門檻統一由 game_parameters 管理
var FORGE_MIN_RARITY = 6;
var FORGE_SLOTS = 6;

/* ---- 神鑄創世專屬特效池（12 種，僅出現於神鑄創世裝備，生成時必帶 2 條）----
   stats: 直接併入 computeStats 的屬性聚合桶；無 stats 者為戰鬥觸發型
  （掛勾：resolveHit［破滅/聖佑/不朽］、doPlayerAttack［天罰/萬象汲取］、
   playerAtkCfg［神怒］）。數值公式 godPassiveValue → js/formula.js §6。 */
var GODFORGE_PASSIVE_COUNT = 2;
var GODFORGE_POOL = {
  dragonBlood: { name: '龍血', desc: '生命上限提高 {v}%', base: 25, stats: ['hpPct'] },
  godMight: { name: '神力', desc: '物理與魔法攻擊額外提高 {v}%', base: 18, stats: ['atkPct', 'matkPct'] },
  godHaste: { name: '神速', desc: '攻擊速度提高 {v}%', base: 15, stats: ['aspdPct'] },
  godSlayer: { name: '屠神', desc: '對菁英與BOSS傷害提高 {v}%', base: 30, stats: ['eliteDmg', 'bossDmg'] },
  greed: { name: '貪婪', desc: '金幣加成與掉寶率提高 {v}%', base: 25, stats: ['goldBonus', 'loot'] },
  godWall: { name: '神壁', desc: '物理與魔法防禦提高 {v}%', base: 25, stats: ['defPct', 'mdefPct'] },
  smite: { name: '天罰', desc: '攻擊時有 {v}% 機率降下神雷，造成 250% 物理攻擊的真實傷害', base: 12 },
  annihilate: { name: '破滅', desc: '暴擊時有 {v}% 機率使本次傷害翻倍', base: 15 },
  sanctuary: { name: '聖佑', desc: '受到的所有傷害降低 {v}%', base: 8 },
  undying: { name: '不朽', desc: '受到致命攻擊時有 {v}% 機率保留 1 點生命並回復 30% 最大生命（60 秒內限一次）', base: 30 },
  omniDrain: { name: '萬象汲取', desc: '每次對敵人造成傷害時，額外回復 {v} 點生命與法力', base: 5 },
  godWrath: { name: '神怒', desc: '生命低於 30% 時，造成的傷害提高 {v}%', base: 35 }
};

/* ---- 詞條池（50+ 屬性核心） ----
   base: 不受品質／等級／太古影響的基礎值, growthBase: 等級成長基礎值,
   lv: 每裝備等級成長係數, pct: 是否百分比顯示,
   weight: 出現權重, minR: 最低稀有度, slots: 限定部位（省略=全部）      */
var AFFIX_POOL = {
  atkFlat: { name: '物理攻擊', base: 4, lv: 0.15, pct: false, weight: 8, slots: ['weapon', 'helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  atkPct: { name: '物理攻擊%', base: 4, lv: 0.06, pct: true, weight: 6, slots: ['weapon', 'belt', 'gloves', 'ring', 'amulet'] },
  matkFlat: { name: '魔法攻擊', base: 4, lv: 0.15, pct: false, weight: 8, slots: ['weapon', 'helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  matkPct: { name: '魔法攻擊%', base: 4, lv: 0.06, pct: true, weight: 6, slots: ['weapon', 'belt', 'gloves', 'ring', 'amulet'] },
  hpFlat: { name: '生命值', base: 40, lv: 10, pct: false, weight: 8, slots: ['helmet', 'shoulder', 'chest', 'gloves', 'wrist', 'legs', 'boots', 'amulet'] },
  hpPct: { name: '生命值%', base: 3, lv: 0.03, pct: true, weight: 6, slots: ['helmet', 'shoulder', 'chest', 'gloves', 'wrist', 'legs', 'boots', 'amulet'] },
  hpRegen: { name: '生命恢復/秒', base: 2, lv: 0.2, pct: false, weight: 5, slots: ['helmet', 'shoulder', 'chest', 'gloves', 'wrist', 'legs', 'boots', 'amulet'] },
  mpFlat: { name: '法力值', base: 12, lv: 4, pct: false, weight: 5, slots: ['helmet', 'shoulder', 'chest', 'gloves', 'wrist', 'legs', 'boots', 'amulet'] },
  mpRegen: { name: '法力恢復/秒', base: 1, lv: 0.01, pct: false, weight: 4, slots: ['helmet', 'shoulder', 'chest', 'gloves', 'wrist', 'legs', 'boots', 'amulet'] },
  str: { name: '力量', base: 3, lv: 1, pct: false, weight: 8, slots: ['weapon', 'helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  agi: { name: '敏捷', base: 3, lv: 1, pct: false, weight: 8, slots: ['weapon', 'helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  int: { name: '智力', base: 3, lv: 1, pct: false, weight: 8, slots: ['weapon', 'helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  vit: { name: '體質', base: 3, lv: 1, pct: false, weight: 8, slots: ['weapon', 'helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  defFlat: { name: '物理防禦', base: 2, lv: 0.75, pct: false, weight: 9, slots: ['helmet', 'shoulder', 'chest', 'gloves', 'wrist', 'legs', 'boots', 'amulet'] },
  defPct: { name: '物理防禦%', base: 2, lv: 0.07, pct: true, weight: 6, slots: ['helmet', 'shoulder', 'chest', 'gloves', 'wrist', 'legs', 'boots', 'amulet'] },
  mdefFlat: { name: '魔法防禦', base: 2, lv: 0.75, pct: false, weight: 9, slots: ['helmet', 'shoulder', 'chest', 'gloves', 'wrist', 'legs', 'boots', 'amulet'] },
  mdefPct: { name: '魔法防禦%', base: 2, lv: 0.07, pct: true, weight: 6, slots: ['helmet', 'shoulder', 'chest', 'gloves', 'wrist', 'legs', 'boots', 'amulet'] },
  globalDmgRed: { name: '全局減傷', base: 3, lv: 0.5, pct: false, weight: 9, minR: 4, slots: ['helmet', 'shoulder', 'chest', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  normalDmgRed: { name: '普通敵人傷害抗性', base: 30, lv: 1, pct: false, weight: 9, minR: 4, slots: ['shoulder', 'chest', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  eliteDmgRed: { name: '菁英傷害抗性', base: 30, lv: 1, pct: false, weight: 9, minR: 4, slots: ['shoulder', 'chest', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  bossDmgRed: { name: 'BOSS傷害抗性', base: 30, lv: 1, pct: false, weight: 9, minR: 4, slots: ['shoulder', 'chest', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  aspd: { name: '攻擊速度%', base: 2, lv: 0.15, pct: true, weight: 6, slots: ['weapon', 'gloves', 'ring', 'amulet'] },
  critRate: { name: '暴擊率%', base: 1, lv: 0.02, pct: true, weight: 6, slots: ['weapon', 'belt', 'ring', 'amulet'] },
  critDmg: { name: '暴擊傷害%', base: 5, lv: 0.2, pct: true, weight: 5, slots: ['weapon', 'belt', 'ring', 'amulet'] },
  pPen: { name: '物理穿透%', base: 20, lv: 0.03, pct: true, weight: 4, minR: 4, slots: ['weapon', 'gloves', 'wrist', 'ring', 'amulet'] },
  mPen: { name: '魔法穿透%', base: 20, lv: 0.03, pct: true, weight: 4, minR: 4, slots: ['weapon', 'gloves', 'wrist', 'ring', 'amulet'] },
  hit: { name: '命中率%', base: 3, lv: 0.03, pct: true, weight: 5, minR: 4, slots: ['helmet', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  cdr: { name: '冷卻縮減%', base: 0.5, lv: 0.0025, pct: true, weight: 3, minR: 4, slots: ['helmet', 'belt', 'ring', 'amulet'] },
  castSpeed: { name: '施法速度%', base: 3, lv: 0.036, pct: true, weight: 4, slots: ['all_lock'] },
  lifesteal: { name: '吸血', base: 3, lv: 0.08, pct: false, weight: 4, minR: 4, slots: ['chest', 'wrist', 'legs', 'ring', 'amulet'] },
  manaSteal: { name: '吸魔', base: 1, lv: 0.03, pct: false, weight: 3, minR: 4, slots: ['chest', 'wrist', 'legs', 'ring', 'amulet'] },
  eliteDmg: { name: '對菁英傷害%', base: 2, lv: 0.03, pct: true, weight: 4, minR: 3, slots: ['weapon', 'helmet', 'shoulder', 'ring', 'amulet'] },
  bossDmg: { name: '對BOSS傷害%', base: 2, lv: 0.03, pct: true, weight: 4, minR: 3, slots: ['weapon', 'helmet', 'shoulder', 'ring', 'amulet'] },
  normalDmg: { name: '對普通敵人傷害%', base: 2, lv: 0.03, pct: true, weight: 7, minR: 3, slots: ['weapon', 'helmet', 'shoulder', 'ring', 'amulet'] },
  dmgVsFire: { name: '對火屬性敵人傷害%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'ring', 'amulet'] },
  dmgVsIce: { name: '對冰屬性敵人傷害%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'ring', 'amulet'] },
  dmgVsLightning: { name: '對雷屬性敵人傷害%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'ring', 'amulet'] },
  dmgVsPoison: { name: '對毒屬性敵人傷害%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'ring', 'amulet'] },
  dmgVsLight: { name: '對聖屬性敵人傷害%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'ring', 'amulet'] },
  dmgVsDark: { name: '對暗屬性敵人傷害%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'ring', 'amulet'] },
  dmgVsEarth: { name: '對地屬性敵人傷害%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'ring', 'amulet'] },
  dmgVsWind: { name: '對風屬性敵人傷害%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'ring', 'amulet'] },
  elemDmgFire: { name: '火屬性傷害提升%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'belt', 'gloves', 'wrist', 'ring', 'amulet'] },
  elemDmgIce: { name: '冰屬性傷害提升%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'belt', 'gloves', 'wrist', 'ring', 'amulet'] },
  elemDmgLightning: { name: '雷屬性傷害提升%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'belt', 'gloves', 'wrist', 'ring', 'amulet'] },
  elemDmgPoison: { name: '毒屬性傷害提升%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'belt', 'gloves', 'wrist', 'ring', 'amulet'] },
  elemDmgLight: { name: '聖屬性傷害提升%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'belt', 'gloves', 'wrist', 'ring', 'amulet'] },
  elemDmgDark: { name: '暗屬性傷害提升%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'belt', 'gloves', 'wrist', 'ring', 'amulet'] },
  elemDmgEarth: { name: '地屬性傷害提升%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'belt', 'gloves', 'wrist', 'ring', 'amulet'] },
  elemDmgWind: { name: '風屬性傷害提升%', base: 5, lv: 0.03, pct: true, weight: 3, minR: 3, slots: ['weapon', 'belt', 'gloves', 'wrist', 'ring', 'amulet'] },
  aoeDmg: { name: '範圍傷害%', base: 2, lv: 0.01, pct: true, weight: 4, minR: 4, slots: ['weapon', 'belt', 'ring', 'amulet'] },
  blockRate: { name: '格擋率%', base: 1, lv: 0.02, pct: true, weight: 4, minR: 4, slots: ['weapon', 'shoulder', 'chest', 'gloves', 'wrist', 'legs', 'amulet'] },
  blockDmgRed: { name: '格擋減傷%', base: 4, lv: 0.06, pct: true, weight: 3, minR: 4, slots: ['shoulder', 'chest', 'gloves', 'wrist', 'legs', 'amulet'] },
  evasion: { name: '閃避率%', base: 2, lv: 0.02, pct: true, weight: 4, minR: 4, slots: ['helmet', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  tenacity: { name: '韌性%', base: 4, lv: 0.08, pct: true, weight: 3, minR: 4, slots: ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  shieldEff: { name: '護盾效率%', base: 4, lv: 0.01, pct: true, weight: 2, slots: ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  pRes: { name: '物理抗性%', base: 30, lv: 0.3, pct: true, weight: 3, slots: ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  mRes: { name: '魔法抗性%', base: 30, lv: 0.3, pct: true, weight: 3, slots: ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  resFire: { name: '火焰抗性%', base: 30, lv: 0.5, pct: true, weight: 3, slots: ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  resIce: { name: '冰霜抗性%', base: 30, lv: 0.5, pct: true, weight: 3, slots: ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  resLightning: { name: '雷電抗性%', base: 30, lv: 0.5, pct: true, weight: 3, slots: ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  resPoison: { name: '劇毒抗性%', base: 30, lv: 0.5, pct: true, weight: 3, slots: ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  resLight: { name: '聖光抗性%', base: 30, lv: 0.5, pct: true, weight: 3, slots: ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  resDark: { name: '暗影抗性%', base: 30, lv: 0.5, pct: true, weight: 3, slots: ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  resEarth: { name: '大地抗性%', base: 30, lv: 0.5, pct: true, weight: 3, slots: ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  resWind: { name: '疾風抗性%', base: 30, lv: 0.5, pct: true, weight: 3, slots: ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  resAll: { name: '全屬性抗性%', base: 15, lv: 0.12, pct: true, weight: 3, minR: 4, slots: ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  ccRed: { name: '控制時間縮減%', base: 10, lv: 0.05, pct: true, weight: 3, minR: 4, slots: ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'] },
  moveSpeed: { name: '移動速度%', base: 3, lv: 0.036, pct: true, weight: 4, slots: ['all_lock'] },
  loot: { name: '掉寶率%', base: 2, lv: 0.02, pct: true, weight: 4, minR: 5, slots: ['ring', 'amulet'] },
  xpBonus: { name: '經驗加成%', base: 2, lv: 0.004, pct: true, weight: 4, minR: 5, slots: ['ring', 'amulet'] },
  goldBonus: { name: '金幣加成%', base: 2, lv: 0.045, pct: true, weight: 4, minR: 4, slots: ['ring', 'amulet'] },
  luck: { name: '幸運值', base: 3, lv: 0.5, pct: false, weight: 3, minR: 5, slots: ['helmet', 'ring', 'amulet'] },
  enhanceSuccess: { name: '強化成功率%', base: 3, lv: 0.02, pct: true, weight: 3, minR: 5, slots: ['ring', 'amulet'] },
  decomposeYield: { name: '分解高產率%', base: 3, lv: 0.045, pct: true, weight: 3, slots: ['all_lock'] },
  hybridMutation: { name: '合成變異率%', base: 2.5, lv: 0.03, pct: true, weight: 2, slots: ['all_lock'] },
  enrageThreshold: { name: '狂暴閾值+', base: 2, lv: 0.16, pct: false, weight: 2, slots: ['all_lock'] },
  affixCap: { name: '詞條上限率%', base: 3, lv: 0.06, pct: true, weight: 2, minR: 5, slots: ['ring', 'amulet'] },
  gemEff: { name: '寶石鑲嵌效率%', base: 2, lv: 0.03, pct: true, weight: 2, minR: 5, slots: ['ring', 'amulet'] }
};

// ---- 詞條顯示分類（裝備詳情/滑過提示分色用；未列入者一律視為 util 功能類） ----
function affixIsAllLocked(key) {
  var def = AFFIX_POOL[key];
  if (!def || def.slots === undefined || def.slots === null) return false;
  if (def.slots === 'all_lock') return true;
  return Array.isArray(def.slots) && def.slots.indexOf('all_lock') >= 0;
}

function statPanelRowIsAllLocked(row) {
  if (!row) return false;
  if (row.affixKey) return affixIsAllLocked(row.affixKey);
  var label = String(row[0] || '').replace(/%/g, '').replace(/\s/g, '');
  for (var key in AFFIX_POOL) {
    if (!affixIsAllLocked(key)) continue;
    var name = String(AFFIX_POOL[key].name || '').replace(/%/g, '').replace(/\s/g, '');
    if (name && label.indexOf(name) >= 0) return true;
  }
  return false;
}

/* ---- 等級門檻詞條（2026-10-05）----
   「等級 ≤ level 時不出現」的詞條清單；每一組＝一個等級＋一串詞條鍵（AFFIX_POOL 的鍵）。
   唯一來源是參數表 game_parameters「6-裝備／等級前不出現的屬性」（a/b 為第一組、c/d 為第二組…，
   由 tools/apply_params.cjs 整段重建），這裡的字面值只是預設值。

   判斷基準依場合不同——
     裝備掉落、洗煉（item.js）、詞條池提示 → 裝備等級 it.level（裝備等級是 1/50/100… 的分段值）
     角色屬性面板（ui.js renderAttrPanel）   → 角色等級 player.level
   只擋「新出現」與「面板顯示」：已經在裝備上的詞條照常計入屬性（formula.js 不看這張表），
   所以舊存檔不會因為調這張表而掉屬性。同一個鍵出現在多組時取最高的等級。 */
var AFFIX_LEVEL_GATES = [
  { level: 200, keys: ['elemDmgFire', 'elemDmgIce', 'elemDmgLightning', 'elemDmgPoison', 'elemDmgLight', 'elemDmgDark', 'elemDmgEarth', 'elemDmgWind', 'resFire', 'resIce', 'resLightning', 'resPoison', 'resLight', 'resDark', 'resEarth', 'resWind', 'resAll'] }
];

var _affixGateCache = { src: null, map: null };
// 詞條鍵 → 門檻等級（沒有門檻的鍵不在表內）。以 AFFIX_LEVEL_GATES 的參考當快取鍵，整張表被換掉時自動重建。
function affixGateMap() {
  if (_affixGateCache.src === AFFIX_LEVEL_GATES) return _affixGateCache.map;
  var map = {};
  (AFFIX_LEVEL_GATES || []).forEach(function (g) {
    var lv = Number(g && g.level);
    if (!isFinite(lv) || lv <= 0 || !g.keys) return;
    g.keys.forEach(function (k) { if (!(map[k] >= lv)) map[k] = lv; });
  });
  _affixGateCache = { src: AFFIX_LEVEL_GATES, map: map };
  return map;
}
// 這個詞條在 level 級（含）以前不出現；0＝沒有門檻
function affixGateLevel(key) { return affixGateMap()[key] || 0; }
// level 不是有限數字（呼叫端沒有等級可比）一律視為可出現，不擋
function affixAvailableAtLevel(key, level) {
  var gate = affixGateLevel(key);
  if (!(gate > 0)) return true;
  var lv = Number(level);
  return !isFinite(lv) || lv > gate;
}

/* ---- 等級／轉生數門檻的統一判斷（2026-10-30 規則）----
   1 轉 1 級 ≈ 0 轉 1000 級（等級上限），所以進度是「先比轉生數、轉生數相同才比等級」：
     · 只寫等級的門檻（轉生數 0）＝指 0 轉那一輪的 XXX 級，只要轉生過（≥1 轉）就視為已超過、解除限制。
     · 只寫轉生數的門檻（等級 1）＝指到達該轉生數即可，不必再等級。
     · 兩者都寫＝「第 N 轉的 L 級」，轉生數更高者一律放行。
   與 skills2.js sgTierUnlockedBy 是同一套比法；新增任何等級／轉生門檻都走這支，不要自己寫 && 兩條件。
   level 不是有限數字且轉生數相同時回 false（與舊寫法 Number(level) >= x 的行為一致）。 */
function progressReached(level, reincarnations, needLevel, needReincarnations) {
  var rc = Math.max(0, Math.floor(Number(reincarnations) || 0));
  var need = Math.max(0, Math.floor(Number(needReincarnations) || 0));
  if (rc !== need) return rc > need;
  return Number(level) >= (Number(needLevel) || 0);
}
/* 解鎖門檻的純顯示文字：0轉只列等級，正轉數的1級門檻只列轉數。 */
function progressRequirementText(level, reincarnations) {
  var lv = Math.max(1, Math.floor(Number(level) || 1));
  var rc = Math.max(0, Math.floor(Number(reincarnations) || 0));
  if (!rc) return STR(680, lv, '');
  if (lv <= 1) return STR(679, rc);
  return STR(680, STR(679, rc) + ' ' + lv, '');
}
/* 換算成「0 轉等級」：給只認等級的規則（詞條門檻、保底窗口）用。
   轉生過（≥1 轉）一律大於可轉生等級，等於已越過所有 0 轉等級門檻；0 轉時原樣回傳（含 NaN，維持「不擋」）。 */
function zeroRebirthLevel(level, reincarnations) {
  var rc = Math.max(0, Math.floor(Number(reincarnations) || 0));
  if (rc < 1) return Number(level);
  var lv = Number(level);
  return REINCARNATION_LEVEL + (isFinite(lv) ? Math.max(1, lv) : 1);
}

/* 屬性面板的一列對應哪一條「有門檻」的詞條（沒有則 null）。
   列名是「🔥 火屬性傷害提升」這種帶 emoji 的字串，與 statPanelRowIsAllLocked 同樣用詞條名稱做包含比對；
   只比對有門檻的鍵，並把結果記在列上（跟著 AFFIX_LEVEL_GATES 換表時失效重算）。 */
function statPanelRowGateKey(row) {
  if (!row) return null;
  if (row._gateSrc === AFFIX_LEVEL_GATES) return row._gateKey;
  var label = String(row[0] || '').replace(/<[^>]+>/g, '').replace(/%/g, '').replace(/\s/g, '');
  var found = null, map = affixGateMap();
  for (var key in map) {
    var def = AFFIX_POOL[key];
    var name = def ? String(def.name || '').replace(/%/g, '').replace(/\s/g, '') : '';
    if (name && label.indexOf(name) >= 0) { found = key; break; }
  }
  row._gateSrc = AFFIX_LEVEL_GATES;
  row._gateKey = found;
  return found;
}
function statPanelRowHiddenAtLevel(row, level) {
  var key = statPanelRowGateKey(row);
  return !!key && !affixAvailableAtLevel(key, level);
}

var AFFIX_CATS = {
  base: ['hpFlat', 'hpPct', 'hpRegen', 'mpFlat', 'mpRegen', 'str', 'agi', 'int', 'vit'],
  off: ['atkFlat', 'atkPct', 'matkFlat', 'matkPct', 'aspd', 'critRate', 'critDmg', 'pPen', 'mPen',
    'hit', 'cdr', 'castSpeed', 'lifesteal', 'manaSteal', 'eliteDmg', 'bossDmg', 'normalDmg', 'aoeDmg'],
  def: ['defFlat', 'defPct', 'mdefFlat', 'mdefPct', 'globalDmgRed', 'normalDmgRed', 'eliteDmgRed', 'bossDmgRed', 'blockRate', 'blockDmgRed', 'evasion',
    'tenacity', 'shieldEff', 'pRes', 'mRes', 'resFire', 'resIce', 'resLightning',
    'resPoison', 'resLight', 'resDark', 'resEarth', 'resWind', 'resAll', 'ccRed']
};
var AFFIX_CAT_LOOKUP = (function () {
  var m = {};
  for (var c in AFFIX_CATS) {
    for (var i = 0; i < AFFIX_CATS[c].length; i++) m[AFFIX_CATS[c][i]] = c;
  }
  return m;
})();
function affixCat(key) { return AFFIX_CAT_LOOKUP[key] || 'util'; }

// ---- 傳奇特效（傳說級以上） ----
// 附檔《神力之巔_記事錄.xlsx》「傳奇特效」為企劃來源。
// weaponTypes 限定可出現的武器類型；relatedSkill 指向新版技能群組 id（js/skills2.js SKILLS2 的鍵），修改該技能。
// fx 僅存 JSON 安全的數值規格，執行邏輯集中於 js/legendary.js。
var PASSIVE_POOL = {
  sunder: { name: '破甲', desc: '攻擊時忽略目標 {v}% 防禦', base: 10, perR: 0 },
  thorns: { name: '反震', desc: '受擊時對敵人造成自身 {v}% 最大生命的傷害', base: 5, perR: 0 },
  doubleHit: { name: '連擊', desc: '攻擊時有 {v}% 機率再次攻擊', base: 10, perR: 0 },
  stun: { name: '暈眩', desc: '攻擊時有 {v}% 機率暈眩敵人 1 秒', base: 6, perR: 0 },
  slowHit: { name: '減速', desc: '攻擊時有 {v}% 機率使敵人攻速降低 30%，持續 3 秒', base: 12, perR: 0 },
  trueDmg: { name: '真傷', desc: '每次攻擊附加 {v}% 攻擊力的真實傷害', base: 6, perR: 0 },
  soulEater: { name: '吸魂', desc: '擊殺敵人時回復 {v}% 最大生命', base: 5, perR: 0 },
  mountainSunderer: { name: '崩山裂地者', desc: '當你對敵人造成暈眩或緩速效果時，該效果持續時間 +100%，且對處於該狀態的敵人造成的傷害提高 300%。', base: 0, perR: 0, legendary: true, fx: { controlDurationMult: 2, controlledTargetDamagePct: 300 } },
  shadowTracker: { name: '影襲追蹤者', desc: '每隔 12 秒自動向敵人射出 3 枚飛刀，每枚造成 150% 物理傷害；飛刀技能傷害 +25%。', base: 0, perR: 0, legendary: true, type: 'phys', fx: { autoKnives: { sec: 12, count: 3, powerPct: 150 }, knifeSkillDmgPct: 25 } },
  whirlwindStab: { name: '旋風之刺', desc: '裝備兩把單手匕首時攻速額外提高 50%；每使用 20 次普攻後打出 3 連擊，每擊造成 120% 物理傷害。', base: 0, perR: 0, legendary: true, type: 'phys', fx: { dualDaggerAspdPct: 50, basicAttackThreshold: 20, flurryHits: 3, flurryPowerPct: 120 } },
  doomProphet: { name: '末日預言者', desc: '沒有生命護盾時傷害提高 50%；生命值每降低 10%，傷害再提高 10%。', base: 0, perR: 0, legendary: true, fx: { noShieldDamagePct: 50, missingHpStepPct: 10, damagePerStepPct: 10 } },
  berserkBloodAxe: { name: '狂暴血斧', desc: '擊殺敵人時獲得「狂暴」：攻速與攻擊提高 3%，持續 6 秒，最多疊加 20 層。', base: 0, perR: 0, legendary: true, fx: { onKillBuff: { atkPct: 3, aspdPct: 3, dur: 6, maxStacks: 20 } } },
  unyieldingGuard: { name: '不屈護衛', desc: '格擋減傷率額外 +5%，且可突破格擋減傷率的上限。', base: 0, perR: 0, legendary: true, fx: { blockDmgRedExtra: 5 } },
  thunderShock: { name: '雷霆之震', desc: '受到傷害時有 20% 機率對攻擊你的敵人反射 200% 雷電傷害。', base: 0, perR: 0, legendary: true, type: 'lightning', fx: { onHurtReflect: { chance: 20, powerPct: 200, elem: 'lightning' } } },
  burningLaw: { name: '燃燒法則', desc: '燃燒持續傷害每次作用時有 25% 機率將剩餘的作用次數立即用盡，且燃燒傷害提高 30%。', base: 0, perR: 0, legendary: true, type: 'fire', fx: { burnExhaustChance: 25, burnDamagePct: 30 } },
  fireSpiritShield: { name: '火靈盾', desc: '身體永久被火焰包覆，每秒損失 1% 最大生命；攻擊你的敵人持續受到 20% 火焰灼燒傷害，最多疊加 10 層。', base: 0, perR: 0, legendary: true, type: 'fire', fx: { selfHpDrainPctPerSec: 1, retaliateBurnPct: 20, maxStacks: 10 } },
  magicLightShield: { name: '魔法光盾', desc: '生命值低於 50% 時產生相當於最大生命的光盾；光盾期間受到的傷害降低 35%，持續 5 秒；內建冷卻 20 秒。', base: 0, perR: 0, legendary: true, type: 'light', fx: { lowHpThresholdPct: 50, shieldHpPct: 100, dmgRedPct: 35, dur: 5, cooldownSec: 20 } },
  lightCollision: { name: '光之碰撞', desc: '每隔 4 秒自動發射追蹤光彈尋找最近的目標，造成 250% 聖屬性傷害。', base: 0, perR: 0, legendary: true, type: 'light', fx: { autoProjectile: { sec: 4, powerPct: 250, elem: 'light' } } },
  ghostLamp: { name: '幽冥神燈', desc: '召喚 2 個擁有你 20% 生命與攻擊力的鬼娃衝向敵人；敵人優先攻擊鬼娃，鬼娃死亡時對所有敵人造成 300% 暗影傷害。', base: 0, perR: 0, legendary: true, type: 'dark', fx: { summons: { count: 2, hpPct: 20, atkPct: 20, explosionPct: 300, elem: 'dark', taunt: true } } },
  magicRecoil: { name: '魔法反震', desc: '反震敵人時消耗 10 點魔力，且該次反震傷害提高 100%。', base: 0, perR: 0, legendary: true, fx: { thornsManaCost: 10, thornsDamagePct: 100 } },
  thunderMark: { name: '雷紋刻印', desc: '雷電技能命中時有 10% 機率留下雷紋刻印，使敵人受到的雷電傷害提高 35%，持續 6 秒。', base: 0, perR: 0, legendary: true, type: 'lightning', fx: { onLightningSkillHit: { chance: 10, vulnPct: 35, dur: 6 } } },
  iceSpikeBurst: { name: '冰霜尖刺', desc: '寒冰技能命中時有 10% 機率產生冰爆，對敵人造成 200% 寒冰傷害。', base: 0, perR: 0, legendary: true, type: 'ice', fx: { onIceSkillHit: { chance: 10, powerPct: 200, elem: 'ice' } } },
  heavenlyVow: { name: '天譴之誓', desc: '每 6 秒隨機讓 1 個冷卻中的技能立即冷卻完畢，且該技能下一次施放的傷害提高 50%。', base: 0, perR: 0, legendary: true, fx: { sec: 6, nextCastDmgPct: 50 } },
  godfallMeteor: { name: '神落天殞', desc: '隕石類技能傷害 +25%。', base: 0, perR: 0, legendary: true, type: 'fire', fx: { meteorDmgPct: 25 } },
  stormAndThunder: { name: '風起雷落', desc: '風系與雷系傷害加成較高者，可額外獲得較低者 25% 的屬性傷害加成。', base: 0, perR: 0, legendary: true, type: 'wind', fx: { shareFromLowerPct: 25 } },
  elementHeart: { name: '元素之心', desc: '所有元素抗性 -50%，但所有屬性傷害加成額外提高 35%。', base: 0, perR: 0, legendary: true, fx: { elemResMult: 0.5, elemDmgUpPct: 35 } },
  deadTime: { name: '亡者時間', desc: '範圍 40 米內的敵人死亡，都會使你的物理技能冷卻時間 -0.05 秒。', base: 0, perR: 0, legendary: true, type: 'phys', fx: { rangeM: 40, physCdrSec: 0.05 } },
  knifeChain: { name: '連鎖', desc: '每把飛刀有 25% 機率再彈射 2 次。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'knife', fx: { knifeBounceProc: { chance: 25, count: 2 } } },
  knifeSplitter: { name: '分裂者', desc: '飛刀殺死敵人時會分裂出 2 把小型飛刀，每把造成 50% 傷害，且可彈射 2 次。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'knife', fx: { knifeSplit: { count: 2, pct: 50, bounces: 2 } } },
  knifeExecutioner: { name: '處刑者', desc: '飛刀會優先在生命值最高的目標間彈射，且對其造成的傷害 +30%。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'knife', fx: { knifeExecutor: { pct: 30 } } },
  knifeShadowblade: { name: '影刃', desc: '射出的飛刀數量 +2 把。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'knife', fx: { knifeCountAdd: 2 } },
  knifeWaltzblade: { name: '輪舞刃', desc: '射出的第 1 把飛刀不再彈射，改為圍繞在你周圍 10 米處旋轉，對路徑上的所有敵人造成傷害，持續 5 秒。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'knife', fx: { knifeOrbit: { m: 10, sec: 5 } } },
  piercingFocus: { name: '凝鋒穿刺', desc: '突刺的長度 +30%、寬度 -15%，且造成的傷害 +30%。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'thrust', fx: { thrustLenPct: 30, thrustWidthPct: -15, skillDamagePct: 30 } },
  thousandWounds: { name: '千瘡百孔', desc: '每次突刺命中使敵人受到的突刺傷害 +4%，持續 5 秒，最多疊加 10 層。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'thrust', fx: { thrustVuln: { pct: 4, dur: 5, maxStacks: 10 } } },
  sunpiercerLance: { name: '貫日之刺', desc: '突刺有 25% 機率使敵人重傷，使其受到的傷害 +20%，持續 5 秒。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'thrust', fx: { thrustWound: { chance: 25, pct: 20, dur: 5 } } },
  thunderStab: { name: '迅雷穿刺', desc: '每次突刺擊中敵人時有 15% 機率附加 1 道落雷。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'thrust', fx: { thrustThunder: { chance: 15, powerPct: 200, label: '迅雷穿刺' } } },
  heartrendBleed: { name: '穿心裂血', desc: '突刺會附加流血，每 0.5 秒造成 50% 物理傷害，持續 5 秒。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'thrust', fx: { thrustDot: { tickPowerPct: 50, tickSec: 0.5, dur: 5 } } },
  chainSpin: { name: '連環迴旋', desc: '迴旋斬的斬擊次數 +2 次。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'cleave', fx: { cleaveSlashAdd: 2 } },
  galeBladeDance: { name: '旋風劍舞', desc: '迴旋斬命中時有 25% 機率產生 1 道風刃，造成 100% 風系傷害。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'cleave', fx: { cleaveWindBlade: { chance: 25, powerPct: 100 } } },
  skyrendSlash: { name: '裂空飛斬', desc: '迴旋斬的斬擊會向外飛出 60 米，命中路徑上的敵人。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'cleave', fx: { cleaveFlyM: 60 } },
  exploitWeakness: { name: '乘虛之斬', desc: '迴旋斬對暈眩中的敵人造成額外的 50% 傷害。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'cleave', fx: { cleaveStunnedDmgPct: 50 } },
  gatheringVortex: { name: '聚敵旋渦', desc: '迴旋斬會將 36 米內的 2 個敵人拉近至身邊 10 米範圍內。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'cleave', fx: { cleavePull: { m: 36, toM: 10, count: 2 } } },
  galeWhirlwind: { name: '風捲殘雲', desc: '疾風斬命中時有 25% 機率在目標處形成 1 道真空斬，對周圍 6 米內的敵人造成 100% 風系傷害。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'gale', fx: { galeVacuum: { chance: 25, pct: 100, m: 6 } } },
  galeExecute: { name: '斬殺', desc: '疾風斬有 20% 機率可立即殺死生命值 10% 以下的非 BOSS 敵人。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'gale', fx: { galeExecute: { chance: 20, hpPct: 10 } } },
  galeTwinShadow: { name: '雙影', desc: '疾風斬命中時有 50% 機率額外對附近 1 個敵人造成 50% 傷害。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'gale', fx: { galeTwin: { chance: 50, pct: 50, m: 10 } } },
  galeWindwalker: { name: '風行者', desc: '疾風斬命中時附加風切狀態：移動速度 -80%、命中率 -50%，且每 0.5 秒受到 50% 風系傷害，持續 4 秒。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'gale', fx: { galeWindRend: { cutPct: 50 } } },
  galeGodspeed: { name: '神速斬', desc: '疾風斬每次命中時，疾風斬的冷卻時間 -0.05 秒。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'gale', fx: { galeCdrSec: 0.05 } },
  bloodPoisonBurst: { name: '毒爆', desc: '血刃斬造成中毒的敵人死亡後留下一灘毒霧，對範圍 6 米內的敵人每 0.5 秒造成 50% 中毒傷害，持續 3 秒。', base: 0, perR: 0, legendary: true, type: 'poison', relatedSkill: 'bloodblade', fx: { bloodPoisonMist: { m: 6, pct: 50, sec: 3, gap: 0.5 } } },
  bloodVenomRite: { name: '毒血祭', desc: '血刃斬的中毒每感染 1 個敵人就使自身生命值 -0.5%，但造成的中毒與流血傷害提高 50%。', base: 0, perR: 0, legendary: true, type: 'poison', relatedSkill: 'bloodblade', fx: { bloodVenomRite: { hpPct: 0.5, pct: 50 } } },
  bloodMist: { name: '血霧', desc: '血刃斬造成流血的敵人死亡後留下一灘血霧，血霧內的敵人每次受傷都回復你 0.1% 生命值，持續 4 秒。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'bloodblade', fx: { bloodMistField: { m: 6, healPct: 0.1, sec: 4 } } },
  bloodShadow: { name: '血影', desc: '血刃斬有 35% 機率揮出第 2 斬。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'bloodblade', fx: { bloodSecondSlash: { chance: 35 } } },
  bloodCleaver: { name: '切割', desc: '血刃斬的斬擊傷害 +100%。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'bloodblade', fx: { bloodSlashPct: 100 } },
  danceFrenzy: { name: '狂舞', desc: '暴風之舞持續期間，每施放 1 次雙刀亂舞就使下一次的施放間隔縮短 6%。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'dualdance', fx: { danceStormGap: { pct: 6 } } },
  danceBerserker: { name: '狂戰士', desc: '鐵血之舞造成的自身生命損失 -25%，且造成的傷害 +25%。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'dualdance', fx: { danceIronAmp: { pct: 25, reducePct: 25 } } },
  danceUnyielding: { name: '不屈之誓', desc: '暴風之舞持續期間你的死亡延後 8 秒才生效，且這 8 秒內你的傷害提高 50%。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'dualdance', fx: { danceDeathDefer: { sec: 8, pct: 50 } } },
  danceThousandCuts: { name: '殺千刀', desc: '雙刀亂舞每殺死 1 個敵人就使暴風之舞的持續時間 +0.2 秒。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'dualdance', fx: { danceStormKill: { sec: 0.2 } } },
  danceTwinBlades: { name: '雙生刃', desc: '雙刀亂舞的擊中目標數量 +2 個。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'dualdance', fx: { danceTargetAdd: { count: 2 } } },
  counterOath: { name: '堅韌誓言', desc: '反擊 200 次後獲得無敵狀態，持續 3 秒。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'counter', fx: { counterOath: { count: 200, sec: 3 } } },
  counterWrath: { name: '怒火', desc: '反擊 100 次後獲得怒火狀態，造成的傷害提高 30%，持續 4 秒。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'counter', fx: { counterWrath: { count: 100, pct: 30, sec: 4 } } },
  counterPerfect: { name: '完美姿態', desc: '每次反擊有 5% 機率造成完美反擊，該次反擊傷害提高 500%。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'counter', fx: { counterPerfect: { chance: 5, pct: 500 } } },
  counterBloodPay: { name: '以血還血', desc: '每次反擊損失自身 0.25% 生命值，但反擊傷害提高 100%。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'counter', fx: { counterBloodPay: { hpPct: 0.25, pct: 100 } } },
  counterWindBody: { name: '風之體', desc: '反擊有 20% 機率附加 1 顆火球射向目標，造成 100% 普攻傷害的火焰傷害。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'counter', fx: { counterFireball: { chance: 20, powerPct: 100 } } },
  rageValor: { name: '英勇氣概', desc: '嗜血狂怒的攻速額外 +30%（與本體同為突破上限的乘算）。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'bloodrage', fx: { rageAspdPct: 30 } },
  rageBurnBlood: { name: '燃血', desc: '血飲術每造成 1 次自身生命損失就使你造成的傷害 +1%，最多疊 50 層，持續 4 秒。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'bloodrage', fx: { rageBurnBlood: { pct: 1, maxStacks: 50, sec: 4 } } },
  rageBloodDebt: { name: '血債償還', desc: '血飲術造成的自身生命損失降低 25%。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'bloodrage', fx: { rageSelfCut: { reducePct: 25 } } },
  rageZealot: { name: '狂熱者', desc: '每 0.5 連擊數使狂血盛宴的傷害加成再提高 10%。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'bloodrage', fx: { rageZealotPct: 20 } },
  rageSlaughterer: { name: '屠戮者', desc: '狂怒期間每殺死 1 個敵人使嗜血反震的效果提高 5%，最多疊 10 層，持續 4 秒。', base: 0, perR: 0, legendary: true, type: 'phys', relatedSkill: 'bloodrage', fx: { rageThornsStack: { pct: 5, maxStacks: 10, sec: 4 } } },
  fireballBeadShot: { name: '連珠火', desc: '每次發射火球數量 +1 個，且累計每發射 5 個火球會再額外發射 1 個火球。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'fireball', fx: { fireballCountAdd: { count: 1, every: 5, extra: 1 } } },
  fireballEmber: { name: '燃燼', desc: '火球術造成的燃燒效果傷害 +50%。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'fireball', fx: { fireballBurnDmgPct: 50 } },
  fireballPool: { name: '火池', desc: '火球及殞石爆炸後會在地上留下一團半徑 6 米的火池，每 0.5 秒對範圍內的敵人造成 50% 火焰傷害，持續 4 秒。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'fireball', fx: { firePool: { m: 6, pct: 50, gap: 0.5, sec: 4 } } },
  fireballHeart: { name: '烈焰之心', desc: '火球及殞石對燃燒狀態的敵人造成的傷害 +30%。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'fireball', fx: { fireballBurningDmgPct: 30 } },
  fireballBurst: { name: '爆裂', desc: '火球爆裂會額外產生 3 個小火球。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'fireball', fx: { fireballSplitAdd: { count: 3 } } },
  firepillarTracking: { name: '追蹤烈焰', desc: '火龍捲移動速度 +50%。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'firepillar', fx: { firepillarSpeedPct: 50 } },
  firepillarSpread: { name: '火龍擴散', desc: '火龍捲的體積增加 30%。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'firepillar', fx: { firepillarScalePct: 30 } },
  firepillarOutburst: { name: '火焰爆衝', desc: '火龍捲的傷害段數 +3 段。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'firepillar', fx: { firepillarHitsAdd: { hits: 3 } } },
  firepillarDeflagration: { name: '爆燃', desc: '火龍捲每造成 1 段傷害就使該敵人受到的燃燒傷害 +10%。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'firepillar', fx: { firepillarBurnAmp: { pct: 10 } } },
  firepillarResonance: { name: '火龍共鳴', desc: '場上每存在 1 道火龍捲，所有火龍捲造成的傷害 +10%。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'firepillar', fx: { firepillarResonancePct: 10 } },
  firehuntAmplify: { name: '增焰', desc: '火狩的體積與環繞半徑 +25%。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'firehunt', fx: { firehuntScalePct: 25 } },
  firehuntConcurrent: { name: '伴生併發', desc: '每 1 秒，你的 1 團火狩會飛出攻擊半徑 36 米內的任意敵人，對目標 10 米內的所有敵人造成 300% 火焰傷害。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'firehunt', fx: { firehuntLaunch: { gap: 1, m: 36, aoeM: 10, pct: 300 } } },
  firehuntBlaze: { name: '烈火狩', desc: '在火狩的持續時間內，每 1 秒你的火焰傷害提高 2%，最多 20 層（與火焰增幅各自計算層數，火狩全部消失後結束）。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'firehunt', fx: { firehuntFireAmp: { gap: 1, pct: 2, maxStacks: 20 } } },
  firehuntDetonate: { name: '炎爆', desc: '一個敵人被火狩命中 10 次後會爆炸，對其周圍 6 米內的敵人造成 250% 火焰傷害。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'firehunt', fx: { firehuntDetonate: { hits: 10, m: 6, pct: 250 } } },
  firehuntHunter: { name: '狩獵者', desc: '你的火狩數量減半（無條件進位，至少 1 團），但造成的傷害額外 +150%。', base: 0, perR: 0, legendary: true, type: 'fire', relatedSkill: 'firehunt', fx: { firehuntHunter: { pct: 150 } } },
  rockHeavyArmor: { name: '重岩甲', desc: '岩甲護盾效果 +30%。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'rockarmor', fx: { rockShieldPct: 30 } },
  rockLightArmor: { name: '輕飛甲', desc: '岩甲護盾存在期間，你的移動速度 +30%。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'rockarmor', fx: { rockMoveSpeedPct: 30 } },
  rockAmpBoost: { name: '巨岩增幅', desc: '岩甲增幅可疊加的層數 +10 層。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'rockarmor', fx: { rockAmpStacksAdd: { maxStacks: 10 } } },
  rockSpikeArmor: { name: '尖刺甲', desc: '岩甲尖刺的效果提高 50%。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'rockarmor', fx: { rockSpikePct: 50 } },
  rockEarthHeart: { name: '大地之心', desc: '當你的生命護盾降至 0 時獲得無敵 3 秒；此效果每 60 秒只能觸發 1 次。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'rockarmor', fx: { rockHeartInvuln: { sec: 3, cd: 60 } } },
  mireSpread: { name: '蔓延', desc: '泥沼術的範圍 +25%。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'mire', fx: { mireScalePct: 25 } },
  mireWeaken: { name: '削弱', desc: '在泥沼術範圍中的敵人造成的傷害 -20%。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'mire', fx: { mireWeaken: { reducePct: 20 } } },
  mireCorrupt: { name: '腐化', desc: '在泥沼術範圍內所有受到控場的敵人，受到的傷害 +20%。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'mire', fx: { mireCorruptPct: 20 } },
  mireLavaBurn: { name: '熔火', desc: '熔岩沼的火焰傷害 +50%。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'mire', fx: { mireLavaPct: 50 } },
  mireErode: { name: '侵蝕', desc: '泥沼術會附加流血，每 0.5 秒造成 150% 物理傷害，持續 5 秒。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'mire', fx: { mireBleed: { tickPowerPct: 150, tickSec: 0.5, dur: 5 } } },
  earthguardManaFeed: { name: '魔力滋養', desc: '大地守護會使溢出法力的 50% 轉為你的生命護盾。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'earthguard', fx: { egManaOverflowShield: { pct: 50 } } },
  earthguardLifeFeed: { name: '生命滋養', desc: '大地守護會使你額外獲得魔力再生法力回復加成的 20% 作為吸魔效果加成。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'earthguard', fx: { egManaDrainFromRegen: { pct: 20 } } },
  earthguardSoulLink: { name: '靈魂連結', desc: '生命反射之盾可以額外對 1 個敵人產生作用。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'earthguard', fx: { egReflectAdd: { count: 1 } } },
  earthguardHeartOfEarth: { name: '地之心', desc: '每殺死 1 個敵人，天地共生的復活冷卻時間 -0.2 秒。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'earthguard', fx: { egKillCdr: { sec: 0.2 } } },
  earthguardUndyingWill: { name: '不滅意志', desc: '天地共生復活後的減傷時間內，每殺死 1 個敵人則減傷時間 +0.5 秒。', base: 0, perR: 0, legendary: true, type: 'earth', relatedSkill: 'earthguard', fx: { egKillInvuln: { sec: 0.5 } } },
  chainlightningSurge: { name: '電荷連鎖', desc: '連鎖閃電有 35% 機率再連鎖 2 次。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'chainlightning', fx: { chainLinkProc: { chance: 35, count: 2 } } },
  chainlightningVolley: { name: '電擊', desc: '連鎖閃電有 50% 機率額外發射 2 道連鎖閃電。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'chainlightning', fx: { chainBoltProc: { chance: 50, count: 2 } } },
  chainlightningScatter: { name: '雷散落', desc: '電殛擴散額外對 1 個敵人造成傷害，且其傷害提高 50%。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'chainlightning', fx: { chainSplashAdd: { count: 1 }, chainSplashPct: 50 } },
  chainlightningSuper: { name: '超導', desc: '連鎖閃電每彈射 1 次，該道閃電鏈的傷害 +10%。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'chainlightning', fx: { chainBouncePct: 10 } },
  chainlightningOverload: { name: '過載', desc: '同一個敵人受到 10 次連鎖閃電的彈射後產生爆炸，對周圍 10 米內的敵人造成 400% 雷電傷害。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'chainlightning', fx: { chainOverload: { hits: 10, m: 10, pct: 400 } } },
  thunderstrikeTriple: { name: '三重雷', desc: '雙重落雷的攻擊次數 +1 次。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'thunderstrike', fx: { thunderHitAdd: { count: 1 } } },
  thunderstrikeLock: { name: '雷鎖', desc: '落雷術擊中時有 25% 機率在地上留下一個雷池，每 0.5 秒造成該道落雷 20% 的雷電傷害，持續 4 秒。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'thunderstrike', fx: { thunderPool: { chance: 25, pct: 20, m: 6, gap: 0.5, sec: 4 } } },
  thunderstrikeQuake: { name: '震雷', desc: '被落雷術擊中的敵人暈眩時間 +1 秒，且其在暈眩狀態下受到的傷害 +25%。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'thunderstrike', fx: { thunderStunAdd: { sec: 1 }, thunderStunnedVulnPct: 25 } },
  thunderstrikeRebirth: { name: '雷之再生', desc: '迅雷重生的機率提高至 100%。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'thunderstrike', fx: { thunderRegenTo: { chance: 100 } } },
  thunderstrikeRod: { name: '引雷針', desc: '落雷術會優先攻擊 24 米內生命值最低的敵人，且對其造成的傷害提高 20%。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'thunderstrike', fx: { thunderRod: { m: 24, pct: 20 } } },
  thunderorbCore: { name: '雷核', desc: '雷球的體積增大 20%。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'thunderorb', fx: { thunderorbScalePct: 20 } },
  thunderorbOverload: { name: '超載', desc: '場上每擁有 1 個雷球，你的雷電傷害 +2%。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'thunderorb', fx: { thunderorbFieldAmpPct: 2 } },
  thunderorbShockCore: { name: '感電核心', desc: '伴生雷球的持續時間增加 50%。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'thunderorb', fx: { thunderorbCompanionSecPct: 50 } },
  thunderorbFallCount: { name: '雷殞落', desc: '雷殞天落降下的雷球數量 +1 顆。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'thunderorb', fx: { thunderorbFallAdd: { count: 1 } } },
  thunderorbFallStun: { name: '雷殞震', desc: '被雷殞天落降下的雷球擊中的敵人會暈眩 4 秒。', base: 0, perR: 0, legendary: true, type: 'lightning', relatedSkill: 'thunderorb', fx: { thunderorbFallStunTo: { sec: 4 } } },
  icearrowVolley: { name: '連射', desc: '寒冰箭射出數量 +2 支。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'icearrow', fx: { icearrowCountAdd: { count: 2 } } },
  icearrowSeal: { name: '冰封', desc: '寒冰箭傷害 +30%。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'icearrow', fx: { icearrowDamagePct: 30 } },
  icearrowWinter: { name: '凜冬侵蝕', desc: '寒冰箭造成的寒霜狀態傷害與持續時間 +30%。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'icearrow', fx: { icearrowFrostPct: 30 } },
  icearrowSplit: { name: '冰裂箭', desc: '寒冰箭擊中敵人後會再分裂出 2 支小型寒冰箭，向前方的敵人造成 150% 寒冰傷害。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'icearrow', fx: { icearrowSplit: { count: 2, pct: 150 } } },
  icearrowDeepFreeze: { name: '深度凍結', desc: '寒冰箭擊中暈眩或凍結的敵人造成的傷害 +30%。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'icearrow', fx: { icearrowControlPct: 30 } },
  waterballVolley: { name: '水流連彈', desc: '水流彈的發射數量 +2 顆。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'waterball', fx: { waterballShotAdd: { count: 2 } } },
  waterballNovaBurst: { name: '冰霜擴散', desc: '寒流爆散的擴散爆炸變成冰霜新星，且範圍增大 30%。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'waterball', fx: { waterballBurstNova: { scalePct: 30 } } },
  waterballFrostSurge: { name: '寒霜湧動', desc: '水流彈造成的寒霜狀態可在凍結後再疊加 5 層；寒霜凍傷依目前寒霜總層數計算。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'waterball', fx: { waterballFrostOver: { count: 5, pct: 50 } } },
  waterballTorrent: { name: '激流', desc: '水流彈的彈射次數 +2 次，且彈射速度 +30%。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'waterball', fx: { waterballBounceAdd: { count: 2 }, waterballBounceSpeedPct: 30 } },
  waterballTornado: { name: '水龍勢', desc: '水流彈擊中時有 10% 機率在目標處形成 1 道水龍捲，造成 4 段 100% 寒冰傷害。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'waterball', fx: { waterballTornadoProc: { chance: 10, hits: 4, pct: 100 } } },
  frostnovaShatter: { name: '碎冰', desc: '冰霜新星的攻擊範圍 +20%。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'frostnova', fx: { frostnovaScalePct: 20 } },
  frostnovaTwinBurst: { name: '雙冰爆', desc: '冰霜新星擊中帶有寒霜狀態的敵人時，有 35% 機率在目標處再爆發 1 次冰霜新星。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'frostnova', fx: { frostnovaTwinBurst: { chance: 35 } } },
  frostnovaIceSpike: { name: '寒冰衝擊', desc: '冰霜新星殺死被凍結的敵人時，會在目標地面昇起 1 根冰錐，對周圍 8 米內的敵人造成 4 段 100% 寒冰傷害。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'frostnova', fx: { frostnovaKillSpike: { hits: 4, pct: 100, m: 8 } } },
  frostnovaColdTide: { name: '寒潮', desc: '冰霜新星擊中帶有寒霜狀態的敵人時，有 20% 機率在目標處再爆發 1 次冰霜新星。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'frostnova', fx: { frostnovaColdTide: { chance: 20 } } },
  frostnovaWinterFrost: { name: '凜冬寒霜', desc: '暴風雪對帶有寒霜狀態的敵人，每層寒霜傷害 +5%。', base: 0, perR: 0, legendary: true, type: 'ice', relatedSkill: 'frostnova', fx: { frostnovaBlizzardLayer: { pct: 5 } } },
  windbladeRend: { name: '裂風', desc: '風刃每擊中敵人 1 次則傷害額外 +2%，最多疊加 20 層（最高 +40%）。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'windblade', fx: { windbladeRamp: { pct: 2, max: 40 } } },
  windbladePressure: { name: '增壓', desc: '風刃的體積增大 25%，且飛行速度 +30%。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'windblade', fx: { windbladeSizePct: 25, windbladeSpeedPct: 30 } },
  windbladeTrace: { name: '風之痕', desc: '亂披風會在風刃另一側額外射出 1 道小型風刃，且小型風刃傷害 +30%。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'windblade', fx: { windbladeSmallMirror: { count: 1 }, windbladeSmallDmgPct: 30 } },
  windbladeErode: { name: '風蝕', desc: '風刃擊中敵人時會附加風蝕狀態，讓敵人受到的傷害 +25%，持續 4 秒。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'windblade', fx: { windbladeErode: { pct: 25, sec: 4 } } },
  windbladeVoidCut: { name: '斷空刃', desc: '暴風真空刃每個方向改為連續射出 3 道風刃，且風刃傷害額外 +30%。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'windblade', fx: { windbladeVolleyTo: { count: 3 }, windbladeDmgPct: 30 } },
  vacuumResonance: { name: '共振', desc: '真空爆震會額外多造成 1 次傷害。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'vacuumslash', fx: { vacuumBurstAdd: { hits: 1 } } },
  vacuumRift: { name: '裂痕', desc: '真空斬造成的風切狀態疊加層數 +3 層。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'vacuumslash', fx: { vacuumRendStacks: { maxStacks: 3 } } },
  vacuumWindBlade: { name: '真空風刃', desc: '每次施放真空斬會額外射出 2 道小型風刃。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'vacuumslash', fx: { vacuumSmallBlades: { count: 2 } } },
  vacuumExpand: { name: '空間澎脹', desc: '真空斬的體積 +25%。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'vacuumslash', fx: { vacuumScalePct: 25 } },
  vacuumFlux: { name: '虛空漲落', desc: '虛空斬的持續時間 +3 秒。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'vacuumslash', fx: { vacuumVoidSec: { sec: 3 } } },
  stormbarrierAbsorb: { name: '吸收', desc: '暴風屏障的傷害減免 +10%。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'stormbarrier', fx: { stormbarrierRedPct: 10 } },
  stormbarrierReflect: { name: '暴風反射', desc: '暴風之刃射出風刃的機率 +10%。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'stormbarrier', fx: { stormbladeChanceAdd: { chance: 10 } } },
  stormbarrierCounterCut: { name: '逆風切', desc: '亂風切所附加的風切狀態，每層傷害 +35%。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'stormbarrier', fx: { stormRendDmgPct: 35 } },
  stormbarrierWall: { name: '風之壁', desc: '暴風屏障作用中，你的物理與魔法防禦額外 +20%。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'stormbarrier', fx: { stormbarrierDefPct: 20 } },
  stormbarrierCore: { name: '風暴核心', desc: '暴風神體的持續時間 +30%。', base: 0, perR: 0, legendary: true, type: 'wind', relatedSkill: 'stormbarrier', fx: { stormGodSecPct: 30 } },
  bloodthirst: { name: '嗜血', desc: '對流血的敵人造成傷害額外+{v}%', base: 20, perR: 0, legendary: true, fx: { bleedingDamage: true } },
  chainReaction: { name: '連鎖反應', desc: '敵人每擁有1種異常狀態則受到傷害+{v}%，最多5種', base: 10, perR: 0, legendary: true, fx: { debuffDamage: { maxStacks: 5 } } },
  elation: { name: '激昂', desc: '在敵人疊加異常狀態效果時，最高疊加層數+{v}層', base: 1, perR: 0, legendary: true, fx: { debuffStacks: true } },
  experienceTome: { name: '經驗寶典', desc: '獲得升級經驗值+{v}%', base: 20, perR: 0, legendary: true, fx: { xpBonus: true } },
  goldenTouch: { name: '點金手', desc: '獲得金幣+{v}%', base: 30, perR: 0, legendary: true, fx: { goldBonus: true } },
  fortify: { name: '強固', desc: '當你沒有護盾時，獲得{v}%額外傷害減免', base: 15, perR: 0, legendary: true, fx: { noShieldReduction: true } },
  softenBlow: { name: '以柔剋剛', desc: '當你一次性受到超過生命上限的{v}%的傷害時，該次傷害會轉為接下來5秒內每秒-{tick}%生命傷害', base: 30, perR: 0, legendary: true, fx: { stagger: { sec: 5, tickSec: 1 } } },
  shieldWall: { name: '盾牆', desc: '格擋減傷率上限提升至{v}%', base: 80, perR: 0, legendary: true, fx: { blockCap: true } },
  manaReflux: { name: '返哺', desc: '每次施放技能有25%機率回復該技能消耗的{v}%法力值，返還的法力將在5秒內緩慢回復', base: 80, perR: 0, legendary: true, fx: { manaRefund: { chance: 25, sec: 5 } } }
};

/* 舊版傳奇特效（第一批、不隸屬任何新版技能群組）暫時停用：不再生效、也不再出現在新裝備上，
   已存在於裝備上的詞條原樣保留（資料不動，之後重新設計或解除停用時沿用）。
   生效閘門是 js/legendary.js 的 legendaryHas；重新啟用就把鍵從這裡拿掉。 */
var LEGACY_LEGENDARY_DISABLED = {
  fireSpiritShield: true, magicLightShield: true, lightCollision: true, ghostLamp: true,
  magicRecoil: true
};

/* 符文真言專屬傳奇特效（2026-11-05）：舊版傳奇試算表「重新開放」的 15 個特效，全部只由符文真言附帶
   （Runes 表「傳奇特效1」借用）。它們仍留在 PASSIVE_POOL（借用與說明都讀那裡），但：
   - 不再出現在新裝備的傳奇特效隨機池（passiveAllowedForItem）；
   - 已存在於舊裝備上的同名詞條原樣保留、不生效（js/formula.js 聚合時略過）。
   這樣符文真言與裝備傳奇特效就不會因為同一個特效而互相不生效。 */
var RUNEWORD_ONLY_LEGENDARY = {
  mountainSunderer: true, shadowTracker: true, whirlwindStab: true, doomProphet: true,
  berserkBloodAxe: true, unyieldingGuard: true, thunderShock: true, burningLaw: true,
  thunderMark: true, iceSpikeBurst: true, heavenlyVow: true, godfallMeteor: true,
  stormAndThunder: true, elementHeart: true, deadTime: true
};

// 傳奇特效皆可出現在全部裝備部位；保留舊表的武器欄只供相容。
function passiveAllowedForItem(key, item) {
  return !!PASSIVE_POOL[key] && !LEGACY_LEGENDARY_DISABLED[key] && !RUNEWORD_ONLY_LEGENDARY[key];
}
function passiveKeysForItem(item) {
  var out = [];
  for (var key in PASSIVE_POOL) if (passiveAllowedForItem(key, item)) out.push(key);
  return out;
}

/* ---- 戰力評分權重（itemScore → formula.js §6）----
   鍵 = 詞條/屬性 key；未列出者以 1 計。
   2026-07-23 起由 Equipment_Affix 表各詞條列的「戰力權重」欄管理（config_tables.cjs），自 formula.js 移入。 */
var SCORE_WEIGHTS = {
  atkFlat: 1,
  atkPct: 2.6,
  matkFlat: 1,
  matkPct: 2.6,
  hpFlat: 0.05,
  hpPct: 2,
  hpRegen: 0.75,
  mpFlat: 0.5,
  mpRegen: 2,
  str: 1.5,
  agi: 1.5,
  int: 1.5,
  vit: 1.5,
  defFlat: 0.9,
  defPct: 1.8,
  mdefFlat: 0.9,
  mdefPct: 1.8,
  globalDmgRed: 1,
  normalDmgRed: 1,
  eliteDmgRed: 1,
  bossDmgRed: 1,
  aspd: 2.8,
  critRate: 2.4,
  critDmg: 0.9,
  pPen: 2.2,
  mPen: 2.2,
  hit: 1.2,
  cdr: 2,
  castSpeed: 1.4,
  lifesteal: 1.4,
  manaSteal: 1.4,
  eliteDmg: 1.2,
  bossDmg: 1.2,
  normalDmg: 1.2,
  dmgVsFire: 0.4,
  dmgVsIce: 0.4,
  dmgVsLightning: 0.4,
  dmgVsPoison: 0.4,
  dmgVsLight: 0.4,
  dmgVsDark: 0.4,
  dmgVsEarth: 0.4,
  dmgVsWind: 0.4,
  elemDmgFire: 0.4,
  elemDmgIce: 0.4,
  elemDmgLightning: 0.4,
  elemDmgPoison: 0.4,
  elemDmgLight: 0.4,
  elemDmgDark: 0.4,
  elemDmgEarth: 0.4,
  elemDmgWind: 0.4,
  aoeDmg: 1.4,
  blockRate: 2,
  blockDmgRed: 1.2,
  evasion: 2.2,
  tenacity: 1.2,
  shieldEff: 1.5,
  pRes: 2,
  mRes: 2,
  resFire: 0.8,
  resIce: 0.8,
  resLightning: 0.8,
  resPoison: 0.8,
  resLight: 0.8,
  resDark: 0.8,
  resEarth: 0.8,
  resWind: 0.8,
  resAll: 0.8,
  ccRed: 1.2,
  moveSpeed: 1.5,
  loot: 0.8,
  xpBonus: 0.8,
  goldBonus: 0.8,
  luck: 1.5,
  enhanceSuccess: 0.8,
  decomposeYield: 0.8,
  hybridMutation: 1.2,
  enrageThreshold: 1,
  affixCap: 1.2,
  gemEff: 1
};

// ---- 元素 ----
// short = 「X屬性」語境用單字（火/冰/雷/毒/聖/暗/地；light 屬性統一稱「聖」，不再稱「光」）
// earth（2026-08-07 新增）接在最末：ELEMENTS 的順序即 UI 排序基準（js/ui.js 的 indexOf 比較），
// 插在中間會讓既有存檔的顯示順序無故位移，故一律往後追加。
// wind（2026-08-18 新增，風系三技能）同樣接在最末。本批只接通「傷害管線」這一層：
// 抗性、對屬性敵人傷害、屬性傷害提升全部由 ELEMENTS 生成，因此風系技能一體適用；
// 裝備詞條／寶石／天賦／附魔書尚未提供風系內容（＝目前沒有風抗與風增傷的取得管道），
// 那些是內容表的事，另案處理。
var ELEMENTS = ['fire', 'ice', 'lightning', 'poison', 'light', 'dark', 'earth', 'wind'];
/* color：戰鬥特效用的主色（js/vfx.js）。與 tips 的文字色分開，特效要的是在暗底上夠亮的顏色。 */
var ELEM_INFO = {
  fire: { name: STR(24), short: STR(25), emoji: '🔥', color: '#e63924' },
  ice: { name: STR(1), short: STR(26), emoji: '❄️', color: '#4da6ff' },
  lightning: { name: STR(27), short: STR(28), emoji: '⚡', color: '#f2b705' },
  poison: { name: STR(29), short: STR(30), emoji: '☠️', color: '#4caf2b' },
  light: { name: STR(3), short: STR(31), emoji: '✨', color: '#ffe47a' },
  dark: { name: '暗影', short: STR(32), emoji: '🌑', color: '#6f2da8' },
  earth: { name: STR(5), short: STR(33), emoji: '🪨', color: '#ad7444' },
  wind: { name: STR(6), short: STR(34), emoji: '💨', color: '#86efac' }
};

/* 特效時間軸（模擬層與 js/vfx.js 共用）——傷害數字必須跟畫面對得上：
   模擬層是一瞬間把傷害全部結算完的，但畫面上子彈要飛、多段要一段一段打。
   所以浮字的顯示時間由這兩個常數往後推，讓「數字跳出來」對齊「打到人」那一刻。
   改這裡會同時改變特效節奏與數字節奏，兩者不會走鐘。 */
var VFX_HIT_STAGGER_SEC = 0.09;   // 多段傷害每一段之間的間隔

/* 投射物是「等速飛行」而不是「固定飛行時間」：飛行秒數 = 我方到敵人中心的距離 ÷ 速度。
   固定時間的話，打第 1 行的子彈會慢吞吞、打第 4 行的又太快，數字跟命中永遠對不上。
   單位是「格/秒」；上下限用來避免貼臉時瞬間到、以及極端棋盤設定下拖太久。 */
var VFX_PROJECTILE_SPEED_MULTIPLIER = 0.6;
var VFX_PROJECTILE_SPEED_CELLS = 14 * VFX_PROJECTILE_SPEED_MULTIPLIER;
var VFX_TRAVEL_MIN_SEC = 0.06 / VFX_PROJECTILE_SPEED_MULTIPLIER;
var VFX_TRAVEL_MAX_SEC = 0.45 / VFX_PROJECTILE_SPEED_MULTIPLIER;

/* 殞石落下時間軸：殞石不是從玩家飛向敵人的普通投射物，
   而是沿固定 60° 天降路徑從天空落到地面。落地扣血與畫面落點都使用
   「天空到地面的路徑距離 ÷ 實際落下速度」，避免施法瞬間先扣血。 */
var VFX_METEOR_SPEED_MULTIPLIER = 0.70;
var VFX_METEOR_DROP_RUN = 180;
var VFX_METEOR_DROP_ANGLE_RAD = Math.PI / 3;
var VFX_METEOR_DROP_DISTANCE = VFX_METEOR_DROP_RUN / Math.cos(VFX_METEOR_DROP_ANGLE_RAD);
var VFX_METEOR_FALL_SPEED = 360;
var VFX_METEOR_FALL_MS = Math.round(VFX_METEOR_DROP_DISTANCE / VFX_METEOR_FALL_SPEED * 1000);
var VFX_METEOR_RAW_TRAVEL_MS = Math.round(VFX_METEOR_FALL_MS * VFX_METEOR_SPEED_MULTIPLIER);

/* 無屬性技能的特效主色：依技能系統分類取色（js/vfx.js 與 skillVfxSpec 共用）。 */
var VFX_CAT_COLORS = {
  phys: '#e6ddc8',      // 物理：刀光的冷白
  magic: '#8ea2ff',     // 魔法：秘能藍紫
  def: '#7ff0c0',       // 防禦與治療：生命綠
  special: '#ffc773',   // 特殊
  passive: '#c9c9c9',
};

/* ---- Preset 化 VFX：不在表上的固定對應（2026-09-03）----
   普攻、天罰、敵方出手與兩種連鎖電擊不屬於任何一列技能，因此沒有表格欄位可填；
   它們的角色 → preset id 寫在這裡，由 js/vfx-runtime.js 一併預載。
   角色語意與名目尺寸見 docs/vfx/VFX_RUNTIME_ADAPTER.md §1；
   目錄來源是 tools/vfx/authoring/vfx-catalog.cjs 的 COMBAT_DEFAULTS。 */
var VFX_COMBAT_DEFAULTS = {
  basicAttack: { hit: 'hit-basic-irregular' },
  basicAttackExtra: { hit: 'hit-basic-irregular' },
  smite: { attack: 'bolt-sky-lightning', hit: 'hit-lightning' },
  enemyMelee: { attack: 'slash-enemy-melee', hit: 'hit-enemy' },
  enemyProjectile: { projectile: 'proj-enemy-bolt', hit: 'hit-enemy' },
  /* 有屬性的敵方遠程攻擊改用對應屬性的投射物與爆點（沒有屬性就用上面兩組）。 */
  enemyProjectileByElem: {
    fire: 'proj-dragon-devour', ice: 'proj-ice-shard', lightning: 'proj-lightning', poison: 'proj-poison-drop',
    light: 'proj-light-orb', dark: 'proj-dark-orb', earth: 'proj-earth-rock', wind: 'proj-wind-crescent'
  },
  enemyHitByElem: {
    fire: 'hit-fire', ice: 'hit-ice', lightning: 'hit-lightning', poison: 'hit-poison',
    light: 'hit-light', dark: 'hit-dark', earth: 'hit-earth', wind: 'hit-wind'
  },
  /* 第5隻封魔塔BOSS「鬼面」（js/boss-oni-fx.js）：常駐眼睛紅光／紅霧、三個攻擊動作的特效、死亡碎裂。 */
  bossOni: {
    eye: 'boss-oni-eye', mist: 'boss-oni-mist', ramHit: 'boss-oni-ram-hit', spit: 'boss-oni-spit',
    skull: 'boss-oni-skull', skullHit: 'boss-oni-skull-hit', flame: 'boss-oni-flame', shatter: 'boss-oni-shatter',
    /* 藍（第15層）／紫（第25層）貼圖版：眼睛、紅霧、吐骷髏與噴火換色，其餘（撞擊、碎裂）共用上面的 */
    variants: {
      tower_boss_15: { eye: 'boss-oni-eye-blue', mist: 'boss-oni-mist-blue', spit: 'boss-oni-spit-blue', skull: 'boss-oni-skull-blue', skullHit: 'boss-oni-skull-hit-blue', flame: 'boss-oni-flame-blue' },
      tower_boss_25: { eye: 'boss-oni-eye-purple', mist: 'boss-oni-mist-purple', spit: 'boss-oni-spit-purple', skull: 'boss-oni-skull-purple', skullHit: 'boss-oni-skull-hit-purple', flame: 'boss-oni-flame-purple' }
    }
  },
  /* 小隕石：由 Runtime 依 variant 取用，不佔表上的欄位。 */
  meteorSmall: { projectile: 'proj-meteor-small', hit: 'hit-fire-explosion' }
};

/* 取一組固定對應的角色表（複本：呼叫端會就地覆寫屬性版本）。
   沒有這一組就回 null——顯示層讀不到 spec.vfx 時會退回舊畫法。 */
function vfxCombatRoles(key) {
  var base = VFX_COMBAT_DEFAULTS[key];
  if (!base) return null;
  var out = {};
  for (var k in base) if (base[k]) out[k] = base[k];
  return out;
}
/* 敵方出手：遠程走投射物、近戰走攻擊本體；帶屬性時換成該屬性的投射物與爆點。 */
function vfxEnemyRoles(magic, elem) {
  var roles = vfxCombatRoles(magic ? 'enemyProjectile' : 'enemyMelee');
  if (!roles) return null;
  if (elem) {
    var proj = VFX_COMBAT_DEFAULTS.enemyProjectileByElem[elem];
    var hit = VFX_COMBAT_DEFAULTS.enemyHitByElem[elem];
    if (magic && proj) roles.projectile = proj;
    if (hit) roles.hit = hit;
  }
  return roles;
}

// ---- 附魔 ----
/* 附魔功能總開關（2026-10-07 起關閉：由符文／符文真言取代，js/runeword.js）。
   關閉時：不能附魔／取下、附魔不計入屬性與評分、不顯示。
   裝備上既有的 it.enchants 與玩家的 books 原樣保留，改回 true 可恢復附魔操作；
   附魔書已停止自然產出，恢復附魔開關也不會恢復掉落或獎勵發放。
   ENCHANTS 本身仍是元素定義表（BOSS 屬性、抗性名稱等也讀它），不可刪。 */
var ENCHANT_ENABLED = false;
var ENCHANTS = {
  fire: { name: STR(985), cat: 'atk', elem: 'fire', desc: STR(986), emoji: '🔥' },
  ice: { name: STR(987), cat: 'atk', elem: 'ice', desc: STR(988), emoji: '❄️' },
  lightning: { name: STR(989), cat: 'atk', elem: 'lightning', desc: STR(990), emoji: '⚡' },
  poison: { name: STR(991), cat: 'atk', elem: 'poison', desc: STR(992), emoji: '🧪' },
  light: { name: STR(993), cat: 'atk', elem: 'light', desc: STR(994), emoji: '🌟' },
  dark: { name: STR(995), cat: 'atk', elem: 'dark', desc: STR(996), emoji: '🌑' },
  earth: { name: STR(997), cat: 'atk', elem: 'earth', desc: STR(998), emoji: '🪨' },
  wind: { name: STR(999), cat: 'atk', elem: 'wind', desc: STR(1000), emoji: '💨' },
  fireRes: { name: STR(1001), cat: 'def', desc: STR(1002), emoji: '🧯' },
  iceRes: { name: STR(1003), cat: 'def', desc: STR(1004), emoji: '🧊' },
  lightningRes: { name: STR(1005), cat: 'def', desc: STR(1006), emoji: '🔌' },
  poisonRes: { name: STR(1007), cat: 'def', desc: STR(1008), emoji: '💊' },
  lightRes: { name: STR(1009), cat: 'def', desc: STR(1010), emoji: '🕶️' },
  darkRes: { name: STR(1011), cat: 'def', desc: STR(1012), emoji: '🕯️' },
  earthRes: { name: STR(1013), cat: 'def', desc: STR(1014), emoji: '🧱' },
  windRes: { name: STR(1015), cat: 'def', desc: STR(1016), emoji: '🍃' },
  ctrlRes: { name: STR(1017), cat: 'def', desc: STR(1018), emoji: '🛡️' },
  loot: { name: STR(1019), cat: 'util', desc: STR(1020), emoji: '💰' },
  haste: { name: STR(1021), cat: 'util', desc: STR(1022), emoji: '🌀' },
  vigor: { name: STR(1023), cat: 'util', desc: STR(1024), emoji: '❤️' },
  clarity: { name: STR(1025), cat: 'util', desc: STR(1026), emoji: '💧' },
  focus: { name: STR(1027), cat: 'util', desc: STR(1028), emoji: '🎯' },
  fortune: { name: STR(1029), cat: 'util', desc: STR(1030), emoji: '🪙' },
  wisdom: { name: STR(1031), cat: 'util', desc: STR(1032), emoji: '📚' }
};
// 附魔可作用部位（裝備欄位）
var ENCHANT_SLOTS = {
  atk: ['weapon', 'weapon2', 'ring', 'ring2', 'gloves', 'wrist'],
  def: ['helmet', 'shoulder', 'chest', 'belt', 'legs'],
  util: ['amulet', 'boots']
};
var ENCHANT_ESSENCE_COST = 1; // 每次附魔消耗附魔精華
// 附魔抗性 → 元素對應
var ENCHANT_RES_MAP = {
  fireRes: 'fire', iceRes: 'ice', lightningRes: 'lightning',
  poisonRes: 'poison', lightRes: 'light', darkRes: 'dark', earthRes: 'earth', windRes: 'wind'
};

// ---- 怪物（magic: 以魔法攻擊，對玩家魔防；attr: 屬性標籤（七大屬性），供「對X屬性敵人傷害」加成與 tips 顯示 ----
var DESERT_POOL = [
  { name: '史萊姆', emoji: '🟢', attr: 'ice', weight: 5, id: 'desert_1', magic: true, runSpeed: 10, atkSpeed: 0.5, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.04, sprite: { idle: 'desert_slime_idle', walk: 'desert_slime_walk', attack: 'desert_slime_attack', die: 'desert_slime_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_poisonspit'], rnd: [3, 3] } } },
  { name: '哥布林', emoji: '👺', attr: 'fire', weight: 2, id: 'desert_2', magic: false, runSpeed: 15, atkSpeed: 0.75, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.2, sprite: { idle: 'desert_goblin_idle', walk: 'desert_goblin_walk', attack: 'desert_goblin_attack', die: 'desert_goblin_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_fireball'], rnd: [3, 3] } } },
  { name: '野狼', emoji: '🐺', attr: 'ice', weight: 1, id: 'desert_3', magic: true, runSpeed: 24, atkSpeed: 1.2, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'desert_wolf_idle', walk: 'desert_wolf_walk', attack: 'desert_wolf_attack', die: 'desert_wolf_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_charge'], rnd: [3, 3] } } },
  { name: '骷髏兵', emoji: '💀', attr: 'fire', weight: 1, id: 'desert_4', magic: false, runSpeed: 10, atkSpeed: 0.75, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.36, sprite: { idle: 'desert_skeleton_idle', walk: 'desert_skeleton_walk', attack: 'desert_skeleton_attack', die: 'desert_skeleton_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_splitter'], rnd: [3, 3] } } },
  { name: '暗影蝠', emoji: '🦇', magic: true, attr: 'fire', weight: 1, id: 'desert_5', runSpeed: 18, atkSpeed: 0.75, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.2, sprite: { idle: 'desert_shadow_bat_idle', walk: 'desert_shadow_bat_walk', attack: 'desert_shadow_bat_attack', die: 'desert_shadow_bat_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_vampiric'], rnd: [3, 3] } } },
  { name: '樹妖', emoji: '🌳', magic: false, attr: 'fire', weight: 1, id: 'desert_6', runSpeed: 10, atkSpeed: 0.5, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'desert_tree_spirit_idle', walk: 'desert_tree_spirit_walk', attack: 'desert_tree_spirit_attack', die: 'desert_tree_spirit_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_regen'], rnd: [3, 3] } } },
  { name: '蜥蜴戰士', emoji: '🦎', attr: 'fire', weight: 3, id: 'desert_7', magic: true, runSpeed: 15, atkSpeed: 0.75, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.48, sprite: { idle: 'desert_lizard_warrior_idle', walk: 'desert_lizard_warrior_walk', attack: 'desert_lizard_warrior_attack', die: 'desert_lizard_warrior_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_moltenblast'], rnd: [3, 3] } } },
  { name: '半獸人', emoji: '🐗', attr: 'fire', weight: 1, id: 'desert_8', magic: false, runSpeed: 24, atkSpeed: 1.2, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.48, sprite: { idle: 'desert_orc_idle', walk: 'desert_orc_walk', attack: 'desert_orc_attack', die: 'desert_orc_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_enrage'], rnd: [3, 3] } } },
  { name: '幽靈', emoji: '👻', magic: true, attr: 'fire', weight: 1, id: 'desert_9', runSpeed: 15, atkSpeed: 0.5, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_desert_9_idle', walk: 'npc_desert_9_walk', attack: 'npc_desert_9_attack', die: 'npc_desert_9_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_darkorbs'], rnd: [3, 3] } } },
  { name: '石像鬼', emoji: '🗿', attr: 'fire', weight: 1, id: 'desert_10', magic: false, runSpeed: 24, atkSpeed: 0.75, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2, sprite: { idle: 'npc_desert_10_idle', walk: 'npc_desert_10_walk', attack: 'npc_desert_10_attack', die: 'npc_desert_10_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_quake'], rnd: [3, 3] } } },
  { name: '牛頭人', emoji: '🐂', attr: 'fire', weight: 1, id: 'desert_11', magic: true, runSpeed: 15, atkSpeed: 1.2, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.76, sprite: { idle: 'npc_desert_11_idle', walk: 'npc_desert_11_walk', attack: 'npc_desert_11_attack', die: 'npc_desert_11_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_charge'], rnd: [3, 3] } } },
  { name: '雙足飛龍', emoji: '🐉', magic: false, attr: 'fire', weight: 1, id: 'desert_12', runSpeed: 24, atkSpeed: 0.75, atkRange: 36, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2.4, sprite: { idle: 'npc_desert_12_idle', walk: 'npc_desert_12_walk', attack: 'npc_desert_12_attack', die: 'npc_desert_12_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_meteor'], rnd: [3, 3] } } }
];
/* ---- 戰鬥場景 ----
   地圖倍率與分段掉落由配置表管理，各場景獨立保存推進進度與最高階段。 */
var ICEFIELD_POOL = [
  { name: '寒霜狼', emoji: '🐺', attr: 'lightning', weight: 5, id: 'Icefield_1', magic: true, runSpeed: 24, atkSpeed: 1, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_icefield_1_idle', walk: 'npc_icefield_1_walk', attack: 'npc_icefield_1_attack', die: 'npc_icefield_1_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_iceshards'], rnd: [3, 3] } } },
  { name: '雪原巨熊', emoji: '🐻‍❄️', attr: 'ice', weight: 1, id: 'Icefield_2', magic: false, runSpeed: 12, atkSpeed: 0.75, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2, sprite: { idle: 'npc_icefield_2_idle', walk: 'npc_icefield_2_walk', attack: 'npc_icefield_2_attack', die: 'npc_icefield_2_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_frostnova'], rnd: [3, 3] } } },
  { name: '冰原史萊姆', emoji: '🧊', magic: true, attr: 'ice', weight: 1, id: 'Icefield_3', runSpeed: 12, atkSpeed: 1, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.2, sprite: { idle: 'npc_icefield_3_idle', walk: 'npc_icefield_3_walk', attack: 'npc_icefield_3_attack', die: 'npc_icefield_3_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_blizzard'], rnd: [3, 3] } } },
  { name: '雷電魔像', emoji: '🗿', attr: 'lightning', weight: 1, id: 'Icefield_4', magic: false, runSpeed: 18, atkSpeed: 1.5, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.92, sprite: { idle: 'npc_icefield_4_idle', walk: 'npc_icefield_4_walk', attack: 'npc_icefield_4_attack', die: 'npc_icefield_4_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_thunderorb'], rnd: [3, 3] } } },
  { name: '雪怪', emoji: '🦍', attr: 'ice', weight: 3, id: 'Icefield_5', magic: true, runSpeed: 12, atkSpeed: 0.75, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.76, sprite: { idle: 'npc_icefield_5_idle', walk: 'npc_icefield_5_walk', attack: 'npc_icefield_5_attack', die: 'npc_icefield_5_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_knockback'], rnd: [3, 3] } } },
  { name: '冰墓幽靈', emoji: '👻', magic: false, attr: 'ice', weight: 1, id: 'Icefield_6', runSpeed: 24, atkSpeed: 1, atkRange: 36, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.36, sprite: { idle: 'npc_icefield_6_idle', walk: 'npc_icefield_6_walk', attack: 'npc_icefield_6_attack', die: 'npc_icefield_6_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_darkzone'], rnd: [3, 3] } } },
  { name: '女妖', emoji: '🧝‍♀️', attr: 'ice', weight: 1, id: 'Icefield_7', magic: true, runSpeed: 15, atkSpeed: 1.5, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_icefield_7_idle', walk: 'npc_icefield_7_walk', attack: 'npc_icefield_7_attack', die: 'npc_icefield_7_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_curse'], rnd: [3, 3] } } },
  { name: '幽魂', emoji: '🌫️', attr: 'lightning', weight: 1, id: 'Icefield_8', magic: false, runSpeed: 18, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_icefield_8_idle', walk: 'npc_icefield_8_walk', attack: 'npc_icefield_8_attack', die: 'npc_icefield_8_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_lightningspear'], rnd: [3, 3] } } },
  { name: '寒冰魔像', emoji: '❄️', magic: true, attr: 'ice', weight: 1, id: 'Icefield_9', runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.84, sprite: { idle: 'npc_icefield_9_idle', walk: 'npc_icefield_9_walk', attack: 'npc_icefield_9_attack', die: 'npc_icefield_9_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_frostnova'], rnd: [3, 3] } } },
  { name: '冰晶元素', emoji: '💠', attr: 'ice', weight: 1, id: 'Icefield_10', magic: false, runSpeed: 18, atkSpeed: 0.75, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_icefield_10_idle', walk: 'npc_icefield_10_walk', attack: 'npc_icefield_10_attack', die: 'npc_icefield_10_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_iceshards'], rnd: [3, 3] } } },
  { name: '骷髏弓箭手', emoji: '🏹', attr: 'lightning', weight: 1, id: 'Icefield_11', magic: true, runSpeed: 24, atkSpeed: 1, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.36, sprite: { idle: 'npc_icefield_11_idle', walk: 'npc_icefield_11_walk', attack: 'npc_icefield_11_attack', die: 'npc_icefield_11_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_iceshards'], rnd: [3, 3] } } },
  { name: '寒冰龍王', emoji: '🐉', magic: false, attr: 'ice', weight: 1, id: 'Icefield_12', runSpeed: 24, atkSpeed: 1.5, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2.4, sprite: { idle: 'npc_icefield_12_idle', walk: 'npc_icefield_12_walk', attack: 'npc_icefield_12_attack', die: 'npc_icefield_12_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_blizzard'], rnd: [3, 3] } } }
];
var SWAMP_POOL = [
  { name: '劇毒史萊姆', emoji: '🟢', attr: 'poison', weight: 3, id: 'swamp_1', magic: true, runSpeed: 12, atkSpeed: 0.75, atkRange: 12, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'slime_idle', walk: 'slime_walk', attack: 'slime_attack', die: 'slime_die' }, scale: 0.8, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_poisonspit'], rnd: [3, 3] } } },
  { name: '泥沼擬態箱', emoji: '📦', attr: 'ice', weight: 1, id: 'swamp_2', magic: false, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'mimic_idle', walk: 'mimic_walk', attack: 'mimic_attack', die: 'mimic_die' }, scale: 0.8, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_charge'], rnd: [3, 3] } } },
  { name: '沼澤魔眼', emoji: '👁️', attr: 'ice', weight: 1, id: 'swamp_3', magic: true, runSpeed: 18, atkSpeed: 1.5, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'demon_eye_idle', walk: 'demon_eye_walk', attack: 'demon_eye_attack', die: 'demon_eye_die' }, scale: 1.2, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_vampiric'], rnd: [3, 3] } } },
  { name: '瘴氣小惡魔', emoji: '👿', magic: false, attr: 'poison', weight: 1, id: 'swamp_4', runSpeed: 18, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'imp_idle', walk: 'imp_walk', attack: 'imp_attack', die: 'imp_die' }, scale: 1.2, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_curse'], rnd: [3, 3] } } },
  { name: '瘴氣地雷魔', emoji: '💣', attr: 'poison', weight: 1, id: 'swamp_5', magic: true, runSpeed: 12, atkSpeed: 1, atkRange: 36, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'demon_mine_idle', walk: 'demon_mine_walk', attack: 'demon_mine_attack', die: 'demon_mine_die' }, scale: 1.44, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_poisonspit'], rnd: [3, 3] } } },
  { name: '泥漿怪', emoji: '🫠', attr: 'poison', weight: 2, id: 'swamp_6', magic: false, runSpeed: 10, atkSpeed: 0.75, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.4, sprite: { idle: 'npc_swamp_6_idle', walk: 'npc_swamp_6_walk', attack: 'npc_swamp_6_attack', die: 'npc_swamp_6_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_splitter'], rnd: [3, 3] } } },
  { name: '毒蚊群', emoji: '🦟', attr: 'poison', weight: 5, id: 'swamp_7', magic: true, runSpeed: 24, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'plague_flies_idle', walk: 'plague_flies_walk', attack: 'plague_flies_attack', die: 'plague_flies_die' }, scale: 1.4, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_haste'], rnd: [3, 3] } } },
  { name: '骷髏咒書師', emoji: '💀', magic: true, attr: 'ice', weight: 1, id: 'swamp_8', runSpeed: 10, atkSpeed: 1.5, atkRange: 30, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'skeleton_mage_book_idle', walk: 'skeleton_mage_book_walk', attack: 'skeleton_mage_book_attack', die: 'skeleton_mage_book_die' }, scale: 1.32, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_curse'], rnd: [3, 3] } } },
  { name: '腐爛樹人', emoji: '🌳', magic: true, attr: 'poison', weight: 1, id: 'swamp_9', runSpeed: 12, atkSpeed: 1.5, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'tree_damned_idle', walk: 'tree_damned_walk', attack: 'tree_damned_attack', die: 'tree_damned_die' }, scale: 1.4, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_regen'], rnd: [3, 3] } } },
  { name: '骷髏劍盾兵', emoji: '💀', magic: false, attr: 'poison', weight: 1, id: 'swamp_10', runSpeed: 15, atkSpeed: 2, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'skeleton_warrior_sword_idle', walk: 'skeleton_warrior_sword_walk', attack: 'skeleton_warrior_sword_attack', die: 'skeleton_warrior_sword_die' }, scale: 1.32, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_heal'], rnd: [3, 3] } } },
  { name: '深沼水蛇', emoji: '🐍', attr: 'poison', weight: 1, id: 'swamp_11', magic: true, runSpeed: 18, atkSpeed: 1.5, atkRange: 10, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.84, sprite: { idle: 'npc_swamp_11_idle', walk: 'npc_swamp_11_walk', attack: 'npc_swamp_11_attack', die: 'npc_swamp_11_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_poisonspit'], rnd: [3, 3] } } },
  { name: '骷髏斧衛', emoji: '💀', magic: false, attr: 'ice', weight: 1, id: 'swamp_12', runSpeed: 20, atkSpeed: 2, atkRange: 10, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'skeleton_warrior_axe_idle', walk: 'skeleton_warrior_axe_walk', attack: 'skeleton_warrior_axe_attack', die: 'skeleton_warrior_axe_die' }, scale: 2, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_splitter'], rnd: [3, 3] } } }
];
/* ---- 神界練功場景敵人（11轉及以上解鎖） ---- */
// ---- 亡靈山脈 NPC ----
// 新地圖使用獨立 NPC 配置；每個 NPC 的基本能力可再由配置表調整。
var UNDEAD_MOUNTAINS_POOL = [
  { id: 'undead_1', name: '受詛亡者', emoji: '🧟', attr: 'dark', appearance: 'male_damned', hpMult: 1.05, atkMult: 1.1, defMult: 1.2, weight: 5, magic: true, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'male_damned_idle', walk: 'male_damned_walk', attack: 'male_damned_attack', die: 'male_damned_die' }, scale: 1.2, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_whirlwind'], rnd: [3, 3] } } },
  { id: 'undead_2', name: '嗜血飛首', emoji: '😈', attr: 'dark', magic: false, appearance: 'flying_head', hpMult: 0.85, atkMult: 1.25, defMult: 0.9, weight: 1, runSpeed: 24, atkSpeed: 0.75, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'flying_demon_head_idle', walk: 'flying_demon_head_walk', attack: 'flying_demon_head_attack', die: 'flying_demon_head_die' }, scale: 1.2, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_darkorbs'], rnd: [3, 3] } } },
  { id: 'undead_3', name: '瘟疫巨鼠', emoji: '🐀', attr: 'poison', appearance: 'plague_rat', hpMult: 0.9, atkMult: 1.2, defMult: 0.8, weight: 3, magic: false, runSpeed: 20, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'rat_idle', walk: 'rat_walk', attack: 'rat_attack', die: 'rat_die' }, scale: 0.96, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_vampiric'], rnd: [3, 3] } } },
  { id: 'undead_4', name: '枯杖老魔', emoji: '👹', attr: 'dark', appearance: 'old_demon', hpMult: 1.35, atkMult: 1.05, defMult: 1.5, weight: 1, magic: false, runSpeed: 18, atkSpeed: 1.5, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'old_demon_idle', walk: 'old_demon_walk', attack: 'old_demon_attack', die: 'old_demon_die' }, scale: 1.4, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_charge'], rnd: [3, 3] } } },
  { id: 'undead_5', name: '哀嚎女妖', emoji: '🕯️', attr: 'dark', magic: true, appearance: 'banshee', hpMult: 0.8, atkMult: 1.35, defMult: 0.85, weight: 1, runSpeed: 20, atkSpeed: 0.75, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'female_damned_idle', walk: 'female_damned_walk', attack: 'female_damned_attack', die: 'female_damned_die' }, scale: 1.2, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_darkzone'], rnd: [3, 3] } } },
  { id: 'undead_6', name: '紅袍巨顱', emoji: '💀', attr: 'dark', appearance: 'skull_giant', hpMult: 1.8, atkMult: 0.9, defMult: 1.8, weight: 1, magic: false, runSpeed: 15, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'large_skull_idle', walk: 'large_skull_walk', attack: 'large_skull_attack', die: 'large_skull_die' }, scale: 0.96, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_quake'], rnd: [3, 3] } } },
  { id: 'undead_7', name: '血月吸血蝠', emoji: '🦇', attr: 'poison', magic: true, appearance: 'blood_bat', hpMult: 1.15, atkMult: 1.4, defMult: 1.05, weight: 1, runSpeed: 24, atkSpeed: 1.5, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'bat_idle', walk: 'bat_walk', attack: 'bat_attack', die: 'bat_die' }, scale: 0.96, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_vampiric'], rnd: [3, 3] } } },
  { id: 'undead_8', name: '劇毒腐屍', emoji: '☣️', attr: 'poison', appearance: 'rotting', hpMult: 1.2, atkMult: 1.1, defMult: 1, weight: 1, magic: false, runSpeed: 10, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'bloated_damned_idle', walk: 'bloated_damned_walk', attack: 'bloated_damned_attack', die: 'bloated_damned_die' }, scale: 1.2, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_bomber'], rnd: [3, 3] } } },
  { id: 'undead_9', name: '食屍鬼', emoji: '🧟', attr: 'dark', magic: false, appearance: 'devourer', hpMult: 1, atkMult: 1.15, defMult: 0.85, weight: 1, runSpeed: 8, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'twisted_damned_idle', walk: 'twisted_damned_walk', attack: 'twisted_damned_attack', die: 'twisted_damned_die' }, scale: 1.2, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_enrage'], rnd: [3, 3] } } },
  { id: 'undead_10', name: '燭顱法師', emoji: '🕯️', attr: 'poison', appearance: 'candle_skull', hpMult: 0.85, atkMult: 1.3, defMult: 0.85, weight: 1, magic: false, runSpeed: 15, atkSpeed: 0.75, atkRange: 36, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'skull_candle_idle', walk: 'skull_candle_walk', attack: 'skull_candle_attack', die: 'skull_candle_die' }, scale: 1.2, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_darkorbs'], rnd: [3, 3] } } },
  { id: 'undead_11', name: '幽焰骷髏', emoji: '🔥', attr: 'dark', magic: true, appearance: 'blue_flame_skull', hpMult: 0.9, atkMult: 1.3, defMult: 0.9, weight: 1, runSpeed: 18, atkSpeed: 1, atkRange: 20, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'burning_skull_blue_idle', walk: 'burning_skull_blue_walk', attack: 'burning_skull_blue_attack', die: 'burning_skull_blue_die' }, scale: 1.6, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_manadrain'], rnd: [3, 3] } } },
  { id: 'undead_12', name: '骷髏杖法師', emoji: '😈', attr: 'dark', appearance: 'skeleton_mage_staff', hpMult: 2.2, atkMult: 1.6, defMult: 1.5, weight: 1, magic: true, runSpeed: 18, atkSpeed: 1.5, atkRange: 30, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'skeleton_mage_staff_idle', walk: 'skeleton_mage_staff_walk', attack: 'skeleton_mage_staff_attack', die: 'skeleton_mage_staff_die' }, scale: 2, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_phoenix'], rnd: [3, 3] } } }
];

var GOD_BATTLEFIELD_POOL = [
  { name: '太古戰魂', emoji: '👻', attr: 'light', weight: 5, id: 'god_battlefield_1', magic: true, runSpeed: 12, atkSpeed: 0.75, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2, sprite: { idle: 'npc_god_battlefield_1_idle', walk: 'npc_god_battlefield_1_walk', attack: 'npc_god_battlefield_1_attack', die: 'npc_god_battlefield_1_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_quake'], rnd: [3, 3] } } },
  { name: '遠古神兵', emoji: '🗡️', attr: 'fire', weight: 1, id: 'god_battlefield_2', magic: false, runSpeed: 18, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.76, sprite: { idle: 'npc_god_battlefield_2_idle', walk: 'npc_god_battlefield_2_walk', attack: 'npc_god_battlefield_2_attack', die: 'npc_god_battlefield_2_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_petrify'], rnd: [3, 3] } } },
  { name: '破天戰將', emoji: '🛡️', attr: 'light', weight: 1, id: 'god_battlefield_3', magic: true, runSpeed: 12, atkSpeed: 1.5, atkRange: 36, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.76, sprite: { idle: 'npc_god_battlefield_3_idle', walk: 'npc_god_battlefield_3_walk', attack: 'npc_god_battlefield_3_attack', die: 'npc_god_battlefield_3_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_shockwave'], rnd: [3, 3] } } },
  { name: '烈焰神衛', emoji: '💥', magic: false, attr: 'fire', weight: 1, id: 'god_battlefield_4', runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.76, sprite: { idle: 'npc_god_battlefield_4_idle', walk: 'npc_god_battlefield_4_walk', attack: 'npc_god_battlefield_4_attack', die: 'npc_god_battlefield_4_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_meteor'], rnd: [3, 3] } } },
  { name: '狂暴泰坦', emoji: '🗿', attr: 'light', weight: 1, id: 'god_battlefield_5', magic: true, runSpeed: 24, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.92, sprite: { idle: 'npc_god_battlefield_5_idle', walk: 'npc_god_battlefield_5_walk', attack: 'npc_god_battlefield_5_attack', die: 'npc_god_battlefield_5_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_knockback'], rnd: [3, 3] } } },
  { name: '神魔殘骸', emoji: '☠️', attr: 'fire', weight: 1, id: 'god_battlefield_6', magic: false, runSpeed: 20, atkSpeed: 0.75, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_battlefield_6_idle', walk: 'npc_god_battlefield_6_walk', attack: 'npc_god_battlefield_6_attack', die: 'npc_god_battlefield_6_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_moltenblast'], rnd: [3, 3] } } },
  { name: '不朽英靈', emoji: '🌟', magic: true, attr: 'light', weight: 1, id: 'god_battlefield_7', runSpeed: 18, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.76, sprite: { idle: 'npc_god_battlefield_7_idle', walk: 'npc_god_battlefield_7_walk', attack: 'npc_god_battlefield_7_attack', die: 'npc_god_battlefield_7_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_charge'], rnd: [3, 3] } } },
  { name: '裁決之劍', emoji: '⚔️', attr: 'fire', weight: 5, id: 'god_battlefield_8', magic: false, runSpeed: 12, atkSpeed: 1.5, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_battlefield_8_idle', walk: 'npc_god_battlefield_8_walk', attack: 'npc_god_battlefield_8_attack', die: 'npc_god_battlefield_8_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_fireball'], rnd: [3, 3] } } },
  { name: '滅世魔將', emoji: '👹', magic: true, attr: 'fire', weight: 1, id: 'god_battlefield_9', runSpeed: 12, atkSpeed: 0.75, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.84, sprite: { idle: 'npc_god_battlefield_9_idle', walk: 'npc_god_battlefield_9_walk', attack: 'npc_god_battlefield_9_attack', die: 'npc_god_battlefield_9_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_bomber'], rnd: [3, 3] } } },
  { name: '太古龍魂', emoji: '🐉', magic: false, attr: 'fire', weight: 1, id: 'god_battlefield_10', runSpeed: 24, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2.2, sprite: { idle: 'npc_god_battlefield_10_idle', walk: 'npc_god_battlefield_10_walk', attack: 'npc_god_battlefield_10_attack', die: 'npc_god_battlefield_10_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_phoenix'], rnd: [3, 3] } } },
  { name: '戰爭主宰', emoji: '🔱', attr: 'fire', weight: 1, id: 'god_battlefield_11', magic: true, runSpeed: 18, atkSpeed: 1.5, atkRange: 36, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.92, sprite: { idle: 'npc_god_battlefield_11_idle', walk: 'npc_god_battlefield_11_walk', attack: 'npc_god_battlefield_11_attack', die: 'npc_god_battlefield_11_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_meteor'], rnd: [3, 3] } } },
  { name: '殞星巨獸', emoji: '☄️', magic: false, attr: 'fire', weight: 1, id: 'god_battlefield_12', runSpeed: 18, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2.4, sprite: { idle: 'npc_god_battlefield_12_idle', walk: 'npc_god_battlefield_12_walk', attack: 'npc_god_battlefield_12_attack', die: 'npc_god_battlefield_12_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_moltenblast'], rnd: [3, 3] } } }
];
var GOD_CHAOS_POOL = [
  { name: '混沌幼獸', emoji: '🐾', attr: 'poison', weight: 5, id: 'god_chaos_1', magic: true, runSpeed: 12, atkSpeed: 1, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_chaos_1_idle', walk: 'npc_god_chaos_1_walk', attack: 'npc_god_chaos_1_attack', die: 'npc_god_chaos_1_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_thunderorb'], rnd: [3, 3] } } },
  { name: '虛空行者', emoji: '🌌', magic: false, attr: 'ice', weight: 1, id: 'god_chaos_2', runSpeed: 12, atkSpeed: 0.75, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_chaos_2_idle', walk: 'npc_god_chaos_2_walk', attack: 'npc_god_chaos_2_attack', die: 'npc_god_chaos_2_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_frostnova'], rnd: [3, 3] } } },
  { name: '時空魔靈', emoji: '⏱️', magic: true, attr: 'ice', weight: 1, id: 'god_chaos_3', runSpeed: 24, atkSpeed: 1, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_chaos_3_idle', walk: 'npc_god_chaos_3_walk', attack: 'npc_god_chaos_3_attack', die: 'npc_god_chaos_3_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_blizzard'], rnd: [3, 3] } } },
  { name: '裂縫幻影', emoji: '👥', attr: 'ice', weight: 1, id: 'god_chaos_4', magic: false, runSpeed: 12, atkSpeed: 1.5, atkRange: 20, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_chaos_4_idle', walk: 'npc_god_chaos_4_walk', attack: 'npc_god_chaos_4_attack', die: 'npc_god_chaos_4_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_iceshards'], rnd: [3, 3] } } },
  { name: '混沌噬魂獸', emoji: '👾', attr: 'light', weight: 1, id: 'god_chaos_5', magic: true, runSpeed: 18, atkSpeed: 0.75, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2, sprite: { idle: 'npc_god_chaos_5_idle', walk: 'npc_god_chaos_5_walk', attack: 'npc_god_chaos_5_attack', die: 'npc_god_chaos_5_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_thunderwall'], rnd: [3, 3] } } },
  { name: '蝕天巨煞', emoji: '👹', magic: false, attr: 'ice', weight: 1, id: 'god_chaos_6', runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_chaos_6_idle', walk: 'npc_god_chaos_6_walk', attack: 'npc_god_chaos_6_attack', die: 'npc_god_chaos_6_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_waterprison'], rnd: [3, 3] } } },
  { name: '虛空之眼', emoji: '👁️', magic: true, attr: 'poison', weight: 1, id: 'god_chaos_7', runSpeed: 12, atkSpeed: 1.5, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_chaos_7_idle', walk: 'npc_god_chaos_7_walk', attack: 'npc_god_chaos_7_attack', die: 'npc_god_chaos_7_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_lightningspear'], rnd: [3, 3] } } },
  { name: '元素狂暴體', emoji: '⚡', magic: false, attr: 'light', weight: 5, id: 'god_chaos_8', runSpeed: 24, atkSpeed: 1, atkRange: 20, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_chaos_8_idle', walk: 'npc_god_chaos_8_walk', attack: 'npc_god_chaos_8_attack', die: 'npc_god_chaos_8_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_chainlightning'], rnd: [3, 3] } } },
  { name: '混沌使者', emoji: '🔮', magic: true, attr: 'ice', weight: 1, id: 'god_chaos_9', runSpeed: 12, atkSpeed: 1, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_chaos_9_idle', walk: 'npc_god_chaos_9_walk', attack: 'npc_god_chaos_9_attack', die: 'npc_god_chaos_9_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_thunderorb'], rnd: [3, 3] } } },
  { name: '星雲魔獸', emoji: '🌌', magic: false, attr: 'ice', weight: 1, id: 'god_chaos_10', runSpeed: 24, atkSpeed: 0.75, atkRange: 8, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2, sprite: { idle: 'npc_god_chaos_10_idle', walk: 'npc_god_chaos_10_walk', attack: 'npc_god_chaos_10_attack', die: 'npc_god_chaos_10_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_frostnova'], rnd: [3, 3] } } },
  { name: '創世餘燼', emoji: '🔥', magic: true, attr: 'light', weight: 1, id: 'god_chaos_11', runSpeed: 20, atkSpeed: 1, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2, sprite: { idle: 'npc_god_chaos_11_idle', walk: 'npc_god_chaos_11_walk', attack: 'npc_god_chaos_11_attack', die: 'npc_god_chaos_11_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_thunderwall'], rnd: [3, 3] } } },
  { name: '混沌大天尊', emoji: '☸️', magic: false, attr: 'ice', weight: 1, id: 'god_chaos_12', runSpeed: 20, atkSpeed: 1.5, atkRange: 18, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2.4, sprite: { idle: 'npc_god_chaos_12_idle', walk: 'npc_god_chaos_12_walk', attack: 'npc_god_chaos_12_attack', die: 'npc_god_chaos_12_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_blizzard'], rnd: [3, 3] } } }
];
var GOD_SANCTUARY_POOL = [
  { name: '巡天聖光', emoji: '💫', magic: true, attr: 'light', weight: 5, id: 'god_sanctuary_1', runSpeed: 24, atkSpeed: 0.75, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2, sprite: { idle: 'npc_god_sanctuary_1_idle', walk: 'npc_god_sanctuary_1_walk', attack: 'npc_god_sanctuary_1_attack', die: 'npc_god_sanctuary_1_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_heal'], rnd: [3, 3] } } },
  { name: '天使', emoji: '👼', magic: false, attr: 'light', weight: 5, id: 'god_sanctuary_2', runSpeed: 20, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_sanctuary_2_idle', walk: 'npc_god_sanctuary_2_walk', attack: 'npc_god_sanctuary_2_attack', die: 'npc_god_sanctuary_2_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_lightningspear'], rnd: [3, 3] } } },
  { name: '天使巡狩', emoji: '👼‍♀️', magic: true, attr: 'lightning', weight: 2, id: 'god_sanctuary_3', runSpeed: 24, atkSpeed: 1.5, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_sanctuary_3_idle', walk: 'npc_god_sanctuary_3_walk', attack: 'npc_god_sanctuary_3_attack', die: 'npc_god_sanctuary_3_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_fireball'], rnd: [3, 3] } } },
  { name: '審判使者', emoji: '⚖️', attr: 'dark', weight: 1, id: 'god_sanctuary_4', magic: false, runSpeed: 18, atkSpeed: 1, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_sanctuary_4_idle', walk: 'npc_god_sanctuary_4_walk', attack: 'npc_god_sanctuary_4_attack', die: 'npc_god_sanctuary_4_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_iceshards'], rnd: [3, 3] } } },
  { name: '聖域守衛', emoji: '🛡️', attr: 'light', weight: 5, id: 'god_sanctuary_5', magic: true, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_sanctuary_5_idle', walk: 'npc_god_sanctuary_5_walk', attack: 'npc_god_sanctuary_5_attack', die: 'npc_god_sanctuary_5_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_phoenix'], rnd: [3, 3] } } },
  { name: '曜光巨龍', emoji: '🐉', magic: false, attr: 'light', weight: 1, id: 'god_sanctuary_6', runSpeed: 24, atkSpeed: 0.75, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.76, sprite: { idle: 'npc_god_sanctuary_6_idle', walk: 'npc_god_sanctuary_6_walk', attack: 'npc_god_sanctuary_6_attack', die: 'npc_god_sanctuary_6_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_manadrain'], rnd: [3, 3] } } },
  { name: '巨靈像', emoji: '🏛️', attr: 'dark', weight: 3, id: 'god_sanctuary_7', magic: true, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_sanctuary_7_idle', walk: 'npc_god_sanctuary_7_walk', attack: 'npc_god_sanctuary_7_attack', die: 'npc_god_sanctuary_7_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_waterprison'], rnd: [3, 3] } } },
  { name: '永恒靈體', emoji: '🕊️', magic: false, attr: 'light', weight: 1, id: 'god_sanctuary_8', runSpeed: 18, atkSpeed: 2, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_sanctuary_8_idle', walk: 'npc_god_sanctuary_8_walk', attack: 'npc_god_sanctuary_8_attack', die: 'npc_god_sanctuary_8_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_bomber'], rnd: [3, 3] } } },
  { name: '聖地執法者', emoji: '📜', magic: true, attr: 'light', weight: 1, id: 'god_sanctuary_9', runSpeed: 12, atkSpeed: 1, atkRange: 8, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_sanctuary_9_idle', walk: 'npc_god_sanctuary_9_walk', attack: 'npc_god_sanctuary_9_attack', die: 'npc_god_sanctuary_9_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_heal'], rnd: [3, 3] } } },
  { name: '神王護衛長', emoji: '👑', attr: 'light', weight: 1, id: 'god_sanctuary_10', magic: false, runSpeed: 20, atkSpeed: 1.5, atkRange: 8, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_sanctuary_10_idle', walk: 'npc_god_sanctuary_10_walk', attack: 'npc_god_sanctuary_10_attack', die: 'npc_god_sanctuary_10_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_lightningspear'], rnd: [3, 3] } } },
  { name: '智慧晶體', emoji: '🌟', magic: true, attr: 'light', weight: 2, id: 'god_sanctuary_11', runSpeed: 18, atkSpeed: 2.5, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_sanctuary_11_idle', walk: 'npc_god_sanctuary_11_walk', attack: 'npc_god_sanctuary_11_attack', die: 'npc_god_sanctuary_11_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_frostnova'], rnd: [3, 3] } } },
  { name: '神聖執法官', emoji: '🌌', magic: false, attr: 'light', weight: 1, id: 'god_sanctuary_12', runSpeed: 12, atkSpeed: 3, atkRange: 12, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_god_sanctuary_12_idle', walk: 'npc_god_sanctuary_12_walk', attack: 'npc_god_sanctuary_12_attack', die: 'npc_god_sanctuary_12_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_phoenix'], rnd: [3, 3] } } }
];

/* NPC_CONFIG_TABLE 是所有可出現在野外的 NPC 基本資料表。
   舊場景的既有怪物仍保留原名稱/外觀，並由這裡補上穩定 id；新 NPC 可直接在此表新增。 */
var MIST_FOREST_POOL = [
  { id: 'mist_forest_1', name: '霧角鹿', attr: 'wind', emoji: '🦌', magic: true, weight: 1, runSpeed: 18, atkSpeed: 1.25, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2, sprite: { idle: 'npc_mist_forest_1_idle', walk: 'npc_mist_forest_1_walk', attack: 'npc_mist_forest_1_attack', die: 'npc_mist_forest_1_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_windblades'], rnd: [3, 3] } } },
  { id: 'mist_forest_2', name: '盤根樹衛', attr: 'earth', emoji: '🌳', magic: false, weight: 3, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_mist_forest_2_idle', walk: 'npc_mist_forest_2_walk', attack: 'npc_mist_forest_2_attack', die: 'npc_mist_forest_2_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_quake'], rnd: [3, 3] } } },
  { id: 'mist_forest_3', name: '苔背甲蟲', attr: 'earth', emoji: '🪲', magic: false, weight: 1, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.2, sprite: { idle: 'npc_mist_forest_3_idle', walk: 'npc_mist_forest_3_walk', attack: 'npc_mist_forest_3_attack', die: 'npc_mist_forest_3_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_petrify'], rnd: [3, 3] } } },
  { id: 'mist_forest_4', name: '林間風靈', attr: 'wind', emoji: '🍃', magic: true, weight: 1, runSpeed: 18, atkSpeed: 1.25, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_mist_forest_4_idle', walk: 'npc_mist_forest_4_walk', attack: 'npc_mist_forest_4_attack', die: 'npc_mist_forest_4_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_tornado'], rnd: [3, 3] } } },
  { id: 'mist_forest_5', name: '古藤行者', attr: 'earth', emoji: '🌿', magic: false, weight: 1, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2, sprite: { idle: 'npc_mist_forest_5_idle', walk: 'npc_mist_forest_5_walk', attack: 'npc_mist_forest_5_attack', die: 'npc_mist_forest_5_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_regen'], rnd: [3, 3] } } },
  { id: 'mist_forest_6', name: '迷霧飛蛾', attr: 'wind', emoji: '🦋', magic: false, weight: 5, runSpeed: 30, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_mist_forest_6_idle', walk: 'npc_mist_forest_6_walk', attack: 'npc_mist_forest_6_attack', die: 'npc_mist_forest_6_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_haste'], rnd: [3, 3] } } },
  { id: 'mist_forest_7', name: '蕨葉獵手', attr: 'wind', emoji: '🧝', magic: true, weight: 1, runSpeed: 18, atkSpeed: 1.25, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_mist_forest_7_idle', walk: 'npc_mist_forest_7_walk', attack: 'npc_mist_forest_7_attack', die: 'npc_mist_forest_7_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_windblades'], rnd: [3, 3] } } },
  { id: 'mist_forest_8', name: '森岩巨像', attr: 'earth', emoji: '🗿', magic: false, weight: 1, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_mist_forest_8_idle', walk: 'npc_mist_forest_8_walk', attack: 'npc_mist_forest_8_attack', die: 'npc_mist_forest_8_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_shockwave'], rnd: [3, 3] } } },
  { id: 'mist_forest_9', name: '霧翼梟', attr: 'wind', emoji: '🦉', magic: false, weight: 1, runSpeed: 24, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_mist_forest_9_idle', walk: 'npc_mist_forest_9_walk', attack: 'npc_mist_forest_9_attack', die: 'npc_mist_forest_9_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_knockback'], rnd: [3, 3] } } },
  { id: 'mist_forest_10', name: '根鬚守望者', attr: 'earth', emoji: '🪵', magic: true, weight: 1, runSpeed: 18, atkSpeed: 1.25, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2, sprite: { idle: 'npc_mist_forest_10_idle', walk: 'npc_mist_forest_10_walk', attack: 'npc_mist_forest_10_attack', die: 'npc_mist_forest_10_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_petrify'], rnd: [3, 3] } } },
  { id: 'mist_forest_11', name: '翠風妖狐', attr: 'wind', emoji: '🦊', magic: false, weight: 1, runSpeed: 18, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_mist_forest_11_idle', walk: 'npc_mist_forest_11_walk', attack: 'npc_mist_forest_11_attack', die: 'npc_mist_forest_11_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_tornado'], rnd: [3, 3] } } },
  { id: 'mist_forest_12', name: '千年森靈', attr: 'earth', emoji: '🌲', magic: false, weight: 1, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2.4, sprite: { idle: 'npc_mist_forest_12_idle', walk: 'npc_mist_forest_12_walk', attack: 'npc_mist_forest_12_attack', die: 'npc_mist_forest_12_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_quake'], rnd: [3, 3] } } }
];
var LAVA_MOUNTAIN_POOL = [
  { id: 'lava_mountain_1', name: '燃燒骷髏', attr: 'fire', emoji: '💀', magic: true, weight: 10, runSpeed: 24, atkSpeed: 1.25, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'burning_skull_idle', walk: 'burning_skull_walk', attack: 'burning_skull_attack', die: 'burning_skull_die' }, scale: 1.2, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_fireball'], rnd: [3, 3] } } },
  { id: 'lava_mountain_2', name: '玄武岩衛', attr: 'earth', emoji: '🗿', magic: false, weight: 1, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_lava_mountain_2_idle', walk: 'npc_lava_mountain_2_walk', attack: 'npc_lava_mountain_2_attack', die: 'npc_lava_mountain_2_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_quake'], rnd: [3, 3] } } },
  { id: 'lava_mountain_3', name: '炭焰蜥蜴', attr: 'fire', emoji: '🦎', magic: false, weight: 1, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_lava_mountain_3_idle', walk: 'npc_lava_mountain_3_walk', attack: 'npc_lava_mountain_3_attack', die: 'npc_lava_mountain_3_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_moltenblast'], rnd: [3, 3] } } },
  { id: 'lava_mountain_4', name: '火山甲蟲', attr: 'earth', emoji: '🪲', magic: true, weight: 1, runSpeed: 18, atkSpeed: 1.25, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.36, sprite: { idle: 'npc_lava_mountain_4_idle', walk: 'npc_lava_mountain_4_walk', attack: 'npc_lava_mountain_4_attack', die: 'npc_lava_mountain_4_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_petrify'], rnd: [3, 3] } } },
  { id: 'lava_mountain_5', name: '灰燼飛蝠', attr: 'fire', emoji: '🦇', magic: false, weight: 1, runSpeed: 24, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_lava_mountain_5_idle', walk: 'npc_lava_mountain_5_walk', attack: 'npc_lava_mountain_5_attack', die: 'npc_lava_mountain_5_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_meteor'], rnd: [3, 3] } } },
  { id: 'lava_mountain_6', name: '黑曜石魔像', attr: 'earth', emoji: '💎', magic: false, weight: 1, runSpeed: 18, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.84, sprite: { idle: 'npc_lava_mountain_6_idle', walk: 'npc_lava_mountain_6_walk', attack: 'npc_lava_mountain_6_attack', die: 'npc_lava_mountain_6_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_shockwave'], rnd: [3, 3] } } },
  { id: 'lava_mountain_7', name: '烈焰獵犬', attr: 'fire', emoji: '🐕', magic: true, weight: 1, runSpeed: 24, atkSpeed: 1.25, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_lava_mountain_7_idle', walk: 'npc_lava_mountain_7_walk', attack: 'npc_lava_mountain_7_attack', die: 'npc_lava_mountain_7_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_fireball'], rnd: [3, 3] } } },
  { id: 'lava_mountain_8', name: '熔核巨蟹', attr: 'earth', emoji: '🦀', magic: false, weight: 1, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_lava_mountain_8_idle', walk: 'npc_lava_mountain_8_walk', attack: 'npc_lava_mountain_8_attack', die: 'npc_lava_mountain_8_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_charge'], rnd: [3, 3] } } },
  { id: 'lava_mountain_9', name: '烈焰亡者', attr: 'fire', emoji: '🔥', magic: false, weight: 1, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'burning_damned_idle', walk: 'burning_damned_walk', attack: 'burning_damned_attack', die: 'burning_damned_die' }, scale: 1.4, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_fireball'], rnd: [3, 3] } } },
  { id: 'lava_mountain_10', name: '燼翼火鳥', attr: 'fire', emoji: '🔥', magic: true, weight: 1, runSpeed: 24, atkSpeed: 1.25, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.84, sprite: { idle: 'npc_lava_mountain_10_idle', walk: 'npc_lava_mountain_10_walk', attack: 'npc_lava_mountain_10_attack', die: 'npc_lava_mountain_10_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_phoenix'], rnd: [3, 3] } } },
  { id: 'lava_mountain_11', name: '裂地巨人', attr: 'earth', emoji: '👹', magic: false, weight: 1, runSpeed: 18, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_lava_mountain_11_idle', walk: 'npc_lava_mountain_11_walk', attack: 'npc_lava_mountain_11_attack', die: 'npc_lava_mountain_11_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_quake'], rnd: [3, 3] } } },
  { id: 'lava_mountain_12', name: '熔山領主', attr: 'fire', emoji: '🌋', magic: false, weight: 1, runSpeed: 18, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2, sprite: { idle: 'npc_lava_mountain_12_idle', walk: 'npc_lava_mountain_12_walk', attack: 'npc_lava_mountain_12_attack', die: 'npc_lava_mountain_12_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_moltenblast'], rnd: [3, 3] } } }
];
var THUNDER_PEAK_POOL = [
  { id: 'thunder_peak_1', name: '雷羽鷹', attr: 'lightning', emoji: '🦅', magic: true, weight: 5, runSpeed: 18, atkSpeed: 1.25, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.76, sprite: { idle: 'npc_thunder_peak_1_idle', walk: 'npc_thunder_peak_1_walk', attack: 'npc_thunder_peak_1_attack', die: 'npc_thunder_peak_1_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_lightningspear'], rnd: [3, 3] } } },
  { id: 'thunder_peak_2', name: '疾風山羊', attr: 'wind', emoji: '🐐', magic: false, weight: 1, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.84, sprite: { idle: 'npc_thunder_peak_2_idle', walk: 'npc_thunder_peak_2_walk', attack: 'npc_thunder_peak_2_attack', die: 'npc_thunder_peak_2_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_charge'], rnd: [3, 3] } } },
  { id: 'thunder_peak_3', name: '雷擊石靈', attr: 'lightning', emoji: '🗿', magic: false, weight: 1, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.76, sprite: { idle: 'npc_thunder_peak_3_idle', walk: 'npc_thunder_peak_3_walk', attack: 'npc_thunder_peak_3_attack', die: 'npc_thunder_peak_3_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_thunderorb'], rnd: [3, 3] } } },
  { id: 'thunder_peak_4', name: '嵐翼飛蛇', attr: 'wind', emoji: '🐍', magic: true, weight: 1, runSpeed: 18, atkSpeed: 1.25, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2, sprite: { idle: 'npc_thunder_peak_4_idle', walk: 'npc_thunder_peak_4_walk', attack: 'npc_thunder_peak_4_attack', die: 'npc_thunder_peak_4_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_windblades'], rnd: [3, 3] } } },
  { id: 'thunder_peak_5', name: '電光獵豹', attr: 'lightning', emoji: '🐆', magic: false, weight: 1, runSpeed: 20, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.84, sprite: { idle: 'npc_thunder_peak_5_idle', walk: 'npc_thunder_peak_5_walk', attack: 'npc_thunder_peak_5_attack', die: 'npc_thunder_peak_5_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_chainlightning'], rnd: [3, 3] } } },
  { id: 'thunder_peak_6', name: '風蝕守衛', attr: 'wind', emoji: '🛡️', magic: false, weight: 1, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_thunder_peak_6_idle', walk: 'npc_thunder_peak_6_walk', attack: 'npc_thunder_peak_6_attack', die: 'npc_thunder_peak_6_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_whirlwind'], rnd: [3, 3] } } },
  { id: 'thunder_peak_7', name: '積雨雲靈', attr: 'lightning', emoji: '☁️', magic: true, weight: 1, runSpeed: 18, atkSpeed: 1.25, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_thunder_peak_7_idle', walk: 'npc_thunder_peak_7_walk', attack: 'npc_thunder_peak_7_attack', die: 'npc_thunder_peak_7_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_chainlightning'], rnd: [3, 3] } } },
  { id: 'thunder_peak_8', name: '暴風女妖', attr: 'wind', emoji: '🧝', magic: false, weight: 1, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 1.6, sprite: { idle: 'npc_thunder_peak_8_idle', walk: 'npc_thunder_peak_8_walk', attack: 'npc_thunder_peak_8_attack', die: 'npc_thunder_peak_8_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_tornado'], rnd: [3, 3] } } },
  { id: 'thunder_peak_9', name: '藍焰亡者', attr: 'lightning', emoji: '💙', magic: false, weight: 2, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, sprite: { idle: 'burning_damned_blue_idle', walk: 'burning_damned_blue_walk', attack: 'burning_damned_blue_attack', die: 'burning_damned_blue_die' }, scale: 1.4, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_thunderwall'], rnd: [3, 3] } } },
  { id: 'thunder_peak_10', name: '峰巔風靈', attr: 'wind', emoji: '🌀', magic: true, weight: 1, runSpeed: 18, atkSpeed: 1.25, atkRange: 24, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2, sprite: { idle: 'npc_thunder_peak_10_idle', walk: 'npc_thunder_peak_10_walk', attack: 'npc_thunder_peak_10_attack', die: 'npc_thunder_peak_10_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_haste'], rnd: [3, 3] } } },
  { id: 'thunder_peak_11', name: '奔雷麒麟', attr: 'lightning', emoji: '🦄', magic: false, weight: 1, runSpeed: 12, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2.4, sprite: { idle: 'npc_thunder_peak_11_idle', walk: 'npc_thunder_peak_11_walk', attack: 'npc_thunder_peak_11_attack', die: 'npc_thunder_peak_11_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_thunderorb'], rnd: [3, 3] } } },
  { id: 'thunder_peak_12', name: '天嵐之主', attr: 'wind', emoji: '🐉', magic: false, weight: 1, runSpeed: 30, atkSpeed: 1, atkRange: 6, sightRanges: { normal: 50, elite: 50, elite_adv: 50, boss: 50 }, scale: 2.4, sprite: { idle: 'npc_thunder_peak_12_idle', walk: 'npc_thunder_peak_12_walk', attack: 'npc_thunder_peak_12_attack', die: 'npc_thunder_peak_12_die' }, skills: { elite: { rnd: [2, 2] }, elite_adv: { rnd: [3, 3] }, boss: { ex: ['e_tornado'], rnd: [3, 3] } } }
];
var NPC_CONFIG_TABLE = {};
function registerNpcPool(zoneKey, pool) {
  (pool || []).forEach(function (entry, index) {
    var id = entry.id || (zoneKey + '_' + (index + 1));
    entry.id = id;
    NPC_CONFIG_TABLE[id] = {
      id: id,
      name: entry.name,
      attr: entry.attr || null,
      magic: !!entry.magic,
      appearance: entry.appearance || entry.emoji || '',
      emoji: entry.emoji || '',
      /* 序列幀圖像（NPC 表的站立／移動／攻擊／死亡圖像，檔名在 images/sprites/npc/）；沒有＝繼續用 emoji */
      sprite: entry.sprite || null,
      /* NPC 表的縮放比：相對預設大小的倍數，1＝不變（渲染器 makeEnemy 乘進體型） */
      scale: Number(entry.scale) > 0 ? Number(entry.scale) : 1,
      weight: Number(entry.weight) > 0 ? Number(entry.weight) : 1,
      sightRanges: entry.sightRanges || null,
      hpMult: Number(entry.hpMult) > 0 ? Number(entry.hpMult) : 1,
      atkMult: Number(entry.atkMult) > 0 ? Number(entry.atkMult) : 1,
      defMult: Number(entry.defMult) > 0 ? Number(entry.defMult) : 1,
      /* NPC 表的移動／攻擊三項（0＝表格留白＝沿用系統預設）：
         runSpeed 米/秒、atkSpeed 次/秒、atkRange 米；換算成戰場座標在 combat.js 的 npcCombatProfile。 */
      runSpeed: Number(entry.runSpeed) > 0 ? Number(entry.runSpeed) : 0,
      atkSpeed: Number(entry.atkSpeed) > 0 ? Number(entry.atkSpeed) : 0,
      atkRange: Number(entry.atkRange) > 0 ? Number(entry.atkRange) : 0,
      /* 各類型的敵人技能（NPC 表：專屬技能＝Skills2 敵人技能的群組ID、隨機技能數量上下限）。
         形狀 { elite: { ex: [id…], rnd: [下限, 上限] }, elite_adv: …, boss: … }；沒有的類型＝沒有技能。 */
      skills: entry.skills || null
    };
  });
}
registerNpcPool('desert', DESERT_POOL);
registerNpcPool('Icefield', ICEFIELD_POOL);
registerNpcPool('mist_forest', MIST_FOREST_POOL);
registerNpcPool('lava_mountain', LAVA_MOUNTAIN_POOL);
registerNpcPool('thunder_peak', THUNDER_PEAK_POOL);
registerNpcPool('swamp', SWAMP_POOL);
registerNpcPool('undead_mountains', UNDEAD_MOUNTAINS_POOL);
registerNpcPool('god_battlefield', GOD_BATTLEFIELD_POOL);
registerNpcPool('god_chaos', GOD_CHAOS_POOL);
registerNpcPool('god_sanctuary', GOD_SANCTUARY_POOL);

function weightedNpcEntries(pool) {
  return (pool || []).map(function (entry) {
    return { npcId: entry.id, weight: Number(entry.weight) || 1 };
  });
}
var ZONE_ENEMY_TABLES = {
  thunder_peak: weightedNpcEntries(THUNDER_PEAK_POOL),
  lava_mountain: weightedNpcEntries(LAVA_MOUNTAIN_POOL),
  mist_forest: weightedNpcEntries(MIST_FOREST_POOL),
  desert: weightedNpcEntries(DESERT_POOL),
  Icefield: weightedNpcEntries(ICEFIELD_POOL),
  swamp: weightedNpcEntries(SWAMP_POOL),
  undead_mountains: weightedNpcEntries(UNDEAD_MOUNTAINS_POOL),
  god_battlefield: weightedNpcEntries(GOD_BATTLEFIELD_POOL),
  god_chaos: weightedNpcEntries(GOD_CHAOS_POOL),
  god_sanctuary: weightedNpcEntries(GOD_SANCTUARY_POOL)
};

// 關卡設計的唯一入口：每張地圖都是有限關卡，後圖要求前圖通關。
// 倍率、關卡上限與前置條件由 config/CSV/Zones.csv 經 tools/apply_params.cjs 投影進來。
var ZONE_LIST = ["desert","Icefield","mist_forest","lava_mountain","swamp","thunder_peak","undead_mountains","god_battlefield","god_chaos","god_sanctuary"];
var REALMS = { human: { name: STR(211), emoji: '🌍', zones: ['desert', 'Icefield', 'mist_forest', 'lava_mountain', 'swamp', 'thunder_peak', 'undead_mountains'] }, god: { name: STR(212), emoji: '✨', zones: ['god_battlefield', 'god_chaos', 'god_sanctuary'] } };
var ZONES = {
  desert: { pool: DESERT_POOL, enemyTable: ZONE_ENEMY_TABLES.desert, name: "荒漠", emoji: "🏜️", realm: "human", maxStage: 100, bgm: "audio/zones/desert-ascendant.mp3", bgm2: "audio/zones/desert-ascendant_2.mp3", hpMult: 0.4, atkMult: 0.5, defMult: 0.3, aspdMult: 1, rewardMult: 1.1 },
  Icefield: { pool: ICEFIELD_POOL, enemyTable: ZONE_ENEMY_TABLES.Icefield, name: "冰原", emoji: "🧊", realm: "human", maxStage: 150, bgm: "audio/zones/desert-of-frozen-hearts.mp3", bgm2: "audio/zones/desert-of-frozen-hearts_2.mp3", reqZone: "desert", reqStage: 100, hpMult: 2, atkMult: 2, defMult: 1, aspdMult: 1.25, rewardMult: 1.2 },
  mist_forest: { pool: MIST_FOREST_POOL, enemyTable: ZONE_ENEMY_TABLES.mist_forest, name: "迷霧森林", emoji: "🌲", realm: "human", maxStage: 200, bgm: "audio/zones/mystic-forest-ascent.mp3", bgm2: "audio/zones/mystic-forest-ascent_2.mp3", reqZone: "Icefield", reqStage: 150, hpMult: 5, atkMult: 5, defMult: 2, aspdMult: 1.45, rewardMult: 1.3 },
  lava_mountain: { pool: LAVA_MOUNTAIN_POOL, enemyTable: ZONE_ENEMY_TABLES.lava_mountain, name: "熔岩山", emoji: "🌋", realm: "human", maxStage: 250, bgm: "audio/zones/black-crust-breaks.mp3", bgm2: "audio/zones/black-crust-breaks_2.mp3", reqZone: "mist_forest", reqStage: 200, hpMult: 8, atkMult: 10, defMult: 3.5, aspdMult: 1.5, rewardMult: 1.4 },
  swamp: { pool: SWAMP_POOL, enemyTable: ZONE_ENEMY_TABLES.swamp, name: "月影沼澤", emoji: "🌙", realm: "human", maxStage: 300, bgm: "audio/zones/swamp-pressure.mp3", bgm2: "audio/zones/swamp-pressure_2.mp3", reqZone: "lava_mountain", reqStage: 250, hpMult: 16, atkMult: 22, defMult: 4.5, aspdMult: 1.6, rewardMult: 1.5 },
  thunder_peak: { pool: THUNDER_PEAK_POOL, enemyTable: ZONE_ENEMY_TABLES.thunder_peak, name: "落雷峰", emoji: "🌩️", realm: "human", maxStage: 350, bgm: "audio/zones/tower-of-sin.mp3", reqZone: "swamp", reqStage: 300, hpMult: 36, atkMult: 45, defMult: 7, aspdMult: 1.7, rewardMult: 1.85 },
  undead_mountains: { pool: UNDEAD_MOUNTAINS_POOL, enemyTable: ZONE_ENEMY_TABLES.undead_mountains, name: "亡靈山脈", emoji: "⛰️", realm: "human", maxStage: 400, bgm: "audio/zones/undead-mountain-ascent.mp3", bgm2: "audio/zones/undead-mountain-ascent_2.mp3", reqZone: "thunder_peak", reqStage: 350, hpMult: 60, atkMult: 75, defMult: 12, aspdMult: 1.8, rewardMult: 2.25 },
  god_battlefield: { pool: GOD_BATTLEFIELD_POOL, enemyTable: ZONE_ENEMY_TABLES.god_battlefield, name: "太古戰場", emoji: "⚔️", realm: "god", maxStage: 450, reqZone: "undead_mountains", reqStage: 400, hpMult: 120, atkMult: 200, defMult: 25, aspdMult: 2, rewardMult: 4 },
  god_chaos: { pool: GOD_CHAOS_POOL, enemyTable: ZONE_ENEMY_TABLES.god_chaos, name: "混沌界", emoji: "🌀", realm: "god", maxStage: 500, reqZone: "god_battlefield", reqStage: 450, hpMult: 260, atkMult: 500, defMult: 60, aspdMult: 2, rewardMult: 8 },
  god_sanctuary: { pool: GOD_SANCTUARY_POOL, enemyTable: ZONE_ENEMY_TABLES.god_sanctuary, name: "永恒神殿", emoji: "✨", realm: "god", maxStage: 600, reqZone: "god_chaos", reqStage: 500, hpMult: 750, atkMult: 2000, defMult: 200, aspdMult: 2, rewardMult: 16 }
};
/* 各地圖的出怪設定（Zones 表右側六欄，由 tools/config_tables.cjs 重建整個物件）。
   欄位都是依關卡區間挑列：
     eliteChance  [最低關, 最高關, 機率%]            普通關每一波改出菁英群的機率
     eliteSize    [最低關, 最高關, 隻數, 權重]        一個菁英群的成員數
     elitePure    [最低關, 最高關, 機率%]            菁英群是全員菁英的機率（其餘為菁英帶小兵）
     mobCount     [最低關, 最高關, [[數量, 權重]…]]   每波小怪數量
     eliteCount   [最低關, 最高關, [[群數, 權重]…]]   菁英關每波的菁英群數
     bossCount    [最低關, 最高關, [[數量, 權重]…]]   BOSS 關每波 BOSS 數量 */
var ZONE_ENCOUNTER = {
  desert: {
    eliteChance: [[1,10,0], [11,50,0.25], [51,100,1]],
    eliteSize: [[1,100,2,90], [1,100,3,10]],
    elitePure: [[1,100,15]],
    mobCount: [[1,10,[[2,100]]], [11,20,[[2,75], [3,25]]], [21,50,[[1,50], [2,50], [3,50]]], [51,100,[[2,50], [3,50], [4,50], [5,50]]]],
    eliteCount: [[1,50,[[1,100]]], [51,100,[[1,100], [2,100]]]],
    bossCount: [[1,9999,[[1,100]]]]
  },
  Icefield: {
    eliteChance: [[1,100,1], [101,9999,2]],
    eliteSize: [[1,9999,2,50], [1,9999,3,40], [1,9999,4,10]],
    elitePure: [[1,9999,20]],
    mobCount: [[1,9999,[[1,10], [2,10], [3,40], [4,20], [5,5], [6,5]]]],
    eliteCount: [[1,9999,[[1,75], [2,75], [3,25]]]],
    bossCount: [[1,9999,[[1,100]]]]
  },
  mist_forest: {
    eliteChance: [[1,9999,5]],
    eliteSize: [[1,9999,2,50], [1,9999,3,40], [1,9999,4,10]],
    elitePure: [[1,9999,50]],
    mobCount: [[1,9999,[[1,3], [2,3], [3,3], [4,10], [5,40], [6,40], [7,5], [8,5], [9,5], [10,1], [11,1], [12,0.5]]]],
    eliteCount: [[1,9999,[[1,50], [2,50], [3,35], [4,35], [5,15], [6,15]]]],
    bossCount: [[1,9999,[[1,100]]]]
  },
  lava_mountain: {
    eliteChance: [[1,9999,5]],
    eliteSize: [[1,9999,2,50], [1,9999,3,40], [1,9999,4,10]],
    elitePure: [[1,9999,50]],
    mobCount: [[1,9999,[[1,3], [2,3], [3,3], [4,10], [5,40], [6,40], [7,5], [8,5], [9,5], [10,1], [11,1], [12,0.5]]]],
    eliteCount: [[1,9999,[[1,50], [2,50], [3,40], [4,40], [5,20], [6,20]]]],
    bossCount: [[1,9999,[[1,100]]]]
  },
  swamp: {
    eliteChance: [[1,9999,5]],
    eliteSize: [[1,9999,2,50], [1,9999,3,40], [1,9999,4,10]],
    elitePure: [[1,9999,50]],
    mobCount: [[1,9999,[[1,3], [2,3], [3,3], [4,10], [5,40], [6,40], [7,5], [8,5], [9,5], [10,1], [11,1], [12,0.5]]]],
    eliteCount: [[1,9999,[[3,50], [4,50], [5,40], [6,40], [7,20], [8,20]]]],
    bossCount: [[1,9999,[[1,100]]]]
  },
  thunder_peak: {
    eliteChance: [[1,9999,5]],
    eliteSize: [[1,9999,2,30], [1,9999,3,50], [1,9999,4,20]],
    elitePure: [[1,9999,50]],
    mobCount: [[1,9999,[[1,3], [2,3], [3,3], [4,10], [5,40], [6,40], [7,6], [8,6], [9,6], [10,2], [11,2], [12,1]]]],
    eliteCount: [[1,9999,[[3,50], [4,50], [5,40], [6,40], [7,20], [8,20]]]],
    bossCount: [[1,9999,[[1,100]]]]
  },
  undead_mountains: {
    eliteChance: [[1,9999,5]],
    eliteSize: [[1,9999,2,30], [1,9999,3,50], [1,9999,4,20]],
    elitePure: [[1,9999,60]],
    mobCount: [[1,9999,[[1,3], [2,3], [3,3], [4,10], [5,40], [6,40], [7,6], [8,6], [9,6], [10,2], [11,2], [12,1]]]],
    eliteCount: [[1,9999,[[4,50], [5,50], [6,40], [7,40], [8,20], [9,20]]]],
    bossCount: [[1,9999,[[1,100]]]]
  },
  god_battlefield: {
    eliteChance: [[1,9999,5]],
    eliteSize: [[1,9999,2,30], [1,9999,3,50], [1,9999,4,20]],
    elitePure: [[1,9999,60]],
    mobCount: [[1,9999,[[1,3], [2,3], [3,3], [4,10], [5,40], [6,40], [7,6], [8,6], [9,6], [10,3], [11,3], [12,1.5]]]],
    eliteCount: [[1,9999,[[4,20], [5,20], [6,40], [7,40], [8,20], [9,20]]]],
    bossCount: [[1,9999,[[1,100]]]]
  },
  god_chaos: {
    eliteChance: [[1,9999,6]],
    eliteSize: [[1,9999,3,30], [1,9999,4,50], [1,9999,5,20]],
    elitePure: [[1,9999,60]],
    mobCount: [[1,9999,[[1,3], [2,3], [3,3], [4,10], [5,40], [6,40], [7,6], [8,6], [9,6], [10,3], [11,3], [12,1.5]]]],
    eliteCount: [[1,9999,[[4,20], [5,20], [6,40], [7,40], [8,40], [9,20], [10,20]]]],
    bossCount: [[1,9999,[[1,100]]]]
  },
  god_sanctuary: {
    eliteChance: [[1,9999,7]],
    eliteSize: [[1,9999,3,30], [1,9999,4,50], [1,9999,5,20]],
    elitePure: [[1,9999,60]],
    mobCount: [[1,9999,[[1,3], [2,3], [3,3], [4,10], [5,30], [6,30], [7,10], [8,10], [9,10], [10,5], [11,5], [12,3]]]],
    eliteCount: [[1,9999,[[4,20], [5,20], [6,20], [7,40], [8,40], [9,40], [10,20], [11,20], [12,20]]]],
    bossCount: [[1,9999,[[1,100]]]]
  }
};

function zoneMaxStage(zoneKey) {
  var zone = ZONES[zoneKey] || ZONES.desert;
  return Math.max(1, Math.floor(Number(zone.maxStage) || 1));
}
function zoneBestProgress(zoneKey) {
  if (typeof G === 'undefined' || !G) return 1;
  if (G.stage && G.stage.zone === zoneKey) return Math.max(1, Number(G.stage.best) || 1);
  return Math.max(1, Number(G.zoneProgress && G.zoneProgress[zoneKey] && G.zoneProgress[zoneKey].best) || 1);
}
/* ---- 該地圖「實際已通關的最高關卡」（zoneProgress[zone].cleared）----
   best 是「可挑戰的最高關」＝已通關+1，且被地圖上限夾住：打贏最後一關後 best 仍停在上限，
   和「只打到倒數第二關」分不出來。任務「通關第 N 關」必須能判定最後
   一關，所以另存本欄。best 的語意與消費端（推關 UI、離線收益、地圖解鎖）完全不動。
   舊存檔沒有 cleared：以 best-1 回推——那正是本欄出現前 stageClear 的判定值，
   既有玩家的任務進度不會倒退（save.js sanitize 也做同一件事，這裡是保險）。 */
function zoneClearedStage(zoneKey) {
  if (typeof G === 'undefined' || !G) return 0;
  var zp = G.zoneProgress && G.zoneProgress[zoneKey];
  var cleared = zp ? Math.floor(Number(zp.cleared) || 0) : 0;
  return Math.max(0, cleared, zoneBestProgress(zoneKey) - 1);
}
// 通關一關時記錄（只增不減）。cleared 只存在 zoneProgress，不在 G.stage 鏡像一份，
// 避免多一組「切換場景要記得同步」的狀態。
function markZoneCleared(zoneKey, stage) {
  if (typeof G === 'undefined' || !G || !zoneKey) return;
  if (!G.zoneProgress) G.zoneProgress = {};
  var zp = G.zoneProgress[zoneKey];
  if (!zp || typeof zp !== 'object') { zp = { current: 1, best: 1 }; G.zoneProgress[zoneKey] = zp; }
  var n = Math.max(0, Math.floor(Number(stage) || 0));
  if (n > (Math.floor(Number(zp.cleared) || 0))) zp.cleared = n;
}
/* ---- 野外 BOSS 是否已被打過（每個 BOSS 每張地圖只打一次）----
   BOSS 階通關後 BOSS 不再出現，該關退回菁英規則（→ combat.js spawnFieldMonster）。
   判定直接讀「該地圖已通關的最高關」，不另存一份 BOSS 擊殺記錄：推關是逐關前進的，
   「已通關第 N 關」與「打贏第 N 關的 BOSS」是同一件事，多存一份就多一份要同步的狀態，
   舊存檔也不必 Migration。轉生保留關卡進度，所以打過的 BOSS 轉生後同樣不再出現。 */
function isFieldBossDefeated(zoneKey, stage) {
  var s = Math.floor(Number(stage) || 0);
  return s > 0 && zoneClearedStage(zoneKey) >= s;
}
function isZoneUnlocked(zoneKey) {
  return demoZoneOpen(zoneKey) && zoneUnlockedByProgress(zoneKey);
}
/* 依進度（前置地圖、轉生次數）是否解鎖，不看 demo 開放範圍——demo 版用它判斷「入口已出現、但未開放」 */
function zoneUnlockedByProgress(zoneKey) {
  var zone = ZONES[zoneKey];
  if (!zone) return false;
  if (!zone.reqZone && !zone.reqReincarnation) return true;
  if (zoneBestProgress(zoneKey) > 1) return true;
  if (zone.reqReincarnation && (!G || !G.player || Number(G.player.reincarnations) < zone.reqReincarnation)) return false;
  if (zone.reqZone && zoneClearedStage(zone.reqZone) < (zone.reqStage || zoneMaxStage(zone.reqZone))) return false;
  return true;
}
/* 依地圖與關卡區間的掉落配置。每一列為 [min, max, 裝備0~11機率, gem1~10, 附魔書, 太古精華, 神性之石, 符文階1~33機率]。
   以資料表集中管理，新增地圖或調整區間不需要改戰鬥公式。 */
var ZONE_STAGE_DROP_PROFILES = {  desert: [[1,10,[25,15,1,0,0,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.3,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[11,29,[35,20,10,2,0,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.3,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[30,49,[40,30,20,8,1,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.18517241,0.11482759,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[50,75,[40,30,20,12,2,0,0,0,0,0,0,0],[6,1.1,0.4,0,0,0,0,0,0,0],0,0,0,[0.1517778,0.11231557,0.03590663,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[76,100,[40,30,20,10,1.5,0,0,0,0,0,0,0],[8,1.4,0.5,0.1,0,0,0,0,0,0],0,0,0,[0.12561612,0.09295593,0.06878739,0.01264056,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]]],
  Icefield: [[1,49,[40,30,20,10,1,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.10867343,0.08041834,0.05950957,0.04403708,0.00736159,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[50,99,[40,30,20,10,2,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.09816833,0.07264457,0.05375698,0.03978017,0.02943732,0.00621263,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[100,125,[40,30,20,10,3,0,0,0,0,0,0,0],[10,2,1,0.5,0.1,0,0,0,0,0],0,1,1.5,[0.09332449,0.06906012,0.05110449,0.03781732,0.02798482,0.02070877,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[126,150,[40,30,20,15,8,0,0,0,0,0,0,0],[12,2,1,0.6,0.1,0,0,0,0,0],0,1,1.5,[0.08987752,0.06650936,0.04921693,0.03642053,0.02695119,0.01994388,0.01108059,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]]],
  mist_forest: [[1,49,[40,30,20,5,0,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.08803415,0.06514527,0.0482075,0.03567355,0.02639843,0.01953484,0.01445578,0.00255048,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[50,99,[40,30,20,10,1,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.0857067,0.06342296,0.04693299,0.03473041,0.02570051,0.01901837,0.0140736,0.01041446,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[100,149,[40,30,20,15,5,0,0,0,0,0,0,0],[10,2,1,0.5,0.1,0,0,0,0,0],0,1,1.5,[0.08356013,0.06183449,0.04575752,0.03386057,0.02505682,0.01854205,0.01372111,0.01015362,0.00751368,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[150,175,[40,30,20,18,10,2,0,0,0,0,0,0],[12,2,1,0.6,0.2,0,0,0,0,0],0,1,1.5,[0.08279987,0.06127191,0.04534121,0.0335525,0.02482885,0.01837335,0.01359628,0.01006124,0.00744532,0.00272948,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[176,200,[40,30,20,20,15,4,0,0,0,0,0,0],[12,2,1,0.6,0.3,0,0,0,0,0],0,1.5,2.25,[0.08203962,0.06070932,0.0449249,0.03324442,0.02460087,0.01820465,0.01347144,0.00996886,0.00737696,0.00545895,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]]],
  lava_mountain: [[1,49,[40,30,20,10,0,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.08163921,0.06041301,0.04470563,0.03308217,0.0244808,0.01811579,0.01340569,0.00992021,0.00734095,0.00543231,0.00146423,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[50,99,[50,40,30,20,10,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.0809496,0.05990271,0.044328,0.03280272,0.02427401,0.01796277,0.01329245,0.00983641,0.00727895,0.00538642,0.00398595,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[100,149,[50,40,30,20,15,2,0,0,0,0,0,0],[10,2,1,0.5,0.1,0,0,0,0,0],0,1,1.5,[0.08031908,0.05943612,0.04398273,0.03254722,0.02408494,0.01782286,0.01318892,0.0097598,0.00722225,0.00534446,0.0039549,0.00233671,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[150,199,[50,40,30,20,20,4,0,0,0,0,0,0],[12,2,1,0.6,0.2,0,0,0,0,0],0,1,1.5,[0.08002383,0.05921764,0.04382105,0.03242758,0.02399641,0.01775734,0.01314043,0.00972392,0.0071957,0.00532482,0.00394037,0.00291587,0.00051504,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[200,225,[50,40,30,20,20,6,0,0,0,0,0,0],[12,2,1,0.6,0.3,0,0,0,0,0],0,1.5,2.25,[0.07958804,0.05889515,0.04358241,0.03225098,0.02386573,0.01766064,0.01306887,0.00967097,0.00715651,0.00529582,0.00391891,0.00289999,0.00214599,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[226,250,[50,40,35,30,25,8,0,0,0,0,0,0],[12,2,1,0.6,0.4,0,0,0,0,0],0,2,3,[0.07958804,0.05889515,0.04358241,0.03225098,0.02386573,0.01766064,0.01306887,0.00967097,0.00715651,0.00529582,0.00391891,0.00289999,0.00214599,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]]],
  swamp: [[1,49,[40,30,20,10,0,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.0793229,0.05869895,0.04343722,0.03214354,0.02378622,0.01760181,0.01302534,0.00963875,0.00713267,0.00527818,0.00390585,0.00289033,0.00213884,0.00099939,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[50,99,[50,40,30,20,10,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.07916896,0.05858503,0.04335292,0.03208116,0.02374006,0.01756764,0.01300006,0.00962004,0.00711883,0.00526794,0.00389827,0.00288472,0.00213469,0.00157967,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[100,149,[50,40,30,20,15,0,0,0,0,0,0,0],[10,2,1,0.5,0.1,0,0,0,0,0],0,1,1.5,[0.07894157,0.05841676,0.0432284,0.03198902,0.02367187,0.01751719,0.01296272,0.00959241,0.00709838,0.0052528,0.00388708,0.00287644,0.00212856,0.00157514,0.00086167,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[150,199,[50,40,30,20,20,4,0,0,0,0,0,0],[12,2,1,0.6,0.2,0,0,0,0,0],0,1,1.5,[0.07886167,0.05835764,0.04318465,0.03195664,0.02364792,0.01749946,0.0129496,0.0095827,0.0070912,0.00524749,0.00388314,0.00287352,0.00212641,0.00157354,0.00116442,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[200,249,[50,40,30,20,20,6,0.2,0,0,0,0,0],[12,2,1,0.6,0.3,0,0,0,0,0],0,1.5,2.25,[0.07866743,0.0582139,0.04307829,0.03187793,0.02358967,0.01745636,0.0129177,0.0095591,0.00707373,0.00523456,0.00387358,0.00286645,0.00212117,0.00156967,0.00116155,0.00073892,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[250,275,[50,40,35,30,25,10,0.8,0,0,0,0,0],[12,3,1.5,0.8,0.4,0,0,0,0,0],0,2,3,[0.07863581,0.0581905,0.04306097,0.03186512,0.02358019,0.01744934,0.01291251,0.00955526,0.00707089,0.00523246,0.00387202,0.00286529,0.00212032,0.00156904,0.00116109,0.0008592,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[276,300,[50,40,35,30,25,15,1.2,0,0,0,0,0],[15,3,1.5,0.7,0.5,0,0,0,0,0],0,2,3,[0.07862916,0.05818558,0.04305733,0.03186242,0.02357819,0.01744786,0.01291142,0.00955445,0.00707029,0.00523202,0.00387169,0.00286505,0.00212014,0.0015689,0.00116099,0.00085913,0.00002538,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]]],
  thunder_peak: [[1,49,[40,30,20,10,0,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.0784695,0.05806743,0.0429699,0.03179773,0.02353032,0.01741244,0.0128852,0.00953505,0.00705594,0.00522139,0.00386383,0.00285923,0.00211583,0.00156572,0.00115863,0.00085739,0.00063447,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[50,99,[50,40,30,20,10,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.0784695,0.05806743,0.0429699,0.03179773,0.02353032,0.01741244,0.0128852,0.00953505,0.00705594,0.00522139,0.00386383,0.00285923,0.00211583,0.00156572,0.00115863,0.00085739,0.00063447,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[100,149,[50,40,30,20,15,4,0,0,0,0,0,0],[10,2,1,0.5,0.1,0,0,0,0,0],0,1,1.5,[0.07837141,0.05799485,0.04291619,0.03175798,0.0235009,0.01739067,0.01286909,0.00952313,0.00704712,0.00521487,0.003859,0.00285566,0.00211319,0.00156376,0.00115718,0.00085631,0.00063367,0.00037502,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[150,199,[50,40,30,20,20,6,0.4,0,0,0,0,0],[12,2,1,0.6,0.2,0,0,0,0,0],0,1,1.5,[0.07834689,0.0579767,0.04290276,0.03174804,0.02349355,0.01738523,0.01286507,0.00952015,0.00704491,0.00521323,0.00385779,0.00285477,0.00211253,0.00156327,0.00115682,0.00085605,0.00063347,0.00046877,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[200,249,[50,40,30,20,20,8,0.6,0,0,0,0,0],[12,2,1,0.6,0.3,0,0,0,0,0],0,1.5,2.25,[0.07829079,0.05793518,0.04287204,0.03172531,0.02347673,0.01737278,0.01285586,0.00951333,0.00703987,0.0052095,0.00385503,0.00285272,0.00211101,0.00156215,0.00115599,0.00085543,0.00063302,0.00046844,0.00021482,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[250,299,[50,40,35,30,25,10,1,0,0,0,0,0],[12,3,1.5,0.8,0.4,0,0,0,0,0],0,1.5,2.25,[0.0782564,0.05790974,0.04285321,0.03171137,0.02346642,0.01736515,0.01285021,0.00950915,0.00703677,0.00520721,0.00385334,0.00285147,0.00211009,0.00156146,0.00115548,0.00085506,0.00063274,0.00046823,0.00034649,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[300,325,[50,40,35,30,25,15,1.5,0,0,0,0,0],[15,3,1.5,0.7,0.5,0,0,0,0,0],0,2,3,[0.0782564,0.05790974,0.04285321,0.03171137,0.02346642,0.01736515,0.01285021,0.00950915,0.00703677,0.00520721,0.00385334,0.00285147,0.00211009,0.00156146,0.00115548,0.00085506,0.00063274,0.00046823,0.00034649,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],[326,350,[50,40,35,30,25,20,2,0,0,0,0,0],[15,3,1.5,0.8,0.7,0.1,0,0,0,0],0,2.5,3.75,[0.0781976,0.05786622,0.042821,0.03168754,0.02344878,0.0173521,0.01284055,0.00950201,0.00703149,0.0052033,0.00385044,0.00284933,0.0021085,0.00156029,0.00115462,0.00085442,0.00063227,0.00046788,0.00034623,0.00022544,0,0,0,0,0,0,0,0,0,0,0,0,0]]],
  undead_mountains: [[1,49,[40,30,20,10,0,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.07818958,0.05786029,0.04281661,0.03168429,0.02344638,0.01735032,0.01283924,0.00950103,0.00703077,0.00520277,0.00385005,0.00284903,0.00210829,0.00156013,0.0011545,0.00085433,0.0006322,0.00046783,0.00034619,0.00025618,0,0,0,0,0,0,0,0,0,0,0,0,0]],[50,99,[50,40,30,20,10,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.07818958,0.05786029,0.04281661,0.03168429,0.02344638,0.01735032,0.01283924,0.00950103,0.00703077,0.00520277,0.00385005,0.00284903,0.00210829,0.00156013,0.0011545,0.00085433,0.0006322,0.00046783,0.00034619,0.00025618,0,0,0,0,0,0,0,0,0,0,0,0,0]],[100,149,[50,40,30,20,15,0,0,0,0,0,0,0],[10,2,1,0.5,0.1,0,0,0,0,0],0,1,1.5,[0.0781402,0.05782375,0.04278957,0.03166428,0.02343157,0.01733936,0.01283113,0.00949503,0.00702633,0.00519948,0.00384762,0.00284724,0.00210695,0.00155915,0.00115377,0.00085379,0.0006318,0.00046753,0.00034598,0.00025602,0.00018946,0,0,0,0,0,0,0,0,0,0,0,0]],[150,199,[50,40,30,20,20,5,0,0,0,0,0,0],[12,2,1,0.6,0.2,0,0,0,0,0],0,1,1.5,[0.0781402,0.05782375,0.04278957,0.03166428,0.02343157,0.01733936,0.01283113,0.00949503,0.00702633,0.00519948,0.00384762,0.00284724,0.00210695,0.00155915,0.00115377,0.00085379,0.0006318,0.00046753,0.00034598,0.00025602,0.00018946,0,0,0,0,0,0,0,0,0,0,0,0]],[200,249,[50,40,30,20,20,10,0.6,0,0,0,0,0],[12,2,1,0.6,0.3,0,0,0,0,0],0,1.5,2.25,[0.07812195,0.05781024,0.04277958,0.03165689,0.0234261,0.01733531,0.01282813,0.00949282,0.00702468,0.00519827,0.00384672,0.00284657,0.00210646,0.00155878,0.0011535,0.00085359,0.00063166,0.00046743,0.00034589,0.00025596,0.00018941,0.00007007,0,0,0,0,0,0,0,0,0,0,0]],[250,299,[50,40,35,30,25,15,1,0,0,0,0,0],[12,3,1.5,0.8,0.4,0,0,0,0,0],0,1.5,2.25,[0.0781037,0.05779674,0.04276958,0.03164949,0.02342062,0.01733126,0.01282513,0.0094906,0.00702304,0.00519705,0.00384582,0.00284591,0.00210597,0.00155842,0.00115323,0.00085339,0.00063151,0.00046732,0.00034581,0.0002559,0.00018937,0.00014013,0,0,0,0,0,0,0,0,0,0,0]],[300,349,[50,40,35,30,25,20,3,0.5,0,0,0,0],[15,3,1.5,0.7,0.5,0,0,0,0,0],0,2,2.5,[0.0781037,0.05779674,0.04276958,0.03164949,0.02342062,0.01733126,0.01282513,0.0094906,0.00702304,0.00519705,0.00384582,0.00284591,0.00210597,0.00155842,0.00115323,0.00085339,0.00063151,0.00046732,0.00034581,0.0002559,0.00018937,0.00014013,0,0,0,0,0,0,0,0,0,0,0]],[350,375,[50,40,35,30,25,20,4,1.5,0,0,0,0],[15,3,1.5,0.8,0.7,0.1,0,0,0,0],0,2.2,2.5,[0.07807671,0.05777677,0.04275481,0.03163856,0.02341253,0.01732527,0.0128207,0.00948732,0.00702062,0.00519526,0.00384449,0.00284492,0.00210524,0.00155788,0.00115283,0.00085309,0.00063129,0.00046715,0.00034569,0.00025581,0.0001893,0.00014008,0.00010366,0,0,0,0,0,0,0,0,0,0]],[376,400,[50,40,35,30,25,20,5,2.5,0,0,0,0],[15,3,1.5,0.8,0.7,0.2,0,0,0,0],0,2.2,2.5,[0.07807671,0.05777677,0.04275481,0.03163856,0.02341253,0.01732527,0.0128207,0.00948732,0.00702062,0.00519526,0.00384449,0.00284492,0.00210524,0.00155788,0.00115283,0.00085309,0.00063129,0.00046715,0.00034569,0.00025581,0.0001893,0.00014008,0.00010366,0,0,0,0,0,0,0,0,0,0]]],
  god_battlefield: [[1,49,[40,30,20,10,0,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.07807671,0.05777677,0.04275481,0.03163856,0.02341253,0.01732527,0.0128207,0.00948732,0.00702062,0.00519526,0.00384449,0.00284492,0.00210524,0.00155788,0.00115283,0.00085309,0.00063129,0.00046715,0.00034569,0.00025581,0.0001893,0.00014008,0.00010366,0,0,0,0,0,0,0,0,0,0]],[50,99,[50,40,30,20,10,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.07807072,0.05777233,0.04275153,0.03163613,0.02341074,0.01732394,0.01281972,0.00948659,0.00702008,0.00519486,0.00384419,0.0028447,0.00210508,0.00155776,0.00115274,0.00085303,0.00063124,0.00046712,0.00034567,0.00025579,0.00018929,0.00014007,0.00010365,0.00002301,0,0,0,0,0,0,0,0,0]],[100,149,[50,40,30,20,15,0,0,0,0,0,0,0],[10,2,1,0.5,0.1,0,0,0,0,0],0,1,1.5,[0.07805675,0.057762,0.04274388,0.03163047,0.02340655,0.01732084,0.01281743,0.00948489,0.00701882,0.00519393,0.00384351,0.0028442,0.0021047,0.00155748,0.00115254,0.00085288,0.00063113,0.00046704,0.00034561,0.00025575,0.00018925,0.00014005,0.00010364,0.00007669,0,0,0,0,0,0,0,0,0]],[150,199,[50,40,30,20,20,8,0,0,0,0,0,0],[12,2,1,0.6,0.2,0,0,0,0,0],0,1,1.5,[0.07805675,0.057762,0.04274388,0.03163047,0.02340655,0.01732084,0.01281743,0.00948489,0.00701882,0.00519393,0.00384351,0.0028442,0.0021047,0.00155748,0.00115254,0.00085288,0.00063113,0.00046704,0.00034561,0.00025575,0.00018925,0.00014005,0.00010364,0.00007669,0,0,0,0,0,0,0,0,0]],[200,249,[50,40,30,20,20,10,1,0,0,0,0,0],[12,2,1,0.6,0.3,0,0,0,0,0],0,1.5,2.25,[0.07804937,0.05775653,0.04273983,0.03162748,0.02340433,0.01731921,0.01281621,0.009484,0.00701816,0.00519344,0.00384314,0.00284393,0.00210451,0.00155733,0.00115243,0.0008528,0.00063107,0.00046699,0.00034557,0.00025572,0.00018924,0.00014003,0.00010363,0.00007668,0.00002837,0,0,0,0,0,0,0,0]],[250,299,[50,40,35,30,25,15,2,0,0,0,0,0],[12,3,1.5,0.8,0.4,0,0,0,0,0],0,1.5,2.25,[0.07804199,0.05775107,0.04273579,0.03162449,0.02340212,0.01731757,0.012815,0.0094831,0.00701749,0.00519295,0.00384278,0.00284366,0.00210431,0.00155719,0.00115232,0.00085272,0.00063101,0.00046695,0.00034554,0.0002557,0.00018922,0.00014002,0.00010362,0.00007668,0.00005674,0,0,0,0,0,0,0,0]],[300,349,[50,40,35,30,25,20,6,1.5,0,0,0,0],[15,3,1.5,0.7,0.5,0,0,0,0,0],0,2,3,[0.07804199,0.05775107,0.04273579,0.03162449,0.02340212,0.01731757,0.012815,0.0094831,0.00701749,0.00519295,0.00384278,0.00284366,0.00210431,0.00155719,0.00115232,0.00085272,0.00063101,0.00046695,0.00034554,0.0002557,0.00018922,0.00014002,0.00010362,0.00007668,0.00005674,0,0,0,0,0,0,0,0]],[350,399,[50,40,35,30,25,20,10,2.5,0,0,0,0],[15,3,1.5,0.8,0.7,0.1,0,0,0,0],0,2.5,3.2,[0.07803456,0.05774558,0.04273173,0.03162148,0.02339989,0.01731592,0.01281378,0.0094822,0.00701683,0.00519245,0.00384241,0.00284339,0.00210411,0.00155704,0.00115221,0.00085263,0.00063095,0.0004669,0.00034551,0.00025568,0.0001892,0.00014001,0.00010361,0.00007667,0.00005673,0.00002855,0,0,0,0,0,0,0]],[400,449,[50,40,35,30,25,20,12,4,0,0,0.15,0],[15,3,1.5,0.8,0.7,0.2,0,0,0,0],0,2.5,3.2,[0.07803107,0.05774299,0.04272981,0.03162006,0.02339885,0.01731515,0.01281321,0.00948177,0.00701651,0.00519222,0.00384224,0.00284326,0.00210401,0.00155697,0.00115216,0.0008526,0.00063092,0.00046688,0.00034549,0.00025566,0.00018919,0.00014,0.0001036,0.00007666,0.00005673,0.00004198,0,0,0,0,0,0,0]],[450,500,[50,40,35,30,25,25,20,6,0,0,0.3,0],[15,3,1.5,1,0.8,0.3,0,0,0,0],0,2.5,3.2,[0.07803107,0.05774299,0.04272981,0.03162006,0.02339885,0.01731515,0.01281321,0.00948177,0.00701651,0.00519222,0.00384224,0.00284326,0.00210401,0.00155697,0.00115216,0.0008526,0.00063092,0.00046688,0.00034549,0.00025566,0.00018919,0.00014,0.0001036,0.00007666,0.00005673,0.00004198,0,0,0,0,0,0,0]]],
  god_chaos: [[1,49,[40,30,20,10,0,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.07803107,0.05774299,0.04272981,0.03162006,0.02339885,0.01731515,0.01281321,0.00948177,0.00701651,0.00519222,0.00384224,0.00284326,0.00210401,0.00155697,0.00115216,0.0008526,0.00063092,0.00046688,0.00034549,0.00025566,0.00018919,0.00014,0.0001036,0.00007666,0.00005673,0.00004198,0,0,0,0,0,0,0]],[50,99,[50,40,30,20,10,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.07802509,0.05773856,0.04272654,0.03161764,0.02339705,0.01731382,0.01281223,0.00948105,0.00701597,0.00519182,0.00384195,0.00284304,0.00210385,0.00155685,0.00115207,0.00085253,0.00063087,0.00046685,0.00034547,0.00025564,0.00018918,0.00013999,0.00010359,0.00007666,0.00005673,0.00004198,0.00002299,0,0,0,0,0,0]],[100,149,[50,40,30,20,15,0,0,0,0,0,0,0],[10,2,1,0.5,0.1,0,0,0,0,0],0,1,1.5,[0.07802299,0.05773701,0.04272539,0.03161679,0.02339642,0.01731335,0.01281188,0.00948079,0.00701579,0.00519168,0.00384184,0.00284296,0.00210379,0.00155681,0.00115204,0.00085251,0.00063086,0.00046683,0.00034546,0.00025564,0.00018917,0.00013999,0.00010359,0.00007666,0.00005673,0.00004198,0.00003106,0,0,0,0,0,0]],[150,199,[50,40,30,20,20,8,0,0,0,0,0,0],[12,2,1,0.6,0.2,0,0,0,0,0],0,1,1.5,[0.07802299,0.05773701,0.04272539,0.03161679,0.02339642,0.01731335,0.01281188,0.00948079,0.00701579,0.00519168,0.00384184,0.00284296,0.00210379,0.00155681,0.00115204,0.00085251,0.00063086,0.00046683,0.00034546,0.00025564,0.00018917,0.00013999,0.00010359,0.00007666,0.00005673,0.00004198,0.00003106,0,0,0,0,0,0]],[200,249,[50,40,30,20,20,10,1,0,0,0,0,0],[12,2,1,0.6,0.3,0,0,0,0,0],0,1.5,2.25,[0.07801928,0.05773427,0.04272336,0.03161528,0.02339531,0.01731253,0.01281127,0.00948034,0.00701545,0.00519143,0.00384166,0.00284283,0.00210369,0.00155673,0.00115198,0.00085247,0.00063083,0.00046681,0.00034544,0.00025563,0.00018916,0.00013998,0.00010359,0.00007665,0.00005672,0.00004198,0.00003106,0.00001425,0,0,0,0,0]],[250,299,[50,40,35,30,25,15,2,0,0,0,0,0],[12,3,1.5,0.8,0.4,0,0,0,0,0],0,1.5,2.25,[0.07801701,0.05773259,0.04272211,0.03161436,0.02339463,0.01731203,0.0128109,0.00948007,0.00701525,0.00519128,0.00384155,0.00284275,0.00210363,0.00155669,0.00115195,0.00085244,0.00063081,0.0004668,0.00034543,0.00025562,0.00018916,0.00013998,0.00010358,0.00007665,0.00005672,0.00004197,0.00003106,0.00002299,0,0,0,0,0]],[300,349,[50,40,35,30,25,20,6,1.5,0,0,0,0],[15,3,1.5,0.7,0.5,0,0,0,0,0],0,2,3,[0.07801701,0.05773259,0.04272211,0.03161436,0.02339463,0.01731203,0.0128109,0.00948007,0.00701525,0.00519128,0.00384155,0.00284275,0.00210363,0.00155669,0.00115195,0.00085244,0.00063081,0.0004668,0.00034543,0.00025562,0.00018916,0.00013998,0.00010358,0.00007665,0.00005672,0.00004197,0.00003106,0.00002299,0,0,0,0,0]],[350,399,[50,40,35,30,25,20,10,4,0,0,0,0],[15,3,1.5,0.8,0.7,0.1,0,0,0,0],0,2.2,3.2,[0.0780148,0.05773095,0.0427209,0.03161347,0.02339397,0.01731154,0.01281054,0.0094798,0.00701505,0.00519114,0.00384144,0.00284267,0.00210357,0.00155664,0.00115192,0.00085242,0.00063079,0.00046678,0.00034542,0.00025561,0.00018915,0.00013997,0.00010358,0.00007665,0.00005672,0.00004197,0.00003106,0.00002298,0.0000085,0,0,0,0]],[400,425,[50,40,35,30,25,20,12,10,0,0,0.4,0],[15,3,1.5,0.8,0.7,0.25,0,0,0,0],0,2.2,3.2,[0.07801259,0.05772931,0.04271969,0.03161257,0.0233933,0.01731104,0.01281017,0.00947953,0.00701485,0.00519099,0.00384133,0.00284259,0.00210351,0.0015566,0.00115188,0.00085239,0.00063077,0.00046677,0.00034541,0.0002556,0.00018915,0.00013997,0.00010358,0.00007665,0.00005672,0.00004197,0.00003106,0.00002298,0.00001701,0,0,0,0]],[426,549,[50,40,35,30,25,25,20,15,0,0,1,0],[15,3,1.5,1,0.8,0.4,0,0,0,0],0,2.4,3.2,[0.07801259,0.05772931,0.04271969,0.03161257,0.0233933,0.01731104,0.01281017,0.00947953,0.00701485,0.00519099,0.00384133,0.00284259,0.00210351,0.0015566,0.00115188,0.00085239,0.00063077,0.00046677,0.00034541,0.0002556,0.00018915,0.00013997,0.00010358,0.00007665,0.00005672,0.00004197,0.00003106,0.00002298,0.00001701,0,0,0,0]],[550,600,[50,40,35,30,25,25,20,20,0,0,2.5,0],[15,3,1.5,1,0.8,0.5,0,0,0,0],0,2.6,3.5,[0.07801259,0.05772931,0.04271969,0.03161257,0.0233933,0.01731104,0.01281017,0.00947953,0.00701485,0.00519099,0.00384133,0.00284259,0.00210351,0.0015566,0.00115188,0.00085239,0.00063077,0.00046677,0.00034541,0.0002556,0.00018915,0.00013997,0.00010358,0.00007665,0.00005672,0.00004197,0.00003106,0.00002298,0.00001701,0,0,0,0]]],
  god_sanctuary: [[1,49,[40,30,20,10,0,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.07801178,0.05772872,0.04271925,0.03161225,0.02339306,0.01731087,0.01281004,0.00947943,0.00701478,0.00519094,0.00384129,0.00284256,0.00210349,0.00155658,0.00115187,0.00085239,0.00063077,0.00046677,0.00034541,0.0002556,0.00018914,0.00013997,0.00010358,0.00007665,0.00005672,0.00004197,0.00003106,0.00002298,0.00001701,0.00000308,0,0,0]],[50,99,[50,40,30,20,10,0,0,0,0,0,0,0],[4,0.8,0.3,0,0,0,0,0,0,0],0,0,0,[0.07800931,0.05772689,0.0427179,0.03161125,0.02339232,0.01731032,0.01280964,0.00947913,0.00701456,0.00519077,0.00384117,0.00284247,0.00210343,0.00155653,0.00115184,0.00085236,0.00063075,0.00046675,0.0003454,0.00025559,0.00018914,0.00013996,0.00010357,0.00007664,0.00005672,0.00004197,0.00003106,0.00002298,0.00001701,0.00001259,0,0,0]],[100,149,[50,40,30,20,15,0,0,0,0,0,0,0],[10,2,1,0.5,0.1,0,0,0,0,0],0,1,1.5,[0.07800931,0.05772689,0.0427179,0.03161125,0.02339232,0.01731032,0.01280964,0.00947913,0.00701456,0.00519077,0.00384117,0.00284247,0.00210343,0.00155653,0.00115184,0.00085236,0.00063075,0.00046675,0.0003454,0.00025559,0.00018914,0.00013996,0.00010357,0.00007664,0.00005672,0.00004197,0.00003106,0.00002298,0.00001701,0.00001259,0,0,0]],[150,199,[50,40,30,20,20,8,0,0,0,0,0,0],[12,2,1,0.6,0.2,0,0,0,0,0],0,1,1.5,[0.07800931,0.05772689,0.0427179,0.03161125,0.02339232,0.01731032,0.01280964,0.00947913,0.00701456,0.00519077,0.00384117,0.00284247,0.00210343,0.00155653,0.00115184,0.00085236,0.00063075,0.00046675,0.0003454,0.00025559,0.00018914,0.00013996,0.00010357,0.00007664,0.00005672,0.00004197,0.00003106,0.00002298,0.00001701,0.00001259,0,0,0]],[200,249,[50,40,30,20,20,10,1,0,0,0,0,0],[12,2,1,0.6,0.3,0,0,0,0,0],0,1.5,2.25,[0.0780081,0.057726,0.04271724,0.03161076,0.02339196,0.01731005,0.01280944,0.00947898,0.00701445,0.00519069,0.00384111,0.00284242,0.00210339,0.00155651,0.00115182,0.00085235,0.00063074,0.00046674,0.00034539,0.00025559,0.00018914,0.00013996,0.00010357,0.00007664,0.00005672,0.00004197,0.00003106,0.00002298,0.00001701,0.00001259,0.00000466,0,0]],[250,299,[50,40,35,30,25,15,2,0,0,0,0,0],[12,3,1.5,0.8,0.4,0,0,0,0,0],0,1.5,2.25,[0.07800689,0.0577251,0.04271657,0.03161026,0.0233916,0.01730978,0.01280924,0.00947884,0.00701434,0.00519061,0.00384105,0.00284238,0.00210336,0.00155649,0.0011518,0.00085233,0.00063073,0.00046674,0.00034539,0.00025559,0.00018913,0.00013996,0.00010357,0.00007664,0.00005671,0.00004197,0.00003106,0.00002298,0.00001701,0.00001258,0.00000931,0,0]],[300,349,[50,40,35,30,25,20,6,1.5,0,0,0,0],[15,3,1.5,0.7,0.5,0,0,0,0,0],0,2,3,[0.07800689,0.0577251,0.04271657,0.03161026,0.0233916,0.01730978,0.01280924,0.00947884,0.00701434,0.00519061,0.00384105,0.00284238,0.00210336,0.00155649,0.0011518,0.00085233,0.00063073,0.00046674,0.00034539,0.00025559,0.00018913,0.00013996,0.00010357,0.00007664,0.00005671,0.00004197,0.00003106,0.00002298,0.00001701,0.00001258,0.00000931,0,0]],[350,399,[50,40,35,30,25,20,10,4,0,0,0,0],[15,3,1.5,0.8,0.7,0.1,0,0,0,0],0,2.5,3.2,[0.07800689,0.0577251,0.04271657,0.03161026,0.0233916,0.01730978,0.01280924,0.00947884,0.00701434,0.00519061,0.00384105,0.00284238,0.00210336,0.00155649,0.0011518,0.00085233,0.00063073,0.00046674,0.00034539,0.00025559,0.00018913,0.00013996,0.00010357,0.00007664,0.00005671,0.00004197,0.00003106,0.00002298,0.00001701,0.00001258,0.00000931,0,0]],[400,449,[50,40,35,30,25,20,12,10,0,0,0.5,0],[15,3,1.5,0.8,0.7,0.25,0,0,0,0],0,3,3.4,[0.07800557,0.05772412,0.04271585,0.03160973,0.0233912,0.01730949,0.01280902,0.00947867,0.00701422,0.00519052,0.00384099,0.00284233,0.00210332,0.00155646,0.00115178,0.00085232,0.00063071,0.00046673,0.00034538,0.00025558,0.00018913,0.00013996,0.00010357,0.00007664,0.00005671,0.00004197,0.00003106,0.00002298,0.00001701,0.00001258,0.00000931,0.0000051,0]],[450,499,[50,40,35,30,25,20,12,15,0,0,1.2,0],[15,3,1.5,1,0.8,0.4,0,0,0,0],0,3,3.4,[0.0780051,0.05772377,0.04271559,0.03160954,0.02339106,0.01730938,0.01280894,0.00947862,0.00701418,0.00519049,0.00384096,0.00284231,0.00210331,0.00155645,0.00115177,0.00085231,0.00063071,0.00046673,0.00034538,0.00025558,0.00018913,0.00013996,0.00010357,0.00007664,0.00005671,0.00004197,0.00003106,0.00002298,0.00001701,0.00001258,0.00000931,0.00000689,0]],[500,549,[50,40,35,30,25,25,20,18,0,0,1.8,0],[15,3,1.5,1,0.8,0.45,0,0,0,0],0,3.2,3.6,[0.0780051,0.05772377,0.04271559,0.03160954,0.02339106,0.01730938,0.01280894,0.00947862,0.00701418,0.00519049,0.00384096,0.00284231,0.00210331,0.00155645,0.00115177,0.00085231,0.00063071,0.00046673,0.00034538,0.00025558,0.00018913,0.00013996,0.00010357,0.00007664,0.00005671,0.00004197,0.00003106,0.00002298,0.00001701,0.00001258,0.00000931,0.00000689,0]],[550,575,[50,40,35,30,25,25,25,18,0,0,2.2,0],[15,3,1.5,1,0.8,0.5,0,0,0,0],0,3.2,3.8,[0.0780051,0.05772377,0.04271559,0.03160954,0.02339106,0.01730938,0.01280894,0.00947862,0.00701418,0.00519049,0.00384096,0.00284231,0.00210331,0.00155645,0.00115177,0.00085231,0.00063071,0.00046673,0.00034538,0.00025558,0.00018913,0.00013996,0.00010357,0.00007664,0.00005671,0.00004197,0.00003106,0.00002298,0.00001701,0.00001258,0.00000931,0.00000689,0]],[576,649,[50,40,35,30,25,25,25,20,0,0,3.5,0],[15,3,1.5,1,0.8,0.6,0,0,0,0],0,3.4,3.8,[0.07800505,0.05772373,0.04271556,0.03160952,0.02339104,0.01730937,0.01280893,0.00947861,0.00701417,0.00519049,0.00384096,0.00284231,0.00210331,0.00155645,0.00115177,0.00085231,0.00063071,0.00046673,0.00034538,0.00025558,0.00018913,0.00013996,0.00010357,0.00007664,0.00005671,0.00004197,0.00003106,0.00002298,0.00001701,0.00001258,0.00000931,0.00000689,2e-7]],[650,700,[50,50,50,40,30,30,30,25,0,0,6,0],[15,3,1.5,1,0.8,0.8,0,0,0,0],0,3.4,4,[0.07800505,0.05772373,0.04271556,0.03160952,0.02339104,0.01730937,0.01280893,0.00947861,0.00701417,0.00519049,0.00384096,0.00284231,0.00210331,0.00155645,0.00115177,0.00085231,0.00063071,0.00046673,0.00034538,0.00025558,0.00018913,0.00013996,0.00010357,0.00007664,0.00005671,0.00004197,0.00003106,0.00002298,0.00001701,0.00001258,0.00000931,0.00000689,2e-7]]]
};
var ZONE_STAGE_DROP_TABLE = {};
Object.keys(ZONE_STAGE_DROP_PROFILES).forEach(function (zoneKey) {
  ZONE_STAGE_DROP_TABLE[zoneKey] = ZONE_STAGE_DROP_PROFILES[zoneKey].map(function (row) {
    return { min: row[0], max: row[1], equipmentRates: row[2], materials: { gemRates: row[3], bookRate: row[4], ancientEssenceRate: row[5], dustRate: row[6], runeRates: row[7] } };
  });
});

function currentZoneDef() {
  return ZONES[(G.stage && G.stage.zone) || 'desert'] || ZONES.desert;
}

/* ---- 戰場座標（2026-08-12：格子 → 連續座標）----
   我方與敵人都帶 pos={x,y}（單位≈像素）。敵人每個 tick 朝我方**當前**位置逼近，
   走到接觸距離才停、才打得到人；我方也會自己跑（bfTickPlayer）。
   細節見 js/battlefield.js 檔頭。
   ⚠️ 這幾個值目前寫死在程式裡（使用者選擇「先寫死一個值」），
   定調之後再搬進參數表；BF_COLS×BF_ROWS 現在只代表「場上同時容納幾隻」。 */
var BF_UNIT = 60;              // 一個「身位」的長度；範圍技的 n×n 換算成半徑用
var BF_SPAWN_DIST = 440;       // 生成時離我方多遠（畫面外一點）
/* 遠方怪群是世界地點的預先配置；近身波次仍沿用 BF_SPAWN_DIST。
   距離與遊走半徑以米配置，位置在 battlefield.js 換算；參數表「4-遠方怪群」。 */
var FIELD_ENCOUNTER = {
  cellM: 100, preloadM: 160, minDistanceM: 70, maxGroups: 8, maxGroupSize: 4, minGroups: 4,
  roamRadiusM: 8, roamSpeedRatio: 0.25, roamWaitMin: 0.8, roamWaitMax: 2.5
};
var BF_CONTACT_DIST = 46;      // 走到這麼近就停（接觸）
/* 移動速度：我方與敵人各自獨立，互不換算——兩邊的手感要能分開調。
   唯一的設計前提是敵人要比我方慢，否則我方永遠脫離不了包圍，
   也就拉不出「後面的追兵一隻一隻趕上來」的隊形。 */
var BF_PLAYER_SPEED = 300;     // 我方移動速度（追擊與空場推進共用）
var BF_ENEMY_SPEED = 210;      // 敵人逼近速度（預設；NPC 表有填「移動速度」的敵人用自己的 runSpeed）
var BF_MELEE_RANGE = 50;       // 近戰攻擊距離（雙方共用；只比停止距離 46 多一點＝真的貼上才打得到）
var BF_RANGED_RANGE = 320;     // 魔法系敵人的預設攻擊距離（NPC 表有填「攻擊距離」的敵人用自己的 atkRange）
var BF_RANGED_STOP_RATIO = 0.92; // 遠程敵人停在射程的這個比例處站樁開火
var BF_BODY_RADIUS = 20;       // 一般敵人的體型半徑
var BF_BOSS_RADIUS = 52;       // BOSS 體型半徑（邊緣較早進入接觸距離）
var BF_OBSTACLE_MIN_M = 12;    // 地形障礙門檻（米）：野外擺件底座寬 ≥ 這麼多才擋路與擋近戰，見 js/battle-terrain.js

/* ---- 出怪間隔（參數表「表-固定參數／出怪間隔」一列兩個值）----
   a＝同一關內每一波的間隔、b＝切換到下一關（或換地圖）之後的間隔。
   兩者都是純定值：舊版的「× (1-移動速度%)」已取消，移動速度不再影響出怪節奏。
   全部地圖與關卡共用；地圖實際關卡上限仍由 Zones 表決定。 */
var FIELD_STAGE_SWITCH_DELAY = 3.0;

/* 陣亡之後，場上的敵人定格幾秒才整批淡出（唯一會清場的情況）。 */
var FIELD_DEATH_DESPAWN_DELAY = 3.0;

/* 新怪從畫面外走進戰場所需的時間（秒）。這段期間敵人「還沒進場」：
   不能被攻擊、也不會攻擊，走到定位才加入戰鬥（走到的當下立刻補上第一擊）。
   沒有這段的話，模擬層在敵人剛生成的那一瞬間就開打，但畫面上牠還在螢幕外，
   高等一刀秒殺時整場戰鬥會發生在看不見的地方。
   顯示層（js/battle-renderer.js）用同一個數字當進場動畫長度，兩邊必定同步。 */
var FIELD_ENEMY_ENTER_DELAY = 0.45;
var FIELD_ENEMY_ENTER_STAGGER = 0.08; // 同一波每隻再錯開一點，不要整排同時抵達

/* 同一關內每一波的出怪間隔（秒）＝參數表「出怪間隔」的 a。
   可以是單一數值，也可以是一組候選值（參數表填 {0.75,1,2}）：是陣列就每波等機率抽一個。
   全部地圖與關卡直接使用這份參數，不另設區間覆寫。 */
var FIELD_WAVE_SPAWN_INTERVAL = [0.75, 1, 1.5, 1.75, 2, 2, 2, 3, 3, 3, 4, 5];
var FIELD_ENEMY_DEATH_CLEAR_DELAY = 2.1; // 野外敵人死亡後保留戰鬥資訊時間（秒）；須長於 2 秒傷害飄字動畫
var REVIVE_DIE_SEC = 2.75;     // 倒地死亡動作長度（秒）＝3D 主角 Death 動畫原速長度；播完才開始 REVIVE_DELAY 倒數
var REVIVE_DELAY = 5.0;        // 死亡復活時間（秒）：死亡動作播完後才開始計算，倒地姿態維持整段倒數
var REVIVE_RISE_SEC = 1.5;     // 倒數結束後的起身動作（秒）：播完才開始新一輪戰鬥
/* 擊殺目標後隔多久才對下一隻出手（秒）。沒有這個間隔的話，一刀清掉一隻就會
   在同一個 tick 轉頭砍下一隻，看起來像瞬移連斬。0＝不等待。 */
var TARGET_SWITCH_DELAY = 0.35;
var FIELD_DEATH_STAGE_RETREAT = 10; // 野外死亡退回階段數

// ---- BOSS 高塔（元素 BOSS 以魔法攻擊） ----
var BOSS_LIST = [
  { name: '骷髏王', emoji: '💀', elem: 'fire', attr: 'fire', img: 'sprites/boss/boss_skeleton_king.png', id: 'tower_boss_1', sightRange: 50, model3d: { file: 'images/models/npc3d/boss1.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, runSpeed: 12, atkSpeed: 0.6, atkRange: 32, skills: { ex: ['e_meteor', 'e_moltenblast'], rnd: [4, 6] } },
  { name: '樹妖', emoji: '🌳', elem: 'ice', attr: 'ice', img: 'sprites/boss/boss_treant.png', id: 'tower_boss_2', sightRange: 50, runSpeed: 12, atkSpeed: 0.75, atkRange: 32, model3d: { file: 'images/models/npc3d/boss2.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.02, atkMult: 1.02, defMult: 1.02, hitMult: 1.01, dodgeMult: 1.01, skills: { ex: ['e_blizzard', 'e_frostnova'], rnd: [4, 6] } },
  { name: '惡魔首領', emoji: '💀', elem: 'lightning', attr: 'lightning', img: 'sprites/boss/boss3_character.png', id: 'tower_boss_3', sightRange: 50, runSpeed: 12, atkSpeed: 2, atkRange: 32, model3d: { file: 'images/models/npc3d/boss3.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.04, atkMult: 1.04, defMult: 1.04, hitMult: 1.02, dodgeMult: 1.02, skills: { ex: ['e_thunderorb', 'e_chainlightning'], rnd: [4, 6] } },
  { name: '角獸騎士', emoji: '🐎', elem: null, attr: 'lightning', img: 'sprites/boss/boss4_centaur.png', id: 'tower_boss_4', sightRange: 50, runSpeed: 21, atkSpeed: 1.5, atkRange: 5, model3d: { file: 'images/models/npc3d/boss4.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, scale: 1.2, hpMult: 1.06, atkMult: 1.06, defMult: 1.06, hitMult: 1.03, dodgeMult: 1.03, skills: { ex: ['e_charge', 'e_lightningspear'], rnd: [4, 6] } },
  { name: '惡鬼面', emoji: '🕷️', elem: null, attr: 'poison', img: 'sprites/boss/boss5_oni.png', id: 'tower_boss_5', sightRange: 50, runSpeed: 21, atkSpeed: 1, atkRange: 5, model3d: { file: 'images/models/npc3d/boss5.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, scale: 0.9, hpMult: 1.08, atkMult: 1.08, defMult: 1.08, hitMult: 1.04, dodgeMult: 1.04, skills: { ex: ['e_poisonspit', 'e_vampiric'], rnd: [4, 6] } },
  { name: '深淵領主', emoji: '😈', elem: null, attr: 'dark', img: 'sprites/boss/boss6_abyss.png', id: 'tower_boss_6', sightRange: 50, runSpeed: 21, atkSpeed: 2, atkRange: 5, model3d: { file: 'images/models/npc3d/boss6.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.1, atkMult: 1.1, defMult: 1.1, hitMult: 1.05, dodgeMult: 1.05, skills: { ex: ['e_darkzone', 'e_darkorbs'], rnd: [4, 6] } },
  { name: '岩怪', emoji: '🪨', elem: 'ice', attr: 'ice', img: 'sprites/boss/boss7_rock.png', id: 'tower_boss_7', sightRange: 50, runSpeed: 21, atkSpeed: 2, atkRange: 32, model3d: { file: 'images/models/npc3d/boss7.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.12, atkMult: 1.12, defMult: 1.12, hitMult: 1.06, dodgeMult: 1.06, skills: { ex: ['e_iceshards', 'e_waterprison'], rnd: [4, 6] } },
  { name: '石像鬼', emoji: '😈', elem: 'light', attr: 'light', img: 'sprites/boss/boss8_gargoyle.png', id: 'tower_boss_8', sightRange: 50, runSpeed: 21, atkSpeed: 2, atkRange: 32, model3d: { file: 'images/models/npc3d/boss8.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.14, atkMult: 1.14, defMult: 1.14, hitMult: 1.07, dodgeMult: 1.07, skills: { ex: ['e_fireball', 'e_heal'], rnd: [4, 6] } },
  { name: '綠蜥怪', emoji: '🌩️', elem: 'lightning', attr: 'lightning', img: 'sprites/boss/boss9_lizard.png', id: 'tower_boss_9', sightRange: 50, runSpeed: 21, atkSpeed: 1, atkRange: 32, model3d: { file: 'images/models/npc3d/boss9.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, scale: 0.9, hpMult: 1.16, atkMult: 1.16, defMult: 1.16, hitMult: 1.08, dodgeMult: 1.08, skills: { ex: ['e_tornado', 'e_lightningspear'], rnd: [4, 6] } },
  { name: '熔岩巨人', emoji: '🌑', elem: 'dark', attr: 'dark', img: 'sprites/boss/boss10_lava.png', id: 'tower_boss_10', sightRange: 50, runSpeed: 21, atkSpeed: 1.2, atkRange: 32, model3d: { file: 'images/models/npc3d/boss10.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.18, atkMult: 1.18, defMult: 1.18, hitMult: 1.09, dodgeMult: 1.09, skills: { ex: ['e_curse', 'e_manadrain'], rnd: [4, 6] } },
  { name: '骷髏王', emoji: '💀', elem: 'fire', attr: 'fire', img: 'sprites/boss/boss_skeleton_king.png', id: 'tower_boss_11', sightRange: 50, model3d: { file: 'images/models/npc3d/boss1_lv2.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.2, atkMult: 1.2, defMult: 1.2, hitMult: 1.1, dodgeMult: 1.1, skills: { ex: ['e_meteor', 'e_moltenblast'], rnd: [4, 6] } },
  { name: '樹人Ⅱ', emoji: '🌳', elem: 'ice', attr: 'ice', img: 'sprites/boss/boss_treant_lv2.png', id: 'tower_boss_12', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, model3d: { file: 'images/models/npc3d/boss2_lv2.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.22, atkMult: 1.22, defMult: 1.22, hitMult: 1.11, dodgeMult: 1.11, skills: { ex: ['e_blizzard', 'e_frostnova'], rnd: [4, 6] } },
  { name: '雷霆巨獸', emoji: '⚡', elem: 'lightning', attr: 'lightning', img: 'sprites/boss/boss3_character_lv2.png', id: 'tower_boss_13', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, model3d: { file: 'images/models/npc3d/boss3_lv2.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.24, atkMult: 1.24, defMult: 1.24, hitMult: 1.12, dodgeMult: 1.12, skills: { ex: ['e_thunderorb', 'e_chainlightning'], rnd: [4, 6] } },
  { name: '角獸騎士Ⅱ', emoji: '🐎', elem: null, attr: 'lightning', img: 'sprites/boss/boss4_centaur_lv2.png', id: 'tower_boss_14', sightRange: 50, runSpeed: 21, atkSpeed: 1, atkRange: 5, model3d: { file: 'images/models/npc3d/boss4_lv2.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.26, atkMult: 1.26, defMult: 1.26, hitMult: 1.13, dodgeMult: 1.13, skills: { ex: ['e_charge', 'e_lightningspear'], rnd: [4, 6] } },
  { name: '劇毒之母', emoji: '🕷️', elem: null, attr: 'poison', img: 'sprites/boss/boss5_oni_lv2.png', id: 'tower_boss_15', sightRange: 50, runSpeed: 21, atkSpeed: 1, atkRange: 5, model3d: { file: 'images/models/npc3d/boss5_lv2.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.28, atkMult: 1.28, defMult: 1.28, hitMult: 1.14, dodgeMult: 1.14, skills: { ex: ['e_poisonspit', 'e_vampiric'], rnd: [4, 6] } },
  { name: '深淵領主', emoji: '😈', elem: null, attr: 'dark', img: 'sprites/boss/boss6_abyss_lv2.png', id: 'tower_boss_16', sightRange: 50, runSpeed: 21, atkSpeed: 1, atkRange: 5, model3d: { file: 'images/models/npc3d/boss6_lv2.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.3, atkMult: 1.3, defMult: 1.3, hitMult: 1.15, dodgeMult: 1.15, skills: { ex: ['e_darkzone', 'e_darkorbs'], rnd: [4, 6] } },
  { name: '岩石怪', emoji: '🪨', elem: 'ice', attr: 'ice', img: 'sprites/boss/boss7_rock_lv2.png', id: 'tower_boss_17', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, model3d: { file: 'images/models/npc3d/boss7_lv2.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.32, atkMult: 1.32, defMult: 1.32, hitMult: 1.16, dodgeMult: 1.16, skills: { ex: ['e_iceshards', 'e_waterprison'], rnd: [4, 6] } },
  { name: '石像鬼', emoji: '😈', elem: 'light', attr: 'light', img: 'sprites/boss/boss8_gargoyle_lv2.png', id: 'tower_boss_18', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, model3d: { file: 'images/models/npc3d/boss8_lv2.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.34, atkMult: 1.34, defMult: 1.34, hitMult: 1.17, dodgeMult: 1.17, skills: { ex: ['e_fireball', 'e_heal'], rnd: [4, 6] } },
  { name: '風暴泰坦', emoji: '🌩️', elem: 'lightning', attr: 'lightning', img: 'sprites/boss/boss9_lizard_lv2.png', id: 'tower_boss_19', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, model3d: { file: 'images/models/npc3d/boss9_lv2.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.36, atkMult: 1.36, defMult: 1.36, hitMult: 1.18, dodgeMult: 1.18, skills: { ex: ['e_tornado', 'e_lightningspear'], rnd: [4, 6] } },
  { name: '熔岩巨人', emoji: '🌑', elem: 'dark', attr: 'dark', img: 'sprites/boss/boss10_lava_lv2.png', id: 'tower_boss_20', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, model3d: { file: 'images/models/npc3d/boss10_lv2.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.38, atkMult: 1.38, defMult: 1.38, hitMult: 1.19, dodgeMult: 1.19, skills: { ex: ['e_curse', 'e_manadrain'], rnd: [4, 6] } },
  { name: '骷髏王', emoji: '💀', elem: 'fire', attr: 'fire', img: 'sprites/boss/boss_skeleton_king.png', id: 'tower_boss_21', sightRange: 50, model3d: { file: 'images/models/npc3d/boss1_lv3.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.4, atkMult: 1.4, defMult: 1.4, hitMult: 1.2, dodgeMult: 1.2, skills: { ex: ['e_meteor', 'e_moltenblast'], rnd: [4, 6] } },
  { name: '樹人Ⅲ', emoji: '🌳', elem: 'ice', attr: 'ice', img: 'sprites/boss/boss_treant_lv3.png', id: 'tower_boss_22', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, model3d: { file: 'images/models/npc3d/boss2_lv3.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.42, atkMult: 1.42, defMult: 1.42, hitMult: 1.21, dodgeMult: 1.21, skills: { ex: ['e_blizzard', 'e_frostnova'], rnd: [4, 6] } },
  { name: '雷霆巨獸', emoji: '⚡', elem: 'lightning', attr: 'lightning', img: 'sprites/boss/boss3_character_lv3.png', id: 'tower_boss_23', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, model3d: { file: 'images/models/npc3d/boss3_lv3.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.44, atkMult: 1.44, defMult: 1.44, hitMult: 1.22, dodgeMult: 1.22, skills: { ex: ['e_thunderorb', 'e_chainlightning'], rnd: [4, 6] } },
  { name: '角獸騎士Ⅲ', emoji: '🐎', elem: null, attr: 'lightning', img: 'sprites/boss/boss4_centaur_lv3.png', id: 'tower_boss_24', sightRange: 50, runSpeed: 21, atkSpeed: 0.4, atkRange: 5, model3d: { file: 'images/models/npc3d/boss4_lv3.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.46, atkMult: 1.46, defMult: 1.46, hitMult: 1.23, dodgeMult: 1.23, skills: { ex: ['e_charge', 'e_lightningspear'], rnd: [4, 6] } },
  { name: '劇毒之母', emoji: '🕷️', elem: null, attr: 'poison', img: 'sprites/boss/boss5_oni_lv3.png', id: 'tower_boss_25', sightRange: 50, runSpeed: 21, atkSpeed: 0.4, atkRange: 5, model3d: { file: 'images/models/npc3d/boss5_lv3.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.48, atkMult: 1.48, defMult: 1.48, hitMult: 1.24, dodgeMult: 1.24, skills: { ex: ['e_poisonspit', 'e_vampiric'], rnd: [4, 6] } },
  { name: '深淵領主', emoji: '😈', elem: null, attr: 'dark', img: 'sprites/boss/boss6_abyss_lv3.png', id: 'tower_boss_26', sightRange: 50, runSpeed: 21, atkSpeed: 0.4, atkRange: 5, model3d: { file: 'images/models/npc3d/boss6_lv3.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.5, atkMult: 1.5, defMult: 1.5, hitMult: 1.25, dodgeMult: 1.25, skills: { ex: ['e_darkzone', 'e_darkorbs'], rnd: [4, 6] } },
  { name: '岩石怪', emoji: '🪨', elem: 'ice', attr: 'ice', img: 'sprites/boss/boss7_rock_lv3.png', id: 'tower_boss_27', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, model3d: { file: 'images/models/npc3d/boss7_lv3.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.52, atkMult: 1.52, defMult: 1.52, hitMult: 1.26, dodgeMult: 1.26, skills: { ex: ['e_iceshards', 'e_waterprison'], rnd: [4, 6] } },
  { name: '石像鬼', emoji: '😈', elem: 'light', attr: 'light', img: 'sprites/boss/boss8_gargoyle_lv3.png', id: 'tower_boss_28', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, model3d: { file: 'images/models/npc3d/boss8_lv3.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.54, atkMult: 1.54, defMult: 1.54, hitMult: 1.27, dodgeMult: 1.27, skills: { ex: ['e_fireball', 'e_heal'], rnd: [4, 6] } },
  { name: '風暴泰坦', emoji: '🌩️', elem: 'lightning', attr: 'lightning', img: 'sprites/boss/boss9_lizard_lv3.png', id: 'tower_boss_29', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, model3d: { file: 'images/models/npc3d/boss9_lv3.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.56, atkMult: 1.56, defMult: 1.56, hitMult: 1.28, dodgeMult: 1.28, skills: { ex: ['e_tornado', 'e_lightningspear'], rnd: [4, 6] } },
  { name: '熔岩巨人', emoji: '🌑', elem: 'dark', attr: 'dark', img: 'sprites/boss/boss10_lava_lv3.png', id: 'tower_boss_30', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, model3d: { file: 'images/models/npc3d/boss10_lv3.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.58, atkMult: 1.58, defMult: 1.58, hitMult: 1.29, dodgeMult: 1.29, skills: { ex: ['e_curse', 'e_manadrain'], rnd: [4, 6] } },
  { name: '骷髏王', emoji: '💀', elem: 'fire', attr: 'fire', img: 'sprites/boss/boss_skeleton_king.png', id: 'tower_boss_31', sightRange: 50, model3d: { file: 'images/models/npc3d/boss1.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.6, atkMult: 1.6, defMult: 1.6, hitMult: 1.3, dodgeMult: 1.3, skills: { ex: ['e_meteor', 'e_moltenblast'], rnd: [4, 6] } },
  { name: '骷髏王Ⅱ', emoji: '💀', elem: 'ice', attr: 'ice', img: 'sprites/boss/boss_skeleton_king_lv2.png', id: 'tower_boss_32', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, model3d: { file: 'images/models/npc3d/boss1_lv2.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.62, atkMult: 1.62, defMult: 1.62, hitMult: 1.31, dodgeMult: 1.31, skills: { ex: ['e_blizzard', 'e_frostnova'], rnd: [4, 6] } },
  { name: '雷霆巨獸', emoji: '⚡', elem: 'lightning', attr: 'lightning', img: 'sprites/boss/boss_thunder.png', id: 'tower_boss_33', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.64, atkMult: 1.64, defMult: 1.64, hitMult: 1.32, dodgeMult: 1.32, skills: { ex: ['e_thunderorb', 'e_chainlightning'], rnd: [4, 6] } },
  { name: '鋼鐵魔像', emoji: '🤖', elem: null, attr: 'lightning', img: 'sprites/boss/boss_iron.png', id: 'tower_boss_34', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 5, hpMult: 1.66, atkMult: 1.66, defMult: 1.66, hitMult: 1.33, dodgeMult: 1.33, skills: { ex: ['e_charge', 'e_shockwave'], rnd: [4, 6] } },
  { name: '劇毒之母', emoji: '🕷️', elem: 'poison', attr: 'poison', img: 'sprites/boss/boss_poison.png', id: 'tower_boss_35', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.68, atkMult: 1.68, defMult: 1.68, hitMult: 1.34, dodgeMult: 1.34, skills: { ex: ['e_poisonspit', 'e_vampiric'], rnd: [4, 6] } },
  { name: '深淵領主', emoji: '😈', elem: 'dark', attr: 'dark', img: 'sprites/boss/boss_abyss.png', id: 'tower_boss_36', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.7, atkMult: 1.7, defMult: 1.7, hitMult: 1.35, dodgeMult: 1.35, skills: { ex: ['e_darkzone', 'e_darkorbs'], rnd: [4, 6] } },
  { name: '亡靈霜龍', emoji: '🐲', elem: 'ice', attr: 'ice', img: 'sprites/boss/boss_dragon.png', id: 'tower_boss_37', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.72, atkMult: 1.72, defMult: 1.72, hitMult: 1.36, dodgeMult: 1.36, skills: { ex: ['e_iceshards', 'e_waterprison'], rnd: [4, 6] } },
  { name: '聖焰審判官', emoji: '😇', elem: 'light', attr: 'light', img: 'sprites/boss/boss_light.png', id: 'tower_boss_38', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.74, atkMult: 1.74, defMult: 1.74, hitMult: 1.37, dodgeMult: 1.37, skills: { ex: ['e_fireball', 'e_heal'], rnd: [4, 6] } },
  { name: '風暴泰坦', emoji: '🌩️', elem: 'lightning', attr: 'lightning', img: 'sprites/boss/boss_storm.png', id: 'tower_boss_39', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.76, atkMult: 1.76, defMult: 1.76, hitMult: 1.38, dodgeMult: 1.38, skills: { ex: ['e_tornado', 'e_lightningspear'], rnd: [4, 6] } },
  { name: '混沌之影', emoji: '🌑', elem: 'dark', attr: 'dark', img: 'sprites/boss/boss_chaos.png', id: 'tower_boss_40', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.78, atkMult: 1.78, defMult: 1.78, hitMult: 1.39, dodgeMult: 1.39, skills: { ex: ['e_curse', 'e_manadrain'], rnd: [4, 6] } },
  { name: '骷髏王', emoji: '💀', elem: 'fire', attr: 'fire', img: 'sprites/boss/boss_skeleton_king.png', id: 'tower_boss_41', sightRange: 50, model3d: { file: 'images/models/npc3d/boss1.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.8, atkMult: 1.8, defMult: 1.8, hitMult: 1.4, dodgeMult: 1.4, skills: { ex: ['e_meteor', 'e_moltenblast'], rnd: [4, 6] } },
  { name: '骷髏王Ⅱ', emoji: '💀', elem: 'ice', attr: 'ice', img: 'sprites/boss/boss_skeleton_king_lv2.png', id: 'tower_boss_42', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, model3d: { file: 'images/models/npc3d/boss1_lv2.glb', clips: { idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' } }, hpMult: 1.82, atkMult: 1.82, defMult: 1.82, hitMult: 1.41, dodgeMult: 1.41, skills: { ex: ['e_blizzard', 'e_frostnova'], rnd: [4, 6] } },
  { name: '雷霆巨獸', emoji: '⚡', elem: 'lightning', attr: 'lightning', img: 'sprites/boss/boss_thunder.png', id: 'tower_boss_43', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.84, atkMult: 1.84, defMult: 1.84, hitMult: 1.42, dodgeMult: 1.42, skills: { ex: ['e_thunderorb', 'e_chainlightning'], rnd: [4, 6] } },
  { name: '鋼鐵魔像', emoji: '🤖', elem: null, attr: 'lightning', img: 'sprites/boss/boss_iron.png', id: 'tower_boss_44', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 5, hpMult: 1.86, atkMult: 1.86, defMult: 1.86, hitMult: 1.43, dodgeMult: 1.43, skills: { ex: ['e_charge', 'e_shockwave'], rnd: [4, 6] } },
  { name: '劇毒之母', emoji: '🕷️', elem: 'poison', attr: 'poison', img: 'sprites/boss/boss_poison.png', id: 'tower_boss_45', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.88, atkMult: 1.88, defMult: 1.88, hitMult: 1.44, dodgeMult: 1.44, skills: { ex: ['e_poisonspit', 'e_vampiric'], rnd: [4, 6] } },
  { name: '深淵領主', emoji: '😈', elem: 'dark', attr: 'dark', img: 'sprites/boss/boss_abyss.png', id: 'tower_boss_46', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.9, atkMult: 1.9, defMult: 1.9, hitMult: 1.45, dodgeMult: 1.45, skills: { ex: ['e_darkzone', 'e_darkorbs'], rnd: [4, 6] } },
  { name: '亡靈霜龍', emoji: '🐲', elem: 'ice', attr: 'ice', img: 'sprites/boss/boss_dragon.png', id: 'tower_boss_47', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.92, atkMult: 1.92, defMult: 1.92, hitMult: 1.46, dodgeMult: 1.46, skills: { ex: ['e_iceshards', 'e_waterprison'], rnd: [4, 6] } },
  { name: '聖焰審判官', emoji: '😇', elem: 'light', attr: 'light', img: 'sprites/boss/boss_light.png', id: 'tower_boss_48', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.94, atkMult: 1.94, defMult: 1.94, hitMult: 1.47, dodgeMult: 1.47, skills: { ex: ['e_fireball', 'e_heal'], rnd: [4, 6] } },
  { name: '風暴泰坦', emoji: '🌩️', elem: 'lightning', attr: 'lightning', img: 'sprites/boss/boss_storm.png', id: 'tower_boss_49', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.96, atkMult: 1.96, defMult: 1.96, hitMult: 1.48, dodgeMult: 1.48, skills: { ex: ['e_tornado', 'e_lightningspear'], rnd: [4, 6] } },
  { name: '混沌之影', emoji: '🌑', elem: 'dark', attr: 'dark', img: 'sprites/boss/boss_chaos.png', id: 'tower_boss_50', sightRange: 50, runSpeed: 21, atkSpeed: 3, atkRange: 32, hpMult: 1.98, atkMult: 1.98, defMult: 1.98, hitMult: 1.49, dodgeMult: 1.49, skills: { ex: ['e_curse', 'e_manadrain'], rnd: [4, 6] } }
];
/* ---- 高塔 BOSS 各塔獨立參數 ----
   試煉之塔(1~50)／地獄之塔(51~100)／煉獄之塔(101~150) 三套獨立設定，
   由 towerBossCfg(floor)（formula.js §4）依樓層選用；
   數值來自參數表「4-高塔BOSS」各列（apply_params 以物件名＋欄位錨定）。
   hpMult/atkMult/defMult 為「直接乘基準值」的總倍率（各塔獨立、不再鏈乘）。 */
var TOWER_BOSS_TRIAL = {                                  // 試煉之塔 1~50 層
  refStageBase: 4, refStagePerFloor: 5,                   // 對應野外階段 = base + 樓層×perFloor
  levelBonus: 3,                                          // BOSS 等級 = 對應階段 + levelBonus
  hitBase: 200, hitPerFloor: 70,                          // 命中率 = hitBase + 樓層×hitPerFloor
  hpMult: 20, atkMult: 3, defMult: 10,                    // 生命/攻擊/物魔防 = 基準 × 倍率
  ctrlRes: 70,                                            // 控制抵抗%（攻速改由 NPC 表 tower_boss 列逐隻設定）
  dodgeBase: 8, dodgeCap: 10000000, dodgePerFloor: 15,   // 閃避 = min(base + 樓層×per, cap)%
  elemMult: 3,                                            // 元素附傷 = 總魔攻 × elemMult
  xpMult: 2,                                              // 經驗 = 建議野外階段普通怪經驗 × xpMult
  timeLimit: 60, enrageTime: 40, enrageMult: 3, chargePeriod: 8 // 戰鬥規則：限時/狂暴檢查秒/狂暴倍率/蓄力周期秒
};
var TOWER_BOSS_HELL = {                                   // 地獄之塔 51~100 層
  refStageBase: 4, refStagePerFloor: 5,
  levelBonus: 3,
  hitBase: 200, hitPerFloor: 70,
  hpMult: 400, atkMult: 15, defMult: 10,
  ctrlRes: 70,
  dodgeBase: 8, dodgeCap: 10000000, dodgePerFloor: 17,
  elemMult: 3,
  xpMult: 2,
  timeLimit: 60, enrageTime: 40, enrageMult: 3, chargePeriod: 8
};
var TOWER_BOSS_PURGATORY = {                              // 煉獄之塔 101~150 層
  refStageBase: 4, refStagePerFloor: 5,
  levelBonus: 3,
  hitBase: 200, hitPerFloor: 70,
  hpMult: 4000, atkMult: 75, defMult: 10,
  ctrlRes: 70,
  dodgeBase: 8, dodgeCap: 10000000, dodgePerFloor: 20,
  elemMult: 3,
  xpMult: 2,
  timeLimit: 60, enrageTime: 40, enrageMult: 3, chargePeriod: 8
};
var TOWER_TRIAL_MAX_FLOOR = 50;
var TOWER_HELL_MAX_FLOOR = 100;
var TOWER_PURGATORY_MAX_FLOOR = 150;
var TOWER_MAX_FLOOR = TOWER_PURGATORY_MAX_FLOOR;
// 高塔挑戰金幣消耗分層：cost = round(a × 樓層^b)，依樓層落在哪一段選用該段的 a/b。
// 段落取自參數表「4-高塔BOSS／挑戰金幣消耗」（格式 {下限~上限,a=,b=}）；超過最高段的樓層沿用最後一段。
var TOWER_CHALLENGE_COST_TIERS = [
  { min: 1, max: 50, a: 10000, b: 1.8 },
  { min: 51, max: 100, a: 50000, b: 2 },
  { min: 101, max: 150, a: 100000, b: 2.2 }
];
// 高塔限時（秒）：各塔獨立（TOWER_BOSS_*.timeLimit），依樓層選塔。
function towerTimeLimitWithTalents(floor) {
  // 遺物「封魔令」：BOSS 戰鬥時間 +N 秒（js/relic.js；兩端共載，主執行緒讀 header 面板的遺物等級）
  return towerBossCfg(floor).timeLimit + (typeof relicValue === 'function' ? relicValue('towerBossTime') : 0);
}
var TOWER_ENRAGE_HP = 50;      // 血量高於 50% 觸發（玩家「狂暴閾值」屬性可提高此門檻）；全塔共用

// ---- 自動機組零件 ----
/* 零件數值 = 基礎值 + 每級增加值 × (等級 - 1)（T1~T10）；node 決定可安裝的節點。
   分解槽零件（node:'salvage'）多樣化：產量倍率、精粹強化與分解事件；零件不再由野外／高塔掉落。
   效果掛勾在 factory.js 的 doSalvage（以 partBonus('salvage', key) 讀取）。 */
var PART_TYPES = {
  // === 分解槽（Salvage）：10 種，涵蓋速度 / 產量 / 精華 / 分解事件 ===
  speedGear: { name: '加速齒輪', emoji: '⚙️', node: 'salvage', desc: STR(1349), base: 25, perLevel: 25 },
  scrapForge: { name: '碎片熔煉爐', emoji: '🔥', node: 'salvage', desc: STR(1350), base: 20, perLevel: 20 },
  goldSluice: { name: '淘金濾網', emoji: '💰', node: 'salvage', desc: STR(1351), base: 3, perLevel: 1.5 },
  extractLens: { name: '精粹透鏡', emoji: '🔬', node: 'salvage', desc: STR(1352), base: 20, perLevel: 20 },
  knowledgeCore: { name: '知識核心', emoji: '📚', node: 'salvage', desc: STR(1353), base: 3, perLevel: 1.5 },
  gemCollector: { name: '寶石採集器', emoji: '💎', node: 'salvage', desc: STR(1354), base: 3, perLevel: 1.5 },
  luckHeart: { name: '幸運之心', emoji: '💖', node: 'salvage', desc: STR(1355), base: 3, perLevel: 1.5 },
  ancientEssenceRate: { name: '太古精華萃取器', emoji: '🧬', node: 'salvage', desc: STR(1356), base: 25, perLevel: 25 },
  furnaceCore: { name: '熔爐核心', emoji: '♨️', node: 'salvage', desc: STR(1357), base: 5, perLevel: 2.5 }
};
var PART_MAX_TIER = 10;
// 零件升級費用 = a + b × c^升級後目標等級；T5 -> T6 代入 6。
var PART_UPGRADE_COST_A = 20000;
var PART_UPGRADE_COST_B = 10000;
var PART_UPGRADE_COST_C = 6;
var NODE_NAMES = { filter: STR(35), salvage: STR(1033), synth: STR(36), enchant: STR(1034), upgrade: STR(37) };
var PART_SLOTS_PER_NODE = 2;   // 每個可安裝節點的零件槽數（預設；可由 PART_SLOTS 覆寫）
var PART_SLOTS = { synth: 2 }; // 各節點零件槽數（分解槽使用金幣解鎖，見 formula.js salvageSlotCount）
function slotsForNode(node) {
  if (node === 'salvage') return salvageSlotCount(); // 分解槽使用金幣解鎖至 20 格
  return PART_SLOTS[node] || PART_SLOTS_PER_NODE;
}
var PART_KEEP_PER_KEY = 10;    // 舊存檔相容常數；新制不再建立零件庫存

// ---- 生產線 ----
var CONVEYOR_CAP = 20000;      // 輸送帶固定硬上限；超出的新裝備直接丟棄
var SYNTH_BUFFER_CAP = 30;     // 合成暫存區固定容量
var INVENTORY_CAP = 100;       // 背包基礎容量（參數表「7-容量／背包容量」a）
var INVENTORY_MAX = 1000;      // 背包擴充上限（含基礎容量，可自訂；參數表「7-容量／背包容量」b）
// 背包擴充費用：a + b × c^購買次數（購買次數 = 已擴充次數 + 1）；參數表「7-容量／背包擴充費用」a/b/c
var INVENTORY_EXPAND_COST_BASE = 10000;  // a＝基值
var INVENTORY_EXPAND_COST_MULT = 10000;  // b＝擴充倍數
var INVENTORY_EXPAND_COST_RATE = 1.02;   // c＝指數底
var FACTORY_BASE_INTERVAL = 2.0; // 生產線基礎處理間隔（秒/件）
var SYNTHESIS_ENABLED = false; // 合成節點暫時關閉；合成專用零件不進熔爐分解格
var SYNTH_GREAT_BASE = 5;        // 合成大成功基礎機率 %

function isFactoryNodeEnabled(node) {
  return node !== 'synth' || SYNTHESIS_ENABLED;
}
// 強化成功率公式 upgradeSuccessBase → 集中於 js/formula.js §7

// ---- 熔爐（正式版；原「新熔爐」合併取代舊生產線輸送帶/篩選/分解槽）----
// 拆解產出沿用舊分解槽規則（碎片/金幣/附魔精華/太古精華 → factory.js doSalvage、
// formula.js salvageResult）；零件加成改由各熔爐零件格提供。專屬材料系統已移除。
var NEW_FORGE_MAX = 12;            // 熔爐座數硬上限（實際可設數量與轉生連動 → formula.js newForgeMaxFurnaces）
var NEW_FORGE_BASE_FURNACES = 2;   // 0 轉可設熔爐數
var NEW_FORGE_FURNACE_PER_REINC = 1; // 每 1 轉再多可設熔爐數
var NEW_FORGE_INTERVAL = 2.0;      // 每座熔爐入爐間隔（秒/件）
var NEW_FORGE_QUEUE_CAP = 20000;   // 佇列「總量」上限＝總佇列＋各爐專屬佇列合計；滿載時新裝備丟棄（同舊輸送帶滿載規則，並防存檔膨脹）
var NEW_FORGE_FURNACE_QUEUE_CAP = 9999; // 每座熔爐專屬佇列上限（帶尾 +N 顯示封頂同值）
var NEW_FORGE_BELT_CAP = 30;       // 傳送帶在途件數上限（原 10 ×3）
var NEW_FORGE_BELT_SHOW = 30;      // 傳送帶顯示件數上限（＝容量全顯；帶滿時以常見遊戲視窗寬約 8 成滿）
var NEW_FORGE_ROUTE_PER_TICK = NEW_FORGE_BELT_CAP; // 每輪路由每座熔爐可分派件數＝帶容量：單輪足以補滿空帶，配合平均分流不餓死後面的熔爐（原 5 過低，加速齒輪快爐會吃光額度）
var NEW_FORGE_NAME = STR(1358);
var NEW_FORGE_EMOJI = '🔥';
var NEW_FORGE_DESC = STR(1359);
var NEW_FORGE_IMAGE = 'images/furnace_LV1.png'; // 熔爐大圖（統一）
// 零件置入格：每爐由初始格數起、金幣逐格解鎖至上限（格數見下方常數；成本公式 → formula.js newForgePartSlotCost）
var NEW_FORGE_PART_SLOTS_INITIAL = 3;
var NEW_FORGE_PART_SLOTS_MAX = 8;
var NEW_FORGE_SLOT_COST_A = 10000;
var NEW_FORGE_SLOT_COST_B = 10000;
var NEW_FORGE_SLOT_COST_C = 2;
var NEW_FORGE_SLOT_COST_D = 3;

// ---- 寶石 ----
/* GEM_MAX_LEVEL = 一般寶石與高階能力曲線的分界。
   寶石頁可直接合成至 GEM_FORGE_MAX_LEVEL；神鑄法陣仍保留原有路徑。
   高階能力曲線見 gemStatValue → js/formula.js §8。 */
var GEM_MAX_LEVEL = 5;
var GEM_FORGE_MAX_LEVEL = 10;
var GEM_NAMES = ['', STR(1360), STR(1361), STR(1362), STR(1363), STR(1364), STR(1365), STR(1366), STR(1367), STR(1368), STR(1369)];

/* 寶石種類：鑲嵌到裝備插槽後生效。
   stat 對應 computeStats 的聚合桶（aspd 會轉為 aspdPct）；
   enabled 對應配置表「開放」；關閉種類保留定義供舊物品顯示及既有鑲嵌屬性使用。
   values＝1~10 階的能力值，逐階直接寫出（配置表 Gems 的「1級～10級」欄，formula.js gemStatValue 直接查表）。
   注意：本區塊由 config_tables 從 Gems 表整段重建，區塊內的註解不會保留，說明一律寫在這裡。 */
var GEM_TYPES = {
  ruby: { name: '紅寶石', emoji: '🔴', stat: 'atkFlat', statName: '物理攻擊', pct: false, values: [8, 12, 20, 32, 50, 100, 200, 400, 800, 1600], enabled: true, dropLevels: [[1, 99999, 1]] },
  sapphire: { name: '藍寶石', emoji: '🔵', stat: 'matkFlat', statName: '魔法攻擊', pct: false, values: [8, 12, 20, 32, 50, 100, 200, 400, 800, 1600], enabled: true, dropLevels: [[1, 99999, 1]] },
  topaz: { name: '黃玉', emoji: '🟡', stat: 'hpFlat', statName: '生命值', pct: false, values: [30, 75, 140, 190, 250, 500, 1000, 2000, 4000, 8000], enabled: true, dropLevels: [[1, 99999, 1]] },
  emerald: { name: '綠寶石', emoji: '🟢', stat: 'hpRegen', statName: '生命恢復/秒', pct: false, values: [3, 7, 12, 20, 30, 60, 120, 240, 480, 960], enabled: true, dropLevels: [[1, 99999, 1]] },
  iolite: { name: '堇青石', emoji: '🔮', stat: 'mpFlat', statName: '法力值', pct: false, values: [10, 20, 35, 60, 100, 200, 400, 800, 1600, 3200], enabled: true, dropLevels: [[1, 99999, 1]] },
  kyanite: { name: '藍晶石', emoji: '💧', stat: 'mpRegen', statName: '法力恢復/秒', pct: false, values: [1, 2.5, 4.4, 6.4, 10, 20, 40, 80, 160, 320], enabled: true, dropLevels: [[1, 99999, 1]] },
  diamond: { name: '鑽石', emoji: '⚪', stat: 'defFlat', statName: '物理防禦', pct: false, values: [8, 12, 20, 30, 50, 100, 200, 400, 800, 1600], enabled: true, dropLevels: [[1, 99999, 1]] },
  lapis: { name: '青金石', emoji: '🔷', stat: 'mdefFlat', statName: '魔法防禦', pct: false, values: [8, 12, 20, 30, 50, 100, 200, 400, 800, 1600], enabled: true, dropLevels: [[1, 99999, 1]] },
  amethyst: { name: '紫水晶', emoji: '🟣', stat: 'critRate', statName: '暴擊率%', pct: true, values: [1, 1.5, 2.5, 3.6, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 99999, 1]] },
  garnet: { name: '石榴石', emoji: '🟠', stat: 'critDmg', statName: '暴擊傷害%', pct: true, values: [5, 10, 15, 25, 35, 70, 140, 280, 560, 1120], enabled: true, dropLevels: [[1, 99999, 1]] },
  opal: { name: '蛋白石', emoji: '🩵', stat: 'aspd', statName: '攻擊速度%', pct: true, values: [1, 1.8, 3, 5, 8, 16, 32, 64, 128, 256], enabled: true, dropLevels: [[1, 99999, 1]] },
  onyx: { name: '黑曜石', emoji: '⚫', stat: 'lifesteal', statName: '吸血', pct: false, values: [2, 5, 7, 12, 20, 40, 80, 160, 320, 640], enabled: true, dropLevels: [[1, 99999, 1]] },
  manastone: { name: '魔晶石', emoji: '🟪', stat: 'manaSteal', statName: '吸魔', pct: false, values: [1, 2, 3, 5, 7, 14, 28, 56, 112, 224], enabled: true, dropLevels: [[1, 99999, 1]] },
  moonstone: { name: '月光石', emoji: '🌙', stat: 'evasion', statName: '閃避率%', pct: true, values: [1, 1.8, 2.8, 3.8, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 99999, 1]] },
  catseye: { name: '貓眼石', emoji: '👁️', stat: 'hit', statName: '命中率%', pct: true, values: [1.2, 2, 3.2, 4.5, 6.5, 13, 26, 52, 104, 208], enabled: true, dropLevels: [[1, 99999, 1]] },
  sunstone: { name: '太陽石', emoji: '☀️', stat: 'luck', statName: '幸運值', pct: false, values: [1.5, 3.6, 6.3, 9.6, 13.5, 27, 54, 108, 216, 432], enabled: true, dropLevels: [[1, 99999, 1]] },
  piercePhys: { name: '穿甲寶石', emoji: '🗡️', stat: 'pPen', statName: '物理穿透%', pct: true, values: [10, 20, 30, 40, 50, 100, 200, 400, 800, 1600], enabled: true, dropLevels: [[1, 99999, 1]] },
  pierceMagic: { name: '穿魔寶石', emoji: '🪄', stat: 'mPen', statName: '魔法穿透%', pct: true, values: [10, 20, 30, 40, 50, 100, 200, 400, 800, 1600], enabled: true, dropLevels: [[1, 99999, 1]] },
  jade: { name: '翡翠', emoji: '🟩', stat: 'tenacity', statName: '韌性%', pct: true, values: [1.5, 3.6, 6.3, 9.6, 13.5, 27, 54, 108, 216, 432], enabled: true, dropLevels: [[1, 99999, 1]] },
  turquoise: { name: '綠松石', emoji: '🟦', stat: 'blockRate', statName: '格擋率%', pct: true, values: [1, 2.4, 4.2, 6.4, 9, 18, 36, 72, 144, 288], enabled: false, dropLevels: [[1, 99999, 1]] },
  agate: { name: '瑪瑙', emoji: '🟤', stat: 'blockDmgRed', statName: '格擋減傷%', pct: true, values: [1, 2.4, 4.2, 6.4, 9, 18, 36, 72, 144, 288], enabled: false, dropLevels: [[1, 99999, 1]] },
  pearl: { name: '珍珠', emoji: '🤍', stat: 'shieldEff', statName: '護盾效率%', pct: true, values: [2, 4, 8, 12, 15, 30, 60, 120, 240, 480], enabled: true, dropLevels: [[1, 99999, 1]] },
  malachite: { name: '孔雀石', emoji: '💚', stat: 'pRes', statName: '物理抗性%', pct: true, values: [1, 2, 3.5, 5, 8, 16, 32, 64, 128, 256], enabled: true, dropLevels: [[1, 99999, 1]] },
  fluorite: { name: '螢石', emoji: '💙', stat: 'mRes', statName: '魔法抗性%', pct: true, values: [1, 2, 3.5, 5, 8, 16, 32, 64, 128, 256], enabled: true, dropLevels: [[1, 99999, 1]] },
  spinel: { name: '尖晶石', emoji: '🔥', stat: 'dmgVsFire', statName: '對火屬性敵人傷害%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  aquamarine: { name: '海藍寶石', emoji: '❄️', stat: 'dmgVsIce', statName: '對冰屬性敵人傷害%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  amazonite: { name: '天河石', emoji: '⚡', stat: 'dmgVsLightning', statName: '對雷屬性敵人傷害%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  peridot: { name: '橄欖石', emoji: '☠️', stat: 'dmgVsPoison', statName: '對毒屬性敵人傷害%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  citrine: { name: '黃水晶', emoji: '✨', stat: 'dmgVsLight', statName: '對聖屬性敵人傷害%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  tourmaline: { name: '黑碧璽', emoji: '🌑', stat: 'dmgVsDark', statName: '對暗屬性敵人傷害%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  tigerEye: { name: '虎眼石', emoji: '🪨', stat: 'dmgVsEarth', statName: '對地屬性敵人傷害%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  moldavite: { name: '捷克隕石', emoji: '💨', stat: 'dmgVsWind', statName: '對風屬性敵人傷害%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  coreFire: { name: '焰核寶石', emoji: '🌋', stat: 'elemDmgFire', statName: '火屬性傷害提升%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 50, 0], [51, 99999, 1]] },
  coreIce: { name: '冰核寶石', emoji: '🌨️', stat: 'elemDmgIce', statName: '冰屬性傷害提升%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 50, 0], [51, 99999, 1]] },
  coreLightning: { name: '雷核寶石', emoji: '🌩️', stat: 'elemDmgLightning', statName: '雷屬性傷害提升%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 50, 0], [51, 99999, 1]] },
  corePoison: { name: '毒核寶石', emoji: '🦠', stat: 'elemDmgPoison', statName: '毒屬性傷害提升%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 50, 0], [51, 99999, 1]] },
  coreLight: { name: '聖核寶石', emoji: '🌟', stat: 'elemDmgLight', statName: '聖屬性傷害提升%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 50, 0], [51, 99999, 1]] },
  coreDark: { name: '暗核寶石', emoji: '🌚', stat: 'elemDmgDark', statName: '暗屬性傷害提升%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 50, 0], [51, 99999, 1]] },
  coreEarth: { name: '地核寶石', emoji: '🏔️', stat: 'elemDmgEarth', statName: '地屬性傷害提升%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 50, 0], [51, 99999, 1]] },
  coreWind: { name: '風核寶石', emoji: '🌪️', stat: 'elemDmgWind', statName: '風屬性傷害提升%', pct: true, values: [1, 2, 3, 4, 5, 10, 20, 40, 80, 160], enabled: true, dropLevels: [[1, 50, 0], [51, 99999, 1]] },
  wardFire: { name: '火抗寶石', emoji: '🧯', stat: 'resFire', statName: '火焰抗性%', pct: true, values: [5, 10, 15, 20, 25, 50, 100, 200, 400, 800], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  wardIce: { name: '冰抗寶石', emoji: '🧊', stat: 'resIce', statName: '冰霜抗性%', pct: true, values: [5, 10, 15, 20, 25, 50, 100, 200, 400, 800], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  wardLightning: { name: '電抗寶石', emoji: '🔌', stat: 'resLightning', statName: '雷電抗性%', pct: true, values: [5, 10, 15, 20, 25, 50, 100, 200, 400, 800], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  wardPoison: { name: '毒抗寶石', emoji: '💊', stat: 'resPoison', statName: '劇毒抗性%', pct: true, values: [5, 10, 15, 20, 25, 50, 100, 200, 400, 800], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  wardDark: { name: '暗抗寶石', emoji: '🕯️', stat: 'resDark', statName: '暗影抗性%', pct: true, values: [5, 10, 15, 20, 25, 50, 100, 200, 400, 800], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  wardLight: { name: '聖抗寶石', emoji: '🕶️', stat: 'resLight', statName: '聖光抗性%', pct: true, values: [5, 10, 15, 20, 25, 50, 100, 200, 400, 800], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  wardEarth: { name: '地抗寶石', emoji: '🧱', stat: 'resEarth', statName: '大地抗性%', pct: true, values: [5, 10, 15, 20, 25, 50, 100, 200, 400, 800], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  wardWind: { name: '風抗寶石', emoji: '🍃', stat: 'resWind', statName: '疾風抗性%', pct: true, values: [5, 10, 15, 20, 25, 50, 100, 200, 400, 800], enabled: true, dropLevels: [[1, 200, 0], [201, 99999, 1]] },
  wardAll: { name: '全屬性抗性寶石', emoji: '🌈', stat: 'resAll', statName: '全屬性抗性%', pct: true, values: [2, 3.2, 5, 7, 10, 20, 40, 80, 160, 320], enabled: true, dropLevels: [[1, 99999, 1]] }
};
// 純查詢；保留舊版未帶 enabled 的定義相容性，不在共載資料層改寫存檔。
function isGemEnabled(type) {
  return !!GEM_TYPES[type] && GEM_TYPES[type].enabled !== false;
}
function isFusedGemEnabled(gem) {
  return !!gem && Array.isArray(gem.stats) && gem.stats.length > 0 &&
    gem.stats.every(function (s) { return isGemEnabled(s.type); });
}
/* 寶石圖：images/gems/gem-<key>-<階>.png（80×80 透明 PNG，48 種 × 10 階）。
   階數決定外形（碎塊→…→圓形多邊，刻面與星芒隨階數增加）、種類決定顏色與材質；
   光暈只看階數：1～5 階沒有，6 階起淡淡出現、10 階最濃；元素類另有「核」寶石內部有發光核心的記號。
   程式產生（tools/gems），原稿在素材庫 claude-authored/gems。換圖時 +1 GEM_ICON_VER
   （檔名沒有版本字尾，靠查詢字串破快取）。顯示入口是 js/item.js 的 gemIconHTML。 */
var GEM_ICON_VER = 4;
function gemIconSrc(type, level) {
  var lv = Math.max(1, Math.min(GEM_FORGE_MAX_LEVEL, Math.floor(level) || 1));
  return 'images/gems/gem-' + type + '-' + (lv < 10 ? '0' : '') + lv + '.png?v=' + GEM_ICON_VER;
}
// 寶石數值/插槽/附魔欄位公式（gemStatValue、socketCountFor、enchantCapFor）→ js/formula.js §8
// 寶石合成：依目標階級決定同種同級素材數量；UI 另支援全部類型逐種類合成。
var GEM_TYPE_ALL = '__all__';
var GEM_COMPOSE_INPUT_COUNT = 3; // 一般階級的合成素材數量
var GEM_COMPOSE_HIGH_INPUT_COUNT = 4;
var GEM_COMPOSE_TOP_INPUT_COUNT = 6;
var FUSE_GOLD_COST = [0, 100, 300, 900, 2700, 8100, 24300, 72900, 218700, 656100]; // 金幣費用，依素材等級

var GEM_RESONANCE_UNLOCK_LEVEL = 1;           // 寶石共鳴解鎖等級（system_unlock 表；與轉生次數須同時滿足）
var RUNE_UNLOCK_LEVEL = 200;                  // 符文系統解鎖等級（system_unlock 表；裝備詳情符文按鈕，與轉生次數須同時滿足）
var RUNE_UNLOCK_REINCARNATION = 0;            // 符文系統解鎖所需轉生次數（system_unlock 表）
var GEM_RESONANCE_UNLOCK_REINCARNATION = 6;   // 寶石共鳴解鎖所需轉生次數（system_unlock 表）

/* ---- 寶石商店 ----
   商店等級 1~20：刷出數量與寶石階級機率依下方表格；價格依寶石階級。
   手動刷新費用 = 5000 x（下一次重置序號 ^ 2.5），刷新次數每 8 小時重置。 */
var GEM_SHOP_TABLE = [
  { lv: 1, price: 10000 },
  { lv: 2, price: 50000 },
  { lv: 3, price: 200000 },
  { lv: 4, price: 800000 },
  { lv: 5, price: 3000000 },
  { lv: 6, price: 10000000 },
  { lv: 7, price: 40000000 },
  { lv: 8, price: 150000000 },
  { lv: 9, price: 600000000 },
  { lv: 10, price: 2400000000 }
];
var GEM_SHOP_MAX_LEVEL = 20;
var MYSTERY_MERCHANT_SLOTS = 40;
// Store.xlsx → apply_params.cjs；商人資料沿用 gemShop 名稱以相容既有存檔。
var MYSTERY_MERCHANT_SETTINGS = {
  durationSeconds: 600,
  gemWeight: 40,
  equipmentWeight: 40,
  runeWeight: 20,
  relicWeight: 10,
  equipmentMinRarity: 2,
  equipmentMaxRarity: 11,
  equipmentPriceBase: 25000,
  equipmentLevelMultiplier: 1,
  runeMinTier: 1,
  runeMaxTier: 24,
  runePriceBase: 20000,
  runePriceExponent: 2.5,
  relicPriceBase: 1000000,
  relicMinTier: 1,
  relicMaxTier: 5
};
var MERCHANT_EQUIPMENT_ANCIENT_COUNT_TABLE = [
  [0, 75], [3, 20], [4, 5]
];
// Store.xlsx 逐級機率表。null 代表沿用原通用設定。
var MERCHANT_CATEGORY_TABLE = [
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 1]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 2]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 3]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 4]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 5]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 6]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 7]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 8]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 9]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 10.5]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 11]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 11.5]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 12]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 12.5]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 13]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 13.5]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 14]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 14.5]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 15]],
  [["gem", 50], ["equipment", 30], ["rune", 20], ["relic", 16]]
];
var MERCHANT_EQUIPMENT_RARITY_TABLE = [
  [[2, 10], [3, 20], [4, 20], [5, 3]],
  [[2, 10], [3, 20], [4, 20], [5, 15]],
  [[2, 10], [3, 20], [4, 20], [5, 20]],
  [[2, 10], [3, 20], [4, 20], [5, 25]],
  [[3, 20], [4, 20], [5, 25], [6, 10]],
  [[3, 20], [4, 20], [5, 25], [6, 15]],
  [[3, 20], [4, 20], [5, 25], [6, 20]],
  [[3, 20], [4, 20], [5, 25], [6, 25]],
  [[3, 20], [4, 20], [5, 25], [6, 25]],
  [[3, 20], [4, 20], [5, 25], [6, 25]],
  [[3, 20], [4, 20], [5, 25], [6, 25]],
  [[4, 20], [5, 25], [6, 25], [8, 5]],
  [[4, 20], [5, 25], [6, 25], [8, 12]],
  [[4, 20], [5, 25], [6, 25], [8, 15]],
  [[4, 20], [5, 25], [6, 25], [8, 18]],
  [[4, 20], [5, 25], [6, 25], [8, 20]],
  [[5, 25], [6, 25], [8, 20], [10, 5]],
  [[5, 25], [6, 25], [8, 20], [10, 10]],
  [[5, 25], [6, 25], [8, 25], [10, 15]],
  [[5, 25], [6, 25], [8, 30], [10, 20]]
];
var MERCHANT_EQUIPMENT_SLOT_TABLE = [
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null
];
var MERCHANT_EQUIPMENT_ANCIENT_LEVEL_TABLE = [
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]],
  [[2, 50], [3, 30], [4, 8], [5, 2], [6, 0.65], [7, 0.2]]
];
var MERCHANT_RUNE_TIER_TABLE = [
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5], [11, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5], [11, 5], [12, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5], [11, 5], [12, 5], [13, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5], [11, 5], [12, 5], [13, 5], [14, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5], [11, 5], [12, 5], [13, 5], [14, 5], [15, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5], [11, 5], [12, 5], [13, 5], [14, 5], [15, 5], [16, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5], [11, 5], [12, 5], [13, 5], [14, 5], [15, 5], [16, 5], [17, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5], [11, 5], [12, 5], [13, 5], [14, 5], [15, 5], [16, 5], [17, 5], [18, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5], [11, 5], [12, 5], [13, 5], [14, 5], [15, 5], [16, 5], [17, 5], [18, 5], [19, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5], [11, 5], [12, 5], [13, 5], [14, 5], [15, 5], [16, 5], [17, 5], [18, 5], [19, 5], [20, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5], [11, 5], [12, 5], [13, 5], [14, 5], [15, 5], [16, 5], [17, 5], [18, 5], [19, 5], [20, 5], [21, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5], [11, 5], [12, 5], [13, 5], [14, 5], [15, 5], [16, 5], [17, 5], [18, 5], [19, 5], [20, 5], [21, 5], [22, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5], [11, 5], [12, 5], [13, 5], [14, 5], [15, 5], [16, 5], [17, 5], [18, 5], [19, 5], [20, 5], [21, 5], [22, 5], [23, 5]],
  [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5], [9, 5], [10, 5], [11, 5], [12, 5], [13, 5], [14, 5], [15, 5], [16, 5], [17, 5], [18, 5], [19, 5], [20, 5], [21, 5], [22, 5], [23, 5], [24, 5]]
];
var MERCHANT_RELIC_TIER_TABLE = [
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10], [18, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10], [18, 10], [19, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10], [18, 10], [19, 10], [20, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10], [18, 10], [19, 10], [20, 10], [21, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10], [18, 10], [19, 10], [20, 10], [21, 10], [22, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10], [18, 10], [19, 10], [20, 10], [21, 10], [22, 10], [23, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10], [18, 10], [19, 10], [20, 10], [21, 10], [22, 10], [23, 10], [24, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10], [18, 10], [19, 10], [20, 10], [21, 10], [22, 10], [23, 10], [24, 10], [25, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10], [18, 10], [19, 10], [20, 10], [21, 10], [22, 10], [23, 10], [24, 10], [25, 10], [26, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10], [18, 10], [19, 10], [20, 10], [21, 10], [22, 10], [23, 10], [24, 10], [25, 10], [26, 10], [27, 10], [28, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10], [18, 10], [19, 10], [20, 10], [21, 10], [22, 10], [23, 10], [24, 10], [25, 10], [26, 10], [27, 10], [28, 10], [29, 10], [30, 10]],
  [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [9, 10], [10, 10], [11, 10], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10], [18, 10], [19, 10], [20, 10], [21, 10], [22, 10], [23, 10], [24, 10], [25, 10], [26, 10], [27, 10], [28, 10], [29, 10], [30, 10], [31, 10], [32, 10]]
];
// 每列為 [刷出數量, 機率%]，對應圖表「商店等級 / 刷出數量」。
var GEM_SHOP_COUNT_TABLE = [
  [[5, 50], [6, 30]],
  [[5, 50], [6, 30]],
  [[5, 50], [6, 30], [7, 15]],
  [[5, 50], [6, 30], [7, 15], [8, 10]],
  [[5, 50], [6, 30], [7, 15], [8, 10]],
  [[5, 50], [6, 30], [7, 15], [8, 10], [9, 10]],
  [[6, 50], [7, 30], [8, 15], [9, 10], [10, 10]],
  [[6, 50], [7, 30], [8, 15], [9, 10], [10, 10], [11, 10]],
  [[7, 50], [8, 30], [9, 15], [10, 10], [11, 10], [12, 10]],
  [[7, 50], [8, 30], [9, 15], [10, 10], [11, 10], [12, 10], [13, 8]],
  [[7, 50], [8, 30], [9, 15], [10, 10], [11, 10], [12, 10], [13, 8]],
  [[8, 50], [9, 30], [10, 15], [11, 10], [12, 10], [13, 10], [14, 8]],
  [[8, 50], [9, 30], [10, 15], [11, 10], [12, 10], [13, 10], [14, 8], [15, 5]],
  [[8, 50], [9, 30], [10, 15], [11, 10], [12, 10], [13, 10], [14, 8], [15, 10]],
  [[9, 50], [10, 30], [11, 15], [12, 10], [13, 10], [14, 10], [15, 8], [16, 5], [17, 5]],
  [[9, 50], [10, 30], [11, 15], [12, 10], [13, 10], [14, 10], [15, 8], [16, 8], [17, 8]],
  [[9, 50], [10, 30], [11, 15], [12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10], [18, 5]],
  [[10, 50], [11, 30], [12, 15], [13, 10], [14, 10], [15, 10], [16, 8], [17, 5], [18, 5], [19, 5]],
  [[10, 50], [11, 30], [12, 15], [13, 10], [14, 10], [15, 10], [16, 8], [17, 8], [18, 8], [19, 8]],
  [[10, 50], [11, 30], [12, 15], [13, 10], [14, 10], [15, 10], [16, 10], [18, 10], [19, 5], [20, 5]]
];
// 每列為 [寶石階級, 機率%]，對應圖表「商店等級 / 刷出寶石等級」。
var GEM_SHOP_TIER_TABLE = [
  [[1, 40], [2, 20], [3, 5], [4, 1]],
  [[1, 40], [2, 20], [3, 5], [4, 2.5]],
  [[1, 40], [2, 20], [3, 5], [4, 4], [5, 1]],
  [[1, 40], [2, 20], [3, 5], [4, 4], [5, 2]],
  [[1, 35], [2, 20], [3, 5], [4, 5], [5, 3]],
  [[1, 35], [2, 15], [3, 6], [4, 6], [5, 5]],
  [[1, 35], [2, 15], [3, 7], [4, 7], [5, 5], [6, 1]],
  [[1, 35], [2, 15], [3, 7], [4, 7], [5, 5], [6, 2]],
  [[1, 35], [2, 15], [3, 7], [4, 7], [5, 5], [6, 3]],
  [[1, 35], [2, 15], [3, 7], [4, 7], [5, 6], [6, 5]],
  [[1, 35], [2, 15], [3, 7], [4, 7], [5, 7], [6, 5], [7, 1]],
  [[1, 35], [2, 15], [3, 7], [4, 7], [5, 7], [6, 6], [7, 2]],
  [[1, 35], [2, 15], [3, 7], [4, 7], [5, 7], [6, 7], [7, 3]],
  [[1, 30], [2, 15], [3, 7], [4, 7], [5, 7], [6, 7], [7, 4], [8, 0.5]],
  [[1, 30], [2, 10], [3, 7], [4, 7], [5, 7], [6, 7], [7, 4], [8, 1]],
  [[1, 30], [2, 10], [3, 7], [4, 7], [5, 7], [6, 7], [7, 4], [8, 1.5]],
  [[1, 30], [2, 10], [3, 7], [4, 7], [5, 7], [6, 7], [7, 4], [8, 2], [9, 0.2]],
  [[1, 30], [2, 10], [3, 7], [4, 7], [5, 7], [6, 7], [7, 4], [8, 2.5], [9, 0.8]],
  [[1, 30], [2, 10], [3, 7], [4, 7], [5, 7], [6, 7], [7, 4], [8, 3], [9, 1.6], [10, 0.3]],
  [[1, 30], [2, 10], [3, 7], [4, 7], [5, 7], [6, 7], [7, 5], [8, 4], [9, 2.4], [10, 1]]
];
// 升級費用（參數表「8-寶石商店／升級費用」的 a / b / c）；公式見 formula.js gemShopUpgradeCost
var GEM_SHOP_UPGRADE_BASE = 1000000;
var GEM_SHOP_UPGRADE_EXPONENT = 3.5;
var GEM_SHOP_UPGRADE_COEF = 4000000;
function gemShopPrice(lv) { // 商店標價：查上方 GEM_SHOP_TABLE。
  for (var i = 0; i < GEM_SHOP_TABLE.length; i++) if (GEM_SHOP_TABLE[i].lv === lv) return GEM_SHOP_TABLE[i].price;
  return 0;
}

/* ---- 封魔塔 BOSS 逐層掉落表 ----
   來源：config/CSV/Zone_Stage_Drops.csv（地圖識別碼 tower，第 1～最高層各一列），由 apply_params.cjs 寫入。
   每一層掉什麼全由表決定，不走公式。每列：
   [樓層, 裝備R0~R11, 寶石R1~R10, 技能書, 太古精華%, 神性之石%, 符文階1~33, 邀請券%, 附魔精華數量, 魔魂本源%, 魔種%, BOSS裝備等級]
   機率單位為 %，超過 100 的部分以整數必掉＋餘數機率結算（rollDropCount）。
   野外裝備與材料掉落統一由 ZONE_STAGE_DROP_PROFILES／Zone_Stage_Drops.csv 管理。 */
var TOWER_BOSS_DROP_PROFILES = [
  [1,[0,0,100,50,10,0,0,0,0,0,0,0],[200,0,0,0,0,0,0,0,0,0],0,0,2.2,[20.1149,14.8851,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,4,0,0,9],
  [2,[0,0,100,50,10,0,0,0,0,0,0,0],[200,0,0,0,0,0,0,0,0,0],0,0,2.4,[20.1149,14.8851,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,5,0,0,14],
  [3,[0,0,100,50,10,0,0,0,0,0,0,0],[200,0,0,0,0,0,0,0,0,0],0,0,2.6,[20.1149,14.8851,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,6,0,0,19],
  [4,[0,0,100,50,10,0,0,0,0,0,0,0],[0,200,0,0,0,0,0,0,0,0],0,0,2.8,[20.1149,14.8851,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,7,0,0,24],
  [5,[0,0,100,50,10,0,0,0,0,0,0,0],[0,200,0,0,0,0,0,0,0,0],0,0,3,[20.1149,14.8851,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,8,0,0,29],
  [6,[0,0,100,50,10,0,0,0,0,0,0,0],[0,200,0,0,0,0,0,0,0,0],0,0,3.2,[20.1149,14.8851,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,9,0,0,34],
  [7,[0,0,100,50,10,0,0,0,0,0,0,0],[0,200,0,0,0,0,0,0,0,0],0,0,3.4,[20.1149,14.8851,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,10,0,0,39],
  [8,[0,0,100,50,10,0,0,0,0,0,0,0],[0,0,200,0,0,0,0,0,0,0],0,0,3.6,[15.2999,11.3219,8.3782,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,11,0,0,44],
  [9,[0,0,100,50,10,0,0,0,0,0,0,0],[0,0,200,0,0,0,0,0,0,0],0,0,3.8,[15.2999,11.3219,8.3782,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,12,0,0,49],
  [10,[0,0,100,50,10,0,0,0,0,0,0,0],[0,0,200,0,0,0,0,0,0,0],0,0,4,[15.2999,11.3219,8.3782,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,13,0,0,54],
  [11,[0,0,100,100,20,10,0,0,0,0,0,0],[0,0,200,0,0,0,0,0,0,0],0,0,4.2,[15.2999,11.3219,8.3782,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,14,0,0,59],
  [12,[0,0,100,100,20,10,0,0,0,0,0,0],[0,0,0,200,0,0,0,0,0,0],0,0,4.4,[15.2999,11.3219,8.3782,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,15,0,0,64],
  [13,[0,0,100,100,20,10,0,0,0,0,0,0],[0,0,0,200,0,0,0,0,0,0],0,0,4.6,[15.2999,11.3219,8.3782,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,16,0,0,69],
  [14,[0,0,100,100,20,10,0,0,0,0,0,0],[0,0,0,200,0,0,0,0,0,0],0,0,4.8,[15.2999,11.3219,8.3782,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,17,0,0,74],
  [15,[0,0,100,100,20,10,0,0,0,0,0,0],[0,0,0,200,0,0,0,0,0,0],0,0,5,[12.9975,9.6182,7.1174,5.2669,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,18,0,0,79],
  [16,[0,0,100,100,20,10,0,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,5.2,[12.9975,9.6182,7.1174,5.2669,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,19,0,0,84],
  [17,[0,0,100,100,20,10,0,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,5.4,[12.9975,9.6182,7.1174,5.2669,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,20,0,0,89],
  [18,[0,0,100,100,20,10,0,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,5.6,[12.9975,9.6182,7.1174,5.2669,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,21,0,0,94],
  [19,[0,0,100,100,20,10,0,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,5.8,[12.9975,9.6182,7.1174,5.2669,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,22,0,0,99],
  [20,[0,0,100,100,20,10,0,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,6,[12.9975,9.6182,7.1174,5.2669,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,23,0,0,104],
  [21,[0,0,0,100,100,50,2,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,6.2,[12.9975,9.6182,7.1174,5.2669,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,24,0,0,109],
  [22,[0,0,0,100,100,50,2,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,6.4,[12.9975,9.6182,7.1174,5.2669,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,25,0,0,114],
  [23,[0,0,0,100,100,50,2,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,6.6,[11.6952,8.6544,6.4043,4.7392,3.507,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,26,0,0,119],
  [24,[0,0,0,100,100,50,2,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,6.8,[11.6952,8.6544,6.4043,4.7392,3.507,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,27,0,0,124],
  [25,[0,0,0,100,100,50,2,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,7,[11.6952,8.6544,6.4043,4.7392,3.507,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,28,0,0,129],
  [26,[0,0,0,100,100,50,2,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,7.2,[11.6952,8.6544,6.4043,4.7392,3.507,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,29,0,0,134],
  [27,[0,0,0,100,100,50,2,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,7.4,[11.6952,8.6544,6.4043,4.7392,3.507,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,30,0,0,139],
  [28,[0,0,0,100,100,50,2,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,7.6,[11.6952,8.6544,6.4043,4.7392,3.507,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,31,0,0,144],
  [29,[0,0,0,100,100,50,2,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,7.8,[11.6952,8.6544,6.4043,4.7392,3.507,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,32,0,0,149],
  [30,[0,0,0,100,100,50,2,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,8,[10.8879,8.057,5.9622,4.412,3.2649,2.416,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,33,0,0,154],
  [31,[0,0,0,150,150,100,10,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,8.2,[10.8879,8.057,5.9622,4.412,3.2649,2.416,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,34,0,0,159],
  [32,[0,0,0,150,150,100,10,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,8.4,[10.8879,8.057,5.9622,4.412,3.2649,2.416,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,35,0,0,164],
  [33,[0,0,0,150,150,100,10,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,8.6,[10.8879,8.057,5.9622,4.412,3.2649,2.416,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,36,0,0,169],
  [34,[0,0,0,150,150,100,10,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,8.8,[10.8879,8.057,5.9622,4.412,3.2649,2.416,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,37,0,0,174],
  [35,[0,0,0,150,150,100,10,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,9,[10.8879,8.057,5.9622,4.412,3.2649,2.416,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,38,0,0,179],
  [36,[0,0,0,150,150,100,10,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,9.2,[10.8879,8.057,5.9622,4.412,3.2649,2.416,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,39,0,0,184],
  [37,[0,0,0,150,150,100,10,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,9.4,[10.8879,8.057,5.9622,4.412,3.2649,2.416,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,40,0,0,189],
  [38,[0,0,0,150,150,100,10,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,9.6,[10.3587,7.6655,5.6724,4.1976,3.1062,2.2986,1.701,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,41,0,0,194],
  [39,[0,0,0,150,150,100,10,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,0,9.8,[10.3587,7.6655,5.6724,4.1976,3.1062,2.2986,1.701,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,42,0,0,199],
  [40,[0,0,0,150,150,100,10,0,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,10,10,[10.3587,7.6655,5.6724,4.1976,3.1062,2.2986,1.701,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,43,0,0,204],
  [41,[0,0,0,0,200,150,25,2,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,12,10.2,[10.3587,7.6655,5.6724,4.1976,3.1062,2.2986,1.701,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,44,0,0,209],
  [42,[0,0,0,0,200,150,25,2,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,14,10.4,[10.3587,7.6655,5.6724,4.1976,3.1062,2.2986,1.701,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,45,0,0,214],
  [43,[0,0,0,0,200,150,25,2,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,16,10.6,[10.3587,7.6655,5.6724,4.1976,3.1062,2.2986,1.701,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,46,0,0,219],
  [44,[0,0,0,0,200,150,25,2,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,18,10.8,[10.3587,7.6655,5.6724,4.1976,3.1062,2.2986,1.701,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,47,0,0,224],
  [45,[0,0,0,0,200,150,25,2,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,20,11,[9.9991,7.3993,5.4755,4.0519,2.9984,2.2188,1.6419,1.215,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,48,0,0,229],
  [46,[0,0,0,0,200,150,25,2,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,22,11.2,[9.9991,7.3993,5.4755,4.0519,2.9984,2.2188,1.6419,1.215,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,49,0,0,234],
  [47,[0,0,0,0,200,150,25,2,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,24,11.4,[9.9991,7.3993,5.4755,4.0519,2.9984,2.2188,1.6419,1.215,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,50,0,0,239],
  [48,[0,0,0,0,200,150,25,2,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,26,11.6,[9.9991,7.3993,5.4755,4.0519,2.9984,2.2188,1.6419,1.215,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,51,0,0,244],
  [49,[0,0,0,0,200,150,25,2,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,28,11.8,[9.9991,7.3993,5.4755,4.0519,2.9984,2.2188,1.6419,1.215,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,52,0,0,249],
  [50,[0,0,0,0,200,150,25,2,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,30,12,[9.9991,7.3993,5.4755,4.0519,2.9984,2.2188,1.6419,1.215,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],9,53,0,0,254],
  [51,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,32,12.2,[9.9991,7.3993,5.4755,4.0519,2.9984,2.2188,1.6419,1.215,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,54,5,0,259],
  [52,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,34,12.4,[9.9991,7.3993,5.4755,4.0519,2.9984,2.2188,1.6419,1.215,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,55,6,0,264],
  [53,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,36,12.6,[9.7487,7.214,5.3384,3.9504,2.9233,2.1632,1.6008,1.1846,0.8766,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,56,7,0,269],
  [54,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,38,12.8,[9.7487,7.214,5.3384,3.9504,2.9233,2.1632,1.6008,1.1846,0.8766,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,57,8,0,274],
  [55,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,40,13,[9.7487,7.214,5.3384,3.9504,2.9233,2.1632,1.6008,1.1846,0.8766,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,58,9,0,279],
  [56,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,42,13.2,[9.7487,7.214,5.3384,3.9504,2.9233,2.1632,1.6008,1.1846,0.8766,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,59,10,0,284],
  [57,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,44,13.4,[9.7487,7.214,5.3384,3.9504,2.9233,2.1632,1.6008,1.1846,0.8766,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,60,11,0,289],
  [58,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,46,13.6,[9.7487,7.214,5.3384,3.9504,2.9233,2.1632,1.6008,1.1846,0.8766,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,61,12,0,294],
  [59,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,48,13.8,[9.7487,7.214,5.3384,3.9504,2.9233,2.1632,1.6008,1.1846,0.8766,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,62,13,0,299],
  [60,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,50,14,[9.5713,7.0828,5.2412,3.8785,2.8701,2.1239,1.5717,1.163,0.8606,0.6369,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,63,14,0,304],
  [61,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,52,14.2,[9.5713,7.0828,5.2412,3.8785,2.8701,2.1239,1.5717,1.163,0.8606,0.6369,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,64,15,0,309],
  [62,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,54,14.4,[9.5713,7.0828,5.2412,3.8785,2.8701,2.1239,1.5717,1.163,0.8606,0.6369,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,65,16,0,314],
  [63,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,56,14.6,[9.5713,7.0828,5.2412,3.8785,2.8701,2.1239,1.5717,1.163,0.8606,0.6369,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,66,17,0,319],
  [64,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,58,14.8,[9.5713,7.0828,5.2412,3.8785,2.8701,2.1239,1.5717,1.163,0.8606,0.6369,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,67,18,0,324],
  [65,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,60,15,[9.5713,7.0828,5.2412,3.8785,2.8701,2.1239,1.5717,1.163,0.8606,0.6369,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,68,19,0,329],
  [66,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,62,15.2,[9.5713,7.0828,5.2412,3.8785,2.8701,2.1239,1.5717,1.163,0.8606,0.6369,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,69,20,0,334],
  [67,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,64,15.4,[9.5713,7.0828,5.2412,3.8785,2.8701,2.1239,1.5717,1.163,0.8606,0.6369,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,70,21,0,339],
  [68,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,66,15.6,[9.4441,6.9886,5.1716,3.827,2.832,2.0957,1.5508,1.1476,0.8492,0.6284,0.465,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,71,22,0,344],
  [69,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,68,15.8,[9.4441,6.9886,5.1716,3.827,2.832,2.0957,1.5508,1.1476,0.8492,0.6284,0.465,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,72,23,0,349],
  [70,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,70,16,[9.4441,6.9886,5.1716,3.827,2.832,2.0957,1.5508,1.1476,0.8492,0.6284,0.465,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,73,24,0,354],
  [71,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,72,16.2,[9.4441,6.9886,5.1716,3.827,2.832,2.0957,1.5508,1.1476,0.8492,0.6284,0.465,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,74,25,0,359],
  [72,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,74,16.4,[9.4441,6.9886,5.1716,3.827,2.832,2.0957,1.5508,1.1476,0.8492,0.6284,0.465,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,75,26,0,364],
  [73,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,76,16.6,[9.4441,6.9886,5.1716,3.827,2.832,2.0957,1.5508,1.1476,0.8492,0.6284,0.465,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,76,27,0,369],
  [74,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,78,16.8,[9.4441,6.9886,5.1716,3.827,2.832,2.0957,1.5508,1.1476,0.8492,0.6284,0.465,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,77,28,0,374],
  [75,[0,0,0,0,350,200,50,10,0,0,0,0],[0,0,0,0,200,0,0,0,0,0],0,80,17,[9.3522,6.9206,5.1212,3.7897,2.8044,2.0753,1.5357,1.1364,0.8409,0.6223,0.4605,0.3408,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,78,29,0,379],
  [76,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,82,17.2,[9.3522,6.9206,5.1212,3.7897,2.8044,2.0753,1.5357,1.1364,0.8409,0.6223,0.4605,0.3408,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,79,30,0,384],
  [77,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,84,17.4,[9.3522,6.9206,5.1212,3.7897,2.8044,2.0753,1.5357,1.1364,0.8409,0.6223,0.4605,0.3408,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,80,31,0,389],
  [78,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,86,17.6,[9.3522,6.9206,5.1212,3.7897,2.8044,2.0753,1.5357,1.1364,0.8409,0.6223,0.4605,0.3408,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,81,32,0,394],
  [79,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,88,17.8,[9.3522,6.9206,5.1212,3.7897,2.8044,2.0753,1.5357,1.1364,0.8409,0.6223,0.4605,0.3408,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,82,33,0,399],
  [80,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,90,18,[9.3522,6.9206,5.1212,3.7897,2.8044,2.0753,1.5357,1.1364,0.8409,0.6223,0.4605,0.3408,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,83,34,0,404],
  [81,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,92,18.2,[9.3522,6.9206,5.1212,3.7897,2.8044,2.0753,1.5357,1.1364,0.8409,0.6223,0.4605,0.3408,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,84,35,0,409],
  [82,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,94,18.4,[9.3522,6.9206,5.1212,3.7897,2.8044,2.0753,1.5357,1.1364,0.8409,0.6223,0.4605,0.3408,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,85,36,0,414],
  [83,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,96,18.6,[9.2853,6.8711,5.0846,3.7626,2.7843,2.0604,1.5247,1.1283,0.8349,0.6178,0.4572,0.3383,0.2504,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,86,37,0,419],
  [84,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,98,18.8,[9.2853,6.8711,5.0846,3.7626,2.7843,2.0604,1.5247,1.1283,0.8349,0.6178,0.4572,0.3383,0.2504,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,87,38,0,424],
  [85,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,19,[9.2853,6.8711,5.0846,3.7626,2.7843,2.0604,1.5247,1.1283,0.8349,0.6178,0.4572,0.3383,0.2504,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,88,39,0,429],
  [86,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,19.2,[9.2853,6.8711,5.0846,3.7626,2.7843,2.0604,1.5247,1.1283,0.8349,0.6178,0.4572,0.3383,0.2504,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,89,40,0,434],
  [87,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,19.4,[9.2853,6.8711,5.0846,3.7626,2.7843,2.0604,1.5247,1.1283,0.8349,0.6178,0.4572,0.3383,0.2504,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,90,41,0,439],
  [88,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,19.6,[9.2853,6.8711,5.0846,3.7626,2.7843,2.0604,1.5247,1.1283,0.8349,0.6178,0.4572,0.3383,0.2504,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,91,42,0,444],
  [89,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,19.8,[9.2853,6.8711,5.0846,3.7626,2.7843,2.0604,1.5247,1.1283,0.8349,0.6178,0.4572,0.3383,0.2504,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,92,43,0,449],
  [90,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,20,[9.2364,6.8349,5.0578,3.7428,2.7697,2.0496,1.5167,1.1223,0.8305,0.6146,0.4548,0.3366,0.249,0.1843,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,93,44,0,454],
  [91,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,20.2,[9.2364,6.8349,5.0578,3.7428,2.7697,2.0496,1.5167,1.1223,0.8305,0.6146,0.4548,0.3366,0.249,0.1843,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,94,45,0,459],
  [92,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,20.4,[9.2364,6.8349,5.0578,3.7428,2.7697,2.0496,1.5167,1.1223,0.8305,0.6146,0.4548,0.3366,0.249,0.1843,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,95,46,0,464],
  [93,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,20.6,[9.2364,6.8349,5.0578,3.7428,2.7697,2.0496,1.5167,1.1223,0.8305,0.6146,0.4548,0.3366,0.249,0.1843,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,96,47,0,469],
  [94,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,20.8,[9.2364,6.8349,5.0578,3.7428,2.7697,2.0496,1.5167,1.1223,0.8305,0.6146,0.4548,0.3366,0.249,0.1843,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,97,48,0,474],
  [95,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,21,[9.2364,6.8349,5.0578,3.7428,2.7697,2.0496,1.5167,1.1223,0.8305,0.6146,0.4548,0.3366,0.249,0.1843,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,98,49,0,479],
  [96,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,21.2,[9.2364,6.8349,5.0578,3.7428,2.7697,2.0496,1.5167,1.1223,0.8305,0.6146,0.4548,0.3366,0.249,0.1843,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,99,50,0,484],
  [97,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,21.4,[9.2364,6.8349,5.0578,3.7428,2.7697,2.0496,1.5167,1.1223,0.8305,0.6146,0.4548,0.3366,0.249,0.1843,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,100,51,0,489],
  [98,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,21.6,[9.2005,6.8084,5.0382,3.7283,2.7589,2.0416,1.5108,1.118,0.8273,0.6122,0.453,0.3352,0.2481,0.1836,0.1358,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,101,52,0,494],
  [99,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,21.8,[9.2005,6.8084,5.0382,3.7283,2.7589,2.0416,1.5108,1.118,0.8273,0.6122,0.453,0.3352,0.2481,0.1836,0.1358,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,102,53,0,499],
  [100,[0,0,0,0,400,250,100,25,0,0,1,0],[0,0,0,0,200,0,0,0,0,0],0,100,22,[9.2005,6.8084,5.0382,3.7283,2.7589,2.0416,1.5108,1.118,0.8273,0.6122,0.453,0.3352,0.2481,0.1836,0.1358,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],14,103,54,0,504],
  [101,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,22.2,[9.2005,6.8084,5.0382,3.7283,2.7589,2.0416,1.5108,1.118,0.8273,0.6122,0.453,0.3352,0.2481,0.1836,0.1358,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,104,55,10,509],
  [102,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,22.4,[9.2005,6.8084,5.0382,3.7283,2.7589,2.0416,1.5108,1.118,0.8273,0.6122,0.453,0.3352,0.2481,0.1836,0.1358,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,105,56,12,514],
  [103,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,22.6,[9.2005,6.8084,5.0382,3.7283,2.7589,2.0416,1.5108,1.118,0.8273,0.6122,0.453,0.3352,0.2481,0.1836,0.1358,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,106,57,14,519],
  [104,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,22.8,[9.2005,6.8084,5.0382,3.7283,2.7589,2.0416,1.5108,1.118,0.8273,0.6122,0.453,0.3352,0.2481,0.1836,0.1358,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,107,58,16,524],
  [105,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,23,[9.1742,6.7889,5.0238,3.7176,2.751,2.0358,1.5065,1.1148,0.8249,0.6105,0.4517,0.3343,0.2474,0.1831,0.1355,0.1002,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,108,59,18,529],
  [106,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,23.2,[9.1742,6.7889,5.0238,3.7176,2.751,2.0358,1.5065,1.1148,0.8249,0.6105,0.4517,0.3343,0.2474,0.1831,0.1355,0.1002,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,109,60,20,534],
  [107,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,23.4,[9.1742,6.7889,5.0238,3.7176,2.751,2.0358,1.5065,1.1148,0.8249,0.6105,0.4517,0.3343,0.2474,0.1831,0.1355,0.1002,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,110,61,22,539],
  [108,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,23.6,[9.1742,6.7889,5.0238,3.7176,2.751,2.0358,1.5065,1.1148,0.8249,0.6105,0.4517,0.3343,0.2474,0.1831,0.1355,0.1002,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,111,62,24,544],
  [109,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,23.8,[9.1742,6.7889,5.0238,3.7176,2.751,2.0358,1.5065,1.1148,0.8249,0.6105,0.4517,0.3343,0.2474,0.1831,0.1355,0.1002,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,112,63,26,549],
  [110,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,24,[9.1742,6.7889,5.0238,3.7176,2.751,2.0358,1.5065,1.1148,0.8249,0.6105,0.4517,0.3343,0.2474,0.1831,0.1355,0.1002,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,113,64,28,554],
  [111,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,24.2,[9.1742,6.7889,5.0238,3.7176,2.751,2.0358,1.5065,1.1148,0.8249,0.6105,0.4517,0.3343,0.2474,0.1831,0.1355,0.1002,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,114,65,30,559],
  [112,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,24.4,[9.1742,6.7889,5.0238,3.7176,2.751,2.0358,1.5065,1.1148,0.8249,0.6105,0.4517,0.3343,0.2474,0.1831,0.1355,0.1002,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,115,66,32,564],
  [113,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,24.6,[9.1548,6.7745,5.0132,3.7097,2.7452,2.0315,1.5033,1.1124,0.8232,0.6092,0.4508,0.3336,0.2468,0.1827,0.1352,0.1,0.074,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,116,67,34,569],
  [114,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,24.8,[9.1548,6.7745,5.0132,3.7097,2.7452,2.0315,1.5033,1.1124,0.8232,0.6092,0.4508,0.3336,0.2468,0.1827,0.1352,0.1,0.074,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,117,68,36,574],
  [115,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,25,[9.1548,6.7745,5.0132,3.7097,2.7452,2.0315,1.5033,1.1124,0.8232,0.6092,0.4508,0.3336,0.2468,0.1827,0.1352,0.1,0.074,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,118,69,38,579],
  [116,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,25.2,[9.1548,6.7745,5.0132,3.7097,2.7452,2.0315,1.5033,1.1124,0.8232,0.6092,0.4508,0.3336,0.2468,0.1827,0.1352,0.1,0.074,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,119,70,40,584],
  [117,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,25.4,[9.1548,6.7745,5.0132,3.7097,2.7452,2.0315,1.5033,1.1124,0.8232,0.6092,0.4508,0.3336,0.2468,0.1827,0.1352,0.1,0.074,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,120,71,42,589],
  [118,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,25.6,[9.1548,6.7745,5.0132,3.7097,2.7452,2.0315,1.5033,1.1124,0.8232,0.6092,0.4508,0.3336,0.2468,0.1827,0.1352,0.1,0.074,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,121,72,44,594],
  [119,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,25.8,[9.1548,6.7745,5.0132,3.7097,2.7452,2.0315,1.5033,1.1124,0.8232,0.6092,0.4508,0.3336,0.2468,0.1827,0.1352,0.1,0.074,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,122,73,46,599],
  [120,[0,0,0,0,400,250,100,100,0,0,5,0],[0,0,0,0,200,0,0,0,0,0],0,100,26,[9.1405,6.7639,5.0053,3.7039,2.7409,2.0283,1.5009,1.1107,0.8219,0.6082,0.4501,0.3331,0.2465,0.1824,0.135,0.0999,0.0739,0.0547,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,123,74,48,604],
  [121,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,26.2,[9.1405,6.7639,5.0053,3.7039,2.7409,2.0283,1.5009,1.1107,0.8219,0.6082,0.4501,0.3331,0.2465,0.1824,0.135,0.0999,0.0739,0.0547,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,124,75,50,609],
  [122,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,26.4,[9.1405,6.7639,5.0053,3.7039,2.7409,2.0283,1.5009,1.1107,0.8219,0.6082,0.4501,0.3331,0.2465,0.1824,0.135,0.0999,0.0739,0.0547,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,125,76,52,614],
  [123,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,26.6,[9.1405,6.7639,5.0053,3.7039,2.7409,2.0283,1.5009,1.1107,0.8219,0.6082,0.4501,0.3331,0.2465,0.1824,0.135,0.0999,0.0739,0.0547,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,126,77,54,619],
  [124,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,26.8,[9.1405,6.7639,5.0053,3.7039,2.7409,2.0283,1.5009,1.1107,0.8219,0.6082,0.4501,0.3331,0.2465,0.1824,0.135,0.0999,0.0739,0.0547,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,127,78,56,624],
  [125,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,27,[9.1405,6.7639,5.0053,3.7039,2.7409,2.0283,1.5009,1.1107,0.8219,0.6082,0.4501,0.3331,0.2465,0.1824,0.135,0.0999,0.0739,0.0547,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,128,79,58,629],
  [126,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,27.2,[9.1405,6.7639,5.0053,3.7039,2.7409,2.0283,1.5009,1.1107,0.8219,0.6082,0.4501,0.3331,0.2465,0.1824,0.135,0.0999,0.0739,0.0547,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,129,80,60,634],
  [127,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,27.4,[9.1405,6.7639,5.0053,3.7039,2.7409,2.0283,1.5009,1.1107,0.8219,0.6082,0.4501,0.3331,0.2465,0.1824,0.135,0.0999,0.0739,0.0547,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,130,81,62,639],
  [128,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,27.6,[9.1299,6.7561,4.9995,3.6997,2.7377,2.0259,1.4992,1.1094,0.821,0.6075,0.4496,0.3327,0.2462,0.1822,0.1348,0.0998,0.0738,0.0546,0.0404,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,131,82,64,644],
  [129,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,27.8,[9.1299,6.7561,4.9995,3.6997,2.7377,2.0259,1.4992,1.1094,0.821,0.6075,0.4496,0.3327,0.2462,0.1822,0.1348,0.0998,0.0738,0.0546,0.0404,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,132,83,66,649],
  [130,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,28,[9.1299,6.7561,4.9995,3.6997,2.7377,2.0259,1.4992,1.1094,0.821,0.6075,0.4496,0.3327,0.2462,0.1822,0.1348,0.0998,0.0738,0.0546,0.0404,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,133,84,68,654],
  [131,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,28.2,[9.1299,6.7561,4.9995,3.6997,2.7377,2.0259,1.4992,1.1094,0.821,0.6075,0.4496,0.3327,0.2462,0.1822,0.1348,0.0998,0.0738,0.0546,0.0404,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,134,85,70,659],
  [132,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,28.4,[9.1299,6.7561,4.9995,3.6997,2.7377,2.0259,1.4992,1.1094,0.821,0.6075,0.4496,0.3327,0.2462,0.1822,0.1348,0.0998,0.0738,0.0546,0.0404,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,135,86,72,664],
  [133,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,28.6,[9.1299,6.7561,4.9995,3.6997,2.7377,2.0259,1.4992,1.1094,0.821,0.6075,0.4496,0.3327,0.2462,0.1822,0.1348,0.0998,0.0738,0.0546,0.0404,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,136,87,74,669],
  [134,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,28.8,[9.1299,6.7561,4.9995,3.6997,2.7377,2.0259,1.4992,1.1094,0.821,0.6075,0.4496,0.3327,0.2462,0.1822,0.1348,0.0998,0.0738,0.0546,0.0404,0,0,0,0,0,0,0,0,0,0,0,0,0,0],20,137,88,76,674],
  [135,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,29,[9.1221,6.7504,4.9953,3.6965,2.7354,2.0242,1.4979,1.1085,0.8203,0.607,0.4492,0.3324,0.246,0.182,0.1347,0.0997,0.0738,0.0546,0.0404,0.0299,0,0,0,0,0,0,0,0,0,0,0,0,0],20,138,89,78,679],
  [136,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,29.2,[9.1221,6.7504,4.9953,3.6965,2.7354,2.0242,1.4979,1.1085,0.8203,0.607,0.4492,0.3324,0.246,0.182,0.1347,0.0997,0.0738,0.0546,0.0404,0.0299,0,0,0,0,0,0,0,0,0,0,0,0,0],20,139,90,80,684],
  [137,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,29.4,[9.1221,6.7504,4.9953,3.6965,2.7354,2.0242,1.4979,1.1085,0.8203,0.607,0.4492,0.3324,0.246,0.182,0.1347,0.0997,0.0738,0.0546,0.0404,0.0299,0,0,0,0,0,0,0,0,0,0,0,0,0],20,140,91,82,689],
  [138,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,29.6,[9.1221,6.7504,4.9953,3.6965,2.7354,2.0242,1.4979,1.1085,0.8203,0.607,0.4492,0.3324,0.246,0.182,0.1347,0.0997,0.0738,0.0546,0.0404,0.0299,0,0,0,0,0,0,0,0,0,0,0,0,0],20,141,92,84,694],
  [139,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,29.8,[9.1221,6.7504,4.9953,3.6965,2.7354,2.0242,1.4979,1.1085,0.8203,0.607,0.4492,0.3324,0.246,0.182,0.1347,0.0997,0.0738,0.0546,0.0404,0.0299,0,0,0,0,0,0,0,0,0,0,0,0,0],20,142,93,86,699],
  [140,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,30,[9.1221,6.7504,4.9953,3.6965,2.7354,2.0242,1.4979,1.1085,0.8203,0.607,0.4492,0.3324,0.246,0.182,0.1347,0.0997,0.0738,0.0546,0.0404,0.0299,0,0,0,0,0,0,0,0,0,0,0,0,0],20,143,94,88,704],
  [141,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,30,[9.1221,6.7504,4.9953,3.6965,2.7354,2.0242,1.4979,1.1085,0.8203,0.607,0.4492,0.3324,0.246,0.182,0.1347,0.0997,0.0738,0.0546,0.0404,0.0299,0,0,0,0,0,0,0,0,0,0,0,0,0],20,144,95,90,709],
  [142,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,30,[9.1221,6.7504,4.9953,3.6965,2.7354,2.0242,1.4979,1.1085,0.8203,0.607,0.4492,0.3324,0.246,0.182,0.1347,0.0997,0.0738,0.0546,0.0404,0.0299,0,0,0,0,0,0,0,0,0,0,0,0,0],20,145,96,92,714],
  [143,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,30,[9.1164,6.7461,4.9921,3.6942,2.7337,2.0229,1.497,1.1078,0.8197,0.6066,0.4489,0.3322,0.2458,0.1819,0.1346,0.0996,0.0737,0.0545,0.0404,0.0299,0.0221,0,0,0,0,0,0,0,0,0,0,0,0],20,146,97,94,719],
  [144,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,30,[9.1164,6.7461,4.9921,3.6942,2.7337,2.0229,1.497,1.1078,0.8197,0.6066,0.4489,0.3322,0.2458,0.1819,0.1346,0.0996,0.0737,0.0545,0.0404,0.0299,0.0221,0,0,0,0,0,0,0,0,0,0,0,0],20,147,98,96,724],
  [145,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,30,[9.1164,6.7461,4.9921,3.6942,2.7337,2.0229,1.497,1.1078,0.8197,0.6066,0.4489,0.3322,0.2458,0.1819,0.1346,0.0996,0.0737,0.0545,0.0404,0.0299,0.0221,0,0,0,0,0,0,0,0,0,0,0,0],20,148,99,98,729],
  [146,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,30,[9.1164,6.7461,4.9921,3.6942,2.7337,2.0229,1.497,1.1078,0.8197,0.6066,0.4489,0.3322,0.2458,0.1819,0.1346,0.0996,0.0737,0.0545,0.0404,0.0299,0.0221,0,0,0,0,0,0,0,0,0,0,0,0],20,149,100,100,734],
  [147,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,30,[9.1164,6.7461,4.9921,3.6942,2.7337,2.0229,1.497,1.1078,0.8197,0.6066,0.4489,0.3322,0.2458,0.1819,0.1346,0.0996,0.0737,0.0545,0.0404,0.0299,0.0221,0,0,0,0,0,0,0,0,0,0,0,0],20,150,100,100,739],
  [148,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,30,[9.1164,6.7461,4.9921,3.6942,2.7337,2.0229,1.497,1.1078,0.8197,0.6066,0.4489,0.3322,0.2458,0.1819,0.1346,0.0996,0.0737,0.0545,0.0404,0.0299,0.0221,0,0,0,0,0,0,0,0,0,0,0,0],20,151,100,100,744],
  [149,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,30,[9.1164,6.7461,4.9921,3.6942,2.7337,2.0229,1.497,1.1078,0.8197,0.6066,0.4489,0.3322,0.2458,0.1819,0.1346,0.0996,0.0737,0.0545,0.0404,0.0299,0.0221,0,0,0,0,0,0,0,0,0,0,0,0],20,152,100,100,749],
  [150,[0,0,0,0,400,250,100,100,0,0,25,0],[0,0,0,0,200,0,0,0,0,0],0,100,30,[9.1121,6.743,4.9898,3.6924,2.7324,2.022,1.4963,1.1072,0.8194,0.6063,0.4487,0.332,0.2457,0.1818,0.1345,0.0996,0.0737,0.0545,0.0403,0.0299,0.0221,0.0163,0,0,0,0,0,0,0,0,0,0,0],20,153,100,100,754]
];
var TOWER_BOSS_DROP_TABLE = {};
TOWER_BOSS_DROP_PROFILES.forEach(function (row) {
  TOWER_BOSS_DROP_TABLE[row[0]] = {
    floor: row[0], equipmentRates: row[1], gemRates: row[2], bookRate: row[3], ancientEssenceRate: row[4], dustRate: row[5],
    runeRates: row[6], invitationRate: row[7], essence: row[8], soulOriginRate: row[9], demonSeedRate: row[10], itemLevel: row[11]
  };
});
/* 掉落表取用/擲骰公式（dropRatesFor、rollDropCount）→ js/formula.js §5
   怪物成長曲線 monsterStatsFor → js/formula.js §4
   升級經驗 xpForLevel、等級基礎四維 basePrimaryFor → js/formula.js §1
   防禦減傷 defReduction → js/formula.js §3 */

/* ---- 屬性面板顯示定義（側欄用） ---- */
function statFmt(val, cap, type, prefix) {
  var s = '';
  if (type === '%') s = pctStr(val);
  else if (type === '%.1f') s = Number(val).toFixed(1) + '%';
  else if (type === '/s') s = STR(213, colorizeUnit(fmt(val)));
  else if (type === '/s.1f') s = STR(213, colorizeUnit(Number(val).toFixed(1)));
  else if (type === 'raw1') s = fmt1(val);
  else s = colorizeUnit(fmt(val));
  if (prefix) s = '+' + s;
  // 上限 0（或 null）代表無上限，不做「達上限」金色標示。
  if (cap !== null && cap > 0 && val >= cap) return '<span style="color: #ffd700;">' + s + '</span>';
  return s;
}

// 屬性上限的說明文字：上限 0（或負）代表「無上限」。
// 註：於 STAT_GROUPS 建構（載入時）即呼叫，故不得依賴後載入檔的函式（如 fmt）；上限值為小整數，直接串接即可。
function capText(cap, unit, plus) {
  if (!(cap > 0)) return '';
  return STR(38, (plus ? '+' : ''), cap, (unit || ''));
}

function effectNum(n) {
  n = Number(n) || 0;
  var s = n.toFixed(6).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

function joinEffectParts(parts) {
  if (parts.length <= 1) return parts[0] || '';
  return STR(214, parts.slice(0, -1).join('、'), parts[parts.length - 1]);
}

function primaryStatDesc(key) {
  var defs = {
    str: [
      { k: 'strAtk', unit: STR(215), label: STR(216) },
      { k: 'strDef', unit: STR(215), label: '物理防禦' },
      { k: 'strHpRegen', unit: '', label: '生命恢復/秒' }
    ],
    agi: [
      { k: 'agiCritRate', unit: '%', label: '暴擊率' },
      { k: 'agiAspdPct', unit: '%', label: '攻速' },
      { k: 'agiHit', unit: '%', label: '命中率' },
      { k: 'agiEvasion', unit: '%', label: '閃避率' },
      { k: 'agiCritDmg', unit: '%', label: '暴擊傷害' }
    ],
    int: [
      { k: 'intMp', unit: STR(215), label: '法力上限' },
      { k: 'intMpRegen', unit: '', label: STR(217) },
      { k: 'intMatk', unit: STR(215), label: STR(218) },
      { k: 'intMdef', unit: STR(215), label: '魔法防禦' }
    ],
    vit: [
      { k: 'vitHp', unit: STR(215), label: '生命上限' },
      { k: 'vitDef', unit: STR(215), label: '物理防禦' },
      { k: 'vitMdef', unit: STR(215), label: '魔法防禦' },
      { k: 'vitHpRegen', unit: '', label: '生命恢復/秒' },
      { k: 'vitMpRegen', unit: '', label: '法力恢復/秒' }
    ]
  }[key] || [];
  var parts = [];
  defs.forEach(function (d) {
    var v = Number(PRIMARY_STAT_EFFECTS[d.k]);
    if (!isFinite(v) || v === 0) return;
    parts.push(effectNum(v) + d.unit + ' ' + d.label);
  });
  return parts.length ? STR(219, joinEffectParts(parts)) : STR(220);
}

function blockDmgRedTotalCap() {
  return STAT_CAPS.blockDmgRed > 0 ? BLOCK_DMG_RED_BASE + STAT_CAPS.blockDmgRed : 0;
}

function blockDmgReduction(extra, totalCap) {
  return capValue(BLOCK_DMG_RED_BASE + (extra || 0), totalCap === undefined ? blockDmgRedTotalCap() : totalCap);
}

function statDesc(st, baseDesc, label, keyBase, pctKey, pctNote) {
  if (!st.A) return baseDesc;
  var flat = st.A[keyBase + 'Flat'] || 0;
  var pct = pctKey ? (st.A[pctKey] || 0) : 0;
  var base = (st.base && st.base[keyBase]) ? st.base[keyBase] : 0;
  var reincBonus = (st.reincFlatBonus && st.reincFlatBonus[keyBase]) || 0;
  var s = baseDesc + '<br><br><span style="color:#aaa">';
  s += STR(221, label) + '<span style="color:#fff">' + fmt(st[keyBase]) + '</span>';
  if (base !== 0) s += STR(222, label) + '<span style="color:#fff">' + fmt(base) + '</span>';
  if (flat !== 0) s += STR(223, label) + '<span style="color:#fff">' + (flat > 0 ? '+' : '') + fmt(flat) + '</span>';
  if (st.reincFlatBonus && st.reincFlatBonus[keyBase] !== undefined) {
    s += STR(224, label) + '<span style="color:#fff">' + (reincBonus > 0 ? '+' : '') + fmt(reincBonus) + '</span>';
  }
  if (pct !== 0) s += STR(225, label, (pctNote || '')) + '<span style="color:#fff">' + (pct > 0 ? '+' : '') + pctStr(pct) + '</span>';
  s += '</span>';
  return s;
}

function pctStrFloor4(n) {
  n = Number(n) || 0;
  return (Math.floor(n * 10000) / 10000).toFixed(4) + '%';
}

// 全局減傷顯示格式化：無條件捨去至小數點後四位，且不可能等於或超過 100% (最高為 99.9999%)
function pctStrFloor4GlobalDmgRed(n) {
  n = Number(n) || 0;
  var val = Math.floor(n * 10000) / 10000;
  if (val >= 100) {
    val = 99.9999;
  }
  return val.toFixed(4) + '%';
}

function defenseReductionDesc(st, keyBase) {
  var lv = st.level || 1;   // 「同級」減傷率：攻擊者與受攻擊者同等級（等級差 0）
  var reduction = defReduction(st[keyBase] || 0, lv, lv) * 100;
  return STR(226, pctStrFloor4(reduction));
}

function defenseStatDesc(st, baseDesc, label, keyBase, pctKey, pctNote) {
  return statDesc(st, baseDesc, label, keyBase, pctKey, pctNote) + defenseReductionDesc(st, keyBase);
}

function resistanceReductionDesc(st, value, reductionFn) {
  var reduction = reductionFn(value || 0, st.level || 1) * 100;
  return STR(227, pctStrFloor4(reduction));
}

// 七系元素抗性 tips
function elementResistDesc(st, elem, label) {
  var s = STR(228, label);
  var total = (st.resist && st.resist[elem]) || 0;
  var en = (st.enchantRes && st.enchantRes[elem]) || 0;
  if (en !== 0) {
    var base = total / (1 + en / 100);
    s += STR(229, fmt1(base), fmt1(en));
  }
  return s + resistanceReductionDesc(st, total, elementalResistanceReduction);
}

// 敵種傷害抗性（普通敵人/普通菁英/普通BOSS）tips：黃字顯示以自身等級為攻擊者等級的目前減傷率（截斷至小數四位）
function enemyTypeDmgRedDesc(st, key, label) {
  var reduction = enemyTypeDamageReduction(st[key] || 0) * 100;
  return STR(230, label, pctStrFloor4(reduction));
}

/* 穿透 tips：黃字顯示目前穿透值換算後的實際忽略防禦%（對同級敵人：等級差 0） */
function penetrationDesc(st, key, label) {
  var pen = (st && st[key]) || 0;
  var lv = (st && st.level) || 1;
  var ignore = penIgnorePct(pen, lv, lv);   // 同級：等級差 0
  return STR(231, label, label, pctStrFloor4(ignore));
}

/* 吸血／吸魔 tips：定值，每對敵人造成傷害時固定回復 */
function drainDesc(key) {
  var isHp = key === 'lifesteal';
  return STR(232, (isHp ? '生命' : STR(39)));
}

/* 舊快照退回既有基準值；新版只讀 Worker 已結算的面板數值。 */
function passivePanelValue(st, key, fallback) {
  return st.passivePanel && typeof st.passivePanel[key] === 'number' ? st.passivePanel[key] : fallback;
}
function passivePanelElement(st, elem) {
  return ((1 + (st.elemDmgUp[elem] || 0) / 100) * (1 + passivePanelValue(st, 'elemPct', 0) / 100) - 1) * 100;
}
var STAT_GROUPS = [
  {
    title: STR(233), rows: [
      [STR(234), function (st) { return statFmt(st.hp, null); }, function (st) { return statDesc(st, STR(235), '生命', 'hp', 'hpPct'); }],
      /* 說明寫成函式而不是固定字串：基礎回復是可調參數（BASE_HP_REGEN），
         寫死數字會讓調參後的說明與實際計算不同步。 */
      [STR(236), function (st) { return statFmt(passivePanelValue(st, 'hpRegen', playerHpRegenBasePerSec(st)), null, '/s'); },
        function () { return STR(237, BASE_HP_REGEN); }],
      [STR(238), function (st) { return statFmt(st.mp, null); }, function (st) { return statDesc(st, STR(239), STR(39), 'mp', null); }],
      [STR(240), function (st) { return statFmt(passivePanelValue(st, 'mpRegen', st.mpRegen), null, '/s'); }, STR(241)],
      [STR(242), function (st) { return statFmt(st.str, null); }, function () { return primaryStatDesc('str'); }],
      [STR(243), function (st) { return statFmt(st.agi, null); }, function () { return primaryStatDesc('agi'); }],
      [STR(244), function (st) { return statFmt(st.int, null); }, function () { return primaryStatDesc('int'); }],
      [STR(245), function (st) { return statFmt(st.vit, null); }, function () { return primaryStatDesc('vit'); }]
    ]
  },
  {
    title: STR(246), rows: [
      [STR(247), function (st) { return statFmt(st.atk, null); }, function (st) { return statDesc(st, STR(248), '物理攻擊', 'atk', 'atkPct'); }],
      [STR(249), function (st) { return statFmt(st.matk, null); }, function (st) { return statDesc(st, STR(250), '魔法攻擊', 'matk', 'matkPct'); }],
      [STR(251), function (st) { return statFmt(st.critRate, STAT_CAPS.critRate, '%'); }, STR(252, capText(STAT_CAPS.critRate, '%'))],
      [STR(253), function (st) { return (st.comboHits || 0) > 0 ? STR(254, Math.round(st.comboHits * 100) / 100) : '—'; }, STR(255)],
      [STR(256), function (st) { return Math.round(st.critDmg) + '%'; }, STR(257)],
      [STR(258), function (st) { return statFmt(st.pPen, STAT_CAPS.pPen, '%'); }, function (st) { return penetrationDesc(st, 'pPen', STR(40)); }],
      [STR(259), function (st) { return statFmt(st.mPen, STAT_CAPS.mPen, '%'); }, function (st) { return penetrationDesc(st, 'mPen', STR(12)); }],
      [STR(260), function (st) { return statFmt(st.hit, null, '%'); }, STR(261)],
      [STR(262), function (st) { return statFmt(st.aspd, ASPD_CAP, '/s.1f'); }, function () { return STR(264, capText(ASPD_CAP, STR(263))); }],
      [STR(265), function (st) { return statFmt(st.cdr, STAT_CAPS.cdr, '%.1f'); }, STR(266, capText(STAT_CAPS.cdr, '%'))],
      [STR(267), function (st) { return statFmt(st.castSpeed, STAT_CAPS.castSpeed, '%.1f'); }, STR(268, capText(STAT_CAPS.castSpeed, '%'))],
      [STR(269), function (st) { return statFmt(passivePanelValue(st, 'lifesteal', st.lifesteal), STAT_CAPS.lifesteal, 'raw1'); }, function () { return drainDesc('lifesteal'); }],
      [STR(270), function (st) { return statFmt(passivePanelValue(st, 'manaSteal', st.manaSteal), STAT_CAPS.manaSteal, 'raw1'); }, function () { return drainDesc('manaSteal'); }],
      [STR(271), function (st) { return statFmt(st.eliteDmg, null, '%', true); }, STR(272)],
      [STR(273), function (st) { return statFmt(st.bossDmg, null, '%', true); }, STR(274)],
      [STR(275), function (st) { return statFmt(st.normalDmg, null, '%', true); }, STR(276)],
      [STR(277), function (st) { return statFmt(st.dmgVsElem.fire, null, '%', true); }, STR(278)],
      [STR(279), function (st) { return statFmt(st.dmgVsElem.ice, null, '%', true); }, STR(280)],
      [STR(281), function (st) { return statFmt(st.dmgVsElem.lightning, null, '%', true); }, STR(282)],
      [STR(283), function (st) { return statFmt(st.dmgVsElem.poison, null, '%', true); }, STR(284)],
      [STR(285), function (st) { return statFmt(st.dmgVsElem.light, null, '%', true); }, STR(286)],
      [STR(287), function (st) { return statFmt(st.dmgVsElem.dark, null, '%', true); }, STR(288)],
      [STR(289), function (st) { return statFmt(st.dmgVsElem.earth, null, '%', true); }, STR(290)],
      [STR(291), function (st) { return statFmt(passivePanelElement(st, 'fire'), null, '%', true); }, STR(292)],
      [STR(293), function (st) { return statFmt(passivePanelElement(st, 'ice'), null, '%', true); }, STR(294)],
      [STR(295), function (st) { return statFmt(passivePanelElement(st, 'lightning'), null, '%', true); }, STR(296)],
      [STR(297), function (st) { return statFmt(passivePanelElement(st, 'poison'), null, '%', true); }, STR(298)],
      [STR(299), function (st) { return statFmt(passivePanelElement(st, 'light'), null, '%', true); }, STR(300)],
      [STR(301), function (st) { return statFmt(passivePanelElement(st, 'dark'), null, '%', true); }, STR(302)],
      [STR(303), function (st) { return statFmt(passivePanelElement(st, 'earth'), null, '%', true); }, STR(304)],
      [STR(305), function (st) { return statFmt(st.aoeDmg, null, '%', true); }, STR(306)]
    ]
  },
  {
    title: STR(307), rows: [
      [STR(308), function (st) { return statFmt(st.def, null); }, function (st) { return defenseStatDesc(st, STR(309), '物理防禦', 'def', 'defPct'); }],
      [STR(310), function (st) { return statFmt(st.mdef, null); }, function (st) { return defenseStatDesc(st, STR(311), '魔法防禦', 'mdef', 'mdefPct'); }],
      [STR(312), function (st) { return statFmt(passivePanelValue(st, 'damageRed', 0), null, '%.1f'); }, STR(313)],
      [STR(314), function (st) { return statFmt(st.globalDmgRed, null); }, function (st) {
        var reduction = globalDamageReduction(st.globalDmgRed) * 100;
        var capNote = GLOBAL_DMG_RED_CAP > 0 ? STR(315, GLOBAL_DMG_RED_CAP) : '';
        return STR(316, capNote, pctStrFloor4GlobalDmgRed(reduction));
      }],
      [STR(317), function (st) { return statFmt(st.normalDmgRed, null); }, function (st) { return enemyTypeDmgRedDesc(st, 'normalDmgRed', STR(318)); }],
      [STR(319), function (st) { return statFmt(st.eliteDmgRed, null); }, function (st) { return enemyTypeDmgRedDesc(st, 'eliteDmgRed', STR(320)); }],
      [STR(321), function (st) { return statFmt(st.bossDmgRed, null); }, function (st) { return enemyTypeDmgRedDesc(st, 'bossDmgRed', 'BOSS'); }],
      [STR(322), function (st) { return statFmt(st.blockRate, STAT_CAPS.blockRate, '%'); }, STR(323, capText(STAT_CAPS.blockRate, '%'))],
      [STR(324), function (st) { return statFmt(blockDmgReduction(st.blockDmgRed, st.blockDmgRedCap), st.blockDmgRedCap === undefined ? blockDmgRedTotalCap() : st.blockDmgRedCap, '%'); }, function (st) { return STR(325, capText(st && st.blockDmgRedCap !== undefined ? st.blockDmgRedCap : blockDmgRedTotalCap(), '%')); }],
      [STR(326), function (st) { return statFmt(st.evasion, STAT_CAPS.evasion, '%'); }, STR(327, capText(STAT_CAPS.evasion, '%'))],
      [STR(328), function (st) { return statFmt(st.tenacity, STAT_CAPS.tenacity, '%'); }, function () {
        return STR(329, capText(STAT_CAPS.tenacity, '%'));
      }],
      [STR(330), function (st) { return statFmt(st.shieldEff, null, '%', true); }, STR(331)],
      [STR(332), function (st) { return statFmt(st.pRes, null, '%'); }, function (st) { return STR(333, resistanceReductionDesc(st, st.pRes, physicalResistanceReduction)); }],
      [STR(334), function (st) { return statFmt(st.mRes, null, '%'); }, function (st) { return STR(335, resistanceReductionDesc(st, st.mRes, magicResistanceReduction)); }],
      [STR(336), function (st) { return statFmt(st.resist.fire, null, '%'); }, function (st) { return elementResistDesc(st, 'fire', STR(24)); }],
      [STR(337), function (st) { return statFmt(st.resist.ice, null, '%'); }, function (st) { return elementResistDesc(st, 'ice', STR(1)); }],
      [STR(338), function (st) { return statFmt(st.resist.lightning, null, '%'); }, function (st) { return elementResistDesc(st, 'lightning', STR(27)); }],
      [STR(339), function (st) { return statFmt(st.resist.poison, null, '%'); }, function (st) { return elementResistDesc(st, 'poison', STR(29)); }],
      [STR(340), function (st) { return statFmt(st.resist.light, null, '%'); }, function (st) { return elementResistDesc(st, 'light', STR(3)); }],
      [STR(341), function (st) { return statFmt(st.resist.dark, null, '%'); }, function (st) { return elementResistDesc(st, 'dark', '暗影'); }],
      [STR(342), function (st) { return statFmt(st.resist.earth, null, '%'); }, function (st) { return elementResistDesc(st, 'earth', STR(5)); }],
      [STR(343), function (st) { return statFmt(st.resist.ctrl, STAT_CAPS.ctrlRes, '%'); }, STR(344, capText(STAT_CAPS.ctrlRes, '%'))]
    ]
  },
  {
    title: STR(345), rows: [
      [STR(346), function (st) { return statFmt(st.ccRed, STAT_CAPS.ccRed, '%'); }, STR(347, capText(STAT_CAPS.ccRed, '%'))],
      [STR(348), function (st) { return statFmt(st.moveSpeed, STAT_CAPS.moveSpeed, '%', true); }, STR(349, capText(STAT_CAPS.moveSpeed, '%', true))],
      [STR(350), function (st) { return statFmt(st.loot, null, '%', true); }, STR(351)],
      [STR(352), function (st) { return statFmt(st.xpBonus, null, '%', true); }, STR(353)],
      [STR(354), function (st) { return statFmt(st.goldBonus, null, '%', true); }, STR(355)],
      [STR(356), function (st) { return statFmt(st.luck, STAT_CAPS.luck, 'raw1'); }, STR(357, capText(STAT_CAPS.luck, ''))],
      [STR(358), function (st) { return statFmt(st.enhanceSuccess, null, '%', true); }, STR(359)],
      [STR(360), function (st) { return statFmt(st.decomposeYield, null, '%', true); }, STR(361)],
      [STR(362), function (st) { return statFmt(st.hybridMutation, STAT_CAPS.hybridMutation, '%'); }, STR(363, capText(STAT_CAPS.hybridMutation, '%'))],
      [STR(364), function (st) { return statFmt(st.enrageThreshold, STAT_CAPS.enrageThreshold, '%', true); }, STR(365, capText(STAT_CAPS.enrageThreshold, '%', true))],
      [STR(366), function (st) { return statFmt(st.affixCap, STAT_CAPS.affixCap, '%'); }, STR(367)],
      [STR(368), function (st) { return statFmt(st.gemEff, null, '%', true); }, STR(369)]
    ]
  }
];

/* ============ 主線任務表（2026-08-05 任務系統） ============
   唯一資料來源：config/CSV/Task.csv（config/Excel/Task.xlsx 編輯後跑「套用參數.bat」回寫）。
   欄位：order 順序（1 起、循序領取）/ name 任務說明 / type 目標類型 / param 目標參數 /
         count 目標數量 / rewardType 獎勵類型 / rewardParam 獎勵參數 / rewardQty 獎勵數量 /
         rewardLabel 獎勵顯示文字。
   目標類型（進度判定在 js/tasks.js，Worker 端執行）：
     equipSlots   身上部位數（param=最低品質|最低等級；雙手武器視同佔用主副手）
     skillEquipCount  目前技能欄已裝配且可用的技能數（無參數）
     skillUpgradeCount  成功升級技能累計（player.skills2.upgradeCount；無參數）
     upgradeCount / rerollCount / enchantCount / composeCount / runeSocketCount  累計次數（G.factory.stats；
                  enchantCount 屬已關閉的附魔功能，runeSocketCount＝累計鑲入符文次數）
     socketCount  身上目前鑲嵌寶石數      forgeParts  熔爐目前已裝配零件數
     forgeFineAuto  熔爐拆解品質列點過「精良」標籤（stats.forgeFineClicked，無參數、數量填 1）
     ancientCount 身上太古詞條總數        maxHp       生命最大值
     stageClear   通關指定地圖第 N 關（param=地圖識別碼）
   獎勵類型：gold / scrap / essence / skillXp / gem（param=寶石等級，隨機種類）/
     book（param=附魔書 id；附魔功能已關閉，不再使用）/ rune（param=符文 id，如 r02）/
     equip（param=品質|等級|太古數；等級 0=依當前關卡，太古空白=自然擲骰）。 */
var TASKS = [
  { order: 1, name: '將全身的裝備穿滿', type: 'equipSlots', param: '0|0', count: 13, rewardType: 'gold', rewardQty: 50000, rewardLabel: '金幣+50000' },
  { order: 2, name: '將全身的裝備替換成精良品質', type: 'equipSlots', param: '1|0', count: 13, rewardType: 'equip', rewardParam: '2|1|1', rewardQty: 2, rewardLabel: '任意1太古稀有1級裝備×2' },
  { order: 3, name: '強化裝備10次', type: 'upgradeCount', count: 10, rewardType: 'scrap', rewardQty: 500, rewardLabel: '裝備碎片+500' },
  { order: 4, name: '洗煉裝備2次', type: 'rerollCount', count: 2, rewardType: 'essence', rewardQty: 20, rewardLabel: '附魔精華+20' },
  { order: 5, name: '將飛刀技能進階至「強化飛刀」', type: 'skillTier', param: 'knife', count: 2, rewardType: 'scrap', rewardQty: 500, rewardLabel: '裝備碎片+500' },
  { order: 6, name: '在熔爐中將精良裝備設為自動分解', type: 'forgeFineAuto', count: 1, rewardType: 'gold', rewardQty: 300000, rewardLabel: '金幣+300000' },
  { order: 7, name: '裝配任意2個技能', type: 'skillEquipCount', count: 2, rewardType: 'gold', rewardQty: 200000, rewardLabel: '金幣+200000' },
  { order: 8, name: '挑戰荒漠第20關成功', type: 'stageClear', param: 'desert', count: 20, rewardType: 'equip', rewardParam: '2|1|1', rewardQty: 2, rewardLabel: '任意1太古稀有1級裝備×2' },
  { order: 9, name: '將全身的裝備替換成稀有品質', type: 'equipSlots', param: '2|0', count: 13, rewardType: 'scrap', rewardQty: 500, rewardLabel: '裝備碎片+500' },
  { order: 10, name: '強化裝備20次', type: 'upgradeCount', count: 20, rewardType: 'scrap', rewardQty: 1000, rewardLabel: '裝備碎片+1000' },
  { order: 11, name: '將青銅寶箱提升至20級', type: 'chestLevel', param: '1', count: 20, rewardType: 'scrap', rewardQty: 1500, rewardLabel: '裝備碎片+1500' },
  { order: 12, name: '開啟1個寶箱', type: 'chestOpenCount', count: 1, rewardType: 'scrap', rewardQty: 2000, rewardLabel: '裝備碎片+2000' },
  { order: 13, name: '將飛刀技能進階至「彈射飛刀」', type: 'skillTier', param: 'knife', count: 3, rewardType: 'gold', rewardQty: 250000, rewardLabel: '金幣+250000' },
  { order: 14, name: '將全身裝備強化至+10', type: 'equipSlots', param: '0|0|10', count: 13, rewardType: 'gold', rewardQty: 500000, rewardLabel: '金幣+500000' },
  { order: 15, name: '合成寶石2次', type: 'composeCount', count: 2, rewardType: 'gem', rewardParam: '2', rewardQty: 5, rewardLabel: '任意2級寶石×5' },
  { order: 16, name: '挑戰荒漠第30關成功', type: 'stageClear', param: 'desert', count: 30, rewardType: 'equip', rewardParam: '3|1|2', rewardQty: 3, rewardLabel: '任意2太古獨特1級裝備×3' },
  { order: 17, name: '裝備鑲嵌任意寶石4顆', type: 'socketCount', count: 4, rewardType: 'gem', rewardParam: '2', rewardQty: 5, rewardLabel: '任意2級寶石×5' },
  { order: 18, name: '熔爐裝配任意零件4個', type: 'forgeParts', count: 4, rewardType: 'essence', rewardQty: 50, rewardLabel: '附魔精華+50' },
  { order: 19, name: '升級技能5次', type: 'skillUpgradeCount', count: 5, rewardType: 'gold', rewardQty: 400000, rewardLabel: '金幣+400000' },
  { order: 20, name: '將全身的裝備替換成獨特品質', type: 'equipSlots', param: '3|0', count: 13, rewardType: 'equip', rewardParam: '4|1|1', rewardQty: 1, rewardLabel: '任意1太古史詩1級裝備×1' },
  { order: 21, name: '挑戰封魔塔第1層BOSS成功', type: 'towerFloor', count: 1, rewardType: 'equip', rewardParam: '4|1|1', rewardQty: 2, rewardLabel: '任意1太古史詩1級裝備×2' },
  { order: 22, name: '挑戰荒漠第50關成功', type: 'stageClear', param: 'desert', count: 50, rewardType: 'equip', rewardParam: '4|50|2', rewardQty: 2, rewardLabel: '任意2太古史詩50級裝備×2' },
  { order: 23, name: '穿上2件史詩裝備', type: 'equipSlots', param: '4|0', count: 2, rewardType: 'scrap', rewardQty: 3000, rewardLabel: '裝備碎片+3000' },
  { order: 24, name: '開啟10個寶箱', type: 'chestOpenCount', count: 10, rewardType: 'gold', rewardQty: 400000, rewardLabel: '金幣+400000' },
  { order: 25, name: '裝備鑲嵌任意寶石10顆', type: 'socketCount', count: 10, rewardType: 'gem', rewardParam: '3', rewardQty: 5, rewardLabel: '任意3級寶石×5' },
  { order: 26, name: '生命最大值達10000', type: 'maxHp', count: 10000, rewardType: 'gem', rewardParam: '4', rewardQty: 5, rewardLabel: '任意4級寶石×5' },
  { order: 27, name: '將全身的裝備替換成史詩品質', type: 'equipSlots', param: '4|0', count: 13, rewardType: 'equip', rewardParam: '4|100|3', rewardQty: 2, rewardLabel: '任意3太古史詩100級裝備×2' },
  { order: 28, name: '強化裝備40次', type: 'upgradeCount', count: 40, rewardType: 'scrap', rewardQty: 2000, rewardLabel: '裝備碎片+2000' },
  { order: 29, name: '將全身的裝備替換成50級史詩品質', type: 'equipSlots', param: '4|50', count: 13, rewardType: 'equip', rewardParam: '5|100|2', rewardQty: 2, rewardLabel: '任意2太古傳說100級裝備×2' },
  { order: 30, name: '挑戰冰原第100關BOSS成功', type: 'stageClear', param: 'Icefield', count: 100, rewardType: 'equip', rewardParam: '5|150|2', rewardQty: 2, rewardLabel: '任意2太古傳說150級裝備×2' },
  { order: 31, name: '將飛刀技能進化至終極進化「暴雨梨花」', type: 'skillUlt', param: 'knife:petalStorm', count: 1, rewardType: 'merchantInvitation', rewardQty: 5, rewardLabel: '神祕商人邀請券*5' },
  { order: 32, name: '將全身的裝備替換成100級史詩品質', type: 'equipSlots', param: '4|100', count: 13, rewardType: 'scrap', rewardQty: 5000, rewardLabel: '裝備碎片+5000' },
  { order: 33, name: '挑戰冰原第150關BOSS成功', type: 'stageClear', param: 'Icefield', count: 150, rewardType: 'equip', rewardParam: '5|100|2', rewardQty: 2, rewardLabel: '任意2太古傳說100級裝備×2' },
  { order: 34, name: '將全身的裝備替換成150級史詩品質', type: 'equipSlots', param: '4|150', count: 13, rewardType: 'gold', rewardQty: 1000000, rewardLabel: '金幣+1000000' },
  { order: 35, name: '挑戰封魔塔第20層BOSS成功', type: 'towerFloor', count: 20, rewardType: 'equip', rewardParam: '5|150|2', rewardQty: 1, rewardLabel: '任意2太古傳說150級裝備×1' },
  { order: 36, name: '挑戰迷霧森林第150關BOSS成功', type: 'stageClear', param: 'mist_forest', count: 150, rewardType: 'equip', rewardParam: '5|150|3', rewardQty: 1, rewardLabel: '任意3太古傳說150級裝備×1' },
  { order: 37, name: '將全身的裝備替換成150級傳說品質', type: 'equipSlots', param: '5|150', count: 13, rewardType: 'gem', rewardParam: '4', rewardQty: 10, rewardLabel: '任意4級寶石×10' },
  { order: 38, name: '挑戰迷霧森林第200關BOSS成功', type: 'stageClear', param: 'mist_forest', count: 200, rewardType: 'equip', rewardParam: '5|150|3', rewardQty: 2, rewardLabel: '任意3太古傳說150級裝備×2' },
  { order: 39, name: '將全身的裝備替換成200級傳說品質', type: 'equipSlots', param: '5|200', count: 13, rewardType: 'gold', rewardQty: 4000000, rewardLabel: '金幣+4000000' },
  { order: 40, name: '在裝備上鑲嵌符文2次', type: 'runeSocketCount', count: 2, rewardType: 'rune', rewardParam: 'r02', rewardQty: 3, rewardLabel: '餘燼符文×3' },
  { order: 41, name: '獲得3件遺物', type: 'relicCount', count: 3, rewardType: 'rune', rewardParam: 'r03', rewardQty: 3, rewardLabel: '霜痕符文×3' },
  { order: 42, name: '挑戰熔岩山第250關BOSS成功', type: 'stageClear', param: 'lava_mountain', count: 250, rewardType: 'equip', rewardParam: '5|250|4', rewardQty: 1, rewardLabel: '任意4太古傳說250級裝備×1' },
  { order: 43, name: '挑戰月影沼澤第300關BOSS成功', type: 'stageClear', param: 'swamp', count: 300, rewardType: 'equip', rewardParam: '6|300|3', rewardQty: 1, rewardLabel: '任意3太古神話300級裝備×1' },
  { order: 44, name: '挑戰落雷峰第350關BOSS成功', type: 'stageClear', param: 'thunder_peak', count: 350, rewardType: 'equip', rewardParam: '6|350|4', rewardQty: 1, rewardLabel: '任意4太古神話350級裝備×1' },
  { order: 45, name: '挑戰亡靈山脈第400關BOSS成功', type: 'stageClear', param: 'undead_mountains', count: 400, rewardType: 'equip', rewardParam: '7|400|3', rewardQty: 1, rewardLabel: '任意3太古創世400級裝備×1' },
  { order: 46, name: '挑戰太古戰場第450關BOSS成功', type: 'stageClear', param: 'god_battlefield', count: 450, rewardType: 'equip', rewardParam: '7|450|4', rewardQty: 1, rewardLabel: '任意4太古創世450級裝備×1' },
  { order: 47, name: '挑戰混沌界第500關BOSS成功', type: 'stageClear', param: 'god_chaos', count: 500, rewardType: 'equip', rewardParam: '10|500|5', rewardQty: 1, rewardLabel: '任意5太古混沌500級裝備×1' },
  { order: 48, name: '挑戰永恒神殿第600關BOSS成功', type: 'stageClear', param: 'god_sanctuary', count: 600, rewardType: 'gem', rewardParam: '10', rewardQty: 5, rewardLabel: '任意10級寶石5個' }
];
