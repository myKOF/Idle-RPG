'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ 存檔 / 讀檔 / 離線收益 ============ */

var SAVE_KEY = 'infinite_conquest_save_v1';
// 重置/匯入後重新整理前，須阻止 beforeunload 自動存檔把舊狀態寫回去
var _saveSuppressed = false;

/* ============ 存檔記錄系統（多存檔 + 每局自動存檔） ============
   - 目前遊戲：SAVE_KEY（開機讀取點，永遠是「正在玩」的狀態）
   - 存檔記錄：索引存 SAVE_INDEX_KEY，各筆內容存 ic_save_<id>
       kind 'auto'   = ⚡ 即時自動存檔（每局一個檔，15 秒自動更新，檔名標注局數）
       kind 'manual' = 💾 手動「立即存檔」（最多保留 5 筆，新的擠掉最舊的）
   - 重新開局（restartGame）：runId +1 → 新局自動存檔為另一個檔案，舊記錄全數保留 */
var SAVE_INDEX_KEY = 'ic_save_index_v1';
var SAVE_REC_PREFIX = 'ic_save_';
var MAX_MANUAL_SAVES = 5;   // 手動存檔記錄上限
var MAX_AUTO_SAVES = 5;     // 自動存檔（每局一筆）最多保留局數

function saveIndex() {
  try { return JSON.parse(localStorage.getItem(SAVE_INDEX_KEY)) || []; }
  catch (e) { return []; }
}
function writeSaveIndex(list) {
  try { localStorage.setItem(SAVE_INDEX_KEY, JSON.stringify(list)); } catch (e) {}
}
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function saveStamp(ts) {
  var d = new Date(ts);
  return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '_' +
    pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}
function saveRecName(rec) {
  return rec.kind === 'auto' ? STR(1987) : STR(1988);
}
// 清理索引外的孤兒資料，避免舊版匯入／刪除異常長期佔用 localStorage。
function removeUnindexedSaveRecords(list) {
  var known = {};
  list.forEach(function (r) { known[SAVE_REC_PREFIX + r.id] = true; });
  for (var i = localStorage.length - 1; i >= 0; i--) {
    var key = localStorage.key(i);
    if (key && key !== SAVE_INDEX_KEY && key.indexOf(SAVE_REC_PREFIX) === 0 && !known[key]) {
      try { localStorage.removeItem(key); } catch (e) {}
    }
  }
}

// 依記錄上限修剪最舊存檔；回傳修剪後索引。
function pruneSaveRecords(inputList) {
  var list = inputList || saveIndex();
  removeUnindexedSaveRecords(list);
  var manual = list.filter(function (r) { return r.kind === 'manual'; });
  var autos = list.filter(function (r) { return r.kind === 'auto'; });
  manual.sort(function (a, b) { return b.savedAt - a.savedAt; });
  autos.sort(function (a, b) { return b.savedAt - a.savedAt; });
  var curRun = (typeof G !== 'undefined' && G) ? (G.runId || 1) : -1;
  var toRemove = manual.slice(MAX_MANUAL_SAVES)
    .concat(autos.slice(MAX_AUTO_SAVES).filter(function (r) { return r.runId !== curRun; }));
  toRemove.forEach(function (r) {
    try { localStorage.removeItem(SAVE_REC_PREFIX + r.id); } catch (e) {}
    list = list.filter(function (x) { return x.id !== r.id; });
  });
  writeSaveIndex(list);
  // 一併刪除已無記錄使用的資料夾實體檔（避免孤兒檔下次同步被匯入復活）
  toRemove.forEach(function (r) {
    if (!list.some(function (x) { return x.fname === r.fname; })) removeFolderFile(r.fname);
  });
  return list;
}

// 儲存空間不足時，逐筆釋放最舊記錄，讓最新存檔有重試機會。
function removeOldestSaveRecord() {
  var list = saveIndex().slice().sort(function (a, b) { return (a.savedAt || 0) - (b.savedAt || 0); });
  if (!list.length) return false;
  var victim = list[0];
  try { localStorage.removeItem(SAVE_REC_PREFIX + victim.id); } catch (e) {}
  var next = saveIndex().filter(function (r) { return r.id !== victim.id; });
  writeSaveIndex(next);
  if (victim.fname && !next.some(function (r) { return r.fname === victim.fname; })) removeFolderFile(victim.fname);
  return true;
}

// 多份完整遊戲快照容易塞滿 localStorage；清理瀏覽器內的副本時不碰目前主存檔，
// 本地資料夾中的實體檔仍保留，之後可重新掃描匯入。
function compactSaveRecordStorage() {
  for (var i = localStorage.length - 1; i >= 0; i--) {
    var key = localStorage.key(i);
    if (key && key !== SAVE_INDEX_KEY && key.indexOf(SAVE_REC_PREFIX) === 0) {
      try { localStorage.removeItem(key); } catch (e) {}
    }
  }
  try { localStorage.removeItem(SAVE_INDEX_KEY); } catch (e2) {}
}

// 先正常寫入；失敗時清理並逐筆刪除最舊記錄後重試。
function setSaveStorage(key, json) {
  try {
    localStorage.setItem(key, json);
    return true;
  } catch (e) {
    pruneSaveRecords();
    try {
      localStorage.setItem(key, json);
      return true;
    } catch (e2) {
      compactSaveRecordStorage();
      try {
        localStorage.setItem(key, json);
        return true;
      } catch (eCompact) {}
      var attempts = saveIndex().length;
      for (var i = 0; i < attempts; i++) {
        if (!removeOldestSaveRecord()) break;
        try {
          localStorage.setItem(key, json);
          return true;
        } catch (e3) {}
      }
      return false;
    }
  }
}

// 寫入/更新一筆存檔記錄，並依上限修剪最舊的記錄。
function putSaveRecord(rec, json) {
  var list = saveIndex();
  var found = false;
  for (var i = 0; i < list.length; i++) if (list[i].id === rec.id) { list[i] = rec; found = true; break; }
  if (!found) list.unshift(rec);
  list = pruneSaveRecords(list);
  writeSaveIndex(list);
  if (!setSaveStorage(SAVE_REC_PREFIX + rec.id, json)) return false;
  // 寫入過程可能清掉最舊索引，確保剛成功的記錄仍保留在清單中。
  list = saveIndex();
  if (!list.some(function (r) { return r.id === rec.id; })) list.unshift(rec);
  writeSaveIndex(list);
  return true;
}
function saveRecMeta(kind, id, fname) {
  return {
    id: id, kind: kind, runId: G.runId || 1, savedAt: Date.now(), fname: fname,
    level: G.player.level, stage: (G.stage && G.stage.current) || 1,
    zone: (G.stage && G.stage.zone) || 'desert'
  };
}

function saveGame(opts) {
  if (_saveSuppressed) return;
  try {
    G.savedAt = Date.now();
    var json = JSON.stringify(G);
    var primarySaved = setSaveStorage(SAVE_KEY, json);
    // 即時自動存檔記錄（每局固定同一個檔，特別標注）
    var runId = G.runId || 1;
    var autoRec = saveRecMeta('auto', 'auto_run' + runId, 'IC_autosave_run' + runId + '.json');
    var recordSaved = putSaveRecord(autoRec, json);
    if (recordSaved) {
      if (!(opts && opts.skipFolderSync)) syncSaveFolder(); // 已連接存檔資料夾時，順帶寫出檔案（靜默）
    } else if (_saveDir) {
      // localStorage 配額不足時，將自動存檔直接落地本地資料夾，索引只保留 metadata。
      writeManualSaveToFolder(autoRec, json).catch(function () {});
    }
    // 主存檔是防回檔的必要資料；歷史自動存檔副本寫不進去時，不應覆蓋主存檔成功。
    return primarySaved;
  } catch (e) { /* 儲存空間滿或隱私模式 */ return false; }
}

// 手動「立即存檔」：另存一筆記錄；回傳記錄（失敗 null）
function manualSave(label, opts) {
  opts = opts || {};
  saveGame({ skipFolderSync: !!opts.skipFolderSync }); // 目前遊戲存檔點同步更新
  G.savedAt = Date.now();
  var id = 'm' + Date.now().toString(36) + ri(100, 999);
  var prefix = label ? String(label).replace(/[^a-z0-9_-]+/ig, '_') : 'manual';
  var rec = saveRecMeta('manual', id, 'IC_' + prefix + '_' + saveStamp(Date.now()) + '.json');
  var manualJson = JSON.stringify(G);
  // 已連接本地資料夾時，避免先嘗試寫入完整 localStorage 快照而清掉既有 metadata。
  if (opts.allowFolderOnly && opts.skipFolderSync && _saveDir) {
    rec._folderOnly = true;
    rec._folderJson = manualJson;
    return rec;
  }
  if (!putSaveRecord(rec, manualJson)) {
    if (opts.allowFolderOnly && _saveDir) {
      rec._folderOnly = true;
      rec._folderJson = manualJson;
      return rec;
    }
    return null;
  }
  if (!opts.skipFolderSync) syncSaveFolder(); // 已連接存檔資料夾時，順帶寫出檔案（靜默）
  return rec;
}

// 刪除存檔記錄（一併刪除已無其他記錄使用的資料夾實體檔）
function deleteSaveRecord(id) {
  var rec = null;
  saveIndex().forEach(function (x) { if (x.id === id) rec = x; });
  try { localStorage.removeItem(SAVE_REC_PREFIX + id); } catch (e) {}
  var list = saveIndex().filter(function (x) { return x.id !== id; });
  try { localStorage.setItem(SAVE_INDEX_KEY, JSON.stringify(list)); } catch (e) {
    compactSaveRecordStorage();
    try { localStorage.setItem(SAVE_INDEX_KEY, JSON.stringify(list)); } catch (e2) {}
  }
  if (rec && rec.fname && !list.some(function (x) { return x.fname === rec.fname; })) {
    removeFolderFile(rec.fname);
  }
}

// 依檔名去重：清理「自匯入」bug 產生的同檔名複本，每檔名保留 savedAt 最新一筆；回傳清掉筆數
function dedupeSaveIndex() {
  var list = saveIndex();
  var bestByName = {};
  list.forEach(function (r) {
    var cur = bestByName[r.fname];
    if (!cur || (r.savedAt || 0) > (cur.savedAt || 0)) bestByName[r.fname] = r;
  });
  var keep = [], removed = 0;
  list.forEach(function (r) {
    if (bestByName[r.fname] === r) {
      keep.push(r); // 每檔名僅保留最新一筆（複本共用同一實體檔，不刪資料夾檔）
    } else {
      try { localStorage.removeItem(SAVE_REC_PREFIX + r.id); } catch (e) {}
      removed++;
    }
  });
  if (removed > 0) writeSaveIndex(keep);
  return removed;
}


function findSaveRecord(id) {
  var found = null;
  saveIndex().forEach(function (r) { if (r.id === id) found = r; });
  return found;
}

function readFolderSaveRecord(rec) {
  if (!_saveDir || !rec || !rec.fname) return Promise.reject(new Error('尚未連接存檔資料夾'));
  return _saveDir.getFileHandle(rec.fname, { create: false })
    .then(function (fh) { return fh.getFile(); })
    .then(readSaveFilePayloadV2);
}

function applyLoadedSaveRaw(raw) {
  try {
    var d = JSON.parse(raw);
    if (!d || d.version !== 1) return STR(1989);
  } catch (e) { return STR(1989); }
  saveGame(); // 目前進度先寫入本局的自動存檔
  _saveSuppressed = true; // 防止 beforeunload 把舊狀態蓋回去
  if (!setSaveStorage(SAVE_KEY, raw)) return STR(1990);
  location.reload();
  return null;
}

// 讀取存檔記錄（覆蓋目前遊戲並重新整理）；本地資料夾存檔回傳 Promise
function loadSaveRecord(id) {
  var rec = findSaveRecord(id);
  var raw = localStorage.getItem(SAVE_REC_PREFIX + id);
  if (raw) return applyLoadedSaveRaw(raw);
  if (rec && rec.folderOnly && _saveDir) {
    return readFolderSaveRecord(rec).then(function (text) { return applyLoadedSaveRaw(text); })
      .catch(function (e) { return STR(1991, (e && e.message ? e.message : e)); });
  }
  return STR(1992);
}

function loadGame() {
  try {
    var raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    var data = JSON.parse(raw);
    if (!data || data.version !== 1) return null;
    return migrateSave(data);
  } catch (e) { return null; }
}

// 以預設狀態為底，深補缺漏欄位（存檔向前相容）
/* ONE-TIME MIGRATION：重編品質前先轉換所有裝備與品質設定，必須早於補預設／裝備正規化。
   用物件身分去重，同一件裝備可能同時由 equipment 與 equipmentSets 引用。 */
