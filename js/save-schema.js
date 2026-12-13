'use strict';
/* ============ 存檔格式版本（saveSchema）與上市後的遷移登錄：Steam 任務 F ============
   計畫見 docs/steam/STEAM_RELEASE_PLAN.md 任務 F；規則見 ONE_TIME_MIGRATIONS.md「上市後的存檔遷移」。

   ---- 為什麼需要一個遞增的版本號 ----
   上市前的遷移用「每個遷移一個具名旗標」（taskInsertChestRelicV1…），那套照舊保留、照舊執行。
   但上市後有兩件事是具名旗標做不到的：
   1. 看出存檔「比遊戲新」：Steam 的測試分支、或兩台電腦裝著不同版本時，Steam Cloud 會把新版本寫的存檔
      帶到舊版本的遊戲。舊程式看不懂新旗標，只會靜靜忽略、照常載入，然後下一次自動存檔就把新進度覆寫掉。
      有了版本號，舊遊戲一看到 saveSchema 比自己大就拒絕載入（js/save_origin.js 的攔截畫面）。
   2. 順序明確：遷移依 to 由小到大執行，不再靠程式碼在 migrateSave 裡的擺放位置。

   ---- 版本規則 ----
   - SAVE_SCHEMA_VERSION：這個版本的遊戲寫出的存檔格式。上市基準為 1。
   - 沒有 saveSchema 的存檔（上市前的存檔）視為 0；跑完 migrateSave 既有的相容處理後標成目前版本。
   - 存檔結構有「不相容」的變更時：版本 +1，並在 SAVE_SCHEMA_MIGRATIONS 登錄一筆 { to: 新版本, ... }。
     只是「新增欄位、舊存檔補預設值就能用」的變更不需要升版——mergeDefaults 本來就會補。

   ---- 遷移在哪裡執行 ----
   migrateSave（js/save.js）的最後、所有既有相容處理與 mergeDefaults 之後。
   所以遷移函式看到的是「已補齊預設欄位的存檔」；判斷舊不舊靠版本號，不必在 mergeDefaults 前偷看欄位。
   mergeDefaults 只補缺、不刪欄位，舊結構的值在遷移函式裡仍然讀得到。

   本檔三種環境都會載入：主執行緒 <script>、Worker importScripts、Node vm 測試。 */

var SAVE_SCHEMA_VERSION = 14;

/* 上市後的遷移登錄，依 to 由小到大。每筆：
     { to: 2, name: 'xxxV1', date: 'YYYY-MM-DD', migrate: function (data) { ... } }
   migrate 直接修改 data；必須是純資料轉換（不讀 G、不碰 UI），丟出例外會讓這次讀檔失敗。
   範本與測試寫法見 tests/save-schema.test.cjs 的「遷移範本」。 */
