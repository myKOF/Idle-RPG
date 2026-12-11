'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ 符文真言：執行層 ============
   資料表在 js/runeword_data.js（符文、符文真言、效果詞彙）。本檔負責：
     §1 符文庫存與合成／拆解     （G.player.runes = { 符文id: 數量 }，隨存檔）
     §2 符文孔、鑲嵌與符文真言判定（符文孔 it.runes = [符文id|null, …]，孔數依稀有度（RARITIES.runeSlots，雙手武器再加 twoHandBonusSlots），與寶石鑲孔 it.sockets 分開；
                                    符文真言是當場判定的衍生狀態，不存檔；資訊解鎖進度存於
                                    G.player.runewordSeen，含成形與封魔塔解鎖，圖鑑據此顯示配方與效果）
     §3 屬性聚合                 （computeStats 呼叫 rwNewAggregate／rwAddItem／rwFinishAggregate）
     §4 戰鬥掛勾                 （傷害乘區、攻速、冷卻、法力、受擊、死亡、事件觸發 rwFire）
     §5 掉落
     §6 說明文字                 （由資料自動產生，說明與實際效果同源，不會漂移）
   戰鬥期短暫狀態存在 RW_RT，不進存檔。 */

var RW_STAT_SCALE = RUNE_SETTINGS.statScale;   // 全域縮放：符文與符文真言的 stats 一律乘此值（平衡用旋鈕；配置表 Runes 的 statScale）
var RW_COMBAT = RUNE_SETTINGS.combat;   // 戰鬥機制數值（配置表 Runes 的 rw_* 設定列）
var RW_DEPTH_LIMIT = RW_COMBAT.depthLimit;   // 事件觸發的巢狀上限（擊殺 → 觸發 → 再擊殺…）

/* ---- 戰鬥期狀態（不入存檔） ---- */
var RW_RT = null;
/* 戰鬥重置（resetSkillRT 鏈結：開場、陣亡、進出高塔）清掉觸發冷卻與計數；
   復活冷卻跨戰鬥保留——否則進出高塔就能洗掉 180 秒冷卻。 */
function rwResetRT() {
  RW_RT = { procs: {}, reviveReadyAt: RW_RT ? RW_RT.reviveReadyAt : 0, depth: 0 };
}
rwResetRT();
function rwEnsureRT() {
  if (!RW_RT) rwResetRT();
  return RW_RT;
}

/* ============================================================
   §1 符文庫存
   ============================================================ */
function runeCount(id) {
  var r = (typeof G !== 'undefined' && G && G.player) ? G.player.runes : null;
  return Math.max(0, Math.floor(Number(r && r[id]) || 0));
}
function totalRunes() {
  var n = 0;
  for (var i = 0; i < RUNES.length; i++) n += runeCount(RUNES[i].id);
  return n;
}
function addRune(id, n) {
  if (!RUNE_BY_ID[id]) return 0;
  if (!G.player.runes || typeof G.player.runes !== 'object') G.player.runes = {};
  var delta = (n === undefined) ? 1 : Math.floor(Number(n) || 0);
  G.player.runes[id] = Math.max(0, runeCount(id) + delta);
  if (typeof UI !== 'undefined' && UI.dirty) { UI.dirty.gems = true; UI.dirty.header = true; }
  return delta;
}

/* 合成：同種 RUNE_COMPOSE_COUNT 顆 → 下一階 1 顆。成功回 null，失敗回錯誤字串。 */
function composeRune(id) {
  var r = RUNE_BY_ID[id];
  if (!r) return STR(1649);
  if (r.tier >= RUNE_COMPOSE_MAX_TIER) {
    return STR(1650, runeLabel(id), RUNE_COMPOSE_MAX_TIER);
  }
  if (runeCount(id) < RUNE_COMPOSE_COUNT) return STR(1651, runeLabel(id), RUNE_COMPOSE_COUNT);
  var next = RUNES[r.tier];            // tier 是 1 起算，RUNES[tier] 即下一階
  // 遺物「刻工鑿」（符文）：有機率少消耗一顆
  var saved = (typeof relicRoll === 'function' && relicRoll('runeComposeSave')) ? 1 : 0;
  addRune(id, -(RUNE_COMPOSE_COUNT - saved));
  addRune(next.id, 1);
  if (typeof achNoteRune === 'function') achNoteRune(next.id);
  return null;
}

/* 拆解：1 顆 → 低一階符文 RUNE_DISMANTLE_YIELD 顆（第 1 階不可拆）。 */
function dismantleRune(id) {
  var r = RUNE_BY_ID[id];
  if (!r) return { err: STR(1649) };
  if (r.tier <= 1) return { err: STR(1652) };
  if (runeCount(id) < 1) return { err: STR(44, runeLabel(id)) };
  var lower = RUNES[r.tier - 2];
  // 遺物「碎石錘」：有機率產量 +1
  var yieldN = RUNE_DISMANTLE_YIELD + ((typeof relicRoll === 'function' && relicRoll('runeDismantleBonus')) ? 1 : 0);
  addRune(id, -1);
  addRune(lower.id, yieldN);
  return { n: yieldN, id: lower.id };
}

/* ============================================================
   §2 符文孔、鑲嵌與符文真言判定
   ============================================================ */
/* 符文孔數：由稀有度決定（RARITIES[i].runeSlots，配置表 game_parameters「表-稀有度」的參數g），
   雙手武器在原本就有符文孔的稀有度上再加 RUNE_SETTINGS.twoHandBonusSlots（是加法，不是倍數；0 孔的稀有度仍是 0），不超過 maxSlots。 */
function rwSlotCountAt(rarityIndex, twoHand) {
  var def = RARITIES[rarityIndex];
  var base = Math.floor(Number(def && def.runeSlots) || 0);
  if (twoHand && base > 0) base += Math.floor(Number(RUNE_SETTINGS.twoHandBonusSlots) || 0);
  return clamp(base, 0, RUNE_SETTINGS.maxSlots);
}
/* 一般（非雙手武器）裝備最多有幾個符文孔＝各稀有度孔數的最大值；說明文字與配置檢查用。 */
function rwRegularMaxSlots() {
  var best = 0;
  for (var i = 0; i < RARITIES.length; i++) best = Math.max(best, rwSlotCountAt(i, false));
  return best;
}
function runeSlotCountFor(it) {
  if (!it) return 0;
  var r = clamp(Math.floor(Number(it.rarity) || 0), 0, RARITIES.length - 1);
  return rwSlotCountAt(r, typeof isTwoHandItem === 'function' && isTwoHandItem(it));
}
/* 這件裝備的符文孔內容（純讀取，不改動裝備）：[符文id|null, …]。
   長度＝孔數；但已鑲在更後面孔位的符文不會因設定調降孔數而消失（仍會列出、可取下）。 */
function rwSlots(it) {
  var stored = it && Array.isArray(it.runes) ? it.runes : [];
  var n = Math.max(runeSlotCountFor(it), Math.min(stored.length, RUNE_SETTINGS.maxSlots));
  var out = [];
  for (var i = 0; i < n; i++) out.push(stored[i] && RUNE_BY_ID[stored[i]] ? stored[i] : null);
  return out;
}
/* 補齊 it.runes 到孔數（鑲嵌時才呼叫；渲染函式不得呼叫）。 */
function ensureRuneSlots(it) {
  var n = runeSlotCountFor(it);
  if (!Array.isArray(it.runes)) it.runes = [];
  while (it.runes.length < n) it.runes.push(null);
  for (var i = 0; i < it.runes.length; i++) if (it.runes[i] === undefined) it.runes[i] = null;
  return it.runes;
}
/* 快速路徑：絕大多數裝備沒有任何符文，itemScore／排序會大量呼叫判定，先用這個擋掉。 */
function rwHasRune(it) {
  var s = it && it.runes;
  if (!s) return false;
  for (var i = 0; i < s.length; i++) if (s[i]) return true;
  return false;
}