function migrateEquipmentRarityOrder(data) {
  if (data.equipmentRarityVersion === 2) return;
  var ids = [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 8];
  var visited = new Set();
  function remap(r) { return Number.isInteger(r) && r >= 0 && r < ids.length ? ids[r] : r; }
  function indexed(values, fallback) {
    var out = RARITIES.map(function () { return fallback; });
    values.forEach(function (v, i) { if (i < ids.length) out[ids[i]] = v; });
    return out;
  }
  function visit(obj) {
    if (!obj || typeof obj !== 'object' || visited.has(obj)) return;
    visited.add(obj);
    if (obj.kind !== 'gem' && obj.rarity !== undefined) obj.rarity = remap(obj.rarity);
    if (obj.maxRarity !== undefined) obj.maxRarity = obj.maxRarity === 11 ? 11 : remap(obj.maxRarity);
    if (Array.isArray(obj.qualities)) obj.qualities = indexed(obj.qualities, false);
    if (Array.isArray(obj.actions) && obj.actions.every(function (a) { return a === 'keep' || a === 'salvage' || a === 'synth'; })) {
      obj.actions = indexed(obj.actions, 'keep');
    }
    Object.keys(obj).forEach(function (key) { visit(obj[key]); });
  }
  visit(data);
  var f = data.forge;
  if (f) {
    f.quality = remap(f.quality);
    if (Number.isInteger(f.seenRarity)) f.seenRarity = divineForgeBaseRarity(remap(f.seenRarity));
  }
  data.equipmentRarityVersion = 2;
}
function migrateSave(data) {
  /* 存檔格式版本（js/save-schema.js）：必須在任何修改之前取得——newGameState 帶著目前版本，
     mergeDefaults 一補，舊存檔看起來就跟新的一樣。
     存檔比遊戲新：拒絕載入（丟例外）。開機時 js/save_origin.js 已經攔下並說明；
     這裡是最後一道防線——讀進來再被自動存檔寫回，等於用舊程式毀掉新版本的進度。 */
  var fromSchema = (typeof saveSchemaOf === 'function') ? saveSchemaOf(data) : 0;
  if (typeof saveSchemaTooNew === 'function' && saveSchemaTooNew(data)) {
    var tooNew = new Error(STR(2530, fromSchema, SAVE_SCHEMA_VERSION));
    tooNew.code = 'SAVE_SCHEMA_TOO_NEW';
    throw tooNew;
  }
  migrateEquipmentRarityOrder(data);
  // 技能熟練度遷移旗標（2026-07-30 改制）：需在 mergeDefaults 前判斷（merge 會補 skillMastery 預設）。
  var hadSkillPointBudget = !!(data.player && data.player.skillPointBudget !== undefined);
  var hadSkillMastery = !!(data.player && data.player.skillMastery && typeof data.player.skillMastery === 'object');
  var hadZone = data.stage && data.stage.zone !== undefined; // 需在 mergeDefaults 前判斷
  var hadForgeUnlockNotice = !!(data.forge && data.forge.unlockNotified);
  var hadDivineForgeV2 = !!(data.forge && data.forge.version === 2);
  var hadSalvageSlots = !!(data.factory && data.factory.salvageSlots !== undefined);
  // 熔爐合併改版旗標：需在 mergeDefaults 前判斷（merge 會補 noticeShown/tabSeen 預設 true）。
  // 合併前的存檔（含外服舊熔爐玩家）→ 載入後顯示改版公告彈窗＋熔爐頁籤閃爍。
  var hadForgeRebuildNotice = !!(data.newForge && data.newForge.noticeShown !== undefined);
  // 三套裝備遷移旗標：須在 mergeDefaults 前判斷（否則 mergeDefaults 會補上空的 equipmentSets 使舊存檔誤判）
  var hadEquipmentSets = Array.isArray(data.equipmentSets) && data.equipmentSets.length > 0;
  /* 裝載欄上限下修的一次性遷移旗標：須在 mergeDefaults 前判斷。
     newGameState() 已預帶 loadoutCapClampV1: true，merge 會把它補進舊存檔，
     補完再判斷就永遠是 true、遷移一次也不會跑。 */
  var hadLoadoutCapClampV1 = !!(data.loadoutCapClampV1);
  /* 舊版技能移除遷移旗標：同樣須在 mergeDefaults 前判斷（newGameState 預帶 true）。 */
  var hadLegacySkillRemovalV1 = !!(data.legacySkillRemovalV1);
  var hadPowerThreatV1 = !!data.powerThreatV1;
  var hadTaskInsertChestRelicV1 = !!data.taskInsertChestRelicV1;   // 任務插入遷移旗標：同樣須在 mergeDefaults 前判斷
  var hadFieldBiomesV2 = !!data.fieldBiomesV2;
  var originalEquipment = (data.equipment && typeof data.equipment === 'object') ? data.equipment : null; // 保留真正裝備參照
  var def = newGameState();
  // 新局贈送的兩項投資不屬於存檔缺項預設；退到零級／刪項後不能復活。
  def.player.skills2 = { levels: {} };
  // 帳號初始獎勵不是缺項預設：舊檔不補發，讀檔保留原本到期時間。
  def.player.angelAfterglowUntil = 0;
  
  mergeDefaults(data, def);
  var angelUntil = Number(data.player.angelAfterglowUntil);
  data.player.angelAfterglowUntil = isFinite(angelUntil) && angelUntil > 0 ? angelUntil : 0;
  /* 地圖改名相容（2026-08-07）：
     舊版識別碼是 plains → 現在的 desert、desert → 現在的 Icefield。
     第二個名稱重用造成 key 碰撞，不能直接把舊 desert 當成新 desert；
     只要看到舊 plains，就把兩張舊圖按原順序搬到新 key。此段冪等：
     遷移後會刪除 plains，之後重複讀檔不會再次搬移。 */
  var legacyZoneProgress = data.zoneProgress;
  var hasLegacyZoneRename = !!(legacyZoneProgress &&
    Object.prototype.hasOwnProperty.call(legacyZoneProgress, 'plains'));
  if (hasLegacyZoneRename || (data.stage && data.stage.zone === 'plains')) {
    var cloneZoneProgress = function (source) {
      if (!source || typeof source !== 'object') return null;
      return {
        current: Math.max(1, Math.floor(Number(source.current) || 1)),
        best: Math.max(1, Math.floor(Number(source.best) || 1)),
        cleared: Math.max(0, Math.floor(Number(source.cleared) || 0))
      };
    };
    var mergeZoneProgressMax = function (left, right) {
      var a = cloneZoneProgress(left) || { current: 1, best: 1, cleared: 0 };
      var b = cloneZoneProgress(right);
      if (!b) return a;
      return {
        current: Math.max(a.current, b.current),
        best: Math.max(a.best, b.best),
        cleared: Math.max(a.cleared, b.cleared)
      };
    };
    var oldPlainsProgress = cloneZoneProgress(legacyZoneProgress.plains);
    var oldDesertProgress = cloneZoneProgress(legacyZoneProgress.desert);
    if (oldPlainsProgress) data.zoneProgress.desert = oldPlainsProgress;
    if (oldDesertProgress) {
      data.zoneProgress.Icefield = mergeZoneProgressMax(data.zoneProgress.Icefield, oldDesertProgress);
    }
    delete data.zoneProgress.plains;
    if (data.stage && data.stage.zone === 'plains') data.stage.zone = 'desert';
    else if (data.stage && data.stage.zone === 'desert') data.stage.zone = 'Icefield';
  }
  // 輸送帶改為固定 20,000 件；舊存檔超出的尾端項目直接丟棄，避免載入後仍保留巨型積壓。
  var conveyorLimit = typeof CONVEYOR_CAP === 'number' ? CONVEYOR_CAP : 20000;
  if (data.factory && Array.isArray(data.factory.conveyor) && data.factory.conveyor.length > conveyorLimit) {
    data.factory.conveyor.length = conveyorLimit;
  }
  // 移除已淘汰的零件；舊存檔中的零件按既有零件回收規則返還碎片。
  if (data.factory && Array.isArray(data.factory.parts)) {
    var deprecatedPartKeys = {
      essenceCoil: true, gemSieve: true, gemPurifier: true,
      bookScavenger: true, duplicator: true, prospector: true,
      luckCore: true, rerollModule: true
    };
    var removedPartIds = {};
    var deprecatedPartScrap = 0;
    var keptParts = [];
    data.factory.parts.forEach(function (part) {
      if (part && typeof PART_KEY_MIGRATIONS === 'object' && PART_KEY_MIGRATIONS[part.key]) {
        part.key = PART_KEY_MIGRATIONS[part.key];
      }
      if (part && deprecatedPartKeys[part.key]) {
        removedPartIds[part.id] = true;
        deprecatedPartScrap += Math.max(0, Math.floor(Number(part.tier) || 1) * 2);
      } else {
        // 零件的 val／name 可由 key+階級推導 → 丟棄凍結值（partValue／partName，冪等）
        if (typeof ensurePartSource === 'function') ensurePartSource(part);
        keptParts.push(part);
      }
    });
    data.factory.parts = keptParts;
    if (deprecatedPartScrap) {
      data.player.scrap = Math.max(0, Math.floor(Number(data.player.scrap) || 0)) + deprecatedPartScrap;
    }
    if (data.factory.installed) {
      Object.keys(data.factory.installed).forEach(function (node) {
        data.factory.installed[node] = (data.factory.installed[node] || []).filter(function (id) {
          return !removedPartIds[id];
        });
      });
    }
  }
  // 零件改名／刪除後，同步清除舊存檔中的全域等級鍵。
  if (data.factory && typeof ensurePartLevels === 'function') ensurePartLevels(data.factory);
  if (!hadSalvageSlots) {
    var legacySalvageInstalled = data.factory && data.factory.installed && data.factory.installed.salvage;
    data.factory.salvageSlots = clamp(Math.max(SALVAGE_SLOT_LEGACY_DEFAULT, (legacySalvageInstalled || []).length), SALVAGE_SLOT_INITIAL, SALVAGE_SLOT_MAX);
  } else {
    data.factory.salvageSlots = clamp(Math.floor(Number(data.factory.salvageSlots) || SALVAGE_SLOT_INITIAL), SALVAGE_SLOT_INITIAL, SALVAGE_SLOT_MAX);
  }
  data.player.ancientEssence = Math.max(0, Math.floor(Number(data.player.ancientEssence) || 0));
  // 符文庫存（2026-10-06 符文真言）：舊存檔由 mergeDefaults 補空表；這裡只做防呆，數量整理成非負整數
  if (!data.player.runes || typeof data.player.runes !== 'object' || Array.isArray(data.player.runes)) data.player.runes = {};
  Object.keys(data.player.runes).forEach(function (rk) {
    var rn = Math.max(0, Math.floor(Number(data.player.runes[rk]) || 0));
    if (rn > 0) data.player.runes[rk] = rn; else delete data.player.runes[rk];
  });
  // 寶石共鳴（js/gem_resonance.js）：舊存檔由 mergeDefaults 補空表；這裡整理孔位與寶石，
  // 配置表改動後超出容量／低於最低階的寶石退回庫存（不白白消失），未知種類或編號丟掉。
  if (typeof resonanceValidHole === 'function') {
  var resHoles = {};
  var resSrc = data.player.resonance && data.player.resonance.holes;
  if (resSrc && typeof resSrc === 'object' && !Array.isArray(resSrc)) {
    Object.keys(resSrc).forEach(function (hk) {
      var hp = hk.split(':');
      var hr = Number(hp[0]), hh = Number(hp[1]);
      if (hp.length !== 2 || !resonanceValidHole(hr, hh)) return;
      var raw = resSrc[hk] || {};
      var kept = [];
      (Array.isArray(raw.gems) ? raw.gems : []).forEach(function (g) {
        var gl = Math.floor(Number(g && g.level));
        if (!g || !GEM_TYPES[g.type] || !(gl >= 1 && gl <= GEM_FORGE_MAX_LEVEL)) return;
        if (kept.length < resonanceHoleCap(hr, hh) && gl >= resonanceHoleMinLevel(hr, hh) && resonanceTypeAllowed(hr, g.type)) {
          kept.push({ type: g.type, level: gl });
        } else {
          var inv = data.player.gems[g.type] || (data.player.gems[g.type] = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });
          inv[gl] = (inv[gl] || 0) + 1;
        }
      });
      var hl = Math.min(resonanceMaxHoleLevel(), Math.max(0, Math.floor(Number(raw.lv) || 0)));
      if (kept.length || hl) resHoles[hk] = { gems: kept, lv: hl };
    });
  }
  data.player.resonance = { holes: resHoles };
  }
  // 資訊已解鎖的符文真言（js/runeword.js §2）：{ 真言id: 1 }。舊存檔沒有這欄；已刪除的真言 id 丟掉，
  // 下面逐件整理裝備時，目前已成形的再補記進來（記錄功能上線前就成形的不必重鑲）
  var rwSeen = {};
  if (data.player.runewordSeen && typeof data.player.runewordSeen === 'object' && !Array.isArray(data.player.runewordSeen)) {
    Object.keys(data.player.runewordSeen).forEach(function (wk) {
      if (data.player.runewordSeen[wk] && RUNEWORD_BY_ID[wk]) rwSeen[wk] = 1;
    });
  }
  data.player.runewordSeen = rwSeen;
  // 舊存檔依最高已通關封魔塔樓層補記；已解鎖項目不因表定門檻調高而撤銷。
  if (typeof rwSeenFromTower === 'function') rwSeenFromTower(rwSeen, data.tower && data.tower.highest);
  data.player.soulOrigin = Math.max(0, Math.floor(Number(data.player.soulOrigin) || 0));
  // 逐件裝備整理：
  // 1) 太古機制改版（2026-07-23）：洗煉不再使用太古精華，載入時清除殘留欄位。
  // 2) 武器改造（2026-07-23）：舊存檔武器補 weaponType 與 weaponAbility 預留欄位
  //    （ensureWeaponMeta → js/data.js）。預設補單手劍（僅主手）；「裝在副手欄」的舊武器
  //    改補單手匕首（唯一可雙持類型），保持原裝備位置合法。
  // 3) 裝備數值存檔改造（2026-08-01）：舊存檔的凍結數值換算為可重算的來源值——
  //    詞條 val → roll（強度值）、傳奇特效丟掉 val（由 key+稀有度推導）、
  //    神鑄特效 val → roll、附魔 val → gemLv（附魔當下的寶石等級）；
  //    之後數值一律由參數表／公式當場算出（normalizeItemValueSources → js/formula.js §6）。
  //    冪等、無旗標：已是新格式即為 no-op，所以不是一次性遷移，
  //    屬於「讓舊格式讀得進來的結構相容處理」（分類見 ONE_TIME_MIGRATIONS.md）。
  var fixLoadedItem = function (it, slotKey) {
    if (!it || typeof it !== 'object') return;
    delete it.useAncientEssence;
    // 低於目前品質門檻或已下架的裝備傳奇特效，讀取時整條移除（冪等）。
    if (it.passive && (!(it.rarity >= PASSIVE_MIN_RARITY) || (typeof PASSIVE_POOL !== 'undefined' && !PASSIVE_POOL[it.passive.key]))) delete it.passive;
    if (it.imprint && it.imprint.passive && !(it.rarity >= PASSIVE_MIN_RARITY)) delete it.imprint.passive;
    if (typeof ensureWeaponMeta === 'function') {
      ensureWeaponMeta(it, slotKey === 'weapon2' ? 'dagger1h' : undefined);
    }
    if (typeof normalizeItemValueSources === 'function') normalizeItemValueSources(it);
    // 雙手改造（2026-08-05）：既有雙手武器補詞條 +1 與鑲孔 ×1.75（冪等，只補不刪）
    if (typeof normalizeTwoHandItemCounts === 'function') normalizeTwoHandItemCounts(it);
    // 符文孔（js/runeword.js）：整理成「符文 id 或 null」的陣列，超過孔數上限的部分截掉；
    // 早期版本把符文放在寶石鑲孔（{ rune }），一併搬進符文孔（冪等）
    if (it.runes !== undefined) {
      if (!Array.isArray(it.runes)) delete it.runes;
      else {
        it.runes = it.runes.slice(0, RUNE_SETTINGS.maxSlots).map(function (r) { return (typeof r === 'string' && RUNE_BY_ID[r]) ? r : null; });
        if (!it.runes.some(Boolean)) delete it.runes;
      }
    }
    if (typeof rwMigrateSocketRunes === 'function') rwMigrateSocketRunes(it);
    if (typeof rwSeenFromItem === 'function') rwSeenFromItem(rwSeen, it);
  };
  Object.keys(data.equipment || {}).forEach(function (slot) { fixLoadedItem(data.equipment[slot], slot); });
  Object.keys(data.equipmentSets || {}).forEach(function (setKey) {
    var set = data.equipmentSets[setKey];
    if (set) Object.keys(set).forEach(function (slot) { fixLoadedItem(set[slot], slot); });
  });
  [
    data.inventory,
    data.factory && data.factory.conveyor,
    data.factory && data.factory.synthBuffer,
    data.forge && data.forge.slots
  ].forEach(function (items) {
    // 注意：不可直接 items.forEach(fixLoadedItem)——forEach 第二參數是索引，會誤當 slotKey
    if (Array.isArray(items)) items.forEach(function (it) { fixLoadedItem(it); });
  });
  if (typeof newForgeAllQueuedItems === 'function') {
    newForgeAllQueuedItems(data).forEach(function (it) { fixLoadedItem(it); });
  } else if (data.newForge && Array.isArray(data.newForge.furnaces)) {
    data.newForge.furnaces.forEach(function (fu) {
      if (!fu) return;
      if (Array.isArray(fu.queue)) fu.queue.forEach(function (it) { fixLoadedItem(it); });
      if (Array.isArray(fu.belt)) fu.belt.forEach(function (it) { fixLoadedItem(it); });
    });
  }
  if (!hadDivineForgeV2 && data.forge) delete data.forge.version;
  if (typeof forgeMigrateState === 'function') forgeMigrateState(data, true);
  // 神鑄鑄造記錄只是暫存：重新載入（網頁刷新）就清空，不跨次保留
  if (data.forge) data.forge.log = [];
  if (data.settings) delete data.settings.useAncientEssence;
  // 神鑄永久開放相容：舊存檔只有 unlockNotified，合併預設後補回永久解鎖旗標。
  if (hadForgeUnlockNotice && data.forge) data.forge.unlocked = true;
  // 轉生欄位相容：舊存檔視為 0 轉；等級上限為 MAX_LEVEL（超過者夾回）。
  data.player.reincarnations = clamp(data.player.reincarnations || 0, 0, REINCARNATION_MAX);
  var curZ = data.stage && data.stage.zone;
  var hasGodProgress = (curZ === 'god_battlefield' || curZ === 'god_chaos' || curZ === 'god_sanctuary') ||
    (data.zoneProgress && (data.zoneProgress.god_battlefield || data.zoneProgress.god_chaos || data.zoneProgress.god_sanctuary));
  if (data.player.reincarnations === 10 && hasGodProgress) {
    data.player.reincarnations = 11;
  }
  // 十圖改版：已經走到後圖的舊玩家補通關插入的前圖，不讓既有進度反向鎖住。
  if (!hadFieldBiomesV2) {
    var reachedOld = ['swamp','undead_mountains','god_battlefield','god_chaos','god_sanctuary'];
    reachedOld.forEach(function (key) {
      var zp=data.zoneProgress[key];
      if (curZ!==key && !(zp && (Number(zp.best)>1 || Number(zp.cleared)>0))) return;
      var added=key==='swamp'?['mist_forest','lava_mountain']:['mist_forest','lava_mountain','thunder_peak'];
      added.forEach(function (z) { var cap=zoneMaxStage(z);data.zoneProgress[z]={current:cap,best:cap,cleared:cap}; });
    });
    data.fieldBiomesV2=true;
  }
  // 關卡改造：先保留夾限前的真實通關量，再限制各地圖上限。
  Object.keys(ZONES).forEach(function (zoneKey) {
    if (!data.zoneProgress[zoneKey] || typeof data.zoneProgress[zoneKey] !== 'object') {
      data.zoneProgress[zoneKey] = { current: 1, best: 1 };
    }
    var zp = data.zoneProgress[zoneKey];
    var cap = zoneMaxStage(zoneKey);
    var oldBest=Math.max(Number(zp.best)||1,zoneKey===curZ?Number(data.stage.best)||1:1);
    zp.best = clamp(Math.floor(Number(zp.best) || 1), 1, cap);
    zp.current = clamp(Math.floor(Number(zp.current) || 1), 1, zp.best);
    /* cleared＝實際通關的最高關（best 在最後一關會被 cap 夾住，分不出有沒有打贏它）。
       舊存檔沒有這欄，用 best-1 回推＝改版前 stageClear 的判定值，任務進度不倒退。 */
    zp.cleared = clamp(Math.max(Math.floor(Number(zp.cleared) || 0), Math.floor(oldBest)-1), 0, cap);
  });
  var savedZoneCleared = function(z) {
    var zp = data.zoneProgress && data.zoneProgress[z];
    if (!zp) return 0;
    var cleared = Math.floor(Number(zp.cleared) || 0);
    var best = Math.floor(Number(zp.best) || 1);
    return Math.max(cleared, best - 1);
  };
  var savedZoneDef = ZONES[data.stage.zone];
  var savedZoneUnlocked = !!savedZoneDef &&
    (!savedZoneDef.reqZone && !savedZoneDef.reqReincarnation ? true :
      (Number(data.zoneProgress[data.stage.zone] && data.zoneProgress[data.stage.zone].best) > 1 ||
        ((!savedZoneDef.reqReincarnation || Number(data.player.reincarnations) >= savedZoneDef.reqReincarnation) &&
         (!savedZoneDef.reqZone || savedZoneCleared(savedZoneDef.reqZone) >= savedZoneDef.reqStage))));
  if (!savedZoneUnlocked) {
    data.stage.zone = 'desert';
    data.stage.current = data.zoneProgress.desert.current;
    data.stage.best = data.zoneProgress.desert.best;
  } else {
    var currentCap = zoneMaxStage(data.stage.zone);
    data.stage.best = clamp(Math.floor(Number(data.stage.best) || 1), 1, currentCap);
    data.stage.current = clamp(Math.floor(Number(data.stage.current) || 1), 1, data.stage.best);
    /* stage 是目前場景的即時值，zoneProgress 那一份可能較舊（只在切場景時同步）；
       cleared 取兩者較大者，舊存檔才不會因為 zoneProgress.best 落後而少算通關數。 */
    var curZp = data.zoneProgress[data.stage.zone] || {};
    data.zoneProgress[data.stage.zone] = {
      current: data.stage.current, best: data.stage.best,
      cleared: clamp(Math.max(Math.floor(Number(curZp.cleared) || 0), data.stage.best - 1), 0, currentCap)
    };
  }
  data.player.reincarnationTalentPoints = Math.max(0, Math.floor(Number(data.player.reincarnationTalentPoints) || 0));
  data.powerThreatV1 = hadPowerThreatV1;
  if (typeof migratePowerSave === 'function') migratePowerSave(data);
  if (!data.player.talents || typeof data.player.talents !== 'object') data.player.talents = { levels: {} };
  if (!data.player.talents.levels || typeof data.player.talents.levels !== 'object') data.player.talents.levels = {};
  // 潛力系統移除：按舊投入退回威能點；刪除欄位後再次讀檔不會重複退點。
  var removedPotentialIds = ['velocityForce', 'lightningOverdrive', 'chronoCollapse', 'absoluteSanctuary',
    'lastStandUndying', 'timeBarrier', 'dualCoreFusion', 'omegaImpact', 'sacredInversion', 'chronosStasis'];
  var removedPotentialLevels = data.player.talents.potentialLevels || {};
  var removedPotentialRefund = 0;
  removedPotentialIds.forEach(function (id) {
    var lv = clamp(Math.floor(Number(removedPotentialLevels[id]) || 0), 0, 10);
    removedPotentialRefund += lv * (lv + 1) / 2;
  });
  ['t3_potential', 't4_potential', 't7_potential', 't10_potential'].forEach(function (id) {
    var lv = clamp(Math.floor(Number(data.player.talents.levels[id]) || 0), 0, 10);
    removedPotentialRefund += lv * (lv + 1) / 2;
    delete data.player.talents.levels[id];
  });
  data.player.reincarnationTalentPoints += removedPotentialRefund;
  // 2026-10-22 威能升級改花金幣：舊存檔剩餘的轉生威能點按 TALENT_POINT_GOLD_COMPAT 折成金幣，
  // 欄位刪除後再次讀檔不會重複折算（冪等，不設旗標）。已投入的威能等級原樣保留。
  data.player.gold = Math.max(0, Number(data.player.gold) || 0) +
    data.player.reincarnationTalentPoints * TALENT_POINT_GOLD_COMPAT;
  delete data.player.reincarnationTalentPoints;
  delete data.player.talents.potentialLevels;
  delete data.player.potentialPoints;
  delete data.player.skillPoints;
  if (typeof talentList === 'function') {
    talentList().forEach(function (entry) {
      data.player.talents.levels[entry.def.id] = clamp(Math.floor(Number(data.player.talents.levels[entry.def.id]) || 0), 0, TALENT_MAX_LEVEL);
    });
  }
  // 2026-07-30 技能熟練度制：技能點不再依角色等級補建（舊 skillPointBudget 於下方轉換為熟練度等級）。
  // 經驗值是目前等級的「剩餘經驗」，不是累積總經驗；讀檔先轉回有限非負數，
  // Worker 在接管 G 後再以當前公式完整結算可能的溢出（見 settlePlayerXp）。
  var savedXp = Number(data.player.xp);
  data.player.xp = Number.isFinite(savedXp) && savedXp >= 0 ? savedXp : 0;
  if (data.player.level > MAX_LEVEL) {
    data.player.level = MAX_LEVEL;
    data.player.xp = 0;
  }
  // 只保留合法投點。配置移除的詞條退回點數，重複讀檔不會重複領取。
  data.player.attributeAllocations = attributePointState(data.player).allocated;
  // 邀請券庫存與舊檔相容；商人會話不寫入存檔。
  if (!data.player.consumables || typeof data.player.consumables !== 'object' || Array.isArray(data.player.consumables)) data.player.consumables = {};
  var invitationCount = Number(data.player.consumables.mystery_invitation);
  data.player.consumables.mystery_invitation = Number.isSafeInteger(invitationCount) && invitationCount > 0 ? invitationCount : 0;
  if (typeof closeMysteryMerchant === 'function') closeMysteryMerchant();
  // 寶石商店等級相容：舊存檔沒有 level 時沿用 Lv.1，並限制在 1~20 級。
  if (data.player && data.player.gemShop) {
    data.player.gemShop.level = clamp(data.player.gemShop.level || 1, 1, GEM_SHOP_MAX_LEVEL);
  }
  // 確保裝備槽位齊全
  if (!data.equipment || typeof data.equipment !== 'object') data.equipment = {};
  SLOT_LIST.forEach(function (s) {
    if (data.equipment[s] === undefined) data.equipment[s] = null;
  });
  // 三套裝備遷移：舊存檔只有單一 equipment → 轉為 [既有, 空, 空]，並重導使用中那套。
  // equipment 與 equipmentSets[active] 序列化後是兩份複本，載入時一律以 sets[active] 為準避免脫鉤。
  (function migrateEquipmentSets() {
    var COUNT = (typeof EQUIP_SET_COUNT === 'number') ? EQUIP_SET_COUNT : 3;
    function ensureSlots(set) {
      if (!set || typeof set !== 'object') set = {};
      SLOT_LIST.forEach(function (s) { if (set[s] === undefined) set[s] = null; });
      return set;
    }
    if (!hadEquipmentSets) {
      // 舊存檔：mergeDefaults 剛補了空的 equipmentSets，但真正的裝備在 originalEquipment → 以它為第一套
      data.equipmentSets = [ensureSlots(originalEquipment || data.equipment)];
      while (data.equipmentSets.length < COUNT) data.equipmentSets.push(ensureSlots(null));
      data.equipActive = 0;
      data.equipView = 0;
    } else {
      for (var i = 0; i < data.equipmentSets.length; i++) data.equipmentSets[i] = ensureSlots(data.equipmentSets[i]);
      while (data.equipmentSets.length < COUNT) data.equipmentSets.push(ensureSlots(null));
      var last = data.equipmentSets.length - 1;
      data.equipActive = clamp(Math.floor(Number(data.equipActive) || 0), 0, last);
      data.equipView = clamp(Math.floor(Number(data.equipView) || 0), 0, last);
      if (!equipmentSetUnlockedAtLevel(data.equipActive, data.player && data.player.level, data.player && data.player.reincarnations)) data.equipActive = 0;
      if (!equipmentSetUnlockedAtLevel(data.equipView, data.player && data.player.level, data.player && data.player.reincarnations)) data.equipView = data.equipActive;
    }
    data.equipment = data.equipmentSets[data.equipActive]; // 重導使用中那套（避免載入後參照脫鉤）
    // 每套自訂名稱：補齊為與套數等長的字串陣列（舊存檔無此欄 → 全空＝用預設）
    if (!Array.isArray(data.equipSetNames)) data.equipSetNames = [];
    for (var ni = 0; ni < data.equipmentSets.length; ni++) {
      data.equipSetNames[ni] = (typeof data.equipSetNames[ni] === 'string') ? data.equipSetNames[ni] : '';
    }
    data.equipSetNames.length = data.equipmentSets.length;
    if (Array.isArray(data.equipmentSets)) {
      data.equipmentSets.forEach(function (set) {
        if (set) Object.keys(set).forEach(function (slot) { fixLoadedItem(set[slot], slot); });
      });
    }
  })();
  // 品質擴充至 8 階：篩選規則陣列補齊（新階預設保留）
  if (data.factory && data.factory.filter && data.factory.filter.actions) {
    while (data.factory.filter.actions.length < RARITIES.length) data.factory.filter.actions.push('keep');
    data.factory.filter.actions = data.factory.filter.actions.map(function (action) {
      return action === 'synth' ? 'keep' : action;
    });
  }
  // 合成節點暫停期間，即使舊存檔曾開啟也不可重新啟動。
  if (data.factory && data.factory.synth) data.factory.synth.enabled = false;
  // 熔爐（正式版）：熔爐清單/佇列淨化＋舊輸送帶滯留裝備併入（newforge.js；未載入時跳過以相容部分測試環境）
  if (typeof sanitizeNewForge === 'function') {
    sanitizeNewForge(data);
    if (!hadForgeRebuildNotice && data.newForge) {
      data.newForge.noticeShown = false; // 合併前存檔：熔爐改版公告未讀
      data.newForge.tabSeen = false;     // 頁籤閃爍至玩家切到熔爐分頁
    }
  }
  // 熔爐寶箱（js/chest.js）：等級／經驗／數量／解鎖旗標淨化
  if (typeof sanitizeChests === 'function') sanitizeChests(data);
  // 舊版寶石（{1..5: 數量}）→ 轉換為隨機種類
  var gemTypeKeys = Object.keys(GEM_TYPES);
  for (var lv = 1; lv <= GEM_MAX_LEVEL; lv++) {
    var n = data.player.gems[lv];
    if (typeof n === 'number') {
      delete data.player.gems[lv];
      for (var i = 0; i < n; i++) {
        var t = gemTypeKeys[Math.floor(Math.random() * gemTypeKeys.length)];
        if (!data.player.gems[t]) data.player.gems[t] = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
        data.player.gems[t][lv] = (data.player.gems[t][lv] || 0) + 1;
      }
    }
  }
  // 戰鬥場景系統：舊存檔進度歸入第一張地圖「荒漠」
  if (!hadZone) {
    data.stage.zone = 'desert';
    data.zoneProgress.desert = {
      current: data.stage.current || 1, best: data.stage.best || 1,
      cleared: Math.max(Number(data.zoneProgress.desert && data.zoneProgress.desert.cleared)||0, (Number(data.stage.best) || 1) - 1)   // 保留前面按舊上限推回的通關量
    };
  }
  /* ---- ONE-TIME MIGRATION: legacySkillRemovalV1（2026-09-29）----
     舊版技能系統（SKILLS 表的物理／魔法／防禦／特殊／被動五類技能、融合技、45 機制族）已整批移除。
     1) 已學等級（player.skills）、人物等級解鎖紀錄（skillUnlocks）、融合技記錄（fusions）全部刪除；
        技能點是「總預算 − 已投入」的推導制，等級刪除即自動全額退還，不需另外發點。
     2) 裝載欄只留新版技能群組（'sg:'）；舊技能一律卸下，
        其餘格位保持不動（空格允許，由 unequip 慣例在尾端壓實）。
     3) 融合專用資源魔法卷軸（magicScroll）一併刪除。
     4) 主線任務：移除兩個以舊技能為目標的任務（原索引 6、16），已領取進度依此平移，
        玩家不會因為清單縮短而重複領到後面的任務。
     以上除任務索引外皆為冪等的欄位刪除；索引平移與公告以 legacySkillRemovalV1 旗標只做一次。
     公告內容交給 Worker 組字（可用技能點只有 Worker 算得出來）。 */
  var legacyStats = { skills: 0, fusions: 0, equipped: 0, scrolls: 0 };
  if (data.player.skills && typeof data.player.skills === 'object') {
    for (var legacyId in data.player.skills) {
      if ((Number(data.player.skills[legacyId]) || 0) > 0) legacyStats.skills++;
    }
  }
  if (Array.isArray(data.player.fusions)) legacyStats.fusions = data.player.fusions.length;
  legacyStats.scrolls = Math.max(0, Math.floor(Number(data.player.magicScroll) || 0));
  if (Array.isArray(data.player.loadout)) {
    data.player.loadout = data.player.loadout.map(function (loId) {
      if (typeof loId === 'string' && loId.indexOf('sg:') === 0) return loId;
      if (loId) legacyStats.equipped++;
      return null;
    });
    while (data.player.loadout.length > 0 && !data.player.loadout[data.player.loadout.length - 1]) {
      data.player.loadout.pop();
    }
  } else {
    data.player.loadout = [];
  }
  delete data.player.skills;
  delete data.player.skillUnlocks;
  delete data.player.fusions;
  delete data.player.magicScroll;
  if (!hadLegacySkillRemovalV1) {
    if (data.taskState && typeof data.taskState === 'object') {
      var legacyTaskIdx = Math.max(0, Math.floor(Number(data.taskState.idx) || 0));
      data.taskState.idx = legacyTaskIdx - (legacyTaskIdx > 6 ? 1 : 0) - (legacyTaskIdx > 16 ? 1 : 0);
    }
    if (legacyStats.skills || legacyStats.fusions || legacyStats.equipped || legacyStats.scrolls) {
      data._legacySkillRemoval = legacyStats;
    }
  }
  data.legacySkillRemovalV1 = true;
  /* ONE-TIME MIGRATION: loadoutCapClampV1
     裝載欄上限由參數表「1-成長經驗／技能裝載欄」param c 下修（20 → 10），
     舊存檔可能裝著超過現行上限的技能。裝備時的檢查只擋「再裝上去」，不會回頭裁切，
     所以超額的格子會一直掛著生效。這裡在讀檔時裁掉，保留排在前面的格子。

     只卸下、不動技能本身：等級、學習狀態、熟練度都不變，玩家可以自己重排。
     必須排在上面融合素材清出之後——先裁再清會讓格數少於上限。
     旗標式而非冪等：裁切後長度就合法了，重跑本來就是 no-op；但玩家之後
     「等級不足卻手動排了較多格」的狀況不該被讀檔一再修剪，所以只做一次。 */
  if (!hadLoadoutCapClampV1 && Array.isArray(data.player.loadout)) {
    var loCap = loadoutSizeFor(data.player.level, data.player.reincarnations);
    if (data.player.loadout.length > loCap) {
      var loDropped = data.player.loadout.length - loCap;
      data.player.loadout = data.player.loadout.slice(0, loCap);
      data._loadoutCapClampNotice = STR(1993, loCap, loDropped);
    }
  }
  data.loadoutCapClampV1 = true;
  // 保留歷史 skillPointBudget → 熟練度遷移；不再建立任何技能點欄位。
  var spBase = 3; // 舊版預算轉熟練度的固定歷史基數
  if (!data.player.skillMastery || typeof data.player.skillMastery !== 'object') data.player.skillMastery = { level: 0, xp: 0 };
  var mgMastery = data.player.skillMastery;
  if (!hadSkillMastery) mgMastery.level = 0;
  mgMastery.level = Math.max(0, Math.min(SKILL_MASTERY_MAX_LEVEL, Math.floor(Number(mgMastery.level) || 0)));
  mgMastery.xp = Math.max(0, Math.floor(Number(mgMastery.xp) || 0));
  if (!hadSkillMastery && hadSkillPointBudget) {
    var mgOldBudget = Math.max(0, Math.floor(Number(data.player.skillPointBudget) || 0));
    mgMastery.level = Math.max(0, Math.min(SKILL_MASTERY_MAX_LEVEL, mgOldBudget - spBase));
    mgMastery.xp = 0;
  }
  delete data._skillPointRepairNotice;
  delete data.player.skillPointBudget; // 改制後不再使用（新點數權威 = skillMastery）
  /* ---- 新版技能群組（skills2）結構常態化（2026-08-13，冪等）----
     等級一律整數並夾在 0..SG_TIER_MAX_LV；陣列長度補齊至階數；
     「前一階至少 Lv.1 才解鎖下一階」的門檻在讀檔時重新落實（手改存檔／未來調表防護）。
     未知群組 id 保留不動（表改名時不吃資料）；未知群組先卸下，未學習項目在格式遷移後統一卸下。 */
  if (data.player.skills2 && data.player.skills2.levels && typeof SKILLS2 !== 'undefined') {
    var sgLevels = data.player.skills2.levels;
    for (var sgGid in sgLevels) {
      var sgDef2 = SKILLS2[sgGid];
      if (!sgDef2 || !Array.isArray(sgLevels[sgGid])) continue;
      var sgArr = sgLevels[sgGid];
      var sgMax = (typeof SG_TIER_MAX_LV === 'number') ? SG_TIER_MAX_LV : 10;
      for (var sgI = 0; sgI < sgDef2.tiers.length; sgI++) {
        var sgV = Math.floor(Number(sgArr[sgI]) || 0);
        if (!isFinite(sgV)) sgV = 0;
        sgArr[sgI] = Math.max(0, Math.min(sgMax, sgV));
      }
      sgArr.length = sgDef2.tiers.length;
      for (sgI = 1; sgI < sgDef2.tiers.length; sgI++) if (sgArr[sgI - 1] < 1) sgArr[sgI] = 0;
    }
    if (Array.isArray(data.player.loadout)) {
      data.player.loadout = data.player.loadout.filter(function (loId) {
        if (typeof loId !== 'string' || loId.indexOf('sg:') !== 0) return true;
        /* 主動型被動（反擊）同樣佔裝載欄（裝上才生效），故與主動群組一視同仁，
           只清掉指向未知群組的鍵。 */
        return !!SKILLS2[loId.slice(3)];
      });
    }
  }
  /* ---- 超神進化（第 8 階；2026-08-19，冪等）----
     結構：G.player.skills2.ult = { <群組id>: { pick: 選項索引, lv: 等級 } }。
     舊存檔沒有這個欄位＝還沒選過，不需要 migration（不建欄位，維持存檔精簡）。
     這裡只做防呆：未知群組、選項索引越界、等級非法一律整筆刪除
     （選項索引越界代表表格改過，留著會讓 UI 指向不存在的效果）。
     ⚠️ 「普通階各至少一級」是生效條件而非存檔條件：退到零級會讓終極暫時失效，
     等級與選擇一律保留，重新學會就恢復（規則同各階的解鎖門檻）。 */
  if (data.player.skills2 && data.player.skills2.ult && typeof SKILLS2 !== 'undefined') {
    var sgUltMap = data.player.skills2.ult;
    if (typeof sgUltMap !== 'object') delete data.player.skills2.ult;
    else {
      var sgUltMax = (typeof SG_TIER_MAX_LV === 'number') ? SG_TIER_MAX_LV : 10;
      for (var sgUltGid in sgUltMap) {
        var sgUltDef = SKILLS2[sgUltGid];
        var sgUltList = (sgUltDef && Object.prototype.toString.call(sgUltDef.ult) === '[object Array]')
          ? sgUltDef.ult : null;
        var sgUltRec = sgUltMap[sgUltGid];
        if (!sgUltList || !sgUltRec || typeof sgUltRec !== 'object') { delete sgUltMap[sgUltGid]; continue; }
        var sgUltPick = Math.floor(Number(sgUltRec.pick));
        var sgUltLv = Math.floor(Number(sgUltRec.lv) || 0);
        if (!(sgUltPick >= 0 && sgUltPick < sgUltList.length) || !isFinite(sgUltLv) || sgUltLv < 1) {
          delete sgUltMap[sgUltGid];
          continue;
        }
        sgUltMap[sgUltGid] = { pick: sgUltPick, lv: Math.min(sgUltMax, sgUltLv) };
      }
    }
  }
  /* ---- 融合寶石「融合次數」改為世代制（2026-07-09 修正）----
     舊定義 fusions = 融合事件總數（兩顆融合1次的再融合 → 3，玩家預期 2）。
     新定義 fusions = 世代（max+1），另補 leaves = 素材 5 階總數（拆解成本用）。
     以「有無 leaves 欄位」判斷是否已遷移（逐顆冪等，不需全域旗標）：
       leaves = 舊 fusions + 1（舊定義下事件數 n → 葉子 n+1，成本不變）
       fusions = ⌈log2(leaves)⌉（以平衡樹回推世代；1→1、3→2 符合玩家實例） */
  var fixFusedGem = function (fg) {
    /* 屬性數值改存「5 階等值倍率」（2026-08-01 裝備數值存檔改造）：val → mult，冪等
       （ensureFusedGemSource → js/formula.js §8）。之後寶石 base／曲線調整會等比套用，
       不再需要 gemAttrDmgBaseV1 那種「改 base 後手動縮放快照」的一次性遷移。 */
    if (typeof ensureFusedGemSource === 'function') ensureFusedGemSource(fg);
    if (!fg || fg.divine || fg.leaves !== undefined) return;
    var oldF = fg.fusions || 1;
    fg.leaves = oldF + 1;
    fg.fusions = Math.max(1, Math.ceil(Math.log(oldF + 1) / Math.LN2));
  };
  (data.player.fusedGems || []).forEach(fixFusedGem);
  var fixSockets = function (it) {
    if (it && it.sockets) it.sockets.forEach(function (g) { if (g && g.fused) fixFusedGem(g.fused); });
  };
  for (var eqk in data.equipment) fixSockets(data.equipment[eqk]);
  data.inventory.forEach(fixSockets);
  data.factory.conveyor.forEach(fixSockets);
  data.factory.synthBuffer.forEach(fixSockets);
  // 新熔爐：導入佇列＋各傳送帶在途裝備
  (typeof newForgeAllQueuedItems === 'function' ? newForgeAllQueuedItems(data) : ((data.newForge && data.newForge.queue) || [])).forEach(fixSockets);
  // 神鑄槽位內的裝備一併遷移（寶石槽位項目 kind:'gem' 無 sockets/name，跳過）
  ((data.forge && data.forge.slots) || []).forEach(function (it) { if (it && it.kind !== 'gem') fixSockets(it); });

  data.tower.active = false; // 讀檔時不可能處於高塔戰鬥
  if (!data.settings) data.settings = { compareEq: true };

  /* 主線任務（2026-08-05）：taskState 整個物件缺漏由 mergeDefaults 補 { idx: 0 }，
     這裡只做防呆夾限（idx 為 0..TASKS.length 的整數；超出上限＝全部領完，合法）。
     舊存檔的 factory.stats.rerolled / gemComposed 同樣由 mergeDefaults 補 0，
     語意是「從本版起開始累計」——已在進行中的老玩家從零起算，與設計相符。 */
  if (!data.taskState || typeof data.taskState !== 'object') data.taskState = { idx: 0 };
  /* ONE-TIME MIGRATION: taskInsertChestRelicV1（2026-11-12）
     任務表在索引 16 插入「開啟10個寶箱」、在索引 32 插入「獲得3件遺物」，後面的任務往後移。
     idx＝下一個可領取的索引：還沒走到插入點的玩家（idx ≤ 插入點）會接著做到新任務；
     已經走過插入點的玩家索引 +1，不會把已領過的下一個任務再領一次（新任務視同略過）。
     順序：先平移第一個插入點，再以平移後的索引判斷第二個。旗標寫入後不再平移。 */
  if (!hadTaskInsertChestRelicV1) {
    var insIdx = Math.max(0, Math.floor(Number(data.taskState.idx) || 0));
    if (insIdx > 16) insIdx += 1;
    if (insIdx > 32) insIdx += 1;
    data.taskState.idx = insIdx;
  }
  data.taskInsertChestRelicV1 = true;
  var taskMax = (typeof TASKS !== 'undefined' && TASKS) ? TASKS.length : 0;
  data.taskState.idx = clamp(Math.floor(Number(data.taskState.idx) || 0), 0, taskMax);
  // 成就（2026-10-31）：缺漏由 mergeDefaults 補；這裡只防呆（got／st 必須是物件）
  if (!data.achv || typeof data.achv !== 'object') data.achv = { got: {}, st: {} };
  if (!data.achv.got || typeof data.achv.got !== 'object' || Array.isArray(data.achv.got)) data.achv.got = {};
  if (!data.achv.st || typeof data.achv.st !== 'object' || Array.isArray(data.achv.st)) data.achv.st = {};
  
  // 統一新舊裝備名稱前綴，重複讀檔不疊加「級」。
  var fixName = function(it) {
    if (!it) return;
    it.name = RARITY_PREFIX[it.rarity] + it.name.replace(RARITY_PREFIX_PATTERN, '');
  };
  data.equipmentSets.forEach(function (set) {
    for (var k in set) fixName(set[k]);
  });
  data.inventory.forEach(fixName);
  data.factory.conveyor.forEach(fixName);
  data.factory.synthBuffer.forEach(fixName);
  (typeof newForgeAllQueuedItems === 'function' ? newForgeAllQueuedItems(data) : ((data.newForge && data.newForge.queue) || [])).forEach(fixName);
  ((data.forge && data.forge.slots) || []).forEach(function (it) { if (it && it.kind !== 'gem') fixName(it); });
  if (data.forge && data.forge.result && data.forge.result.kind !== 'gem' && data.forge.result.kind !== 'divineGem') fixName(data.forge.result);

  /* 上市後的存檔遷移（js/save-schema.js 的登錄表）：排在所有既有相容處理之後、依版本號依序執行，
     最後把 saveSchema 標成目前版本。上市前的存檔（沒有 saveSchema）視為 0。 */
  if (typeof applySaveSchemaMigrations === 'function') applySaveSchemaMigrations(data, fromSchema);

  // 遷移或退點後，未學習技能不能殘留在快捷欄；保留其他欄位位置。
  if (Array.isArray(data.player.loadout) && typeof sgEffectiveLevels === 'function') {
    var skillProgress = { level: data.player.level, reinc: data.player.reincarnations, towerHighest: data.tower && data.tower.highest };
    data.player.loadout = data.player.loadout.map(function (id) {
      if (typeof id !== 'string' || id.indexOf('sg:') !== 0) return id;
      var levels = sgEffectiveLevels(data.player.skills2 && data.player.skills2.levels, id.slice(3), skillProgress);
      return levels && levels[0] > 0 ? id : null;
    });
    while (data.player.loadout.length && !data.player.loadout[data.player.loadout.length - 1]) data.player.loadout.pop();
  }

  return data;
}
function mergeDefaults(target, def) {
  for (var k in def) {
    if (target[k] === undefined || target[k] === null) {
      if (def[k] !== null && typeof def[k] === 'object') {
        target[k] = JSON.parse(JSON.stringify(def[k]));
      } else if (target[k] === undefined) {
        target[k] = def[k];
      }
    } else if (typeof def[k] === 'object' && def[k] !== null && !Array.isArray(def[k]) &&
               typeof target[k] === 'object' && !Array.isArray(target[k])) {
      mergeDefaults(target[k], def[k]);
    }
  }
}

