'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ 主線任務系統（2026-08-05） ============
   任務定義表 TASKS 在 js/data.js（唯一來源：config/CSV/Task.csv，經套用參數.bat 回寫）。
   本檔只在 Worker 端載入（sim.worker.js importScripts），與 factory / newforge 同類：
   主執行緒讀 tick.view 的 taskIdx / taskProg / taskReady 與 task 面板投影，不載入本檔。

   進度來源分兩類：
   - 累計次數：讀 G.factory.stats 既有統計（upgraded / enchanted），洗煉與合成
     兩個新計數（rerolled / gemComposed）由 item.js 對應成功點遞增；
     技能升級由 skills2UpgradeCount 讀成功累計，技能裝配檢查目前技能欄；
     開啟寶箱（chestOpened）由 chest.js chestOpen 遞增。
   - 狀態檢查：每次讀取時依 G 現況計算（身上品質、鑲嵌數、太古數、關卡、高塔層數、
     零件等級、生命上限、遺物件數），拔下再裝不會重複計數——這正是設計文檔對鑲嵌任務
     的要求。

   任務領取存檔為 G.taskState = { idx }：idx 為下一個可領取的任務索引（0 起）；
   格式10中段舊檔另保留enhance10AlreadyClaimed，代表已領而移到後方的全身+10任務。
   格式14的reorderedClaimed保留前期任務重排後仍落在目前任務之後的已領索引。
   技能升級歷史另外存於 G.player.skills2.upgradeCount（舊存檔缺省時回推現有投資）。
   idx 之前的任務一律視為已領取；任務嚴格循序，僅 idx 那一筆可領。 */

// 格式10相容：原先已領的全身+10任務移到後方，依任務身份顯示／略過，不再發獎。
function taskClaimedEnhanceIndex(st) {
  if (st.enhance10AlreadyClaimed !== true || typeof TASKS === 'undefined') return -1;
  return TASKS.findIndex(function (def) { return def.type === 'equipSlots' && def.param === '0|0|10'; });
}
function taskState() {
  if (!G.taskState || typeof G.taskState !== 'object') G.taskState = { idx: 0 };
  var st = G.taskState;
  var max = (typeof TASKS !== 'undefined') ? TASKS.length : 0;
  st.idx = Math.max(0, Math.min(Math.floor(Number(st.idx) || 0), max));
  var claimedAhead = taskClaimedEnhanceIndex(st);
  var reordered = Array.isArray(st.reorderedClaimed) ? st.reorderedClaimed : null;
  while (st.idx < max && (st.idx === claimedAhead || (reordered && reordered.indexOf(st.idx) >= 0))) st.idx++;
  if (claimedAhead >= 0 && st.idx > claimedAhead) delete st.enhance10AlreadyClaimed;
  if (reordered) {
    var remaining = reordered.filter(function (i) { return Number.isInteger(i) && i > st.idx && i < max; });
    if (!remaining.length) delete st.reorderedClaimed;
    else if (remaining.length !== reordered.length) st.reorderedClaimed = remaining;
  } else if (st.reorderedClaimed !== undefined) {
    delete st.reorderedClaimed;
  }
  return st;
}

/* ---- 狀態檢查輔助 ---- */

// 身上滿足「品質 ≥ minR、裝備等級 ≥ minLv、強化 ≥ minUpgrade」的部位數。
// 副手欄被雙手武器連帶佔用時，以主手那把雙手武器計入（穿滿 13 部位才可能達成）。
function taskCountEquipSlots(minR, minLv, minUpgrade) {
  var eq = (typeof activeEquipment === 'function') ? activeEquipment() : G.equipment;
  if (!eq) return 0;
  var n = 0;
  for (var i = 0; i < SLOT_LIST.length; i++) {
    var key = SLOT_LIST[i];
    var it = eq[key];
    if (!it && typeof slotBlockedByTwoHand === 'function' && slotBlockedByTwoHand(eq, key)) it = eq.weapon;
    // 強化任務的單把雙手武器仍計兩部位；修羅開放雙持不應讓空副手少算一件。
    if (!it && minUpgrade > 0 && key === 'weapon2' && typeof isTwoHandItem === 'function' && isTwoHandItem(eq.weapon)) it = eq.weapon;
    if (it && (Number(it.rarity) || 0) >= minR && (Number(it.level) || 0) >= minLv &&
        (Number(it.upgrade) || 0) >= (minUpgrade || 0)) n++;
  }
  return n;
}

