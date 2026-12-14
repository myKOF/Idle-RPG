'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js

var INITIAL_GOLD = 50000;
var INITIAL_SCRAP = 500;
var INITIAL_ESSENCE = 100;
/* ============ 玩家狀態與屬性計算（50+ 屬性系統） ============ */

// 空的一套裝備（所有欄位為 null）
function emptyEquipmentSet() {
  var e = {};
  SLOT_LIST.forEach(function (s) { e[s] = null; });
  return e;
}
var EQUIP_SET_COUNT = 3;
var EQUIP_SET_NAMES = [STR(1168), STR(1169), STR(1170)];
function equipSetName(i) { return EQUIP_SET_NAMES[i] || (STR(77, (i + 1))); }
// 顯示用名稱：有自訂名稱則用之，否則用預設「第X套」
function equipSetLabel(i) {
  var n = (typeof G !== 'undefined' && Array.isArray(G.equipSetNames) && G.equipSetNames[i]) ? String(G.equipSetNames[i]).trim() : '';
  return n || equipSetName(i);
}
function equipmentSetUnlockedAtLevel(i, level, reincarnations) {
  var idx = Math.floor(Number(i));
  if (!Number.isFinite(idx) || idx < 0 || idx >= EQUIP_SET_COUNT) return false;
  var requiredReincarnations = Array.isArray(EQUIP_SET_UNLOCK_REINCARNATIONS)
    ? Number(EQUIP_SET_UNLOCK_REINCARNATIONS[idx]) || 0
    : 0;
  return progressReached(level, reincarnations, EQUIP_SET_UNLOCK_LEVELS[idx], requiredReincarnations);
}
function equipmentSetUnlocked(i) {
  if (typeof G === 'undefined' || !G.player) return false;
  return equipmentSetUnlockedAtLevel(i, G.player.level, G.player.reincarnations);
}

// 熔爐（正式版）：建立一座預設熔爐。第一座只勾選普通，後續熔爐沿用上一座設定。
// 神鑄創世永遠不入帶。
function newForgeDefaultFurnace(id, previousFurnace) {
  var qualities = [];
  if (previousFurnace && Array.isArray(previousFurnace.qualities)) {
    qualities = previousFurnace.qualities.slice(0, RARITIES.length);
  } else {
    for (var r = 0; r < RARITIES.length; r++) qualities.push(r === 0);
  }
  while (qualities.length < RARITIES.length) qualities.push(false);
  qualities.length = RARITIES.length;
  for (var qr = 0; qr < RARITIES.length; qr++) {
    if (isGodforgedRarity(qr)) qualities[qr] = false;
  }
  return {
    id: id,
    enabled: true,
    qualities: qualities,                        // index=品質，true=該品質裝備自動入帶拆解
    queue: [],                                   // 專屬佇列（總佇列派發而來；帶尾 +N＝此佇列件數）
    belt: [],                                    // 傳送帶（純裝備陣列，帶頭先入爐；自專屬佇列補位）
    timer: 0,
    partSlots: NEW_FORGE_PART_SLOTS_INITIAL,     // 已解鎖零件格數（金幣逐格解鎖至 8）
    parts: []                                    // 已置入零件 key/tier（升級時由 newForgeUpgradePart 同步更新）
  };
}

function newPartLevels() {
  var levels = {};
  Object.keys(PART_TYPES).forEach(function (key) { levels[key] = 1; });
  return levels;
}