/* ---- 重新開局：開新角色重玩（runId +1），所有舊存檔記錄保留 ---- */
function restartGame() {
  saveGame(); // 目前進度保底寫入本局自動存檔
  var maxRun = G.runId || 1;
  saveIndex().forEach(function (r) { if ((r.runId || 1) > maxRun) maxRun = r.runId; });
  var fresh = newGameState();
  fresh.runId = maxRun + 1; // 新局的自動存檔是另一個檔案，不會蓋掉舊局
  _saveSuppressed = true;
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(fresh)); } catch (e) {}
  location.reload();
}

/* ---- 存檔資料夾（File System Access API；Chrome / Edge） ----
   連接本機資料夾後，所有存檔記錄會寫成實體 .json 檔案 —
   直接把檔案傳給別人即可分享；把別人的 .json 放進資料夾後
   再按一次「打開存檔資料夾」，會自動匯入為手動存檔記錄。      */
var _saveDir = null; // 本次瀏覽期間已連接的資料夾把手

function idbKV(cb) {
  try {
    var req = indexedDB.open('ic_fs_kv', 1);
    req.onupgradeneeded = function () { req.result.createObjectStore('kv'); };
    req.onsuccess = function () { cb(req.result); };
    req.onerror = function () { cb(null); };
  } catch (e) { cb(null); }
}
/* 桌面版（Electron）的存檔資料夾固定在 userData/saves，由 js/desktop-save-dir.js 提供把手；
   不必授權、不能自選，也不記進 IndexedDB（替身物件無法被結構化複製）。 */