// 身上目前鑲嵌的寶石總數；可按種類篩選，未指定時一般與融合寶石都算。
function taskCountSocketedGems(type) {
  var eq = (typeof activeEquipment === 'function') ? activeEquipment() : G.equipment;
  if (!eq) return 0;
  var n = 0;
  for (var i = 0; i < SLOT_LIST.length; i++) {
    var it = eq[SLOT_LIST[i]];
    if (!it || !Array.isArray(it.sockets)) continue;
    for (var j = 0; j < it.sockets.length; j++) {
      var g = it.sockets[j];
      if (type && (!g || g.type !== type)) continue;
      if (g && (g.fused || (typeof GEM_TYPES !== 'undefined' && GEM_TYPES[g.type]))) n++;
    }
  }
  return n;
}

// 身上裝備的太古詞條總數
function taskCountAncientAffixes() {
  var eq = (typeof activeEquipment === 'function') ? activeEquipment() : G.equipment;
  if (!eq) return 0;
  var n = 0;
  for (var i = 0; i < SLOT_LIST.length; i++) {
    var it = eq[SLOT_LIST[i]];
    if (it && typeof getItemAncientCount === 'function') n += getItemAncientCount(it);
  }
  return n;
}

// 熔爐目前已裝配的零件總數（跨所有熔爐）
function taskCountForgeParts() {
  var nf = G.newForge;
  if (!nf || !Array.isArray(nf.furnaces)) return 0;
  var n = 0;
  for (var i = 0; i < nf.furnaces.length; i++) {
    var fu = nf.furnaces[i];
    if (fu && Array.isArray(fu.parts)) n += fu.parts.length;
  }
  return n;
}

/* 目前等級最高的零件是幾級（「升級任意零件至 N 級」）。
   零件等級是全域資料（G.factory.partLevels，見 formula.js partLevelFor），
   不隨零件有沒有裝在熔爐上而變動；未解鎖的零件視為 0 級，不佔進度。 */
function taskMaxForgePartLevel() {
  var levels = G.factory && G.factory.partLevels;
  if (!levels || typeof levels !== 'object' || typeof PART_TYPES === 'undefined') return 0;
  var best = 0;
  var keys = Object.keys(PART_TYPES);
  for (var i = 0; i < keys.length; i++) {
    var lv = Math.floor(Number(levels[keys[i]]) || 0);
    if (lv > best) best = lv;
  }
  return Math.max(0, best);
}

/* 累計獲得的遺物件數（重複件也算）：由存檔現況推回，不另存計數。
   第一件解鎖 Lv.1 固定消耗 1 件（relicGrant），之後每升一級消耗該級「升級數量」（relicUpgrade），
   所以「已解鎖＝1 件＋各級升級數量」＋手上未用掉的件數＝歷來拿到的總件數；升級不會讓進度倒退，
   遺物系統上線前的存檔也不必補資料。 */
function taskCountRelicPieces() {
  if (typeof RELICS === 'undefined' || typeof relicEntry !== 'function') return 0;
  var store = (G.player && G.player.relics) || {};
  var n = 0;
  for (var i = 0; i < RELICS.length; i++) {
    var relic = RELICS[i], e = relicEntry(relic.id, store);
    n += e.n;
    if (e.lv > 0) {
      n += 1;
      for (var lv = 1; lv < e.lv; lv++) n += Math.max(0, Math.floor(Number(relic.levels[lv].cost) || 0));
    }
  }
  return n;
}

