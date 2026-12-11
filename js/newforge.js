'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ 熔爐（正式版：品質勾選路由） ============
   原「新熔爐（測試版）」合併取代舊生產線的輸送帶/篩選節點/分解槽：
   掉落裝備一律經 pushConveyor（factory.js）進入 G.newForge.queue，
   依各熔爐勾選的品質自動送入傳送帶拆解（由右至左入爐），未勾選/上鎖/神鑄創世＝保留入包。

   拆解規則沿用舊分解槽（factory.js doSalvage：碎片/金幣/附魔精華/太古精華與各零件事件），
   零件加成改由「該熔爐零件格」保存的 key，搭配 factory.partLevels 即時計算。
   熔爐可設數量與轉生連動（formula.js newForgeMaxFurnaces）；每爐零件格 3~8，
   金幣逐格解鎖（formula.js newForgePartSlotCost）。全服開放（原本地服限定已解除）。 */

function nflog(msg, cls) {
  if (typeof addLog === 'function') addLog('newforge-log', msg, cls, 50);
}

function newForgeState() { return G && G.newForge; }

/* ---- 佇列總量＝總佇列＋各爐專屬佇列合計（intake 上限以此計，防存檔膨脹） ---- */
function newForgeTotalQueued() {
  var nf = newForgeState();
  if (!nf) return 0;
  var total = nf.queue.length;
  for (var i = 0; i < nf.furnaces.length; i++) total += (nf.furnaces[i].queue || []).length;
  return total;
}

/* ---- 裝備導入（factory.js pushConveyor 呼叫）：收下回 true；總量滿載回 false（丟棄） ---- */
function newForgeTryIntake(item) {
  var nf = newForgeState();
  if (!nf) return false;
  if (newForgeTotalQueued() >= NEW_FORGE_QUEUE_CAP) return false;
  nf.queue.push(item);
  UI.dirty.newforge = true;
  return true;
}

/* ---- 主迴圈：派發（總佇列→各爐專屬佇列）＋帶補位＋各熔爐入爐 ---- */
function newForgeTick(dt) {
  var nf = newForgeState();
  if (!nf) return;
  nf.routeTimer = (Number(nf.routeTimer) || 0) - dt;
  if (nf.routeTimer <= 0) {
    nf.routeTimer = NEW_FORGE_INTERVAL;
    newForgeRouteQueue();
  }
  for (var i = 0; i < nf.furnaces.length; i++) {
    var fu = nf.furnaces[i];
    if (fu.enabled) newForgeRefillBelt(fu); // 專屬佇列 → 傳送帶隨時補位
    fu.timer -= dt * newForgeFurnaceSpeed(fu); // 加速齒輪：縮短入爐間隔
    if (fu.timer > 0) continue;
    fu.timer = NEW_FORGE_INTERVAL;
    newForgeConsumeOne(fu);
  }
}

/* ---- 派發：總佇列逐件分派到各爐「專屬佇列」——勾選品質→符合中（帶＋專屬佇列）
   負載最少者（平均分流）；未勾/上鎖/神鑄創世→保留入包；符合者專屬佇列皆滿→
   留總佇列等待（保持順序）。派發後總佇列數字隨之減少；帶尾 +N＝該爐專屬佇列
   真實件數（各爐獨立、非共用計數）。 ---- */