function desktopSaveDirV2() {
  return (typeof DesktopSaveDir !== 'undefined' && DesktopSaveDir) ? DesktopSaveDir : null;
}
function idbSetDir(handle) {
  if (desktopSaveDirV2()) return;
  idbKV(function (db) {
    if (!db) return;
    try { db.transaction('kv', 'readwrite').objectStore('kv').put(handle, 'saveDir'); } catch (e) {}
  });
}
function idbGetDir(cb) {
  if (desktopSaveDirV2()) { cb(desktopSaveDirV2()); return; }
  idbKV(function (db) {
    if (!db) return cb(null);
    try {
      var r = db.transaction('kv', 'readonly').objectStore('kv').get('saveDir');
      r.onsuccess = function () { cb(r.result || null); };
      r.onerror = function () { cb(null); };
    } catch (e) { cb(null); }
  });
}

// 啟動時讀取已授權資料夾內最新的有效存檔，避免 localStorage 配額不足時回到舊快照。
function loadLatestFolderSave(cb) {
  cb = cb || function () {};
  if (!window.showDirectoryPicker) { cb(null); return; }
  idbGetDir(function (stored) {
    if (!stored) { cb(null); return; }
    stored.requestPermission({ mode: 'readwrite' }).then(function (perm) {
      if (perm !== 'granted') { cb(null); return; }
      _saveDir = stored;
      return (async function () {
        var best = null;
        for await (var ent of stored.values()) {
          if (ent.kind !== 'file' || !/\.json$/i.test(ent.name)) continue;
          try {
            var raw = await (await ent.getFile()).text();
            var data = JSON.parse(raw);
            if (!data || data.version !== 1) continue;
            var ts = Number(data.savedAt) || 0;
            if (!best || ts > best.savedAt) best = { data: data, savedAt: ts, fname: ent.name };
          } catch (e) {}
        }
        if (best) best.data = migrateSave(best.data);
        cb(best);
      })();
    }).catch(function () { cb(null); });
  });
}

