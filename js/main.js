'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ 遊戲入口 ============
   P5 起模擬與存檔的權威**只在 Worker**，主執行緒不再持有 G。

   在此之前，這支檔案不分模式都會 loadGame() → G = loaded → applyOfflineProgress()
   → saveGame()，等於主執行緒揹著一份完整但凍結的重複狀態：存檔讀兩次、migrate 跑兩次、
   離線結算算兩次（其中一次算完就丟）、後期存檔的背包在記憶體裡有兩份。
   那些現在全部由 Worker 負責，開機訊息也改由 Worker 隨 BOOTED 的 notices 送出——
   「可用 N 點」「背包超出容量 X/Y」這類補充值只有握著 G 的那一側算得出來。

   主執行緒剩下的職責：把 UI 跑起來、轉發存檔資料夾授權、檢查新版本。 */

/* 主執行緒永不寫存檔：save.js 的所有寫入路徑一律短路，避免與 Worker 搶權威造成回檔。 */
_saveSuppressed = true;

function updateContentFingerprint(text) {
  var hash = 2166136261;
  for (var i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16) + ':' + text.length;
}

function checkForUpdates() {
  if (typeof document !== 'undefined' && document.hidden) return; // 背景分頁不檢查新版本
  var url = location.href.split('#')[0];
  url += (url.indexOf('?') === -1 ? '?' : '&') + '_t=' + Date.now();
  fetch(url, { cache: 'no-store' })
    .then(function(res) {
      return res.ok ? res.text() : null;
    })
    .then(function(body) {
      if (body == null) return;
      var hash = updateContentFingerprint(body);
      if (!hash) return;
      if (!window._appVersionHash) window._appVersionHash = hash;
      else if (window._appVersionHash !== hash) {
        var banner = document.getElementById('update-banner');
        if (banner) banner.hidden = false;
      }
    })
    .catch(function(e){});
}

function revealGame() {
  ['topbar', 'game-layout'].forEach(function (id) {
    var element = document.getElementById(id);
    if (element) element.inert = false;
  });
  if (typeof hideLoadingScreen === 'function') hideLoadingScreen();
  WorkerBridge.releaseStartupHold();
  if (typeof UISound !== 'undefined') UISound.setSceneReady(true);
}

/* initUI 只建立介面；存檔、面板與 Canvas 都仍可能在非同步載入。
   等目前分頁的資料齊全並完成首次渲染，才讓 Loading 露出遊戲。 */
function waitForStartupUi() {
  if (typeof UISound !== 'undefined') UISound.setSceneReady(false);
  if (typeof showLoadingScreen === 'function') showLoadingScreen();
  var finished = false;
  var rendered = false;
  WorkerBridge.on(MSG_OUT.BOOTED, function () {
    // 存檔來源確認曾暫時收掉 Loading；確認完成後恢復黑幕。
    if (!finished && typeof showLoadingScreen === 'function') showLoadingScreen();
  });
  WorkerBridge.on('workerDead', function () {
    finished = true;
    // 讓既有的失效通知與重新載入按鈕可見，不被 Loading 蓋住。
    revealGame();
  });
  function sceneReady() {
    if (typeof BattleRenderer === 'undefined' || !document.getElementById('battle-canvas-host')) return true;
    var status = BattleRenderer.status();
    return status.failed || status.sceneReady;
  }
  function check() {
    if (finished) return;
    if (!uiRenderingSuspended() && WorkerBridge.status().booted && UI_WORKER_STATE.view) {
      var panels = desiredUiPanelSubscriptions();
      var dataReady = Object.keys(panels).every(function (key) {
        return UI_WORKER_STATE.panels[key] != null;
      });
      var canvasReady = true;
      if (typeof BattleRenderer !== 'undefined' && document.getElementById('battle-canvas-host')) {
        var status = BattleRenderer.status();
        canvasReady = status.failed || (status.ready && document.body.classList.contains('battle-canvas-mode'));
      }
      if (dataReady && canvasReady) {
        if (!rendered) {
          markVisibleUiDirty();
          // 啟動首畫不受上一次無資料的戰鬥重繪節流影響。
          UI.lastBattleRenderAt = 0;
        }
        uiTick();
        rendered = true;
        // 先完成首畫，才會以目前面板啟動場景建圖；不可在 uiTick 前等待圖集。
        if (!UI.dirty.header && !UI.dirty.battle && sceneReady()) {
          // 留一幀讓 Canvas 與 DOM 套用首次版面，再揭開黑幕。
          requestAnimationFrame(function () {
            if (finished) return; // 等待這一幀時 Worker 可能已失效。
            if (!uiRenderingSuspended() && (UI.dirty.header || UI.dirty.battle)) {
              // Worker 持續送新快照，不能要求兩幀之間完全沒有更新才揭幕。
              // 在本幀補畫最新資料；若觸發轉場或重繪失敗，下面仍會繼續等待。
              UI.lastBattleRenderAt = 0;
              uiTick();
            }
            if (uiRenderingSuspended() || !sceneReady() || UI.dirty.header || UI.dirty.battle) {
              requestAnimationFrame(check);
              return;
            }
            finished = true;
            revealGame();
          });
          return;
        }
      }
    }
    requestAnimationFrame(check);
  }
  requestAnimationFrame(check);
}

