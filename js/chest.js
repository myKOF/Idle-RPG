'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ 熔爐寶箱（兩端共載） ============
   資料：config/Excel/Chest.xlsx → js/chest_data.js 的 CHESTS（欄位說明見該檔檔頭與 docs/CHEST_SYSTEM.md）。
   存檔：G.player.chests = { 編號: { lv, xp, n, on } }
     lv 寶箱等級、xp 目前累積的鍛造經驗（未滿一箱的零頭）、n 持有數量（上限 CHEST_MAX_COUNT）、on 是否已解鎖。
   流程：
     拆解任何裝備（factory.js doSalvage：熔爐、背包手動拆解、滿載自動拆解、離線熔爐補算）→ chestGainSalvageXp(品質)
       → 各寶箱依「目前等級列」的 R0～R11 拆解經驗累加；第一次拿到經驗即解鎖；每滿所需經驗得 1 個。
     離線期間熔爐佇列已滿而折算碎片的裝備，在 save.js 同樣呼叫 chestGainSalvageXp（視同已拆解）。
     開啟（chest.open）：每個寶箱擲「開啟掉落數」輪（可寫 a~b 隨機輪數）；每一輪裡每個掉落格各自獨立擲骰，
       格上的數字＝該格這一輪的掉落機率（%，可累積保底次數及餘數機率），沒有互相排擠；遺物三件寶箱效果在此套用：
       五把鑰匙 relicChestXpMult(品質)（該品質寶箱的鍛造經驗倍率）、幸運符 relicChestRelicChanceMult（遺物格機率倍率）、
       雙開戒 relicChestDoubleChance（每開一個寶箱有機率獎勵加倍）。
     升級（chest.upgrade）：金幣 chestUpgradeCost ＝ a ＋ b^目前等級。
   兩端共載：主執行緒沒有 G，只用 chestEntry／chestUpgradeCost／chestDropOdds／chestRewardLabel 這些純函式讀面板快照；
   會改狀態的函式（chestGainSalvageXp／chestOpen／chestUpgrade／sanitizeChests）只在 Worker 執行。 */

var CHEST_MAX_COUNT = 9999;   // 每種寶箱最多持有數（使用者規格）
var CHEST_BY_ID = {};
(function () {
  if (typeof CHESTS === 'undefined') return;
  for (var i = 0; i < CHESTS.length; i++) CHEST_BY_ID[CHESTS[i].id] = CHESTS[i];
})();