/* 鑲入符文：index 省略＝第一個空孔。成功回 null，失敗回錯誤字串。 */
function socketRune(it, runeId, index) {
  if (!it) return STR(1653);
  if (!RUNE_BY_ID[runeId]) return STR(1654);
  if (!runeSlotCountFor(it)) return STR(1655);
  var slots = ensureRuneSlots(it);
  var idx = index == null ? slots.indexOf(null) : index;
  if (index == null && idx < 0) return STR(1656);
  if (!Number.isInteger(idx) || idx < 0 || idx >= slots.length) return STR(1657);
  if (slots[idx] !== null) return STR(1658);
  if (runeCount(runeId) < 1) return STR(1659);
  var before = rwActiveWord(it);
  addRune(runeId, -1);
  slots[idx] = runeId;
  if (typeof G !== 'undefined' && G && G.factory && G.factory.stats) G.factory.stats.runeSocketed = (G.factory.stats.runeSocketed || 0) + 1;   // 任務進度
  if (typeof markStatsDirty === 'function') markStatsDirty();
  if (typeof UI !== 'undefined' && UI.dirty) { UI.dirty.equip = true; UI.dirty.inv = true; UI.dirty.header = true; }
  var after = rwActiveWord(it);
  if (after) rwMarkSeen(after.word.id);
  if (after && (!before || before.word.id !== after.word.id) && typeof blog === 'function') {
    blog(STR(1660, after.word.name), 'good');
  }
  return null;
}

/* ---- 資訊已解鎖記錄（G.player.runewordSeen = { 真言id: 1 }）----
   成形過一次或通關表定封魔塔層數就永久記下，拆符文、換裝、調高表定門檻都不會撤銷。
   正式版與內測版共用；內測全部預覽只管顯示，不寫入解鎖記錄。 */
function rwHasSeen(id) {
  var m = (typeof G !== 'undefined' && G && G.player) ? G.player.runewordSeen : null;
  return !!(m && m[id]);
}
function rwMarkSeen(id) {
  if (!RUNEWORD_BY_ID[id] || rwHasSeen(id)) return false;
  if (!G.player.runewordSeen || typeof G.player.runewordSeen !== 'object') G.player.runewordSeen = {};
  G.player.runewordSeen[id] = 1;
  if (typeof UI !== 'undefined' && UI.dirty) { UI.dirty.gems = true; UI.dirty.equip = true; }
  return true;
}
/* 讀檔補記：這件裝備目前成形的符文真言記進 seen（純資料操作，不碰 G）。回傳新記下的數量（0 或 1）。
   記錄功能上線前就已成形的裝備，靠這個補回，玩家不用重新鑲一次。 */
function rwSeenFromItem(seen, it) {
  var act = rwActiveWord(it);
  if (!act || seen[act.word.id]) return 0;
  seen[act.word.id] = 1;
  return 1;
}

/* 依最高已通關樓層補記資訊解鎖；只改傳入的記錄，不讀寫 G，供讀檔與通關共用。
   留白／0 停用塔解鎖，仍可自行成形；允許預先配置超過目前塔上限的門檻。 */
function rwSeenFromTower(seen, highest) {
  var floor = Number(highest);
  if (!Number.isFinite(floor) || floor < 1) return 0;
  var count = 0;
  for (var i = 0; i < RUNEWORDS.length; i++) {
    var w = RUNEWORDS[i], need = w.towerUnlockFloor;
    if (Number.isInteger(need) && need > 0 && floor >= need && !seen[w.id]) {
      seen[w.id] = 1;
      count++;
    }
  }
  return count;
}
function rwUnlockTowerWords(highest) {
  if (!G.player.runewordSeen || typeof G.player.runewordSeen !== 'object' || Array.isArray(G.player.runewordSeen)) G.player.runewordSeen = {};
  var count = rwSeenFromTower(G.player.runewordSeen, highest);
  if (count && typeof UI !== 'undefined' && UI.dirty) { UI.dirty.gems = true; UI.dirty.equip = true; }
  return count;
}

/* 抹除一顆已刻印符文的費用：{ gold, scrap, essence }（配置表 Runes 設定列 erase_*，0＝不收）。純函式（UI 顯示與 Worker 扣款共用同一個算式）。
   符文階數越高、裝備稀有度越高越貴（每階單價 × 階數 × 稀有度倍率）。 */
function runeEraseCost(it, runeId) {
  var rune = RUNE_BY_ID[runeId];
  var rar = RARITIES[clamp(Math.floor(Number(it && it.rarity) || 0), 0, RARITIES.length - 1)];
  var k = (rune ? rune.tier : 0) * (rar ? rar.mult : 1);
  var E = RUNE_SETTINGS.erase;
  return { gold: Math.ceil(E.goldPerTier * k), scrap: Math.ceil(E.scrapPerTier * k), essence: Math.ceil(E.essencePerTier * k) };
}

/* 費用文字（只列要收的幣種）：「金幣 1,200、裝備碎片 360、附魔精華 24」；全免回「免費」。 */
function runeEraseCostText(cost) {
  var parts = [];
  if (cost.gold > 0) parts.push(STR(73, fmt(cost.gold)));
  if (cost.scrap > 0) parts.push(STR(1661, fmt(cost.scrap)));
  if (cost.essence > 0) parts.push(STR(1662, fmt(cost.essence)));
  return parts.length ? parts.join('、') : STR(1663);
}

/* 玩家付不付得起這筆抹除費用（player 要有 gold／scrap／essence）。 */
function runeEraseAffordable(player, cost) {
  return !!player && (player.gold || 0) >= cost.gold && (player.scrap || 0) >= cost.scrap && (player.essence || 0) >= cost.essence;
}

/* 抹除指定符文孔的符文：扣設定的幣種（預設裝備碎片與附魔精華），符文退回符文庫，孔恢復為空。成功回 null，失敗回錯誤字串。 */
function eraseRune(it, idx) {
  if (!it || !Array.isArray(it.runes) || !Number.isInteger(idx) || !it.runes[idx]) return STR(1664);
  var cost = runeEraseCost(it, it.runes[idx]);
  var P = G.player;
  if (!runeEraseAffordable(P, cost)) return STR(1665, runeEraseCostText(cost));
  P.gold -= cost.gold;
  P.scrap -= cost.scrap;
  P.essence -= cost.essence;
  addRune(it.runes[idx], 1);   // 抹除的符文一律退回符文庫
  it.runes[idx] = null;
  if (typeof markStatsDirty === 'function') markStatsDirty();
  if (typeof UI !== 'undefined' && UI.dirty) { UI.dirty.equip = true; UI.dirty.inv = true; UI.dirty.header = true; }
  return null;
}

/* 取回這件裝備上所有符文（分解、神鑄、熔爐取回素材時共用）。回傳取回的顆數。 */
function rwReclaimAllRunes(it) {
  var n = 0;
  if (!it || !Array.isArray(it.runes)) return 0;
  for (var i = 0; i < it.runes.length; i++) {
    if (it.runes[i]) { addRune(it.runes[i], 1); it.runes[i] = null; n++; }
  }
  return n;
}

/* 舊版（符文與寶石共用鑲孔）的存檔整理：把 it.sockets 裡的 { rune } 移到符文孔，放不下的退回庫存。冪等。 */
function rwMigrateSocketRunes(it) {
  if (!it || !Array.isArray(it.sockets)) return false;
  var moved = false;
  for (var i = 0; i < it.sockets.length; i++) {
    var g = it.sockets[i];
    if (!g || !g.rune) continue;
    moved = true;
    it.sockets[i] = null;
    var slots = ensureRuneSlots(it);
    var free = slots.indexOf(null);
    if (RUNE_BY_ID[g.rune] && free >= 0) slots[free] = g.rune;
    else if (RUNE_BY_ID[g.rune]) addRune(g.rune, 1);
  }
  return moved;
}

