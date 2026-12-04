'use strict';

/* 畫面行程（renderer）崩潰後的自動重新載入。
   實測：長時間放背景後，日誌出現「畫面行程結束： crashed」，視窗只剩黑底且不會自己復原，
   玩家只能關掉遊戲。這裡在行程結束時重新載入頁面；存檔在 userData/saves，重載後照常讀回。
   短時間內連續崩潰就放棄（避免無限重載迴圈），留黑畫面給日誌除錯。 */

var NO_RELOAD = { 'clean-exit': 1, 'integration-failure': 1 };
var MAX_RELOADS = 3;
var WINDOW_MS = 60000;

function bindCrashRecovery(win, log, options) {
  var now = (options && options.now) || Date.now;
  var delay = options && options.delayMs != null ? options.delayMs : 800;
  var stamps = [];
  var wc = win.webContents;

  wc.on('render-process-gone', function (event, details) {
    var reason = details && details.reason;
    log('[desktop] 畫面行程結束：', reason, details && details.exitCode);
    if (NO_RELOAD[reason] || win.isDestroyed()) return;
    var t = now();
    stamps = stamps.filter(function (s) { return t - s < WINDOW_MS; });
    if (stamps.length >= MAX_RELOADS) { log('[desktop] 短時間內崩潰過多，不再自動重載'); return; }
    stamps.push(t);
    setTimeout(function () {
      if (win.isDestroyed() || wc.isDestroyed()) return;
      log('[desktop] 畫面行程崩潰後重新載入頁面');
      try { wc.reload(); } catch (e) { log('[desktop] 重載失敗：', e && e.message); }
    }, delay);
  });
}

module.exports = { bindCrashRecovery: bindCrashRecovery };
