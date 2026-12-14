'use strict';
/* ============ Steam 排行榜（主行程）============
   計畫與決策見 docs/steam/STEAM_RELEASE_PLAN.md 4.9。

   ---- 為什麼不用 steamworks.js ----
   steamworks.js 0.4.0（npm 上的最新版）沒有排行榜 API。它帶的 steam_api64.dll 本身有排行榜的 flat API，
   所以這裡用 koffi（FFI，預編譯、不必裝編譯器）直接呼叫同一份 dll。
   一定要在 steamworks.js init 成功之後才 bindNative：用「只寫檔名」的方式載入 steam_api64.dll，
   Windows 會交回行程裡已經載入、已經 SteamAPI_Init 過的那一份；若另外載入一份，裡面的全域狀態是空的。

   ---- 非同步結果怎麼拿 ----
   Steam 的 Find／Upload／Download 都回傳 SteamAPICall_t，結果稍後才到。我們用 ISteamUtils 的
   IsAPICallCompleted／GetAPICallResult 輪詢自己的那幾個 call。
   但 steamworks.js 每秒 30 次的 runCallbacks（manual dispatch）會把「所有」完成的 call 結果取走，
   誰先拿到算誰的——2026-12-14 用 480 實測：輪詢慢一點就拿到 InvalidHandle（結果已被取走），讀榜失敗。
   所以：有 call 在等時 holdsCallbacks() 回 true，electron/steam.cjs 據此暫停 steamworks.js 的 runCallbacks，
   由這裡的輪詢自己 RunFrame 推進；拿到結果就放行。暫停最多 HOLD_MAX_MS，Steam 的其他回呼只是晚一點派送，不會遺失。

   ---- 分兩層 ----
   bindNative(koffi, dll)：只負責把 C 函式包成 JS 函式，沒有邏輯（要真的 Steam 才能跑，靠 480 實機驗證）。
   create({ native })    ：排行榜邏輯（handle 快取、KeepBest 去重、輪詢、逾時、全部操作排隊），
                           native 可注入假的，單元測試在 tests/desktop-leaderboards.test.cjs。

   ---- 一律容錯 ----
   沒有 native（Steam 沒接、koffi 載不起來、dll 缺介面）＝排行榜關閉，所有呼叫回傳 enabled:false 的空結果。
   後台還沒建立的排行榜（FindLeaderboard 找不到）只記一次日誌，本次執行不再重查。 */

var LB_NAME_RE = /^LB_[A-Z0-9_]{1,60}$/;
var INT32_MAX = 2147483647;

/* Steamworks 列舉與回呼編號（SDK public/steam/isteamuserstats.h） */
var UPLOAD_KEEP_BEST = 1;                                       // k_ELeaderboardUploadScoreMethodKeepBest
var REQUEST = { global: 0, aroundUser: 1, friends: 2 };         // ELeaderboardDataRequest
var CALLBACK = { find: 1104, downloaded: 1105, uploaded: 1106 }; // k_iSteamUserStatsCallbacks(1100) + 4／5／6
var MAX_ENTRIES = 100;     // 一次最多下載幾筆（介面只需要前幾名與自己附近）

function noop() {}

/* 64 位元的 handle／SteamID：koffi 在安全整數範圍內回 Number，超過回 BigInt。一律轉字串給畫面，
   往回傳給 dll 時再轉 BigInt。 */
function idString(v) { return typeof v === 'bigint' ? v.toString() : String(v); }
function isZero(v) { return v === 0 || v === 0n || v == null; }

/* ---- 原生層：koffi 包 steam_api64.dll 的 flat API ----
   結構排列依 Windows 的 VALVE_CALLBACK_PACK_LARGE（pack 8）；koffi 的預設對齊與之相同，
   大小已在 tests 裡核對：Find 16、Downloaded 24、Uploaded 32、Entry 32 bytes。
   介面版本：steamworks.js 帶的 dll 是 UserStats v012／Utils v010／Friends v017，SDK 1.65 是 v013／v011／v018；
   排行榜相關函式在這幾版之間沒有變，兩種都試。 */