/* 裝備類型標記比對。bases 省略或含 any ＝ 不限。 */
function rwItemMatches(it, bases) {
  if (!it) return false;
  if (!bases || !bases.length) return true;
  var wd = (typeof weaponDef === 'function') ? weaponDef(it) : null;
  // 小刀原生可裝主副手：保留主手分類，同時適用副手配方；不把修羅雙持解鎖當原生資格。
  var dualSlot = !!(wd && wd.slots && wd.slots.indexOf('weapon') >= 0 && wd.slots.indexOf('weapon2') >= 0);
  var slot = it.slot;
  for (var i = 0; i < bases.length; i++) {
    var b = bases[i];
    if (b === 'any') return true;
    if (b === slot) return true;
    if (b === 'armor' && RW_ARMOR_SLOTS.indexOf(slot) >= 0) return true;
    if (b === 'jewelry' && RW_JEWELRY_SLOTS.indexOf(slot) >= 0) return true;
    if (wd) {
      if (b === 'mainHand' && (wd.cat === 'oneHand' || wd.cat === 'twoHand')) return true;
      if (b === 'oneHand' && wd.cat === 'oneHand') return true;
      if (b === 'twoHand' && wd.cat === 'twoHand') return true;
      if (b === 'offHand' && (wd.cat === 'offHand' || dualSlot)) return true;
      if (b === 'melee' && RW_MELEE_TYPES.indexOf(it.weaponType) >= 0) return true;
      if (b === 'caster' && (RW_CASTER_TYPES.indexOf(it.weaponType) >= 0 || dualSlot)) return true;
      if (b === it.weaponType) return true;
    }
  }
  return false;
}

/* 這件裝備目前成形的符文真言：{ word, start }；沒有回 null。
   規則：連續鑲孔依序放滿該組符文，且裝備類型符合；多組同時符合取符文數最多者。 */
function rwActiveWord(it) {
  if (!rwHasRune(it)) return null;
  var best = null;
  var socks = rwSlots(it);
  for (var wi = 0; wi < RUNEWORDS.length; wi++) {
    var w = RUNEWORDS[wi];
    var n = w.runes.length;
    if (n > socks.length) continue;
    if (best && n <= best.word.runes.length) continue;
    if (!rwItemMatches(it, w.bases)) continue;
    for (var s = 0; s + n <= socks.length; s++) {
      var ok = true;
      for (var k = 0; k < n; k++) {
        if (socks[s + k] !== w.runes[k]) { ok = false; break; }
      }
      if (ok) { best = { word: w, start: s }; break; }
    }
  }
  return best;
}

/* 配方提示：目前鑲孔狀態還有哪些符文真言「差幾顆就成形」。
   回傳 [{ word, start, missing: [符文id…] }]，missing 為尚缺的符文（依序、對應空孔）。
   至少要有一顆符文已放在正確位置才算候選（全空不列，不然 56 組全是候選）。 */
function rwCandidates(it) {
  var out = [];
  if (!rwHasRune(it)) return out;
  var socks = rwSlots(it);
  var active = rwActiveWord(it);
  for (var wi = 0; wi < RUNEWORDS.length; wi++) {
    var w = RUNEWORDS[wi];
    var n = w.runes.length;
    if (n > socks.length || !rwItemMatches(it, w.bases)) continue;
    if (active && active.word.id === w.id) continue;
    var pick = null;
    for (var s = 0; s + n <= socks.length && !pick; s++) {
      var hit = 0, ok = true, missing = [];
      for (var k = 0; k < n; k++) {
        var g = socks[s + k];
        if (!g) { missing.push(w.runes[k]); continue; }
        if (g === w.runes[k]) { hit++; continue; }
        ok = false; break;
      }
      if (ok && hit > 0 && missing.length) pick = { word: w, start: s, missing: missing };
    }
    if (pick) out.push(pick);
  }
  return out;
}

/* ============================================================
   §3 屬性聚合
   ============================================================ */
/* 符文真言單條 stats 的數值＝ 「基礎值」(詞條可能範圍的下限＝基準值 × 80%) × mult × 強化倍率。
   與符文同一個「基礎值」口徑（與詞條同源：affixBaseValue／affixRoundValue → js/formula.js §6），隨裝備成長。
   不吃雙手倍率（TWO_HAND_AFFIX_VALUE_MULT）：雙手武器的優勢是能有 5 孔、組 5 顆真言；
   只有「單顆符文自己的屬性」走 rwRuneStatValue（多乘雙手倍率）。 */
/* 合成屬性（RW_STAT_ALIASES，例：全屬性傷害提升）：數值照 like 那條詞條算，rwDef 取顯示用的詞條定義。 */
function rwStatBaseKey(key) { var al = RW_STAT_ALIASES[key]; return al ? al.like : key; }
function rwStatDef(key) {
  var al = RW_STAT_ALIASES[key];
  if (!al) return AFFIX_POOL[key] || null;
  var b = AFFIX_POOL[al.like];
  if (!b) return null;
  var d = {};
  for (var k in b) d[k] = b[k];
  d.name = al.name;
  return d;
}
/* 把一條屬性加進條目清單；合成屬性展開成它實際作用的每一條詞條（數值相同）。 */
function rwPushStat(out, key, val, src) {
  var al = RW_STAT_ALIASES[key];
  if (!al) { out.push({ key: key, val: val, src: src }); return; }
  for (var i = 0; i < al.keys.length; i++) out.push({ key: al.keys[i], val: val, src: src });
}

function rwStatValue(it, key, mult) {
  var bk = rwStatBaseKey(key);
  if (!AFFIX_POOL[bk] || !it) return 0;
  var um = (typeof upgradeMult === 'function') ? upgradeMult(it) : 1;
  var base = affixBaseValue(bk, it.level, it.rarity) * strengthMult(0);
  return affixRoundValue(bk, base * (Number(mult) || 0) * um * RW_STAT_SCALE);
}

/* 單顆符文的數值（符文單獨鑲著的屬性）＝ 詞條基準值 × 區間下限（80%）× mult × 雙手倍率 × 強化倍率。
   口徑對齊詞條可能範圍提示（getAffixLimits）的「下限」：裝備詳情裡「可能出現的詞條」寫 [2828 ~ 4241]，
   2828 就是 1 倍；符文表的倍率是這個下限的幾倍，不再另外乘 1.2。
   雙手武器的詞條本身 ×TWO_HAND_AFFIX_VALUE_MULT，符文跟著乘，所以雙手武器上的符文與詞條維持同一比例。
   符文真言的 stats（rwStatValue）同樣以這個下限為 1 倍，但不乘雙手倍率。 */
function rwRuneStatValue(it, key, mult) {
  var bk = rwStatBaseKey(key);
  if (!AFFIX_POOL[bk] || !it) return 0;
  var um = (typeof upgradeMult === 'function') ? upgradeMult(it) : 1;
  var two = (typeof isTwoHandItem === 'function' && isTwoHandItem(it)) ? TWO_HAND_AFFIX_VALUE_MULT : 1;
  var base = affixBaseValue(bk, it.level, it.rarity) * strengthMult(0);
  return affixRoundValue(bk, base * (Number(mult) || 0) * two * um * RW_STAT_SCALE);
}

/* 符文單獨鑲著的加成類別（符文系統 V2，三個部位）：
   w＝武器（主手、副手、雙手；裝備欄位 weapon）、j＝飾品（戒指、項鍊）、a＝防具（頭肩胸腰手腕腿靴八件）。 */
function rwRuneSide(it) {
  var slot = it && it.slot;
  if (slot === 'weapon') return 'w';
  if (RW_JEWELRY_SLOTS.indexOf(slot) >= 0) return 'j';
  return 'a';
}

/* 屬性顯示：「物理攻擊 +123」「暴擊率 +4.2%」；名稱去掉詞條名尾端的 %。 */
function rwFormatStat(key, v) {
  var def = rwStatDef(key);
  var name = def ? def.name.replace(/%$/, '') : key;
  var num = (def && def.pct) ? (Math.abs(v)) + '%' : fmt(Math.abs(v));
  return name + ' ' + (v < 0 ? '-' : '+') + num;
}
/* 符文鑲在這件裝備上實際提供的屬性文字（符文庫與鑲孔列表用）。 */
function rwRuneStatLine(it, runeId) {
  var r = RUNE_BY_ID[runeId];
  if (!r) return '';
  var spec = r[rwRuneSide(it)];
  return rwFormatStat(spec[0], rwRuneStatValue(it, spec[0], spec[1]));
}

/* 一件裝備上符文與符文真言提供的所有屬性：[{ key, val, src }]。 */
function rwItemStatEntries(it) {
  var out = [];
  if (!rwHasRune(it)) return out;
  var side = rwRuneSide(it);
  var slots = rwSlots(it);
  for (var i = 0; i < slots.length; i++) {
    if (!slots[i]) continue;
    var spec = RUNE_BY_ID[slots[i]][side];
    var v = rwRuneStatValue(it, spec[0], spec[1]);
    if (v) rwPushStat(out, spec[0], v, 'rune');
  }
  var act = rwActiveWord(it);
  if (act && act.word.stats) {
    for (var j = 0; j < act.word.stats.length; j++) {
      var sp = act.word.stats[j];
      var wv = rwStatValue(it, sp[0], sp[1]);
      if (wv) rwPushStat(out, sp[0], wv, 'word');
    }
  }
  return out;
}