/* ---- 純函式（兩端） ---- */
function chestMaxLevel(def) { return def && def.levels ? def.levels.length : 0; }
function chestLevelDef(def, lv) {
  var max = chestMaxLevel(def);
  if (!max) return null;
  return def.levels[Math.max(1, Math.min(max, Math.floor(Number(lv) || 1))) - 1];
}
/* 讀一筆存檔紀錄並正規化（不寫回）。初始解鎖的寶箱永遠視為已解鎖。 */
function chestEntry(def, raw) {
  var e = raw && typeof raw === 'object' ? raw : {};
  var xp = Number(e.xp);
  return {
    lv: Math.max(1, Math.min(chestMaxLevel(def) || 1, Math.floor(Number(e.lv) || 1))),
    xp: isFinite(xp) && xp > 0 ? xp : 0,
    n: Math.max(0, Math.min(CHEST_MAX_COUNT, Math.floor(Number(e.n) || 0))),
    on: !!(def && def.init) || e.on === true
  };
}
/* 升一級的金幣；已滿級回 null。 */
function chestUpgradeCost(def, lv) {
  if (!def || lv >= chestMaxLevel(def)) return null;
  return Math.ceil(Number(def.a) + Math.pow(Number(def.b), lv));
}
/* 最低一個會給這種寶箱經驗的裝備品質（未解鎖提示用）；整張表都是 0 回 -1。 */
function chestUnlockRarity(def) {
  var row = chestLevelDef(def, 1);
  if (!row) return -1;
  for (var r = 0; r < row.xp.length; r++) if (Number(row.xp[r]) > 0) return r;
  return -1;
}
function chestRelicMult() { return typeof relicChestRelicChanceMult === 'function' ? relicChestRelicChanceMult() : 1; }
/* 掉落候選與各自的獨立掉落機率（可超過100%；遺物格先套「幸運符」倍率）。 */
function chestDropPairs(row) {
  var mult = chestRelicMult(), out = [];
  if (!row || !Array.isArray(row.drops)) return out;
  for (var i = 0; i < row.drops.length; i++) {
    var d = row.drops[i], w = Number(d.w) || 0;
    if (d.k === 'relic') w *= mult;
    if (w > 0 && isFinite(w)) out.push([d, w]);
  }
  return out;
}
/* 超過一整份機率時先保底整數次，再擲餘數；原單次機率維持既有亂數消耗。 */
function chestRollDropCount(pct) {
  if (pct <= 100) return chance(pct) ? 1 : 0;
  var count = Math.floor(pct / 100), remainder = pct % 100;
  return count + (remainder > 0 && chance(remainder) ? 1 : 0);
}
/* 每一輪各格的獨立掉落機率（%），介面提示用。 */
function chestDropOdds(row) {
  return chestDropPairs(row).map(function (p) { return { drop: p[0], pct: p[1] }; });
}
/* 開啟掉落數：整數＝固定輪數，[a, b]＝每開 1 個在 a～b 之間均勻隨機（含頭尾）。回傳 [最少, 最多]。 */
function chestRollsRange(row) {
  var r = row ? row.rolls : 0;
  if (Array.isArray(r)) return [Math.max(0, Math.floor(Number(r[0]) || 0)), Math.max(0, Math.floor(Number(r[1]) || 0))];
  var n = Math.max(0, Math.floor(Number(r) || 0));
  return [n, n];
}
function chestRollsText(row) {
  var r = chestRollsRange(row);
  return r[0] === r[1] ? fmt(r[0]) : fmt(r[0]) + '~' + fmt(r[1]);
}
function chestRangeText(r) { return r[0] === r[1] ? fmt(r[0]) : fmt(r[0]) + '~' + fmt(r[1]); }
/* 掉落格的名稱（不含數量），提示與日誌共用。 */
function chestDropName(d) {
  var p = d.p;
  switch (d.k) {
    case 'gold': return STR(105);
    case 'scrap': return STR(98);
    case 'essence': return STR(99);
    case 'ancientEssence': return STR(13);
    case 'dust': return STR(100);
    case 'soulOrigin': return STR(101);
    case 'invitation': return STR(2436);
    case 'skillXp': return STR(2496);
    case 'xp': return STR(1864);
    case 'gem': return STR(2500, chestRangeText(p));
    case 'rune': return STR(2499, chestRangeText(p));
    case 'equip': {
      var names = [];
      for (var r = p[0]; r <= p[1]; r++) if (RARITIES[r]) names.push(RARITIES[r].name);
      var label = STR(2497, names.join('／'));
      return d.p2 ? STR(2501, label, chestRangeText(d.p2)) : label;
    }
    case 'relic':
      if (p && typeof RELIC_BY_ID !== 'undefined' && RELIC_BY_ID[p[0]]) return RELIC_BY_ID[p[0]].name;
      return STR(2498);
  }
  return String(d.k);
}
function chestDropText(d) { return d.q[0] === 1 && d.q[1] === 1 ? chestDropName(d) : STR(2495, chestDropName(d), chestRangeText(d.q)); }
/* 開啟結果一筆的顯示名稱（開啟回傳的 rewards[]）。 */
function chestRewardName(rw) {
  switch (rw.k) {
    case 'gem': return (typeof gemLabel === 'function' && GEM_TYPES[rw.type]) ? gemLabel(rw.type, rw.lv) : STR(2500, rw.lv);
    case 'rune': return typeof runeLabel === 'function' ? runeLabel(rw.id) : String(rw.id);
    case 'equip': return STR(2497, RARITIES[rw.r] ? RARITIES[rw.r].name : String(rw.r));
    case 'relic': return (typeof RELIC_BY_ID !== 'undefined' && RELIC_BY_ID[rw.id]) ? RELIC_BY_ID[rw.id].name : STR(2498);
  }
  return chestDropName({ k: rw.k });
}
function chestRewardLabel(rw) { return STR(2495, chestRewardName(rw), fmt(rw.n)); }
// 日誌維持一行摘要；結果視窗使用完整逐次清單。
function chestRewardsText(rewards) {
  var totals = {}, list = [];
  function group(rw) {
    var key = rw.k + ':' + (rw.type || '') + ':' + (rw.lv || '') + ':' + (rw.id || '') + ':' + (rw.r === undefined ? '' : rw.r);
    if (!totals[key]) {
      totals[key] = Object.assign({}, rw, { n: 0 });
      list.push(totals[key]);
    }
    return totals[key];
  }
  if (rewards.codes) {
    // 依顯示順序累加，保留同級排序與大數加法的捨入順序。
    var groups = [];
    for (var i = 0; i < rewards.codes.length; i++) {
      var code = rewards.codes[i];
      var entry = groups[code] || (groups[code] = group(rewards.templates[code]));
      entry.n += rewards.amounts[i];
    }
  } else rewards.forEach(function (rw) { group(rw).n += rw.n; });
  var rank = function (rw) { return CHEST_REWARD_ORDER.indexOf(rw.k); };
  list.sort(function (a, b) { return rank(a) - rank(b) || (a.lv || a.r || 0) - (b.lv || b.r || 0); });
  return list.map(chestRewardLabel).join('、');
}

