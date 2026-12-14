'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ 主執行緒 ⇄ 模擬 Worker 橋接 ============
   負責建立 Worker、配對指令與回應、轉發分頁狀態，並把 Worker 送來的訊息
   分派給註冊的處理函式。

   ---- P1 階段行為（重要）----
   目前只在網址帶 ?worker=1 時啟動，且刻意以「全新遊戲狀態」開機：
     - 不讀取玩家既有存檔
     - 不寫入任何儲存（persist 一律回 ok 但不落地）
   所以此模式下 Worker 跑的是拋棄式狀態，與畫面上正在進行的遊戲互不影響，
   驗證期間玩家存檔零風險。真正的存檔接線在 P2。 */

var WorkerBridge = (function () {
  var WORKER_URL = 'js/worker/sim.worker.js';
  /* Worker 與其模擬層不是由 bundler 產生，瀏覽器可能把舊的 Worker
     腳本留在快取裡。每次修改 Worker 啟動／核心邏輯時更新這個鍵，避免
     使用者刷新後仍執行舊版升級公式。 */
  var WORKER_ASSET_VERSION = '20261214-merge-steam-invasion-v1';
  var _menuPaused = false;
  /* 開機等待：Loading 黑幕期間 Worker 不開始戰鬥，揭幕那一刻才放行。
     否則 Loading 期間模擬照跑、視覺事件堆在佇列，揭幕後一次播出（特效暴增、FPS 掉到個位數）。
     與選單暫停是兩個獨立旗標，Worker 只看兩者的聯集；放行由 main.js 在揭幕時呼叫，
     另有逾時保險，避免任何揭幕路徑漏掉時遊戲永遠停住。 */
  var _startupHold = true, _startupHoldTimer = 0;
  var STARTUP_HOLD_MAX_MS = 20000;
  function effectivePaused() { return _menuPaused || _startupHold; }
  function setMenuPaused(value) {
    _menuPaused = !!value;
    return post(MSG_IN.MENU_PAUSE, { paused: effectivePaused() });
  }
  function releaseStartupHold() {
    if (_startupHoldTimer) { clearTimeout(_startupHoldTimer); _startupHoldTimer = 0; }
    if (!_startupHold) return;
    _startupHold = false;
    post(MSG_IN.MENU_PAUSE, { paused: effectivePaused() });
  }
  function armStartupHoldTimeout() {
    if (!_startupHold || !_started) return;
    if (_startupHoldTimer) clearTimeout(_startupHoldTimer);
    _startupHoldTimer = setTimeout(releaseStartupHold, STARTUP_HOLD_MAX_MS);
  }

  /* ---- 量測模式（P4 用，預設關閉）----
     網址帶 ?measure=1 時，Worker 與主執行緒兩側都會統計訊息規模與耗時。
     平常不啟用，因為算 payload 大小要多做一次序列化，會扭曲被量測的對象。 */
  var MEASURE = typeof location !== 'undefined' && /[?&]measure=1(&|$)/.test(location.search);
  var recvStats = Object.create(null);

  /* 量的是「收到訊息到分派完成」的主執行緒耗時。這是 Worker 架構真正要保護的東西：
     即使模擬在另一條執行緒，訊息處理仍發生在主執行緒上，過大的 payload 一樣會卡畫面。 */
  function recordRecv(type, msg, ms, packedBytes) {
    var s = recvStats[type];
    if (!s) s = recvStats[type] = { count: 0, bytes: 0, maxBytes: 0, ms: 0, maxMs: 0 };
    s.count++;
    s.ms += ms;
    if (ms > s.maxMs) s.maxMs = ms;
    try {
      var bytes = packedBytes || JSON.stringify(msg).length;
      s.bytes += bytes;
      if (bytes > s.maxBytes) s.maxBytes = bytes;
    } catch (e) {}
  }

  function recvSnapshot() {
    if (!MEASURE) return null;
    var out = Object.create(null);
    for (var type in recvStats) {
      var s = recvStats[type];
      out[type] = {
        count: s.count,
        avgBytes: Math.round(s.bytes / s.count),
        maxBytes: s.maxBytes,
        avgMs: +(s.ms / s.count).toFixed(3),
        maxMs: +s.maxMs.toFixed(3)
      };
    }
    return out;
  }

  var _worker = null;
  var _preparedWorker = null;
  var _seq = 0;
  var _pending = {};      // cmd id -> { resolve, reject, name, at }
  var _handlers = {};     // type -> [fn]
  var _started = false;
  /* 尚未落地完成的 persist 筆數。分頁交接時要等它歸零才能放開多分頁鎖——
     主執行緒自己就是落地端，所以這裡是唯一知道「真的寫完了沒」的地方。 */
  var _pendingWrites = 0;
  var _autoNowRequest = null;
  var _autoNowPromise = null;

  function saveAutoNow() {
    if (_autoNowPromise) return _autoNowPromise;
    _autoNowPromise = new Promise(function (resolve, reject) {
      var req = { token: null, results: {}, finished: false };
      _autoNowRequest = req;
      var timer = setTimeout(function () { req.finish(new Error('自動存檔寫入逾時，遊戲仍保持開啟')); }, 10000);
      req.finish = function (error) {
        if (req.finished) return;
        req.finished = true;
        clearTimeout(timer);
        if (_autoNowRequest === req) { _autoNowRequest = null; _autoNowPromise = null; }
        if (error) reject(error); else resolve(true);
      };
      send('save.auto', {}).then(function (token) {
        if (req.finished) return;
        req.token = token;
        if (Object.prototype.hasOwnProperty.call(req.results, token)) req.finish(req.results[token]);
      }, req.finish);
    });
    return _autoNowPromise;
  }

  var stats = {
    booted: false,
    alive: true,
    deadReason: null,
    ticks: 0,
    events: 0,
    errors: 0,
    persists: 0,
    persistErrors: 0,
    /* Worker 最近一次回報的補進度欠帳（秒）。0 代表跟得上進度。
       只有存活監測會讀它——正在補進度的 Worker 是「忙」不是「死」。 */
    catchupSec: 0,
    lastView: null,
    lastDirty: [],
    lastDiag: null,
    lastMeasure: null,
    lastError: null,
    bootedAt: 0
  };

  function on(type, fn) {
    (_handlers[type] || (_handlers[type] = [])).push(fn);
  }

  function emit(type, msg) {
    var list = _handlers[type];
    if (!list) return;
    for (var i = 0; i < list.length; i++) {
      try { list[i](msg); } catch (e) { console.error('[bridge] handler error:', type, e); }
    }
  }

  function post(type, payload) {
    if (!_worker) return false;
    payload = payload || {};
    payload.type = type;
    _worker.postMessage(payload);
    return true;
  }

  /* 送出指令，回傳 Promise。指令是非同步的：呼叫端不得在此之後立刻讀鏡像狀態
     並假設已生效，必須等 resolve 或等下一次 tick。 */
  function send(name, args) {
    return new Promise(function (resolve, reject) {
      if (!_worker) { reject(new Error('worker not started')); return; }
      var invalid = (typeof validateCommand === 'function') ? validateCommand(name, args) : null;
      if (invalid) { reject(new Error(invalid)); return; }
      var id = ++_seq;
      _pending[id] = { resolve: resolve, reject: reject, name: name, at: Date.now() };
      /* 真人操作錄製（js/recorder.js，只在本機 ?record=1 啟用）。這裡是所有玩家操作
         唯一的出口，錄在任何別的地方都一定會漏掉某些路徑。 */
      if (typeof PlayRecorder !== 'undefined' && PlayRecorder.active()) {
        PlayRecorder.onSend(id, name, args);
      }
      /* 真人遊玩記錄（js/play-log.js，只在桌面內測版啟用）。理由同上。 */
      if (typeof PlayLog !== 'undefined' && PlayLog.active()) {
        PlayLog.onSend(id, name, args);
      }
      post(MSG_IN.CMD, { id: id, name: name, args: args || {} });
    });
  }

  /* params 由各面板自行定義；目前只有 inv 使用（{ detailIds:[...] } 索取完整裝備資料）。
     不帶 params 時背包只回傳格子欄位的投影，不含詞條。 */
  function requestPanel(name, params) {
    return post(MSG_IN.PANEL, { name: name, params: params });
  }

  function onMessage(e) {
    _lastMessageAt = Date.now();
    _probeAt = 0; // 有回應就代表還活著，不必等 PONG
    if (!stats.alive) {
      // 誤判自我修復：Worker 若只是被長時間同步操作卡住（大量分解、巨型存檔序列化），
      // 解開後仍會回訊息。偵測門檻刻意保守，但寧可誤判後恢復，也不要漏報真正的死亡。
      stats.alive = true;
      stats.deadReason = null;
      console.info('[bridge] Worker 恢復回應，先前的失效判定為誤判。');
      emit('workerRecovered', { at: Date.now() });
    }
    if (!MEASURE) { dispatch(e.data || {}); return; }
    var msg = e.data || {};
    var packedBytes = msg.result && msg.result.rewardPack ? chestAckSize(msg) : 0;
    var t0 = performance.now();
    dispatch(msg);
    recordRecv(msg.type, msg, performance.now() - t0, packedBytes);
  }

  function dispatch(msg) {
    switch (msg.type) {
      case MSG_OUT.BOOTED:
        stats.booted = true;
        stats.bootedAt = Date.now();
        if (msg.protocolVersion !== WORKER_PROTOCOL_VERSION) {
          console.error('[bridge] 協議版本不符：主執行緒 ' + WORKER_PROTOCOL_VERSION +
            '，Worker ' + msg.protocolVersion + '。請清除快取重新載入。');
        }
        break;
      case MSG_OUT.TICK:
        stats.ticks++;
        stats.catchupSec = msg.catchup || 0;
        stats.lastView = msg.view;
        stats.lastDirty = msg.dirty || [];
        stats.lastDiag = msg.diag || null;
        stats.hitRate = msg.hitRate || 0;   // 每遊戲秒的玩家傷害計算次數（FPS 疊層顯示）
        if (msg.slow) stats.lastSlow = msg.slow;   // 最近一次 ≥100ms 的 Worker loop 與各階段耗時
        if (msg.measure) stats.lastMeasure = msg.measure;
        stats.events += (msg.events || []).length;
        break;
      case MSG_OUT.VISUAL:
        stats.events += (msg.events || []).length;
        break;
      case MSG_OUT.ACK:
        if (msg.ok && msg.result && msg.result.rewardPack) chestUnpackResult(msg.result);
        var p = _pending[msg.id];
        if (p) {
          delete _pending[msg.id];
          if (msg.ok) p.resolve(msg.result);
          else p.reject(new Error(msg.error || ('command failed: ' + p.name)));
        }
        break;
      case MSG_OUT.PERSIST:
        stats.persists++;
        _pendingWrites++;
        var autoNowRequest = typeof PERSIST_KINDS !== 'undefined' && msg.kind === PERSIST_KINDS.AUTO_NOW ? _autoNowRequest : null;
        SaveStorage.persist(msg.kind, msg.payload.json, msg.payload.meta, function (err) {
          _pendingWrites--;
          if (!err) stats.lastPersistOkAt = Date.now();   // 診斷：存檔是否真的落地（寫入卡死時後續存檔會被合併擋住）
          // 桌面版：落地成功的進度才轉給 Steam 排行榜（網頁版是空操作，見 js/desktop-leaderboards.js）
          if (!err && msg.payload.lb && typeof DesktopLeaderboards !== 'undefined') DesktopLeaderboards.onPersist(msg.payload.lb);
          if (err) {
            stats.persistErrors++;
            stats.lastError = { where: 'persist:' + msg.kind, message: err.message || String(err) };
            console.error('[bridge] 存檔寫入失敗（' + msg.kind + '）:', err);
          }
          post(MSG_IN.SAVE_RESULT, { token: msg.token, ok: !err, error: err ? (err.message || String(err)) : undefined });
          if (autoNowRequest && !autoNowRequest.finished) {
            autoNowRequest.results[msg.token] = err || null;
            if (autoNowRequest.token === msg.token) autoNowRequest.finish(err);
          }
        });
        break;
      case MSG_OUT.ERROR:
        stats.errors++;
        stats.lastError = msg;
        console.error('[worker] ' + msg.where + ': ' + msg.message, msg.stack || '');
        break;
    }
    emit(msg.type, msg);
  }

  /* ---- 存活監測 ----
     主執行緒沒有自己的模擬迴圈（P5 起舊路徑已移除），
     所以 Worker 一旦死掉，遊戲會靜靜凍結而且**停止存檔**——玩家不會看到任何錯誤，
     只會在下次開啟時發現進度回到十幾秒前。所以死亡必須被偵測並說出來。

     判定方式：一段時間沒收到任何訊息就送 PING，等不到 PONG 才算死。
     不直接用「沒有 tick」判定，因為瀏覽器對背景分頁的計時器降頻會讓 tick 變稀疏，
     那是正常行為（v9 起模擬本身不會停）；分頁隱藏期間一律不判定，切回前景時重置計時。 */
  var STALL_CHECK_MS = 3000;   // 監測間隔
  var STALL_AFTER_MS = 5000;   // 靜默多久才開始探測
  var PONG_TIMEOUT_MS = 4000;  // 探測後等 PONG 的上限

  /* 補進度期間放寬門檻。分頁被瀏覽器凍結數小時後回到前景，Worker 會有一大筆欠帳要補，
     那段期間它與主執行緒都比平常忙，訊息的往返會變慢——但它是在工作，不是死了。
     用平常的門檻判死，代價是 restartWorker 會終止它、重新讀檔開機，
     已經補完的那段進度直接丟掉，改用固定費率的離線收益結算（收益模型完全不同）。
     寧可晚二十秒才發現真正的死亡，也不要殺掉一顆正在工作的 Worker。 */
  var CATCHUP_STALL_AFTER_MS = 30000;
  var CATCHUP_PONG_TIMEOUT_MS = 20000;
  var _lastMessageAt = 0;
  var _probeAt = 0;
  var _watchdogTimer = 0;
  var _visibilityBound = false;

  /* 分頁顯示狀態。v9 起 Worker 不因隱藏而改變模擬行為（背景＝在線掛機），
     這則訊息只用來讓 Worker 在切走時落地一次存檔。

     PiP（迷你監控視窗）狀態不再轉發：它當初存在的唯一理由是「觀戰中要豁免背景休眠」，
     休眠機制移除後就沒有接收端了。PiP 功能本身不受影響（狀態在 ui.js 的 MINI）。 */
  function postVisibility() {
    return post(MSG_IN.VISIBILITY, { hidden: !!(typeof GameVisibility !== 'undefined' ? GameVisibility.isHidden() : document.hidden), at: Date.now() });
  }

  /* ---- 失效後自動重啟 ----
     這是掛機遊戲，玩家多半把分頁丟在背景。Worker 死掉時畫面看起來還在，但時間停了：
     不打怪、不掉東西、不存檔。若只顯示遮罩等玩家按重新載入，背景掛機那幾小時就整段作廢。

     所以偶發性失效一律自動重啟，玩家無感，最多損失一次自動存檔的間隔（15 秒）。

     但不能無限重啟：若崩潰是存檔資料本身造成的，就會變成掛掉→重啟→掛掉的迴圈，
     玩家看到的是「遊戲好像在跑但進度一直不動」，比直接報錯更難查。所以設連續上限，
     超過就停手、顯示遮罩讓玩家知道要處理存檔。

     連續計數只在「撐過 HEALTHY_UPTIME_MS 都沒事」時歸零——玩很久之後偶爾各壞一次，
     不該累積成放棄。 */
  var MAX_RESTARTS = 3;
  var HEALTHY_UPTIME_MS = 120000;
  var RESTART_DELAY_MS = 500;
  var _restartCount = 0;
  var _restartTimer = 0;
  var _bootOpts = null;

  /* 安全模式：跳過離線結算開機。玩家是從遮罩上主動選進來的，代表前面已經失敗過，
     這時再自動重啟只會蓋掉他想看的錯誤，所以安全模式下不自動重啟。 */
  function safeMode() {
    return typeof location !== 'undefined' && /[?&]safe=1(&|$)/.test(location.search);
  }

  /* Worker 沒了，等在 Promise 上的指令永遠不會有 ACK。不主動 reject 的話，
     UI 那邊的單飛鎖會一直卡著，重啟後對應的按鈕全部按不動。 */
  function rejectPendingCommands(reason) {
    var ids = Object.keys(_pending);
    for (var i = 0; i < ids.length; i++) {
      var p = _pending[ids[i]];
      delete _pending[ids[i]];
      try { p.reject(new Error('worker-restart: ' + reason)); } catch (e) {}
    }
    return ids.length;
  }

  function giveUp(reason) {
    stats.deadReason = reason;
    console.error('[bridge] Worker 已失去回應（' + reason + '）且自動重啟 ' + MAX_RESTARTS +
      ' 次仍失敗。模擬與自動存檔已停止，請重新載入頁面；' +
      '若重複發生，請用安全模式（網址加 &safe=1）開機並匯出存檔。');
    emit('workerDead', { reason: reason, at: Date.now(), restarts: _restartCount, gaveUp: true });
  }

  function restartWorker(reason) {
    if (_watchdogTimer) { clearInterval(_watchdogTimer); _watchdogTimer = 0; }
    if (_worker) {
      _worker.onmessage = null;
      _worker.onerror = null;
      try { _worker.terminate(); } catch (e) {}
      _worker = null;
    }
    _started = false;
    stats.booted = false;
    stats.bootedAt = 0;
    _probeAt = 0;

    /* 重新從儲存讀出存檔，而不是沿用開機時那份：Worker 死掉前可能已經存過好幾次，
       用開機那份會把中間的進度全部丟掉。讀不到就退回開機那份。 */
    var fallback = _bootOpts || {};
    var relaunch = function (save, maxRunId) {
      if (!start({ save: save || fallback.save || null,
                   maxRunId: maxRunId || fallback.maxRunId || 1,
                   _isRestart: true })) {
        giveUp(STR(1934, reason));
      }
    };
    if (typeof SaveStorage !== 'undefined' && typeof SaveStorage.readBootSave === 'function') {
      try {
        SaveStorage.readBootSave(function (save, info) {
          if (fallback.startedAt) {
            // 開始選單已選定本局。首份新快照落地前，重啟沿用該次選擇。
            save = info && info.cacheSave;
            var runId = fallback.save ? fallback.save.runId || 1 : fallback.maxRunId;
            if (!save || (save.runId || 1) !== runId || !(Number(save.savedAt) >= fallback.startedAt)) save = null;
          }
          relaunch(save, fallback.startedAt ? fallback.maxRunId :
            (typeof SaveStorage.maxRunId === 'function') ? SaveStorage.maxRunId() : 0);
        });
        return;
      } catch (e) {}
    }
    relaunch(null, 0);
  }

  function markWorkerDead(reason) {
    if (!stats.alive) return; // 只報一次
    stats.alive = false;
    stats.deadReason = reason;

    var dropped = rejectPendingCommands(reason);

    if (safeMode() || _restartCount >= MAX_RESTARTS) {
      giveUp(reason);
      return;
    }

    _restartCount++;
    console.warn('[bridge] Worker 失去回應（' + reason + '），自動重啟第 ' + _restartCount +
      '／' + MAX_RESTARTS + ' 次' + (dropped ? STR(1935, dropped) : '') + '。');
    emit('workerRestarting', { reason: reason, at: Date.now(), attempt: _restartCount, max: MAX_RESTARTS });
    if (_restartTimer) clearTimeout(_restartTimer);
    _restartTimer = setTimeout(function () { _restartTimer = 0; restartWorker(reason); }, RESTART_DELAY_MS);
  }

  function watchdog() {
    if (!_worker || !stats.booted || !stats.alive) return;
    /* 撐過這段時間就把連續失敗計數歸零。玩很久之後偶爾各壞一次，不該累積成放棄；
       真正的存檔問題會在開機後很快連續復發，撐不到這個門檻。 */
    if (_restartCount > 0 && stats.bootedAt && Date.now() - stats.bootedAt > HEALTHY_UPTIME_MS) {
      console.info('[bridge] Worker 已穩定運作 ' + Math.round(HEALTHY_UPTIME_MS / 1000) +
        ' 秒，重啟計數歸零。');
      _restartCount = 0;
    }
    // 背景分頁：節流與模擬休眠都會讓訊息停止，不能當成死亡
    if (typeof document !== 'undefined' && (typeof GameVisibility !== 'undefined' ? GameVisibility.isHidden() : document.hidden)) { _lastMessageAt = Date.now(); return; }
    var now = Date.now();
    var catchingUp = stats.catchupSec > 0;
    var stallAfter = catchingUp ? CATCHUP_STALL_AFTER_MS : STALL_AFTER_MS;
    var pongTimeout = catchingUp ? CATCHUP_PONG_TIMEOUT_MS : PONG_TIMEOUT_MS;
    if (_probeAt) {
      if (now - _probeAt > pongTimeout) {
        markWorkerDead(STR(1937, (catchingUp ? STR(1936) : '')));
      }
      return;
    }
    if (now - _lastMessageAt > stallAfter) {
      _probeAt = now;
      post(MSG_IN.PING, { t: now });
    }
  }

  /* 決定論測試模式：本機 + 網址帶 ?seed=N。細節見 js/worker/sim.worker.js 檔頭 installTestSeed。 */
  function isDeterministicTest() {
    var loc = (typeof location !== 'undefined') ? location : null;
    if (!loc) return false;
    var host = loc.hostname;
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1') return false;
    return /[?&]seed=\d+(&|$)/.test(loc.search || '');
  }

  function workerScriptUrl() {
    // 量測、種子與語言都由既有網址設定傳給 Worker，預載與正式啟動使用同一個 URL。
    var query = ['v=' + WORKER_ASSET_VERSION, 'chain=20260929-thunder-single'];
    if (MEASURE) query.push('measure=1');
    var seedMatch = /[?&]seed=(\d+)(&|$)/.exec((typeof location !== 'undefined' && location.search) || '');
    if (seedMatch) query.push('seed=' + seedMatch[1]);
    if (typeof STRING_DATA_VERSION !== 'undefined') query.push('sv=' + STRING_DATA_VERSION);
    if (typeof DEMON_REALM_DATA_VERSION !== 'undefined') query.push('dv=' + DEMON_REALM_DATA_VERSION);
    if (typeof Strings !== 'undefined' && Strings.getLang() !== 'zh-TW') query.push('lang=' + Strings.getLang());
    return WORKER_URL + '?' + query.join('&');
  }

  function prepare() {
    if (_started || _preparedWorker) return;
    try {
      var url = workerScriptUrl();
      var worker = new Worker(url);
      _preparedWorker = { url: url, worker: worker };
      // 只載入腳本；收到正式 BOOT 之前不讀檔、不啟動模擬。
      worker.onerror = function () {
        if (_preparedWorker && _preparedWorker.worker === worker) _preparedWorker = null;
        worker.terminate();
      };
    } catch (e) { /* 真正開局時會照常重試並顯示失敗原因。 */ }
  }

  function start(opts) {
    if (_started) return true;
    opts = opts || {};
    var isRestart = !!opts._isRestart;
    /* 決定論測試模式一律以全新角色開機，不讀既有存檔。
       讀檔開機會觸發離線結算（依真實經過時間補收益），那是不可重現的，
       交叉驗證只要有它就永遠對不上。順帶讓測試不去動測試用 origin 的既有存檔。
       安全邊界與 js/gm_exec.js 一致：只認本機 hostname。 */
    if (isDeterministicTest()) opts = { save: null, maxRunId: opts.maxRunId || 1, _isRestart: isRestart };
    if (!isRestart) {
      _bootOpts = { save: opts.save || null, maxRunId: opts.maxRunId || 1, startedAt: opts.startedAt };
    }
    /* 重啟時先把 alive 拉回來，否則新 Worker 的第一則訊息會走進 onMessage 的
       誤判自我修復分支，對玩家喊「先前的失效判定為誤判」——這次不是誤判。 */
    if (isRestart) { stats.alive = true; stats.deadReason = null; }
    try {
      var url = workerScriptUrl();
      if (_preparedWorker && _preparedWorker.url !== url) {
        _preparedWorker.worker.terminate();
        _preparedWorker = null;
      }
      _worker = _preparedWorker ? _preparedWorker.worker : new Worker(url);
      _preparedWorker = null;
    } catch (e) {
      console.error('[bridge] 無法建立 Worker（以 file:// 開啟時瀏覽器會封鎖，請用開發伺服器）：', e);
      return false;
    }
    _started = true;
    if (!isRestart) armStartupHoldTimeout();
    _worker.onmessage = onMessage;
    _worker.onerror = function (err) {
      stats.errors++;
      stats.lastError = { where: 'worker-onerror', message: err.message, stack: err.filename + ':' + err.lineno };
      console.error('[bridge] worker error:', err.message, err.filename + ':' + err.lineno);
      // 開機前就出錯代表 Worker 根本沒起來（載入失敗、語法錯誤），直接判定失效
      if (!stats.booted) markWorkerDead(STR(1938, err.message));
    };

    _lastMessageAt = Date.now();
    // 新起的 Worker 沒有欠帳；不歸零的話，死在補進度中途會讓放寬過的門檻一直留著
    stats.catchupSec = 0;
    /* 錄製器要的是「這一場從哪個狀態開始」。重播必須從同一份存檔開機，
       所以在送出 BOOT 的同一個地方取，取別處都可能已經不是開機時的那一份。
       重啟時不會重取（錄製器自己只認第一次），否則起點會被中途的狀態蓋掉。 */
    if (typeof PlayRecorder !== 'undefined' && PlayRecorder.active()) {
      PlayRecorder.onBoot(opts.save || null);
    }
    post(MSG_IN.BOOT, {
      save: opts.save || null, now: Date.now(),
      maxRunId: opts.maxRunId || 1, safeMode: safeMode(), menuPaused: effectivePaused()
    });

    // 初始狀態也要送：分頁若在隱藏狀態下被載入就不會有 visibilitychange，
    // Worker 也就永遠等不到第一次「切走時落地」的觸發點
    postVisibility();
    // 重啟時不重複註冊：監聽器掛在 document 上，不隨 Worker 消滅
    if (!_visibilityBound) {
      _visibilityBound = true;
      function onVisibilityChange() {
        // 切回前景時重置靜默計時：隱藏期間沒有訊息是正常的，不能算進去
        if (!(typeof GameVisibility !== 'undefined' ? GameVisibility.isHidden() : document.hidden)) { _lastMessageAt = Date.now(); _probeAt = 0; }
        postVisibility();
      }
      document.addEventListener('visibilitychange', onVisibilityChange);
      document.addEventListener('gamevisibilitychange', onVisibilityChange);
    }

    _watchdogTimer = setInterval(watchdog, STALL_CHECK_MS);
    if (isRestart) {
      console.info('[bridge] Worker 已重啟（第 ' + _restartCount + '／' + MAX_RESTARTS + ' 次）。');
      emit('workerRestarted', { at: Date.now(), attempt: _restartCount, max: MAX_RESTARTS });
    } else {
      console.info('[bridge] Worker 已啟動' + (opts.save ? '' : STR(1939)) +
        (safeMode() ? STR(1940) : '') +
        '。輸入 WorkerBridge.status() 查看狀態。');
    }
    return true;
  }

  function stop() {
    if (_preparedWorker) { _preparedWorker.worker.terminate(); _preparedWorker = null; }
    if (_watchdogTimer) { clearInterval(_watchdogTimer); _watchdogTimer = 0; }
    if (_restartTimer) { clearTimeout(_restartTimer); _restartTimer = 0; }
    if (_worker) { _worker.terminate(); _worker = null; }
    _started = false;
    stats.booted = false;
  }

  function status() {
    return {
      started: _started,
      booted: stats.booted,
      alive: stats.alive,
      deadReason: stats.deadReason,
      safeMode: safeMode(),
      restarts: _restartCount,
      maxRestarts: MAX_RESTARTS,
      slowLoop: stats.lastSlow || null,
      hitRate: stats.hitRate || 0,
      persistAgeSec: stats.lastPersistOkAt ? Math.round((Date.now() - stats.lastPersistOkAt) / 1000) : null,
      silentMs: _lastMessageAt ? (Date.now() - _lastMessageAt) : null,
      upTimeSec: stats.bootedAt ? Math.round((Date.now() - stats.bootedAt) / 1000) : 0,
      ticks: stats.ticks,
      events: stats.events,
      errors: stats.errors,
      persists: stats.persists,
      catchupSec: stats.catchupSec,
      pendingCommands: Object.keys(_pending).length,
      persistErrors: stats.persistErrors,
      lastDirty: stats.lastDirty,
      lastView: stats.lastView,
      shimDiag: stats.lastDiag,
      /* ?measure=1 才有值。worker 是送出端（structured clone 成本），
         main 是接收端（主執行緒分派耗時），兩者要分開看。 */
      measure: MEASURE ? { worker: stats.lastMeasure, main: recvSnapshot() } : null,
      lastError: stats.lastError
    };
  }

  /* ---- 等待寫入落地 ----
     指令的 Promise 在 Worker 回 ACK 時就 resolve，但那時檔案**還沒寫進磁碟**：Worker 只是
     序列化完並發出 persist 訊息，實際落地在主執行緒非同步進行。所以「存檔完成後刷新資料夾
     清單」若直接接在 ACK 後面，掃到的是還沒有那個新檔案的資料夾——玩家會以為存檔失敗，
     得自己按一次「重新掃描」才看得到。

     訊息順序是可靠的：Worker 先 post persist 再 post ack，postMessage 保證投遞順序，
     因此 ACK 的處理程序執行時 _pendingWrites 必定已經加上去了，不會發生「還沒開始寫就
     判定已排空」。

     逾時仍然回呼（帶錯誤）：呼叫端多半是要刷新畫面，永遠不回呼會讓畫面卡在等待狀態，
     比晚一點刷新更糟。

     ⚠️ 分頁交接（handoff）另有一份自己的排空迴圈，刻意不共用：它必須連「ACK 永遠不回來」
     都能脫身，所以逾時計時器是獨立於指令 Promise 起算的。合併兩者會弄丟那個保護。 */
  var DRAIN_POLL_MS = 50;
  var DRAIN_TIMEOUT_MS = 8000;

  function whenWritesDrained(done, timeoutMs) {
    if (typeof done !== 'function') return;
    var limit = timeoutMs > 0 ? timeoutMs : DRAIN_TIMEOUT_MS;
    var deadline = Date.now() + limit;
    var poll = function () {
      if (_pendingWrites <= 0) { done(null); return; }
      if (Date.now() >= deadline) { done(new Error('存檔落地逾時')); return; }
      setTimeout(poll, DRAIN_POLL_MS);
    };
    poll();
  }

  /* ---- 分頁交接 ----
     另一個分頁要接管時，這顆 Worker 必須先把進度落地再停止。順序是硬要求：
     接管方是在拿到鎖之後才去讀存檔的，若這裡放手在先、落地在後，舊資料會在新分頁
     讀完之後才寫進去，直接蓋掉——e85ff42 修掉的就是這個形狀的競態。

     done() 代表「可以放手了」。逾時仍然放手：接管方最多只等 10 秒，卡在這裡不放
     只會讓玩家兩個分頁都動不了，而最壞情況也不過是損失一次自動存檔間隔的進度。 */
  var HANDOFF_TIMEOUT_MS = 3000;
  var HANDOFF_DRAIN_MS = 50;

  function handoff(done) {
    var finished = false;
    var finish = function () {
      if (finished) return;
      finished = true;
      stop();
      done();
    };
    if (!_worker || !stats.booted) { finish(); return; }
    var timer = setTimeout(function () {
      console.warn('[bridge] 分頁交接的存檔落地逾時，仍交出控制權。');
      finish();
    }, HANDOFF_TIMEOUT_MS);
    var drain = function () {
      if (finished) return;
      if (_pendingWrites <= 0) { clearTimeout(timer); finish(); return; }
      setTimeout(drain, HANDOFF_DRAIN_MS);
    };
    send('app.handoff').then(null, function (err) {
      console.warn('[bridge] 交接指令失敗，仍嘗試等待既有寫入完成：', err && err.message);
    }).then(drain);
  }

  /* 執行中讀檔：主執行緒讀出存檔內容後交 Worker 替換整份狀態，不需要 reload */
  function loadSave(save) {
    return post(MSG_IN.LOAD, { save: save });
  }

  /* P5 起 Worker 是唯一路徑，舊單執行緒路徑已移除。
     保留這支函式是因為 gm.js 等處還在問，恆真即可；日後可一併清掉。 */
  function enabled() {
    return true;
  }

  return {
    start: start, stop: stop, send: send, on: on, loadSave: loadSave, handoff: handoff,
    requestPanel: requestPanel, status: status, enabled: enabled, safeMode: safeMode, isDeterministicTest: isDeterministicTest,
    prepare: prepare, whenWritesDrained: whenWritesDrained, saveAutoNow: saveAutoNow,
    setMenuPaused: setMenuPaused, releaseStartupHold: releaseStartupHold
  };
})();