function rwNewAggregate() {
  return { seen: {}, words: [], fx: {}, procs: [], legend: [], passives: {} };
}

/* 把一件裝備併入聚合；回傳該裝備的屬性條目供 computeStats 併入桶。
   同一組符文真言穿在多件裝備上時：各件的 stats 都計，機制（fx／procs／passives／legend）只算一次。 */
function rwAddItem(agg, it) {
  var entries = rwItemStatEntries(it);
  var act = rwActiveWord(it);
  if (act && !agg.seen[act.word.id]) {
    var w = act.word;
    agg.seen[w.id] = true;
    agg.words.push(w.id);
    var fx = w.fx || {};
    for (var k in fx) {
      if (k === 'maxHitPct') {
        agg.fx[k] = agg.fx[k] > 0 ? Math.min(agg.fx[k], fx[k]) : fx[k];   // 單次傷害上限取最嚴格者
      } else {
        agg.fx[k] = (agg.fx[k] || 0) + fx[k];
      }
    }
    var procs = w.procs || [];
    for (var p = 0; p < procs.length; p++) agg.procs.push({ wid: w.id, idx: p, name: w.name, proc: procs[p] });
    var lg = w.legend || [];
    for (var l = 0; l < lg.length; l++) if (agg.legend.indexOf(lg[l]) < 0) agg.legend.push(lg[l]);
    var ps = w.passives || {};
    for (var pk in ps) agg.passives[pk] = (agg.passives[pk] || 0) + ps[pk];
  }
  return entries;
}

/* 聚合收尾：被動並入 passives、借用的傳奇特效並入 legendaryEffects；回傳要掛在 st.rw 的精簡物件。 */
function rwFinishAggregate(agg, passives, legendaryEffects) {
  for (var pk in agg.passives) passives[pk] = (passives[pk] || 0) + agg.passives[pk];
  if (typeof PASSIVE_POOL !== 'undefined') {
    for (var i = 0; i < agg.legend.length; i++) {
      if (PASSIVE_POOL[agg.legend[i]]) legendaryEffects[agg.legend[i]] = true;
    }
  }
  return { words: agg.words, fx: agg.fx, procs: agg.procs };
}

/* ============================================================
   §4 戰鬥掛勾
   ============================================================ */
function rwStats() {
  var st = (typeof getStats === 'function') ? getStats() : null;
  return (st && st.rw && st.rw.words.length) ? st : null;
}
function rwFxValue(key) {
  var st = rwStats();
  return st ? (Number(st.rw.fx[key]) || 0) : 0;
}

function rwEnemyFloat() {
  return (typeof G !== 'undefined' && G && G.tower && G.tower.active) ? 'tb-float' : 'mv-float';
}
function rwPlayerFloat() {
  return (typeof G !== 'undefined' && G && G.tower && G.tower.active) ? 'tp-float' : 'pv-float';
}

/* ---- 傷害乘區（legendaryOutgoingDamageMultiplier 呼叫；僅玩家攻擊端）----
   所有條件式增傷都在這裡收斂，普攻、技能、傳奇特效傷害、持續傷害一體適用。 */
function rwOutgoingMultiplier(attacker, defender, aCfg) {
  var st = rwStats();
  if (!st) return 1;
  var fx = st.rw.fx;
  var m = 1;
  if (fx.dmgPct) m *= 1 + fx.dmgPct / 100;
  var isDot = !(aCfg && aCfg.atk !== undefined);
  if (!isDot) {
    if (aCfg.isSkill) { if (fx.skillDmgPct) m *= 1 + fx.skillDmgPct / 100; }
    else if (fx.basicDmgPct) m *= 1 + fx.basicDmgPct / 100;
  }
  if (defender && defender.maxHp > 0) {
    var hpRatio = defender.hp / defender.maxHp;
    if (fx.dmgHiHpPct && hpRatio > RW_COMBAT.hiHpPct / 100) m *= 1 + fx.dmgHiHpPct / 100;
    if (fx.dmgLoHpPct && hpRatio < RW_COMBAT.loHpPct / 100) m *= 1 + fx.dmgLoHpPct / 100;
  }
  if (fx.dmgCtrlPct && defender && typeof effectActive === 'function' &&
      (effectActive(defender, 'stun') || effectActive(defender, 'slow'))) m *= 1 + fx.dmgCtrlPct / 100;
  if ((fx.dmgSoloPct || fx.dmgPerFoePct) && typeof legendaryActiveEnemies === 'function') {
    var alive = legendaryActiveEnemies().length;
    if (fx.dmgSoloPct && alive === 1) m *= 1 + fx.dmgSoloPct / 100;
    if (fx.dmgPerFoePct && alive > 1) m *= 1 + fx.dmgPerFoePct * Math.min(RW_COMBAT.perFoeMax, alive - 1) / 100;
  }
  if ((fx.dmgSelfFullPct || fx.dmgSelfLowPct) && attacker && st.hp > 0) {
    var selfRatio = attacker.hp / st.hp;
    if (fx.dmgSelfFullPct && selfRatio >= RW_COMBAT.selfFullPct / 100) m *= 1 + fx.dmgSelfFullPct / 100;
    if (fx.dmgSelfLowPct && selfRatio <= RW_COMBAT.selfLowPct / 100) m *= 1 + fx.dmgSelfLowPct / 100;
  }
  return Math.max(RW_COMBAT.dmgMultMin, m);
}

/* 攻速（乘算、突破攻速上限）；與其他攻速倍率相乘。 */
function rwAttackSpeedMultiplier() {
  var v = rwFxValue('aspdMult');
  return v ? Math.max(RW_COMBAT.aspdMultMin, 1 + v / 100) : 1;
}
/* 技能冷卻倍率（乘算、突破冷卻縮減上限；最低 ×cdFactorMin）。 */
function rwCooldownFactor() {
  var v = rwFxValue('cdPct');
  return v ? Math.max(RW_COMBAT.cdFactorMin, 1 - v / 100) : 1;
}
/* 技能法力消耗倍率（0~1）。 */
function rwManaCostFactor() {
  var v = rwFxValue('manaCostRedPct');
  return v ? clamp(1 - v / 100, 0, 1) : 1;
}
/* 單次受傷上限（% 最大生命）；0＝沒有。 */
function rwMaxHitPct() { return rwFxValue('maxHitPct'); }

/* ---- 事件觸發引擎 ---- */
function rwEnemies() {
  return (typeof legendaryActiveEnemies === 'function') ? legendaryActiveEnemies() : [];
}
function rwAliveOnly(list) {
  var out = [];
  for (var i = 0; i < list.length; i++) if (list[i] && list[i].hp > 0) out.push(list[i]);
  return out;
}
function rwPickTargets(act, ctx) {
  var to = act.to || 'target';
  if (to === 'attacker') return (ctx.attacker && ctx.attacker.hp > 0) ? [ctx.attacker] : [];
  var enemies = rwAliveOnly(ctx.enemies || rwEnemies());
  if (to === 'all') return enemies;
  if (to === 'rand') {
    var pool = enemies.slice(), n = Math.max(1, Math.floor(act.n || 1)), res = [];
    while (res.length < n && pool.length) res.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    return res;
  }
  if (ctx.target && ctx.target.hp > 0) return [ctx.target];
  if (!enemies.length) return [];
  return [(typeof legendaryNearestEnemy === 'function')
    ? legendaryNearestEnemy(enemies, ctx.pEnt) : enemies[0]];
}

function rwDotSid(name) {
  return ({ poison: 'poison', burn: 'burn', bleed: 'bleed', corrode: 'corrode' })[name] || 'poison';
}