// 開啟/連接存檔資料夾 → 寫出所有記錄 + 掃描匯入新檔案；cb(err, {wrote, imported, dirName})
function openSaveFolder(cb, forceOpen) {
  cb = cb || function () {};
  if (!window.showDirectoryPicker) {
    downloadAllSaves(); // 不支援 File System Access：改為逐檔下載到「下載」資料夾
    cb(null, { fallback: true });
    return;
  }
  idbGetDir(function (stored) {
    var doSync = function(dir) {
      _saveDir = dir;
      idbSetDir(dir);
      var wroteN = 0;
      return cleanupFolderSwapFiles().then(function () { return writeAllToFolder(); }).then(function (w) { wroteN = w; return importUnknownFromFolder(); })
        .then(function (imp) { return { wrote: wroteN.wrote, skipped: wroteN.skipped, total: wroteN.total, imported: imp, dirName: _saveDir.name }; });
    };

    var chooseFolder = function () {
      return window.showDirectoryPicker({ id: 'idle_rpg_saves', mode: 'readwrite' }).then(doSync);
    };

    if (stored && !forceOpen) {
      stored.requestPermission({ mode: 'readwrite' }).then(function (perm) {
        if (perm !== 'granted') throw new Error('repick');
        return stored;
      }).catch(function () { return chooseFolder(); })
      .then(doSync).then(function(res){ cb(null, res); }).catch(function(e){ cb(STR(1994, (e && e.name ? '（' + e.name + '）' : ''))); });
    } else if (forceOpen) {
      // 使用者主動按下「打開」時，每次都叫出資料夾選擇器，避免只在背景同步而沒有開啟動作。
      chooseFolder().then(function(res){ cb(null, res); }).catch(function(e){
        if (e && e.name === 'AbortError') {
          cb(null, { wrote: 0, imported: 0, dirName: stored ? stored.name : '', viewOnly: true });
        } else {
          cb(STR(1994, (e && e.name ? '（' + e.name + '）' : '')));
        }
      });
    } else {
      chooseFolder()
        .then(function(res){ cb(null, res); })
        .catch(function(e){ cb(STR(1994, (e && e.name ? '（' + e.name + '）' : ''))); });
    }
  });
}

// 清理 Chromium 寫入中斷留下的暫存檔；只處理已知的 .crswap 檔，不碰其他使用者檔案。
function cleanupFolderSwapFiles() {
  if (!_saveDir) return Promise.resolve();
  return (async function () {
    var stale = [];
    for await (var ent of _saveDir.values()) {
      if (ent.kind === 'file' && /\.crswap$/i.test(ent.name)) stale.push(ent.name);
    }
    for (var i = 0; i < stale.length; i++) {
      try { await _saveDir.removeEntry(stale[i]); } catch (e) {}
    }
  })();
}

/* ---- 資料夾同步：拆分「寫出」與「掃描匯入」（根治自匯入重複記錄）----
   舊版把「寫出所有記錄」與「掃描未知檔匯入」綁在同一函式，且 saveGame/manualSave
   會並發觸發兩次；先啟動者的 known 快照過期，會把後啟動者剛寫出的檔當外部檔匯入，
   產生同檔名同時間的複本。改為：靜默同步只「寫出」；「掃描匯入」僅在使用者主動
   開啟資料夾時單次執行，並以檔名去重。 */
var _folderWriting = false, _folderPending = false; // 寫出中/待重跑旗標：避免並發重複寫，又不漏寫最新記錄

// 刪除資料夾內對應的實體存檔檔（避免孤兒檔在下次匯入時復活）
function removeFolderFile(fname) {
  if (!_saveDir || !fname) return;
  try { _saveDir.removeEntry(fname).catch(function () {}); } catch (e) {}
}

// 只把目前所有存檔記錄寫成資料夾實體檔（不掃描、不匯入）
function writeAllToFolder() {
  if (!_saveDir) return Promise.resolve({ wrote: 0, skipped: 0, total: 0 });
  if (_folderWriting) { _folderPending = true; return Promise.resolve({ wrote: 0, skipped: 0, total: 0 }); } // 寫出中：標記待重跑，完成後補寫最新 index
  _folderWriting = true;
  var list = saveIndex();
  var wrote = 0;
  var skipped = 0;
  var entries = list.slice();
  // 索引遺失時仍保留目前遊戲進度，避免使用者選定資料夾後得到空資料夾。
  if (!entries.length && localStorage.getItem(SAVE_KEY)) {
    entries.push({ id: null, fname: 'IC_current.json', kind: 'current' });
  }
  var total = entries.length;
  var writeEntry = function (r) {
    var raw = r.kind === 'current' ? localStorage.getItem(SAVE_KEY) : localStorage.getItem(SAVE_REC_PREFIX + r.id);
    // 自動存檔內容若因舊版異常遺失，使用目前存檔回填，至少保住最新進度。
    if (!raw && r.kind === 'auto') raw = localStorage.getItem(SAVE_KEY);
    if (!raw) { skipped++; return Promise.resolve(); }
    return writeRawToFolder(r.fname, raw).then(function () { wrote++; });
  };
  var chain = Promise.resolve();
  entries.forEach(function (r) {
    chain = chain.then(function () { return writeEntry(r); });
  });
  return chain.then(function () {
    _folderWriting = false;
    if (_folderPending) { _folderPending = false; return writeAllToFolder(); } // 期間有新記錄 → 補寫一次
    return { wrote: wrote, skipped: skipped, total: total };
  }, function (e) { _folderWriting = false; _folderPending = false; throw e; });
}

// 單檔安全寫入：失敗時中止暫存寫入，避免資料夾留下 0 KB .crswap 假檔。
function writeRawToFolder(fname, raw, encoded) {
  if (!_saveDir) return Promise.reject(new Error('尚未連接存檔資料夾'));
  var writer = null;
  var payloadReady = encoded === undefined ? encodeSavePayloadV2(raw) : Promise.resolve(encoded);
  return payloadReady.then(function (payload) {
    return _saveDir.getFileHandle(fname, { create: true })
      .then(function (fh) { return fh.createWritable({ keepExistingData: false }); })
      .then(function (w) {
        writer = w;
        return writer.write(payload);
      })
      .then(function () { return writer.close(); })
      .then(function () { return folderFileInfoV2(fname); });
  }).catch(function (e) {
    if (writer) {
      try { return writer.abort().catch(function () {}).then(function () { throw e; }); }
      catch (abortErr) {}
    }
    throw e;
  });
}