var SAVE_SCHEMA_MIGRATIONS = [{
  to: 2, name: 'taskInsertSkillEvolutionV1', date: '2026-11-20',
  migrate: function (data) {
    if (!data.taskState || typeof data.taskState !== 'object') data.taskState = { idx: 0 };
    var idx = Math.max(0, Math.min(40, Math.floor(Number(data.taskState.idx) || 0)));
    // 依插入後索引逐一平移；尚未越過插入點者，接著完成該新任務。
    if (idx > 4) idx++;
    if (idx > 9) idx++;
    if (idx > 26) idx++;
    data.taskState.idx = idx;
  }
}, {
  to: 3, name: 'taskInsertChestUpgradeV1', date: '2026-11-26',
  migrate: function (data) {
    if (!data.taskState || typeof data.taskState !== 'object') data.taskState = { idx: 0 };
    var idx = Math.max(0, Math.min(43, Math.floor(Number(data.taskState.idx) || 0)));
    // 舊順序14前移至6；已越過新位置者略過前移項，避免重領其他已完成任務。
    if (idx > 5) idx++;
    if (idx > 14) idx--;
    // 新順序11、12與14：恰在插入點者接著做，已越過者略過。
    if (idx > 10) idx += 2;
    if (idx > 13) idx++;
    data.taskState.idx = idx;
  }
}, {
  to: 4, name: 'taskInsertTowerBossV1', date: '2026-11-26',
  migrate: function (data) {
    if (!data.taskState || typeof data.taskState !== 'object') data.taskState = { idx: 0 };
    var idx = Math.max(0, Math.min(46, Math.floor(Number(data.taskState.idx) || 0)));
    // 新順序20及35：恰在插入點者接著做，已越過者略過，避免重領既有獎勵。
    if (idx > 19) idx++;
    if (idx > 34) idx++;
    data.taskState.idx = idx;
  }
}, {
  to: 5, name: 'skillZeroLevelV1', date: '2026-11-27',
  migrate: function (data) {
    if (!data.player) return;
    var p = data.player, skills = p.skills2 || {}, levels = skills.levels || {};
    var max = typeof SG_TIER_MAX_LV === 'number' ? SG_TIER_MAX_LV : 10;
    var spent = 0;
    // 舊制每組第一階免費；只退還實際投入的普通階與所選超神等級。
    if (typeof SKILLS2 !== 'undefined') {
      for (var gid in SKILLS2) {
        var arr = levels[gid] || [];
        for (var i = 0; i < SKILLS2[gid].tiers.length; i++) {
          var lv = Math.max(0, Math.min(max, Math.floor(Number(arr[i]) || 0)));
          spent += Math.max(0, lv - (i === 0 ? 1 : 0));
        }
        var ult = skills.ult && skills.ult[gid];
        if (ult) spent += Math.max(0, Math.min(max, Math.floor(Number(ult.lv) || 0)));
      }
    }
    var masteryMax = typeof SKILL_MASTERY_MAX_LEVEL === 'number' ? SKILL_MASTERY_MAX_LEVEL : 480;
    var mastery = p.skillMastery || { level: 0, xp: 0 };
    var oldLevel = Math.max(0, Math.min(masteryMax, Math.floor(Number(mastery.level) || 0)));
    var rawCredit = Math.floor(Number(skills.legacyPointCredit) || 0);
    var oldCredit = isFinite(rawCredit) ? Math.max(0, rawCredit) : 0;
    var oldTotal = Math.max(oldLevel + oldCredit, spent, 2);
    // 重置先退回原投資，再由同一預算支付兩項初始技能；不將舊免費等級兌換成點數。
    mastery.level = Math.min(masteryMax, Math.max(2, oldLevel));
    p.skillMastery = mastery;
    var credit = Math.max(0, oldTotal - mastery.level);
    var count = Math.floor(Number(skills.upgradeCount) || 0);
    skills.upgradeCount = Math.max(isFinite(count) ? count : 0, spent);
    skills.levels = { knife: [1, 0, 0, 0, 0, 0, 0], fireball: [1, 0, 0, 0, 0, 0, 0] };
    delete skills.ult;
    if (credit > 0) skills.legacyPointCredit = credit;
    else delete skills.legacyPointCredit;
    p.skills2 = skills;
  }
}, {
  to: 6, name: 'taskInsertForgePartsV1', date: '2026-12-02',
  migrate: function (data) {
    if (!data.taskState || typeof data.taskState !== 'object') data.taskState = { idx: 0 };
    var idx = Math.max(0, Math.min(48, Math.floor(Number(data.taskState.idx) || 0)));
    // 新順序7：恰在插入點者接著做，已越過者略過，避免重領既有獎勵。
    if (idx > 6) idx++;
    data.taskState.idx = idx;
  }
}, {
  to: 7, name: 'taskInsertGemSocketV1', date: '2026-12-02',
  migrate: function (data) {
    if (!data.taskState || typeof data.taskState !== 'object') data.taskState = { idx: 0 };
    var idx = Math.max(0, Math.min(49, Math.floor(Number(data.taskState.idx) || 0)));
    // 新順序17：也相容本輪只插入熔爐任務的中間版本。
    if (idx > 16) idx++;
    data.taskState.idx = idx;
  }
}, {
  to: 8, name: 'taskInsertKyaniteV1', date: '2026-12-02',
  migrate: function (data) {
    if (!data.taskState || typeof data.taskState !== 'object') data.taskState = { idx: 0 };
    var idx = Math.max(0, Math.min(50, Math.floor(Number(data.taskState.idx) || 0)));
    // 新順序18：恰在插入點者接著做，已越過者略過，避免重領既有獎勵。
    if (idx > 17) idx++;
    data.taskState.idx = idx;
  }
}, {
  to: 9, name: 'taskInsertEmeraldV1', date: '2026-12-02',
  migrate: function (data) {
    if (!data.taskState || typeof data.taskState !== 'object') data.taskState = { idx: 0 };
    var idx = Math.max(0, Math.min(51, Math.floor(Number(data.taskState.idx) || 0)));
    // 新順序19：也相容本輪只插入藍晶石任務的中間版本。
    if (idx > 18) idx++;
    data.taskState.idx = idx;
  }
}, {
  to: 10, name: 'taskMoveEnhance10V1', date: '2026-12-02',
  migrate: function (data) {
    if (!data.taskState || typeof data.taskState !== 'object') data.taskState = { idx: 0 };
    var idx = Math.max(0, Math.min(52, Math.floor(Number(data.taskState.idx) || 0)));
    // 格式9的第15項移到第24項；中段玩家已領過它，須保留前方以外的已領身份。
    if (idx > 14 && idx < 24) {
      data.taskState.idx = idx - 1;
      data.taskState.enhance10AlreadyClaimed = true;
    } else {
      data.taskState.idx = idx;
      delete data.taskState.enhance10AlreadyClaimed;
    }
  }
}, {
  to: 11, name: 'taskInsertDefenseBothV1', date: '2026-12-03',
  migrate: function (data) {
    if (!data.taskState || typeof data.taskState !== 'object') data.taskState = { idx: 0 };
    var idx = Math.max(0, Math.min(52, Math.floor(Number(data.taskState.idx) || 0)));
    // 新順序25：恰在插入點者接著做，已越過者略過，已領+10的身份標記照舊保留。
    if (idx > 24) idx++;
    data.taskState.idx = idx;
  }
}, {
  to: 12, name: 'taskInsertDefense200V1', date: '2026-12-03',
  migrate: function (data) {
    if (!data.taskState || typeof data.taskState !== 'object') data.taskState = { idx: 0 };
    var idx = Math.max(0, Math.min(53, Math.floor(Number(data.taskState.idx) || 0)));
    // 新順序27：也相容本輪只新增雙防50的中間版本，已領+10標記仍保持。
    if (idx > 26) idx++;
    data.taskState.idx = idx;
  }
}, {
  to: 13, name: 'taskInsertAttributePointsV1', date: '2026-12-11',
  migrate: function (data) {
    if (!data.taskState || typeof data.taskState !== 'object') data.taskState = { idx: 0 };
    var idx = Math.max(0, Math.min(61, Math.floor(Number(data.taskState.idx) || 0)));
    // 第1項後插入：恰在插入點者接新任務，已越過者保持原任務身份，不重發獎勵。
    if (idx > 1) idx++;
    data.taskState.idx = idx;
  }
}, {
  to: 14, name: 'taskReorderEarlyForgeV1', date: '2026-12-13',
  migrate: function (data) {
    var st = data.taskState;
    if (!st) return;
    var oldIdx = Math.floor(Number(st.idx) || 0);
    if (oldIdx <= 3 || oldIdx >= 8) return;
    // 新第 4～8 項依序對應原第 7、8、4、5、6 項。首個未領者成為目前任務。
    var first = 3, oldIndices = [6, 7, 3, 4, 5];
    var firstPending = oldIndices.findIndex(function (index) { return index >= oldIdx; });
    st.idx = first + firstPending;
    st.reorderedClaimed = [];
    oldIndices.forEach(function (index, offset) {
      if (offset > firstPending && index < oldIdx) st.reorderedClaimed.push(first + offset);
    });
  }
}];