function rwCastableGroups(pEnt) {
  var lo = (typeof G !== 'undefined' && G && G.player && G.player.loadout) ? G.player.loadout : [];
  var out = [];
  for (var i = 0; i < lo.length; i++) {
    var id = lo[i];
    if (typeof id !== 'string' || id.indexOf('sg:') !== 0) continue;
    var gid = id.slice(3);
    if (typeof SKILLS2 === 'undefined' || !SKILLS2[gid]) continue;
    if (typeof skills2Castable === 'function' && !skills2Castable(gid)) continue;
    if (typeof skills2ActsPassive === 'function' ? skills2ActsPassive(gid)
      : (typeof skills2IsPassive === 'function' && skills2IsPassive(gid))) continue;
    out.push(gid);
  }
  return out;
}

function rwFreeCast(pEnt, gid, ctx, out) {
  if (typeof castSkill2 !== 'function') return;
  var enemies = rwAliveOnly(ctx.enemies || rwEnemies());
  if (!enemies.length) return;
  var r = castSkill2(pEnt, enemies, gid, ctx.floatSel || rwEnemyFloat(), { repeat: true });
  if (r) {
    out.dmg += r.dmg || 0;
    if (r.killed) out.killed = true;
  }
}

/* 顯式指定疊層的真言增益依來源分開存放。狀態名稱／圖示沿用 STATUS，
   單層值、層數上限與持續時間只讀真言配置，不改一般同名增益的刷新規則。 */
function rwStackedStatusDef(sid) {
  if (typeof sid !== 'string' || sid.indexOf('rw:') !== 0) return null;
  var parts = sid.split(':');
  if (parts.length !== 3) return null;
  var word = RUNEWORD_BY_ID[parts[1]], base = STATUS[parts[2]];
  if (!word || !base || base.effect !== 'stat' || base.kind !== 'buff') return null;
  var procs = word.procs || [];
  for (var p = 0; p < procs.length; p++) {
    var acts = procs[p].acts || [];
    for (var i = 0; i < acts.length; i++) {
      var a = acts[i];
      if (a.act !== 'buff' || a.sid !== parts[2] || !(a.max > 1)) continue;
      var def = {};
      for (var k in base) def[k] = base[k];
      def.key = sid;
      def.name = word.name + '·' + base.name;
      def.stack = 'stack';
      def.maxStacks = a.max;
      def.val = a.val;
      def.dur = a.sec;
      def.rwBaseKey = base.key;
      return def;
    }
  }
  return null;
}
// 只索引靜態配置。數值、層數和到期時間仍直接讀取當下實體，普攻和技能共用。
var RW_STACKED_INDEX;
function rwBuildStackedIndex(words, statuses) {
  var keys = Object.create(null);
  for (var id in words) {
    var procs = words[id].procs || [];
    for (var p = 0; p < procs.length; p++) {
      var acts = procs[p].acts || [];
      for (var i = 0; i < acts.length; i++) {
        var a = acts[i];
        if (a.act !== 'buff' || !(a.max > 1)) continue;
        var sid = 'rw:' + id + ':' + a.sid;
        var def = rwStackedStatusDef(sid);
        if (!def) continue;
        var list = keys[def.rwBaseKey] || (keys[def.rwBaseKey] = []);
        if (list.indexOf(sid) < 0) list.push(sid);
      }
    }
  }
  return { words: words, statuses: statuses, keys: keys };
}
function rwStackedBuffValue(ent, key) {
  if (!ent || !ent.buffs || typeof RUNEWORD_BY_ID === 'undefined' || typeof STATUS === 'undefined') return 0;
  if (!RW_STACKED_INDEX || RW_STACKED_INDEX.words !== RUNEWORD_BY_ID || RW_STACKED_INDEX.statuses !== STATUS) {
    RW_STACKED_INDEX = rwBuildStackedIndex(RUNEWORD_BY_ID, STATUS);
  }
  var list = RW_STACKED_INDEX.keys[key];
  if (!list) return 0;
  var value = 0;
  for (var i = 0; i < list.length; i++) {
    var b = ent.buffs[list[i]];
    if (b && b.until > GT) value += b.val || 0;
  }
  return value;
}

/* 執行一串動作；結果累計到 out（{ dmg, killed }）。 */
function rwRunActs(proc, ctx, out) {
  var pEnt = ctx.pEnt;
  var st = getStats();
  var label = STR(1666, (ctx.wordName || ''));
  var acts = proc.acts || [];
  for (var i = 0; i < acts.length; i++) {
    var a = acts[i], t, k, targets, res, amt;
    switch (a.act) {
      case 'dmg':
        targets = rwPickTargets(a, ctx);
        for (t = 0; t < targets.length; t++) {
          var elem = a.elem === 'random' ? pick(ELEMENTS) : (a.elem || null);
          var dtype = a.type || (elem ? 'magic' : 'phys');
          res = legendaryDealDamage(pEnt, targets[t], a.pct, dtype, elem, ctx.floatSel || rwEnemyFloat(), label,
            ctx.cb);
          if (res) {
            out.dmg += res.dmg || 0;
            if (res.killed) out.killed = true;
          }
        }
        break;
      case 'execute':
        targets = rwPickTargets({ to: 'all' }, ctx);
        for (t = 0; t < targets.length; t++) {
          var e = targets[t];
          if (e.isBoss || e.towerBoss || !(e.maxHp > 0)) continue;
          if (e.hp / e.maxHp * 100 >= a.hpBelow) continue;
          var before = e.hp;
          applyEnemyHpDamage(e, e.hp);
          out.dmg += before - Math.max(0, e.hp);
          if (typeof floatEnemyEvent === 'function') floatEnemyEvent(e, ctx.floatSel || rwEnemyFloat(), STR(1667), 'crit enemy-skill', before);
          if (e.hp <= 0) out.killed = true;
        }
        break;
      case 'heal':
        amt = st.hp * a.pctMax / 100;
        healPlayer(pEnt, amt, st, { noShield: true });
        if (typeof floatPlayerEvent === 'function') floatPlayerEvent(rwPlayerFloat(), '+' + fmt(Math.round(amt)), 'heal');
        break;
      case 'shield':
        applyStatus(pEnt, 'shield', { val: a.pctMax, dur: a.sec, stats: st });
        break;
      case 'mana':
        gainPlayerMana(pEnt, st.mp * a.pctMax / 100, st);
        break;
      case 'buff':
        var buffSid = a.max > 1 && ctx.wordId ? 'rw:' + ctx.wordId + ':' + a.sid : a.sid;
        applyStatus(pEnt, buffSid, { val: a.val, dur: a.sec, maxStacks: a.max });
        break;
      case 'buffRandom':
        var opt = pick(a.from);
        applyStatus(pEnt, opt.sid, { val: opt.val, dur: a.sec });
        break;
      case 'stun':
      case 'slow':
        targets = rwPickTargets(a, ctx);
        for (t = 0; t < targets.length; t++) applyStatus(targets[t], a.act, { dur: a.sec });
        break;
      case 'dot':
        targets = rwPickTargets(a, ctx);
        var base = (a.type === 'phys') ? st.atk : (st.matk || st.atk);
        for (t = 0; t < targets.length; t++) {
          applyStatus(targets[t], rwDotSid(a.name), { dps: base * a.pct / 100, dur: a.sec });
        }
        break;
      case 'cdr':
        if (pEnt.skillCds) {
          for (k in pEnt.skillCds) {
            if (pEnt.skillCds[k] > 0) {
              pEnt.skillCds[k] = Math.max(0, pEnt.skillCds[k] - a.sec);
              if (pEnt.skillCds[k] === 0 && typeof markSkillReady === 'function') markSkillReady(pEnt, k);
            }
          }
        }
        break;
      case 'refresh':
        if (pEnt.skillCds) {
          var cooling = [];
          for (k in pEnt.skillCds) if (pEnt.skillCds[k] > 0) cooling.push(k);
          var cnt = Math.max(1, Math.floor(a.n || 1));
          while (cnt-- > 0 && cooling.length) {
            var rk = cooling.splice(Math.floor(Math.random() * cooling.length), 1)[0];
            pEnt.skillCds[rk] = 0;
            if (typeof markSkillReady === 'function') markSkillReady(pEnt, rk);
          }
        }
        break;
      case 'recast':
        if (ctx.gid) rwFreeCast(pEnt, ctx.gid, ctx, out);
        break;
      case 'castRandom':
        var groups = rwCastableGroups(pEnt);
        if (groups.length) rwFreeCast(pEnt, pick(groups), ctx, out);
        break;
      case 'invuln':
        applyStatus(pEnt, 'invuln', { dur: a.sec });
        break;
      case 'cleanse':
        if (typeof cleanse === 'function') cleanse(pEnt);
        break;
    }
  }
}

