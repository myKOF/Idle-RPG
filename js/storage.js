'use strict';
/* ============ 存檔落地層（主執行緒）============
   Worker 沒有 localStorage、IndexedDB 之外的儲存管道，也拿不到 File System Access
   的目錄把手，所以「序列化在 Worker、落地在主執行緒」。本檔就是落地端。

   ---- 為什麼不直接呼叫 save.js 的既有函式 ----
   `saveGameV2` / `createManualSaveToFolderV2` 這些函式都是從主執行緒的 `G` 現場
   序列化。但在 Worker 架構下，主執行緒的 `G` 只是過期鏡像，拿它存檔會回檔。
   所以這裡改成「接收 Worker 給的 json 與 meta」，底層仍**重用** save.js 既有的
   `idbSetAutoV2` / `writeRawToFolder` / `writeAutoMetaV2` / `saveFolderMetaV2`，
   存檔格式與檔名規則因此完全不變，向後相容既有存檔。 */

var SaveStorage = (function () {

  /* 開機存檔的來歷。開機流程用它決定要不要先問過玩家（見 js/save_origin.js）：
       own     這個 origin 自己的自動存檔，或瀏覽器本機快取 → 直接用
       legacy  資料夾裡的舊檔名或更舊的保底檔 → 可能是別的網址留下的，要確認
       foreign 檔名是自己的，但內容標記著別的 origin → 要確認
     fallback 是玩家拒絕接手時的替代品：瀏覽器本機快取那一份（null 代表只能開新遊戲）。
     本機快取（IndexedDB）永遠不必確認——它的作用域就是 origin，不可能是別人寫的。 */
  function bootSaveInfo(best, folderBest, cacheBest) {
    var info = {
      source: 'none', fname: null, savedBy: null, fallback: null,
      originTag: (typeof SAVE_ORIGIN_TAG_V2 === 'string') ? SAVE_ORIGIN_TAG_V2 : ''
    };
    if (!best) return info;
    info.savedBy = (best.data && best.data.savedBy) || null;
    if (best !== folderBest) { info.source = 'own'; return info; }
    info.fname = folderBest.fname || null;
    info.fallback = cacheBest ? cacheBest.data : null;
    info.source = (folderBest.source === 'legacy') ? 'legacy' : 'own';
    if (info.source === 'own' && info.savedBy && info.savedBy !== info.originTag) info.source = 'foreign';
    return info;
  }

  // 遊戲內明確讀檔或重新開局會重載；僅直接接續這次寫入的快取。
  var RESUME_KEY = 'ir_resume_loaded_save';
  function reloadIntoSave(savedAt) {
    try { sessionStorage.setItem(RESUME_KEY, String(savedAt)); } catch (e) {}
    location.reload();
  }

  /* 開機取資料夾與 IndexedDB 較新者，遷移由 Worker 處理。 */
  function readBootSave(cb, allowResume) {
    var resumeAt = 0;
    if (allowResume) {
      try {
        resumeAt = Number(sessionStorage.getItem(RESUME_KEY)) || 0;
        sessionStorage.removeItem(RESUME_KEY);
      } catch (e) {}
    }
    var cache = new Promise(function (resolve) {
      idbGetAutoV2(function (raw) {
        var data = parseSaveTextV2(raw);
        resolve(data ? { data: data, savedAt: Number(data.savedAt) || 0 } : null);
      });
    });
    var folder = new Promise(function (resolve) {
      if (!window.showDirectoryPicker && !desktopDir()) { resolve(null); return; }
      idbGetDir(resolve);
    }).then(function (stored) {
      if (!stored || !isValidSaveDirectoryV2(stored)) return null;
      return stored.requestPermission({ mode: 'readwrite' }).then(function (perm) {
        if (perm !== 'granted') return null;
        _saveDir = stored;
        return new Promise(function (resolve) { readFolderAutoV2(resolve); });
      });
    }).catch(function () { return null; });
    // 等兩種來源後才決定用哪份，避免把較新的桌面／雲端進度蓋掉。
    Promise.all([cache, folder]).then(function (results) {
      var cacheBest = results[0], folderBest = results[1];
      var resume = !!(resumeAt && cacheBest && cacheBest.savedAt === resumeAt);
      var best = resume ? cacheBest : chooseNewestSaveV2(folderBest, cacheBest);
      var info = bootSaveInfo(best, folderBest, cacheBest);
      info.resume = resume;
      info.cacheSave = cacheBest && cacheBest.data;
      info.folderAuto = folderBest ? autoSaveMetaV2() : null;
      // 開始選單的手動檔索引只掃一次。繼續與 Worker 重啟都只需要自動檔。
      if (allowResume && !resume && _saveDir) {
        info.manualScan = Promise.resolve().then(scanManualMetadataV2).catch(function () {});
      }
      cb(best ? best.data : null, info);
    });
  }

  /* 目前已知的最大局號。重新開局要 +1 才不會蓋掉舊局的自動存檔檔案，
     而存檔索引在主執行緒，所以開機時一併告訴 Worker。 */
  function maxRunId() {
    var maxRun = 1;
    try {
      var auto = autoSaveMetaV2();
      if (auto && (auto.runId || 1) > maxRun) maxRun = auto.runId;
    } catch (e) {}
    try {
      saveIndexV2().forEach(function (r) { if ((r.runId || 1) > maxRun) maxRun = r.runId; });
    } catch (e) {}
    return maxRun;
  }

  /* ---- 桌面版：每次自動存檔都同步寫存檔檔 ----
     網頁版的存檔資料夾是選配，每 10 分鐘同步一次就夠；桌面版的存檔檔是 Steam Cloud 唯一能同步的東西
     （IndexedDB 是資料庫檔，不能拿去雲端同步）。若仍是 10 分鐘一次，玩家關掉遊戲時雲端拿到的
     可能是 10 分鐘前的進度，換台電腦就倒退——所以桌面版的 auto／autoNow／shutdown／restart
     在 IndexedDB 寫完後一律接著寫自動存檔檔。

     週期存檔的實體檔失敗可等下次重試；明確立即存檔則必須回報失敗，避免關閉後雲端仍是舊檔。
     嚴格存檔也同步網頁已連接的資料夾。 */
  function isDesktopFolder(dir) { return !!(dir && dir.isDesktop); }
  function desktopDir() { return (typeof DesktopSaveDir !== 'undefined' && DesktopSaveDir) ? DesktopSaveDir : null; }
  function thenAutoFolder(json, meta, done, strict) {
    return function (err, payload) {
      if (err || !_saveDir || (!strict && !isDesktopFolder(_saveDir))) { done(err); return; }
      // 將同一份快照已完成的壓縮結果交給資料夾，避免大型存檔再做一次 gzip。
      var write = function (raw, snapshotMeta, finish) { writeFolderAuto(raw, snapshotMeta, finish, payload); };
      coalescedPersist('folder', write, json, meta, function (folderErr) {
        if (folderErr && !strict) console.error('[storage] 存檔檔寫入失敗（IndexedDB 已寫入，下次自動存檔會重試）:', folderErr);
        done(strict ? folderErr : null);
      }, true);
    };
  }

  /* 自動存檔：完整快照只進 IndexedDB，localStorage 僅留小型 metadata
     （與 saveGameV2 相同策略，避免配額阻塞索引）。 */
  function writeAuto(json, meta, done) {
    done = thenAutoFolder(json, meta, done);
    try {
      if (_saveDir && typeof removeLegacyRecordPayloadsV2 === 'function' && !_legacyPayloadsCompactedV2) {
        removeLegacyRecordPayloadsV2();
      }
      try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
      idbSetAutoV2(json, function (err, payload) {
        if (err) { done(err); return; }
        if (!_saveDir) writeAutoMetaV2(meta);
        done(null, payload);
      });
    } catch (e) { done(e); }
  }

  /* 存檔資料夾同步：把最新快照寫成實體檔案 */
  function writeFolderAuto(json, meta, done, payload) {
    if (!_saveDir) { done(null); return; } // 未連接資料夾不算失敗
    writeRawToFolder(AUTO_FOLDER_FILE_V2, json, payload).then(function (info) {
      var m = {};
      for (var k in meta) m[k] = meta[k];
      m.id = 'auto_current';
      m.kind = 'auto';
      m.fname = AUTO_FOLDER_FILE_V2;
      m.savedAt = Number(info && info.lastModified) || m.savedAt || Date.now();
      writeAutoMetaV2(m);
      done(null);
    }).catch(function (e) { done(e); });
  }

  /* 明確「另存到資料夾」：寫檔 + 更新索引（索引只放 metadata，不放快照）。
     沒接資料夾就該失敗——使用者按的是「存到資料夾」，偷偷存到別處等於騙人。 */
  function writeManualFolder(json, meta, done) {
    if (!_saveDir) { done(new Error('尚未選擇本地存檔資料夾')); return; }
    writeRawToFolder(meta.fname, json).then(function (info) {
      var m = {};
      for (var k in meta) m[k] = meta[k];
      m.savedAt = Number(info && info.lastModified) || m.savedAt || Date.now();
      saveFolderMetaV2(m);
      done(null);
    }).catch(function (e) { done(e); });
  }

  /* 一般手動存檔：與舊路徑的 manualSave 同語意——先寫瀏覽器存檔記錄，
     寫不進去（配額不足）且已連接資料夾時才落地資料夾。

     未連接資料夾的玩家仍可主動另存到瀏覽器存檔記錄。 */
  function writeManual(json, meta, done) {
    // 桌面版：手動存檔直接寫成存檔檔（瀏覽器存檔記錄不會被 Steam Cloud 同步）
    if (isDesktopFolder(_saveDir)) { writeManualFolder(json, meta, done); return; }
    var stored = false;
    try { stored = putSaveRecord(meta, json); } catch (e) { stored = false; }
    if (stored) { done(null); return; }
    if (!_saveDir) { done(new Error('瀏覽器儲存空間不足，且未連接存檔資料夾')); return; }
    writeManualFolder(json, meta, done);
  }

  /* 重新開局：先把新局狀態落地，再重新載入頁面 */
  function writeRestart(json, meta, done) {
    writeAuto(json, meta, function (err) {
      done(err);
      if (!err) {
        if (typeof showLoadingScreen === 'function') showLoadingScreen();
        reloadIntoSave(meta.savedAt);
      }
    });
  }

  var WRITERS = {
    auto: writeAuto,
    autoNow: function (json, meta, done) {
      done = thenAutoFolder(json, meta, done, true); // 關窗前必須確認所有已連接的儲存目標寫完
      // 明確操作需等到IndexedDB交易完成，不以主端鏡像或手動另存檔替代。
      idbSetAutoV2(json, function (err, payload) {
        if (err) { done(err); return; }
        try { writeAutoMetaV2(meta); done(null, payload); } catch (error) { done(error); }
      }, { strict: true });
    },
    shutdown: writeAuto,
    folder: writeFolderAuto,
    manual: writeManual,
    manualFolder: writeManualFolder,
    restart: writeRestart
  };

  /* ---- 落地時機 ----
     實測（後期存檔 800 件、JSON 約 400 KB）：一次自動存檔在主執行緒佔用約 5.9 ms，
     其中約 2.5 ms 是 gzip 前的 Blob 建立、2.7 ms 是 IndexedDB 寫入的同步部分。
     每 15 秒一次，落在 16.7 ms 的畫格預算裡是三分之一格。

     這些成本本身無法在主執行緒消除（壓縮與 IndexedDB API 都只能在這裡做），
     但可以不要卡在畫格中間——自動存檔沒有時效性，晚幾毫秒落地沒有任何差別。

     ⚠️ 只有 auto 與 folder 可以延後。shutdown 是分頁要關了、restart 會接著 reload、
     manual 是使用者按下去等結果——這三種延後就等於可能不會發生。 */
  var DEFERRABLE = { auto: true, folder: true };

  function runWhenIdle(fn) {
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(fn, { timeout: 2000 }); // 逾時強制執行，不能無限延後
      return;
    }
    setTimeout(fn, 0);
  }

  /* ---- 同種類寫入的合併 ----
     auto 與 folder 都是「最新狀態整份覆蓋前一份」的寫入，排隊把舊的依序寫完沒有任何意義：
     每一份都會被下一份蓋掉，中間那些純粹是白花的 gzip 與磁碟 I/O。

     原本這裡沒有任何合併，Worker 送一則就寫一次。平常 15 秒才一則，看不出問題；
     一旦上游短時間內連送多則（補進度時曾放大到每 0.1 秒一則），requestIdleCallback 的
     2 秒 timeout 一定逾時，於是全部擠成連續寫入，主執行緒被塞滿。
     這裡是第二道保險：即使上游又出問題，落地端也只會寫最新的一份。

     被合併掉的請求仍然要回報結果，不能靜靜丟掉——bridge.js 靠這個回呼遞減 _pendingWrites
     （分頁交接要等它歸零），Worker 靠 saveResult 決定 savedAt 要不要退回。
     回報的是「取代它的那次寫入」的真實結果：若那次也失敗就一起退回，
     savedAt 才不會停在一個從未落地的時間點上。

     shutdown與autoNow同樣共用auto佇列並採嚴格立即寫入，舊auto不得在離頁快照之後覆寫。 */
  var _writeSlots = {};   // kind -> { running, startScheduled, next:{json,meta}, waiters:[done] }

  function coalescedPersist(kind, writer, json, meta, done, immediate) {
    var slot = _writeSlots[kind];
    if (!slot) slot = _writeSlots[kind] = { running: false, startScheduled: null, next: null, waiters: [] };
    // 玩家立即存檔與週期auto共用順序；不能讓已排程的舊auto在新進度之後覆蓋。
    var strict = !!immediate || !!(slot.next && slot.next.immediate);
    slot.next = { json: json, meta: meta, writer: strict && kind === 'auto' ? WRITERS.autoNow : writer, immediate: strict };
    slot.waiters.push(done);
    if (slot.running) {
      // 只接手仍在等 idle 的工作。已開始寫入時由 finish 保持順序。
      if (strict && slot.startScheduled) slot.startScheduled();
      return;
    }
    slot.running = true;

    function write() {
      var job = slot.next;
      var waiters = slot.waiters;
      slot.next = null;
      slot.waiters = [];
      var finish = function (err) {
        for (var i = 0; i < waiters.length; i++) {
          try { waiters[i](err); } catch (e) {}
        }
        pump();   // 寫入期間若又有新的請求進來，這裡接著寫最新那份
      };
      try { job.writer(job.json, job.meta, finish); }
      catch (e) { finish(e); }
    }

    function pump() {
      if (!slot.next) { slot.running = false; return; }
      if (slot.next.immediate) { write(); return; }
      // 到 idle 才選快照，讓等待期間送來的新快照可以直接取代舊的。
      var start = function () {
        if (slot.startScheduled !== start) return;
        slot.startScheduled = null;
        write();
      };
      slot.startScheduled = start;
      runWhenIdle(start);
    }
    pump();
  }

  /* Worker 送來的 persist 一律走這裡。done(err) 的結果會回報成 saveResult，
     Worker 靠它決定 savedAt 要不要退回——寫入失敗卻回報成功，會讓離線收益漏算。 */
  function persist(kind, json, meta, done) {
    var writer = WRITERS[kind];
    if (!writer) { done(new Error('unknown persist kind: ' + kind)); return; }
    if (kind === 'autoNow' || kind === 'shutdown') { coalescedPersist('auto', writer, json, meta, done, true); return; }
    if (DEFERRABLE[kind]) { coalescedPersist(kind, writer, json, meta, done); return; }
    try { writer(json, meta, done); }
    catch (e) { done(e); }
  }

  return {
    readBootSave: readBootSave,
    reloadIntoSave: reloadIntoSave,
    maxRunId: maxRunId,
    persist: persist
  };
})();