// 手動存檔在 localStorage 配額不足時，直接把快照落地資料夾，再補回小型索引。
function writeManualSaveToFolder(rec, raw) {
  return writeRawToFolder(rec.fname, raw).then(function () {
    // 索引只保存小型 metadata，絕不能把 5 MB 快照中的 _folderJson 一起寫進 localStorage。
    var meta = {
      id: rec.id, kind: rec.kind, runId: rec.runId, savedAt: rec.savedAt,
      fname: rec.fname, level: rec.level, stage: rec.stage, zone: rec.zone,
      folderOnly: true
    };
    var list = saveIndex();
    if (!list.some(function (x) { return x.id === rec.id; })) list.unshift(meta);
    try { localStorage.setItem(SAVE_INDEX_KEY, JSON.stringify(list)); } catch (e) {
      compactSaveRecordStorage();
      try { localStorage.setItem(SAVE_INDEX_KEY, JSON.stringify([meta])); } catch (e2) {}
    }
    return { wrote: 1, skipped: 0, total: 1 };
  });
}

// 掃描資料夾把「index 尚無的檔名」匯入為手動記錄；僅在使用者主動開啟資料夾時呼叫（單次、無並發）
function importUnknownFromFolder() {
  if (!_saveDir) return Promise.resolve(0);
  return (async function () {
    var known = {};
    saveIndex().forEach(function (r) { known[r.fname] = true; });
    var files = [];
    for await (var ent of _saveDir.values()) {
      if (ent.kind === 'file' && /\.json$/i.test(ent.name) && !known[ent.name]) files.push(ent);
    }
    var imported = 0;
    for (var i = 0; i < files.length; i++) {
      // 二次防護：匯入當下若 index 已有同檔名則跳過，杜絕同名複本
      var dup = false;
      saveIndex().forEach(function (r) { if (r.fname === files[i].name) dup = true; });
      if (dup) continue;
      try {
        var text = await readSaveFilePayloadV2(await files[i].getFile());
        var d = JSON.parse(text);
        if (!d || d.version !== 1) continue; // 非本遊戲存檔，跳過
        var folderRec = {
          id: 'm' + Date.now().toString(36) + 'f' + i,
          kind: 'manual', runId: d.runId || 1, savedAt: d.savedAt || Date.now(),
          fname: files[i].name,
          level: (d.player && d.player.level) || 1,
          stage: (d.stage && d.stage.current) || 1,
          zone: (d.stage && d.stage.zone) || 'desert'
        };
        if (!putSaveRecord(folderRec, text)) {
          // 配額不足時只登記本地檔案 metadata，實際內容留在資料夾。
          folderRec.folderOnly = true;
          var metaList = saveIndex();
          metaList.unshift(folderRec);
          try { localStorage.setItem(SAVE_INDEX_KEY, JSON.stringify(metaList)); } catch (e3) {
            compactSaveRecordStorage();
            try { localStorage.setItem(SAVE_INDEX_KEY, JSON.stringify([folderRec])); } catch (e4) {}
          }
        }
        imported++;
      } catch (e) { /* 壞檔跳過 */ }
    }
    return imported;
  })();
}

// 已連接資料夾時的靜默同步：只寫出、不掃描匯入（杜絕自匯入重複記錄）
function syncSaveFolder() {
  if (!_saveDir) return;
  writeAllToFolder().catch(function () {});
}

// 後備方案：不支援 File System Access 時，逐檔下載 .json
function downloadAllSaves() {
  saveIndex().forEach(function (r) {
    downloadSingleSave(r.id, r.fname);
  });
}

function downloadRawSave(raw, fname) {
  if (!fname) {
    if (!fname) fname = 'save.json';
  }
  var url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
  var a = document.createElement('a');
  a.href = url;
  a.download = fname;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
}

function downloadSingleSave(id, fname) {
  var raw = localStorage.getItem(SAVE_REC_PREFIX + id);
  if (raw) { downloadRawSave(raw, fname); return Promise.resolve(true); }
  var rec = findSaveRecord(id);
  if (rec && rec.folderOnly && _saveDir) {
    return readFolderSaveRecord(rec).then(function (text) {
      downloadRawSave(text, fname || rec.fname);
      return true;
    }).catch(function () { return false; });
  }
  return Promise.resolve(false);
}

/* ---- 離線收益 ----
   依存檔所在關卡和野外出怪表抽取每場戰鬥，逐隻結算獎勵。 */
var _offlineProgressState = null;

function offlineBattleSummaryText(sum) {
  var hasWaves = sum.waves !== undefined;
  var kind = hasWaves ? '' : STR(sum.elite === false ? 2052 : 2053);
  var kills = STR(2054, fmtFull(sum.stage), esc(sum.zoneName || ''), kind, fmtFull(sum.kills));
  return hasWaves ? STR(398) + ' ' + fmtFull(sum.waves) + ' · ' + kills : kills;
}

function applyOfflineProgress(options) {
  options = options || {};
  if (!G.savedAt || _offlineProgressState === G) return;
  var state = G;
  var offlineStartAt = G.savedAt;
  var elapsed = (Date.now() - G.savedAt) / 1000;
  if (elapsed < 60) return; // 一分鐘內不計
  // 上限含遺物「長夜沙漏」（js/relic.js；只載入本檔的測試沒有遺物，退回參數表值）
  elapsed = Math.min(elapsed, (typeof relicOfflineMaxHours === 'function' ? relicOfflineMaxHours() : OFFLINE_MAX_HOURS) * 3600);
  /* 遺物（js/relic.js）：夜班熔爐＝離線經驗、夢境捕手＝離線裝備掉落，皆為「另外乘上」的倍率。 */
  var relicXpMult = 1 + (typeof relicPct === 'function' ? relicPct('offlineXp') : 0);
  var relicEquipMult = 1 + (typeof relicPct === 'function' ? relicPct('offlineEquipDrop') : 0);

  var st = getStats();
  var waves = offlineWaveCount(elapsed);
  var angelDef = typeof statusDef === 'function' ? statusDef('angelAfterglow') : null;
  var angelNow = typeof angelAfterglowRemaining === 'function' && angelAfterglowRemaining(G.player) > 0;
  var baseXpBonus = st.xpBonus - (angelDef && angelNow ? angelDef.val : 0);
  var baseGoldBonus = st.goldBonus - (angelDef && angelNow ? angelDef.goldBonus || 0 : 0);
  var offlineAngelActive = false;
  if (waves < 1) return;
  var onDone = typeof options.done === 'function' ? options.done : null;
  if (onDone) _offlineProgressState = state;
  var zone = G.stage.zone || 'desert';
  var stage = clamp(Math.floor(Number(G.stage.current) || 1), 1, zoneMaxStage(zone));
  var eliteStage = isEliteStage(stage);
  var waveCapacity = fieldMaxLiveEnemiesFor();
  // 每張地圖每個 BOSS 的離線獎勵只結算一次。正式挑戰的過關記錄仍由線上戰鬥管理。
  var bossKey = zone + ':' + stage;
  var bossAvailable = isFieldBossStage(stage) && !isFieldBossDefeated(zone, stage) &&
    !(G.offlineFieldBossRewards && G.offlineFieldBossRewards[bossKey] === true);
  var bossRewarded = false;
  var zn = currentZoneDef();
  var rw = zn.rewardMult;

  // 掉落依關卡查表，逐隻套用敵種倍率與玩家掉寶屬性。
  var lootMult = 1 + st.loot / 100;
  var zoneDrop = fieldMaterialConfigFor(zone, stage);
  var normal = monsterStatsFor(stage, false, false);
  var rates = fieldDropRatesFor(stage, normal.level, zone);
  var gemRates = Array.isArray(zoneDrop.gemRates) ? zoneDrop.gemRates : [];
  var essenceRate = Number(zoneDrop.ancientEssenceRate || 0);
  var dustRate = Number(zoneDrop.dustRate || 0);

  var elite = monsterStatsFor(stage, true, false);
  var rewards = {
    normal: rewardFor(normal, 'normal'), minion: rewardFor(normal, 'minion'),
    elite: rewardFor(elite, 'elite'), elite_adv: rewardFor(elite, 'elite_adv'),
    boss: bossAvailable ? rewardFor(monsterStatsFor(stage, false, true), 'boss') : null
  };

  function rewardFor(monster, rank) {
    var groupMult = eliteGroupMemberRewardMult(rank);
    return {
      gold: Math.round(monster.gold * rw * groupMult * (1 + baseGoldBonus / 100)),
      xp: Math.round(monster.xp * rw * groupMult * (1 + baseXpBonus / 100) * relicXpMult),
      angelGold: Math.round(monster.gold * rw * groupMult * (1 + (baseGoldBonus + (angelDef && angelDef.goldBonus || 0)) / 100)),
      angelXp: Math.round(monster.xp * rw * groupMult * (1 + (baseXpBonus + (angelDef && angelDef.val || 0)) / 100) * relicXpMult),
      dropMult: fieldEnemyDropMult(monster.elite, monster.isBoss)
    };
  }

  var sum = {
    seconds: elapsed, stage: stage, zoneName: zn.name, zoneEmoji: zn.emoji, waves: waves, kills: 0,
    gold: 0, xp: 0, equips: {}, scrap: 0, gems: {}, books: 0, essence: 0, dust: 0
  };
  /* 熔爐離線作業：只處理「離線前佇列裡既有、尚未分解」的裝備（見 newforge.js），
     離線期間才掉的裝備不在範圍內。必須在離線掉落入佇列之前執行，
     否則新掉的裝備會被一併分解，也會佔住佇列上限。 */
  // 熔爐寶箱：記下離線前的數量，結算完把「離線期間累積了幾個」寫進日誌與彈窗資料（js/chest.js）
  var chestBefore = typeof chestCountsSnapshot === 'function' ? chestCountsSnapshot() : null;
  if (typeof newForgeOfflineCatchup === 'function') {
    var forgeSum = newForgeOfflineCatchup(elapsed);
    if (forgeSum && forgeSum.salvaged > 0) {
      sum.forge = forgeSum;
      var forgeOut = [STR(1048, fmt(forgeSum.scrap)), STR(1049, fmt(forgeSum.gold))];
      if (forgeSum.essence) forgeOut.push(STR(1050, fmt(forgeSum.essence)));
      if (forgeSum.ancientEssence) forgeOut.push(STR(1046, fmt(forgeSum.ancientEssence)));
      blog(STR(2409, fmt(forgeSum.salvaged), forgeOut.join('、')), 'good');
    }
  }
  var conveyorFull = false;
  var overflow = [];
  function processOfflineKill(rank) {
    var reward = rewards[rank];
    sum.kills++;
    sum.gold += offlineAngelActive ? reward.angelGold : reward.gold;
    sum.xp += offlineAngelActive ? reward.angelXp : reward.xp;
    var enemyDropMult = reward.dropMult;
    // 裝備（各品質獨立擲骰；輸送帶滿載時折算碎片，不丟失）
    for (var r = 0; r < rates.length; r++) {
      if (!rates[r]) continue;
      var n = rollDropCount(rates[r] * lootMult * enemyDropMult * relicEquipMult);
      if (!n) continue;
      sum.equips[r] = (sum.equips[r] || 0) + n;
      var accepted = 0;
      while (accepted < n && !conveyorFull) {
        if (pushConveyor(makeEquipment(stage, { rarity: r }))) accepted++;
        else conveyorFull = true;
      }
      var excess = n - accepted;
      if (excess > 0) {
        overflow[r] = (overflow[r] || 0) + excess;
        sum.scrap += Math.round(3 * RARITIES[r].salv) * excess;
      }
    }
    // 寶石（各階級獨立擲骰）
    for (var glv = 0; glv < gemRates.length; glv++) {
      if (!gemRates[glv]) continue;
      var gemN = rollDropCount(gemRates[glv] * lootMult * rw * enemyDropMult);
      for (var gi = 0; gi < gemN; gi++) {
        var gemType = randomGemTypeForLevel(stage);
        if (!gemType) continue;
        addGem(gemType, glv + 1, 1);
        sum.gems[glv + 1] = (sum.gems[glv + 1] || 0) + 1;
      }
    }
    if (essenceRate > 0 && chance(essenceRate * enemyDropMult)) sum.essence++;
    if (dustRate > 0 && chance(dustRate * enemyDropMult)) sum.dust++;
  }

  function processOfflineWave(waveIndex) {
    var waveAt = offlineStartAt + (waveIndex + 1) * Math.max(1, Number(OFFLINE_WAVE_INTERVAL) || 1) * 1000;
    offlineAngelActive = !!angelDef && angelAfterglowRemaining(G.player, waveAt) > 0;
    var rank = rollFieldWaveRank(stage, zone, bossAvailable, true);
    if (rank === 'eliteGroup') {
      var groups = planEliteWave(stage, zone, eliteStage);
      var room = waveCapacity;
      for (var g = 0; g < groups.length && room > 0; g++) {
        var count = Math.min(room, groups[g].size);
        var leaders = eliteGroupLeaderCount(groups[g]);
        for (var member = 0; member < count; member++) processOfflineKill(rollEliteGroupMember(member, leaders, eliteStage));
        room -= count;
      }
      return;
    }
    var count = rollFieldEnemyCount(rank, stage, zone);
    if (rank === 'boss') {
      count = Math.min(count, Math.max(1, Math.floor(waveCapacity / (BF_BOSS_W * BF_BOSS_H))));
      bossAvailable = false;
      bossRewarded = true;
    }
    for (var j = 0; j < count; j++) processOfflineKill(rank);
  }

  function finishOfflineProgress() {
    if (bossRewarded) {
      var paidBosses = G.offlineFieldBossRewards;
      if (!paidBosses || typeof paidBosses !== 'object' || Array.isArray(paidBosses)) G.offlineFieldBossRewards = {};
      G.offlineFieldBossRewards[bossKey] = true;
    }
    G.player.gold += sum.gold;
    if (typeof achAddGold === 'function') achAddGold(sum.gold);
    sum.xp = gainEnemyXp(sum.xp);
    if (sum.scrap) G.player.scrap += sum.scrap;
    if (sum.essence) G.player.ancientEssence = (G.player.ancientEssence || 0) + sum.essence;
    if (sum.dust) G.player.dust = (G.player.dust || 0) + sum.dust;
    if (typeof chestGainSalvageXp === 'function') {
      overflow.forEach(function (count, rarity) { chestGainSalvageXp(rarity, count); });
    }
    /* 遺物「星圖殘頁」（2026-11-10 改）：每離線 1 小時（取整）額外獲得「已通關最高層」封魔塔 BOSS 獎勵的 N%（不含首通解鎖）。
       合計比例拆成整場數＋零頭：整場給完整獎勵，零頭給一次部分獎勵（grantTowerBossRewards 的 scale）。
       遺物「晨鐘」（2026-11-10 改）：回到遊戲後的限時經驗／掉寶加成，時間＝每離線 1 小時（取整）N 分鐘，從這一刻起算。 */
    var offHours = Math.floor(elapsed / 3600);
    var towerPctPerHour = typeof relicValue === 'function' ? relicValue('offlineTowerReward') : 0;
    var towerFloor = Math.floor(Number(G.tower && G.tower.highest) || 0);
    var towerPct = Math.round(offHours * towerPctPerHour * 1000) / 1000;
    if (towerPct > 0 && towerFloor >= 1 && typeof grantTowerBossRewards === 'function') {
      var towerFull = Math.floor(towerPct / 100), towerPart = (towerPct - towerFull * 100) / 100;
      for (var tt = 0; tt < towerFull; tt++) grantTowerBossRewards(towerFloor, false);
      if (towerPart > 0) grantTowerBossRewards(towerFloor, false, null, null, towerPart);
      sum.towerRewards = { hours: offHours, pct: towerPct, floor: towerFloor };
      blog(STR(2466, offHours, towerPct, towerFloor), 'good');
    }
    if (chestBefore && typeof chestGainsSince === 'function') {
      var chestGains = chestGainsSince(chestBefore);
      if (chestGains.length) { sum.chests = chestGains; blog(STR(2494, chestGainsText(chestGains)), 'good'); }
    }
    if (typeof relicStartReturnBuff === 'function') {
      var buffMin = relicStartReturnBuff(null, offHours);
      if (buffMin > 0) { sum.returnBuff = { minutes: buffMin, pct: RELIC_RETURN_BUFF_PCT }; blog(STR(2467, buffMin, RELIC_RETURN_BUFF_PCT), 'good'); }
    }
    UI.dirty.header = true; UI.dirty.factory = true; UI.dirty.gems = true;

    var hrs = Math.floor(elapsed / 3600), mins = Math.floor((elapsed % 3600) / 60);
    var equipTotal = 0;
    for (var er in sum.equips) equipTotal += sum.equips[er];
    blog([
      STR(2099, hrs ? STR(78, hrs) + ' ' : '', mins),
      offlineBattleSummaryText(sum),
      STR(2055, fmt(sum.xp), fmt(sum.gold)), STR(394, fmtFull(equipTotal))
    ].join(' · ') + (sum.scrap ? STR(1996, fmt(sum.scrap)) : ''), 'good');
    if (_offlineProgressState === state) _offlineProgressState = null;
    if (typeof showOfflineSummary === 'function') showOfflineSummary(sum);
    if (onDone) onDone(sum);
    return sum;
  }

  if (onDone) {
    var chunkSize = Math.max(1, Math.floor(Number(options.chunkSize) || 256));
    var cursor = 0;
    var processChunk = function () {
      if (G !== state || (typeof _booted !== 'undefined' && !_booted)) {
        if (_offlineProgressState === state) _offlineProgressState = null;
        return;
      }
      var end = Math.min(waves, cursor + chunkSize);
      var deadline = Date.now() + 12;
      do {
        processOfflineWave(cursor);
        cursor++;
      } while (cursor < end && Date.now() < deadline);
      if (cursor < waves) setTimeout(processChunk, 0);
      else finishOfflineProgress();
    };
    setTimeout(processChunk, 0);
    return null;
  }

  for (var k = 0; k < waves; k++) processOfflineWave(k);
  return finishOfflineProgress();
}