function enterGame(save, maxRunId) {
  if (!WorkerBridge.start({ save: save, maxRunId: maxRunId, startedAt: Date.now() })) return false;
  initBattleCanvasMode();
  if (typeof AchievementUI !== 'undefined') AchievementUI.resetSession();
  QuestGuide.start(save, maxRunId);
  waitForStartupUi();
  document.body.classList.remove('start-menu-pending');
  if (typeof initGM === 'function') initGM();
  setInterval(uiTickGuarded, 200);
  // 桌面版：把存檔裡已達成的成就補送給 Steam（網頁版是空操作，見 js/desktop-steam.js）
  if (typeof DesktopSteam !== 'undefined') DesktopSteam.syncFromSave(save);
  // 桌面版：存檔裡的進度補送 Steam 排行榜（js/desktop-leaderboards.js）
  if (typeof DesktopLeaderboards !== 'undefined') DesktopLeaderboards.syncFromSave(save);
  return true;
}

/* 取得多分頁鎖後才讀檔；玩家從開始選單確認本局後才啟動 Worker。 */
TabLock.onGranted(function () {
  initUI();

  /* 清理存檔資料夾「自匯入」bug 產生的同檔名重複記錄。
     這件事操作的是主執行緒的存檔索引（localStorage），不需要 G，留在這裡。 */
  var dupRemoved = (typeof dedupeSaveIndex === 'function') ? dedupeSaveIndex() : 0;
  if (dupRemoved > 0) blog(STR(1984, dupRemoved), 'info');

  // 檢查新版本 (每 3 分鐘)
  setTimeout(checkForUpdates, 3000);
  setInterval(checkForUpdates, 3 * 60000);

  // 啟動時自動重新連接上次使用的存檔資料夾（靜默、不跳視窗）
  if (window.showDirectoryPicker) {
    idbGetDir(function (stored) {
      if (stored) {
        if (typeof isValidSaveDirectoryV2 === 'function' && !isValidSaveDirectoryV2(stored)) {
          var invalidBn = document.getElementById('save-folder-banner');
          if (invalidBn) invalidBn.style.display = 'block';
          return;
        }
        stored.requestPermission({ mode: 'readwrite' }).then(function (perm) {
          if (perm !== 'granted') {
            // 需要使用者重新授權，顯示提示 Banner
            var bn = document.getElementById('save-folder-banner');
            if (bn) bn.style.display = 'block';
            return;
          }
          _saveDir = stored;
          // 已連接，隱藏 Banner
          var bn = document.getElementById('save-folder-banner');
          if (bn) bn.style.display = 'none';
        }).catch(function () {
          var bn = document.getElementById('save-folder-banner');
          if (bn) bn.style.display = 'block';
        });
      } else {
        // 從未設定過資料夾，顯示引導 Banner
        var bn = document.getElementById('save-folder-banner');
        if (bn) bn.style.display = 'block';
      }
    });
  }

  // Banner 上的按鈕 (與 btn-folder 共用邏輯)
  var btnFolderBanner = document.getElementById('btn-folder-banner');
  if (btnFolderBanner) {
    btnFolderBanner.addEventListener('click', function () {
      var m = document.getElementById('save-msg');
      if (m) m.textContent = STR(1985);
      openSaveFolder(function (err, res) {
        var text;
        if (err) {
          text = '⚠️ ' + err;
        } else {
          var bn = document.getElementById('save-folder-banner');
          if (bn) bn.style.display = 'none';
          text = STR(1986, res.dirName);
        }
        if (m) m.textContent = text;
        blog(text, err ? 'warn' : 'good');
        if (res && res.files && typeof renderSaveFolderFilesV2 === 'function') renderSaveFolderFilesV2(res.files);
        if (typeof renderSaveList === 'function') renderSaveList();
      }, true);
    });
  }
  StartMenu.init(enterGame, function () {
    WorkerBridge.prepare();
    initBattleCanvasMode();
  });
});