/* ---- 任務進度 ----
   回傳該任務目前的進度值；與 def.count 比較即知是否達成。
   已領取的任務（idx 之前）由呼叫端直接以 count 顯示，不再重算。 */
function taskProgressFor(def) {
  if (!def || !G) return 0;
  var stats = (G.factory && G.factory.stats) || {};
  var parts;
  switch (def.type) {
    case 'attributePoints': {
      var allocated = attributePointState(G.player).allocated;
      return Object.keys(allocated).reduce(function (total, key) { return total + allocated[key]; }, 0);
    }
    case 'equipSlots':
      parts = String(def.param || '0|0').split('|');
      return taskCountEquipSlots(Math.floor(Number(parts[0]) || 0), Math.floor(Number(parts[1]) || 0),
        Math.floor(Number(parts[2]) || 0));
    case 'upgradeCount': return Math.floor(Number(stats.upgraded) || 0);
    case 'rerollCount': return Math.floor(Number(stats.rerolled) || 0);
    case 'enchantCount': return Math.floor(Number(stats.enchanted) || 0);   // 附魔功能已關閉（data.js ENCHANT_ENABLED），此類型不再被任何任務使用
    case 'runeSocketCount': return Math.floor(Number(stats.runeSocketed) || 0);   // 累計鑲入符文次數（socketRune 計）
    case 'composeCount': return Math.floor(Number(stats.gemComposed) || 0);
    case 'chestOpenCount': return Math.floor(Number(stats.chestOpened) || 0);   // 累計開啟寶箱個數（chestOpen 計，任何寶箱皆算）
    case 'chestLevel': {
      var chestDef = typeof CHEST_BY_ID !== 'undefined' && CHEST_BY_ID[String(def.param || '')];
      if (!chestDef || typeof chestEntry !== 'function') return 0;
      var chest = chestEntry(chestDef, (G.player.chests || {})[chestDef.id]);
      return chest.on ? chest.lv : 0;
    }
    case 'relicCount': return taskCountRelicPieces();   // 累計獲得遺物件數（重複件也算）
    case 'skillEquipCount': {
      var equipped = 0;
      if (typeof SKILLS2 !== 'undefined' && typeof skills2Equipped === 'function') {
        for (var gid in SKILLS2) if (skills2Equipped(gid)) equipped++;
      }
      return equipped;
    }
    case 'skillUpgradeCount': return (typeof skills2UpgradeCount === 'function') ? skills2UpgradeCount() : 0;
    case 'skillTier': {
      var levels = (typeof skills2Levels === 'function' && skills2Levels(String(def.param || ''))) || [];
      for (var tier = levels.length - 1; tier >= 0; tier--) if (levels[tier] > 0) return tier + 1;
      return 0;
    }
    case 'skillUlt': {
      parts = String(def.param || '').split(':');
      var evolution = (typeof skills2Ult === 'function') ? skills2Ult(parts[0]) : null;
      return evolution && evolution.id === parts[1] ? evolution.lv : 0;
    }
    case 'socketCount': return taskCountSocketedGems(String(def.param || '').trim());
    case 'forgeParts': return taskCountForgeParts();
    case 'forgeFineAuto': return stats.forgeFineClicked ? 1 : 0;   // 熔爐拆解品質列點過「精良」標籤（newforge.setQuality 記旗標）
    case 'forgePartLevel': return taskMaxForgePartLevel();
    case 'ancientCount': return taskCountAncientAffixes();
    case 'maxHp': return (typeof getStats === 'function') ? Math.floor(getStats().hp || 0) : 0;
    case 'defenseBoth': {
      var defenses = (typeof getStats === 'function') ? getStats() : null;
      return defenses ? Math.max(0, Math.floor(Math.min(Number(defenses.def) || 0, Number(defenses.mdef) || 0))) : 0;
    }
    case 'stageClear':
      /* 讀「實際已通關的最高關」（data.js zoneClearedStage）而不是 best-1：
         best 在地圖最後一關會被上限夾住，用 best-1 判定的話「打贏荒漠第 200 關」
         這種以最後一關為目標的任務永遠差 1，整條任務鏈會卡死。 */
      return (typeof zoneClearedStage === 'function') ? zoneClearedStage(def.param) : 0;
    case 'towerFloor':
      // 高塔已通關的最高層（G.tower.highest，見 tower.js endTowerFight 的 firstClear）
      return Math.max(0, Math.floor(Number(G.tower && G.tower.highest) || 0));
    default: return 0;
  }
}