/* ---- Worker：狀態 ---- */
function chestStore() {
  var p = G.player;
  if (!p.chests || typeof p.chests !== 'object' || Array.isArray(p.chests)) p.chests = {};
  return p.chests;
}
/* 就地正規化並回傳同一個物件：呼叫端拿著的參照在巢狀流程（開箱→拆解→加經驗）裡必須一直有效。 */
function chestState(id) {
  var store = chestStore(), cur = store[id], norm = chestEntry(CHEST_BY_ID[id], cur);
  if (!cur || typeof cur !== 'object') { store[id] = norm; return norm; }
  cur.lv = norm.lv; cur.xp = norm.xp; cur.n = norm.n; cur.on = norm.on;
  return cur;
}
function chestLog(msg, cls) {
  if (typeof nflog === 'function') nflog(msg, cls);
  else if (typeof addLog === 'function') addLog('newforge-log', msg, cls, 50);
}
/* 加經驗並換算寶箱；回傳這次得到幾個。存滿時經驗停在滿格（開掉一個後下一次拆解立刻補上）。 */
function chestAddXp(def, st, gain) {
  var need = Number(chestLevelDef(def, st.lv).need) || 1;
  st.xp += gain;
  var got = Math.floor(st.xp / need);
  var room = CHEST_MAX_COUNT - st.n;
  if (got > room) got = room;
  st.n += got;
  st.xp = Math.max(0, st.xp - got * need);
  if (st.n >= CHEST_MAX_COUNT) st.xp = Math.min(st.xp, need);
  return got;
}
/* 拆解一件（或 count 件同品質）裝備：各寶箱依目前等級的拆解經驗累加。 */
function chestGainSalvageXp(rarity, count, batch, repeats) {
  if (typeof CHESTS === 'undefined' || typeof G === 'undefined' || !G || !G.player) return;
  count = count === undefined ? 1 : Number(count);
  if (!(count > 0)) return;
  var mult = demoMult(DEMO_CHEST_FORGE_XP_MULT);   // demo 版鍛造經驗倍率（js/data.js）
  var changed = false, countChanged = false;
  var plans = batch && (batch.chestXp || (batch.chestXp = []));
  for (var i = 0; i < CHESTS.length; i++) {
    var def = CHESTS[i], plan = plans && plans[i];
    var st = plan ? plan.state : chestState(def.id);
    var row = plan ? plan.row : chestLevelDef(def, st.lv);
    var keyMult = plan ? plan.mult : (typeof relicChestXpMult === 'function' ? relicChestXpMult(def.quality) : 1);
    if (plans && !plan) plans[i] = { state: st, row: row, mult: keyMult };
    var gain = row ? (Number(row.xp[rarity]) || 0) * count * mult * keyMult : 0;
    if (!(gain > 0)) continue;
    if (!st.on) { st.on = true; chestLog(STR(2490, def.name), 'good'); }
    var previousCount = st.n;
    // 整數可一次加總。小數倍率仍依原順序逐次扣除門檻，避免誤差多換或少換一箱。
    var times = repeats || 1, need = Number(row.need) || 1;
    if (times > 1 && Number.isSafeInteger(st.xp) && Number.isSafeInteger(need) && need > 0 &&
        Number.isSafeInteger(gain) && Number.isSafeInteger(st.xp + gain * times)) {
      chestAddXp(def, st, gain * times);
    } else {
      for (var j = 0; j < times; j++) {
        if (st.n >= CHEST_MAX_COUNT && st.xp === need) break;
        chestAddXp(def, st, gain);
      }
    }
    if (st.n !== previousCount) countChanged = true;
    changed = true;
  }
  if (changed && typeof UI !== 'undefined' && UI.dirty) UI.dirty.newforge = true;
  if (countChanged && typeof UI !== 'undefined' && UI.dirty) UI.dirty.header = true;
}
/* 離線結算用：記下各寶箱數量，結束時換算成「離線期間累積了幾個」。 */
function chestCountsSnapshot() {
  var out = {};
  if (typeof CHESTS === 'undefined' || !G || !G.player) return out;
  var store = G.player.chests || {};
  CHESTS.forEach(function (def) { out[def.id] = chestEntry(def, store[def.id]).n; });
  return out;
}
function chestGainsSince(before) {
  var gains = [];
  if (!before || typeof CHESTS === 'undefined') return gains;
  CHESTS.forEach(function (def) {
    var d = chestState(def.id).n - (before[def.id] || 0);
    if (d > 0) gains.push({ id: def.id, n: d });
  });
  return gains;
}
function chestGainsText(gains) {
  return gains.map(function (g) { return STR(2495, CHEST_BY_ID[g.id].name, fmt(g.n)); }).join('、');
}