function newGameState() {
  // 三套裝備；equipment 永遠指向「使用中」那套（equipActive）以維持既有屬性/戰鬥/存檔行為
  var equipmentSets = [];
  for (var _es = 0; _es < EQUIP_SET_COUNT; _es++) equipmentSets.push(emptyEquipmentSet());
  var equipment = equipmentSets[0];
  var books = {};
  for (var bk in ENCHANTS) books[bk] = 0;
  var gems = {};
  for (var gt in GEM_TYPES) gems[gt] = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  var angelBuff = typeof statusDef === 'function' ? statusDef('angelAfterglow') : null;
  return {
    version: 1,
    // 存檔格式版本（js/save-schema.js）：新局直接是目前版本，不跑任何上市後遷移
    saveSchema: (typeof SAVE_SCHEMA_VERSION === 'number') ? SAVE_SCHEMA_VERSION : 0,
    fieldBiomesV2: true,
    runId: 1,           // 第幾局（重新開局 +1；每局的自動存檔各自獨立，舊存檔以 mergeDefaults 補 1）

    /* 一次性遷移完成旗標：新帳號預先標記完成，遷移只作用於舊存檔。
       登錄與清理條件見 ONE_TIME_MIGRATIONS.md。 */
    loadoutCapClampV1: true,   // 裝載欄上限下修後裁切超額格數
    legacySkillRemovalV1: true, // 舊版技能系統移除：清除舊技能／融合技、任務進度索引平移
    powerThreatV1: true, // 威能十級制
    taskInsertChestRelicV1: true, // 任務表插入「開啟寶箱」「獲得遺物」兩個任務：已領取進度索引平移

    equipmentRarityVersion: 2, // R0～R11 強度排序版本
    savedAt: Date.now(),
    player: {
      level: 1, xp: 0,
      reincarnations: 0,
      attributeAllocations: {},
      talents: { levels: {} },
      gold: INITIAL_GOLD, scrap: INITIAL_SCRAP, essence: INITIAL_ESSENCE, ancientEssence: 0, soulOrigin: 0,
      dust: 0,                // 魔塵（神鑄材料）
      gems: gems,
      fusedGems: [],          // 融合寶石（雙屬性，個別實體）
      consumables: { mystery_invitation: 0 },
      runes: {},              // 符文庫存 { 符文id: 數量 }（符文真言的素材，js/runeword.js）
      runewordSeen: {},       // 已激活過的符文真言 { 真言id: 1 }（圖鑑據此顯示配方與效果，js/runeword.js §2）
      relics: {},             // 遺物 { 編號: { lv: 等級(0＝未解鎖), n: 未用掉的件數 } }（js/relic.js）
      chests: {},             // 熔爐寶箱 { 編號: { lv, xp, n, on } }（js/chest.js；缺項依表格預設補上）
      relicReturnUntil: 0,    // 遺物「晨鐘」加成到期時刻（毫秒；離線結算時設定）
      angelAfterglowUntil: angelBuff && angelBuff.dur > 0 ? Date.now() + angelBuff.dur * 1000 : 0,
      resonance: { holes: {} }, // 寶石共鳴：{ holes: { '區域:孔': { gems: [{type, level}], lv } } }（js/gem_resonance.js）
      gemShop: { level: 1, items: [] },
      books: books,
      invUpgrades: 0,
      skillMastery: { level: 2, xp: 0 }, // 初始兩技能各投入一點；總點數為熟練等級
      loadout: ['sg:knife'],  // 裝載欄：'sg:<群組id>'；新角色預設裝上已學習的飛刀
      /* 新版技能群組（2026-08-13 技能改造，js/skills2.js）：
         levels = { 群組id: [各階等級] }。缺項為零級；只有新局明確給予初始技能。
         migrateSave 不將初始投資當缺項預設，避免退點後讀檔復活。 */
      skills2: { levels: { knife: [1, 0, 0, 0, 0, 0, 0], fireball: [1, 0, 0, 0, 0, 0, 0] }, upgradeCount: 0 }

    },
    equipmentSets: equipmentSets,   // 三套裝備
    equipActive: 0,                 // 使用中（穿著）那套索引 → 供屬性/戰鬥
    equipView: 0,                   // 面板檢視中那套索引（純 UI）
    equipSetNames: ['', '', ''],    // 每套自訂名稱（空＝用預設「第X套」）
    equipment: equipment,           // 永遠 = equipmentSets[equipActive]
    inventory: [],
    stage: { current: 1, best: 1, kills: 0, autoAdvance: true, zone: 'desert' },
    /* 各戰鬥場景獨立進度（stage 為當前場景的即時狀態）。
       best＝可挑戰的最高關（＝已通關+1，被地圖上限夾住）；
       cleared＝實際已通關的最高關，用來判定「打贏最後一關」——best 在上限處分不出來。 */
    zoneProgress: {
      desert: { current: 1, best: 1, cleared: 0 },
      Icefield: { current: 1, best: 1, cleared: 0 },
      mist_forest: { current: 1, best: 1, cleared: 0 },
      lava_mountain: { current: 1, best: 1, cleared: 0 },
      swamp:  { current: 1, best: 1, cleared: 0 },
      thunder_peak: { current: 1, best: 1, cleared: 0 },
      undead_mountains: { current: 1, best: 1, cleared: 0 },
      god_battlefield: { current: 1, best: 1, cleared: 0 },
      god_chaos: { current: 1, best: 1, cleared: 0 },
      god_sanctuary: { current: 1, best: 1, cleared: 0 }
    },
    factory: {
      filter: { actions: RARITIES.map(function (r, i) { return i === 0 ? 'salvage' : 'keep'; }), smartSalvage: false },
      autoEquip: true,
      salvage: {},
      synth: { enabled: false, mergeEnabled: true, hybridEnabled: true, minGemLevel: 1, bookChoice: 'any' },
      enchant: { enabled: false, overwrite: false },
      upgrade: { enabled: false, cap: 5 },
      conveyor: [],
      synthBuffer: [],
      parts: [],
      partLevels: newPartLevels(),
      installed: { salvage: [], synth: [] },
      salvageSlots: 10,
      procTimer: 0, enchTimer: 0, upTimer: 0,
      // rerolled / gemComposed（2026-08-05 任務系統）：洗煉與寶石合成的累計次數，
      // 與 upgraded / enchanted 同屬終身統計，任務進度直接讀這裡（js/tasks.js）；chestOpened＝累計開啟寶箱個數（2026-11-12）
      stats: { salvaged: 0, extracted: 0, synthesized: 0, enchanted: 0, runeSocketed: 0, upgraded: 0, upgradeFailed: 0, mutated: 0, rerolled: 0, gemComposed: 0, chestOpened: 0 }
    },
    newForge: {   // 熔爐（正式版）：待處理佇列 / 熔爐清單（最多 NEW_FORGE_MAX 座）
      queue: [],
      furnaces: [newForgeDefaultFurnace(1)],
      nextId: 2,
      // 改版公告旗標：新局預設已讀；舊存檔載入時由 migrateSave 設為 false → 彈窗＋頁籤閃爍
      noticeShown: true,
      tabSeen: true,
      stats: { salvaged: 0, kept: 0 }
    },
    tower: { highest: 0, active: false },
    // 主線任務（2026-08-05）：idx = 下一個可領取的任務索引（TASKS → js/data.js），
    // 之前的任務一律視為已領取；進度本身不存檔（由統計與現況即時計算，見 js/tasks.js）
    taskState: { idx: 0 },
    achv: { got: {}, st: {} },   // 成就（js/achievements.js）：got＝已達成 { 編號: 時間 }、st＝累計統計
    forge: { version: 2, operation: 'equip', slots: [null, null, null, null, null, null],
      stones: 0, stonePreference: 0, quality: 6, auto: false, result: null, log: [], unlockNotified: false, unlocked: false },
    settings: { compareEq: true },
    uiUnlockSeen: {}, // 功能／頁籤解鎖提示已讀；隨存檔與新局各自保存
    firstRunAt: Date.now()
  };
}