function taskGemReward(def) {
  var parts = String(def.rewardParam || '').split('|');
  return { level: Math.max(1, Math.floor(Number(parts[0]) || 1)), type: String(parts[1] || '').trim() };
}

function taskGemRewardAvailable(type, playerLevel) {
  if (type) return gemDropWeight(type, playerLevel) > 0;
  return Object.keys(GEM_TYPES).some(function (key) { return gemDropWeight(key, playerLevel) > 0; });
}

function taskRewardAvailable(def) {
  if (def.rewardType !== 'gem' || !(Number(def.rewardQty) >= 1)) return true;
  var p = G.player;
  return taskGemRewardAvailable(taskGemReward(def).type, zeroRebirthLevel(p.level, p.reincarnations));
}

/* ---- tick 高頻視圖（純量）----
   idx = -1 代表全部任務已完成；此時 prog / ready 無意義。 */
function taskQuickView() {
  if (typeof TASKS === 'undefined' || !G) return { idx: -1, prog: 0, ready: false };
  var st = taskState();
  var def = TASKS[st.idx];
  if (!def) return { idx: -1, prog: 0, ready: false };
  var prog = taskProgressFor(def);
  return { idx: st.idx, prog: prog, ready: prog >= def.count && taskRewardAvailable(def) };
}

/* ---- task 面板投影（任務總覽）----
   只送動態欄位；名稱、目標數、獎勵文字由主執行緒讀共載的 TASKS（js/data.js）。 */
function taskPanelData() {
  if (typeof TASKS === 'undefined' || !G) return { idx: 0, tasks: [] };
  var st = taskState();
  var list = [];
  var claimedAhead = taskClaimedEnhanceIndex(st);
  var reordered = st.reorderedClaimed;
  for (var i = 0; i < TASKS.length; i++) {
    var def = TASKS[i];
    var claimed = i < st.idx || i === claimedAhead || !!(reordered && reordered.indexOf(i) >= 0);
    var prog = claimed ? def.count : taskProgressFor(def);
    list.push({
      idx: i,
      prog: prog,
      claimed: claimed,
      current: i === st.idx,
      ready: (i === st.idx) && prog >= def.count && taskRewardAvailable(def)
    });
  }
  return { idx: st.idx, tasks: list };
}

/* ---- 領取獎勵（指令 task.claim → 本函式）----
   領域層面的拒絕回傳 { err }（協議 §4.3：玩家提示走事件，不丟例外）。 */