// 寶箱用 includeFull 找出已勾選的爐。總佇列滿載時仍可用該爐的加成結算溢出裝備。
function newForgeDispatchTarget(rarity, includeFull) {
  var nf = newForgeState();
  var best = null, bestLoad = 0, full = false;
  for (var i = 0; i < nf.furnaces.length; i++) {
    var fu = nf.furnaces[i];
    if (!fu.enabled || !fu.qualities[rarity]) continue;
    if (!includeFull && fu.queue.length >= NEW_FORGE_FURNACE_QUEUE_CAP) { full = true; continue; }
    var load = fu.queue.length + fu.belt.length;
    if (!best || load < bestLoad) { best = fu; bestLoad = load; }
  }
  if (best) return { furnace: best };
  return full ? { wait: true } : null;
}
function newForgeRouteQueue() {
  var nf = newForgeState();
  if (!nf || !nf.queue.length) return;
  var budget = NEW_FORGE_ROUTE_PER_TICK * Math.max(1, nf.furnaces.length);
  var n = 0;
  while (n < budget && nf.queue.length) {
    var it = nf.queue.shift();
    n++;
    UI.dirty.newforge = true;
    if (G.factory && G.factory.autoEquip && tryAutoEquip(it)) continue; // 空部位穿上後即完成處理
    if (!it.locked && !isGodforgedRarity(it.rarity)) {
      var hit = newForgeDispatchTarget(it.rarity);
      if (hit && hit.furnace) { hit.furnace.queue.push(it); continue; }
      if (hit && hit.wait) { nf.queue.unshift(it); break; } // 專屬佇列皆滿，維持先進先出等待
    }
    // 未勾選/上鎖/神鑄創世 → 保留入包（滿載時 addToInventory 可能改走自動分解，不計入保留）
    if (addToInventory(it)) nf.stats.kept++;
  }
}

/* ---- 傳送帶補位：該爐專屬佇列 → 帶尾（帶頭在左＝先入爐） ---- */
function newForgeRefillBelt(fu) {
  var moved = false;
  while (fu.belt.length < NEW_FORGE_BELT_CAP && fu.queue.length) {
    fu.belt.push(fu.queue.shift());
    moved = true;
  }
  if (moved) UI.dirty.newforge = true;
}

/* ---- 專屬佇列健檢：不再符合路由條件（停用/品質未勾/上鎖）者退回總佇列重新派發
  （品質勾選變更與啟用開關切換時呼叫；帶上裝備視為已承諾、不回退） ---- */
function newForgeReturnUnroutable(fu) {
  var nf = newForgeState();
  if (!nf || !fu || !Array.isArray(fu.queue) || !fu.queue.length) return;
  var keep = [];
  for (var i = 0; i < fu.queue.length; i++) {
    var it = fu.queue[i];
    if (!it) continue;
    if (fu.enabled && !it.locked && !isGodforgedRarity(it.rarity) && fu.qualities[it.rarity]) keep.push(it);
    else nf.queue.push(it);
  }
  if (keep.length !== fu.queue.length) UI.dirty.newforge = true;
  fu.queue = keep;
}

/* ---- 入爐：帶頭裝備拆解（舊分解槽規則＋該爐零件加成） ---- */
function newForgeConsumeOne(fu) {
  if (!fu.enabled || !fu.belt.length) return;
  var it = fu.belt.shift();
  UI.dirty.newforge = true;
  newForgeSalvage(it, fu);
}

/* ---- 拆解：沿用舊分解槽 doSalvage（碎片/金幣/附魔精華/太古精華、鑲嵌寶石取回、
   零件事件），零件加成以該熔爐零件格搭配全域等級計算。 ---- */
function newForgeSalvage(it, fu, silent, batch) {
  var bonuses;
  if (batch) {
    var furnaces = batch.furnaces || (batch.furnaces = new Map());
    bonuses = furnaces.get(fu);
    if (!bonuses) { bonuses = Object.create(null); furnaces.set(fu, bonuses); }
  }
  var res = doSalvage(it, !!silent, function (key) {
    if (!bonuses) return newForgePartBonus(fu, key);
    if (bonuses[key] === undefined) bonuses[key] = newForgePartBonus(fu, key);
    return bonuses[key];
  }, batch);
  var nf = newForgeState();
  if (nf) nf.stats.salvaged++;
  UI.dirty.newforge = true;
  return res;
}