function bindNative(koffi, dll) {
  var lib = koffi.load(dll);
  function fn(name, ret, args) {
    try { return lib.func(name, ret, args); } catch (e) { return null; }
  }
  function first(list) {
    for (var i = 0; i < list.length; i++) if (list[i]) return list[i];
    return null;
  }
  var accUserStats = first([fn('SteamAPI_SteamUserStats_v013', 'void *', []), fn('SteamAPI_SteamUserStats_v012', 'void *', [])]);
  var accUtils = first([fn('SteamAPI_SteamUtils_v011', 'void *', []), fn('SteamAPI_SteamUtils_v010', 'void *', [])]);
  var accFriends = first([fn('SteamAPI_SteamFriends_v018', 'void *', []), fn('SteamAPI_SteamFriends_v017', 'void *', [])]);
  var accUser = first([fn('SteamAPI_SteamUser_v023', 'void *', [])]);
  if (!accUserStats || !accUtils) throw new Error('steam_api64.dll 沒有 ISteamUserStats／ISteamUtils 介面');

  var FindT = koffi.struct({ lb: 'uint64', found: 'uint8' });
  var DownT = koffi.struct({ lb: 'uint64', entries: 'uint64', count: 'int' });
  var UpT = koffi.struct({ ok: 'uint8', lb: 'uint64', score: 'int32', changed: 'uint8', rankNew: 'int', rankPrev: 'int' });
  var EntryT = koffi.struct({ user: 'uint64', rank: 'int32', score: 'int32', details: 'int32', ugc: 'uint64' });
  var outBool = koffi.out(koffi.pointer('bool'));

  var findLb = lib.func('SteamAPI_ISteamUserStats_FindLeaderboard', 'uint64', ['void *', 'str']);
  var uploadLb = lib.func('SteamAPI_ISteamUserStats_UploadLeaderboardScore', 'uint64',
    ['void *', 'uint64', 'int', 'int32', 'int32 *', 'int']);
  var downloadLb = lib.func('SteamAPI_ISteamUserStats_DownloadLeaderboardEntries', 'uint64',
    ['void *', 'uint64', 'int', 'int', 'int']);
  var entryCount = lib.func('SteamAPI_ISteamUserStats_GetLeaderboardEntryCount', 'int', ['void *', 'uint64']);
  var getEntry = lib.func('SteamAPI_ISteamUserStats_GetDownloadedLeaderboardEntry', 'bool',
    ['void *', 'uint64', 'int', koffi.out(koffi.pointer(EntryT)), 'int32 *', 'int']);
  var isDone = lib.func('SteamAPI_ISteamUtils_IsAPICallCompleted', 'bool', ['void *', 'uint64', outBool]);
  function resultFn(T) {
    return lib.func('SteamAPI_ISteamUtils_GetAPICallResult', 'bool',
      ['void *', 'uint64', koffi.out(koffi.pointer(T)), 'int', 'int', outBool]);
  }
  var results = {
    find: { get: resultFn(FindT), size: koffi.sizeof(FindT), cb: CALLBACK.find },
    downloaded: { get: resultFn(DownT), size: koffi.sizeof(DownT), cb: CALLBACK.downloaded },
    uploaded: { get: resultFn(UpT), size: koffi.sizeof(UpT), cb: CALLBACK.uploaded }
  };
  var personaName = fn('SteamAPI_ISteamFriends_GetFriendPersonaName', 'str', ['void *', 'uint64']);
  var requestInfo = fn('SteamAPI_ISteamFriends_RequestUserInformation', 'bool', ['void *', 'uint64', 'bool']);
  var getSteamId = fn('SteamAPI_ISteamUser_GetSteamID', 'uint64', ['void *']);
  var getPipe = fn('SteamAPI_GetHSteamPipe', 'int32', []);
  var manualRunFrame = fn('SteamAPI_ManualDispatch_RunFrame', 'void', ['int32']);

  /* 介面指標在 SteamAPI_Init 之後才有；每次取（便宜），Steam 中途斷線時拿到 null 就丟錯 */
  function us() { var p = accUserStats(); if (!p) throw new Error('ISteamUserStats 不可用'); return p; }
  function ut() { var p = accUtils(); if (!p) throw new Error('ISteamUtils 不可用'); return p; }

  return {
    sizes: { find: results.find.size, downloaded: results.downloaded.size, uploaded: results.uploaded.size, entry: koffi.sizeof(EntryT) },
    find: function (name) { return findLb(us(), name); },
    upload: function (lb, score) { return uploadLb(us(), lb, UPLOAD_KEEP_BEST, score, null, 0); },
    download: function (lb, request, start, end) { return downloadLb(us(), lb, request, start, end); },
    entryCount: function (lb) { return entryCount(us(), lb); },
    /* 暫停 steamworks.js 的 runCallbacks 期間，由輪詢自己推進 Steam（只收資料、不派送 callback） */
    runFrame: getPipe && manualRunFrame ? function () { manualRunFrame(getPipe()); } : null,
    /* 回傳 null＝還沒好；{ failed:true }＝Steam 回報失敗；{ failed:false, data }＝結構內容 */
    poll: function (call, kind) {
      var spec = results[kind];
      var ioFailed = [false];
      if (!isDone(ut(), call, ioFailed)) return null;
      var out = {};
      var failed = [false];
      var ok = spec.get(ut(), call, out, spec.size, spec.cb, failed);
      if (!ok || failed[0] || ioFailed[0]) return { failed: true };
      return { failed: false, data: out };
    },
    /* 明細（details）目前不使用：傳 null／0。日後要在榜上附帶資料時再開 */
    entry: function (entries, index) {
      var out = {};
      if (!getEntry(us(), entries, index, out, null, 0)) return null;
      return { steamId: idString(out.user), rank: out.rank, score: out.score };
    },
    /* 非好友的名稱要先 RequestUserInformation，Steam 下載完之前會回 "[unknown]"，介面日後自行重查 */
    personaName: function (steamId) {
      var p = accFriends && accFriends();
      if (!p || !personaName) return '';
      var id = BigInt(steamId);
      if (requestInfo) { try { requestInfo(p, id, true); } catch (e) {} }
      return personaName(p, id) || '';
    },
    mySteamId: function () {
      var p = accUser && accUser();
      return p && getSteamId ? idString(getSteamId(p)) : '';
    }
  };
}

