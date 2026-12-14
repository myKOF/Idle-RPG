'use strict';
/* ============ 桌面版 Steam 排行榜轉發（主執行緒）============
   計畫與決策見 docs/steam/STEAM_RELEASE_PLAN.md 4.9。與 js/desktop-steam.js（成就）同一個模式：
   分數怎麼算在 js/leaderboards.js（Worker 與主執行緒共載），這裡只負責「什麼時候送給桌面外殼」。

   - 平常：Worker 每次自動存檔時把 leaderboardScores(G) 夾帶在 persist 訊息的 payload.lb，
           js/bridge.js 在存檔「寫入成功後」呼叫 onPersist(lb)——沒落地的進度不上榜。
   - 開機補發：enterGame(save) 時對讀進來的存檔算一次（離線期間的進度、先玩後接 Steam 都會補上）。
   - 節流：分數有變高才送，而且兩次上傳至少相隔 UPLOAD_GAP_MS；期間的新分數合併成一批，取每榜最高。
           Steam 端用 KeepBest，重送或送到較低分都不會覆蓋紀錄，節流只是為了少打 Steam。
   - entries(name, query)：讀排行榜（給日後的排行榜介面用），網頁版回傳 null。

   網頁版沒有 ApexHost.steam，enabled 為 false，所有呼叫都是空操作。 */

var DesktopLeaderboards = (function () {
  var steam = (typeof window !== 'undefined' && window.ApexHost && window.ApexHost.steam) ? window.ApexHost.steam : null;
  var host = steam && typeof steam.uploadLeaderboardScores === 'function' ? steam : null;
  var UPLOAD_GAP_MS = 5 * 60 * 1000;

  var sent = {};        // 榜名 → 已送出（主行程已處理）的最高分
  var waiting = null;   // 等待送出的分數（每榜取最高）
  var lastAt = 0;
  var timer = null;
  var inflight = false;

  function collectImproved(scores) {
    var out = null;
    for (var name in scores) {
      var v = Number(scores[name]) || 0;
      if (v > 0 && v > (sent[name] || 0)) { (out || (out = {}))[name] = v; }
    }
    return out;
  }

  function flush() {
    if (inflight || !waiting) return;
    var todo = collectImproved(waiting);
    waiting = null;
    if (!todo) return;
    inflight = true;
    lastAt = Date.now();
    Promise.resolve().then(function () { return host.uploadLeaderboardScores(todo); }).then(function (res) {
      /* 上傳成功、已有更好紀錄、後台沒有這個榜：都記為已送（分數沒再變高前不重送）。
         只有失敗（連線問題）不記，下次自動存檔帶來的分數會再送。 */
      var failed = {};
      if (res && Array.isArray(res.failed)) res.failed.forEach(function (n) { failed[n] = true; });
      if (res && res.enabled === false) return;   // Steam 沒接：不記，連上後（下次開機）照常補發
      for (var name in todo) if (!failed[name]) sent[name] = Math.max(sent[name] || 0, todo[name]);
    }).catch(function (e) {
      console.warn('[steam] 排行榜上傳失敗（不影響遊戲）:', e && e.message);
    }).then(function () {
      inflight = false;
      if (waiting) schedule();
    });
  }

  function schedule() {
    if (timer) return;
    var wait = Math.max(0, lastAt + UPLOAD_GAP_MS - Date.now());
    timer = setTimeout(function () { timer = null; flush(); }, wait);
  }

  function submit(scores) {
    if (!host || !scores || typeof scores !== 'object') return;
    if (!collectImproved(scores)) return;
    if (!waiting) waiting = {};
    for (var name in scores) {
      var v = Number(scores[name]) || 0;
      if (v > (waiting[name] || 0)) waiting[name] = v;
    }
    schedule();
  }

  return {
    enabled: !!host,
    onPersist: function (lb) { submit(lb); },
    syncFromSave: function (save) {
      if (!host || typeof leaderboardScores !== 'function') return;
      submit(leaderboardScores(save));
    },
    entries: function (name, query) {
      if (!host || typeof host.leaderboardEntries !== 'function') return Promise.resolve(null);
      return Promise.resolve().then(function () { return host.leaderboardEntries(name, query); }).catch(function (e) {
        console.warn('[steam] 排行榜讀取失敗:', e && e.message);
        return null;
      });
    }
  };
})();