/* 觸發某類事件：回傳 { dmg, killed }（沒有任何效果觸發回 null）。
   ctx：{ pEnt, target?, attacker?, enemies?, floatSel?, gid?, cb?（tick 的 onDamage／onDeaths） } */
function rwFire(on, ctx) {
  var st = rwStats();
  if (!st) return null;
  var procs = st.rw.procs;
  var rt = rwEnsureRT();
  if (rt.depth >= RW_DEPTH_LIMIT) return null;
  var out = null;
  for (var i = 0; i < procs.length; i++) {
    var p = procs[i], pr = p.proc;
    if (pr.on !== on) continue;
    var key = p.wid + '#' + p.idx;
    var s = rt.procs[key] || (rt.procs[key] = { next: 0, n: 0 });
    if (pr.every) { s.n++; if (s.n % pr.every !== 0) continue; }
    if (pr.cd && GT < s.next) continue;
    if (pr.chance && !chance(pr.chance)) continue;
    if (pr.cd) s.next = GT + pr.cd;
    if (!out) out = { dmg: 0, killed: false };
    var local = { pEnt: ctx.pEnt, target: ctx.target, attacker: ctx.attacker, enemies: ctx.enemies,
      floatSel: ctx.floatSel, gid: ctx.gid, cb: ctx.cb, wordName: p.name, wordId: p.wid };
    rt.depth++;
    try { rwRunActs(pr, local, out); } finally { rt.depth--; }
  }
  return out;
}

function rwSettle(out) {
  if (out && out.killed && typeof legendarySettleTriggeredDeaths === 'function') {
    legendarySettleTriggeredDeaths({ killed: true });
  }
}

/* 直接傷害（不再走防禦）：擴散傷害用。比照 legendaryDealReflectedBasicAttack 的結算順序。 */
function rwDirectDamage(target, damage, label, floatSel) {
  if (!target || target.hp <= 0 || !(damage > 0)) return null;
  var dmg = Math.max(1, Math.round(damage));
  var absorbed = 0;
  if (target.shield && target.shield > 0) {
    absorbed = Math.min(target.shield, dmg);
    target.shield = Math.max(0, target.shield - absorbed);
    dmg -= absorbed;
  }
  dmg = applyEnemyHpDamage(target, dmg);
  var total = dmg + absorbed;
  if (typeof floatEnemyEvent === 'function') floatEnemyEvent(target, floatSel, fmt(total), 'enemy-skill', total);
  if (typeof trackDps === 'function') trackDps(total);
  if (typeof recordRunDamage === 'function') recordRunDamage(label, total);
  return { dmg: total, killed: target.hp <= 0 };
}

/* 普攻掛勾（doPlayerAttack 於 depth 0 呼叫）：擴散、hit／crit 觸發。 */
function rwOnBasicAttack(pEnt, target, res, floatSel, st) {
  var rs = rwStats();
  if (!rs || !res || res.miss) return null;
  var fx = rs.rw.fx;
  var out = { dmg: 0, killed: false };
  var ctx = { pEnt: pEnt, target: target, floatSel: floatSel };
  if (fx.splashPct > 0 && res.dmg > 0) {
    var others = rwAliveOnly(rwEnemies());
    for (var i = 0; i < others.length; i++) {
      if (others[i] === target) continue;
      var sp = rwDirectDamage(others[i], res.dmg * fx.splashPct / 100, STR(1668), floatSel);
      if (sp) { out.dmg += sp.dmg; if (sp.killed) out.killed = true; }
    }
  }
  var h = rwFire('hit', ctx);
  if (h) { out.dmg += h.dmg; if (h.killed) out.killed = true; }
  if (res.crit) {
    var c = rwFire('crit', ctx);
    if (c) { out.dmg += c.dmg; if (c.killed) out.killed = true; }
  }
  if (out.killed) rwSettle(out);
  return (out.dmg > 0 || out.killed) ? out : null;
}

/* 技能施放掛勾（castSkill2 於非免費施放後呼叫）：cast 觸發；重施放的結果併入 out。 */
function rwOnSkillCast(pEnt, gid, out, floatSel, enemies) {
  if (!rwStats()) return;
  var r = rwFire('cast', { pEnt: pEnt, gid: gid, floatSel: floatSel, enemies: enemies });
  if (r) {
    out.dmg = (out.dmg || 0) + r.dmg;
    if (r.killed) out.killed = true;
  }
}

/* 擊殺掛勾（野外 onFieldKill 呼叫）。 */
function rwOnKill(pEnt, monster) {
  var st = rwStats();
  if (!st || !pEnt) return;
  var fx = st.rw.fx;
  if (fx.killHealPct > 0) healPlayer(pEnt, st.hp * fx.killHealPct / 100, st, { noShield: true });
  if (fx.killManaPct > 0) gainPlayerMana(pEnt, st.mp * fx.killManaPct / 100, st);
  var r = rwFire('kill', { pEnt: pEnt, target: monster });
  if (r && r.killed) rwSettle(r);
}

/* 受擊掛勾（legendaryOnPlayerDamaged 呼叫）。floatSel 是我方側的選擇器。 */
function rwOnPlayerDamaged(attacker, pEnt, hpDamage, blocked, hitResult, floatSel) {
  var st = rwStats();
  if (!st || !pEnt) return;
  var enemyFloat = (typeof legendaryEnemyFloatSel === 'function') ? legendaryEnemyFloatSel(floatSel) : rwEnemyFloat();
  var ctx = { pEnt: pEnt, attacker: attacker, floatSel: enemyFloat };
  var acc = { dmg: 0, killed: false };
  if (blocked) { var b = rwFire('block', ctx); if (b && b.killed) acc.killed = true; }
  if (hpDamage > 0) { var h = rwFire('hurt', ctx); if (h && h.killed) acc.killed = true; }
  rwCheckLowHp(pEnt, st, enemyFloat);
  if (acc.killed) rwSettle(acc);
}

/* 低血量觸發（受擊後與每 tick 檢查）。 */
function rwCheckLowHp(pEnt, st, floatSel) {
  var procs = st.rw.procs;
  if (!procs.length || !(st.hp > 0) || !(pEnt.hp > 0)) return;
  var pct = pEnt.hp / st.hp * 100;
  var rt = rwEnsureRT();
  for (var i = 0; i < procs.length; i++) {
    var pr = procs[i].proc;
    if (pr.on !== 'lowhp' || pct >= pr.below) continue;
    var key = procs[i].wid + '#' + procs[i].idx;
    var s = rt.procs[key] || (rt.procs[key] = { next: 0, n: 0 });
    if (pr.cd && GT < s.next) continue;
    s.next = GT + (pr.cd || 0);
    var out = { dmg: 0, killed: false };
    rt.depth++;
    try {
      rwRunActs(pr, { pEnt: pEnt, floatSel: floatSel || rwEnemyFloat(), wordName: procs[i].name, wordId: procs[i].wid }, out);
    } finally { rt.depth--; }
  }
}