/* ============ 存檔機制 V2：單一自動快取＋本地手動歷史 ============ */
var AUTO_CACHE_KEY_V2 = 'ic_auto_cache_v2';
var AUTO_META_KEY_V2 = 'ic_auto_meta_v2';
/* ---- 自動存檔的檔名帶 origin ----
   自動存檔的檔名原本是寫死的 `IC_autosave.json`，而存檔資料夾是實體目錄、不分 origin。
   於是「同一個資料夾被兩個 origin 連上」時，兩邊會整份覆寫同一個檔案，後寫的贏；
   下次開機誰的時間戳新誰就被採用，一個網址的遊戲會靜靜接手另一個網址的角色。

   TabLock 的 navigator.locks 擋不住這件事——它的作用域是同源，而 port 是 origin 的一部分。
   2026-07-29 的事故就是 127.0.0.1:5500 與 localhost:8341 共用同一個 Saves 資料夾整夜互相覆寫。

   改成一個 origin 一個檔名，兩邊天然不再互相覆蓋。正式環境的玩家只有一個 origin，
   完全無感；開發時多副本並行也各寫各的。檔名刻意用可讀的 origin 而非雜湊，
   因為出事時第一件事就是要在檔案總管裡分辨哪個檔案是哪個網址寫的。

   ⚠️ 舊檔名保留為**讀取回退**，不再寫入：既有玩家升級後第一次開機會讀不到自己的檔案，
   必須能接回 `IC_autosave.json`，否則等同存檔消失。接手時會先問過玩家（js/save_origin.js）。 */