/* ---- 離線補算：上線時依離線秒數推算各熔爐「應該已經處理的件數」並給予產出 ----
   離線結算（save.js applyOfflineProgress）是固定費率模型，不會跑 newForgeTick；
   這裡用同一套規則補上，但**只處理呼叫當下佇列／傳送帶裡既有的裝備**
   （離線期間才掉的裝備不算，呼叫端須在離線掉落入佇列之前執行）：各爐產能＝離線秒數 × 加速齒輪倍率 ÷ NEW_FORGE_INTERVAL，
   佇列與傳送帶沿用正常流程（路由→補帶→入爐），逐件走 newForgeSalvage（零件加成、
   幸運之心等事件照算），日誌靜默，只回傳彙總。產出以玩家資源前後差額計，
   所以淘金濾網／知識核心等額外來源自動涵蓋。 */
function newForgeOfflineCatchup(seconds) {
  var nf = newForgeState();
  seconds = Number(seconds) || 0;
  var sum = { salvaged: 0, scrap: 0, gold: 0, essence: 0, ancientEssence: 0 };
  if (!nf || seconds <= 0 || !nf.furnaces.length) return sum;
  var pl = G.player;
  var before = { scrap: pl.scrap, gold: pl.gold, essence: pl.essence || 0, anc: pl.ancientEssence || 0 };
  // 各爐離線期間的入爐次數（含目前計時器剩餘）；剩餘零頭寫回計時器，維持上線後的節奏
  var cap = [];
  for (var i = 0; i < nf.furnaces.length; i++) {
    var fu = nf.furnaces[i];
    var work = seconds * newForgeFurnaceSpeed(fu);
    var timer = Math.max(0, Number(fu.timer) || 0);
    if (!fu.enabled) { cap.push(0); continue; }
    if (work < timer) { fu.timer = timer - work; cap.push(0); continue; }
    var rest = work - timer;
    cap.push(1 + Math.floor(rest / NEW_FORGE_INTERVAL));
    fu.timer = NEW_FORGE_INTERVAL - (rest % NEW_FORGE_INTERVAL);
  }
  // 反覆「路由→補帶→入爐」直到沒有進展（佇列清空或各爐產能用完）
  for (var guard = 0; guard < 100000; guard++) {
    var progress = false, queued = nf.queue.length;
    newForgeRouteQueue();
    if (nf.queue.length !== queued) progress = true;
    for (var j = 0; j < nf.furnaces.length; j++) {
      var f2 = nf.furnaces[j];
      if (cap[j] <= 0 || !f2.enabled) continue;
      newForgeRefillBelt(f2);
      while (cap[j] > 0 && f2.belt.length) {
        newForgeSalvage(f2.belt.shift(), f2, true);
        cap[j]--; sum.salvaged++; progress = true;
      }
    }
    if (!progress) break;
  }
  sum.scrap = pl.scrap - before.scrap;
  sum.gold = pl.gold - before.gold;
  sum.essence = (pl.essence || 0) - before.essence;
  sum.ancientEssence = (pl.ancientEssence || 0) - before.anc;
  UI.dirty.newforge = true;
  return sum;
}

/* ---- 帶上裝備退回背包（移除熔爐時呼叫） ---- */
function newForgeBeltRefund(fu) {
  if (!fu || !Array.isArray(fu.belt)) return;
  while (fu.belt.length) {
    var it = fu.belt.shift();
    if (it) addToInventory(it);
  }
  UI.dirty.newforge = true;
}

/* ---- 熔爐增刪（可設數量與轉生連動） ---- */
function addNewForgeFurnace() {
  var nf = newForgeState();
  var allowed = newForgeMaxFurnaces(reincarnationCount());
  if (nf.furnaces.length >= allowed) {
    return nf.furnaces.length >= NEW_FORGE_MAX
      ? STR(1391, NEW_FORGE_MAX)
      : STR(1392, allowed, NEW_FORGE_MAX);
  }
  var previousFurnace = nf.furnaces[nf.furnaces.length - 1];
  nf.furnaces.push(newForgeDefaultFurnace(nf.nextId++, previousFurnace));
  UI.dirty.newforge = true;
  return null;
}
function removeNewForgeFurnace(id) {
  var nf = newForgeState();
  for (var i = 0; i < nf.furnaces.length; i++) {
    if (nf.furnaces[i].id === id) {
      var fu = nf.furnaces[i];
      // 專屬佇列（未承諾）回總佇列重新派發；帶上裝備退回背包
      while (fu.queue && fu.queue.length) nf.queue.push(fu.queue.shift());
      newForgeBeltRefund(fu);
      nf.furnaces.splice(i, 1);
      UI.dirty.newforge = true;
      return true;
    }
  }
  return false;
}
function findNewForgeFurnace(id) {
  var nf = newForgeState();
  if (!nf) return null;
  for (var i = 0; i < nf.furnaces.length; i++) if (nf.furnaces[i].id === id) return nf.furnaces[i];
  return null;
}