/* ---- 屬性彙總 ----
   流程：等級基礎四維 + 裝備詞條聚合 → 派生 50+ 屬性。
   計算公式本體（computeStats、affixResElem）→ js/formula.js §2；
   此處僅保留快取機制。 */
var _statsCache = null;
var _viewStatsCache = null; // 「檢視中」裝備套的預覽屬性快取（僅屬性面板顯示用）
function markStatsDirty() {
  _statsCache = null;
  _viewStatsCache = null;
  // 部分易傷加成取決於裝備傳奇。
  if (typeof SG_STEP_ATTACKS !== 'undefined' && SG_STEP_ATTACKS) SG_STEP_ATTACKS.targets = null;
}

var _angelAfterglowWasActive = false;
function angelAfterglowTick() {
  // 只略過本步已確認失效的同一個期限。還在生效時照常讀現實時間，保留步內到期。
  var step = typeof SG_STEP_ATTACKS !== 'undefined' && SG_STEP_ATTACKS;
  var until = step && G.player && G.player.angelAfterglowUntil;
  if (step && step.afterglowChecked && !_angelAfterglowWasActive && step.expiredAfterglow === until) return;
  var on = typeof angelAfterglowRemaining === 'function' && typeof G !== 'undefined' && G &&
    angelAfterglowRemaining(G.player) > 0;
  if (step && !on) {
    step.afterglowChecked = true;
    step.expiredAfterglow = until;
  }
  if (!!on !== _angelAfterglowWasActive) {
    _angelAfterglowWasActive = !!on;
    markStatsDirty();
    if (typeof UI !== 'undefined' && UI.dirty) { UI.dirty.header = true; UI.dirty.battle = true; }
  }
}