function taskGrantReward(def) {
  var p = G.player;
  var qty = Math.max(0, Math.floor(Number(def.rewardQty) || 0));
  switch (def.rewardType) {
    case 'gold': p.gold += qty; if (typeof achAddGold === 'function') achAddGold(qty); break;
    case 'scrap': p.scrap += qty; break;
    case 'essence': p.essence += qty; break;
    case 'merchantInvitation': addMerchantInvitations(qty); break;
    case 'skillXp':
      if (typeof gainSkillMasteryXp === 'function') gainSkillMasteryXp(qty);
      UI.dirty.skills = true;
      break;
    case 'gem': {
      if (!qty) break;
      var gem = taskGemReward(def);
      var playerLevel = zeroRebirthLevel(p.level, p.reincarnations);
      if (!taskGemRewardAvailable(gem.type, playerLevel)) return STR(2486, STR(1915));
      for (var i = 0; i < qty; i++) addGem(gem.type || randomGemTypeForLevel(playerLevel), gem.level, 1);
      break;
    }
    case 'rune': {   // 符文（param＝符文 id，如 r02）
      var runeKey = String(def.rewardParam || '');
      if (typeof RUNE_BY_ID !== 'undefined' && RUNE_BY_ID[runeKey] && typeof addRune === 'function') addRune(runeKey, qty);
      break;
    }
    case 'book': break; // 舊配置相容：附魔書已停止產出，不更動既有庫存。
    case 'equip': {
      // param = 品質|等級|太古數（等級 0 = 依當前關卡；太古空白 = 自然擲骰）
      var parts = String(def.rewardParam || '0').split('|');
      var opts = { rarity: Math.floor(Number(parts[0]) || 0) };
      var lvl = Math.floor(Number(parts[1]) || 0);
      if (lvl > 0) opts.level = lvl;
      if (parts.length > 2 && String(parts[2]).trim() !== '') {
        opts.ancientCount = Math.max(0, Math.floor(Number(parts[2]) || 0));
      }
      var rewardStage = (G.stage && G.stage.current) || 1;
      var rewardLevel = equipmentTierLevel(opts.level || rewardStage);
      var rewardRarity = clamp(opts.rarity, 0, RARITIES.length - 1);
      var eq = (typeof activeEquipment === 'function' ? activeEquipment() : G.equipment) || {};
      var ownedItems = G.inventory.concat(SLOT_LIST.map(function (slot) { return eq[slot]; }));
      var ownedSlots = {};
      for (var k = 0; k < ownedItems.length; k++) {
        var owned = ownedItems[k];
        if (owned && Number(owned.rarity) === rewardRarity && Number(owned.level) >= rewardLevel) {
          ownedSlots[slotTypeOf(owned.slot)] = true;
        }
      }
      var eligibleSlots = ITEM_TYPES.filter(function (slot) { return !ownedSlots[slot]; });
      // 全部部位都已具備時才回完整池，仍發足表定件數。
      if (!eligibleSlots.length) eligibleSlots = ITEM_TYPES;
      // 同批在候選池內不放回抽樣；用盡才補相同池，雙武器／雙戒指不另算部位。
      var rewardSlots = [];
      for (var j = 0; j < qty; j++) {
        if (!rewardSlots.length) rewardSlots = eligibleSlots.slice();
        opts.slot = rewardSlots.splice(ri(0, rewardSlots.length - 1), 1)[0];
        var it = makeEquipment(rewardStage, opts);
        /* 直接入包，不走輸送帶：任務獎勵不可被熔爐自動拆解吃掉
           （保底發放比照 js/special_rules.js 的專屬裝備）。 */
        G.inventory.push(it);
        blog(STR(1916, rarityTag(it)), 'good');
      }
      UI.dirty.inv = true;
      break;
    }
  }
  UI.dirty.header = true;
}

function taskClaim() {
  if (typeof TASKS === 'undefined' || !G) return { err: STR(1917) };
  var st = taskState();
  var def = TASKS[st.idx];
  if (!def) return { err: STR(1918) };
  var prog = taskProgressFor(def);
  if (prog < def.count) return { err: STR(1919, prog, def.count) };
  var rewardError = taskGrantReward(def);
  if (rewardError) return { err: rewardError };
  st.idx++;
  taskState(); // 先略過遷移前已領的移動任務，ACK／下一任務提示與面板必須一致。
  UI.dirty.task = true;
  blog(STR(1920, def.name, def.rewardLabel), 'good');
  var next = TASKS[st.idx];
  if (next) blog(STR(1921, next.name), 'info');
  else blog(STR(1922), 'good');
  return { claimed: def.order, next: next ? next.order : null };
}