/* ---- Worker：開啟 ---- */
function chestRollRange(r) { return r ? ri(r[0], r[1]) : 0; }
/* 入帳袋仍聚合，另保留每次掉落的箱序／輪內順序及原數量。 */
function chestRecordRoll(bag, key, entry, n, opening, order) {
  var target = bag[key] || (bag[key] = entry);
  target.n += n;
  var parts = target.parts || (target.parts = []), last = parts[parts.length - 1];
  if (last && last.opening === opening && last.order === order) last.n += n;
  else parts.push({ opening: opening, order: order, n: n });
}
/* 一次抽取放進袋子。mul＝雙開戒加倍。 */
function chestRollInto(bag, d, mul, opening, order) {
  var n = chestRollRange(d.q) * mul;
  if (n <= 0) return 0;
  var key = d.k, entry = { k: d.k, n: 0 };
  if (d.k === 'gem' || d.k === 'rune' || d.k === 'equip') { entry.p = chestRollRange(d.p); key += ':' + entry.p; }
  if (d.k === 'relic' && d.p) { entry.p = d.p[0]; key += ':' + entry.p; }
  if (d.k === 'equip' && d.p2) {   // 太古條數逐件擲骰
    for (var i = 0; i < n; i++) {
      var ac = chestRollRange(d.p2), k2 = key + ':' + ac;
      chestRecordRoll(bag, k2, { k: 'equip', p: entry.p, ancient: ac, n: 0 }, 1, opening, order);
    }
    return n;
  }
  chestRecordRoll(bag, key, entry, n, opening, order);
  // 資源佔一格；裝備、寶石、符文和遺物逐件佔格。
  return d.k === 'equip' || d.k === 'gem' || d.k === 'rune' || d.k === 'relic' ? n : 1;
}
// 同組只有在熔爐已滿、品質符合且不可能填補空欄時，才可省去持久裝備物件。
function chestOverflowFurnace(rarity) {
  if (!G.newForge || !RARITIES[rarity] || isGodforgedRarity(rarity) ||
      newForgeTotalQueued() < NEW_FORGE_QUEUE_CAP) return null;
  if (G.factory && G.factory.autoEquip && !(G.tower && G.tower.active)) {
    for (var key in SLOT_INFO) {
      if (!G.equipment[key] && !slotBlockedByTwoHand(G.equipment, key)) return null;
    }
  }
  var target = newForgeDispatchTarget(rarity, true);
  return target && target.furnace;
}