/* 每 tick（tickLegendaryEffects 呼叫；野外與高塔共用）。 */
function rwTick(dt, ctx) {
  var st = rwStats();
  if (!st || !ctx || !ctx.pEnt) return;
  var pEnt = ctx.pEnt;
  var fx = st.rw.fx;
  var blocked = (typeof skills2AutoCastBlocked === 'function') && skills2AutoCastBlocked(pEnt);
  var rt = rwEnsureRT();
  /* 生命祭獻：每秒損失最大生命的 N%（不致死、至少留 1）。倒地／復甦演出期間暫停。 */
  if (fx.selfDrainPct > 0 && !blocked && pEnt.hp > 1) {
    var loss = st.hp * fx.selfDrainPct / 100 * dt;
    if (!(typeof gmHpLockActive === 'function' && gmHpLockActive(pEnt))) {
      pEnt.hp = Math.max(1, pEnt.hp - loss);
    }
  }
  var procs = st.rw.procs;
  for (var i = 0; i < procs.length; i++) {
    var pr = procs[i].proc;
    if (pr.on !== 'tick') continue;
    var key = procs[i].wid + '#' + procs[i].idx;
    var s = rt.procs[key] || (rt.procs[key] = { next: 0, n: 0 });
    if (!s.next) s.next = GT + pr.every;
    if (blocked) { s.next += dt; continue; }
    var guard = 0;
    while (s.next <= GT && guard++ < RW_COMBAT.tickCatchUp) {
      s.next += pr.every;
      var enemies = ctx.getEnemies ? ctx.getEnemies() : rwEnemies();
      if (!rwAliveOnly(enemies).length && rwProcNeedsEnemies(pr)) continue;
      var out = { dmg: 0, killed: false };
      var local = { pEnt: pEnt, enemies: enemies, floatSel: ctx.floatSel, cb: ctx, wordName: procs[i].name, wordId: procs[i].wid };
      rt.depth++;
      try { rwRunActs(pr, local, out); } finally { rt.depth--; }
      if (out.killed && ctx.onDeaths) ctx.onDeaths();
    }
  }
  rwCheckLowHp(pEnt, st, ctx.floatSel);
}
function rwProcNeedsEnemies(pr) {
  var acts = pr.acts || [];
  for (var i = 0; i < acts.length; i++) {
    if (acts[i].act === 'dmg' || acts[i].act === 'execute' || acts[i].act === 'stun' ||
        acts[i].act === 'slow' || acts[i].act === 'dot') return true;
  }
  return false;
}

/* 死亡攔截：回傳 true＝已復活（呼叫端中止死亡流程）。 */
function rwTryRevive(pEnt) {
  var st = rwStats();
  if (!st || !pEnt) return false;
  var fx = st.rw.fx;
  if (!(fx.reviveHpPct > 0)) return false;
  var rt = rwEnsureRT();
  if (GT < rt.reviveReadyAt) return false;
  rt.reviveReadyAt = GT + (fx.reviveCdSec || 0);
  pEnt.hp = Math.max(1, st.hp * Math.min(100, fx.reviveHpPct) / 100);
  pEnt.mp = st.mp;
  if (typeof cleanse === 'function') cleanse(pEnt);
  if (fx.reviveInvulnSec > 0) applyStatus(pEnt, 'invuln', { dur: fx.reviveInvulnSec });
  grantPlayerReviveProtection(pEnt);
  if (fx.reviveDmgPct > 0 && fx.reviveDmgSec > 0) {
    applyStatus(pEnt, 'allDmgUp', { val: fx.reviveDmgPct, dur: fx.reviveDmgSec });
  }
  if (fx.reviveRefresh > 0 && pEnt.skillCds) {
    for (var k in pEnt.skillCds) {
      if (pEnt.skillCds[k] > 0) {
        pEnt.skillCds[k] = 0;
        if (typeof markSkillReady === 'function') markSkillReady(pEnt, k);
      }
    }
  }
  if (typeof blog === 'function') blog(STR(1669), 'good');
  if (typeof floatPlayerEvent === 'function') floatPlayerEvent(rwPlayerFloat(), STR(1670), 'buff');
  return true;
}

/* ============================================================
   §5 掉落
   ============================================================ */
/* 野外掉落：由 rollFieldDrops 呼叫，掉到的符文描述字串推進 drops。
   該地圖／關卡區間每個階數的掉落率直接讀 Zone_Stage_Drops 的「符文掉落率（階R1至R33）」，各階獨立擲骰（>100% 必掉＋餘數機率），
   再乘掉寶加成、地圖獎勵倍率、敵種倍率與符文尋寶加成。回傳掉了幾顆。 */
function rwRollFieldRuneDrops(zone, stage, lootBonus, rewardMult, eliteMult, drops) {
  var rates = (fieldMaterialConfigFor(zone, stage).runeRates) || [];
  var mult = (1 + (lootBonus || 0) / 100) * (rewardMult || 1) * (eliteMult || 1) * (1 + rwRuneFindPct() / 100);
  var total = 0;
  for (var t = 0; t < rates.length && t < RUNES.length; t++) {
    if (!rates[t]) continue;
    for (var n = rollDropCount(rates[t] * mult); n > 0; n--) {
      addRune(RUNES[t].id, 1);
      if (drops) drops.push('🔷' + runeLabel(RUNES[t].id));
      total++;
    }
  }
  return total;
}
function rwRuneFindPct() {
  var st = (typeof getStats === 'function') ? getStats() : null;
  return (st && st.rw && st.rw.fx.runeFindPct) || 0;
}
/* 封魔塔通關掉落：該層每個階數的掉落率直接讀 Zone_Stage_Drops（地圖識別碼 tower）的「符文掉落率」，各階獨立擲骰
   （>100% 必掉＋餘數機率）；再乘掉寶加成與符文尋寶加成。scale＝獎勵比例（離線零頭用，省略＝1）。 */
function rwRollTowerRuneDrop(floor, lootBonus, scale) {
  var rates = towerBossDropFor(floor).runeRates;
  var mult = (1 + (lootBonus || 0) / 100) * (1 + rwRuneFindPct() / 100) * (scale === undefined || scale === null ? 1 : scale);
  var got = [];
  for (var t = 0; t < rates.length && t < RUNES.length; t++) {
    if (!rates[t]) continue;
    for (var n = rollDropCount(rates[t] * mult); n > 0; n--) {
      addRune(RUNES[t].id, 1);
      got.push(RUNES[t].id);
    }
  }
  return got;
}

/* ============================================================
   §6 說明文字（由資料產生；主執行緒與 Worker 共用）
   ============================================================ */
var RW_FX_TEXT = {
  dmgPct: function (v) { return STR(1671, rwSigned(v)); },
  skillDmgPct: function (v) { return STR(1672, rwSigned(v)); },
  basicDmgPct: function (v) { return STR(1673, rwSigned(v)); },
  aspdMult: function (v) { return STR(1674, rwSigned(v)); },
  cdPct: function (v) { return STR(1675, v); },
  manaCostRedPct: function (v) { return STR(1676, v); },
  maxHitPct: function (v) { return STR(1677, v); },
  maxHpPct: function (v) { return STR(1679, rwSigned(v), (v < 0 ? STR(1678) : '')); },
  dmgHiHpPct: function (v) { return STR(1680, v, RW_COMBAT.hiHpPct); },
  dmgLoHpPct: function (v) { return STR(1681, v, RW_COMBAT.loHpPct); },
  dmgSoloPct: function (v) { return STR(1682, v); },
  dmgPerFoePct: function (v) { return STR(1683, v, RW_COMBAT.perFoeMax); },
  dmgSelfFullPct: function (v) { return STR(1684, v, RW_COMBAT.selfFullPct); },
  dmgSelfLowPct: function (v) { return STR(1685, v, RW_COMBAT.selfLowPct); },
  dmgCtrlPct: function (v) { return STR(1686, v); },
  killHealPct: function (v) { return STR(1687, v); },
  killManaPct: function (v) { return STR(1688, v); },
  runeFindPct: function (v) { return STR(1689, v); },
  selfDrainPct: function (v) { return STR(1690, v); },
  splashPct: function (v) { return STR(1691, v); }
};
function rwSigned(v) { return (v >= 0 ? '+' : '') + v; }

var RW_TRIGGER_TEXT = {
  hit: STR(1692), crit: STR(1693), kill: STR(1694), hurt: STR(1695),
  block: STR(1696), cast: STR(1697), tick: '', lowhp: ''
};
var RW_TARGET_TEXT = { target: STR(1698), all: STR(1699), rand: STR(1700), attacker: STR(1701) };
var RW_ELEM_TEXT = { fire: STR(24), ice: STR(1), lightning: STR(27), poison: STR(30), light: STR(3), dark: STR(4), earth: STR(5), wind: STR(6), random: STR(1702) };
var RW_BUFF_TEXT = { atkUp: STR(71), aspdUp: STR(1703), defUp: STR(72), evasionUp: STR(1704), critDmgUp: STR(1705), allDmgUp: STR(1706), regen: STR(1707) };
var RW_DOT_TEXT = { poison: STR(7), burn: STR(1708), bleed: STR(1709), corrode: STR(1710) };