function getStats() {
  angelAfterglowTick();
  if (!_statsCache) _statsCache = computeStats();
  return typeof demonRealmStatReductions === 'function' ? demonRealmStatReductions(_statsCache) : _statsCache;
}

/* 屬性面板顯示用：檢視中裝備套的屬性預覽。
   檢視套＝穿著套時即為 getStats()；否則以檢視套計算 would-be 屬性。
   戰鬥／回復／掉落等一切邏輯仍使用 getStats()（穿著中那套），不受切頁影響。 */
function getViewStats() {
  angelAfterglowTick();
  if (typeof isViewingActiveSet !== 'function' || isViewingActiveSet()) return getStats();
  if (!_viewStatsCache) _viewStatsCache = computeStats(viewedEquipment());
  return _viewStatsCache;
}

/* ---- 經驗 / 升級 ---- */
function normalizePlayerXpValue(value) {
  // Infinity 只可能來自執行期極端大量入帳；保留它，讓結算流程把角色推到最高級。
  if (value === Infinity) return value;
  var n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/* 將目前經驗完整結算。除了 gainXp 外，讀檔後也必須呼叫這支，因為升級公式
   可能在兩次存檔之間調整，舊存檔的 xp 可能已經超過新公式的下一級門檻。 */
function settlePlayerXp(options) {
  options = options || {};
  var p = options.player || (typeof G !== 'undefined' && G ? G.player : null);
  if (!p) return 0;

  var level = Number(p.level);
  var maxLevel = playerMaxLevel();   // demo 版可能低於 MAX_LEVEL（js/data.js）
  p.level = Number.isFinite(level) ? clamp(Math.floor(level), 1, maxLevel) : 1;
  p.xp = normalizePlayerXpValue(p.xp);

  var gained = 0;
  while (p.level < maxLevel) {
    var need = Number(xpForLevel(p.level));
    // 公式異常時停止，避免壞資料造成無限迴圈；正常公式永遠是正的有限值。
    if (!Number.isFinite(need) || need <= 0 || p.xp < need) break;
    p.xp -= need;
    p.level++;
    gained++;
    // 2026-07-30 技能熟練度制：升級不再給技能點（技能點改由技能熟練度提供，見 skills.js）
    // 2026-10-22 威能點取消：威能升級改花金幣（js/talents.js），升級不再給威能點。
  }
  if (p.level >= maxLevel) p.xp = 0;
  if (gained > 0) {
    markStatsDirty();
    var reward = '';
    if (options.silent !== true && typeof blog === 'function') {
      blog(STR(374, p.level, reward), 'good');
    }
    if (options.silent !== true && typeof emitPlayerLevelUp === 'function') emitPlayerLevelUp(p.level, gained);
    // 升級震懾：全場普通怪與菁英從目前生命扣除最大生命的各自比例、BOSS 不受影響（js/combat.js）
    if (options.silent !== true && typeof levelUpFieldPurge === 'function') levelUpFieldPurge();
    // 升級回滿血藍
    if (typeof getStats === 'function') {
      var st = getStats();
      if (typeof FIELD !== 'undefined' && FIELD && FIELD.player) {
        FIELD.player.hp = st.hp; FIELD.player.mp = st.mp;
      }
    }
    if (typeof UI !== 'undefined' && UI.dirty) {
      UI.dirty.header = true; UI.dirty.skills = true; UI.dirty.talents = true;
    }
  }
  return gained;
}

/* 打敵人得到的經驗（野外擊殺、離線擊殺、封魔塔 BOSS）：玩家經驗與技能熟練度經驗一起入帳。
   xp＝已含經驗加成的玩家經驗；熟練度經驗＝xp × SKILL_MASTERY_XP_RATE%。
   demo 版兩者各乘 DEMO_ENEMY_XP_MULT／DEMO_MASTERY_XP_MULT（各自乘在原值上，熟練度不吃玩家經驗倍率）。
   回傳實際入帳的玩家經驗（給獎勵文字顯示）。 */
function enemySkillMasteryXp(base) {
  return Math.round(base * SKILL_MASTERY_XP_RATE / 100 * demoMult(DEMO_MASTERY_XP_MULT));
}

function gainEnemyXp(xp) {
  var base = Math.max(0, Number(xp) || 0);
  var playerXp = Math.round(base * demoMult(DEMO_ENEMY_XP_MULT));
  gainXp(playerXp);
  if (typeof gainSkillMasteryXp === 'function') {
    gainSkillMasteryXp(enemySkillMasteryXp(base));
  }
  return playerXp;
}

function gainXp(n) {
  var p = G.player;
  var amount = Number(n);
  // 無效／負數入帳不應污染 xp；但仍結算既有的溢出經驗，修復舊存檔也不必等下一筆有效收益。
  if (!Number.isNaN(amount) && amount >= 0) {
    p.xp = normalizePlayerXpValue(p.xp) + amount;
  } else {
    p.xp = normalizePlayerXpValue(p.xp);
  }
  return settlePlayerXp();
}

// 正數投入、負數退回，0 重置單項。長按的最後一批只結算實際可動用的點數。
function adjustAttributePoints(key, delta) {
  var p = G.player;
  if (typeof key !== 'string' || !Number.isSafeInteger(delta) || !attributePointValue(key) ||
      !affixAvailableAtLevel(key, zeroRebirthLevel(p.level, p.reincarnations))) return STR(2639);
  var state = attributePointState(p);
  var before = state.allocated[key] || 0;
  var limit = delta > 0 ? Math.min(state.available, attributePointRoom(key, getStats())) : 0;
  var next = delta === 0 ? 0 : before + clamp(delta, -before, limit);
  if (next !== before) {
    if (next) state.allocated[key] = next;
    else delete state.allocated[key];
    p.attributeAllocations = state.allocated;
    state.available -= next - before;
    markStatsDirty();
    if (typeof FIELD !== 'undefined' && FIELD && FIELD.player) {
      var st = getStats();
      FIELD.player.hp = Math.min(FIELD.player.hp, st.hp);
      FIELD.player.mp = Math.min(FIELD.player.mp, st.mp);
    }
  }
  return { available: state.available, allocated: next };
}

/* ---- 轉生 ----
   保留裝備、技能、資源與關卡，只重置等級／經驗；轉生後的天賦點持續累計。 */
function reincarnate() {
  var p = G.player;
  var count = reincarnationCount();
  if (count >= REINCARNATION_MAX) return STR(375, REINCARNATION_MAX);
  if (p.level < REINCARNATION_LEVEL) return STR(376, REINCARNATION_LEVEL);
  if (demoReincarnationClosed()) return STR(DEMO_NOT_OPEN_STR);   // demo 版：轉生未開放
  if (typeof achCheck === 'function') achCheck();   // 轉生會重置等級：先結算一次成就
  p.reincarnations = count + 1;
  p.level = 1;
  p.xp = 0;
  G.equipActive = 0;
  G.equipView = 0;
  G.equipment = G.equipmentSets[0];
  // 技能熟練度（技能點來源）不受轉生影響；轉生後所有技能等級上限 +5（skillMaxLv 查表）。
  markStatsDirty();
  if (typeof FIELD !== 'undefined' && FIELD && FIELD.player) {
    var st = getStats();
    FIELD.player.hp = st.hp;
    FIELD.player.mp = st.mp;
    FIELD.player.shield = 0;
    FIELD.player.shieldMax = 0;
    FIELD.player.shieldMaxVersion = SHIELD_MAX_VERSION;
    FIELD.player.skillCds = {};
    // 清空冷卻後讓就緒監視器重建清單，否則原本冷卻中的技能會永久漏排。
    delete FIELD.player._skillReadyLoadoutSignature;
    // 轉生重置技能冷卻時，一併清空技能執行期狀態（比照 skillCds）
    if (typeof resetSkillRT === 'function') resetSkillRT();
  }
  UI.dirty.header = true;
  UI.dirty.skills = true;
  UI.dirty.talents = true;
  UI.dirty.battle = true;
  blog(STR(377, reincarnationRankName(p.reincarnations), reincarnationHpMultiplier(), reincarnationExpMultiplier(),
    reincarnationMpMultiplier(), reincarnationStatMultiplier()), 'good');
  return null;
}

/* ---- 三套裝備輔助 ----
   G.equipment 永遠 = equipmentSets[equipActive]（使用中）；面板檢視另有 equipView。 */
function equipmentSetAt(i) {
  if (!Array.isArray(G.equipmentSets)) return G.equipment; // 極舊存檔容錯
  var idx = clamp(Math.floor(Number(i) || 0), 0, G.equipmentSets.length - 1);
  return G.equipmentSets[idx];
}
function activeEquipment() { return equipmentSetAt(G.equipActive || 0); }
function viewedEquipment() { return equipmentSetAt(typeof G.equipView === 'number' ? G.equipView : (G.equipActive || 0)); }
function isViewingActiveSet() { return (G.equipView || 0) === (G.equipActive || 0); }
// 面板檢視切頁（純 UI，不換穿；屬性面板改顯示檢視套的預覽屬性）
function setEquipView(idx) {
  if (!Array.isArray(G.equipmentSets)) return;
  var i = clamp(Math.floor(Number(idx) || 0), 0, G.equipmentSets.length - 1);
  if (!equipmentSetUnlocked(i)) return;
  G.equipView = i;
  _viewStatsCache = null;           // 換檢視目標 → 重算預覽
  UI.sel = null;
  UI.dirty.equip = true;
  UI.dirty.header = true;           // 屬性面板立即改顯檢視套
}
// 確定切換：把使用中那套換成目前檢視那套 → 重算屬性
function switchToEquipSet(idx) {
  if (!Array.isArray(G.equipmentSets)) return;
  var i = clamp(Math.floor(Number(idx) || 0), 0, G.equipmentSets.length - 1);
  if (!equipmentSetUnlocked(i)) return;
  G.equipActive = i;
  G.equipView = i;
  G.equipment = G.equipmentSets[i]; // 重導使用中那套
  markStatsDirty();
  UI.dirty.equip = true; UI.dirty.header = true; UI.dirty.battle = true;
}

/* ---- 裝備操作 ----
   武器依類型決定可裝欄位（equipSlotsForItem）：單手武器可雙持、副手武器僅副手、
   雙手武器裝在主手並同時佔據副手；戒指類可裝入主/副兩欄。
   多候選欄位時優先裝入空欄，皆有裝備時替換較弱者。
   eq 可指定目標套（預設使用中 G.equipment；面板檢視非使用中套時傳入檢視套）。 */
function equipTargetSlot(it, eq) {
  eq = eq || G.equipment;
  var cands = equipSlotsForItem(it);
  if (typeof UI !== 'undefined' && UI.lastEquipSlot && cands.indexOf(UI.lastEquipSlot) >= 0) {
    return UI.lastEquipSlot;
  }
  var best = cands[0], bestScore = Infinity;
  for (var i = 0; i < cands.length; i++) {
    var cur = eq[cands[i]];
    if (!cur) return cands[i]; // 空欄優先
    var s = itemScore(cur);
    if (s < bestScore) { bestScore = s; best = cands[i]; }
  }
  return best;
}

// 穿上裝備（可指定欄位與目標套），回傳被替換下來的舊裝備（可能為 null）。
// 雙手武器佔據主副手：連帶被擠下的另一件（副手或雙手主武器）直接退回背包（滿載時走 addToInventory 既有規則）。
function equipItem(it, slotKey, eq) {
  eq = eq || G.equipment;
  var key = slotKey || equipTargetSlot(it, eq);
  var alreadyEquipped = SLOT_LIST.some(function (s) { return eq[s] === it; });
  var missingOrder = SLOT_LIST.filter(function (s) { return eq[s] && !(eq[s].legendaryEquipOrder > 0); }).length;
  var legacyOrder = 0, order = 0;
  SLOT_LIST.forEach(function (s) {
    var cur = eq[s];
    if (!cur) return;
    cur.legendaryEquipOrder = cur.legendaryEquipOrder > 0 ? cur.legendaryEquipOrder + missingOrder : ++legacyOrder;
    order = Math.max(order, cur.legendaryEquipOrder);
  });
  if (!alreadyEquipped) it.legendaryEquipOrder = order + 1;
  /* 裝上雙手武器 → 副手一併卸下。
     修羅亂舞的例外只開給「副手放的也是雙手武器」——它讓你同時拿兩把雙手武器，
     不是讓你在拿雙手武器的同時保留一面盾。少了後半段條件，玩家只要先在副手放盾、
     再把雙手武器裝到主手，就能同時吃到兩者的全部屬性。 */
  if (key === 'weapon' && isTwoHandItem(it) && eq.weapon2 &&
      !(asuraDualWieldOn() && isTwoHandItem(eq.weapon2))) {
    var off = eq.weapon2;
    eq.weapon2 = null;
    off.locked = false;
    addToInventory(off);
    blog(STR(378, rarityTag(off)), 'info');
  }
  /* 主手為雙手武器時要裝副手 → 先卸下該雙手武器。
     修羅亂舞的例外只開給「副手也是雙手武器」：它讓你同時拿兩把雙手武器，
     不是讓你在拿雙手武器的同時再插一面盾。 */
  if (key === 'weapon2' && isTwoHandItem(eq.weapon) && !(isTwoHandItem(it) && asuraDualWieldOn())) {
    var mh = eq.weapon;
    eq.weapon = null;
    mh.locked = false;
    addToInventory(mh);
    blog(STR(379, rarityTag(mh)), 'info');
  }
  /* ⚠️ 同一件裝備不得同時佔兩個欄位。

     戒指與武器各有主副兩欄，而「把已經戴在 ring 的那只再裝到 ring2」是完全合法的
     呼叫（resolveItem 會從裝備欄找到它）。少了這一段的話 eq.ring 與 eq.ring2 會
     指向**同一個物件**，而且兩次呼叫都回成功、沒有任何警告。

     後果不只是屬性被算兩次：
       存檔    JSON.stringify 把同一個物件寫成兩份，id 相同
       讀檔    變成兩個獨立物件共用一個 id
       之後    resolveItem 回「ambiguous item id（命中 2 個）」——
               這件裝備從此不能強化、不能洗煉、也不能卸下，永久磚掉

     而且它會自我繁殖：item.unequip 只清掉找到的第一個欄位就 break，
     接著 addToInventory 讓背包與裝備欄同時持有；下一次換裝再把同一個物件
     addToInventory 一次，背包裡就出現兩份。

     實測 84 個模擬存檔有 74 個含重複 id（最舊的批次就有），
     單一存檔中位數 2~19 組。裝到另一個欄位的正確語意是**移動**，不是複製。 */
  for (var sk in eq) {
    if (eq[sk] === it && sk !== key) eq[sk] = null;
  }
  var old = eq[key];
  if (old === it) old = null;                 // 原地重裝：沒有被換下來的那件
  eq[key] = it;
  if (eq === G.equipment) markStatsDirty(); // 只有動到使用中那套才需重算屬性
  UI.dirty.equip = true; UI.dirty.header = true;
  return old;
}

// 自動穿裝：只填補空的裝備部位；已有裝備後不再自動替換。
// 雙手武器需主副手皆空才自動穿；副手欄被雙手武器佔用時視同已有裝備。
function tryAutoEquip(it) {
  if (G.tower && G.tower.active) return false;
  var cands = equipSlotsForItem(it);
  for (var i = 0; i < cands.length; i++) {
    var key = cands[i];
    if (G.equipment[key]) continue;
    if (slotBlockedByTwoHand(G.equipment, key)) continue;        // 副手被雙手武器連帶佔用
    /* 修羅亂舞讓副手可以再放一把雙手武器，但別的東西（盾牌、匕首）放進去仍會擠掉主手，
       所以不自動穿——自動穿裝的原則是「只填空欄、不擠掉既有裝備」。 */
    if (key === 'weapon2' && !isTwoHandItem(it) && isTwoHandItem(G.equipment.weapon)) continue;
    if (isTwoHandItem(it) && G.equipment.weapon2) continue;      // 雙手武器不自動擠下副手
    equipItem(it, key);
    blog(STR(380, rarityTag(it), SLOT_INFO[key].name), 'info');
    return true;
  }
  return false;
}

function rarityTag(it) {
  return '[' + RARITIES[it.rarity].name + '] ' + it.name;
}

// 神話以上不允許背景自動分解；需要玩家手動確認後才拆。
var AUTO_SALVAGE_PROTECT_RARITY = 6;
function isAutoSalvageProtected(it) {
  return it && it.rarity >= AUTO_SALVAGE_PROTECT_RARITY;
}
function autoSalvageScore(it) {
  try { return itemScore(it); }
  catch (e) { return (it && it.level ? it.level : 0) + (it && it.rarity ? it.rarity : 0) * 1000; }
}
// 同批開箱時背包裝備沒有強化或換鑲，僅在這次指令內重用評分。
function inventorySalvageScore(it, batch) {
  if (!batch) return autoSalvageScore(it);
  var scores = batch.scores || (batch.scores = new WeakMap());
  var score = scores.get(it);
  if (score === undefined) { score = autoSalvageScore(it); scores.set(it, score); }
  return score;
}
function findAutoSalvageCandidateIndex(items, batch) {
  if (!items || !items.length) return -1;
  var best = -1;
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    if (!it || it.locked || isAutoSalvageProtected(it)) continue;
    if (best < 0 ||
      it.rarity < items[best].rarity ||
      (it.rarity === items[best].rarity && inventorySalvageScore(it, batch) < inventorySalvageScore(items[best], batch))) {
      best = i;
    }
  }
  return best;
}
function takeAutoSalvageCandidate(items, batch) {
  var idx = findAutoSalvageCandidateIndex(items, batch);
  return idx >= 0 ? items.splice(idx, 1)[0] : null;
}