/* 批次開箱先依品質分流，避免保留裝備把拆解佇列塞滿。 */
function chestDeliverEquipment(it, tally, batch) {
  var nf = G.newForge;
  if (nf && typeof newForgeDispatchTarget === 'function') {
    if (G.factory && G.factory.autoEquip && tryAutoEquip(it)) {
      tally.forge++; // 沿用熔爐入口的自動穿裝優先順序與計數。
      return;
    }
    var target = !it.locked && !isGodforgedRarity(it.rarity) && newForgeDispatchTarget(it.rarity, true);
    if (target) {
      if (newForgeTryIntake(it)) tally.forge++;
      else {
        // 滿載時使用同一座符合品質設定的熔爐結算，保留零件產出。
        newForgeSalvage(it, target.furnace, true, batch);
        tally.salvaged++;
      }
      return;
    }
  }
  if (addToInventory(it, true, batch)) {
    if (nf) nf.stats.kept++;
    tally.inv++;
  } else tally.salvaged++;
}
var CHEST_REWARD_ORDER = ['gold', 'scrap', 'essence', 'ancientEssence', 'dust', 'soulOrigin', 'skillXp', 'xp', 'gem', 'rune', 'equip', 'relic', 'invitation'];
var CHEST_SIMPLE_RES = { scrap: 1, essence: 1, ancientEssence: 1, dust: 1, soulOrigin: 1 };
/* 發放順序與聚合入帳保持，顯示清單依各箱的原掉落順序展開。 */
function chestGrantBag(bag, tally, size) {
  var pack = size ? chestEmptyPack(size) : null;
  var offsets = pack && new Uint32Array(size), ids = pack && new Map(), templateIds = pack && new Map();
  var p = G.player, rows = [], keys = Object.keys(bag), i, j;
  var batch = {};
  var playerLevel = zeroRebirthLevel(p.level, p.reincarnations);
  var stage = Math.max(1, Math.floor(Number(G.stage && G.stage.current) || 1));
  var parts, partIndex, partEnd;
  function partAt(index) {
    while (index >= partEnd) partEnd += parts[++partIndex].n;
    return parts[partIndex];
  }
  function add(rw, part, amount) {
    if (pack) {
      // 同一掉落拆成不同太古組時，共用該格的寫入位置，保留原本的入帳先後。
      var index = part.order + offsets[part.order]++;
      var code = ids.get(rw);
      if (code === undefined) {
        rw.opening = part.opening;
        code = chestTemplateCode(pack, templateIds, rw);
        ids.set(rw, code);
      }
      pack.codes[index] = code;
      pack.openings[index] = part.opening;
      pack.amounts[index] = amount === undefined ? rw.n : amount;
      return;
    }
    rw.opening = part.opening;
    // 同一掉落含多件物品或不同太古條數時，保留原本穩定排序的先後次序。
    var row = rows[part.opening] || (rows[part.opening] = []);
    var prev = row[part.order];
    if (!prev) row[part.order] = rw;
    else if (Array.isArray(prev)) prev.push(rw);
    else row[part.order] = [prev, rw];
  }
  function addAmounts(k) {
    var template = pack && { k: k, n: parts[0].n };
    parts.forEach(function (part) { add(template || { k: k, n: part.n }, part, part.n); });
  }
  for (i = 0; i < keys.length; i++) {
    var e = bag[keys[i]], n = e.n;
    var templates = pack && Object.create(null);
    parts = e.parts || [{ opening: 0, order: 0, n: n }];
    partIndex = 0; partEnd = parts[0].n;
    if (e.k === 'gold') { p.gold += n; if (typeof achAddGold === 'function') achAddGold(n); addAmounts(e.k); }
    else if (CHEST_SIMPLE_RES[e.k]) { p[e.k] = (Number(p[e.k]) || 0) + n; addAmounts(e.k); }
    else if (e.k === 'invitation') { if (typeof addMerchantInvitations === 'function') addMerchantInvitations(n); addAmounts(e.k); }
    else if (e.k === 'skillXp') { if (typeof gainSkillMasteryXp === 'function') gainSkillMasteryXp(n); UI.dirty.skills = true; addAmounts(e.k); }
    else if (e.k === 'xp') { if (typeof gainXp === 'function') gainXp(n); addAmounts(e.k); }
    else if (e.k === 'gem') {
      var byType = {};
      for (j = 0; j < n; j++) {
        var t = randomGemTypeForLevel(playerLevel, batch);
        if (!t) break;
        byType[t] = (byType[t] || 0) + 1;
        var gem = templates && templates[t];
        if (!gem) {
          gem = { k: 'gem', type: t, lv: e.p, n: 1 };
          if (templates) templates[t] = gem;
        }
        add(gem, partAt(j));
      }
      Object.keys(byType).forEach(function (t) { addGem(t, e.p, byType[t]); });
    } else if (e.k === 'rune') {
      var rune = typeof RUNES !== 'undefined' ? RUNES[e.p - 1] : null;
      if (rune && typeof addRune === 'function') {
        addRune(rune.id, n);
        var runeTemplate = pack && { k: 'rune', id: rune.id, n: 1 };
        for (j = 0; j < n; j++) add(runeTemplate || { k: 'rune', id: rune.id, n: 1 }, partAt(j));
      }
    } else if (e.k === 'equip') {
      // 前一組可能剛解鎖遺物，拆解加成只在同一組裝備內共用。
      batch.salvageEffects = Object.create(null);
      batch.chestXp = null;
      batch.furnaces = null;
      var furnace = null, scratch = null, previousForge = -1;
      var icons = new Map();
      var opts = { rarity: e.p };
      if (e.ancient !== undefined) opts.ancientCount = e.ancient;
      for (j = 0; j < n; j++) {
        if (!furnace && n - j > 1 && tally.forge !== previousForge) {
          furnace = chestOverflowFurnace(e.p);
          if (furnace) {
            scratch = { affixes: [] };
            batch.overflow = { rarity: e.p, count: 0 };
          }
        }
        previousForge = tally.forge;
        var item = makeEquipment(stage, opts, batch, scratch);
        if (typeof forgeNoteRarity === 'function') forgeNoteRarity(item); // 含自動穿裝及滿載時直接拆解的裝備。
        var iconKey = item.slot + ':' + (item.weaponType || '') + ':' + item.name;
        var visual = icons.get(iconKey);
        if (!visual) {
          visual = { icon: equipIconFile(item), stars: [] };
          icons.set(iconKey, visual);
        }
        var ancientCount = getItemAncientCount(item);
        var equip = pack && visual.stars[ancientCount];
        if (!equip || equip.items[0].level !== item.level) {
          equip = { k: 'equip', r: e.p, n: 1, items: [{ icon: visual.icon, level: item.level, ancientCount: ancientCount, n: 1 }] };
          if (pack) visual.stars[ancientCount] = equip;
        }
        add(equip, partAt(j));
        if (furnace) {
          newForgeSalvage(item, furnace, true, batch);
          tally.salvaged++;
        } else chestDeliverEquipment(item, tally, batch);
      }
      if (furnace) {
        flushSalvageBatch(batch);
        batch.overflow = null;
      }
    } else if (e.k === 'relic') {
      for (j = 0; j < n; j++) {
        var id = e.p || (typeof relicRandomId === 'function' ? relicRandomId() : 0);
        if (id && typeof relicGrant === 'function' && relicGrant(id, 1)) {
          var relic = templates && templates[id];
          if (!relic) {
            relic = { k: 'relic', id: id, n: 1 };
            if (templates) templates[id] = relic;
          }
          add(relic, partAt(j));
        }
      }
    }
  }
  if (pack) {
    // 無可用寶石、無效符文或未成功發放的遺物不佔結果格。
    var written = 0;
    for (i = 0; i < size; i++) {
      if (!pack.amounts[i]) continue;
      if (written !== i) {
        pack.codes[written] = pack.codes[i];
        pack.openings[written] = pack.openings[i];
        pack.amounts[written] = pack.amounts[i];
      }
      written++;
    }
    if (written < size) {
      pack.codes = pack.codes.subarray(0, written);
      pack.openings = pack.openings.subarray(0, written);
      pack.amounts = pack.amounts.subarray(0, written);
    }
    return pack;
  }
  var out = [];
  for (i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row) continue;
    for (j = 0; j < row.length; j++) {
      var value = row[j];
      if (Array.isArray(value)) {
        for (var u = 0; u < value.length; u++) out.push(value[u]);
      } else if (value) out.push(value);
    }
  }
  return out;
}
/* 指令 chest.open：開 count 個（上限＝持有數）。成功回 { chestId, opened, doubled, rewards, equip }，失敗回錯誤字串。 */
function chestOpen(chestId, count, forWire) {
  var def = CHEST_BY_ID[chestId];
  if (!def) return STR(2485);
  var st = chestState(chestId);
  if (!st.on) return STR(2486, def.name);
  if (st.n <= 0) return STR(2487, def.name);
  var row = chestLevelDef(def, st.lv), pairs = chestDropPairs(row), rr = chestRollsRange(row);
  if (!pairs.length || !(rr[1] > 0)) return STR(2488, def.name);
  count = Math.max(1, Math.min(st.n, Math.floor(Number(count) || 1)));
  var dbl = typeof relicChestDoubleChance === 'function' ? relicChestDoubleChance() : 0;
  var bag = {}, doubled = 0, size = 0;
  var direct = forWire && count >= 512;
  for (var i = 0; i < count; i++) {
    var mul = dbl > 0 && chance(dbl) ? 2 : 1;
    if (mul > 1) doubled++;
    // 每開 1 個先決定輪數（固定或 a~b 隨機）；每一輪裡每個掉落格各自獨立擲骰
    var rounds = rr[0] === rr[1] ? rr[0] : ri(rr[0], rr[1]), order = 0;
    for (var r = 0; r < rounds; r++) {
      for (var k = 0; k < pairs.length; k++) {
        var hits = chestRollDropCount(pairs[k][1]);
        for (var hit = 0; hit < hits; hit++) {
          size += chestRollInto(bag, pairs[k][0], mul, i, direct ? size : order++);
        }
      }
    }
  }
  st.n -= count;
  if (G.factory && G.factory.stats) G.factory.stats.chestOpened = (Number(G.factory.stats.chestOpened) || 0) + count;   // 任務進度（tasks.js chestOpenCount）
  var tally = { forge: 0, inv: 0, salvaged: 0 };
  var rewards = chestGrantBag(bag, tally, direct ? size : 0);
  chestLog(STR(2491, def.name, fmt(count), chestRewardsText(rewards)) + (doubled ? STR(2492, fmt(doubled)) : ''), 'good');
  UI.dirty.newforge = true; UI.dirty.header = true; UI.dirty.inv = true; UI.dirty.gems = true;
  if (rewards.codes) {
    if (rewards.codes.length >= 512) return { chestId: def.id, opened: count, doubled: doubled, rewardPack: rewards, equip: tally };
    var pack = rewards;
    rewards = Array.from(pack.codes, function (_, index) { return chestReadReward(pack, index); });
  }
  return { chestId: def.id, opened: count, doubled: doubled, rewards: rewards, equip: tally };
}
/* v94 大量開箱只傳一次相同圖示與屬性，依原順序逐格保留數量及箱序。
   每筆裝備在 chestGrantBag 已展開為一件。可變的資源量用 Float64，不能截成 32 位。 */