/* ---- 排行榜邏輯 ---- */
function create(opts) {
  opts = opts || {};
  var native = opts.native || null;
  var log = opts.log || noop;
  var now = opts.now || Date.now;
  var POLL_MS = opts.pollMs || 50;
  var TIMEOUT_MS = opts.timeoutMs || 15000;
  var HOLD_MAX_MS = opts.holdMaxMs || 3000;   // 暫停 steamworks.js 回呼的上限：網路慢時不能讓 Overlay 等回呼一直卡著
  var MISSING_RETRY_MS = opts.missingRetryMs || 10 * 60 * 1000;

  var reason = native ? null : (opts.reason || '排行榜未啟用');
  var handles = Object.create(null);   // 名稱 → { lb } 或 { missing:true, at }
  var best = Object.create(null);      // 名稱 → 本次執行已確認上傳過的最好分數（KeepBest，低於它不必再送）
  var counters = { uploads: 0, failed: 0 };
  var pending = [];
  var timer = null;
  var queue = Promise.resolve();

  /* 所有對外操作排成一列：IPC 可能同時來好幾個，排隊可避免同一個榜重複 Find、重複上傳 */
  function serial(fn) {
    var run = queue.then(fn, fn);
    queue = run.then(noop, noop);
    return run;
  }

  function tick() {
    var t = now();
    if (native.runFrame) { try { native.runFrame(); } catch (e) {} }
    pending = pending.filter(function (p) {
      var r = null;
      try { r = native.poll(p.call, p.kind); } catch (e) { r = { failed: true, error: e && e.message }; }
      if (!r && t > p.deadline) r = { failed: true, timeout: true };
      if (!r) return true;
      p.resolve(r);
      return false;
    });
    if (!pending.length && timer) { clearInterval(timer); timer = null; }
  }

  function awaitCall(call, kind) {
    if (isZero(call)) return Promise.resolve({ failed: true, invalid: true });   // k_uAPICallInvalid
    return new Promise(function (resolve) {
      pending.push({ call: call, kind: kind, resolve: resolve, since: now(), deadline: now() + TIMEOUT_MS });
      if (!timer) {
        timer = setInterval(tick, POLL_MS);
        if (timer && timer.unref) timer.unref();
      }
    });
  }

  function handleFor(name) {
    var h = handles[name];
    if (h && h.lb != null) return Promise.resolve(h.lb);
    if (h && h.missing && now() - h.at < MISSING_RETRY_MS) return Promise.resolve(null);
    var call;
    try { call = native.find(name); } catch (e) { return Promise.resolve(null); }
    return awaitCall(call, 'find').then(function (r) {
      if (r.failed) return null;   // 連線問題：不快取，下次再查
      if (!r.data.found || isZero(r.data.lb)) {
        if (!(h && h.missing)) log('[steam] 找不到排行榜（後台是否已建立？）', name);
        handles[name] = { missing: true, at: now() };
        return null;
      }
      handles[name] = { lb: r.data.lb };
      return r.data.lb;
    });
  }

  function validScore(v) { return typeof v === 'number' && Math.floor(v) === v && v > 0 && v <= INT32_MAX; }

  /* scores：{ LB_xxx: 分數 }。只送合法名稱、正整數、且高於本次執行已確認的分數。
     回傳 { enabled, uploaded:[{ name, score, changed, rank, prevRank }], skipped, missing, failed } */
  function upload(scores) {
    var result = { enabled: !!native, uploaded: [], skipped: [], missing: [], failed: [] };
    if (!native || !scores || typeof scores !== 'object') return Promise.resolve(result);
    var todo = [];
    Object.keys(scores).forEach(function (name) {
      var score = scores[name];
      if (!LB_NAME_RE.test(name) || !validScore(score)) return;
      if (best[name] >= score) { result.skipped.push(name); return; }
      todo.push({ name: name, score: score });
    });
    if (!todo.length) return Promise.resolve(result);
    return serial(function () {
      return todo.reduce(function (p, item) {
        return p.then(function () {
          if (best[item.name] >= item.score) { result.skipped.push(item.name); return; }
          return handleFor(item.name).then(function (lb) {
            if (lb == null) { result.missing.push(item.name); return; }
            var call;
            try { call = native.upload(lb, item.score); } catch (e) { call = 0; }
            return awaitCall(call, 'uploaded').then(function (r) {
              if (r.failed || !r.data.ok) { counters.failed++; result.failed.push(item.name); return; }
              counters.uploads++;
              best[item.name] = Math.max(best[item.name] || 0, item.score);
              result.uploaded.push({
                name: item.name, score: item.score, changed: !!r.data.changed,
                rank: r.data.rankNew, prevRank: r.data.rankPrev
              });
            });
          });
        });
      }, Promise.resolve()).then(function () {
        if (result.uploaded.length) {
          log('[steam] 排行榜上傳', result.uploaded.map(function (u) { return u.name + '=' + u.score + (u.changed ? '（新紀錄，第 ' + u.rank + ' 名）' : ''); }).join(', '));
        }
        if (result.failed.length) log('[steam] 排行榜上傳失敗', result.failed.join(','));
        return result;
      });
    });
  }

  /* 讀取排行榜。query：{ request:'global'|'aroundUser'|'friends', start, end }
     global 預設第 1～10 名；aroundUser 預設自己前後 5 名（start/end 是相對位置）；friends 忽略 start/end。
     回傳 { enabled, ok, name, total, entries:[{ rank, score, steamId, name, me }] } */
  function entries(name, query) {
    var out = { enabled: !!native, ok: false, name: String(name || ''), total: 0, entries: [] };
    if (!native || !LB_NAME_RE.test(out.name)) return Promise.resolve(out);
    query = query || {};
    var request = Object.prototype.hasOwnProperty.call(REQUEST, query.request) ? query.request : 'global';
    var start, end;
    if (request === 'aroundUser') {
      start = Number.isInteger(query.start) ? query.start : -5;
      end = Number.isInteger(query.end) ? query.end : 5;
    } else {
      start = Number.isInteger(query.start) && query.start > 0 ? query.start : 1;
      end = Number.isInteger(query.end) && query.end >= start ? query.end : start + 9;
    }
    if (end - start + 1 > MAX_ENTRIES) end = start + MAX_ENTRIES - 1;
    return serial(function () {
      return handleFor(out.name).then(function (lb) {
        if (lb == null) return out;
        var call;
        try { call = native.download(lb, REQUEST[request], start, end); } catch (e) { call = 0; }
        return awaitCall(call, 'downloaded').then(function (r) {
          if (r.failed) return out;
          var me = '';
          try { out.total = native.entryCount(lb) || 0; me = native.mySteamId(); } catch (e) {}
          var n = Math.min(Number(r.data.count) || 0, MAX_ENTRIES);
          for (var i = 0; i < n; i++) {
            var e = null;
            try { e = native.entry(r.data.entries, i); } catch (err) { e = null; }
            if (!e) continue;
            var persona = '';
            try { persona = native.personaName(e.steamId); } catch (err) {}
            out.entries.push({ rank: e.rank, score: e.score, steamId: e.steamId, name: persona, me: !!me && e.steamId === me });
          }
          out.ok = true;
          return out;
        });
      });
    });
  }

  /* 有 call 在等、且還沒等超過 HOLD_MAX_MS → 請 steam.cjs 暫停 steamworks.js 的 runCallbacks（見檔頭）。
     超過上限就放行：那個 call 多半會拿到 InvalidHandle 而算失敗，下次再試 */
  function holdsCallbacks() {
    if (!pending.length) return false;
    var t = now();
    return pending.some(function (p) { return t - p.since < HOLD_MAX_MS; });
  }

  function status() {
    var missing = Object.keys(handles).filter(function (k) { return handles[k].missing; });
    return { enabled: !!native, reason: reason, uploads: counters.uploads, failed: counters.failed, missing: missing, best: Object.assign({}, best) };
  }

  return { upload: upload, entries: entries, status: status, holdsCallbacks: holdsCallbacks };
}

module.exports = {
  create: create, bindNative: bindNative,
  LB_NAME_RE: LB_NAME_RE, REQUEST: REQUEST, CALLBACK: CALLBACK, UPLOAD_KEEP_BEST: UPLOAD_KEEP_BEST
};
