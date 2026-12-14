'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
var UI_GAME_TIMING = typeof GameClock !== 'undefined' ? GameClock : globalThis;
/* ============ UI 渲染與互動 ============ */

var UI = {
  dirty: { header: true, battle: true, equip: true, inv: true, factory: true, newforge: true, forge: true, tower: true, gems: true, skills: true, talents: true },
  sel: null,           // { id, source: 'inv' | 'equip' } 或 { source: 'equip-slot', slot }
  tab: 'equip',
  saveNoticeId: null,
  tooltipAnchor: null,
  affixPoolSource: null,
  affixPoolAnchor: null,
  towerTimerRaf: 0,
  towerTimerAnchor: null,
  inventoryVisibleRows: 3,
  inventorySortIndex: 0,
  inventoryKeywordQuery: '',
  inventoryFilterCacheKey: null,
  inventoryFilterCacheItems: null,
  pendingItemTooltip: null,
  hoveredItemTooltip: null,
  inventoryScrolling: false,
  inventoryScrollTimer: null,
  inventoryEntryTab: null,
  /* 分頁內容捲動中（#workspace-area main）。與 inventoryScrolling 同一個用途、
     不同的捲動區：背包格子用的是自己那一個，這一個蓋的是技能／天賦／高塔等
     所有走主捲動區的分頁。見 initUI 的繫結處說明。 */
  panelScrolling: false,
  panelScrollTimer: null,
  inventoryDetailRefreshPending: false,
  gemsEntryPending: false,
  equipFlashSlots: Object.create(null),
  equipFlashTimer: null,
  statsPanelOpen: false,
  battleLayoutDirty: true,
  battleCanvasInitStarted: false,
  zoneBarSignature: null,
  performanceEventsBound: false,
  lastInteractionAt: 0,
  lastBattleRenderAt: 0,
  stageHold: {
    startTimer: null,
    repeatTimer: null,
    suppressClick: false,
    suppressTimer: null,
    pointerId: null,
    active: false,
    startedAt: 0,
    startStage: 0,
    targetStage: null,
    delta: 0
  }
};

/*
 * P3 migration order.  Keep the coupled equipment/inventory pair together:
 * both panels also invalidate gems and header data.
 */
var UI_PANEL_MIGRATION_ORDER = [
  ['talents'],
  ['skills'],
  ['gems'],
  ['tower'],
  ['newforge'],
  ['forge'],
  ['equip', 'inv'],
  ['header']
];

/*
 * Only migrated panels belong here.  A visible tab keeps its panel slices
 * subscribed; switching tabs drops those subscriptions unless a pending
 * command still needs an authoritative response.
 */
var UI_PANEL_SUBSCRIPTIONS_BY_TAB = {
  /* equip 頁多訂閱 skills：修羅亂舞（雙刀亂舞終極進化）決定副手能不能放第二把雙手武器，
     而那個判定只能從 skills 面板快照重算。沒訂閱的話開機第一次畫裝備格必定判成「沒生效」。 */
  equip: ['equip', 'inv', 'gems', 'header', 'skills'],
  gems: ['gems', 'header'],
  /* 符文頁（符文真言，js/ui-runeword.js）：符文庫存在 gems 面板；equip 面板用來標出「穿戴中已成形」。 */
  runes: ['gems', 'equip', 'header'],
  skills: ['skills', 'talents', 'header'],
  talents: ['talents', 'header'],
  tower: ['tower', 'header'],
  newforge: ['newforge', 'factory', 'header'],
  forge: ['forge', 'inv', 'gems', 'header'],
  /* 遺物頁（js/ui-relic.js）：遺物等級隨 header.player 投影，不另開面板。 */
  relics: ['header']
};
var UI_PERSISTENT_PANEL_SUBSCRIPTIONS = ['talents', 'header', 'battle']; // talent visibility + always-visible header/battle

/*
 * Worker-backed UI state.  Renderers migrate to viewState()/panelData() one
 * panel at a time; these caches deliberately have no G fallback.
 */
var UI_WORKER_STATE = {
  bridgeBound: false,
  view: null,
  viewSubscribed: false,
  panels: Object.create(null),
  panelSubscriptions: Object.create(null),
  panelRequests: Object.create(null),
  panelRequestSeq: Object.create(null),
  panelResponseSeq: Object.create(null),
  panelQueued: Object.create(null),
  panelVersions: Object.create(null),
  invRequestParams: null
};

/*
 * A command can own several keys (for example an item and a furnace).  The
 * whole entry is released after a successful ACK and every authoritative
 * panel response requested after that ACK; errors release it immediately.
 */
var UI_COMMAND_PENDING = {
  seq: 0,
  byKey: Object.create(null),
  byToken: Object.create(null)
};

var WORKER_RESTART_NOTICE_TIMER = 0;

/* Worker 訊息回呼不可同步建立整批戰鬥視覺 DOM，否則 pointer/keyboard 事件
   只能等整批浮字與特效處理完才有機會執行。視覺事件可延後一個 frame，且
   超過上限時只丟棄最舊的畫面事件；戰鬥數值仍以 Worker snapshot 為準。

   ---- 為什麼配額是「時間」不是「件數」（2026-08-18）----

   原本是每幀固定放行 6 件。那個 6 是 DOM 特效時代訂的：一件事件＝建一批浮字／
   特效 DOM 節點，6 件就足以吃掉一幀。野外戰鬥改走 Canvas（js/battle-renderer.js）
   之後，一件事件的成本掉到微秒等級，但配額沒跟著改——用舊成本模型訂的件數，
   套在新成本上，等於把吞吐量硬鎖在「6 × 每秒幀數」。

   實測（Lv.1000、10 技能全滿、場上 32 隻）：模擬層每秒產出 424～1165 件，
   放行量永遠精準等於幀數×6（60fps → 360 件），每秒丟掉最多 794 件，佇列長期
   釘在上限。畫面上的結果就是「技能有施放、但看不到特效」，而敵人攻擊特效只佔
   全部流量約 2%，在洪水裡幾乎必定被丟光。血條與死亡看起來正常，是因為那條走
   5Hz 面板（BattleRenderer.syncBattle），完全不經過這條佇列。

   改成時間預算之後，成本高的路徑（高塔 DOM 浮字）自己會用完預算而收斂，成本低
   的路徑（Canvas）一幀就能把整批排空，兩邊共用同一條規則，不必再各訂一個魔數。
   FRAME_MAX 只是安全閥，避免極端情況下單幀跑太久。 */
var UI_WORKER_VISUAL_EVENT_QUEUE = [];
var UI_WORKER_VISUAL_FLUSH_HANDLE = 0;
var UI_WORKER_VISUAL_QUEUE_MAX = 480;
var UI_WORKER_VISUAL_FRAME_MS = 4;
var UI_WORKER_VISUAL_FRAME_MAX = 800;
/* 飄字在佇列裡待超過這麼久就不值得再畫了（傷害數字只活約 0.4 秒，
   再加上最長約 1.2 秒的顯示延遲）。積壓時依「年齡」丟棄，而不是依「件數」。 */
var UI_WORKER_VISUAL_FLOAT_STALE_MS = 1500;
/* 上一次 flush 距今超過這麼久，就當作「畫面停擺」（rAF 不跑）。
   窗格／視窗被遮住時 document.hidden 仍是 false、Worker 照送事件，但 rAF 停了：
   佇列頂到上限後每來一件就擠掉一件——那時畫面根本沒在畫，丟的字不算「丟字」。 */
var UI_WORKER_VISUAL_STALL_MS = 1000;

/* 視覺事件管線的診斷計數。飄字「偶爾整批消失」時，原因可能在這條管線的任何一段
   （佇列被丟、單一事件丟例外把整幀中斷……），畫面上看不出差別，所以把各個出口都記下來，
   由左上角 FPS 計數器在事件發生後的幾秒內顯示（見 uiVisualDiagText）。
   累計值都是「自頁面載入以來」，不是最近幾秒。 */
var UI_VISUAL_DIAG = {
  floatStale: 0,      // 畫面在跑，但因為排太久而丟棄的飄字
  queueCap: 0,        // 畫面在跑，但佇列滿（UI_WORKER_VISUAL_QUEUE_MAX）被擠掉的事件
  flushErrors: 0,     // 處理單一視覺事件時丟出的例外
  stallDrops: 0,      // 畫面停擺期間丟掉／略過的事件（不算「丟字」）
  lastStallMs: 0,     // 最近一次停擺約多久（以最舊的待處理事件的年齡估）
  lastFlushAt: 0,     // 上一次 flush 開始的時刻；用來判斷畫面是否停擺
  lastDropAt: 0,
  lastErrorAt: 0,
  lastStallAt: 0,
  errorLogged: {}     // 訊息 -> 已印次數；同一種例外只印前 3 次，避免 60 次/秒洗版
};

/* 傷害數字合併分級（2026-10-05）。
   敵人一多，飄字每秒上千件，佇列（UI_WORKER_VISUAL_QUEUE_MAX）與渲染器的同屏上限
   （battle-renderer.js MAX_FLOATS）都會開始丟字——丟的是最舊的，數字就一片一片消失。
   與其讓數字整件消失，不如把同一個目標的幾次命中加總成一個數字：總傷害不少、只是少了逐次明細。

   分級由「丟字」驅動，一級一級往上：
     第 0 級  不合併（平常）
     第 1 級  5 合 1：同一目標、同一類別的命中，每 5 次併成 1 個數字
     第 2 級  25 合 1：5 合 1 的再 5 合 1（上限 25 次併成 1 個）
     再丟字     維持原本的丟棄（最舊的飄字先犧牲），不再加級
   降級要同時滿足兩件事：丟字停了 calmMs，而且飄字的到達率掉到「當初升上這一級時」的 downFrac 以下。
   只看「沒在丟字」是錯的——合併生效的時候本來就不丟字，降回去同樣的洪水又會立刻丟字，
   於是約每 5 秒就在「升級 → 安靜 → 降級 → 一大波丟字 → 升級」之間循環（2026-10-05 實測 3,300 件/秒）。

   合併發生在「入列」：新來的飄字併進佇列裡**還沒處理**的同一則（key 相同、還沒吸滿），
   所以不會延後任何數字的顯示，也不佔佇列名額。 */
var UI_FLOAT_MERGE = {
  tiers: [1, 5, 25],        // 每個數字最多吸收幾次命中；1 ＝ 不合併
  escalateDrops: 3,         // 一個評估窗（windowMs）內丟了這麼多字，才升一級
  windowMs: 500,
  holdMs: 750,              // 升級後至少觀察這麼久才判斷要不要再升，讓上一級的效果有時間顯現
  calmMs: 4000,             // 這麼久沒再丟字、負載也降下來，才降一級
  downFrac: 0.7,            // 負載（件/秒）要掉到升級時的這個比例以下，才算降下來
  minRate: 150,             // 飄字到達率（件/秒）低於這個值，丟字不是洪水造成的（例如卡頓恢復），不升級
  tier: 0,
  open: Object.create(null),   // 合併鍵 -> 佇列裡仍可吸收同鍵命中的那一則飄字
  drops: 0,                 // 丟字累計：佇列丟棄＋渲染器同屏淘汰（畫面停擺期間不算）
  seenDrops: 0,             // 上一次評估時的 drops
  arrivals: 0,              // 飄字到達累計（含被吸收的）；用來估負載
  seenArrivals: 0,
  escRate: [0, 0, 0],       // 升上第 N 級時的飄字到達率（件/秒）；降級要拿它當基準
  evictedSeen: 0,           // 渲染器 floatEvicted 上一次讀到的值
  windowAt: 0,              // 0 ＝ 還沒開窗（第一次評估只開窗）
  changedAt: 0,
  lastDropAt: 0,
  lastLoadAt: 0,            // 最近一次「負載還在升級時的水準」的時刻
  quietUntil: 0,            // 畫面停擺剛恢復：補畫積壓造成的丟字不算洪水，這之前的丟字不計
  merged: 0                 // 被吸收掉的飄字數（累計，診斷用）
};

function hasOwnUiState(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function showWorkerDeadNotice(event) {
  if (typeof document === 'undefined' || $id('worker-dead-notice')) return;
  var overlay = document.createElement('div');
  overlay.id = 'worker-dead-notice';
  overlay.setAttribute('role', 'alertdialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.style.cssText = 'position:fixed;inset:0;z-index:100000;display:flex;align-items:center;' +
    'justify-content:center;padding:24px;background:rgba(3,7,18,.88);';

  var card = document.createElement('div');
  card.style.cssText = 'width:min(520px,100%);padding:24px;border:1px solid #ef4444;border-radius:14px;' +
    'background:#111827;color:#f9fafb;box-shadow:0 20px 60px rgba(0,0,0,.55);text-align:center;';
  var title = document.createElement('h2');
  title.textContent = STR(2026);
  title.style.cssText = 'margin:0 0 12px;color:#fca5a5;';
  var desc = document.createElement('p');
  desc.style.cssText = 'margin:0 0 12px;line-height:1.65;';
  var restartCount = Number(event && event.restarts);
  if (!isFinite(restartCount) || restartCount < 0) {
    restartCount = typeof WorkerBridge.status === 'function'
      ? Number(WorkerBridge.status().restarts) || 0
      : 0;
  }
  desc.textContent = STR(2027, restartCount);
  var detail = document.createElement('pre');
  detail.textContent = event && event.reason ? String(event.reason) : STR(2028);
  detail.style.cssText = 'margin:0 0 18px;padding:10px;max-height:120px;overflow:auto;border-radius:8px;' +
    'background:#030712;color:#d1d5db;text-align:left;white-space:pre-wrap;';
  var reload = document.createElement('button');
  reload.type = 'button';
  reload.className = 'btn';
  reload.textContent = STR(2029);
  reload.addEventListener('click', function () { location.reload(); });

  var safeReload = document.createElement('button');
  safeReload.type = 'button';
  safeReload.className = 'btn';
  safeReload.textContent = STR(2030);
  safeReload.style.marginLeft = '8px';
  safeReload.addEventListener('click', function () {
    var next = new URL(location.href);
    next.searchParams.set('safe', '1');
    location.assign(next.toString());
  });

  card.appendChild(title);
  card.appendChild(desc);
  card.appendChild(detail);
  card.appendChild(reload);
  card.appendChild(safeReload);
  overlay.appendChild(card);
  ($id('ui-shell') || document.body).appendChild(overlay);
  reload.focus();
}

function hideWorkerDeadNotice() {
  var overlay = $id('worker-dead-notice');
  if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
}

function hideWorkerRestartNotice() {
  if (WORKER_RESTART_NOTICE_TIMER) {
    clearTimeout(WORKER_RESTART_NOTICE_TIMER);
    WORKER_RESTART_NOTICE_TIMER = 0;
  }
  var notice = $id('worker-restart-notice');
  if (notice && notice.parentNode) notice.parentNode.removeChild(notice);
}

function showWorkerRestartNotice(text, recovered) {
  if (typeof document === 'undefined' || !document.body) return;
  if (WORKER_RESTART_NOTICE_TIMER) {
    clearTimeout(WORKER_RESTART_NOTICE_TIMER);
    WORKER_RESTART_NOTICE_TIMER = 0;
  }
  var notice = $id('worker-restart-notice');
  if (!notice) {
    notice = document.createElement('div');
    notice.id = 'worker-restart-notice';
    notice.setAttribute('role', 'status');
    notice.setAttribute('aria-live', 'polite');
    notice.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);' +
      'z-index:100001;padding:10px 18px;border-radius:999px;background:rgba(17,24,39,.94);' +
      'color:#f9fafb;box-shadow:0 6px 24px rgba(0,0,0,.3);pointer-events:none;transition:opacity .35s ease;';
    ($id('ui-shell') || document.body).appendChild(notice);
  }
  notice.style.opacity = '1';
  notice.textContent = text;
  if (recovered) {
    WORKER_RESTART_NOTICE_TIMER = setTimeout(function () {
      notice.style.opacity = '0';
      WORKER_RESTART_NOTICE_TIMER = setTimeout(function () {
        if (notice.parentNode) notice.parentNode.removeChild(notice);
        WORKER_RESTART_NOTICE_TIMER = 0;
      }, 400);
    }, 2200);
  }
}

function handleWorkerRestarting(event) {
  var attempt = Number(event && event.attempt) || 1;
  var max = Number(event && event.max) || 3;
  hideWorkerDeadNotice();
  showWorkerRestartNotice(STR(2031, attempt, max), false);
}

function resetUiWorkerPanelState() {
  UI_WORKER_STATE.panelRequests = Object.create(null);
  UI_WORKER_STATE.panelQueued = Object.create(null);
  UI_WORKER_STATE.invRequestParams = null;
  UI_WORKER_STATE.panelRequestSeq = Object.create(null);
  UI_WORKER_STATE.panelResponseSeq = Object.create(null);
  UI_WORKER_STATE.panels = Object.create(null);
  UI_WORKER_STATE.panelVersions = Object.create(null);
  UI.inventoryFilterCacheKey = null;
  UI.inventoryFilterCacheItems = null;
  if (UI.inventoryRenderCache) {
    UI.inventoryRenderCache.filterKey = null;
    UI.inventoryRenderCache.startRow = null;
    UI.inventoryRenderCache.totalRows = null;
    UI.inventoryRenderCache.columns = null;
    UI.inventoryRenderCache.displayedLength = null;
    UI.inventoryRenderCache.detailKey = null;
  }
}

function handleWorkerRestarted(event) {
  resetUiWorkerPanelState();
  showWorkerRestartNotice(STR(2032), true);
  refreshUiPanelSubscriptions();
}

function updateWorkerSafeModeMarker() {
  if (typeof document === 'undefined' || !document.body) return;
  var safe = typeof WorkerBridge.safeMode === 'function' && WorkerBridge.safeMode();
  var marker = $id('worker-safe-mode-marker');
  if (!safe) {
    if (marker && marker.parentNode) marker.parentNode.removeChild(marker);
    return;
  }
  if (!marker) {
    marker = document.createElement('div');
    marker.id = 'worker-safe-mode-marker';
    marker.setAttribute('role', 'status');
    marker.textContent = STR(2033);
    marker.style.cssText = 'position:fixed;top:8px;right:8px;z-index:99999;padding:4px 9px;' +
      'border-radius:5px;background:#92400e;color:#fffbeb;font-size:12px;pointer-events:none;';
    ($id('ui-shell') || document.body).appendChild(marker);
  }
}

function handleWorkerDead(event) {
  hideWorkerRestartNotice();
  showWorkerDeadNotice(event);
}

function validUiPanelKey(key) {
  if (typeof isPanelKey === 'function') return isPanelKey(key);
  if (typeof PANEL_KEYS === 'undefined') return false;
  return PANEL_KEYS.indexOf(key) >= 0;
}

function desiredUiPanelSubscriptions() {
  var desired = Object.create(null);
  function include(keys) {
    (keys || []).forEach(function (key) {
      if (validUiPanelKey(key)) desired[key] = true;
    });
  }

  include(UI_PERSISTENT_PANEL_SUBSCRIPTIONS);
  include(UI_PANEL_SUBSCRIPTIONS_BY_TAB[UI.tab]);
  if (UI.statsPanelOpen) include(['battle']);
  if (UI.questPanelOpen) include(['task']); // 任務總覽開著才訂閱 task 面板
  if (UI.achvPanelOpen) include(['achv']); // 成就頁開著才訂閱 achv 面板
  if (typeof UI_COMMAND_PENDING !== 'undefined' && UI_COMMAND_PENDING) {
    Object.keys(UI_COMMAND_PENDING.byToken).forEach(function (token) {
      include(Object.keys(UI_COMMAND_PENDING.byToken[token].waitPanels));
    });
  }
  return desired;
}

function refreshUiPanelSubscriptions() {
  var desired = desiredUiPanelSubscriptions();
  Object.keys(UI_WORKER_STATE.panelSubscriptions).forEach(function (key) {
    if (!desired[key]) delete UI_WORKER_STATE.panelSubscriptions[key];
  });
  Object.keys(desired).forEach(function (key) {
    UI_WORKER_STATE.panelSubscriptions[key] = true;
  });
}

var uiPanelRefreshScheduled = false;
var uiPanelRefreshOnResume = false;

function scheduleVisibleUiPanelRefresh(resuming) {
  if (resuming) {
    uiPanelRefreshOnResume = true;
    UI.inventoryEntryTab = inventoryBoxVisible() ? UI.tab : null;
  }
  if (uiPanelRefreshScheduled) return;
  uiPanelRefreshScheduled = true;
  var firstFrameTab;
  function refresh() {
    if (firstFrameTab !== undefined && firstFrameTab !== UI.tab) {
      requestAnimationFrame(afterPaint);
      return;
    }
    uiPanelRefreshScheduled = false;
    if (uiRenderingSuspended()) return;
    var resume = uiPanelRefreshOnResume;
    uiPanelRefreshOnResume = false;
    // 以實際畫出的分頁為準。快速切頁或恢復前景只更新最後停留的頁面。
    var keys = resume ? Object.keys(UI_WORKER_STATE.panelSubscriptions) : [UI.tab];
    if (!resume && inventoryBoxVisible()) keys.push('inv');
    if (!resume && UI.tab === 'runes') keys.push('gems', 'equip');
    if (!resume && UI.tab === 'relics') keys.push('header');
    keys.forEach(function (key) {
      if (!validUiPanelKey(key) || (!resume && UI_WORKER_STATE.panelRequests[key])) return;
      if (key === 'inv') {
        if (!inventoryBoxVisible()) return;
        noteInventoryPanelRequested();
      }
      requestPanelData(key, true);
    });
    if (UI.tab === 'gems') paintGemsOnEntry();
    if (UI.tab === 'relics' && typeof renderRelics === 'function') renderRelics(true);
  }
  // 兩個影格之間留給瀏覽器呈現頁面。若期間又換頁，讓最後一頁也先畫一次。
  function afterPaint() {
    if (firstFrameTab !== UI.tab) {
      firstFrameTab = UI.tab;
      requestAnimationFrame(afterPaint);
    } else {
      setTimeout(refresh, 0);
    }
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(afterPaint);
  else setTimeout(refresh, 0);
}

function viewState() {
  UI_WORKER_STATE.viewSubscribed = true;
  return UI_WORKER_STATE.view;
}

function uiHeaderXpMax(player) {
  var view = viewState() || {};
  var xpMax = Number(view.xpMax);
  if (Number.isFinite(xpMax) && xpMax > 0) return xpMax;
  return xpForLevel(player && player.level);
}

/* ---- 主執行緒的遊戲時鐘 ----
   GT 的權威在 Worker，但畫面上所有「還剩幾秒」的顯示都要跟它比對：
   狀態圖示（effectActive／dots.until／buffs.until 都是絕對到期時刻）、技能冷卻、復活倒數。

   在此之前主執行緒的 GT **從開機到關機都是 0**（util.js 宣告後沒有任何一處更新），
   於是 `until > GT` 恆為真——暈眩、減速、中毒、增益圖示一旦出現就再也不會消失。

   tick 只有 5Hz，直接拿 view.gt 當時鐘會一格一格跳；所以在兩次 tick 之間用真實時間
   補間，倒數才是平順的碼錶。暫停時不推進（GT 在 Worker 那側也不會動）。
   補間只是估計值，每次 tick 抵達就重新對時，誤差不會累積。 */
var _uiGtBase = 0;
var _uiGtBaseAt = 0;

function uiNowMs() {
  if (typeof GameClock !== 'undefined') return GameClock.now();
  return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}

/* 卡頓歸因診斷（2026-10-05）。
   回報：傷害數字開著、敵人很多時，偶爾「部分或全部技能都不動」，而且打開技能頁是空的、
   幾秒後才出現；同一張截圖裡 FPS 計數器還在跑（rAF 正常）。
   畫面凍結可以來自四個不同的地方，從畫面上分不出來，所以每一層各記一筆，
   由左上角 FPS 計數器在異常發生後的幾秒內顯示（見 uiStallDiagText）：
     uiTick     週期性重繪（技能頁等分頁靠它畫）：丟例外就整輪跳過、跑太久就延後
     Worker     主執行緒收不到 Worker 訊息的秒數（Worker 卡住，或主執行緒沒空處理訊息）
     特效佇列   佇列頭那一件已經等了多久（顯示層追不上 Worker 的事件量）
   uiTick 原本是裸的 setInterval 回呼，例外會直接冒到 console 而且沒有人看；
   現在由 uiTickGuarded 包起來：行為不變（例外照樣只讓這一輪結束），只多一筆紀錄。 */
var UI_TICK_DIAG = {
  lastAt: 0,          // 上一次 uiTick 開始的時刻
  lastMs: 0,          // 上一次 uiTick 花的時間
  slowMs: 0,          // 最近一次「太慢」的 uiTick 花了多久
  slowAt: 0,
  errors: 0,
  lastErrorAt: 0,
  lastErrorMsg: '',
  errorLogged: {}
};
var UI_TICK_SLOW_MS = 150;
var UI_TICK_GAP_MS = 1000;       // 超過這麼久沒跑 uiTick（正常是每 200ms 一次）就提示
var UI_WORKER_SILENT_MS = 1500;  // 超過這麼久沒收到 Worker 訊息（正常 5Hz）就提示
var UI_VISUAL_WAIT_MS = 500;     // 特效佇列頭等超過這麼久就提示

/* 記一筆 uiTick 內的例外。name 是丟例外的那一段（'battle'、'header'…；最外層接到的記 'tick'），
   同一段同一種例外只印前 3 次到 console，之後只計數——uiTick 每 200ms 一次，不能洗版。 */
function uiTickNoteError(name, err) {
  var diag = UI_TICK_DIAG;
  var msg = '[' + name + '] ' + String(err && err.message ? err.message : err);
  diag.errors++;
  diag.lastErrorAt = uiNowMs();
  diag.lastErrorMsg = msg;
  diag.errorLogged[msg] = (diag.errorLogged[msg] || 0) + 1;
  if (diag.errorLogged[msg] <= 3 && typeof console !== 'undefined' && console.error) {
    console.error('[uiTick] ' + msg, err);
  }
}

/* uiTick 的分段隔離：一段丟例外，不連累後面的段落。
   原本 uiTick 是一條直線，頭部或戰鬥那幾段只要丟例外，排在後面的分頁重繪（技能頁、裝備頁…）
   整輪都被跳過——實測注入 renderBattle 例外：技能頁保持空字串（連「載入中」提示都沒有），
   例外一停立刻填好，與回報的「技能頁全空、幾秒後才出現」一致。
   回傳 true＝這一段正常完成。失敗時呼叫端不得清 dirty 旗標，下一輪照舊重試（與原本丟例外時相同）。 */
function uiTickStep(name, fn) {
  try {
    fn();
    return true;
  } catch (err) {
    uiTickNoteError(name, err);
    return false;
  }
}

function uiTickGuarded() {
  var diag = UI_TICK_DIAG;
  var t0 = uiNowMs();
  diag.lastAt = t0;
  try {
    uiTick();
  } catch (err) {
    uiTickNoteError('tick', err);
  }
  var ms = uiNowMs() - t0;
  diag.lastMs = ms;
  if (ms >= UI_TICK_SLOW_MS) { diag.slowMs = ms; diag.slowAt = t0; }
}

function uiSyncGameTime(view) {
  if (!view || typeof view.gt !== 'number' || !isFinite(view.gt)) return;
  _uiGtBase = view.gt;
  _uiGtBaseAt = uiNowMs();
}

/* 目前的遊戲時間（估計值）。沒有任何 tick 抵達過就回傳 0。 */
function uiGameTime() {
  if (!_uiGtBaseAt) return _uiGtBase;
  var view = UI_WORKER_STATE.view || {};
  if (view.paused) return _uiGtBase;
  return _uiGtBase + Math.max(0, uiNowMs() - _uiGtBaseAt) / 1000;
}

/* 讓共載的 effectActive／activeBuffKeys／entStatus 等函式看到現在的時間。
   它們直接讀全域 GT，所以每次重繪前對一次時就好，不必逐一改寫那些函式。 */
function uiApplyGameTime() {
  GT = uiGameTime();
  return GT;
}

/* 面板快照裡的「還剩幾秒」欄位（技能冷卻、復活倒數）是拍照當下的值。
   扣掉拍照到現在經過的時間才是真正的剩餘秒數，否則會卡住到下一次面板更新才跳。 */
function uiCountdownRemain(value, snapshotGt) {
  var v = Number(value) || 0;
  if (v <= 0) return 0;
  if (typeof snapshotGt !== 'number' || !isFinite(snapshotGt)) return v;
  return Math.max(0, v - Math.max(0, uiGameTime() - snapshotGt));
}

function mergeUiPanelParams(first, second) {
  var merged = {};
  var hasParams = false;
  [first, second].forEach(function (source) {
    if (!source || typeof source !== 'object') return;
    Object.keys(source).forEach(function (key) {
      if (key === 'detailIds') return;
      merged[key] = source[key];
      hasParams = true;
    });
  });
  var detailIds = [];
  var seenIds = Object.create(null);
  [first, second].forEach(function (source) {
    if (!source || !Array.isArray(source.detailIds)) return;
    source.detailIds.forEach(function (id) {
      id = String(id || '');
      if (!id || seenIds[id] || detailIds.length >= 200) return;
      seenIds[id] = true;
      detailIds.push(id);
    });
  });
  if (detailIds.length) {
    merged.detailIds = detailIds;
    hasParams = true;
  }
  if (merged.full === true) delete merged.detailIds;
  return hasParams ? merged : undefined;
}

function activeUiPanelParams(key) {
  if (key !== 'inv' || typeof document === 'undefined') return undefined;
  /* 兩個參數的適用範圍不同，守衛不能共用：

     `full` 是關鍵字篩選要的，而那個輸入框只在內測服顯示，所以它留在 isInternalServer() 內。

     `detailIds` 與環境無關——它是「選取中的背包物品要能被解析出來」的必要條件。背包格子
     只送 12 個欄位的投影，完整物品資料只存在於 details；面板一旦在不帶 detailIds 的情況下
     刷新，details 就被洗成 null，findSelItem() 回 null，detailAction() 第一行直接 return，
     裝備／分解／強化／鎖定四顆按鈕全部靜靜失效（點了完全沒反應，不是變灰）。

     兩者原本共用同一個 isInternalServer() 守衛，等於外部玩家永遠拿不到 detailIds——
     內測環境測不出來，因為在 localhost 上守衛恆真。 */
  if (isInternalServer()) {
    var input = $id('inv-keyword-filter');
    if (input && String(input.value || '').trim()) return { full: true };
  }
  if (UI.sel && UI.sel.source === 'inv' && UI.sel.id) {
    return { detailIds: [UI.sel.id] };
  }
  return undefined;
}

function requestPanelData(key, force, params) {
  if (typeof WorkerBridge.requestPanel !== 'function' ||
    !validUiPanelKey(key)) {
    return false;
  }
  var requestParams = mergeUiPanelParams(activeUiPanelParams(key), params);
  if (key === 'inv') {
    requestParams = Object.assign({ itemEvaluation: false }, requestParams);
    if (requestParams.items === false && (requestParams.full || !UI_WORKER_STATE.panels.inv)) delete requestParams.items;
  }

  if (!force && hasOwnUiState(UI_WORKER_STATE.panels, key)) {
    return UI_WORKER_STATE.panelResponseSeq[key] || 1;
  }
  if (UI_WORKER_STATE.panelRequests[key]) {
    if (force) {
      var queued = UI_WORKER_STATE.panelQueued[key];
      UI_WORKER_STATE.panelQueued[key] =
        mergeUiPanelParams(UI_WORKER_STATE.panelQueued[key], requestParams) || {};
      // 指令或掉落要求的完整清單優先，之後的懸停不得把它降成明細請求。
      if (key === 'inv' && queued && (queued.items !== false || requestParams.items !== false)) {
        delete UI_WORKER_STATE.panelQueued[key].items;
      }
    }
    return force
      ? UI_WORKER_STATE.panelRequests[key] + 1
      : UI_WORKER_STATE.panelRequests[key];
  }

  var requestSeq = (UI_WORKER_STATE.panelRequestSeq[key] || 0) + 1;
  UI_WORKER_STATE.panelRequestSeq[key] = requestSeq;
  UI_WORKER_STATE.panelRequests[key] = requestSeq;
  if (!WorkerBridge.requestPanel(key, requestParams)) {
    delete UI_WORKER_STATE.panelRequests[key];
    return false;
  }
  if (key === 'inv') UI_WORKER_STATE.invRequestParams = requestParams;
  return requestSeq;
}

function panelData(key) {
  if (!validUiPanelKey(key)) return null;
  // Subscription lifetime is derived from the visible tab and pending commands.
  if (!hasOwnUiState(UI_WORKER_STATE.panels, key)) {
    requestPanelData(key, false);
    return null;
  }
  return UI_WORKER_STATE.panels[key];
}

function peekUiPanelData(key) {
  if (!validUiPanelKey(key) || !hasOwnUiState(UI_WORKER_STATE.panels, key)) return null;
  return UI_WORKER_STATE.panels[key];
}

function applyUiSnapshot(snapshot) {
  if (!snapshot) return;
  if (snapshot.view) applyUiBossFightView(snapshot.view);
  uiSyncGameTime(snapshot.view);
}

function scheduleWorkerVisualEventFlush() {
  if (UI_WORKER_VISUAL_FLUSH_HANDLE || !UI_WORKER_VISUAL_EVENT_QUEUE.length) return;
  var flush = function () {
    UI_WORKER_VISUAL_FLUSH_HANDLE = 0;
    flushWorkerVisualEvents();
  };
  if (typeof requestAnimationFrame === 'function') {
    UI_WORKER_VISUAL_FLUSH_HANDLE = UI_GAME_TIMING.requestAnimationFrame(flush);
  } else if (typeof setTimeout === 'function') {
    UI_WORKER_VISUAL_FLUSH_HANDLE = UI_GAME_TIMING.setTimeout(flush, 0);
  }
}

/* 記一筆丟棄。畫面停擺期間丟的另計（stallDrops），不混進「丟字」，
   否則窗格被遮住幾分鐘就會累積上萬筆，看起來像飄字大量遺失。
   lostFloat：丟掉的是飄字（佇列滿時也可能是特效）；只有飄字會推動合併分級。 */
function uiNoteVisualDrop(reason, now, stalled, lostFloat) {
  var diag = UI_VISUAL_DIAG;
  if (stalled) {
    diag.stallDrops++;
    diag.lastStallAt = now;
    return;
  }
  if (reason === 'cap') diag.queueCap++;
  else diag.floatStale++;
  diag.lastDropAt = now;
  if (lostFloat) uiFloatMergeNoteDrop(now);
}

function uiFloatMergeNoteDrop(now) {
  var m = UI_FLOAT_MERGE;
  if (now < m.quietUntil) return;
  m.drops++;
  m.lastDropAt = now;
}

/* 每次 flush 評估一次要升級還是降級。丟字有兩個來源：
   佇列丟棄（uiNoteVisualDrop 即時記）與渲染器同屏淘汰（讀它的累計值取差）。
   stalled：這次 flush 距離上一次太久＝畫面剛從停擺恢復。那時積壓的字一次補畫，
   同屏上限被頂到、佇列也會丟，但那是補畫的假象，不是洪水，所以接下來兩個評估窗不計丟字。 */
function uiFloatMergeStep(now, stalled) {
  var m = UI_FLOAT_MERGE;
  if (stalled) m.quietUntil = now + 2 * m.windowMs;
  if (typeof BattleRenderer !== 'undefined' && typeof BattleRenderer.floatEvictedCount === 'function') {
    var evicted = BattleRenderer.floatEvictedCount();
    if (evicted > m.evictedSeen && now >= m.quietUntil) {
      m.drops += evicted - m.evictedSeen;
      m.lastDropAt = now;
    }
    m.evictedSeen = evicted;
  }
  if (!m.windowAt) {
    m.windowAt = now;
    m.seenDrops = m.drops;
    m.seenArrivals = m.arrivals;
    return;
  }
  if (now - m.windowAt < m.windowMs) return;
  var dropped = m.drops - m.seenDrops;
  var rate = (m.arrivals - m.seenArrivals) * 1000 / (now - m.windowAt);
  m.windowAt = now;
  m.seenDrops = m.drops;
  m.seenArrivals = m.arrivals;
  if (dropped >= m.escalateDrops && rate >= m.minRate) {
    if (m.tier < m.tiers.length - 1 && now - m.changedAt >= m.holdMs) {
      m.tier++;
      m.changedAt = now;
      m.escRate[m.tier] = rate;
    }
  } else if (m.tier > 0) {
    var gate = m.escRate[m.tier];
    if (gate && rate >= gate * m.downFrac) m.lastLoadAt = now;
    if (now - Math.max(m.lastDropAt, m.lastLoadAt) >= m.calmMs && now - m.changedAt >= m.calmMs) {
      m.tier--;
      m.changedAt = now;
    }
  }
}

/* 這則飄字可不可以併、併給誰。只動「敵人身上的傷害數字」，而且文字必須正好是
   「前綴＋fmt(damageValue)」（例如「爆擊 1.2K」）；不是這個樣子的一律不動。
   key 含前綴：爆擊／格擋／反擊的字不會併進普通傷害裡，加總之後重組文字才不會錯。
   crit-high-roll 留在 key 裡（高倍率爆擊是另一種字型），damage-group-* 拿掉（連擊段數的編號每次不同）。 */
function uiFloatMergeParts(event) {
  var id = event.elId;
  if (typeof id !== 'string' || (id.indexOf('mv-float-') !== 0 && !isTowerBossFloatId(id))) return null;
  var cls = event.cls || '';
  if (cls.indexOf('player-event') >= 0) return null;
  var value = event.damageValue;
  if (typeof value !== 'number' || !isFinite(value) || value <= 0) return null;
  var text = String(event.text || '');
  var num = fmt(value);
  var at = text.length - num.length;
  if (at < 0 || text.lastIndexOf(num) !== at) return null;
  var prefix = text.slice(0, at);
  if (/[0-9]/.test(prefix)) return null;
  return {
    key: id + '|' + cls.replace(/(?:^|\s)damage-group-[A-Za-z0-9_-]+/g, '').trim() + '|' + prefix,
    prefix: prefix
  };
}

/* 併進佇列裡的同一則。回傳 true＝已被吸收（呼叫端不必再入列）；
   false 時若這則可合併，會先替它記下合併鍵，等真的入列之後再登記成「可吸收的那一則」。 */
function uiFloatMergeAbsorb(event) {
  var m = UI_FLOAT_MERGE;
  var limit = m.tiers[m.tier];
  if (!(limit > 1)) return false;
  var parts = uiFloatMergeParts(event);
  if (!parts) return false;
  var acc = m.open[parts.key];
  if (acc && acc._mergeHits < limit) {
    acc.damageValue += event.damageValue;
    acc.text = parts.prefix + fmt(acc.damageValue);
    acc._mergeHits++;
    m.merged++;
    return true;
  }
  event._mergeKey = parts.key;
  event._mergeHits = 1;
  return false;
}

/* 那一則離開佇列（處理掉、被丟、整批清掉）之後，不可以再被併。 */
function uiFloatMergeRelease(event) {
  var open = UI_FLOAT_MERGE.open;
  if (event && event._mergeKey && open[event._mergeKey] === event) delete open[event._mergeKey];
}

/* 持續場域的逐拍刷新（js/worker/shim.js shimIsSustainVisualEvent 的同一個判準）：
   顯示層以 area.id 合併，只用來續命與修正位置，掉一則下一拍還會再來。 */
function uiIsSustainVisualEvent(event) {
  return !!event && event.kind === 'vfx' && event.fxKind === 'aura' && !!(event.area && event.area.id);
}

/* 佇列裡事件的價值等級（滿了時先犧牲低的）：
     0 飄字——量最大（300 隻敵人時每秒約 3,300 件）、單件價值最低，本來就有依年齡丟棄的規則
     1 持續刷新——掉一則下一拍還會再來，而且同一個場域的刷新彼此可以合併（見下）
     2 一次性事件與場域的第一則（發射、命中、爆點、場域誕生）——掉了就是整個特效不見 */
function uiVisualRank(event) {
  if (!event) return 2;
  if (event.kind === 'float') return 0;
  return uiIsSustainVisualEvent(event) ? 1 : 2;
}

function uiSameSustainField(a, b) {
  return a.area.id === b.area.id && (a.variant || '') === (b.variant || '');
}

/* 佇列的兩個規則（2026-10-01 無限冰裂、2026-10-05 臨界雷劫回報）：

   ① 同一個場域的持續刷新就地合併。佇列裡已經有還沒處理的同一場域刷新，就把它換成最新那則，
      不多佔名額、也不算丟棄。顯示層本來就以 area.id 合併、只取最新的位置與續命，所以內容不變，
      但佇列長度從「每秒刷新數」變成「活著的場域數」，畫面卡頓後恢復時也不會把幾十則過期位置一次重播。

   ② 滿了的取捨：舊版一律丟最舊的。無限冰裂實測（真實瀏覽器 20 秒）：發射事件 270 全丟、刷新丟 97%、
      飄字丟 99%。臨界雷劫＋300 隻敵人（飄字每秒約 3,300 件、每個 5Hz tick 批次就 600 多件，
      一批就把佇列裡還沒 flush 的特效整批擠掉）：雷球事件只有 42% 進得了渲染器。
      畫面上的樣子就是「新技能特效播不出來」，以及刷新丟了、精靈過了保留窗就消失、
      下一則刷新進來又重建的「播到一半消失又出現」。
      現在依價值等級（uiVisualRank）犧牲：先擠掉最舊的飄字，再來才是最舊的持續刷新，
      一次性事件最後才動。進來的事件價值比佇列裡最低的還低，就丟進來的那一件。 */
function queueWorkerVisualEvent(event) {
  if (!event) return;
  var q = UI_WORKER_VISUAL_EVENT_QUEUE;
  var nowQ = (typeof uiNowMs === 'function') ? uiNowMs() : Date.now();
  event._qAt = nowQ;      // 進佇列的時刻，flush 用來判斷飄字是否已經過期
  if (typeof BattlePerf !== 'undefined' && BattlePerf.active) BattlePerf.noteArrival(event);
  if (event.kind === 'float') {
    UI_FLOAT_MERGE.arrivals++;
    if (UI_FLOAT_MERGE.tier > 0 && uiFloatMergeAbsorb(event)) {
      scheduleWorkerVisualEventFlush();
      return;
    }
  }
  var rank = uiVisualRank(event);
  if (rank === 1) {
    for (var si = q.length - 1; si >= 0; si--) {
      var queued = q[si];
      if (queued && uiIsSustainVisualEvent(queued) && uiSameSustainField(queued, event)) {
        q[si] = event;
        scheduleWorkerVisualEventFlush();
        return;
      }
    }
  }
  if (q.length >= UI_WORKER_VISUAL_QUEUE_MAX) {
    var victim = -1, victimRank = 3;
    for (var qi = 0; qi < q.length; qi++) {
      var r = uiVisualRank(q[qi]);
      if (r < victimRank) { victimRank = r; victim = qi; if (r === 0) break; }
    }
    uiNoteVisualDrop('cap', nowQ, nowQ - UI_VISUAL_DIAG.lastFlushAt > UI_WORKER_VISUAL_STALL_MS,
      victimRank === 0 || rank === 0);
    if (victimRank > rank) return;                 // 進來的比佇列裡最低的還低：丟進來的
    uiFloatMergeRelease(q[victim]);
    if (victim === 0) q.shift(); else q.splice(victim, 1);
  }
  q.push(event);
  if (event._mergeKey) UI_FLOAT_MERGE.open[event._mergeKey] = event;   // 入列了，後面來的同鍵命中可以併進來
  scheduleWorkerVisualEventFlush();
}

/* 單一視覺事件丟例外：記下來、繼續處理下一件。
   flush 是 rAF 回呼，沒有這一層時，例外會把這一幀剩下的事件全部晾著，
   而且不會重排下一次 flush——要等下一則事件進佇列才會再動，
   期間累積的飄字就會在下一次 flush 被當成積壓處理。 */
function uiNoteVisualEventError(event, err) {
  var diag = UI_VISUAL_DIAG;
  diag.flushErrors++;
  diag.lastErrorAt = (typeof uiNowMs === 'function') ? uiNowMs() : Date.now();
  var msg = String(err && err.message ? err.message : err);
  var key = (event && event.kind) + ': ' + msg;
  diag.errorLogged[key] = (diag.errorLogged[key] || 0) + 1;
  if (diag.errorLogged[key] <= 3 && typeof console !== 'undefined' && console.error) {
    console.error('[visual-event] ' + key, event, err);
  }
}

function flushWorkerVisualEvents() {
  var diag = UI_VISUAL_DIAG;
  var perfT0 = (typeof BattlePerf !== 'undefined' && BattlePerf.active) ? performance.now() : 0;
  var flushAt = (typeof uiNowMs === 'function') ? uiNowMs() : Date.now();
  var stalledGap = flushAt - diag.lastFlushAt > UI_WORKER_VISUAL_STALL_MS;   // 距離上一次 flush 太久＝這段時間 rAF 沒在跑
  diag.lastFlushAt = flushAt;
  uiFloatMergeStep(flushAt, stalledGap);
  if (stalledGap && UI_WORKER_VISUAL_EVENT_QUEUE.length && UI_WORKER_VISUAL_EVENT_QUEUE[0] &&
      UI_WORKER_VISUAL_EVENT_QUEUE[0]._qAt) {
    diag.lastStallMs = Math.max(0, flushAt - UI_WORKER_VISUAL_EVENT_QUEUE[0]._qAt);
  }
  if (typeof uiRenderingSuspended === 'function' && uiRenderingSuspended()) {
    for (var hiddenIndex = 0; hiddenIndex < UI_WORKER_VISUAL_EVENT_QUEUE.length; hiddenIndex++) {
      var hiddenEvent = UI_WORKER_VISUAL_EVENT_QUEUE[hiddenIndex];
      if (hiddenEvent && hiddenEvent.kind === 'float') {
        rememberBackgroundEnemyFloat(hiddenEvent.elId, hiddenEvent.text,
          hiddenEvent.cls, hiddenEvent.damageValue);
      }
    }
    UI_WORKER_VISUAL_EVENT_QUEUE.length = 0;
    UI_FLOAT_MERGE.open = Object.create(null);     // 佇列清空了，沒有任何一則還能吸收
    return;
  }

  /* 積壓保護（防止事件迴圈被無窮堆積凍結）由兩道防線負責：
       1. 每幀 4ms 的時間預算與 FRAME_MAX——單幀的工作量有上限；
       2. 佇列上限 UI_WORKER_VISUAL_QUEUE_MAX——記憶體有上限。
     除此之外只丟「真的過期」的飄字：排在佇列裡超過 STALE_MS 的字，畫出來時它描述的
     那一擊早已過去，丟掉不可惜。
     ⚠️ 判準是年齡，不是件數。舊版是「佇列超過 120 件就在處理之前先丟到只剩最新 60 件」，
     而雷電全開時一個模擬步驟就能送來上百件（多道雷電各打多隻怪），那批飄字明明一幀就
     排得完，卻在還沒畫之前被整批丟掉——畫面上就是數字一次消失一大片。 */
  var flushStart = flushAt;
  var processed = 0;
  while (UI_WORKER_VISUAL_EVENT_QUEUE.length && processed < UI_WORKER_VISUAL_FRAME_MAX) {
    /* 嚴格時間預算防護（方案 A）：
       每 2 件即測量一次時間，且單次事件若使耗時達標立即中斷，
       確保主執行緒每幀在 4ms 內交還給使用者輸入與點擊事件，徹底避免長工作凍結。 */
    if (processed && (processed & 1) === 0 && ((typeof uiNowMs === 'function' ? uiNowMs() : Date.now()) - flushStart >= UI_WORKER_VISUAL_FRAME_MS)) break;
    var event = UI_WORKER_VISUAL_EVENT_QUEUE.shift();
    if (!event) continue;
    if (event._mergeKey) uiFloatMergeRelease(event);   // 離開佇列了，之後的同鍵命中另起一則
    if (event.kind === 'float' && event._qAt && flushStart - event._qAt > UI_WORKER_VISUAL_FLOAT_STALE_MS) {
      uiNoteVisualDrop('stale', flushStart, stalledGap, true);
      continue;                       // 丟棄過期飄字不花預算
    }
    try {
      if (event.kind === 'float') {
        floatText(event.elId, event.text, event.cls, event.damageValue, null,
          uiBattlePanelSnapshot(), event.delayMs);
      } else if (event.kind === 'vfx') {
        /* 三條顯示路徑：
             Canvas 戰鬥模式 → PixiJS 戰鬥渲染器（野外與封魔塔都畫在戰場上）
             ?canvas=0 的封魔塔（tb/tp 定址）→ 高塔的 Preset 疊層（js/vfx-tower.js）
             兩邊都不接手 → js/vfx.js 的 DOM 畫法（也是 Preset 缺件時的退路） */
        if (typeof BattleRenderer !== 'undefined' && BattleRenderer.wantsVfx(event)) {
          BattleRenderer.onVfx(event);
        } else if (typeof VFXTower !== 'undefined' && VFXTower.onVfx(event)) {
          /* 高塔疊層已接手 */
        } else if (typeof playCombatVfx === 'function') {
          playCombatVfx(event);
        }
      }
    } catch (err) {
      uiNoteVisualEventError(event, err);
    }
    processed++;
    if ((typeof uiNowMs === 'function' ? uiNowMs() : Date.now()) - flushStart >= UI_WORKER_VISUAL_FRAME_MS) break;
  }
  if (UI_WORKER_VISUAL_EVENT_QUEUE.length) scheduleWorkerVisualEventFlush();
  if (perfT0) BattlePerf.noteFlush(performance.now() - perfT0, processed);
}

function handleWorkerUiEvents(events) {
  (events || []).forEach(function (event) {
    if (!event) return;
    if (event.kind === 'flog') {
      addLog('newforge-log', event.msg, event.cls, 50);
      return;
    }
    if (event.kind === 'log') {
      if (event.box) {
        addLog(event.box, event.msg, event.cls, event.cap);
      } else {
        routeUiLog(event.msg, event.cls, event.cat, workerTowerActiveForLog());
      }
      return;
    }
    if (event.kind === 'float') {
      if (typeof uiRenderingSuspended === 'function' && uiRenderingSuspended()) {
        rememberBackgroundEnemyFloat(event.elId, event.text, event.cls, event.damageValue);
        return;
      }
      /* 傷害數字關閉時，Canvas 目標的飄字連排隊都不必排（2026-08-18）。

         開關原本只在管線末端檢查（floatText 與 BattleRenderer.onFloat），事件仍然
         照樣入列、照樣佔用佇列名額與每幀預算，被取出來之後才丟掉。飄字是流量大宗，
         於是「關掉傷害數字」反而把預算全花在畫不出來的東西上，把真正要看的技能與
         敵人攻擊特效擠出佇列——回報者的截圖正是這個狀態：數字關閉、特效一個也沒有。

         只擋 Canvas 目標：高塔走的 DOM 路徑在 floatText 裡先做了 animatePendingEnemyKill
         （敵人死亡動畫）才檢查開關，那個副作用不能跟著被擋掉。 */
      if (typeof isDamageNumbersEnabled === 'function' && !isDamageNumbersEnabled() &&
        typeof BattleRenderer !== 'undefined' && BattleRenderer.wantsFloat(event.elId)) {
        return;
      }
      queueWorkerVisualEvent(event);
      return;
    }
    // 技能／增益特效（協議 v10）：實際畫法在 js/vfx.js，這裡只轉交
    if (event.kind === 'vfx') {
      if (typeof uiRenderingSuspended === 'function' && uiRenderingSuspended()) return;
      queueWorkerVisualEvent(event);
      return;
    }
    /* 角色動作（協議 v36：目前只有技能開始施放）。直接交給戰鬥渲染器，不進特效佇列：
       一則只是換個動作，排隊反而會讓施法姿勢落在特效後面。背景分頁不畫就不必轉。
       高塔（tp-float）沒有角色動作，渲染器自己會略過。 */
    if (event.kind === 'act') {
      if (typeof uiRenderingSuspended === 'function' && uiRenderingSuspended()) return;
      if (typeof BattleRenderer !== 'undefined' && typeof BattleRenderer.onAct === 'function') {
        BattleRenderer.onAct(event);
      }
      return;
    }
    /* 升級（協議 EVENT_KINDS.LEVELUP）：音效＋Canvas 特效＋「等級提升」大字。
       與傷害數字開關無關，不走特效佇列（一則一次性的提示，排隊反而會被洪峰擠掉）。 */
    if (event.kind === 'levelup') {
      if (typeof uiRenderingSuspended === 'function' && uiRenderingSuspended()) return;
      if (typeof Sfx !== 'undefined') Sfx.playGroup('levelUp');
      if (typeof BattleRenderer !== 'undefined' && typeof BattleRenderer.onLevelUp === 'function') {
        BattleRenderer.onLevelUp(event);
      }
      return;
    }
    if (event.kind === 'loot') {
      // Battle statistics are authoritative Worker state projected by
      // panel('battle'). Replaying recorder calls here would double-count.
      return;
    }
    if (event.kind !== 'notice') return;
    if (event.key === 'offlineSummary') {
      showOfflineSummary(event.data);
      return;
    }
    if (event.modal && event.text) {
      showConfirmDialog(event.text, null, { confirmOnly: event.key === 'demoComplete' });
      return;
    }
    if (event.text) {
      blog(event.text, 'info', 'system');
      return;
    }
    if (event.key === 'towerResult') {
      UI.pendingTowerResult = event.data || null;
      requestPanelData('tower', true);
      requestPanelData('header', true);
    } else if (event.key === 'achievementUnlocked') {
      if (typeof AchievementUI !== 'undefined') AchievementUI.onUnlocked(event.data);
      if (typeof DesktopSteam !== 'undefined') DesktopSteam.onUnlocked(event.data);   // 桌面版轉發 Steam 成就
    } else if (event.key === 'forgeUnlocked') {
      requestPanelData('forge', true);
      requestPanelData('header', true);
    }
  });
}

function handleWorkerBootNotices(notices) {
  (notices || []).forEach(function (notice) {
    if (!notice) return;
    handleWorkerUiEvents([{
      kind: 'notice',
      key: notice.key,
      data: notice.data,
      text: notice.text,
      modal: notice.modal
    }]);
  });
}

function uiPendingKey(kind, id) {
  var prefix = String(kind || 'command');
  return (id === undefined || id === null || id === '')
    ? prefix
    : prefix + ':' + String(id);
}

function itemPendingKey(itemId) {
  return uiPendingKey('item', itemId);
}

function furnacePendingKey(furnaceId) {
  return uiPendingKey('furnace', furnaceId);
}

function nodePendingKey(nodeId) {
  return uiPendingKey('node', nodeId);
}

function isUiCommandPending(key, id) {
  var normalized = arguments.length > 1 ? uiPendingKey(key, id) : String(key);
  return !!UI_COMMAND_PENDING.byKey[normalized];
}

function syncUiPendingControls(key) {
  if (typeof document === 'undefined') return;
  var rawKey = String(key);
  var selectorKey = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(rawKey)
    : rawKey.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  var controls = document.querySelectorAll('[data-ui-pending-key="' + selectorKey + '"]');
  var pending = isUiCommandPending(key);
  for (var i = 0; i < controls.length; i++) {
    var control = controls[i];
    var unavailable = control.dataset && control.dataset.merchantUnavailable !== undefined;
    control.disabled = pending || unavailable || (bossFightConfigLocked() && control.matches(bossConfigControlsSelector()));
  }
}

function bindUiPendingControl(control, key) {
  if (control && typeof control.setAttribute === 'function') {
    control.setAttribute('data-ui-pending-key', key);
  }
}

function normalizeUiPendingKeys(commandName, options) {
  var raw = options && options.keys;
  if (raw === undefined || raw === null) raw = [];
  if (!Array.isArray(raw)) raw = [raw];
  if (!raw.length) raw.push(uiPendingKey('command', commandName));

  var unique = [];
  var seen = Object.create(null);
  for (var i = 0; i < raw.length; i++) {
    var key = String(raw[i]);
    if (!key || seen[key]) continue;
    seen[key] = true;
    unique.push(key);
  }
  return unique;
}

function normalizeUiPendingPanels(commandName, options) {
  var raw = options && options.panels;
  if (raw === undefined || raw === null) {
    var spec = typeof commandSpec === 'function'
      ? commandSpec(commandName)
      : null;
    raw = spec && spec.dirty ? spec.dirty : [];
  }
  if (!Array.isArray(raw)) raw = [raw];

  var unique = [];
  var seen = Object.create(null);
  for (var i = 0; i < raw.length; i++) {
    var key = String(raw[i]);
    if (!validUiPanelKey(key) || seen[key]) continue;
    seen[key] = true;
    unique.push(key);
  }
  return unique;
}

function releaseUiPendingToken(token) {
  var entry = UI_COMMAND_PENDING.byToken[token];
  if (!entry) return false;

  delete UI_COMMAND_PENDING.byToken[token];
  for (var i = 0; i < entry.keys.length; i++) {
    var key = entry.keys[i];
    if (UI_COMMAND_PENDING.byKey[key] === entry) {
      delete UI_COMMAND_PENDING.byKey[key];
      syncUiPendingControls(key);
    }
  }
  refreshUiPanelSubscriptions();
  syncEquipSocketPending();
  return true;
}

function releaseUiPendingByPanel(panelKey) {
  Object.keys(UI_COMMAND_PENDING.byToken).forEach(function (token) {
    var entry = UI_COMMAND_PENDING.byToken[token];
    if (!entry.acknowledged || !entry.waitPanels[panelKey]) return;
    var waitKeys = Object.keys(entry.waitPanels);
    var ready = waitKeys.every(function (key) {
      return (UI_WORKER_STATE.panelResponseSeq[key] || 0) >= entry.waitPanels[key];
    });
    if (ready) {
      releaseUiPendingToken(entry.token);
    }
  });
}

function acquireUiPending(commandName, options) {
  var keys = normalizeUiPendingKeys(commandName, options);
  for (var i = 0; i < keys.length; i++) {
    if (UI_COMMAND_PENDING.byKey[keys[i]]) {
      return { error: new Error('command pending: ' + keys[i]) };
    }
  }

  var token = 'ui-command-' + (++UI_COMMAND_PENDING.seq);
  var panels = normalizeUiPendingPanels(commandName, options);
  var entry = {
    token: token,
    keys: keys,
    acknowledged: false,
    waitPanels: Object.create(null)
  };

  for (var p = 0; p < panels.length; p++) {
    var panelKey = panels[p];
    entry.waitPanels[panelKey] = 0;
  }

  UI_COMMAND_PENDING.byToken[token] = entry;
  for (var k = 0; k < keys.length; k++) {
    UI_COMMAND_PENDING.byKey[keys[k]] = entry;
    syncUiPendingControls(keys[k]);
  }
  refreshUiPanelSubscriptions();
  syncEquipSocketPending();
  return { entry: entry };
}

function bossFightConfigLocked() {
  var view = viewState();
  // view 一直有訂閱；離開塔分頁後，不用可能過期的 tower 面板覆蓋它。
  return view ? !!view.towerActive : towerViewActive(uiTowerPanelSnapshot());
}

function bossConfigControlsSelector() {
  return '#eqset-confirm, [data-act="equip"], [data-act="unequip"], [data-act="upgrade"], ' +
    '[data-act="reroll-affix"], [data-act="toggle-reroll"], [data-act="toggle-socket"], [data-act="toggle-rune"], [data-act="engrave-rune"], ' +
    '[data-gem-socket], [data-gem-socket-fused], [data-socket-remove], [data-rune-socket], [data-rune-erase], [data-enchant-remove], ' +
    '[data-skill-equip], [data-skill-unequip], [data-skill2-downgrade], [data-skill2-delete], [data-skill2-ultpick], [data-skill2-ultswitch], ' +
    '[data-skill-learn], [data-skill-max], [data-skill-downgrade], [data-skill-delete], ' +
    '[data-talent-up], [data-talent-max], [data-talent-down], [data-talent-delete], [data-talent-dev-page], [data-point-delta]';
}

function syncBossConfigControls() {
  if (!bossFightConfigLocked() || typeof document === 'undefined') return;
  document.querySelectorAll(bossConfigControlsSelector()).forEach(function (button) { button.disabled = true; });
}

function applyUiBossFightView(view) {
  if (typeof UISound !== 'undefined') UISound.setScene(view);
  var changed = !!view.towerActive !== !!(UI_WORKER_STATE.view && UI_WORKER_STATE.view.towerActive);
  UI_WORKER_STATE.view = view;
  if (!changed) return;
  ['header', 'equip', 'inv', 'skills', 'talents', 'gems', 'tower'].forEach(function (key) { UI.dirty[key] = true; });
  syncBossConfigControls();
}

function sendTowerChallengeCommand(commandName, args) {
  if (typeof UISound !== 'undefined') UISound.beginTowerChallenge();
  return sendUiCommand(commandName, args, {
    keys: [nodePendingKey('tower')],
    panels: ['tower', 'battle', 'header']
  }).then(function (result) {
    var accepted = !uiCommandResultError(result, commandName) && !(result && result.active === false);
    if (typeof UISound !== 'undefined') UISound.finishTowerChallenge(accepted);
    return result;
  }, function (error) {
    if (typeof UISound !== 'undefined') UISound.finishTowerChallenge(false);
    throw error;
  });
}

function skillLoadoutButtonAttributes(key) {
  return bossFightConfigLocked()
    ? ' disabled data-tip="' + STR(734) + '"'
    : pendingUiButtonAttributes(key);
}

function sendUiCommand(commandName, args, options) {
  if (bossFightBlocksCommand(commandName) && bossFightConfigLocked()) {
    return Promise.reject(new Error('BOSS 戰中不可變更戰鬥配置'));
  }
  if (typeof WorkerBridge.send !== 'function') {
    return Promise.reject(new Error('worker UI state is not enabled'));
  }

  var acquired = acquireUiPending(commandName, options);
  if (acquired.error) return Promise.reject(acquired.error);

  var token = acquired.entry.token;
  var sent;
  try {
    sent = WorkerBridge.send(commandName, args || {});
  } catch (err) {
    releaseUiPendingToken(token);
    return Promise.reject(err);
  }

  return sent.then(function (result) {
    var entry = UI_COMMAND_PENDING.byToken[token];
    if (!entry) return result;
    var resultError = typeof uiCommandResultError === 'function'
      ? uiCommandResultError(result, commandName)
      : null;
    if (resultError) {
      releaseUiPendingToken(token);
      /* 指令被模擬層拒絕時**一定要說出來**。

         模擬層是用「回傳字串」表示拒絕（例如 doForge 回
         '金幣不足（需要 …，持有 …）'），而不是拋例外，所以這個 Promise 是 resolve 的——
         呼叫端接的 .catch() 永遠不會觸發。實際後果：玩家按下神鑄的「鑄造」，
         按鈕解鎖、法陣不動、畫面一個字都沒有，看起來就是按鈕壞了。
         61 個 sendUiCommand 呼叫點裡只有 11 個自己檢查回傳值，其餘全是靜默失敗。

         所以預設就回報。已經自己回報的呼叫端傳 silentResultError: true 退出，
         避免同一件事講兩次。萬一有漏掉的，症狀是訊息重複一行——看得見、也無害，
         比靜默好得多。 */
      if (!(options && options.silentResultError)) {
        reportUiCommandFailure(uiCommandLabel(commandName), resultError, Object.keys(entry.waitPanels));
      }
      return result;
    }
    if (!Object.keys(entry.waitPanels).length) {
      releaseUiPendingToken(token);
      return result;
    }
    entry.acknowledged = true;
    Object.keys(entry.waitPanels).forEach(function (key) {
      entry.waitPanels[key] = requestPanelData(key, true);
    });
    return result;
  }, function (err) {
    releaseUiPendingToken(token);
    throw err;
  });
}

function bindWorkerUiState() {
  if (UI_WORKER_STATE.bridgeBound ||
    typeof WorkerBridge.on !== 'function' ||
    typeof MSG_OUT === 'undefined') {
    return false;
  }
  UI_WORKER_STATE.bridgeBound = true;

  WorkerBridge.on(MSG_OUT.BOOTED, function (msg) {
    applyUiSnapshot(msg.snapshot);
    updateWorkerSafeModeMarker();
    handleWorkerUiEvents(msg.events);
    handleWorkerBootNotices(msg.notices);
    /* initUI() 可能早於 IndexedDB 存檔讀取完成；那時 requestPanelData()
       還送不到 Worker，不能只等待下一次 dirty tick 才重新要求初始面板。 */
    if (typeof refreshUiPanelSubscriptions === 'function' &&
      typeof desiredUiPanelSubscriptions === 'function') {
      refreshUiPanelSubscriptions();
      var bootPanels = desiredUiPanelSubscriptions();
      Object.keys(bootPanels).forEach(function (key) {
        UI.dirty[key] = true;
        requestPanelData(key, false);
      });
    }
  });
  WorkerBridge.on(MSG_OUT.FULL, function (msg) {
    applyUiSnapshot(msg.snapshot);
  });
  var lastCatchupBattleRefreshAt = -Infinity;
  WorkerBridge.on(MSG_OUT.TICK, function (msg) {
    if (msg.view) applyUiBossFightView(msg.view);
    uiSyncGameTime(msg.view); // 對時：讓畫面上的倒數與狀態到期判定有正確基準
    handleWorkerUiEvents(msg.events);
    var suspended = typeof uiRenderingSuspended === 'function' && uiRenderingSuspended();
    // 主畫面隱藏時，只為正在顯示的迷你戰況保留它需要的兩個面板。
    if (suspended && !(typeof MINI !== 'undefined' && (MINI.desktop || MINI.win ||
      (MINI.video && document.pictureInPictureElement === MINI.video)))) return;
    // 補算期間的戰場會快速過期。以較低頻率更新，讓玩家指令優先取得面板。
    var now = Date.now();
    var catchingUp = msg.catchup > 4;
    var refreshBattle = !catchingUp || now - lastCatchupBattleRefreshAt >= 1000;
    if (refreshBattle) lastCatchupBattleRefreshAt = catchingUp ? now : -Infinity;
    if (UI_WORKER_STATE.viewSubscribed) {
      UI.dirty.header = true;
      if (refreshBattle) UI.dirty.battle = true;
    }

    var liveTower = !suspended && !uiPanelRefreshScheduled && UI.tab === 'tower' && msg.view && msg.view.towerActive;
    if (liveTower && refreshBattle) {
      requestPanelData('tower', true);
    }

    var dirty = msg.dirty || [];
    for (var i = 0; i < dirty.length; i++) {
      var key = dirty[i];
      if ((key === 'battle' && !refreshBattle) || (key === 'tower' && liveTower)) continue;
      if ((suspended || uiPanelRefreshScheduled) && key !== 'battle' && key !== 'header') continue;
      if (!validUiPanelKey(key) ||
        !UI_WORKER_STATE.panelSubscriptions[key]) {
        continue;
      }
      if (key === 'inv') {
        if (!inventoryBoxVisible()) continue;
        if (!inventoryPassiveRequestAllowed()) {
          _invReqPending = true;
          continue;
        }
        // 背包等新快照到達才重繪，避免同一輪掉落先畫舊資料。
        noteInventoryPanelRequested();
      } else {
        UI.dirty[key] = true;
      }
      requestPanelData(key, true);
    }
  });
  WorkerBridge.on(MSG_OUT.VISUAL, function (msg) {
    handleWorkerUiEvents(msg.events);
  });
  WorkerBridge.on(MSG_OUT.PANEL, function (msg) {
    if (!validUiPanelKey(msg.name)) return;
    var previousPanel = UI_WORKER_STATE.panels[msg.name];
    var paintEquip = UI.tab === 'equip' && !uiPanelRefreshScheduled && !uiRenderingSuspended();
    var inventoryRenderPending = msg.name === 'inv' && UI.tab === 'equip' && UI.dirty.inv;
    var invParams = UI_WORKER_STATE.invRequestParams;
    var detailsOnly = msg.name === 'inv' && invParams && invParams.items === false;
    var inventoryGridUnchanged = detailsOnly || (msg.name === 'inv' && inventoryBoxVisible() && !inventoryRenderPending &&
      inventoryGridSnapshotEqual(previousPanel, msg.data));
    var responseSeq = UI_WORKER_STATE.panelRequests[msg.name] ||
      UI_WORKER_STATE.panelResponseSeq[msg.name] || 0;
    if (msg.name === 'skills' &&
      UI.optimisticSkillLoadout &&
      UI.optimisticSkillLoadout.acknowledged) {
      UI.optimisticSkillLoadout = null;
    }
    if (detailsOnly) {
      // 明細只補入既有格線。完整背包快照與虛擬捲動視窗可以繼續共用。
      previousPanel.details = msg.data.details;
    } else {
      UI_WORKER_STATE.panels[msg.name] = msg.data;
      UI_WORKER_STATE.panelVersions[msg.name] = (UI_WORKER_STATE.panelVersions[msg.name] || 0) + 1;
      UI.dirty[msg.name] = true;
    }
    UI_WORKER_STATE.panelResponseSeq[msg.name] = responseSeq;
    delete UI_WORKER_STATE.panelRequests[msg.name];
    if (msg.name === 'inv') UI_WORKER_STATE.invRequestParams = null;
    // detailIds responses contain the same inventory cell summaries but add
    // one full item in `details`.  Rebuilding the whole grid here replaces
    // the cell under the mouse, which emits mouseout/mouseover again and can
    // start an endless tooltip request/repaint loop.
    if (inventoryGridUnchanged && (UI.tab === 'equip' || UI.tab === 'forge')) {
      if (!detailsOnly) UI.dirty.inv = false;
      // A hover-only detail response must not refresh selection classes.  The
      // selected pane needs a refresh only when its own full item arrived.
      if (paintEquip && UI.sel && UI.sel.source === 'inv' && UI.sel.id &&
        msg.data && msg.data.details && msg.data.details[UI.sel.id]) {
        if (UI.inventoryScrolling) UI.inventoryDetailRefreshPending = true;
        else renderDetail();
      }
    }
    /* 平時收到指令的快照立即更新格線與裝備。切頁時保留 dirty 旗標，
       讓頁面先呈現；指令仍依原本的快照序號解鎖。 */
    if (paintEquip && msg.name === 'inv' && !detailsOnly && (inventoryRenderPending || !inventoryGridUnchanged)) {
      renderInventory();
      UI.dirty.inv = false;
    } else if (paintEquip && msg.name === 'equip') {
      renderEquip();
      UI.dirty.equip = false;
    }
    if (paintEquip && msg.name === 'header' &&
        equipRuneUiUnlocked(previousPanel || null) !== equipRuneUiUnlocked(msg.data)) renderDetail();
    // 一般角色頁更新慢於連續投點。收到投點後的角色快照就更新餘額和增量，避免略過中間值。
    if (msg.name === 'header' && UI.tab === 'char' && _attrPanelBuilt &&
        isUiCommandPending('attribute-' + attributeCommandSeq) && msg.data && msg.data.player &&
        !uiPanelRefreshScheduled && !uiRenderingSuspended()) {
      renderAttributePoints($id('attr-panel'), msg.data.player, msg.data.stats, attributePointState(msg.data.player));
    }
    releaseUiPendingByPanel(msg.name);
    if (paintEquip && msg.name === 'gems' && equipSlotPageModeFor(findSelItem())) renderDetail();
    if ((msg.name === 'gems' || msg.name === 'header') && UI.tab === 'gems' &&
        !uiPanelRefreshScheduled && !uiRenderingSuspended()) paintGemsOnEntry();
    if (UI_WORKER_STATE.panelQueued[msg.name]) {
      var queuedParams = UI_WORKER_STATE.panelQueued[msg.name];
      delete UI_WORKER_STATE.panelQueued[msg.name];
      requestPanelData(msg.name, true, queuedParams);
    }
    if (msg.name === 'header') updateForgeChestBadge(msg.data && msg.data.player);
    if (msg.name === 'header' || msg.name === 'newforge') updateForgeAddBadge();
    if (msg.name === 'talents') updateTalentTabVisibility();
    if (msg.name === 'inv' && UI.pendingItemTooltip) {
      var pendingTooltip = UI.pendingItemTooltip;
      var pendingTooltipItem = findItemById(pendingTooltip.id, true);
      if (pendingTooltip && pendingTooltip.anchor && !document.documentElement.contains(pendingTooltip.anchor)) {
        try {
          var freshAnchor = document.querySelector('.item-cell[data-id="' + CSS.escape(pendingTooltip.id) + '"], .eq-slot[data-id="' + CSS.escape(pendingTooltip.id) + '"]') ||
            (document.elementFromPoint(_lastMouseX, _lastMouseY) && document.elementFromPoint(_lastMouseX, _lastMouseY).closest('.item-cell[data-id], .eq-slot[data-id]'));
          if (freshAnchor) {
            pendingTooltip.anchor = freshAnchor;
            if (UI.hoveredItemTooltip && UI.hoveredItemTooltip.id === pendingTooltip.id) {
              UI.hoveredItemTooltip.anchor = freshAnchor;
            }
          }
        } catch (_) {}
      }
      var stillHoveringPending = UI.hoveredItemTooltip &&
        UI.hoveredItemTooltip.id === pendingTooltip.id;
      if (pendingTooltipItem && pendingTooltip.anchor && stillHoveringPending &&
        document.documentElement.contains(pendingTooltip.anchor)) {
        showItemTooltip(pendingTooltipItem, pendingTooltip.anchor);
      }
      var pendingDetails = UI_WORKER_STATE.invRequestParams;
      var waitingForHoveredItem = !pendingTooltipItem && stillHoveringPending && pendingDetails &&
        (pendingDetails.full || (pendingDetails.detailIds && pendingDetails.detailIds.indexOf(pendingTooltip.id) >= 0));
      if (!waitingForHoveredItem) UI.pendingItemTooltip = null;
    }
    if (msg.name === 'tower' || msg.name === 'header') showPendingTowerResultModalIfReady();
    if (msg.name === 'battle' && UI.statsPanelOpen) renderStatsPanel();
    if (msg.name === 'task' && UI.questPanelOpen) renderQuestModal();
    if (msg.name === 'achv' && UI.achvPanelOpen && typeof AchievementUI !== 'undefined') AchievementUI.render();
    if (msg.name === 'newforge') {
      updateForgeTabGlow();
      showForgeRebuildNotice();
      markNewForgeTabSeenIfNeeded();
    }
    if (msg.name === 'factory') syncFactoryInputs();
  });
  WorkerBridge.on('workerDead', handleWorkerDead);
  WorkerBridge.on('workerRestarting', handleWorkerRestarting);
  WorkerBridge.on('workerRestarted', handleWorkerRestarted);
  WorkerBridge.on('workerRecovered', hideWorkerDeadNotice);
  updateWorkerSafeModeMarker();
  refreshUiPanelSubscriptions();
  // newforge carries the one-time rebuild notice and tab badge.  Fetch it once
  // without keeping the large queue projection subscribed while another tab is open.
  requestPanelData('newforge', false);
  requestPanelData('forge', false);
  return true;
}

var STAGE_HOLD_START_MS = 300;
var STAGE_HOLD_REPEAT_MS = 50;
var INVENTORY_VISIBLE_ROWS_DEFAULT = 6;
var INVENTORY_VISIBLE_ROWS_MAX = 9;
var INVENTORY_GRID_ROW_HEIGHT = 58;
var INVENTORY_GRID_ROW_GAP = 6;
/* 超過這個件數才啟用虛擬捲動。前期背包幾十格，全部掛著比記帳便宜，
   也不必為了少數格子承擔視窗計算的風險；後期才需要。 */
var INVENTORY_VIRTUAL_MIN_ITEMS = 150;
/* 可視範圍上下各多掛幾排，讓一般速度的捲動不會先看到空白再補上。 */
var INVENTORY_VIRTUAL_BUFFER_ROWS = 1;

/* ---- 日誌 ---- */
var DETAIL_LOG_HISTORY = [];
var DETAIL_LOG_CAP = 500;
var NEWFORGE_LOG_HISTORY = [];
var PENDING_LOG_DOM = {};
var DETAIL_LOG_RENDER_DIRTY = false;
var NEWFORGE_DETAIL_LOG_RENDER_DIRTY = false;
window.newForgeLogPaused = false;

function detailLogCategoryLabel(cat) {
  return ({ combat: STR(613), boss: STR(103), factory: STR(46), loot: STR(614), system: STR(615) })[cat] || STR(104);
}

function renderDetailLog() {
  var box = $id('detail-log-content');
  if (!box) return;
  var filterEl = $id('detail-log-filter');
  var filter = filterEl ? filterEl.value : 'all';
  var rows = DETAIL_LOG_HISTORY.filter(function (entry) {
    if (filter === 'all') return entry.cat !== 'factory';
    return entry.cat === filter;
  });
  if (!rows.length) {
    box.innerHTML = '<div class="detail-log-empty">' + STR(1183) + '</div>';
    return;
  }
  box.innerHTML = rows.map(function (entry) {
    var label = entry.cat ? '[' + detailLogCategoryLabel(entry.cat) + '] ' : '';
    return '<div class="detail-log-line ' + (entry.cls || '') + '">' +
      '<span class="detail-log-time">' + esc(entry.time) + '</span>' +
      '<span class="detail-log-category">' + esc(label) + '</span>' + entry.msg + '</div>';
  }).join('');
}

/* ---- 熔爐日誌統計狀態與函式 ---- */
var newForgeLogStartTime = null;
var newForgeLogStatsInterval = null;
var newForgeCumulativeStats = {
  logCount: 0,
  scrap: 0,
  essence: 0,
  ancientEssence: 0,
  books: {},
  parts: {}
};

function accumulateNewForgeLog(msg) {
  newForgeCumulativeStats.logCount++;

  var scrapMatch = msg.match(/碎片x(\d+)/);
  if (scrapMatch) newForgeCumulativeStats.scrap += parseInt(scrapMatch[1], 10);

  var essenceMatch = msg.match(/附魔精華x(\d+)/);
  if (essenceMatch) newForgeCumulativeStats.essence += parseInt(essenceMatch[1], 10);

  var ancientMatch = msg.match(/太古精華x(\d+)/);
  if (ancientMatch) newForgeCumulativeStats.ancientEssence += parseInt(ancientMatch[1], 10);

  var bookRegex = /📖([^（）x、，\s\>]+)/g;
  var bookMatch;
  while ((bookMatch = bookRegex.exec(msg)) !== null) {
    var bookName = bookMatch[1];
    newForgeCumulativeStats.books[bookName] = (newForgeCumulativeStats.books[bookName] || 0) + 1;
  }

  var partRegex = /⛏️([^（）x、，\>]+)/g;
  var partMatch;
  while ((partMatch = partRegex.exec(msg)) !== null) {
    var partName = partMatch[1].trim();
    var foundKey = null;
    var nameKeys = Object.keys(PART_TYPES);
    for (var j = 0; j < nameKeys.length; j++) {
      var k = nameKeys[j];
      if (partName.indexOf(PART_TYPES[k].name) === 0) {
        foundKey = k;
        break;
      }
    }
    newForgeCumulativeStats.parts[partName] = {
      count: ((newForgeCumulativeStats.parts[partName] && newForgeCumulativeStats.parts[partName].count) || 0) + 1,
      key: foundKey
    };
  }
}

function resetNewForgeCumulativeStats() {
  newForgeCumulativeStats = {
    logCount: 0,
    scrap: 0,
    essence: 0,
    ancientEssence: 0,
    books: {},
    parts: {}
  };
}

function getNewForgeLogStats() {
  var stats = {
    duration: 0,
    mats: {
      scrap: newForgeCumulativeStats.scrap,
      essence: newForgeCumulativeStats.essence,
      ancientEssence: newForgeCumulativeStats.ancientEssence,
      books: newForgeCumulativeStats.books,
      parts: newForgeCumulativeStats.parts
    }
  };

  if (newForgeLogStartTime && newForgeCumulativeStats.logCount > 0) {
    stats.duration = Math.floor((Date.now() - newForgeLogStartTime) / 1000);
  }
  return stats;
}

function getInstalledPartsStats() {
  var counts = {};
  var snapshot = uiNewForgePanelSnapshot();
  var nf = snapshot && snapshot.newForge;
  if (nf && nf.furnaces) {
    for (var i = 0; i < nf.furnaces.length; i++) {
      var fu = nf.furnaces[i];
      if (fu && fu.parts) {
        for (var j = 0; j < fu.parts.length; j++) {
          var p = fu.parts[j];
          if (p && p.key) {
            counts[p.key] = (counts[p.key] || 0) + 1;
          }
        }
      }
    }
  }
  return counts;
}

function formatDuration(sec) {
  if (sec <= 0) return STR(111);
  var h = Math.floor(sec / 3600);
  var m = Math.floor((sec % 3600) / 60);
  var s = sec % 60;
  var str = '';
  if (h > 0) str += STR(78, h) + ' ';
  if (m > 0 || h > 0) str += STR(112, m) + ' ';
  str += STR(113, s);
  return str;
}

function renderNewForgeLogStats() {
  var container = $id('newforge-detail-log-stats');
  if (!container) return;

  var stats = getNewForgeLogStats();
  var partCounts = getInstalledPartsStats();

  var html = '';

  // 1. 統計時長
  html += '<div class="stats-sec">';
  html += '  <div class="stats-sec-title">' + STR(1409) + '</div>';
  html += '  <div class="stats-row">';
  html += '    <span>' + STR(1410) + '</span>';
  html += '    <span class="stats-value">' + formatDuration(stats.duration) + '</span>';
  html += '  </div>';
  html += '  <div class="stats-row">';
  html += '    <span>' + STR(1411) + '</span>';
  html += '    ' + STR(1412, newForgeCumulativeStats.logCount);
  html += '  </div>';
  html += '</div>';

  // 2. 當前所有熔爐零件類型裝置數量
  html += '<div class="stats-sec">';
  html += '  <div class="stats-sec-title">' + STR(1413) + '</div>';
  var partKeys = Object.keys(PART_TYPES).filter(function (k) { return PART_TYPES[k].node === 'salvage'; });
  var hasParts = false;
  for (var i = 0; i < partKeys.length; i++) {
    var k = partKeys[i];
    var pt = PART_TYPES[k];
    var count = partCounts[k] || 0;
    if (count > 0) {
      hasParts = true;
      html += '  <div class="stats-row">';
      html += '    <span style="display:flex; align-items:center; gap:4px;">' + partIconHTML(k) + esc(pt.name) + '</span>';
      html += '    <span class="stats-value">x ' + count + '</span>';
      html += '  </div>';
    }
  }
  if (!hasParts) {
    html += '  <div class="hint" style="text-align:center; padding: 8px 0; color: var(--dim)">' + STR(1414) + '</div>';
  }
  html += '</div>';

  // 3. 各材料獲得數量
  html += '<div class="stats-sec">';
  html += '  <div class="stats-sec-title">' + STR(1415) + '</div>';
  html += '  <div class="stats-mats-grid">';

  html += '    <div class="stats-mat-card">';
  html += '      <span class="stats-mat-name"><img src="images/icon_scrap.png" class="res-icon" alt="">' + STR(98) + '</span>';
  html += '      <span class="stats-mat-val">' + fmt(stats.mats.scrap) + '</span>';
  html += '    </div>';

  html += '    <div class="stats-mat-card">';
  html += '      <span class="stats-mat-name"><img src="images/icon_essence.png" class="res-icon" alt="">' + STR(99) + '</span>';
  html += '      <span class="stats-mat-val">' + fmt(stats.mats.essence) + '</span>';
  html += '    </div>';

  html += '    <div class="stats-mat-card">';
  html += '      <span class="stats-mat-name"><img src="images/icon_ancient_essence.png" class="res-icon" alt="">' + STR(13) + '</span>';
  html += '      <span class="stats-mat-val">' + fmt(stats.mats.ancientEssence) + '</span>';
  html += '    </div>';

  html += '  </div>';

  var bookNames = Object.keys(stats.mats.books);
  var partNames = Object.keys(stats.mats.parts);

  if (bookNames.length > 0 || partNames.length > 0) {
    html += '  <div class="stats-sec-title" style="margin-top: 12px; font-size: 12px;">' + STR(1416) + '</div>';

    for (var b = 0; b < bookNames.length; b++) {
      var bn = bookNames[b];
      html += '  <div class="stats-row">';
      html += '    <span style="display:flex; align-items:center; gap:4px;"><img src="images/icon_books.png" class="res-icon" alt="" style="margin-right:2px; width:18px; height:18px;">' + STR(1417, esc(bn)) + '</span>';
      html += '    <span class="stats-value">x ' + stats.mats.books[bn] + '</span>';
      html += '  </div>';
    }

    for (var p = 0; p < partNames.length; p++) {
      var pn = partNames[p];
      var partData = stats.mats.parts[pn];
      var iconHtml = partData.key ? partIconHTML(partData.key) : '';
      html += '  <div class="stats-row">';
      html += '    <span style="display:flex; align-items:center; gap:4px;">' + STR(1418, iconHtml, esc(pn)) + '</span>';
      html += '    <span class="stats-value">x ' + partData.count + '</span>';
      html += '  </div>';
    }
  }

  html += '</div>';

  container.innerHTML = html;
}

function renderNewForgeDetailLog() {
  var box = $id('newforge-detail-log-content');
  if (!box) return;
  var rows = NEWFORGE_LOG_HISTORY;
  if (!rows.length) {
    box.innerHTML = '<div class="detail-log-empty">' + STR(1419) + '</div>';
  } else {
    box.innerHTML = rows.map(function (entry) {
      return '<div class="detail-log-line ' + (entry.cls || '') + '">' +
        '<span class="detail-log-time">' + esc(entry.time) + '</span>' + entry.msg + '</div>';
    }).join('');
  }
  renderNewForgeLogStats();
}

function refreshNewForgeMainLog() {
  var box = $id('newforge-log');
  if (!box) return;
  clearPendingLogDom('newforge-log');
  box.innerHTML = '';
  var displayLogs = NEWFORGE_LOG_HISTORY.slice(0, 50);
  displayLogs.forEach(function (entry) {
    var div = document.createElement('div');
    div.className = 'log-line ' + (entry.cls || '');
    div.innerHTML = entry.msg;
    box.appendChild(div);
  });
}

function enqueueLogDom(elId, msg, cls, cat, cap) {
  var queue = PENDING_LOG_DOM[elId] || (PENDING_LOG_DOM[elId] = []);
  var limit = cap || 150;
  queue.push({ msg: msg, cls: cls || '', cat: cat || '', cap: limit });
  if (queue.length > limit) queue.splice(0, queue.length - limit);
}

function clearPendingLogDom(elId) {
  var queue = PENDING_LOG_DOM[elId];
  if (queue) queue.length = 0;
}

function setTextIfChanged(el, value) {
  if (!el) return;
  value = String(value);
  if (el.textContent !== value) el.textContent = value;
}

function setHtmlIfChanged(el, value) {
  if (!el) return;
  value = String(value);
  if (el.innerHTML !== value) el.innerHTML = value;
}

/* 屬性與 class 的「沒變就不寫」。
   為什麼值得補：2026-09-13 在使用者機器的 trace 定位到主執行緒 34% 的時間耗在
   Commit（單筆最長 230ms），而 Commit 會等合成器消化點陣化——失效越多就等越久。
   之後用探針直接量，10 秒內全站 DOM 寫入 6345 次，其中 **5266 次寫的是相同的值**
  （83%）。這些寫入不會改變畫面，卻每一次都讓元素進重繪佇列。 */
/* 三支都要容忍「只有一半 DOM 介面」的物件：專案有不少測試在 vm 裡用最小假元素
   （只給 textContent／setAttribute），讀不到 getAttribute 時照舊寫入即可——
   省下的是重繪，不是正確性，拿不到舊值就不要省。 */
function setAttrIfChanged(el, name, value) {
  if (!el || typeof el.setAttribute !== 'function') return;
  value = String(value);
  if (typeof el.getAttribute === 'function' && el.getAttribute(name) === value) return;
  el.setAttribute(name, value);
}
function removeAttrIfPresent(el, name) {
  if (!el || typeof el.removeAttribute !== 'function') return;
  if (typeof el.hasAttribute === 'function' && !el.hasAttribute(name)) return;
  el.removeAttribute(name);
}
function setClassIfChanged(el, value) {
  if (!el) return;
  value = String(value);
  if (el.className !== value) el.className = value;
}

function setStyleIfChanged(el, prop, value) {
  if (!el || !el.style) return;
  value = String(value);
  if (el.style[prop] !== value) el.style[prop] = value;
}

function setCheckedIfChanged(el, value) {
  if (!el) return;
  value = !!value;
  if (el.checked !== value) el.checked = value;
}

function flushPendingLogDom() {
  Object.keys(PENDING_LOG_DOM).forEach(function (elId) {
    var queue = PENDING_LOG_DOM[elId];
    if (!queue || !queue.length) return;
    var box = $id(elId);
    if (!box) return;
    var fragment = document.createDocumentFragment();
    for (var i = queue.length - 1; i >= 0; i--) {
      var entry = queue[i];
      var div = document.createElement('div');
      div.className = 'log-line ' + entry.cls;
      if (entry.cat) div.setAttribute('data-cat', entry.cat);
      div.innerHTML = entry.msg;
      fragment.appendChild(div);
    }
    box.insertBefore(fragment, box.firstChild);
    var cap = queue[queue.length - 1].cap || 150;
    while (box.children.length > cap) box.removeChild(box.lastChild);
    queue.length = 0;
  });
}

function flushDirtyDetailLogs() {
  if (DETAIL_LOG_RENDER_DIRTY) {
    var detailModal = $id('detail-log-modal');
    if (detailModal && detailModal.style && detailModal.style.display !== 'none') renderDetailLog();
    DETAIL_LOG_RENDER_DIRTY = false;
  }
  if (NEWFORGE_DETAIL_LOG_RENDER_DIRTY) {
    var nfDetailModal = $id('newforge-detail-log-modal');
    if (nfDetailModal && nfDetailModal.style && nfDetailModal.style.display !== 'none') renderNewForgeDetailLog();
    NEWFORGE_DETAIL_LOG_RENDER_DIRTY = false;
  }
}

function divineStoneIconHTML() {
  return '<img src="images/icon_divine_stone.png" class="res-icon" alt="" aria-hidden="true">';
}

function soulOriginIconHTML() {
  return '<img src="images/icon_soul_origin.png" class="res-icon" alt="" aria-hidden="true">';
}

// 沿用既有文字裝飾入口；依資源名稱替換對應舊圖示，保留String、Worker訊息及無關技能符號。
function divineStoneTextHTML(text) {
  if (typeof text !== 'string') return text;
  if (text.indexOf(STR(100)) >= 0) text = text.replace(/💫/g, divineStoneIconHTML());
  if (text.indexOf(STR(101)) >= 0) text = text.replace(/🧿/g, soulOriginIconHTML());
  return text;
}

// 重用時間格式器，避免背景大量戰報送回時逐筆建立 Intl 格式器。
var logTimeFormat;
function formatLogTime(now) {
  if (!logTimeFormat) logTimeFormat = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  return logTimeFormat.format(now);
}

function addLog(elId, msg, cls, cap, cat) {
  msg = divineStoneTextHTML(msg);
  // 戰鬥與高塔 BOSS 共用同一個日誌視窗；保留舊事件 box 名稱的相容轉送。
  if (elId === 'boss-log') elId = 'battle-log';
  if (elId === 'newforge-log') {
    var now = new Date();
    if (!newForgeLogStartTime) {
      newForgeLogStartTime = Date.now();
    }
    accumulateNewForgeLog(msg);
    NEWFORGE_LOG_HISTORY.unshift({
      msg: msg,
      cls: cls || '',
      time: formatLogTime(now)
    });
    if (NEWFORGE_LOG_HISTORY.length > 250) NEWFORGE_LOG_HISTORY.pop();
    if (window.newForgeLogPaused) return;
  }

  var box = $id(elId);
  if (!box) return;
  enqueueLogDom(elId, msg, cls, cat, cap);
  if (elId === 'battle-log') {
    var now = new Date();
    DETAIL_LOG_HISTORY.unshift({
      msg: msg,
      cls: cls || '',
      cat: cat || 'system',
      time: formatLogTime(now)
    });
    if (DETAIL_LOG_HISTORY.length > DETAIL_LOG_CAP) DETAIL_LOG_HISTORY.pop();
    DETAIL_LOG_RENDER_DIRTY = true;
  } else if (elId === 'newforge-log') {
    NEWFORGE_DETAIL_LOG_RENDER_DIRTY = true;
  }
}
function classifyUiLogCategory(msg, cat) {
  msg = String(msg || '');
  if (!cat) {
    if (msg.includes('封魔塔') || msg.includes('狂暴') || msg.includes('重擊') || msg.includes('撤出')) cat = 'boss';
    else if (msg.includes('📦 戰利品：') || msg.includes('敵人掉落')) cat = 'loot';
    else if (msg.includes('強化') || msg.includes('換裝') || msg.includes('資源不足') || msg.includes('背包已滿') || msg.includes('暫存區已滿')) cat = 'factory';
    else if (msg.includes('推進') || msg.includes('退回') || msg.includes('復活') || msg.includes('擊倒') || msg.includes('遭遇')) cat = 'combat';
    else cat = 'system';
  }
  return cat;
}

function workerTowerActiveForLog() {
  var view = UI_WORKER_STATE.view;
  if (view && typeof view.towerActive === 'boolean') return view.towerActive;
  var towerPanel = peekUiPanelData('tower');
  return !!(towerPanel && towerPanel.tower && towerPanel.tower.active);
}

function routeUiLog(msg, cls, cat, towerActive) {
  cat = classifyUiLogCategory(msg, cat);
  if (towerActive && (cat === 'combat' || cat === 'loot')) cat = 'boss';
  addLog('battle-log', msg, cls, 150, cat);
}

function blog(msg, cls, cat) {
  routeUiLog(msg, cls, cat, workerTowerActiveForLog());
}

// 舊生產線頁已併入熔爐頁：flog 統一寫入熔爐紀錄（與 nflog 同一面板）
function flog(msg, cls) { addLog('newforge-log', msg, cls, 50); }

/* ---- 漂浮傷害字 ----
   位置先隨機落點，再依實際文字寬度夾取在戰鬥面板（.combatant）可視範圍內：
   多人戰鬥的小卡片允許數字跨出頭像範圍，但不會超出面板 overflow 邊界被裁切。 */
function isEnemyHitFloat(elId, cls) {
  var isEnemyLayer = isTowerBossFloatId(elId) || (elId && elId.indexOf('mv-float') === 0);
  var tokens = (cls || '').split(/\s+/);
  return isEnemyLayer && (tokens.indexOf('dmg') >= 0 || tokens.indexOf('mdmg') >= 0 ||
    tokens.indexOf('crit') >= 0 || tokens.indexOf('skill') >= 0);
}

var UI_DAMAGE_NUMBERS_ENABLED = true;
try {
  var savedDamageNumbers = localStorage.getItem('setting_damage_numbers');
  if (savedDamageNumbers === '0' || savedDamageNumbers === 'false') {
    UI_DAMAGE_NUMBERS_ENABLED = false;
  }
} catch (e) {}

function isDamageNumbersEnabled() {
  return UI_DAMAGE_NUMBERS_ENABLED;
}

function updateDamageToggleButton() {
  var btn = $id('btn-toggle-damage');
  if (!btn) return;
  var on = UI_DAMAGE_NUMBERS_ENABLED;
  btn.classList.toggle('is-off', !on);
  var iconOpen = btn.querySelector('.icon-eye-open');
  var iconClosed = btn.querySelector('.icon-eye-closed');
  if (iconOpen) iconOpen.style.display = on ? 'block' : 'none';
  if (iconClosed) iconClosed.style.display = on ? 'none' : 'block';
  btn.setAttribute('data-tt-title', STR(114));
  btn.setAttribute('data-tt-desc', on ? STR(115) : STR(2038));
  if (typeof refreshOpenStatTooltip === 'function') refreshOpenStatTooltip();
}

function setDamageNumbersEnabled(enabled, quiet) {
  UI_DAMAGE_NUMBERS_ENABLED = !!enabled;
  try {
    localStorage.setItem('setting_damage_numbers', UI_DAMAGE_NUMBERS_ENABLED ? '1' : '0');
  } catch (e) {}
  updateDamageToggleButton();
  if (!UI_DAMAGE_NUMBERS_ENABLED) {
    clearActiveDamageFloats();
  }
  if (!quiet && typeof blog === 'function') {
    blog(UI_DAMAGE_NUMBERS_ENABLED ? STR(2039) : STR(2040), 'info');
  }
}

/* ---- 效能模式（傷害數字開關右側的閃電鈕）----
   給電腦較吃力的玩家：Canvas 戰場的特效物件上限降低，Preset 命中特效的密度固定在下限
   （併發上限、限頻、全場上限、拖尾變疏全部提早介入）。只縮放同一套特效，不是另一套美術。 */
var UI_PERF_MODE = false;
try {
  UI_PERF_MODE = localStorage.getItem('setting_perf_mode') === '1';
} catch (e) {}

function isPerfModeEnabled() {
  return UI_PERF_MODE;
}

/* 自動降載（js/auto-perf.js）：玩家沒開效能模式、畫面持續吃緊時，渲染器暫時套用效能模式。
   按鈕用 .is-auto 標示，提示文字說明是暫時的、點下去會改成固定開啟。 */
function perfAutoActive() {
  return !UI_PERF_MODE && typeof BattleRenderer !== 'undefined' && !!BattleRenderer.autoPerfActive && BattleRenderer.autoPerfActive();
}

function updatePerfToggleButton() {
  var btn = $id('btn-toggle-perf');
  if (!btn) return;
  var auto = perfAutoActive();
  btn.classList.toggle('is-on', UI_PERF_MODE);
  btn.classList.toggle('is-auto', auto);
  btn.setAttribute('data-tt-title', UI_PERF_MODE ? STR(2662) : auto ? STR(2666) : STR(2663));
  btn.setAttribute('data-tt-desc', UI_PERF_MODE ? STR(2664) : auto ? STR(2667) : STR(2665));
  if (typeof refreshOpenStatTooltip === 'function') refreshOpenStatTooltip();
}

function applyPerfMode() {
  if (typeof BattleRenderer !== 'undefined' && BattleRenderer.setPerfMode) BattleRenderer.setPerfMode(UI_PERF_MODE);
  updatePerfToggleButton();
  resetPerfHint();
}

/* ---- 效能模式提示：近 1 分鐘平均 FPS 低於 30、而效能模式還沒開，就讓按鈕閃爍 ----
   與內部版的 FPS 顯示（initBattleFPS）無關，所有玩家都會跑。每秒取一個樣本，滿 60 個才判斷；
   分頁在背景（rAF 被瀏覽器壓住）的那幾秒不取樣，免得誤判。開關切換後重新計一分鐘。 */
var PERF_HINT_WINDOW = 60;     // 樣本數（每秒 1 個）
var PERF_HINT_FPS = 30;        // 平均低於這個值才提示
var perfHintSamples = [];
var perfHintFrames = 0;
var perfHintLast = 0;
var PERF_HINT_BLINK_MS = 400;  // 閃爍的亮／暗間隔
var perfHintTimer = 0;
/* 提示開關：開＝掛 is-hint 並每 PERF_HINT_BLINK_MS 切一次 is-hint-lit；關＝全部拿掉。 */
function setPerfHintActive(btn, on) {
  if (!btn || btn.classList.contains('is-hint') === on) return;
  btn.classList.toggle('is-hint', on);
  if (perfHintTimer) { clearInterval(perfHintTimer); perfHintTimer = 0; }
  btn.classList.remove('is-hint-lit');
  if (on) {
    btn.classList.add('is-hint-lit');
    perfHintTimer = setInterval(function () { btn.classList.toggle('is-hint-lit'); }, PERF_HINT_BLINK_MS);
  }
}
function resetPerfHint() {
  perfHintSamples.length = 0;
  perfHintFrames = 0;
  perfHintLast = 0;
  setPerfHintActive($id('btn-toggle-perf'), false);
}
function perfHintTick() {
  var now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  if (uiRenderingSuspended()) {
    perfHintSamples.length = 0;
    perfHintFrames = 0;
    perfHintLast = 0;
  } else if (!perfHintLast) {
    perfHintLast = now;
  } else {
    perfHintFrames++;
    var delta = now - perfHintLast;
    if (delta >= 1000) {
      perfHintSamples.push(perfHintFrames * 1000 / delta);
      if (perfHintSamples.length > PERF_HINT_WINDOW) perfHintSamples.shift();
      perfHintFrames = 0;
      perfHintLast = now;
      var btn = $id('btn-toggle-perf');
      if (btn) {
        /* 自動降載的開／關由渲染器決定，這裡每秒對一次按鈕外觀。
           降載中不閃爍提示：畫面已經在降載了，再閃會讓玩家以為還沒處理。 */
        var auto = perfAutoActive();
        if (btn.classList.contains('is-auto') !== auto) updatePerfToggleButton();
        var low = false;
        if (!UI_PERF_MODE && !auto && perfHintSamples.length >= PERF_HINT_WINDOW) {
          var sum = 0;
          for (var i = 0; i < perfHintSamples.length; i++) sum += perfHintSamples[i];
          low = sum / perfHintSamples.length < PERF_HINT_FPS;
        }
        setPerfHintActive(btn, low);
      }
    }
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(perfHintTick);
}
function initPerfHint() {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(perfHintTick);
}

function setPerfModeEnabled(enabled, quiet) {
  UI_PERF_MODE = !!enabled;
  try { localStorage.setItem('setting_perf_mode', UI_PERF_MODE ? '1' : '0'); } catch (e) {}
  applyPerfMode();
  if (!quiet && typeof blog === 'function') {
    blog(UI_PERF_MODE ? STR(2668) : STR(2669), 'info');
  }
}

function clearActiveDamageFloats() {
  var floats = document.querySelectorAll ? document.querySelectorAll('.float-txt, .float-layer > *') : [];
  for (var i = 0; i < floats.length; i++) {
    if (floats[i].parentNode) floats[i].parentNode.removeChild(floats[i]);
  }
  PENDING_ENEMY_FLOATS.length = 0;
  BACKGROUND_LATEST_ENEMY_FLOAT = null;
  if (typeof BattleRenderer !== 'undefined') {
    if (typeof BattleRenderer.clearAllFloats === 'function') {
      BattleRenderer.clearAllFloats();
    } else if (typeof BattleRenderer.clearDamageFloats === 'function') {
      BattleRenderer.clearDamageFloats();
    }
  }
}

var FLOAT_TEXT_LIFETIME_MS = 2000;
var SKILL_CAST_FLOAT_LIFETIME_MS = 1050;
var SKILL_CAST_TOTAL_FLOAT_LIFETIME_MS = SKILL_CAST_FLOAT_LIFETIME_MS * 2;
var ENEMY_DAMAGE_FLOAT_WINDOW_MS = 4000;
var ENEMY_DAMAGE_FLOAT_MAX_HITS = 20;
var PLAYER_RECOVERY_FLOAT_MAX_HITS = 20;
var PENDING_ENEMY_FLOATS = [];
var BACKGROUND_LATEST_ENEMY_FLOAT = null;
var INSTANT_KILL_HP_ANIMATION_MS = 100;
/* 傷害數字使用初始隨機位置即可；碰撞避讓會同步讀取整層 DOM，戰鬥高峰
   會把點擊事件卡在 layout。保留函式供非傷害浮字與除錯使用，但正式熱路徑關閉。 */
var ENEMY_FLOAT_LAYOUT_ENABLED = false;
/* 碰撞避讓會為每個候選位置讀取一次 layout；戰鬥高峰時這個成本比建立
   一個浮字本身高很多。超過門檻後保留隨機位置，但不再為了排版量測整層 DOM。 */
var ENEMY_FLOAT_LAYOUT_LOAD_LIMIT = 24;

function rememberBackgroundEnemyFloat(elId, text, cls, damageValue) {
  if (!isEnemyHitFloat(elId, cls)) return;
  BACKGROUND_LATEST_ENEMY_FLOAT = {
    elId: elId, text: text, cls: cls, damageValue: damageValue
  };
}

function clearBackgroundEnemyFloats() {
  var floats = document.querySelectorAll ? document.querySelectorAll('.enemy-hit-float') : [];
  for (var i = 0; i < floats.length; i++) {
    if (floats[i].parentNode) floats[i].parentNode.removeChild(floats[i]);
  }
  // 背景期間不保留「等圖層建立」的歷史傷害，切回只顯示最新一筆。
  PENDING_ENEMY_FLOATS.length = 0;
}

function showBackgroundLatestEnemyFloat() {
  var item = BACKGROUND_LATEST_ENEMY_FLOAT;
  BACKGROUND_LATEST_ENEMY_FLOAT = null;
  if (!item) return;
  floatText(item.elId, item.text, item.cls, item.damageValue, null,
    typeof uiBattlePanelSnapshot === 'function' ? uiBattlePanelSnapshot() : undefined, 0);
}

function queuePendingEnemyFloat(elId, text, cls, damageValue, ent) {
  if (!elId || elId.indexOf('mv-float-') !== 0) return false;
  PENDING_ENEMY_FLOATS.push({ elId: elId, text: text, cls: cls, damageValue: damageValue, ent: ent || null });
  return true;
}

function animatePendingEnemyKill(ent, elId, cls, battleSnapshot) {
  var cardOverride = arguments[4];
  var target = ent;
  // Worker float events intentionally omit entity references; recover the
  // dead target from the latest battle snapshot before playing the bar tween.
  if (!target && battleSnapshot && battleSnapshot.field) {
    var field = battleSnapshot.field;
    var enemies = Array.isArray(field.monsters) ? field.monsters : (field.monster ? [field.monster] : []);
    var match = /^mv-float-(\d+)$/.exec(String(elId || ''));
    var index = match ? parseInt(match[1], 10) : -1;
    if (index >= 0 && enemies[index]) target = enemies[index];
  }
  if (!target || target.hp > 0 || !isEnemyHitFloat(elId, cls)) return;
  var layer = $id(elId);
  var card = cardOverride || (layer && layer.closest ? layer.closest('.enemy-card') : null);
  var fill = card && card.querySelector ? card.querySelector('.enemy-hp .hp-fill') : null;
  if (!fill || fill._pendingInstantKillPlayed) return;
  var now = Date.now();
  if (fill._instantKillAnimationAt && now - fill._instantKillAnimationAt < INSTANT_KILL_HP_ANIMATION_MS + 200) return;
  fill._instantKillAnimationAt = now;
  fill._pendingInstantKillPlayed = true;
  fill.style.transition = 'none';
  fill.style.width = '100%';
  void fill.offsetWidth;
  fill.style.transition = 'width ' + INSTANT_KILL_HP_ANIMATION_MS + 'ms linear';
  fill.style.width = '0%';
  UI_GAME_TIMING.setTimeout(function () {
    if (!fill) return;
    fill.style.transition = '';
    fill._pendingInstantKillPlayed = false;
  }, INSTANT_KILL_HP_ANIMATION_MS + 50);
}

function hasRecentEnemyDamageFloat(elId, floats, now) {
  if (!elId || typeof document === 'undefined' || !document.querySelectorAll) return false;
  floats = floats || document.querySelectorAll('.enemy-hit-float');
  now = now || Date.now();
  for (var i = 0; i < floats.length; i++) {
    var item = floats[i];
    if (item._enemyFloatTargetId !== elId) continue;
    if (!item._enemyFloatCreatedAt || now - item._enemyFloatCreatedAt <= 500) return true;
  }
  return false;
}

/* ---- 圖層是否已經掛在畫面上（同一幀只問一次）----
   `offsetParent` 是版面讀取：問一次就強制瀏覽器把整份文件重排，而成本取決於
   **整份文件多大**——回報者的機器上（背包 1668 格）30 秒內這個判斷被問了 58 次，
   是 floatText 佔掉 1625 ms 的兩大來源之一。

   同一幀之內圖層不會忽然被掛上或拿掉，所以每幀量一次就夠，其餘直接查節點上的快取。
   時戳用 16 ms 分桶（約一幀）；就算跨幀誤判，最壞情況也只是某個浮字晚一幀顯示，
   走的仍是 queuePendingEnemyFloat 這條既有路徑。 */
/* ---- 浮字幾何的版面版本 ----
   與 js/vfx.js 的 _vfxLayoutVersion 同樣的概念：圖層與面板的位置只在版面真的變動時
   才會變——換波重建敵人卡片、視窗縮放、切分頁、分頁重新顯示。那些時機是可以枚舉的，
   所以快取可以一直有效到下次失效。

   第一版用 16 ms 分桶（一幀）當版本，實測只去重了約 1.6 倍：232 個浮字仍讀了
   145 次 offsetParent 與 122 次 getBoundingClientRect，因為浮字是散在很多幀裡出現的。

   仍保留 1 秒的保險上限：萬一有我沒列到的版面變動來源，最多錯一秒就自己修正，
   而錯的後果只是某個浮字的水平裁切位置偏一點，不影響戰鬥或狀態。 */
var UI_FLOAT_LAYOUT_VERSION = 0;
var UI_FLOAT_LAYOUT_MAX_AGE_MS = 1000;
var _floatTextWidthCache = Object.create(null);
var _floatTextWidthCount = 0;
var FLOAT_TEXT_WIDTH_CACHE_MAX = 400;

function uiInvalidateFloatLayout() {
  UI_FLOAT_LAYOUT_VERSION++;
  _floatTextWidthCache = Object.create(null);
  _floatTextWidthCount = 0;
}

function floatCacheFresh(node, versionKey, stampKey, now) {
  return node[versionKey] === UI_FLOAT_LAYOUT_VERSION &&
    (now - node[stampKey]) < UI_FLOAT_LAYOUT_MAX_AGE_MS;
}

function floatLayerAttached(layer) {
  if (!layer) return false;
  var now = uiNowMs();
  if (floatCacheFresh(layer, '_floatAttachedVer', '_floatAttachedAt', now)) return layer._floatAttached;
  var attached = layer.offsetParent !== null;
  layer._floatAttachedVer = UI_FLOAT_LAYOUT_VERSION;
  layer._floatAttachedAt = now;
  layer._floatAttached = attached;
  return attached;
}

function enemyFloatTargetPresent(elId, ent, battleSnapshot) {
  var field = battleSnapshot && battleSnapshot.field;
  var enemies = null;
  if (field) {
    enemies = Array.isArray(field.monsters) ? field.monsters : (field.monster ? [field.monster] : []);
  } else if (typeof fieldEnemyList === 'function') {
    enemies = fieldEnemyList();
  }
  if (!enemies) return !!ent;
  for (var i = 0; i < enemies.length; i++) {
    var enemy = enemies[i];
    if (!enemy) continue;
    if (enemy === ent || (enemy.floatSel && enemy.floatSel === elId)) return true;
  }
  return false;
}

function enemyFloatTargetStillTracked(elId, ent, battleSnapshot) {
  if (!elId || elId.indexOf('mv-float-') !== 0) return true;
  var currentSnapshot = typeof uiBattlePanelSnapshot === 'function'
    ? uiBattlePanelSnapshot() : null;
  var snapshot = currentSnapshot || battleSnapshot;
  var field = snapshot && snapshot.field;
  if (field) {
    var enemies = Array.isArray(field.monsters) ? field.monsters : (field.monster ? [field.monster] : []);
    for (var i = 0; i < enemies.length; i++) {
      var enemy = enemies[i];
      if (enemy && (enemy === ent || enemy.floatSel === elId)) return true;
    }
    return false;
  }
  return !!ent;
}

function enemyFloatTargetState(elId, ent, battleSnapshot) {
  if (!elId || elId.indexOf('mv-float-') !== 0) return 'ready';
  var targetLayer = $id(elId);
  var targetCard = targetLayer && targetLayer.closest ? targetLayer.closest('.enemy-card') : null;
  if (targetCard && floatLayerAttached(targetLayer)) return 'ready';
  return enemyFloatTargetPresent(elId, ent, battleSnapshot) ? 'pending' : 'stale';
}

/* 浮字寬度：同樣的 class 與同樣的文字，寬度一定一樣。
   實測 103 次 offsetParent 之外還有 103 次 offsetWidth，全是為了知道「這串字多寬」。
   快取隨版面版本一起作廢（介面縮放會改變量到的像素數），並設上限避免無限成長。 */
function floatTextWidth(sp) {
  var key = sp.className.length + ':' + sp.className + ':' + sp.textContent;
  var cached = _floatTextWidthCache[key];
  if (cached !== undefined) return cached;
  var width = sp.offsetWidth;
  /* 量到 0 不要記：那代表這一刻還沒排版（圖層剛建立、分頁剛切過來）。
     記下去會讓之後每個同樣文字的浮字都拿到 0，裁切算出來的位置全部偏掉，
     而且要等版面版本前進才會自己修好。 */
  if (width > 0 && _floatTextWidthCount < FLOAT_TEXT_WIDTH_CACHE_MAX) {
    _floatTextWidthCache[key] = width;
    _floatTextWidthCount++;
  }
  return width;
}

/* 浮字裁切用的容器幾何（圖層矩形 + 面板可視左右界），同樣每幀只量一次。

   這組數字**與浮字無關**，只取決於圖層與面板；但原本是在 layer.appendChild(sp)
   **之後**才讀，於是每一個浮字都要付一輪強制重排，而且是四次讀取
   （layer.getBoundingClientRect、panel.getBoundingClientRect、panel.clientWidth、
   sp.offsetWidth）。回報者機器上的實測：46 秒內 floatText 名下
   getBoundingClientRect 72 次、clientWidth 36 次、offsetWidth 36 次，
   正好是 36 個浮字 × 4 次；而 floatText 總共佔掉 2496 ms。

   改成在建立浮字之前先讀好並依幀快取，同一幀後續的浮字直接查表。
   剩下真正需要浮字自己在場才能量的只有 sp.offsetWidth（文字寬度），
   每個浮字從 4 次讀取降為 1 次。 */
function floatClipGeometry(layer, panel) {
  var now = uiNowMs();
  if (floatCacheFresh(layer, '_floatClipVer', '_floatClipAt', now) && layer._floatClipPanel === panel) return layer._floatClip;
  var lr = layer.getBoundingClientRect();
  var pr = panel.getBoundingClientRect();
  // overflow:hidden 以 padding box 裁切：面板可視範圍 = 邊框內側
  var clipLeft = pr.left + panel.clientLeft;
  var geometry = { left: lr.left, width: lr.width, clipLeft: clipLeft, clipRight: clipLeft + panel.clientWidth };
  layer._floatClipVer = UI_FLOAT_LAYOUT_VERSION;
  layer._floatClipAt = now;
  layer._floatClipPanel = panel;
  layer._floatClip = geometry;
  return geometry;
}

function flushPendingEnemyFloats(battleSnapshot) {
  if (!PENDING_ENEMY_FLOATS.length) return;
  var keep = [];
  for (var i = 0; i < PENDING_ENEMY_FLOATS.length; i++) {
    var item = PENDING_ENEMY_FLOATS[i];
    var targetState = enemyFloatTargetState(item.elId, item.ent, battleSnapshot);
    if (targetState === 'stale') continue;
    var layer = $id(item.elId);
    var retainedLayer = item.elId && item.elId.indexOf('mv-float-') === 0
      ? ($id('mv-float-retained') || layer) : layer;
    if (targetState !== 'ready' || !floatLayerAttached(retainedLayer)) {
      keep.push(item);
      continue;
    }
    animatePendingEnemyKill(item.ent, item.elId, item.cls, battleSnapshot);
    floatText(item.elId, item.text, item.cls, item.damageValue, item.ent, battleSnapshot);
  }
  PENDING_ENEMY_FLOATS = keep;
}

/* 一般傷害預設保留每段傷害，方便觀察多段受擊；同一次主普攻的連擊段數
   會由 combat.js 加上專屬群組，固定累加成一個浮字。其他來源仍沿用低負載時
   才啟用的小幅自動合併，Worker 仍然送出完整事件，戰鬥數值與時序不變。 */
var ENEMY_DAMAGE_FLOAT_MERGE_ENABLED = false;
var ENEMY_DAMAGE_FLOAT_AUTO_MERGE_THRESHOLD = 12;
var ENEMY_DAMAGE_FLOAT_AUTO_MERGE_LIMIT = 4;

function enemyDamageFloatMergeLimit(battleSnapshot) {
  if (!ENEMY_DAMAGE_FLOAT_MERGE_ENABLED) return 0; // 0 = 不合併，每段各自飄字
  var st = battleSnapshot && battleSnapshot.stats;
  var comboHits = st ? Number(st.comboHits) : 0;
  var aspd = st ? Number(st.aspd) : 0;
  if (!isFinite(comboHits) || !isFinite(aspd) || comboHits <= 0 || aspd <= 0) return 0;
  return Math.min(ENEMY_DAMAGE_FLOAT_MAX_HITS, Math.floor(comboHits * aspd * 2));
}

function enemyDamageFloatActiveCount(layer) {
  if (!layer || typeof layer.querySelectorAll !== 'function') return 0;
  return layer.querySelectorAll('.float-txt.enemy-hit-float').length;
}

function enemyDamageFloatMergeLimitForLayer(battleSnapshot, layer) {
  var configuredLimit = enemyDamageFloatMergeLimit(battleSnapshot);
  if (configuredLimit > 0) return configuredLimit;
  if (!ENEMY_DAMAGE_FLOAT_MERGE_ENABLED &&
      enemyDamageFloatActiveCount(layer) >= ENEMY_DAMAGE_FLOAT_AUTO_MERGE_THRESHOLD) {
    return ENEMY_DAMAGE_FLOAT_AUTO_MERGE_LIMIT;
  }
  return 0;
}

function enemyDamageFloatGroupId(cls) {
  var match = /(?:^|\s)damage-group-([A-Za-z0-9_-]+)/.exec(cls || '');
  return match ? match[1] : '';
}

function enemyDamageFloatKey(cls) {
  var tokens = (cls || '').split(/\s+/);
  var source = tokens.indexOf('enemy-skill') >= 0 ? 'skill' :
    (tokens.indexOf('enemy-attack') >= 0 ? 'attack' : '');
  if (!source) return '';
  var groupId = enemyDamageFloatGroupId(cls);
  if (groupId) return 'damage-group:' + groupId;
  return source + ':' + (tokens.indexOf('crit') >= 0 ? 'crit' : 'normal');
}

/*
 * 將敵人傷害轉成唯一的視覺分類。
 * dmg／crit／enemy-attack／enemy-skill 仍保留給傷害合併邏輯判斷，
 * 但 CSS 只讀這四個分類，避免來源與暴擊規則彼此覆蓋。
 */
function enemyDamageFloatStyleClass(cls) {
  var tokens = (cls || '').split(/\s+/);
  var isCrit = tokens.indexOf('crit') >= 0;
  var isHighCrit = isCrit && tokens.indexOf('crit-high-roll') >= 0;
  if (tokens.indexOf('enemy-attack') >= 0) {
    return (isCrit ? 'enemy-hit-attack-crit' : 'enemy-hit-attack') + (isHighCrit ? ' enemy-hit-crit-high' : '');
  }
  if (tokens.indexOf('enemy-skill') >= 0) {
    return (isCrit ? 'enemy-hit-skill-crit' : 'enemy-hit-skill') + (isHighCrit ? ' enemy-hit-crit-high' : '');
  }
  return '';
}

/* 從 CSS 讀取各分類的消失時間，讓淡出動畫與 DOM 移除使用同一個設定。

   ---- 為什麼要快取 ----
   getComputedStyle 會強制瀏覽器重算樣式，成本取決於**整份文件多大**，不是這個
   浮字多大。回報者的機器上（背包 1668 格）實測 30 秒內這裡被問了 62 次，
   而 floatText 整體佔掉 1625 ms、主執行緒 91.6% 的時間被卡住。

   而它每次問到的都是同一個答案：--enemy-hit-lifetime 只由浮字自己的 class 決定
   （css/style.css 的 .enemy-hit-* 四個分類各自設定，沒有從祖先繼承的來源），
   所以同一組 class 問一次就夠，往後直接查表。 */
var _enemyFloatLifetimeCache = Object.create(null);

function enemyDamageFloatLifetimeMs(sp) {
  var fallback = FLOAT_TEXT_LIFETIME_MS;
  if (!sp || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return fallback;
  var cacheKey = sp.className || '';
  var cached = _enemyFloatLifetimeCache[cacheKey];
  if (cached !== undefined) return cached;
  var result = computeEnemyDamageFloatLifetimeMs(sp, fallback);
  _enemyFloatLifetimeCache[cacheKey] = result;
  return result;
}

function computeEnemyDamageFloatLifetimeMs(sp, fallback) {
  var raw = window.getComputedStyle(sp).getPropertyValue('--enemy-hit-lifetime').trim();
  if (!raw) return fallback;
  /* getComputedStyle 可能回傳 calc(2s * 2)，先解析簡單的時間×倍數，避免高倍率暴擊被提早移除。 */
  var calcMatch = raw.match(/^calc\(\s*([0-9]+(?:\.[0-9]+)?)\s*(ms|s)\s*\*\s*([0-9]+(?:\.[0-9]+)?)\s*\)$/i);
  if (calcMatch) {
    var baseValue = Number(calcMatch[1]);
    var multiplier = Number(calcMatch[3]);
    if (isFinite(baseValue) && isFinite(multiplier) && baseValue > 0 && multiplier > 0) {
      return (calcMatch[2].toLowerCase() === 'ms' ? baseValue : baseValue * 1000) * multiplier;
    }
  }
  var value = parseFloat(raw);
  if (!isFinite(value) || value <= 0) return fallback;
  return /ms$/i.test(raw) ? value : value * 1000;
}

function enemyDamageFloatInfo(text, value) {
  if (typeof value !== 'number' || !isFinite(value) || value <= 0 || typeof fmt !== 'function') return null;
  var formatted = fmt(value);
  var numberAt = text.lastIndexOf(formatted);
  if (numberAt < 0) return null;
  return { prefix: text.slice(0, numberAt) };
}

function playerRecoveryFloatKey(elId, cls) {
  if (elId !== 'pv-float' && elId !== 'tp-float') return '';
  var tokens = (cls || '').split(/\s+/);
  if (tokens.indexOf('heal') >= 0) return 'hp';
  if (tokens.indexOf('mp') >= 0 || tokens.indexOf('mana') >= 0) return 'mp';
  return '';
}

function playerRecoveryFloatInfo(elId, cls, text, value) {
  var key = playerRecoveryFloatKey(elId, cls);
  if (!key || typeof value !== 'number' || !isFinite(value) || value <= 0 || typeof fmt !== 'function') return null;
  var formatted = fmt(value);
  var numberAt = text.lastIndexOf(formatted);
  if (numberAt < 0) return null;
  return { key: key, prefix: text.slice(0, numberAt) };
}

/* 玩家浮字分區：承傷落在角色身體附近；其餘事件（護盾、回血、回魔、增益、
   閃避與格擋）落在角色頭頂的藍色區域。技能施放提示從角色中心左右約 120px 出現。 */
function playerFloatStyleClass(elId, text, cls) {
  if (elId !== 'pv-float' && elId !== 'tp-float') return '';
  var tokens = (cls || '').split(/\s+/);
  if (tokens.indexOf('skill-cast') >= 0) return 'skill-cast-float';
  var isDamage = tokens.indexOf('mdmg') >= 0 ||
    /^\s*(?:爆擊\s*)?-/.test(String(text || ''));
  return isDamage ? 'player-damage' : 'player-benefit';
}

function scheduleFloatTextRemoval(sp, lifetimeMs) {
  if (sp._floatRemovalTimer) UI_GAME_TIMING.clearTimeout(sp._floatRemovalTimer);
  sp._floatRemovalTimer = UI_GAME_TIMING.setTimeout(function () {
    if (sp.parentNode) sp.parentNode.removeChild(sp);
  }, lifetimeMs || FLOAT_TEXT_LIFETIME_MS);
}

function clearFloatLayer(elId) {
  var layer = $id(elId);
  if (!layer) return;
  // 戰鬥切換、暫停或進入高塔時也不刪除正在播放的浮字；所有浮字都由
  // scheduleFloatTextRemoval 的自然淡出計時器清理，避免狀態切換造成瞬間消失。
  layer.removeAttribute('data-last-miss-at');
}

function clearTowerFloatLayers() {
  clearFloatLayer('tp-float');
  clearFloatLayer('tb-float');
  var group = $id('tower-extra-bosses');
  if (group) group.replaceChildren();
}

/* 敵方傷害浮字優先找不與現有文字重疊的位置，真的沒有空間時才接受重疊。 */
function placeFloatAvoidingOverlap(sp, layer, selector, randomTop, randomRange, gridRows, gridStep, anchorLayer) {
  var lr = layer.getBoundingClientRect();
  if (!lr.width || !lr.height) return;
  /* 裁切範圍在最後才用得到，但要在這裡先讀完。
     它是容器的幾何，與浮字擺哪裡無關；留到後面讀的話，那次讀取會落在「剛寫完
     sp 的 left/top」之後，等於再付一次強制重排。所有容器類的讀取都集中在函式開頭。 */
  var clipNode = layer.closest ? layer.closest('#combat-area') : null;
  var clipRect = clipNode && clipNode.getBoundingClientRect ? clipNode.getBoundingClientRect() : null;

  var existingRects = [];
  var existingFloats = layer.querySelectorAll(selector);
  // 大量敵人同一 tick 同時命中時，逐個做 48 個候選點 × 全部既有文字的
  // layout 量測會阻塞主執行緒，讓 CSS 動畫在首次繪製前就跑完。高負載時
  // 仍建立每一個數字，只略過碰撞避讓，讓它們以隨機位置自然淡出。
  var combatant = layer.closest ? layer.closest('.enemy-combatant') : null;
  var totalEnemyFloats = combatant ? combatant.querySelectorAll('.enemy-hit-float').length : existingFloats.length;
  if (selector.indexOf('enemy-hit-float') >= 0 && totalEnemyFloats > ENEMY_FLOAT_LAYOUT_LOAD_LIMIT) return;
  for (var ei = 0; ei < existingFloats.length; ei++) {
    var existing = existingFloats[ei];
    if (existing === sp) continue;
    var opacity = parseFloat(window.getComputedStyle(existing).opacity);
    if (isFinite(opacity) && opacity <= 0.05) continue;
    var existingRect = existing.getBoundingClientRect();
    if (existingRect.width && existingRect.height) existingRects.push(existingRect);
  }

  var oldAnimation = sp.style.animation;
  var oldTransform = sp.style.transform;
  sp.style.animation = 'none';
  // enemyDamageFloatUp uses translate(-50%, ...). Include the horizontal
  // centering transform while measuring, otherwise long numbers are placed
  // half a text width too far to the right.
  sp.style.transform = 'translate(-50%, 0)';
  var anchorRect = anchorLayer && anchorLayer.getBoundingClientRect ? anchorLayer.getBoundingClientRect() : null;
  var anchor = anchorRect && anchorRect.width && anchorRect.height ? {
    left: ((anchorRect.left - lr.left) / lr.width) * 100,
    top: ((anchorRect.top - lr.top) / lr.height) * 100,
    width: (anchorRect.width / lr.width) * 100,
    height: (anchorRect.height / lr.height) * 100
  } : null;
  var initialLeft = anchor ? anchor.left + anchor.width * (0.2 + Math.random() * 0.6) : 8 + Math.random() * 84;
  var initialTop = anchor ? anchor.top + anchor.height * (0.2 + Math.random() * 0.6) : randomTop + Math.random() * randomRange;
  var candidates = [{
    left: Math.max(4, Math.min(96, initialLeft)),
    top: Math.max(8, Math.min(92, initialTop))
  }];
  gridRows = gridRows || 6;
  gridStep = gridStep || 10;
  if (anchor && anchorRect) {
    /* Damage numbers belong to a specific enemy slot.  The retained layer is
       shared by all enemies, so unrestricted overlap avoidance could choose a
       visually empty slot hundreds of pixels away from the actual target.
       Generate every fallback around the target center and let overlap
       avoidance pick the least crowded nearby position. */
    var anchorCenterLeft = (anchorRect.left + anchorRect.width * 0.5 - lr.left) / lr.width * 100;
    var anchorCenterTop = (anchorRect.top + anchorRect.height * 0.5 - lr.top) / lr.height * 100;
    var maxAnchorOffsetX = Math.max(24, anchorRect.width * 0.8) / lr.width * 100;
    var maxAnchorOffsetY = Math.max(20, anchorRect.height * 0.75) / lr.height * 100;
    var nearbyOffsets = [
      [0, 0], [-1, 0], [1, 0], [0, -1], [0, 1],
      [-2, 0], [2, 0], [-1, -1], [1, -1], [-1, 1], [1, 1],
      [-2, -1], [2, -1], [-2, 1], [2, 1], [0, -2], [0, 2],
      [-3, 0], [3, 0], [-2, -2], [2, -2], [-2, 2], [2, 2]
    ];
    for (var ni = 0; ni < nearbyOffsets.length; ni++) {
      var offset = nearbyOffsets[ni];
      candidates.push({
        left: Math.max(4, Math.min(96, anchorCenterLeft + offset[0] * maxAnchorOffsetX / 3)),
        top: Math.max(8, Math.min(92, anchorCenterTop + offset[1] * maxAnchorOffsetY / 3))
      });
    }
  } else {
    for (var ci = 0; ci < 48; ci++) {
      var col = ci % 8;
      var row = Math.floor(ci / 8) % gridRows;
      candidates.push({
        left: 10 + col * 11 + (row % 2 ? 3 : 0),
        top: Math.max(10, randomTop - 4) + row * gridStep
      });
    }
  }

  /* ---- 候選位置用算的，不要逐個量 ----
     原本每個候選點都做「寫 left/top → 讀 getBoundingClientRect」。那是讀寫交錯，
     每一次讀取都強制瀏覽器把**整份文件**重新排版一次，而候選點有 24（貼身）到
     49 個（格狀）——一個傷害數字最多 49 輪重排，每幀最多 6 個視覺事件。

     重排的成本取決於文件多大，不是浮字多大：後期背包把上千個格子掛在版面樹上時，
     這裡就會把主執行緒整個吃掉，玩家看到的就是「戰鬥中按鈕要等一秒」，
     而清空背包後同一段程式碼卻很順——這正是回報的現象。

     .float-txt 是 white-space: nowrap 的絕對定位元素（css/style.css），
     寬高與 left/top 無關，換位置只是平移。所以只要量一次，其餘候選點的矩形
     直接由圖層矩形與百分比算出來，結果與逐個量測完全相同（不是近似）。 */
  sp.style.left = candidates[0].left + '%';
  sp.style.top = candidates[0].top + '%';
  sp.style.marginTop = '0px';
  var baseRect = sp.getBoundingClientRect();
  var floatW = baseRect.width, floatH = baseRect.height;
  // 量測期間 transform 固定是 translate(-50%, 0)，所以水平以候選點為中心
  var rectForCandidate = function (c) {
    var cx = lr.left + c.left / 100 * lr.width;
    var cy = lr.top + c.top / 100 * lr.height;
    return { left: cx - floatW / 2, right: cx + floatW / 2, top: cy, bottom: cy + floatH };
  };

  var best = null;
  var bestOverlap = Infinity;
  for (var pi = 0; pi < candidates.length; pi++) {
    var candidate = candidates[pi];
    var candidateRect = rectForCandidate(candidate);
    var overlap = 0;
    for (var ri = 0; ri < existingRects.length; ri++) {
      var occupied = existingRects[ri];
      var horizontal = Math.max(0, Math.min(candidateRect.right, occupied.right + 4) -
        Math.max(candidateRect.left, occupied.left - 4));
      var vertical = Math.max(0, Math.min(candidateRect.bottom, occupied.bottom + 4) -
        Math.max(candidateRect.top, occupied.top - 4));
      overlap += horizontal * vertical;
    }
    if (overlap < bestOverlap) {
      bestOverlap = overlap;
      best = candidate;
    }
    if (overlap === 0) break;
  }
  if (best) {
    sp.style.left = best.left + '%';
    sp.style.top = best.top + '%';
    sp.style.marginTop = '0px';
    // 允許浮字跨出敵人卡片，但不要讓長數字超出整個戰鬥容器或視窗邊界。
    // 位置同樣用算的：clipRect 在函式開頭就讀好了，這裡不再讀 DOM。
    if (clipRect && clipRect.width > 0) {
      var placedRect = rectForCandidate(best);
      var shift = 0;
      if (placedRect.left < clipRect.left) shift = clipRect.left - placedRect.left;
      if (placedRect.right > clipRect.right) shift = clipRect.right - placedRect.right;
      if (shift) {
        var currentLeft = parseFloat(sp.style.left) || 0;
        sp.style.left = (currentLeft + shift / lr.width * 100) + '%';
      }
    }
  }
  sp.style.animation = oldAnimation;
  sp.style.transform = oldTransform;
}

function placeEnemyDamageFloat(sp, layer) {
  if (!ENEMY_FLOAT_LAYOUT_ENABLED) return;
  /* 新節點已先 append，計數包含自己；超過門檻時直接使用 floatText
     設定的初始位置，避免進入 48 個候選點 × 既有文字的同步 layout 迴圈。 */
  if (enemyDamageFloatActiveCount(layer) > ENEMY_FLOAT_LAYOUT_LOAD_LIMIT) return;
  placeFloatAvoidingOverlap(sp, layer, '.float-txt.enemy-hit-float', 28, 44, undefined, undefined, arguments[2]);
}

function placePlayerRecoveryFloat(sp, layer) {
  // 舊名稱保留給測試與相容呼叫；回復事件現在統一放在玩家上方藍色區域。
  placeFloatAvoidingOverlap(sp, layer, '.float-txt.player-benefit', 6, 28, 4, 8);
}

function placePlayerDamageFloat(sp, layer) {
  // 承傷數字集中在角色身體／血條附近，但每次仍在紅色區域內隨機落點。
  placeFloatAvoidingOverlap(sp, layer, '.float-txt.player-damage', 42, 32, 4, 9);
}

function placePlayerBenefitFloat(sp, layer) {
  // 有益數字在角色頭頂的藍色區域隨機排列，避免蓋住角色本體。
  placeFloatAvoidingOverlap(sp, layer, '.float-txt.player-benefit', 6, 28, 4, 8);
}

function floatText(elId, text, cls, damageValue, ent, battleSnapshot, delayMs) {
  if (typeof uiRenderingSuspended === 'function' && uiRenderingSuspended()) {
    rememberBackgroundEnemyFloat(elId, text, cls, damageValue);
    return;
  }
  /* Canvas 戰鬥模式：戰場目標（pv-float / mv-float-N，封魔塔的 tp-float / tb-float）的飄字
     交給 PixiJS 渲染器，延遲與合併都在那邊處理；?canvas=0 時才走下面的 DOM 路徑。
     放在暫停偵測之後：背景分頁仍走「只記最新」的既有路徑，回前景時再經這裡轉交。 */
  /* 塔戰的「BOSS 身上的 MISS」其實是我方閃過了 BOSS 的攻擊：改寫成我方的閃避字。
     放在 Canvas 分流之前——封魔塔改畫在 Canvas 戰場後，這則字也走渲染器。 */
  if (text === 'MISS' && cls === 'miss' && isTowerBossFloatId(elId)) {
    elId = 'tp-float';
    text = STR(500);
    cls = 'player-event dodge defend';
  }
  if (typeof BattleRenderer !== 'undefined' && BattleRenderer.wantsFloat(elId)) {
    BattleRenderer.onFloat({ elId: elId, text: text, cls: cls, damageValue: damageValue, delayMs: delayMs });
    return;
  }
  /* 顯示延遲（協議 v11）：讓數字對齊「打到人」那一刻——投射物要飛、多段技一段一段打，
     但模擬層是一瞬間把整段結算完的。純顯示時序，戰鬥結果早就定了。
     延遲期間敵人可能已死，但卡片還會留 FIELD_ENEMY_DEATH_CLEAR_DELAY（2.1 秒）才移除，
     遠長於這裡的延遲；真的來不及也只是走 queuePendingEnemyFloat 的既有路徑。 */
  var delayedEnemyHitFloat = elId && elId.indexOf('mv-float-') === 0 && isEnemyHitFloat(elId, cls);
  if (delayMs > 0) {
    UI_GAME_TIMING.setTimeout(function () {
      if (delayedEnemyHitFloat && !enemyFloatTargetStillTracked(elId, ent, battleSnapshot)) return;
      floatText(elId, text, cls, damageValue, ent, battleSnapshot, 0);
    }, delayMs);
    return;
  }
  var enemyHitFloat = isEnemyHitFloat(elId, cls);
  if (enemyHitFloat && !enemyFloatTargetStillTracked(elId, ent, battleSnapshot)) return;
  var targetLayer = $id(elId);
  if (enemyHitFloat && elId && elId.indexOf('mv-float-') === 0) {
    var targetState = enemyFloatTargetState(elId, ent, battleSnapshot);
    if (targetState === 'stale') return;
    if (targetState !== 'ready') {
      queuePendingEnemyFloat(elId, text, cls, damageValue, ent);
      return;
    }
  }
  // 敵方傷害字從建立起就掛在敵方戰鬥容器的持久層，不再掛在會隨死亡
  // 卡片重建的 enemy-card 內。targetLayer 僅用來把數字定位在原目標附近。
  var useRetainedEnemyLayer = enemyHitFloat && elId && elId.indexOf('mv-float-') === 0;
  var layer = useRetainedEnemyLayer ? ($id('mv-float-retained') || targetLayer) : targetLayer;
  if (!floatLayerAttached(layer)) {
    queuePendingEnemyFloat(elId, text, cls, damageValue, ent);
    return;
  } // 新敵人尚未完成畫面建立時，先保留傷害字
  if (text === 'MISS' && cls && cls.indexOf('enemy-dodge') >= 0 && isTowerBossFloatId(elId)) {
    var now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    var lastMissAt = parseFloat(layer.getAttribute('data-last-miss-at') || '-9999');
    if (now - lastMissAt < 300) return;
    layer.setAttribute('data-last-miss-at', String(now));
  }
  // Each float has its own removal timer. Do not enforce a fixed node cap by
  // deleting an active number: rapid multi-hit attacks must remain visible.
  // 不因數量或 opacity 主動清理任何數字；每個節點只由自己的自然淡出
  // 計時器移除，避免大量死亡時一次掃描造成畫面與動畫不同步。
  if (enemyHitFloat) animatePendingEnemyKill(ent, elId, cls, battleSnapshot);
  var playerStyleClass = playerFloatStyleClass(elId, text, cls);
  var isPlayerDamage = playerStyleClass === 'player-damage';

  // 數字/戰鬥飄字關閉時：不建立任何飄字 DOM 節點
  if (!isDamageNumbersEnabled()) {
    return;
  }

  var damageInfo = enemyHitFloat ? enemyDamageFloatInfo(text, damageValue) : null;
  var damageKey = damageInfo ? enemyDamageFloatKey(cls) : '';
  var damageGroupId = damageInfo ? enemyDamageFloatGroupId(cls) : '';
  var recoveryInfo = playerRecoveryFloatInfo(elId, cls, text, damageValue);
  var recoveryKey = recoveryInfo ? recoveryInfo.key : '';
  if (damageKey) {
    var damageMergeLimit = enemyDamageFloatMergeLimitForLayer(battleSnapshot, layer);
    if (damageGroupId) damageMergeLimit = Infinity;
    if (damageMergeLimit > 0) {
      var damageFloats = layer.querySelectorAll('.float-txt.enemy-hit-float');
      for (var di = damageFloats.length - 1; di >= 0; di--) {
        var existing = damageFloats[di];
        if (existing._enemyFloatTargetId !== elId || existing._damageFloatKey !== damageKey || existing._damageFloatHits >= damageMergeLimit) continue;
        existing._damageFloatTotal += damageValue;
        existing._damageFloatHits++;
        existing._enemyFloatCreatedAt = Date.now();
        existing.textContent = existing._damageFloatPrefix + fmt(existing._damageFloatTotal);
        scheduleFloatTextRemoval(existing, enemyDamageFloatLifetimeMs(existing));
        return;
      }
    }
  }
  if (recoveryKey) {
    var recoveryFloats = layer.querySelectorAll('.float-txt.player-recovery-float');
    for (var ri = recoveryFloats.length - 1; ri >= 0; ri--) {
      var recoveryExisting = recoveryFloats[ri];
      if (recoveryExisting._recoveryFloatKey !== recoveryKey || recoveryExisting._recoveryFloatHits >= PLAYER_RECOVERY_FLOAT_MAX_HITS) continue;
      recoveryExisting._recoveryFloatTotal += damageValue;
      recoveryExisting._recoveryFloatHits++;
      recoveryExisting.textContent = recoveryExisting._recoveryFloatPrefix + fmt(recoveryExisting._recoveryFloatTotal);
      scheduleFloatTextRemoval(recoveryExisting, FLOAT_TEXT_LIFETIME_MS);
      return;
    }
  }
  /* 容器幾何先讀（見 floatClipGeometry）：一旦浮字掛進 DOM，之後任何一次讀取
     都是強制重排。這裡先讀完，後面就只剩 sp.offsetWidth 需要現場量。 */
  var clipPanel = layer.closest ? layer.closest('.combatant') : null;
  var clipGeometry = (clipPanel && !enemyHitFloat) ? floatClipGeometry(layer, clipPanel) : null;

  var sp = document.createElement('span');
  var enemyStyleClass = enemyHitFloat ? enemyDamageFloatStyleClass(cls) : '';
  sp.className = 'float-txt ' + (cls || '') +
    (enemyStyleClass ? ' ' + enemyStyleClass : '') +
    (playerStyleClass ? ' ' + playerStyleClass : '');
  if (enemyHitFloat) sp.className += ' enemy-hit-float';
  sp.textContent = text;
  var isPlayerBenefit = playerStyleClass === 'player-benefit';
  var isSkillCastFloat = playerStyleClass === 'skill-cast-float';
  var isSkillCastTotalFloat = isSkillCastFloat && String(cls || '').indexOf('skill-cast-total') >= 0;
  var pct = enemyHitFloat ? 8 + Math.random() * 84 :
    (isSkillCastFloat ? 50 : 15 + Math.random() * 70);
  sp.style.left = pct + '%';
  if (enemyHitFloat) sp.style.top = (28 + Math.random() * 44) + '%';
  else if (isPlayerDamage) sp.style.top = (42 + Math.random() * 32) + '%';
  else if (isPlayerBenefit) sp.style.top = (6 + Math.random() * 28) + '%';
  else if (isSkillCastFloat) sp.style.top = '50%';
  sp.style.marginTop = (enemyHitFloat ? (Math.random() * 24 - 12) :
    (isSkillCastFloat ? 0 : Math.random() * 30 - 15)) + 'px';
  if (damageKey) {
    sp.className += ' damage-aggregate';
    sp._enemyFloatTargetId = elId;
    sp._damageFloatKey = damageKey;
    sp._damageFloatTotal = damageValue;
    sp._damageFloatHits = 1;
    sp._damageFloatPrefix = damageInfo.prefix;
    sp._enemyFloatCreatedAt = Date.now();
  }
  if (recoveryKey) {
    sp.className += ' player-recovery-float player-recovery-aggregate';
    sp._recoveryFloatKey = recoveryKey;
    sp._recoveryFloatTotal = damageValue;
    sp._recoveryFloatHits = 1;
    sp._recoveryFloatPrefix = recoveryInfo.prefix;
  }
  layer.appendChild(sp);
  if (enemyHitFloat) placeEnemyDamageFloat(sp, layer, targetLayer);
  if (isPlayerDamage) placePlayerDamageFloat(sp, layer);
  else if (isPlayerBenefit) placePlayerBenefitFloat(sp, layer);
  // 敵方傷害浮字允許超出敵方框線；玩家事件與其他浮字仍維持在面板範圍內。
  if (clipGeometry && clipGeometry.width > 0) {
    var w = floatTextWidth(sp);   // 這串文字有多寬（同 class 同文字只量一次）
    var centerX = clipGeometry.left + clipGeometry.width * pct / 100;
    var minC = clipGeometry.clipLeft + w / 2 + 1;
    var maxC = clipGeometry.clipRight - w / 2 - 1;
    if (maxC < minC) { minC = maxC = (clipGeometry.clipLeft + clipGeometry.clipRight) / 2; } // 面板比字窄時置中
    var clamped = Math.min(maxC, Math.max(minC, centerX));
    if (Math.abs(clamped - centerX) > 0.5) {
      sp.style.left = ((clamped - clipGeometry.left) / clipGeometry.width * 100) + '%';
    }
  }
  if (isSkillCastTotalFloat) {
    scheduleFloatTextRemoval(sp, SKILL_CAST_TOTAL_FLOAT_LIFETIME_MS);
  } else {
    scheduleFloatTextRemoval(sp, enemyDamageFloatLifetimeMs(sp));
  }
}

/* ---- 分頁 ---- */
function markTabDirty(name) {
  if (name === 'equip') {
    UI.dirty.equip = true;
    UI.dirty.inv = true;
  } else if (name === 'newforge') {
    UI.dirty.newforge = true;
    UI.dirty.factory = true;
  } else if (name === 'forge') UI.dirty.forge = true;
  else if (name === 'tower') UI.dirty.tower = true;
  else if (name === 'gems' || name === 'runes') UI.dirty.gems = true;
  else if (name === 'skills') UI.dirty.skills = true;
  else if (name === 'talents') UI.dirty.talents = true;
}

function switchTab(name) {
  if (name !== 'char') stopAttributeHold();
  if (name !== 'forge') closeForgeStonePicker();
  if (name !== 'forge') closeForgeEnchantMenu();
  if (name === 'settings' && typeof GameMenu !== 'undefined') { GameMenu.openSettings(); return; }
  if (name === 'talents') {
    var talentSnapshot = uiTalentPanelSnapshot();
    if (!talentSnapshot || talentViewReincarnations(talentSnapshot) < TALENT_UNLOCK_REINCARNATION) name = 'equip';
  }
  if (name === 'gems' && UI.tab !== 'gems' && UI.gemBrowse && UI.gemBrowse.tool === 'resonance' && typeof gresResetSelection === 'function') gresResetSelection();
  if (name !== UI.tab) {
    hideTooltip();
    UI.pendingItemTooltip = UI.hoveredItemTooltip = null;
    stopInventoryScroll($id('inventory-grid'));
    UI.inventoryEntryTab = name === 'equip' || name === 'forge' ? name : null;
    UI.gemsEntryPending = name === 'gems';
  }
  UI.tab = name;
  mountInventoryBox(name === 'forge');
  uiInvalidateFloatLayout();   // 切分頁會改變版面，浮字幾何快取要作廢
  syncVfxQualityForTab();
  refreshUiPanelSubscriptions();
  markTabDirty(name);
  var activeTabButton = document.querySelector('.tab-btn.active');
  var nextTabButton = document.querySelector('.tab-btn[data-tab="' + name + '"]');
  if (activeTabButton && activeTabButton !== nextTabButton) activeTabButton.classList.remove('active');
  if (nextTabButton) nextTabButton.classList.add('active');
  var activeTabSection = document.querySelector('.tab.active');
  var nextTabSection = document.getElementById('tab-' + name);
  if (activeTabSection && activeTabSection !== nextTabSection) activeTabSection.classList.remove('active');
  if (nextTabSection) nextTabSection.classList.add('active');
  if (typeof QuestGuide !== 'undefined') QuestGuide.refresh();
  scheduleVisibleUiPanelRefresh(false);
  if (name !== 'settings') UI.saveNoticeId = null;
  // 熔爐改版公告：玩家切到熔爐分頁後停止頁籤閃爍
  if (name === 'newforge') {
    markNewForgeTabSeenIfNeeded();
  }
  if (name === 'settings') refreshSettingsPanel();
  if (name === 'tower') {
    UI._scrollTower = true;
    var merchantHeader = uiHeaderPanelSnapshot();
    if (merchantHeader) updateMerchantEntry(merchantHeader.player);
  }
}

function refreshSettingsPanel() {
    if (typeof scanManualMetadataV2 === 'function' && typeof _saveDir !== 'undefined' && _saveDir) {
      scanManualMetadataV2().then(function () {
        renderSaveList();
        refreshSaveFolderFilesV2();
      }).catch(function () {
        renderSaveList();
        refreshSaveFolderFilesV2();
      });
    } else {
      renderSaveList();
      refreshSaveFolderFilesV2();
    }
}

/* 各品質未開寶箱持有總數；只讀常駐header快照，離開熔爐頁仍可更新。 */
function updateForgeChestBadge(player) {
  var badge = $id('forge-chest-badge');
  if (!badge) return;
  var store = (player && player.chests) || {};
  var total = 0;
  CHESTS.forEach(function (def) { total += chestEntry(def, store[def.id]).n; });
  setTextIfChanged(badge, total >= 1000 ? STR(2583) : String(total));
  setAttrIfChanged(badge, 'aria-label', STR(2584, fmtFull(total)));
  badge.hidden = total === 0;
}

// 沿用新增按鈕的數量上限；header轉生資料與啟動時請求的熔爐快照皆可觸發更新。
function updateForgeAddBadge() {
  var badge = $id('forge-add-badge');
  if (!badge) return;
  var snapshot = peekUiPanelData('newforge');
  var header = peekUiPanelData('header');
  var nf = snapshot && snapshot.newForge;
  var player = header && header.player;
  var allowed = player && newForgeMaxFurnaces(Math.max(0, Math.floor(Number(player.reincarnations) || 0)));
  badge.hidden = !(nf && Array.isArray(nf.furnaces) && player && nf.furnaces.length < allowed);
}

/* ---- 熔爐改版公告：頁籤閃爍＋一次性彈窗（合併版遷移，migrateSave 設旗標） ---- */
function updateForgeTabGlow() {
  var btn = document.querySelector('.tab-btn[data-tab="newforge"]');
  if (!btn) return;
  var snapshot = peekUiPanelData('newforge');
  var nf = snapshot && snapshot.newForge;
  btn.classList.toggle('nf-glow', !!(nf && nf.tabSeen === false));
}
function showForgeRebuildNotice() {
  var snapshot = peekUiPanelData('newforge');
  var nf = snapshot && snapshot.newForge;
  if (!nf || nf.noticeShown !== false) return;
  var modal = $id('forge-rebuild-modal');
  if (!modal) return;
  modal.style.display = 'flex';
  updateForgeTabGlow();
}

function markNewForgeTabSeenIfNeeded() {
  if (UI.tab !== 'newforge') return;
  var snapshot = uiNewForgePanelSnapshot();
  var nf = snapshot && snapshot.newForge;
  if (!nf || nf.tabSeen !== false || isUiCommandPending(nodePendingKey('newforge-tab'))) return;
  sendUiCommand('newforge.markTabSeen', {}, {
    keys: [nodePendingKey('newforge-tab')],
    panels: ['newforge']
  }).catch(function (error) {
    reportUiCommandFailure(STR(1420), error, ['newforge']);
  });
}

function updateTalentTabVisibility() {
  var btn = document.querySelector('.tab-btn[data-tab="talents"]');
  if (!btn) return;
  var snapshot = uiTalentPanelSnapshot();
  if (!snapshot) return;
  var talentHeader = uiHeaderPanelSnapshot();
  var unlocked = progressReached(talentHeader && talentHeader.player && talentHeader.player.level,
    talentViewReincarnations(snapshot), TALENT_UNLOCK_LEVEL, TALENT_UNLOCK_REINCARNATION);
  btn.style.display = unlocked ? '' : 'none';
  setAttrIfChanged(btn, 'aria-hidden', unlocked ? 'false' : 'true');
  if (!unlocked && UI.tab === 'talents') switchTab('equip');
}

/* ---- 存檔記錄列表（設定分頁） ---- */
function saveTimeStr(ts) {
  var t = new Date(ts);
  return t.getFullYear() + '/' + pad2(t.getMonth() + 1) + '/' + pad2(t.getDate()) + ' ' +
    pad2(t.getHours()) + ':' + pad2(t.getMinutes()) + ':' + pad2(t.getSeconds());
}

function saveFileSizeStr(size) {
  if (size >= 1024 * 1024) return (size / (1024 * 1024)).toFixed(1) + ' MB';
  if (size >= 1024) return Math.round(size / 1024) + ' KB';
  return size + ' B';
}

function renderSaveFolderFilesV2(files) {
  var box = $id('save-folder-files');
  var listBox = $id('save-folder-files-list');
  if (!box || !listBox) return;
  box.hidden = false;
  if (!files || !files.length) {
    listBox.innerHTML = '<div class="hint">' + STR(2041) + '</div>';
    return;
  }
  listBox.innerHTML = files.map(function (f) {
    return '<div class="save-folder-file-row"><span class="save-folder-file-name" title="' + esc(f.name) + '">' + esc(f.name) +
      '</span><span class="save-folder-file-size">' + saveFileSizeStr(f.size) + '</span><span class="save-folder-file-time">' + saveTimeStr(f.lastModified) + '</span></div>';
  }).join('');
}

function refreshSaveFolderFilesV2(files) {
  if (files !== undefined) {
    renderSaveFolderFilesV2(files);
    return Promise.resolve(files);
  }
  var box = $id('save-folder-files');
  if (!box) return Promise.resolve([]);
  if (typeof listSaveFolderFilesV2 !== 'function' || typeof _saveDir === 'undefined' || !_saveDir) {
    box.hidden = true;
    return Promise.resolve([]);
  }
  return listSaveFolderFilesV2().then(function (freshFiles) {
    renderSaveFolderFilesV2(freshFiles);
    return freshFiles;
  }).catch(function () {
    box.hidden = true;
    return [];
  });
}

function rescanSaveFolderView(showMessage) {
  var messageBox = $id('save-msg');
  if (typeof _saveDir === 'undefined' || !_saveDir) {
    if (showMessage) {
      var hint = STR(2042);
      if (messageBox) messageBox.textContent = hint;
      blog(hint, 'warn');
    }
    return Promise.resolve([]);
  }
  if (showMessage && messageBox) messageBox.textContent = STR(2043);
  var scan = typeof scanManualMetadataV2 === 'function'
    ? scanManualMetadataV2()
    : Promise.resolve();
  return Promise.resolve(scan).then(function () {
    renderSaveList();
    return refreshSaveFolderFilesV2();
  }).then(function (files) {
    if (showMessage) {
      var text = STR(2044, _saveDir.name, files.length);
      if (messageBox) messageBox.textContent = text;
      blog(text, 'good');
    }
    return files;
  }).catch(function (error) {
    if (showMessage) {
      var reason = error && error.message ? error.message : String(error || '無法讀取資料夾');
      var text = STR(2045, reason);
      if (messageBox) messageBox.textContent = text;
      blog(text, 'warn');
    }
    return [];
  });
}

function renderSaveList() {
  var box = $id('save-list');
  if (!box) return;
  var atStart = typeof StartMenu !== 'undefined' && StartMenu.isActive();
  var auto = atStart ? StartMenu.autoRecord() : autoSaveMetaV2();
  var curRun = auto && auto.runId || 1;
  var list = (auto ? [auto] : []).concat(saveIndex().slice().sort(function (a, b) { return b.savedAt - a.savedAt; }).slice(0, 10));
  box.innerHTML = list.map(function (r) {
    var cur = r.kind === 'auto' && r.runId === curRun;
    var newNotice = UI.saveNoticeId === r.id ? '<div class="save-new-notice">' + STR(2046) + '</div>' : '';
    return '<div class="save-row' + (r.kind === 'auto' ? ' auto' : '') + '"><div class="save-info"><div class="save-name">' + saveRecName(r) + (cur ? ' ' + STR(2050) : '') + '</div><div class="save-file">' + esc(r.fname) + '　<span class="save-time">' + saveTimeStr(r.savedAt) + '</span></div><div class="save-meta">' + STR(2047, r.level, (ZONES[r.zone] ? ZONES[r.zone].emoji + ZONES[r.zone].name : ''), r.stage, (r.runId || 1)) + '</div>' + newNotice + '</div><div style="display:flex; gap:8px;"><button class="btn sm" data-load-save="' + r.id + '">' + STR(2048) + '</button><button class="btn sm" style="color:var(--danger, #f87171); border-color:var(--danger, #f87171);" data-del-save="' + r.id + '">' + STR(2049) + '</button></div></div>';
  }).join('');
}


/* ---- 頂部資源 / 屬性 ---- */
function applyReincarnationTitleClass(el, count) {
  if (!el) return;
  for (var i = 0; i <= REINCARNATION_MAX; i++) el.classList.remove('reinc-title-' + i);
  var c = Math.max(0, Math.min(Number(count) || 0, REINCARNATION_MAX));
  el.classList.add('reinc-title-' + c);
}

// 已核准0～6轉頭像；尚未繪製的階段沿用原頭圖。
var CHARACTER_PORTRAITS = [
  'images/ui/hero-portraits/rebirth-0.webp',
  'images/ui/hero-portraits/rebirth-1.webp',
  'images/ui/hero-portraits/rebirth-2.webp',
  'images/ui/hero-portraits/rebirth-3.webp',
  'images/ui/hero-portraits/rebirth-4.webp',
  'images/ui/hero-portraits/rebirth-5.webp',
  'images/ui/hero-portraits/rebirth-6.webp'
];
function updateCharacterPortrait(reincarnations) {
  var src = CHARACTER_PORTRAITS[reincarnations] || 'images/icon_avatar.png';
  setAttrIfChanged($id('rail-portrait'), 'src', src);
  setAttrIfChanged($id('char-portrait'), 'src', src);
}

function renderHeader() {
  var headerSnapshot = uiHeaderPanelSnapshot();
  if (!headerSnapshot || !headerSnapshot.player || !headerSnapshot.stats) return;
  var p = headerSnapshot.player;
  var st = headerSnapshot.stats;
  updateTalentTabVisibility();
  function updateResourceTip(id, title, desc) {
    var valueEl = $id(id);
    if (!valueEl || !valueEl.parentNode) return;
    // 資源數字每拍都在算，但提示文字多半沒變（只有數量真的變動時才不同）
    setAttrIfChanged(valueEl.parentNode, 'data-tt-title', title);
    setAttrIfChanged(valueEl.parentNode, 'data-tt-desc', desc);
    removeAttrIfPresent(valueEl.parentNode, 'title');
  }
  updateResourceTip('r-gold', STR(105), STR(116, fmtFull(p.gold)));
  updateResourceTip('r-scrap', STR(98), STR(116, fmtFull(p.scrap)));
  updateResourceTip('r-essence', STR(99), STR(116, fmtFull(p.essence)));
  updateResourceTip('r-dust', STR(100), STR(117, fmtFull(p.dust || 0)));
  updateResourceTip('r-ancient-essence', STR(13), STR(118, fmtFull(p.ancientEssence || 0)));
  updateResourceTip('r-soul-origin', STR(101), STR(119, fmtFull(p.soulOrigin || 0)));
  updateResourceTip('r-demon-seed', STR(120), STR(121, fmtFull(p.demonSeed || 0)));
  // 每拍都會寫，但除了金幣以外多半整段時間都沒變；setTextIfChanged 讓沒變的不進重繪佇列
  setTextIfChanged($id('r-gold'), fmt(p.gold));
  setTextIfChanged($id('r-scrap'), fmt(p.scrap));
  setTextIfChanged($id('r-essence'), fmt(p.essence));
  setTextIfChanged($id('r-dust'), fmt(p.dust || 0));
  setTextIfChanged($id('r-ancient-essence'), fmt(p.ancientEssence || 0));
  setTextIfChanged($id('r-soul-origin'), fmt(p.soulOrigin || 0));
  setTextIfChanged($id('r-demon-seed'), fmt(p.demonSeed || 0));
  // 神鑄頁籤：達到開放等級才顯示
  var forgeTabBtn = document.querySelector('.tab-btn[data-tab="forge"]');
  var forgeSnapshot = peekUiPanelData('forge');
  var forgeUnlockedView = !!(forgeSnapshot && forgeSnapshot.forge && forgeSnapshot.forge.unlocked) ||
    progressReached(p.level, p.reincarnations, FORGE_UNLOCK_LEVEL, FORGE_UNLOCK_REINCARNATION);
  if (forgeTabBtn) forgeTabBtn.style.display = forgeUnlockedView ? '' : 'none';
  // 基本材料常駐；神性之石與太古精華依目前數量顯示，其餘沿用首次取得紀錄。
  var shownRes = p.shownRes || {};
  var resVisMap = [
    { id: 'r-gold', visible: true },
    { id: 'r-scrap', visible: true },
    { id: 'r-essence', visible: true },
    { id: 'r-dust', visible: (p.dust || 0) > 0 },
    { id: 'r-ancient-essence', visible: (p.ancientEssence || 0) > 0 },
    { id: 'r-soul-origin', visible: !!shownRes['r-soul-origin'] },
    { id: 'r-demon-seed', visible: !!shownRes['r-demon-seed'] }
  ];
  resVisMap.forEach(function (item) {
    var el = $id(item.id);
    if (!el || !el.parentNode) return;
    el.parentNode.style.display = item.visible ? '' : 'none';
  });

  renderBattleResourceOrbs();
  refreshOpenResourceTooltip();

  $id('toggle-compare').checked = !!(headerSnapshot.settings && headerSnapshot.settings.compareEq);
  var autoEquipToggle = $id('toggle-autoequip');
  if (autoEquipToggle) autoEquipToggle.checked = !!headerSnapshot.autoEquip;
  // 等級三處每拍重寫，但只有升級時才會變
  var levelText = 'Lv.' + p.level;
  setTextIfChanged($id('p-level'), levelText);
  setTextIfChanged($id('rail-level'), levelText);   // 左側導覽列頂端的角色縮圖（屬性已收進「角色」分頁）
  setTextIfChanged($id('pv-level'), levelText);
  setTextIfChanged($id('tp-level'), levelText);
  var reinc = clamp(Math.floor(Number(p.reincarnations) || 0), 0, REINCARNATION_MAX);
  setTextIfChanged($id('rail-reincarnation'), STR(679, reinc));
  updateCharacterPortrait(reinc);
  var currentLevel = Math.max(0, Math.floor(Number(p.level) || 0));
  var canReincarnate = canReincarnateAt(currentLevel, reinc);
  var pointState = attributePointState(p);
  var reincarnationAlert = $id('char-reincarnation-alert');
  if (reincarnationAlert) {
    var alerts = [];
    if (canReincarnate) alerts.push(reinc >= 10 ? STR(125) : STR(126));
    if (pointState.available) alerts.push(STR(2634, fmtFull(pointState.available)));
    reincarnationAlert.hidden = !alerts.length;
    setAttrIfChanged(reincarnationAlert, 'aria-label', alerts.join(' '));
  }
  var reincarnationControls = $id('reincarnation-controls');
  if (reincarnationControls) {
    reincarnationControls.classList.toggle('is-visible', reinc > 0 || canReincarnate);
  }
  var rank = reincarnationRankName(reinc);
  var classEl = $id('p-class');
  if (classEl) { setTextIfChanged(classEl, rank); applyReincarnationTitleClass(classEl, reinc); }
  setTextIfChanged($id('p-reincarnation'), reinc >= 11
    ? STR(127, (reinc - 10))
    : STR(128, reinc));
  var pvName = $id('pv-name');
  var tpName = $id('tp-name');
  if (pvName) { setTextIfChanged(pvName, STR(129, rank)); applyReincarnationTitleClass(pvName, reinc); }
  if (tpName) { setTextIfChanged(tpName, STR(129, rank)); applyReincarnationTitleClass(tpName, reinc); }
  var reincBtn = $id('btn-reincarnate');
  if (reincBtn) {
    var isGodStage = reinc >= 10;
    reincBtn.classList.toggle('reincarnate-ready', canReincarnate);
    setTextIfChanged(reincBtn, isGodStage ? STR(130) : STR(131));
    setAttrIfChanged(reincBtn, 'data-tip', reinc >= REINCARNATION_MAX
      ? STR(132)
      : (canReincarnate ? (isGodStage ? STR(133) : STR(134)) : STR(135, REINCARNATION_LEVEL)));
    removeAttrIfPresent(reincBtn, 'title');
  }
  var need = uiHeaderXpMax(p);
  var isMaxedOut = p.level >= playerMaxLevel() && (reinc >= REINCARNATION_MAX || playerMaxLevel() < MAX_LEVEL);
  var xpFull = canReincarnate || isMaxedOut;
  var xpWidth = xpFull ? '100%' : (clamp(p.xp / need * 100, 0, 100) + '%');
  ['xp-fill', 'battle-xp-fill'].forEach(function (id) {
    var fill = $id(id);
    if (fill) fill.classList.toggle('reincarnate-ready', canReincarnate);
  });
  setStyleIfChanged($id('xp-fill'), 'width', xpWidth);
  var xpBar = $id('xp-bar');
  setAttrIfChanged(xpBar, 'data-tt-title', STR(136));
  var xpReadyDesc = reinc >= 10 ? STR(137) : STR(138);
  setAttrIfChanged(xpBar, 'data-tt-desc', isMaxedOut ? STR(139) : (canReincarnate ? xpReadyDesc : (STR(140, fmt(p.xp), fmt(need)))));
  removeAttrIfPresent(xpBar, 'title');
  var battleXp = $id('battle-xp-bar');
  var battleXpPct = xpFull ? 100 : clamp((Number(p.xp) || 0) / Math.max(1, need) * 100, 0, 100);
  setStyleIfChanged($id('battle-xp-fill'), 'width', battleXpPct + '%');
  setAttrIfChanged(battleXp, 'aria-valuenow', String(Math.round(battleXpPct)));
  setAttrIfChanged(battleXp, 'data-tt-desc', isMaxedOut ? STR(139) : (canReincarnate ? xpReadyDesc : (STR(141, p.level, fmtFull(p.xp), fmtFull(need)))));
  if (UI.tooltipAnchor === battleXp) refreshOpenStatTooltip();

  // 屬性面板顯示「檢視中」裝備套的預覽屬性（切頁即變，不需確定切換）；header 其他區塊維持穿著中數值
  renderAttrPanel(headerSnapshot.viewStats || st, headerSnapshot, pointState);

  // 更新側欄硬編碼的屬性
  if ($id('s-hp')) {
    $id('s-hp').textContent = fmt(st.hp);
    $id('s-atk').textContent = fmt(st.atk);
    $id('s-def').textContent = fmt(st.def);
    $id('s-aspd').textContent = fmt1(st.aspd);
    $id('s-crit').textContent = (st.critRate * 100).toFixed(1) + '%';
    $id('s-ls').textContent = (st.lifesteal * 100).toFixed(1) + '%';
    $id('s-hit').textContent = (st.hit * 100).toFixed(1) + '%';
    $id('s-loot').textContent = (st.loot * 100).toFixed(1) + '%';
  }
}


/* ---- 「角色」分頁的 50+ 屬性面板（分組摺疊；2026-10 由左側欄搬進分頁） ---- */
var _attrPanelBuilt = false;
var _charCoreBuilt = false;
var CHAR_CORE_STAT_NAMES = [STR(71), STR(410)];
var _charCoreRows = null;

function formatReductionPercentage(v, startDec) {
  var dec = startDec || 4;
  if (v >= 1) return '100%';
  if (v <= 0) return (0).toFixed(dec) + '%';
  var pct = v * 100;
  var s = pct.toFixed(dec);
  while (((parseFloat(s) >= 100 && v < 1) || /^99\.9+$/.test(s)) && dec < 15) {
    dec++;
    s = pct.toFixed(dec);
  }
  return s + '%';
}

function calculateCombatRatingSummary(st, headerSnapshot, battleSnapshot) {
  headerSnapshot = headerSnapshot || uiHeaderPanelSnapshot() || {};
  battleSnapshot = battleSnapshot || uiBattlePanelSnapshot() || {};
  st = st || headerSnapshot.viewStats || headerSnapshot.stats || {};
  var pEnt = combatPlayerOfBattleSnapshot(battleSnapshot);
  var isPreview = st !== headerSnapshot.stats && headerSnapshot.equipView !== headerSnapshot.equipActive;
  var rating = isPreview ? null : battleSnapshot.combatRating;
  var hp = (!isPreview && pEnt && typeof pEnt.hp === 'number') ? pEnt.hp : (st.hp || 0);
  var shield = (!isPreview && pEnt && typeof pEnt.shield === 'number') ? pEnt.shield : 0;

  // 輸出端物傷/魔傷計算（包含暴傷、總傷%、敵種加成與七系屬性加成）
  var critMult = ((rating ? rating.critDmg : st.critDmg) || 150) / 100;
  var totalDmgPct = (rating ? rating.totalDmgPct : st.totalDmgPct) || 0;
  var totalDmgMult = 1 + totalDmgPct / 100;
  var maxEnemyDmg = Math.max(st.normalDmg || 0, st.eliteDmg || 0, st.bossDmg || 0);
  var enemyDmgMult = 1 + maxEnemyDmg / 100;

  // 1. 第一種屬性加成：對屬性敵人傷害% (取全系最大值)
  var elemKeys = (typeof ELEMENTS !== 'undefined') ? ELEMENTS : ['fire', 'ice', 'lightning', 'poison', 'light', 'dark', 'earth'];
  var maxVsElem = 0;
  for (var i = 0; i < elemKeys.length; i++) {
    var k1 = elemKeys[i];
    var val1 = (st.dmgVsElem && typeof st.dmgVsElem[k1] === 'number')
      ? st.dmgVsElem[k1]
      : (Number(st['dmgVs' + k1.charAt(0).toUpperCase() + k1.slice(1)]) || 0);
    if (val1 > maxVsElem) maxVsElem = val1;
  }
  var vsElemMult = 1 + maxVsElem / 100;

  // 2. 第二種屬性加成：屬性傷害提升% (取全系最大值)
  var elemDmgUp = rating ? rating.elemDmgUp : st.elemDmgUp;
  var maxElemUp = 0;
  for (var j = 0; j < elemKeys.length; j++) {
    var k2 = elemKeys[j];
    var val2 = (elemDmgUp && typeof elemDmgUp[k2] === 'number')
      ? elemDmgUp[k2]
      : (Number(st['elemDmg' + k2.charAt(0).toUpperCase() + k2.slice(1)]) || 0);
    if (val2 > maxElemUp) maxElemUp = val2;
  }
  var elemUpMult = 1 + maxElemUp / 100;

  var atk = (rating ? rating.atk : st.atk) || 0;
  var matk = (rating ? rating.matk : st.matk) || 0;
  var physDmgVal = atk * critMult * totalDmgMult * enemyDmgMult * vsElemMult * elemUpMult;
  var magicDmgVal = matk * critMult * totalDmgMult * enemyDmgMult * vsElemMult * elemUpMult;
  var avgAtk = (physDmgVal + magicDmgVal) / 2;

  var attackerLevel = st.level || 1;
  var legacyDefMul = !rating && !isPreview && pEnt && typeof buffVal === 'function'
    ? 1 + buffVal(pEnt, 'defUp') / 100 : 1;
  var def = (rating ? rating.def : st.def * legacyDefMul) || 0;
  var mdef = (rating ? rating.mdef : st.mdef * legacyDefMul) || 0;

  // 各類減傷率
  // 與防禦屬性tips同樣使用固定常數 a 的比例減傷 def / (def + a)，不再依敵人等級估算。
  var rPhysDef = typeof defReduction === 'function' ? defReduction(def) : 0;
  var rMagicDef = typeof defReduction === 'function' ? defReduction(mdef) : 0;
  var rPhysRes = typeof physicalResistanceReduction === 'function' ? physicalResistanceReduction(st.pRes || 0, attackerLevel) : 0;
  var rMagicRes = typeof magicResistanceReduction === 'function' ? magicResistanceReduction(st.mRes || 0, attackerLevel) : 0;
  var dmgRedRaw = st.passives && st.passives.sanctuary ? st.passives.sanctuary : 0;
  var rSanctuary = dmgRedRaw && typeof GODFORGED_SANCTUARY_RED_CAP === 'number'
    ? clamp(dmgRedRaw, 0, GODFORGED_SANCTUARY_RED_CAP) / 100 : 0;
  var rGlobal = typeof globalDamageReduction === 'function' ? globalDamageReduction(st.globalDmgRed || 0) : 0;

  var rNormal = typeof enemyTypeDamageReduction === 'function' ? enemyTypeDamageReduction(st.normalDmgRed || 0, attackerLevel) : 0;
  var rElite = typeof enemyTypeDamageReduction === 'function' ? enemyTypeDamageReduction(st.eliteDmgRed || 0, attackerLevel) : 0;
  var rBoss = typeof enemyTypeDamageReduction === 'function' ? enemyTypeDamageReduction(st.bossDmgRed || 0, attackerLevel) : 0;
  var rTypeMax = Math.max(rNormal, rElite, rBoss);

  var typeMaxLabel = '';
  if (rTypeMax > 0) {
    if (rTypeMax === rBoss) typeMaxLabel = ' ' + STR(411);
    else if (rTypeMax === rElite) typeMaxLabel = ' ' + STR(412);
    else typeMaxLabel = ' ' + STR(413);
  }

  // 元素抗性減傷（全部元素取平均；除數跟著元素數走，加屬性不必回頭改分母）
  var elems = elemKeys;
  var elemRedSum = 0;
  var rTagged = 0;
  for (var ei = 0; ei < elems.length; ei++) {
    var resVal = (st.resist && st.resist[elems[ei]]) || 0;
    elemRedSum += typeof elementalResistanceReduction === 'function' ? elementalResistanceReduction(resVal, attackerLevel) : 0;
    var taggedRes = (st.resVsElem && st.resVsElem[elems[ei]]) || 0;
    if (taggedRes > 0 && typeof enemyTypeDamageReduction === 'function') {
      rTagged = Math.max(rTagged, enemyTypeDamageReduction(taggedRes, attackerLevel));
    }
  }
  var rElemAvg = elems.length ? elemRedSum / elems.length : 0;

  // 剩餘比例 (1 - 減傷)
  var sanctuaryPool = rating ? rating.sanctuaryPool : rSanctuary;
  var commonMult = rating && rating.invuln ? 0 :
    (1 - sanctuaryPool) * (rating ? rating.skillMultiplier : 1) * (1 - (rating && rating.fortify || 0)) *
    (1 - rGlobal) * (1 - rTypeMax) * (1 - rElemAvg) * (1 - rTagged);
  var physMult = (1 - rPhysDef) * (1 - rPhysRes) * commonMult;
  var magicMult = (1 - rMagicDef) * (1 - rMagicRes) * commonMult;

  var physAbsorb = physMult > 0 ? (hp + shield) / physMult : Infinity;
  var magicAbsorb = magicMult > 0 ? (hp + shield) / magicMult : Infinity;
  var avgToughness = (physAbsorb === Infinity || magicAbsorb === Infinity) ? Infinity : ((physAbsorb + magicAbsorb) / 2);

  return {
    st: st, rating: rating || {}, atk: atk, matk: matk, def: def, mdef: mdef, totalDmgPct: totalDmgPct,
    hp: hp,
    shield: shield,
    critMult: critMult,
    totalDmgMult: totalDmgMult,
    maxEnemyDmg: maxEnemyDmg,
    maxVsElem: maxVsElem,
    maxElemUp: maxElemUp,
    physDmgVal: physDmgVal,
    magicDmgVal: magicDmgVal,
    avgAtk: avgAtk,
    rPhysDef: rPhysDef,
    rMagicDef: rMagicDef,
    rPhysRes: rPhysRes,
    rMagicRes: rMagicRes,
    rSanctuary: rSanctuary,
    sanctuaryPool: sanctuaryPool,
    rGlobal: rGlobal,
    rTypeMax: rTypeMax,
    typeMaxLabel: typeMaxLabel,
    rElemAvg: rElemAvg,
    rTagged: rTagged,
    physAbsorb: physAbsorb,
    magicAbsorb: magicAbsorb,
    avgToughness: avgToughness
  };
}

function combatRatingFull(value) {
  return value === Infinity ? STR(420) : fmtFull(value);
}

function combatRatingRow(id, value, kind, suffix) {
  return combatRatingNamedRow(STR(id), value, kind, suffix);
}

function combatRatingNamedRow(name, value, kind, suffix) {
  if (!Number.isFinite(value) || value === 0) return '';
  var formatted = kind === 'reduction' ? formatReductionPercentage(value) :
    kind === 'percent' ? fmt1(value) + '%' : fmtFull(value);
  return '<span style="color:#ffd700">' + esc(name) + '：</span>' + formatted + (suffix || '') + '<br>';
}

function combatRatingOffenseRows(s, type) {
  var r = s.rating;
  var row = combatRatingRow;
  return (type !== 'magic' ? row(2599, s.atk) + row(2627, r.baseAtk ? (s.atk / r.baseAtk - 1) * 100 : 0, 'percent') : '') +
    (type !== 'physical' ? row(2600, s.matk) + row(2628, r.baseMatk ? (s.matk / r.baseMatk - 1) * 100 : 0, 'percent') : '') +
    row(2601, s.critMult * 100, 'percent') + row(2602, s.totalDmgPct, 'percent') +
    (r.rageBonus ? combatRatingNamedRow(SKILLS2.bloodrage.name, r.rageBonus, 'percent') : '') +
    (r.rockBonus ? combatRatingNamedRow(SKILLS2.rockarmor.tiers[5].name, r.rockBonus, 'percent') : '') +
    (r.frenzySkillBonus ? combatRatingNamedRow(SKILLS2.dualdance.tiers[5].name, r.frenzySkillBonus, 'percent') : '') +
    row(2603, s.maxEnemyDmg, 'percent') + row(2604, s.maxVsElem, 'percent') + row(2605, s.maxElemUp, 'percent');
}

function combatRatingDefenseRows(s, type) {
  var r = s.rating;
  var effects = r.reductions || {};
  var row = combatRatingRow;
  var defenseBonus = type === 'magic' ? (r.baseMdef ? s.mdef / r.baseMdef - 1 : 0)
    : (r.baseDef ? s.def / r.baseDef - 1 : 0);
  return row(2606, s.hp) + row(2607, s.shield) +
    (type !== 'magic' ? row(2608, s.rPhysDef, 'reduction') + row(2610, s.rPhysRes, 'reduction') : '') +
    (type !== 'physical' ? row(2609, s.rMagicDef, 'reduction') + row(2611, s.rMagicRes, 'reduction') : '') +
    row(2629, defenseBonus * 100, 'percent') +
    row(2612, s.rSanctuary, 'reduction') + row(2616, r.guard, 'reduction') + row(2617, r.lightShield, 'reduction') +
    (r.guard || r.lightShield ? row(2630, s.sanctuaryPool, 'reduction') : '') +
    row(2618, effects.earthguard, 'reduction') + row(2619, effects.rebirth, 'reduction') +
    row(2620, effects.rock, 'reduction') + row(2621, effects.adamant, 'reduction') +
    (effects.stormBarrier ? combatRatingNamedRow(statusDef('sgStormBarrier').name, effects.stormBarrier, 'reduction') : '') +
    (effects.stormGod ? combatRatingNamedRow(statusDef('sgStormGod').name, effects.stormGod, 'reduction') : '') +
    row(2622, effects.wind, 'reduction') +
    row(2623, r.rangedReduction, 'reduction') + row(2624, r.invuln ? 1 : 0, 'reduction') +
    (r.fortify ? combatRatingNamedRow(PASSIVE_POOL.fortify.name, r.fortify, 'reduction') : '') +
    (r.deferHitPct ? combatRatingNamedRow(PASSIVE_POOL.softenBlow.name, r.deferHitPct, 'percent') : '') +
    (r.manaShield ? combatRatingNamedRow(SKILLS2.earthguard.tiers[4].name, r.manaShield, 'reduction') : '') +
    row(2631, r.blockRate, 'percent') + row(2625, r.block, 'reduction') +
    row(2632, r.absDodge, 'percent') + row(2626, r.maxHitPct, 'percent') +
    row(2613, s.rGlobal, 'reduction') + row(2614, s.rElemAvg, 'reduction') +
    row(2615, s.rTypeMax, 'reduction', esc(s.typeMaxLabel)) + row(2633, s.rTagged, 'reduction');
}

function buildCharCoreTiles() {
  var box = $id('char-core');
  if (!box) return;
  box.innerHTML =
    '<div class="char-core-tile" id="char-core-atk" style="cursor: pointer;">' +
      '<span>' + STR(414) + '</span>' +
      '<b id="char-core-atk-val" data-core="0" style="color: #4ade80;">0</b>' +
    '</div>' +
    '<div class="char-core-tile" id="char-core-toughness" style="cursor: pointer;">' +
      '<span>' + STR(415) + '</span>' +
      '<b id="char-core-toughness-val" data-core="1" style="color: #4ade80;">0</b>' +
    '</div>';
  _charCoreBuilt = true;
}

function updateCharCoreSummary(st, headerSnapshot, battleSnapshot) {
  var atkEl = $id('char-core-atk-val');
  var toughnessEl = $id('char-core-toughness-val');
  if (!atkEl || !toughnessEl) return;

  var summary = calculateCombatRatingSummary(st, headerSnapshot, battleSnapshot);

  setTextIfChanged(atkEl, fmt(summary.avgAtk));
  var atkParent = $id('char-core-atk') || atkEl.parentNode;
  if (atkParent) {
    setAttrIfChanged(atkParent, 'data-tt-title', STR(416));
    var atkDesc = STR(417, combatRatingOffenseRows(summary), fmtFull(summary.physDmgVal), fmtFull(summary.magicDmgVal), fmtFull(summary.avgAtk));
    setAttrIfChanged(atkParent, 'data-tt-desc', atkDesc);
    removeAttrIfPresent(atkParent, 'title');
  }

  setTextIfChanged(toughnessEl, summary.avgToughness === Infinity ? '∞' : fmt(summary.avgToughness));
  var toughnessParent = $id('char-core-toughness') || toughnessEl.parentNode;
  if (toughnessParent) {
    setAttrIfChanged(toughnessParent, 'data-tt-title', STR(418));
    var toughnessDesc = STR(419, combatRatingDefenseRows(summary), combatRatingFull(summary.physAbsorb), combatRatingFull(summary.magicAbsorb), combatRatingFull(summary.avgToughness));
    setAttrIfChanged(toughnessParent, 'data-tt-desc', toughnessDesc);
    removeAttrIfPresent(toughnessParent, 'title');
  }
}

// 數值為 0／未啟用的屬性列（勾選「隱藏數值為 0 的屬性」時收起來）
function attrValueIsZero(html) {
  var text = String(html).replace(/<[^>]+>/g, '').trim();
  return text === '—' || /^\+?0(\.0+)?\s*(%|\/s|\/秒|次)?$/.test(text);
}

function initAttrHideZeroToggle() {
  var toggle = $id('attr-hide-zero');
  var panel = $id('attr-panel');
  var bar = $id('attr-hide-zero-bar');
  if (!toggle || !panel) return;
  // 內測專用：正式版玩家看不到這個開關，屬性永遠全部顯示（判斷方式與背包關鍵字篩選相同）
  if (!isInternalServer()) return;
  if (bar) bar.hidden = false;
  /* 預設全部顯示（與原本左側屬性欄一致）：前期角色大多數屬性都是 0，預設隱藏會被當成屬性不見了。
     舊鍵 idle-rpg.attrHideZero 當時預設為隱藏，改用新鍵讓所有人回到全部顯示。 */
  var hide = false;
  try { hide = localStorage.getItem('idle-rpg.attrHideZero.v2') === '1'; } catch (e) { }
  toggle.checked = hide;
  panel.classList.toggle('hide-zero', hide);
  toggle.addEventListener('change', function () {
    panel.classList.toggle('hide-zero', toggle.checked);
    try { localStorage.setItem('idle-rpg.attrHideZero.v2', toggle.checked ? '1' : '0'); } catch (e) { }
  });
}

function attributePointText(key, count) {
  var value = attributePointValue(key) * count;
  var text = value >= 1000 ? fmt(value) : String(Number(value.toPrecision(10)));
  return text + (AFFIX_POOL[key].pct ? '%' : '');
}

// game_parameters「屬性投點操作」。門檻採累計總額，與可用餘額分開。
var ATTRIBUTE_POINT_UI = {
  smallStep: 10, largeStep: 100, smallUnlock: 1000, largeUnlock: 10000,
  perSecond: 10, holdDelayMs: 400
};

function attributePointControls(key) {
  if (!key || !attributePointValue(key)) return '';
  var label = AFFIX_POOL[key].name;
  function button(delta, text, tip) {
    return '<button type="button" class="btn sm" data-point-delta="' + delta +
      '" aria-label="' + esc(tip) + '" title="' + esc(tip) + '">' + esc(text) + '</button>';
  }
  function addButton(step) {
    return button(step, step === 1 ? STR(2643) : STR(2645, step),
      STR(2637, label, attributePointText(key, step), step));
  }
  return '<div class="attr-points" data-point-key="' + esc(key) + '" hidden>' +
    button(0, STR(2641), STR(2635, label)) + button(-1, STR(2642), STR(2636, label)) +
    addButton(1) + addButton(ATTRIBUTE_POINT_UI.smallStep) + addButton(ATTRIBUTE_POINT_UI.largeStep) +
    '<output></output></div>';
}

function renderAttributePoints(panel, player, activeStats, points) {
  var balance = $id('attribute-points');
  if (!balance || !player) return;
  var locked = bossFightConfigLocked();
  var editing = balance.getAttribute('aria-expanded') === 'true';
  var total = attributePointBudget(player);
  var tier = total >= ATTRIBUTE_POINT_UI.largeUnlock ? 2 : total >= ATTRIBUTE_POINT_UI.smallUnlock ? 1 : 0;
  balance.hidden = false;
  balance.classList.toggle('has-unspent', points.available > 0);
  panel.classList.toggle('allocating', editing);
  setTextIfChanged(balance, STR(2634, fmtFull(points.available)));
  setAttrIfChanged(balance, 'title', STR(2638, attributePointsPerLevel(player.reincarnations || 0)));
  panel.pointControls.forEach(function (box) {
    var key = box.dataset.pointKey;
    var used = points.allocated[key] || 0;
    var hidden = !editing && !used;
    var capped = editing && attributePointRoom(key, activeStats) === 0;
    // 面板每秒更新多次。裝備變更只需重繪受上限影響的列，長按時只更新變動項。
    var disabled = locked || !points.available || capped;
    if (box.hidden === hidden && box.pointCount === used && box.pointLocked === locked &&
        box.pointDisabled === disabled && box.pointCapped === capped && box.pointTier === tier) return;
    box.pointTier = tier;
    box.pointCount = used;
    box.pointLocked = locked;
    box.pointDisabled = disabled;
    box.pointCapped = capped;
    if (box.hidden !== hidden) box.hidden = hidden;
    box.parentElement.classList.toggle('has-points', !hidden);
    if (hidden) return;
    var buttons = box.querySelectorAll('button');
    buttons[0].disabled = buttons[1].disabled = locked || !used;
    for (var i = 2; i < buttons.length; i++) {
      buttons[i].hidden = i > 2 + tier;
      buttons[i].disabled = disabled;
      setAttrIfChanged(buttons[i], 'title', capped
        ? STR(2644, AFFIX_POOL[key].name.replace(/%$/, '')) : buttons[i].getAttribute('aria-label'));
    }
    var output = box.querySelector('output');
    var gain = attributePointText(key, used);
    setTextIfChanged(output, used ? '+' + gain : '');
    setAttrIfChanged(output, 'title', used ? STR(2640, fmtFull(used), gain) : '');
  });
}

var attributeHold = null;
var attributeCommandSeq = 0;
function stopAttributeHold(event) {
  if (!attributeHold || (event && event.pointerId != null && event.pointerId !== attributeHold.pointerId)) return;
  clearTimeout(attributeHold.timer);
  attributeHold = null;
}

function sendAttributeDelta(key, delta, hold) {
  // 每次操作都要求新的角色快照，畫面逐次顯示實際扣點。
  sendUiCommand('player.adjustAttribute', { key: key, delta: delta }, {
    keys: ['attribute-' + (++attributeCommandSeq)], panels: ['header']
  }).then(function (result) {
    if (!hold || hold !== attributeHold) return;
    if (!result || typeof result !== 'object') { stopAttributeHold(); return; }
    if (delta > 0 && hold.previous === result.allocated) { stopAttributeHold(); return; }
    hold.previous = result.allocated;
    hold.waiting = false;
    if (!(delta > 0 ? result.available : result.allocated)) stopAttributeHold();
  }).catch(function (error) {
    if (hold && hold === attributeHold) stopAttributeHold();
    reportUiCommandFailure(STR(2639), error, ['header']);
  });
}

function repeatAttributeHold() {
  var h = attributeHold;
  if (!h) return;
  if (document.hidden || UI.tab !== 'char' || h.button.disabled || !h.button.getClientRects().length ||
      bossFightConfigLocked()) { stopAttributeHold(); return; }
  // 每拍只送一次按鈕本身的步長。慢幀跳過錯過的拍，不累積成一大筆。
  if (!h.waiting) {
    h.waiting = true;
    sendAttributeDelta(h.key, h.delta, h);
  }
  var now = performance.now();
  var interval = 1000 / ATTRIBUTE_POINT_UI.perSecond;
  h.nextAt += interval;
  if (h.nextAt <= now) h.nextAt = now + interval;
  h.timer = setTimeout(repeatAttributeHold, Math.ceil(h.nextAt - now));
}

function bindAttributePoints(panel) {
  if (panel.dataset.pointsBound) return;
  panel.dataset.pointsBound = '1';
  var balance = $id('attribute-points');
  balance.addEventListener('click', function () {
    var header = uiHeaderPanelSnapshot();
    if (!header || !header.player) return;
    stopAttributeHold();
    balance.setAttribute('aria-expanded', String(balance.getAttribute('aria-expanded') !== 'true'));
    renderAttributePoints(panel, header.player, header.stats, attributePointState(header.player));
  });
  panel.addEventListener('pointerdown', function (e) {
    var button = e.target.closest('[data-point-delta]');
    if (!button || e.button !== 0 || !e.isPrimary || button.disabled) return;
    var delta = Number(button.dataset.pointDelta);
    if (!delta) return;
    stopAttributeHold();
    var key = button.parentElement.dataset.pointKey;
    button.setPointerCapture(e.pointerId);
    var hold = attributeHold = {
      button: button, key: key, delta: delta, pointerId: e.pointerId, waiting: true,
      nextAt: performance.now() + ATTRIBUTE_POINT_UI.holdDelayMs,
      timer: setTimeout(repeatAttributeHold, ATTRIBUTE_POINT_UI.holdDelayMs)
    };
    sendAttributeDelta(key, delta, hold);
  });
  panel.addEventListener('click', function (e) {
    var button = e.target.closest('[data-point-delta]');
    if (!button || button.disabled) return;
    var delta = Number(button.dataset.pointDelta);
    // 實體指標的加減已在按下時送出，鍵盤啟動與重置走 click。
    if (!delta || !e.detail) sendAttributeDelta(button.parentElement.dataset.pointKey, delta);
  });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (event) {
    panel.addEventListener(event, stopAttributeHold);
  });
  window.addEventListener('blur', stopAttributeHold);
  document.addEventListener('visibilitychange', stopAttributeHold);
}

function renderAttrPanel(st, headerSnapshot, pointState) {
  var panel = $id('attr-panel');
  if (!panel) return;
  if (!_charCoreBuilt) buildCharCoreTiles();
  updateCharCoreSummary(st, headerSnapshot);
  if (!_attrPanelBuilt) {
    // 首次建立骨架（前兩組預設展開）
    var h = '<div id="attr-preview-note" class="attr-preview-note" hidden></div>';
    STAT_GROUPS.forEach(function (g, gi) {
      h += '<details class="attr-group"' + (gi < 2 ? ' open' : '') + '><summary>' + esc(g.title) + '<span class="attr-zero-count" data-zero-count="' + gi + '"></span></summary>';
      g.rows.forEach(function (row, ri) {
        if (typeof statPanelRowIsAllLocked === 'function' && statPanelRowIsAllLocked(row)) return;
        var descStr = typeof row[2] === 'function' ? row[2](st) : row[2];
        var tip = descStr ? ' data-tt-title="' + esc(row[0].replace(/<[^>]+>/g, '')) + '" data-tt-desc="' + esc(descStr) + '"' : '';
        h += '<div class="stat-row"' + tip + '><span>' + esc(row[0]) + '</span>' +
          attributePointControls(row[3]) + '<b data-attr="' + gi + '-' + ri + '"></b></div>';
      });
      h += '</details>';
    });
    panel.innerHTML = h;
    panel.pointControls = panel.querySelectorAll('[data-point-key]');
    bindAttributePoints(panel);
    _attrPanelBuilt = true;
  }
  renderAttributePoints(panel, headerSnapshot.player, headerSnapshot.stats, pointState);
  // 預覽提示：檢視非穿著中的裝備套時，標明面板為該套的預覽屬性
  var previewNote = $id('attr-preview-note');
  if (previewNote) {
    var equipView = headerSnapshot && typeof headerSnapshot.equipView === 'number'
      ? headerSnapshot.equipView
      : 0;
    var equipActive = headerSnapshot && typeof headerSnapshot.equipActive === 'number'
      ? headerSnapshot.equipActive
      : 0;
    var previewing = equipView !== equipActive;
    previewNote.hidden = !previewing;
    if (previewing) {
      var previewEquipSnapshot = peekUiPanelData('equip');
      previewNote.textContent = STR(421, (previewEquipSnapshot ? equipSetViewLabel(previewEquipSnapshot, equipView) : STR(422)), (previewEquipSnapshot ? equipSetViewLabel(previewEquipSnapshot, equipActive) : STR(423)));
    }
  }
  // 更新數值
  /* 等級前不出現的屬性（AFFIX_LEVEL_GATES → data.js）：角色等級 ≤ 門檻的列整列收起，避免面板過於龐雜。
     骨架只建一次（保留各分組的展開狀態），所以不重建，而是逐列切換 display；
     收起的列不更新內容、也不計入「N 項為 0」。取不到等級（NaN）視為不擋。 */
  // 轉生過（≥1 轉）＝已越過所有 0 轉等級門檻（1 轉 1 級 ≈ 0 轉 1000 級），所以換算成 0 轉等級再比。
  var attrLevel = headerSnapshot && headerSnapshot.player
    ? zeroRebirthLevel(headerSnapshot.player.level, headerSnapshot.player.reincarnations)
    : NaN;
  STAT_GROUPS.forEach(function (g, gi) {
    var zeroCount = 0;
    g.rows.forEach(function (row, ri) {
      var el = panel.querySelector('[data-attr="' + gi + '-' + ri + '"]');
      if (!el) return;
      var gated = typeof statPanelRowHiddenAtLevel === 'function' && statPanelRowHiddenAtLevel(row, attrLevel);
      setStyleIfChanged(el.parentElement, 'display', gated ? 'none' : '');
      if (gated) return;
      /* 一律先比對再寫。innerHTML 的指派**一定**會換掉子節點，即使字串完全相同，
         而換節點就是一次幾何失效、一次重繪。這一支每秒跑 4～5 次、面板有約 40 列，
         但力量／敏捷／智力這些值只在升級或換裝時才變——原本的寫法等於每秒白白
         製造上百個顯示項失效，全部落在同一塊被縮放的大圖層上。
         （2026-09-13 使用者機器的 trace：失效來源前三名是 LayoutText #text、
           stat-row 與其 SPAN／B，合計每秒數百次。） */
      setHtmlIfChanged(el, row[1](st));
      var rowEl = el.parentElement;
      var isZero = attrValueIsZero(el.textContent);
      if (rowEl && rowEl.classList.contains('is-zero') !== isZero) rowEl.classList.toggle('is-zero', isZero);
      if (isZero) zeroCount++;
      if (typeof row[2] === 'function') {
        var pe = el.parentElement;
        if (pe) {
          var desc = String(row[2](st));
          // 屬性也一樣：setAttribute 相同值不會失效，但仍要走一次樣式比對，能省則省
          if (pe.getAttribute('data-tt-desc') !== desc) pe.setAttribute('data-tt-desc', desc);
        }
      }
    });
    // 組標題旁的「N 項為 0」：只在勾選隱藏時顯示（CSS 控制），讓玩家知道是收起來而不是不見
    setTextIfChanged(panel.querySelector('[data-zero-count="' + gi + '"]'), zeroCount ? STR(424, zeroCount) : '');
  });
}

/* 增益鍵 → 狀態圖標：唯一來源是狀態表（js/status.js STATUS，由 config/Excel/Status.xlsx 撥離），
   UI 不再自帶第二份對照表；表上查不到的鍵才用通用圖示。 */
function buffTipEmoji(key) {
  return (typeof statusIcon === 'function') ? statusIcon(statusIdByKey(key), '💪') : '💪';
}

/* 正在打的那一場的玩家實體：塔戰期間是 TOWER.player（野外此時凍結），其餘是 FIELD.player。
   戰場上的血瓶、技能列、狀態列都畫「正在打的那一個」——封魔塔改畫在 Canvas 戰場之後，
   讀 FIELD.player 會讓整場塔戰的冷卻與血量停在進塔前的值。 */
function towerCombatActive(battle) {
  var view = viewState() || {};
  return !!(view.towerActive && battle && battle.tower && battle.tower.player);
}

function combatPlayerOfBattleSnapshot(battle) {
  if (!battle) return null;
  if (towerCombatActive(battle)) return battle.tower.player;
  return battle.field && battle.field.player ? battle.field.player : null;
}

function currentCombatPlayerEntity() {
  return combatPlayerOfBattleSnapshot(peekUiPanelData('battle'));
}


function buffSignedValueHtml(val, colorVar) {
  var n = Number(val) || 0;
  var text = (n >= 0 ? '+' : '') + fmt1(n) + '%';
  if (!colorVar || colorVar === 'var(--good)') return '<span class="buff-val" style="color:var(--good)">' + text + '</span>';
  return '<span class="buff-val" style="color:' + colorVar + '">' + text + '</span>';
}

/* 疊層後綴：層數 >1 才顯示（例：🔥燃燒×3）。層數由狀態表的疊加規則決定（→ js/status.js）。 */
function statusStackSuffix(entry) {
  return (entry && entry.stacks > 1) ? '×' + entry.stacks : '';
}

/* 「持續到死亡為止」的增益（超神【戰神屠錄】）在狀態表上是一個單場戰鬥走不完的持續時間，
   照實印出來就是「99999s」，對玩家沒有任何意義；超過門檻改顯示為 ∞。
   有明確到期時間的帳號增益保留實際倒數。 */
var BUFF_REMAIN_INFINITE_SEC = 3600;
function buffRemainHtml(remain, finiteTime) {
  if (!finiteTime && remain > BUFF_REMAIN_INFINITE_SEC) return '<span class="buff-remain">∞</span>';
  return '<span class="buff-remain">' + Math.max(0, Math.ceil(remain || 0)) + 's</span>';
}

function buffTooltipDesc() {
  var buffs = activePlayerBuffs(currentCombatPlayerEntity());
  if (!buffs.length) return STR(735);
  var rows = [];
  for (var i = 0; i < buffs.length; i++) {
    var b = buffs[i];
    rows.push('<div class="buff-tip-row"><span>' + buffTipEmoji(b.key) + ' ' +
      esc(buffLabel(b.key)) + '</span><span>' + (b.noVal ? '' : buffSignedValueHtml(b.val) + ' ') +
      buffRemainHtml(b.remain, b.key === 'angelAfterglow') + '</span></div>');
  }
  return rows.join('');
}

function currentCombatEnemyEntity(anchorEl) {
  var battle = peekUiPanelData('battle');
  var towerActive = !!(UI_WORKER_STATE.view && UI_WORKER_STATE.view.towerActive);
  var tower = battle && battle.tower;
  if (towerActive && tower && tower.boss) {
    var bossCard = anchorEl && anchorEl.closest && anchorEl.closest('[data-tower-boss-id]');
    return bossCard ? towerCombatBosses(tower).find(function (boss) {
      return boss.floatSel === bossCard.getAttribute('data-tower-boss-id');
    }) : tower.boss;
  }
  var field = battle && battle.field;
  var enemies = field && Array.isArray(field.monsters) ? field.monsters.slice() :
    (field && field.monster ? [field.monster] : []);
  enemies = enemies.filter(function (enemy) { return enemy && enemy.hp > 0; });
  var idx = NaN;
  if (anchorEl && anchorEl.getAttribute) idx = parseInt(anchorEl.getAttribute('data-enemy-index'), 10);
  if (isNaN(idx) && anchorEl && anchorEl.closest) {
    var card = anchorEl.closest('.enemy-card');
    if (card && card.parentNode) {
      var cards = Array.prototype.slice.call(card.parentNode.querySelectorAll('.enemy-card'));
      idx = cards.indexOf(card);
    }
  }
  if (!isNaN(idx) && enemies[idx]) return enemies[idx];
  return enemies[0] || null;
}


function combatStatusRemain(until) {
  return Math.max(0, Math.ceil((until || 0) - GT));
}

function combatStatusRow(icon, label, valueHtml, remain) {
  return '<div class="buff-tip-row"><span>' + icon + ' ' + esc(label) + '</span><span>' +
    (valueHtml || '') + (remain ? ' ' + buffRemainHtml(remain) : '') + '</span></div>';
}

/* 敵人狀態提示：整份清單由狀態層列舉（statusEntries），圖標與名稱全部來自狀態表。 */
function enemyBuffTooltipDesc(anchorEl) {
  var ent = currentCombatEnemyEntity(anchorEl);
  if (!ent) return STR(616);
  var list = statusEntries(ent);
  var rows = [];
  for (var i = 0; i < list.length; i++) {
    var e = list[i];
    var down = e.kind === 'debuff';
    // 護盾顯示剩餘吸收量（不是百分比），所以不套 +/− 號的增益樣式
    var valHtml = e.effect === 'shield'
      ? '<span class="buff-val">' + fmt(e.val) + '</span>'
      : (e.val ? buffSignedValueHtml(e.val, down ? 'var(--danger)' : 'var(--good)') : '');
    var arrow = (e.effect === 'stat' && e.val) ? (down ? '↓' : '↑') : '';
    rows.push(combatStatusRow(e.icon, e.name + arrow + statusStackSuffix(e), valHtml, Math.ceil(e.remain)));
  }
  return rows.length ? rows.join('') : STR(616);
}

function zoneElementTagsList(z, maxCount) {
  var table = (typeof ZONE_ENEMY_TABLES !== 'undefined' && ZONE_ENEMY_TABLES[z]) || null;
  var pool = (typeof ZONES !== 'undefined' && ZONES[z] && ZONES[z].pool) || null;
  var weights = {};
  var totalWeight = 0;
  if (table && Array.isArray(table)) {
    table.forEach(function (e) {
      var npc = typeof NPC_CONFIG_TABLE !== 'undefined' ? NPC_CONFIG_TABLE[e.npcId] : null;
      if (npc && npc.attr) {
        var w = Number(e.weight) || 1;
        weights[npc.attr] = (weights[npc.attr] || 0) + w;
        totalWeight += w;
      }
    });
  } else if (pool && Array.isArray(pool)) {
    pool.forEach(function (m) {
      if (m.attr) {
        weights[m.attr] = (weights[m.attr] || 0) + 1;
        totalWeight += 1;
      }
    });
  }
  var sortedAttrs = Object.keys(weights).sort(function (a, b) {
    return weights[b] - weights[a];
  });
  if (sortedAttrs.length === 0) return [];
  var limit = typeof maxCount === 'number' ? maxCount : 3;
  return sortedAttrs.slice(0, limit).map(function (attr) {
    if (typeof ELEM_INFO === 'undefined' || !ELEM_INFO[attr]) return null;
    var info = ELEM_INFO[attr];
    var emoji = (attr === 'poison' ? '🟢' : (attr === 'dark' ? '🟣' : info.emoji));
    var shortName = info.short || info.name;
    var pct = totalWeight > 0 ? (weights[attr] / totalWeight * 100) : 0;
    var pctStrVal = typeof pctStr === 'function' ? pctStr(pct) : ((Math.round(pct * 10) / 10) + '%');
    return {
      attr: attr,
      emoji: emoji,
      shortName: shortName,
      pct: pct,
      pctStr: pctStrVal,
      label: STR(617, emoji, shortName, pctStrVal)
    };
  }).filter(Boolean);
}

/* ---- 戰鬥區上方切頁／關卡列的圖示 ----
   取代原本的 emoji（各平台字型畫出來大小、配色不一，也太陽春）。24×24 雙色線稿：
   線條跟著文字色（currentColor），重點色由 CSS 的 --ic 決定（css/ashen-forge-flat.css 的 .ui-ico）。
   class 約定：ln＝只描線、st＝重點色描線、fa＝實心重點色、fb＝實心固定棕色（香蒲）、fs＝半透明重點色底加重點色線。
   只畫輪廓與一兩個重點，縮到 18px 仍看得出是什麼。 */
var UI_ICON_PATHS = {
  desert: '<circle class="fa" cx="16.5" cy="7.5" r="3.4"/>' +
    '<path class="fs" d="M2 20.5c2.6-5.6 6.4-7.4 10-4.4 2.4 2 5.8 2.1 10-1.1v5.5z"/>',
  icefield: '<g class="ln"><path d="M12 2.8v18.4M9.6 5l2.4 2 2.4-2M9.6 19l2.4-2 2.4 2"/></g>' +
    '<g class="ln" transform="rotate(60 12 12)"><path d="M12 2.8v18.4M9.6 5l2.4 2 2.4-2M9.6 19l2.4-2 2.4 2"/></g>' +
    '<g class="ln" transform="rotate(120 12 12)"><path d="M12 2.8v18.4M9.6 5l2.4 2 2.4-2M9.6 19l2.4-2 2.4 2"/></g>' +
    '<path class="fs" d="M12 8.2l3.2 1.9v3.8L12 15.8l-3.2-1.9v-3.8z"/>',
  swamp: '<path class="ln" d="M9 19.5V9.5M15.5 19.5v-6M9 16.5c-2.2-.8-3.4-2.4-3.8-4.2M15.5 17c1.8-.6 2.9-1.8 3.3-3.4"/>' +
    '<rect class="fb" x="7.5" y="3.8" width="3" height="6.4" rx="1.5"/>' +
    '<rect class="fb" x="14" y="8" width="3" height="5.2" rx="1.5"/>' +
    '<path class="st" d="M2.5 21.5c1.4-1 2.8-1 4.2 0s2.8 1 4.2 0 2.8-1 4.2 0 2.8 1 4.2 0"/>',
  undead: '<path class="fs" d="M2 20.5L9 7.5l4.4 7.6 2.6-4 6 9.4z"/>' +
    '<circle class="fa" cx="18.2" cy="5.2" r="2.2"/>',
  godwar: '<path class="fs" d="M12 2.5l2.4 2.6v9.4H9.6V5.1z"/>' +
    '<path class="st" d="M7 14.5h10M12 14.5v5"/>' +
    '<circle class="fa" cx="12" cy="21" r="1.2"/>',
  chaos: '<path class="st" d="M12 12c0-1.6 1.7-2.3 2.9-1.5 1.5 1 1.2 3.4-.6 4.5-2.3 1.4-5.4.2-6.2-2.5-.9-3.2 1.5-6.3 4.9-6.5 4.1-.2 7.1 3.3 6.4 7.2"/>' +
    '<circle class="fa" cx="12" cy="12" r="1.3"/>',
  sanctuary: '<path class="fs" d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z"/>' +
    '<path class="st" d="M19 2.8v3.4M17.3 4.5h3.4"/>',
  lock: '<path class="ln" d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>' +
    '<rect class="fs" x="5" y="10.5" width="14" height="10" rx="2"/>' +
    '<circle class="fa" cx="12" cy="15.5" r="1.4"/>',
  prev: '<path class="ln" d="M15 5.5L8.5 12l6.5 6.5"/>',
  next: '<path class="ln" d="M9 5.5l6.5 6.5L9 18.5"/>',
  last: '<path class="ln" d="M6.5 5.5L13 12l-6.5 6.5M18 5.5v13"/>',
  pip: '<rect class="ln" x="3" y="5" width="18" height="14" rx="2"/>' +
    '<rect class="fa" x="12" y="11" width="6.5" height="5" rx="1"/>',
  world: '<circle class="ln" cx="12" cy="12" r="9"/>' +
    '<path class="st" d="M3 12h18M12 3c3 2.8 3 15.2 0 18M12 3c-3 2.8-3 15.2 0 18"/>'
};
var UI_ZONE_ICON = {
  mist_forest:'forest',lava_mountain:'volcano',thunder_peak:'storm',
  desert: 'desert', Icefield: 'icefield', swamp: 'swamp', undead_mountains: 'undead',
  god_battlefield: 'godwar', god_chaos: 'chaos', god_sanctuary: 'sanctuary'
};
UI_ICON_PATHS.forest='<path class="ln" d="M8 20v-5M17 20v-7M8 3l-5 8h3l-3 5h10l-3-5h3zM17 2l-4 7h2l-2 5h8l-3-5h3z"/>';
UI_ICON_PATHS.volcano='<path class="ln" d="M2 20l7-12h6l7 12zM8 10l3 3 2-3 3 3M10 5L8 2M14 5l3-3M12 4V1"/>';
UI_ICON_PATHS.storm='<path class="ln" d="M2 21l8-13 4 6 3-4 5 11zM14 2l-4 7h4l-2 7 7-10h-4l3-4z"/>';

function uiIcon(name) {
  var paths = UI_ICON_PATHS[name];
  if (!paths) return '';
  return '<svg class="ui-ico ui-ico-' + name + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + paths + '</svg>';
}

/* 地圖圖示；沒有對應圖示的場景退回資料表上的 emoji。 */
function zoneIconHtml(zoneKey, zoneDef) {
  var name = UI_ZONE_ICON[zoneKey];
  if (name) return uiIcon(name);
  return zoneDef && zoneDef.emoji ? esc(zoneDef.emoji) : '';
}

function renderSceneTabs() {
  var header = uiHeaderPanelSnapshot() || {};
  var stage = header.stage || {};
  var cur = stage.zone || 'desert';

  var zoneBox = $id('zone-tabs');
  if (!zoneBox) return;

  var activeRlm = activeRealm();

  var list = (header.player && header.player.reincarnations >= 11)
    ? (activeRlm === 'god' ? REALMS.god.zones : REALMS.human.zones)
    : REALMS.human.zones;

  var html = list.map(function (z) {
    var zd = ZONES[z];
    if (!zd) return '';
    var locked = false;
    if (zd.reqReincarnation && Number(header.player && header.player.reincarnations) < zd.reqReincarnation) {
      locked = true;
    }
    if (zd.reqZone && !locked) {
      if (zoneBestOf(z) <= 1 && zoneClearedOf(zd.reqZone) < zd.reqStage) locked = true;
    }
    var elemTags = zoneElementTagsList(z);
    var elemText = elemTags.length > 0 ? (STR(618, elemTags.map(function (t) { return t.label; }).join(' '))) : '';
    var ttDesc = STR(619, zd.maxStage, zd.rewardMult);

    if (elemText) {
      ttDesc = elemText + (ttDesc ? ('\n' + ttDesc) : '');
    }

    if (locked && zd.reqReincarnation) {
      ttDesc = STR(142, zd.reqReincarnation, (elemText ? ('\n' + elemText) : ''));
    } else if (locked && zd.reqZone && ZONES[zd.reqZone]) {
      var lockTip = STR(143, ZONES[zd.reqZone].name, zd.reqStage);
      ttDesc = lockTip + (ttDesc ? ('\n' + ttDesc) : '');
    }

    // demo 版：入口已依進度出現、但不在開放範圍 → 置灰並提示未開放
    if (!locked && !demoZoneOpen(z)) { locked = true; ttDesc = STR(DEMO_NOT_OPEN_STR); }
    var badgeText = locked
      ? '🔒'
      : '(' + fmt(zoneBestOf(z)) + ')';
    var cls = 'zone-btn' + (locked ? ' locked' : '') + (z === cur ? ' active' : '');
    var dis = locked ? ' style="opacity:0.5; cursor:default;"' : ' style="opacity:1; cursor:pointer;"';
    var ttAttr = ' data-tt-title="' + esc(zd.name) + '" data-tt-desc="' + esc(ttDesc) + '"';

    return '<button class="' + cls + '" data-zone="' + z + '"' + ttAttr + dis + '>' +
      zd.emoji + ' ' + esc(zd.name) + ' <span class="zone-best">' + badgeText + '</span></button>';
  }).join('');

  zoneBox.innerHTML = html;
}

/* ---- 戰鬥畫面 ---- */
/* 戰鬥畫面的狀態列：同樣只列舉狀態層，圖標與名稱來自狀態表。 */
function entStatus(ent) {
  if (!ent) return '';
  var list = statusEntries(ent);
  var s = [];
  for (var i = 0; i < list.length; i++) {
    var e = list[i];
    // 只有屬性增減（stat）才標升降箭頭；持續傷害／持續回復／控場的名稱本身就說明了方向
    s.push(e.icon + e.name + (e.effect === 'stat' ? (e.kind === 'debuff' ? '↓' : '↑') : '') + statusStackSuffix(e));
  }
  return s.join(' ');
}
/* snapshotGt：這份戰鬥快照是什麼時候拍的（battle 面板的 gt）。
   技能冷卻存的是「還剩幾秒」，面板又只在髒區時才更新，所以必須扣掉拍照到現在的時間，
   否則 4 秒的冷卻會卡在 4.0 好幾秒然後突然可以放。 */
/* 舊快照缺計時投影時沿用 skillCds；新快照只讀 Worker 的權威節拍與總時長。 */
function uiBattleSkillTimer(entry, pEnt, snapshotGt, battleSnap) {
  var timer = battleSnap && battleSnap.skillTimers && battleSnap.skillTimers[entry];
  var raw = timer ? timer.remaining : (pEnt && pEnt.skillCds &&
    (pEnt.skillCds[entry] || (entry.indexOf('sg:') === 0 ? pEnt.skillCds[entry.slice(3)] : 0)) || 0);
  return {
    projected: !!timer, mode: timer && timer.mode,
    raw: raw, remaining: timer && timer.paused ? raw : uiCountdownRemain(raw, snapshotGt),
    total: timer && timer.total, cost: timer && timer.cost, paused: !!(timer && timer.paused)
  };
}
function renderMpSkill(pEnt, prefix, stats, snapshotGt) {
  if (!stats) return;
  var maxMp = Math.max(1, Number(stats.mp) || 1);
  var mpFill = $id(prefix + '-mp'), mpText = $id(prefix + '-mptext'), skillEl = $id(prefix + '-skill');
  setStyleIfChanged(mpFill, 'width', clamp(pEnt.mp / maxMp * 100, 0, 100) + '%');
  setTextIfChanged(mpText, fmt(Math.floor(pEnt.mp)) + ' / ' + fmt(maxMp));
  if (skillEl) {
    var headerSnapshot = uiHeaderPanelSnapshot();
    var lo = headerSnapshot && headerSnapshot.player && headerSnapshot.player.loadout || [];
    if (!lo.length) {
      setHtmlIfChanged(skillEl, '<div style="grid-column:1/-1;color:var(--dim);text-align:center;font-size:12px;margin-top:4px;">' + STR(736) + '</div>');
      return;
    }

    var arr = [];
    var skillsSnapshot = uiSkillsPanelSnapshot();
    var talentSnapshot = uiTalentPanelSnapshot();
    for (var i = 0; i < lo.length; i++) {
      var entry = lo[i];
      var isSgE = typeof entry === 'string' && entry.indexOf('sg:') === 0;
      var sk = isSgE
        ? (typeof SKILLS2 !== 'undefined' ? SKILLS2[entry.slice(3)] : null)
        : null;
      if (!sk) continue;
      var timerE = uiBattleSkillTimer(entry, pEnt, snapshotGt, peekUiPanelData('battle'));
      var cd = timerE.remaining;
      var lv = sgbTotals(entry.slice(3), sgUiLevels(skillsSnapshot, entry.slice(3)), skillsSnapshot).total;
      /* 反擊法力門檻＝最高生效階段（含超神）的消耗，不逐階累加；
         恆時生效的被動（大地守護）沒有觸發消耗，門檻為 0。 */
      var isPassiveE = isSgE && (typeof skills2IsPassive === 'function') && skills2IsPassive(entry.slice(3));
      var passiveMinMpE = (isPassiveE && typeof skills2PassiveMinMp === 'function')
        ? skills2PassiveMinMp(entry.slice(3), sgUiLevels(skillsSnapshot, entry.slice(3)), sgUiUltRaw(skillsSnapshot), sgUiUnlockProgress(skillsSnapshot)) : 0;
      var costE = isSgE
        ? (isPassiveE ? passiveMinMpE : skills2ManaCost(entry.slice(3), sgUiLevels(skillsSnapshot, entry.slice(3)), sgUiUltRaw(skillsSnapshot), sgUiUnlockProgress(skillsSnapshot)))
        : 0;
      if (timerE.projected) { isPassiveE = timerE.mode === 'passive'; costE = timerE.cost; }
      arr.push({
        sk: sk, entry: entry, lv: lv, cd: cd, cost: costE,
        /* 主動型被動：恆時生效，不顯示冷卻與無魔。
           但個別階可以有自己的內部冷卻（大地守護【天地共生】把冷卻寫進同一個技能格），
           冷卻中就退回一般技能的倒數呈現——否則畫面會宣稱它隨時可用；
           法力不足以觸發任何一階時同理，退回一般技能呈現。 */
        passive: isPassiveE && !(cd > 0) && !(costE > 0 && pEnt.mp !== undefined && pEnt.mp < costE)
      });
    }

    arr.sort(function (a, b) {
      return a.cd - b.cd;
    });

    arr = arr.slice(0, 12);

    var h = '';
    for (var i = 0; i < arr.length; i++) {
      var it = arr[i];
      var txt = '';
      var cls = '';
      if (it.passive) { txt = '🌀'; cls = 'ready'; }
      else if (it.cd > 0) { txt = fmt1(Math.max(0, it.cd)) + 's'; cls = 'on-cd'; }
      else if (pEnt.mp < it.cost) { txt = '🚫'; cls = 'no-mp'; }
      else { txt = '✓'; cls = 'ready'; }
      h += '<div class="sk-run-item ' + cls + '">' + skillIconHTML(it.entry, it.sk.emoji) + ' <span>' + txt + '</span></div>';
    }
    setHtmlIfChanged(skillEl, h);
  }
  if (prefix === 'pv') {
    renderBattleSkillBar(pEnt, snapshotGt);
    renderBattleBuffBar(pEnt, snapshotGt);
  }
}

/* ---- 戰鬥區 BUFF 狀態列（顯示於技能快捷列上方）---- */
function battleBuffBadgeKey(e) {
  return JSON.stringify([e.sid, e.effect, e.kind]);
}

function battleBuffBadgeMarkup(st) {
  return '<div class="' + st.cls + '" data-buff-key="' + esc(st.key) + '" data-snap-dur="' + st.dur + '" data-snap-until="' + st.until + '" data-wall-until="' + (st.wallUntil || 0) + '" data-snap-gt="' + st.snapshotGt + '" data-tt-title="' + esc(st.ttTitle) + '" data-tt-desc="' + esc(st.ttDesc) + '">' +
    '<span class="bbb-icon">' + st.icon + '</span>' +
    '<span class="bbb-cd-mask" style="--cd-deg:' + st.cdDeg + ';"></span>' +
    (st.stacks > 1 ? '<span class="bbb-stacks">' + st.stacks + '</span>' : '') +
    '</div>';
}

function syncBattleBuffBadge(badge, st) {
  /* 與 syncBattleSkillSlot 同一件事：每次同步都重寫全部屬性，但 key、持續時間、
     提示文字只有在增益換人時才會變。 */
  if (!badge) return;
  setClassIfChanged(badge, st.cls);
  setAttrIfChanged(badge, 'data-buff-key', st.key);
  setAttrIfChanged(badge, 'data-snap-dur', st.dur);
  setAttrIfChanged(badge, 'data-snap-until', st.until);
  setAttrIfChanged(badge, 'data-wall-until', st.wallUntil || 0);
  setAttrIfChanged(badge, 'data-snap-gt', st.snapshotGt);
  setAttrIfChanged(badge, 'data-tt-title', st.ttTitle);
  setAttrIfChanged(badge, 'data-tt-desc', st.ttDesc);

  var iconEl = badge.querySelector('.bbb-icon');
  if (iconEl) setTextIfChanged(iconEl, st.icon);

  var maskEl = badge.querySelector('.bbb-cd-mask');
  if (!maskEl) {
    maskEl = document.createElement('span');
    maskEl.className = 'bbb-cd-mask';
    badge.appendChild(maskEl);
  }
  setCdDeg(maskEl, st.cdDeg);

  var stacksEl = badge.querySelector('.bbb-stacks');
  if (st.stacks > 1) {
    if (!stacksEl) {
      stacksEl = document.createElement('span');
      stacksEl.className = 'bbb-stacks';
      badge.appendChild(stacksEl);
    }
    setTextIfChanged(stacksEl, String(st.stacks));
  } else if (stacksEl) {
    stacksEl.remove();
  }

  var nameEl = badge.querySelector('.bbb-name');
  if (nameEl) nameEl.remove();
  var valEl = badge.querySelector('.bbb-val');
  if (valEl) valEl.remove();
  var remainEl = badge.querySelector('.bbb-remain');
  if (remainEl) remainEl.remove();
}

function renderBattleBuffBar(pEnt, snapshotGt) {
  var bar = $id('battle-buff-bar');
  if (!bar) return;
  if (!pEnt) {
    pEnt = currentCombatPlayerEntity();
  }
  if (!pEnt) {
    bar.innerHTML = '';
    return;
  }
  var list = typeof statusEntries === 'function' ? statusEntries(pEnt) : [];
  var gt = (typeof snapshotGt === 'number' && snapshotGt > 0) ? snapshotGt : (typeof GT === 'number' ? GT : 0);

  var states = [];
  for (var i = 0; i < list.length; i++) {
    var e = list[i];
    var def = typeof statusDef === 'function' ? statusDef(e.sid) : null;
    var remain = Math.max(0, (e.until || 0) - gt);
    if (remain <= 0 && e.effect !== 'shield') continue;
    if (e.effect === 'shield' && (e.val || 0) <= 0) continue;

    var key = battleBuffBadgeKey(e);
    var cls = 'battle-buff-badge kind-' + (e.effect === 'shield' ? 'shield' : (e.kind || 'buff'));
    var valText = '';
    if (e.effect === 'shield') {
      valText = fmt(Math.round(e.val));
    } else if (e.effect === 'stat' && e.val) {
      valText = (e.val > 0 ? '+' : '') + fmt1(e.val) + '%';
    } else if (e.dps) {
      valText = fmt(Math.round(e.dps)) + '/s';
    }
    var stackCount = (typeof e.stacks === 'number' && e.stacks > 1) ? e.stacks : 1;
    var stackText = stackCount > 1 ? ' ' + STR(620, stackCount) : '';
    var dur = (typeof e.dur === 'number' && e.dur > 0) ? e.dur : (def && def.dur ? def.dur : remain);
    if (!dur || dur <= 0) dur = Math.max(remain, 1);

    var cdRatio = dur > 0 ? clamp(remain / dur, 0, 1) : 0;
    var cdDeg = cdDegString(cdRatio);

    var ttTitle = (e.icon || '✨') + ' ' + (e.name || e.sid) + (e.effect === 'stat' && e.val ? (e.kind === 'debuff' ? '↓' : '↑') : '') + stackText;
    // 舊配置保留原文，狀態提示統一使用目前的進化分類名稱。
    var ttDesc = (def && def.desc ? def.desc.replace(/超神進化/g, '終極進化') + ' ' : '') +
      (valText ? (e.effect === 'shield' ? STR(621) : STR(622)) + valText : '');

    states.push({
      key: key,
      sid: e.sid,
      name: e.name || e.sid,
      icon: e.icon || '✨',
      cls: cls,
      valText: valText,
      stacks: stackCount,
      stackText: stackText,
      dur: dur,
      cdDeg: cdDeg,
      until: e.until || 0,
      wallUntil: e.wallUntil || 0,
      snapshotGt: gt,
      ttTitle: ttTitle,
      ttDesc: ttDesc
    });
  }

  for (var si = 0; si < states.length; si++) {
    var st = states[si];
    var badge = bar.children[si];
    if (!badge || badge.getAttribute('data-buff-key') !== st.key) {
      if (badge && UI.tooltipAnchor === badge) hideTooltip();
      var holder = document.createElement('div');
      holder.innerHTML = battleBuffBadgeMarkup(st);
      var replacement = holder.firstElementChild;
      if (badge) bar.replaceChild(replacement, badge);
      else bar.appendChild(replacement);
      badge = replacement;
    }
    syncBattleBuffBadge(badge, st);
  }

  var extraBadges = bar.children.length - states.length;
  for (var ri = 0; ri < extraBadges; ri++) {
    var removed = bar.lastElementChild;
    if (!removed) break;
    if (UI.tooltipAnchor === removed) hideTooltip();
    bar.removeChild(removed);
  }
}

/* ---- 戰鬥區技能欄（2026-08-14 戰鬥界面改造）----
   固定 10 個技能槽位（置於戰鬥區下方中央）：
   - 未解鎖槽位（index >= loadoutSize）：置灰 + 🔒 + 解鎖條件 tips
   - 已解鎖未裝備（index < loadoutSize 且無技能）：空槽 ＋ 點擊跳轉技能頁
   - 已裝備技能：Emoji / 圖示、等級角標、圓形 CD 倒計時遮罩 (conic-gradient) 與碼錶文字、點擊跳轉技能頁 */
function battleSkillSlotKey(state) {
  return JSON.stringify([state.kind, state.index, state.entry || '']);
}

/* 技能圖示：skills2 群組用畫好的圖（images/skills/<群組id>.png，由 tools/skill-icons/ 產生），
   圖載入失敗（例如新群組還沒出圖）時退回 emoji。重新出圖後要把 SKILL_ICON_VER +1，否則玩家會看到快取的舊圖。 */
var SKILL_ICON_VER = '7';
function skillIconGid(entry) {
  if (typeof entry !== 'string' || typeof SKILLS2 === 'undefined') return '';
  var gid = entry.indexOf('sg:') === 0 ? entry.slice(3) : entry;
  return SKILLS2[gid] ? gid : '';
}
function skillIconHTML(entry, emoji) {
  var gid = skillIconGid(entry);
  var fallback = emoji || '⚔️';
  if (!gid) return fallback;
  return '<img class="skill-icon-img" src="images/skills/' + gid + '.png?v=' + SKILL_ICON_VER + '" alt="" draggable="false"' +
    ' onerror="this.replaceWith(document.createTextNode(this.dataset.fallback))" data-fallback="' + esc(fallback) + '">';
}

function battleSkillSlotMarkup(state) {
  if (state.kind === 'locked') {
    return '<div class="battle-skill-slot locked" data-battle-skill-key="' + esc(state.key) + '" data-slot-index="' + state.index + '" data-index="' + state.index + '" data-tt-title="' + STR(737, (state.index + 1)) + '" data-tt-desc="' + esc(state.lockDesc) + '"><span class="bss-lock">🔒</span><span class="bss-slot-num">' + (state.index + 1) + '</span></div>';
  }
  if (state.kind === 'empty') {
    return '<div class="battle-skill-slot empty" data-battle-skill-key="' + esc(state.key) + '" data-slot-index="' + state.index + '" data-index="' + state.index + '" data-skill-slot-action="goto-skills" data-tt-title="' + STR(738, (state.index + 1)) + '" data-tt-desc="' + STR(739) + '"><span class="bss-empty-plus">＋</span><span class="bss-slot-num">' + (state.index + 1) + '</span></div>';
  }

  var snapAttrs = state.isOnCd
    ? ' data-snap-cd="' + state.rawCdVal + '" data-snap-gt="' + (state.snapshotGt || 0) + '" data-total-cd="' + state.totalCd + '"'
    : '';
  if (state.paused) snapAttrs += ' data-cd-paused="true"';
  return '<div class="' + state.slotCls + ' loadout-slot filled" draggable="true" data-battle-skill-key="' + esc(state.key) + '" data-slot-index="' + state.index + '" data-index="' + state.index + '" data-sk="' + esc(state.entry) + '" data-skill-id="' + esc(state.entry) + '"' + snapAttrs + '>' +
    '<span class="bss-emoji" data-icon-key="' + esc(state.entry) + '">' + skillIconHTML(state.entry, state.emoji) + '</span>' +
    (state.lv > 0 ? '<span class="bss-lv">' + state.lv + '</span>' : '') +
    '<div class="bss-cd-mask" style="--cd-deg:' + state.cdDeg + ';"></div>' +
    '<span class="bss-cd-text">' + state.cdText + '</span>' +
    (state.chargeCount !== null ? '<span class="bss-charge-count">' + state.chargeCount + '</span>' : '') +
    (state.isNoMp ? STR(740) : '') +
    '</div>';
}

function syncBattleSkillSlot(slot, state) {
  /* 這一支每次渲染都會替每個技能格重寫約 12 個屬性，而其中絕大多數（key、index、
     tooltip 文字、draggable…）只有在技能或槽位種類改變時才會不同。
     實測 10 秒內光這一支就有 2480 次「寫入相同的值」，是全站第一名。 */
  if (!slot) return;
  setAttrIfChanged(slot, 'data-battle-skill-key', state.key);
  setAttrIfChanged(slot, 'data-slot-index', state.index);

  if (state.kind === 'locked') {
    setClassIfChanged(slot, 'battle-skill-slot locked');
    setAttrIfChanged(slot, 'data-index', state.index);
    setAttrIfChanged(slot, 'data-tt-title', STR(737, (state.index + 1)));
    setAttrIfChanged(slot, 'data-tt-desc', state.lockDesc);
    removeAttrIfPresent(slot, 'draggable');
    removeAttrIfPresent(slot, 'data-skill-slot-action');
    return;
  }
  if (state.kind === 'empty') {
    setClassIfChanged(slot, 'battle-skill-slot empty');
    setAttrIfChanged(slot, 'data-index', state.index);
    setAttrIfChanged(slot, 'data-skill-slot-action', 'goto-skills');
    setAttrIfChanged(slot, 'data-tt-title', STR(738, (state.index + 1)));
    setAttrIfChanged(slot, 'data-tt-desc', STR(739));
    removeAttrIfPresent(slot, 'draggable');
    return;
  }

  setClassIfChanged(slot, state.slotCls + ' loadout-slot filled');
  setAttrIfChanged(slot, 'data-sk', state.entry);
  setAttrIfChanged(slot, 'data-skill-id', state.entry);
  setAttrIfChanged(slot, 'data-index', state.index);
  setAttrIfChanged(slot, 'draggable', 'true');
  if (state.paused) setAttrIfChanged(slot, 'data-cd-paused', 'true');
  else removeAttrIfPresent(slot, 'data-cd-paused');
  removeAttrIfPresent(slot, 'data-skill-slot-action');
  if (state.isOnCd) {
    setAttrIfChanged(slot, 'data-snap-cd', state.rawCdVal);
    setAttrIfChanged(slot, 'data-snap-gt', state.snapshotGt || 0);
    setAttrIfChanged(slot, 'data-total-cd', state.totalCd);
  } else {
    removeAttrIfPresent(slot, 'data-snap-cd');
    removeAttrIfPresent(slot, 'data-snap-gt');
    removeAttrIfPresent(slot, 'data-total-cd');
  }

  var emoji = slot.querySelector('.bss-emoji');
  /* 圖示只在換技能時重畫，避免每幀重設 img 造成閃爍與重新解碼 */
  if (emoji && emoji.getAttribute('data-icon-key') !== state.entry) {
    emoji.setAttribute('data-icon-key', state.entry);
    emoji.innerHTML = skillIconHTML(state.entry, state.emoji);
  }
  var mask = slot.querySelector('.bss-cd-mask');
  if (!mask) {
    mask = document.createElement('div');
    mask.className = 'bss-cd-mask';
    slot.insertBefore(mask, slot.querySelector('.bss-cd-text') || null);
  }
  if (mask.style.getPropertyValue('--cd-deg') !== state.cdDeg) {
    mask.style.setProperty('--cd-deg', state.cdDeg);
  }
  var lvEl = slot.querySelector('.bss-lv');
  if (state.lv > 0) {
    if (!lvEl) {
      lvEl = document.createElement('span');
      lvEl.className = 'bss-lv';
      slot.insertBefore(lvEl, mask);
    }
    setTextIfChanged(lvEl, state.lv);
  } else if (lvEl) {
    lvEl.remove();
  }
  var cdTextEl = slot.querySelector('.bss-cd-text');
  if (cdTextEl) setTextIfChanged(cdTextEl, state.cdText);

  var chargeEl = slot.querySelector('.bss-charge-count');
  if (state.chargeCount !== null) {
    if (!chargeEl) {
      chargeEl = document.createElement('span');
      chargeEl.className = 'bss-charge-count';
      slot.appendChild(chargeEl);
    }
    setTextIfChanged(chargeEl, state.chargeCount);
  } else if (chargeEl) {
    chargeEl.remove();
  }

  var noMpTag = slot.querySelector('.bss-nomp-tag');
  if (state.isNoMp) {
    if (!noMpTag) {
      noMpTag = document.createElement('span');
      noMpTag.className = 'bss-nomp-tag';
      noMpTag.textContent = STR(741);
      slot.appendChild(noMpTag);
    }
  } else if (noMpTag) {
    noMpTag.remove();
  }
}

function renderBattleSkillBar(pEnt, snapshotGt) {
  var bar = $id('battle-skill-bar');
  if (!bar) return;
  var battleSnap = peekUiPanelData('battle') || {};
  if (!pEnt) {
    pEnt = combatPlayerOfBattleSnapshot(battleSnap) || battleSnap.player || null;
    snapshotGt = battleSnap.gt || 0;
  }
  var skillsSnapshot = uiSkillsPanelSnapshot();
  var talentSnapshot = uiTalentPanelSnapshot();
  var headerSnapshot = uiHeaderPanelSnapshot();
  var player = (headerSnapshot && headerSnapshot.player) || {};
  var reincarnations = skillViewReincarnations(headerSnapshot, talentSnapshot);
  var lvl = player.level || 1;

  var cap = (skillsSnapshot && typeof skillsSnapshot.loadoutSize === 'number')
    ? skillsSnapshot.loadoutSize
    : (typeof loadoutSizeFor === 'function' ? loadoutSizeFor(lvl, reincarnations) : 4);

  var lo = skillViewLoadout(skillsSnapshot);
  if (!lo.length && player.loadout && player.loadout.length) {
    lo = player.loadout;
  }

  var TOTAL_SLOTS = LOADOUT_SIZE.max;
  var states = [];

  for (var i = 0; i < TOTAL_SLOTS; i++) {
    var isUnlocked = i < cap;
    if (!isUnlocked) {
      var reqLv = loadoutSlotUnlock(i).level;   // 門檻來自 system_unlock 表（LOADOUT_SLOT_UNLOCKS）
      var lockDesc = STR(742, reqLv);
      var lockedState = { kind: 'locked', index: i, lockDesc: lockDesc };
      lockedState.key = battleSkillSlotKey(lockedState);
      states.push(lockedState);
      continue;
    }

    var entry = lo[i];
    if (!entry) {
      var emptyState = { kind: 'empty', index: i };
      emptyState.key = battleSkillSlotKey(emptyState);
      states.push(emptyState);
      continue;
    }

    var isSgE = typeof entry === 'string' && entry.indexOf('sg:') === 0;
    var sk = isSgE
      ? (typeof SKILLS2 !== 'undefined' ? SKILLS2[entry.slice(3)] : null)
      : null;

    if (!sk) {
      var invalidState = { kind: 'empty', index: i };
      invalidState.key = battleSkillSlotKey(invalidState);
      states.push(invalidState);
      continue;
    }

    var timer = uiBattleSkillTimer(entry, pEnt, snapshotGt, battleSnap);
    var rawCdVal = timer.raw;
    var cd = timer.remaining;
    var lv = sgbTotals(entry.slice(3), sgUiLevels(skillsSnapshot, entry.slice(3)), skillsSnapshot).total;
    /* 主動型被動（js/skills2.js SG_PASSIVE）：裝上即生效、不主動施放，
       在快捷列以旋轉流動外框和其他技能區分。反擊的法力門檻使用最高生效階段（含超神）的消耗。 */
    var isPassiveGroup = isSgE && (typeof skills2IsPassive === 'function') && skills2IsPassive(entry.slice(3));
    var passiveMinMp = (isPassiveGroup && typeof skills2PassiveMinMp === 'function')
      ? skills2PassiveMinMp(entry.slice(3), sgUiLevels(skillsSnapshot, entry.slice(3)), sgUiUltRaw(skillsSnapshot), sgUiUnlockProgress(skillsSnapshot)) : 0;
    var cost = isSgE
      ? (isPassiveGroup ? passiveMinMp : skills2ManaCost(entry.slice(3), sgUiLevels(skillsSnapshot, entry.slice(3)), sgUiUltRaw(skillsSnapshot), sgUiUnlockProgress(skillsSnapshot)))
      : 0;
    var rawCd = Number(sk.cd) || 5;
    var eqSnapshot = uiEquipPanelSnapshot();
    var pStats = (eqSnapshot && eqSnapshot.stats) || (typeof uiViewStats === 'function' ? uiViewStats() : null);
    var pCdr = Math.min(90, Math.max(0, (pStats && Number(pStats.cdr)) || 0));
    var baseCd = rawCd * (1 - pCdr / 100);
    var totalCd = Math.max(0.1, Number(baseCd) || 5);
    if (timer.projected) {
      isPassiveGroup = timer.mode === 'passive';
      cost = timer.cost;
      totalCd = Math.max(0.1, timer.total || 0.1);
    }
    var cdRatio = clamp(cd / totalCd, 0, 1);
    var cdDeg = cdDegString(cdRatio);
    var cdText = cd > 0 ? (cd >= 10 ? Math.ceil(cd) + 's' : fmt1(cd) + 's') : '';
    var earthguardUlt = isSgE && entry === 'sg:earthguard' ? sgUiUltPick(skillsSnapshot, 'earthguard') : null;
    var chargeCount = earthguardUlt && earthguardUlt.id === 'fateReversal' &&
      Number.isInteger(battleSnap.rebirthCharges)
      ? battleSnap.rebirthCharges : null;

    /* 被動的觸發冷卻與定時施放均使用實際總時長，進度圈不再固定罩住整圈。 */
    var isPassiveOnCd = isPassiveGroup && cd > 0;
    /* 法力不足時被動同樣觸發不了，退回一般技能的無魔呈現——否則畫面會宣稱它隨時生效。 */
    var isPassiveNoMp = isPassiveGroup && cost > 0 && pEnt && pEnt.mp !== undefined && pEnt.mp < cost;
    var isActivePassive = isPassiveGroup && !isPassiveOnCd && !isPassiveNoMp;
    var isOnCd = !isActivePassive && cd > 0;
    var isNoMp = !isActivePassive && !isOnCd && pEnt && pEnt.mp !== undefined && pEnt.mp < cost;
    var slotCls = 'battle-skill-slot equipped' + (chargeCount !== null ? ' has-charges' : '') +
      (isActivePassive ? ' active-passive ready' : (isOnCd ? ' on-cd' : '') + (isNoMp ? ' no-mp' : (!isOnCd ? ' ready' : '')));
    var equippedState = {
      kind: 'equipped', index: i, entry: entry, emoji: sk.emoji || '⚔️', lv: lv,
      rawCdVal: rawCdVal, snapshotGt: snapshotGt, totalCd: totalCd, paused: timer.paused,
      cdDeg: isActivePassive ? '0deg' : cdDeg,
      cdText: isActivePassive ? '' : cdText,
      chargeCount: chargeCount,
      isOnCd: isOnCd, isNoMp: isNoMp, isActivePassive: isActivePassive, slotCls: slotCls
    };
    equippedState.key = battleSkillSlotKey(equippedState);
    states.push(equippedState);
  }

  for (var si = 0; si < states.length; si++) {
    var state = states[si];
    var slot = bar.children[si];
    if (!slot || slot.getAttribute('data-battle-skill-key') !== state.key) {
      if (slot && UI.tooltipAnchor === slot) hideTooltip();
      var holder = document.createElement('div');
      holder.innerHTML = battleSkillSlotMarkup(state);
      var replacement = holder.firstElementChild;
      if (slot) bar.replaceChild(replacement, slot);
      else bar.appendChild(replacement);
      slot = replacement;
    }
    syncBattleSkillSlot(slot, state);
  }
  /* 收掉多餘節點：次數先算好再跑，不要用「還有多餘就繼續」的條件迴圈——
     一旦 removeChild 沒真的移除（測試假 DOM、被 patch 的容器），條件永遠成立就是無限迴圈。 */
  var extraSlots = bar.children.length - states.length;
  for (var ri = 0; ri < extraSlots; ri++) {
    var removed = bar.lastElementChild;
    if (!removed) break;
    if (UI.tooltipAnchor === removed) hideTooltip();
    bar.removeChild(removed);
  }
  startBattleSkillBarAnimation();
}

/* 戰鬥區技能欄的碼錶與圓形 CD 倒數動態器。

   仍掛在 rAF 上（要跟著畫面節奏，不能用 setInterval 跟畫面打架），但**做事**的頻率
   節流到 CD_UPDATE_HZ。理由與角度量化同一條（見 updateBattleSkillBarCds 上方）：
   每動一次就是一次 conic-gradient 重繪加整塊圖層重新點陣化，而冷卻圈是個直徑約
   40px 的圓，20Hz 與 60Hz 在視覺上分不出來。

   2026-09-13 使用者機器的第二份 trace（角度量化之後）：bbb-cd-mask 仍是每秒 37 次
   ——短時效的增益在 3 度階距下還是變得夠快。節流之後上限就是 CD_UPDATE_HZ。
   ⚠️ 節流的是「多久算一次」，不是「跳過幾拍」：倒數值一律由 uiCountdownRemain
   以絕對時刻推導，少算幾次不會讓倒數變慢或漂移。 */
var CD_UPDATE_HZ = 20;
var _battleSkillBarAnimFrame = null;
var _battleSkillBarLastAt = 0;
function startBattleSkillBarAnimation() {
  if (typeof requestAnimationFrame !== 'function') return;
  if (_battleSkillBarAnimFrame) {
    UI_GAME_TIMING.cancelAnimationFrame(_battleSkillBarAnimFrame);
    _battleSkillBarAnimFrame = null;
  }
  _battleSkillBarLastAt = 0;

  var minGap = 1000 / CD_UPDATE_HZ;
  function step(now) {
    _battleSkillBarAnimFrame = null;
    /* 還沒到下一拍就直接續排，不做任何 DOM 讀寫——這條路徑必須極便宜，
       否則節流本身就變成新的每幀成本。 */
    if (_battleSkillBarLastAt && (now - _battleSkillBarLastAt) < minGap) {
      _battleSkillBarAnimFrame = UI_GAME_TIMING.requestAnimationFrame(step);
      return;
    }
    _battleSkillBarLastAt = now;
    if (updateBattleSkillBarCds()) {
      _battleSkillBarAnimFrame = UI_GAME_TIMING.requestAnimationFrame(step);
    }
  }
  _battleSkillBarAnimFrame = UI_GAME_TIMING.requestAnimationFrame(step);
}

/* ---- 冷卻圈的更新成本 ----
   冷卻遮罩是 conic-gradient（.bss-cd-mask／.bbb-cd-mask），而 conic-gradient
   無法交給合成器：--cd-deg 每變一次，整個漸層就要重新產生、所在的圖塊要重新點陣化。
   而這一支掛在 rAF 上（見上面的 step），等於**每一幀**替每個冷卻中的技能與每個
   增益徽章各做一次。

   2026-09-13 使用者機器的 Performance trace：bbb-cd-mask 在 14 秒內被繪製 2941 次
  （每秒 210 次），bss-cd-mask／bss-cd-text 各約 1690 次；而每一筆超過 50ms 的
   RasterTask 之前，最密集的繪製來源都是這三個。同一份 trace 裡 RasterTask 佔掉
   14 秒中的 6 秒、單筆最大 224.7ms，Commit 在主執行緒上單筆最長 420ms。
   使用者回報的「任何 UI 操作都會讓戰鬥區卡頓」就是這麼來的——點陣化管線本來就
   滿載，任何額外工作都會溢位。

   角度原本取到 0.1 度＝3600 個階，但冷卻圈直徑約 40px、周長約 126px，
   一個像素才對應約 3 度：97% 的更新在畫面上根本看不出差別，卻每次都要重畫。
   量化到 CD_DEG_STEP 度之後畫面一樣，重繪次數少一個數量級。

   另外一律先比對再寫：把相同的值寫回去，該元素仍會進重繪佇列
  （textContent 更明顯——指派會換掉子節點，必然失效）。 */
var CD_DEG_STEP = 3;
function cdDegString(ratio) {
  return (Math.round(ratio * 360 / CD_DEG_STEP) * CD_DEG_STEP) + 'deg';
}
function setCdDeg(el, deg) {
  if (!el || el.style.getPropertyValue('--cd-deg') === deg) return;
  el.style.setProperty('--cd-deg', deg);
}
function setCdText(el, text) {
  if (!el || el.textContent === text) return;
  el.textContent = text;
}

function updateBattleSkillBarCds() {
  var bar = $id('battle-skill-bar');
  if (!bar) return false;
  var hasActive = false;
  var slots = bar.children;
  if (!slots || !slots.length) return false;

  for (var i = 0; i < slots.length; i++) {
    var slot = slots[i];
    var snapCd = Number(slot.getAttribute('data-snap-cd')) || 0;
    var snapGt = Number(slot.getAttribute('data-snap-gt')) || 0;
    var totalCd = Number(slot.getAttribute('data-total-cd')) || 5;
    if (snapCd <= 0) continue;

    var cd = slot.getAttribute('data-cd-paused') === 'true' ? snapCd : uiCountdownRemain(snapCd, snapGt);
    var mask = slot.querySelector('.bss-cd-mask');
    var text = slot.querySelector('.bss-cd-text');

    if (cd > 0) {
      hasActive = true;
      var cdRatio = clamp(cd / totalCd, 0, 1);
      var cdDeg = cdDegString(cdRatio);
      var cdText = cd >= 10 ? Math.ceil(cd) + 's' : fmt1(cd) + 's';
      setCdDeg(mask, cdDeg);
      setCdText(text, cdText);
      if (!slot.classList.contains('on-cd')) {
        slot.classList.add('on-cd');
        slot.classList.remove('ready');
      }
    } else {
      slot.removeAttribute('data-snap-cd');
      slot.removeAttribute('data-snap-gt');
      setCdDeg(mask, '0deg');
      setCdText(text, '');
      if (slot.classList.contains('on-cd')) {
        slot.classList.remove('on-cd');
        slot.classList.add('ready');
      }
    }
  }

  var buffBar = $id('battle-buff-bar');
  if (buffBar && buffBar.children.length) {
    for (var bi = 0; bi < buffBar.children.length; bi++) {
      var bBadge = buffBar.children[bi];
      var bUntil = Number(bBadge.getAttribute('data-snap-until')) || 0;
      var bDur = Number(bBadge.getAttribute('data-snap-dur')) || 0;
      if (bUntil <= 0) continue;
      var bRemain = uiBuffBadgeRemain(bBadge);
      var bMask = bBadge.querySelector('.bbb-cd-mask');
      if (bRemain > 0) {
        hasActive = true;
        if (bDur <= 0) bDur = Math.max(bRemain, 1);
        var bRatio = clamp(bRemain / bDur, 0, 1);
        setCdDeg(bMask, cdDegString(bRatio));
      } else {
        setCdDeg(bMask, '0deg');
      }
    }
  }

  var tip = $id('sk-tooltip');
  if (tip && tip.style.display === 'block' && UI.tooltipAnchor && UI.tooltipAnchor.getAttribute && UI.tooltipAnchor.getAttribute('data-snap-until')) {
    var curRemainText = getAnchorRemainText(UI.tooltipAnchor);
    var remainEl = tip.querySelector('.skt-remain');
    if (curRemainText) {
      hasActive = true;
      if (remainEl) {
        setTextIfChanged(remainEl, curRemainText);
      } else {
        var nameEl = tip.querySelector('.skt-name');
        if (nameEl) {
          remainEl = document.createElement('span');
          remainEl.className = 'skt-remain';
          remainEl.textContent = curRemainText;
          nameEl.appendChild(remainEl);
        }
      }
    } else if (remainEl) {
      remainEl.remove();
    }
  }

  return hasActive;
}

// 場景最高階段（當前場景以即時值為準）
function zoneBestOf(z) {
  var header = peekUiPanelData('header') || {};
  var stage = header.stage || {};
  if (stage.zone === z) return stage.best || 1;
  var battle = peekUiPanelData('battle') || {};
  return (battle.zoneProgress && battle.zoneProgress[z] && battle.zoneProgress[z].best) || 1;
}

// 場景通關最高階段（用於解鎖條件判定：前圖 BOSS 必須被擊敗）
function zoneClearedOf(z) {
  var header = peekUiPanelData('header') || {};
  var stage = header.stage || {};
  var battle = peekUiPanelData('battle') || {};
  var zpList = battle.zoneProgressList || [];
  for (var i = 0; i < zpList.length; i++) {
    if (zpList[i].key === z) {
      if (typeof zpList[i].cleared === 'number') return zpList[i].cleared;
      return Math.max(0, (zpList[i].best || 1) - 1);
    }
  }
  var curZp = (battle.zoneProgress && battle.zoneProgress[z]) || {};
  var cleared = Math.floor(Number(curZp.cleared) || 0);
  if (stage.zone === z) {
    return Math.max(cleared, Math.max(1, Number(stage.best) || 1) - 1);
  }
  return Math.max(cleared, Math.max(1, Number(curZp.best) || 1) - 1);
}

function currentZoneBarSignature() {
  var header = peekUiPanelData('header') || {};
  var cur = (header.stage && header.stage.zone) || 'desert';
  return cur + '|' + (ZONES[cur] && ZONES[cur].name);
}

function renderZoneBar() {
  if (typeof WorldMapUI !== 'undefined') WorldMapUI.refresh();
  var signature = currentZoneBarSignature();
  if (UI.zoneBarSignature === signature) return;
  UI.zoneBarSignature = signature;
  var header = peekUiPanelData('header') || {};
  var cur = (header.stage && header.stage.zone) || 'desert';
  var def = ZONES[cur] || ZONES.desert;
  setHtmlIfChanged($id('current-zone-name'), zoneIconHtml(cur, def) + ' ' + esc(def.name));
}

/* ---- 指令在途期間的樂觀顯示 ----
   refreshStageDisplay 每個 uiTick 都會跑，而它讀的是 header 面板快照——那份快照要等
   指令的面板回應回來才會更新。中間這段空窗如果照舊資料重畫，玩家會看到自己的操作被彈回去：
     ・關卡：放開連續後退鍵的瞬間先閃回舊關卡再跳到目標（實際看到 85 →110 → 85）
     ・自動推進：勾選後立刻被取消勾選，多試幾次才「成功」（其實是剛好撞上面板更新）
   有效期用 isUiCommandPending——那把鎖正好在「送出」到「新面板抵達」之間成立，
   面板一到就自動失效，不需要另外設逾時。 */
var _stagePendingStage = null;

function setStagePendingStage(stage) {
  _stagePendingStage = (typeof stage === 'number') ? stage : null;
  refreshStageDisplay();
}

function refreshStageAutoButton(on) {
  var button = $id('st-auto');
  if (!button) return;
  button.setAttribute('aria-pressed', on ? 'true' : 'false');
  button.classList.toggle('active', !!on);
  button.setAttribute('data-tt-title', STR(on ? 2575 : 2576));
  button.setAttribute('data-tt-desc', '<span class="stage-auto-tip-desc">' + STR(2594) + '</span><span class="stage-auto-tip-action">' + STR(on ? 2577 : 2578) + '</span>');
}

function initStageAutoButton() {
  var button = $id('st-auto');
  if (!button) return;
  refreshStageAutoButton(button.getAttribute('aria-pressed') === 'true');
  button.setAttribute('data-ui-pending-key', nodePendingKey('stage-auto'));
  button.addEventListener('click', function () {
    if (isUiCommandPending(nodePendingKey('stage-auto'))) return;
    var on = this.getAttribute('aria-pressed') !== 'true';
    refreshStageAutoButton(on);
    // header 是 autoAdvance 的權威快照；指令完成前不讓舊快照覆蓋玩家操作。
    sendUiCommand('stage.setAutoAdvance', { on: on }, {
      keys: [nodePendingKey('stage-auto')], panels: ['battle', 'header']
    }).catch(function (error) {
      refreshStageDisplay();
      reportUiCommandFailure(STR(197), error, ['battle', 'header']);
    });
  });
}

function refreshStageDisplay(stageOverride) {
  var header = peekUiPanelData('header') || {};
  var stg = header.stage;
  if (!stg) return;
  var znd = uiCurrentZoneDef(header);
  var label = $id('stage-label');
  var best = $id('stage-best');
  if (_stagePendingStage !== null && !isUiCommandPending(nodePendingKey('stage'))) {
    _stagePendingStage = null; // 新資料已到，樂觀值退場
  }
  var displayStage = typeof stageOverride === 'number'
    ? stageOverride
    : (UI.stageHold.active && typeof UI.stageHold.targetStage === 'number'
      ? UI.stageHold.targetStage
      : (_stagePendingStage !== null ? _stagePendingStage : stg.current));
  setHtmlIfChanged(label, STR(629, zoneIconHtml(stg.zone || 'desert', znd), displayStage));
  setTextIfChanged(best, STR(630, stg.best, zoneMaxStage(stg.zone)));
  if (!isUiCommandPending(nodePendingKey('stage-auto'))) refreshStageAutoButton(stg.autoAdvance);
}

function refreshCombatPauseButton() {
  var btn = $id('btn-combat-pause');
  var detailBtn = $id('btn-detail-combat-pause');
  var paused = !!(UI_WORKER_STATE.view && UI_WORKER_STATE.view.paused);
  [btn, detailBtn].forEach(function (el) {
    if (!el) return;
    var pressed = paused ? 'true' : 'false';
    if (el.getAttribute('aria-pressed') === pressed) return;
    el.setAttribute('aria-pressed', pressed);
    setTextIfChanged(el, paused ? STR(631) : STR(632));
    el.setAttribute('data-tt-title', STR(633));
    el.setAttribute('data-tt-desc', paused ? STR(634) : STR(635));
    el.classList.toggle('active', paused);
  });
}

function playerShieldMax(entity) {
  if (!entity) return 0;
  return Math.max(0, entity.shieldMax || 0);
}
function renderPlayerShieldBar(prefix, entity, stats) {
  var shieldBar = $id(prefix + '-shield');
  if (!shieldBar || !entity || !stats) return;
  var shield = Math.max(0, entity.shield || 0);
  var shieldMax = playerShieldMax(entity);
  if (shield > 0.5 && shieldMax > 0) {
    setStyleIfChanged(shieldBar, 'display', 'block');
    setStyleIfChanged(shieldBar, 'width', clamp(shield / shieldMax * 100, 0, 100) + '%');
  } else {
    setStyleIfChanged(shieldBar, 'display', 'none');
    setStyleIfChanged(shieldBar, 'width', '0%');
  }
}
function playerShieldText(entity) {
  var shield = entity ? Math.max(0, entity.shield || 0) : 0;
  return shield > 0.5 ? '<span style="color:var(--info)">+' + fmt(shield) + '</span>' : '';
}

// 多敵人時名稱維持單行，寬度不足就縮小字體，不使用省略號截斷。
/* 讀寫分三段，不要交錯。

   原本是逐隻怪「寫 fontSize → 讀 clientWidth/computedStyle/scrollWidth → 寫 fontSize」，
   每一次讀取都落在寫入之後，於是瀏覽器被迫把整份文件重新排版——次數等於敵人數量。
   而排版成本取決於整份文件多大，不是敵人多少：裝備頁與神鑄頁各掛著一份九百多格的
   背包格線時，實測換一波怪要 37～49 ms，全部卡在主執行緒上。

   改成「全部寫完 → 全部讀完 → 全部寫回」，一次換波只重排一次。 */
function fitEnemyNames(party) {
  if (!party) return;
  var names = party.querySelectorAll('.enemy-name');
  var ni;
  for (ni = 0; ni < names.length; ni++) names[ni].style.fontSize = '';
  var measured = [];
  for (ni = 0; ni < names.length; ni++) {
    var nameEl = names[ni];
    var card = nameEl.closest ? nameEl.closest('.enemy-card') : null;
    if (!card) continue;
    measured.push({
      el: nameEl,
      available: Math.max(1, card.clientWidth - 6),
      baseSize: parseFloat(window.getComputedStyle(nameEl).fontSize) || 10,
      naturalWidth: nameEl.scrollWidth
    });
  }
  for (ni = 0; ni < measured.length; ni++) {
    var m = measured[ni];
    if (m.naturalWidth > m.available) {
      m.el.style.fontSize = Math.max(10, m.baseSize * m.available / m.naturalWidth) + 'px';
    }
  }
}

/* ---- 敵人階級與站位（新版戰鬥）----
   階級只影響「顯示」：圖示、名稱顏色、血條顏色與外框；數值差異在模擬層決定。
   格位由 js/battlefield.js 在出怪時寫入 enemy.cell = { col, row, w, h }；
   主執行緒不重算站位，只照著擺——BF_COLS/BF_ROWS 由 data.js 提供（參數表可調）。 */
var ENEMY_RANK_ICONS = { normal: '', elite: '💀', boss: '👑' };

function enemyRankOf(enemy) {
  if (!enemy) return 'normal';
  if (enemy.isBoss) return 'boss';
  return enemy.elite ? 'elite' : 'normal';
}
function battlefieldCols() {
  return (typeof BF_COLS === 'number' && BF_COLS > 0) ? BF_COLS : 4;
}
function battlefieldRows() {
  return (typeof BF_ROWS === 'number' && BF_ROWS > 0) ? BF_ROWS : 4;
}
function enemyCellSignature(enemy) {
  var cell = enemy && enemy.cell;
  if (!cell) return '-';
  return cell.col + ',' + cell.row + ',' + (cell.w || 1) + ',' + (cell.h || 1);
}
/* 棋盤格線：每一格放一個空的虛線方框當底圖，讓玩家看得出敵人站在哪一格。
   純視覺，不參與命中判定；擺在敵人卡片之前，z-index 低於卡片與浮字。 */
function battlefieldGuideHtml() {
  var cols = battlefieldCols(), rows = battlefieldRows();
  var html = '';
  for (var r = 1; r <= rows; r++) {
    for (var c = 1; c <= cols; c++) {
      html += '<div class="bf-cell-guide" aria-hidden="true" style="grid-column:' + c + ';grid-row:' + r + '"></div>';
    }
  }
  return html;
}

/* 卡片的 grid 定位；沒有格位資訊（舊存檔的殘留敵人、高塔）時不寫 style，交由自動流排。 */
function enemyCellStyle(enemy) {
  var cell = enemy && enemy.cell;
  if (!cell || !(cell.col > 0) || !(cell.row > 0)) return '';
  return ' style="grid-column:' + cell.col + ' / span ' + (cell.w || 1) +
    ';grid-row:' + cell.row + ' / span ' + (cell.h || 1) + '"';
}

function enemyNameText(enemy) {
  var attr = typeof skill2CurrentEnemyAttr === 'function' ? skill2CurrentEnemyAttr(enemy) : enemy.attr;
  var element = ELEM_INFO[attr] || (enemy.isBoss && ENCHANTS[enemy.elem]);
  var icon = element && element.emoji;
  var name = enemy.name || '';
  return icon ? icon + (name ? '\u00a0' + name : '') : name;
}
function enemyFloatLayerId(enemy, index) {
  var id = enemy && enemy.floatSel;
  return /^mv-float-\d+$/.test(id || '') ? id : 'mv-float-' + index;
}

function ensureRetainedEnemyFloatLayer(party) {
  var container = party.parentNode && typeof party.parentNode.appendChild === 'function' ? party.parentNode : party;
  var host = container.querySelector ? container.querySelector('.enemy-float-retained') : null;
  if (host && host.parentNode === party) container.appendChild(host);
  if (host) return host;
  host = document.createElement('div');
  host.className = 'float-layer enemy-float-retained';
  host.id = 'mv-float-retained';
  container.appendChild(host);
  return host;
}

/* 敵人卡片因死亡清除或站位變更而重建時，保留仍在播放的浮字節點。
   floatSel 是同一敵人的穩定識別，不能用目前陣列索引判斷是否同一張卡片。 */
function rebuildEnemyParty(party, html) {
  var oldLayers = {};
  var oldDeathStates = {};
  var container = party.parentNode && typeof party.parentNode.appendChild === 'function' ? party.parentNode : party;
  var retained = ensureRetainedEnemyFloatLayer(party);
  var oldCards = party.querySelectorAll ? party.querySelectorAll('.enemy-card') : [];
  for (var ci = 0; ci < oldCards.length; ci++) {
    var oldCard = oldCards[ci];
    var oldCardLayer = oldCard.querySelector ? oldCard.querySelector('.float-layer') : null;
    if (!oldCardLayer || !oldCardLayer.id || !oldCard.classList || !oldCard.classList.contains('is-dead')) continue;
    oldDeathStates[oldCardLayer.id] = { startedAt: oldCard._deathFadeStartedAt || Date.now() };
  }
  var layers = container.querySelectorAll
    ? container.querySelectorAll('.enemy-card .float-layer, .enemy-float-retained > .float-layer')
    : party.querySelectorAll('.enemy-card .float-layer, .enemy-float-retained > .float-layer');
  for (var i = 0; i < layers.length; i++) oldLayers[layers[i].id] = layers[i];
  party.innerHTML = html;
  retained = ensureRetainedEnemyFloatLayer(party);
  for (var deathId in oldDeathStates) {
    if (!Object.prototype.hasOwnProperty.call(oldDeathStates, deathId)) continue;
    var nextDeathLayer = party.querySelector('#' + deathId);
    var nextDeathCard = nextDeathLayer && nextDeathLayer.closest ? nextDeathLayer.closest('.enemy-card') : null;
    if (!nextDeathCard) continue;
    var deathState = oldDeathStates[deathId];
    nextDeathCard.classList.add('is-dead');
    nextDeathCard._deathFadeStartedAt = deathState.startedAt;
    var elapsed = Math.min(2000, Math.max(0, Date.now() - deathState.startedAt));
    var children = nextDeathCard.children || [];
    for (var childIndex = 0; childIndex < children.length; childIndex++) {
      if (children[childIndex].classList && children[childIndex].classList.contains('float-layer')) continue;
      children[childIndex].style.animationDelay = '-' + (elapsed / 1000) + 's';
    }
  }
  for (var id in oldLayers) {
    if (!Object.prototype.hasOwnProperty.call(oldLayers, id)) continue;
    var nextLayer = party.querySelector('#' + id);
    var oldLayer = oldLayers[id];
    if (nextLayer && nextLayer !== oldLayer) {
      while (oldLayer.firstChild) nextLayer.appendChild(oldLayer.firstChild);
      var lastMissAt = oldLayer.getAttribute('data-last-miss-at');
      if (lastMissAt !== null) nextLayer.setAttribute('data-last-miss-at', lastMissAt);
      // Remove the now-empty old layer; duplicate IDs make later float routing nondeterministic.
      if (oldLayer.parentNode) oldLayer.parentNode.removeChild(oldLayer);
    } else {
      // 敵人死亡倒數結束後，卡片會被移出 party；把它的整個浮字圖層
      // 留在持久層，否則 DOM 重建會連同仍在播放／延遲中的數字一起移除。
      retained.appendChild(oldLayer);
    }
  }
}

/* 資源圓瓶沿用 TICK 視圖；護盾容量仍由 battle panel 的權威值提供。 */
function renderBattleResourceOrbs() {
  var view = viewState() || {};
  var battle = uiBattlePanelSnapshot() || {};
  var p = combatPlayerOfBattleSnapshot(battle) || {};
  function value(tickValue, panelValue) {
    return Math.max(0, Number.isFinite(tickValue) ? tickValue : (Number(panelValue) || 0));
  }
  var hp = value(view.hp, p.hp), hpMax = value(view.hpMax, p.maxHp);
  var mp = value(view.mp, p.mp), mpMax = value(view.mpMax, p.maxMp);
  var shield = value(view.shield, p.shield);
  var shieldMax = Math.max(shield, value(p.shieldMax, 0));
  function fill(id, current, max) {
    var el = $id(id);
    var ratio = max > 0 ? clamp(current / max, 0, 1) : 0;
    setStyleIfChanged(el, 'height', (ratio * 100) + '%');
    setAttrIfChanged(el, 'data-level', ratio <= 0 ? 'empty' : (ratio >= 1 ? 'full' : 'partial'));
  }
  fill('battle-health-fill', hp, hpMax);
  fill('battle-mana-fill', mp, mpMax);
  fill('battle-shield-fill', shield, shieldMax);
  var hpDesc = STR(425, fmtFull(hp), fmtFull(hpMax), fmtFull(shield), fmtFull(shieldMax));
  var mpDesc = STR(426, fmtFull(mp), fmtFull(mpMax));
  setAttrIfChanged($id('battle-health-orb'), 'data-tt-desc', hpDesc);
  setAttrIfChanged($id('battle-health-orb'), 'aria-label', hpDesc.replace('<br>', '，'));
  setAttrIfChanged($id('battle-mana-orb'), 'data-tt-desc', mpDesc);
  setAttrIfChanged($id('battle-mana-orb'), 'aria-label', mpDesc);
}

function renderEnemyFrenzy(battleSnapshot, view) {
  var el = $id('battle-frenzy');
  if (!el) return;
  var field = battleSnapshot.field || {};
  var tower = battleSnapshot.tower || {};
  var enemies = view.towerActive ? towerCombatBosses(tower)
    : (Array.isArray(field.monsters) ? field.monsters : (field.monster ? [field.monster] : []));
  var pct = enemyFrenzyAverage(enemies, Number(battleSnapshot.gt) || 0);
  var channel = Math.round(255 * (1 - Math.min(100, pct) / 100));
  setTextIfChanged(el, STR(636, Math.round(pct)));
  setStyleIfChanged(el, 'color', 'rgb(255, ' + channel + ', ' + channel + ')');
}

function renderBattle() {
  if (typeof DemonRealmUI !== 'undefined') DemonRealmUI.render((peekUiPanelData('battle') || {}).demonRealm);
  var headerSnapshot = uiHeaderPanelSnapshot() || {};
  var battleSnapshot = uiBattlePanelSnapshot() || {};
  var view = viewState() || {};
  renderEnemyFrenzy(battleSnapshot, view);
  renderTowerCanvasHud(battleSnapshot, view);
  var st = headerSnapshot.stats || { hp: view.hpMax || 1, mp: view.mpMax || 1 };
  renderZoneBar();
  refreshStageDisplay();
  refreshCombatPauseButton();
  renderQuestBar();

  var field = battleSnapshot.field || {};
  var inTowerCombat = towerCombatActive(battleSnapshot);
  var panelPlayer = combatPlayerOfBattleSnapshot(battleSnapshot);
  var p = panelPlayer ? Object.assign({}, panelPlayer) : {
    hp: view.hp || 0, maxHp: view.hpMax || 1,
    mp: view.mp || 0, maxMp: view.mpMax || 1,
    shield: view.shield || 0,
    effects: {}, buffs: {}, dots: [], skillCds: {}
  };
  /* battle panel 是低頻快照，戰鬥中的血／魔／護盾則由 TICK 高頻視圖更新。
     只合併這幾個即時數值，保留 panel 的狀態、技能冷卻與 shieldMax，避免
     護盾數值已減少但條寬仍停在舊快照。 */
  if (typeof view.hp === 'number' && isFinite(view.hp)) p.hp = view.hp;
  if (typeof view.mp === 'number' && isFinite(view.mp)) p.mp = view.mp;
  if (typeof view.shield === 'number' && isFinite(view.shield)) p.shield = view.shield;
  if (typeof view.hpMax === 'number' && isFinite(view.hpMax) && view.hpMax > 0) p.maxHp = view.hpMax;
  if (typeof view.mpMax === 'number' && isFinite(view.mpMax) && view.mpMax > 0) p.maxMp = view.mpMax;
  if (p) {
    var php = clamp(p.hp / st.hp * 100, 0, 100);
    setStyleIfChanged($id('pv-hp'), 'width', php + '%');
    renderPlayerShieldBar('pv', p, st);
    setHtmlIfChanged($id('pv-hptext'), fmt(Math.max(0, p.hp)) + playerShieldText(p) + ' / ' + fmt(st.hp));
    // 倒數一律扣掉「快照拍照到現在」經過的時間，才會是逐幀前進的碼錶
    /* 復活倒數在 FIELD 上，不在玩家實體上（見 js/combat.js onPlayerFieldDeath）。 */
    var reviveLeft = inTowerCombat ? 0 : uiCountdownRemain(field.reviveCd, battleSnapshot.gt);
    setTextIfChanged($id('pv-status'), reviveLeft > 0 ? (STR(637, fmt1(reviveLeft))) : entStatus(p));
    renderMpSkill(p, 'pv', st, battleSnapshot.gt);
    renderBattleSkillBar(p, battleSnapshot.gt);
  }
  // 與戰鬥引擎共用敵人集合，避免相容欄位仍有目標時畫面誤判為空。
  var enemies = Array.isArray(field.monsters) ? field.monsters.slice() : (field.monster ? [field.monster] : []);
  enemies = enemies.filter(function (enemy) {
    return enemy && (enemy.hp > 0 || (enemy._rewarded && Number(enemy._deathClearCd) > 0));
  });
  var party = $id('mv-party');
  if (!party) return;
  /* Canvas 戰鬥模式：敵方畫面（棋盤、卡片、死亡淡出）整個由 PixiJS 渲染器負責，
     它自己訂閱 battle 面板（約 5Hz，比本函式的 400ms 節流更即時）。
     上面的玩家 HUD（血魔條、技能列、狀態）更新仍照舊執行——節點已移入 #player-hud。 */
  if (typeof BattleRenderer !== 'undefined' && BattleRenderer.active()) return;
  var scene = party.closest ? party.closest('.battle-scene') : null;
  // 新版戰鬥：敵方固定 4×4 棋盤，版面不再隨敵人數量變動——我方永遠靠左，棋盤永遠佔滿右側。
  if (scene) scene.classList.add('multi-enemy');
  if (scene) scene.classList.add('multi-enemy-layout');
  // 棋盤永遠存在（空場也是），所以格線與 grid 版型不隨敵人數量開關，避免波次之間閃動。
  party.className = 'enemy-party enemy-grid enemy-count-' + enemies.length;
  party.style.setProperty('--bf-cols', battlefieldCols());
  party.style.setProperty('--bf-rows', battlefieldRows());
  var guideHtml = battlefieldGuideHtml();
  if (!enemies.length) {
    if (party.getAttribute('data-enemy-signature') !== 'empty') {
      /* 野外空場不再顯示「搜索敵人中」：空場只是波次之間的過場，不是狀態。 */
      rebuildEnemyParty(party, guideHtml + (view.towerActive ? '<div class="enemy-empty">' + STR(448) + '</div>' : ''));
      party.setAttribute('data-enemy-signature', 'empty');
      uiInvalidateFloatLayout();
      if (typeof vfxInvalidateLayout === 'function') vfxInvalidateLayout();
    }
    flushPendingEnemyFloats(battleSnapshot);
    return;
  }
  // 站位也要納入簽章：敵人身分沒變但格位變了（例如新一波剛好同名同級）仍須重建 DOM。
  var enemySignature = enemies.map(function (enemy, index) {
    return enemyFloatLayerId(enemy, index) + ':' + enemy.name + ':' + enemy.level + ':' + enemyRankOf(enemy) + ':' + enemyCellSignature(enemy);
  }).join('|');
  var partyHtml = guideHtml;
  for (var ei = 0; ei < enemies.length; ei++) {
    var enemy = enemies[ei];
    var icon = (enemy.img && !enemy.imgFailed)
      ? '<img src="images/' + enemy.img + '" class="cb-icon monster" onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'inline\';">' +
      '<span class="enemy-emoji-fallback" style="display:none;">' + (enemy.emoji || '👾') + '</span>'
      : '<span class="enemy-emoji-fallback">' + (enemy.emoji || '👾') + '</span>';
    var enemyHp = clamp(enemy.hp / enemy.maxHp * 100, 0, 100);
    var enemyShield = enemy.shield > 0.5 ? '<span class="enemy-shield">+' + fmt(Math.max(0, enemy.shield)) + '</span>' : '';
    var rank = enemyRankOf(enemy);                       // normal / elite / boss
    var rankIcon = ENEMY_RANK_ICONS[rank] || '';         // 小怪無圖示、菁英骷髏頭、BOSS 專屬圖標
    partyHtml += '<div class="enemy-card enemy-rank-' + rank + '"' + enemyCellStyle(enemy) + '>' +
      '<div class="float-layer" id="' + enemyFloatLayerId(enemy, ei) + '"></div>' +
      (rankIcon ? '<div class="enemy-rank-icon">' + rankIcon + '</div>' : '') + icon +
      '<div class="enemy-name">' + esc(enemyNameText(enemy)) + '</div>' +
      '<div class="enemy-hp hp-bar"><div class="hp-fill monster" style="width:' + enemyHp + '%"></div><span class="hp-text">' + fmt(Math.max(0, enemy.hp)) + enemyShield + ' / ' + fmt(enemy.maxHp) + '</span></div>' +
      '<div class="enemy-status" data-enemy-buff-tip data-enemy-index="' + ei + '">' + entStatus(enemy) + '</div></div>';
  }
  // 只有換波、敵人數量或敵人身分變化時才重建 DOM；避免刪除尚未播完的傷害浮字。
  if (party.getAttribute('data-enemy-signature') !== enemySignature) {
    rebuildEnemyParty(party, partyHtml);
    party.setAttribute('data-enemy-signature', enemySignature);
    UI.battleLayoutDirty = true;
    uiInvalidateFloatLayout();
      if (typeof vfxInvalidateLayout === 'function') vfxInvalidateLayout();
  }
  if (UI.battleLayoutDirty) {
    fitEnemyNames(party);
    UI.battleLayoutDirty = false;
  }
  var cards = party.querySelectorAll('.enemy-card');
  var recentEnemyDamageFloats = document.querySelectorAll ? document.querySelectorAll('.enemy-hit-float') : [];
  var recentEnemyDamageAt = Date.now();
  for (var ci = 0; ci < cards.length && ci < enemies.length; ci++) {
    var card = cards[ci];
    var liveEnemy = enemies[ci];
    // 死亡卡片會保留到 deathClearCd 結束；淡出期間不要再用後續快照把
    // 血條／文字重設為 0，也不要重播致死血條動畫，避免畫面中途閃動。
    if (liveEnemy.hp <= 0 && card.classList.contains('is-dead')) continue;
    var fill = card.querySelector('.enemy-hp .hp-fill');
    var hpText = card.querySelector('.enemy-hp .hp-text');
    var status = card.querySelector('.enemy-status');
    setTextIfChanged(card.querySelector('.enemy-name'), enemyNameText(liveEnemy));
    var liveEnemyFloatId = enemyFloatLayerId(liveEnemy, ci);
    var instantKillFloat = liveEnemy.hp <= 0 && hasRecentEnemyDamageFloat(liveEnemyFloatId, recentEnemyDamageFloats, recentEnemyDamageAt);
    if (instantKillFloat) {
      animatePendingEnemyKill(liveEnemy, liveEnemyFloatId, 'dmg enemy-attack', battleSnapshot, card);
    } else {
      setStyleIfChanged(fill, 'width', clamp(liveEnemy.hp / liveEnemy.maxHp * 100, 0, 100) + '%');
    }
    setHtmlIfChanged(hpText, fmt(Math.max(0, liveEnemy.hp)) + (liveEnemy.shield > 0.5 ? '<span class="enemy-shield">+' + fmt(Math.max(0, liveEnemy.shield)) + '</span>' : '') + ' / ' + fmt(liveEnemy.maxHp));
    if (status) {
      if (status.getAttribute('data-enemy-index') !== String(ci)) status.setAttribute('data-enemy-index', String(ci));
      setHtmlIfChanged(status, entStatus(liveEnemy));
    }
    if (liveEnemy.hp > 0) card._deathFadeStartedAt = 0;
    else if (!card.classList.contains('is-dead')) card._deathFadeStartedAt = Date.now();
    // Worker 不會為死亡倒數的每個 tick 都送 Snapshot；只切一次 class，交由 CSS 連續淡出。
    // float-layer 不參與動畫，讓擊殺傷害字在敵人本體淡出期間完整播完。
    card.classList.toggle('is-dead', liveEnemy.hp <= 0);
  }
  flushPendingEnemyFloats(battleSnapshot);
}


function isInternalServer() {
  var loc = (typeof window !== 'undefined' && window.location) || (typeof location !== 'undefined' && location);
  if (!loc) return false;
  var host = loc.hostname || '';
  var proto = loc.protocol || '';
  if (proto === 'file:') return true;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0' || host === '[::1]') return true;
  if (/^192\.168\.\d+\.\d+$/.test(host) || /^10\.\d+\.\d+\.\d+$/.test(host) || /^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(host)) return true;
  if (host.endsWith('.local') || host.endsWith('.test')) return true;
  return false;
}

function itemMatchesKeyword(it, keyword) {
  if (!it || !keyword) return true;
  var kw = String(keyword).trim().toLowerCase();
  if (!kw) return true;

  // 1. 檢查裝備名稱
  if (it.name && it.name.toLowerCase().indexOf(kw) !== -1) return true;

  // 2. 檢查部位與武器類型
  if (it.slot && typeof SLOT_INFO !== 'undefined' && SLOT_INFO[it.slot]) {
    if (SLOT_INFO[it.slot].name && SLOT_INFO[it.slot].name.toLowerCase().indexOf(kw) !== -1) return true;
  }
  if (it.weaponType && typeof WEAPON_TYPES !== 'undefined' && WEAPON_TYPES[it.weaponType]) {
    if (WEAPON_TYPES[it.weaponType].name && WEAPON_TYPES[it.weaponType].name.toLowerCase().indexOf(kw) !== -1) return true;
  }

  // 3. 檢查詞條 (Affixes)
  if (Array.isArray(it.affixes)) {
    for (var i = 0; i < it.affixes.length; i++) {
      var a = it.affixes[i];
      if (!a) continue;
      if (typeof AFFIX_POOL !== 'undefined' && AFFIX_POOL[a.key]) {
        var def = AFFIX_POOL[a.key];
        if (def.name && def.name.toLowerCase().indexOf(kw) !== -1) return true;
      }
      if (a.key && a.key.toLowerCase().indexOf(kw) !== -1) return true;
    }
  }

  // 4. 檢查傳奇特效 (it.passive)
  if (it.passive) {
    if (typeof PASSIVE_POOL !== 'undefined' && PASSIVE_POOL[it.passive.key]) {
      var pDef = PASSIVE_POOL[it.passive.key];
      if (pDef.name && pDef.name.toLowerCase().indexOf(kw) !== -1) return true;
      if (pDef.desc && pDef.desc.toLowerCase().indexOf(kw) !== -1) return true;
    }
    if (typeof passiveLine === 'function') {
      var pText = passiveLine(it, it.passive);
      if (pText && pText.toLowerCase().indexOf(kw) !== -1) return true;
    }
    if (it.passive.key && it.passive.key.toLowerCase().indexOf(kw) !== -1) return true;
  }

  // 5. 檢查神鑄創世特效 (it.godPassives)
  if (Array.isArray(it.godPassives) && typeof GODFORGE_POOL !== 'undefined') {
    for (var j = 0; j < it.godPassives.length; j++) {
      var gp = it.godPassives[j];
      var gDef = GODFORGE_POOL[gp.key];
      if (gDef) {
        if (gDef.name && gDef.name.toLowerCase().indexOf(kw) !== -1) return true;
        if (gDef.desc && gDef.desc.toLowerCase().indexOf(kw) !== -1) return true;
      }
      if (gp.key && gp.key.toLowerCase().indexOf(kw) !== -1) return true;
    }
  }

  // 6. 檢查附魔 (it.enchants)
  var enchants = typeof itemEnchants === 'function' ? itemEnchants(it) : (it.enchants || []);
  if (Array.isArray(enchants)) {
    for (var k = 0; k < enchants.length; k++) {
      var en = enchants[k];
      if (!en) continue;
      if (typeof ENCHANTS !== 'undefined' && ENCHANTS[en.key]) {
        var eDef = ENCHANTS[en.key];
        if (eDef.name && eDef.name.toLowerCase().indexOf(kw) !== -1) return true;
      }
      if (typeof enchantLine === 'function') {
        var eText = enchantLine(it, en);
        if (eText && eText.toLowerCase().indexOf(kw) !== -1) return true;
      }
    }
  }

  return false;
}

var invKeywordDebounceTimer = null;

function updateInventoryKeywordFilter() {
  var box = $id('inventory-grid');
  if (!box) return;
  var kwInput = $id('inv-keyword-filter');
  var isInternal = isInternalServer();
  if (kwInput) {
    kwInput.style.display = isInternal ? 'inline-block' : 'none';
  }
  var filterKeyword = (kwInput && kwInput.style.display !== 'none') ? kwInput.value.trim() : '';
  var priorKeyword = UI.inventoryKeywordQuery || '';
  UI.inventoryKeywordQuery = filterKeyword;
  if (filterKeyword) {
    var fullSnapshot = peekUiPanelData('inv');
    if (!inventoryViewHasFullDetails(fullSnapshot)) {
      requestPanelData('inv', true, { full: true });
      return;
    }
  } else if (priorKeyword) {
    delete UI_WORKER_STATE.panelQueued.inv;
    requestPanelData('inv', true);
    return;
  }
  renderInventory();
}

function onKeywordFilterInput() {
  if (invKeywordDebounceTimer) clearTimeout(invKeywordDebounceTimer);
  invKeywordDebounceTimer = setTimeout(function () {
    updateInventoryKeywordFilter();
  }, 40);
}

/* ---- 裝備分頁 ---- */
/* compact＝背包格專用：整排菱形由單一元素加偽元素畫出（css/style.css 的 .ancient-star-lite），
   不逐顆建立 span。背包格同時掛上百格，節點數直接決定每次樣式／版面重算的成本。
   格內的星星只有「菱形外框」一種外觀，所以不必保留每顆的神鑄順序 class。 */
function ancientStarBadgeHTML(it, compact) {
  var count = getItemAncientCount(it);
  if (!count) return '';
  var shown = Math.min(7, count);
  if (compact) {
    return '<span class="ancient-star-badge ancient-star-lite ancient-star-lite-' + shown +
      '" aria-label="' + STR(1184, count) + '"></span>';
  }
  var stars = '';
  var orders = divineForgeAncientOrders(it);
  for (var i = 0; i < shown - orders.length; i++) stars += '<span class="ancient-star">✡</span>';
  for (var j = 0; j < orders.length; j++) stars += '<span class="ancient-star' + ancientForgeAffixClass(Number(orders[j])) + '">✡</span>';
  var overlapClass = shown > 4 ? ' overlap' : '';
  return '<span class="ancient-star-badge' + overlapClass + '" aria-label="' + STR(1184, count) + '">' + stars + '</span>';
}
function itemIconFile(it, info) {
  return equipIconFile(it) || (info && info.icon) || '';
}
function itemCellHTML(it, source, extraClass, pendingKey) {
  var frameColor = itemFrameColor(it.rarity);
  var effClass = itemRarityEffectClass(it.rarity);
  var info = SLOT_INFO[it.slot];
  var iconFile = itemIconFile(it, info);
  var iconHtml = iconFile ? '<img src="images/' + iconFile + '" class="item-icon">' : '<span class="ic-emoji">' + info.emoji + '</span>';
  // data-eqslots：此「實例」可裝入的欄位（武器依類型而異），供選取比對用
  var eqSlots = (typeof equipSlotsForItem === 'function')
    ? equipSlotsForItem(it, uiAsuraDualWield()).join(',') : it.slot;
  // item-forged：流光由 ForgedFx 統一畫在背包共用的一張 canvas 上（js/ui-forged-fx.js），格內不放流光節點
  var forgedClass = divineForgeBaseRarity(it.rarity) !== it.rarity ? ' item-forged' : '';
  return '<div class="item-cell' + effClass + forgedClass + (extraClass || '') + '" data-id="' + it.id + '" data-src="' + source + '" data-slot="' + it.slot + '" data-eqslots="' + eqSlots + '"' +
    (pendingKey ? pendingUiButtonAttributes(pendingKey) : '') + ' ' +
    'style="--item-frame-color:' + frameColor + ';border-color:var(--item-frame-color);box-shadow:inset 0 0 12px ' + frameColor + '33' +
    // 精簡流光沒有自己的內側光暈（遮罩會吃掉），改由格子的 box-shadow 帶：55% ≈ #8c
    (forgedClass ? ',inset 0 0 5px ' + frameColor + '8c' : '') + '">' +
    iconHtml +
    ancientStarBadgeHTML(it, true) +
    (it.upgrade ? '<span class="ic-up">+' + it.upgrade + '</span>' : '') +
    (itemEnchants(it).length ? '<span class="ic-enc">' + (ENCHANTS[itemEnchants(it)[0].key] || {}).emoji +
      (itemEnchants(it).length > 1 ? '×' + itemEnchants(it).length : '') + '</span>' : '') +
    itemRuneBadgeHTML(it) +
    (it.locked ? '<span class="ic-lock">🔒</span>' : '') +
    (it.synthesized ? '<span class="ic-syn">✦</span>' : '') +
    '<span class="ic-lv">' + it.level + '</span>' +
    '</div>';
}

/* ---- 格線增量更新 ----
   背包格線原本每次都整份 `innerHTML` 重建。實測後期背包 934 格：
   字串組裝 2.6 ms、建立節點 39 ms，接著 applyInventoryVisibleRows 又付 106 ms
   （整份重建讓版面失效，之後第一次讀取就強制重排），單次 renderInventory 約 210 ms。
   戰鬥中每掉一件裝備就重建一次，玩家按鈕點下去剛好撞上，就是「半秒才有反應」，
   而且背包越滿越慢——100 格 12 ms、900 格 190 ms。

   改成逐格比對：把該格產生的 HTML 當成指紋掛在節點上，指紋沒變就完全不碰那個節點。
   掉一件裝備＝新增一格，其餘九百多格原封不動，版面也不會整份失效。

   ⚠️ 選取態（selected / dimmed / inventory-selection-match）**不可**寫進指紋——
   那三個 class 由 updateSelectionUI() 在每次渲染後統一重貼；寫進指紋的話，
   單純換個選取就會讓大量格子指紋改變而整份重建，等於白做。 */
var _itemCellFactory = null;

function itemCellNodeFromHtml(html) {
  if (!_itemCellFactory) _itemCellFactory = document.createElement('div');
  _itemCellFactory.innerHTML = html;
  var node = _itemCellFactory.firstElementChild;
  if (!node) return null;
  _itemCellFactory.removeChild(node);
  node._cellHtml = html;
  return node;
}

/* 測試替身的 DOM（tests/init-ui-smoke.test.cjs）沒有節點層級 API：
   偵測不到就退回整份寫入，行為與改動前完全一致。 */
function supportsIncrementalCells(box) {
  return !!box && box.firstElementChild !== undefined &&
    typeof box.insertBefore === 'function' &&
    typeof box.removeChild === 'function' &&
    typeof box.replaceChild === 'function' &&
    typeof document !== 'undefined' && typeof document.createElement === 'function';
}

/* keys[i] 是第 i 格的識別（裝備用 item.id），htmls[i] 是它現在該長的樣子。
   兩個陣列等長，順序即畫面順序。 */
function syncItemGridCells(box, keys, htmls) {
  if (!box) return;
  box._inventoryCellPool = null;
  var fx = box.id === 'inventory-grid' && typeof ForgedFx !== 'undefined' ? ForgedFx : null;
  var changed = syncItemGridCellsCore(box, keys, htmls, fx && fx.canvasFor(box));
  if (fx && changed) fx.invalidate(box);
}

function inventoryCellPart(cell, name, tag) {
  var part = cell._inventoryParts[name];
  if (part) return part;
  part = document.createElement(tag || 'span');
  part.className = name;
  cell.appendChild(part);
  cell._inventoryParts[name] = part;
  return part;
}

function updateInventoryCellText(cell, name, value) {
  var part = cell._inventoryParts[name];
  if (value) {
    part = part || inventoryCellPart(cell, name);
    setTextIfChanged(part, value);
  }
  if (part && part.hidden !== !value) part.hidden = !value;
}

function bindInventoryPoolCell(cell, item, source, extraClass, pendingKey, asura) {
  var baseRarity = divineForgeBaseRarity(item.rarity);
  var forged = baseRarity !== item.rarity;
  var classes = 'item-cell inventory-pooled-cell' + itemRarityEffectClass(item.rarity) + (forged ? ' item-forged' : '') + extraClass;
  var rebound = cell.getAttribute('data-id') !== String(item.id) || cell.getAttribute('data-src') !== source;
  if (rebound) clearInventoryPoolHover(cell);
  if (cell._inventoryBaseClass !== classes || rebound) {
    cell.className = classes;
    cell._inventoryBaseClass = classes;
  }
  setAttrIfChanged(cell, 'data-id', item.id);
  setAttrIfChanged(cell, 'data-slot', item.slot);
  setAttrIfChanged(cell, 'data-src', source);
  setAttrIfChanged(cell, 'data-eqslots', typeof equipSlotsForItem === 'function' ? equipSlotsForItem(item, asura).join(',') : item.slot);
  setAttrIfChanged(cell, 'data-ui-pending-key', pendingKey);
  if (isUiCommandPending(pendingKey)) setAttrIfChanged(cell, 'disabled', '');
  else removeAttrIfPresent(cell, 'disabled');

  var color = itemFrameColor(item.rarity);
  if (cell._inventoryColor !== color || cell._inventoryForged !== forged) {
    cell.style.setProperty('--item-frame-color', color);
    cell.style.borderColor = 'var(--item-frame-color)';
    cell.style.boxShadow = 'inset 0 0 12px ' + color + '33' + (forged ? ',inset 0 0 5px ' + color + '8c' : '');
    cell._inventoryColor = color;
    cell._inventoryForged = forged;
  }

  var info = SLOT_INFO[item.slot];
  var iconFile = itemIconFile(item, info);
  var icon = cell._inventoryParts['item-icon'];
  if (iconFile) {
    icon = icon || inventoryCellPart(cell, 'item-icon', 'img');
    setAttrIfChanged(icon, 'src', 'images/' + iconFile);
  }
  if (icon && icon.hidden !== !iconFile) icon.hidden = !iconFile;
  updateInventoryCellText(cell, 'ic-emoji', iconFile ? '' : info.emoji);

  var count = getItemAncientCount(item);
  var stars = cell._inventoryParts['ancient-star-badge'];
  if (count) {
    stars = stars || inventoryCellPart(cell, 'ancient-star-badge');
    setClassIfChanged(stars, 'ancient-star-badge ancient-star-lite ancient-star-lite-' + Math.min(7, count));
    setAttrIfChanged(stars, 'aria-label', STR(1184, count));
  }
  if (stars && stars.hidden !== !count) stars.hidden = !count;

  var enchants = itemEnchants(item);
  var enchant = enchants.length && (ENCHANTS[enchants[0].key] || {}).emoji;
  updateInventoryCellText(cell, 'ic-enc', enchant ? enchant + (enchants.length > 1 ? '×' + enchants.length : '') : '');
  var runeHtml = itemRuneBadgeHTML(item);
  if (cell._inventoryRuneHtml !== runeHtml) {
    var rune = cell._inventoryParts['inventory-rune-badge'];
    if (runeHtml || rune) (rune || inventoryCellPart(cell, 'inventory-rune-badge')).innerHTML = runeHtml;
    cell._inventoryRuneHtml = runeHtml;
  }
  updateInventoryCellText(cell, 'ic-up', item.upgrade ? '+' + item.upgrade : '');
  updateInventoryCellText(cell, 'ic-lock', item.locked ? '🔒' : '');
  updateInventoryCellText(cell, 'ic-syn', item.synthesized ? '✦' : '');
  updateInventoryCellText(cell, 'ic-lv', String(item.level));
}

function clearInventoryPoolHover(cell) {
  if (UI.hoveredItemTooltip && UI.hoveredItemTooltip.anchor === cell) UI.hoveredItemTooltip = null;
  if (UI.pendingItemTooltip && UI.pendingItemTooltip.anchor === cell) UI.pendingItemTooltip = null;
  if (UI.tooltipAnchor === cell) hideTooltip();
}

// 固定數量的格子按邏輯索引循環使用；只移動離開視窗的格子。單一墊片負責捲軸總高度。
function syncInventoryCellPool(box, first, last, grid, items, source, extraClassFor, pendingKeyFor, reuse) {
  var fx = typeof ForgedFx !== 'undefined' ? ForgedFx : null;
  var overlay = fx && fx.canvasFor(box);
  var pool = box._inventoryCellPool;
  if (!pool) {
    syncItemGridCellsCore(box, [], [], overlay);
    var spacer = document.createElement('div');
    spacer.className = 'inventory-pool-spacer';
    spacer.setAttribute('aria-hidden', 'true');
    box.insertBefore(spacer, overlay);
    pool = box._inventoryCellPool = { spacer: spacer, slots: [] };
  }
  if (pool.totalRows !== grid.totalRows) {
    pool.spacer.style.gridRowEnd = 'span ' + grid.totalRows;
    pool.totalRows = grid.totalRows;
  }
  var columns = grid.columns;
  var capacity = Math.min(items.length, columns * (grid.rows + 2 * INVENTORY_VIRTUAL_BUFFER_ROWS));
  while (pool.slots.length > capacity) {
    var extra = pool.slots.pop();
    if (extra) box.removeChild(extra);
  }
  var keep = new Set();
  var changed = [];
  var asura = uiAsuraDualWield();
  for (var i = first; i < last; i++) {
    var slot = i % capacity;
    var cell = pool.slots[slot];
    if (!cell) {
      cell = document.createElement('div');
      cell._inventoryParts = Object.create(null);
      pool.slots[slot] = cell;
      box.insertBefore(cell, overlay);
    }
    keep.add(cell);
    var col = i % columns + 1;
    if (cell._inventoryColumn !== col) {
      cell._inventoryColumn = col;
      cell.style.gridColumn = col + ' / span 1';
    }
    var top = Math.floor(i / columns) * (INVENTORY_GRID_ROW_HEIGHT + INVENTORY_GRID_ROW_GAP);
    if (cell._inventoryTop !== top) {
      cell._inventoryTop = top;
      cell.style.transform = 'translateY(' + top + 'px)';
    }
    cell._inventoryIndex = i;
    if (!reuse || cell._inventoryItem !== items[i] || cell.hidden) {
      bindInventoryPoolCell(cell, items[i], source, extraClassFor(items[i]), pendingKeyFor(items[i]), asura);
      cell._inventoryItem = items[i];
      cell.hidden = false;
      changed.push(cell);
    }
  }
  pool.slots.forEach(function (cell) {
    if (!keep.has(cell) && !cell.hidden) {
      clearInventoryPoolHover(cell);
      cell.hidden = true;
      cell.removeAttribute('data-id');
      cell.removeAttribute('data-src');
      changed.push(cell);
    }
  });
  if (fx && changed.length) fx.invalidate(box);
  return changed;
}

function syncItemGridCellsCore(box, keys, htmls, overlay) {
  if (!supportsIncrementalCells(box)) { box.innerHTML = htmls.join(''); return true; }

  var changed = false;
  var wanted = Object.create(null);
  for (var k = 0; k < keys.length; k++) wanted[keys[k]] = true;
  var existing = Object.create(null);
  var scan = box.firstElementChild;
  while (scan && scan !== overlay) {
    var nextScan = scan.nextElementSibling;
    // 先移除離開視窗的格子。若留到尾端才移除，cursor會停在過期的第一排，
    // 後面每一個保留節點都得insertBefore搬過去，單純捲一排卻搬動整個視窗。
    if (!scan._cellKey || !wanted[scan._cellKey] || existing[scan._cellKey]) {
      box.removeChild(scan);
      changed = true;
    } else existing[scan._cellKey] = scan;
    scan = nextScan;
  }

  var cursor = box.firstElementChild;
  for (var i = 0; i < keys.length; i++) {
    var node = existing[keys[i]];
    // 認領後就從表上劃掉：萬一同一個 id 出現兩次，第二次要另外建節點，
    // 而不是把第一次那顆搬過來（那會讓畫面少一格，比重複顯示更難察覺）。
    if (node) delete existing[keys[i]];
    if (node && node._cellHtml !== htmls[i]) {
      var replacement = itemCellNodeFromHtml(htmls[i]);
      if (replacement) {
        replacement._cellKey = keys[i];
        box.replaceChild(replacement, node);
        changed = true;
        if (cursor === node) cursor = replacement;
        node = replacement;
      }
    }
    if (!node) {
      node = itemCellNodeFromHtml(htmls[i]);
      if (!node) continue;
      node._cellKey = keys[i];
    }
    // 位置對就往前走，位置不對就把它搬過來；搬動不影響 cursor 自己的位置。
    if (node === cursor) cursor = cursor.nextElementSibling;
    else {
      box.insertBefore(node, cursor);
      changed = true;
    }
  }

  // 尾端剩下的都是這次不需要的（被移除的裝備、上一輪的提示文字、虛擬捲動墊片）
  while (cursor && cursor !== overlay) {
    var next = cursor.nextElementSibling;
    box.removeChild(cursor);
    changed = true;
    cursor = next;
  }
  return changed;
}

// 只映射顯示外觀，裝備本身的品質、名稱與數值仍使用原始 rarity。
function itemRarityEffectClass(rarity) {
  rarity = divineForgeBaseRarity(rarity);
  return rarity === 6 ? ' eff-mythic' : rarity === 7 ? ' eff-genesis' : rarity === 10 ? ' eff-chaos' : '';
}
function itemFrameColor(rarity) {
  return RARITIES[divineForgeBaseRarity(rarity)].color;
}
// 沿用寶箱的雙光頭遮罩外框；獨立於品質底圖，點陣化背包仍可保留流光。
function itemForgedFrameHTML(rarity) {
  if (divineForgeBaseRarity(rarity) === rarity) return '';
  return '<span class="item-forged-fx" style="--item-forged-color:' + itemFrameColor(rarity) +
    '" aria-hidden="true"><i></i></span>';
}
function itemDetailClass(it) {
  var rarity = it && divineForgeBaseRarity(it.rarity);
  return rarity === 6 ? ' mythic-detail' : rarity === 7 ? ' genesis-detail' : rarity === 10 ? ' chaos-detail' : '';
}

function twoHandSharedBadgeHTML(detail) {
  return '<span class="twohand-shared-tag' + (detail ? ' twohand-shared-note' : '') + '">' +
    '<svg viewBox="0 0 20 12" aria-hidden="true"><path d="M8 3H5a3 3 0 000 6h3m4-6h3a3 3 0 010 6h-3M6 6h8"></path></svg>' + STR(1185) + '</span>';
}

function uiIsTwoHandSharedSlot(it, source, slot) {
  if (!it || source !== 'equip' || slot !== 'weapon2' || uiAsuraDualWield()) return false;
  var snapshot = uiEquipPanelSnapshot();
  var eq = snapshot && equipViewEquipment(snapshot);
  return !!(eq && !eq.weapon2 && eq.weapon && eq.weapon.id === it.id &&
    typeof isTwoHandItem === 'function' && isTwoHandItem(eq.weapon));
}

function renderEquip() {
  var equipSnapshot = uiEquipPanelSnapshot();
  var headerSnapshot = uiHeaderPanelSnapshot();
  if (!equipSnapshot || !headerSnapshot || !headerSnapshot.player) return;
  syncEquipmentSelectionMemory(equipSnapshot);
  var box = $id('equip-grid');
  var h = '';
  var eq = equipViewEquipment(equipSnapshot);
  var asuraOn = uiAsuraDualWield();   // 修羅亂舞：副手可以再放一把雙手武器
  SLOT_LIST.forEach(function (slot) {
    var it = eq[slot];
    var info = SLOT_INFO[slot];
    // A two-handed weapon occupies the main-hand slot in the data model, but
    // the off-hand cell should still show the same weapon as a visual cue.
    /* 修羅亂舞生效時副手是一個真正可用的欄位，就不再把主手那把重複畫到副手格上。 */
    var twoHandDuplicate = !it && slot === 'weapon2' && !asuraOn &&
      typeof isTwoHandItem === 'function' && isTwoHandItem(eq.weapon);
    if (twoHandDuplicate) it = eq.weapon;
    /* 修羅亂舞沒生效時，副手上的雙手武器留著但完全不計入屬性（js/formula.js computeStats
       會跳過它）。物品照樣顯示，但要讓玩家看得出它現在是死的——否則面板上明明掛著一把武器、
       屬性卻對不上，會被當成算錯。 */
    var inert = !!it && slot === 'weapon2' && !twoHandDuplicate && !asuraOn &&
      typeof isTwoHandItem === 'function' && isTwoHandItem(it);
    if (it) {
      var frameColor = itemFrameColor(it.rarity);
      var effClass = itemRarityEffectClass(it.rarity);
      var iconFile = itemIconFile(it, info);
      var iconHtml = iconFile ? '<img src="images/' + iconFile + '" class="eq-icon">' : '<div class="eq-emoji">' + info.emoji + '</div>';
      var flashHtml = equipFlashActive(slot) ? '<span class="equip-flash-overlay" aria-hidden="true"></span>' : '';
      h += '<div class="eq-slot filled' + effClass + (twoHandDuplicate ? ' twohand-duplicate' : '') + (inert ? ' eq-inert' : '') + ' slot-' + slot + '" data-id="' + it.id + '" data-src="equip" data-slot="' + slot + '" style="--item-frame-color:' + frameColor + ';border-color:var(--item-frame-color);box-shadow:inset 0 0 15px ' + frameColor + '40">' +
        itemForgedFrameHTML(it.rarity) + iconHtml + ancientStarBadgeHTML(it) + flashHtml +
        (it.upgrade > 0 ? '<span class="eq-upgrade">+' + it.upgrade + '</span>' : '') +
        (twoHandDuplicate ? twoHandSharedBadgeHTML(false) : '') +
        (inert ? '<span class="th-occupied-mark" title="' + STR(1186) + '">🚫</span>' : '') +
        '</div>';
    } else {
      // 副手欄被主手雙手武器連帶佔用：加佔用標記（仍可點選，改裝副手會自動卸下雙手武器）
      var blocked2h = (typeof slotBlockedByTwoHand === 'function') && slotBlockedByTwoHand(eq, slot, asuraOn);
      var iconHtml = info.icon ? '<img src="images/' + info.icon + '" class="eq-icon dim">' : '<div class="eq-emoji dim">' + info.emoji + '</div>';
      h += '<div class="eq-slot empty slot-' + slot + (blocked2h ? ' twohand-occupied' : '') + '" data-slot="' + slot + '">' + iconHtml +
        (blocked2h ? '<span class="th-occupied-mark">⛓️</span>' : '') + '</div>';
    }
  });
  h += '<button type="button" id="btn-equip-sets" class="btn-equip-sets" aria-label="' + STR(1187) + '" title="' + STR(1188) + '">' +
    '<svg viewBox="0 0 24 24" class="eq-search-icon" aria-hidden="true">' +
    '<circle cx="10" cy="10" r="6.5" fill="none" stroke="#facc15" stroke-width="2.5"></circle>' +
    '<line x1="15" y1="15" x2="21" y2="21" stroke="#facc15" stroke-width="2.8" stroke-linecap="round"></line>' +
    '</svg>' +
    '</button>';
  box.innerHTML = h;
  renderEquipSetTabs(equipSnapshot, headerSnapshot);
  renderDetail();
}

function equipFlashActive(slot) {
  var until = UI.equipFlashSlots && UI.equipFlashSlots[slot];
  if (!until) return false;
  if (until <= (typeof GameClock !== 'undefined' ? GameClock.dateNow() : Date.now())) {
    delete UI.equipFlashSlots[slot];
    return false;
  }
  return true;
}

function triggerEquipFlash(slotKey, item) {
  if (!slotKey) return;
  var slots = [slotKey];
  if (slotKey === 'weapon' && typeof isTwoHandItem === 'function' && isTwoHandItem(item)) {
    slots.push('weapon2');
  }
  var until = (typeof GameClock !== 'undefined' ? GameClock.dateNow() : Date.now()) + 2000;
  slots.forEach(function (slot) { UI.equipFlashSlots[slot] = until; });
  UI.dirty.equip = true;
  if (UI.equipFlashTimer) UI_GAME_TIMING.clearTimeout(UI.equipFlashTimer);
  UI.equipFlashTimer = UI_GAME_TIMING.setTimeout(function () {
    Object.keys(UI.equipFlashSlots).forEach(function (slot) {
      if (UI.equipFlashSlots[slot] <= (typeof GameClock !== 'undefined' ? GameClock.dateNow() : Date.now())) delete UI.equipFlashSlots[slot];
    });
    UI.equipFlashTimer = null;
    UI.dirty.equip = true;
  }, 2050);
}

// 裝備欄下方三套切頁＋確定切換
function renderEquipSetTabs(equipSnapshot, headerSnapshot) {
  var box = $id('equip-set-tabs');
  if (!box) return;
  equipSnapshot = equipSnapshot || uiEquipPanelSnapshot();
  headerSnapshot = headerSnapshot || uiHeaderPanelSnapshot();
  var ready = !!equipSnapshot && Array.isArray(equipSnapshot.sets);
  var active = ready ? equipSnapshot.equipActive || 0 : 0;
  var view = ready && typeof equipSnapshot.equipView === 'number' ? equipSnapshot.equipView : active;
  var pendingNote = $id('equip-set-pending-note');
  if (pendingNote) pendingNote.hidden = !ready || view === active;
  if (!ready) { box.innerHTML = ''; return; }
  var playerLevel = headerSnapshot && headerSnapshot.player ? headerSnapshot.player.level : 0;
  var playerReincarnations = headerSnapshot && headerSnapshot.player ? headerSnapshot.player.reincarnations : 0;
  function unlocked(index) {
    return typeof equipmentSetUnlockedAtLevel === 'function'
      ? equipmentSetUnlockedAtLevel(index, playerLevel, playerReincarnations)
      : index < equipSnapshot.sets.length;
  }
  var h = '<div class="eqset-popup-header">' +
    STR(1189) +
    '<button type="button" class="eqset-popup-close" title="' + STR(144) + '">✕</button>' +
    '</div>' +
    '<div class="eqset-tabrow">';
  for (var i = 0; i < equipSnapshot.sets.length; i++) {
    if (!unlocked(i)) continue;
    var cls = 'eqset-tab' + (i === view ? ' viewing' : '') + (i === active ? ' active' : '');
    var defName = (typeof equipSetName === 'function') ? equipSetName(i) : (STR(77, (i + 1)));
    var custom = (Array.isArray(equipSnapshot.equipSetNames) && equipSnapshot.equipSetNames[i]) ? String(equipSnapshot.equipSetNames[i]).trim() : '';
    h += '<div class="eqset-tabwrap">' +
      '<div class="eqset-name"' + (custom ? '' : ' data-empty="1"') + '>' + esc(custom) + '</div>' +
      '<button class="' + cls + '" data-eqset="' + i + '">' + defName +
      (i === active ? STR(146) : '') + '</button>' +
      '<span class="eqset-rename" data-eqset-rename="' + i + '" title="' + STR(145) + '">✏️</span>' +
      '</div>';
  }
  h += '</div>';
  if (unlocked(view)) {
    var same = view === active;
    var viewLabel = equipSetViewLabel(equipSnapshot, view);
    h += '<button id="eqset-confirm" class="btn eqset-confirm"' + (same ? ' disabled' : '') + '>' +
      (same ? STR(147) : (STR(148, esc(viewLabel)))) + '</button>';
  }
  box.innerHTML = h;
  syncBossConfigControls();
}

// 為某一套裝備改名稱（留空恢復預設「第X套」）；用遊戲通用彈窗（帶輸入框）
function renameEquipSet(idx) {
  var equipSnapshot = uiEquipPanelSnapshot();
  var headerSnapshot = uiHeaderPanelSnapshot();
  if (!equipSnapshot || !Array.isArray(equipSnapshot.sets)) return;
  idx = clamp(Math.floor(Number(idx) || 0), 0, equipSnapshot.sets.length - 1);
  if (typeof equipmentSetUnlockedAtLevel === 'function' &&
    !equipmentSetUnlockedAtLevel(
      idx,
      headerSnapshot && headerSnapshot.player ? headerSnapshot.player.level : 0,
      headerSnapshot && headerSnapshot.player ? headerSnapshot.player.reincarnations : 0
    )) return;
  var defName = (typeof equipSetName === 'function') ? equipSetName(idx) : (STR(77, (idx + 1)));
  var cur = (equipSnapshot.equipSetNames && equipSnapshot.equipSetNames[idx]) || '';
  showConfirmDialog(STR(1190, defName), function (val) {
    var name = String(val == null ? '' : val).trim().slice(0, 12); // 上限 12 字
    sendUiCommand('player.renameEquipSet', { index: idx, name: name }, {
      keys: [nodePendingKey('equip-set:' + idx)],
      panels: ['equip']
    }).catch(function (error) {
      reportUiCommandFailure(STR(1191), error, ['equip']);
    });
  }, {
    title: STR(1191), okText: STR(149), cancelText: STR(76),
    input: { value: cur, placeholder: STR(1192), maxLength: 12 }
  });
}


function inventoryVisibleRows(totalRows, requestedRows) {
  var total = Math.max(INVENTORY_VISIBLE_ROWS_DEFAULT, Math.floor(Number(totalRows) || 0));
  var requested = Math.max(INVENTORY_VISIBLE_ROWS_DEFAULT, Math.floor(Number(requestedRows) || INVENTORY_VISIBLE_ROWS_DEFAULT));
  return Math.min(INVENTORY_VISIBLE_ROWS_MAX, total, requested);
}

/* 排數是**算**出來的，不是量出來的。

   原本逐格讀 offsetTop。這支剛好接在格線重建之後被呼叫，於是第一次讀取就強制整份文件
   重新版面計算，後面九百多次讀取再各自付一點錢——實測後期背包 934 格時單這一步 106 ms，
   佔整次 renderInventory 的一半。而它算出來的東西只是「有幾排」，用來夾住可視排數的
   CSS 變數而已。

   格子等高、沒有跨欄項目，所以 ceil(格數 ÷ 欄數) 與數 offsetTop 的相異值等價；
   欄數只需讀一次 grid-template-columns，不隨格數增加。 */
function inventoryGridRowCount(box) {
  if (!box) return 0;
  var cells = box.querySelectorAll('.item-cell');
  if (!cells.length) return 0;
  return Math.max(1, Math.ceil(cells.length / cachedInventoryGridColumnCount(box)));
}

/* ---- 欄數快取 ----
   inventoryGridColumnCount() 會讀 getComputedStyle，而這支剛好被排在「格線剛改完」之後，
   於是那一次讀取要付整份文件重排的錢。裝備頁與神鑄頁各掛一份九百多格的格線時，
   實測單這一次強制重排 43～61 ms——而它問的只是「一排幾格」。

   欄數只在容器寬度變動時才會變（視窗縮放、全螢幕切換、介面縮放），那些時機都會走到
   invalidateInventoryGridColumns()，所以快取不會過期。掉一件裝備不改變欄數。 */
function invalidateInventoryGridColumns() {
  var box = $id('inventory-grid');
  if (box) box._invGridColumns = 0;
  if (typeof ForgedFx !== 'undefined') ForgedFx.invalidate(box);
}

/* ---- 背包框只有一份：神鑄頁借用裝備頁的 #inv-section-box ----
   神鑄頁原本有自己的第二份背包格線，表頭沒有篩選／排序／分解、
   格子樣式與排序也各走各的，兩頁越改越不像；而且後期上千格的格線掛兩份，
   每一次樣式重算與版面計算都要多付一份節點數的錢。

   改成同一個節點在兩頁之間搬：切到神鑄頁就搬進 #forge-inv-slot，切到其他分頁就放回原位。
   表頭控制項、篩選狀態、可視排數、捲動與虛擬捲動全都是同一份，天生一致。
   兩頁唯一的差別在格子本身（renderInventory 依 UI.tab 決定）：神鑄頁的格子點擊是放入法陣
   （data-src="forgeinv"）、不可鑄造的品質置灰，也不套用裝備頁的選取標示。 */
var _invBoxHome = null;

function mountInventoryBox(inForge) {
  var box = $id('inv-section-box');
  if (!box || !box.parentNode) return;
  if (!_invBoxHome) _invBoxHome = { parent: box.parentNode, next: box.nextSibling };
  var target = inForge ? $id('forge-inv-slot') : _invBoxHome.parent;
  if (!target || box.parentNode === target) return;
  var next = (!inForge && _invBoxHome.next && _invBoxHome.next.parentNode === target) ? _invBoxHome.next : null;
  target.insertBefore(box, next);
  // 兩頁的容器寬度不一定相同，欄數快取要重量
  invalidateInventoryGridColumns();
  UI.dirty.inv = true;
}

// 神鑄頁的寶石模式會把背包框藏起來，那時背包不需要重畫
function inventoryForgeMode() {
  return UI.tab === 'forge';
}

function inventoryBoxVisible() {
  return UI.tab === 'equip' || (UI.tab === 'forge' && UI.forgeInvTab !== 'gems');
}

function stopInventoryScroll(grid) {
  if (grid) {
    grid._invPaintNext = null;
    if (grid.__virtualScrollFrame) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(grid.__virtualScrollFrame);
      else clearTimeout(grid.__virtualScrollFrame);
      grid.__virtualScrollFrame = 0;
    }
    if (UI.inventoryScrolling && typeof ForgedFx !== 'undefined') ForgedFx.setScrolling(grid, false);
  }
  clearTimeout(UI.inventoryScrollTimer);
  UI.inventoryScrollTimer = null;
  UI.inventoryScrolling = false;
  UI.inventoryDetailRefreshPending = false;
}

function cachedInventoryGridColumnCount(box) {
  if (box._invGridColumns > 0) return box._invGridColumns;
  var columns = inventoryGridColumnCount(box);
  // 容器還沒有寬度時（分頁隱藏中）量到的是 1，不要把它記起來當成正解
  if (columns > 1) box._invGridColumns = columns;
  return columns;
}

function inventoryGridColumnCount(box) {
  if (!box) return 1;
  var computed = (typeof window !== 'undefined' && window.getComputedStyle)
    ? window.getComputedStyle(box) : null;
  var template = computed && computed.gridTemplateColumns;
  if (template && template !== 'none') {
    var columns = template.match(/\d+(?:\.\d+)?px/g);
    if (columns && columns.length) return columns.length;
  }
  var width = Number(box.clientWidth) || 0;
  var gap = computed ? (parseFloat(computed.columnGap) || INVENTORY_GRID_ROW_GAP) : INVENTORY_GRID_ROW_GAP;
  return Math.max(1, Math.floor((width + gap) / (58 + gap)));
}

function inventoryGridTotalRowCount(box) {
  if (!box) return 0;
  var stored = parseInt(box.getAttribute('data-inventory-total-rows') || '', 10);
  return isNaN(stored) ? inventoryGridRowCount(box) : stored;
}

/* 虛擬捲動的墊片：用「跨幾列」表示，不要用 height。

   #inventory-grid 有 grid-auto-rows: 58px（css/style.css），格線軌道的高度是釘死的，
   所以在墊片上寫 height: 2000px 完全沒有用——它會被夾在一列 58px 裡，捲動高度直接塌掉。
   實測：捲到不同位置時 scrollHeight 會從 5949 一路縮到 3133，捲軸長度隨捲動而變，
   拖曳時當然會跳。這正是虛擬捲動當初被關掉的真正原因（舊註解把它歸咎於
   「virtual-window reordering」，其實是墊片撐不出高度）。

   改成 grid-row: span N：墊片佔掉 N 條軌道與其間的間隙，尺寸與「那 N 排格子都在」
   完全相同，而且是由格線自己算的，不必在 JS 這邊重算一次列高與間隙。 */
/* ---- 虛擬捲動的視窗計算（背包頁與神鑄頁共用）----
   依目前捲動位置決定「這次要掛哪一段」，上下各多留 INVENTORY_VIRTUAL_BUFFER_ROWS 排
   當緩衝，讓一般速度的捲動不會先看到空白再補上。

   唯一的版面讀取是 box.scrollTop；**絕對不寫** scrollTop——渲染時寫回捲動位置會與
   使用者的拖曳互搶，那正是虛擬捲動當初被關掉的原因。捲動高度由墊片負責
   （見 inventoryVirtualSpacerHTML）。 */
function virtualGridWindow(box, itemCount, visibleRows, scrollTop) {
  var columns = Math.max(1, cachedInventoryGridColumnCount(box));
  var totalRows = Math.max(1, Math.ceil(itemCount / columns));
  var rows = Math.max(1, visibleRows);
  var rowHeight = INVENTORY_GRID_ROW_HEIGHT + INVENTORY_GRID_ROW_GAP;
  var maxStartRow = Math.max(0, totalRows - rows);
  /* 呼叫端若已經在「還沒寫入任何 DOM」時先讀好捲動位置就傳進來——渲染中途才讀
     等於在自己剛造成的髒版面上強制重排一次。renderInventory 就是這樣：
     擴充按鈕的 innerHTML、格數文字、篩選框顯示三個寫入都排在前面。 */
  var top = (typeof scrollTop === 'number') ? scrollTop : box.scrollTop;
  var startRow = Math.min(maxStartRow,
    Math.max(0, Math.floor(top / rowHeight) - INVENTORY_VIRTUAL_BUFFER_ROWS));
  var endRow = Math.min(totalRows, startRow + rows + INVENTORY_VIRTUAL_BUFFER_ROWS * 2);
  return {
    columns: columns,
    totalRows: totalRows,
    first: startRow * columns,
    last: Math.min(itemCount, endRow * columns),
    topRows: startRow
  };
}

function inventoryVirtualSpacerHTML(rows) {
  if (!(rows > 0)) return '';
  return '<div aria-hidden="true" style="grid-column: 1 / -1; grid-row: span ' +
    Math.ceil(rows) + '; pointer-events: none;"></div>';
}

function applyInventoryVisibleRows(box) {
  if (!box) return;
  var totalRows = inventoryGridTotalRowCount(box);
  var rows = inventoryVisibleRows(totalRows, UI.inventoryVisibleRows);
  UI.inventoryVisibleRows = Math.max(INVENTORY_VISIBLE_ROWS_DEFAULT, Math.min(INVENTORY_VISIBLE_ROWS_MAX, UI.inventoryVisibleRows || INVENTORY_VISIBLE_ROWS_DEFAULT));
  box.style.setProperty('--inventory-visible-rows', rows);
  box.style.setProperty('--inventory-visible-height', (rows * INVENTORY_GRID_ROW_HEIGHT + (rows - 1) * INVENTORY_GRID_ROW_GAP) + 'px');
}

/* itemMatchesEquipSlot() 已移除：唯一的呼叫點是 renderInventory 內自己算 dimmed 的那段，
   而那段已交還給 updateSelectionUI（它用 DOM 版的 cellMatchesEquipSlot，讀 data-eqslots）。 */

function renderInventory(scrollOnly) {
  if (!inventoryBoxVisible() || uiPanelRefreshScheduled || (UI.inventoryEntryTab === UI.tab && UI_WORKER_STATE.panelRequests.inv)) return;
  var invSnapshot = uiInventoryPanelSnapshot();
  var headerSnapshot = uiHeaderPanelSnapshot();
  if (!invSnapshot || !headerSnapshot || !headerSnapshot.player) return;
  /* 版面讀取要排在所有 DOM 寫入之前。虛擬捲動的視窗需要知道現在捲到哪，而這支後面
     會寫擴充按鈕的 innerHTML、格數文字與篩選框顯示——那之後再讀就是強制重排一次，
     每次渲染都付。這裡先讀好再往下走。 */
  var gridBox = $id('inventory-grid');
  var opening = UI.inventoryEntryTab === UI.tab;
  var paintedCells = null;
  UI.inventoryEntryTab = null;
  if (gridBox) gridBox._invPaintNext = null;
  var entryScrollTop = gridBox ? gridBox.scrollTop : 0;
  // 同一批讀完：可視寬度與是否已排版，後面的虛擬捲動守衛用得到
  var entryClientWidth = gridBox ? gridBox.clientWidth : 0;
  var entryLaidOut = !!(gridBox && gridBox.offsetParent);
  if (gridBox && gridBox._invGridClientWidth !== entryClientWidth) {
    gridBox._invGridColumns = 0;
    gridBox._invGridClientWidth = entryClientWidth;
  }
  if (gridBox && entryLaidOut) cachedInventoryGridColumnCount(gridBox);
  // 捲動只改變視窗。仍在同一區間時連表頭／選取 class 都不碰，避免每幀使版面失效。
  // 一般刷新永遠走完整路徑；資料、尺寸、展開排數與神鑄模式變動也不得沿用舊視窗。
  var previousWindow = gridBox && gridBox._invVirtualRender;
  var scrollWindowOnly = scrollOnly === true && previousWindow && entryLaidOut &&
    previousWindow.snapshot === invSnapshot && previousWindow.width === entryClientWidth &&
    previousWindow.columns === gridBox._invGridColumns &&
    previousWindow.visibleRows === UI.inventoryVisibleRows && previousWindow.tab === UI.tab &&
    previousWindow.skillsVersion === UI_WORKER_STATE.panelVersions.skills &&
    previousWindow.forgeEquipment === UI.forgeEquipment &&
    previousWindow.forgeSnapshot === (inventoryForgeMode() ? uiForgePanelSnapshot() : null);
  if (scrollWindowOnly) {
    var nextWindow = virtualGridWindow(gridBox, previousWindow.itemCount, previousWindow.rows, entryScrollTop);
    if (nextWindow.first === previousWindow.first && nextWindow.last === previousWindow.last) return;
  }
  if (gridBox) gridBox._invVirtualRender = null;
  var cap = Number(invSnapshot.cap) || 0;
  var player = headerSnapshot.player;
  var btn = $id('inv-expand');
  var expandPending = typeof isUiCommandPending === 'function' &&
    isUiCommandPending(nodePendingKey('inv-expand'));
  if (btn && !scrollWindowOnly) {
    if (cap >= inventoryExpandMax()) {
      btn.textContent = STR(1193, inventoryExpandMax());
      btn.disabled = true;
    } else {
      btn.innerHTML = STR(1194, fmt(inventoryExpandCost(player.invUpgrades || 0))) + '<img src="images/icon_gold.png" class="res-icon">)';
      btn.disabled = expandPending;
    }
  }

  var box = $id('inventory-grid');
  if (!scrollWindowOnly) $id('inv-count').textContent = invSnapshot.count + '/' + cap;
  var fullNotice = $id('inv-full-notice');
  if (fullNotice && !scrollWindowOnly) fullNotice.hidden = !(cap > 0 && invSnapshot.count >= cap);

  var kwInput = $id('inv-keyword-filter');
  var isInternal = isInternalServer();
  if (kwInput && !scrollWindowOnly) {
    kwInput.style.display = isInternal ? 'inline-block' : 'none';
  }
  var filterKeyword = (!inventoryForgeMode() && kwInput && isInternal && kwInput.style.display !== 'none') ? kwInput.value.trim() : '';

  var forgeInventoryState = inventoryForgeMode() ? forgeViewState(uiForgePanelSnapshot()) : null;
  var equippedForge = forgeShowsEquipped(forgeInventoryState);
  var inventoryItems = forgeInventoryItems(invSnapshot, forgeInventoryState);
  /* ---- 只把可視範圍的格子掛進 DOM ----
     後期背包 1800 格全部掛著時，付錢的不只是背包本身：**每一次**樣式重算或版面計算
     都要把它們重新算一遍，於是戰鬥浮字定位、特效錨點、換波量敵人名稱、工具提示定位
     全部被連累。回報者機器上實測，長工作總計 51 秒裡只有約 6.7 秒落在 JS 函式內，
     其餘四十幾秒是瀏覽器自己的樣式／版面／繪製——那筆錢的單價就是節點數。

     這個旗標原本寫死 false，註解說是為了避免「拖曳捲軸到底時視窗會跳」。那個跳動的
     真正成因是舊實作**在渲染時把 box.scrollTop 寫回去**（還特別處理「捲到底」的情況），
     等於渲染跟使用者的拖曳互相搶捲動位置。現在不再碰 scrollTop：上下兩塊墊片撐出與
     全部掛載時完全相同的捲動高度，捲動位置自然就是對的，不需要任何修正。 */
  var virtualize = inventoryItems.length > INVENTORY_VIRTUAL_MIN_ITEMS;
  if (!inventoryItems.length) {
    box.removeAttribute('data-inventory-total-rows');
    syncItemGridCells(box, ['__inv-hint'], ['<div class="hint" style="grid-column: 1 / -1; padding: 10px;">' + STR(1195) + '</div>']);
  } else {
    var ancientFilterSelect = $id('inv-ancient-filter');
    var filterAncient = !inventoryForgeMode() && ancientFilterSelect ? ancientFilterSelect.value : '';
    var filterSelect = $id('inv-rarity-filter');
    var filterRarity = filterSelect ? filterSelect.value : '';
    var forgeFilter = inventoryForgeMode() ? forgeViewState(uiForgePanelSnapshot()) : null;
    if (forgeFilter) filterRarity = equippedForge ? '' : String(forgeFilter.quality || 6);
    var filterCacheKey = virtualize
      ? [UI_WORKER_STATE.panelVersions.inv || 0, filterKeyword, filterAncient, filterRarity, forgeFilter && forgeFilter.operation, UI.inventorySortIndex].join('\u001f')
      : null;
    var displayedItems = null;
    if (virtualize && UI.inventoryFilterCacheKey === filterCacheKey && UI.inventoryFilterCacheItems !== null) {
      displayedItems = UI.inventoryFilterCacheItems;
    } else {
      displayedItems = inventoryItems;
      if (filterAncient !== '' || filterRarity !== '') {
        displayedItems = inventoryItems.filter(function (it) {
          if (filterAncient !== '') {
            var aCount = getItemAncientCount(it);
            var reqCount = parseInt(filterAncient, 10);
            if (filterAncient === '7') {
              if (aCount < 7) return false;
            } else {
              if (aCount !== reqCount) return false;
            }
          }
          if (filterRarity !== '') {
            var rVal = parseInt(filterRarity, 10);
            var itemRarity = forgeFilter && forgeFilter.operation !== 'equip' ? divineForgeBaseRarity(it.rarity) : it.rarity;
            if (itemRarity !== rVal) return false;
          }
          return true;
        });
      }
      if (virtualize) {
        UI.inventoryFilterCacheKey = filterCacheKey;
        UI.inventoryFilterCacheItems = displayedItems;
      }
    }
    if (!displayedItems.length) {
      box.removeAttribute('data-inventory-total-rows');
      syncItemGridCells(box, ['__inv-hint'], ['<div class="hint" style="grid-column: 1 / -1; padding: 10px;">' + STR(1196) + '</div>']);
    } else {
      // 用進入時讀好的那批值，不要在這裡重讀——這裡已經在本函式的 DOM 寫入之後了
      if (virtualize && (!entryClientWidth || !entryLaidOut)) {
        applyInventoryVisibleRows(box);
        return;
      }
      /* 欄數、捲動位置與可視高度全都只有虛擬捲動才用得到，而它們**每一個都是版面讀取**：
         在寫入 DOM 的前後讀取會強制瀏覽器把整份文件重新排版一次。非虛擬路徑不需要這些
         數字，就不要付這筆錢——格線改成增量更新之後，捲動位置本來就不會被動到。 */
      var window_ = virtualize
        ? virtualGridWindow(box, displayedItems.length, inventoryVisibleRows(
            Math.ceil(displayedItems.length / cachedInventoryGridColumnCount(box)), UI.inventoryVisibleRows),
            entryScrollTop)
        : null;
      var totalRows = window_ ? window_.totalRows : 0;
      var firstItem = window_ ? window_.first : 0;
      var lastItem = window_ ? Math.min(displayedItems.length, window_.last) : displayedItems.length;

      /* 這裡刻意不再算 selected / dimmed：那三個 class 由 renderInventory 尾端的
         updateSelectionUI() 統一重貼（它是選取態的唯一權威，本來就會覆蓋這裡寫的值）。
         留在格子 HTML 裡會讓「換個選取」變成「整份格線指紋改變」，增量更新就失效了。 */
      var forgeMode = inventoryForgeMode();
      var source = forgeMode ? 'forgeinv' : 'inv';
      var forgePendingKey = forgeMode ? nodePendingKey('forge') : null;
      function pendingKeyFor(item) { return forgePendingKey || itemPendingKey(item.id); }
      function extraClassFor(it) {
        var dimClass = '';
        if (filterKeyword !== '') {
          var renderedItem = inventoryViewItem(invSnapshot, it.id, true);
          if (!renderedItem || !itemMatchesKeyword(renderedItem, filterKeyword)) {
            dimClass = ' item-cell-dimmed';
          }
        }
        if (forgeMode) {
          // 神鑄頁：點擊放入法陣；不是傳說／神話／創世／混沌的置灰（見 mountInventoryBox）
          if (it.locked || (forgeFilter && forgeFilter.crafting) || !forgeViewItemEligible(it, forgeViewMode(forgeViewState(uiForgePanelSnapshot())))) dimClass += ' forge-na';
        }
        return dimClass;
      }
      function cellHtml(ii) {
        var it = displayedItems[ii];
        return itemCellHTML(it, source, extraClassFor(it), pendingKeyFor(it));
      }
      if (virtualize) {
        box.setAttribute('data-inventory-total-rows', String(totalRows));
      } else {
        box.removeAttribute('data-inventory-total-rows');
      }
      var virtualRender = window_ && {
        snapshot: invSnapshot, width: entryClientWidth, columns: window_.columns,
        visibleRows: UI.inventoryVisibleRows, tab: UI.tab, forgeEquipment: UI.forgeEquipment,
        forgeSnapshot: forgeMode ? uiForgePanelSnapshot() : null,
        itemCount: displayedItems.length, displayedItems: displayedItems,
        skillsVersion: UI_WORKER_STATE.panelVersions.skills,
        rows: inventoryVisibleRows(totalRows, UI.inventoryVisibleRows),
        first: firstItem, last: lastItem
      };

      var cellsHtml = [];
      var reuseCells = scrollWindowOnly && previousWindow.displayedItems === displayedItems;
      var reuseCellHtml = reuseCells && previousWindow.cellHtml;
      function paintWindow(first, last) {
        if (virtualRender && typeof box.insertBefore === 'function' && supportsIncrementalCells(box)) {
          paintedCells = syncInventoryCellPool(box, first, last, {
            totalRows: totalRows, columns: virtualRender.columns, rows: virtualRender.rows
          }, displayedItems, source, extraClassFor, pendingKeyFor, reuseCells);
          if (first === firstItem && last === lastItem) box._invVirtualRender = virtualRender;
          return;
        }
        var cellKeys = [];
        var htmls = [];
        // 中途也用跨列墊片維持完整捲動高度。已畫的格子沿用 HTML 與節點。
        var skippedTopRows = window_ ? first / window_.columns : 0;
        var skippedBottomRows = window_ ? totalRows - Math.ceil(last / window_.columns) : 0;
        if (skippedTopRows > 0) {
          cellKeys.push('__inv-spacer-top');
          htmls.push(inventoryVirtualSpacerHTML(skippedTopRows));
        }
        for (var i = first; i < last; i++) {
          cellKeys.push(displayedItems[i].id);
          var retained = reuseCellHtml && reuseCellHtml[i - previousWindow.first];
          htmls.push(cellsHtml[i - firstItem] || (cellsHtml[i - firstItem] = retained || cellHtml(i)));
        }
        if (skippedBottomRows > 0) {
          cellKeys.push('__inv-spacer-bottom');
          htmls.push(inventoryVirtualSpacerHTML(skippedBottomRows));
        }
        syncItemGridCells(box, cellKeys, htmls);
        if (first === firstItem && last === lastItem && virtualRender) {
          virtualRender.cellHtml = cellsHtml;
          box._invVirtualRender = virtualRender;
        }
      }

      var alreadyPainted = previousWindow && virtualRender && previousWindow.tab === virtualRender.tab &&
        previousWindow.width === virtualRender.width && previousWindow.first === firstItem &&
        previousWindow.last === lastItem && previousWindow.snapshot === invSnapshot;
      if (opening && entryLaidOut && window_ && !alreadyPainted && typeof requestAnimationFrame === 'function') {
        var rowHeight = INVENTORY_GRID_ROW_HEIGHT + INVENTORY_GRID_ROW_GAP;
        var firstVisibleRow = Math.max(window_.topRows,
          Math.min(Math.floor(entryScrollTop / rowHeight), totalRows - virtualRender.rows));
        var batchSize = 3 * window_.columns;
        var firstPainted = firstVisibleRow * window_.columns;
        var lastPainted = Math.min(lastItem, firstPainted + batchSize);
        paintWindow(firstPainted, lastPainted);
        function paintNext() {
          if (box._invPaintNext !== paintNext) return;
          if (uiPanelRefreshScheduled || uiRenderingSuspended() || UI.tab !== virtualRender.tab || !inventoryBoxVisible()) {
            box._invPaintNext = null;
            return;
          }
          if (lastPainted < lastItem) lastPainted = Math.min(lastItem, lastPainted + batchSize);
          else firstPainted = Math.max(firstItem, firstPainted - batchSize);
          paintWindow(firstPainted, lastPainted);
          if (!forgeMode) updateSelectionUI(paintedCells);
          if (!box._invVirtualRender) requestAnimationFrame(paintNext);
          else {
            box._invPaintNext = null;
            prepareInventorySkin();
          }
        }
        if (!box._invVirtualRender) {
          box._invPaintNext = paintNext;
          requestAnimationFrame(paintNext);
        }
      } else {
        paintWindow(firstItem, lastItem);
      }
    }
  }
  if (!scrollWindowOnly) {
    applyInventoryVisibleRows(box);
    if (!box._invPaintNext) prepareInventorySkin();
  }
  function prepareInventorySkin() {
    if (typeof InventorySkin !== 'undefined') {
      // 三種高品質各烘一張共用底圖；該品質沒有格子在畫面上時不會建立
      InventorySkin.prepare(box, entryClientWidth);
      InventorySkin.prepare(box, entryClientWidth, '.item-cell.eff-genesis', InventorySkin.GENESIS);
      InventorySkin.prepare(box, entryClientWidth, '.item-cell.eff-chaos', InventorySkin.CHAOS);
    }
  }
  // 神鑄頁沒有詳情面板，格子也不套選取標示（updateSelectionUI 會跳過）
  if (inventoryForgeMode()) return;
  if (UI.inventoryScrolling) updateSelectionUI(paintedCells);
  else renderDetail();
}

/* 僅搜尋背包與裝備欄。刻意不含神鑄法陣槽位：detailAction 的操作（裝備/強化/洗煉）
   以此為來源依據，若涵蓋法陣槽位，殘留的 UI.sel 會讓槽內裝備被再次穿上造成複製。 */
function findItemById(id, detailed) {
  if (!id) return null;
  var invSnapshot = peekUiPanelData('inv');
  var inventoryItem = inventoryViewItem(invSnapshot, id, !!detailed);
  if (inventoryItem) return inventoryItem;
  if (inventoryForgeMode() && forgeShowsEquipped(forgeViewState(uiForgePanelSnapshot()))) {
    var worn = invSnapshot && invSnapshot.equipment || {};
    for (var slot in worn) if (worn[slot] && worn[slot].id === id) return worn[slot];
  }
  var equipSnapshot = peekUiPanelData('equip');
  var eq = equipViewEquipment(equipSnapshot);
  for (var s in eq) if (eq[s] && eq[s].id === id) return eq[s];
  return null;
}

function findSelItem() {
  if (!UI.sel) return null;
  if (UI.sel.slot && (UI.sel.source === 'equip' || UI.sel.source === 'equip-slot')) {
    var eq = equipViewEquipment(peekUiPanelData('equip'));
    var item = eq[UI.sel.slot];
    if (!item && UI.sel.slot === 'weapon2' && !uiAsuraDualWield() &&
        typeof isTwoHandItem === 'function' && isTwoHandItem(eq.weapon)) item = eq.weapon;
    UI.sel.source = item ? 'equip' : 'equip-slot';
    if (item) UI.sel.id = item.id; else delete UI.sel.id;
    return item || null;
  }
  return findItemById(UI.sel.id, UI.sel.source === 'inv');
}

function ensureUpgradePopStyle() {
  if (typeof document === 'undefined') return;
  if (document.getElementById('upgrade-pop-inline-style')) return;
  var st = document.createElement('style');
  st.id = 'upgrade-pop-inline-style';
  st.textContent =
    '.it-up { display: inline-block; vertical-align: baseline; margin-left: 4px; transform-origin: center center; will-change: transform, color, filter, text-shadow; }\n' +
    '.it-up.upgrade-pop, .ic-up.upgrade-pop { animation: upgradeNumberPop 0.65s cubic-bezier(0.16, 1, 0.3, 1) forwards !important; position: relative; z-index: 50; }\n' +
    '@keyframes upgradeNumberPop {\n' +
    '  0% { transform: scale(2.8) translateY(-2px); color: #ffffff !important; text-shadow: 0 0 10px #ffffff, 0 0 20px #ffffff, 0 0 35px rgba(250, 204, 21, 0.95), 0 0 50px rgba(251, 191, 36, 0.9); filter: brightness(2) drop-shadow(0 0 8px rgba(255, 255, 255, 0.9)); }\n' +
    '  30% { transform: scale(1.85) translateY(-1px); color: #ffffff !important; text-shadow: 0 0 8px #ffffff, 0 0 16px rgba(255, 255, 255, 0.9), 0 0 25px rgba(250, 204, 21, 0.85); filter: brightness(1.7); }\n' +
    '  60% { transform: scale(0.88); color: #fef08a; text-shadow: 0 0 6px rgba(255, 255, 255, 0.7), 0 0 15px rgba(250, 204, 21, 0.7); filter: brightness(1.3); }\n' +
    '  80% { transform: scale(1.15); color: #facc15; text-shadow: 0 0 5px rgba(250, 204, 21, 0.6); filter: brightness(1.1); }\n' +
    '  100% { transform: scale(1); color: var(--accent, #facc15); text-shadow: none; filter: none; }\n' +
    '}';
  (document.head || document.documentElement).appendChild(st);
}

function triggerUpgradeNumberAnimation(itemId) {
  ensureUpgradePopStyle();
  UI._upgradePopUntil = (typeof GameClock !== 'undefined' ? GameClock.dateNow() : Date.now()) + 850;
  UI._upgradePopItemId = itemId;
  var upEl = document.querySelector('#detail-pane .it-up');
  if (upEl) {
    upEl.classList.remove('upgrade-pop');
    void upEl.offsetWidth;
    upEl.classList.add('upgrade-pop');
  }
  var escId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(String(itemId)) : String(itemId);
  var cellUps = document.querySelectorAll('.eq-slot[data-id="' + escId + '"] .ic-up, .item-cell[data-id="' + escId + '"] .ic-up');
  cellUps.forEach(function (c) {
    c.classList.remove('upgrade-pop');
    void c.offsetWidth;
    c.classList.add('upgrade-pop');
  });
}

// 背包「篩選」按鈕上的啟用數量（太古／品質各算一項）
function updateInventoryFilterBadge() {
  var btn = $id('inv-filter-btn');
  var badge = $id('inv-filter-count');
  if (!btn || !badge) return;
  var n = 0;
  ['inv-ancient-filter', 'inv-rarity-filter'].forEach(function (id) {
    var el = $id(id);
    if (el && el.value !== '') n++;
  });
  badge.textContent = n ? String(n) : '';
  btn.classList.toggle('has-filter', n > 0);
}

// 裝備操作列的「卸下」圖示（箭頭離開框線）
var EQUIP_UNEQUIP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"></path></svg>';

var EQUIP_ACTION_ENTRY_COOLDOWN_MS = 1000;

/* 只在換裝備或操作頁時起算；資料刷新與洗煉屬性選取不延長冷卻。 */
function syncEquipActionCooldown(it, act) {
  var cooldown = UI.equipActionCooldown;
  if (cooldown && cooldown.itemId === it.id && cooldown.act === act) return;
  UI.equipActionCooldown = {
    itemId: it.id,
    act: act,
    until: (act === 'upgrade' || act === 'reroll-affix') ? uiNowMs() + EQUIP_ACTION_ENTRY_COOLDOWN_MS : 0
  };
}

/* 洗煉模式（UI.equipRerollMode）：記著是哪一件裝備、選中第幾條詞條（it.affixes 索引）。
   詳情換件時保留洗煉頁並重選詞條。選中的索引若已不存在或詞條已下架（不渲染），改選第一條有渲染的詞條。 */
function equipRerollModeFor(it) {
  var mode = UI.equipRerollMode;
  if (!it || !mode || mode.itemId !== it.id) return null;
  var affixes = it.affixes || [];
  var sel = affixes[mode.selIdx];
  if (!sel || !AFFIX_POOL[sel.key]) {
    mode.selIdx = -1;
    for (var i = 0; i < affixes.length; i++) {
      if (AFFIX_POOL[affixes[i].key]) { mode.selIdx = i; break; }
    }
  }
  return mode;
}

function selectEquipRerollAffix(it, idx) {
  UI.equipRerollMode = { itemId: it.id, selIdx: idx };
}

/* 鑲嵌頁（UI.equipMatMode）有兩種：寶石 'socket'（孔＝it.sockets）、符文 'rune'（孔＝符文孔，js/runeword.js）。
   兩種的選孔、自動跳下一個空孔與 pending 鎖定走同一套，差別只在孔的來源與送出的指令。 */
function equipSlotsOf(it, kind) {
  if (kind === 'rune') return typeof rwSlots === 'function' ? rwSlots(it) : [];
  return it.sockets || [];
}

function equipRuneUiUnlocked(headerSnapshot) {
  if (headerSnapshot === undefined) headerSnapshot = uiHeaderPanelSnapshot();
  var player = headerSnapshot && headerSnapshot.player;
  return !!player && progressReached(player.level, player.reincarnations, RUNE_UNLOCK_LEVEL, RUNE_UNLOCK_REINCARNATION);
}

function equipSlotModeFor(it, kind) {
  var mode = UI.equipMatMode;
  if (!it || !mode || mode.itemId !== it.id || mode.mode !== kind) return null;
  if (kind === 'rune' && !equipRuneUiUnlocked()) { UI.equipMatMode = null; return null; }
  var sockets = equipSlotsOf(it, kind);
  if (kind === 'rune') {
    /* 符文頁：mode.draft = { 孔索引: 符文id } 是還沒刻印的暫放符文，只存在本機；已被真正鑲上或超出孔數的就清掉，
       選孔與自動跳孔把暫放的孔當成已佔用。 */
    var draft = mode.draft || (mode.draft = {});
    Object.keys(draft).forEach(function (k) { if (!(Number(k) < sockets.length) || sockets[k]) delete draft[k]; });
    sockets = sockets.map(function (id, i) { return id || draft[i] || null; });
  }
  if (mode.advanceFrom !== undefined && sockets[mode.advanceFrom]) {
    var from = mode.advanceFrom;
    mode.selIdx = sockets.length ? (from + 1) % sockets.length : -1;
    for (var step = 1; step <= sockets.length; step++) {
      var idx = (from + step) % sockets.length;
      if (!sockets[idx]) { mode.selIdx = idx; break; }
    }
    delete mode.advanceFrom;
  }
  if (!Number.isInteger(mode.selIdx) || mode.selIdx < 0 || mode.selIdx >= sockets.length) {
    mode.selIdx = sockets.indexOf(null);
    if (mode.selIdx < 0) mode.selIdx = sockets.length ? 0 : -1;
  }
  return mode;
}

function equipSocketModeFor(it) { return equipSlotModeFor(it, 'socket'); }

function equipRuneModeFor(it) { return equipSlotModeFor(it, 'rune'); }

/* 目前開著的鑲嵌頁（寶石或符文）；兩者互斥，都沒開回 null。 */
function equipSlotPageModeFor(it) { return equipSocketModeFor(it) || equipRuneModeFor(it); }

/* 對鑲嵌頁選中的空孔送出鑲嵌指令；成功（回覆 null）後游標跳到下一個空孔。
   args 由呼叫端備好（index 在這裡補）。換了模式或換了裝備後才到的回覆不影響新狀態。 */
function sendSlotSocketCommand(it, mode, command, args, failLabel) {
  var idx = mode.selIdx;
  args.index = idx;
  sendUiCommand(command, args, { keys: [itemPendingKey(it.id)], panels: ['inv', 'equip', 'gems', 'header'] }).then(function (result) {
    if (result !== null || UI.equipMatMode !== mode || !UI.sel || UI.sel.id !== it.id) return;
    mode.advanceFrom = idx;
    renderDetail();
  }).catch(function (error) {
    reportUiCommandFailure(failLabel, error, ['inv', 'equip', 'gems', 'header']);
  });
}

function socketSelectedGem(type, level, fusedId) {
  var it = findSelItem(), mode = equipSocketModeFor(it);
  if (!mode || isUiCommandPending(itemPendingKey(it.id)) || mode.selIdx < 0 || it.sockets[mode.selIdx]) return;
  if (fusedId) sendSlotSocketCommand(it, mode, 'gem.socketFused', { itemId: it.id, fusedId: fusedId }, STR(1587));
  else sendSlotSocketCommand(it, mode, 'gem.socket', { itemId: it.id, type: type, level: level }, STR(1587));
}

/* 暫放符文（js/runeword.js）：符文鑲嵌頁（UI.equipMatMode.mode === 'rune'）點符文圖示 → 先放進選中的符文孔當暫放，
   還沒真的鑲上、也不扣庫存；下方按鈕變「刻印」，按下去才送出（engraveRuneDrafts）。庫存格的數量已扣掉暫放的顆數，不能超放。 */
function socketRuneToSelected(runeId) {
  if (bossFightConfigLocked()) return;
  var it = findSelItem(), mode = equipRuneModeFor(it);
  if (!mode || mode.engraving || isUiCommandPending(itemPendingKey(it.id)) || mode.selIdx < 0 || rwSlots(it)[mode.selIdx]) return;
  var left = runesViewCount(uiGemsPanelSnapshot(), runeId) - runeDraftCount(mode.draft, runeId) + (mode.draft[mode.selIdx] === runeId ? 1 : 0);
  if (left < 1) return;
  mode.draft[mode.selIdx] = runeId;
  mode.advanceFrom = mode.selIdx;
  renderDetail();
}

function runeDraftCount(draft, runeId) {
  var n = 0;
  for (var k in (draft || {})) if (draft[k] === runeId) n++;
  return n;
}

/* 等這件裝備的指令鎖釋放（上一顆的回覆已到、面板已更新）才送下一顆；鎖還在時再送會被當成連送擋掉。最多等約 3 秒。 */
function waitUiCommandIdle(key, tries) {
  if (!isUiCommandPending(key)) return Promise.resolve();
  if (tries <= 0) return Promise.reject(new Error('等待裝備資料更新逾時'));
  return new Promise(function (resolve) { (typeof GameClock !== 'undefined' ? GameClock.setTimeout : setTimeout)(resolve, 50); }).then(function () { return waitUiCommandIdle(key, tries - 1); });
}

/* 刻印：把暫放的符文依孔位順序逐顆送 rune.socket；任何一顆失敗就停（沒送的仍留在暫放，已鑲上的不會回頭）。 */
function engraveRuneDrafts() {
  if (bossFightConfigLocked()) return;
  var it = findSelItem(), mode = equipRuneModeFor(it);
  if (!mode || mode.engraving || isUiCommandPending(itemPendingKey(it.id))) return;
  var picks = Object.keys(mode.draft).map(Number).sort(function (a, b) { return a - b; });
  if (!picks.length) return;
  mode.engraving = true;
  syncEquipSocketControls(it, mode);
  var finish = function () {
    mode.engraving = false;
    if (UI.equipMatMode === mode && UI.sel && UI.sel.id === it.id) renderDetail();
  };
  var panels = ['inv', 'equip', 'gems', 'header'];
  var chain = Promise.resolve(true);
  picks.forEach(function (idx) {
    chain = chain.then(function (ok) {
      if (!ok || UI.equipMatMode !== mode || !UI.sel || UI.sel.id !== it.id) return false;
      return waitUiCommandIdle(itemPendingKey(it.id), 60).then(function () {
        if (UI.equipMatMode !== mode || !UI.sel || UI.sel.id !== it.id || !mode.draft[idx]) return false;
        return sendUiCommand('rune.socket', { itemId: it.id, runeId: mode.draft[idx], index: idx }, { keys: [itemPendingKey(it.id)], panels: panels });
      }).then(function (result) {
        if (result !== null) return false;
        // ACK 只表示指令成功；面板到齊前保留草稿，不把符文先畫成空孔。
        // 真正鑲上的草稿由 equipRuneModeFor 依最新裝備快照清除。
        return waitUiCommandIdle(itemPendingKey(it.id), 60).then(function () { return true; });
      });
    });
  });
  return chain.then(finish).catch(function (error) {
    finish();
    reportUiCommandFailure(STR(1798), error, panels);
  });
}

/* 選孔與 pending 只更新現有控制項，保留素材節點及捲動位置。 */
function syncEquipSocketControls(it, mode) {
  var pane = $id('detail-pane');
  if (!pane || !pane.querySelectorAll || !pane.querySelector) return false;
  var holes = pane.querySelector('.equip-socket-page');
  if (!holes) return false;
  var pending = !!mode.engraving || isUiCommandPending(itemPendingKey(it.id));
  holes.querySelectorAll('[data-socket-pick]').forEach(function (button) {
    var selected = Number(button.getAttribute('data-socket-pick')) === mode.selIdx;
    if (button.getAttribute('aria-pressed') !== String(selected)) {
      button.setAttribute('aria-pressed', String(selected));
    }
    button.parentNode.classList.toggle('is-socket-selected', selected);
    if (button.disabled !== pending) button.disabled = pending;
  });
  var mutationPending = pending || bossFightConfigLocked();
  holes.querySelectorAll('[data-socket-remove], [data-rune-remove], [data-rune-erase], [data-rune-undraft]').forEach(function (button) {
    if (button.disabled !== mutationPending) button.disabled = mutationPending;
  });
  var disabled = mutationPending || mode.selIdx < 0 || !!equipSlotsOf(it, mode.mode)[mode.selIdx];
  var gems = pane.querySelector('.equip-socket-gems');
  // 同為空孔或同為已鑲孔時，寶石／符文可用狀態不變，不再掃整份庫存。
  // 清單內容替換後會清除此記錄，新的按鈕仍須同步 pending／孔位狀態。
  if (gems && gems._equipSocketDisabled !== disabled) {
    gems.querySelectorAll('[data-gem-socket], [data-gem-socket-fused], [data-rune-socket]').forEach(function (button) {
      if (button.disabled !== disabled) button.disabled = disabled;
    });
    gems._equipSocketDisabled = disabled;
  }
  mode.renderedIdx = mode.selIdx;
  var actionBar = $id('equip-action-bar');
  var engrave = actionBar && actionBar.querySelector && actionBar.querySelector('[data-act="engrave-rune"]');
  if (engrave) engrave.disabled = mutationPending;
  return true;
}

function syncEquipSocketPending() {
  if (UI.tab !== 'equip') return;
  var it = findSelItem(), mode = equipSlotPageModeFor(it);
  if (mode) syncEquipSocketControls(it, mode);
}

/* 鑲嵌頁下方的寶石格：每類寶石只列持有的最高階，再接融合寶石。 */
function equipGemGridHTML(gemsSnapshot) {
  var gemIcons = [];
  for (var gt in GEM_TYPES) {
    if (!isGemEnabled(gt)) continue;
    var gdef = GEM_TYPES[gt];
    for (var lv = GEM_FORGE_MAX_LEVEL; lv >= 1; lv--) {
      var n = gemsViewCount(gemsSnapshot, gt, lv);
      if (!n) continue;
      var gv = gdef.pct ? pctStr(gemStatValue(gt, lv)) : fmt(gemStatValue(gt, lv));
      gemIcons.push('<button type="button" class="equip-material-icon" data-gem-socket="' + gt + '" data-gem-level="' + lv + '" data-tip="' +
        esc(STR(1588, GEM_NAMES[lv] + gdef.name, n, gdef.statName.replace('%', ''), gv)) + '">' +
        gemIconHTML(gt, lv, 'gi-socket') + '<span class="socket-gem-level">' + lv + '</span><span class="socket-gem-count">×' + fmt(n) + '</span></button>');
      break;
    }
  }
  gemsViewFused(gemsSnapshot).forEach(function (fg) {
    if (!isFusedGemEnabled(fg)) return;
    gemIcons.push('<button type="button" class="equip-material-icon" data-gem-socket-fused="' + esc(fg.id) + '" data-tip="' +
      esc(STR(1589, fusedGemLabel(fg))) + '">' + fusedGemIconHTML(fg, 'gi-socket') + '<span class="socket-gem-count">×1</span></button>');
  });
  return gemIcons.length ? '<div class="equip-socket-gem-grid">' + gemIcons.join('') + '</div>' : '<div class="equip-material-empty">' + STR(1590) + '</div>';
}

/* 鑲嵌頁下方的符文格：列出符文庫存（高階在前），點圖示鑲進選中的符文孔（js/runeword.js）。 */
function equipRuneGridHTML(it, gemsSnapshot, draft) {
  var icons = [];
  for (var ri = RUNES.length - 1; ri >= 0; ri--) {
    var rune = RUNES[ri], rn = (typeof runesViewCount === 'function') ? runesViewCount(gemsSnapshot, rune.id) - runeDraftCount(draft, rune.id) : 0;
    if (rn < 1) continue;   // 暫放的也先扣掉：數量是「還能再放幾顆」
    icons.push('<button type="button" class="equip-material-icon rune-icon" data-rune-socket="' + rune.id + '"' +
      ' style="--c:' + rune.color + '" data-tip="' +
      esc(STR(1799, rune.name, rune.tier, rn, rwRuneStatLine(it, rune.id))) + '">' +
      runeStoneHTML(rune.id, 'rs-icon') + '<span class="socket-gem-level">' + rune.tier + '</span><span class="socket-gem-count">×' + fmt(rn) + '</span></button>');
  }
  return icons.length ? '<div class="equip-socket-gem-grid">' + icons.join('') + '</div>' : '<div class="equip-material-empty">' + STR(1800) + '</div>';
}

function resolvePendingInventorySelection(snapshot) {
  if (!snapshot || !UI.sel || UI.sel.source !== 'inv' || !UI.sel.id) return;
  var id = UI.sel.id;
  if (!inventoryViewItem(snapshot, id, false)) {
    // 掛機期間可能已分解或替換這件裝備。最新快照確認不存在後，清除選取。
    UI.sel = null;
    rememberEquipmentSelection();
    return;
  }
  var requests = [UI_WORKER_STATE.invRequestParams, UI_WORKER_STATE.panelQueued.inv];
  if (requests.some(function (params) {
    return params && (params.full || (params.detailIds && params.detailIds.indexOf(id) >= 0));
  })) return;
  requestPanelData('inv', true, { items: false, detailIds: [id] });
}

function renderDetail() {
  var pane = $id('detail-pane');
  var it = findSelItem();
  var twoHandShared = uiIsTwoHandSharedSlot(it, UI.sel && UI.sel.source, UI.sel && UI.sel.slot);
  // 逐顆刻印的裝備與庫存快照分開抵達；整批完成才更新目前符文頁，避免空孔及庫存跳動。
  var engravingMode = UI.equipMatMode;
  var renderedSocket = pane._equipSocketRender;
  if (engravingMode && engravingMode.engraving && UI.sel && UI.sel.id === engravingMode.itemId &&
      renderedSocket && renderedSocket.itemId === engravingMode.itemId && renderedSocket.kind === 'rune' &&
      pane.classList.contains('twohand-shared') === twoHandShared) {
    if (it) syncEquipSocketControls(it, engravingMode);
    return;
  }
  /* 換裝的面板快照可能先收到背包摘要；等完整詳情才更新標題及孔位。 */
  if (it && !Array.isArray(it.affixes)) {
    requestPanelData('inv', true, { detailIds: [it.id] });
    return;
  }
  var detailClass = itemDetailClass(it);
  pane.style.setProperty('--item-frame-color', it ? itemFrameColor(it.rarity) : '');
  if (detailClass === ' mythic-detail') pane.classList.add('mythic-detail');
  else pane.classList.remove('mythic-detail');
  if (detailClass === ' genesis-detail') pane.classList.add('genesis-detail');
  else pane.classList.remove('genesis-detail');
  if (detailClass === ' chaos-detail') pane.classList.add('chaos-detail');
  else pane.classList.remove('chaos-detail');
  if (twoHandShared) pane.classList.add('twohand-shared');
  else pane.classList.remove('twohand-shared');
  if (!it) pane.classList.remove('is-socket-page');
  if (!it || !UI.sel || UI.affixPoolItemId !== it.id) {
    hideAffixPool();
  }
  var headerSnapshot = uiHeaderPanelSnapshot();
  var invSnapshot = uiInventoryPanelSnapshot();
  var gemsSnapshot = uiGemsPanelSnapshot();
  var player = headerSnapshot && headerSnapshot.player;
  if (!it && UI.sel && UI.sel.source === 'inv') resolvePendingInventorySelection(invSnapshot);
  updateSelectionUI();
  if (!it) {
    if (!UI.sel) UI.equipActionCooldown = null;
    if (UI.sel && UI.sel.source === 'inv' && UI.sel.id) {
      pane.innerHTML = '<div class="hint">' + STR(1197) + '</div>';
    } else {
      pane.innerHTML = '<div class="hint">' + STR(1198) + '</div>';
    }
    pane.classList.remove('has-detail');
    var actionBar = $id('equip-action-bar');
    if (actionBar) {
      actionBar._actionsKey = null;
      actionBar.innerHTML =
        '<button class="btn btn-primary" disabled>' + STR(1199) + '</button>' +
        '<button class="btn" disabled>' + STR(1200) + '</button>' +
        '<button class="btn" disabled>' + STR(122) + '</button>' +
        '<button class="btn" disabled>' + STR(150) + '</button>' +
        '<button class="btn btn-icon" disabled aria-label="' + STR(74) + '">' + EQUIP_UNEQUIP_ICON + '</button>';
      actionBar.style.display = 'flex';
    }
    var matPanelEmpty = $id('equip-material-panel');
    if (matPanelEmpty) matPanelEmpty.innerHTML = '';
    return;
  }
  // 換件只沿用功能頁；詞條、孔位、暫放與等待狀態重新綁定，舊回覆不會操作新裝備。
  if (UI.equipRerollMode && UI.equipRerollMode.itemId !== it.id) selectEquipRerollAffix(it, 0);
  if (UI.equipMatMode && UI.equipMatMode.itemId !== it.id) {
    UI.equipMatMode = { itemId: it.id, mode: UI.equipMatMode.mode };
  }
  var cost = upgradeCost(it);
  var justUpgraded = false;
  if (it) {
    if (UI._upgradingItemId === it.id && (it.upgrade || 0) > (UI._upgradingItemPrevLevel || 0)) {
      justUpgraded = true;
      UI._upgradePopUntil = (typeof GameClock !== 'undefined' ? GameClock.dateNow() : Date.now()) + 850;
      UI._upgradePopItemId = it.id;
      UI._upgradingItemId = null;
    } else if (UI._upgradePopItemId === it.id && (typeof GameClock !== 'undefined' ? GameClock.dateNow() : Date.now()) < (UI._upgradePopUntil || 0)) {
      justUpgraded = true;
    }
  }
  var rerollMode = equipRerollModeFor(it);
  var socketMode = !rerollMode && equipSocketModeFor(it);
  var runeMode = !rerollMode && equipRuneModeFor(it);
  var slotMode = socketMode || runeMode;   // 鑲嵌頁（寶石或符文）：標題＋孔列＋下方素材格，取代一般詳情
  var matMode = !rerollMode && UI.equipMatMode && UI.equipMatMode.itemId === it.id ? UI.equipMatMode.mode : null;
  syncEquipActionCooldown(it, rerollMode ? 'reroll-affix' : (matMode || 'upgrade'));
  var sharedNoteHtml = twoHandShared ? twoHandSharedBadgeHTML(true) : '';
  var slotHeaderHtml = slotMode ? sharedNoteHtml + itemHeaderHTML(it, { justUpgraded: justUpgraded }) : null;
  var slotHolesHtml = slotMode ? (socketMode ? itemSocketHTML(it, { selIdx: -1, pending: false }) : itemRuneHTML(it, { selIdx: -1, pending: false, draft: runeMode.draft })) : null;
  var slotStockHtml = slotMode ? (socketMode ? equipGemGridHTML(gemsSnapshot) : equipRuneGridHTML(it, gemsSnapshot, runeMode.draft)) : null;
  var h = slotMode ?
    '<div class="equip-socket-header">' + slotHeaderHtml + '</div><div class="equip-socket-page">' + slotHolesHtml + '</div><div class="equip-socket-gems">' + slotStockHtml + '</div>' :
    sharedNoteHtml + itemDetailHTML(it, null, {
      equipment: equipViewEquipment(uiEquipPanelSnapshot()),
      asuraOn: uiAsuraDualWield(),
      gold: player && player.gold,
      essence: player && player.essence,
      justUpgraded: justUpgraded,
      reroll: rerollMode ? {
        active: true,
        selIdx: rerollMode.selIdx
      } : null
    });
  /* 操作列（2026-10 裝備頁改造）：一個主按鈕（背包裝備＝「裝備」，身上裝備＝「強化」）＋次按鈕，
     卸下縮成最右側的圖示。「鑲嵌／符文」是兩個鑲嵌頁：按下後詳情區換成「標題＋孔列＋下方的寶石或符文庫存格」，
     點孔選取、點庫存格鑲入選中的孔、孔右側「卸下」取下；按「強化」退出，換選別件則保留功能頁、重選孔位。
     「符文」取代了原本「附魔」按鈕的位置（附魔功能已關閉，data.js ENCHANT_ENABLED）。 */
  var actionsHtml = '';
  var pendingKey = itemPendingKey(it.id);
  var fromInv = UI.sel.source === 'inv';
  /* 洗煉模式時紅色主按鈕移到「洗煉」，表示目前是洗煉分頁；裝備／強化退回次按鈕 */
  if (fromInv) {
    actionsHtml += '<button class="btn' + (rerollMode || slotMode ? '' : ' btn-primary') + '" data-act="equip"' + pendingUiButtonAttributes(pendingKey) + '>' + STR(46) + '</button>';
  }
  var enoughUpGold = player && player.gold >= cost.gold;
  var enoughUpScrap = player && player.scrap >= cost.scrap;
  var upGoldHtml = '<span' + (enoughUpGold ? '' : ' style="color:#fca5a5"') + '><img src="images/icon_gold.png" class="res-icon"> ' + fmt(cost.gold) + '</span>';
  var upScrapHtml = '<span' + (enoughUpScrap ? '' : ' style="color:#fca5a5"') + '><img src="images/icon_scrap.png" class="res-icon"> ' + fmt(cost.scrap) + '</span>';
  var upTip = STR(1201, upGoldHtml, upScrapHtml);
  actionsHtml += '<button class="btn' + (fromInv || rerollMode || slotMode ? '' : ' btn-primary') + ' act-btn-tooltip" data-act="upgrade" data-tip="' + esc(rerollMode || slotMode ? STR(1202) : upTip) + '"' + pendingUiButtonAttributes(pendingKey) + '>' + STR(1199) + '</button>';

  var rrAttrs = '';
  if (rerollMode) {
    var rrAffix = it.affixes[rerollMode.selIdx];
    if (rrAffix && AFFIX_POOL[rrAffix.key]) {
      var rrCost = rerollCost(it);
      var rrGoldHtml = '<span' + (player && player.gold < rrCost.gold ? ' style="color:#fca5a5"' : '') + '><img src="images/icon_gold.png" class="res-icon"> ' + fmt(rrCost.gold) + '</span>';
      var rrEssenceHtml = '<span' + (player && player.essence < rrCost.essence ? ' style="color:#fca5a5"' : '') + '><img src="images/icon_essence.png" class="res-icon"> ' + fmt(rrCost.essence) + '</span>';
      var rrDesc = rrAffix.ancient ? STR(1203) : STR(1204);
      rrAttrs = ' data-tip="' + esc(STR(1205, AFFIX_POOL[rrAffix.key].name, rrDesc, rrGoldHtml, rrEssenceHtml)) + '"';
    } else {
      rrAttrs = ' disabled data-tip="' + STR(1206) + '"';
    }
    rrAttrs += pendingUiButtonAttributes(pendingKey);
  }
  actionsHtml += '<button class="btn' + (rerollMode ? ' btn-primary act-btn-tooltip' : '') + '" data-act="' + (rerollMode ? 'reroll-affix' : 'toggle-reroll') + '"' + rrAttrs + '>' + STR(1200) + '</button>';
  actionsHtml += '<button class="btn' + (socketMode ? ' btn-primary' : '') + '" data-act="toggle-socket" aria-pressed="' + (matMode === 'socket') + '">' + STR(122) + '</button>';
  if (runeMode && Object.keys(runeMode.draft).length) {
    /* 有暫放的符文：「符文」鈕變「刻印」，按下才真的鑲上 */
    actionsHtml += '<button class="btn btn-primary act-btn-tooltip engrave-pending" data-act="engrave-rune" data-tip="' + esc(STR(1207, Object.keys(runeMode.draft).length)) + '"' + pendingUiButtonAttributes(pendingKey) + '>' + STR(1208) + '</button>';
  } else {
    var runeAttrs = '';
    if (!equipRuneUiUnlocked(headerSnapshot)) {
      runeAttrs = ' disabled data-tip="' + esc(STR(2580, progressRequirementText(RUNE_UNLOCK_LEVEL, RUNE_UNLOCK_REINCARNATION))) + '"';
    }
    actionsHtml += '<button class="btn' + (runeMode ? ' btn-primary' : '') + '" data-act="toggle-rune" aria-pressed="' + (matMode === 'rune') + '"' + runeAttrs + '>' + STR(150) + '</button>';
  }
  if (!fromInv) {
    actionsHtml += '<button class="btn btn-icon act-btn-tooltip" data-act="unequip" aria-label="' + STR(74) + '" data-tip="' + STR(74) + '"' +
      pendingUiButtonAttributes(pendingKey) + '>' + EQUIP_UNEQUIP_ICON + '</button>';
  }
  var oldGems = pane.querySelector && pane.querySelector('.equip-socket-gems');
  var oldHoles = pane.querySelector && pane.querySelector('.equip-socket-page');
  var oldHeader = pane.querySelector && pane.querySelector('.equip-socket-header');
  var gemsScroll = oldGems ? oldGems.scrollTop : 0;
  var holesScroll = oldHoles ? oldHoles.scrollTop : 0;
  var previousSocket = pane._equipSocketRender;
  // 同一件裝備、同一種鑲嵌頁才就地更新；寶石⇄符文互切要整頁重建，孔列與素材格的節點才不會混用
  if (slotMode && previousSocket && previousSocket.itemId === it.id && previousSocket.kind === slotMode.mode && oldHeader && oldHoles && oldGems) {
    if (previousSocket.header !== slotHeaderHtml) oldHeader.innerHTML = slotHeaderHtml;
    if (previousSocket.holes !== slotHolesHtml) oldHoles.innerHTML = slotHolesHtml;
    if (previousSocket.gems !== slotStockHtml) {
      oldGems.innerHTML = slotStockHtml;
      delete oldGems._equipSocketDisabled;
    }
  } else {
    pane.innerHTML = h;
  }
  pane._equipSocketRender = slotMode ? { itemId: it.id, kind: slotMode.mode, header: slotHeaderHtml, holes: slotHolesHtml, gems: slotStockHtml } : null;
  pane.classList.add('has-detail');
  if (!slotMode) pane.classList.remove('is-socket-page');
  if (slotMode) {
    pane.classList.add('is-socket-page');
    if (pane.querySelector) {
      pane.querySelector('.equip-socket-gems').scrollTop = gemsScroll;
      var holes = pane.querySelector('.equip-socket-page');
      holes.scrollTop = holesScroll;
      syncEquipSocketControls(it, slotMode);
    }
    slotMode.renderedIdx = slotMode.selIdx;
  }
  /* 右側素材面板（#equip-material-panel）：寶石與符文都改在詳情區內鑲嵌，目前沒有內容；保留元素並清空，避免殘留舊內容 */
  var matPanel = $id('equip-material-panel');
  if (matPanel) matPanel.innerHTML = '';
  var actionBar = $id('equip-action-bar');
  if (actionBar) {
    /* 內容沒變就不重建按鈕：equip／gems 面板在掛機掉落時一直送進來，每次都 innerHTML 會把正被按住的按鈕換成新節點，
       mousedown 與 mouseup 落在不同元素上，瀏覽器就不送 click——表現成「按了沒反應、要按好幾下」（符文刻印最明顯）。 */
    var actionsKey = actionsHtml + (bossFightConfigLocked() ? '|locked' : '');
    if (actionBar._actionsKey !== actionsKey) {
      actionBar.innerHTML = actionsHtml;
      actionBar._actionsKey = actionsKey;
    }
    actionBar.style.display = 'flex';
  }
  if (UI.affixPoolItemId && it && UI.sel && UI.affixPoolItemId === it.id) {
    var overlay = $id('affix-pool-overlay');
    if (overlay && overlay.style.display !== 'none') {
      var poolBtn = pane ? pane.querySelector('[data-affix-pool-toggle]') : null;
      var newSource = poolBtn && poolBtn.nextElementSibling;
      if (newSource) {
        overlay.innerHTML = newSource.innerHTML;
        UI.affixPoolSource = newSource;
        UI.affixPoolAnchor = poolBtn;
        if (typeof positionAffixPool === 'function') positionAffixPool(poolBtn);
      }
    }
  }
  syncBossConfigControls();
}

function equipSlotType(slot) {
  return (typeof slotTypeOf === 'function') ? slotTypeOf(slot) : slot;
}

function equipSlotMatches(itemSlot, equipSlot) {
  return !!itemSlot && !!equipSlot && equipSlotType(itemSlot) === equipSlotType(equipSlot);
}

// 物品格是否可裝入指定裝備欄：優先用 data-eqslots（實例可裝欄位，武器依類型而異），
// 無此屬性時退回部位種類比對
function cellMatchesEquipSlot(el, equipSlot) {
  var list = el.getAttribute('data-eqslots');
  if (list) return list.split(',').indexOf(equipSlot) >= 0;
  return equipSlotMatches(el.getAttribute('data-slot'), equipSlot);
}

function selectionSlotForItem(selItem) {
  if (UI.sel && (UI.sel.source === 'equip-slot' || UI.sel.source === 'equip')) {
    return UI.sel.slot || null;
  }
  if (selItem && UI.sel && UI.sel.source === 'inv') {
    var invSnapshot = uiInventoryPanelSnapshot();
    var equipSnapshot = uiEquipPanelSnapshot();
    return uiEquipTargetSlotFromSnapshot(selItem,
      (invSnapshot && invSnapshot.viewEquipment) || equipViewEquipment(equipSnapshot));
  }
  return null;
}

// An inventory panel detailIds response may contain only the item currently
// hovered, so the selected item's full object can be temporarily absent from
// `details`.  Grid highlighting only needs the summary (id/slot), not affixes.
function selectionItemForGrid(invSnapshot) {
  var item = findSelItem();
  if (item) return item;
  if (UI.sel && UI.sel.source === 'inv') {
    return inventoryViewItem(invSnapshot || uiInventoryPanelSnapshot(), UI.sel.id, false);
  }
  return null;
}

function selectionEquipSlotsForItem(selItem, selectedSlot) {
  if (!selectedSlot) return [];
  var slots = [selectedSlot];
  // 雙手武器實際只記在 weapon，但裝備欄會在 weapon2 顯示同一把武器的 duplicate。
  if (UI.sel && UI.sel.source === 'inv' && selectedSlot === 'weapon' &&
      typeof isTwoHandItem === 'function' && isTwoHandItem(selItem)) {
    slots.push('weapon2');
  }
  return slots;
}

// 同一件雙手武器會同時渲染在 weapon 與 weapon2；互點兩格時應轉移欄位選取，
// 只有再次點擊同一格才取消選取。
function equipmentSelectionChoice(selection) {
  if (!selection) return null;
  if ((selection.source === 'equip' || selection.source === 'equip-slot') &&
      typeof SLOT_LIST !== 'undefined' && SLOT_LIST.indexOf(selection.slot) >= 0) {
    return { source: 'equip-slot', slot: selection.slot };
  }
  if (selection.source === 'inv' && typeof selection.id === 'string' && selection.id && selection.id.length <= 200) {
    return { source: 'inv', id: selection.id };
  }
  return null;
}
function equipmentSelectionMemory() {
  if (UI.equipmentSelectionMemory) return UI.equipmentSelectionMemory;
  var memory = { decided: false, restored: false, choice: null };
  try {
    var raw = localStorage.getItem('idle-rpg.equipmentSelection.v1');
    if (raw !== null) {
      var saved = JSON.parse(raw);
      var choice = saved && equipmentSelectionChoice(saved.selection);
      if (saved && Object.prototype.hasOwnProperty.call(saved, 'selection') && (saved.selection === null || choice)) {
        memory.decided = true; memory.choice = choice;
      }
    }
  } catch (error) {}
  UI.equipmentSelectionMemory = memory;
  return memory;
}
function rememberEquipmentSelection() {
  var memory = equipmentSelectionMemory();
  memory.decided = true;
  memory.restored = true;
  memory.choice = equipmentSelectionChoice(UI.sel);
  try { localStorage.setItem('idle-rpg.equipmentSelection.v1', JSON.stringify({ selection: memory.choice })); } catch (error) {}
}
function syncEquipmentSelectionMemory(snapshot) {
  if (!snapshot) return;
  var memory = equipmentSelectionMemory();
  if (!memory.restored) {
    memory.restored = true;
    if (memory.decided) UI.sel = memory.choice ? Object.assign({}, memory.choice) : null;
    else if (UI.sel) rememberEquipmentSelection();
  }
  if (UI.sel && UI.sel.slot) UI.lastEquipSlot = UI.sel.slot;
}
function selectFilledCell(cell) {
  var cid = cell.getAttribute('data-id');
  var cellSource = cell.getAttribute('data-src');
  var cellSlot = cell.getAttribute('data-slot');
  if (UI.sel && UI.sel.id === cid) {
    if (UI.sel.source === 'equip' && cellSource === 'equip' && UI.sel.slot !== cellSlot) {
      UI.sel.slot = cellSlot;
      UI.lastEquipSlot = cellSlot;
      rememberEquipmentSelection();
      return;
    }
    UI.sel = null;
    rememberEquipmentSelection();
    return;
  }
  UI.sel = { id: cid, source: cellSource };
  if (UI.sel.source === 'equip') {
    UI.lastEquipSlot = cellSlot;
    UI.sel.slot = cellSlot;
  }
  rememberEquipmentSelection();
}

function updateSelectionUI(cells) {
  var selItem = selectionItemForGrid();
  var selectedSlot = selectionSlotForItem(selItem);
  var selectedEquipSlots = selectionEquipSlotsForItem(selItem, selectedSlot);
  var highlightInventoryBySlot = !!(UI.sel && (UI.sel.source === 'equip-slot' || UI.sel.source === 'equip'));
  var highlightEquipByInventory = !!(UI.sel && UI.sel.source === 'inv');
  // 背包框借給神鑄頁時，裝備頁的選取不可以把那裡的格子置灰（那裡的點擊是放入法陣；見 mountInventoryBox）
  var forgeMode = UI.tab === 'forge';
  var forgedDimmingChanged = false;

  (cells || document.querySelectorAll('.item-cell, .eq-slot')).forEach(function (el) {
    if (el.hidden) return;
    var isItem = el.classList.contains('item-cell');
    var selected = false, dimmed = false, match = false;
    if (!(forgeMode && isItem)) {
      if (selectedSlot && selectedEquipSlots.indexOf(el.getAttribute('data-slot')) >= 0 && el.classList.contains('eq-slot')) {
        match = highlightEquipByInventory;
        selected = !highlightEquipByInventory;
      }
      if (selItem && isItem && UI.sel && UI.sel.source === 'inv') {
        selected = el.getAttribute('data-id') === selItem.id;
        dimmed = !selected && el.getAttribute('data-slot') !== selItem.slot;
      }
      if (highlightInventoryBySlot && selectedSlot && !forgeMode && isItem) {
        dimmed = !cellMatchesEquipSlot(el, selectedSlot);
      }
    }
    // 先算最終狀態再寫；remove後再add同名class仍會讓每個保留格重新算樣式／繪製。
    if (el.classList.contains('selected') !== selected) el.classList[selected ? 'add' : 'remove']('selected');
    if (el.classList.contains('dimmed') !== dimmed) {
      el.classList[dimmed ? 'add' : 'remove']('dimmed');
      if (el.classList.contains('item-forged')) forgedDimmingChanged = true;
    }
    if (el.classList.contains('inventory-selection-match') !== match) el.classList[match ? 'add' : 'remove']('inventory-selection-match');
  });
  // 置灰的格子不畫流光
  if (forgedDimmingChanged && typeof ForgedFx !== 'undefined') ForgedFx.invalidate(document.getElementById('inventory-grid'));
}

function showFloatingText(btn, text, color, point) {
  if (!point) {
    var rect = window.UiCanvas.rect(btn);
    point = { x: rect.left + rect.width / 2, y: rect.top };
  }
  var el = document.createElement('div');
  el.textContent = text;
  el.className = 'game-floating-text';
  el.style.position = 'fixed';
  el.style.left = point.x + 'px';
  el.style.top = point.y + 'px';
  el.style.transform = 'translate(-50%, -100%)';
  el.style.color = color;
  el.style.fontWeight = 'bold';
  el.style.textShadow = '0 0 4px #000';
  el.style.pointerEvents = 'none';
  el.style.zIndex = '9999';
  el.style.transition = 'top 0.8s ease-out, opacity 0.8s ease-out';
  $id('ui-shell').appendChild(el);

  el.offsetHeight; // force reflow

  el.style.top = (point.y - 40) + 'px';
  el.style.opacity = '0';

  UI_GAME_TIMING.setTimeout(function () {
    if (el.parentNode) el.parentNode.removeChild(el);
  }, 800);
  return el;
}

function isSuccessfulUpgradeResult(commandName, result) {
  // 升級指令的成功契約不同；不能把未回覆或錯誤處理後的空值一律當成功。
  if (result && (result.err || result.ok === false)) return false;
  var value = result && Object.prototype.hasOwnProperty.call(result, 'result') ? result.result : result;
  if (commandName === 'item.upgrade') return value === 'ok';
  if (commandName === 'skill2.max') return value === true;
  if (commandName === 'player.buyInvUpgrade') {
    return !!value && Number.isFinite(value.cap) && value.cap > 0 && Number.isFinite(value.cost) && value.cost >= 0;
  }
  return value === null && [
    'chest.upgrade', 'gem.shopUpgrade', 'newforge.upgradePart', 'gem.resonanceUpgrade',
    'relic.upgrade', 'talent.upgrade', 'talent.max', 'skill2.learn', 'skill2.ultPick', 'newforge.unlockPartSlot'
  ].indexOf(commandName) >= 0;
}

function makeUpgradeSuccessFeedback(button, commandName) {
  // 等待 ACK 時面板可能重建按鈕，先保留點擊當下的畫布座標與所在面板。
  var tab = UI.tab, shown = false, point = null;
  var panel = button && button.closest ? button.closest('.tab, [role="dialog"], .modal-overlay, .system-overlay') : null;
  if (button && button.getClientRects && button.getClientRects().length &&
      typeof window !== 'undefined' && window.UiCanvas) {
    var rect = window.UiCanvas.rect(button);
    if (rect.width > 0 && rect.height > 0) point = { x: rect.left + rect.width / 2, y: rect.top };
  }
  return function (result) {
    if (shown || !isSuccessfulUpgradeResult(commandName, result)) return;
    shown = true;
    if (!point || UI.tab !== tab || (typeof document !== 'undefined' && document.hidden) ||
        (typeof GameClock !== 'undefined' && GameClock.isPaused()) ||
        (panel && (!panel.isConnected || !panel.getClientRects().length))) return;
    // 饋贈的懸停提示由商店面板用最新投影刷新。
    if (commandName !== 'gem.shopUpgrade') hideTooltip();
    var floating = showFloatingText(button, STR(152), '#7dd3fc', point);
    if (floating && floating.style) floating.style.zIndex = '16001';
  };
}

/* ---- 生產線與合成 ---- */
function detailAction(act, actBtn) {
  var it = findSelItem();
  if (!it || act === 'tosynth') return;

  var cooldown = UI.equipActionCooldown;
  if ((act === 'upgrade' || act === 'reroll-affix') && cooldown &&
    cooldown.itemId === it.id && cooldown.act === act && uiNowMs() < cooldown.until) {
    if (actBtn) showFloatingText(actBtn, STR(743), '#fca5a5');
    return;
  }

  var headerSnapshot = uiHeaderPanelSnapshot();
  var player = headerSnapshot && headerSnapshot.player;
  if (player) {
    if (act === 'upgrade') {
      var upCost = typeof upgradeCost === 'function' ? upgradeCost(it) : null;
      if (upCost && ((player.gold || 0) < (upCost.gold || 0) || (player.scrap || 0) < (upCost.scrap || 0))) {
        if (actBtn) showFloatingText(actBtn, STR(151), '#fca5a5');
        return;
      }
    } else if (act === 'reroll-affix') {
      var rrCost = typeof rerollCost === 'function' ? rerollCost(it) : null;
      if (rrCost && ((player.gold || 0) < (rrCost.gold || 0) || (player.essence || 0) < (rrCost.essence || 0))) {
        if (actBtn) showFloatingText(actBtn, STR(151), '#fca5a5');
        return;
      }
    }
  }

  var commandName = null;
  var args = { itemId: it.id };
  var panels = ['inv', 'equip', 'header'];
  if (act === 'equip') {
    commandName = 'item.equip';
    panels = ['equip', 'header', 'inv'];
    var equipSnapshot = uiEquipPanelSnapshot();
    args.setIndex = equipSnapshot && typeof equipSnapshot.equipView === 'number' ? equipSnapshot.equipView : 0;
    // The Worker cannot see the main-thread selection state. Preserve the
    // slot the player selected (notably the right-hand ring) instead of
    // letting equipItem fall back to its default candidate order.
    var selectedEquipSlot = selectionSlotForItem(it);
    if (selectedEquipSlot) args.slotKey = selectedEquipSlot;
  } else if (act === 'unequip') {
    commandName = 'item.unequip';
    panels = ['equip', 'header', 'inv'];
    if (UI.sel && UI.sel.slot) args.slotKey = UI.sel.slot;
  } else if (act === 'salvage') {
    commandName = 'item.salvage';
    panels = ['inv', 'equip', 'header', 'gems'];
  } else if (act === 'upgrade') {
    commandName = 'item.upgrade';
    UI._upgradingItemId = it.id;
    UI._upgradingItemPrevLevel = it.upgrade || 0;
  } else if (act === 'reroll-affix') {
    var rrMode = equipRerollModeFor(it);
    var rrAffix = rrMode && it.affixes[rrMode.selIdx];
    if (!rrAffix || !AFFIX_POOL[rrAffix.key] || isUiCommandPending(itemPendingKey(it.id))) return;
    commandName = 'item.rerollAffix';
    args.affixKey = rrAffix.key;
  } else if (act === 'lock') {
    commandName = 'item.setLock';
    args.locked = !it.locked;
    panels = ['inv', 'equip'];
  }
  if (!commandName) return;
  var upgradeFeedback = act === 'upgrade' ? makeUpgradeSuccessFeedback(actBtn, commandName) : null;
  sendUiCommand(commandName, args, {
    silentResultError: true,  // 下方 .then 自行回報（含材料不足的浮動提示）
    keys: [itemPendingKey(it.id)],
    panels: panels
  }).then(function (result) {
    var resultError = typeof uiCommandResultError === 'function' ? uiCommandResultError(result, commandName) : null;
    if (resultError) {
      if (act === 'upgrade') UI._upgradingItemId = null;
      if (actBtn && (String(resultError).indexOf('資源不足') >= 0 || String(resultError).indexOf('不足') >= 0 || resultError === 'poor')) {
        showFloatingText(actBtn, STR(151), '#fca5a5');
      } else {
        reportUiCommandFailure(STR(1209), resultError, panels);
      }
      return;
    }
    if (typeof UISound !== 'undefined') UISound.commandResult(commandName, result);
    if (act === 'equip') {
      UI.sel = null;
      rememberEquipmentSelection();
      triggerEquipFlash(args.slotKey || it.slot, it);
      renderDetail();
    }
    if (act === 'unequip') {
      UI.sel = { source: 'equip-slot', slot: args.slotKey || it.slot };
      rememberEquipmentSelection();
    }
    if (act === 'salvage') { UI.sel = null; rememberEquipmentSelection(); }
    if (act === 'upgrade' && actBtn) {
      var upgradeResult = result && hasOwnUiState(result, 'result') ? result.result : result;
      if (upgradeResult === 'ok') {
        upgradeFeedback(result);
        triggerUpgradeNumberAnimation(it.id);
      }
      else if (upgradeResult === 'fail') showFloatingText(actBtn, STR(153), '#fca5a5');
      else if (upgradeResult === 'poor') showFloatingText(actBtn, STR(151), '#fca5a5');
      UI._upgradingItemId = null;
    }
  }).catch(function (error) {
    if (act === 'upgrade') UI._upgradingItemId = null;
    if (actBtn && error && (String(error).indexOf('資源不足') >= 0 || String(error).indexOf('不足') >= 0)) {
      showFloatingText(actBtn, STR(151), '#fca5a5');
    } else {
      reportUiCommandFailure(STR(1209), error, panels);
    }
  });
}
function salvageAllUnlocked(maxRarity, maxLevel, maxAncient) {
  var args = {};
  if (typeof maxRarity === 'number' && !isNaN(maxRarity)) args.maxRarity = maxRarity;
  if (typeof maxLevel === 'number' && !isNaN(maxLevel) && maxLevel > 0) args.maxLevel = maxLevel;
  if (typeof maxAncient === 'number' && !isNaN(maxAncient)) args.maxAncient = maxAncient;
  sendUiCommand('item.salvageBulk', args, {
    silentResultError: true,  // 下方 .then 自行回報
    keys: [nodePendingKey('salvage-bulk')],
    panels: ['inv', 'equip', 'header', 'gems']
  }).then(function (result) {
    var resultError = typeof uiCommandResultError === 'function' ? uiCommandResultError(result) : null;
    if (resultError) {
      reportUiCommandFailure(STR(1210), resultError, ['inv', 'equip', 'header', 'gems']);
      return;
    }
    if (UI.sel && UI.sel.source === 'inv' && !findSelItem()) { UI.sel = null; rememberEquipmentSelection(); }
  }).catch(function (error) {
    reportUiCommandFailure(STR(1210), error, ['inv', 'equip', 'header', 'gems']);
  });
}

/* ---- 生產線分頁 ---- */
/* 附魔書庫存＋強化節點（原生產線頁面板，已搬入熔爐分頁；renderNewForge 呼叫） */
function renderForgeExtras(factorySnapshot, headerSnapshot) {
  var f = factorySnapshot && factorySnapshot.factory;
  var player = headerSnapshot && headerSnapshot.player;
  if (!f || !player) return;
  /* 附魔功能關閉（data.js ENCHANT_ENABLED）：整張「附魔書」卡片隱藏，符文改在裝備頁使用 */
  var encCard = ($id('enc-books') && $id('enc-books').closest) ? $id('enc-books').closest('.nfx-books') : null;
  if (encCard) encCard.style.display = ENCHANT_ENABLED ? '' : 'none';
  if (!ENCHANT_ENABLED) return;
  var encBooks = $id('enc-books');
  if (encBooks) {
    var bookChips = [];
    for (var bk in player.books) {
      if (player.books[bk] > 0) bookChips.push('<span class="book-chip">' + ENCHANTS[bk].emoji + esc(ENCHANTS[bk].name) + ' x' + player.books[bk] + '</span>');
    }
    encBooks.innerHTML = bookChips.length ? bookChips.join('') : STR(1306);
  }
  var encInfo = $id('enc-info');
  if (encInfo) encInfo.textContent = STR(1307, fmt(player.essence), ENCHANT_ESSENCE_COST, fmt(f.stats.enchanted));

}

function partIconHTML(key) {
  var iconMap = {
    scrapForge: ['icon_scrap.png'],
    goldSluice: ['icon_gold.png'],
    extractLens: ['icon_essence.png'],
    gemCollector: ['icon_gems.png'],
    ancientEssenceRate: ['icon_ancient_essence.png']
  };
  var icons = iconMap[key];
  if (!icons) return PART_TYPES[key] ? PART_TYPES[key].emoji : '';
  return icons.map(function (name) {
    return '<img src="images/' + name + '" class="part-material-icon" alt="">';
  }).join('');
}

// 將工廠設定同步到輸入元件（初始化 / 讀檔後）
// 舊生產線頁的篩選/合成節點已移除；自動穿裝控制位於裝備頁。
function syncFactoryInputs() {
  var factorySnapshot = uiFactoryPanelSnapshot();
  var f = factorySnapshot && factorySnapshot.factory;
  var autoEq = $id('toggle-autoequip');
  if (autoEq) autoEq.checked = !!(f && f.autoEquip);

}


/* ---- 熔爐分頁（正式版：品質勾選路由）----
   邏輯層 → js/newforge.js；資料表 → js/data.js。
   熔爐清單以整段 innerHTML 重建，僅在內容變動且未聚焦互動元件時覆寫；
   帶視覺由 nfUpdateBelts 定點更新，批次流動不擊穿快取。 */

// 拆解品質色塊（常駐）：勾選＝該品質裝備自動入帶拆解，未勾＝保留；上鎖與神鑄創世永遠保留。
// 底層仍是 data-nf-qual 的 checkbox，change 事件與指令不變；外觀由 CSS 的 :has(:checked) 即時反映。
function nfQualityChipsHTML(fu) {
  var chips = '';
  for (var r = 0; r < RARITIES.length; r++) {
    if (isGodforgedRarity(r)) continue;
    chips += '<label class="nf-qchip" style="--c:' + RARITIES[r].color + '"><input type="checkbox" data-nf-fid="' + fu.id + '" data-nf-qual="' + r + '"' +
      pendingUiButtonAttributes(furnacePendingKey(fu.id)) +
      (fu.qualities[r] ? ' checked' : '') + '><span>' + RARITIES[r].name + '</span></label>';
  }
  return '<div class="nf-quals"><span class="nf-label" data-tip="' + STR(1421) + '">' + STR(109) + '</span>' + chips + '</div>';
}

// 傳送帶批次圖示（帶頭在左＝即將入爐；沿用背包的正式裝備與武器類型圖示）。
// 帶尾 +N 區由 nfUpdateBelts 更新；沒有等待佇列時收起，讓裝備由輸送帶最右端入場。
function nfBeltChipsHTML(fu) {
  var show = fu.belt.slice(0, NEW_FORGE_BELT_SHOW);
  var chips = show.map(function (it) {
    var info = SLOT_INFO[it.slot];
    var iconFile = itemIconFile(it, info);
    var icon = iconFile ? '<img src="images/' + esc(iconFile) + '" class="nf-belt-icon" alt="">' : info.emoji;
    return '<span class="conv-chip' + itemRarityEffectClass(it.rarity) + '" style="border-color:' + itemFrameColor(it.rarity) + '" data-tip="' +
      esc(rarityTag(it)) + '">' + icon + '</span>';
  }).join('');
  return chips || STR(1423);
}

// 只在目標熔爐預覽核心的額外百分點；零件工坊的原始描述保持共用partDesc。
function nfPartDescHTML(p, fu, nf, factory) {
  var desc = esc(partDesc(p));
  if (p.key === 'furnaceCore' || !fu || !Array.isArray(fu.parts)) return desc;
  var levels = (nf && nf.partLevels) || (factory && factory.partLevels) || {};
  var coreValue = partValueForLevel('furnaceCore', partLevelFor('furnaceCore', levels));
  var coreBonus = fu.parts.reduce(function (sum, part) {
    return sum + (part && part.key === 'furnaceCore' ? coreValue : 0);
  }, 0);
  var base = effectivePartEffectValue(p.key, partValue(p));
  var extra = Math.round(base * coreBonus / 100 * 100) / 100;
  if (extra <= 0) return desc;
  var valueText = base < 1 ? String(Math.round(base * 100) / 100) : fmt1(base);
  var bonusHTML = '<span style="color:var(--good)">(+' + extra + '%)</span>';
  return esc(PART_TYPES[p.key].desc).replace('{v}%', valueText + '%' + bonusHTML);
}

// 零件置入格列：已裝＝零件晶片（點擊卸下）、空格＝零件N（點擊開啟零件列表）、
// 下一格＝🔒解鎖（顯示金幣成本）、其餘＝🔒
function nfPartSlotsHTML(fu, nf, factory, player) {
  var cells = '';
  for (var s = 0; s < NEW_FORGE_PART_SLOTS_MAX; s++) {
    if (s < fu.partSlots) {
      var p = fu.parts[s]; // 裝配資料只保存 {key}；等級由 nf.partLevels 即時決定
      if (p && PART_TYPES[p.key]) {
        var partLevels = (nf && nf.partLevels) || (factory && factory.partLevels) || {};
        var currentLevel = Number(partLevels[p.key]) || 1;
        // 已裝＝正方形小圖示（全稱在 tooltip；點擊依格位索引卸下）
        cells += '<button class="nf-part-slot nf-part-filled nf-part-ico" data-nf-fid="' + fu.id + '" data-nf-partun="' + s + '"' + pendingUiButtonAttributes(furnacePendingKey(fu.id)) + ' data-tip="' + esc(STR(1424, currentLevel, nfPartDescHTML({ key: p.key, level: currentLevel }, fu, nf, factory))) + '">' + partIconHTML(p.key) + '</button>';
      } else {
        cells += '<button class="nf-part-slot" data-nf-fid="' + fu.id + '" data-nf-partsopen="1" data-tip="' + STR(1425) + '">' + STR(1426, (s + 1)) + '</button>';
      }
    } else if (s === fu.partSlots) {
      var reincarnations = Math.max(0, Math.floor(Number(player.reincarnations) || 0));
      var cost = newForgePartSlotCost(reincarnations, fu.partSlots, nf.furnaces.length);
      var ok = (player.gold || 0) >= cost;
      cells += '<button class="nf-part-slot nf-part-lock' + (ok ? '' : ' nf-part-poor') + '" data-nf-fid="' + fu.id + '" data-nf-unlockslot="1"' + pendingUiButtonAttributes(furnacePendingKey(fu.id)) + ' data-tip="' + STR(1427, (s + 1), fmtFull(cost)) + '">🔒 ' + fmt(cost) + '</button>';
    } else {
      cells += '<span class="nf-part-slot nf-part-lock">🔒</span>';
    }
  }
  return '<div class="nf-parts-row">' + cells + '</div>';
}

// 零件選擇列表（點擊零件格開啟；出現在該熔爐卡片下方）：
// 新制只選擇零件種類，裝配時直接使用全域目前等級，不再選擇或複製零件實體。
function nfPartsListHTML(fu, factory, nf) {
  var levels = (nf && nf.partLevels) || (factory && factory.partLevels) || {};
  var keys = Object.keys(PART_TYPES).filter(function (key) { return PART_TYPES[key].node === 'salvage'; });
  var chips = keys.map(function (key) {
    var level = levels[key] || 1;
    return '<span class="part-chip" style="cursor:pointer; border-color:var(--accent);" data-nf-fid="' + fu.id + '" data-nf-partinstall-key="' + key + '"' + pendingUiButtonAttributes(furnacePendingKey(fu.id)) + ' data-tip="' + esc(STR(1428, level, nfPartDescHTML({ key: key, level: level }, fu, nf, factory))) + '">' + partIconHTML(key) + esc(partName({ key: key, level: level })) + '</span>';
  }).join('');
  return '<div class="nf-parts-list"><div class="nf-parts-list-head">' + STR(1429, fu.id, fu.parts.length, fu.partSlots) + '<button class="btn sm" data-nf-fid="' + fu.id + '" data-nf-partsopen="1">' + STR(1430) + '</button></div><div class="chip-row">' + chips + '</div><div class="hint">' + STR(1431) + '</div></div>';
}

function nfPartUpgradesHTML(factory, player, nf) {
  var levels = (nf && nf.partLevels) || (factory && factory.partLevels) || {};
  var keys = Object.keys(PART_TYPES);
  var rows = keys.map(function (key) {
    var pt = PART_TYPES[key];
    var level = levels[key] || 1;
    var cost = level < PART_MAX_TIER ? partUpgradeCost(level + 1) : null;
    var can = cost !== null && (player.gold || 0) >= cost;
    var button = level >= PART_MAX_TIER
      ? '<span class="nf-part-upgrade-max">Max</span>'
      : '<button class="btn sm nf-part-upgrade-button' + (can ? '' : ' nf-part-poor') + '" data-nf-partupgrade="' + key + '"' + pendingUiButtonAttributes(nodePendingKey('newforge-part-upgrade-' + key)) + ' data-tip="' + STR(1432, (level + 1), fmtFull(cost)) + '"><img src="images/icon_gold.png" class="res-icon" alt="">' + fmt(cost) + '</button>';
    return '<div class="nf-pu-row" data-tip="' + esc(partDesc({ key: key, level: level })) + '">' +
      '<span class="nf-pu-ico">' + partIconHTML(key) + '</span>' +
      '<span class="nf-pu-name">' + esc(pt.name) + '</span>' +
      '<span class="nf-pu-tier">T' + level + '</span>' + button + '</div>';
  }).join('');
  return '<div class="nf-part-upgrades"><div class="nfx-card-title">' + STR(1434) + '<span data-tip="' + STR(1433, PART_MAX_TIER) + '">' + STR(1435, PART_MAX_TIER) + '</span></div><div class="nf-pu-list">' + rows + '</div></div>';
}

// 熔爐卡片：左側熔爐圖、右側拆解品質色塊／傳送帶（帶頭在左＝爐口）／零件格
function nfFurnaceHTML(fu, nf, factory, player) {
  var head = '<div class="nf-fhead">' +
    '<span class="nf-fname">' + esc(NEW_FORGE_NAME) + '</span><span class="nf-fid">#' + fu.id + '</span>' +
    '<label class="nf-switch"><input type="checkbox" data-nf-fid="' + fu.id + '" data-nf-on="1"' +
    pendingUiButtonAttributes(furnacePendingKey(fu.id)) + (fu.enabled ? ' checked' : '') + '>' +
    '<span class="nf-switch-track" aria-hidden="true"></span><span class="nf-switch-text">' + (fu.enabled ? STR(1437) : STR(1438)) + '</span></label>' +
    '<button class="btn sm warn nf-remove" data-nf-remove="' + fu.id + '"' +
    pendingUiButtonAttributes(furnacePendingKey(fu.id)) + '>' + STR(1436) + '</button></div>';
  var main = nfQualityChipsHTML(fu) +
    '<div class="nf-belt"><span class="nf-belt-mouth" data-tip="' + STR(1439) + '"><canvas class="nf-mouth-canvas" width="96" height="104" aria-hidden="true"></canvas></span>' +
    '<span class="nf-belt-items" data-nf-belt="' + fu.id + '"></span>' +
    '<span class="nf-belt-more" data-nf-more="' + fu.id + '"></span></div>' +
    nfPartSlotsHTML(fu, nf, factory, player) +
    (UI.nfPartsOpen && UI.nfPartsOpen[fu.id] ? nfPartsListHTML(fu, factory, nf) : '');
  return '<div class="nf-furnace' + (fu.enabled ? '' : ' nf-line-off') + '">' + head +
    '<div class="nf-fbody">' +
    '<div class="nf-fart" data-tip="' + esc(NEW_FORGE_DESC) + '"><img class="nf-furnace-img" src="' + NEW_FORGE_IMAGE + '" alt="' + esc(NEW_FORGE_NAME) + '"></div>' +
    '<div class="nf-fmain">' + main + '</div>' +
    '</div></div>';
}

function renderNewForge() {
  var newForgeSnapshot = uiNewForgePanelSnapshot();
  var factorySnapshot = uiFactoryPanelSnapshot();
  var headerSnapshot = uiHeaderPanelSnapshot();
  var nf = newForgeSnapshot && newForgeSnapshot.newForge;
  var factory = factorySnapshot && factorySnapshot.factory;
  var player = headerSnapshot && headerSnapshot.player;
  if (!nf || !factory || !player) return;
  var qc = $id('nf-queue-count');
  if (qc) qc.textContent = fmtFull(nf.queueCount !== undefined ? nf.queueCount : (nf.queue ? nf.queue.length : 0)); // 佇列顯示完整數字，不用簡寫
  renderForgeExtras(factorySnapshot, headerSnapshot); // 附魔書庫存＋強化節點（搬入本頁的面板）
  if (typeof renderNewForgeChests === 'function') renderNewForgeChests(newForgeSnapshot, headerSnapshot); // 置頂寶箱區（js/ui-chest.js）
  var upgradeBox = $id('nf-part-upgrades');
  if (upgradeBox) setHtmlIfChanged(upgradeBox, nfPartUpgradesHTML(factory, player, nf));
  var allowed = newForgeMaxFurnaces(Math.max(0, Math.floor(Number(player.reincarnations) || 0)));
  setTextIfChanged($id('nf-count'), STR(1440, nf.furnaces.length, allowed));
  setTextIfChanged($id('nf-salvaged'), fmt(nf.stats.salvaged));
  setTextIfChanged($id('nf-kept'), fmt(nf.stats.kept));
  var addBtn = $id('nf-add-btn');
  var full = nf.furnaces.length >= allowed;
  var addKey = nodePendingKey('newforge-add');
  var addBottom = $id('nf-add-bottom-btn');
  [addBtn, addBottom].forEach(function (button) {
    if (!button) return;
    // 上限鎖定不交給pending解鎖，以免ACK抵達後重新啟用已滿的入口。
    if (full) button.removeAttribute('data-ui-pending-key');
    else button.setAttribute('data-ui-pending-key', addKey);
    button.disabled = full || isUiCommandPending(addKey);
  });
  if (addBottom) addBottom.hidden = full;
  if (addBtn) {
    setTextIfChanged(addBtn, full ? STR(1441) : STR(1442));
    var addTip = full
      ? STR(1443, allowed, NEW_FORGE_MAX)
      : STR(1444, allowed, NEW_FORGE_MAX);
    if (addBtn.getAttribute('data-tip') !== addTip) addBtn.setAttribute('data-tip', addTip);
  }
  var list = $id('nf-furnaces');
  if (list) {
    var html = nf.furnaces.map(function (fu) {
      return nfFurnaceHTML(fu, nf, factory, player);
    }).join('') ||
      '<div class="nf-empty">' + STR(1445) + '</div>';
    if (UI._nfFurnacesHTML !== html) {
      // 焦點防衛：使用者正聚焦清單內的下拉/輸入框時延後整段重建（帶視覺另行定點更新）
      var ae = document.activeElement;
      var interacting = ae && list.contains(ae) && (ae.tagName === 'SELECT' || ae.tagName === 'INPUT');
      if (!interacting) {
        UI._nfFurnacesHTML = html;
        list.innerHTML = html;
      }
    }
    nfUpdateBelts(list, newForgeSnapshot);
  }
}

// 傳送帶保留裝備節點，由顯示模組依ID連續插補；快照只更新目的地。
function nfUpdateBelts(list, snapshot) {
  var nodes = list.querySelectorAll('[data-nf-belt]');
  if (!nodes.length) return;
  for (var i = 0; i < nodes.length; i++) {
    var node = nodes[i];
    var fu = newForgeViewFurnace(snapshot, parseInt(node.getAttribute('data-nf-belt'), 10));
    if (!fu) continue;
    NewForgeVisuals.update(node, fu);
    var belt = node.parentNode;
    var moving = !!(fu.enabled && fu.belt && fu.belt.length);
    if (belt && belt.classList && belt.classList.contains('is-moving') !== moving) belt.classList.toggle('is-moving', moving);
  }
  // 帶尾 +N 區只換文字；沒有等待佇列時由CSS收起，ResizeObserver同步可見容量。
  // +N＝該爐「專屬佇列」真實件數（各爐獨立，非共用計數；顯示封頂 +9999、tooltip 精確）。
  var mores = list.querySelectorAll('[data-nf-more]');
  for (var m = 0; m < mores.length; m++) {
    var moreNode = mores[m];
    var moreFu = newForgeViewFurnace(snapshot, parseInt(moreNode.getAttribute('data-nf-more'), 10));
    var queued = moreFu
      ? (moreFu.queueCount !== undefined ? moreFu.queueCount : (moreFu.queue ? moreFu.queue.length : 0))
      : 0;
    // 帶上放不下而收起的件數也算排隊：大量裝備湧入時，帶上只畫得下一屏，其餘等在帶尾。
    var overflow = moreFu ? NewForgeVisuals.hiddenCount(moreFu.id) : 0;
    var wait = queued + overflow;
    var text = wait > 0 ? '+' + (wait > 9999 ? '9999' : wait) : '';
    var tip = wait > 0
      ? STR(1446, fmtFull(wait), fmtFull(overflow), fmtFull(queued))
      : '';
    if (moreNode._nfMoreText !== text) {
      moreNode._nfMoreText = text;
      moreNode.textContent = text;
    }
    if (tip) moreNode.setAttribute('data-tip', tip);
    else moreNode.removeAttribute('data-tip');
  }
}

// 熔爐分頁事件委派（initUI 呼叫一次；清單 innerHTML 重建不影響委派）
function bindNewForgeEvents() {
  var tab = $id('tab-newforge');
  if (!tab) return;
  var addButton = tab.querySelector('[data-nf-add]');
  if (addButton) addButton.setAttribute('data-ui-pending-key', nodePendingKey('newforge-add'));
  tab.addEventListener('change', function (e) {
    var el = e.target;
    if (!el || !el.getAttribute) return;
    var furnaceId = parseInt(el.getAttribute('data-nf-fid'), 10);
    var fu = newForgeViewFurnace(uiNewForgePanelSnapshot(), furnaceId);
    if (!fu) return;
    if (el.hasAttribute('data-nf-qual')) {
      var r = parseInt(el.getAttribute('data-nf-qual'), 10);
      {
        if (isUiCommandPending(furnacePendingKey(furnaceId))) {
          el.checked = !!fu.qualities[r];
          return;
        }
        sendUiCommand('newforge.setQuality', {
          furnaceId: furnaceId,
          rarity: r,
          on: !!el.checked
        }, {
          keys: [furnacePendingKey(furnaceId)],
          panels: ['newforge']
        }).catch(function (error) {
          reportUiCommandFailure(STR(1447), error, ['newforge']);
        });

      }
    } else if (el.hasAttribute('data-nf-on')) {
      {
        if (isUiCommandPending(furnacePendingKey(furnaceId))) {
          el.checked = !!fu.enabled;
          return;
        }
        sendUiCommand('newforge.setEnabled', {
          furnaceId: furnaceId,
          on: !!el.checked
        }, {
          keys: [furnacePendingKey(furnaceId)],
          panels: ['newforge']
        }).catch(function (error) {
          reportUiCommandFailure(STR(1448), error, ['newforge']);
        });

      }
    }
  });
  tab.addEventListener('click', function (e) {
    var upgrade = e.target && e.target.closest ? e.target.closest('[data-nf-partupgrade]') : null;
    if (upgrade) {
      var upgradeKey = upgrade.getAttribute('data-nf-partupgrade');
      if (isUiCommandPending(nodePendingKey('newforge-part-upgrade-' + upgradeKey))) return;
      var partUpgradeFeedback = makeUpgradeSuccessFeedback(upgrade, 'newforge.upgradePart');
      sendUiCommand('newforge.upgradePart', { partKey: upgradeKey }, {
        keys: [nodePendingKey('newforge-part-upgrade-' + upgradeKey)],
        panels: ['newforge', 'factory', 'header']
      }).then(partUpgradeFeedback).catch(function (error) {
        reportUiCommandFailure(STR(1449), error, ['newforge', 'factory', 'header']);
      });
      return;
    }
    // 零件裝配晶片（span）：點擊依類型裝配目前全域等級，列表保持開啟可連續裝滿
    var chip = e.target && e.target.closest ? e.target.closest('[data-nf-partinstall-key]') : null;
    if (chip) {
      var chipFurnaceId = parseInt(chip.getAttribute('data-nf-fid'), 10);
      var cfu = newForgeViewFurnace(uiNewForgePanelSnapshot(), chipFurnaceId);
      if (cfu) {
        {
          if (isUiCommandPending(furnacePendingKey(chipFurnaceId))) return;
          sendUiCommand('newforge.installPart', {
            furnaceId: chipFurnaceId,
            partKey: chip.getAttribute('data-nf-partinstall-key')
          }, {
            keys: [furnacePendingKey(chipFurnaceId)],
            panels: ['newforge', 'factory']
          }).catch(function (error) {
            reportUiCommandFailure(STR(1450), error, ['newforge', 'factory']);
          });

        }
      }
      return;
    }
    var el = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!el) return;
    if (el.hasAttribute('data-nf-add')) {
      if (el.disabled || isUiCommandPending(nodePendingKey('newforge-add'))) return;
      {
        sendUiCommand('newforge.addFurnace', {}, {
          keys: [nodePendingKey('newforge-add')],
          panels: ['newforge']
        }).catch(function (error) {
          reportUiCommandFailure(STR(1451), error, ['newforge']);
        });

      }
      return;
    }
    if (el.hasAttribute('data-nf-remove')) {
      var rid = parseInt(el.getAttribute('data-nf-remove'), 10);
      {
        sendUiCommand('newforge.removeFurnace', { furnaceId: rid }, {
          keys: [furnacePendingKey(rid)],
          panels: ['newforge', 'inv']
        }).catch(function (error) {
          reportUiCommandFailure(STR(1452), error, ['newforge', 'inv']);
        });

      }
      return;
    }
    var clickedFurnaceId = parseInt(el.getAttribute('data-nf-fid'), 10);
    var fu = newForgeViewFurnace(uiNewForgePanelSnapshot(), clickedFurnaceId);
    if (!fu) return;
    if (el.hasAttribute('data-nf-unlockslot')) {
      {
        var slotUpgradeFeedback = makeUpgradeSuccessFeedback(el, 'newforge.unlockPartSlot');
        sendUiCommand('newforge.unlockPartSlot', { furnaceId: fu.id }, {
          silentResultError: true,
          keys: [furnacePendingKey(fu.id)],
          panels: ['newforge', 'header']
        }).then(function (result) {
          var resultError = typeof uiCommandResultError === 'function'
            ? uiCommandResultError(result, 'newforge.unlockPartSlot') : null;
          if (!resultError) { slotUpgradeFeedback(result); return; }
          if (String(resultError).indexOf('金幣不足') >= 0) {
            showFloatingText(el, STR(91), '#fca5a5');
          } else {
            reportUiCommandFailure(STR(1453), resultError, ['newforge', 'header']);
          }
        }).catch(function (error) {
          if (String(error).indexOf('金幣不足') >= 0) {
            showFloatingText(el, STR(91), '#fca5a5');
          } else {
            reportUiCommandFailure(STR(1453), error, ['newforge', 'header']);
          }
        });

      }
      return;
    }
    if (el.hasAttribute('data-nf-partsopen')) {
      if (!UI.nfPartsOpen) UI.nfPartsOpen = {};
      UI.nfPartsOpen[fu.id] = !UI.nfPartsOpen[fu.id];
      UI.dirty.newforge = true;
      return;
    }
    if (el.hasAttribute('data-nf-partun')) {
      var slotIndex = parseInt(el.getAttribute('data-nf-partun'), 10);
      {
        sendUiCommand('newforge.uninstallPart', {
          furnaceId: fu.id,
          slotIndex: slotIndex
        }, {
          keys: [furnacePendingKey(fu.id)],
          panels: ['newforge', 'factory']
        }).catch(function (error) {
          reportUiCommandFailure(STR(1454), error, ['newforge', 'factory']);
        });

      }
      return;
    }
  });
  // 點擊零件界面外任意處收起零件列表：零件列表本體與零件格列（開啟/卸下/解鎖）內的
  // 點擊不收起（保留連續安裝操作），其餘一律關閉所有已開啟的列表。
  document.addEventListener('click', function (e) {
    if (!UI.nfPartsOpen) return;
    var anyOpen = false;
    for (var k in UI.nfPartsOpen) if (UI.nfPartsOpen[k]) { anyOpen = true; break; }
    if (!anyOpen) return;
    var t = e.target;
    if (t && t.closest && (t.closest('.nf-parts-list') || t.closest('.nf-parts-row'))) return;
    UI.nfPartsOpen = {};
    UI.dirty.newforge = true;
  });
}

/* ---- 四功能神鑄：六個外圈素材格與中央成功率材料 ---- */
var FORGE_SLOT_POS = [
  { x: 50, y: 24 }, { x: 72.5, y: 37 }, { x: 72.5, y: 63 },
  { x: 50, y: 76 }, { x: 27.5, y: 63 }, { x: 27.5, y: 37 }
];
function forgeViewRate(f, owned) {
  return divineForgeRateInfo(f.operation === 'equip' && !forgeViewItemCount(f)
    ? Object.assign({}, f, { slots: [{ rarity:f.quality || 6 }] }) : f, owned);
}
function forgeEnchantTargetHTML(f, index, pos, pending) {
  var it = f.slots[0], passives = divineForgeEnchantPassives(it), p = passives[index];
  var target = (f.enchantTargets || [])[index], d = PASSIVE_POOL[target];
  var matched = divineForgeEnchantInfo(f).matched[index];
  var current = PASSIVE_POOL[p.key];
  var title = STR(2655, index + 1, d ? d.name : STR(2649), current ? current.name : p.key, STR(matched ? 2656 : 2657));
  var content = d ? '<span class="forge-enchant-glyph" aria-hidden="true">✦</span><span class="forge-enchant-target-name">' + esc(d.name) + '</span>' : '<span class="forge-enchant-placeholder">' + esc(STR(1156)) + '</span>';
  return '<button type="button" class="forge-slot forge-enchant-target' + (d ? ' is-targeted' : '') + (matched ? ' is-matched' : '') + '" style="left:' + pos.x + '%;top:' + pos.y + '%;" data-enchant-target="' + index + '" data-tip="' + esc(title) + '" aria-label="' + esc(title.replace(/<br>/g, ' ')) + '"' + (pending ? ' disabled' : '') + '>' + content + '</button>';
}
function forgeEnchantGroups(it) {
  var groups = {}, common = ['attack', 'defense', 'other'];
  passiveKeysForItem(it).forEach(function (key) {
    var category = PASSIVE_POOL[key].relatedSkill;
    // 關聯技能統一承載技能id與attack／defense／other分類；效果類型不參與選單分組。
    var id = common.indexOf(category) >= 0 || SKILLS2[category] ? category : 'other';
    (groups[id] || (groups[id] = [])).push(key);
  });
  return common.concat(Object.keys(SKILLS2)).filter(function (id) { return !!groups[id]; }).map(function (id) {
    return {id:id, keys:groups[id]};
  });
}
function forgeEnchantMenuHTML(f, index) {
  var it = f.slots[0], targets = Array.isArray(f.enchantTargets) ? f.enchantTargets : [];
  return forgeEnchantGroups(it).map(function (group) {
    var labelId = {attack:71, defense:72, other:104}[group.id];
    var name = labelId ? STR(labelId) : SKILLS2[group.id].name;
    var icon = labelId ? '<img class="skill-icon-img" src="images/skills/' + group.id + '.png?v=20261212-enchant-categories-v1" alt="" draggable="false">' : skillIconHTML(group.id);
    var selected = group.keys.indexOf(targets[index]) >= 0;
    var options = group.keys.map(function (key) {
      var taken = targets.some(function (target, i) { return i !== index && target === key; });
      return '<button type="button" class="forge-enchant-option' + (targets[index] === key ? ' active' : '') + '" data-enchant-choice="' + esc(key) + '"' + (taken ? ' disabled' : '') + '><span class="forge-enchant-node" aria-hidden="true"></span><span>' + esc(passiveLine(it, {key:key})) + '</span></button>';
    }).join('');
    return '<details class="forge-enchant-category" name="forge-enchant-categories" data-enchant-category="' + group.id + '"' + (selected ? ' open' : '') + '><summary><span class="forge-enchant-category-icon">' + icon + '</span><span>' + esc(name) + '</span><span class="forge-enchant-category-count">' + group.keys.length + '</span></summary><div class="forge-enchant-tree">' + options + '</div></details>';
  }).join('');
}
function closeForgeEnchantMenu() {
  var dialog = $id('forge-enchant-menu');
  if (dialog && dialog.open) dialog.close();
  UI.forgeEnchantMenu = null;
}
function openForgeEnchantMenu(index) {
  var f = forgeViewState(uiForgePanelSnapshot()), it = f && f.slots[0];
  if (!f || f.operation !== 'enchant' || f.crafting || isUiCommandPending(nodePendingKey('forge')) || !divineForgeEnchantPassives(it)[index]) return;
  UI.forgeEnchantMenu = { itemId:it.id, index:index };
  setTextIfChanged($id('forge-enchant-title'), STR(2661, index + 1));
  setTextIfChanged($id('forge-enchant-current'), STR(2660, passiveLine(it, divineForgeEnchantPassives(it)[index])));
  setHtmlIfChanged($id('forge-enchant-options'), forgeEnchantMenuHTML(f, index));
  var dialog = $id('forge-enchant-menu');
  if (!dialog.open) dialog.showModal();
}
function closeForgeStonePicker() {
  finishForgeStoneHold();
  UI.forgeStoneOpen = false;
  var popover = $id('forge-stone-popover'), center = $id('forge-stone-center');
  if (popover) popover.hidden = true;
  if (center) center.setAttribute('aria-expanded', 'false');
}
function forgeStonePickerRate(f, owned) {
  var hold = UI.forgeStoneHold;
  if (hold && !isUiCommandPending(nodePendingKey('forge'))) hold.submittedCount = null;
  var count = hold && (hold.count !== null ? hold.count : hold.submittedCount);
  return forgeViewRate(count != null && !f.crafting
    ? Object.assign({}, f, { stones:count }) : f, owned);
}
function updateForgeStonePicker(f, player, pending) {
  var owned = divineForgeMaterialOwned(f.operation, player);
  var rate = forgeStonePickerRate(f, owned);
  setTextIfChanged($id('forge-rate'), rate ? STR(2173, fmt1(rate.total)) : STR(2176));
  setTextIfChanged($id('forge-dust-own'), STR(2310, divineForgeMaterialName(f.operation), fmt(owned)));
  setTextIfChanged($id('forge-stone-value'), rate ? rate.materialCost : 0);
  var center = $id('forge-stone-center');
  if (center) setTextIfChanged(center.lastElementChild, rate ? rate.materialCost : 0);
  $id('forge-stone-minus').disabled = pending || !rate || rate.stones <= 0;
  $id('forge-stone-plus').disabled = pending || !rate || rate.stones >= rate.affordableStones;
  $id('forge-stone-minus').setAttribute('aria-label', STR(2312, divineForgeMaterialName(f.operation)));
  $id('forge-stone-plus').setAttribute('aria-label', STR(2313, divineForgeMaterialName(f.operation)));
}
function finishForgeStoneHold(cancel) {
  var hold = UI.forgeStoneHold;
  if (!hold || hold.pointerId === null) return;
  clearTimeout(hold.timer);
  var count = hold.count, btn = hold.button, pointerId = hold.pointerId;
  hold.timer = null;
  hold.pointerId = null;
  hold.count = null;
  if (btn.hasPointerCapture && btn.hasPointerCapture(pointerId)) btn.releasePointerCapture(pointerId);
  var f = forgeViewState(uiForgePanelSnapshot()), player = (uiHeaderPanelSnapshot() || {}).player;
  var rate = f && player && forgeViewRate(f, divineForgeMaterialOwned(f.operation, player));
  if (!cancel && count !== null && rate && !f.crafting && !isUiCommandPending(nodePendingKey('forge')) && count !== rate.stones) {
    hold.submittedCount = count;
    hold.send(count);
  }
  UI.dirty.forge = true;
}
function bindForgeStoneControls(send) {
  var hold = UI.forgeStoneHold = { timer:null, pointerId:null, button:null, count:null, submittedCount:null, send:send };
  ['minus','plus'].forEach(function (key) {
    var btn = $id('forge-stone-' + key), delta = key === 'plus' ? 1 : -1, suppressClick = false;
    btn.addEventListener('click', function (event) {
      if (event.detail && suppressClick) { event.preventDefault(); return; }
      if (btn.disabled || isUiCommandPending(nodePendingKey('forge'))) return;
      var f = forgeViewState(uiForgePanelSnapshot()), player = (uiHeaderPanelSnapshot() || {}).player;
      var rate = f && player && forgeViewRate(f, divineForgeMaterialOwned(f.operation, player));
      if (rate && !f.crafting) send(Math.max(0, Math.min(rate.stones + delta, rate.affordableStones)));
    });
    btn.addEventListener('pointerdown', function (event) {
      if (event.button !== 0 || btn.disabled || hold.pointerId !== null || isUiCommandPending(nodePendingKey('forge'))) return;
      var f = forgeViewState(uiForgePanelSnapshot()), player = (uiHeaderPanelSnapshot() || {}).player;
      var rate = f && player && forgeViewRate(f, divineForgeMaterialOwned(f.operation, player));
      if (!rate || f.crafting) return;
      suppressClick = false;
      hold.pointerId = event.pointerId;
      hold.button = btn;
      var startedAt = stageHoldNow(), startCount = rate.stones;
      if (btn.setPointerCapture) btn.setPointerCapture(event.pointerId);
      function repeat() {
        if (hold.pointerId === null) return;
        var current = forgeViewState(uiForgePanelSnapshot()), p = (uiHeaderPanelSnapshot() || {}).player;
        if (!current || !p || current.crafting || !UI.forgeStoneOpen || UI.tab !== 'forge' || uiRenderingSuspended() || isUiCommandPending(nodePendingKey('forge'))) {
          finishForgeStoneHold(true);
          return;
        }
        var owned = divineForgeMaterialOwned(current.operation, p);
        var info = forgeViewRate(current, owned);
        if (!info) { finishForgeStoneHold(true); return; }
        suppressClick = true;
        var steps = 1 + Math.floor(Math.max(0, stageHoldNow() - startedAt - 500) / 50);
        hold.count = Math.max(0, Math.min(startCount + delta * steps, info.affordableStones));
        // 長按先顯示選定數量，放開才送最終值，避免每秒二十次 Worker 往返互相鎖住。
        updateForgeStonePicker(current, p, false);
        if (hold.count === 0 || hold.count === info.affordableStones) return;
        hold.timer = setTimeout(repeat, Math.max(0, startedAt + 500 + steps * 50 - stageHoldNow()));
      }
      hold.timer = setTimeout(repeat, 500);
    });
    btn.addEventListener('lostpointercapture', function () { if (hold.button === btn) finishForgeStoneHold(); });
    btn.addEventListener('contextmenu', function (event) { event.preventDefault(); });
  });
  document.addEventListener('pointerup', function (event) { if (event.pointerId === hold.pointerId) finishForgeStoneHold(); }, true);
  document.addEventListener('pointercancel', function (event) { if (event.pointerId === hold.pointerId) finishForgeStoneHold(); }, true);
  document.addEventListener('visibilitychange', function () { if (uiRenderingSuspended()) finishForgeStoneHold(); });
  window.addEventListener('blur', function () { finishForgeStoneHold(); });
}
function forgeInventoryTab(forge) { return forge && forge.operation === 'gem' ? 'gems' : 'items'; }
function forgeShowsEquipped(forge) {
  return !!UI.forgeEquipment && !!forge && (forge.operation === 'ancient' || forge.operation === 'imprint');
}
function forgeInventoryItems(snapshot, forge) {
  if (!forgeShowsEquipped(forge)) return inventoryViewItems(snapshot);
  var eq = snapshot && snapshot.equipment || {};
  return Object.keys(eq).map(function (slot) { return eq[slot]; }).filter(Boolean);
}
function renderForge() {
  var hex = $id('forge-hex'), snap = uiForgePanelSnapshot();
  var gems = uiGemsPanelSnapshot(), header = uiHeaderPanelSnapshot();
  var f = forgeViewState(snap), player = header && header.player;
  if (!hex || !f || !gems || !player) return;
  var mode = f.operation, rc = Number(player.reincarnations) || 0;
  if (!DIVINE_FORGE_MODES[mode]) mode = 'ancient';
  var pending = isUiCommandPending(nodePendingKey('forge')) || !!f.crafting;
  var enchant = mode === 'enchant', enchantInfo = divineForgeEnchantInfo(f);
  if (UI.forgeEnchantMenu && (!enchant || pending || !f.slots[0] || f.slots[0].id !== UI.forgeEnchantMenu.itemId)) closeForgeEnchantMenu();
  $id('forge-enchant-summary').hidden = !enchant;
  if (enchant) setTextIfChanged($id('forge-enchant-summary'), STR(2659) + '\n' + STR(2310, divineForgeMaterialName(mode), fmt(divineForgeMaterialOwned(mode, player))) + ' / ' + STR(2658, enchantInfo.materialCost));
  Object.keys(DIVINE_FORGE_MODES).forEach(function (key) {
    var btn = $id('forge-mode-' + key), unlocked = rc >= divineForgeUnlock(key);
    btn.disabled = pending || !unlocked;
    btn.classList.toggle('active', key === mode);
    btn.setAttribute('aria-pressed', String(key === mode));
    // 只有尚未開放的頁籤才說明開放條件；已開放的不顯示提示
    if (unlocked) btn.removeAttribute('data-tip');
    else btn.setAttribute('data-tip', STR(2191, STR(DIVINE_FORGE_MODES[key]), divineForgeUnlock(key)));
  });
  var keys = [], htmls = [], needed = divineForgeSlotCount(mode);
  for (var i = 0; i < FORGE_SLOTS; i++) {
    var it = f.slots[i], pos = FORGE_SLOT_POS[i], active = i < needed;
    if (enchant && i > 0 && i <= divineForgeEnchantPassives(f.slots[0]).length) {
      keys.push('target:' + i);
      htmls.push(forgeEnchantTargetHTML(f, i - 1, pos, pending));
      continue;
    }
    var content = '', cls = 'forge-slot ' + (it ? 'filled' : 'empty') + (active ? '' : ' forge-inactive');
    if (it && it.kind !== 'gem') cls += itemRarityEffectClass(it.rarity); // 與背包格同一套品質底框
    var attrs = ' style="left:' + pos.x + '%;top:' + pos.y + '%;" data-forge-slot="' + i + '"';
    if (it && it.kind === 'gem') content = gemIconHTML(it.type, it.level, 'gi-cell');
    else if (it) {
      var info = SLOT_INFO[it.slot], icon = itemIconFile(it, info);
      content = icon ? '<img class="item-icon" src="images/' + icon + '" alt="">' : info.emoji;
      content += itemForgedFrameHTML(it.rarity) + ancientStarBadgeHTML(it) + '<span class="ic-lv">' + it.level + '</span>';
      attrs += ' data-id="' + esc(it.id) + '"';
      var rarityColor = itemFrameColor(it.rarity);
      attrs = attrs.replace('style="', 'style="--item-frame-color:' + rarityColor + ';border-color:' + rarityColor + ';box-shadow:inset 0 0 10px ' + rarityColor + '33;');
    }
    if (!it) attrs += ' data-tip="' + esc(active ? STR(2198, i + 1) : STR(2199)) + '"';
    keys.push('slot:' + i);
    htmls.push('<button type="button" class="' + cls + '"' + attrs + (pending || !active ? ' disabled' : '') + '>' + content + '</button>');
  }
  var rate = forgeStonePickerRate(f, divineForgeMaterialOwned(mode, player));
  keys.push('stones');
  var materialName = divineForgeMaterialName(mode);
  var materialIcon = mode === 'ancient' || enchant ? '<img class="res-icon" src="images/icon_ancient_essence.png" alt="">' : divineStoneIconHTML();
  var materialTip = STR(2311, materialName);
  if (enchant) materialTip = STR(2654, DIVINE_FORGE.enchantDurationMs / 1000, enchantInfo.unitCost, enchantInfo.materialCost);
  if (mode === 'ancient') materialTip += '<br>' + STR(2194, DIVINE_FORGE.ancientSecondEssenceMult,
    DIVINE_FORGE.ancientEssenceThreshold1, DIVINE_FORGE.ancientEssenceMult1, DIVINE_FORGE.ancientEssenceThreshold2, DIVINE_FORGE.ancientEssenceMult2);
  htmls.push('<button type="button" class="forge-stone' + (rate && rate.stones ? ' lit' : '') + '" id="forge-stone-center" data-tip="' + esc(materialTip) + '" aria-label="' + esc(materialName) + '" aria-expanded="' + !!UI.forgeStoneOpen + '" aria-controls="forge-stone-popover"' + (pending || !rate || enchant ? ' disabled' : '') + '><span class="forge-material-icon" aria-hidden="true">' + materialIcon + '</span><span>' + (rate ? rate.materialCost : 0) + '</span></button>');
  syncItemGridCells(hex, keys, htmls);
  var progress = snap.craftProgress, stage = $id('forge-stage');
  var animationKey = f.crafting ? String(f.crafting.startedAt) : '';
  if (stage.getAttribute('data-craft-key') !== animationKey) {
    // 自動下一輪仍有is-crafting，須在作業交替時重啟同一條三秒動畫。
    stage.classList.remove('is-crafting');
    if (animationKey) void hex.offsetWidth;
    stage.setAttribute('data-craft-key', animationKey);
    stage.style.setProperty('--forge-duration', (progress ? progress.durationMs : (f.crafting ? f.crafting.durationMs : 0)) + 'ms');
    stage.style.setProperty('--forge-delay', -(progress ? progress.elapsedMs : 0) + 'ms');
  }
  stage.classList.toggle('is-crafting', !!f.crafting);
  stage.classList.toggle('is-paused', !!(progress && progress.paused));
  if (f.crafting || enchant) closeForgeStonePicker();
  $id('forge-stone-popover').hidden = !UI.forgeStoneOpen;
  updateForgeStonePicker(f, player, pending);
  var occupied = forgeViewItemCount(f);
  setTextIfChanged($id('forge-unload'), occupied ? STR(1296) : STR(2207));
  $id('forge-unload').disabled = pending || (!occupied && mode !== 'equip');
  $id('forge-go').disabled = (enchant ? isUiCommandPending(nodePendingKey('forge')) : pending) || !rate || forgeViewItemCount(f) !== needed || rc < divineForgeUnlock(mode) || (enchant && !f.crafting && !enchantInfo.remaining); // 金幣不夠不鎖按鈕：按下後才檢查並提示
  // 開始按鈕的名稱與提示依功能而異；提示第二行的金幣消耗，空法陣時以所選品質預設值估算
  var goLabelIds = { equip:2208, ancient:2215, gem:2216, imprint:2217 }, goTipIds = { equip:2218, ancient:2219, gem:2220, imprint:2221 };
  var goRate = rate || divineForgeRateInfo({ operation:mode, slots:[{ rarity:f.quality || 6 }], stones:0 }, 0);
  var goBtn = $id('forge-go');
  setTextIfChanged(goBtn, enchant ? STR(f.crafting ? 2648 : 2647) : f.crafting ? STR(2209) : STR(goLabelIds[mode]));
  setAttrIfChanged(goBtn, 'data-tip', enchant ? materialTip : STR(goTipIds[mode]) + (goRate ? '<br>' + STR(2222, fmt(goRate.cost)) : ''));
  $id('forge-auto').closest('label').hidden = enchant;
  $id('forge-auto').checked = !!f.auto;
  $id('forge-auto').disabled = mode !== 'equip' || rc < divineForgeUnlock(mode) || isUiCommandPending(nodePendingKey('forge'));
  setHtmlIfChanged($id('forge-log'), (f.log || []).slice(0,10).map(function (entry) { return '<div class="forge-log-line ' + entry.cls + '">' + esc(entry.msg) + '</div>'; }).join(''));
  if (mode !== 'ancient' && mode !== 'imprint') UI.forgeEquipment = false;
  var equippedForge = forgeShowsEquipped(f);
  var equippedTab = $id('forge-equipped-tab');
  equippedTab.hidden = mode !== 'ancient' && mode !== 'imprint';
  equippedTab.disabled = pending;
  equippedTab.classList.toggle('active', equippedForge);
  equippedTab.setAttribute('aria-pressed', String(equippedForge));
  document.querySelectorAll('[data-forge-quality]').forEach(function (btn) {
    var rarity = Number(btn.getAttribute('data-forge-quality'));
    setTextIfChanged(btn, RARITIES[rarity].name);
    btn.classList.toggle('active', !equippedForge && rarity === (f.quality || 6));
    btn.setAttribute('aria-pressed', String(!equippedForge && rarity === (f.quality || 6)));
    btn.disabled = pending;
    btn.hidden = rarity > 6 && (Number(f.seenRarity) || 6) < rarity; // 創世／混沌第一次入手才開放（seenRarity 由 Worker 記錄）
  });
  var gemMode = mode === 'gem';
  var returningToItems = !gemMode && UI.forgeInvTab === 'gems';
  UI.forgeInvTab = gemMode ? 'gems' : 'items';
  $id('forge-inv-slot').style.display = gemMode ? 'none' : '';
  $id('forge-quality-tabs').hidden = gemMode;
  $id('forge-gem-box').style.display = gemMode ? '' : 'none';
  if (returningToItems) requestPanelData('inv', true);
  if (!gemMode) renderInventory();
  else {
    var gemKeys = [], gemHtml = [], counts = {};
    f.slots.filter(Boolean).forEach(function (g) { counts[g.type] = (counts[g.type] || 0) + 1; });
    for (var type in GEM_TYPES) {
      var count = forgeViewGemCount(gems, type, GEM_FORGE_MAX_LEVEL);
      if (!count || !isGemEnabled(type)) continue;
      var enabled = !pending && (counts[type] || 0) < DIVINE_FORGE.gemPerType && (!!counts[type] || Object.keys(counts).length < 2);
      gemKeys.push(type);
      gemHtml.push('<button type="button" class="item-cell forge-gem-cell" data-forge-gem="' + type + ':' + GEM_FORGE_MAX_LEVEL + '" data-tip="' + esc(gemLabel(type, GEM_FORGE_MAX_LEVEL)) + '<br>' + esc(GEM_TYPES[type].statName.replace('%', '') + ' ' + gemValueText(type, GEM_FORGE_MAX_LEVEL)) + '"' + (enabled ? '' : ' disabled') + '>' + gemIconHTML(type, GEM_FORGE_MAX_LEVEL, 'gi-cell') + '<span class="gem-cnt">×' + fmt(count) + '</span></button>');
    }
    syncItemGridCells($id('forge-gem-grid'), gemKeys, gemHtml);
  }
}

/* ---- 高塔分頁 ---- */
/* ---- 高塔頁：塔別分頁＋樓層階梯（左）＋選中樓層的 BOSS、獎勵與解鎖資訊（右） ---- */
UI.towerBrowse = { tier: null, sel: null, lastHighest: null };

function towerTiers() {
  return [
    { id: 'trial', name: STR(1830), start: 1, end: TOWER_TRIAL_MAX_FLOOR },
    { id: 'hell', name: STR(1829), start: TOWER_TRIAL_MAX_FLOOR + 1, end: TOWER_HELL_MAX_FLOOR },
    { id: 'purgatory', name: STR(1828), start: TOWER_HELL_MAX_FLOOR + 1, end: TOWER_PURGATORY_MAX_FLOOR }
  ];
}

function towerTierOf(fl) {
  var tiers = towerTiers();
  if (isPurgatoryTowerFloor(fl)) return tiers[2];
  if (isHellTowerFloor(fl)) return tiers[1];
  return tiers[0];
}

function towerBossOf(fl) {
  return towerBossDefFor(fl);   // 第 fl 層的 BOSS 列（NPC 表 tower_boss，超過列數從頭輪）→ formula.js
}

function towerBossIconHTML(bd, cls) {
  var src = (bd.img && !towerBossImageFailed(bd.img)) ? 'images/' + bd.img : null;
  return src
    ? '<img class="' + cls + '" src="' + src + '" alt="" data-tower-boss-image="' + esc(bd.img) + '" data-tower-boss-fallback="' + esc(bd.emoji || '👾') + '">'
    : '<span class="' + cls + ' is-emoji">' + (bd.emoji || '👾') + '</span>';
}

// 圖片載入失敗時換成 emoji（記住失敗的檔名，之後直接用 emoji）
function bindTowerBossImageFallback(root) {
  if (!root || !root.querySelectorAll) return;
  var imgs = root.querySelectorAll('[data-tower-boss-image]');
  for (var i = 0; i < imgs.length; i++) {
    if (imgs[i]._towerFallbackBound) continue;
    imgs[i]._towerFallbackBound = true;
    imgs[i].onerror = function () {
      var imageName = this.getAttribute('data-tower-boss-image');
      markTowerBossImageFailed(imageName);
      var fallback = document.createElement('span');
      fallback.className = this.className + ' is-emoji';
      fallback.textContent = this.getAttribute('data-tower-boss-fallback') || '👾';
      if (this.parentNode) this.parentNode.replaceChild(fallback, this);
    };
  }
}

/* 封魔塔該層的寶石掉落文字：表內每個有機率的等級一段，例如「Lv3 ×2」「Lv4 50%」（≥100% 顯示必掉件數＋餘數機率）。 */
function towerGemDropTexts(fl) {
  var rates = towerBossDropFor(fl).gemRates, out = [];
  for (var i = 0; i < rates.length; i++) {
    if (!rates[i]) continue;
    var rate = rates[i], txt = GEM_NAMES[i + 1] || ('Lv' + (i + 1));
    if (rate >= 100) {
      txt += ' ×' + Math.floor(rate / 100);
      if (rate % 100 > 0) txt += ' +' + Number((rate % 100).toPrecision(6)) + '%';
    } else {
      txt += ' ' + Number(rate.toPrecision(6)) + '%';
    }
    out.push(txt);
  }
  return out;
}

// 通關獎勵與掉落（數值一律讀 Zone_Stage_Drops 封魔塔逐層表，不在這裡寫死）
function towerRewardRows(fl, highest) {
  var rw = towerRewardFor(fl, false);
  var rows = [
    { icon: '✨', label: STR(1864), value: fmt(Math.round(bossStatsFor(fl).xp * demoMult(DEMO_ENEMY_XP_MULT))), note: STR(1865) },   // demo 版顯示乘上經驗倍率後的值
    { icon: '🔮', label: STR(99), value: '×' + fmt(rw.essence) },
    towerGemDropTexts(fl).length ? { icon: '💎', label: STR(1866), value: towerGemDropTexts(fl).join('、') } : null,
    { icon: divineStoneIconHTML(), label: STR(100), value: fmt1(bossDustRate(fl)) + '%', note: STR(1868) }
  ].filter(Boolean);
  var ticketRate = towerInvitationDropChance(fl, highest, typeof relicPct === 'function' ? relicPct('merchantTicketDrop') : 0);
  if (ticketRate > 0) rows.push({ icon: '🎟', label: STR(2447), value: STR(2448, Number(ticketRate.toPrecision(12))) });
  var ancientRate = ancientEssenceDropChanceForBoss(fl);
  if (ancientRate > 0) rows.push({ icon: '<img src="images/icon_ancient_essence.png" class="res-icon" alt="">', label: STR(13), value: fmt1(ancientRate) + '%' });
  var soulRate = hellSoulOriginDropChance(fl);
  if (soulRate > 0) rows.push({ icon: soulOriginIconHTML(), label: STR(101), value: fmt1(soulRate) + '%', note: '×1' });
  if (isPurgatoryTowerFloor(fl)) rows.push({ icon: '🌱', label: STR(120), value: fmt1(demonSeedDropChanceForBoss(fl)) + '%', note: STR(1828) });
  var runeRates = towerBossDropFor(fl).runeRates;
  for (var i = Math.min(runeRates.length, RUNES.length) - 1; i >= 0; i--) {
    var rate = runeRates[i];
    if (!(rate > 0)) continue;
    var rune = RUNES[i];
    var value = rate + '%';
    if (rate > 100) {
      var extra = Number((rate % 100).toPrecision(12));
      value = '×' + Math.floor(rate / 100) + (extra > 0 ? ' +' + extra + '%' : '');
    }
    rows.push({ icon: '🔷', label: STR(2671, rune.tier, esc(rune.name)), value: value });
    break;
  }
  return rows;
}

function towerEquipDropRows(fl) {
  var bossRates = towerBossDropFor(fl).equipmentRates;
  var rows = [];
  for (var br = bossRates.length - 1; br >= 0; br--) {
    if (!bossRates[br]) continue;
    var rate = bossRates[br];
    var rateStr;
    if (rate >= 100) {
      rateStr = STR(1870, Math.floor(rate / 100));
      var rem = rate % 100;
      if (rem > 0) rateStr += ' ' + STR(1871, rem);
    } else {
      rateStr = rate + '%';
    }
    rows.push({ name: STR(45, RARITIES[br].name), color: RARITIES[br].color, rate: rateStr });
  }
  return rows;
}

function towerTierTabsHTML(highest) {
  var h = '';
  towerTiers().forEach(function (t) {
    var demoClosed = t.start > towerOpenMaxFloor();   // demo 版：超過開放樓層的塔置灰並提示未開放
    var open = highest + 1 >= t.start && !demoClosed;
    var on = UI.towerBrowse.tier === t.id;
    h += '<button type="button" role="tab" class="twx-tier' + (on ? ' is-on' : '') + (open ? '' : ' is-locked') + '" data-tower-tier="' + t.id + '"' +
      (open ? '' : ' disabled') + (demoClosed ? ' data-tip="' + esc(STR(DEMO_NOT_OPEN_STR)) + '"' : '') + ' aria-selected="' + on + '">' + t.name + '<span>' + t.start + '–' + t.end + '</span></button>';
  });
  return h;
}

function towerFloorRowHTML(fl, highest) {
  var bd = towerBossOf(fl);
  var cleared = fl <= highest, next = fl === highest + 1, unlocked = fl <= highest + 1;
  var cls = 'tower-floor ' + towerTierOf(fl).id + (cleared ? ' cleared' : '') + (unlocked ? '' : ' locked') +
    (next ? ' is-next' : '') + (UI.towerBrowse.sel === fl ? ' is-sel' : '');
  var state = cleared ? STR(1872) : (next ? STR(1873) : STR(156));
  return '<div class="' + cls + '" role="button" tabindex="0" data-tower-pick="' + fl + '" aria-pressed="' + (UI.towerBrowse.sel === fl) + '">' +
    '<span class="twx-fl-no">' + fl + '</span>' +
    '<span class="tf-emoji">' + towerBossIconHTML(bd, 'twx-fl-ico') + '</span>' +
    '<span class="tf-name' + (isPurgatoryTowerFloor(fl) ? ' purgatory-boss' : '') + '">' + esc(bd.name) + '</span>' +
    '<span class="twx-fl-state">' + state + '</span></div>';
}

function towerDetailHTML(fl, highest) {
  var bd = towerBossOf(fl);
  var tier = towerTierOf(fl);
  var stats = bossStatsFor(fl, Math.floor(talentThreatTotal(talentViewLevels(uiTalentPanelSnapshot())) / 10));
  var ei = ELEM_INFO[bd.attr] || null;
  var color = ei ? ei.color : '#c9c3b5';
  var cleared = fl <= highest, next = fl === highest + 1;
  var status = cleared ? STR(1872) : (next ? STR(1874) : STR(1875, (highest + 1)));
  var tags = STR(1876, (ei ? '<span class="twx-tag" style="--c:' + ei.color + '">' + STR(157, ei.emoji, ei.short) + '</span>' : ''), towerTimeLimitWithTalents(fl), TOWER_ENRAGE_HP);
  var stat = function (k, v, c) {
    return '<span class="twx-stat"><span>' + k + '</span><b' + (c ? ' style="color:' + c + '"' : '') + '>' + v + '</b></span>';
  };
  var rewards = towerRewardRows(fl, highest).map(function (r) {
    return '<span class="twx-rw"><span class="twx-rw-ico">' + r.icon + '</span><span class="twx-rw-label">' + r.label +
      (r.note ? '<i>' + r.note + '</i>' : '') + '</span><b>' + r.value + '</b></span>';
  }).join('');
  var equips = towerEquipDropRows(fl).map(function (r) {
    return '<span class="twx-eq" style="--c:' + r.color + '"><b>' + r.name + '</b><span>' + r.rate + '</span></span>';
  }).join('');
  var unlocks = (typeof skills2TowerUnlocks === 'function' ? skills2TowerUnlocks(fl) : []).map(function (name) {
    return '<div>' + STR(744, esc(name)) + '</div>';
  }).join('');
  var wordUnlocks = (typeof RUNEWORDS !== 'undefined' ? RUNEWORDS : []).filter(function (word) {
    return Number.isInteger(word.towerUnlockFloor) && word.towerUnlockFloor > 0 && word.towerUnlockFloor === fl;
  }).map(function (word) {
    return '<div>' + STR(1801, word.tier, esc(RUNEWORD_TIER_NAMES[word.tier]), esc(word.name)) + '</div>';
  }).join('');
  return '<div class="twx-boss" style="--c:' + color + '">' +
    '<button id="btn-tower-floor-boss-tip" class="btn sm info-btn" type="button" data-boss-floor="' + fl + '" aria-label="' + esc(STR(645)) + '">!</button>' +
    '<div class="twx-boss-art">' + towerBossIconHTML(bd, 'twx-boss-img') + '</div><div class="twx-boss-main"><span class="twx-boss-tier ' + tier.id + '">' + STR(158, tier.name, fl) + '</span><span class="twx-boss-name' + (isPurgatoryTowerFloor(fl) ? ' purgatory-boss' : '') + '">' + esc(bd.name) + '</span><span class="twx-tags">' + tags + '</span><span class="twx-stats">' + stat(STR(638), 'Lv.' + fmtFull(Math.round(stats.level))) + stat(STR(427), fmt(stats.hp), '#ff8a80') + stat(STR(160), (4 + fl * 5) + '+', '#f0cf86') + '</span><span class="twx-status' + (cleared ? ' is-cleared' : (next ? ' is-next' : ' is-locked')) + '">' + status + '</span></div></div><div class="twx-loot"><div class="twx-loot-title">' + STR(159) + '<span>' + STR(1211) + '</span></div><div class="twx-rws">' + rewards + '</div>' + (equips ? '<div class="twx-loot-title">' + STR(1212) + '<span>' + STR(1455) + '</span></div><div class="twx-eqs">' + equips + '</div>' : '') + '</div>' + (wordUnlocks ? '<div class="twx-skill-unlocks twx-word-unlocks">' + wordUnlocks + '</div>' : '') + (unlocks ? '<div class="twx-skill-unlocks">' + unlocks + '</div>' : '');
}

function towerActionsHTML(fl, highest, gold, active) {
  if (!active && fl > highest + 1) return STR(1877, (highest + 1));
  var buttonAttrs = pendingUiButtonAttributes(nodePendingKey('tower'));
  var primary;
  if (active) {
    primary = '<button class="btn twx-go warn" data-tower-flee' + buttonAttrs + '>' + STR(68) + '</button>';
  } else if (fl > towerOpenMaxFloor()) {
    // demo 版：超過開放樓層 → 挑戰與連挑都置灰並提示未開放
    var closedTip = ' disabled data-tip="' + esc(STR(DEMO_NOT_OPEN_STR)) + '"';
    return '<button class="btn twx-go"' + closedTip + '>' + STR(1879, fl) + '</button>' +
      '<button class="btn twx-auto"' + closedTip + '>' + STR(1880) + '</button>';
  } else {
    var cost = towerChallengeCost(fl);
    primary = '<button class="btn twx-go" data-tower-floor="' + fl + '"' + buttonAttrs + '>' + STR(1879, fl) + '<span class="twx-cost' + (gold >= cost ? '' : ' is-poor') + '"><img src="images/icon_gold.png" class="res-icon" alt="">' + fmt(cost) + '</span></button>';
  }
  // 戰鬥中的連挑不綁 pending key，避免指令鎖解除時重新啟用。
  return primary + '<button class="btn twx-auto" data-tower-auto="' + fl + '"' + (active ? ' disabled' : buttonAttrs) + ' data-tip="' + STR(1878) + '">' + STR(1880) + '</button>';
}

function towerSelectFloor(fl) {
  fl = Math.max(1, Math.min(TOWER_MAX_FLOOR, fl | 0));
  var active = typeof document !== 'undefined' ? document.activeElement : null;
  var hadRowFocus = !!(active && active.hasAttribute && active.hasAttribute('data-tower-pick'));
  UI.towerBrowse.sel = fl;
  UI.towerBrowse.tier = towerTierOf(fl).id;
  renderTower();
  // 樓層列整段重繪，鍵盤操作時把焦點還給同一層
  if (hadRowFocus) {
    var row = $id('tower-floors') && $id('tower-floors').querySelector('[data-tower-pick="' + fl + '"]');
    if (row) row.focus();
  }
}

function updateMerchantEntry(player) {
  var count = merchantInvitationCount(player);
  var button = $id('mystery-merchant-open');
  if (button) {
    var active = !!((viewState() || {}).towerActive);
    button.disabled = count < 1 || active;
    button.classList.toggle('is-ready', count > 0 && !active);
    button.setAttribute('aria-disabled', String(button.disabled));
    if (button.parentNode) {
      button.parentNode.setAttribute('data-tt-desc', STR(count > 0 ? 2439 : 2437) +
        '<br><span class="merchant-ticket-remaining">' + esc(STR(2581, count)) + '</span>');
      if (UI.tooltipAnchor === button.parentNode) refreshOpenResourceTooltip();
    }
  }
  var alert = $id('tower-merchant-alert');
  if (alert) alert.hidden = count < 1;
}

function renderMerchantCountdown(merchant) {
  var el = $id('merchant-countdown');
  if (!el || !merchant || !merchant.active) return;
  var seconds = Math.ceil(Math.max(0, (Number(merchant.expiresAt) || 0) - Date.now()) / 1000);
  var minutes = Math.floor(seconds / 60), remainder = seconds % 60;
  var clock = (minutes < 10 ? '0' : '') + minutes + ':' + (remainder < 10 ? '0' : '') + remainder;
  var text = STR(2571, clock);
  if (el.textContent !== text) el.textContent = text;
}

function renderTower() {
  var fightBox = $id('tower-fight');
  var listBox = $id('tower-list-wrap');
  var snapshot = uiTowerPanelSnapshot();
  var headerSnapshot = uiHeaderPanelSnapshot();
  if (!snapshot || !headerSnapshot) return;
  var towerState = snapshot.tower || {};
  var merchantPanel = $id('mystery-merchant-panel');
  var merchant = snapshot.merchant;
  var merchantActive = !!(merchant && merchant.active && !towerState.active);
  var bossTip = UI.tooltipAnchor && UI.tooltipAnchor.id === 'btn-tower-floor-boss-tip' ? UI.tooltipAnchor : null;
  if (merchantPanel) merchantPanel.hidden = !merchantActive;
  if (merchantActive) {
    if (bossTip) hideTooltip();
    fightBox.style.display = 'none'; listBox.style.display = 'none';
    renderGemShop(merchant, headerSnapshot.player);
    renderMerchantCountdown(merchant);
    var ticketCount = $id('merchant-ticket-count');
    if (ticketCount) ticketCount.textContent = STR(2438, merchant.tickets);
    return;
  }
  var runtime = snapshot.runtime || {};
  var player = headerSnapshot.player || {};
  var advanceToggle = $id('tw-auto-advance');
  if (advanceToggle && !isUiCommandPending(nodePendingKey('tower-advance'))) {
    advanceToggle.checked = towerState.autoAdvance !== false;
  }
  if (towerState.active && !towerCanvasHudActive()) {
    if (bossTip) hideTooltip();
    fightBox.style.display = '';
    listBox.style.display = 'none';
    // 動態部分由 renderTowerFight 處理
  } else {
    fightBox.style.display = 'none';
    listBox.style.display = '';
    /* 離開戰鬥畫面：疊層上還在跑的特效要收掉，否則下一場一開場就看到上一場的殘留。 */
    if (typeof VFXTower !== 'undefined') VFXTower.stop();
    var highest = Math.max(0, towerState.highest || 0);
    var nextFloor = Math.min(TOWER_MAX_FLOOR, highest + 1);
    var st = UI.towerBrowse;
    // 剛通關「下一層」時，選取跟著往上一層走；其他時候保留玩家自己點的樓層。
    if (!st.sel || (st.lastHighest !== null && highest !== st.lastHighest && st.sel === Math.min(TOWER_MAX_FLOOR, st.lastHighest + 1))) {
      st.sel = nextFloor;
      st.tier = towerTierOf(nextFloor).id;
    }
    st.lastHighest = highest;
    if (!st.tier) st.tier = towerTierOf(st.sel).id;
    var tier = towerTiers().filter(function (t) { return t.id === st.tier; })[0] || towerTiers()[0];

    var tierBox = $id('tower-tiers');
    var tierH = towerTierTabsHTML(highest);
    if (tierBox && tierBox._lastH !== tierH) { tierBox._lastH = tierH; tierBox.innerHTML = tierH; }
    setTextIfChanged($id('tower-highest'), highest ? STR(1881, highest) : STR(1882));

    var floorsBox = $id('tower-floors');
    var h = '';
    for (var fl = tier.end; fl >= tier.start; fl--) h += towerFloorRowHTML(fl, highest);
    if (floorsBox._lastH !== h) {
      floorsBox._lastH = h;
      floorsBox.innerHTML = h;
      bindTowerBossImageFallback(floorsBox);
    }

    var detail = $id('tower-detail');
    var detailH = towerDetailHTML(st.sel, highest);
    if (detail && detail._lastH !== detailH) {
      if (bossTip) hideTooltip();
      detail._lastH = detailH;
      detail.innerHTML = detailH;
      bindTowerBossImageFallback(detail);
    } else if (bossTip) {
      showEnemyTooltip(bossTip);
    }
    var actions = $id('tower-actions');
    var actionsH = towerActionsHTML(st.sel, highest, player.gold || 0, towerState.active || (viewState() || {}).towerActive);
    if (actions && actions._lastH !== actionsH) { actions._lastH = actionsH; actions.innerHTML = actionsH; }

    // 上次結果
    var rbox = $id('tower-result');
    var r = runtime.result;
    if (r) {
      var rh = '<div class="tr-title ' + (r.win ? 'good' : 'bad') + '">' +
        (r.win ? STR(1883, r.floor) : STR(1884, r.floor)) + '</div>';
      if (r.win) {
        rh += '<div class="tr-sub">' + STR(1885) + '</div>' + r.rewards.map(function (x) { return '<div class="tr-line">' + divineStoneTextHTML(x) + '</div>'; }).join('');
      } else {
        rh += '<div class="tr-sub">' + STR(1886, fmt(r.myDps), fmt(r.needDps), r.bossHpPct) + '</div>';
        rh += '<div class="tr-sub">' + STR(1887) + '</div>' + r.analysis.map(function (x) { return '<div class="tr-line">📋 ' + esc(x) + '</div>'; }).join('');
      }
      if (rbox._lastH !== rh) { rbox._lastH = rh; rbox.innerHTML = rh; }
      rbox.style.display = '';
      rbox.className = 'twx-result ' + (r.win ? 'is-win' : 'is-lose');
    } else {
      rbox.style.display = 'none';
    }
    if (UI._scrollTower) {
      UI._scrollTower = false;
      setTimeout(function () {
        var el = floorsBox.querySelector('.tower-floor[data-tower-pick="' + st.sel + '"]');
        if (el) floorsBox.scrollTop = Math.max(0, el.offsetTop - floorsBox.clientHeight / 2 + el.offsetHeight / 2);
      }, 10);
    }
  }
}

function towerTimerNow() {
  if (typeof GameClock !== 'undefined') return GameClock.now();
  return (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
}

function stopTowerTimerAnimation() {
  if (UI.towerTimerRaf) {
    if (typeof GameClock !== 'undefined') GameClock.cancelAnimationFrame(UI.towerTimerRaf);
    else if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(UI.towerTimerRaf);
    else clearTimeout(UI.towerTimerRaf);
    UI.towerTimerRaf = 0;
  }
  UI.towerTimerAnchor = null;
}

function scheduleTowerTimerFrame() {
  if (typeof GameClock !== 'undefined') return GameClock.requestAnimationFrame(renderTowerTimerFrame);
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(renderTowerTimerFrame);
  return setTimeout(renderTowerTimerFrame, 50);
}

function formatTowerTimerSeconds(seconds) {
  return Math.max(0, Number(seconds) || 0).toFixed(1);
}

/* 倒數顯示在兩個地方：封魔塔分頁的標頭（#tw-timer），與 Canvas 戰場頂部的塔戰資訊列（#tch-timer）。
   資料來源跟著顯示位置走：在封魔塔分頁時用 tower 面板（renderTowerFight 也讀它），
   不在時用一直有訂閱的 battle 面板。錨點只由其中一邊設定，兩份快照的 elapsed
   拍照時刻不同，兩邊輪流重設會讓倒數前後抖動。 */
function towerTimerRuntime() {
  if (UI.tab === 'tower') {
    var snapshot = uiTowerPanelSnapshot();
    var runtime = snapshot && snapshot.runtime;
    if (towerViewActive(snapshot) && runtime && runtime.boss) return runtime;
  }
  if (towerCanvasHudActive()) {
    var battle = uiBattlePanelSnapshot();
    if (battle && battle.tower && battle.tower.boss) return battle.tower;
  }
  return null;
}

function renderTowerTimerFrame() {
  var runtime = towerTimerRuntime();
  if (!runtime) {
    stopTowerTimerAnimation();
    return;
  }
  var view = viewState();
  var paused = !!(view && view.paused);
  if (paused) UI.towerTimerAnchor = null;
  // 登場期間與首個開戰快照前不插值；計時從模擬層 elapsed 正式推進才開始。
  if (runtime.introCd > 0 || !(runtime.elapsed > 0)) UI.towerTimerAnchor = null;
  var anchor = UI.towerTimerAnchor;
  var remain = !paused && anchor
    ? Math.max(0, towerTimeLimitWithTalents(runtime.floor) - (anchor.elapsed + (towerTimerNow() - anchor.at) / 1000))
    : Math.max(0, towerTimeLimitWithTalents(runtime.floor) - runtime.elapsed);
  ['tw-timer', 'tch-timer'].forEach(function (id) {
    var timerEl = $id(id);
    if (!timerEl) return;
    timerEl.textContent = formatTowerTimerSeconds(remain) + 's';
    timerEl.classList.toggle('urgent', remain < 15);
  });
  if (paused) {
    UI.towerTimerRaf = 0;
    return;
  }
  UI.towerTimerRaf = scheduleTowerTimerFrame();
}

/* ---- Canvas 戰場上的塔戰資訊列（#tower-canvas-hud）----
   封魔塔改畫在右側 Canvas 戰場後，戰鬥畫面與封魔塔分頁可能不在同一個視線範圍（甚至分頁根本沒開），
   樓層、倒數、狂暴與撤退因此也放到戰場頂部（塔戰期間取代任務快捷列的位置）。
   ?canvas=0 時不顯示，塔戰照舊在封魔塔分頁的 DOM 畫面裡打。 */
function towerCanvasHudActive() {
  var view = viewState() || {};
  return !!(view.towerActive && typeof BattleRenderer !== 'undefined' && BattleRenderer.active());
}

function renderTowerCanvasHud(battleSnapshot, view) {
  var hud = $id('tower-canvas-hud');
  if (!hud) return;
  var tower = battleSnapshot && battleSnapshot.tower;
  var show = towerCanvasHudActive() && !!(tower && tower.boss);
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('tower-canvas-fight', show);
  }
  setStyleIfChanged(hud, 'display', show ? '' : 'none');
  var fleeButton = $id('tch-flee');
  if (fleeButton) setStyleIfChanged(fleeButton, 'display', show ? '' : 'none');
  if (!show) return;
  setTextIfChanged($id('tch-floor'), STR(1888, (tower.floor || 0)));
  var enrageEl = $id('tch-enrage');
  if (enrageEl) {
    setStyleIfChanged(enrageEl, 'display', tower.enraged ? '' : 'none');
    var cfg = (typeof towerBossCfg === 'function') ? towerBossCfg(tower.floor) : null;
    setTextIfChanged(enrageEl, STR(1889, (cfg && cfg.enrageMult > 1 ? ' +' + Math.round((cfg.enrageMult - 1) * 100) + '%' : '')));
  }
  var autoEl = $id('tch-auto');
  if (autoEl) {
    setStyleIfChanged(autoEl, 'display', tower.auto ? '' : 'none');
    if (tower.auto) setTextIfChanged(autoEl, '🔁 ' + (tower.auto.done + 1) + '/' + tower.auto.total);
  }
  var limit = towerTimeLimitWithTalents(tower.floor);
  setTextIfChanged($id('tch-dps'), STR(1890, fmt(tower.elapsed > 1 ? tower.dmgDealt / tower.elapsed : 0), fmt(towerBossMaxHp(tower) / limit)));
  /* 倒數：在封魔塔分頁時由 renderTowerFight 管錨點（見 towerTimerRuntime 的說明）。 */
  if (UI.tab !== 'tower') {
    var paused = !!(view && view.paused);
    if (paused) {
      stopTowerTimerAnimation();
      renderTowerTimerFrame();
    } else {
      if (!UI.towerTimerAnchor || UI.towerTimerAnchor.elapsed !== tower.elapsed) {
        UI.towerTimerAnchor = { elapsed: tower.elapsed, at: towerTimerNow() };
      }
      if (!UI.towerTimerRaf) renderTowerTimerFrame();
    }
  }
}

// 高塔戰鬥動態渲染（每 tick）；倒數文字另外以逐幀動畫更新
function renderTowerFight() {
  var snapshot = uiTowerPanelSnapshot();
  var headerSnapshot = uiHeaderPanelSnapshot();
  if (!towerViewActive(snapshot) || UI.tab !== 'tower' || !headerSnapshot) {
    if (!towerCanvasHudActive()) stopTowerTimerAnimation();
    return;
  }
  var runtime = snapshot.runtime || {};
  var st = headerSnapshot.stats;
  var b = runtime.boss, p = runtime.player;
  if (!b || !p || !st) {
    if (!towerCanvasHudActive()) stopTowerTimerAnimation();
    return;
  }
  var view = viewState();
  var paused = !!(view && view.paused);
  if (paused) {
    stopTowerTimerAnimation();
    renderTowerTimerFrame();
  } else {
    if (!UI.towerTimerAnchor || UI.towerTimerAnchor.elapsed !== runtime.elapsed) {
      UI.towerTimerAnchor = { elapsed: runtime.elapsed, at: towerTimerNow() };
    }
    if (!UI.towerTimerRaf) renderTowerTimerFrame();
  }
  $id('tw-enrage').style.display = runtime.enraged ? '' : 'none';
  // 連續挑戰進度（第 X/Y 場）
  var autoEl = $id('tw-auto-status');
  if (autoEl) {
    if (runtime.auto) {
      autoEl.style.display = '';
      autoEl.textContent = STR(1891, (runtime.auto.done + 1), runtime.auto.total, runtime.auto.wins);
    } else {
      autoEl.style.display = 'none';
    }
  }
  var bosses = towerCombatBosses(runtime);
  renderTowerBossCard(b, '');
  renderTowerExtraBosses(bosses.slice(1));
  setStyleIfChanged($id('tp-hp'), 'width', clamp(p.hp / st.hp * 100, 0, 100) + '%');
  renderPlayerShieldBar('tp', p, st);
  setHtmlIfChanged($id('tp-hptext'), fmt(Math.max(0, p.hp)) + playerShieldText(p) + ' / ' + fmt(st.hp));
  setTextIfChanged($id('tp-status'), entStatus(p));
  /* 狀態光環靠面板快照 reconcile，與野外及 Canvas 使用同一批實體。 */
  if (typeof VFXTower !== 'undefined') VFXTower.sync(p, bosses);
  renderMpSkill(p, 'tp', st, snapshot.gt);
  setTextIfChanged($id('tw-dps'), STR(1894, fmt(runtime.elapsed > 1 ? runtime.dmgDealt / runtime.elapsed : 0), fmt(towerBossMaxHp(runtime) / towerTimeLimitWithTalents(runtime.floor))));
}

function renderTowerExtraBosses(bosses) {
  var group = $id('tower-extra-bosses');
  var template = $id('tower-extra-boss-card');
  if (!group || !template) return;
  group.hidden = !bosses.length;
  while (group.children.length > bosses.length) group.lastElementChild.remove();
  bosses.forEach(function (boss, index) {
    var suffix = '-' + (index + 1);
    var card = group.children[index];
    if (!card) {
      card = template.content.firstElementChild.cloneNode(true);
      card.setAttribute('data-tower-boss-id', boss.floatSel);
      card.querySelectorAll('[data-tower-id]').forEach(function (el) { el.id = el.dataset.towerId + suffix; });
      group.appendChild(card);
    }
    card.classList.toggle('is-dead', boss.hp <= 0);
    renderTowerBossCard(boss, suffix);
  });
}

function renderTowerBossCard(b, suffix) {
  var portrait = $id('tb-emoji' + suffix);
  if (b.img && !towerBossImageFailed(b.img)) {
    var bossImgSrc = 'images/' + b.img;
    var tbImg = portrait.querySelector('img');
    if (!tbImg) {
      portrait.innerHTML = '<img src="' + bossImgSrc + '" class="cb-icon boss" data-src="' + bossImgSrc + '">';
      tbImg = portrait.querySelector('img');
      if (tbImg) tbImg.onerror = function () {
        markTowerBossImageFailed(b.img);
        UI.dirty.tower = true;
      };
    } else {
      if (tbImg.getAttribute('data-src') !== bossImgSrc) {
        tbImg.setAttribute('data-src', bossImgSrc);
        tbImg.setAttribute('src', bossImgSrc);
        tbImg.onerror = function () {
          markTowerBossImageFailed(b.img);
          UI.dirty.tower = true;
        };
      }
      if (tbImg.className !== 'cb-icon boss') tbImg.className = 'cb-icon boss';
    }
  } else {
    setHtmlIfChanged(portrait, '<span style="font-size:48px;">' + (b.emoji || '👾') + '</span>');
  }
  var name = $id('tb-name' + suffix);
  name.className = 'cb-name' + (b.purgatory ? ' purgatory-boss' : '');
  setTextIfChanged(name, enemyNameText(b));
  setStyleIfChanged($id('tb-hp' + suffix), 'width', clamp(b.hp / b.maxHp * 100, 0, 100) + '%');
  var bSh = (b.shield > 0.5) ? '<span style="color:var(--info)">+' + fmt(Math.max(0, b.shield)) + '</span>' : '';
  setHtmlIfChanged($id('tb-hptext' + suffix), fmt(Math.max(0, b.hp)) + bSh + ' / ' + fmt(b.maxHp) + '（' + Math.round(b.hp / b.maxHp * 100) + '%）');
  var bossAttr = typeof skill2CurrentEnemyAttr === 'function' ? skill2CurrentEnemyAttr(b) : b.attr;
  var bossElement = ELEM_INFO[bossAttr];
  setHtmlIfChanged($id('tb-status' + suffix), entStatus(b) + (bossElement ? ' ' + STR(1892, '', bossElement.short || bossElement.name) : ''));
}

function uiRenderingSuspended() {
  return typeof document !== 'undefined' && (typeof GameVisibility !== 'undefined' ? GameVisibility.isHidden() : document.hidden);
}

var UI_BATTLE_RENDER_IDLE_MS = 400;
var UI_INPUT_PROTECT_MS = 80;

function noteUiInteraction() {
  UI.lastInteractionAt = Date.now();
}

function shouldRenderBattle(now) {
  if (!UI.dirty.battle) return false;
  if (now - (UI.lastInteractionAt || 0) < UI_INPUT_PROTECT_MS) return false;
  var interval = UI.tab === 'tower' ? 200 : UI_BATTLE_RENDER_IDLE_MS;
  return now - (UI.lastBattleRenderAt || 0) >= interval;
}

function syncVfxQualityForTab() {
  if (typeof vfxSetQuality !== 'function') return;
  // 戰鬥中的特效仍保留基本命中效果，但不讓高塔 full tier 佔滿主執行緒。
  vfxSetQuality('reduced');
}

function markVisibleUiDirty() {
  UI.dirty.header = true;
  UI.dirty.battle = true;
  markTabDirty(UI.tab);
  UI.battleLayoutDirty = true;
}

var uiLastRenderingSuspended = null;

function handleVisibilityChange() {
  var suspended = uiRenderingSuspended();
  if (suspended === uiLastRenderingSuspended) return;
  uiLastRenderingSuspended = suspended;
  if (suspended) {
    // 背景分頁會暫停 CSS animation 與 timer；保留這些節點會讓過期的
    // 領域／光束／粒子在回到前景時一起恢復，形成特效堆積。
    if (typeof vfxSetEnabled === 'function') vfxSetEnabled(false);
    if (typeof VFXTower !== 'undefined') VFXTower.stop();
    hideTooltip();
    UI.pendingItemTooltip = UI.hoveredItemTooltip = null;
    clearBackgroundEnemyFloats();
    return;
  }
  if (typeof vfxSetEnabled === 'function') vfxSetEnabled(true);
  clearBackgroundEnemyFloats();
  showBackgroundLatestEnemyFloat();
  markVisibleUiDirty();
  // 回到前景時版面可能已經不同（視窗被縮放過、裝置旋轉），浮字幾何快取一律作廢
  uiInvalidateFloatLayout();
  scheduleVisibleUiPanelRefresh(true);
}

/* ---- 背包面板請求節流 ----
   掛機時掉落頻繁，Worker 幾乎每個 tick 都把 inv 標記為髒，主執行緒於是每秒向它索取 5 次
   背包面板。每一次的代價是一整條鏈：Worker 重建 427 件的投影（實測 122 KB）→ structured
   clone 跨執行緒 → 主執行緒比對格線 → renderInventory() 整份重建 DOM。實測 20 秒內重建
   60 次、累計 829 ms，佔全部渲染時間的 84%，其餘所有渲染函式加起來才 162 ms。

   節流放在**請求端**而不是重繪端：不要資料就不會有回應，上面四段成本一次全省。
   （前一版放在 uiTick 的重繪處，那時背包只由 dirty tick 驅動；現在面板回應會直接觸發
   重繪，放在重繪端會被整個繞過。）

   代價不只是 CPU：整份重建會把游標底下那一格換掉，於是 hover 掉、tooltip 閃、點擊有時
   沒中。所以指標停在格線上時要拉得更長——那時重建的代價最高，而玩家在看的是某一格的
   細節，不是清單有沒有新東西。

   ⚠️ 只節流「被動」請求，也就是 tick 回報髒區那條路徑。指令送出時自己要的那次請求絕對
   不能擋：sendUiCommand 會把該次請求的序號記進 waitPanels，等對應回應才放開單飛鎖。
   請求被吞掉，鎖永遠不會釋放，玩家的按鈕會全部失效——那是實際發生過的事故。

   被擋下的請求記在 _invReqPending，由 uiTick 補送。節流是延後，不是丟棄。 */
var INV_REQ_IDLE_MS = 1000;      // 純掛機時的最短請求間隔
var INV_REQ_HOVER_MS = 4000;     // 指標停在背包格線上時的最短間隔
var _invReqAt = 0;
var _invReqPointerInGrid = false;
var _invReqPending = false;
var _invReqBound = false;

function bindInventoryRequestThrottle() {
  if (_invReqBound || typeof document === 'undefined') return;
  var box = $id('inventory-grid');
  if (!box) return;
  _invReqBound = true;
  box.addEventListener('mouseenter', function () { _invReqPointerInGrid = true; });
  box.addEventListener('mouseleave', function () { _invReqPointerInGrid = false; });
}

function inventoryPassiveRequestAllowed() {
  if (UI.inventoryScrolling) return false;
  bindInventoryRequestThrottle();
  return !_invReqAt || Date.now() - _invReqAt >= (_invReqPointerInGrid ? INV_REQ_HOVER_MS : INV_REQ_IDLE_MS);
}

function noteInventoryPanelRequested() {
  _invReqAt = Date.now();
  _invReqPending = false;
}

function uiTick() {
  if (UI.tab === 'tower') {
    var merchantSnapshot = uiTowerPanelSnapshot();
    if (merchantSnapshot && merchantSnapshot.merchant) {
      renderMerchantCountdown(merchantSnapshot.merchant);
      var merchantPanel = $id('mystery-merchant-panel');
      if (merchantPanel && !merchantPanel.hidden && !merchantSnapshot.merchant.active) {
        renderTower();
        UI.dirty.tower = false;
      }
    }
  }
  if (typeof GameClock !== 'undefined' && GameClock.isPaused()) return;
  if (uiRenderingSuspended() || uiPanelRefreshScheduled) return;
  uiApplyGameTime(); // 先對時，之後這一輪所有到期判定與倒數都以同一個時間為準
  flushPendingLogDom();
  flushDirtyDetailLogs();
  /* 補送被節流擋下的背包面板請求。不補的話，掉落一旦停下來（暫停戰鬥、切場景），
     背包會一直停在最後一次請求時的內容。 */
  if (_invReqPending && !inventoryBoxVisible()) _invReqPending = false;
  if (_invReqPending && inventoryPassiveRequestAllowed()) {
    /* 刻意不在這裡標記 UI.dirty.inv：資料還沒回來，標了只會讓同一輪 uiTick 立刻拿舊
       快照重畫一次，白花力氣。面板回應抵達時本來就會標記並直接重繪（見 MSG_OUT.PANEL）。 */
    noteInventoryPanelRequested();
    requestPanelData('inv', true);
  }
  var d = UI.dirty;
  // 分頁標題戰況（每秒更新一次即可）
  _titleTimer += 0.2;
  if (_titleTimer >= 1) { _titleTimer = 0; updateLiveTitle(); }
  /* 頭部、戰鬥、增益提示各自隔離（見 uiTickStep）：它們出事不該讓下面的分頁重繪跟著停擺。 */
  if (d.header && uiTickStep('header', function () {
    renderHeader();
    var merchantHeader = uiHeaderPanelSnapshot();
    if (merchantHeader && merchantHeader.player) updateMerchantEntry(merchantHeader.player);
    if (UI.tab === 'tower' && ((uiTowerPanelSnapshot() || {}).merchant || {}).active) d.tower = true;
  })) d.header = false;
  var now = Date.now();
  if (shouldRenderBattle(now)) {
    if (uiTickStep('battle', function () {
      renderBattle(); // Keep combat visible, but yield briefly to equipment input.
    })) {
      UI.lastBattleRenderAt = now;
      d.battle = false;
    }
  }
  uiTickStep('buffTooltip', function () { refreshBuffTooltip(); });
  var towerSnapshot = UI.tab === 'tower' ? uiTowerPanelSnapshot() : null;
  if (UI.tab === 'tower' && towerViewActive(towerSnapshot)) renderTowerFight();
  if (UI.tab === 'equip') {
    // 等新快照抵達再更新，避免先拿舊資料重畫一次。
    if (d.equip && !UI_WORKER_STATE.panelRequests.equip) { renderEquip(); d.equip = false; }
    if (d.inv && !UI_WORKER_STATE.panelRequests.inv) { renderInventory(); d.inv = false; }
  }
  // 舊生產線頁已移除；零件庫/附魔書/強化統計變動（dirty.factory）一併驅動熔爐頁重繪
  if ((d.newforge || d.inv || d.factory) && UI.tab === 'newforge') { renderNewForge(); d.newforge = false; d.factory = false; d.inv = false; }
  if ((d.forge || d.inv || d.gems) && UI.tab === 'forge') {
    renderForge();
    d.forge = false;
    d.inv = false;
    d.gems = false;
  }
  if (d.tower && UI.tab === 'tower') { renderTower(); d.tower = false; }
  if (d.gems && UI.tab === 'gems') { renderGems(); d.gems = false; }
  // 符文頁同時看 gems（庫存）與 equip（穿戴中成形）；兩個旗標都在這裡消耗，否則 equip 旗標會讓這一頁每拍重畫
  if ((d.gems || d.equip) && UI.tab === 'runes' && typeof renderRunes === 'function') { renderRunes(); d.gems = false; d.equip = false; }
  // 遺物頁：資料在 header 面板（每拍都在變），renderRelics 自己比對遺物資料，沒變就不重畫
  if (UI.tab === 'relics' && typeof renderRelics === 'function') renderRelics();
  if (d.skills && UI.tab === 'skills') { renderSkills(); d.skills = false; }
  if (UI.tab === 'talents' && !d.talents) {
    // 金幣隨收入變動、升級按鈕的可否按取決於金幣；每秒最多重算一次（金幣沒變就不重畫）。
    var talentNow = Date.now();
    if (talentNow - (UI._talentGoldAt || 0) >= 1000) {
      UI._talentGoldAt = talentNow;
      var talentHeader = uiHeaderPanelSnapshot();
      var talentGold = talentHeader && talentHeader.player ? Math.floor(Number(talentHeader.player.gold) || 0) : 0;
      if (talentGold !== UI._talentGoldSeen) { UI._talentGoldSeen = talentGold; d.talents = true; }
    }
  }
  if (d.talents && UI.tab === 'talents') { renderTalents(); d.talents = false; }

  updateDmgAbsorb();
  if (UI.tab === 'char') {
    updateCharCoreSummary();
  }
  if (typeof refreshSystemUnlockHints === 'function') refreshSystemUnlockHints();
  refreshOpenStatTooltip();
}

// 頂欄的攻防摘要固定採用戰鬥中的裝備方案。
function updateDmgAbsorb() {
  var physEl = $id('r-phys-absorb');
  var magicEl = $id('r-magic-absorb');
  var physDmgEl = $id('r-phys-dmg');
  var magicDmgEl = $id('r-magic-dmg');
  if (!physEl || !magicEl) return;

  var headerSnapshot = uiHeaderPanelSnapshot() || {};
  var battleSnapshot = uiBattlePanelSnapshot() || {};
  var st = headerSnapshot.stats || {};
  var summary = calculateCombatRatingSummary(st, headerSnapshot, battleSnapshot);

  if (physDmgEl) {
    setTextIfChanged(physDmgEl, fmt(summary.physDmgVal));
    var physDmgParent = physDmgEl.parentNode;
    if (physDmgParent) {
      setAttrIfChanged(physDmgParent, 'data-tt-title', STR(428));
      var physDmgDesc = STR(429, combatRatingOffenseRows(summary, 'physical'), fmtFull(summary.physDmgVal));
      setAttrIfChanged(physDmgParent, 'data-tt-desc', physDmgDesc);
      physDmgParent.removeAttribute('title');
    }
  }
  if (magicDmgEl) {
    setTextIfChanged(magicDmgEl, fmt(summary.magicDmgVal));
    var magicDmgParent = magicDmgEl.parentNode;
    if (magicDmgParent) {
      setAttrIfChanged(magicDmgParent, 'data-tt-title', STR(430));
      var magicDmgDesc = STR(431, combatRatingOffenseRows(summary, 'magic'), fmtFull(summary.magicDmgVal));
      setAttrIfChanged(magicDmgParent, 'data-tt-desc', magicDmgDesc);
      magicDmgParent.removeAttribute('title');
    }
  }

  // 更新 UI：只顯示簡寫
  setTextIfChanged(physEl, summary.physAbsorb === Infinity ? '∞' : fmt(summary.physAbsorb));
  setTextIfChanged(magicEl, summary.magicAbsorb === Infinity ? '∞' : fmt(summary.magicAbsorb));

  // 更新 tooltip
  var physParent = physEl.parentNode;
  var magicParent = magicEl.parentNode;
  if (physParent) {
    setAttrIfChanged(physParent, 'data-tt-title', STR(432));
    var physDesc = STR(433, combatRatingDefenseRows(summary, 'physical'), combatRatingFull(summary.physAbsorb));
    setAttrIfChanged(physParent, 'data-tt-desc', physDesc);
    physParent.removeAttribute('title');
  }
  if (magicParent) {
    setAttrIfChanged(magicParent, 'data-tt-title', STR(434));
    var magicDesc = STR(435, combatRatingDefenseRows(summary, 'magic'), combatRatingFull(summary.magicAbsorb));
    setAttrIfChanged(magicParent, 'data-tt-desc', magicDesc);
    magicParent.removeAttribute('title');
  }
}


function uiBattlePanelSnapshot() {
  return panelData('battle');
}

function uiTalentPanelSnapshot() {
  return panelData('talents');
}

function uiHeaderPanelSnapshot() {
  return panelData('header');
}

function uiTowerPanelSnapshot() {
  return panelData('tower');
}

function uiNewForgePanelSnapshot() {
  return panelData('newforge');
}

function uiFactoryPanelSnapshot() {
  return panelData('factory');
}

/* Worker-only UI helpers.  These deliberately consume Snapshot data instead
 * of calling simulation queries whose implementations read the main-thread G.
 */
function uiReincarnationCount(headerSnapshot) {
  var header = headerSnapshot || uiHeaderPanelSnapshot();
  var player = header && header.player;
  var max = typeof REINCARNATION_MAX === 'number' ? REINCARNATION_MAX : 20;
  return clamp(Math.floor(Number(player && player.reincarnations) || 0), 0, max);
}

function uiCurrentZoneDef(headerSnapshot) {
  var header = headerSnapshot || uiHeaderPanelSnapshot();
  var zone = header && header.stage && header.stage.zone || 'desert';
  return ZONES[zone] || ZONES.desert || { name: zone, emoji: '' };
}


function uiProjectedItemScore(item) {
  if (!item) return 0;
  if (Array.isArray(item.affixes) && typeof itemScore === 'function') return itemScore(item);
  var score = 0;
  var multiplier = typeof upgradeMult === 'function' ? upgradeMult(item) : 1;
  (item.affixes || []).forEach(function (affix) {
    // 詞條值由強度值當場算（affixValue → js/formula.js §6）；formula.js 未載入時以 0 計
    var av = typeof affixValue === 'function' ? affixValue(item, affix) : 0;
    score += (SCORE_WEIGHTS[affix.key] || 1) * av * multiplier;
  });
  (item.sockets || []).forEach(function (socket) {
    if (!socket) return;
    if (socket.fused && Array.isArray(socket.fused.stats)) {
      socket.fused.stats.forEach(function (stat) {
        var gemDef = GEM_TYPES[stat.type];
        var sv = typeof fusedStatValue === 'function' ? fusedStatValue(stat) : (Number(stat.val) || 0);
        score += sv * (SCORE_WEIGHTS[gemDef && gemDef.stat] || 1);
      });
    } else if (GEM_TYPES[socket.type]) {
      var plainGem = GEM_TYPES[socket.type];
      score += gemStatValue(socket.type, socket.level) * (SCORE_WEIGHTS[plainGem.stat] || 1);
    }
  });
  if (item.passive) score *= 1.15;
  var enchants = item.enchants || item.enchant ? (typeof itemEnchants === 'function' ? itemEnchants(item) : []) : [];
  enchants.forEach(function (enchant) {
    var def = ENCHANTS[enchant.key];
    var env = typeof enchantValue === 'function' ? enchantValue(item, enchant) : 0;
    if (def) score += (def.cat === 'atk' ? 1.2 : 2) * env;
  });
  return score;
}

function uiEquipTargetSlotFromSnapshot(item, equipment) {
  if (!item) return null;
  /* 主執行緒沒有 G，equipSlotsForItem 自己算修羅亂舞一定得到「沒生效」，
     雙手武器的候選欄位就永遠只有主手——「裝備」鈕會因此完全裝不進副手。
     旗標一律由面板快照算好後傳入（uiAsuraDualWield）。 */
  var candidates = typeof equipSlotsForItem === 'function'
    ? equipSlotsForItem(item, uiAsuraDualWield()).slice()
    : [item.slot];
  if (!candidates.length) return null;
  if (UI.lastEquipSlot && candidates.indexOf(UI.lastEquipSlot) >= 0) return UI.lastEquipSlot;
  var eq = equipment || {};
  for (var i = 0; i < candidates.length; i++) {
    if (!eq[candidates[i]]) return candidates[i];
  }
  var best = candidates[0];
  var bestScore = Infinity;
  candidates.forEach(function (slot) {
    var score = uiProjectedItemScore(eq[slot]);
    if (score < bestScore) { bestScore = score; best = slot; }
  });
  return best;
}

function uiForgePanelSnapshot() {
  return panelData('forge');
}

function uiInventoryPanelSnapshot() {
  return panelData('inv');
}

function uiEquipPanelSnapshot() {
  return panelData('equip');
}

function equipViewEquipment(snapshot) {
  if (!snapshot) return {};
  var view = typeof snapshot.equipView === 'number' ? snapshot.equipView : (snapshot.equipActive || 0);
  return Array.isArray(snapshot.sets) && snapshot.sets[view]
    ? snapshot.sets[view]
    : (snapshot.equipment || {});
}

function inventoryViewItems(snapshot) {
  return snapshot && Array.isArray(snapshot.items) ? snapshot.items : [];
}

// Compare only fields used by itemCellHTML.  Inventory detail responses keep
// these summaries unchanged, so the existing grid can remain mounted while
// the requested full item is added to `details`.
/* 附魔欄位比對：格子上只用得到「有幾條」與「第一條是什麼」（見 itemCellHTML），
   所以比這兩件事就夠，不需要序列化。

   原本走的是通用的 JSON.stringify 比對，而**每一件裝備都有 enchants 陣列**
   （itemEnchants 會把舊的 enchant 欄位就地遷移成陣列，沒有附魔的就是空陣列），
   面板每次回應都是新的一份深拷貝、參考永遠不相等，於是 1208 件裝備要跑 2416 次
   JSON.stringify——只為了確認兩個空陣列一樣。實測光這支就要 4.3 ms，而它在戰鬥中
   每秒被呼叫數次。 */
/* 格子角標：鑲了符文就顯示第一顆的符文石（多顆加 ×N）；成形符文真言用金色。取代附魔角標的位置。 */
function itemRuneBadgeHTML(it) {
  if (typeof rwHasRune !== 'function' || !rwHasRune(it)) return '';
  var ids = it.runes.filter(Boolean);
  var first = RUNE_BY_ID[ids[0]];
  if (!first) return '';
  return '<span class="ic-rune' + (rwActiveWord(it) ? ' is-word' : '') + '">' + runeStoneHTML(first.id, 'rs-badge') + (ids.length > 1 ? '×' + ids.length : '') + '</span>';
}

/* 格子的符文孔比對：只看鑲了哪些符文（角標用）。 */
function inventoryRunesEqual(av, bv) {
  var aLen = av ? av.length : 0;
  var bLen = bv ? bv.length : 0;
  if (aLen !== bLen) return false;
  for (var i = 0; i < aLen; i++) if ((av[i] || null) !== (bv[i] || null)) return false;
  return true;
}

function inventoryEnchantsEqual(av, bv) {
  var aLen = av ? av.length : 0;
  var bLen = bv ? bv.length : 0;
  if (aLen !== bLen) return false;
  for (var i = 0; i < aLen; i++) {
    var ae = av[i], be = bv[i];
    if (ae === be) continue;
    if (!ae || !be || ae.key !== be.key) return false;
  }
  return true;
}

function inventoryGridSnapshotEqual(previous, next) {
  if (!previous || !next || Number(previous.count) !== Number(next.count) ||
    Number(previous.cap) !== Number(next.cap)) return false;
  var a = inventoryViewItems(previous);
  var b = inventoryViewItems(next);
  if (a.length !== b.length) return false;
  /* 純量欄位逐一比對；enchant／enchants 是唯二可能是物件的欄位，另外處理。 */
  var fields = ['id', 'rarity', 'slot', 'level', 'upgrade', 'synthesized',
    'locked', 'name', 'weaponType', 'kind', 'ancientCount', 'ancientForgeCount', 'ancientForgeOrders', 'forgeEnchantEligible'];
  for (var i = 0; i < a.length; i++) {
    var ai = a[i], bi = b[i];
    if (!ai || !bi) return false;
    for (var j = 0; j < fields.length; j++) {
      var field = fields[j];
      if (ai[field] !== bi[field]) return false;
    }
    if (ai.enchant !== bi.enchant &&
      !inventoryEnchantsEqual(ai.enchant ? [ai.enchant] : null, bi.enchant ? [bi.enchant] : null)) return false;
    if (!inventoryEnchantsEqual(ai.enchants, bi.enchants)) return false;
    if (!inventoryRunesEqual(ai.runes, bi.runes)) return false;
  }
  return true;
}

function inventoryViewHasFullDetails(snapshot) {
  return !!(snapshot && snapshot.details &&
    Object.keys(snapshot.details).length >= Number(snapshot.count || 0));
}

function inventoryViewItem(snapshot, id, detailed) {
  if (!snapshot || !id) return null;
  if (snapshot.details && snapshot.details[id]) return snapshot.details[id];
  // Summary cells do not contain affixes.  Detailed callers (the item pane
  // and item tooltip) must wait for the requested detailIds response instead
  // of handing an incomplete item to itemDetailHTML.
  if (detailed) return null;
  var items = inventoryViewItems(snapshot);
  for (var i = 0; i < items.length; i++) if (items[i] && items[i].id === id) return items[i];
  return null;
}

function equipSetViewLabel(snapshot, index) {
  var custom = snapshot && Array.isArray(snapshot.equipSetNames) && snapshot.equipSetNames[index]
    ? String(snapshot.equipSetNames[index]).trim()
    : '';
  return custom || (typeof equipSetName === 'function' ? equipSetName(index) : (STR(77, (index + 1))));
}

function uiGemsPanelSnapshot() {
  return panelData('gems');
}

function resolveGemsPanelSnapshot(snapshot) {
  return snapshot && snapshot.gems && typeof snapshot.gems === 'object'
    ? snapshot
    : uiGemsPanelSnapshot();
}

function gemsViewCount(snapshot, type, level) {
  var byType = snapshot && snapshot.gems && snapshot.gems[type];
  return Math.max(0, Number(byType && byType[level]) || 0);
}

function gemsViewFused(snapshot) {
  return snapshot && Array.isArray(snapshot.fusedGems) ? snapshot.fusedGems : [];
}

function gemsViewFindFused(snapshot, id) {
  var list = gemsViewFused(snapshot);
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].id === id) return list[i];
  }
  return null;
}

function forgeViewState(snapshot) {
  return snapshot && snapshot.forge;
}

function forgeViewSlots(forge) {
  return forge && Array.isArray(forge.slots) ? forge.slots : [];
}

function forgeViewItemCount(forge) {
  return forgeViewSlots(forge).filter(function (item) { return !!item; }).length;
}

function forgeViewMode(forge) { return forge && forge.operation; }
function forgeViewItemEligible(it, mode) {
  if (mode === 'enchant' && it && typeof it.forgeEnchantEligible === 'boolean') return it.forgeEnchantEligible;
  return divineForgeItemEligible(it, mode);
}
function forgeViewDustCount(forge, player) {
  var info = divineForgeRateInfo(forge, divineForgeMaterialOwned(forge && forge.operation, player));
  return info ? info.stones : 0;
}

function forgeViewGemCount(gemsSnapshot, type, level) {
  var byType = gemsSnapshot && gemsSnapshot.gems && gemsSnapshot.gems[type];
  return Math.max(0, Number(byType && byType[level]) || 0);
}

function forgeViewTotalGems(gemsSnapshot) {
  var total = 0;
  for (var type in GEM_TYPES) {
    for (var level = 1; level <= GEM_FORGE_MAX_LEVEL; level++) {
      total += forgeViewGemCount(gemsSnapshot, type, level);
    }
  }
  return total;
}

function forgeViewRateInfo(forge, player) { return divineForgeRateInfo(forge, divineForgeMaterialOwned(forge && forge.operation, player)); }

function newForgeViewFurnace(snapshot, furnaceId) {
  var furnaces = snapshot && snapshot.newForge && snapshot.newForge.furnaces;
  if (!Array.isArray(furnaces)) return null;
  for (var i = 0; i < furnaces.length; i++) {
    if (furnaces[i] && furnaces[i].id === furnaceId) return furnaces[i];
  }
  return null;
}

function towerViewActive(snapshot) {
  return !!(snapshot && snapshot.tower && snapshot.tower.active);
}

var UI_FAILED_BOSS_IMAGES = Object.create(null);

function towerBossImageFailed(imageName) {
  return !!(imageName && UI_FAILED_BOSS_IMAGES[imageName]);
}

function markTowerBossImageFailed(imageName) {
  if (imageName) UI_FAILED_BOSS_IMAGES[imageName] = true;
}

function talentViewReincarnations(snapshot) {
  return Math.max(0, Math.floor(Number(snapshot && snapshot.reincarnations) || 0));
}

function talentViewLevels(snapshot) {
  return snapshot && snapshot.talents && snapshot.talents.levels
    ? snapshot.talents.levels
    : {};
}


/* 威能升級花金幣：以 header 面板的即時金幣為準（它隨收入更新），威能面板快照的 gold 只當備援。 */
function talentViewGold(snapshot) {
  var hs = uiHeaderPanelSnapshot();
  if (hs && hs.player && hs.player.gold !== undefined) return Number(hs.player.gold) || 0;
  return Number(snapshot && snapshot.gold) || 0;
}

function talentViewSoulOrigin(snapshot) {
  var hs = uiHeaderPanelSnapshot();
  if (hs && hs.player && hs.player.soulOrigin !== undefined) return Number(hs.player.soulOrigin) || 0;
  return Number(snapshot && snapshot.soulOrigin) || 0;
}

function talentViewLevel(snapshot, id) {
  var value = talentViewLevels(snapshot)[id];
  return clamp(Math.floor(Number(value) || 0), 0, TALENT_MAX_LEVEL);
}


function talentViewUnlocked(snapshot, id) {
  var turn = talentTurn(id);
  return turn > 0 &&
    turn <= TALENT_IMPLEMENTED_REINCARNATIONS &&
    talentViewReincarnations(snapshot) >= turn;
}

function talentViewTreeLevelTotal(snapshot, turn) {
  return (TALENT_TREES[turn] || []).reduce(function (sum, def) {
    return sum + (def.disabled ? 0 : talentViewLevel(snapshot, def.id));
  }, 0);
}

function talentViewTreeComplete(snapshot, turn) {
  var tree = (TALENT_TREES[turn] || []).filter(function (def) { return !def.disabled; });
  // 與 talentTreeComplete（js/talents.js）同一判斷：有節點且全滿，不看節點數量。
  return tree.length > 0 && tree.every(function (def) {
    return talentViewLevel(snapshot, def.id) >= TALENT_MAX_LEVEL;
  });
}

function talentViewCompleteMultiplier(snapshot, turn) {
  return talentViewTreeComplete(snapshot, turn) ? TALENT_COMPLETE_EFFECT_MULTIPLIER : 1;
}

function pendingUiButtonAttributes(key) {
  return ' data-ui-pending-key="' + esc(key) + '"' +
    (isUiCommandPending(key) ? ' disabled' : '');
}

function uiCommandResultError(result, commandName) {
  if (typeof result === 'string') {
    // item.upgrade uses status strings as successful command results.
    if (commandName === 'item.upgrade' && (result === 'ok' || result === 'fail' || result === 'poor')) return null;
    return result || null;
  }
  return result && result.err ? result.err : null;
}

function requestUiPanels(keys) {
  (keys || []).forEach(function (key) {
    requestPanelData(key, true);
  });
}

/* 指令名 → 給玩家看的動作名稱。查不到就退回指令名本身：訊息會醜一點，
   但仍然說得出「哪個動作失敗、為什麼」，比什麼都不說好。 */
var UI_COMMAND_LABELS = {
  'forge.start': STR(2208), 'forge.unloadAll': STR(1296),
  'forge.placeItem': STR(1338), 'forge.placeGem': STR(1339),
  'forge.removeItem': STR(1340), 'forge.setOperation': STR(66), 'forge.setStones': STR(2187),
  'forge.autoFill': STR(2207), 'forge.setQuality': STR(66), 'forge.setAuto': STR(2212),
  'item.equip': STR(46), 'item.unequip': STR(74), 'item.salvage': STR(1213), 'item.setLock': STR(1141),
  'item.upgrade': STR(1199), 'item.enchant': STR(1214), 'item.removeEnchant': STR(1215),
  'item.rerollAffix': STR(1200), 'gem.socket': STR(1591), 'gem.unsocket': STR(1592), 'rune.socket': STR(1802),
  'rune.compose': STR(1803), 'rune.composeAll': STR(1804), 'rune.dismantle': STR(1805),
  'newforge.addFurnace': STR(1451), 'newforge.removeFurnace': STR(1452),
  'newforge.installPart': STR(1456), 'newforge.uninstallPart': STR(1457),
  'newforge.upgradePart': STR(1449), 'newforge.unlockPartSlot': STR(1458),
  'tower.start': STR(1895), 'tower.startAuto': STR(1896), 'tower.flee': STR(1897),
  'player.buyInvUpgrade': STR(1216), 'player.switchEquipSet': STR(1217),
  'task.claim': STR(1923), 'stage.goMax': STR(639), 'stage.switchZone': STR(640)
};

function uiCommandLabel(commandName) {
  return UI_COMMAND_LABELS[commandName] || String(commandName || '操作');
}

function reportUiCommandFailure(prefix, error, panels) {
  var restartMessage = error && error.message ? String(error.message) : String(error || '');
  if (restartMessage.indexOf('worker-restart:') === 0) return;
  var message = error && error.message ? error.message : String(error || '未知錯誤');
  blog('⚠️ ' + prefix + '：' + message, 'warn');
  requestUiPanels(panels);
}

function sendGemUiCommand(commandName, args, pendingRef, panels, onSuccess, onFailure) {
  panels = panels || ['gems', 'header'];
  var failureTitle = commandName.indexOf('merchant.') === 0 || commandName.indexOf('gem.shop') === 0 ? STR(2435) : STR(1593);
  return sendUiCommand(commandName, args, {
    silentResultError: true,  // 下方 .then 自行回報
    keys: Array.isArray(pendingRef) ? pendingRef.map(function (ref) { return nodePendingKey(ref); }) : nodePendingKey(pendingRef),
    panels: panels
  }).then(function (result) {
    var error = uiCommandResultError(result);
    if (error) {
      if (onFailure) onFailure(error);
      reportUiCommandFailure(failureTitle, error, panels);
      return null;
    }
    if (onSuccess) onSuccess(result);
    return result;
  }, function (error) {
    if (onFailure) onFailure(error);
    reportUiCommandFailure(failureTitle, error, panels);
    return null;
  });
}

function runTalentUiAction(commandName, id, legacyAction, button) {
  if (false) {
    var legacyError = legacyAction(id);
    if (legacyError) blog('⚠️ ' + legacyError, 'warn');
    renderTalents();
    return;
  }

  var panels = ['talents', 'header'];
  var upgradeFeedback = button ? makeUpgradeSuccessFeedback(button, commandName) : null;
  var action = sendUiCommand(commandName, { id: id }, {
    silentResultError: true,  // 下方 .then 自行回報
    keys: nodePendingKey('talent:' + id),
    panels: panels
  }).then(function (result) {
    var error = uiCommandResultError(result);
    if (error) reportUiCommandFailure(STR(851), error, panels);
    else if (upgradeFeedback) upgradeFeedback(result);
    renderTalents();
  }, function (error) {
    reportUiCommandFailure(STR(851), error, panels);
    renderTalents();
  });
  renderTalents();
  return action;
}




function talentEffectLabel(def, value) {
  var elementTalentNames = {
    elemFire: STR(24), elemIce: STR(852), elemLightning: STR(27),
    elemPoison: STR(29), elemLight: STR(3), elemDark: STR(4), elemEarth: STR(5)
  };
  // 小數表值與滿轉加成可能產生三位小數，不以fmt截去精度。
  if (elementTalentNames[def.stat]) return STR(853, String(Math.round(value * 1000) / 1000), elementTalentNames[def.stat]);
  return String(Math.round(value * 1000) / 1000) + '%';
}

function talentEffectDescription(def, value) {
  if (def.disabled) return esc(def.disabledReason || STR(854));
  return esc(def.desc) + talentEffectLabel(def, value);
}

function talentDescriptionValue(def, level, turn, snapshot) {
  var lv = Math.max(1, Math.floor(Number(level) || 0));
  if (def.disabled) return 0;
  var multiplier = snapshot
    ? talentViewCompleteMultiplier(snapshot, turn)
    : 1;
  return talentLevelValue(def, lv) * multiplier;
}

function talentTreeLevelTotal(turn, snapshot) {
  if (snapshot) return talentViewTreeLevelTotal(snapshot, turn);
  return 0;
}

/* ---- 離線收益確認彈窗（applyOfflineProgress → save.js 呼叫；收益已入帳，此處為確認展示） ---- */
function offlineLootItemHTML(label, count, color, tip) {
  var badge = '<span class="offline-sum-badge"' + (color ? ' style="color:' + color + '"' : '') + '>' + label + '</span>';
  return '<span class="offline-sum-item"' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' + STR(2495, badge, fmt(count)) + '</span>';
}

function showOfflineSummary(sum) {
  var overlay = $id('offline-modal'), body = $id('offline-modal-body');
  if (!overlay || !body || !sum) return;
  var hrs = Math.floor(sum.seconds / 3600), mins = Math.floor((sum.seconds % 3600) / 60);
  var h = '<div class="talent-modal-head"><span class="talent-modal-icon">🌙</span>' + STR(2099, (hrs ? STR(78, hrs) + ' ' : ''), mins) + '</div>';
  h += '<div class="offline-sum-row offline-sum-primary">' + STR(2055, fmt(sum.xp), fmt(sum.gold)) + '</div>';
  var forge = sum.forge || {};
  if (forge.salvaged > 0) {
    h += '<div class="offline-sum-row">' + STR(2409, fmt(forge.salvaged), STR(1049, fmt(forge.gold))) + '</div>';
  }
  // 遺物獎勵與回歸加成列在收益區，讓掉落物維持在最後。
  if (sum.towerRewards) h += '<div class="offline-sum-row">' + esc(STR(2466, fmt(sum.towerRewards.hours), fmt(sum.towerRewards.pct), sum.towerRewards.floor)) + '</div>';
  if (sum.returnBuff) h += '<div class="offline-sum-row">' + esc(STR(2467, sum.returnBuff.minutes, sum.returnBuff.pct)) + '</div>';
  h += '<div class="offline-sum-row">' + offlineBattleSummaryText(sum) + '</div>';
  var drops = [], materials = [];
  for (var r = 0; r < RARITIES.length; r++) {
    if (sum.equips && sum.equips[r]) {
      drops.push(offlineLootItemHTML(esc(STR(45, RARITIES[r].name)), sum.equips[r], RARITIES[r].color));
    }
  }
  if (sum.gems) {
    for (var glv = 1; glv <= GEM_FORGE_MAX_LEVEL; glv++) {
      if (sum.gems[glv]) {
        var gemLabel = '<span class="offline-sum-gem-icon" aria-hidden="true"></span>' + esc(GEM_NAMES[glv] + STR(122));
        drops.push(offlineLootItemHTML(gemLabel, sum.gems[glv], RARITIES[glv - 1].color));
      }
    }
  }
  // 離線掉落的 essence 是太古精華，熔爐的 essence 則是附魔精華。
  var ancientEssence = (sum.essence || 0) + (forge.ancientEssence || 0);
  var scrap = (sum.scrap || 0) + (forge.scrap || 0);
  if (sum.books && ENCHANT_ENABLED) materials.push(offlineLootItemHTML('📖' + esc(STR(102)), sum.books));
  if (ancientEssence) materials.push(offlineLootItemHTML('<img src="images/icon_ancient_essence.png" class="res-icon" alt="">' + esc(STR(13)), ancientEssence));
  if (sum.dust) materials.push(offlineLootItemHTML(divineStoneIconHTML() + esc(STR(100)), sum.dust));
  if (sum.parts) materials.push(offlineLootItemHTML('🔧' + esc(STR(385)), sum.parts));
  if (scrap) {
    var scrapTip = sum.scrap ? STR(2062, fmt(sum.scrap)) : '';
    materials.push(offlineLootItemHTML('<img src="images/icon_scrap.png" class="res-icon" alt="">' + esc(STR(98)), scrap, null, scrapTip));
  }
  if (forge.essence) materials.push(offlineLootItemHTML('<img src="images/icon_essence.png" class="res-icon" alt="">' + esc(STR(99)), forge.essence));
  var loot = drops.length ? '<div class="offline-sum-grid">' + drops.join('') + '</div>' : '';
  if (materials.length) loot += '<div class="offline-sum-materials">' + materials.join('') + '</div>';
  h += '<div class="offline-sum-title">' + STR(2063) + '</div>';
  h += '<div class="offline-sum-loot">' + (loot || STR(2064)) + '</div>';
  body.innerHTML = h;
  overlay.style.display = 'flex';
}

function closeOfflineSummary() {
  var overlay = $id('offline-modal');
  if (overlay) overlay.style.display = 'none';
}

/* 天堂威能：選取節點後直接在圖示下方升降級，數值由 Worker 快照提供。 */
UI.talentBrowse = { turn: null };

function talentDevButtonHTML(snapshot, turn) {
  if (!talentDevServer()) return '';
  var disabled = talentViewReincarnations(snapshot) < turn || bossFightConfigLocked() ||
    isUiCommandPending(nodePendingKey('talent-page-dev'));
  return '<button type="button" class="tlx-dev-page" data-talent-dev-page' +
    (disabled ? ' disabled' : '') + '>' + (talentViewTreeComplete(snapshot, turn) ? STR(2238) : STR(2237)) + '</button>';
}

function runTalentDevPageAction() {
  if (!talentDevServer() || bossFightConfigLocked() || isUiCommandPending(nodePendingKey('talent-page-dev'))) return;
  var snapshot = uiTalentPanelSnapshot();
  var turn = UI.talentBrowse.turn;
  if (!snapshot || !TALENT_TREES[turn] || talentViewReincarnations(snapshot) < turn) return;
  var panels = ['talents', 'header', 'equip', 'skills', 'battle', 'tower'];
  var action = sendUiCommand('talent.devSetPage', { turn: turn, full: !talentViewTreeComplete(snapshot, turn) }, {
    silentResultError: true,
    keys: [nodePendingKey('talent-page-dev')].concat((TALENT_TREES[turn] || []).map(function (def) { return nodePendingKey('talent:' + def.id); })),
    panels: panels
  }).then(function (result) {
    var error = uiCommandResultError(result);
    if (error) reportUiCommandFailure(STR(851), error, panels);
    renderTalents();
  }, function (error) {
    reportUiCommandFailure(STR(851), error, panels);
    renderTalents();
  });
  renderTalents();
  return action;
}

function talentTreeMaxTotal(turn) {
  return TALENT_MAX_LEVEL * (TALENT_TREES[turn] || []).filter(function (def) { return !def.disabled; }).length;
}

function talentDefaultTurn(snapshot) {
  var rc = talentViewReincarnations(snapshot);
  var open = Math.min(rc, TALENT_IMPLEMENTED_REINCARNATIONS);
  for (var t = 1; t <= open; t++) {
    if (TALENT_TREES[t] && !talentViewTreeComplete(snapshot, t)) return t;
  }
  return Math.max(1, open);
}

function talentTierTabsHTML(snapshot) {
  var rc = talentViewReincarnations(snapshot);
  var h = '';
  for (var turn = 1; turn <= TALENT_IMPLEMENTED_REINCARNATIONS; turn++) {
    if (!TALENT_TREES[turn]) continue;
    var total = talentTreeLevelTotal(turn, snapshot);
    var max = talentTreeMaxTotal(turn);
    var pct = max ? Math.floor(total / max * 100) : 0;
    var open = rc >= turn;
    var complete = talentViewTreeComplete(snapshot, turn);
    var on = UI.talentBrowse.turn === turn;
    var state = !open ? STR(855, turn) : (complete ? STR(163) : pct + '%');
    h += '<button type="button" role="tab" class="tlx-tier' + (on ? ' is-on' : '') + (open ? '' : ' is-locked') + (complete ? ' is-complete' : '') + '" data-talent-turn="' + turn + '" aria-selected="' + on + '" style="--p:' + pct + '%">' + STR(869, turn) + '<span class="tlx-tier-bar"></span><span class="tlx-tier-state">' + state + '</span></button>';
  }
  return h;
}

/* 威能專用原創聖印，以威能ID對應素材庫匯出圖；三處顯示共用此入口。 */
function talentIconHTML(def) {
  return '<img class="talent-icon-img" src="images/ui/heaven-power/icons/' + encodeURIComponent(def.id) + '.png?v=1" alt="" aria-hidden="true" draggable="false">';
}

function talentThreatIconHTML() {
  return '<span class="tlx-threat-flame" aria-hidden="true"></span>';
}

function talentInlineActionsHTML(def, snapshot) {
  var lv = talentViewLevel(snapshot, def.id);
  var locked = !talentViewUnlocked(snapshot, def.id) || def.disabled;
  var key = nodePendingKey('talent:' + def.id);
  var pending = isUiCommandPending(key);
  var bossLocked = bossFightConfigLocked();
  var cost = talentUpgradeCost(def.id, lv + 1);
  var soulCost = talentSoulCost(lv + 1);
  var lackSoul = talentViewSoulOrigin(snapshot) < soulCost;
  var upReason = bossLocked ? STR(164) : locked ? STR(857) : (lv >= TALENT_MAX_LEVEL ? STR(848) :
    (talentViewGold(snapshot) < cost ? STR(849, fmtFull(cost)) : lackSoul ? STR(2590, fmtFull(soulCost)) : STR(858, fmtFull(cost), fmtFull(soulCost))));
  var downReason = bossLocked ? STR(164) : lv > 0 ? STR(859) : STR(860);
  // 不交由 pending 通用邏輯重新啟用：每次快照重算資源／等級限制。
  return '<div class="tlx-node-actions" role="group" aria-label="' + STR(861, esc(def.name)) + '"><button type="button" class="tlx-adjust" data-talent-down="' + def.id + '" aria-label="' + STR(862, esc(def.name)) + '" data-tt-title="' + STR(165) + '" data-tt-desc="' + downReason + '"' + (pending || bossLocked || lv <= 0 ? ' disabled' : '') + '>−</button><button type="button" class="tlx-adjust" data-talent-up="' + def.id + '" aria-label="' + STR(863, esc(def.name)) + '" data-tt-title="' + STR(166) + '" data-tt-desc="' + upReason + '"' + (pending || bossLocked || locked || lv >= TALENT_MAX_LEVEL || talentViewGold(snapshot) < cost || lackSoul ? ' disabled' : '') + '>+</button></div>';
}

// 按鈕與升降級控制為同層，避免巢狀 button；以圖示中心定位星盤。
function talentNodeHTML(def, turn, snapshot, index, count) {
  var lv = snapshot ? talentViewLevel(snapshot, def.id) : 0;
  var locked = !snapshot || !talentViewUnlocked(snapshot, def.id) || !!def.disabled;
  var selected = !!(UI.selTalent && UI.selTalent.id === def.id);
  var lockText = def.disabled ? (def.disabledReason || STR(864)) : STR(855, turn);
  var aria = def.name + ' Lv.' + lv + '/' + TALENT_MAX_LEVEL + (locked ? '（' + lockText + '）' : '');
  var angle = count ? -90 + (index || 0) * 360 / count : -90;
  return '<div class="tlx-node' + (selected ? ' is-selected' : '') + (lv > 0 ? ' learned' : '') + (lv >= TALENT_MAX_LEVEL ? ' maxed' : '') + (locked ? ' locked' : '') + '" style="--a:' + angle + 'deg"><button type="button" class="tlx-node-select" data-talent-select="talent:' + def.id + '" data-talent-tip="' + def.id + '" aria-pressed="' + selected + '" aria-label="' + esc(aria) + '"><span class="tlx-node-ring"><span class="tlx-node-glyph">' + talentIconHTML(def) + (lv > 0 ? '<span class="tlx-node-lv" aria-hidden="true">' + lv + '</span>' : '') + '</span></span><span class="tlx-node-meta"><span class="tlx-node-threat" aria-label="' + STR(865, (def.disabled ? 0 : Math.max(0, Number(def.threat) || 0))) + '">' + talentThreatIconHTML() + '<span>+' + (def.disabled ? 0 : Math.max(0, Number(def.threat) || 0)) + '</span></span></span></button>' + (selected ? talentInlineActionsHTML(def, snapshot) : '') + '</div>';
}

function talentBoardHTML(turn, snapshot) {
  var tree = TALENT_TREES[turn] || [];
  var total = talentTreeLevelTotal(turn, snapshot);
  var max = talentTreeMaxTotal(turn);
  var complete = talentViewTreeComplete(snapshot, turn);
  var spokes = '', nodes = '';
  tree.forEach(function (def, i) {
    var angle = -90 + i * 360 / tree.length;
    var lv = talentViewLevel(snapshot, def.id);
    spokes += '<span class="tlx-spoke' + (lv > 0 ? ' is-lit' : '') + (lv >= TALENT_MAX_LEVEL ? ' is-max' : '') + '" style="--a:' + angle + 'deg"></span>';
    nodes += talentNodeHTML(def, turn, snapshot, i, tree.length);
  });
  return '<span class="tlx-board-caption" aria-hidden="true">' + STR(868) + '</span><span class="tlx-orbit" aria-hidden="true"></span><span class="tlx-orbit is-inner" aria-hidden="true"></span>' + spokes + '<div class="tlx-core' + (complete ? ' is-complete' : '') + '" tabindex="0" data-tt-title="' + STR(866) + '" data-tt-desc="' + STR(867, Math.round((TALENT_COMPLETE_EFFECT_MULTIPLIER - 1) * 100)) + '">' + '<b>' + esc(reincarnationRankName(turn)) + '</b><span>' + fmtFull(total) + '/' + fmtFull(max) + '</span></div>' + nodes;
}

function renderTalents() {
  var root = $id('talent-root');
  if (!root) return;
  var snapshot = uiTalentPanelSnapshot();
  uiHeaderPanelSnapshot();
  if (!snapshot) {
    root.innerHTML = '<div class="panel hint">' + STR(870) + '</div>';
    return;
  }
  var rc = talentViewReincarnations(snapshot);
  if (!UI.talentBrowse.turn || !TALENT_TREES[UI.talentBrowse.turn]) UI.talentBrowse.turn = talentDefaultTurn(snapshot);
  var turn = UI.talentBrowse.turn;
  var h = '<div class="pg-top"><h2 class="pg-title">' + STR(874) + '</h2>' + STR(876, fmtFull(talentViewGold(snapshot)), rc, fmtFull(talentViewSoulOrigin(snapshot))) + '<span class="pg-pill tlx-monster-power" tabindex="0" data-tt-title="' + STR(871) + '" data-tt-desc="' + STR(872) + '">' + STR(2095, talentThreatIconHTML()) + ' <b>' + (100 + talentThreatTotal(talentViewLevels(snapshot))) + '%</b></span>' + talentDevButtonHTML(snapshot, turn) + '<button type="button" class="pg-help" aria-label="' + STR(873) + '" data-tt-title="' + STR(874) + '" data-tt-desc="' + STR(875) + '">?</button></div>';
  if (rc < 1) h += '<div class="tlx-locked-banner">' + STR(878) + '</div>';
  h += '<div class="tlx-tiers" role="tablist" aria-label="' + STR(879) + '">' + talentTierTabsHTML(snapshot) + '</div>';
  h += '<div class="tlx"><div class="tlx-board">' + talentBoardHTML(turn, snapshot) + '</div></div>';
  if (root._lastH !== h) {
    if (UI.tooltipAnchor && root.contains && root.contains(UI.tooltipAnchor)) hideTooltip();
    root._lastH = h;
    root.innerHTML = h;
  }
}

/* ---- 技能分頁（新版技能群組） ---- */
UI.selTalent = null;     // { kind: 'talent', id }
UI.optimisticSkillLoadout = null; // { values: [], acknowledged: bool }

function uiSkillsPanelSnapshot() {
  return panelData('skills');
}


function skillViewReincarnations(headerSnapshot, talentSnapshot) {
  if (talentSnapshot) return talentViewReincarnations(talentSnapshot);
  var player = headerSnapshot && headerSnapshot.player;
  return Math.max(0, Math.floor(Number(player && player.reincarnations) || 0));
}



function skillViewLoadoutSize(skillsSnapshot) {
  var cap = Number(skillsSnapshot && skillsSnapshot.loadoutSize);
  return Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : 0;
}

function skillViewLoadout(snapshot) {
  if (UI.optimisticSkillLoadout) {
    return UI.optimisticSkillLoadout.values;
  }
  return snapshot && Array.isArray(snapshot.loadout) ? snapshot.loadout : [];
}

/* 新版技能群組指令（skill2.learn／skill2.downgrade：參數是 group+tier，不是 id）。 */
function runSkill2UiAction(commandName, group, tier, button) {
  var panels = ['skills', 'header'];
  var canIncrease = true;
  if (button && commandName === 'skill2.max') {
    var snapshot = uiSkillsPanelSnapshot(), pick = sgUiUltPick(snapshot, group);
    var level = sgUiIsUltSlot(group, tier) ? (pick && pick.lv || 0) : (sgUiLevels(snapshot, group)[tier] || 0);
    canIncrease = level < SG_TIER_MAX_LV;
  }
  var upgradeFeedback = button && canIncrease ? makeUpgradeSuccessFeedback(button, commandName) : null;
  return sendUiCommand(commandName, { group: group, tier: tier }, {
    silentResultError: true,
    keys: nodePendingKey('sg:' + group),
    panels: panels
  }).then(function (result) {
    var error = uiCommandResultError(result);
    if (error) {
      reportUiCommandFailure(STR(745), error, panels);
      return false;
    }
    if (upgradeFeedback) upgradeFeedback(result);
    return true;
  }, function (error) {
    reportUiCommandFailure(STR(745), error, panels);
    return false;
  });
}

/* 終極進化三選一：與 runSkill2UiAction 同一條錯誤處理路徑，只是參數名不同（opt 不是 tier）。 */
function runSkill2UltPick(group, opt, button) {
  var panels = ['skills', 'header'];
  var upgradeFeedback = button ? makeUpgradeSuccessFeedback(button, 'skill2.ultPick') : null;
  return sendUiCommand('skill2.ultPick', { group: group, opt: opt }, {
    silentResultError: true,
    keys: nodePendingKey('sg:' + group),
    panels: panels
  }).then(function (result) {
    var error = uiCommandResultError(result);
    if (error) {
      reportUiCommandFailure(STR(746), error, panels);
      return false;
    }
    if (upgradeFeedback) upgradeFeedback(result);
    return true;
  }, function (error) {
    reportUiCommandFailure(STR(746), error, panels);
    return false;
  });
}

function runSkill2UltSwitch(group, opt) {
  var sk = uiSkillsPanelSnapshot();
  var pick = sgUiUltPick(sk, group);
  var target = sgUltOption(group, opt);
  if (!pick || !target || pick.idx === opt || !sgUiUltUnlocked(group, sgUiLevels(sk, group), sk, opt)) return;
  var cost = skills2UltCost(group, opt, 0);
  var costText = STR(747, cost.toLocaleString('en-US'));
  var panels = ['skills', 'header'];
  var args = { group: group, opt: opt, fromOpt: pick.idx, fromLv: pick.lv, cost: cost };
  showConfirmDialog(
    STR(748, pick.def.name, pick.lv, target.name, costText), function () {
      sendUiCommand('skill2.ultSwitch', args, {
        silentResultError: true,
        keys: nodePendingKey('sg:' + group),
        panels: panels
      }).then(function (result) {
        var error = uiCommandResultError(result);
        if (error) reportUiCommandFailure(STR(749), error, panels);
      }, function (error) {
        reportUiCommandFailure(STR(749), error, panels);
      });
    }, { title: STR(750), okText: STR(751), highlightText: costText, danger: true });
}

function runSkill2MaxAction(group, tier, button) {
  return runSkill2UiAction('skill2.max', group, tier, button);
}

function runSkill2DeleteAction(group, tier) {
  runSkill2UiAction('skill2.delete', group, tier);
}

function runSkillUiAction(commandName, id, pendingRef, legacyAction, panels, onSuccess) {
  sendUiCommand(commandName, { id: id }, {
    silentResultError: true,  // 下方 .then 自行回報
    keys: nodePendingKey(pendingRef),
    panels: panels
  }).then(function (result) {
    var error = uiCommandResultError(result);
    if (error) reportUiCommandFailure(STR(745), error, panels);
    else if (onSuccess) onSuccess();
  }, function (error) {
    reportUiCommandFailure(STR(745), error, panels);
  });
}


/* 技能全解鎖開關（內測專用，功能等同 GM 指令 skill_unlock） */
function isSkillUnlockToggleAvailable() {
  return (typeof isGMHost === 'function' && isGMHost()) ||
         (typeof isInternalServer === 'function' && isInternalServer());
}

function syncSkillUnlockToggle(isUnlocked) {
  var btn = $id('skill-unlock-toggle');
  if (!btn) return;
  var allowed = isSkillUnlockToggleAvailable();
  if (btn.hidden !== !allowed) {
    btn.hidden = !allowed;
  }
  if (!allowed) return;

  var on = !!isUnlocked;
  var targetText = on ? STR(752) : STR(753);
  if (btn.textContent !== targetText) {
    btn.textContent = targetText;
  }
  if (btn.getAttribute('aria-pressed') !== String(on)) {
    btn.setAttribute('aria-pressed', String(on));
  }
}

function toggleSkillUnlockDev() {
  if (!isSkillUnlockToggleAvailable()) return;
  var snap = (typeof uiSkillsPanelSnapshot === 'function') ? uiSkillsPanelSnapshot() : null;
  var curUnlocked = (snap && snap.skills2 && typeof snap.skills2.skillUnlock === 'boolean')
    ? snap.skills2.skillUnlock
    : !!(typeof GM_TEST !== 'undefined' && GM_TEST && GM_TEST.skillUnlock);
  var nextState = !curUnlocked;
  if (typeof WorkerBridge !== 'undefined' && typeof WorkerBridge.send === 'function') {
    WorkerBridge.send('gm.exec', { line: 'skill_unlock ' + (nextState ? 'on' : 'off') }).then(function (res) {
      if (res && res.skillUnlock !== undefined) {
        if (typeof window !== 'undefined') {
          if (!window.GM_TEST) window.GM_TEST = {};
          window.GM_TEST.skillUnlock = res.skillUnlock;
        }
        var s = (typeof uiSkillsPanelSnapshot === 'function') ? uiSkillsPanelSnapshot() : null;
        if (s && s.skills2) s.skills2.skillUnlock = res.skillUnlock;
        syncSkillUnlockToggle(res.skillUnlock);
      }
      if (res && res.message && typeof blog === 'function') {
        blog(STR(167, res.message), res.ok ? 'good' : 'bad');
      }
      if (typeof renderSkills === 'function') {
        renderSkills();
      }
    }).catch(function (err) {
      if (typeof blog === 'function') {
        blog(STR(754, (err && err.message ? err.message : err)), 'bad');
      }
    });
  } else if (typeof executeGMCommand === 'function') {
    var res = executeGMCommand('skill_unlock ' + (nextState ? 'on' : 'off'));
    if (res && res.skillUnlock !== undefined) {
      if (typeof window !== 'undefined') {
        if (!window.GM_TEST) window.GM_TEST = {};
        window.GM_TEST.skillUnlock = res.skillUnlock;
      }
      var s2 = (typeof uiSkillsPanelSnapshot === 'function') ? uiSkillsPanelSnapshot() : null;
      if (s2 && s2.skills2) s2.skills2.skillUnlock = res.skillUnlock;
      syncSkillUnlockToggle(res.skillUnlock);
    }
    if (typeof renderSkills === 'function') {
      renderSkills();
    }
  }
}

function initSkillUnlockToggle() {
  var btn = $id('skill-unlock-toggle');
  if (!btn) return;
  var allowed = isSkillUnlockToggleAvailable();
  btn.hidden = !allowed;
  if (!allowed) return;
  var snap = (typeof uiSkillsPanelSnapshot === 'function') ? uiSkillsPanelSnapshot() : null;
  var isUnlocked = (snap && snap.skills2 && typeof snap.skills2.skillUnlock === 'boolean')
    ? snap.skills2.skillUnlock
    : !!(typeof GM_TEST !== 'undefined' && GM_TEST && GM_TEST.skillUnlock);
  syncSkillUnlockToggle(isUnlocked);
}

if (typeof window !== 'undefined') {
  window.isSkillUnlockToggleAvailable = isSkillUnlockToggleAvailable;
  window.syncSkillUnlockToggle = syncSkillUnlockToggle;
  window.toggleSkillUnlockDev = toggleSkillUnlockDev;
  window.initSkillUnlockToggle = initSkillUnlockToggle;
}


function renderSkills() {
  var treesBox = $id('skill-trees');
  if (!treesBox) return;
  var skillsSnapshot = uiSkillsPanelSnapshot();
  var talentSnapshot = uiTalentPanelSnapshot();
  var headerSnapshot = uiHeaderPanelSnapshot();

  var isSkillUnlock = (skillsSnapshot && skillsSnapshot.skills2 && typeof skillsSnapshot.skills2.skillUnlock === 'boolean')
    ? skillsSnapshot.skills2.skillUnlock
    : !!(typeof GM_TEST !== 'undefined' && GM_TEST && GM_TEST.skillUnlock);
  if (typeof window !== 'undefined') {
    if (!window.GM_TEST) window.GM_TEST = {};
    window.GM_TEST.skillUnlock = isSkillUnlock;
  }
  syncSkillUnlockToggle(isSkillUnlock);

  if (!skillsSnapshot || !talentSnapshot || !headerSnapshot) {
    treesBox.innerHTML = '<div class="panel hint">' + STR(755) + '</div>';
    return;
  }
  var player = headerSnapshot.player || {};
  var reincarnations = skillViewReincarnations(headerSnapshot, talentSnapshot);
  // 技能熟練度（2026-07-30）：等級＋經驗條（快照 mastery 由 Worker 投影）
  var mastery = skillsSnapshot.mastery || { level: 0, xp: 0, xpMax: 0, maxLevel: 1000 };
  var masteryLvEl = $id('mastery-level');
  var pointsEl = $id('skill-points-remaining');
  if (pointsEl) {
    var pointView = skillsSnapshot.skills2 && skillsSnapshot.skills2.points || { total: 0, spent: 0, available: 0 };
    pointsEl.textContent = STR(2132, pointView.available);
    var legacyCredit = Math.max(0, pointView.total - (mastery.level || 0));
    setAttrIfChanged(pointsEl, 'data-tt-desc', legacyCredit > 0
      ? STR(2150, mastery.level || 0, legacyCredit, pointView.spent)
      : STR(2139, pointView.total, pointView.spent));
  }
  if (masteryLvEl) {
    // 說明文字移到資訊列的滑鼠提示（index.html .sgb-mastery），這裡只放等級
    masteryLvEl.textContent = 'Lv.' + (mastery.level || 0) + '/' + (mastery.maxLevel || 1000);
  }
  var masteryFill = $id('mastery-bar-fill');
  var masteryText = $id('mastery-bar-text');
  if (masteryFill && masteryText) {
    var atMasteryCap = (mastery.level || 0) >= (mastery.maxLevel || 1000);
    var masteryPct = atMasteryCap ? 100 : (mastery.xpMax > 0 ? Math.min(100, mastery.xp / mastery.xpMax * 100) : 0);
    masteryFill.style.width = masteryPct.toFixed(1) + '%';
    masteryText.textContent = atMasteryCap ? STR(163) : (fmt(mastery.xp) + ' / ' + fmt(mastery.xpMax));
  }

  // 裝載欄上限由 Worker 依參數表計算；存檔只保存已裝備技能，不保存欄位數。
  var loBox = $id('skill-loadout');
  var lo = skillViewLoadout(skillsSnapshot);
  var cap = skillViewLoadoutSize(skillsSnapshot);
  var loadoutPendingKey = nodePendingKey('skill-loadout');
  var loadoutPending = isUiCommandPending(loadoutPendingKey) || bossFightConfigLocked();
  var equippedCount = lo.filter(Boolean).length;
  $id('loadout-cap').textContent = STR(758, equippedCount, cap, (reincarnations >= 1 ? STR(756) : STR(757)));
  var lh = '';
  // 格數與戰鬥技能列同一個來源（參數表 LOADOUT_SIZE.max），未解鎖格的門檻也由同一組參數算
  var TOTAL_SLOTS = LOADOUT_SIZE.max;
  var selectedIndex = typeof UI.selectedSkillLoadoutIndex === 'number' ? UI.selectedSkillLoadoutIndex : -1;

  for (var i = 0; i < TOTAL_SLOTS; i++) {
    var isUnlocked = i < cap;
    if (!isUnlocked) {
      var reqLv = loadoutSlotUnlock(i).level;
      var lockDesc = STR(742, reqLv);
      lh += '<div class="battle-skill-slot locked" data-slot-index="' + i + '" data-index="' + i + '" data-tt-title="' + STR(737, (i + 1)) + '" data-tt-desc="' + esc(lockDesc) + '"><span class="bss-lock">🔒</span><span class="bss-slot-num">' + (i + 1) + '</span></div>';
      continue;
    }

    var id0 = lo[i];
    if (!id0) {
      lh += '<div class="battle-skill-slot empty" data-slot-index="' + i + '" data-index="' + i + '" data-tt-title="' + STR(738, (i + 1)) + '" data-tt-desc="' + STR(759) + '"><span class="bss-empty-plus">＋</span><span class="bss-slot-num">' + (i + 1) + '</span></div>';
      continue;
    }

    var isSg0 = typeof id0 === 'string' && id0.indexOf('sg:') === 0;
    var d0 = isSg0
      ? (typeof SKILLS2 !== 'undefined' ? SKILLS2[id0.slice(3)] : null)
      : null;

    if (!d0) {
      lh += '<div class="battle-skill-slot empty" data-slot-index="' + i + '" data-index="' + i + '" data-tt-title="' + STR(738, (i + 1)) + '" data-tt-desc="' + STR(759) + '"><span class="bss-empty-plus">＋</span><span class="bss-slot-num">' + (i + 1) + '</span></div>';
      continue;
    }

    var loadoutLevel = sgbTotals(id0.slice(3), sgUiLevels(skillsSnapshot, id0.slice(3)), skillsSnapshot).total;
    var isPassive0 = isSg0 && (typeof skills2IsPassive === 'function') && skills2IsPassive(id0.slice(3));
    var isSelected = (selectedIndex === i);

    var slotCls = 'battle-skill-slot equipped loadout-slot filled' +
      (isPassive0 ? ' active-passive' : ' ready') +
      (isSelected ? ' selected' : '');

    var removeBtn = isSelected
      ? '<button class="bss-remove-btn" data-skill-unequip="' + esc(id0) + '" title="' + STR(760) + '"' + skillLoadoutButtonAttributes(loadoutPendingKey) + '>×</button>'
      : '';

    lh += '<div class="' + slotCls + '" draggable="' + (loadoutPending ? 'false' : 'true') + '" data-index="' + i + '" data-slot-index="' + i + '" data-sk="' + esc(id0) + '" data-skill-id="' + esc(id0) + '" data-loadout-slot-index="' + i + '">' +
      '<span class="bss-emoji">' + skillIconHTML(id0, d0.emoji) + '</span>' +
      (loadoutLevel > 0 ? '<span class="bss-lv">' + loadoutLevel + '</span>' : '') +
      (isPassive0 ? '<span class="bss-cd-text" style="display:flex;">🌀</span>' : '') +
      removeBtn +
      '</div>';
  }
  if (loBox._lastLh !== lh) {
    loBox.innerHTML = lh;
    loBox._lastLh = lh;
  }

  // 新版技能群組（js/skills2.js）：左清單＋右進化之路的技能瀏覽器
  if (typeof SKILLS2 !== 'undefined') renderSkillBrowser(treesBox, skillsSnapshot, headerSnapshot);

  if (typeof UIContainmentManager !== 'undefined') UIContainmentManager.apply();
  syncBossConfigControls();
}

/* ---- 技能升級彈窗 ---- */

/* ---- 新版技能群組（'sg:<群組id>'，js/skills2.js）---- */
function sgGroupIdOf(ref) {
  if (typeof ref !== 'string' || ref.indexOf('sg:') !== 0) return null;
  return ref.slice(3).split(':')[0];
}
/* 快照 → 生效等級（正規化交給共載的 sgEffectiveLevels；主執行緒沒有 G，一律吃快照）。
   解鎖進度也只能來自快照：主執行緒自己算會變成「畫面顯示已解鎖、Worker 卻擋著升級」。 */
function sgUiUnlockProgress(skillsSnapshot) {
  var s2 = skillsSnapshot && skillsSnapshot.skills2;
  return (s2 && s2.progress) ? s2.progress : null;
}
function sgUiLevels(skillsSnapshot, gid) {
  var s2 = skillsSnapshot && skillsSnapshot.skills2;
  return (typeof sgEffectiveLevels === 'function')
    ? sgEffectiveLevels(s2 ? s2.levels : null, gid, s2 ? s2.progress : null) : null;
}
function sgUiTotalLevel(lvs) {
  var s = 0;
  for (var i = 0; i < (lvs ? lvs.length : 0); i++) s += lvs[i] || 0;
  return s;
}

/* 新版技能參照可帶階數（sg:<群組id>:<階索引>）；裝載欄仍使用 sg:<群組id>。 */
function sgTierIndexOf(ref) {
  if (typeof ref !== 'string' || ref.indexOf('sg:') !== 0) return null;
  var parts = ref.slice(3).split(':');
  if (parts.length < 2) return null;
  var tier = Math.floor(Number(parts[1]));
  return isFinite(tier) ? tier : null;
}

/* ---- 終極進化（第 8 格）的 UI 側讀取 ----
   主執行緒沒有 G，一律吃面板快照（skills2.ult）；解鎖條件用共載的 sgUltUnlockedBy
   自己重算，與 Worker 端同一支純函式，不會出現「畫面說可以、Worker 卻擋著」。 */
function sgUiUltRaw(skillsSnapshot) {
  var s2 = skillsSnapshot && skillsSnapshot.skills2;
  return (s2 && s2.ult) ? s2.ult : null;
}
function sgUiUltPick(skillsSnapshot, gid) {
  return (typeof sgUltPickOf === 'function') ? sgUltPickOf(sgUiUltRaw(skillsSnapshot), gid) : null;
}
function sgUiUltUnlocked(gid, lvs, skillsSnapshot, idx) {
  var snap = skillsSnapshot || uiSkillsPanelSnapshot();
  var pick = sgUiUltPick(snap, gid);
  var prg = sgUiUnlockProgress(snap);
  if (typeof sgUltOptionUnlockedBy !== 'function') return false;
  if (typeof idx === 'number') return sgUltOptionUnlockedBy(gid, idx, lvs, prg);
  if (pick) return sgUltOptionUnlockedBy(gid, pick.idx, lvs, prg);
  return (sgUltDefs(gid) || []).some(function (opt, i) { return sgUltOptionUnlockedBy(gid, i, lvs, prg); });
}
/* lockedOnly：懸停提示用——門檻已達成（已通行或 GM 解鎖）就不顯示，只在還沒解鎖時提示條件；
   升級面板的詳細區不傳，維持顯示「已通行第 N 層」。 */
function skillTowerUnlockHintHTML(row, skillsSnapshot, lockedOnly) {
  if (typeof demoSkillsUnlocked === 'function' && demoSkillsUnlocked()) return '';
  var floor = row && row.unlock && Number(row.unlock.tower);
  if (!(floor > 0)) return '';
  var prg = sgUiUnlockProgress(skillsSnapshot);
  var isSkillUnlock = !!((prg && prg.skillUnlock) || (typeof GM_TEST !== 'undefined' && GM_TEST && GM_TEST.skillUnlock));
  if (lockedOnly && (isSkillUnlock || (!!prg && Number(prg.towerHighest) >= floor))) return '';
  if (isSkillUnlock) {
    return '<div class="skill-tower-hint is-cleared">' + STR(1898, floor) + '</div>';
  }
  var cleared = !!prg && Number(prg.towerHighest) >= floor;
  return '<div class="skill-tower-hint' + (cleared ? ' is-cleared' : '') + '">' +
    (cleared ? STR(1899, floor) : STR(1900, floor)) + '</div>';
}
/* 終極進化【修羅亂舞】（雙刀亂舞，js/skills2.js）目前是否生效。
   主執行緒沒有 G，不能直接呼叫 skills2AsuraDualWield（那支讀 G，在這裡永遠回 false），
   因此以面板快照重算，條件逐項對齊 Worker 端：
     ①選的是修羅亂舞 ②普通階全學習且選項門檻達標 ③雙刀亂舞裝配在技能列上。 */
function uiAsuraDualWield() {
  var sk = uiSkillsPanelSnapshot();
  var pick = sgUiUltPick(sk, 'dualdance');
  if (!pick || pick.id !== 'asuraDance') return false;
  if (!sgUiUltUnlocked('dualdance', sgUiLevels(sk, 'dualdance'), sk, pick.idx)) return false;
  return skillViewLoadout(sk).indexOf(SG_PREFIX + 'dualdance') >= 0;
}
/* 這個格位是不是終極進化那一格。 */
function sgUiIsUltSlot(gid, slot) {
  return (typeof sgIsUltSlot === 'function') && sgIsUltSlot(gid, slot);
}

/* 這一階能不能投資：前一階至少 Lv.1，加上配置的轉生／等級／塔層門檻。
   未解鎖時 sgUiLevels 已經把該階算成 Lv.0，仍需在這裡阻擋尚未解鎖的第一階投資。
   終極進化另要求普通階全學習及各選項自己的門檻。 */
function sgStageUnlocked(gid, lvs, tierIndex, skillsSnapshot) {
  var g = (typeof SKILLS2 !== 'undefined') ? SKILLS2[gid] : null;
  if (sgUiIsUltSlot(gid, tierIndex)) return sgUiUltUnlocked(gid, lvs, skillsSnapshot);
  var tier = g && g.tiers[tierIndex];
  var prg = sgUiUnlockProgress(skillsSnapshot);
  if (tier && prg && typeof sgTierUnlockedBy === 'function' &&
      !sgTierUnlockedBy(tier.unlock, prg.level, prg.reinc, prg.towerHighest)) return false;
  return tierIndex === 0 || !!(lvs && lvs[tierIndex - 1] >= 1);
}
/* 未解鎖的原因：門檻沒到就報門檻，否則就是前一階還沒投資。 */
function sgStageLockReason(gid, tierIndex, skillsSnapshot) {
  var g = (typeof SKILLS2 !== 'undefined') ? SKILLS2[gid] : null;
  if (sgUiIsUltSlot(gid, tierIndex)) {
    var lvs = sgUiLevels(skillsSnapshot, gid);
    if (sgUltUnlockedBy(gid, lvs)) {
      var pick = sgUiUltPick(skillsSnapshot, gid);
      return pick ? sgUnlockMessage(pick.def.unlock, sgUiUnlockProgress(skillsSnapshot)) : STR(762);
    }
    return STR(763, (g ? g.tiers.length : 7));
  }
  var tier = g && g.tiers[tierIndex];
  var prg = sgUiUnlockProgress(skillsSnapshot);
  if (tier && tier.unlock && prg && typeof sgTierUnlockedBy === 'function' &&
      !sgTierUnlockedBy(tier.unlock, prg.level, prg.reinc, prg.towerHighest)) {
    return sgUnlockMessage(tier.unlock, prg);
  }
  return STR(764);
}

function isGMHost() {
  var loc = (typeof window !== 'undefined' && window.location) ||
    (typeof location !== 'undefined' && location);
  var host = loc && loc.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/* ---- 技能頁：技能瀏覽器（2026-10 照設計稿改版，取代逐列方格與群組升級彈窗） ----
   左：技能群組清單（可依元素篩選）；右：選中群組的「進化之路」——7 階由上而下以菱形節點
   串連，已投資的段落點亮，第 8 階終極進化畫成三岔。點某一階就地展開說明與操作。
   所有按鈕沿用既有的 data-skill2-*／data-skill-equip 屬性，指令與確認流程完全不變。 */
/* focus：同一時間只展開一段說明——'tier'＝展開 tier 那一階，'ult'＝展開超神選項 ultFocus（各階收起），
   這樣最長的階說明加最長的超神說明不會同時出現，整頁不必捲動就讀得完。 */
UI.sgBrowse = { gid: null, tier: null, filter: 'all', ultFocus: null, focus: 'tier' };

var SGB_ELEM_COLORS = {
  phys: '#d6cfbf', fire: '#f08040', earth: '#c9a060', lightning: '#ecd050',
  ice: '#6ec8ec', wind: '#78dca6', poison: '#8fd46b', light: '#f5df8a', dark: '#b48ae8'
};

function sgbElemOf(gid) {
  var g = SKILLS2[gid];
  return (g && g.elem) || 'phys';
}

function sgbTierMax() {
  return (typeof SG_TIER_MAX_LV === 'number') ? SG_TIER_MAX_LV : 10;
}

function sgbHasUlt(gid) {
  var g = SKILLS2[gid];
  return !!g && (typeof sgSlotCount === 'function') && sgSlotCount(gid) > g.tiers.length;
}

/* 群組總等級（各階＋終極進化）與上限 */
function sgbTotals(gid, lvs, skillsSnapshot) {
  var hasUlt = sgbHasUlt(gid);
  var pick = hasUlt ? sgUiUltPick(skillsSnapshot, gid) : null;
  var slots = SKILLS2[gid].tiers.length + (hasUlt ? 1 : 0);
  return { total: sgUiTotalLevel(lvs) + (pick ? pick.lv : 0), max: slots * sgbTierMax(), pick: pick };
}

/* 預設展開最高已學普通階；未學過的群組從第 1 階開始。 */
function sgbDefaultTier(gid, lvs) {
  var g = SKILLS2[gid];
  for (var i = g.tiers.length - 1; i >= 0; i--) {
    if ((lvs[i] || 0) > 0) return i;
  }
  return 0;
}

function sgbSelectGroup(gid, skillsSnapshot) {
  var lvs = sgUiLevels(skillsSnapshot, gid) || [];
  var pick = sgUiUltPick(skillsSnapshot, gid);
  var activePick = pick && sgUiUltUnlocked(gid, lvs, skillsSnapshot);
  UI.sgBrowse.gid = gid;
  UI.sgBrowse.tier = sgbDefaultTier(gid, lvs);
  UI.sgBrowse.ultFocus = activePick ? pick.idx : null;
  UI.sgBrowse.focus = activePick ? 'ult' : 'tier';
}

/* 目前選中的群組：沒選過或被篩選掉時，依序挑技能列上的第一個、已學會的第一個、清單第一個 */
function sgbResolveGroup(skillsSnapshot, ids) {
  var cur = UI.sgBrowse.gid;
  if (cur && ids.indexOf(cur) >= 0) return cur;
  var lo = skillViewLoadout(skillsSnapshot);
  for (var i = 0; i < lo.length; i++) {
    var gid = sgGroupIdOf(lo[i]);
    if (gid && ids.indexOf(gid) >= 0) return gid;
  }
  for (var j = 0; j < ids.length; j++) {
    if (sgUiTotalLevel(sgUiLevels(skillsSnapshot, ids[j])) > 0) return ids[j];
  }
  return ids[0] || null;
}

/* 篩選依傷害類型分三類：全部／物理／魔法（元素色只留在各技能的圖示框） */
var SGB_FILTERS = [
  { id: 'all', label: STR(110), color: '#a39d90' },
  { id: 'phys', label: STR(40), color: '#d6cfbf' },
  { id: 'magic', label: STR(12), color: '#8ec5ff' }
];

function sgbCategoryOf(gid) {
  var g = SKILLS2[gid];
  return g && g.dmgType === 'magic' ? 'magic' : 'phys';
}

function sgbFilterChipsHTML() {
  var h = '';
  SGB_FILTERS.forEach(function (c) {
    var on = UI.sgBrowse.filter === c.id;
    h += '<button type="button" class="sgb-chip' + (on ? ' is-on' : '') + '" data-sgb-filter="' + c.id + '" aria-pressed="' + on + '">' +
      '<span class="sgb-chip-dot" style="background:' + c.color + '"></span>' + c.label + '</button>';
  });
  return h;
}

function sgbListItemHTML(gid, skillsSnapshot, loadout, selected) {
  var g = SKILLS2[gid];
  var lvs = sgUiLevels(skillsSnapshot, gid) || [];
  var color = SGB_ELEM_COLORS[sgbElemOf(gid)] || '#c9c3b5';
  var groupLocked = !sgStageUnlocked(gid, lvs, 0, skillsSnapshot) && !(lvs[0] > 0);
  var equipped = loadout.indexOf('sg:' + gid) >= 0;
  var t = sgbTotals(gid, lvs, skillsSnapshot);
  var tierMax = sgbTierMax();
  var pips = '';
  for (var i = 0; i < g.tiers.length; i++) {
    var lv = lvs[i] || 0;
    var cls = lv >= tierMax ? ' is-max' : (lv > 0 ? ' is-part' : (sgStageUnlocked(gid, lvs, i, skillsSnapshot) ? '' : ' is-locked'));
    pips += '<span class="sgb-pip' + cls + '" style="--pct:' + Math.round(lv / tierMax * 100) + '%"></span>';
  }
  if (sgbHasUlt(gid)) pips += '<span class="sgb-pip-ult' + (t.pick ? ' is-on' : '') + '"></span>';
  var tag = groupLocked
    ? (g.tiers[0].unlock ? esc(sgUnlockMessage(g.tiers[0].unlock, sgUiUnlockProgress(skillsSnapshot), 765)) : STR(156))
    : (equipped ? STR(766) : '');
  return '<button type="button" class="sgb-item' + (selected ? ' is-sel' : '') + (groupLocked ? ' is-locked' : '') +
    (equipped && !groupLocked ? ' is-eq' : '') +
    '" data-sgb-group="' + gid + '" aria-pressed="' + selected + '" style="--elem:' + color + '">' +
    '<span class="sgb-item-icon" aria-hidden="true">' + skillIconHTML(gid, g.emoji) + '</span>' +
    '<span class="sgb-item-main">' +
    '<span class="sgb-item-top"><b>' + esc(g.name) + '</b>' +
    (tag ? '<span class="sgb-item-tag' + (equipped && !groupLocked ? ' is-eq' : '') + '">' + tag + '</span>' : '') + '</span>' +
    '<span class="sgb-item-pips">' + pips + '<span class="sgb-item-total">' + t.total + '/' + t.max + '</span></span>' +
    '</span></button>';
}

/* 「下一級」只佔一行（超出以…省略，滑鼠提示看全文），保證上方 3 行說明加操作鈕不必捲動就看得到 */
function sgbNextLineHTML(text) {
  return '<div class="sgb-next" data-tip="' + esc(STR(168, text)) + '">' + STR(168, text) + '</div>';
}

/* 標頭的耗魔／冷卻：主動型被動顯示每次反擊的耗魔（以選中的階為準），其餘顯示當前最高階技能的耗魔與冷卻 */
function sgbMetaText(gid, tierIdx, skillsSnapshot) {
  var g = SKILLS2[gid];
  if (!g) return '';
  var isPassiveGroup = (typeof skills2IsPassive === 'function') && skills2IsPassive(gid);
  if (isPassiveGroup) {
    var tierMp = (typeof skills2TierTriggerMp === 'function') ? skills2TierTriggerMp(gid, tierIdx, sgUiUnlockProgress(skillsSnapshot)) : 0;
    return STR(768, (tierMp > 0 ? '　' + STR(767, tierMp, (tierIdx >= 5 ? STR(769, tierMp) : '')) : ''));
  }
  var lvs = (typeof sgUiLevels === 'function' && skillsSnapshot) ? sgUiLevels(skillsSnapshot, gid) : null;
  var ultRaw = (typeof sgUiUltRaw === 'function' && skillsSnapshot) ? sgUiUltRaw(skillsSnapshot) : null;
  var cost = (typeof skills2ManaCost === 'function') ? skills2ManaCost(gid, lvs, ultRaw, sgUiUnlockProgress(skillsSnapshot)) : 0;
  if (cost <= 0 && typeof skills2TierManaCost === 'function') {
    var fallbackTier = (typeof tierIdx === 'number' && tierIdx >= 0) ? tierIdx : 0;
    cost = skills2TierManaCost(gid, fallbackTier, null, sgUiUnlockProgress(skillsSnapshot));
  }
  return '🔵 ' + cost + ' MP　⏱️ ' + g.cd + 's';
}

/* 未解鎖階段在列上顯示的短門檻（完整原因在展開後的說明） */
function sgStageLockShort(gid, tierIndex, skillsSnapshot) {
  var g = SKILLS2[gid];
  var tier = g && g.tiers[tierIndex];
  var prg = sgUiUnlockProgress(skillsSnapshot);
  if (tier && tier.unlock && prg && typeof sgTierUnlockedBy === 'function' &&
      !sgTierUnlockedBy(tier.unlock, prg.level, prg.reinc, prg.towerHighest)) {
    return sgUnlockMessage(tier.unlock, prg, 765);
  }
  return STR(770, tierIndex);
}

function sgbAvailablePoints(skillsSnapshot) {
  return Number(skillsSnapshot && skillsSnapshot.skills2 && skillsSnapshot.skills2.points && skillsSnapshot.skills2.points.available) || 0;
}
function sgbUpgradeTip(cost, points) {
  return esc(STR(2135, fmt(cost), points) + (points < 1 ? '\n' + STR(2134) : ''));
}
function sgbTierRowHTML(gid, i, lvs, skillsSnapshot, gold, pendingAttrs, hasUltPick) {
  var g = SKILLS2[gid];
  var points = sgbAvailablePoints(skillsSnapshot);
  var tier = g.tiers[i];
  var tierMax = sgbTierMax();
  var lv = lvs[i] || 0;
  var locked = !sgStageUnlocked(gid, lvs, i, skillsSnapshot);
  var atCap = lv >= tierMax;
  var last = i === g.tiers.length - 1;
  var upLit = i > 0 && (lvs[i - 1] || 0) > 0 && lv > 0;
  var downLit = last ? (lv > 0 && hasUltPick && sgUiUltUnlocked(gid, lvs, skillsSnapshot)) : (lv > 0 && (lvs[i + 1] || 0) > 0);
  var state = locked && lv === 0 ? 'locked' : (atCap ? 'max' : (lv > 0 ? 'part' : 'zero'));
  var selected = UI.sgBrowse.focus !== 'ult' && UI.sgBrowse.tier === i;
  var h = '<div class="sgb-tier sgb-tier-' + state + (selected ? ' is-sel' : '') + '"><div class="sgb-rail" aria-hidden="true">' + (i > 0 ? '<span class="sgb-line sgb-line-up' + (upLit ? ' is-lit' : '') + '"></span>' : '') + (last && !sgbHasUlt(gid) ? '' : '<span class="sgb-line sgb-line-down' + (downLit ? ' is-lit' : '') + '"></span>') + '<span class="sgb-node"></span></div><div class="sgb-tier-body"><button type="button" class="sgb-tier-row" data-sgb-tier="' + i + '" aria-expanded="' + selected + '">' + STR(2094, (i + 1)) + '<span class="sgb-tier-name">' + esc(tier.name) + '</span><span class="sgb-tier-lv">' + (state === 'locked' ? esc(sgStageLockShort(gid, i, skillsSnapshot)) : 'Lv.' + lv + ' / ' + tierMax) + '</span><span class="sgb-tier-bar"><span style="width:' + Math.round(lv / tierMax * 100) + '%"></span></span></button>';
  if (selected) {
    var cost = (typeof skills2UpgradeCost === 'function') ? skills2UpgradeCost(gid, i, lv) : 0;
    h += '<div class="sgb-tier-detail">' +
      '<div class="sgb-desc">' + describeSkill2Tier(gid, i, Math.max(1, lv)) + '</div>' +
      (!locked && !atCap && lv > 0 ? sgbNextLineHTML(describeSkill2Tier(gid, i, lv + 1)) : '') +
      (locked ? '<div class="sgb-lock">' + STR(772, esc(sgStageLockReason(gid, i, skillsSnapshot))) + '</div>' : '') +
      '<div class="sgb-actions">';
    if (!locked && !atCap) {
      h += '<button class="btn sgb-btn-primary" data-skill2-learn="' + gid + ':' + i + '" data-tip="' + sgbUpgradeTip(cost, points) + '"' + pendingAttrs + (gold < cost || points < 1 ? ' disabled' : '') + '>' + STR(774, (lv === 0 ? STR(775) : STR(166)), fmt(cost)) + '</button>';
      h += '<button class="btn" data-skill2-max="' + gid + ':' + i + '" data-tip="' + esc(STR(2136, points)) + '"' + pendingAttrs + (gold < cost || points < 1 ? ' disabled' : '') + '>' + STR(777) + '</button>';
    } else if (atCap) {
      h += STR(778);
    }
    // 所有階段均可退回未學習的零級。
    var canDowngrade = lv > 0;
    if (canDowngrade) {
      h += '<button class="btn sgb-btn-quiet" data-skill2-downgrade="' + gid + ':' + i + '" data-tip="' + STR(2140) + '"' + pendingAttrs + '>' + STR(165) + '</button>';
    }
    // 即使普通階已歸零，仍可重置以清除殘留的超神投資。
    if (canDowngrade || (i === 0 && hasUltPick)) {
      h += '<button class="btn sgb-btn-quiet sgb-btn-danger" data-skill2-delete="' + gid + ':' + i + '" data-tip="' + STR(2141) + '"' + pendingAttrs + '>' + STR(781) + '</button>';
    }
    h += '</div></div>';
  }
  return h + '</div></div>';
}

function sgbUltHTML(gid, lvs, skillsSnapshot, gold, pendingAttrs) {
  var g = SKILLS2[gid];
  var points = sgbAvailablePoints(skillsSnapshot);
  var list = sgUltDefs(gid) || [];
  var pick = sgUiUltPick(skillsSnapshot, gid);
  var baseUnlocked = sgUltUnlockedBy(gid, lvs);
  var activePick = !!pick && sgUiUltUnlocked(gid, lvs, skillsSnapshot, pick.idx);
  var tierMax = sgbTierMax();
  var f = (typeof UI.sgBrowse.ultFocus === 'number' && list[UI.sgBrowse.ultFocus]) ? UI.sgBrowse.ultFocus : (pick ? pick.idx : 0);
  var unlocked = sgUiUltUnlocked(gid, lvs, skillsSnapshot, f);
  var ultOpen = UI.sgBrowse.focus === 'ult';
  var h = '<div class="sgb-ult"><div class="sgb-ult-head"><span class="sgb-rail" aria-hidden="true"><span class="sgb-line sgb-line-full' + (activePick ? ' is-lit' : '') + '"></span></span>' + STR(782, (g.tiers.length + 1)) + '</div>';
  // 分岔：橫線從節點欄接到被選中的那一張卡，三張卡各自往上接一小段
  var litTo = pick ? ((2 * pick.idx + 1) / (2 * list.length) * 100) : 0;
  h += '<div class="sgb-fork" aria-hidden="true"><span class="sgb-fork-bar"></span>' +
    (activePick ? '<span class="sgb-fork-bar is-lit" style="width:calc(' + litTo.toFixed(2) + '% - 20px)"></span>' : '') + '</div>';
  h += '<div class="sgb-ult-cards" style="--n:' + list.length + '">';
  for (var j = 0; j < list.length; j++) {
    var chosen = !!pick && pick.idx === j;
    var optionUnlocked = sgUiUltUnlocked(gid, lvs, skillsSnapshot, j);
    var status = !optionUnlocked && !chosen ? STR(783) : (chosen ? (optionUnlocked ? STR(784) : STR(785)) + ' · Lv.' + pick.lv + ' / ' + tierMax : (pick ? STR(786) : STR(787)));
    h += '<button type="button" class="sgb-ult-card' + (chosen && optionUnlocked ? ' is-chosen' : '') + (ultOpen && f === j ? ' is-focus' : '') +
      (pick && !chosen ? ' is-other' : '') + '" data-sgb-ult="' + j + '" data-sk="sg:' + gid + ':' + SG_ULT_SLOT + '" aria-pressed="' + (ultOpen && f === j) + '">' +
      '<b>' + esc(list[j].name) + '</b><span>' + status + '</span></button>';
  }
  h += '</div>';
  if (!ultOpen) return h + '</div>';   // 超神說明收起（正在看某一階）

  var fChosen = !!pick && pick.idx === f;
  var isPassiveGroup = (typeof skills2IsPassive === 'function') && skills2IsPassive(gid);
  h += '<div class="sgb-tier-detail sgb-ult-detail">' +
    '<div class="sgb-ult-name">' + esc(list[f] ? list[f].name : '') +
    (fChosen && (!isPassiveGroup || gid === 'counter')
      ? '<span class="sgb-ult-mp">🔵 ' + skills2TierManaCost(gid, 0, pick.id, sgUiUnlockProgress(skillsSnapshot)) + (gid === 'counter' ? ' ' + STR(788) : ' ' + STR(789)) + '</span>' : '') +
    '</div>' +
    '<div class="sgb-desc">' + describeSkill2Ult(gid, f, fChosen ? pick.lv : 1) + '</div>';
  if (fChosen && unlocked && pick.lv < tierMax) {
    h += sgbNextLineHTML(describeSkill2Ult(gid, f, pick.lv + 1));
  }
  h += '<div class="sgb-actions">';
  if (!baseUnlocked) {
    var learned = 0;
    for (var mi = 0; mi < g.tiers.length; mi++) if ((lvs[mi] || 0) >= 1) learned++;
    h += STR(790, g.tiers.length, learned, g.tiers.length);
  } else if (!unlocked) {
    h += '<span class="sgb-lock">🔒 ' + esc(sgUnlockMessage(list[f].unlock, sgUiUnlockProgress(skillsSnapshot), 686)) + '</span>';
  } else if (!pick) {
    var pickCost = (typeof skills2UltCost === 'function') ? skills2UltCost(gid, f, 0) : 0;
    h += '<button class="btn sgb-btn-primary" data-skill2-ultpick="' + gid + ':' + f + '"' + pendingAttrs + (gold < pickCost || points < 1 ? ' disabled' : '') + ' data-tip="' + esc(STR(2137, fmt(pickCost), points)) + '">' + STR(793, esc(list[f].name), fmt(pickCost)) + '</button>';
  } else if (fChosen) {
    if (pick.lv < tierMax) {
      var upCost = (typeof skills2UltCost === 'function') ? skills2UltCost(gid, pick.idx, pick.lv) : 0;
      h += '<button class="btn sgb-btn-primary" data-skill2-learn="' + gid + ':' + SG_ULT_SLOT + '" data-tip="' + sgbUpgradeTip(upCost, points) + '"' + pendingAttrs + (gold < upCost || points < 1 ? ' disabled' : '') + '>' + STR(794, fmt(upCost)) + '</button>';
      h += '<button class="btn" data-skill2-max="' + gid + ':' + SG_ULT_SLOT + '" data-tip="' + esc(STR(2136, points)) + '"' + pendingAttrs + (gold < upCost || points < 1 ? ' disabled' : '') + '>' + STR(777) + '</button>';
    } else {
      h += STR(778);
    }
    h += '<button class="btn sgb-btn-quiet" data-skill2-downgrade="' + gid + ':' + SG_ULT_SLOT + '" data-tip="' + STR(2140) + '"' + pendingAttrs + '>' + STR(165) + '</button>';
    h += '<button class="btn sgb-btn-quiet sgb-btn-danger" data-skill2-delete="' + gid + ':' + SG_ULT_SLOT + '" data-tip="' + STR(2142) + '"' + pendingAttrs + '>' + STR(798) + '</button>';
  } else {
    var switchCost = skills2UltCost(gid, f, 0);
    var pointView = skillsSnapshot.skills2 && skillsSnapshot.skills2.points;
    var canSwitchPoints = pointView && points + pick.lv >= 1;
    h += '<button class="btn sgb-btn-primary" data-skill2-ultswitch="' + gid + ':' + f + '"' + pendingAttrs + (gold < switchCost || !canSwitchPoints ? ' disabled' : '') + ' data-tip="' + esc(STR(2138, switchCost.toLocaleString('en-US'), pick.lv)) + '">' + STR(800, fmt(switchCost)) + '</button>';
  }
  return h + '</div>' + skillTowerUnlockHintHTML(list[f], skillsSnapshot) + '</div></div>';
}

function sgbDetailHTML(gid, skillsSnapshot, headerSnapshot) {
  var g = SKILLS2[gid];
  var lvs = sgUiLevels(skillsSnapshot, gid) || [];
  var ref = 'sg:' + gid;
  var gold = Number(headerSnapshot && headerSnapshot.player && headerSnapshot.player.gold) || 0;
  var pendingAttrs = pendingUiButtonAttributes(nodePendingKey(ref));
  var inLoadout = skillViewLoadout(skillsSnapshot).indexOf(ref) >= 0;
  var isPassiveGroup = (typeof skills2IsPassive === 'function') && skills2IsPassive(gid);
  var t = sgbTotals(gid, lvs, skillsSnapshot);
  var color = SGB_ELEM_COLORS[sgbElemOf(gid)] || '#c9c3b5';
  var elemInfo = (g.elem && typeof ELEM_INFO !== 'undefined' && ELEM_INFO[g.elem]) ? ELEM_INFO[g.elem] : null;
  if (typeof UI.sgBrowse.tier !== 'number' || UI.sgBrowse.tier < 0 || UI.sgBrowse.tier >= g.tiers.length) {
    sgbSelectGroup(gid, skillsSnapshot);
  }

  var tags = '<span class="skill-tag skill-tag-category">' + (g.dmgType === 'magic' ? STR(12) : STR(40)) + '</span>';
  if (elemInfo) tags += '<span class="skill-tag skill-tag-element skill-tag-' + g.elem + '">' + esc(STR(801, elemInfo.emoji + (elemInfo.short || elemInfo.name))) + '</span>';
  if (isPassiveGroup) tags += STR(802);

  var equipPendingAttrs = skillLoadoutButtonAttributes(nodePendingKey('skill:' + ref));
  var equipBtn;
  if (inLoadout) {
    equipBtn = '<button class="btn sgb-btn-quiet" data-skill-unequip="' + ref + '"' + equipPendingAttrs + '>' + STR(74) + '</button>';
  } else if (lvs[0] > 0) {
    equipBtn = '<button class="btn sgb-btn-primary" data-skill-equip="' + ref + '"' + equipPendingAttrs +
      (isPassiveGroup ? ' data-tip="' + STR(803) + '">' + STR(804) : STR(805)) + '</button>';
  } else {
    equipBtn = '<button class="btn" disabled data-tip="' + STR(806) + '">' + STR(807) + '</button>';
  }
  var maxBtn = isGMHost()
    ? '<button type="button" class="btn sgb-btn-quiet sgb-gm-max" data-sg-max-group="' + esc(gid) + '" data-tip="' + STR(808, esc(g.name)) + '">MAX</button>'
    : '';

  var metaText = sgbMetaText(gid, UI.sgBrowse.tier, skillsSnapshot);
  var h = '<div class="sgb-head" style="--elem:' + color + '"><span class="sgb-head-icon" aria-hidden="true">' + skillIconHTML(gid, g.emoji) + '</span><div class="sgb-head-main"><div class="sgb-head-title"><b>' + esc(g.name) + '</b><span>' + STR(809, t.total, t.max) + '</span></div><div class="sgb-head-meta"><span class="skill-tags">' + tags + '</span><span class="sgb-meta" data-tip="' + esc(metaText) + '">' + metaText + '</span></div></div><div class="sgb-head-actions">' + maxBtn + equipBtn + '</div></div>';

  h += '<div class="sgb-path">';
  for (var i = 0; i < g.tiers.length; i++) {
    h += sgbTierRowHTML(gid, i, lvs, skillsSnapshot, gold, pendingAttrs, !!t.pick);
  }
  h += '</div>';
  if (sgbHasUlt(gid)) h += sgbUltHTML(gid, lvs, skillsSnapshot, gold, pendingAttrs);
  return h;
}

/* 相鄰直線合為一條；分岔沿實際卡片中心接續，流光共用完整路徑的弧長。 */
function sgbPathGeometry(segments, fork) {
  var runs = [];
  segments.filter(function (s) { return s.lit; }).forEach(function (s) {
    var prev = runs[runs.length - 1];
    if (prev && Math.abs(prev.x - s.x) < .5 && Math.abs(prev.y2 - s.y1) <= 1) {
      prev.y2 = s.y2;
    } else {
      runs.push({ x: s.x, y1: s.y1, y2: s.y2 });
    }
  });
  var track = segments.length ? 'M ' + segments[0].x + ' ' + segments[0].y1 + ' V ' + segments[segments.length - 1].y2 : '';
  var chosen = fork && fork.branches.find(function (b) { return b.lit; });
  if (fork) {
    track += ' M ' + fork.x + ' ' + fork.y + ' H ' + fork.branches[fork.branches.length - 1].x;
    fork.branches.forEach(function (b) { track += ' M ' + b.x + ' ' + fork.y + ' V ' + b.y; });
  }
  var lit = runs.map(function (run) {
    var d = 'M ' + run.x + ' ' + run.y1 + ' V ' + run.y2;
    if (chosen && Math.abs(run.y2 - fork.y) <= 1) {
      d += ' V ' + fork.y + ' H ' + chosen.x + ' V ' + chosen.y;
    }
    return d;
  }).join(' ');
  return { track: track, lit: lit };
}

/* 逐像素疊合透明度，讓白光沿弧長漸淡，過轉角也不切換漸層方向或擴張線寬。 */
function sgbFlowMarkup(d) {
  var h = '';
  for (var n = 32; n >= 1; n--) {
    h += '<path class="sgb-path-flow" style="--sgb-dash-start:' + n + 'px;stroke-dasharray:' + n + ' ' + (120 - n) +
      ';stroke-opacity:' + (1 / n).toFixed(6) + '" d="' + d + '"/>';
  }
  return h;
}

function sgbSyncPath(detail) {
  var lines = Array.from(detail.querySelectorAll('.sgb-line'));
  if (!lines.length || !detail.clientWidth) return;
  var box = detail.getBoundingClientRect();
  var sx = box.width / detail.offsetWidth;
  var sy = box.height / detail.offsetHeight;
  if (!(sx > 0 && sy > 0)) return;
  function rect(el) {
    var r = el.getBoundingClientRect();
    return { x: (r.left - box.left + r.width / 2) / sx + detail.scrollLeft - detail.clientLeft,
      y: (r.top - box.top) / sy + detail.scrollTop - detail.clientTop, h: r.height / sy };
  }
  var segments = lines.map(function (el) {
    var r = rect(el);
    return { x: r.x, y1: r.y, y2: r.y + r.h, lit: el.classList.contains('is-lit') };
  });
  var bar = detail.querySelector('.sgb-fork-bar');
  var cards = Array.from(detail.querySelectorAll('.sgb-ult-card'));
  var fork = null;
  if (bar && cards.length) {
    var fr = rect(bar);
    fork = { x: segments[0].x, y: fr.y + fr.h / 2, branches: cards.map(function (card) {
      var r = rect(card);
      return { x: r.x, y: r.y, lit: card.classList.contains('is-chosen') };
    }) };
    // 縱線延伸到橫線中心；不留下兩個斜面端蓋交接的暗縫。
    segments[segments.length - 1].y2 = fork.y;
  }
  var paths = sgbPathGeometry(segments, fork);
  var svg = detail.querySelector('.sgb-path-ink');
  if (!svg) {
    svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'sgb-path-ink');
    svg.setAttribute('aria-hidden', 'true');
    detail.appendChild(svg);
  }
  var h = Math.ceil(Math.max.apply(null, segments.map(function (s) { return s.y2; }).concat(fork ? fork.branches.map(function (b) { return b.y; }) : [])) + 4);
  // 寬度交給 CSS（width:100%）即時跟著捲軸出現／消失；若在這裡補寬度，會慢一個影格而撐出橫向捲軸並反覆抖動。
  svg.setAttribute('height', h);
  var markup = '<path class="sgb-path-track" d="' + paths.track + '"/>';
  if (paths.lit) {
    ['edge', 'core', 'shine'].forEach(function (kind) {
      markup += '<path class="sgb-path-' + kind + '" d="' + paths.lit + '"/>';
    });
    markup += sgbFlowMarkup(paths.lit);
  }
  // 排版未變時保留動畫節點，避免快照更新或ResizeObserver重設動畫相位。
  if (svg._pathMarkup !== markup) {
    var flowMs = 3200;
    svg.style.setProperty('--sgb-flow-duration', flowMs + 'ms');
    svg.style.setProperty('--sgb-flow-delay', -(Date.now() % flowMs) + 'ms');
    svg.innerHTML = markup;
    svg._pathMarkup = markup;
  }
  detail.classList.add('has-path-ink');
}

function sgbSchedulePath(detail) {
  if (!detail._pathResize && typeof ResizeObserver === 'function') {
    detail._pathResize = new ResizeObserver(function () { sgbSchedulePath(detail); });
    detail._pathResize.observe(detail);
  }
  if (detail._pathFrame) return;
  detail._pathFrame = requestAnimationFrame(function () {
    detail._pathFrame = null;
    sgbSyncPath(detail);
  });
}

/* 技能瀏覽器：清單與詳情分開快取，金幣變動只會重繪詳情，清單的捲動位置不受影響 */
function renderSkillBrowser(treesBox, skillsSnapshot, headerSnapshot) {
  if (!treesBox.querySelector('.sgb')) {
    treesBox.innerHTML = '<div class="sgb">' +
      '<div class="sgb-list"><div class="sgb-chips" id="sgb-chips"></div><div class="sgb-items" id="sgb-items"></div></div>' +
      '<div class="sgb-detail" id="sgb-detail"></div></div>';
  }
  var all = Object.keys(SKILLS2);
  if (UI.sgBrowse.filter !== 'all' && !all.some(function (id) { return sgbCategoryOf(id) === UI.sgBrowse.filter; })) {
    UI.sgBrowse.filter = 'all';
  }
  var ids = all.filter(function (id) { return UI.sgBrowse.filter === 'all' || sgbCategoryOf(id) === UI.sgBrowse.filter; });
  var gid = sgbResolveGroup(skillsSnapshot, ids);
  if (gid !== UI.sgBrowse.gid) {
    if (gid) sgbSelectGroup(gid, skillsSnapshot);
    else UI.sgBrowse.gid = null;
  }
  var loadout = skillViewLoadout(skillsSnapshot);

  var chips = $id('sgb-chips');
  var chipsH = sgbFilterChipsHTML();
  if (chips._lastH !== chipsH) { chips.innerHTML = chipsH; chips._lastH = chipsH; }

  var items = $id('sgb-items');
  var itemsH = ids.map(function (id) { return sgbListItemHTML(id, skillsSnapshot, loadout, id === gid); }).join('');
  if (items._lastH !== itemsH) { items.innerHTML = itemsH; items._lastH = itemsH; }

  var detail = $id('sgb-detail');
  var detailH = gid ? sgbDetailHTML(gid, skillsSnapshot, headerSnapshot) : '<div class="hint">' + STR(810) + '</div>';
  var fightLocked = bossFightConfigLocked();
  if (detail._lastH !== detailH || detail._bossFightLocked !== fightLocked) {
    var oldTipAnchor = UI.tooltipAnchor && detail.contains(UI.tooltipAnchor) ? UI.tooltipAnchor : null;
    detail.innerHTML = detailH;
    detail._lastH = detailH;
    detail._bossFightLocked = fightLocked;
    sgbSchedulePath(detail);
    // 金幣等快照重建卡片後，僅接回游標仍停留的同一個終極選項。
    if (oldTipAnchor) {
      var hoveredUlt = detail.querySelector('[data-sgb-ult][data-sk]:hover');
      if (hoveredUlt && hoveredUlt.getAttribute('data-sk') === oldTipAnchor.getAttribute('data-sk') &&
        hoveredUlt.getAttribute('data-sgb-ult') === oldTipAnchor.getAttribute('data-sgb-ult')) {
        showSkillTooltip(hoveredUlt.getAttribute('data-sk'), hoveredUlt);
      } else hideTooltip();
    }
  }
  syncBossConfigControls();
}




/* 提示框定位（技能／新版技能群組共用）：優先顯示在圖示右側，貼邊時翻到左側/上方。 */
function positionSkTooltip(tip, anchorEl, placement) {
  var canvas = window.UiCanvas;
  var r = canvas ? canvas.rect(anchorEl) : anchorEl.getBoundingClientRect();
  canvas = canvas || { width: window.innerWidth, height: window.innerHeight };
  var tw = tip.offsetWidth, th = tip.offsetHeight;
  var x = r.right + 10, y = r.top;
  if (placement === 'stage-left' || (placement !== 'stage-right' && x + tw > canvas.width - 8)) x = r.left - tw - 10;
  if (placement === 'stage-left' || placement === 'stage-right') {
    y = r.bottom + 8;
    if (y + th > canvas.height - 8) y = r.top - th - 8;
  }
  x = Math.max(8, Math.min(x, canvas.width - tw - 8));
  if (y + th > canvas.height - 8) y = canvas.height - th - 8;
  if (y < 8) y = 8;
  tip.style.left = x + 'px';
  tip.style.top = y + 'px';
}

function showSkillTooltipHTML(tip, html, anchorEl) {
  if (!tip || !anchorEl) return;
  if (UI.tooltipAnchor === anchorEl && tip.style.display === 'block' && tip.innerHTML === html) return;
  UI.tooltipAnchor = anchorEl;
  setHtmlIfChanged(tip, html);
  tip.style.display = 'block';
  positionSkTooltip(tip, anchorEl);
}

function skill2UltOptionTooltipHTML(gid, idx, skillsSnapshot) {
  var opt = sgUltOption(gid, idx);
  if (!opt) return '';
  var pick = sgUiUltPick(skillsSnapshot, gid);
  var lv = pick && pick.idx === idx ? pick.lv : 1;
  var lvs = sgUiLevels(skillsSnapshot, gid);
  return '<div class="skt-name">🌟 ' + esc(opt.name) + '</div>' +
    '<div class="skt-desc">' + describeSkill2Ult(gid, idx, lv) + '</div>' +
    (!sgUiUltUnlocked(gid, lvs, skillsSnapshot, idx) ? '<div class="skt-lock">🔒 ' +
      esc(sgUltUnlockedBy(gid, lvs) ? sgUnlockMessage(opt.unlock, sgUiUnlockProgress(skillsSnapshot)) : STR(763, SKILLS2[gid].tiers.length)) + '</div>' : '') +
    skillTowerUnlockHintHTML(opt, skillsSnapshot, true);
}

/* ---- 技能懸停提示 ---- */
/* 戰鬥與技能裝配欄共用最高已取得且有效的階段；完整進化說明留在技能詳情。 */
function battleSkillGroupTooltipHTML(gid, levels, skillsSnapshot) {
  var group = SKILLS2[gid];
  if (!group) return '';
  var lvs = levels || [], totals = sgbTotals(gid, lvs, skillsSnapshot);
  var pick = totals.pick;
  var heading = '', description = '';
  if (pick && sgUiUltUnlocked(gid, lvs, skillsSnapshot)) {
    heading = STR(811, (group.tiers.length + 1), pick.def.name, pick.lv);
    description = describeSkill2Ult(gid, pick.idx, pick.lv);
  } else {
    for (var i = group.tiers.length - 1; i >= 0; i--) {
      if ((lvs[i] || 0) <= 0) continue;
      heading = STR(812, (i + 1), group.tiers[i].name, lvs[i]);
      description = describeSkill2Tier(gid, i, lvs[i]);
      break;
    }
  }
  /* 戰鬥區快捷列的提示：不放技能小圖標；名稱靠左、名稱旁顯示消耗法力。
     被動技能沒有施法消耗、不顯示；唯一例外是反擊——每次反擊要付一次法力，
     顯示的是基本反擊實際扣的那一份（超神優先、否則最高已學階段，與 sgCounterPayMp 同源）。 */
  var mpMark = '';
  if (typeof skills2IsPassive === 'function' && skills2IsPassive(gid)) {
    var passiveMp = (typeof skills2PassiveMinMp === 'function')
      ? skills2PassiveMinMp(gid, lvs, sgUiUltRaw(skillsSnapshot), sgUiUnlockProgress(skillsSnapshot)) : 0;
    if (passiveMp > 0) mpMark = '<span class="skt-mp">🔵 ' + passiveMp + ' ' + STR(788) + '</span>';
  } else {
    mpMark = '<span class="skt-mp">🔵 ' + skills2ManaCost(gid, lvs, sgUiUltRaw(skillsSnapshot), sgUiUnlockProgress(skillsSnapshot)) + ' MP</span>';
  }
  var html = '<div class="skt-name">' + STR(813, '', esc(group.name), totals.total, totals.max, mpMark) + '</div>';
  html += '<div class="skt-desc">' + (heading ? '<b>' + esc(heading) + '</b><br>' + description : STR(814)) + '</div>';
  return html + '<div class="skt-hint">' + STR(815) + '</div>' + (pick ? skillTowerUnlockHintHTML(pick.def, skillsSnapshot, true) : '');
}

function showSkillTooltip(ref, anchorEl) {
  var tip = $id('sk-tooltip');
  if (!tip) return;
  var skillsSnapshot = uiSkillsPanelSnapshot();
  var talentSnapshot = uiTalentPanelSnapshot();
  var headerSnapshot = uiHeaderPanelSnapshot();
  if (!skillsSnapshot || !talentSnapshot || !headerSnapshot) return;
  // 新版技能群組（data-sk="sg:<群組id>"）：群組標籤顯示整組；階段節點顯示單階。
  var sgTipGid = sgGroupIdOf(ref);
  if (sgTipGid !== null) {
    if (typeof SKILLS2 === 'undefined' || !SKILLS2[sgTipGid]) return;
    var sgG = SKILLS2[sgTipGid];
    var sgLvs = sgUiLevels(skillsSnapshot, sgTipGid);
    var sgTipTier = sgTierIndexOf(ref);
    if (anchorEl && anchorEl.hasAttribute && anchorEl.hasAttribute('data-sgb-ult')) {
      showSkillTooltipHTML(tip, skill2UltOptionTooltipHTML(sgTipGid, Number(anchorEl.getAttribute('data-sgb-ult')), skillsSnapshot), anchorEl);
      return;
    }
    if (sgTipTier === null && anchorEl && anchorEl.closest && anchorEl.closest('#battle-skill-bar, #skill-loadout')) {
      showSkillTooltipHTML(tip, battleSkillGroupTooltipHTML(sgTipGid, sgLvs, skillsSnapshot), anchorEl);
      return;
    }
    if (sgUiIsUltSlot(sgTipGid, sgTipTier)) {
      var sgUltPick = sgUiUltPick(skillsSnapshot, sgTipGid);
      var sgUltOk = sgUiUltUnlocked(sgTipGid, sgLvs, skillsSnapshot);
      var sgUltH = '<div class="skt-name">' + STR(817, esc(sgUltPick ? sgUltPick.def.name : STR(816)), (sgG.tiers.length + 1), (sgUltPick ? sgUltPick.lv : 0), SG_TIER_MAX_LV) + '</div>';
      sgUltH += '<div class="skt-meta">' + STR(818, esc(sgG.name), SG_TIER_MAX_LV) + '</div>';
      if (sgUltPick) {
        if (!skills2IsPassive(sgTipGid) || sgTipGid === 'counter') sgUltH += '<div class="skt-meta">🔵 ' + skills2TierManaCost(sgTipGid, 0, sgUltPick.id, sgUiUnlockProgress(skillsSnapshot)) + (sgTipGid === 'counter' ? ' ' + STR(788) : ' ' + STR(789)) + '</div>';
        sgUltH += '<div class="skt-desc">' + describeSkill2Ult(sgTipGid, sgUltPick.idx, sgUltPick.lv) + '</div>';
        if (!sgUltOk) sgUltH += '<div class="skt-lock skill-unlock-hint">' + STR(819) + '</div>';
      } else {
        var sgUltList = sgUltDefs(sgTipGid) || [];
        var sgUltParts = [];
        for (var sgUi = 0; sgUi < sgUltList.length; sgUi++) {
          sgUltParts.push('<div><b>' + esc(sgUltList[sgUi].name) + '</b>　' + describeSkill2Ult(sgTipGid, sgUi, 1) + skillTowerUnlockHintHTML(sgUltList[sgUi], skillsSnapshot, true) + '</div>');
        }
        sgUltH += '<div class="skt-desc sg-tier-list">' + sgUltParts.join('') + '</div>';
        if (!sgUltOk) sgUltH += '<div class="skt-lock skill-unlock-hint">🔒 ' + esc(sgStageLockReason(sgTipGid, sgTipTier, skillsSnapshot)) + '</div>';
      }
      sgUltH += '<div class="skt-hint">' + STR(820) + '</div>';
      if (sgUltPick) sgUltH += skillTowerUnlockHintHTML(sgUltPick.def, skillsSnapshot, true);
      showSkillTooltipHTML(tip, sgUltH, anchorEl);
      return;
    }
    if (sgTipTier !== null && sgTipTier >= 0 && sgTipTier < sgG.tiers.length) {
      var sgTier = sgG.tiers[sgTipTier];
      var sgLocked = !sgStageUnlocked(sgTipGid, sgLvs, sgTipTier, skillsSnapshot);
      var sgH = '<div class="skt-name">' + STR(821, skillIconHTML(sgTipGid, sgG.emoji), esc(sgTier.name), (sgTipTier + 1), (sgLvs[sgTipTier] || 0), SG_TIER_MAX_LV) + '</div>';
      var sgTipMp = (typeof skills2TierTriggerMp === 'function') ? skills2TierTriggerMp(sgTipGid, sgTipTier, sgUiUnlockProgress(skillsSnapshot)) : 0;
      sgH += '<div class="skt-meta">' + esc(sgG.name) + '　' +
        ((typeof skills2IsPassive === 'function' && skills2IsPassive(sgTipGid))
          ? (STR(822, (sgTipMp > 0 ? '　' + STR(767, sgTipMp, (sgTipTier >= 5 ? STR(769, sgTipMp) : '')) : '')))
          : '🔵 ' + skills2TierManaCost(sgTipGid, sgTipTier, null, sgUiUnlockProgress(skillsSnapshot)) + ' MP　⏱️ ' + sgG.cd + 's') + '</div>';
      sgH += '<div class="skt-desc">' + describeSkill2Tier(sgTipGid, sgTipTier, sgLvs[sgTipTier] || 0) + '</div>';
      if (sgLocked) sgH += '<div class="skt-lock skill-unlock-hint">🔒 ' + esc(sgStageLockReason(sgTipGid, sgTipTier, skillsSnapshot)) + '</div>';
      sgH += '<div class="skt-hint">' + STR(823) + '</div>' + skillTowerUnlockHintHTML(sgTier, skillsSnapshot, true);
      showSkillTooltipHTML(tip, sgH, anchorEl);
      return;
    }
    var sgH = '<div class="skt-name">' + STR(824, skillIconHTML(sgTipGid, sgG.emoji), esc(sgG.name), sgbTotals(sgTipGid, sgLvs, skillsSnapshot).total) + '</div>';
    // 反擊雖是被動，每次反擊要付法力：與戰鬥技能列提示同源顯示「N MP／次反擊」。
    var sgGroupPassiveMp = (typeof skills2PassiveMinMp === 'function')
      ? skills2PassiveMinMp(sgTipGid, sgLvs, sgUiUltRaw(skillsSnapshot), sgUiUnlockProgress(skillsSnapshot)) : 0;
    sgH += '<div class="skt-meta">' +
      ((typeof skills2IsPassive === 'function' && skills2IsPassive(sgTipGid))
        ? STR(825) + (sgGroupPassiveMp > 0 ? '　🔵 ' + sgGroupPassiveMp + ' ' + STR(788) : '') : '🔵 ' + skills2ManaCost(sgTipGid, sgLvs, sgUiUltRaw(skillsSnapshot), sgUiUnlockProgress(skillsSnapshot)) + ' MP　⏱️ ' + sgG.cd + 's') + '</div>';
    sgH += '<div class="skt-desc sg-tier-list">' + describeSkill2Group(sgTipGid, sgLvs, sgUiUltRaw(skillsSnapshot), sgUiUnlockProgress(skillsSnapshot)) + '</div>';
    sgH += '<div class="skt-hint">' + STR(815) + '</div>';
    var groupPick = sgUiUltPick(skillsSnapshot, sgTipGid);
    if (groupPick) sgH += skillTowerUnlockHintHTML(groupPick.def, skillsSnapshot, true);
    showSkillTooltipHTML(tip, sgH, anchorEl);
    return;
  }
}
function showTalentTooltip(ref, anchorEl) {
  var tip = $id('sk-tooltip');
  if (!tip || !anchorEl || typeof ref !== 'string') return;
  var def = talentDef(ref);
  if (!def) return;
  var snapshot = uiTalentPanelSnapshot();
  if (!snapshot) return;
  var id = ref;
  var lv = talentViewLevel(snapshot, id);
  var maxLv = TALENT_MAX_LEVEL;
  var turn = talentTurn(id);
  var displayLv = Math.max(1, lv);
  var title = STR(880, turn);
  var h = '<div class="skt-name"><span class="tlx-tip-icon">' + talentIconHTML(def) + '</span>' + esc(def.name) +
    ' <span class="dim-text">Lv.' + lv + '/' + maxLv + '｜' + title + '</span></div>';
  var base = talentLevelValue(def, displayLv);
  var current = talentDescriptionValue(def, displayLv, turn, snapshot);
  h += '<div class="skt-desc">' + talentEffectDescription(def, base) + '</div>';
  if (current > base) h += '<div class="skt-desc tlx-tip-bonus">' + talentEffectDescription(def, current - base) + '</div>';
  if (lv < maxLv) {
    // 下一級可能正好完成整轉，預覽也必須包含那次啟用的全滿倍率。
    var nextLevels = Object.assign({}, talentViewLevels(snapshot));
    nextLevels[id] = lv + 1;
    var nextSnapshot = { talents: { levels: nextLevels } };
    h += '<div class="skt-desc">' + STR(168, talentEffectDescription(def, talentDescriptionValue(def, lv + 1, turn, nextSnapshot))) + '</div>';
  }
  if (!talentViewUnlocked(snapshot, id)) h += '<div class="skt-lock">' + STR(881, turn) + '</div>';
  h += '<div class="skt-hint">' + (lv >= maxLv ? STR(848) : STR(882, fmtFull(talentUpgradeCost(id, lv + 1)), fmtFull(talentSoulCost(lv + 1)))) + '</div>';
  tip.innerHTML = h;
  tip.style.display = 'block';
  UI.tooltipAnchor = anchorEl;
  positionSkTooltip(tip, anchorEl);
}
function uiBuffBadgeRemain(anchorEl) {
  if (!anchorEl || !anchorEl.getAttribute) return 0;
  var wallUntil = Number(anchorEl.getAttribute('data-wall-until')) || 0;
  if (wallUntil > 0) return Math.max(0, (wallUntil - Date.now()) / 1000);
  var until = Number(anchorEl.getAttribute('data-snap-until')) || 0;
  var snapGt = Number(anchorEl.getAttribute('data-snap-gt')) || 0;
  return uiCountdownRemain(Math.max(0, until - snapGt), snapGt);
}
function getAnchorRemainText(anchorEl) {
  var remain = uiBuffBadgeRemain(anchorEl);
  if (remain <= 0) return '';
  return Math.max(0, remain).toFixed(1) + 's';
}

function statTooltipHTML(title, desc, remainText) {
  var remainHtml = remainText ? '<span class="skt-remain">' + esc(remainText) + '</span>' : '';
  return '<div class="skt-name"><span>' + title + '</span>' + remainHtml + '</div>' +
    '<div class="skt-desc">' + desc + '</div>';
}

function showStatTooltip(title, desc, anchorEl) {
  var tip = $id('sk-tooltip');
  if (!tip) return;
  var remainText = getAnchorRemainText(anchorEl);
  var h = statTooltipHTML(title, desc, remainText);
  /* 同一個錨點、同樣的內容、而且提示還開著 → 只是重複觸發，位置不必重算。

     定位要讀三次版面（錨點矩形 + 提示寬高），而這支被重複呼叫的次數遠超過玩家
     實際 hover 的次數：renderHeader 每個 tick（5 Hz）都會刷新開著的資源提示，
     資源數字又每 tick 變動、在游標底下重畫還會再觸發一次 mouseover。
     回報者機器上實測 30 秒內 222 次，佔掉全部強制版面讀取的 80%。 */
  if (UI.tooltipAnchor === anchorEl && tip.style.display === 'block' && tip.innerHTML === h) return;
  UI.tooltipAnchor = anchorEl;
  tip.innerHTML = h;
  tip.style.display = 'block';
  positionSkTooltip(tip, anchorEl, anchorEl.getAttribute('data-tip-placement'));
  if (remainText) {
    startBattleSkillBarAnimation();
  }
}
function showBuffTooltip(anchorEl) {
  var tip = $id('sk-tooltip');
  if (!tip || !anchorEl) return;
  UI.tooltipAnchor = anchorEl;
  tip.innerHTML = '<div class="skt-name">' + STR(826) + '</div>' +
    '<div class="skt-desc" style="text-align:left;">' + buffTooltipDesc() + '</div>';
  tip.style.display = 'block';
  positionSkTooltip(tip, anchorEl);
}
function showEnemyBuffTooltip(anchorEl) {
  var tip = $id('sk-tooltip');
  if (!tip || !anchorEl) return;
  UI.tooltipAnchor = anchorEl;
  tip.innerHTML = '<div class="skt-name">' + STR(641) + '</div>' +
    '<div class="skt-desc" style="text-align:left;">' + enemyBuffTooltipDesc(anchorEl) + '</div>';
  tip.style.display = 'block';
  positionSkTooltip(tip, anchorEl);
}
/* 資源提示要跟著數字更新，但**只更新內容、不重新定位**。

   這支由 renderHeader 呼叫，而 renderHeader 每個 tick 都跑（5 Hz）。原本它走完整的
   showStatTooltip，等於滑鼠停在資源圖示上時，提示每秒被重建並重新定位五次，
   每次定位讀三次版面。錨點是同一顆圖示、沒有移動，位置根本不需要重算；
   會變的只有數字。setHtmlIfChanged 讓數字沒變時連 DOM 都不寫。 */
function refreshOpenStatTooltip() {
  var tip = $id('sk-tooltip');
  var anchorEl = UI.tooltipAnchor;
  if (!tip || tip.style.display !== 'block') return;
  if (anchorEl && !document.documentElement.contains(anchorEl)) {
    try {
      var elUnder = document.elementFromPoint(_lastMouseX, _lastMouseY);
      var newAnchor = elUnder && elUnder.closest && elUnder.closest('.item-cell[data-id], .eq-slot.filled[data-id], .forge-slot.filled[data-forge-slot], [data-sk], [data-tip], [data-buff-tip], [data-enemy-buff-tip], #btn-enemy-tip, #btn-boss-tip, #btn-tower-result-boss-tip');
      if (newAnchor) {
        UI.tooltipAnchor = newAnchor;
        anchorEl = newAnchor;
        if (UI.hoveredItemTooltip) UI.hoveredItemTooltip.anchor = newAnchor;
      }
    } catch (_) {}
  }
  if (!anchorEl || !document.documentElement.contains(anchorEl)) {
    hideTooltip();
    return;
  }
  var modalParent = anchorEl.closest ? anchorEl.closest('.modal-overlay, .modal') : null;
  if (modalParent && modalParent.style.display === 'none') {
    hideTooltip();
    return;
  }
  if ((anchorEl.getAttribute && anchorEl.getAttribute('data-tt-title')) || (anchorEl.classList && anchorEl.classList.contains('res'))) {
    var remainText = getAnchorRemainText(anchorEl);
    setHtmlIfChanged(tip, statTooltipHTML(anchorEl.getAttribute('data-tt-title') || '',
      anchorEl.getAttribute('data-tt-desc') || '', remainText));
  }
}
function refreshOpenResourceTooltip() {
  refreshOpenStatTooltip();
}
function refreshBuffTooltip() {
  var tip = $id('sk-tooltip');
  var anchor = UI.tooltipAnchor;
  if (!tip || tip.style.display !== 'block' || !anchor || !document.documentElement.contains(anchor)) return;
  var descEl = tip.querySelector('.skt-desc');
  if (!descEl || !anchor.closest) return;
  if (anchor.closest('[data-buff-tip]')) descEl.innerHTML = buffTooltipDesc();
  else if (anchor.closest('[data-enemy-buff-tip]')) descEl.innerHTML = enemyBuffTooltipDesc(anchor);
}
function showItemTooltip(it, anchorEl, opts) {
  var tip = $id('sk-tooltip');
  if (!tip) return;
  UI.tooltipAnchor = anchorEl;
  if (it && anchorEl) {
    UI.hoveredItemTooltip = { id: it.id, anchor: anchorEl };
  }
  var compareItem = null;
  var tc = $id('toggle-compare');
  var tooltipSource = anchorEl && anchorEl.getAttribute('data-src');
  if (tc && tc.checked && (tooltipSource === 'inv' || tooltipSource === 'forgeinv')) {
    var tooltipInvSnapshot = uiInventoryPanelSnapshot();
    var cmpEq = tooltipInvSnapshot && tooltipInvSnapshot.viewEquipment
      ? tooltipInvSnapshot.viewEquipment
      : {};
    var key = uiEquipTargetSlotFromSnapshot(it, cmpEq);
    compareItem = cmpEq[key];
  }

  var tooltipHeaderSnapshot = uiHeaderPanelSnapshot();
  var tooltipPlayer = tooltipHeaderSnapshot && tooltipHeaderSnapshot.player;
  var tooltipEquipSnapshot = uiEquipPanelSnapshot();
  var tooltipInvEquipment = uiInventoryPanelSnapshot();
  var tooltipEquipment = tooltipEquipSnapshot ? equipViewEquipment(tooltipEquipSnapshot)
    : (tooltipInvEquipment && tooltipInvEquipment.viewEquipment);
  var detailHtml = itemDetailHTML(it, null, {
    equipment: tooltipEquipment,
    asuraOn: uiAsuraDualWield(),
    showAffixReroll: false,
    gold: tooltipPlayer && tooltipPlayer.gold,
    essence: tooltipPlayer && tooltipPlayer.essence
  });
  if (opts && opts.hint) {
    detailHtml += '<div class="skt-hint">' + opts.hint + '</div>';
  }

  var h = '';
  var twoHandShared = uiIsTwoHandSharedSlot(it, tooltipSource, anchorEl && anchorEl.getAttribute('data-slot'));
  var mainCard = '<div class="equip-detail-card' + itemDetailClass(it) +
    (twoHandShared ? ' twohand-shared' : '') + '" style="--item-frame-color:' + itemFrameColor(it.rarity) + '">' +
    (twoHandShared ? twoHandSharedBadgeHTML(true) : '') + detailHtml + '</div>';
  if (compareItem && compareItem.id !== it.id) {
    var compCard = '<div class="equip-detail-card' + itemDetailClass(compareItem) + '" style="--item-frame-color:' +
      itemFrameColor(compareItem.rarity) + '">' + itemDetailHTML(compareItem, null, {
      equipment: tooltipEquipment,
      asuraOn: uiAsuraDualWield(),
      isEquipped: true,
      showAffixReroll: false,
      gold: tooltipPlayer && tooltipPlayer.gold,
      essence: tooltipPlayer && tooltipPlayer.essence
    }) + '</div>';
    h = '<div class="equip-compare-container">' + mainCard + compCard + '</div>';
  } else {
    h = mainCard;
  }

  tip.innerHTML = h;
  tip.style.display = 'block';
  positionSkTooltip(tip, anchorEl);
}
function showEnemyTooltip(anchorEl) {
  var tip = $id('sk-tooltip');
  if (!tip || !anchorEl) return;
  if (anchorEl.id === 'btn-tower-floor-boss-tip') {
    showSkillTooltipHTML(tip, towerFloorBossTooltipHTML(Number(anchorEl.getAttribute('data-boss-floor')), uiTowerPanelSnapshot()), anchorEl);
    return;
  }
  UI.tooltipAnchor = anchorEl;

  var isBossTip = (anchorEl.id === 'btn-boss-tip' || anchorEl.id === 'btn-tower-result-boss-tip');
  var workerView = viewState() || {};
  var headerSnapshot = uiHeaderPanelSnapshot() || {};
  var mayUseTower = isBossTip || !!workerView.towerActive;
  var towerSnapshot = mayUseTower ? uiTowerPanelSnapshot() : null;
  var towerRuntime = towerSnapshot && towerSnapshot.runtime;
  var showBoss = isBossTip || towerViewActive(towerSnapshot);
  var m = null;
  if (showBoss) {
    m = towerRuntime && towerRuntime.boss;
  } else {
    var battleSnapshot = uiBattlePanelSnapshot() || {};
    var field = battleSnapshot.field || {};
    m = field.monster || (Array.isArray(field.monsters) ? field.monsters[0] : null);
    /* if (false) {
      var s = 1;
      var elite = isEliteStage(s);
      var base = monsterStatsFor(s, elite);
      var zn = uiCurrentZoneDef(uiHeaderPanelSnapshot());
      var mtype = (zn && zn.pool && zn.pool.length) ? zn.pool[0] : { name: '未知怪物', emoji: '👾' };
      var mAspd = base.aspd * zn.aspdMult;
      m = {
        name: (elite ? '菁英・' : '') + mtype.name, emoji: mtype.emoji,
        level: base.level,
        maxHp: base.hp * zn.hpMult, hp: base.hp * zn.hpMult,
        atk: base.atk * zn.atkMult,
        def: base.def * zn.defMult, mdef: base.mdef * zn.defMult,
        magic: !!mtype.magic,
        aspd: mAspd, dodge: base.dodge, hit: base.hit,
        elite: elite, isBoss: false,
        gold: base.gold * zn.rewardMult, xp: base.xp * zn.rewardMult,
        ctrlRes: 0, elem: mtype.elem, attr: mtype.attr || null
      };
    }
    */
  }

  if (!m) return;

  var title = showBoss ? (m.name || STR(644)) : STR(645);

  // 頂置區標籤：顯示敵人/地圖屬性標籤 (圖2)
  var zoneKey = (headerSnapshot.stage && headerSnapshot.stage.zone) || 'desert';
  var elemBadgeHtml = '';

  if (showBoss) {
    elemBadgeHtml = enemyBossElementBadgeHTML(m.attr || m.elem);
  } else {
    /* 以場景權重標籤作為唯一來源，保留目前敵人的屬性在第一個位置。
       舊邏輯先加入無百分比的 m.attr，再加入同屬性的加權標籤，會造成
       「暗屬性」與「暗屬性 (56.7%)」同時出現。 */
    var elemTags = zoneElementTagsList(zoneKey, Infinity);
    var currentAttr = m.attr || null;
    var tagList = [];
    elemTags.forEach(function (t) {
      if (t.attr === currentAttr) tagList.unshift(t);
      else tagList.push(t);
    });
    if (tagList.length > 0) {
      elemBadgeHtml = tagList.slice(0, 2).map(function (tag) {
        return '<span style="padding:1px 6px; font-size:12px; font-weight:normal; border-radius:4px; background:rgba(255,255,255,0.08); border:1px solid rgba(255,255,255,0.15); color:var(--text); margin-left:4px;">' + tag.label + '</span>';
      }).join('');
    }
  }

  var dropTip = enemyStatsTooltipHTML(m, title, elemBadgeHtml, showBoss);

  if (showBoss) {
    var floor = (towerRuntime && towerRuntime.floor) || 1;
    var rw = towerRewardFor(floor, false);
    var dustRate = bossDustRate(floor);
    var soulOriginRate = hellSoulOriginDropChance(floor);
    var ancientEssenceRate = ancientEssenceDropChanceForBoss(floor);
    var ticketRate = towerInvitationDropChance(floor, towerSnapshot && towerSnapshot.tower && towerSnapshot.tower.highest,
      typeof relicPct === 'function' ? relicPct('merchantTicketDrop') : 0);

    var rewardLines = [];
    rewardLines.push(STR(106, fmt(m.xp)));
    towerEquipDropRows(floor).forEach(function (row) {
      rewardLines.push('⚔️ <span style="color:' + row.color + '; font-weight:bold;">' + esc(row.name) + '</span> <span style="color:var(--dim)">(' + esc(row.rate) + ')</span>');
    });
    towerGemDropTexts(floor).forEach(function (txt) { rewardLines.push('💎 ' + STR(1866) + ' ' + txt); });
    rewardLines.push(STR(652, rw.essence, ''));
    if (dustRate > 0) rewardLines.push(divineStoneTextHTML(STR(653, fmt1(dustRate))));
    if (soulOriginRate > 0) rewardLines.push(divineStoneTextHTML(STR(654, fmt1(soulOriginRate))));
    if (ancientEssenceRate > 0) rewardLines.push(STR(655, fmt1(ancientEssenceRate)));
    if (ticketRate > 0) rewardLines.push('🎟 ' + STR(2447) + ' ' + STR(2448, Number(ticketRate.toPrecision(12))));

    dropTip += '<div class="skt-name" style="margin:8px 0 6px;">' + STR(656) + '</div>' +
      '<div class="skt-desc" style="text-align:left;">' +
      rewardLines.join('<br>') + '</div>';
  } else {
    var zoneKey = (headerSnapshot.stage && headerSnapshot.stage.zone) || 'desert';
    var stage = (headerSnapshot.stage && headerSnapshot.stage.current) || 1;
    var zoneDrop = fieldMaterialConfigFor(zoneKey, stage);
    var rates = fieldDropRatesFor(stage, m.level, zoneKey);
    var equipStrs = [];
    for (var r = rates.length - 1; r >= 0; r--) {
      if (!rates[r]) continue;
      var rate = rates[r];
      var rateStr = rate + '%';
      equipStrs.push('⚔️ <span style="color:' + RARITIES[r].color + '; font-weight:bold;">' + STR(45, RARITIES[r].name) + '</span> <span style="color:var(--dim)">(' + rateStr + ')</span>');
    }

    var dustLine = '';
    var dustRate = Number(zoneDrop.dustRate || 0);
    if (dustRate > 0) dustLine = divineStoneTextHTML(STR(658, fmt1(dustRate)));

    if (equipStrs.length || dustLine) {
      dropTip += '<div class="skt-name" style="margin:8px 0 6px;">' + STR(656) + '</div><div class="skt-desc" style="text-align:left;">' + STR(659, fmt(m.gold), fmt(m.xp), (dustLine ? dustLine + (equipStrs.length ? '<br>' : '') : ''), equipStrs.join('<br>')) + '</div>';
    }
  }

  tip.innerHTML = dropTip;
  tip.style.display = 'block';
  positionSkTooltip(tip, anchorEl);
}

function enemyBossElementBadgeHTML(attr) {
  var info = ELEM_INFO[attr];
  if (!info) return '';
  var emoji = attr === 'poison' ? '🟢' : (attr === 'dark' ? '🟣' : info.emoji);
  var shortName = info.short || info.name;
  return '<span style="padding:1px 6px; font-size:12px; font-weight:normal; border-radius:4px; background:rgba(255,255,255,0.08); border:1px solid rgba(255,255,255,0.15); color:var(--text);">' + STR(157, emoji, shortName) + '</span>';
}

function enemyStatsTooltipHTML(m, title, elemBadgeHtml, isTowerBoss) {
  var hit = m.hit == null ? 100 : m.hit;
  var hitText = isTowerBoss ? Number(hit).toFixed(2) : hit;
  var dodgeText = Number(m.dodge || 0).toFixed(2);
  var mdef = m.mdef == null ? m.def * 0.75 : m.mdef;
  return '<div class="skt-name" style="margin-bottom:6px;"><span>【' + esc(title) + '】</span>' +
    (elemBadgeHtml ? '<div style="display:flex; align-items:center;">' + elemBadgeHtml + '</div>' : '') +
    '</div><div class="skt-desc" style="text-align:left;">' +
    STR(646, STR(m.magic ? 647 : 648), fmt(m.maxHp), fmt(m.atk), fmt(m.def), fmt(mdef), fmt1(m.aspd), hitText, dodgeText) + '</div>';
}

function towerFloorBossTooltipHTML(floor, snapshot) {
  var bd = towerBossOf(floor);
  var runtime = snapshot && snapshot.runtime;
  var liveBoss = towerViewActive(snapshot) && runtime && runtime.floor === floor && runtime.boss;
  var m = liveBoss, ids;
  if (liveBoss) {
    ids = liveBoss.affixes || [];
  } else {
    var powerBonus = Math.floor(talentThreatTotal(talentViewLevels(uiTalentPanelSnapshot())) / 10);
    var stats = bossStatsFor(floor, powerBonus);
    m = Object.assign({ maxHp: stats.hp, magic: !!bd.elem, attr: bd.attr || bd.elem,
      aspd: npcCombatProfile(bd, { aspd: 1 }, null, 'tower_boss').aspd }, stats);
    // 開戰前只列配置可確定的技能，隨機技能由當場快照提供。
    ids = (bd.skills && bd.skills.ex || []).concat(bskFixedOptions(floor).map(function (option) { return bskIdOf(option.ult.id); }));
  }
  var skills = Array.from(new Set(ids)).map(eliteAffixDef).filter(Boolean).map(function (skill) {
    return '<span>' + esc((skill.emoji || '') + ' ' + skill.name) + '</span>';
  }).join('');
  return enemyStatsTooltipHTML(m, bd.name, enemyBossElementBadgeHTML(m.attr || m.elem), true) +
    (skills ? '<div class="skt-name" style="margin:8px 0 6px;">' + STR(41) + '</div><div class="skt-desc tower-boss-tip-skills">' + skills + '</div>' : '');
}

function hideTooltip() {
  var tip = $id('sk-tooltip');
  if (tip) tip.style.display = 'none';
  UI.tooltipAnchor = null;
  UI.tooltipOpenByClick = false;
}

function hideAffixPool() {
  var overlay = $id('affix-pool-overlay');
  if (!overlay) return;
  overlay.style.display = 'none';
  overlay.innerHTML = '';
  overlay.style.maxHeight = '';
  UI.affixPoolSource = null;
  UI.affixPoolAnchor = null;
  UI.affixPoolItemId = null;
}

function positionAffixPool(anchorEl) {
  var overlay = $id('affix-pool-overlay');
  if (!overlay || !anchorEl) return;
  var canvas = window.UiCanvas;
  var r = canvas.rect(anchorEl);
  var tw = overlay.offsetWidth;
  var x = r.right - tw;
  if (x < 8) x = r.left;
  if (x + tw > canvas.width - 8) x = canvas.width - tw - 8;
  if (x < 8) x = 8;

  var y = r.bottom + 8;
  var bottomMargin = 8;
  var spaceBelow = canvas.height - y - bottomMargin;
  var spaceAbove = r.top - 8 - 8;

  var maxH;
  if (spaceBelow < 120 && spaceAbove > spaceBelow) {
    maxH = Math.max(100, spaceAbove);
    overlay.style.maxHeight = maxH + 'px';
    y = Math.max(8, r.top - overlay.offsetHeight - 8);
  } else {
    maxH = Math.max(100, spaceBelow);
    if (y < 8) y = 8;
  }

  overlay.style.left = x + 'px';
  overlay.style.top = y + 'px';
  overlay.style.maxHeight = maxH + 'px';
}

function toggleAffixPool(anchorEl) {
  var overlay = $id('affix-pool-overlay');
  var source = anchorEl && anchorEl.nextElementSibling;
  if (!overlay || !source) return;
  if (UI.affixPoolSource === source && overlay.style.display !== 'none') {
    hideAffixPool();
    return;
  }
  overlay.innerHTML = source.innerHTML;
  overlay.style.maxHeight = '';
  overlay.style.display = 'block';
  UI.affixPoolSource = source;
  UI.affixPoolAnchor = anchorEl;
  UI.affixPoolItemId = UI.sel ? UI.sel.id : null;

  positionAffixPool(anchorEl);
}

/* ---- 寶石分頁 ---- */
/* ---- 寶石頁：左寶石庫（分類＋只看持有）、右工坊（合成／轉換／拆解／融合／商店一次只顯示一個） ---- */
UI.gemBrowse = { sel: null, filter: 'all', ownedOnly: true, tool: 'compose', fuseLv: 1 };

var GEM_LIB_FILTERS = [
  { id: 'all', label: STR(110) },
  { id: 'atk', label: STR(71) },
  { id: 'def', label: STR(72) },
  { id: 'elem', label: STR(1459) },
  { id: 'res', label: STR(1460) }
];
var GEM_DEF_STATS = { hpFlat: 1, hpRegen: 1, defFlat: 1, mdefFlat: 1, evasion: 1, tenacity: 1, blockRate: 1, blockDmgRed: 1, shieldEff: 1, pRes: 1, mRes: 1 };
var GEM_TOOLS = ['compose', 'convert', 'dismantle', 'resonance'];

// 分類只看聚合桶：對屬性增傷與屬性傷害提升歸「元素」、元素抗性歸「抗性」，其餘依攻防分。
function gemCategoryOf(type) {
  var gt = GEM_TYPES[type];
  var stat = gt ? String(gt.stat) : '';
  if (/^(dmgVs|elemDmg)/.test(stat)) return 'elem';
  if (/^res/.test(stat)) return 'res';
  if (GEM_DEF_STATS[stat]) return 'def';
  return 'atk';
}

function gemTopLevel(gemsSnapshot, type) {
  for (var lv = GEM_FORGE_MAX_LEVEL; lv >= 1; lv--) {
    if (gemsViewCount(gemsSnapshot, type, lv) > 0) return lv;
  }
  return 0;
}

function gemValueText(type, lv) {
  var gt = GEM_TYPES[type];
  var v = gemStatValue(type, lv);
  return '+' + (gt && gt.pct ? pctStr(v) : fmt(v));
}

function gemFilterChipsHTML() {
  var h = '';
  GEM_LIB_FILTERS.forEach(function (f) {
    var filter = UI.gemBrowse.tool === 'resonance' ? (UI.gemBrowse.resFilter || 'all') : UI.gemBrowse.filter;
    var on = filter === f.id;
    h += '<button type="button" class="gx-chip' + (on ? ' is-on' : '') + '" data-gem-filter="' + f.id + '" aria-pressed="' + on + '">' + f.label + '</button>';
  });
  return h;
}

function gemLibItemHTML(gemsSnapshot, type, total) {
  var gt = GEM_TYPES[type];
  var top = gemTopLevel(gemsSnapshot, type);
  var cells = '';
  for (var lv = 1; lv <= GEM_FORGE_MAX_LEVEL; lv++) {
    var n = gemsViewCount(gemsSnapshot, type, lv);
    cells += n
      ? '<span class="gx-lv has" style="--c:' + GEM_TIER_COLORS[lv] + '" data-tip="' + esc(GEM_NAMES[lv] + gt.name + ' ×' + fmtFull(n)) + '">' + (n > 99 ? '99+' : n) + '</span>'
      : '<span class="gx-lv"></span>';
  }
  return '<button type="button" class="gx-item' + (!UI.gemBrowse.divineSel && UI.gemBrowse.sel === type ? ' is-sel' : '') + (total ? '' : ' is-empty') + '" data-gem-pick="' + type + '">' +
    '<span class="gx-ico" style="--c:' + (top ? GEM_TIER_COLORS[top] : '#3a3d44') + '">' + gemIconHTML(type, top || GEM_MAX_LEVEL, 'gi-lib') + '</span>' +
    '<span class="gx-item-main">' +
      '<span class="gx-item-top"><b>' + esc(gt.name) + (isGemEnabled(type) ? '' : STR(1594)) + '</b><span class="gx-item-total">×' + fmt(total) + '</span></span>' +
      '<span class="gx-item-stat">' + esc(gt.statName.replace(/%/g, '')) + '</span>' +
      '<span class="gx-lvs">' + cells + '</span>' +
    '</span></button>';
}

function gemSourcesLocked() {
  var tool = UI.gemBrowse.tool;
  return (tool === 'convert' && !!UI.gemConvertFx) ||
    (typeof gemWorkshopBusy === 'function' && gemWorkshopBusy(tool));
}

function divineGemMatchesFilter(gem, filter) {
  return filter === 'all' || (gem.stats || []).some(function (stat) { return gemCategoryOf(stat.type) === filter; });
}

function divineGemLibraryHTML(gemsSnapshot) {
  return gemsViewFused(gemsSnapshot).filter(function (gem) {
    return gem.divine && divineGemMatchesFilter(gem, UI.gemBrowse.filter);
  }).map(function (gem) {
    var selected = UI.gemBrowse.divineSel === gem.id;
    return '<button type="button" class="gx-item gx-divine-item' + (selected ? ' is-sel' : '') + '" data-divine-gem-pick="' + esc(gem.id) + '" aria-pressed="' + selected + '" data-tip="' + esc(fusedGemLabel(gem)) + '">' +
      '<span class="gx-ico gx-divine-ico">' + fusedGemIconHTML(gem, 'gi-lib') + '</span><span class="gx-item-main">' +
      '<span class="gx-item-top"><b>' + esc(STR(2192)) + '</b><span class="gx-item-total">×1</span></span>' +
      '<span class="gx-divine-types">' + (gem.stats || []).map(function (stat) { return esc(GEM_TYPES[stat.type] ? GEM_TYPES[stat.type].name : stat.type); }).join(' · ') + '</span>' +
      '<span class="gx-item-stat">' + esc(fusedGemStatText(gem)) + '</span></span></button>';
  }).join('');
}

function divineGemFocusHTML(gem) {
  return '<div class="gx-divine-focus"><div class="gx-divine-hero">' + fusedGemIconHTML(gem, 'gi-divine-focus') +
    '<div><div class="gx-divine-title">' + esc(STR(2192)) + '</div><span class="gx-divine-count">' + STR(2098, fmtFull(1)) + '</span></div></div>' +
    '<div class="gx-divine-stats">' + (gem.stats || []).map(function (stat) {
      var type = GEM_TYPES[stat.type];
      return '<div class="gx-divine-stat"><span>' + gemIconHTML(stat.type, gem.level || GEM_FORGE_MAX_LEVEL, 'gi-row') + esc(type ? type.name : stat.type) +
        '</span><strong>' + esc(fusedGemStatText({ stats: [stat] })) + '</strong></div>';
    }).join('') + '</div><div class="gx-divine-note">' + esc(STR(2185)) + '</div></div>';
}

function selectDivineGem(id) {
  if (gemSourcesLocked() || UI.gemBrowse.tool === 'resonance') return;
  var gem = gemsViewFindFused(uiGemsPanelSnapshot(), id);
  if (!gem || !gem.divine) return;
  UI.gemBrowse.divineSel = id;
  renderGems();
}

function gemFocusHTML(gemsSnapshot, type, total) {
  var gt = GEM_TYPES[type];
  var resonance = UI.gemBrowse.tool === 'resonance';
  var converting = UI.gemBrowse.tool === 'convert';
  var dismantling = UI.gemBrowse.tool === 'dismantle';
  if (!gt && !resonance) return '';
  var top = gt ? gemTopLevel(gemsSnapshot, type) : 0;
  var cells = '';
  for (var lv = 1; lv <= GEM_FORGE_MAX_LEVEL; lv++) {
    var have = gt ? gemsViewCount(gemsSnapshot, type, lv) : 0;
    var n = converting ? Math.max(0, have - gemConvertPlaced(type, lv)) : have;
    if (dismantling && typeof gemDismantlePlaced === 'function') n = Math.max(0, have - gemDismantlePlaced(type, lv));
    var reason = '';
    if (resonance && typeof gresSocketBlockReason === 'function') {
      var sel = gresSelected();
      reason = gresSocketBlockReason(gemsSnapshot, sel[0], sel[1], { type: type, level: lv });
    }
    if (converting) reason = gemConvertBlockReason(gemsSnapshot, type, lv);
    if (dismantling && typeof gemDismantleBlockReason === 'function') reason = gemDismantleBlockReason(gemsSnapshot, type, lv);
    var unavailable = (resonance || converting || dismantling) && (!gt || !!reason);
    var tip = gt ? GEM_NAMES[lv] + gt.name + '｜' + gemAbilityText(type, lv) + (have ? STR(1595, fmtFull(have)) : STR(1596)) : STR(1554);
    if (resonance) tip += '｜' + (reason || STR(1597));
    if (dismantling) tip += '｜' + (reason || STR(1598));
    if (converting) tip += STR(1600, fmtFull(n), (reason || STR(1599)));
    cells += '<button type="button" class="gx-curve-cell' + (n ? ' has' : '') + (lv > GEM_MAX_LEVEL ? ' is-forge' : '') +
      (UI.gemBrowse.fuseLv === lv ? ' is-sel' : '') + (unavailable ? ' is-unavailable' : '') + '" data-gem-lv="' + lv + '" style="--c:' + GEM_TIER_COLORS[lv] + '"' +
      (resonance && gt ? ' data-gres-gem="' + type + ':' + lv + '" draggable="' + !unavailable + '"' : '') +
      (converting && gt ? ' data-gconv-gem="' + type + ':' + lv + '" draggable="' + !unavailable + '"' : '') +
      (dismantling && gt ? ' data-gdis-gem="' + type + ':' + lv + '" draggable="' + !unavailable + '"' : '') +
      (unavailable ? ' disabled aria-disabled="true"' : '') + ' data-tip="' + esc(tip) + '">' +
      (gt ? gemIconHTML(type, lv, 'gi-curve') : '<span class="gi-curve gres-empty-tier" aria-hidden="true">◇</span>') +
      '<span class="gx-curve-lv">' + GEM_NAMES[lv] + '</span>' +
      '<span class="gx-curve-val">' + (gt ? gemValueText(type, lv) : '—') + '</span>' +
      '<span class="gx-curve-n">' + (n ? '×' + fmt(n) : '—') + '</span></button>';
  }
  var catLabel = '';
  GEM_LIB_FILTERS.forEach(function (f) { if (f.id === gemCategoryOf(type)) catLabel = f.label; });
  return '<div class="gx-focus-head"><span class="gx-focus-ico" style="--c:' + (top ? GEM_TIER_COLORS[top] : '#3a3d44') + '">' + (gt ? gemIconHTML(type, top || GEM_MAX_LEVEL, 'gi-focus') : '◇') + '</span><span class="gx-focus-name">' + esc(gt ? gt.name : STR(1602)) + '</span><span class="gx-focus-stat">' + (gt ? esc(gt.statName.replace(/%/g, '')) + '・' + catLabel : '') + '</span>' + STR(2098, fmtFull(total)) + '</div><div class="gx-curve">' + cells + '</div>';
}

function selectGemType(type) {
  if (gemSourcesLocked()) return;
  UI.gemComposeSuccess = false;
  if (!GEM_TYPES[type]) return;
  UI.gemBrowse.divineSel = null;
  UI.gemBrowse.sel = type;
  renderGems();
}

/* 點十階列的某一階：合成頁以它為「這一階升下一階」。 */
function setGemFuseLevel(lv) {
  if (gemSourcesLocked()) return;
  UI.gemComposeSuccess = false;
  lv = Math.floor(Number(lv));
  if (!(lv >= 1 && lv <= GEM_FORGE_MAX_LEVEL)) return;
  UI.gemBrowse.fuseLv = lv;
  renderGems();
}

function gemResonanceUiUnlocked(headerSnapshot) {
  var header = headerSnapshot || uiHeaderPanelSnapshot();
  var player = header && header.player;
  return progressReached(player && player.level, player && player.reincarnations,
    GEM_RESONANCE_UNLOCK_LEVEL, GEM_RESONANCE_UNLOCK_REINCARNATION);
}

function setGemTool(tool) {
  if (GEM_TOOLS.indexOf(tool) < 0) return;
  if (tool === 'resonance' && !gemResonanceUiUnlocked()) return;   // 未解鎖不可查看；條件由頁籤 tips 顯示
  UI.gemBrowse.divineSel = null;
  UI.gemBrowse.dismantleDrag = null;
  UI.gemBrowse.convertDrag = null;
  if (tool === 'resonance' && UI.gemBrowse.tool !== tool && typeof gresResetSelection === 'function') gresResetSelection();
  if (UI.gemBrowse.resDrag) {
    UI.gemBrowse.resDrag = null;
    var board = $id('gres-board');
    if (board) board._lastH = null;
  }
  UI.gemBrowse.tool = tool;
  var sec = $id('tab-gems');
  if (sec && sec.setAttribute) sec.setAttribute('data-gem-tool', tool);
  if (sec && sec.querySelectorAll) {
    sec.querySelectorAll('[data-gem-tool-btn]').forEach(function (b) {
      b.setAttribute('aria-selected', String(b.getAttribute('data-gem-tool-btn') === tool));
    });
  }
  renderGems();
}

function paintGemsOnEntry() {
  // 首次收到資料或切回已有快照的頁面時，直接更新可操作內容。
  if (!UI.gemsEntryPending || !peekUiPanelData('gems') || !peekUiPanelData('header')) return;
  if (uiTickStep('gems', renderGems)) {
    UI.gemsEntryPending = false;
    UI.dirty.gems = false;
  }
}

function renderGems() {
  var box = $id('gem-table');
  if (!box) return;
  var gemsSnapshot = uiGemsPanelSnapshot();
  var headerSnapshot = uiHeaderPanelSnapshot();
  if (!gemsSnapshot || !headerSnapshot) return;
  var st = UI.gemBrowse;
  var divine = st.divineSel ? gemsViewFindFused(gemsSnapshot, st.divineSel) : null;
  if (!divine || !divine.divine || st.tool === 'resonance' || !divineGemMatchesFilter(divine, st.filter)) {
    st.divineSel = null;
    divine = null;
  }
  var gemsTab = $id('tab-gems');
  if (gemsTab) gemsTab.classList.toggle('has-divine-selection', !!divine);
  var holdConvertSources = gemSourcesLocked();
  var totals = {}, owned = 0, kinds = 0, typeCount = 0, firstOwned = null, firstType = null;
  for (var t in GEM_TYPES) {
    var typeTotal = 0;
    for (var lv = 1; lv <= GEM_FORGE_MAX_LEVEL; lv++) typeTotal += gemsViewCount(gemsSnapshot, t, lv);
    if (!isGemEnabled(t) && !typeTotal) continue;
    typeCount++;
    if (!firstType) firstType = t;
    totals[t] = typeTotal;
    owned += totals[t];
    if (totals[t]) {
      kinds++;
      if (!firstOwned) firstOwned = t;
    }
  }
  if (!st.sel || !GEM_TYPES[st.sel] || (!isGemEnabled(st.sel) && !totals[st.sel])) st.sel = firstOwned || firstType;
  setTextIfChanged($id('gem-total'), fmtFull(owned + gemsViewFused(gemsSnapshot).length));
  setTextIfChanged($id('gem-kinds'), kinds + ' / ' + typeCount);

  var chips = $id('gem-filter');
  var chipsH = gemFilterChipsHTML();
  if (chips && chips._lastH !== chipsH) { chips._lastH = chipsH; chips.innerHTML = chipsH; }
  var ownedOnly = $id('gem-owned-only');
  if (ownedOnly) ownedOnly.checked = !!st.ownedOnly;

  if (st.tool === 'resonance' && typeof gresRenderLibrary === 'function') {
    gresRenderLibrary(gemsSnapshot, box, totals);
  } else {
    var h = '';
    for (var t2 in GEM_TYPES) {
      if (!isGemEnabled(t2) && !totals[t2]) continue;
      if (st.filter !== 'all' && gemCategoryOf(t2) !== st.filter) continue;
      if (st.ownedOnly && !totals[t2] && t2 !== st.sel) continue;
      h += gemLibItemHTML(gemsSnapshot, t2, totals[t2]);
    }
    h += divineGemLibraryHTML(gemsSnapshot);
    if (!h) h = '<div class="gx-empty">' + STR(1603) + '</div>';
    if (!holdConvertSources && box._lastH !== h) { box._lastH = h; box.innerHTML = h; }
  }

  var focus = $id('gem-focus');
  var focusH = divine ? divineGemFocusHTML(divine) : gemFocusHTML(gemsSnapshot, st.sel, totals[st.sel] || 0);
  // 原生拖曳持有十階列的來源節點；庫存更新不得中途移除它，放開後再刷新。
  if (focus && !st.resDrag && !st.convertDrag && !st.dismantleDrag && !holdConvertSources && focus._lastH !== focusH) { focus._lastH = focusH; focus.innerHTML = focusH; }

  fillGemTypeSelect($id('gconv-target'));
  renderFuseInfo(gemsSnapshot);
  renderGemConvert(gemsSnapshot);
  renderGemDismantle(gemsSnapshot);
  var resonanceOpen = gemResonanceUiUnlocked(headerSnapshot);
  var resonanceTab = $id('gem-tool-resonance');
  if (resonanceTab) {
    var unlocks = headerSnapshot.systemUnlocks;
    var resonanceUnread = resonanceOpen && unlocks && unlocks.available.indexOf('gems.resonance') >= 0 && unlocks.seen.indexOf('gems.resonance') < 0;
    var resonanceTabClass = 'gx-tab' + (resonanceOpen ? '' : ' is-locked') + (resonanceUnread ? ' unlock-tab-pending' : '');
    if (resonanceTab.className !== resonanceTabClass) resonanceTab.className = resonanceTabClass;
    setAttrIfChanged(resonanceTab, 'aria-disabled', String(!resonanceOpen));
    if (resonanceOpen) {
      resonanceTab.removeAttribute('data-tt-title');
      resonanceTab.removeAttribute('data-tt-desc');
    } else {
      setAttrIfChanged(resonanceTab, 'data-tt-title', STR(2130));
      setAttrIfChanged(resonanceTab, 'data-tt-desc', gemResonanceLockedMessage());
    }
  }
  if (!resonanceOpen && UI.gemBrowse.tool === 'resonance') { UI.gemBrowse.tool = 'compose'; setGemTool('compose'); return; }
  if (typeof renderGemResonance === 'function') renderGemResonance(gemsSnapshot, headerSnapshot);
}

function gemAbilityText(type, lv) {
  var gt = GEM_TYPES[type];
  if (!gt) return '';
  var val = gemStatValue(type, lv);
  return gt.statName.replace(/%/g, '') + ' +' + (gt.pct ? pctStr(val) : fmt(val));
}

// 寶石種類下拉選單（只填一次，保留玩家選擇；轉換目標與拆解用，合成頁沒有種類選單）
function fillGemTypeSelect(sel) {
  if (!sel || sel.options.length) return;
  var h = '';
  for (var t in GEM_TYPES) {
    if (!isGemEnabled(t)) continue;
    h += '<option value="' + t + '">' + GEM_TYPES[t].emoji + ' ' + esc(GEM_TYPES[t].name) + '（' + esc(GEM_TYPES[t].statName.replace('%', '')) + '）</option>';
  }
  sel.innerHTML = h;
}
/* ---- 寶石合成（素材數量由共用逐階配方決定） ---- */
function gemSocketHTML(type, lv, extraClass) {
  var gt = GEM_TYPES[type];
  return '<span class="gx-socket gem-holy-cell' + (extraClass || '') + '" style="--c:' + (GEM_TIER_COLORS[lv] || '#3a3d44') + '">' +
    '<span class="gx-socket-ico">' + (gt ? gemIconHTML(type, lv, 'gi-slot') : '💎') + '</span>' +
    '<span class="gx-socket-lv">' + (GEM_NAMES[lv] || '') + '</span></span>';
}

/* 配方：每顆原料逐一顯示，再接金幣箭頭與下一階成品；最高階沒有下一階。 */
function fuseRecipeHTML(type, lv) {
  var ins = '', mid = '', needed = gemComposeInputCount(lv);
  if (needed) {
    for (var i = 0; i < needed; i++) ins += gemSocketHTML(type, lv, '');
    mid = '<span class="gx-recipe-cost"><img src="images/icon_gold.png" class="res-icon">' + fmt(FUSE_GOLD_COST[lv]) + '</span>';
  } else {
    ins = gemSocketHTML(type, lv, '');
  }
  var out = lv < GEM_FORGE_MAX_LEVEL ? gemSocketHTML(type, lv + 1, ' is-out') : STR(169);
  /* 每組寶石下方顯示目前持有數量（輸入階與產出階各一行）；數量取當下的寶石面板快照 */
  var ownSnap = (typeof resolveGemsPanelSnapshot === 'function') ? resolveGemsPanelSnapshot() : null;
  function own(level) {
    return '<span class="gx-recipe-own">' + STR(2316, fmt(ownSnap ? gemsViewCount(ownSnap, type, level) : 0)) + '</span>';
  }
  return '<span class="gx-recipe-col"><span class="gx-recipe-in">' + ins + '</span>' + own(lv) + '</span>' +
    (lv < GEM_FORGE_MAX_LEVEL ? '<span class="gx-recipe-arrow">' + mid + '</span>' : '') +
    (lv < GEM_FORGE_MAX_LEVEL ? '<span class="gx-recipe-col">' + out + own(lv + 1) + '</span>' : out);
}

/* 合成頁：種類＝寶石庫目前選的那顆（UI.gemBrowse.sel），階級＝點十階列選的那一階（UI.gemBrowse.fuseLv） */
function renderFuseInfo(gemsSnapshot) {
  var info = $id('fuse-info');
  if (!info) return;
  gemsSnapshot = resolveGemsPanelSnapshot(gemsSnapshot);
  if (!gemsSnapshot) return;
  if (typeof renderGemComposeWorkshop === 'function' && renderGemComposeWorkshop()) return;
  var t = UI.gemBrowse.sel, lv = UI.gemBrowse.fuseLv || 1;
  var needed = gemComposeInputCount(lv);
  var canCompose = !!needed && isGemEnabled(t);
  var recipe = $id('fuse-recipe');
  var recipeH = fuseRecipeHTML(t, lv);
  if (recipe && recipe._lastH !== recipeH) { recipe._lastH = recipeH; recipe.innerHTML = recipeH; }
  ['fuse-btn', 'fuse-all-btn'].forEach(function (id) {
    var b = $id(id);
    if (b && b.disabled !== !canCompose) b.disabled = !canCompose;
  });
  var maxButton = $id('fuse-max-btn');
  if (maxButton) maxButton.disabled = !isGemEnabled(t);
  if (!isGemEnabled(t)) {
    info.textContent = STR(1604);
    return;
  }
  var n = gemsViewCount(gemsSnapshot, t, lv);
  var head = STR(170, gemIconHTML(t, lv, 'gi-inline'), esc(GEM_NAMES[lv] + GEM_TYPES[t].name), fmt(n));
  if (!canCompose) {
    info.innerHTML = STR(171, head);
    return;
  }
  info.innerHTML = STR(172, head, needed) + '<img src="images/icon_gold.png" class="res-icon">' + STR(173, fmt(FUSE_GOLD_COST[lv]), esc(GEM_NAMES[lv + 1] + GEM_TYPES[t].name), Math.floor(n / needed));
}

/* ---- 寶石轉換（九宮格；UI.convertSlots = [{type,lv,n}]，轉換時才實際扣庫存） ---- */
function copyGemConvertSlots(slots) {
  return (slots || []).map(function (slot) {
    return { type: slot.type, lv: slot.lv, n: slot.n };
  });
}

function adjustGemConvertPool(slots, type, lv, available, single, stackLimit, slotLimit) {
  var next = copyGemConvertSlots(slots);
  var index = -1;
  for (var i = 0; i < next.length; i++) {
    if (next[i].type === type && next[i].lv === lv) {
      index = i;
      break;
    }
  }
  var placed = index >= 0 ? next[index].n : 0;
  var amount = Math.min(
    Math.max(0, Number(stackLimit) - placed),
    Math.max(0, Number(available) - placed)
  );
  if (single) amount = Math.min(1, amount);
  if (amount <= 0) return { ok: false, reason: 'limit', amount: 0, slots: next };
  if (index >= 0) {
    next[index].n += amount;
  } else {
    if (next.length >= Number(slotLimit)) {
      return { ok: false, reason: 'slots', amount: 0, slots: next };
    }
    next.push({ type: type, lv: lv, n: amount });
  }
  return { ok: true, amount: amount, slots: next };
}

function removeGemConvertSlot(slots, index, single) {
  var next = copyGemConvertSlots(slots);
  if (index < 0 || index >= next.length) {
    return { ok: false, reason: 'missing', amount: 0, slots: next };
  }
  var amount = single ? 1 : next[index].n;
  if (next[index].n <= amount) next.splice(index, 1);
  else next[index].n -= amount;
  return { ok: true, amount: amount, slots: next };
}

function gemConvertPlaced(type, lv) {
  return (UI.convertSlots || []).reduce(function (n, s) { return n + (s.type === type && s.lv === lv ? s.n : 0); }, 0);
}

function gemConvertBlockReason(snapshot, type, lv) {
  if (UI.gemConvertFx) return STR(1605);
  if (!GEM_TYPES[type] || !isGemEnabled(type)) return STR(1580);
  var placed = gemConvertPlaced(type, lv);
  if (gemsViewCount(snapshot, type, lv) <= placed) return STR(1582);
  if (placed >= GEM_CONVERT_STACK) return STR(1583);
  if (!placed && (UI.convertSlots || []).length >= GEM_CONVERT_SLOTS) return STR(1584);
  return '';
}

function stageGemConvert(type, lv, single) {
  var snapshot = uiGemsPanelSnapshot();
  if (!snapshot || UI.gemBrowse.tool !== 'convert') return false;
  var reason = gemConvertBlockReason(snapshot, type, lv);
  if (reason) { blog('⚠️ ' + reason, 'warn'); return false; }
  var adjusted = adjustGemConvertPool(UI.convertSlots, type, lv, gemsViewCount(snapshot, type, lv), single, GEM_CONVERT_STACK, GEM_CONVERT_SLOTS);
  if (!adjusted.ok) return false;
  UI.gemConvertSuccess = false;
  UI.convertSlots = adjusted.slots;
  renderGems();
  return true;
}

function gemConvertCellHTML(s, index) {
  var tip = GEM_NAMES[s.lv] + GEM_TYPES[s.type].name + '｜' + gemAbilityText(s.type, s.lv) + '｜×' + s.n;
  return '<button type="button" class="gconv-slot filled"' + (index === undefined ? ' tabindex="-1"' : ' data-gconv-slot="' + index + '"') +
    ' style="--c:' + GEM_TIER_COLORS[s.lv] + '" data-tip="' + esc(tip + (index === undefined ? '' : STR(1585))) + '">' +
    gemIconHTML(s.type, s.lv, 'gi-conv') + '<span class="gconv-n">×' + s.n + '</span><span class="gconv-level">' + s.lv + '</span></button>';
}

function renderGemConvert(gemsSnapshot) {
  var grid = $id('gconv-grid');
  if (!grid) return;
  gemsSnapshot = resolveGemsPanelSnapshot(gemsSnapshot);
  if (!gemsSnapshot) return;
  var fx = UI.gemConvertFx;
  // 暫放不鎖庫存；其他操作消耗寶石時，預覽同步縮減，不能顯示不存在的產出。
  if (!fx) UI.convertSlots = (UI.convertSlots || []).map(function (s) {
    return { type: s.type, lv: s.lv, n: Math.min(s.n, gemsViewCount(gemsSnapshot, s.type, s.lv)) };
  }).filter(function (s) { return s.n > 0 && isGemEnabled(s.type); });
  // 回覆前也固定畫面：Worker庫存快照可能先於成功回覆到達。
  var displaySlots = fx ? fx.slots : UI.convertSlots;
  var keys = [], cells = [];
  for (var i = 0; i < GEM_CONVERT_SLOTS; i++) {
    keys.push('gconv-slot:' + i);
    cells.push(displaySlots[i] ? gemConvertCellHTML(displaySlots[i], i) : '<div class="gconv-slot"></div>');
  }
  // 保留未改變的節點，避免 dirty.gems 更新吃掉按下至放開之間的點擊。
  syncItemGridCells(grid, keys, cells);
  var targetSel = $id('gconv-target'), target = targetSel ? targetSel.value : null;
  if (fx) target = fx.target;
  var plan = gemConvertPlan(displaySlots), output = $id('gconv-output');
  var levels = Object.keys(plan.outputs).map(Number).sort(function (a, b) { return a - b; });
  var html = GEM_TYPES[target] && isGemEnabled(target) ? levels.map(function (lv) {
    return gemConvertCellHTML({ type: target, lv: lv, n: plan.outputs[lv] });
  }).join('') : '';
  if (output && output._lastH !== html) { output._lastH = html; output.innerHTML = html; }
  var button = $id('gconv-btn');
  if (button) button.disabled = !!fx || !isGemEnabled(target);
  if (targetSel) targetSel.disabled = !!fx;
  var clear = $id('gconv-clear');
  if (clear) clear.disabled = !!fx;
  // 鎖定操作但保留原外觀；把整列改為disabled／重建會在光效前閃一下。
  ['gem-focus', 'gem-table'].forEach(function (id) {
    var source = $id(id);
    if (source) source.inert = gemSourcesLocked();
  });
  grid.querySelectorAll('[data-gconv-slot]').forEach(function (cell) { cell.disabled = !!fx; });
  [grid, output].forEach(function (el) {
    if (!el) return;
    if (el.style.setProperty) el.style.setProperty('--gconv-fx-duration', GEM_CONVERT_FX_MS + 'ms');
    el.classList.toggle('is-converting', !!fx && fx.phase === 'playing');
  });
  var status = $id('gconv-status');
  if (status) setTextIfChanged(status, UI.gemConvertSuccess ? STR(1606) : '');
  var info = $id('gconv-info');
  if (info) info.textContent = STR(1607);
}

var GEM_CONVERT_FX_MS = 2000;

function finishGemConvert(fx) {
  if (UI.gemConvertFx !== fx || !fx.acknowledged || !fx.elapsed) return;
  UI.gemConvertFx = null;
  UI.gemConvertSuccess = true;
  blog(STR(1608), 'good', 'factory');
  renderGems();
}

function runGemConvert() {
  if (UI.gemConvertFx) return Promise.resolve(null);
  var target = $id('gconv-target').value, slots = copyGemConvertSlots(UI.convertSlots);
  if (!isGemEnabled(target)) return Promise.resolve(null);
  if (!gemConvertPlan(slots).consumed.length) {
    showFloatingText($id('gconv-btn'), STR(2596), '#fca5a5');
    return Promise.resolve(null);
  }
  var fx = { slots: slots, target: target, phase: 'playing', acknowledged: false, elapsed: false };
  UI.gemConvertFx = fx;
  UI.gemConvertSuccess = false;
  // 點擊當下直接播放，來源列不因busy狀態切換而重繪／置灰。
  renderGemConvert();
  fx.timer = UI_GAME_TIMING.setTimeout(function () {
    if (UI.gemConvertFx !== fx) return;
    fx.elapsed = true;
    finishGemConvert(fx);
  }, GEM_CONVERT_FX_MS);
  return sendGemUiCommand('gem.convert', { slots: slots, targetType: target }, 'gem-convert', ['gems'], function () {
    if (UI.gemConvertFx !== fx) return;
    fx.acknowledged = true;
    UI.convertSlots = [];
    finishGemConvert(fx);
  }).then(function () {
    // sendGemUiCommand會統一回報失敗；回覆未確認時解除展示鎖，不報成功。
    if (UI.gemConvertFx === fx && !fx.acknowledged) {
      UI_GAME_TIMING.clearTimeout(fx.timer);
      UI.gemConvertFx = null;
      renderGems();
    }
  });
}

function initGemConvertUi() {
  var grid = $id('gconv-grid'), focus = $id('gem-focus');
  if (!grid) return;
  var dragImage = null;
  function stopDrag() {
    if (dragImage) { dragImage.remove(); dragImage = null; }
    UI.gemBrowse.convertDrag = null;
    grid.classList.remove('is-drop');
    renderGems();
  }
  if (focus) {
    focus.addEventListener('dragstart', function (e) {
      var source = e.target.closest && e.target.closest('[data-gconv-gem]');
      if (!source || UI.gemBrowse.tool !== 'convert' || !e.dataTransfer) return;
      if (typeof bossFightConfigLocked === 'function' && bossFightConfigLocked()) { e.preventDefault(); return; }
      var key = source.getAttribute('data-gconv-gem').split(':'), type = key[0], lv = Number(key[1]);
      if (gemConvertBlockReason(uiGemsPanelSnapshot(), type, lv)) { e.preventDefault(); return; }
      UI.gemBrowse.convertDrag = { type: type, lv: lv };
      e.dataTransfer.setData('application/x-idle-rpg-gem-convert', JSON.stringify(UI.gemBrowse.convertDrag));
      e.dataTransfer.effectAllowed = 'move';
      var icon = source.querySelector('img.gem-ico');
      if (icon) {
        var rect = icon.getBoundingClientRect();
        dragImage = document.createElement('div');
        dragImage.setAttribute('aria-hidden', 'true');
        dragImage.style.cssText = 'position:fixed;left:' + rect.left + 'px;top:' + rect.top + 'px;width:' + rect.width + 'px;height:' + rect.height + 'px;padding:0;margin:0;border:0;background:transparent;box-shadow:none;pointer-events:none;z-index:2147483647';
        var image = icon.cloneNode(false);
        image.style.cssText = 'display:block;width:100%;height:100%;margin:0;border:0;background:transparent;box-shadow:none;object-fit:contain';
        dragImage.appendChild(image);
        document.body.appendChild(dragImage);
        e.dataTransfer.setDragImage(dragImage, rect.width / 2, rect.height / 2);
      }
      if (typeof hideTooltip === 'function') hideTooltip();
    });
    focus.addEventListener('dragend', stopDrag);
  }
  grid.addEventListener('dragover', function (e) {
    var gem = UI.gemBrowse.convertDrag;
    if (UI.gemBrowse.tool !== 'convert' || !gem || gemConvertBlockReason(uiGemsPanelSnapshot(), gem.type, gem.lv)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    grid.classList.add('is-drop');
  });
  grid.addEventListener('dragleave', function (e) { if (!grid.contains(e.relatedTarget)) grid.classList.remove('is-drop'); });
  grid.addEventListener('drop', function (e) {
    var gem = UI.gemBrowse.convertDrag;
    e.preventDefault();
    if (gem) stageGemConvert(gem.type, gem.lv, e.shiftKey);
    stopDrag();
  });
  grid.addEventListener('click', function (e) {
    if (UI.gemConvertFx) return;
    var el = e.target.closest('[data-gconv-slot]');
    if (!el) return;
    var removed = removeGemConvertSlot(UI.convertSlots, Number(el.getAttribute('data-gconv-slot')), e.shiftKey);
    if (!removed.ok) return;
    UI.convertSlots = removed.slots;
    renderGems();
  });
  $id('gconv-btn').addEventListener('click', runGemConvert);
  $id('gconv-clear').addEventListener('click', function () {
    if (UI.gemConvertFx) return;
    UI.convertSlots = [];
    UI.gemConvertSuccess = false;
    renderGems();
  });
  $id('gconv-target').addEventListener('change', function () {
    if (UI.gemConvertFx) { this.value = UI.gemConvertFx.target; return; }
    UI.gemConvertSuccess = false;
    renderGemConvert();
  });
}

function renderGemDismantle(gemsSnapshot) {
  if (typeof renderGemDismantleWorkshop === 'function') renderGemDismantleWorkshop(gemsSnapshot);
}

/* ---- 寶石商店 ---- */
var GEM_TIER_COLORS = {
  1: '#9aa5b1', 2: '#4ade80', 3: '#38bdf8', 4: '#c084fc', 5: '#ffd700',
  // 6~10 階：神鑄寶石（僅能由神鑄法陣合成）
  6: '#fb923c', 7: '#f87171', 8: '#b8860b', 9: '#f5c542', 10: '#7df9ff'
};
function merchantGoldPriceHTML(price, full) {
  return '<img src="images/icon_gold.png" class="merchant-gold-icon" alt=""> <span>' + (full ? fmtFull(price) : fmt(price)) + '</span>';
}
function showMerchantPurchaseError(button, error) {
  var message = error && error.message ? error.message : error;
  if (message !== STR(2442) || !button || !button.isConnected || !button.getClientRects().length) return;
  hideTooltip();
  showFloatingText(button, STR(1172), '#fca5a5');
}
function merchantPurchasePendingRef(index) {
  return 'gem-shop-buy:' + index;
}
function updateMerchantStockCards(grid, htmls) {
  var previous = grid._merchantCardHtml;
  if (!previous || previous.length !== htmls.length || grid.children.length !== htmls.length) {
    grid.innerHTML = htmls.join('');
  } else {
    for (var i = 0; i < htmls.length; i++) {
      if (previous[i] !== htmls[i]) grid.children[i].outerHTML = htmls[i];
    }
  }
  grid._merchantCardHtml = htmls;
}
function renderGemShop(merchant, player) {
  var grid = $id('gem-shop-grid');
  if (!grid || !merchant.shop || !player) return;
  var s = merchant.shop;
  var levelEl = $id('gem-shop-level');
  if (levelEl) levelEl.innerHTML = STR(1619, s.level);
  var shopPendingKey = nodePendingKey('gem-shop');
  var upgradeBtn = $id('shop-upgrade');
  if (upgradeBtn) {
    upgradeBtn.setAttribute('data-ui-pending-key', shopPendingKey);
    setAttrIfChanged(upgradeBtn, 'data-tt-title', STR(2572));
    if (s.level >= GEM_SHOP_MAX_LEVEL) {
      upgradeBtn.textContent = STR(2504);
      setAttrIfChanged(upgradeBtn, 'data-tt-desc', STR(2504));
      upgradeBtn.toggleAttribute('data-merchant-unavailable', true);
      upgradeBtn.removeAttribute('data-tip');
    } else {
      var upgradeCost = gemShopUpgradeCost(s.level);
      upgradeBtn.textContent = STR(2572);
      setAttrIfChanged(upgradeBtn, 'data-tt-desc', STR(2573, merchantGoldPriceHTML(upgradeCost, true)));
      upgradeBtn.toggleAttribute('data-merchant-unavailable', player.gold < upgradeCost);
    }
  }
  var emptySlot = '<div class="shop-card empty" aria-hidden="true"></div>';
  // 等待與可買狀態直接更新按鈕，不放入卡片HTML快取，避免無關重建。
  var purchaseUnavailable = [];
  var categoryOrder = ['relic', 'equipment', 'rune', 'gem'];
  // 只重排顯示副本；購買、pending 與裝備 tips 仍用原庫存索引。
  var displayItems = s.items.slice(0, MYSTERY_MERCHANT_SLOTS).map(function (item, i) { return { item: item, index: i }; });
  displayItems.sort(function (a, b) {
    var aRank = categoryOrder.indexOf(a.item.kind || 'gem'), bRank = categoryOrder.indexOf(b.item.kind || 'gem');
    return (aRank < 0 ? categoryOrder.length : aRank) - (bRank < 0 ? categoryOrder.length : bRank) || a.index - b.index;
  });
  var htmls = displayItems.map(function (entry) {
    var item = entry.item, i = entry.index;
    var name, icon, stat = '', c = '#c7a65c', effClass = '', frameColor, tipAttrs = '';
    if (!item.kind || item.kind === 'gem') {
      if (!GEM_TYPES[item.type]) return emptySlot;
      var gt = GEM_TYPES[item.type];
      name = GEM_NAMES[item.lv] + gt.name; c = GEM_TIER_COLORS[item.lv];
      icon = gemIconHTML(item.type, item.lv, 'gi-shop');
      stat = esc(GEM_NAMES[item.lv]) + ' · ' + esc(STR(1563, item.lv));
    } else if (item.kind === 'equipment' && item.equipment) {
      var eq = item.equipment;
      name = eq.name; c = RARITIES[eq.rarity].color;
      frameColor = itemFrameColor(eq.rarity);
      effClass = itemRarityEffectClass(eq.rarity);
      icon = '<img src="images/' + esc(equipIconFile(eq)) + '" class="merchant-equipment-icon" alt="">';
      stat = esc(RARITIES[eq.rarity].name) + ' ' + esc(STR(1563, eq.level));
    } else if (item.kind === 'rune' && RUNE_BY_ID[item.runeId]) {
      name = runeLabel(item.runeId); icon = runeStoneHTML(item.runeId, 'rs-icon');
      stat = esc(STR(1563, RUNE_BY_ID[item.runeId].tier));
    } else if (item.kind === 'relic' && typeof RELIC_BY_ID !== 'undefined' && RELIC_BY_ID[item.relicId]) {
      var relic = RELIC_BY_ID[item.relicId];
      name = relic.name;
      icon = '<img src="' + esc(relicIconPath(relic.id)) + '" class="merchant-relic-icon" alt="">';
      stat = '×1';
      tipAttrs = ' data-tt-title="' + esc(relic.name) + '" data-tt-desc="' + esc(relicTooltipDesc(relic, player.relics || {})) + '" tabindex="0"';
    } else return emptySlot;
    var price = merchantItemPrice(item);
    var unavailable = item.kind === 'gem' && !isGemEnabled(item.type);
    purchaseUnavailable[i] = player.gold < price || unavailable;
    return '<div class="shop-card' + effClass + (item.sold ? ' sold' : '') + '"' + tipAttrs + (item.kind === 'equipment' ? ' data-merchant-equipment="' + i + '" data-merchant-equipment-id="' + esc(item.equipment.id || '') + '" tabindex="0"' : '') + ' style="border-color:' + (frameColor || c) + '">' +
      (item.kind === 'equipment' && !item.sold ? itemForgedFrameHTML(item.equipment.rarity) : '') +
      '<div class="shop-emoji">' + icon + '</div>' +
      '<div class="shop-name" title="' + esc(name) + '" style="color:' + c + '">' + esc(name) + '</div>' +
      '<div class="shop-stat">' + stat + '</div>' +
      (item.sold ? '<div class="shop-sold">' + STR(1622) + '</div>' :
        '<button class="btn sm" data-shop-buy="' + i + '" data-ui-pending-key="' + esc(nodePendingKey(merchantPurchasePendingRef(i))) + '">' +
        merchantGoldPriceHTML(price) + '</button>') + '</div>';
  });
  var displaySlots = Math.max(12, Math.ceil(htmls.length / 4) * 4);
  while (htmls.length < displaySlots) htmls.push(emptySlot);
  grid.toggleAttribute('data-scrollable-stock', s.items.length > 12);
  updateMerchantStockCards(grid, htmls);
  var total = 0;
  s.items.forEach(function (it) { if (!it.sold) total += merchantItemPrice(it); });
  var buyAllBtn = $id('shop-buy-all');
  if (buyAllBtn) buyAllBtn.setAttribute('data-ui-pending-key', shopPendingKey);
  if (buyAllBtn) {
    buyAllBtn.textContent = STR(1514);
    setAttrIfChanged(buyAllBtn, 'data-tt-title', STR(1514));
    setAttrIfChanged(buyAllBtn, 'data-tt-desc', merchantGoldPriceHTML(total, true));
  }
  if (buyAllBtn) buyAllBtn.toggleAttribute('data-merchant-unavailable',
    !s.items.some(function (it) { return !it.sold && player.gold >= merchantItemPrice(it); }));
  var refBtn = $id('shop-refresh');
  if (refBtn) setAttrIfChanged(refBtn, 'data-tt-desc', STR(2446) + '<br><span class="merchant-ticket-remaining">' + esc(STR(2574, merchant.tickets)) + '</span>');
  if (refBtn) refBtn.toggleAttribute('data-merchant-unavailable', merchant.tickets < 1);
  if (refBtn) refBtn.setAttribute('data-ui-pending-key', shopPendingKey);
  syncUiPendingControls(shopPendingKey);
  var purchaseButtons = grid.querySelectorAll('[data-shop-buy]');
  for (var b = 0; b < purchaseButtons.length; b++) {
    var button = purchaseButtons[b];
    var unavailable = !!purchaseUnavailable[Number(button.getAttribute('data-shop-buy'))];
    button.toggleAttribute('data-merchant-unavailable', unavailable);
    var disabled = isUiCommandPending(button.getAttribute('data-ui-pending-key')) || unavailable;
    if (button.disabled !== disabled) button.disabled = disabled;
  }
}

/* ============ 迷你監控視窗（子母畫面 PiP） ============
   Chrome 會暫停被遮蔽視窗的繪製（工作列縮圖因此凍結），
   改用永遠置頂的 PiP 迷你視窗即時顯示戰況。               */
var MINI = { win: null, canvas: null, video: null, timer: null, desktop: false, desktopBound: false };

var MINI_CSS = 'body{margin:0;background:#0d1017;color:#d7deed;font-family:"Microsoft JhengHei",sans-serif;font-size:11px;padding:6px 8px;overflow:hidden}' +
  '.m-head{display:flex;justify-content:space-between;color:#f5b942;font-weight:bold;font-size:11.5px;margin-bottom:3px}' +
  '.m-name{font-size:11px;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
  '.m-bar{position:relative;height:13px;background:#0a0d14;border:1px solid #2c3654;border-radius:7px;overflow:hidden;margin-top:2px}' +
  '.m-fill{height:100%;transition:width .3s}' +
  '.m-fill.hp{background:linear-gradient(90deg,#16a34a,#4ade80)}' +
  '.m-fill.mp{background:linear-gradient(90deg,#1d4ed8,#38bdf8)}' +
  '.m-fill.enemy{background:linear-gradient(90deg,#b91c1c,#f87171)}' +
  '.m-bar span{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:9px;color:#fff;text-shadow:0 1px 2px #000}' +
  '.m-vs{text-align:center;color:#7d89a6;font-size:9.5px;margin-top:3px}' +
  '.m-info{color:#38bdf8;font-size:10.5px;margin-top:3px;white-space:nowrap;overflow:hidden}' +
  '.m-log{color:#7d89a6;font-size:10px;margin-top:2px;line-height:1.45;max-height:30px;overflow:hidden}';

var MINI_HTML = '<div class="m-head"><span id="m-stage"></span><span id="m-lv"></span></div>' +
  '<div class="m-name" id="m-pname">' + STR(175) + '</div>' +
  '<div class="m-bar"><div class="m-fill hp" id="m-php"></div><span id="m-ptext"></span></div>' +
  '<div class="m-bar"><div class="m-fill mp" id="m-pmp"></div><span id="m-mtext"></span></div>' +
  '<div class="m-vs" id="m-vs">⚔️ VS ⚔️</div>' +
  '<div class="m-name" id="m-ename"></div>' +
  '<div class="m-bar"><div class="m-fill enemy" id="m-ehp"></div><span id="m-etext"></span></div>' +
  '<div class="m-info" id="m-info"></div>' +
  '<div class="m-log" id="m-log"></div>';

// 蒐集目前戰況（野外 / 高塔通用）
function miniSnapshot() {
  var header = uiHeaderPanelSnapshot() || {};
  var battle = uiBattlePanelSnapshot() || {};
  var view = viewState() || {};
  var st = header.stats || { hp: view.hpMax || 1, mp: view.mpMax || 1 };
  var stage = header.stage || {};
  var field = battle.field || {};
  var tower = battle.tower || {};
  var p, enemy;
  var s = { stage: '', lv: 'Lv.' + (header.player && header.player.level || 1), pHp: 0, pHpText: '', pMp: 0, pMpText: '', eName: '', eHp: 0, eHpText: '', info: '', logs: [] };
  if (view.towerActive && tower.boss) {
    p = tower.player;
    enemy = towerCombatBosses(tower).find(function (boss) { return boss.hp > 0; }) || tower.boss;
    s.stage = STR(1901, (tower.floor || 0));
    s.info = STR(177, fmt1(Math.max(0, towerTimeLimitWithTalents(tower.floor) - (tower.elapsed || 0))), (tower.enraged ? '　' + STR(176) : ''));
  } else {
    p = field.player; enemy = field.monster || (Array.isArray(field.monsters) ? field.monsters[0] : null);
    var zone = ZONES[stage.zone] || {};
    s.stage = STR(629, (zone.emoji || '') + (zone.name || ''), (stage.current || 0));
    s.info = '📈 DPS ' + fmt(header.dps || 0) + '　🪙 ' + fmt(view.gold || 0);
  }
  if (p) {
    s.pHp = clamp(p.hp / st.hp * 100, 0, 100);
    s.pHpText = fmt(Math.max(0, p.hp)) + ' / ' + fmt(st.hp);
    s.pMp = clamp(p.mp / st.mp * 100, 0, 100);
    s.pMpText = fmt(Math.floor(p.mp)) + ' / ' + fmt(st.mp);
  }
  if (enemy) {
    s.eName = (enemy.emoji || '👾') + ' ' + (enemy.name || '') + ' Lv.' + enemy.level;
    s.eHp = clamp(enemy.hp / enemy.maxHp * 100, 0, 100);
    s.eHpText = fmt(Math.max(0, enemy.hp)) + ' / ' + fmt(enemy.maxHp);
  } else {
    s.eName = '';   // 空場不再顯示「搜索敵人中」
  }
  var lines = document.querySelectorAll('#battle-log .log-line');
  for (var i = 0; i < Math.min(2, lines.length); i++) s.logs.push(lines[i].textContent);
  return s;
}


function renderMiniWindow() {
  if (MINI.desktop) {
    window.ApexHost.mini.update(miniSnapshot());
    return;
  }
  if (!MINI.win) return;
  try {
    MiniMonitor.render(MINI.win.document, miniSnapshot());
  } catch (e) { MINI.win = null; }
}

function openMiniWindow() {
  if (MINI.win || MINI.desktop) { blog(STR(2065), 'info'); return; }
  if (window.ApexHost && window.ApexHost.mini) {
    function stopped() {
      MINI.desktop = false;
      if (MINI.timer) { clearInterval(MINI.timer); MINI.timer = null; }
    }
    if (!MINI.desktopBound) {
      window.ApexHost.mini.onClosed(stopped);
      MINI.desktopBound = true;
    }
    MINI.desktop = true;
    MINI.timer = setInterval(renderMiniWindow, 300);
    window.ApexHost.mini.open({ css: MINI_CSS, html: MINI_HTML, title: STR(2066),
      enterShortcut: miniShortcutEnabled(), snapshot: miniSnapshot() }).then(function () {
      if (MINI.desktop) blog(STR(2067), 'good');
    }).catch(function (error) {
      stopped();
      blog(STR(2070, error && error.message || STR(2069)), 'warn');
    });
    return;
  }
  // 主方案：Document Picture-in-Picture（Chrome 116+）
  if (window.documentPictureInPicture && documentPictureInPicture.requestWindow) {
    // 防呆：若 3 秒內沒有任何結果（極少數環境會懸置），改走影片 PiP
    var settled = false;
    setTimeout(function () { if (!settled && !MINI.win) openVideoPip(); }, 3000);
    documentPictureInPicture.requestWindow({ width: 238, height: 210 }).then(function (pip) {
      settled = true;
      MINI.win = pip;
      var d = pip.document;
      var style = d.createElement('style');
      style.textContent = MINI_CSS;
      d.head.appendChild(style);
      d.title = STR(2066);
      d.body.innerHTML = MINI_HTML;
      pip.addEventListener('pagehide', function () { MINI.win = null; });
      // 在 PiP 視窗內建立計時器：不受主視窗背景節流影響，更新流暢
      pip.setInterval(renderMiniWindow, 300);
      renderMiniWindow();
      blog(STR(2067), 'good');
    }).catch(function () { settled = true; openVideoPip(); });
  } else {
    openVideoPip();
  }
}

function miniShortcutEnabled() {
  return !isInternalServer() && !isGMHost();
}

function handleMiniShortcut(event) {
  if (!miniShortcutEnabled() || event.defaultPrevented || event.key !== 'Enter' ||
      event.repeat || event.isComposing || event.keyCode === 229 || event.altKey ||
      event.ctrlKey || event.metaKey || event.shiftKey || !document.hasFocus()) return;
  // 文字輸入、對話框及開始選單的 Enter 保留原本行為。
  var target = event.target;
  if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
  if (typeof StartMenu !== 'undefined' && StartMenu.isActive()) return;
  if (typeof IntroPlayer !== 'undefined' && IntroPlayer.isPlaying()) return;
  var dialogs = document.querySelectorAll('dialog[open], .modal-overlay');
  for (var i = 0; i < dialogs.length; i++) if (dialogs[i].getClientRects().length) return;
  event.preventDefault();
  if (MINI.win) { MINI.win.close(); window.focus(); }
  else if (document.pictureInPictureElement) document.exitPictureInPicture();
  else openMiniWindow();
}

/* ---- 分頁標題即時戰況（工作列懸停提示也會顯示） ---- */
var _titleTimer = 0;
function updateLiveTitle() {
  var header = uiHeaderPanelSnapshot() || {};
  var battle = uiBattlePanelSnapshot() || {};
  var view = viewState() || {};
  var st = header.stats || { hp: view.hpMax || 1 };
  var t;
  if (view.towerActive && battle.tower && battle.tower.boss) {
    var tower = battle.tower;
    t = STR(179, tower.floor, Math.round(towerBossHpPct(tower)), Math.ceil(Math.max(0, towerTimeLimitWithTalents(tower.floor) - (tower.elapsed || 0))));
  } else {
    var p = battle.field && battle.field.player;
    var hpPct = p ? Math.round(p.hp / st.hp * 100) : 100;
    var zone = ZONES[header.stage && header.stage.zone] || {};
    t = STR(180, (zone.emoji || ''), (header.stage && header.stage.current || 0), (header.player && header.player.level || 1), hpPct);
  }
  document.title = STR(181, t);
}


// 後備方案：Canvas → 影片子母畫面（相容較舊瀏覽器）
function drawMiniCanvas() {
  var c = MINI.canvas, ctx = c.getContext('2d');
  var s = miniSnapshot();
  ctx.fillStyle = '#0d1017'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#f5b942'; ctx.font = 'bold 12px "Microsoft JhengHei"';
  ctx.fillText(s.stage, 8, 18);
  ctx.fillText(s.lv, c.width - 44, 18);
  function bar(y, pct, color, text) {
    ctx.fillStyle = '#0a0d14'; ctx.fillRect(8, y, c.width - 16, 14);
    ctx.fillStyle = color; ctx.fillRect(8, y, (c.width - 16) * pct / 100, 14);
    ctx.fillStyle = '#fff'; ctx.font = '9px "Microsoft JhengHei"';
    ctx.textAlign = 'center'; ctx.fillText(text, c.width / 2, y + 10); ctx.textAlign = 'left';
  }
  ctx.fillStyle = '#d7deed'; ctx.font = '11px "Microsoft JhengHei"';
  ctx.fillText(STR(175), 8, 36);
  bar(41, s.pHp, '#4ade80', s.pHpText);
  bar(58, s.pMp, '#38bdf8', s.pMpText);
  ctx.fillStyle = '#d7deed'; ctx.fillText(s.eName.slice(0, 18), 8, 92);
  bar(97, s.eHp, '#f87171', s.eHpText);
  ctx.fillStyle = '#38bdf8'; ctx.font = '10px "Microsoft JhengHei"';
  ctx.fillText(s.info, 8, 130);
  ctx.fillStyle = '#7d89a6'; ctx.font = '9.5px "Microsoft JhengHei"';
  for (var i = 0; i < s.logs.length; i++) ctx.fillText(s.logs[i].slice(0, 26), 8, 146 + i * 13);
}

function openVideoPip() {
  try {
    if (!MINI.canvas) {
      MINI.canvas = document.createElement('canvas');
      MINI.canvas.width = 238; MINI.canvas.height = 175;
      MINI.video = document.createElement('video');
      MINI.video.muted = true;
      MINI.video.playsInline = true;
      MINI.video.srcObject = MINI.canvas.captureStream(4);
      MINI.video.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;';
      document.body.appendChild(MINI.video);
      MINI.video.addEventListener('leavepictureinpicture', function () {
        if (MINI.timer) { clearInterval(MINI.timer); MINI.timer = null; }
      });
    }
    drawMiniCanvas();
    MINI.video.play().then(function () {
      return MINI.video.requestPictureInPicture();
    }).then(function () {
      if (MINI.timer) clearInterval(MINI.timer);
      MINI.timer = setInterval(drawMiniCanvas, 500);
      blog(STR(2068), 'good');
    }).catch(function (e) {
      blog(STR(2070, (e && e.message ? e.message : STR(2069))), 'warn');
    });
  } catch (e2) {
    blog(STR(2071), 'warn');
  }
}

/* ---- 事件綁定 ---- */
// 只預告本次轉生後（等級重置為 1）立即新開放的系統，不寫入遊戲狀態。
function reincarnationUnlockNotices(header) {
  var player = header && header.player || {};
  var level = Number(player.level) || 0;
  var count = Math.max(0, Math.floor(Number(player.reincarnations) || 0));
  var forge = peekUiPanelData('forge');
  var systems = [
    [STR(874), TALENT_UNLOCK_LEVEL, TALENT_UNLOCK_REINCARNATION],
    [STR(66), FORGE_UNLOCK_LEVEL, FORGE_UNLOCK_REINCARNATION, !!(forge && forge.forge && forge.forge.unlocked)],
    [STR(2155), 1, DIVINE_FORGE.ancientUnlock],
    [STR(2154), 1, DIVINE_FORGE.equipUnlock],
    [STR(2156), 1, DIVINE_FORGE.gemUnlock],
    [STR(2157), 1, DIVINE_FORGE.imprintUnlock],
    [STR(1511), GEM_RESONANCE_UNLOCK_LEVEL, GEM_RESONANCE_UNLOCK_REINCARNATION]
  ];
  EQUIP_SET_UNLOCK_LEVELS.forEach(function (requiredLevel, i) {
    systems.push([STR(2149, STR(1168 + i)), requiredLevel, EQUIP_SET_UNLOCK_REINCARNATIONS[i]]);
  });
  return systems.filter(function (system) {
    var alreadyUnlocked = system[3] || progressReached(level, count, system[1], system[2]);
    return !alreadyUnlocked && progressReached(1, count + 1, system[1], system[2]);
  }).map(function (system) { return STR(2147, system[0]); });
}

function showConfirmDialog(message, onConfirm, options) {
  var modal = $id('confirm-modal');
  var msg = $id('confirm-message');
  var ok = $id('confirm-ok');
  var cancel = $id('confirm-cancel');
  var title = $id('confirm-title');
  options = options || {};

  if (!modal || !msg || !ok || !cancel) {
    blog(STR(182), 'warn');
    return;
  }

  if (title) title.textContent = options.title || STR(183);
  modal.className = 'modal-overlay confirm-modal' + (options.dialogClass ? ' ' + options.dialogClass : '');
  msg.textContent = String(message || '').replace(/<br\s*\/?>/gi, '\n');
  if (options.highlightText) {
    var highlightAt = msg.textContent.indexOf(options.highlightText);
    if (highlightAt >= 0) {
      var plainMessage = msg.textContent;
      msg.textContent = plainMessage.slice(0, highlightAt);
      var highlight = document.createElement('span');
      highlight.className = 'confirm-highlight';
      highlight.textContent = options.highlightText;
      msg.appendChild(highlight);
      msg.appendChild(document.createTextNode(plainMessage.slice(highlightAt + options.highlightText.length)));
    }
  }
  (options.unlockNotices || []).forEach(function (notice) {
    var line = document.createElement('div');
    line.className = 'reincarnation-unlock';
    line.textContent = notice;
    msg.appendChild(line);
  });
  ok.textContent = options.okText || STR(149);
  cancel.textContent = options.cancelText || STR(76);
  cancel.style.display = options.confirmOnly ? 'none' : '';
  ok.className = 'btn' + (options.danger ? ' danger' : '');
  // okDisabledTip：確認鈕置灰不可按，滑過顯示這段提示（demo 版的轉生）；每次開啟都重設，不殘留到下一個對話框
  ok.disabled = !!options.okDisabledTip;
  if (options.okDisabledTip) ok.setAttribute('data-tip', options.okDisabledTip); else ok.removeAttribute('data-tip');
  cancel.className = 'btn';

  // 可選文字輸入框（options.input）：改名等需要輸入的操作用；未指定則維持純是/否確認
  var input = $id('confirm-input');
  var useInput = !!(options.input && input);
  if (input) {
    if (useInput) {
      input.style.display = '';
      input.value = (options.input.value != null) ? String(options.input.value) : '';
      input.placeholder = options.input.placeholder || '';
      if (options.input.maxLength) input.maxLength = options.input.maxLength; else input.removeAttribute('maxlength');
    } else {
      input.style.display = 'none';
      input.value = '';
      input.onkeydown = null;
    }
  }
  modal.style.display = 'flex';
  if (useInput) setTimeout(function () { try { input.focus(); input.select(); } catch (e) { } }, 0);
  var startMenuFocus = typeof StartMenu !== 'undefined' && StartMenu.isActive() ? document.activeElement : null;
  if (options.confirmOnly) ok.focus();
  else if (startMenuFocus && !useInput) cancel.focus();

  function close() {
    modal.style.display = 'none';
    ok.onclick = null;
    cancel.onclick = null;
    modal.onclick = null;
    if (input) input.onkeydown = null;
    if (startMenuFocus && startMenuFocus.isConnected) startMenuFocus.focus();
  }
  function doConfirm() {
    if (ok.disabled) return;   // okDisabledTip：Enter 也不能送出
    var val = useInput && input ? input.value : undefined;
    close();
    if (typeof onConfirm === 'function') onConfirm(val);
  }

  ok.onclick = doConfirm;
  cancel.onclick = close;
  modal.onclick = function (e) {
    if (e.target === modal) close();
  };
  if (useInput && input) {
    input.onkeydown = function (e) {
      if (e.key === 'Enter') { e.preventDefault(); doConfirm(); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
    };
  }
}

function stageHoldNow() {
  return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}

function stageHoldStepCount(now, startedAt) {
  var elapsed = Math.max(0, now - startedAt - STAGE_HOLD_START_MS);
  return 1 + Math.floor(elapsed / STAGE_HOLD_REPEAT_MS);
}

function updateStageHoldPreview(now) {
  var header = uiHeaderPanelSnapshot() || {};
  var stage = header.stage;
  if (!UI.stageHold.active || !stage) return;
  var steps = stageHoldStepCount(now, UI.stageHold.startedAt);
  var targetStage = UI.stageHold.startStage + UI.stageHold.delta * steps;
  targetStage = Math.max(1, Math.min(stage.best || targetStage, targetStage));
  if (targetStage === UI.stageHold.targetStage) return;
  UI.stageHold.targetStage = targetStage;
  refreshStageDisplay(targetStage);
}


function tickStageHold() {
  if (!UI.stageHold.active) return;
  var now = stageHoldNow();
  updateStageHoldPreview(now);
  var stage = (uiHeaderPanelSnapshot() || {}).stage || {};
  var atBoundary = UI.stageHold.targetStage === 1 || UI.stageHold.targetStage === stage.best;
  if (atBoundary) {
    UI.stageHold.repeatTimer = null;
    return;
  }
  var steps = stageHoldStepCount(now, UI.stageHold.startedAt);
  var nextAt = UI.stageHold.startedAt + STAGE_HOLD_START_MS + steps * STAGE_HOLD_REPEAT_MS;
  var delay = Math.max(0, nextAt - stageHoldNow());
  UI.stageHold.repeatTimer = setTimeout(tickStageHold, delay);
}


function finishStageHold(btn) {
  clearTimeout(UI.stageHold.startTimer);
  clearTimeout(UI.stageHold.repeatTimer);
  UI.stageHold.startTimer = null;
  UI.stageHold.repeatTimer = null;
  var wasActive = UI.stageHold.active;
  var targetStage = UI.stageHold.targetStage;
  var pointerId = UI.stageHold.pointerId;
  UI.stageHold.active = false;
  UI.stageHold.startedAt = 0;
  UI.stageHold.startStage = 0;
  UI.stageHold.targetStage = null;
  UI.stageHold.delta = 0;
  UI.stageHold.pointerId = null;
  var currentStage = ((uiHeaderPanelSnapshot() || {}).stage || {}).current || 1;
  if (wasActive && typeof targetStage === 'number' && targetStage !== currentStage) {
    sendUiCommand('stage.go', { delta: targetStage - currentStage }, {
      keys: [nodePendingKey('stage')],
      panels: ['battle', 'header']
    }).catch(function (error) {
      setStagePendingStage(null);
      reportUiCommandFailure(STR(185), error, ['battle', 'header']);
    });
    // 放手後畫面停在玩家選定的關卡，直到新的 header 面板回來（見 setStagePendingStage）
    setStagePendingStage(targetStage);
  } else if (wasActive) {
    refreshStageDisplay();
  }
  if (btn && pointerId !== null && btn.hasPointerCapture && btn.hasPointerCapture(pointerId)) {
    btn.releasePointerCapture(pointerId);
  }
  if (UI.stageHold.suppressClick) {
    clearTimeout(UI.stageHold.suppressTimer);
    UI.stageHold.suppressTimer = setTimeout(function () {
      UI.stageHold.suppressClick = false;
      UI.stageHold.suppressTimer = null;
    }, 120);
  }
}


function stepStageButton(delta) {
  // 上一次切換還沒回來就先忽略：連點會被 acquireUiPending 擋下而拋錯，擋在這裡比較安靜
  if (isUiCommandPending(nodePendingKey('stage'))) return;
  var stg = (uiHeaderPanelSnapshot() || {}).stage || {};
  var from = (_stagePendingStage !== null) ? _stagePendingStage : (stg.current || 1);
  sendUiCommand('stage.go', { delta: delta }, {
    keys: [nodePendingKey('stage')], panels: ['battle', 'header']
  }).catch(function (error) {
    setStagePendingStage(null);
    reportUiCommandFailure(STR(660), error, ['battle', 'header']);
  });
  // 樂觀顯示（夾在 1~最高關，與模擬層 stageGo 的判定一致）
  setStagePendingStage(Math.max(1, Math.min(stg.best || from, from + delta)));
}

function bindStageHoldButton(id, delta) {
  var btn = $id(id);
  if (!btn) return;
  btn.addEventListener('click', function (e) {
    if (UI.stageHold.suppressClick) {
      e.preventDefault();
      return;
    }
    stepStageButton(delta);
  });
  btn.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    finishStageHold(btn);
    clearTimeout(UI.stageHold.suppressTimer);
    UI.stageHold.suppressTimer = null;
    UI.stageHold.suppressClick = false;
    UI.stageHold.pointerId = e.pointerId;
    UI.stageHold.startedAt = stageHoldNow();
    var currentStage = ((uiHeaderPanelSnapshot() || {}).stage || {}).current || 1;
    UI.stageHold.startStage = currentStage;
    UI.stageHold.targetStage = currentStage;
    UI.stageHold.delta = delta;
    if (btn.setPointerCapture) btn.setPointerCapture(e.pointerId);
    UI.stageHold.startTimer = setTimeout(function () {
      UI.stageHold.startTimer = null;
      UI.stageHold.active = true;
      UI.stageHold.suppressClick = true;
      tickStageHold();
    }, STAGE_HOLD_START_MS);
  });
  btn.addEventListener('pointerup', function () { finishStageHold(btn); });
  btn.addEventListener('pointercancel', function () { finishStageHold(btn); });
  btn.addEventListener('lostpointercapture', function () { finishStageHold(btn); });
}


/* ---- Canvas 戰鬥模式（PixiJS 表現層）----
   初始化成功後才動 DOM：把玩家 HUD 元件移入 #player-hud、暫停/迷你視窗按鈕移到
   畫布右上角、綜合紀錄與統計整組收進側拉抽屜（#battle-info-drawer），一顆 📊 按鈕開關。
   初始化失敗（?canvas=0、PIXI 缺檔、WebGL 不可用）時什麼都不動，原 DOM 戰鬥畫面照舊。 */
function initBattleCanvasMode() {
  if (UI.battleCanvasInitStarted || typeof BattleRenderer === 'undefined') return;
  var host = $id('battle-canvas-host');
  if (!host) return;
  UI.battleCanvasInitStarted = true;
  ['battle-health-orb', 'battle-mana-orb', 'battle-xp-bar'].forEach(function (id) {
    var resource = $id(id);
    if (!resource) return;
    resource.addEventListener('focus', function () {
      showStatTooltip(resource.getAttribute('data-tt-title'), resource.getAttribute('data-tt-desc') || '', resource);
    });
    resource.addEventListener('blur', function () {
      if (UI.tooltipAnchor === resource) hideTooltip();
    });
  });
  BattleRenderer.init(host).then(function (ok) {
    if (!ok) return;
    document.body.classList.add('battle-canvas-mode');

    /* 玩家資訊：血魔與護盾改由畫布兩側的 DOM 圓瓶顯示（資料走 TICK view），
       DOM 的 #pv-hp／#pv-mp 留在隱藏的 .battle-scene 裡讓 renderBattle 照常寫、不再顯示。
       BUFF 狀態圖示直接於技能快捷列上方實時呈現。 */

    /* 版面大改後所有幾何快取作廢 */
    uiInvalidateFloatLayout();
    if (typeof vfxInvalidateLayout === 'function') vfxInvalidateLayout();
    UI.dirty.battle = true;
    UI.battleLayoutDirty = true;
  });
}

function isInternalVersion() {
  if (typeof isGMHost === 'function' && isGMHost()) return true;
  var loc = (typeof window !== 'undefined' && window.location) ||
    (typeof location !== 'undefined' && location);
  if (loc) {
    var host = loc.hostname || '';
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
    if (loc.protocol === 'file:') return true;
    if (loc.search && /[?&](?:internal|dev|fps)\b/i.test(loc.search)) return true;
  }
  return false;
}

/* 視覺事件管線出過狀況的話，在 FPS 後面多印一段（事件發生後 5 秒內）。
   飄字消失時畫面看不出是哪一段丟的，使用者截圖時這行就是答案。
     ⚠ 丟字／例外：畫面在跑的時候發生的，這才是會讓數字消失的（數字是自載入以來的累計）
     ⏸ 停幀：畫面停擺（rAF 不跑，例如窗格被遮住）期間略過的事件；那時本來就沒在畫，不算丟字 */
function uiVisualDiagText(now) {
  var diag = UI_VISUAL_DIAG;
  var real = Math.max(diag.lastDropAt, diag.lastErrorAt);
  var text = '';
  if (real && now - real <= 5000) {
    text += ' ⚠ 丟字 ' + (diag.floatStale + diag.queueCap) + ' 例外 ' + diag.flushErrors +
      ' 佇列 ' + UI_WORKER_VISUAL_EVENT_QUEUE.length;
  }
  if (UI_FLOAT_MERGE.tier > 0) {
    text += ' ⊕ 傷害合併 ' + UI_FLOAT_MERGE.tiers[UI_FLOAT_MERGE.tier] + ' 合 1（已併 ' + UI_FLOAT_MERGE.merged + '）';
  }
  if (diag.lastStallAt && now - diag.lastStallAt <= 5000) {
    text += ' ⏸ 停幀約 ' + (diag.lastStallMs / 1000).toFixed(1) + ' 秒 略過 ' + diag.stallDrops;
  }
  return text;
}

/* 卡頓歸因（見 UI_TICK_DIAG 的說明）：平常不出字，異常的那一層才顯示。
     uiTick 例外  ＝ 週期重繪丟例外，這一輪之後的分頁重繪（含技能頁）全被跳過
     uiTick 慢/停 ＝ 主執行緒被同步工作塞住，分頁重繪延後
     Worker 靜默  ＝ 收不到 Worker 訊息：Worker 卡住，或主執行緒沒空處理訊息
     特效佇列等   ＝ 佇列頭那一件事件已經等了這麼久：顯示層追不上 Worker 的事件量
   四個都沒出現卻還是凍住，問題就在這幾層之外（渲染器／GPU），請改看 Performance_Information。 */
function uiStallDiagText(now) {
  if (typeof GameClock !== 'undefined' && GameClock.isPaused()) return '';
  var diag = UI_TICK_DIAG;
  var text = '';
  if (diag.errors && now - diag.lastErrorAt <= 5000) {
    text += ' ⚠ uiTick 例外 ' + diag.errors + '：' + diag.lastErrorMsg.slice(0, 60);
  } else if (diag.slowAt && now - diag.slowAt <= 5000) {
    text += ' ⚠ uiTick 慢 ' + Math.round(diag.slowMs) + 'ms';
  } else if (diag.lastAt && now - diag.lastAt > UI_TICK_GAP_MS) {
    text += ' ⚠ uiTick 停 ' + ((now - diag.lastAt) / 1000).toFixed(1) + ' 秒';
  }
  var silent = (typeof WorkerBridge !== 'undefined' && WorkerBridge.status) ? WorkerBridge.status().silentMs : null;
  if (silent !== null && silent > UI_WORKER_SILENT_MS) {
    text += ' ⚠ Worker 靜默 ' + (silent / 1000).toFixed(1) + ' 秒';
  }
  /* Worker 慢單步：最近 30 秒內最慢的一次 loop 與耗時最大的階段（forge／field／tower／factory／newForge／emit／persist）。
     「Worker 靜默」只說得出卡住，這行說得出卡在哪一段。 */
  var slow = (typeof WorkerBridge !== 'undefined' && WorkerBridge.status) ? WorkerBridge.status().slowLoop : null;
  if (slow && Date.now() - slow.at <= 30000) {
    var top = '', topMs = -1;
    for (var phk in slow.ph) if (slow.ph[phk] > topMs) { topMs = slow.ph[phk]; top = phk; }
    text += ' ⚠ Worker 慢 ' + slow.ms + 'ms（' + top + ' ' + topMs + '，' + slow.steps + ' 步）';
  }
  /* 模擬落後／存檔沒落地：重新整理時跳出的「離線獎勵」就是這兩者造成的——
     存檔時間戳＝現實時間扣掉補進度欠帳，所以「模擬追不上現實」與「存檔一直沒寫成功」都會讓時間戳變舊。 */
  var ws = (typeof WorkerBridge !== 'undefined' && WorkerBridge.status) ? WorkerBridge.status() : null;
  if (ws && ws.catchupSec >= 3) text += ' ⏳ 模擬落後 ' + ws.catchupSec + ' 秒';
  if (ws && ws.upTimeSec > 60 && (ws.persistAgeSec === null || ws.persistAgeSec > 60)) {
    text += ' ⚠ 存檔' + (ws.persistAgeSec === null ? '從未落地' : '已 ' + ws.persistAgeSec + ' 秒沒落地');
  }
  var head = UI_WORKER_VISUAL_EVENT_QUEUE[0];
  if (head && head._qAt && now - head._qAt > UI_VISUAL_WAIT_MS) {
    text += ' ⚠ 特效佇列等 ' + ((now - head._qAt) / 1000).toFixed(1) + ' 秒（' + UI_WORKER_VISUAL_EVENT_QUEUE.length + ' 件）';
  }
  return text;
}

/* FPS 右側的「命中 N/s」：每遊戲秒的玩家傷害計算次數（含未命中與衍生／持續傷害），顯示到小數一位。
   Worker 單步成本幾乎正比於它，調整平衡時以它為準。取不到（Worker 未開機）就不顯示。 */
function uiHitRateText() {
  var st = (typeof WorkerBridge !== 'undefined' && WorkerBridge.status) ? WorkerBridge.status() : null;
  var rate = st ? Number(st.hitRate) : NaN;
  if (!isFinite(rate)) return '';
  return ' ' + STR(661, rate.toFixed(1));
}

function initBattleFPS() {
  var fpsEl = $id('battle-fps');
  if (!fpsEl || !isInternalVersion()) return;
  fpsEl.style.display = 'block';
  fpsEl.removeAttribute('aria-hidden');
  /* 戰鬥效能診斷（js/battle-perf.js）：預設只有 FPS 一行；GM 指令 Performance_Information
     （js/gm.js，主執行緒處理）切換多行疊層的顯示，?perf=0 則整個不啟用。 */
  var perfOn = typeof BattlePerf !== 'undefined' && BattlePerf.attach();

  var lastTime = uiNowMs();
  var frames = 0;
  function updateFPS() {
    frames++;
    var now = uiNowMs();
    var delta = now - lastTime;
    if (delta >= 500) {
      var fps = Math.round((frames * 1000) / delta);
      var perfShown = perfOn && BattlePerf.visible;
      /* 多行的時候才要保留換行與較鬆的行距；隱藏時回到原本只有一行的樣子。 */
      fpsEl.style.whiteSpace = perfShown ? 'pre' : '';
      fpsEl.style.lineHeight = perfShown ? '1.3' : '';
      fpsEl.textContent = 'FPS: ' + fps + uiHitRateText() + uiVisualDiagText(now) + uiStallDiagText(now) + (perfShown ? '\n' + BattlePerf.lines() : '');
      frames = 0;
      lastTime = now;
    }
    if (typeof requestAnimationFrame === 'function') {
      UI_GAME_TIMING.requestAnimationFrame(updateFPS);
    }
  }
  if (typeof requestAnimationFrame === 'function') {
    UI_GAME_TIMING.requestAnimationFrame(updateFPS);
  }
}

/* ---- 全域 Esc 快捷鍵關閉頂層彈窗／浮層界面 ---- */
function closeTopmostModalOrOverlay() {
  // 原生dialog在頂層；先關閉特效選單並消耗本次Esc，下一次才交給遊戲選單。
  var enchantMenu = $id('forge-enchant-menu');
  if (enchantMenu && enchantMenu.open) {
    closeForgeEnchantMenu();
    return true;
  }
  // 1. 確認/輸入彈窗 (#confirm-modal)
  var confirmModal = $id('confirm-modal');
  if (confirmModal && confirmModal.style.display !== 'none') {
    var cancelBtn = $id('confirm-cancel');
    if (cancelBtn) cancelBtn.click();
    else confirmModal.style.display = 'none';
    return true;
  }

  // 2. 動態通用確認彈窗 (.game-modal-overlay)
  var gameModal = document.querySelector('.game-modal-overlay');
  if (gameModal && window.getComputedStyle(gameModal).display !== 'none') {
    var cancel = gameModal.querySelector('.btn, button');
    if (cancel) cancel.click();
    else gameModal.remove();
    return true;
  }

  // 3. 高塔結算彈窗 (#tower-result-modal)
  var towerModal = $id('tower-result-modal');
  if (towerModal && towerModal.style.display !== 'none') {
    if (typeof confirmTowerResultModal === 'function') confirmTowerResultModal();
    else towerModal.style.display = 'none';
    return true;
  }

  // 4. 熔爐改版公告彈窗 (#forge-rebuild-modal)
  var forgeRebuildModal = $id('forge-rebuild-modal');
  if (forgeRebuildModal && forgeRebuildModal.style.display !== 'none') {
    var frbOk = $id('forge-rebuild-ok');
    if (frbOk) frbOk.click();
    else forgeRebuildModal.style.display = 'none';
    return true;
  }

  // 5. 離線收益彈窗 (#offline-modal)
  var offlineModal = $id('offline-modal');
  if (offlineModal && offlineModal.style.display !== 'none') {
    if (typeof closeOfflineSummary === 'function') closeOfflineSummary();
    else offlineModal.style.display = 'none';
    return true;
  }

  // 6. 裝備可能詞條獨立浮層 (#affix-pool-overlay)
  var affixOverlay = $id('affix-pool-overlay');
  if (affixOverlay && affixOverlay.style.display !== 'none') {
    if (typeof hideAffixPool === 'function') hideAffixPool();
    else {
      affixOverlay.style.display = 'none';
      UI.affixPoolItemId = null;
    }
    return true;
  }

  // 7. 裝備方案切換浮層 (#equip-set-tabs.open)
  var equipSetTabs = $id('equip-set-tabs');
  if (equipSetTabs && equipSetTabs.classList.contains('open')) {
    equipSetTabs.classList.remove('open');
    return true;
  }

  // 8. 分解設定面板 (#salvage-settings-panel)
  var salvagePanel = $id('salvage-settings-panel');
  if (salvagePanel && salvagePanel.style.display !== 'none') {
    salvagePanel.style.display = 'none';
    return true;
  }

  // 8b. 背包篩選浮層 (#inv-filter-panel)
  var invFilterPanel = $id('inv-filter-panel');
  if (invFilterPanel && invFilterPanel.style.display !== 'none') {
    invFilterPanel.style.display = 'none';
    var invFilterBtn = $id('inv-filter-btn');
    if (invFilterBtn) invFilterBtn.setAttribute('aria-expanded', 'false');
    return true;
  }

  // 11. 任務總覽彈窗 (#quest-modal)
  var questModal = $id('quest-modal');
  if (questModal && questModal.style.display !== 'none') {
    if (typeof closeQuestModal === 'function') closeQuestModal();
    else questModal.style.display = 'none';
    return true;
  }

  // 11b. 詳細戰鬥日誌彈窗 (#detail-log-modal)
  var detailLogModal = $id('detail-log-modal');
  if (detailLogModal && detailLogModal.style.display !== 'none') {
    if (typeof closeDetailLog === 'function') closeDetailLog();
    else detailLogModal.style.display = 'none';
    return true;
  }

  // 12. 戰鬥統計日誌面板 (#summary-modal)
  var summaryModal = $id('summary-modal');
  if (summaryModal && summaryModal.style.display !== 'none') {
    if (typeof closeStatsPanel === 'function') closeStatsPanel();
    else summaryModal.style.display = 'none';
    return true;
  }

  // 13. 通用可見 .modal-overlay 備用檢查
  var allModals = document.querySelectorAll('.modal-overlay');
  for (var i = 0; i < allModals.length; i++) {
    var m = allModals[i];
    if (m.style.display !== 'none' && window.getComputedStyle(m).display !== 'none') {
      var closeBtn = m.querySelector('.modal-x, .btn-close, [data-modal-close]');
      if (closeBtn) {
        closeBtn.click();
        return true;
      }
      m.style.display = 'none';
      return true;
    }
  }

  if (UI.tooltipAnchor && UI.tooltipAnchor.id === 'btn-tower-floor-boss-tip') {
    hideTooltip();
    return true;
  }
  return false;
}
if (typeof window !== 'undefined') {
  window.closeTopmostModalOrOverlay = closeTopmostModalOrOverlay;
}

function setBattleFullscreen(enabled) {
  var shell = $id('ui-shell');
  var button = $id('btn-battle-fullscreen');
  if (!shell || !button) return;
  shell.classList.toggle('battle-fullscreen', !!enabled);
  button.textContent = enabled ? STR(2072) : STR(186);
  button.setAttribute('aria-pressed', String(!!enabled));
  button.setAttribute('data-tip', enabled ? STR(2072) : STR(186));
  // 沿用既有版面失效與 Canvas resize 路徑，不重建戰場或改變模擬狀態。
  window.dispatchEvent(new Event('resize'));
  button.focus();
}

function syncPageFullscreenKeyboard() {
  var keyboard = navigator.keyboard;
  if (!keyboard || typeof keyboard.lock !== 'function') return;
  if (document.fullscreenElement === document.documentElement) {
    keyboard.lock(['Escape']).catch(function () { /* 瀏覽器可保留原生全螢幕退出鍵 */ });
  } else {
    keyboard.unlock();
  }
}

/* 內測專用：主角動畫系統切換（2D 序列幀／3D 骨架動畫，js/hero3d.js）。
   外部版直接使用 3D，切換按鈕維持隱藏。
   渲染器在啟動時決定畫法，所以切換＝存好設定後重新整理頁面。 */
function initHero3dToggle() {
  var btn = $id('btn-hero3d');
  if (!btn || typeof Hero3D === 'undefined' || !isInternalServer()) return;
  function paint() {
    var on = Hero3D.enabled();
    btn.textContent = STR(on ? 2152 : 2151);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  btn.addEventListener('click', function () {
    Hero3D.setEnabled(!Hero3D.enabled());
    location.reload();
  });
  paint();
  btn.hidden = false;
}

function initUI() {
  // 捕獲階段先守門，避免已開啟的面板或晚到的點擊改動本機配置草稿。
  document.addEventListener('click', function (e) {
    if (bossFightConfigLocked() && e.target.closest(bossConfigControlsSelector())) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
  ensureUpgradePopStyle();
  if (typeof UIContainmentManager !== 'undefined') UIContainmentManager.init();
  bindWorkerUiState();
  updateTalentTabVisibility();
  initBattleFPS();
  if (!UI.performanceEventsBound) {
    window.addEventListener('resize', function () {
      UI.battleLayoutDirty = true;
      UI.dirty.battle = true;
      UI.dirty.inv = true;
      invalidateInventoryGridColumns();
      uiInvalidateFloatLayout();
      if (typeof vfxInvalidateLayout === 'function') vfxInvalidateLayout();
      var modal = $id('summary-modal');
      var box = $id('summary-modal-box') || (modal && modal.querySelector('.modal-box'));
      if (modal && modal.style.display !== 'none' && box && typeof ensureSummaryBoxPosition === 'function') {
        ensureSummaryBoxPosition(box);
      }
      var affixOverlay = $id('affix-pool-overlay');
      if (affixOverlay && affixOverlay.style.display !== 'none' && UI.affixPoolAnchor && typeof positionAffixPool === 'function') {
        positionAffixPool(UI.affixPoolAnchor);
      }
    });
    // 介面縮放（js/ui-scale.js）會改變格線容器寬度，欄數快取一樣得作廢
    document.addEventListener('fullscreenchange', invalidateInventoryGridColumns);
    document.addEventListener('fullscreenchange', syncPageFullscreenKeyboard);
    syncPageFullscreenKeyboard();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    document.addEventListener('gamevisibilitychange', handleVisibilityChange);
    document.addEventListener('pointerdown', noteUiInteraction, true);
    document.addEventListener('keydown', noteUiInteraction, true);

    // Esc 快捷鍵關閉界面
    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' || e.keyCode === 27) {
        if (e.defaultPrevented || e.repeat || e.isComposing) return;
        if (closeTopmostModalOrOverlay() || (typeof GameMenu !== 'undefined' && GameMenu.handleEscape()) ||
            document.fullscreenElement === document.documentElement) {
          e.preventDefault();
          e.stopPropagation();
        }
      }
    });

    UI.performanceEventsBound = true;
  }
  syncVfxQualityForTab();
  var battleInfoBtn = $id('btn-battle-info');
  if (battleInfoBtn) battleInfoBtn.addEventListener('click', toggleStatsPanel);
  initHero3dToggle();

  var battleFullscreenBtn = $id('btn-battle-fullscreen');
  if (battleFullscreenBtn) battleFullscreenBtn.addEventListener('click', function () {
    var shell = $id('ui-shell');
    if (shell) setBattleFullscreen(!shell.classList.contains('battle-fullscreen'));
  });

  var toggleDamageBtn = $id('btn-toggle-damage');
  if (toggleDamageBtn) {
    updateDamageToggleButton();
    toggleDamageBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      setDamageNumbersEnabled(!isDamageNumbersEnabled());
    });
  }

  var togglePerfBtn = $id('btn-toggle-perf');
  if (togglePerfBtn) {
    applyPerfMode();
    initPerfHint();
    togglePerfBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      setPerfModeEnabled(!UI_PERF_MODE);
    });
  }

  // 分頁
  document.querySelectorAll('.tab-btn').forEach(function (b) {
    b.addEventListener('click', function () {
      switchTab(b.getAttribute('data-tab'));
    });
  });

  // 熔爐分頁事件（委派一次）＋改版公告頁籤閃爍狀態
  bindNewForgeEvents();
  updateForgeTabGlow();

  // 熔爐改版公告彈窗：確認後不再顯示（頁籤閃爍持續到玩家切到熔爐分頁）
  var forgeRebuildOk = $id('forge-rebuild-ok');
  if (forgeRebuildOk) {
    forgeRebuildOk.addEventListener('click', function () {
      var modal = $id('forge-rebuild-modal');
      if (modal) modal.style.display = 'none';
      sendUiCommand('newforge.markNoticeShown', {}, {
        keys: [nodePendingKey('newforge-notice')],
        panels: ['newforge']
      }).catch(function (error) {
        reportUiCommandFailure(STR(1461), error, ['newforge']);
      });
    });
  }

  // 轉生按鈕：先顯示效果確認，只有按下確認後才執行。
  var reincBtn = $id('btn-reincarnate');
  if (reincBtn) {
    reincBtn.addEventListener('click', function () {
      var header = uiHeaderPanelSnapshot() || {};
      var count = Math.max(0, Math.floor(Number(header.player && header.player.reincarnations) || 0));
      var level = header.player && header.player.level || 0;
      if (level < REINCARNATION_LEVEL || count >= REINCARNATION_MAX) {
        blog('⚠️ ' + (count >= REINCARNATION_MAX
          ? (count >= 10 ? STR(132) : STR(192, REINCARNATION_MAX))
          : STR(437, REINCARNATION_LEVEL, (count >= 10 ? STR(193) : STR(436)))), 'warn');
        return;
      }
      var nextCount = count + 1;
      var turnReward = attributePointsForTurn(nextCount);
      var levelReward = attributePointsPerLevel(nextCount);
      var isGodAction = count >= 10;
      var actTitle = isGodAction ? STR(193) : STR(436);
      // 與公式層的轉生定值強化共用係數；此處只預告額外加成，不當作最終攻防倍率。
      // 生命／法力／四維各自的轉生倍率（轉生對照表 a／b／c），換算成相對未轉生的提高百分比。
      var reincUpPct = function (multFn) { return Math.round((multFn(nextCount) - 1) * 100); };
      var flatBonusPct = function (key, turns) {
        return fmt1(DERIVED_COEF[key + 'FlatMult'] * Math.pow(DERIVED_COEF[key + 'ReincBase'], turns) * 100);
      };

      showConfirmDialog(
        STR(2146, actTitle, reincUpPct(reincarnationHpMultiplier), actTitle,
          flatBonusPct('atk', count), flatBonusPct('atk', nextCount),
          flatBonusPct('matk', count), flatBonusPct('matk', nextCount),
          flatBonusPct('def', count), flatBonusPct('def', nextCount),
          flatBonusPct('mdef', count), flatBonusPct('mdef', nextCount),
          reincUpPct(reincarnationMpMultiplier), reincUpPct(reincarnationStatMultiplier),
          fmtFull(turnReward), fmtFull(levelReward), fmtFull(turnReward + levelReward)),
        function () {
          sendUiCommand('player.reincarnate', {}, {
            silentResultError: true,  // 下方 .then 自行回報
            keys: [nodePendingKey('reincarnate')],
            panels: ['header', 'equip', 'inv', 'skills', 'talents']
          }).then(function (result) {
            var error = uiCommandResultError(result);
            if (error) reportUiCommandFailure(STR(436), error, ['header', 'equip', 'inv', 'skills', 'talents']);
          }).catch(function (error) {
            reportUiCommandFailure(STR(436), error, ['header', 'equip', 'inv', 'skills', 'talents']);
          });
          return;
        },
        { title: STR(194, actTitle), okText: STR(195, actTitle), dialogClass: 'reincarnation-confirm',
          unlockNotices: reincarnationUnlockNotices(header),
          // demo 版：可以看確認內容，但轉生按鈕置灰（data/Worker 端也會拒絕）
          okDisabledTip: demoReincarnationClosed() ? STR(DEMO_NOT_OPEN_STR) : null }
      );
    });
  }

  // 技能：學習/升級/裝載/融合（事件委派）
  document.addEventListener('click', function (e) {
    var talentDevPage = e.target.closest('[data-talent-dev-page]');
    if (talentDevPage) {
      if (!talentDevPage.disabled) runTalentDevPageAction();
      return;
    }
    var talentSelect = e.target.closest('[data-talent-select]');
    if (talentSelect) {
      var talentParts = talentSelect.getAttribute('data-talent-select').split(':');
      UI.selTalent = { kind: talentParts[0], id: talentParts.slice(1).join(':') };
      hideTooltip();
      renderTalents();
      return;
    }
    var talentUp = e.target.closest('[data-talent-up]');
    if (talentUp && !talentUp.disabled) {
      runTalentUiAction('talent.upgrade', talentUp.getAttribute('data-talent-up'), talentUpgrade, talentUp);
      return;
    }
    var talentDown = e.target.closest('[data-talent-down]');
    if (talentDown && !talentDown.disabled) {
      runTalentUiAction('talent.downgrade', talentDown.getAttribute('data-talent-down'), talentDowngrade);
      return;
    }
    // 裝備套裝浮層開關與關閉
    var btnEquipSets = e.target.closest('#btn-equip-sets');
    if (btnEquipSets) {
      var setBox = $id('equip-set-tabs');
      if (setBox) setBox.classList.toggle('open');
      return;
    }
    var eqPopupClose = e.target.closest('.eqset-popup-close');
    if (eqPopupClose) {
      var setBox = $id('equip-set-tabs');
      if (setBox) setBox.classList.remove('open');
      return;
    }
    if (!e.target.closest('#equip-set-tabs') && !e.target.closest('.game-modal-overlay')) {
      var setBox = $id('equip-set-tabs');
      if (setBox && setBox.classList.contains('open')) {
        setBox.classList.remove('open');
      }
    }
    // 裝備三套切頁：改名按鈕須在切頁判斷之前處理（避免同時觸發切換檢視）
    var eqRename = e.target.closest('[data-eqset-rename]');
    if (eqRename) {
      if (typeof renameEquipSet === 'function') renameEquipSet(parseInt(eqRename.getAttribute('data-eqset-rename'), 10));
      return;
    }
    // 裝備三套切頁：點切頁只切換「檢視」，點「確定切換」才換穿
    var eqTab = e.target.closest('[data-eqset]');
    if (eqTab) {
      var equipViewIndex = parseInt(eqTab.getAttribute('data-eqset'), 10);
      sendUiCommand('player.setEquipView', { index: equipViewIndex }, {
        keys: [nodePendingKey('equip-view')],
        panels: ['equip', 'inv']
      }).catch(function (error) {
        reportUiCommandFailure(STR(1218), error, ['equip', 'inv']);
      });
      return;
    }
    var eqConfirm = e.target.closest('#eqset-confirm');
    if (eqConfirm) {
      if (!eqConfirm.disabled) {
        var setBox = $id('equip-set-tabs');
        if (setBox) setBox.classList.remove('open');
        var equipConfirmSnapshot = uiEquipPanelSnapshot();
        var equipConfirmIndex = equipConfirmSnapshot && typeof equipConfirmSnapshot.equipView === 'number'
          ? equipConfirmSnapshot.equipView
          : 0;
        sendUiCommand('player.switchEquipSet', { index: equipConfirmIndex }, {
          keys: [nodePendingKey('equip-set')],
          panels: ['equip', 'inv', 'header']
        }).catch(function (error) {
          reportUiCommandFailure(STR(1219), error, ['equip', 'inv', 'header']);
        });
      }
      return;
    }
    // 技能瀏覽器：切換篩選／群組／展開的階／終極進化選項（純介面狀態，不送指令）
    var sgbFilter = e.target.closest('[data-sgb-filter]');
    if (sgbFilter) {
      UI.sgBrowse.filter = sgbFilter.getAttribute('data-sgb-filter') || 'all';
      renderSkills();
      return;
    }
    var sgbGroup = e.target.closest('[data-sgb-group]');
    if (sgbGroup) {
      var nextGid = sgbGroup.getAttribute('data-sgb-group');
      sgbSelectGroup(nextGid, uiSkillsPanelSnapshot());
      renderSkills();
      return;
    }
    var sgbTier = e.target.closest('[data-sgb-tier]');
    if (sgbTier) {
      UI.sgBrowse.tier = Math.floor(Number(sgbTier.getAttribute('data-sgb-tier')) || 0);
      UI.sgBrowse.focus = 'tier';
      renderSkills();
      return;
    }
    var sgbUlt = e.target.closest('[data-sgb-ult]');
    if (sgbUlt) {
      UI.sgBrowse.ultFocus = Math.floor(Number(sgbUlt.getAttribute('data-sgb-ult')) || 0);
      UI.sgBrowse.focus = 'ult';
      renderSkills();
      return;
    }
    // 內測專用：技能全解鎖開關（等同 GM 指令 skill_unlock）
    var s2UnlockToggle = e.target.closest('#skill-unlock-toggle');
    if (s2UnlockToggle) {
      toggleSkillUnlockDev();
      return;
    }
    // 內測專用：新版技能群組整列一鍵滿級
    var s2RowMax = e.target.closest('[data-sg-max-group]');
    if (s2RowMax) {
      var maxGid = s2RowMax.getAttribute('data-sg-max-group');
      if (maxGid) {
        var isDev = (typeof isGMHost === 'function') ? isGMHost() : (typeof location !== 'undefined' && (location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.hostname === '::1'));
        if (isDev && typeof WorkerBridge !== 'undefined') {
          WorkerBridge.send('gm.exec', { line: 'skill2max ' + maxGid }).then(function (res) {
            if (res && res.message && typeof blog === 'function') {
              blog(STR(167, res.message), res.ok ? 'good' : 'bad');
            }
          });
        }
      }
      return;
    }
    var s2switch = e.target.closest('[data-skill2-ultswitch]');
    if (s2switch) {
      if (!s2switch.disabled) {
        var s2switchRef = String(s2switch.getAttribute('data-skill2-ultswitch')).split(':');
        runSkill2UltSwitch(s2switchRef[0], Number(s2switchRef[1]));
      }
      return;
    }
    // 新版技能群組：終極進化三選一（屬性值格式 "群組id:選項索引"）
    var s2up = e.target.closest('[data-skill2-ultpick]');
    if (s2up) {
      if (!s2up.disabled) {
        var s2upRef = String(s2up.getAttribute('data-skill2-ultpick')).split(':');
        runSkill2UltPick(s2upRef[0], Math.floor(Number(s2upRef[1]) || 0), s2up);
      }
      return;
    }
    // 新版技能群組：各階升級／一鍵滿級／降級／重置刪除（屬性值格式 "群組id:階索引"）
    var s2l = e.target.closest('[data-skill2-learn]');
    if (s2l) {
      if (s2l.disabled) return;
      var s2lRef = String(s2l.getAttribute('data-skill2-learn')).split(':');
      runSkill2UiAction('skill2.learn', s2lRef[0], Math.floor(Number(s2lRef[1]) || 0), s2l);
      return;
    }
    var s2m = e.target.closest('[data-skill2-max]');
    if (s2m) {
      if (s2m.disabled) return;
      var s2mRef = String(s2m.getAttribute('data-skill2-max')).split(':');
      runSkill2MaxAction(s2mRef[0], Math.floor(Number(s2mRef[1]) || 0), s2m);
      return;
    }
    var s2d = e.target.closest('[data-skill2-downgrade]');
    if (s2d) {
      var s2dRef = String(s2d.getAttribute('data-skill2-downgrade')).split(':');
      runSkill2UiAction('skill2.downgrade', s2dRef[0], Math.floor(Number(s2dRef[1]) || 0));
      return;
    }
    var s2del = e.target.closest('[data-skill2-delete]');
    if (s2del) {
      var s2delRef = String(s2del.getAttribute('data-skill2-delete')).split(':');
      var delGid = s2delRef[0];
      var delTier = Math.floor(Number(s2delRef[1]) || 0);
      var gObj = (typeof SKILLS2 !== 'undefined') ? SKILLS2[delGid] : null;
      var tierObj = gObj && gObj.tiers[delTier];
      var tierName = tierObj ? tierObj.name : STR(41);
      var confirmMsg = sgIsUltSlot(delGid, delTier)
        ? STR(828)
        : STR(829, tierName);
      showConfirmDialog(confirmMsg, function () {
        runSkill2DeleteAction(delGid, delTier);
      }, { title: STR(830), danger: true });
      return;
    }
    var eq = e.target.closest('[data-skill-equip]');
    if (eq) {
      var equipRef = eq.getAttribute('data-skill-equip');
      runSkillUiAction(
        'skill.equipLoadout', equipRef,
        'skill:' + equipRef,
        equipSkillToLoadout, ['skills']
      );
      return;
    }
  var uq = e.target.closest('[data-skill-unequip]');
    if (uq) {
      var unequipRef = uq.getAttribute('data-skill-unequip');
      UI.selectedSkillLoadoutIndex = -1;
      runSkillUiAction(
        'skill.unequipLoadout', unequipRef,
        'skill:' + unequipRef,
        unequipSkillFromLoadout, ['skills']
      );
      return;
    }
    // 點擊技能頁快捷格 → 同步技能瀏覽器焦點，並切換右上角小叉叉
    var loadoutSlotClick = e.target.closest('#skill-loadout .battle-skill-slot.equipped');
    if (loadoutSlotClick) {
      var idx = parseInt(loadoutSlotClick.getAttribute('data-slot-index'), 10);
      if (!isNaN(idx)) {
        UI.selectedSkillLoadoutIndex = (UI.selectedSkillLoadoutIndex === idx ? -1 : idx);
        var loadoutGid = sgGroupIdOf(loadoutSlotClick.getAttribute('data-skill-id') || loadoutSlotClick.getAttribute('data-sk'));
        if (loadoutGid !== null && typeof SKILLS2 !== 'undefined' && SKILLS2[loadoutGid]) {
          if (UI.sgBrowse.filter !== 'all' && sgbCategoryOf(loadoutGid) !== UI.sgBrowse.filter) UI.sgBrowse.filter = 'all';
          sgbSelectGroup(loadoutGid, uiSkillsPanelSnapshot());
        }
        renderSkills();
        if (loadoutGid !== null && typeof SKILLS2 !== 'undefined' && SKILLS2[loadoutGid]) {
          var loadoutItem = document.querySelector('#sgb-items [data-sgb-group="' + loadoutGid + '"]');
          if (loadoutItem && typeof loadoutItem.scrollIntoView === 'function') loadoutItem.scrollIntoView({ block: 'nearest' });
        }
      }
      return;
    }
    // 敵人情報 Tooltip（手機點擊支援）
    var etip = e.target.closest('#btn-enemy-tip') || e.target.closest('#btn-boss-tip') || e.target.closest('#btn-tower-result-boss-tip') || e.target.closest('#btn-tower-floor-boss-tip');
    if (etip) {
      var tip = $id('sk-tooltip');
      if (tip && tip.style.display === 'block' && UI.tooltipAnchor === etip && UI.tooltipOpenByClick) {
        hideTooltip();
        UI.tooltipOpenByClick = false;
      } else {
        showEnemyTooltip(etip);
        UI.tooltipOpenByClick = true;
      }
      return;
    }
    var btip = e.target.closest('[data-buff-tip]');
    if (btip) {
      var btipEl = $id('sk-tooltip');
      if (btipEl && btipEl.style.display === 'block' && UI.tooltipAnchor === btip && UI.tooltipOpenByClick) {
        hideTooltip();
        UI.tooltipOpenByClick = false;
      } else {
        showBuffTooltip(btip);
        UI.tooltipOpenByClick = true;
      }
      return;
    }
    var ebtip = e.target.closest('[data-enemy-buff-tip]');
    if (ebtip) {
      var ebtipEl = $id('sk-tooltip');
      if (ebtipEl && ebtipEl.style.display === 'block' && UI.tooltipAnchor === ebtip && UI.tooltipOpenByClick) {
        hideTooltip();
        UI.tooltipOpenByClick = false;
      } else {
        showEnemyBuffTooltip(ebtip);
        UI.tooltipOpenByClick = true;
      }
      return;
    }
  });

  // 屏蔽瀏覽器右鍵選單（輸入框除外，保留貼上存檔碼的能力）
  document.addEventListener('contextmenu', function (e) {
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    e.preventDefault();
  });

  // 屏蔽遊戲畫面文字反白；輸入框、文字區與可編輯元素保留正常選取功能。
  document.addEventListener('selectstart', function (e) {
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    e.preventDefault();
  });

  // 背包框外向下滾輪：物品超過目前可視排數時逐排展開，最多 9 排；框內仍由自身捲軸處理。
  document.addEventListener('wheel', function (e) {
    if (!inventoryBoxVisible() || e.deltaY <= 0) return;
    var target = e.target;
    if (target && target.closest && target.closest('#inv-section-box')) return;
    var box = $id('inventory-grid');
    if (!box) return;
    if (!box.hasAttribute('data-inventory-total-rows')) return;
    var totalRows = inventoryGridTotalRowCount(box);
    var currentRows = inventoryVisibleRows(totalRows, UI.inventoryVisibleRows);
    if (totalRows <= currentRows || currentRows >= INVENTORY_VISIBLE_ROWS_MAX) return;
    UI.inventoryVisibleRows = Math.min(INVENTORY_VISIBLE_ROWS_MAX, currentRows + 1, totalRows);
    renderInventory();
  }, { passive: true });

  var inventoryGrid = $id('inventory-grid');
  if (inventoryGrid && !inventoryGrid.__virtualScrollBound) {
    inventoryGrid.__virtualScrollBound = true;
    // 指標按下後，若捲動把同一個節點換成另一件裝備，該次點擊不能選到新物品。
    var pressedInventoryCell = null;
    inventoryGrid.addEventListener('pointerdown', function (e) {
      var tile = e.target.closest('.item-cell[data-id]');
      pressedInventoryCell = tile ? { tile: tile, id: tile.getAttribute('data-id'), source: tile.getAttribute('data-src') } : null;
    });
    inventoryGrid.addEventListener('click', function (e) {
      var pressed = pressedInventoryCell;
      pressedInventoryCell = null;
      if (e.detail && pressed && pressed.tile.contains(e.target) &&
        (pressed.id !== pressed.tile.getAttribute('data-id') || pressed.source !== pressed.tile.getAttribute('data-src'))) {
        e.stopPropagation();
      }
    }, true);
    inventoryGrid.addEventListener('scroll', function () {
      if (!inventoryBoxVisible()) return;
      if (!inventoryGrid.hasAttribute('data-inventory-total-rows')) return;
      if (inventoryGrid._invPaintNext) {
        inventoryGrid._invPaintNext = null;
        UI.inventoryEntryTab = UI.tab;
      }
      if (!UI.inventoryScrolling && typeof ForgedFx !== 'undefined') ForgedFx.setScrolling(inventoryGrid, true);
      UI.inventoryScrolling = true;
      if (UI.inventoryScrollTimer) clearTimeout(UI.inventoryScrollTimer);
      UI.inventoryScrollTimer = setTimeout(function () {
        UI.inventoryScrollTimer = null;
        UI.inventoryScrolling = false;
        if (typeof ForgedFx !== 'undefined') ForgedFx.setScrolling(inventoryGrid, false);
        if (UI.inventoryDetailRefreshPending) {
          UI.inventoryDetailRefreshPending = false;
          renderDetail();
        }
      }, 120);
      UI.pendingItemTooltip = null;
      UI.hoveredItemTooltip = null;
      hideTooltip();
      if (inventoryGrid.__virtualScrollFrame) return;
      var schedule = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : function (fn) { return setTimeout(fn, 0); };
      inventoryGrid.__virtualScrollFrame = schedule(function () {
        inventoryGrid.__virtualScrollFrame = 0;
        renderInventory(true);
      });
    }, { passive: true });
  }

  /* 主捲動區捲動期間不做懸停提示。
     捲動時游標不動，但格子在游標底下一路移過去，於是每經過一顆就送一次
     mouseover／mouseout——快速捲動技能頁時是每幀好幾則。每一則都會走到
     showSkillTooltip（實測平均 6ms、最大 12.7ms），而 positionSkTooltip 為了
     定位還要讀三次版面（getBoundingClientRect／offsetWidth／offsetHeight），
     每一次都是一輪強制版面重算。整個 UI 外殼又掛在 transform: scale() 底下
     （js/ui-scale.js），捲動本來就走主執行緒重繪，再加上這一串，Pixi 的 ticker
     就搶不到 frame——2026-09-12 回報的「快速捲動技能頁時戰鬥區幾乎完全停止」
     就是這個。

     作法與背包完全一致（見上面 inventory-grid 的 UI.inventoryScrolling）：
     捲動中掛旗標、最後一則捲動事件後 120ms 放掉，並在捲動開始時收起提示——
     錨點正在移動，留著只會畫在錯的位置。旗標只擋這個捲動區裡的目標，
     戰鬥區與左側屬性列的提示不受影響。 */
  var workspaceScroller = document.querySelector('#workspace-area main');
  var relicScroller = $id('relic-list');
  function markPanelScrolling() {
    if (!UI.panelScrolling) hideTooltip();
    UI.panelScrolling = true;
    if (UI.panelScrollTimer) clearTimeout(UI.panelScrollTimer);
    UI.panelScrollTimer = setTimeout(function () {
      UI.panelScrollTimer = null;
      UI.panelScrolling = false;
    }, 120);
  }
  // 遺物清單有自己的捲動容器，scroll 不會冒泡到 main。
  [workspaceScroller, relicScroller].forEach(function (scroller) {
    if (!scroller || scroller.__panelScrollBound) return;
    scroller.__panelScrollBound = true;
    scroller.addEventListener('scroll', markPanelScrolling, { passive: true });
    // 在滑過新卡片的 mouseover 之前先暫停提示。
    if (scroller === relicScroller) scroller.addEventListener('wheel', markPanelScrolling, { passive: true });
  });
  /* 捲動期間要略過的懸停事件：只認這個捲動區裡的目標。 */
  function panelScrollHoverSuppressed(e) {
    return !!(UI.panelScrolling && workspaceScroller && e && e.target &&
      workspaceScroller.contains(e.target));
  }

  // 離線收益彈窗：確認 / 右上 X / 點擊遮罩關閉
  var offlineModal = $id('offline-modal');
  if (offlineModal) {
    offlineModal.addEventListener('click', function (e) {
      if (e.target === offlineModal) closeOfflineSummary();
    });
    $id('offline-modal-close').addEventListener('click', closeOfflineSummary);
    $id('offline-modal-confirm').addEventListener('click', closeOfflineSummary);
  }

  // 技能拖曳排序 / 位置置換 helper
  function handleSkillLoadoutSwap(fromIndex, toIndex) {
    if (bossFightConfigLocked()) return;
    var pendingKey = nodePendingKey('skill-loadout');
    if (isUiCommandPending(pendingKey)) return;
    var skillsSnapshot = uiSkillsPanelSnapshot();
    var cap = skillViewLoadoutSize(skillsSnapshot);
    if (fromIndex < 0 || fromIndex >= cap || toIndex < 0 || toIndex >= cap || fromIndex === toIndex) return;

    var currentLoadout = skillViewLoadout(skillsSnapshot).slice();
    var maxIdx = Math.max(fromIndex, toIndex);
    while (currentLoadout.length <= maxIdx) {
      currentLoadout.push(null);
    }

    var tmp = currentLoadout[fromIndex] || null;
    currentLoadout[fromIndex] = currentLoadout[toIndex] || null;
    currentLoadout[toIndex] = tmp;

    while (currentLoadout.length > 0 && !currentLoadout[currentLoadout.length - 1]) {
      currentLoadout.pop();
    }

    UI.optimisticSkillLoadout = {
      values: currentLoadout,
      acknowledged: false
    };
    renderSkills();
    if (typeof renderBattleSkillBar === 'function') {
      renderBattleSkillBar();
    }
    sendUiCommand('skill.reorderLoadout', {
      from: fromIndex,
      to: toIndex
    }, {
      silentResultError: true,
      keys: pendingKey,
      panels: []
    }).then(function (result) {
      var error = uiCommandResultError(result);
      if (error) {
        UI.optimisticSkillLoadout = null;
        reportUiCommandFailure(STR(831), error, ['skills', 'battle']);
        renderSkills();
        if (typeof renderBattleSkillBar === 'function') renderBattleSkillBar();
        return;
      }
      if (UI.optimisticSkillLoadout) {
        UI.optimisticSkillLoadout.acknowledged = true;
      }
      requestPanelData('skills', true);
    }, function (error) {
      UI.optimisticSkillLoadout = null;
      reportUiCommandFailure(STR(831), error, ['skills', 'battle']);
      renderSkills();
      if (typeof renderBattleSkillBar === 'function') renderBattleSkillBar();
    });
  }

  // 技能拖曳排序 / 位置置換（支援技能頁與戰鬥區快捷列）
  var draggedSlotIndex = null;

  document.addEventListener('dragstart', function (e) {
    if (bossFightConfigLocked()) { draggedSlotIndex = null; e.preventDefault(); return; }
    var slot = e.target.closest('.battle-skill-slot.equipped, .loadout-slot.filled');
    if (!slot) {
      if (UI.gemBrowse.tool === 'resonance' && e.target.closest('#gem-focus [data-gres-gem][draggable="true"]')) return;
      if (UI.gemBrowse.tool === 'convert' && e.target.closest('#gem-focus [data-gconv-gem][draggable="true"]')) return;
      if (UI.gemBrowse.tool === 'dismantle' && e.target.closest('#gem-focus [data-gdis-gem][draggable="true"]')) return;
      // 保留技能排序與共鳴／轉換寶石拖曳；其餘圖片／文字不啟動原生拖曳。
      e.preventDefault();
      return;
    }
    var idx = slot.getAttribute('data-slot-index') || slot.getAttribute('data-index');
    if (idx === null || idx === undefined) return;
    draggedSlotIndex = parseInt(idx, 10);
    hideTooltip();
    e.dataTransfer.setData('text/plain', String(draggedSlotIndex));
    e.dataTransfer.effectAllowed = 'move';
    slot.classList.add('dragging');
  });

  document.addEventListener('dragover', function (e) {
    if (draggedSlotIndex === null) return;
    // 接住技能拖曳以免瀏覽器顯示禁止游標；只有合法槽位能真正交換。
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    var slot = e.target.closest('.battle-skill-slot, .loadout-slot');
    if (slot && !slot.classList.contains('locked')) {
      slot.classList.add('drag-over');
    }
  });

  document.addEventListener('dragleave', function (e) {
    var slot = e.target.closest('.battle-skill-slot, .loadout-slot');
    if (slot) slot.classList.remove('drag-over');
  });

  document.addEventListener('drop', function (e) {
    if (draggedSlotIndex === null) return;
    e.preventDefault();
    var slot = e.target.closest('.battle-skill-slot, .loadout-slot');
    if (slot && !slot.classList.contains('locked')) {
      slot.classList.remove('drag-over');
      var fromIndex = parseInt(e.dataTransfer.getData('text/plain'), 10);
      if (isNaN(fromIndex) && draggedSlotIndex !== null) fromIndex = draggedSlotIndex;
      var toIndexStr = slot.getAttribute('data-slot-index') || slot.getAttribute('data-index');
      var toIndex = parseInt(toIndexStr, 10);

      if (!isNaN(fromIndex) && !isNaN(toIndex) && fromIndex !== toIndex) {
        handleSkillLoadoutSwap(fromIndex, toIndex);
      }
    }
    draggedSlotIndex = null;
  });

  document.addEventListener('dragend', function (e) {
    var slot = e.target.closest('.battle-skill-slot, .loadout-slot');
    if (slot) slot.classList.remove('dragging');
    document.querySelectorAll('.drag-over, .dragging').forEach(function (el) {
      el.classList.remove('drag-over', 'dragging');
    });
    draggedSlotIndex = null;
  });

  var _lastMouseX = 0, _lastMouseY = 0;
  document.addEventListener('mousemove', function (e) {
    _lastMouseX = e.clientX;
    _lastMouseY = e.clientY;
  }, { passive: true });

  // 懸停提示（事件委派）
  document.addEventListener('mouseover', function (e) {
    // 技能拖曳期間不重開提示；drop／dragend會清除既有拖曳狀態。
    if (draggedSlotIndex !== null) return;
    // 捲動中不建提示（見 initUI 的 workspaceScroller 繫結說明）
    if (panelScrollHoverSuppressed(e)) return;
    var tipBtn = e.target.closest('[data-tip]');
    if (tipBtn) { showStatTooltip('', tipBtn.getAttribute('data-tip'), tipBtn); return; }
    var buffTipHover = e.target.closest('[data-buff-tip]');
    if (buffTipHover) { showBuffTooltip(buffTipHover); return; }
    var enemyBuffTipHover = e.target.closest('[data-enemy-buff-tip]');
    if (enemyBuffTipHover) { showEnemyBuffTooltip(enemyBuffTipHover); return; }
    var talentTipHover = e.target.closest('[data-talent-tip]');
    if (talentTipHover) { showTalentTooltip(talentTipHover.getAttribute('data-talent-tip'), talentTipHover); return; }

    var merchantEquipment = e.target.closest('[data-merchant-equipment]');
    if (merchantEquipment) {
      var merchantStock = ((uiTowerPanelSnapshot() || {}).merchant || {}).shop;
      var merchantItem = merchantStock && merchantStock.items[Number(merchantEquipment.getAttribute('data-merchant-equipment'))];
      if (merchantItem && merchantItem.equipment) showItemTooltip(merchantItem.equipment, merchantEquipment);
      return;
    }
    // 神鑄法陣裝備槽：顯示完整裝備詳情（寶石槽走上方 data-tip 分支）
    var fSlotEl = e.target.closest('.forge-slot.filled[data-forge-slot]');
    if (fSlotEl) {
      var forgeTooltipSnapshot = uiForgePanelSnapshot();
      var forgeTooltipState = forgeViewState(forgeTooltipSnapshot);
      var fSlotIt = forgeViewSlots(forgeTooltipState)[parseInt(fSlotEl.getAttribute('data-forge-slot'), 10)];
      if (fSlotIt && fSlotIt.kind !== 'gem') {
        showItemTooltip(fSlotIt, fSlotEl, { hint: STR(832) });
        return;
      }
    }

    var eqCell = e.target.closest('.item-cell[data-id]') || e.target.closest('.eq-slot.filled[data-id]');
    if (eqCell) {
      if (UI.inventoryScrolling && eqCell.classList.contains('item-cell')) return;
      // mouseover bubbles through the cell's icon/labels; do not restart the
      // tooltip while moving between descendants of the same cell.
      if (e.relatedTarget && eqCell.contains && eqCell.contains(e.relatedTarget)) return;
      var tooltipId = eqCell.getAttribute('data-id');
      var cellSrc = eqCell.getAttribute('data-src');
      // 神鑄頁借用的背包格（forgeinv）也是摘要資料，一樣要向 Worker 取完整裝備才有提示
      var needsInventoryDetail = cellSrc === 'inv' || cellSrc === 'forgeinv';
      if (needsInventoryDetail && uiPanelRefreshScheduled) return;
      UI.hoveredItemTooltip = { id: tooltipId, anchor: eqCell };
      var it = findItemById(tooltipId, needsInventoryDetail);
      if (it) { showItemTooltip(it, eqCell); return; }
      if (needsInventoryDetail) {
        // Do not leave the previous item's card visible while the requested
        // inventory detail is being fetched for this anchor.
        hideTooltip();
        UI.pendingItemTooltip = { id: tooltipId, anchor: eqCell };
        requestPanelData('inv', true, { items: false, detailIds: [tooltipId] });
        return;
      }
    }

    if (e.target.closest('[data-point-key]')) { hideTooltip(); return; }
    var genericTip = e.target.closest('[data-tt-title]');
    if (genericTip) {
      showStatTooltip(genericTip.getAttribute('data-tt-title'), genericTip.getAttribute('data-tt-desc') || '', genericTip);
      return;
    }

    var ultTipCard = e.target.closest('[data-sgb-ult][data-sk]');
    if (ultTipCard) {
      if (e.relatedTarget && ultTipCard.contains(e.relatedTarget)) return;
      showSkillTooltip(ultTipCard.getAttribute('data-sk'), ultTipCard);
      return;
    }
    var etip = e.target.closest('#btn-enemy-tip') || e.target.closest('#btn-boss-tip') || e.target.closest('#btn-tower-result-boss-tip') || e.target.closest('#btn-tower-floor-boss-tip');
    if (etip) { showEnemyTooltip(etip); return; }
    if (e.target.closest('button') || e.target.closest('.btn')) {
      hideTooltip();
      return;
    }
    var cell = e.target.closest('[data-sk]');
    if (cell) {
      // mouseover 會在技能格子內部元素之間冒泡；同一格不應重新計算 tooltip。
      if (e.relatedTarget && cell.contains && cell.contains(e.relatedTarget)) return;
      showSkillTooltip(cell.getAttribute('data-sk'), cell);
      return;
    }
    var statRow = e.target.closest('.stat-row[data-tt-title]');
    if (statRow) { showStatTooltip(statRow.getAttribute('data-tt-title'), statRow.getAttribute('data-tt-desc'), statRow); return; }
  });
  document.addEventListener('mouseout', function (e) {
    // 捲動中不收提示：捲動開始時已經收過一次，這裡再跑只是白做一串 closest
    if (panelScrollHoverSuppressed(e)) return;
    var outCell = e.target.closest('[data-merchant-equipment]') || e.target.closest('.item-cell[data-id]') || e.target.closest('.eq-slot.filled[data-id]') || e.target.closest('.forge-slot.filled[data-forge-slot]');
    if (outCell) {
      if (UI.inventoryScrolling && outCell.classList.contains('item-cell')) return;
      // Leaving a child element (icon, level, badge) is not leaving the item
      // cell; keep its tooltip alive until the whole cell is exited.
      if (e.relatedTarget && outCell.contains && outCell.contains(e.relatedTarget)) return;

      if (!document.documentElement.contains(outCell)) {
        try {
          var elUnder = document.elementFromPoint(_lastMouseX, _lastMouseY);
          var matchCell = elUnder && elUnder.closest && elUnder.closest('.item-cell[data-id], .eq-slot.filled[data-id], .forge-slot.filled[data-forge-slot]');
          if (matchCell) {
            UI.tooltipAnchor = matchCell;
            if (UI.hoveredItemTooltip) UI.hoveredItemTooltip.anchor = matchCell;
            return;
          }
        } catch (_) {}
      }
      if (UI.hoveredItemTooltip && UI.hoveredItemTooltip.anchor === outCell) {
        UI.hoveredItemTooltip = null;
      }
      hideTooltip();
      return;
    }

    if (e.target.closest('[data-sk]') || e.target.closest('.stat-row[data-tt-title]') ||
      e.target.closest('[data-tt-title]') ||
      e.target.closest('[data-talent-tip]') ||
      e.target.closest('#btn-enemy-tip') ||
      e.target.closest('#btn-boss-tip') || e.target.closest('#btn-tower-result-boss-tip') || e.target.closest('#btn-tower-floor-boss-tip') ||
      e.target.closest('[data-tip]') || e.target.closest('[data-buff-tip]') ||
      e.target.closest('[data-enemy-buff-tip]') ||
      e.target.closest('.battle-skill-slot')) {
      var outTipCell = e.target.closest('[data-sk]') || e.target.closest('.battle-skill-slot');
      // 舊卡片的延遲 mouseout 不得關掉重繪後已接回新卡片的提示。
      if (outTipCell && outTipCell !== UI.tooltipAnchor && !document.documentElement.contains(outTipCell)) return;
      if (outTipCell && e.relatedTarget && outTipCell.contains && outTipCell.contains(e.relatedTarget)) return;
      hideTooltip();
    }
  });

  // 戰鬥區技能欄點擊：不跳出升級彈窗，一律直接跳轉技能頁
  document.addEventListener('click', function (e) {
    var bss = e.target.closest('#battle-skill-bar .battle-skill-slot');
    if (!bss || bss.classList.contains('locked')) return;
    var tabBtn = document.querySelector('.tab-btn[data-tab="skills"]');
    if (tabBtn) tabBtn.click();
    var skId = bss.getAttribute('data-skill-id') || bss.getAttribute('data-sk');
    // 新版技能群組：直接在技能瀏覽器選中該群組（清單沿用目前篩選，被篩掉就切回全部）
    var bssGid = sgGroupIdOf(skId);
    if (bssGid !== null && typeof SKILLS2 !== 'undefined' && SKILLS2[bssGid]) {
      if (UI.sgBrowse.filter !== 'all' && sgbCategoryOf(bssGid) !== UI.sgBrowse.filter) UI.sgBrowse.filter = 'all';
      sgbSelectGroup(bssGid, uiSkillsPanelSnapshot());
      renderSkills();
      var bssItem = document.querySelector('#sgb-items [data-sgb-group="' + bssGid + '"]');
      if (bssItem && typeof bssItem.scrollIntoView === 'function') bssItem.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (skId) {
      try {
        var targetCell = document.querySelector('#skill-trees [data-sk="' + CSS.escape(skId) + '"], #skill-loadout [data-sk="' + CSS.escape(skId) + '"]');
        if (targetCell && typeof targetCell.scrollIntoView === 'function') {
          targetCell.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      } catch (_) {}
    }
  });

  // 寶石合成：種類與階級來自寶石庫與十階列，共用逐階配方。
  var fuseBtn = $id('fuse-btn');
  if (fuseBtn) {
    fuseBtn.addEventListener('click', function () { if (typeof runGemCompose === 'function') runGemCompose(false); });
    $id('fuse-all-btn').addEventListener('click', function () { if (typeof runGemCompose === 'function') runGemCompose(true); });
    $id('fuse-max-btn').addEventListener('click', function () { if (typeof runGemCompose === 'function') runGemCompose(true, true); });
  }

  // 符文頁（符文真言）：由 js/ui-runeword.js 綁定
  if (typeof initRuneUi === 'function') initRuneUi();
  // 寶石共鳴工具：由 js/ui-gem-resonance.js 綁定
  if (typeof initGemResonanceUi === 'function') initGemResonanceUi();

  // 寶石頁：寶石庫分類／選取、工坊分頁切換
  var gemsTab = $id('tab-gems');
  if (gemsTab && gemsTab.addEventListener) {
    gemsTab.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var chip = t.closest('[data-gem-filter]');
      if (chip) {
        if (UI.gemBrowse.tool === 'resonance') UI.gemBrowse.resFilter = chip.getAttribute('data-gem-filter');
        else UI.gemBrowse.filter = chip.getAttribute('data-gem-filter');
        renderGems();
        return;
      }
      var lvBtn = t.closest('[data-gem-lv]');
      if (lvBtn) {
        // 共鳴由共鳴模組鑲入，轉換暫放原料，合成／拆解只選階級。
        if (UI.gemBrowse.tool === 'convert') stageGemConvert(UI.gemBrowse.sel, Number(lvBtn.getAttribute('data-gem-lv')), e.shiftKey);
        else if (UI.gemBrowse.tool === 'dismantle' && typeof stageGemDismantle === 'function') stageGemDismantle(UI.gemBrowse.sel, Number(lvBtn.getAttribute('data-gem-lv')), e.shiftKey);
        else if (UI.gemBrowse.tool !== 'resonance') setGemFuseLevel(lvBtn.getAttribute('data-gem-lv'));
        return;
      }
      var pick = t.closest('[data-gem-pick]');
      if (pick) {
        selectGemType(pick.getAttribute('data-gem-pick'));
        return;
      }
      var divinePick = t.closest('[data-divine-gem-pick]');
      if (divinePick) {
        selectDivineGem(divinePick.getAttribute('data-divine-gem-pick'));
        return;
      }
      var toolBtn = t.closest('[data-gem-tool-btn]');
      if (toolBtn) setGemTool(toolBtn.getAttribute('data-gem-tool-btn'));
    });
    var gemOwnedOnly = $id('gem-owned-only');
    if (gemOwnedOnly) {
      gemOwnedOnly.addEventListener('change', function () {
        UI.gemBrowse.ownedOnly = !!gemOwnedOnly.checked;
        renderGems();
      });
    }
  }

  // 天賦頁：轉數分頁（未達轉數也能預覽；選取節點顯示原地升降級）
  var talentTab = $id('tab-talents');
  if (talentTab && talentTab.addEventListener) {
    talentTab.addEventListener('click', function (e) {
      var tierBtn = e.target && e.target.closest ? e.target.closest('[data-talent-turn]') : null;
      if (!tierBtn) return;
      var turn = parseInt(tierBtn.getAttribute('data-talent-turn'), 10);
      if (!TALENT_TREES[turn]) return;
      UI.selTalent = null;
      UI.talentBrowse.turn = turn;
      renderTalents();
    });
  }

  // 高塔頁：塔別分頁、點選樓層（樓層列是 role=button 的 div，補上 Enter／空白鍵）
  var towerList = $id('tower-list-wrap');
  if (towerList && towerList.addEventListener) {
    towerList.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var tierBtn = t.closest('[data-tower-tier]');
      if (tierBtn) {
        var tierId = tierBtn.getAttribute('data-tower-tier');
        var tierDef = towerTiers().filter(function (x) { return x.id === tierId; })[0];
        if (!tierDef) return;
        var towerSnap = uiTowerPanelSnapshot();
        var towerHighest = Math.max(0, (towerSnap && towerSnap.tower && towerSnap.tower.highest) || 0);
        // 換塔時停在該塔「下一個可挑戰」的樓層；整座塔都通關了就停在頂樓
        towerSelectFloor(Math.max(tierDef.start, Math.min(tierDef.end, towerHighest + 1)));
        UI._scrollTower = true;
        renderTower();
        return;
      }
      var floorRow = t.closest('[data-tower-pick]');
      if (floorRow) towerSelectFloor(parseInt(floorRow.getAttribute('data-tower-pick'), 10));
    });
    towerList.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var floorRow = e.target && e.target.closest ? e.target.closest('[data-tower-pick]') : null;
      if (!floorRow) return;
      e.preventDefault();
      towerSelectFloor(parseInt(floorRow.getAttribute('data-tower-pick'), 10));
    });
  }

  // 寶石轉換（九宮格）
  initGemConvertUi();

  // 寶石合成與拆解九宮格
  if (typeof initGemWorkshopUi === 'function') initGemWorkshopUi();

  var merchantOpen = $id('mystery-merchant-open');
  if (merchantOpen) merchantOpen.addEventListener('click', function () {
    if (merchantOpen.disabled) return;
    sendGemUiCommand('merchant.open', {}, 'merchant-session', ['tower', 'header', 'gems']);
  });
  var merchantBack = $id('merchant-back');
  if (merchantBack) merchantBack.addEventListener('click', function () {
    sendGemUiCommand('merchant.close', {}, 'merchant-close', ['tower', 'header']);
  });
  // 神祕商人
  var shopBuyAll = $id('shop-buy-all');
  if (shopBuyAll) {
    shopBuyAll.addEventListener('click', function () {

      sendGemUiCommand(
        'gem.shopBuyAll',
        {},
        'gem-shop',
        ['tower', 'gems', 'header', 'inv'],
        function (result) {
          if (result.bought > 0) {
            blog(STR(837, result.bought) + ' <img src="images/icon_gold.png" class="res-icon">' + fmt(result.spent), 'good', 'factory');
          } else {
            blog(STR(838), 'warn');
          }
        }
      );
      return;
    });
    $id('shop-refresh').addEventListener('click', function () {

      sendGemUiCommand(
        'gem.shopRefresh',
        {},
        'gem-shop',
        ['tower', 'gems', 'header', 'inv'],
        function () {
          blog(STR(839), 'info', 'factory');
        }
      );
      return;
    });
    var upgradeBtn = $id('shop-upgrade');
    if (upgradeBtn) {
      upgradeBtn.addEventListener('click', function () {
        var upgradeFeedback = makeUpgradeSuccessFeedback(this, 'gem.shopUpgrade');
        sendGemUiCommand(
          'gem.shopUpgrade',
          {},
          'gem-shop',
          ['tower', 'gems', 'header', 'inv'],
          function (result) {
            upgradeFeedback(result);
            blog(STR(840), 'good', 'factory');
          }
        );
        return;
      });
    }
  }

  // 日誌篩選
  var logFilter = $id('log-filter');
  if (logFilter) {
    function applyLogFilter(v) {
      var b = $id('battle-log');
      if (!b) return;
      b.style.display = 'block';
      b.className = 'log' + (v === 'all' ? '' : ' filter-' + v);
    }
    logFilter.addEventListener('change', function (e) { applyLogFilter(e.target.value); });
    applyLogFilter(logFilter.value || 'all');
  }

  // 詳細戰鬥日誌視窗
  var detailLogBtn = $id('btn-detail-log');
  var summaryDetailLogBtn = $id('btn-summary-detail-log');
  var detailLogModal = $id('detail-log-modal');
  var detailLogClose = $id('detail-log-close');
  var detailLogFilter = $id('detail-log-filter');
  var detailLogClear = $id('detail-log-clear');
  function closeDetailLog() {
    if (!detailLogModal) return;
    detailLogModal.style.display = 'none';
    detailLogModal.setAttribute('aria-hidden', 'true');
  }
  function openDetailLog() {
    if (!detailLogModal) return;
    var mainFilter = $id('log-filter');
    if (detailLogFilter) detailLogFilter.value = mainFilter ? mainFilter.value : 'all';
    renderDetailLog();
    detailLogModal.style.display = 'flex';
    detailLogModal.setAttribute('aria-hidden', 'false');
  }
  if (detailLogModal) {
    if (detailLogBtn) detailLogBtn.addEventListener('click', openDetailLog);
    if (summaryDetailLogBtn) summaryDetailLogBtn.addEventListener('click', openDetailLog);
    if (detailLogClose) detailLogClose.addEventListener('click', closeDetailLog);
    detailLogModal.addEventListener('click', function (e) {
      if (e.target === detailLogModal) closeDetailLog();
    });
    if (detailLogFilter) detailLogFilter.addEventListener('change', renderDetailLog);
    if (detailLogClear) detailLogClear.addEventListener('click', function () {
      DETAIL_LOG_HISTORY.length = 0;
      renderDetailLog();
    });
  }

  // 熔爐詳細日誌視窗
  var nfDetailLogBtn = $id('btn-newforge-log-detail');
  var nfDetailLogModal = $id('newforge-detail-log-modal');
  var nfDetailLogClose = $id('newforge-detail-log-close');
  var nfDetailLogClear = $id('newforge-detail-log-clear');
  var nfDetailLogPause = $id('btn-newforge-log-pause');

  function closeNfDetailLog() {
    if (!nfDetailLogModal) return;
    nfDetailLogModal.style.display = 'none';
    nfDetailLogModal.setAttribute('aria-hidden', 'true');
    if (newForgeLogStatsInterval) {
      clearInterval(newForgeLogStatsInterval);
      newForgeLogStatsInterval = null;
    }
  }

  if (nfDetailLogBtn && nfDetailLogModal) {
    nfDetailLogBtn.addEventListener('click', function () {
      if (!newForgeLogStartTime && NEWFORGE_LOG_HISTORY.length > 0) {
        newForgeLogStartTime = Date.now();
      }
      renderNewForgeDetailLog();
      nfDetailLogModal.style.display = 'flex';
      nfDetailLogModal.setAttribute('aria-hidden', 'false');

      if (newForgeLogStatsInterval) clearInterval(newForgeLogStatsInterval);
      newForgeLogStatsInterval = setInterval(function () {
        renderNewForgeLogStats();
      }, 1000);
    });
    if (nfDetailLogClose) nfDetailLogClose.addEventListener('click', closeNfDetailLog);
    nfDetailLogModal.addEventListener('click', function (e) {
      if (e.target === nfDetailLogModal) closeNfDetailLog();
    });
    if (nfDetailLogClear) {
      nfDetailLogClear.addEventListener('click', function () {
        NEWFORGE_LOG_HISTORY.length = 0;
        clearPendingLogDom('newforge-log');
        newForgeLogStartTime = null;
        resetNewForgeCumulativeStats();
        var box = $id('newforge-log');
        if (box) box.innerHTML = '';
        renderNewForgeDetailLog();
      });
    }
    if (nfDetailLogPause) {
      nfDetailLogPause.addEventListener('click', function () {
        window.newForgeLogPaused = !window.newForgeLogPaused;
        if (window.newForgeLogPaused) {
          nfDetailLogPause.textContent = STR(1462);
          nfDetailLogPause.classList.remove('warn');
          nfDetailLogPause.classList.add('good');
        } else {
          nfDetailLogPause.textContent = STR(1463);
          nfDetailLogPause.classList.remove('good');
          nfDetailLogPause.classList.add('warn');
          refreshNewForgeMainLog();
          renderNewForgeDetailLog();
        }
      });
    }
  }

  var pipBtn = $id('btn-pip');
  if (pipBtn) {
    if (miniShortcutEnabled()) {
      pipBtn.setAttribute('data-str-attr', 'data-tt-title:2570;data-tt-desc:583;aria-label:2570');
      pipBtn.setAttribute('data-tt-title', STR(2570));
      pipBtn.setAttribute('aria-label', STR(2570));
    }
    pipBtn.addEventListener('click', openMiniWindow);
  }
  document.addEventListener('keydown', handleMiniShortcut);

  // 世界地圖沿用既有場景切換指令，不在主執行緒寫進度。
  if (typeof WorldMapUI !== 'undefined') WorldMapUI.init();

  // 階段控制
  var handlePauseClick = function () {
    sendUiCommand('combat.togglePaused', {}, {
      keys: [nodePendingKey('combat-pause')], panels: ['battle']
    }).catch(function (error) {
      reportUiCommandFailure(STR(662), error, ['battle']);
    });
  };
  var combatPauseBtn = $id('btn-combat-pause');
  if (combatPauseBtn) combatPauseBtn.addEventListener('click', handlePauseClick);
  var detailCombatPauseBtn = $id('btn-detail-combat-pause');
  if (detailCombatPauseBtn) detailCombatPauseBtn.addEventListener('click', handlePauseClick);
  bindStageHoldButton('st-prev', -1);
  bindStageHoldButton('st-next', 1);
  $id('st-max').addEventListener('click', function () {
    sendUiCommand('stage.goMax', {}, {
      keys: [nodePendingKey('stage')], panels: ['battle', 'header']
    }).catch(function (error) {
      reportUiCommandFailure(STR(185), error, ['battle', 'header']);
    });
  });
  initStageAutoButton();

  // 裝備 / 背包點擊（事件委派）
  document.addEventListener('click', function (e) {
    var poolBtn = e.target.closest('[data-affix-pool-toggle]');
    if (poolBtn) {
      toggleAffixPool(poolBtn);
      return;
    }
    if (!e.target.closest('#affix-pool-overlay')) hideAffixPool();
    if (!e.target.closest('#forge-stone-center, #forge-stone-popover')) closeForgeStonePicker();
    // 神鑄：法陣槽位取回；中央材料格開啟數量選擇。
    var fslot = e.target.closest('[data-forge-slot]');
    if (fslot) {
      if (isUiCommandPending(nodePendingKey('forge'))) return;
      if (fslot.classList.contains('filled')) {
        var forgeSlotIndex = parseInt(fslot.getAttribute('data-forge-slot'), 10);
        var forgeRemovePanels = UI.forgeInvTab === 'gems' ? ['forge', 'gems'] : ['forge', 'inv', 'gems'];

        sendUiCommand('forge.removeItem', { slotIndex: forgeSlotIndex }, {
          keys: [nodePendingKey('forge')],
          panels: forgeRemovePanels
        }).catch(function (error) {
          reportUiCommandFailure(STR(1345), error, forgeRemovePanels);
        });
      }
      return;
    }
    if (e.target.closest('#forge-stone-center')) {
      var current = forgeViewState(uiForgePanelSnapshot());
      if (!current || current.operation === 'enchant' || current.crafting || isUiCommandPending(nodePendingKey('forge'))) return;
      UI.forgeStoneOpen = !UI.forgeStoneOpen;
      $id('forge-stone-popover').hidden = !UI.forgeStoneOpen;
      $id('forge-stone-center').setAttribute('aria-expanded', String(UI.forgeStoneOpen));
      return;
    }
    // 神鑄寶石頁：點擊寶石放入法陣
    var fgem = e.target.closest('[data-forge-gem]');
    if (fgem) {
      if (isUiCommandPending(nodePendingKey('forge'))) return;
      var gp = fgem.getAttribute('data-forge-gem').split(':');
      var forgeGemLevel = parseInt(gp[1], 10);

      sendUiCommand('forge.placeGem', { type: gp[0], level: forgeGemLevel }, {
        keys: [nodePendingKey('forge')],
        panels: ['forge', 'gems']
      }).catch(function (error) {
        reportUiCommandFailure(STR(1625), error, ['forge', 'gems']);
      });
      return;
    }
    var cell = e.target.closest('.item-cell, .eq-slot');
    if (cell) {
      var itemSource = cell.getAttribute('data-src');
      // 共用格線換頁後可能先顯示上一頁的格子，等這頁的格子畫好才接受操作。
      if ((itemSource === 'forgeinv' && UI.tab !== 'forge') || (itemSource === 'inv' && UI.tab === 'forge')) return;
      // Clicking selects the item for the detail pane; do not keep the
      // pre-click hover card alive and compete with the next hover target.
      hideTooltip();
      UI.pendingItemTooltip = null;
      // 神鑄背包：點擊裝備直接放入法陣（成功後清除殘留選取，防止跨分頁誤操作）
      if (itemSource === 'forgeinv') {
        if (isUiCommandPending(nodePendingKey('forge'))) return;
        var fid = cell.getAttribute('data-id');

        sendUiCommand('forge.placeItem', { itemId: fid }, {
          keys: [nodePendingKey('forge'), itemPendingKey(fid)],
          panels: ['forge', 'inv', 'equip', 'header']
        }).catch(function (error) {
          reportUiCommandFailure(STR(1348), error, ['forge', 'inv', 'equip', 'header']);
        });
        return;
      }
      if (cell.classList.contains('empty')) {
        var emptySlot = cell.getAttribute('data-slot');
        if (UI.sel && UI.sel.source === 'equip-slot' && UI.sel.slot === emptySlot) {
          UI.sel = null;
        } else {
          UI.sel = { source: 'equip-slot', slot: emptySlot };
        }
        UI.lastEquipSlot = emptySlot;
        rememberEquipmentSelection();
      } else {
        selectFilledCell(cell);
      }
      renderDetail();
      return;
    }
    // 洗煉模式：點詞條只切換選取，執行入口在下方紅色按鈕。
    var socketPick = e.target.closest('#detail-pane [data-socket-pick]');
    if (socketPick) {
      var socketIt = findSelItem(), socketMode = equipSlotPageModeFor(socketIt);
      var socketIdx = parseInt(socketPick.getAttribute('data-socket-pick'), 10);
      if (socketMode && !socketMode.engraving && !isUiCommandPending(itemPendingKey(socketIt.id)) && socketIdx >= 0 && socketIdx < equipSlotsOf(socketIt, socketMode.mode).length) {
        socketMode.selIdx = socketIdx;
        delete socketMode.advanceFrom;
        if (!syncEquipSocketControls(socketIt, socketMode)) renderDetail();
      }
      return;
    }
    var rrPick = e.target.closest('#detail-pane [data-reroll-pick]');
    if (rrPick) {
      var pickIt = findSelItem();
      var pickIdx = parseInt(rrPick.getAttribute('data-reroll-pick'), 10);
      var pickMode = equipRerollModeFor(pickIt);
      if (pickMode && pickMode.selIdx !== pickIdx) {
        selectEquipRerollAffix(pickIt, pickIdx);
        renderDetail();
      }
      return;
    }
    var actBtn = e.target.closest('#detail-pane .btn, #equip-action-bar .btn');
    if (actBtn) {
      if (actBtn.disabled) return;
      var act = actBtn.getAttribute('data-act');
      if ((act === 'toggle-rune' || act === 'engrave-rune') && !equipRuneUiUnlocked()) return;
      if (act === 'engrave-rune') { engraveRuneDrafts(); return; }
      if (act === 'toggle-socket' || act === 'toggle-rune') {
        var matIt = findSelItem();
        if (!matIt) return;
        UI.equipRerollMode = null;
        var wantMode = act === 'toggle-socket' ? 'socket' : 'rune';
        var curMode = UI.equipMatMode && UI.equipMatMode.itemId === matIt.id ? UI.equipMatMode.mode : null;
        UI.equipMatMode = curMode === wantMode ? UI.equipMatMode : { itemId: matIt.id, mode: wantMode };
        equipSlotModeFor(matIt, wantMode);
        hideTooltip();
        renderDetail();
        return;
      }
      /* 初次按「洗煉」只進入模式；再次點擊紅色按鈕走下方 detailAction 執行。
         洗煉模式下按「強化」只切回強化，不直接強化，避免切分頁時誤花資源 */
      var actionItem = findSelItem();
      var actionMatMode = actionItem && UI.equipMatMode && UI.equipMatMode.itemId === actionItem.id;
      if (act === 'toggle-reroll' || (act === 'upgrade' && (equipRerollModeFor(actionItem) || actionMatMode))) {
        var rrIt = findSelItem();
        if (!rrIt) return;
        if (act === 'upgrade') { UI.equipRerollMode = null; UI.equipMatMode = null; }
        else {
          selectEquipRerollAffix(rrIt, 0);
          UI.equipMatMode = null;
        }
        hideTooltip();
        renderDetail();
        return;
      }
      detailAction(act, actBtn);
      return;
    }
    // 寶石鑲嵌 / 取下
    var gs = e.target.closest('[data-gem-socket]');
    if (gs) {
      if (!gs.disabled) socketSelectedGem(gs.getAttribute('data-gem-socket'), parseInt(gs.getAttribute('data-gem-level'), 10), null);
      return;
    }
    var sr = e.target.closest('[data-socket-remove]');
    if (sr) {
      var uit = findSelItem();
      if (uit && UI.tab === 'equip' && equipSocketModeFor(uit)) {
        if (sr.disabled || isUiCommandPending(itemPendingKey(uit.id))) return;
        sendUiCommand('gem.unsocket', {
          itemId: uit.id,
          index: parseInt(sr.getAttribute('data-socket-remove'), 10)
        }, {
          keys: [itemPendingKey(uit.id)],
          panels: ['inv', 'equip', 'gems', 'header']
        }).catch(function (error) {
          reportUiCommandFailure(STR(1592), error, ['inv', 'equip', 'gems', 'header']);
        });
        return;
      }
      return;
    }
    // 寶石商店：單顆購買
    var sb = e.target.closest('[data-shop-buy]');
    if (sb) {
      if (sb.disabled || isUiCommandPending(nodePendingKey('gem-shop'))) return;
      var shopIndex = parseInt(sb.getAttribute('data-shop-buy'), 10);

      sendGemUiCommand(
        'gem.shopBuy',
        { index: shopIndex },
        ['gem-shop', merchantPurchasePendingRef(shopIndex)],
        ['tower', 'gems', 'header', 'inv'],
        null,
        function (error) { showMerchantPurchaseError(sb, error); }
      );
      return;
    }
    // 符文鑲嵌（符文鑲嵌頁點符文圖示，鑲進選中的孔）／取消暫放／抹除（孔右側的按鈕）
    var rsk = e.target.closest('[data-rune-socket]');
    if (rsk) {
      if (!rsk.disabled) socketRuneToSelected(rsk.getAttribute('data-rune-socket'));
      return;
    }
    var rud = e.target.closest('[data-rune-undraft]');
    if (rud) {
      var udIt = findSelItem(), udMode = udIt && equipRuneModeFor(udIt);
      if (udMode && !udMode.engraving && !isUiCommandPending(itemPendingKey(udIt.id)) && !rud.disabled) {
        delete udMode.draft[parseInt(rud.getAttribute('data-rune-undraft'), 10)];
        renderDetail();
      }
      return;
    }
    var rrm = e.target.closest('[data-rune-erase]');
    if (rrm) {
      var rmIt = findSelItem();
      if (rmIt && UI.tab === 'equip' && equipRuneModeFor(rmIt)) {
        if (rrm.disabled || isUiCommandPending(itemPendingKey(rmIt.id))) return;
        var eraseIdx = parseInt(rrm.getAttribute('data-rune-erase'), 10);
        /* 抹除要付費（符文退回符文庫，但費用不退），要連按兩次：第一次按鈕變「確定抹除？」，3 秒內再按才送出 */
        var armKey = rmIt.id + ':' + eraseIdx;
        if (!UI._eraseArm || UI._eraseArm.key !== armKey || uiNowMs() > UI._eraseArm.until) {
          UI._eraseArm = { key: armKey, until: uiNowMs() + 3000 };
          rrm.textContent = STR(199);
          setTimeout(function () { if (UI._eraseArm && UI._eraseArm.key === armKey) { UI._eraseArm = null; rrm.textContent = STR(75); } }, 3000);
          return;
        }
        UI._eraseArm = null;
        var eraseCost = runeEraseCost(rmIt, rwSlots(rmIt)[eraseIdx]);
        var erasePlayer = (uiHeaderPanelSnapshot() || {}).player;
        if (erasePlayer && !runeEraseAffordable(erasePlayer, eraseCost)) {
          showFloatingText(rrm, STR(151), '#fca5a5');
          return;
        }
        sendUiCommand('rune.erase', { itemId: rmIt.id, index: eraseIdx }, {
          keys: [itemPendingKey(rmIt.id)],
          panels: ['inv', 'equip', 'gems', 'header']
        }).catch(function (error) {
          reportUiCommandFailure(STR(1806), error, ['inv', 'equip', 'gems', 'header']);
        });
      }
      return;
    }
    // 融合寶石鑲嵌
    var gsf = e.target.closest('[data-gem-socket-fused]');
    if (gsf) {
      if (!gsf.disabled) socketSelectedGem(null, null, gsf.getAttribute('data-gem-socket-fused'));
      return;
    }
    // 手動附魔 / 取下附魔
    var be = e.target.closest('[data-book-enchant]');
    if (be) {
      var eit = findSelItem();
      if (eit) {
        var bkey = be.getAttribute('data-book-enchant');

        sendUiCommand('item.enchant', { itemId: eit.id, bookKey: bkey }, {
          keys: [itemPendingKey(eit.id)],
          panels: ['inv', 'equip', 'header']
        }).catch(function (error) {
          reportUiCommandFailure(STR(1220), error, ['inv', 'equip', 'header']);
        });
        return;
      }
      return;
    }
    var er = e.target.closest('[data-enchant-remove]');
    if (er) {
      var rit = findSelItem();
      if (rit && UI.tab === 'equip' && !equipRerollModeFor(rit) && UI.equipMatMode && UI.equipMatMode.itemId === rit.id && UI.equipMatMode.mode === 'enchant') {
        if (isUiCommandPending(itemPendingKey(rit.id))) return;
        var rIdx = parseInt(er.getAttribute('data-enchant-remove'), 10);

        sendUiCommand('item.removeEnchant', { itemId: rit.id, index: rIdx }, {
          keys: [itemPendingKey(rit.id)],
          panels: ['inv', 'equip']
        }).catch(function (error) {
          reportUiCommandFailure(STR(1221), error, ['inv', 'equip']);
        });
        return;
      }
      return;
    }
    var flee = e.target.closest('[data-tower-flee]');
    if (flee) {
      if (flee.disabled || isUiCommandPending(nodePendingKey('tower')) ||
          !(towerViewActive(uiTowerPanelSnapshot()) || (viewState() || {}).towerActive)) return;
      sendUiCommand('tower.flee', {}, {
        keys: [nodePendingKey('tower')],
        panels: ['tower']
      }).catch(function (error) {
        reportUiCommandFailure(STR(1233), error, ['tower']);
      });
      return;
    }
    var tf = e.target.closest('[data-tower-floor]');
    if (tf) {
      if (tf.disabled || isUiCommandPending(nodePendingKey('tower')) || towerViewActive(uiTowerPanelSnapshot()) || (viewState() || {}).towerActive) return;
      var towerFloor = parseInt(tf.getAttribute('data-tower-floor'), 10);
      sendTowerChallengeCommand('tower.start', { floor: towerFloor }).catch(function (error) {
        reportUiCommandFailure(STR(1902), error, ['tower', 'header']);
      });
      switchTab('tower');
      return;
    }
    // 高塔連續挑戰（次數取自 #tw-auto-count 輸入框）
    var ta = e.target.closest('[data-tower-auto]');
    if (ta) {
      if (ta.disabled || isUiCommandPending(nodePendingKey('tower')) || towerViewActive(uiTowerPanelSnapshot()) || (viewState() || {}).towerActive) return;
      var taInput = $id('tw-auto-count');
      var autoFloor = parseInt(ta.getAttribute('data-tower-auto'), 10);
      var autoCount = taInput ? parseInt(taInput.value, 10) : 0;
      sendTowerChallengeCommand('tower.startAuto', { floor: autoFloor, count: autoCount }).catch(function (error) {
        reportUiCommandFailure(STR(1903), error, ['tower', 'header']);
      });
      switchTab('tower');
      return;
    }
  });

  var btnSalvageSettings = $id('btn-salvage-settings');
  var salvagePanel = $id('salvage-settings-panel');
  if (btnSalvageSettings && salvagePanel) {
    btnSalvageSettings.addEventListener('click', function (e) {
      e.stopPropagation();
      var isOpening = salvagePanel.style.display === 'none' || !salvagePanel.style.display;
      if (isOpening) {
        var salvageHeader = uiHeaderPanelSnapshot();
        var salvageSettings = salvageHeader && salvageHeader.player
          ? salvageHeader.player.salvageSettings
          : null;
        if (salvageSettings) {
          if (salvageSettings.maxRarity !== undefined && $id('salvage-rarity-select')) {
            $id('salvage-rarity-select').value = String(salvageSettings.maxRarity);
          }
          if (salvageSettings.maxAncient !== undefined && $id('salvage-ancient-select')) {
            $id('salvage-ancient-select').value = String(salvageSettings.maxAncient);
          }
          if ($id('salvage-level-input')) {
            $id('salvage-level-input').value = (salvageSettings.maxLevel !== null && salvageSettings.maxLevel !== undefined) ? salvageSettings.maxLevel : '';
          }
        }
        salvagePanel.style.display = 'flex';
      } else {
        salvagePanel.style.display = 'none';
      }
    });

    document.addEventListener('click', function (e) {
      if (!salvagePanel.contains(e.target) && e.target !== btnSalvageSettings) {
        salvagePanel.style.display = 'none';
      }
    });

    $id('btn-salvage-confirm').addEventListener('click', function (e) {
      e.stopPropagation();
      var rVal = parseInt($id('salvage-rarity-select').value, 10);
      var maxRarity = isNaN(rVal) ? -1 : rVal;
      var aVal = $id('salvage-ancient-select') ? parseInt($id('salvage-ancient-select').value, 10) : -1;
      var maxAncient = isNaN(aVal) ? -1 : aVal;
      var lvlInput = $id('salvage-level-input') ? $id('salvage-level-input').value.trim() : '';
      var maxLevel = lvlInput ? parseInt(lvlInput, 10) : null;
      if (isNaN(maxLevel) || maxLevel <= 0) maxLevel = null;

      // 記憶設定至存檔
      var salvageArgs = { maxRarity: maxRarity, maxAncient: maxAncient };
      if (maxLevel !== null) salvageArgs.maxLevel = maxLevel;
      sendUiCommand('factory.setSalvageSettings', salvageArgs, {
        keys: [nodePendingKey('salvage-settings')],
        panels: ['factory']
      }).catch(function (error) {
        reportUiCommandFailure(STR(1222), error, ['factory']);
      });

      var conds = [];
      if (maxLevel !== null) {
        conds.push(STR(200, maxLevel));
      }
      if (maxRarity >= 0 && RARITIES[maxRarity]) {
        conds.push(STR(1223, RARITIES[maxRarity].name));
      } else if (maxRarity < 0) {
        conds.push(STR(1224));
      }
      if (maxAncient >= 0) {
        conds.push(STR(201, maxAncient));
      } else {
        conds.push(STR(202));
      }

      if (maxLevel === null && maxRarity < 0 && maxAncient < 0) {
        conds.push(STR(1225));
      }

      var condText = conds.join(' ' + STR(203) + ' ');
      var isHighRisk = (maxRarity >= 5 || maxRarity < 0 || maxLevel === null || maxAncient < 0);

      if (isHighRisk) {
        var returnNotice = STR(2593);
        showConfirmDialog(STR(1226, condText) + '\n' + returnNotice, function () {
          salvageAllUnlocked(maxRarity, maxLevel, maxAncient);
          salvagePanel.style.display = 'none';
        }, { title: STR(1227), danger: true, highlightText: returnNotice });
      } else {
        salvageAllUnlocked(maxRarity, maxLevel, maxAncient);
        salvagePanel.style.display = 'none';
      }
    });
  }
  var invExpand = $id('inv-expand');
  bindUiPendingControl(invExpand, nodePendingKey('inv-expand'));
  if (invExpand) invExpand.addEventListener('click', function () {
    var invUpgradeFeedback = makeUpgradeSuccessFeedback(this, 'player.buyInvUpgrade');
    sendUiCommand('player.buyInvUpgrade', {}, {
      keys: [nodePendingKey('inv-expand')],
      panels: ['inv', 'header']
    }).then(invUpgradeFeedback).catch(function (error) {
      reportUiCommandFailure(STR(1216), error, ['inv', 'header']);
    });
  });
  var INV_SORT_MODES = [
    { key: 'level', label: STR(204), desc: STR(438) },
    { key: 'ancient', label: STR(205), desc: STR(1228) },
    { key: 'rarity', label: STR(1229), desc: STR(1230) }
  ];

  function sortInventory() {
    var workerSortIndex = (UI.inventorySortIndex + 1) % INV_SORT_MODES.length;
    sendUiCommand('player.setInvSort', { index: workerSortIndex }, {
      silentResultError: true,  // 下方 .then 自行回報
      keys: [nodePendingKey('inv-sort')],
      panels: ['inv']
    }).then(function (result) {
      var resultError = typeof uiCommandResultError === 'function' ? uiCommandResultError(result) : null;
      if (resultError) {
        reportUiCommandFailure(STR(1231), resultError, ['inv']);
        return;
      }
      UI.inventorySortIndex = workerSortIndex;
      var workerSortButton = $id('inv-sort');
      if (workerSortButton) workerSortButton.textContent = INV_SORT_MODES[workerSortIndex].label;
      blog(STR(1232, INV_SORT_MODES[workerSortIndex].desc), 'info', 'system');
    }).catch(function (error) {
      reportUiCommandFailure(STR(1231), error, ['inv']);
    });
  }

  var sortEl = $id('inv-sort');
  if (sortEl) {
    bindUiPendingControl(sortEl, nodePendingKey('inv-sort'));
    sortEl.addEventListener('click', sortInventory);
  }

  var ancientFilter = $id('inv-ancient-filter');
  if (ancientFilter) {
    ancientFilter.addEventListener('change', function () {
      updateInventoryFilterBadge();
      renderInventory();
    });
  }

  var rarityFilter = $id('inv-rarity-filter');
  if (rarityFilter) {
    rarityFilter.addEventListener('change', function () {
      updateInventoryFilterBadge();
      renderInventory();
    });
  }

  /* 背包篩選收進「篩選」按鈕的浮層（2026-10 裝備頁改造）：太古與品質兩個下拉選單
     原封不動搬進浮層（id 與上面的 change 監聽不變），按鈕上顯示目前啟用了幾項篩選。 */
  var invFilterBtn = $id('inv-filter-btn');
  var invFilterPanel = $id('inv-filter-panel');
  if (invFilterBtn && invFilterPanel) {
    invFilterBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var opening = invFilterPanel.style.display === 'none' || !invFilterPanel.style.display;
      invFilterPanel.style.display = opening ? 'flex' : 'none';
      invFilterBtn.setAttribute('aria-expanded', String(opening));
    });
    document.addEventListener('click', function (e) {
      if (!invFilterPanel.contains(e.target) && !invFilterBtn.contains(e.target)) {
        invFilterPanel.style.display = 'none';
        invFilterBtn.setAttribute('aria-expanded', 'false');
      }
    });
    var invFilterClear = $id('inv-filter-clear');
    if (invFilterClear) {
      invFilterClear.addEventListener('click', function () {
        if (ancientFilter) ancientFilter.value = '';
        if (rarityFilter) rarityFilter.value = '';
        updateInventoryFilterBadge();
        renderInventory();
      });
    }
    updateInventoryFilterBadge();
  }

  initAttrHideZeroToggle();
  initSkillUnlockToggle();

  var keywordFilter = $id('inv-keyword-filter');
  if (keywordFilter) {
    var isComposing = false;
    keywordFilter.addEventListener('compositionstart', function () {
      isComposing = true;
    });
    keywordFilter.addEventListener('compositionend', function () {
      isComposing = false;
      onKeywordFilterInput();
    });
    keywordFilter.addEventListener('input', function () {
      if (!isComposing) onKeywordFilterInput();
    });
    keywordFilter.addEventListener('change', function () {
      updateInventoryKeywordFilter();
    });
  }
  // 撤退：封魔塔分頁標頭與 Canvas 戰場頂部的塔戰資訊列各一顆，送同一個指令
  ['tw-flee', 'tch-flee'].forEach(function (fleeId) {
    var fleeBtn = $id(fleeId);
    if (!fleeBtn) return;
    fleeBtn.setAttribute('data-ui-pending-key', nodePendingKey('tower'));
    fleeBtn.addEventListener('click', function () {
      sendUiCommand('tower.flee', {}, {
        keys: [nodePendingKey('tower')],
        panels: ['tower']
      }).catch(function (error) {
        reportUiCommandFailure(STR(1233), error, ['tower']);
      });
    });
  });

  // 四功能神鑄：所有狀態更動交由 Worker 驗證。
  function forgeMarkActive(selector, target) {
    if (target.disabled) return;
    document.querySelectorAll(selector).forEach(function (btn) { btn.classList.toggle('active', btn === target); });
  }
  // 只等這個指令真正會改到的面板：每多等一個，就多一次 Worker 往返（inv 要複製整個背包），按鈕就晚一拍才解鎖。
  var FORGE_WAIT_PANELS = { 'forge.setOperation':['forge','inv','gems'], 'forge.setQuality':['forge','inv'], 'forge.setStones':['forge'], 'forge.setAuto':['forge','inv','header'], 'forge.setEnchantTarget':['forge'], 'forge.stopEnchant':['forge','header'] };
  function forgeCommand(name, args) {
    var panels = FORGE_WAIT_PANELS[name] || ['forge','inv','gems','header'];
    // 寶石法陣只會退回寶石。若切回裝備模式，renderForge 會另外索取最新背包。
    if (UI.forgeInvTab === 'gems') panels = panels.filter(function (key) { return key !== 'inv'; });
    return sendUiCommand(name, args || {}, { keys:[nodePendingKey('forge')], panels:panels }).catch(function (error) {
      reportUiCommandFailure(STR(66), error, panels);
    });
  }
  if ($id('forge-go')) {
    $id('forge-hex').addEventListener('click', function (event) {
      var target = event.target.closest('[data-enchant-target]');
      if (target && !target.disabled) openForgeEnchantMenu(Number(target.getAttribute('data-enchant-target')));
    });
    $id('forge-enchant-close').addEventListener('click', closeForgeEnchantMenu);
    $id('forge-enchant-menu').addEventListener('close', function () { UI.forgeEnchantMenu = null; });
    $id('forge-enchant-menu').addEventListener('cancel', function (event) { event.preventDefault(); closeForgeEnchantMenu(); });
    // Enter由原生summary／按鈕處理，避免冒泡觸發本機GM等全域快捷鍵；不阻止預設啟用行為。
    $id('forge-enchant-menu').addEventListener('keydown', function (event) { if (event.key === 'Enter') event.stopPropagation(); });
    $id('forge-enchant-options').addEventListener('click', function (event) {
      var choice = event.target.closest('[data-enchant-choice]'), menu = UI.forgeEnchantMenu;
      if (!choice || choice.disabled || !menu) return;
      var f = forgeViewState(uiForgePanelSnapshot());
      if (!f || !f.slots[0] || f.slots[0].id !== menu.itemId || f.crafting || isUiCommandPending(nodePendingKey('forge'))) { closeForgeEnchantMenu(); return; }
      closeForgeEnchantMenu();
      forgeCommand('forge.setEnchantTarget', { slotIndex:menu.index, passiveKey:choice.getAttribute('data-enchant-choice') });
    });
    Object.keys(DIVINE_FORGE_MODES).forEach(function (key) {
      $id('forge-mode-' + key).addEventListener('click', function () {
        forgeMarkActive('.forge-mode-tabs .btn', this); // 先亮起來，等 Worker 回覆後 renderForge 會以真實狀態校正
        forgeCommand('forge.setOperation', { mode:key });
      });
    });
    $id('forge-go').addEventListener('click', function () {
      var f = forgeViewState(uiForgePanelSnapshot()), p = uiHeaderPanelSnapshot().player;
      if (f && f.operation === 'enchant' && f.crafting) { forgeCommand('forge.stopEnchant'); return; }
      var info = f && forgeViewRate(f, divineForgeMaterialOwned(f.operation, p));
      if (info && (p.gold || 0) < info.cost) { showFloatingText(this, STR(91), '#fca5a5'); return; }
      forgeCommand('forge.start');
    });
    $id('forge-unload').addEventListener('click', function () {
      var f = forgeViewState(uiForgePanelSnapshot());
      forgeCommand(f && forgeViewItemCount(f) ? 'forge.unloadAll' : 'forge.autoFill');
    });
    bindForgeStoneControls(function (count) { forgeCommand('forge.setStones', { count:count }); });
    document.querySelectorAll('[data-forge-quality]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        UI.forgeEquipment = false;
        $id('inventory-grid').scrollTop = 0;
        forgeMarkActive('#forge-quality-tabs .btn', btn);
        forgeCommand('forge.setQuality', { rarity:Number(btn.getAttribute('data-forge-quality')) });
      });
    });
    $id('forge-equipped-tab').addEventListener('click', function () {
      var f = forgeViewState(uiForgePanelSnapshot());
      if (!f || f.crafting || isUiCommandPending(nodePendingKey('forge')) || (f.operation !== 'ancient' && f.operation !== 'imprint')) return;
      UI.forgeEquipment = true;
      $id('inventory-grid').scrollTop = 0;
      renderForge();
    });
    $id('forge-auto').addEventListener('change', function () { forgeCommand('forge.setAuto', { on:this.checked }); });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') closeForgeStonePicker();
    });
  }
  var towerAdvanceToggle = $id('tw-auto-advance');
  if (towerAdvanceToggle) {
    towerAdvanceToggle.setAttribute('data-ui-pending-key', nodePendingKey('tower-advance'));
    towerAdvanceToggle.addEventListener('change', function () {
      sendUiCommand('tower.setAutoAdvance', { on: !!this.checked }, {
        keys: [nodePendingKey('tower-advance')], panels: ['tower']
      }).catch(function (error) {
        reportUiCommandFailure(STR(2240), error, ['tower']);
      });
    });
  }
  $id('toggle-compare').addEventListener('change', function () {

    sendUiCommand('settings.set', { key: 'compareEq', value: this.checked }, {
      keys: [nodePendingKey('compare-equip')],
      panels: ['header', 'inv', 'equip']
    }).catch(function (error) {
      reportUiCommandFailure(STR(1237), error, ['header', 'inv', 'equip']);
    });
    return;

  });
  var autoEquipToggle = $id('toggle-autoequip');
  if (autoEquipToggle) autoEquipToggle.addEventListener('change', function () {

    var autoEquipOn = this.checked;
    sendUiCommand('factory.setAutoEquip', { on: autoEquipOn }, {
      keys: [nodePendingKey('auto-equip')],
      panels: ['factory']
    }).catch(function (error) {
      reportUiCommandFailure(STR(1238), error, ['factory']);
    });
    blog(autoEquipOn
      ? STR(1239)
      : STR(1240), 'info');
    return;
  });
  // 熔爐頁設定（舊生產線的篩選/合成節點已移除）

  // 設定分頁：存檔管理——只有三個動作：立刻存檔（手動存檔進下方列表）、匯出存檔（彈出路徑視窗）、開啟存檔資料夾（桌面外殼提供）
  function setSaveMsg(text, tone) {
    var m = $id('save-msg');
    if (m) m.textContent = text;
    if (tone) blog(text, tone);
  }
  $id('btn-save').addEventListener('click', function () {
    setSaveMsg(STR(2343));
    sendUiCommand('save.manual', { label: '' }, {
      silentResultError: true,  // 下方 .then 自行丟出
      keys: [nodePendingKey('save-manual')],
      panels: []
    }).then(function (result) {
      var error = uiCommandResultError(result);
      if (error) throw new Error(error);
      var rec = result && result.result ? result.result : result;
      if (!rec || !rec.id) throw new Error(STR(2352));
      UI.saveNoticeId = rec.id;
      setSaveMsg(STR(2344, rec.fname || ''), 'good');
      /* 指令 resolve 只代表 Worker 收下並發出了 persist，記錄還沒寫進儲存空間；等寫入完成再刷新列表，新存檔才會出現在清單裡。 */
      WorkerBridge.whenWritesDrained(function (drainErr) {
        if (drainErr) blog(STR(2081), 'warn');
        renderSaveList();
      });
    }).catch(function (e) {
      setSaveMsg(STR(2345, e && e.message ? e.message : String(e)), 'bad');
    });
  });
  /* 匯出存檔：把「此刻」的即時存檔寫成檔案。先彈路徑視窗（要在點擊的使用者手勢內）、再存檔取資料，最後才寫檔；
     瀏覽器沒有檔案存放視窗（非 Chromium）時改用下載。 */
  function exportSaveFileName() { return 'IC_export_' + saveStamp(Date.now()) + '.json'; }
  $id('btn-export-save').addEventListener('click', function () {
    var name = exportSaveFileName();
    var picker = typeof window.showSaveFilePicker === 'function'
      ? window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }] })
      : Promise.resolve(null);
    picker.then(function (handle) {
      setSaveMsg(STR(2346));
      return Promise.resolve(WorkerBridge.saveAutoNow()).then(function () {
        return new Promise(function (resolve) { idbGetAutoV2(resolve); });
      }).then(function (raw) {
        if (!raw) throw new Error(STR(2351));
        if (handle) {
          return handle.createWritable().then(function (writer) {
            return writer.write(raw).then(function () { return writer.close(); });
          }).then(function () { return handle.name || name; });
        }
        var url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
        var link = document.createElement('a');
        link.href = url; link.download = name;
        document.body.appendChild(link); link.click(); document.body.removeChild(link);
        setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
        return name;
      });
    }).then(function (savedName) {
      setSaveMsg(STR(2347, savedName), 'good');
    }).catch(function (e) {
      if (e && e.name === 'AbortError') { setSaveMsg(STR(2349)); return; }   // 玩家在路徑視窗按了取消
      setSaveMsg(STR(2348, e && e.message ? e.message : String(e)), 'bad');
    });
  });
  /* 開啟存檔資料夾：網頁本身不能開資料總管；桌面外殼提供 window.ApexHost.openSaveFolder() 時才顯示按鈕（資料夾固定、不可自選）。 */
  var openFolderButton = $id('btn-open-save-folder');
  if (openFolderButton && window.ApexHost && typeof window.ApexHost.openSaveFolder === 'function') {
    openFolderButton.hidden = false;
    openFolderButton.addEventListener('click', function () {
      Promise.resolve().then(function () { return window.ApexHost.openSaveFolder(); }).catch(function (e) {
        setSaveMsg(STR(2350, e && e.message ? e.message : String(e)), 'warn');
      });
    });
  }
  // 讀取/刪除本地存檔（每列右側按鈕，需二次確認）
  $id('save-list').addEventListener('click', function (e) {
    var loadBtn = e.target.closest('[data-load-save]');
    var delBtn = e.target.closest('[data-del-save]');
    if (!loadBtn && !delBtn) return;

    var id = loadBtn ? loadBtn.getAttribute('data-load-save')
      : delBtn.getAttribute('data-del-save');
    var atStart = typeof StartMenu !== 'undefined' && StartMenu.isActive();
    var rec = atStart && id === 'auto_current' ? StartMenu.autoRecord()
      : typeof findSaveRecordV2 === 'function' ? findSaveRecordV2(id) : null;
    if (!rec) return;

    if (loadBtn) {
      var when = saveTimeStr(rec.savedAt);
      var message = atStart ? rec.fname + '\n' + STR(2001, rec.level, rec.stage, when)
        : STR(2086, saveRecName(rec), rec.fname, when);
      showConfirmDialog(message, function () {
          var loading = atStart ? StartMenu.loadRecord(rec) : loadSaveRecord(id);
          Promise.resolve(loading).then(function (err) {
            if (err) setSaveMsg(STR(2087, err), 'bad');
          }).catch(function (e) {
            setSaveMsg(STR(2087, (e && e.message ? e.message : e)), 'bad');
          });
        }, { title: STR(2088), okText: STR(2089), danger: true });
    } else if (delBtn) {
      showConfirmDialog(STR(210, saveRecName(rec), rec.fname, saveTimeStr(rec.savedAt)), function () {
          deleteSaveRecord(id);
          blog(STR(2090, rec.fname));
          renderSaveList();
        }, { title: STR(2091), okText: STR(2092), danger: true });
    }
  });
  renderSaveList();

  syncFactoryInputs();
  if (typeof GameMenu !== 'undefined') GameMenu.init();

  // 統計面板彈窗（支援獨立懸浮與拖曳移動）
  var btnSummary = $id('btn-summary');
  if (btnSummary) {
    btnSummary.addEventListener('click', toggleStatsPanel);
  }
  var summaryModal = $id('summary-modal');
  if (summaryModal) {
    var summaryClose = $id('summary-modal-close');
    if (summaryClose) {
      summaryClose.addEventListener('click', closeStatsPanel);
    }
    var btnSummaryClear = $id('btn-summary-clear');
    if (btnSummaryClear) {
      btnSummaryClear.addEventListener('click', resetStatsFromUi);
    }
    initSummaryModalDrag();
  }

  /* 任務快捷列與任務總覽彈窗 */
  var questBar = $id('quest-bar');
  if (questBar) {
    questBar.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (!e.repeat) questBar.click();
    });
    questBar.addEventListener('click', function (e) {
      QuestGuide.dismissIntro();
      var view = viewState() || {};
      // 可領取→領獎並觸發領取與飛行特效；否則開任務總覽
      if (view.taskIdx >= 0 && view.taskReady) questClaim(e ? e.target : questBar);
      else openQuestModal();
    });
  }
  var questModal = $id('quest-modal');
  if (questModal) {
    questModal.addEventListener('click', function (e) {
      if (e.target === questModal) { closeQuestModal(); return; }
      var claimBtn = e.target.closest('[data-quest-claim]');
      if (claimBtn) { questClaim(claimBtn); return; }
      var row = e.target.closest('[data-quest-index]');
      if (!row) return;
      var taskIndex = Number(row.dataset.questIndex);
      var task = TASKS[taskIndex];
      if (task) {
        QuestGuide.follow(task, row.querySelector('.quest-row-open'), e, taskIndex, row.classList.contains('claimed'));
        QuestGuide.updateProgress(viewState());
      }
    });
    var questClose = $id('quest-modal-close');
    if (questClose) questClose.addEventListener('click', closeQuestModal);
  }
}


/* ---- 高塔結算彈窗 ---- */
function clearTowerResultCountdown() {
  if (UI.towerResultCountdownTimer) {
    if (typeof GameClock !== 'undefined') GameClock.clearInterval(UI.towerResultCountdownTimer);
    else clearInterval(UI.towerResultCountdownTimer);
    UI.towerResultCountdownTimer = null;
  }
}
function confirmTowerResultModal() {
  clearTowerResultCountdown();
  var modal = $id('tower-result-modal');
  var confirmBtn = $id('trm-confirm');
  var stopAutoBtn = $id('trm-stop-auto');
  if (confirmBtn) confirmBtn.disabled = false;
  if (stopAutoBtn) {
    stopAutoBtn.disabled = false;
    stopAutoBtn.style.display = 'none';
  }
  if (modal) modal.style.display = 'none';
  sendUiCommand('tower.confirmResult', {}, {
    keys: [nodePendingKey('tower')],
    panels: ['tower', 'battle', 'header']
  }).catch(function (error) {
    reportUiCommandFailure(STR(1904), error, ['tower', 'header']);
  });
}
function stopTowerAutoFromResultModal() {
  clearTowerResultCountdown();
  sendUiCommand('tower.stopAuto', {}, {
    keys: [nodePendingKey('tower')],
    panels: ['tower']
  }).catch(function (error) {
    reportUiCommandFailure(STR(1905), error, ['tower']);
  });
  var confirmBtn = $id('trm-confirm');
  var stopAutoBtn = $id('trm-stop-auto');
  if (confirmBtn) {
    confirmBtn.disabled = false;
    confirmBtn.textContent = STR(149);
  }
  if (stopAutoBtn) {
    stopAutoBtn.disabled = true;
    stopAutoBtn.style.display = 'none';
  }
}

function showPendingTowerResultModalIfReady() {
  var result = UI.pendingTowerResult;
  if (!result) return;
  var towerSnapshot = uiTowerPanelSnapshot();
  var headerSnapshot = uiHeaderPanelSnapshot();
  var runtime = towerSnapshot && towerSnapshot.runtime;
  if (!runtime || !runtime.showingResult || runtime.floor !== result.floor ||
      !headerSnapshot || !headerSnapshot.stats) return;
  UI.pendingTowerResult = null;
  showTowerResultModal(
    result,
    runtime.player,
    towerCombatBosses(runtime),
    runtime.dmgDealt || 0,
    runtime.bossDmgDealt || 0,
    result.autoCountdown
      // 遺物「急行令」：連續挑戰（result.autoTotal）的場間倒數一起縮短；自動推進下一層不算連續挑戰
      ? { autoCountdown: true, countdown: TOWER_AUTO_RESULT_DELAY / (result.autoTotal && typeof relicTowerAutoSpeedMult === 'function' ? relicTowerAutoSpeedMult() : 1) }
      : null
  );
}

function showTowerResultModal(r, p, bosses, myDmg, bDmg, options) {
  var modal = $id('tower-result-modal');
  var title = $id('trm-title');
  var confirmBtn = $id('trm-confirm');
  var stopAutoBtn = $id('trm-stop-auto');
  clearTowerResultCountdown();

  if (r.win) {
    title.innerHTML = STR(1906, r.floor);
    title.className = 'tr-title good';
  } else {
    title.innerHTML = STR(1907, r.floor);
    title.className = 'tr-title bad';
  }

  var headerSnapshot = uiHeaderPanelSnapshot();
  var st = headerSnapshot && headerSnapshot.stats;
  if (!st) return;
  var pMax = st.hp;
  var pHp = p ? p.hp : 0;
  var pPct = Math.max(0, Math.round(pHp / pMax * 100));
  var hpStatsHtml =
    '<div style="display:flex; justify-content:space-between; margin-bottom: 4px;"><span>' + STR(1908) + '</span><span>' + fmt(Math.max(0, pHp)) + ' / ' + fmt(pMax) + ' (' + pPct + '%)</span></div>';
  bosses.forEach(function (boss) {
    var hp = Math.max(0, boss.hp);
    var pct = Math.round(hp / boss.maxHp * 100);
    hpStatsHtml += '<div style="display:flex; justify-content:space-between;"><span>' + esc(boss.name) + '：</span><span>' + fmt(hp) + ' / ' + fmt(boss.maxHp) + ' (' + pct + '%)</span></div>';
  });
  $id('trm-hp-stats').innerHTML = hpStatsHtml;

  var dmgStatsHtml =
    '<div style="display:flex; justify-content:space-between; margin-bottom: 4px;"><span>' + STR(1909) + '</span><span>' + fmt(myDmg) + '</span></div>' +
    '<div style="display:flex; justify-content:space-between;"><span>' + STR(1910) + '</span><span>' + fmt(bDmg) + '</span></div>';
  $id('trm-dmg-stats').innerHTML = dmgStatsHtml;

  if (r.win) {
    $id('trm-rewards').innerHTML = r.rewards.map(function (x) { return '<div style="margin-bottom:4px;">' + divineStoneTextHTML(x) + '</div>'; }).join('');
  } else {
    $id('trm-rewards').innerHTML = r.analysis.map(function (x) { return '<div style="margin-bottom:4px; color:#ffb366;">📋 ' + esc(x) + '</div>'; }).join('');
  }

  if (confirmBtn) {
    var countdown = options && options.autoCountdown ? Math.ceil(options.countdown || 3) : 0;
    confirmBtn.disabled = countdown > 0;
    confirmBtn.textContent = countdown > 0 ? STR(1911, countdown) : STR(149);
    if (stopAutoBtn) {
      var canStopAuto = countdown > 0 && r && r.autoContinue;
      stopAutoBtn.style.display = canStopAuto ? 'inline-block' : 'none';
      stopAutoBtn.disabled = !canStopAuto;
      stopAutoBtn.textContent = r && r.advanceFloor ? STR(2242) : STR(1819);
    }
    if (countdown > 0) {
      UI.towerResultCountdownTimer = (typeof GameClock !== 'undefined' ? GameClock.setInterval : setInterval)(function () {
        countdown--;
        if (confirmBtn) confirmBtn.textContent = countdown > 0 ? STR(1911, countdown) : STR(149);
        if (countdown <= 0) {
          if (confirmBtn) confirmBtn.disabled = false;
          confirmTowerResultModal();
        }
      }, 1000);
    }
  }
  modal.style.display = 'flex';
}

if ($id('trm-confirm')) {
  $id('trm-confirm').onclick = confirmTowerResultModal;
}
if ($id('trm-stop-auto')) {
  $id('trm-stop-auto').onclick = stopTowerAutoFromResultModal;
}
/* ---- 統計面板：基本統計與掉落物統計（HTML 由 js/stats.js 產生） ---- */
var statsPanelTimer = null;
function clearStatsSummaryDom() {
  var list = $id('battle-summary-list');
  if (list) list.innerHTML = '';
}

function resetStatsFromUi() {

  return sendUiCommand('stats.reset', {}, {
    silentResultError: true,  // 下方 .then 自行回報
    keys: [nodePendingKey('stats')],
    panels: ['battle']
  }).then(function (result) {
    var error = uiCommandResultError(result);
    if (error) {
      reportUiCommandFailure(STR(2093), error, ['battle']);
      return false;
    }
    clearStatsSummaryDom();
    // battle panel 回來時由 PANEL handler 以 Worker Snapshot 重繪。
    return true;
  }).catch(function (error) {
    reportUiCommandFailure(STR(2093), error, ['battle']);
    return false;
  });
}


function withWorkerBattleStats(render) {
  var battle = peekUiPanelData('battle');
  if (!battle || !battle.runStats || !battle.lootStats) {
    requestPanelData('battle', false);
    return false;
  }
  var previousRunStats = window.RUN_STATS;
  var previousLootStats = window.LOOT_STATS;
  window.RUN_STATS = battle.runStats;
  window.LOOT_STATS = battle.lootStats;
  try {
    render();
  } finally {
    window.RUN_STATS = previousRunStats;
    window.LOOT_STATS = previousLootStats;
  }
  return true;
}

var summaryBoxPos = { x: null, y: null };
var isSummaryDragging = false;
var summaryDragStartX = 0;
var summaryDragStartY = 0;
var summaryBoxStartX = 0;
var summaryBoxStartY = 0;

function ensureSummaryBoxPosition(box) {
  if (!box) return;
  var canvas = window.UiCanvas;
  var boxW = box.offsetWidth || 880;
  var boxH = box.offsetHeight || 500;
  if (summaryBoxPos.x === null || summaryBoxPos.y === null) {
    var initX = Math.max(12, Math.min(canvas.width - boxW - 12, Math.round((canvas.width - boxW) / 2)));
    var initY = Math.max(12, Math.min(canvas.height - boxH - 12, Math.round((canvas.height - boxH) / 2)));
    summaryBoxPos.x = initX;
    summaryBoxPos.y = initY;
  } else {
    summaryBoxPos.x = Math.max(0, Math.min(Math.max(0, canvas.width - boxW), summaryBoxPos.x));
    summaryBoxPos.y = Math.max(0, Math.min(Math.max(0, canvas.height - boxH), summaryBoxPos.y));
  }
  box.style.position = 'fixed';
  box.style.margin = '0';
  box.style.left = summaryBoxPos.x + 'px';
  box.style.top = summaryBoxPos.y + 'px';
}

function initSummaryModalDrag() {
  var box = $id('summary-modal-box') || document.querySelector('#summary-modal .modal-box');
  if (!box || box._dragBound) return;
  box._dragBound = true;

  box.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    var target = e.target;
    if (target.closest('button, input, select, textarea, a, #stats-scroll, .modal-x, .btn')) return;

    isSummaryDragging = true;
    var point = window.UiCanvas.point(e.clientX, e.clientY);
    summaryDragStartX = point.x;
    summaryDragStartY = point.y;
    var rect = window.UiCanvas.rect(box);
    summaryBoxStartX = rect.left;
    summaryBoxStartY = rect.top;

    box.style.position = 'fixed';
    box.style.margin = '0';
    box.style.left = summaryBoxStartX + 'px';
    box.style.top = summaryBoxStartY + 'px';
    summaryBoxPos.x = summaryBoxStartX;
    summaryBoxPos.y = summaryBoxStartY;

    try {
      box.setPointerCapture(e.pointerId);
    } catch (err) {}

    box.classList.add('is-dragging');
    e.preventDefault();
  });

  box.addEventListener('pointermove', function (e) {
    if (!isSummaryDragging) return;
    var canvas = window.UiCanvas;
    var point = canvas.point(e.clientX, e.clientY);
    var dx = point.x - summaryDragStartX;
    var dy = point.y - summaryDragStartY;
    var newX = summaryBoxStartX + dx;
    var newY = summaryBoxStartY + dy;

    var boxW = box.offsetWidth || 880;
    var boxH = box.offsetHeight || 500;
    var minX = 0;
    var maxX = Math.max(0, canvas.width - boxW);
    var minY = 0;
    var maxY = Math.max(0, canvas.height - boxH);

    var clampedX = Math.max(minX, Math.min(maxX, newX));
    var clampedY = Math.max(minY, Math.min(maxY, newY));

    box.style.left = clampedX + 'px';
    box.style.top = clampedY + 'px';
    summaryBoxPos.x = clampedX;
    summaryBoxPos.y = clampedY;
  });

  function finishSummaryDrag(e) {
    if (!isSummaryDragging) return;
    isSummaryDragging = false;
    box.classList.remove('is-dragging');
    try {
      if (e && e.pointerId && box.hasPointerCapture(e.pointerId)) {
        box.releasePointerCapture(e.pointerId);
      }
    } catch (err) {}
  }

  box.addEventListener('pointerup', finishSummaryDrag);
  box.addEventListener('pointercancel', finishSummaryDrag);
}

function openStatsPanel() {
  var modal = $id('summary-modal');
  var box = $id('summary-modal-box') || (modal && modal.querySelector('.modal-box'));
  if (modal) {
    renderStatsPanel();
    modal.style.display = 'flex';
    initSummaryModalDrag();
    if (box) ensureSummaryBoxPosition(box);
    startStatsPanelTimer();
    var infoBtn = $id('btn-battle-info');
    if (infoBtn) infoBtn.classList.add('active');
  }
}

function closeStatsPanel() {
  var modal = $id('summary-modal');
  if (modal) {
    modal.style.display = 'none';
    stopStatsPanelTimer();
    var infoBtn = $id('btn-battle-info');
    if (infoBtn) infoBtn.classList.remove('active');
  }
}

function toggleStatsPanel() {
  var modal = $id('summary-modal');
  if (modal && modal.style.display !== 'none') {
    closeStatsPanel();
  } else {
    openStatsPanel();
  }
}

function renderStatsPanel() {
  if (uiRenderingSuspended()) return; // 背景分頁不重建統計面板
  withWorkerBattleStats(function () {
    var basic = $id('stats-basic-card');
    var source = $id('stats-source-card');
    var loot = $id('stats-loot-card');
    if (basic && typeof statsBasicHtml === 'function') basic.innerHTML = statsBasicHtml();
    if (source && typeof statsSourceHtml === 'function') source.innerHTML = statsSourceHtml();
    if (loot && typeof statsLootHtml === 'function') loot.innerHTML = statsLootHtml();
    if (typeof renderCurrentSummary === 'function') renderCurrentSummary(); // 目前戰鬥傷害卡片同步刷新
  });
}

// 面板開啟期間每秒重繪，統計時間與掉落數量即時更新；關閉即停止，避免閒置耗損。
function startStatsPanelTimer() {
  stopStatsPanelTimer();
  UI.statsPanelOpen = true;
  refreshUiPanelSubscriptions();
  requestPanelData('battle', true);
  statsPanelTimer = setInterval(renderStatsPanel, 1000);
}
function stopStatsPanelTimer() {
  if (statsPanelTimer) { clearInterval(statsPanelTimer); statsPanelTimer = null; }
  if (UI.statsPanelOpen) {
    UI.statsPanelOpen = false;
    refreshUiPanelSubscriptions();
  }
}

/* ---- 任務快捷列與任務總覽（2026-08-05）----
   資料來源分兩層：
   - 快捷列：tick.view 的 taskIdx / taskProg / taskReady（5Hz 純量）＋共載 TASKS 表
     （js/data.js——名稱、目標數量、獎勵文字兩端讀同一張表，不隨 tick 傳送）。
   - 總覽彈窗：task 面板投影（每筆任務的進度與領取狀態），開著時每秒重新索取，
     生命週期比照統計面板（開/關成對處理訂閱）。
   點擊快捷列：可領取→送 task.claim 直接領獎；未達成→開任務總覽。 */
var questPanelTimer = null;

function renderQuestBar() {
  var bar = $id('quest-bar');
  if (!bar || typeof TASKS === 'undefined') return;
  var view = viewState() || {};
  if (typeof view.taskIdx !== 'number') return; // Worker 尚未回報（開機前）
  var sig = view.taskIdx + '|' + view.taskProg + '|' + (view.taskReady ? 1 : 0);
  if (UI.questBarSignature === sig) return;
  UI.questBarSignature = sig;
  QuestGuide.updateProgress(view);

  bar.style.display = 'flex';
  var def = view.taskIdx >= 0 ? TASKS[view.taskIdx] : null;
  bar.classList.toggle('quest-ready', !!(def && view.taskReady));
  bar.classList.toggle('quest-alldone', !def);
  if (!def) {
    bar.innerHTML = STR(1924);
    bar.setAttribute('data-tt-title', STR(1925));
    bar.setAttribute('data-tt-desc', STR(1926));
    return;
  }
  bar.innerHTML = '<span class="quest-dot"></span>' +
    '<span class="quest-name">' + esc(def.name) + '</span>' +
    '<span class="quest-progress">（' + view.taskProg + ' / ' + def.count + '）</span>' +
    '<span class="quest-reward">' + esc(def.rewardLabel) + '</span>';
  bar.setAttribute('data-tt-title', STR(1927, def.order, TASKS.length));
  var tip = view.taskReady ? STR(1928) : STR(1929);
  if (!view.taskReady && view.taskProg >= def.count) tip = STR(2486, STR(1915));
  bar.setAttribute('data-tt-desc', tip);
}

function spawnQuestRewardFlyFx(rewardType, sourceEl) {
  if (typeof document === 'undefined' || !sourceEl || typeof sourceEl.getBoundingClientRect !== 'function') return;
  
  // 1. 任務列/點擊目標閃光特效
  var flashTarget = sourceEl.closest ? (sourceEl.closest('.quest-row') || sourceEl.closest('#quest-bar') || sourceEl) : sourceEl;
  if (flashTarget && flashTarget.classList) {
    flashTarget.classList.remove('quest-claim-flash');
    void flashTarget.offsetWidth; // 強制重繪觸發動畫
    flashTarget.classList.add('quest-claim-flash');
    UI_GAME_TIMING.setTimeout(function () {
      if (flashTarget && flashTarget.classList) flashTarget.classList.remove('quest-claim-flash');
    }, 700);
  }

  // 2. 確定起點 (Start Box)
  var canvas = window.UiCanvas;
  var shell = $id('ui-shell');
  var srcRect = canvas.rect(sourceEl);
  var startX = srcRect.left + srcRect.width / 2;
  var startY = srcRect.top + srcRect.height / 2;

  // 3. 確定終點與 Icon 內容 (Target Box & Icon Content)
  var destEl = null;
  var iconHtml = '';
  switch (rewardType) {
    case 'gold':
      destEl = document.getElementById('r-gold') ? document.getElementById('r-gold').parentElement : null;
      iconHtml = '<img src="images/icon_gold.png" alt="gold">';
      break;
    case 'scrap':
      destEl = document.getElementById('r-scrap') ? document.getElementById('r-scrap').parentElement : null;
      iconHtml = '<img src="images/icon_scrap.png" alt="scrap">';
      break;
    case 'essence':
      destEl = document.getElementById('r-essence') ? document.getElementById('r-essence').parentElement : null;
      iconHtml = '<img src="images/icon_essence.png" alt="essence">';
      break;
    case 'gem':
      destEl = document.querySelector('[data-tab="gems"]') || document.getElementById('r-gold');
      iconHtml = '<img src="images/icon_gems.png" alt="gems">';
      break;
    case 'book':
      destEl = document.getElementById('r-books') ? document.getElementById('r-books').parentElement : null;
      iconHtml = '<img src="images/icon_books.png" alt="books">';
      break;
    case 'rune':
      destEl = document.querySelector('[data-tab="runes"]') || document.getElementById('r-gold');
      iconHtml = '<span class="fly-emoji">🔷</span>';
      break;
    case 'skillXp':
      destEl = document.querySelector('[data-tab="skills"]') || document.getElementById('r-gold');
      iconHtml = '<span class="fly-emoji">🧠</span>';
      break;
    case 'equip':
    default:
      destEl = document.getElementById('inv-section-box') || document.querySelector('[data-tab="equip"]');
      iconHtml = '<span class="fly-emoji">⚔️</span>';
      break;
  }

  var endX = canvas.width / 2;
  var endY = 30;
  if (destEl && typeof destEl.getBoundingClientRect === 'function') {
    var destRect = canvas.rect(destEl);
    if (destRect.width > 0 && destRect.height > 0) {
      endX = destRect.left + destRect.width / 2;
      endY = destRect.top + destRect.height / 2;
    }
  }

  // 4. 動態創建飛行 Icon DOM
  var flyEl = document.createElement('div');
  flyEl.className = 'quest-fly-reward';
  flyEl.innerHTML = iconHtml;
  flyEl.style.left = startX + 'px';
  flyEl.style.top = startY + 'px';
  shell.appendChild(flyEl);

  // 曲線控制點 (Control Point for Quadratic Bezier)
  var cpX = (startX + endX) / 2 + (Math.random() - 0.5) * 120;
  var cpY = Math.min(startY, endY) - 60 - Math.random() * 60;

  var startTime = null;
  var duration = 750; // 飛行時間 750ms

  function animateFly(timestamp) {
    if (!startTime) startTime = timestamp;
    var elapsed = timestamp - startTime;
    var t = Math.min(1, elapsed / duration);

    // 貝茲曲線計算：B(t) = (1-t)^2 * P0 + 2(1-t)t * P1 + t^2 * P2
    var invT = 1 - t;
    var curX = invT * invT * startX + 2 * invT * t * cpX + t * t * endX;
    var curY = invT * invT * startY + 2 * invT * t * cpY + t * t * endY;

    // 縮放效果（無旋轉）
    var scale = t < 0.2 ? (t / 0.2) * 1.3 : (1.3 - (t - 0.2) * 0.4);
    flyEl.style.left = curX + 'px';
    flyEl.style.top = curY + 'px';
    flyEl.style.transform = 'scale(' + scale + ')';

    // 生成長拖尾粒子 (Trail Particle)
    if (t < 0.95 && Math.random() < 0.75) {
      var p = document.createElement('div');
      p.className = 'fly-trail-particle';
      var pSize = Math.floor(Math.random() * 8) + 6;
      p.style.width = pSize + 'px';
      p.style.height = pSize + 'px';
      p.style.left = (curX + (Math.random() - 0.5) * 8) + 'px';
      p.style.top = (curY + (Math.random() - 0.5) * 8) + 'px';
      shell.appendChild(p);
      UI_GAME_TIMING.setTimeout(function () {
        if (p && p.parentNode) p.parentNode.removeChild(p);
      }, 450);
    }

    if (t < 1) {
      UI_GAME_TIMING.requestAnimationFrame(animateFly);
    } else {
      // 飛行結束
      if (flyEl && flyEl.parentNode) flyEl.parentNode.removeChild(flyEl);
    }
  }

  UI_GAME_TIMING.requestAnimationFrame(animateFly);
}

function questClaim(sourceEl) {
  var view = viewState() || {};
  var taskDef = (view.taskIdx >= 0 && typeof TASKS !== 'undefined') ? TASKS[view.taskIdx] : null;
  var rewardType = taskDef ? taskDef.rewardType : 'gold';

  sendUiCommand('task.claim', {}, { keys: ['quest-claim'], panels: ['task'] })
    .then(function (result) {
      if (result && result.err) { blog('⚠️ ' + result.err, 'warn', 'system'); return; }
      
      // 成功領取時觸發特效
      var triggerEl = sourceEl || document.getElementById('quest-bar');
      spawnQuestRewardFlyFx(rewardType, triggerEl);

      if (UI.questPanelOpen) {
        requestPanelData('task', true);
        renderQuestModal();
      }
    }, function (err) {
      reportUiCommandFailure(STR(1930), err, ['task']);
    });
}

function openQuestModal() {
  var modal = $id('quest-modal');
  if (!modal) return;
  UI.questPanelOpen = true;
  QuestGuide.refresh();
  UI.questFocusPending = true;
  refreshUiPanelSubscriptions();
  requestPanelData('task', true);
  modal.style.display = 'flex';
  var qList = $id('quest-modal-list');
  if (qList) qList.scrollTop = 0;
  $id('quest-modal-close').focus();
  renderQuestModal();
  // 開著期間每秒重新索取並重繪：狀態型進度（穿裝/鑲嵌/生命上限）沒有固定髒區訊號
  if (questPanelTimer) clearInterval(questPanelTimer);
  questPanelTimer = setInterval(function () {
    requestPanelData('task', true);
    renderQuestModal();
  }, 1000);
}

function closeQuestModal() {
  hideTooltip();
  var modal = $id('quest-modal');
  if (modal) modal.style.display = 'none';
  if (questPanelTimer) { clearInterval(questPanelTimer); questPanelTimer = null; }
  if (UI.questPanelOpen) {
    UI.questPanelOpen = false;
    QuestGuide.refresh();
    UI.questFocusPending = false;
    refreshUiPanelSubscriptions();
    var bar = $id('quest-bar');
    if (bar) bar.focus({ preventScroll: true });
  }
}

function renderQuestModal() {
  var list = $id('quest-modal-list');
  if (!list || typeof TASKS === 'undefined') return;
  if (uiRenderingSuspended()) return; // 背景分頁不重建
  var snapshot = peekUiPanelData('task');
  var states = (snapshot && snapshot.tasks) || [];
  var view = viewState() || {};
  var currentIndex = states.length ? states.findIndex(function (st) { return st && st.current; }) : view.taskIdx;
  var html = '';
  for (var i = 0; i < TASKS.length; i++) {
    var def = TASKS[i];
    var st = states[i] || null;
    var claimed = !!(st && st.claimed);
    var current = i === currentIndex;
    var ready = st ? st.ready : current && view.taskReady;
    var prog = st ? st.prog : (current ? view.taskProg : 0);
    var cls = claimed ? 'claimed' : (current ? 'current' : 'future');
    var rewardHtml;
    if (claimed) {
      rewardHtml = STR(1931);
    } else {
      rewardHtml = esc(def.rewardLabel);
      if (current) {
        if (ready) {
          rewardHtml += '<button type="button" class="btn sm quest-claim-btn" data-quest-claim ' +
            pendingUiButtonAttributes('quest-claim') + '>' + STR(1932) + '</button>';
        } else if (prog >= def.count) {
          rewardHtml += '<span class="quest-state-doing">（' + esc(STR(2486, STR(1915))) + '）</span>';
        } else {
          rewardHtml += STR(1933);
        }
      }
    }
    html += '<div class="quest-row ' + cls + '" data-quest-index="' + i + '">' +
      '<button type="button" class="quest-row-open" aria-label="' + esc(def.name) + '"></button>' +
      '<span class="quest-col-name">' + esc(def.name) + '</span>' +
      '<span class="quest-col-prog">（' + prog + ' / ' + def.count + '）</span>' +
      '<span class="quest-col-reward">' + rewardHtml + '</span>' +
      '</div>';
  }
  if (list._questMarkup !== html) {
    var focus = document.activeElement;
    var focusedRow = list.contains(focus) && focus.closest('[data-quest-index]');
    var scrollTop = list.scrollTop;
    list.innerHTML = list._questMarkup = html;
    list.scrollTop = scrollTop;
    if (focusedRow) {
      var row = list.querySelector('[data-quest-index="' + focusedRow.dataset.questIndex + '"]');
      if (row) {
        var claim = focus.hasAttribute('data-quest-claim') && row.querySelector('[data-quest-claim]:enabled');
        (claim || row.querySelector('.quest-row-open')).focus({ preventScroll: true });
      }
    }
  }
  // 重新開啟時，任務欄的即時索引可能比上次留下的面板快照新。
  var focusIndex = typeof view.taskIdx === 'number' ? view.taskIdx : currentIndex;
  if (UI.questFocusPending && typeof focusIndex === 'number') {
    UI.questFocusPending = false;
    var activeQuest = list.querySelector('[data-quest-index="' + focusIndex + '"] .quest-row-open');
    if (activeQuest) {
      activeQuest.scrollIntoView({ block: 'center' });
      activeQuest.focus({ preventScroll: true });
    }
  }
}

// 開啟結算彈窗時，將目前尚未死亡結算的戰鬥統計更新到最上方。
function renderCurrentSummary() {
  var list = $id('battle-summary-list');
  if (!list) return;
  var old = list.querySelector('[data-summary-current]');
  if (old) old.remove();
  var html = typeof generateSummaryHtml === 'function' ? generateSummaryHtml(true) : '';
  if (!html) {
    var empty = document.createElement('div');
    empty.className = 'summary-card';
    empty.setAttribute('data-summary-current', 'true');
    empty.innerHTML = '<div class="summary-card-title">' + STR(524) + '</div><div class="summary-card-row">' + STR(663) + '</div>';
    list.insertBefore(empty, list.firstChild);
    return;
  }
  var holder = document.createElement('div');
  holder.innerHTML = html;
  list.insertBefore(holder.firstChild, list.firstChild);
}

/* ==========================================================================
   UI 容器渲染隔離管理器 (UI Containment Manager - 方案 C 獨立模組)
   說明：
     1. 具備高擴充性：支援動態註冊/註銷容器（如 register/unregister）。
     2. 支援按需縮小或增加容器量，互不干擾。
     3. 具備單獨關閉能力：UIContainmentManager.setEnabled(false) 可一鍵拔除所有隔離樣式。
     4. 預設登錄 #skill-trees 技能樹容器（contain: layout style），防止上千個節點引發全局 Reflow。
   ========================================================================== */
var UIContainmentManager = {
  enabled: true,
  registry: {
    'skill-trees': { selector: '#skill-trees', className: 'ui-contain-layout', active: true }
  },

  register: function (id, options) {
    if (!id || typeof id !== 'string') return;
    this.registry[id] = Object.assign({
      selector: '#' + id,
      className: 'ui-contain-layout',
      active: true
    }, options || {});
    this.apply();
  },

  unregister: function (id) {
    if (!id || !this.registry[id]) return;
    var cfg = this.registry[id];
    if (typeof document !== 'undefined') {
      var el = document.querySelector(cfg.selector);
      if (el && cfg.className) {
        el.classList.remove(cfg.className);
      }
    }
    delete this.registry[id];
  },

  setEnabled: function (val) {
    this.enabled = !!val;
    this.apply();
  },

  isContainerActive: function (id) {
    return this.enabled && !!(this.registry[id] && this.registry[id].active);
  },

  apply: function () {
    if (typeof document === 'undefined') return;
    for (var id in this.registry) {
      if (!Object.prototype.hasOwnProperty.call(this.registry, id)) continue;
      var item = this.registry[id];
      var el = document.querySelector(item.selector);
      if (!el) continue;
      var shouldApply = this.enabled && item.active !== false;
      if (shouldApply) {
        if (!el.classList.contains(item.className)) {
          el.classList.add(item.className);
        }
      } else {
        if (el.classList.contains(item.className)) {
          el.classList.remove(item.className);
        }
      }
    }
  },

  init: function () {
    this.apply();
  }
};

if (typeof window !== 'undefined') {
  window.UIContainmentManager = UIContainmentManager;
}