/* 放入背包（嚴格維持容量上限，不再超量收納）：
   滿載時 —— 未受保護（傳說以下）的新物品直接分解；
   受保護（神話+）的新物品先分解包內未受保護的最弱者騰位；
   若包內全為神話+，則與「未鎖定中評分最低者」捨弱留強交換，
   新物品較弱（或包內全上鎖）時分解新物品。上鎖裝備永不被動分解。
   silent 用於批次發放，省略逐件滿載日誌。 */
function addToInventory(it, silent, batch) {
  if (typeof forgeNoteRarity === 'function') forgeNoteRarity(it);
  var cap = typeof inventoryCapacityWithTalents === 'function' ? inventoryCapacityWithTalents() : INVENTORY_CAP + (G.player.invUpgrades || 0);
  if (G.inventory.length < cap) {
    G.inventory.push(it);
    UI.dirty.inv = true;
    return true;
  }
  if (isAutoSalvageProtected(it)) {
    var cand = takeAutoSalvageCandidate(G.inventory, batch);
    if (cand) {
      var cres = doSalvage(cand, true, null, batch);
      G.inventory.push(it);
      UI.dirty.inv = true;
      if (!silent) flog(STR(381, rarityTag(it), rarityTag(cand), cres.scrap), 'warn');
      return true;
    }
    // 包內全為受保護品質：捨弱留強（新品強於未鎖定最弱者才收納）
    var worstIdx = -1, worstScore = Infinity;
    for (var i = 0; i < G.inventory.length; i++) {
      var x = G.inventory[i];
      if (!x || x.locked) continue;
      var s = inventorySalvageScore(x, batch);
      if (s < worstScore) { worstScore = s; worstIdx = i; }
    }
    if (worstIdx >= 0 && worstScore < inventorySalvageScore(it, batch)) {
      var old = G.inventory.splice(worstIdx, 1)[0];
      var ores = doSalvage(old, true, null, batch);
      G.inventory.push(it);
      UI.dirty.inv = true;
      if (!silent) flog(STR(382, rarityTag(old), ores.scrap, rarityTag(it)), 'warn');
      return true;
    }
    var nres = doSalvage(it, true, null, batch);
    if (!silent) flog(STR(383, rarityTag(it), nres.scrap), 'warn');
    return false;
  }
  var res = doSalvage(it, true, null, batch);
  if (!silent) flog(STR(384, rarityTag(it), res.scrap), 'warn');
  return false;
}