/* ---- 零件自由裝配（全域等級）----
   依「類型」安裝：只記錄零件 key，效果等級由 factory.partLevels 即時決定；
   同類型可重複裝滿、多座熔爐可共用同一批庫存，升級後所有已裝配同類型零件自動套用新值，
   僅零件格數（partSlots，上限 8）為上限。
   全部 10 種分解槽零件皆對該熔爐生效：加速齒輪（入爐速度）走 newForgeFurnaceSpeed，
   其餘產量/事件類經 newForgeSalvage → doSalvage 套用。 ---- */
function newForgeInstallPart(furnaceId, partKey) {
  var fu = findNewForgeFurnace(furnaceId);
  if (!fu) return STR(1393);
  if (fu.parts.length >= fu.partSlots) return STR(1394, fu.parts.length, fu.partSlots);
  var pt = PART_TYPES[partKey];
  if (!pt || pt.node !== 'salvage') return STR(1395);
  var levels = ensurePartLevels(G.factory);
  var level = partLevelFor(partKey, levels);
  if (!level) return STR(1396);
  fu.parts.push({ key: partKey });
  UI.dirty.newforge = true;
  nflog(STR(1397, partName({ key: partKey, level: level }), fu.id), 'good');
  return null;
}
function newForgeUninstallPart(furnaceId, slotIdx) {
  var fu = findNewForgeFurnace(furnaceId);
  if (!fu || !fu.parts[slotIdx]) return false;
  var removed = fu.parts.splice(slotIdx, 1)[0];
  UI.dirty.newforge = true;
  nflog(STR(1398, partName(removed), fu.id), 'info');
  return true;
}
// 該熔爐零件加成：同類型格位堆疊，數值取 factory.partLevels 的目前等級。
// 熔爐核心是額外乘法加成；用 raw helper 計算核心本身，避免核心自我放大。
function newForgePartRawBonus(fu, key) {
  if (!fu || !Array.isArray(fu.parts)) return 0;
  var factoryLevels = (typeof G !== 'undefined' && G && G.factory) ? G.factory.partLevels : null;
  var level = partLevelFor(key, factoryLevels);
  var value = partValueForLevel(key, level);
  var sum = 0;
  for (var i = 0; i < fu.parts.length; i++) {
    var p = fu.parts[i];
    if (p && p.key === key) sum += value;
  }
  return sum;
}
function newForgePartBonus(fu, key) {
  var sum = newForgePartRawBonus(fu, key);
  if (key === 'furnaceCore' || sum <= 0) return sum;
  var coreBonus = newForgePartRawBonus(fu, 'furnaceCore');
  return sum * (1 + coreBonus / 100);
}

function newForgeUpgradePart(partKey) {
  var pt = PART_TYPES[partKey];
  if (!pt) return STR(1399);
  var levels = ensurePartLevels(G.factory);
  var current = partLevelFor(partKey, levels);
  if (current >= PART_MAX_TIER) return STR(1400, PART_MAX_TIER);
  var cost = partUpgradeCost(current + 1);
  if (G.player.gold < cost) return STR(42, fmt(cost));
  G.player.gold -= cost;
  var nextLevel = current + 1;
  levels[partKey] = nextLevel;
  // 熔爐只保存零件 key；升級後效果由 factory.partLevels 即時計算，無需改寫熔爐存檔。
  UI.dirty.header = true;
  UI.dirty.newforge = true;
  nflog(STR(1401, pt.name, (current + 1), fmt(cost)), 'good');
  return null;
}
// 熔爐入爐速度倍率：加速齒輪堆疊
function newForgeFurnaceSpeed(fu) {
  return 1 + newForgePartBonus(fu, 'speedGear') / 100;
}