function saveSchemaOf(data) {
  var v = data && data.saveSchema;
  return (typeof v === 'number' && v >= 0 && Math.floor(v) === v) ? v : 0;
}

/* 存檔是不是比這個版本的遊戲還新（不能載入，也絕不能被覆寫） */
function saveSchemaTooNew(data, version) {
  return saveSchemaOf(data) > (version === undefined ? SAVE_SCHEMA_VERSION : version);
}

/* 登錄表的自我檢查：回傳錯誤訊息陣列（空陣列＝正確）。測試會呼叫，正式執行時也會先檢查。 */
function saveSchemaRegistryErrors(list, version) {
  var errors = [];
  var prev = 1;
  var names = {};
  (list || []).forEach(function (m, i) {
    if (!m || typeof m.migrate !== 'function') errors.push('#' + i + ' 沒有 migrate 函式');
    if (!m || typeof m.to !== 'number' || Math.floor(m.to) !== m.to) { errors.push('#' + i + ' 的 to 不是整數'); return; }
    if (m.to !== prev + 1) errors.push('#' + i + ' 的 to 應為 ' + (prev + 1) + '（版本必須逐一遞增、不可跳號或重複），實際是 ' + m.to);
    prev = m.to;
    if (!m.name) errors.push('#' + i + ' 沒有 name');
    else if (names[m.name]) errors.push('名稱重複：' + m.name);
    names[m.name] = true;
  });
  if (prev !== version) errors.push('SAVE_SCHEMA_VERSION 是 ' + version + '，但登錄表最後一筆是 ' + prev + '（升版必須同時登錄遷移）');
  return errors;
}

/* 依序套用遷移：fromVersion 是讀檔「當下」的版本（必須在 mergeDefaults 之前取得——
   newGameState 帶著目前版本，補完預設值後舊存檔看起來就跟新的一樣）。
   回傳 { from, to, applied: [名稱...] }。
   存檔比遊戲新時不做任何事，也不把版本號往下改（呼叫端應該早就攔下，這裡只是保險）。 */
function applySaveSchemaMigrations(data, fromVersion, opts) {
  var version = (opts && opts.version !== undefined) ? opts.version : SAVE_SCHEMA_VERSION;
  var list = (opts && opts.migrations) || SAVE_SCHEMA_MIGRATIONS;
  var from = (typeof fromVersion === 'number' && fromVersion >= 0) ? Math.floor(fromVersion) : 0;
  var result = { from: from, to: from, applied: [] };
  if (from > version) return result;
  var errors = saveSchemaRegistryErrors(list, version);
  if (errors.length) throw new Error('存檔遷移登錄表錯誤：' + errors.join('；'));
  for (var i = 0; i < list.length; i++) {
    var m = list[i];
    if (m.to <= from) continue;
    m.migrate(data);
    result.applied.push(m.name);
  }
  data.saveSchema = version;
  result.to = version;
  return result;
}