function saveOriginTagV2() {
  var origin = '';
  try {
    if (typeof location !== 'undefined' && location && location.origin) origin = String(location.origin);
  } catch (e) { origin = ''; }
  // file:// 的 origin 是 "null"；Worker 在 file:// 下本來就起不來，這裡只求不產生怪檔名
  if (!origin || origin === 'null') return 'local';
  return origin.replace(/^([a-z]+):\/\//i, '$1-').replace(/[^A-Za-z0-9._-]+/g, '-');
}

var SAVE_ORIGIN_TAG_V2 = saveOriginTagV2();
var AUTO_FOLDER_FILE_LEGACY_V2 = 'IC_autosave.json';
var AUTO_FOLDER_FILE_V2 = 'IC_autosave_' + SAVE_ORIGIN_TAG_V2 + '.json';
var MAX_MANUAL_SAVES_V2 = 10;
var _legacyPayloadsCompactedV2 = false;
var _autoRawV2 = null;
var _autoWriteSeqV2 = 0;

// 以瀏覽器原生 gzip 保存大型快照；不支援 CompressionStream 時退回純 JSON。
function encodeSavePayloadV2(raw) {
  if (typeof CompressionStream !== 'function' || typeof Response !== 'function' ||
      typeof Blob !== 'function') return Promise.resolve(raw);
  try {
    var stream = new Blob([raw]).stream();
    if (!stream || typeof stream.pipeThrough !== 'function') return Promise.resolve(raw);
    return new Response(stream.pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  } catch (e) {
    return Promise.resolve(raw);
  }
}

function savePayloadBytesV2(payload) {
  if (Object.prototype.toString.call(payload) === '[object ArrayBuffer]') return new Uint8Array(payload);
  if (ArrayBuffer.isView(payload)) return new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  return null;
}

function isGzipPayloadV2(payload) {
  var bytes = savePayloadBytesV2(payload);
  return !!(bytes && bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b);
}

function decodeSavePayloadV2(payload) {
  if (typeof payload === 'string') return Promise.resolve(payload);
  if (payload && typeof payload.arrayBuffer === 'function') {
    return payload.arrayBuffer().then(decodeSavePayloadV2);
  }
  var bytes = savePayloadBytesV2(payload);
  if (!bytes) return Promise.reject(new Error('無法辨識存檔資料格式'));
  if (!isGzipPayloadV2(payload)) return Promise.resolve(new TextDecoder().decode(bytes));
  if (typeof DecompressionStream !== 'function' || typeof Response !== 'function' ||
      typeof Blob !== 'function') return Promise.reject(new Error('此瀏覽器不支援 gzip 存檔解壓縮'));
  try {
    var stream = new Blob([bytes]).stream();
    return new Response(stream.pipeThrough(new DecompressionStream('gzip'))).text();
  } catch (e) {
    return Promise.reject(e);
  }
}

function readSaveFilePayloadV2(file) {
  if (file && typeof file.arrayBuffer === 'function') {
    return file.arrayBuffer().then(decodeSavePayloadV2);
  }
  return file.text().then(decodeSavePayloadV2);
}

function removeLegacyRecordPayloadsV2() {
  for (var i = localStorage.length - 1; i >= 0; i--) {
    var key = localStorage.key(i);
    if (key && key !== SAVE_INDEX_KEY && key.indexOf(SAVE_REC_PREFIX) === 0) {
      try { localStorage.removeItem(key); } catch (e) {}
    }
  }
  _legacyPayloadsCompactedV2 = true;
}

function idbSetAutoV2(raw, done, opts) {
  var seq = ++_autoWriteSeqV2;
  _autoRawV2 = raw;
  var finished = false;
  function finish(err, payload) {
    if (finished) return;
    finished = true;
    if (done) done(err || null, payload);
  }
  encodeSavePayloadV2(raw).then(function (payload) {
    // 依自動存檔間隔可能觸發存檔；只寫入最新快照，避免壓縮較慢時排隊保存大量舊快照。
    if (seq !== _autoWriteSeqV2) { finish(opts && opts.strict ? new Error('自動存檔已被較新快照取代，請重試') : null); return; }
    idbKV(function (db) {
      if (!db) { finish(new Error('無法開啟自動存檔儲存空間')); return; }
      try {
        var tx = db.transaction('kv', 'readwrite');
        tx.oncomplete = function () { finish(null, payload); };
        tx.onerror = function () { finish(tx.error || new Error('自動存檔寫入失敗')); };
        tx.onabort = function () { finish(tx.error || new Error('自動存檔寫入已中止')); };
        tx.objectStore('kv').put(payload, AUTO_CACHE_KEY_V2);
      } catch (e) { finish(e); }
    });
  }).catch(finish);
}

function idbGetAutoV2(cb) {
  if (_autoRawV2 !== null) { cb(_autoRawV2); return; }
  idbKV(function (db) {
    if (!db) return cb(null);
    try {
      var req = db.transaction('kv', 'readonly').objectStore('kv').get(AUTO_CACHE_KEY_V2);
      req.onsuccess = function () {
        decodeSavePayloadV2(req.result || null).then(function (raw) {
          _autoRawV2 = raw;
          cb(raw);
        }).catch(function () { cb(null); });
      };
      req.onerror = function () { cb(null); };
    } catch (e) { cb(null); }
  });
}

function saveManualMetaListV2(list) {
  var seen = {}, clean = [];
  // V2 的完整自動快照由 IndexedDB 保存；先移除舊版 localStorage 大快照，
  // 確保這份小型手動檔索引能正常寫入。
  try { localStorage.removeItem(SAVE_KEY); } catch (e0) {}
  (list || []).forEach(function (r) {
    if (!r || r.kind !== 'manual' || !r.fname || seen[r.fname]) return;
    seen[r.fname] = true;
    clean.push({
      id: r.id, kind: 'manual', runId: r.runId || 1, savedAt: r.savedAt || 0,
      fname: r.fname, level: r.level || 1, stage: r.stage || 1,
      zone: r.zone || 'desert', folderOnly: true
    });
  });
  clean.sort(function (a, b) { return b.savedAt - a.savedAt; });
  clean = clean.slice(0, MAX_MANUAL_SAVES_V2);
  try { localStorage.setItem(SAVE_INDEX_KEY, JSON.stringify(clean)); }
  catch (e) {
    compactSaveRecordStorage();
    try { localStorage.setItem(SAVE_INDEX_KEY, JSON.stringify(clean)); } catch (e2) {}
  }
  return clean;
}

function saveIndexV2() {
  var list = [];
  try { list = JSON.parse(localStorage.getItem(SAVE_INDEX_KEY)) || []; } catch (e) {}
  return list.filter(function (r) { return r && r.kind === 'manual' && r.fname; })
    .sort(function (a, b) { return (b.savedAt || 0) - (a.savedAt || 0); })
    .slice(0, MAX_MANUAL_SAVES_V2);
}

function autoSaveMetaV2() {
  var m = null;
  try { m = JSON.parse(localStorage.getItem(AUTO_META_KEY_V2)); } catch (e) {}
  if (m && m.kind === 'auto') return m;
  return {
    id: 'auto_current', kind: 'auto', runId: (typeof G !== 'undefined' && G ? G.runId || 1 : 1),
    savedAt: (typeof G !== 'undefined' && G ? G.savedAt || Date.now() : Date.now()),
    fname: AUTO_FOLDER_FILE_V2,
    level: (typeof G !== 'undefined' && G && G.player ? G.player.level : 1),
    stage: (typeof G !== 'undefined' && G && G.stage ? G.stage.current : 1),
    zone: (typeof G !== 'undefined' && G && G.stage ? G.stage.zone : 'desert')
  };
}

function writeAutoMetaV2(meta) {
  try { localStorage.setItem(AUTO_META_KEY_V2, JSON.stringify(meta)); } catch (e) {}
}

function readRawTextV2(handle) {
  return handle.getFile().then(readSaveFilePayloadV2);
}

function folderFileInfoV2(fname) {
  if (!_saveDir) return Promise.reject(new Error('尚未連接存檔資料夾'));
  return _saveDir.getFileHandle(fname, { create: false })
    .then(function (fh) { return fh.getFile(); })
    .then(function (file) {
      return { name: fname, size: file.size || 0, lastModified: file.lastModified || 0 };
    });
}

function parseSaveTextV2(raw) {
  try {
    var data = JSON.parse(raw);
    if (!data || data.version !== 1) return null;
    return data;
  } catch (e) { return null; }
}

/* 讀出一個指定檔名的自動存檔。找不到或內容不是本遊戲存檔一律回 null（不 reject），
   讓呼叫端可以直接串接下一個候選檔名。 */
function readFolderAutoFileV2(fname) {
  return _saveDir.getFileHandle(fname, { create: false })
    .then(function (fh) { return fh.getFile(); })
    .then(function (file) {
      return readSaveFilePayloadV2(file).then(function (raw) {
        var data = parseSaveTextV2(raw);
        if (!data) return null;
        return {
          data: data, fname: fname,
          savedAt: Number(file.lastModified) || Number(data.savedAt) || 0
        };
      });
    })
    .catch(function () { return null; });
}

/* 回呼帶的 `source` 供開機流程判斷要不要先問過玩家（js/save_origin.js）：
     own    自己這個 origin 寫的檔案，直接用
     legacy 舊檔名或更舊的保底檔——可能是別的 origin 留下的，必須先確認 */
function readFolderAutoV2(cb) {
  if (!_saveDir) { cb(null); return; }
  readFolderAutoFileV2(AUTO_FOLDER_FILE_V2)
    .then(function (own) {
      if (own) { own.source = 'own'; return own; }
      // 找不到自己的檔案：回退舊檔名（升級後第一次開機走這條）
      return readFolderAutoFileV2(AUTO_FOLDER_FILE_LEGACY_V2).then(function (legacy) {
        if (legacy) { legacy.source = 'legacy'; return legacy; }
        // 再退一步相容更舊的保底檔，但只接受自動存檔命名，不把手動存檔當成目前進度
        return (async function () {
          var best = null;
          for await (var ent of _saveDir.values()) {
            if (ent.kind !== 'file' || !/^(IC_current|IC_autosave_run[^.]*)[^/]*\.json$/i.test(ent.name)) continue;
            try {
              var file = await ent.getFile();
              var data = parseSaveTextV2(await readSaveFilePayloadV2(file));
              if (!data) continue;
              var ts = Number(file.lastModified) || Number(data.savedAt) || 0;
              if (!best || ts > best.savedAt) {
                best = { data: data, savedAt: ts, fname: ent.name, source: 'legacy' };
              }
            } catch (e) {}
          }
          return best;
        })().catch(function () { return null; });
      });
    })
    .then(function (res) {
      if (!res) { cb(null); return; }
      var data = res.data;
      var meta = {
        id: 'auto_current', kind: 'auto', runId: data.runId || 1,
        savedAt: res.savedAt,
        fname: res.fname,
        level: data.player && data.player.level || 1,
        stage: data.stage && data.stage.current || 1,
        zone: data.stage && data.stage.zone || 'desert'
      };
      writeAutoMetaV2(meta);
      cb({ data: data, savedAt: meta.savedAt, fname: res.fname, source: res.source });
    })
    .catch(function () { cb(null); });
}

function folderNameHashV2(name) {
  var h = 2166136261;
  for (var i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  return 'folder_' + (h >>> 0).toString(36);
}

// 只讀取本地手動檔 metadata，不複製大型 JSON 到瀏覽器。
function scanManualMetadataV2() {
  if (!_saveDir) return Promise.resolve();
  return (async function () {
    var oldByName = {};
    saveIndexV2().forEach(function (r) { oldByName[r.fname] = r; });
    var list = [];
    for await (var ent of _saveDir.values()) {
      if (ent.kind !== 'file' || !/^IC_(manual|before_bulk_salvage)_.*\.json$/i.test(ent.name)) continue;
      try {
        var file = await ent.getFile();
        var data = parseSaveTextV2(await readSaveFilePayloadV2(file));
        if (!data) continue;
        var old = oldByName[ent.name];
        list.push({
          id: old ? old.id : folderNameHashV2(ent.name), kind: 'manual', runId: data.runId || 1,
          savedAt: Number(file.lastModified) || Number(data.savedAt) || Date.now(), fname: ent.name,
          level: data.player && data.player.level || 1,
          stage: data.stage && data.stage.current || 1,
          zone: data.stage && data.stage.zone || 'desert', folderOnly: true
        });
      } catch (e) {}
    }
    saveManualMetaListV2(list);
  })();
}

function chooseNewestSaveV2(a, b) {
  if (!a) return b;
  if (!b) return a;
  return (b.savedAt || 0) > (a.savedAt || 0) ? b : a;
}

function loadLatestFolderSaveV2(cb) {
  cb = cb || function () {};
  var finish = function (folderBest) {
    idbGetAutoV2(function (raw) {
      var cacheBest = null;
      var data = parseSaveTextV2(raw);
      if (data) cacheBest = { data: data, savedAt: Number(data.savedAt) || 0 };
      var best = chooseNewestSaveV2(folderBest, cacheBest);
      if (best) best.data = migrateSave(best.data);
      cb(best);
    });
  };
  if (!window.showDirectoryPicker) { finish(null); return; }
  idbGetDir(function (stored) {
    if (!stored || !isValidSaveDirectoryV2(stored)) { finish(null); return; }
    stored.requestPermission({ mode: 'readwrite' }).then(function (perm) {
      if (perm !== 'granted') { finish(null); return; }
      _saveDir = stored;
      scanManualMetadataV2().then(function () { readFolderAutoV2(finish); }).catch(function () { readFolderAutoV2(finish); });
    }).catch(function () { finish(null); });
  });
}

function saveGameV2(opts) {
  if (_saveSuppressed || typeof G === 'undefined' || !G) return false;
  try {
    G.savedAt = Date.now();
    var raw = JSON.stringify(G);
    if (_saveDir && !_legacyPayloadsCompactedV2) removeLegacyRecordPayloadsV2();
    // 大型完整快照只放 IndexedDB，localStorage 僅保留小型 metadata，避免配額阻塞索引。
    try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
    idbSetAutoV2(raw);
    var meta = saveRecMeta('auto', 'auto_current', AUTO_FOLDER_FILE_V2);
    if (!_saveDir) writeAutoMetaV2(meta);
    return true;
  } catch (e3) { return false; }
}

function ensureSaveFolderV2(cb) {
  if (_saveDir && isValidSaveDirectoryV2(_saveDir)) { cb(null, { dirName: _saveDir.name }); return; }
  openSaveFolderV2(function (err, res) { cb(err, res); }, false);
}

function saveFolderMetaV2(rec) {
  var list = saveIndexV2();
  list.unshift(rec);
  return saveManualMetaListV2(list);
}

function createManualSaveToFolderV2(label) {
  if (!_saveDir) return Promise.reject(new Error('尚未選擇本地存檔資料夾'));
  if (typeof G === 'undefined' || !G) return Promise.reject(new Error('目前沒有可儲存的遊戲進度'));
  G.savedAt = Date.now();
  var raw = JSON.stringify(G);
  idbSetAutoV2(raw);
  var prefix = label ? String(label).replace(/[^a-z0-9_-]+/ig, '_') : 'manual';
  var rec = saveRecMeta('manual', 'manual_' + Date.now().toString(36) + '_' + ri(100, 999),
    'IC_' + prefix + '_' + saveStamp(Date.now()) + '.json');
  return writeRawToFolder(rec.fname, raw).then(function (info) {
      rec.savedAt = Number(info && info.lastModified) || rec.savedAt;
      rec.level = G.player && G.player.level || rec.level;
      rec.stage = G.stage && G.stage.current || rec.stage;
      rec.zone = G.stage && G.stage.zone || rec.zone;
      saveFolderMetaV2(rec);
      return rec;
  });
}

function syncAutoSaveToFolderV2() {
  if (!_saveDir) return Promise.resolve(false);
  return new Promise(function (resolve) {
    idbGetAutoV2(function (raw) {
      var data = parseSaveTextV2(raw) || parseSaveTextV2(localStorage.getItem(SAVE_KEY));
      if (!data) { resolve(false); return; }
      writeRawToFolder(AUTO_FOLDER_FILE_V2, JSON.stringify(data)).then(function (info) {
        writeAutoMetaV2({
          id: 'auto_current', kind: 'auto', runId: data.runId || 1,
          savedAt: Number(info && info.lastModified) || Number(data.savedAt) || Date.now(),
          fname: AUTO_FOLDER_FILE_V2,
          level: data.player && data.player.level || 1,
          stage: data.stage && data.stage.current || 1,
          zone: data.stage && data.stage.zone || 'desert'
        });
        if (typeof UI !== 'undefined' && UI.tab === 'settings') {
          if (typeof renderSaveList === 'function') renderSaveList();
          if (typeof refreshSaveFolderFilesV2 === 'function') refreshSaveFolderFilesV2();
        }
        resolve(true);
      }).catch(function () { resolve(false); });
    });
  });
}

function normalizeSaveDirectoryV2(dir) {
  if (!dir) return Promise.reject(new Error('未選擇資料夾'));
  if (dir.name === 'Idle-RPG') {
    return Promise.reject(new Error('目前選到的是遊戲專案根目錄，請改選 Documents 或 Save 資料夾'));
  }
  if (dir.name === 'Documents') {
    return dir.getDirectoryHandle('Idle_RPG', { create: true })
      .then(function (idle) { return idle.getDirectoryHandle('Save', { create: true }); });
  }
  if (dir.name === 'Idle_RPG') return dir.getDirectoryHandle('Save', { create: true });
  return Promise.resolve(dir);
}

function isValidSaveDirectoryV2(dir) {
  return !!dir && dir.name !== 'Idle-RPG';
}

function listSaveFolderFilesV2() {
  if (!_saveDir) return Promise.resolve([]);
  return (async function () {
    var files = [];
    for await (var ent of _saveDir.values()) {
      if (ent.kind !== 'file') continue;
      try {
        var file = await ent.getFile();
        files.push({ name: ent.name, size: file.size, lastModified: file.lastModified });
      } catch (e) {}
    }
    files.sort(function (a, b) { return (b.lastModified || 0) - (a.lastModified || 0); });
    return files;
  })();
}

function openSaveFolderV2(cb, forceOpen) {
  cb = cb || function () {};
  if (desktopSaveDirV2()) forceOpen = false;   // 桌面版資料夾固定：永遠用既有把手，不叫出選擇器
  if (!window.showDirectoryPicker) { cb(STR(1997)); return; }
  idbGetDir(function (stored) {
    var source;
    if (stored && isValidSaveDirectoryV2(stored) && !forceOpen) {
      source = stored.requestPermission({ mode: 'readwrite' }).then(function (perm) {
        if (perm !== 'granted') throw new Error('需要重新選擇資料夾');
        return stored;
      });
    } else {
      source = window.showDirectoryPicker({ id: 'idle_rpg_save_folder', startIn: 'documents', mode: 'readwrite' });
    }
    source.then(normalizeSaveDirectoryV2).then(function (dir) {
      _saveDir = dir;
      idbSetDir(dir);
      return scanManualMetadataV2()
        .then(function () {
          return new Promise(function (resolve) { readFolderAutoV2(function () { resolve(); }); });
        })
        .then(function () { return listSaveFolderFilesV2(); }).then(function (files) {
        cb(null, { selected: true, dirName: dir.name, files: files });
      });
    }).catch(function (e) {
      cb(e && e.name === 'AbortError' ? STR(1998) : (e.message || STR(1999)));
    });
  });
}

function readSaveRawV2(rec) {
  if (rec && rec.kind === 'auto') {
    /* 自動存檔的檔名依 origin 而定，開機時還可能是從舊檔名回退讀來的，
       所以以 meta 記下的實際檔名優先；那個檔案不在了才退回本 origin 的檔名
       （第一次資料夾同步後 meta 就會被更正成本 origin 的檔名）。 */
    var fname = (rec.fname) || AUTO_FOLDER_FILE_V2;
    if (_saveDir) {
      return _saveDir.getFileHandle(fname, { create: false }).then(readRawTextV2)
        .catch(function (e) {
          if (fname === AUTO_FOLDER_FILE_V2) throw e;
          return _saveDir.getFileHandle(AUTO_FOLDER_FILE_V2, { create: false }).then(readRawTextV2);
        });
    }
    return new Promise(function (resolve) { idbGetAutoV2(function (raw) { resolve(raw || localStorage.getItem(SAVE_KEY)); }); });
  }
  if (rec && rec.fname && _saveDir) return _saveDir.getFileHandle(rec.fname, { create: false }).then(readRawTextV2);
  var raw = rec ? localStorage.getItem(SAVE_REC_PREFIX + rec.id) : null;
  return raw ? Promise.resolve(raw) : Promise.reject(new Error('找不到本地存檔檔案'));
}

function findSaveRecordV2(id) {
  if (id === 'auto_current') return autoSaveMetaV2();
  var found = null;
  saveIndexV2().forEach(function (r) { if (r.id === id) found = r; });
  return found;
}

function loadSaveRecordV2(id) {
  var rec = findSaveRecordV2(id);
  if (!rec) return Promise.reject(new Error('找不到存檔記錄'));
  return readSaveRawV2(rec).then(function (raw) {
    var data = parseSaveTextV2(raw);
    if (!data) throw new Error('存檔格式錯誤');
    // 讀檔後把載入內容視為目前快取，並更新時間，避免重新整理時被較新的舊自動檔覆蓋。
    data = migrateSave(data);
    data.savedAt = Date.now();
    raw = JSON.stringify(data);
    _saveSuppressed = true;
    var meta = {
      id: 'auto_current', kind: 'auto', runId: data.runId || 1, savedAt: data.savedAt,
      fname: AUTO_FOLDER_FILE_V2,
      level: data.player && data.player.level || 1,
      stage: data.stage && data.stage.current || 1,
      zone: data.stage && data.stage.zone || 'desert'
    };
    return new Promise(function (resolve, reject) {
      idbSetAutoV2(raw, function (err) {
        if (err) { reject(err); return; }
        writeAutoMetaV2(meta);
        SaveStorage.reloadIntoSave(data.savedAt);
        resolve(null);
      }, { strict: true });
    });
  });
}

function deleteSaveRecordV2(id) {
  var rec = findSaveRecordV2(id);
  if (!rec) return false;
  var fname = rec.kind === 'auto' ? AUTO_FOLDER_FILE_V2 : rec.fname;
  if (_saveDir) removeFolderFile(fname);
  if (rec.kind !== 'auto') saveManualMetaListV2(saveIndexV2().filter(function (r) { return r.id !== id; }));
  return true;
}

// 新機制入口；舊函式保留供既有存檔格式相容，但不再參與新流程。
MAX_MANUAL_SAVES = MAX_MANUAL_SAVES_V2;
saveIndex = saveIndexV2;
writeSaveIndex = saveManualMetaListV2;
saveGame = saveGameV2;
openSaveFolder = openSaveFolderV2;
syncSaveFolder = syncAutoSaveToFolderV2;
loadLatestFolderSave = loadLatestFolderSaveV2;
loadSaveRecord = loadSaveRecordV2;
deleteSaveRecord = deleteSaveRecordV2;