/* ---- 零件格解鎖：金幣 = (a + b×零件解鎖數量^c)×熔爐數量^d ---- */
function unlockNewForgePartSlot(furnaceId) {
  var nf = newForgeState();
  var fu = findNewForgeFurnace(furnaceId);
  if (!fu) return STR(1393);
  if (fu.partSlots >= NEW_FORGE_PART_SLOTS_MAX) return STR(1402, NEW_FORGE_PART_SLOTS_MAX);
  var cost = newForgePartSlotCost(reincarnationCount(), fu.partSlots, nf.furnaces.length);
  if (G.player.gold < cost) return STR(42, fmt(cost));
  G.player.gold -= cost;
  fu.partSlots++;
  UI.dirty.header = true;
  UI.dirty.newforge = true;
  nflog(STR(1403, fu.id, fu.partSlots, NEW_FORGE_PART_SLOTS_MAX, fmt(cost)), 'good');
  return null;
}

/* ---- 存檔修正輔助：總佇列＋各爐專屬佇列＋帶上裝備（save.js fixSockets/fixName 用） ---- */
function newForgeAllQueuedItems(data) {
  var out = [];
  var nf = data && data.newForge;
  if (!nf) return out;
  (nf.queue || []).forEach(function (it) { if (it) out.push(it); });
  (nf.furnaces || []).forEach(function (fu) {
    (fu && fu.queue || []).forEach(function (it) { if (it) out.push(it); });
    (fu && fu.belt || []).forEach(function (it) { if (it) out.push(it); });
  });
  return out;
}

/* ---- 存檔遷移淨化（save.js migrateSave 呼叫；mergeDefaults 已補頂層預設）
   含 V1（furnace.mode）/V2（furnace.lines）→ V3（品質勾選單帶）的一次性形狀轉換，
   以及合併版遷移：舊輸送帶滯留裝備併入佇列、專屬材料/導入開關欄位移除。 ---- */