function chestEmptyPack(size) {
  return { templates: [], codes: new Uint32Array(size), openings: new Uint16Array(size), amounts: new Float64Array(size) };
}
function chestTemplateCode(pack, ids, rw) {
  var key = rw.k;
  if (rw.k === 'equip') {
    var item = rw.items[0];
    key += ':' + rw.r + ':' + item.level + ':' + item.ancientCount + ':' + item.icon;
  } else if (rw.k === 'gem') key += ':' + rw.lv + ':' + rw.type;
  else if (rw.k === 'rune' || rw.k === 'relic') key += ':' + rw.id;
  var code = ids.get(key);
  if (code === undefined) {
    code = pack.templates.length;
    ids.set(key, code);
    pack.templates.push(rw);
  }
  return code;
}
function chestPackResult(result) {
  var rewards = result.rewards, pack = chestEmptyPack(rewards.length), ids = new Map();
  for (var i = 0; i < rewards.length; i++) {
    var rw = rewards[i];
    pack.codes[i] = chestTemplateCode(pack, ids, rw);
    pack.openings[i] = rw.opening;
    pack.amounts[i] = rw.n;
  }
  return pack;
}
// 量測模式在轉移或還原前取樣，避免 JSON.stringify 展開整份獎勵。
function chestAckSize(msg) {
  var pack = msg.result.rewardPack;
  return JSON.stringify({ id: msg.id, type: msg.type, ok: msg.ok, result: {
    chestId: msg.result.chestId, opened: msg.result.opened, doubled: msg.result.doubled,
    equip: msg.result.equip, rewardPack: { templates: pack.templates }
  } }).length + pack.codes.byteLength + pack.openings.byteLength + pack.amounts.byteLength;
}
function chestReadReward(pack, index) {
  var rw = Object.assign({}, pack.templates[pack.codes[index]]);
  rw.opening = pack.openings[index];
  rw.n = pack.amounts[index];
  if (rw.items) rw.items = [Object.assign({}, rw.items[0])];
  return rw;
}
// 只有需要完整陣列的呼叫端才展開。開箱視窗直接從壓縮資料讀取可見格。
var chestResultPacks = new WeakMap();
function chestUnpackResult(result) {
  var pack = result.rewardPack;
  delete result.rewardPack;
  chestResultPacks.set(result, pack);
  Object.defineProperty(result, 'rewards', {
    configurable: true, enumerable: true,
    get: function () {
      var list = new Array(pack.codes.length);
      for (var i = 0; i < list.length; i++) list[i] = chestReadReward(pack, i);
      Object.defineProperty(result, 'rewards', { value: list, writable: true, configurable: true, enumerable: true });
      chestResultPacks.delete(result);
      return list;
    }
  });
}