function rwActText(a) {
  switch (a.act) {
    case 'dmg': {
      var tgt = a.to === 'rand' && a.n > 1 ? STR(1711, a.n) : (RW_TARGET_TEXT[a.to || 'target']);
      var kind = a.elem ? STR(1712, (RW_ELEM_TEXT[a.elem] || a.elem)) : (a.type === 'magic' ? STR(1713) : STR(1714));
      return STR(1715, tgt, a.pct, kind);
    }
    case 'execute': return STR(1716, a.hpBelow);
    case 'heal': return STR(1717, a.pctMax);
    case 'shield': return STR(1718, a.pctMax, a.sec);
    case 'mana': return STR(1719, a.pctMax);
    case 'buff': return STR(1721, (RW_BUFF_TEXT[a.sid] || a.sid), a.val, a.sec, (a.max > 1 ? STR(1720, a.max) : ''));
    case 'buffRandom': return STR(1722, a.sec);
    case 'stun': return STR(1723, (a.to === 'all' ? STR(1699) : STR(1698)), a.sec);
    case 'slow': return STR(1724, (a.to === 'all' ? STR(1699) : STR(1698)), a.sec);
    case 'dot': return STR(1725, (RW_TARGET_TEXT[a.to || 'target']), (RW_DOT_TEXT[a.name] || a.name), a.pct, a.sec);
    case 'cdr': return STR(1726, a.sec);
    case 'refresh': return STR(1727, (a.n || 1));
    case 'recast': return STR(1728);
    case 'castRandom': return STR(1729);
    case 'invuln': return STR(1730, a.sec);
    case 'cleanse': return STR(1731);
  }
  return a.act;
}
function rwProcText(p) {
  var head;
  if (p.on === 'tick') head = STR(1732, p.every);
  else if (p.on === 'lowhp') head = STR(1733, p.below);
  else head = RW_TRIGGER_TEXT[p.on] || '';
  if (p.every && p.on !== 'tick') head = STR(1734, p.every, head.replace('時', ''));
  var cond = '';
  if (p.chance) cond += STR(1735, p.chance);
  var body = [];
  for (var i = 0; i < p.acts.length; i++) body.push(rwActText(p.acts[i]));
  var text = head + (cond ? STR(1736, cond) : '') + '：' + body.join('，');
  if (p.cd) text += STR(1737, p.cd);
  return text;
}

/* 符文真言的效果（陣列，一行一條）：[{ text, color, kind }]。it 有給時，屬性行會帶該裝備上實際算出的數值。
   顏色規則（與裝備詞條提示的品質色一致）：
     屬性行 kind='stat'    ＝該詞條要求的最低稀有度的顏色（詞條提示裡「(史詩+)」那種；沒有限制的詞條回 ''，用預設文字色）
     傳奇特效 kind='legend' ＝傳說品質色（橘色，PASSIVE_MIN_RARITY 那一階）
     被動／靜態效果／事件觸發 kind='mech' ＝這組真言自己的品質色（RUNEWORD_TIER_COLORS） */
function rwStatColor(key) {
  var d = rwStatDef(key);
  return (d && d.minR !== undefined && RARITIES[d.minR]) ? RARITIES[d.minR].color : '';
}
function rwDescribeEntries(word, it) {
  var out = [];
  var mechColor = RUNEWORD_TIER_COLORS[word.tier] || '';
  var st = word.stats || [];
  for (var i = 0; i < st.length; i++) {
    var def = rwStatDef(st[i][0]);
    var name = def ? def.name.replace(/%$/, '') : st[i][0];
    var text = it ? rwFormatStat(st[i][0], rwStatValue(it, st[i][0], st[i][1]))
      : name + (st[i][1] < 0 ? STR(1738) : STR(1739)) + Math.abs(st[i][1]) + '）';
    out.push({ text: text, color: rwStatColor(st[i][0]), kind: 'stat' });
  }
  var mech = function (t) { out.push({ text: t, color: mechColor, kind: 'mech' }); };
  var ps = word.passives || {};
  var psNames = { thorns: STR(1740), smite: STR(11), undying: STR(47), sunder: STR(1741), trueDmg: STR(1742), omniDrain: STR(1743) };
  for (var pk in ps) mech((psNames[pk] || pk) + ' ' + ps[pk] + '%');
  var fx = word.fx || {};
  if (fx.reviveHpPct > 0) {
    mech(STR(1744, fx.reviveHpPct, (fx.reviveInvulnSec || 0), (fx.reviveRefresh ? STR(1745) : ''), (fx.reviveDmgPct ? STR(1746, fx.reviveDmgSec, fx.reviveDmgPct) : ''), (fx.reviveCdSec || 0)));
  }
  for (var fk in fx) if (RW_FX_TEXT[fk]) mech(RW_FX_TEXT[fk](fx[fk]));
  var pr = word.procs || [];
  for (var j = 0; j < pr.length; j++) mech(rwProcText(pr[j]));
  var lg = word.legend || [];
  var legendColor = (typeof PASSIVE_MIN_RARITY !== 'undefined' && RARITIES[PASSIVE_MIN_RARITY]) ? RARITIES[PASSIVE_MIN_RARITY].color : '';
  for (var l = 0; l < lg.length; l++) {
    var pd = (typeof PASSIVE_POOL !== 'undefined') ? PASSIVE_POOL[lg[l]] : null;
    if (pd) out.push({ text: STR(1747, pd.name, pd.desc), color: legendColor, kind: 'legend' });
  }
  return out;
}
/* 純文字版（測試、配置表備註、文件用）：同一份內容，只取文字。 */
function rwDescribeLines(word, it) {
  return rwDescribeEntries(word, it).map(function (e) { return e.text; });
}
/* 這組真言的適用裝備是否「只有雙手武器」（雙手武器的符文孔數可以比一般裝備多）。 */
function rwWordTwoHandOnly(word) {
  if (!word.bases || !word.bases.length) return false;
  for (var i = 0; i < word.bases.length; i++) {
    var b = word.bases[i];
    var wt = (typeof WEAPON_TYPES !== 'undefined') ? WEAPON_TYPES[b] : null;
    if (!(b === 'twoHand' || (wt && wt.cat === 'twoHand'))) return false;
  }
  return true;
}
/* 這組符文真言最少要什麼稀有度才有足夠的符文孔（rwSlotCountAt，只限雙手武器的真言另計 twoHandBonusSlots）。
   -1＝目前沒有任何裝備有這麼多孔（例如孔數設定調低後，配方比最多孔的裝備還長）。 */
function rwMinRarity(word) {
  var twoHand = rwWordTwoHandOnly(word);
  for (var i = 0; i < RARITIES.length; i++) {
    if (rwSlotCountAt(i, twoHand) >= word.runes.length) return i;
  }
  return -1;
}
function rwSocketNeedText(word) {
  var i = rwMinRarity(word);
  var tail = i >= 0 ? STR(1748, RARITIES[i].name) : STR(1749);
  return STR(1751, word.runes.length, (rwWordTwoHandOnly(word) ? STR(1750) : ''), tail);
}
/* 配方文字：「微光 → 餘燼」。 */
function rwRecipeText(word) {
  var names = [];
  for (var i = 0; i < word.runes.length; i++) names.push(runeName(word.runes[i]));
  return names.join(' → ');
}
/* 適用裝備文字。 */
var RW_BASE_TEXT = {
  any: STR(1752), armor: STR(1753), jewelry: STR(1754), mainHand: STR(1755), twoHand: STR(15),
  oneHand: STR(14), offHand: STR(16), melee: STR(1756), caster: STR(1757),
  weapon: STR(1758), helmet: STR(17), shoulder: STR(1759), chest: STR(18), belt: STR(19), gloves: STR(1760),
  wrist: STR(1761), legs: STR(20), boots: STR(21), ring: STR(22), amulet: STR(23)
};
function rwBasesText(word) {
  var out = [];
  for (var i = 0; i < word.bases.length; i++) {
    var b = word.bases[i];
    if (RW_BASE_TEXT[b]) out.push(RW_BASE_TEXT[b]);
    else if (typeof WEAPON_TYPES !== 'undefined' && WEAPON_TYPES[b]) out.push(WEAPON_TYPES[b].name);
    else out.push(b);
  }
  return out.join('、');
}