function sanitizeNewForge(data) {
  if (!data) return;
  if (!data.newForge || typeof data.newForge !== 'object') data.newForge = newGameState().newForge;
  var nf = data.newForge;
  data.factory = data.factory || {};
  var levels = ensurePartLevels(data.factory);
  // 舊版零件實體／熔爐快照的最高階轉為全域等級；同類型零件不再各自保存階級。
  (data.factory.parts || []).forEach(function (p) {
    if (!p || !PART_TYPES[p.key]) return;
    var oldLevel = Number(p.level !== undefined ? p.level : p.tier);
    if (isFinite(oldLevel)) levels[p.key] = Math.max(levels[p.key] || 1, clamp(Math.floor(oldLevel), 1, PART_MAX_TIER));
  });
  delete nf.intake; // 導入開關已移除：一律導入熔爐
  if (!Array.isArray(nf.queue)) nf.queue = [];
  if (!Array.isArray(nf.furnaces)) nf.furnaces = [];
  var maxId = 0, i, j;

  // V1/V2 → V3 形狀轉換：帶上裝備回佇列、品質承接拆解設定
  //（材料系統已移除，craft/smelt 在途材料不再退款、smelt 批次直接捨棄）
  function qualitiesFromActions(actions) {
    var q = [];
    for (var r = 0; r < RARITIES.length; r++) q.push(Array.isArray(actions) ? actions[r] === 'salvage' : r <= 5);
    return q;
  }
  for (i = 0; i < nf.furnaces.length; i++) {
    var fu = nf.furnaces[i];
    if (!fu || typeof fu !== 'object') {
      nf.furnaces[i] = newForgeDefaultFurnace(i + 1, i > 0 ? nf.furnaces[i - 1] : null);
      continue;
    }
    if (!Array.isArray(fu.qualities)) {
      var v3 = newForgeDefaultFurnace(
        Math.max(1, Math.floor(Number(fu.id) || (i + 1))),
        i > 0 ? nf.furnaces[i - 1] : null
      );
      var oldBelt = [];
      if (Array.isArray(fu.lines)) {
        // V2：多傳送帶 → 取第一條拆解線設定；各線帶上裝備拆包回佇列
        var salvLine = null;
        for (j = 0; j < fu.lines.length; j++) {
          var ln = fu.lines[j];
          if (!ln || typeof ln !== 'object') continue;
          if (!salvLine && ln.filter === 'salvage') salvLine = ln;
          (Array.isArray(ln.belt) ? ln.belt : []).forEach(function (e) {
            if (e && typeof e === 'object' && e.item && typeof e.item === 'object') oldBelt.push(e.item);
          });
        }
        if (salvLine && salvLine.salvage) {
          v3.qualities = qualitiesFromActions(salvLine.salvage.actions);
          v3.enabled = salvLine.enabled !== false;
        }
      } else if (fu.salvage && Array.isArray(fu.salvage.actions)) {
        // V1：mode 形狀
        v3.qualities = qualitiesFromActions(fu.salvage.actions);
      }
      // 舊帶上裝備回佇列（重新路由）
      for (j = 0; j < oldBelt.length; j++) nf.queue.push(oldBelt[j]);
      nf.furnaces[i] = v3;
      fu = v3;
    }
    // V3 淨化
    fu.id = Math.max(1, Math.floor(Number(fu.id) || (i + 1)));
    fu.enabled = fu.enabled !== false;
    if (!Array.isArray(fu.qualities)) {
      fu.qualities = newForgeDefaultFurnace(fu.id, i > 0 ? nf.furnaces[i - 1] : null).qualities;
    }
    for (var r = 0; r < RARITIES.length; r++) fu.qualities[r] = fu.qualities[r] === true;
    for (var qr = 0; qr < RARITIES.length; qr++) {
      if (isGodforgedRarity(qr)) fu.qualities[qr] = false;
    }
    fu.qualities.length = RARITIES.length;
    var validItem = function (it) { return it && typeof it === 'object' && it.slot && it.rarity !== undefined; };
    if (!Array.isArray(fu.queue)) fu.queue = []; // 專屬佇列（合併前存檔無此欄位）
    fu.queue = fu.queue.filter(validItem);
    if (!Array.isArray(fu.belt)) fu.belt = [];
    fu.belt = fu.belt.filter(validItem);
    // 帶超量 → 專屬佇列前端（原順序仍優先）；專屬佇列超量 → 尾端回總佇列
    while (fu.belt.length > NEW_FORGE_BELT_CAP) fu.queue.unshift(fu.belt.pop());
    while (fu.queue.length > NEW_FORGE_FURNACE_QUEUE_CAP) nf.queue.push(fu.queue.pop());
    fu.timer = Number(fu.timer) || 0;
    fu.partSlots = clamp(Math.floor(Number(fu.partSlots) || NEW_FORGE_PART_SLOTS_INITIAL), NEW_FORGE_PART_SLOTS_INITIAL, NEW_FORGE_PART_SLOTS_MAX);
    if (!Array.isArray(fu.parts)) fu.parts = [];
    if (fu.id > maxId) maxId = fu.id;
  }
  // 零件資料清理：舊版 id／快照轉成只含 key 的資料，失效剔除、超量截斷
  (function sanitizeParts() {
    var poolById = {};
    ((data.factory && data.factory.parts) || []).forEach(function (p) { if (p && p.id) poolById[p.id] = p; });
    for (var i2 = 0; i2 < nf.furnaces.length; i2++) {
      var fu2 = nf.furnaces[i2];
      fu2.parts = fu2.parts.map(function (e) {
        if (typeof e === 'string') { // 舊實例制存檔：id → 零件 key
          var src = poolById[e];
          return src ? { key: PART_KEY_MIGRATIONS[src.key] || src.key, level: src.level !== undefined ? src.level : src.tier } : null;
        }
        if (e && PART_KEY_MIGRATIONS[e.key]) e.key = PART_KEY_MIGRATIONS[e.key];
        return e;
      }).filter(function (e) {
        if (!e || typeof e !== 'object') return false;
        var pt = PART_TYPES[e.key];
        if (!pt || pt.node !== 'salvage') return false;
        var snapshotLevel = Number(e.level !== undefined ? e.level : e.tier);
        if (isFinite(snapshotLevel)) levels[e.key] = Math.max(levels[e.key] || 1, clamp(Math.floor(snapshotLevel), 1, PART_MAX_TIER));
        return true;
      }).map(function (e) {
        if (!e) return null;
        return { key: e.key };
      }).filter(function (e) { return !!e; });
      if (fu2.parts.length > fu2.partSlots) fu2.parts.length = fu2.partSlots;
    }
  })();
  ensurePartLevels(data.factory);
  data.factory.parts = [];
  // 可設數量與轉生連動：超額熔爐（含硬上限）自尾端裁減，專屬佇列與帶上裝備回總佇列
  var reinc = Math.max(0, Math.floor(Number(data.player && data.player.reincarnations) || 0));
  var allowed = newForgeMaxFurnaces(reinc);
  while (nf.furnaces.length > allowed) {
    var drop = nf.furnaces.pop();
    (drop && drop.queue || []).forEach(function (it) { if (it) nf.queue.push(it); });
    (drop && drop.belt || []).forEach(function (it) { if (it) nf.queue.push(it); });
  }
  // 舊輸送帶已關閉：滯留裝備併入熔爐佇列
  if (data.factory && Array.isArray(data.factory.conveyor)) {
    while (data.factory.conveyor.length) nf.queue.push(data.factory.conveyor.shift());
  }
  // 佇列總量上限（總佇列＋各爐專屬合計）：先自總佇列尾端捨棄，仍超量再自各爐專屬佇列尾端捨棄（防壞檔）
  var total = nf.queue.length;
  for (i = 0; i < nf.furnaces.length; i++) total += nf.furnaces[i].queue.length;
  if (total > NEW_FORGE_QUEUE_CAP) {
    var over = total - NEW_FORGE_QUEUE_CAP;
    var cut = Math.min(over, nf.queue.length);
    nf.queue.length -= cut;
    over -= cut;
    for (i = nf.furnaces.length - 1; i >= 0 && over > 0; i--) {
      cut = Math.min(over, nf.furnaces[i].queue.length);
      nf.furnaces[i].queue.length -= cut;
      over -= cut;
    }
  }
  // 舊分解槽節點已移除：解除其上零件安裝（零件本就留在零件庫，改由各熔爐零件格提供加成）
  if (data.factory && data.factory.installed && Array.isArray(data.factory.installed.salvage)) {
    data.factory.installed.salvage.length = 0;
  }
  nf.nextId = Math.max(Math.floor(Number(nf.nextId) || 1), maxId + 1);
  nf.routeTimer = Number(nf.routeTimer) || 0;
  if (!nf.stats || typeof nf.stats !== 'object') nf.stats = {};
  nf.stats = {
    salvaged: Math.max(0, Math.floor(Number(nf.stats.salvaged) || 0)),
    kept: Math.max(0, Math.floor(Number(nf.stats.kept) || 0))
  };
  // 專屬材料系統已移除：清除舊材料計數欄位
  if (data.player && data.player.forgeMats !== undefined) delete data.player.forgeMats;
  // 改版公告旗標（migrateSave 對合併前存檔另行設為 false → 彈窗＋頁籤閃爍）
  nf.noticeShown = nf.noticeShown === true;
  nf.tabSeen = nf.tabSeen === true;
}