/* 指令 chest.upgrade：成功回 null，失敗回錯誤字串。 */
function chestUpgrade(chestId) {
  var def = CHEST_BY_ID[chestId];
  if (!def) return STR(2485);
  var st = chestState(chestId);
  if (!st.on) return STR(2486, def.name);
  var cost = chestUpgradeCost(def, st.lv);
  if (cost === null) return STR(2489, def.name, chestMaxLevel(def));
  if (G.player.gold < cost) return STR(42, fmt(cost));
  G.player.gold -= cost;
  st.lv++;
  chestLog(STR(2493, def.name, st.lv, fmt(cost)), 'good');
  UI.dirty.newforge = true; UI.dirty.header = true;
  return null;
}
/* 熔爐面板投影（lv／xp／n／on，介面再用 CHESTS 查定義）。唯讀：建面板不得改動存檔（tests/sim-forge-parts.test.cjs）。 */
function chestPanelView() {
  var out = {};
  if (typeof CHESTS === 'undefined' || !G || !G.player) return out;
  var store = G.player.chests || {};
  CHESTS.forEach(function (def) {
    var st = chestEntry(def, store[def.id]);
    out[def.id] = { lv: st.lv, xp: st.xp, n: st.n, on: st.on, max: chestMaxLevel(def), a: Number(def.a), b: Number(def.b), cost: chestUpgradeCost(def, st.lv) };   // max／a／b 供分段升級；cost 供按預算逐級升級策略使用
  });
  return out;
}
/* 存檔淨化（save.js migrateSave）：已知編號正規化；表上暫時拿掉的編號原樣保留，避免改表時清掉玩家進度。 */
function sanitizeChests(data) {
  if (!data || !data.player) return;
  var store = data.player.chests;
  if (!store || typeof store !== 'object' || Array.isArray(store)) store = data.player.chests = {};
  Object.keys(store).forEach(function (id) {
    if (!store[id] || typeof store[id] !== 'object') { delete store[id]; return; }
    if (CHEST_BY_ID[id]) store[id] = chestEntry(CHEST_BY_ID[id], store[id]);
  });
}
