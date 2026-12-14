'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ 模擬 Worker ============
   遊戲狀態 G 與主迴圈的唯一所在地。主執行緒只保留 DOM、事件、渲染與儲存 I/O。

   載入順序不可調換：
     protocol.js  訊息與指令契約
     shim.js      window / document / UI.dirty / blog / recordLoot* 替身
     模擬層 19 支 依照 index.html 原本的順序（有相依關係；tasks.js 僅 Worker 端載入）

   模擬層檔案一律原封不動載入，不得在此改寫其行為——那 17 支同時是 116 支
   既有測試的受測對象。 */

  importScripts('protocol.js?v=20261214-invasion-stage-rewards-v1', '../game-clock.js?v=1.0.1', 'shim.js?v=20261211-shared-combat-v1');
// 離線結算等分批工作亦共用暫停時鐘；訊息與loop仍能回應存檔及PING。
if (typeof GameClock !== 'undefined') {
  globalThis.setTimeout = GameClock.setTimeout;
  globalThis.clearTimeout = GameClock.clearTimeout;
}
/* String 表：資料檔版本由主執行緒（bridge.js）以網址 sv= 傳入，改文字不必動本檔。 */
var _stringDataVersion = ((typeof self !== 'undefined' && self.location && /[?&]sv=(\w+)/.exec(self.location.search || '')) || [])[1] || '0';
importScripts(
  '../util.js?v=20261211-chest-overflow-v1', '../strings_data.js?v=' + _stringDataVersion, '../strings.js?v=1.0.1', '../game-edition.js?v=1.0.0', '../data.js?v=20261214-sync-invasion-defense-v1', '../runeword_data.js?v=20261130-drop-table', '../gem_resonance_data.js?v=20261028-develop-merge-a8acfe', '../achievement_data.js?v=20261103-equipment-rarity-v3', '../relic_data.js?v=20261114-oni-relic-sync-v1', '../relic.js?v=20261213-demon-realm-v1', '../chest_data.js?v=20261214-sync-invasion-defense-v1', '../chest.js?v=20261212-forge-quality-history-v1', '../status.js?v=20261211-shared-combat-v1', '../formula.js?v=20261214-sync-invasion-defense-v1', '../battle-terrain.js?v=20261030-unlock-god-zone-merge', '../battlefield.js?v=20261213-demon-realm-v1', '../stats.js?v=20261205-soul-origin-icon-v1',
  '../item.js?v=20261212-divine-gem-library-v1', '../gem_resonance.js?v=20261126-unlock-tip-format-v1','../runeword.js?v=20261214-invasion-stage-rewards-v1',
  '../skills.js?v=20261213-demon-realm-v1', '../skills2.js?v=20261213-knife-nearby-v1', '../elite_data.js?v=20261028-develop-merge-a8acfe', '../talents.js?v=20261210-tower-multi-boss-v1',
  '../save-schema.js?v=20261211-task-attribute-points-v1', '../player.js?v=20261214-invasion-stage-rewards-v1', '../system-unlocks.js?v=20261214-invasion-transition-v1', '../special_rules.js?v=20261030-unlock-progress',
  '../combat.js?v=20261214-invasion-stage-rewards-v1', '../elite.js?v=20261211-combat-peak-v1', '../elite_boss.js?v=20261210-tower-multi-boss-v1', '../elite_boss_recipes.js?v=20261210-thunder-crater-spike-v1', '../legendary.js?v=20261214-invasion-transition-v1', '../tower.js?v=20261210-tower-multi-boss-v1',
  '../factory.js?v=20261211-legendary-mythic-v1', '../newforge.js?v=20261212-forge-quality-history-v1', '../forge.js?v=20261212-forge-quality-history-v1', '../save.js?v=20261211-legendary-mythic-v1',
  '../tasks.js?v=20261211-task-attribute-points-v1', '../achievements.js?v=20261120-integrated-v1', '../leaderboards.js?v=1.0.0'
);
/* GM 指令執行層。面板留在主執行緒（js/gm.js），執行層必須在狀態所在的這一側。
   它自己會擋非本機 hostname；Worker 的 location 是本檔的 URL，判定結果與主執行緒一致。 */
importScripts('../gm_exec.js?v=20261214-invasion-portal-lifetime-v1');
var _demonDataVersion = ((typeof self !== 'undefined' && self.location && /[?&]dv=(\w+)/.exec(self.location.search || '')) || [])[1] || '0';
importScripts('../demon-realm-data.js?v=' + _demonDataVersion, '../demon-realm.js?v=20261214-invasion-portal-lifetime-v1', '../demon-realm-effects.js?v=20261214-invasion-vfx-v1');

/* ---- 決定論測試模式（只在本機、只在網址帶 ?seed=N 時啟用）----
   存在的唯一理由：讓瀏覽器實機跑出來的結果，能和 headless 模擬器
   （scripts/sim/engine.js）逐檢查點比對。沒有這個模式，比對在結構上就做不到：

     1. Math.random 未種子化 → 兩邊必然分岔
     2. 更隱蔽的一點：下面 loop() 的 `dt = Math.min(_catchupDebt, TICK_MS/1000)`
        每輪最後會走一個**不足一步**的殘步，而欠帳來自真實計時器，
        幾乎不會剛好是 0.1 的倍數。所以連「同一個瀏覽器跑兩次」都不會一樣。

   測試模式改動的就是這兩件事，其餘一律不動：
     - Math.random 換成與 scripts/sim/rng.js 相同的 mulberry32
     - 只走整步，殘餘留到下一輪（DETERMINISTIC_STEPS）

   ⚠️ 這代表測試模式與正式遊玩有一處差異：殘步。比對報告必須註明這一點。
   安全邊界沿用 js/gm_exec.js 的作法：只認本機 hostname，不依賴可被前端覆寫的旗標。 */
var DETERMINISTIC_STEPS = false;
(function installTestSeed() {
  var loc = (typeof location !== 'undefined') ? location : null;
  var host = loc && loc.hostname;
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1') return;
  var m = /[?&]seed=(\d+)(&|$)/.exec((loc && loc.search) || '');
  if (!m) return;
  var a = (Number(m[1]) >>> 0) || 1;
  Math.random = function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  DETERMINISTIC_STEPS = true;
})();

/* ---- 節奏參數 ---- */
var TICK_MS = 100;          // 模擬步長
var TICK_EMIT_MS = 200;     // 對主執行緒送 tick 的間隔（5Hz）
var AUTOSAVE_SEC = 15;      // 自動存檔
var FOLDER_AUTOSAVE_SEC = 600;

var _booted = false;
var _loopTimer = 0;
var _catchupTimer = 0;
var _backgroundHidden = false;
var _lastTickAt = 0;
/* ---- 節流基準是真實時間，不是模擬出的遊戲時間 ----
   這三個原本是累加器，加的是「這次 loop 模擬掉的遊戲秒數」。正常運行時一次 loop
   就是一步 TICK_MS，遊戲時間等於真實時間，看不出差別；但補欠帳時一次 loop 會模擬掉
   數十秒遊戲時間（CPU 預算 30ms ÷ 每遊戲秒約 0.67ms），門檻立刻被跨過：
   自動存檔從 15 秒一次變成每個 loop（0.1 秒）一次、資料夾同步從 10 分鐘一次變成約
   1.3 秒一次，各放大約 150 與 450 倍。

   一次自動存檔的實際成本是「整份存檔序列化 → 跨執行緒複製 → 主執行緒 gzip 與
   IndexedDB／檔案寫入」，後期存檔約 400 KB。放大幾百倍後主執行緒會被寫入塞滿，
   玩家的指令要等十秒才有反應，watchdog 也會因為收不到訊息而誤判 Worker 已死並重啟，
   重啟又會丟掉還沒補完的欠帳、改用固定費率的離線收益結算。整條鏈的源頭就是這裡。 */
var _lastEmitAt = 0;
var _lastAutoAt = 0;
var _lastFolderAt = 0;
var _persistSeq = 0;
var _pendingPersist = {};   // token -> kind，等主執行緒回 saveResult
/* 重新開局送出後到頁面真的重載之間，這顆 Worker 的 G 仍是「舊局」。
   期間任何一次自動存檔／關閉落地都會把舊局寫回同一個 auto_current，蓋掉新局。 */
var _restarting = false;
var _maxRunId = 1;          // 由 boot 帶入；重新開局時用來決定新局編號

/* ---- 訊息量測（P4 用，預設關閉）----
   量測本身會扭曲被量測的對象：為了算 payload 大小而做一次 JSON.stringify，
   成本可能比訊息本身還高。所以只在 Worker URL 帶 ?measure=1 時才啟用，
   平常完全不付這個代價。

   兩個數字量的是不同東西，不要混用：
   - bytes：JSON 位元組數，只是**規模的代理指標**。postMessage 走的是 structured
     clone，不是 JSON，實際成本與此不成正比。
   - postMs：postMessage 呼叫本身的耗時，包含 structured clone，這才是真實成本。 */
var MEASURE = (typeof location !== 'undefined') && /[?&]measure=1(&|$)/.test(location.search || '');
var MEASURE_STATS = Object.create(null);

function measureRecord(type, payload, postMs, packedBytes) {
  var s = MEASURE_STATS[type];
  if (!s) s = MEASURE_STATS[type] = { count: 0, bytes: 0, maxBytes: 0, postMs: 0, maxPostMs: 0 };
  s.count++;
  s.postMs += postMs;
  if (postMs > s.maxPostMs) s.maxPostMs = postMs;
  try {
    var bytes = packedBytes || JSON.stringify(payload).length;
    s.bytes += bytes;
    if (bytes > s.maxBytes) s.maxBytes = bytes;
  } catch (e) { /* 無法序列化就只記時間 */ }
}

function measureSnapshot() {
  if (!MEASURE) return null;
  var out = Object.create(null);
  for (var type in MEASURE_STATS) {
    var s = MEASURE_STATS[type];
    out[type] = {
      count: s.count,
      avgBytes: Math.round(s.bytes / s.count),
      maxBytes: s.maxBytes,
      avgPostMs: +(s.postMs / s.count).toFixed(3),
      maxPostMs: +s.maxPostMs.toFixed(3)
    };
  }
  return out;
}

function post(type, payload, transfer) {
  payload = payload || {};
  payload.type = type;
  var packedBytes = MEASURE && payload.result && payload.result.rewardPack ? chestAckSize(payload) : 0;
  var t0 = MEASURE ? performance.now() : 0;
  if (transfer) self.postMessage(payload, transfer);
  else self.postMessage(payload);
  if (!MEASURE) return;
  measureRecord(type, payload, performance.now() - t0, packedBytes);
}

function reportError(where, err) {
  post(MSG_OUT.ERROR, {
    where: where,
    message: err && err.message ? err.message : String(err),
    stack: err && err.stack ? String(err.stack) : ''
  });
}

/* ---- 背景掛機（v9 起）----
   遊戲規則：**分頁在背景＝仍在線上掛機，只有整個遊戲被關掉才算離線。**
   所以隱藏分頁一律維持即時模擬，離線結算只在開機時發生（見 boot）。

   離線收益按固定戰鬥間隔抽取存檔關卡的野外波次，背景分頁則繼續逐步模擬戰鬥。
   將兩套流程混用時，隱藏時間從 `_hiddenAt` 起算，離線時間從 `savedAt` 起算，會漏掉一段收益。

   真正要解決的是瀏覽器對背景分頁計時器的降頻：計時器晚回來時，
   `elapsed` 會一次很大，舊碼直接截斷成 10 秒，等於把降頻期間的時間丟掉。
   改為「欠帳 + 每次 loop 花固定 CPU 預算補」，時間不丟，也不會為了補進度
   把 Worker 卡住不回訊息。

   量測（Node，V8）：模擬 1 小時遊戲時間＝新手 1.5 秒、後期存檔（Lv.260、背包 800）
   2.4 秒 CPU。所以補一小時只要兩秒多——舊的 10 秒上限是主執行緒才需要的限制
   （在那裡補 10 秒以上會凍畫面），Worker 裡沒有這個約束。 */
var _catchupDebt = 0;          // 尚未補完的遊戲時間（秒）
var _offlineBootTimer = 0;
var _menuPaused = false, _menuPausedAt = 0, _menuDeferredCommands = [];
function setMenuPaused(paused) {
  if (typeof paused !== 'boolean' || paused === _menuPaused) return;
  var now = Date.now();
  if (paused) {
    if (_booted && _lastTickAt) _catchupDebt = Math.min(_catchupDebt + Math.max(0, now - _lastTickAt) / 1000, MAX_CATCHUP_DEBT_SEC);
    _menuPausedAt = now;
  } else {
    var elapsed = Math.max(0, now - _menuPausedAt);
    if (typeof G !== 'undefined' && G.forge && G.forge.crafting) G.forge.crafting.startedAt += elapsed;
    if (_offlineBootTimer && typeof G !== 'undefined' && G.savedAt) G.savedAt += elapsed;
    _lastAutoAt += elapsed; _lastFolderAt += elapsed;
    if (typeof UI !== 'undefined' && UI.dirty) UI.dirty.forge = true;
  }
  _menuPaused = paused; _lastTickAt = now;
  if (typeof GameClock !== 'undefined') GameClock.setPaused(paused);
  if (!paused) {
    var waiting = _menuDeferredCommands; _menuDeferredCommands = [];
    waiting.forEach(dispatchGameCommand);
    if (_booted) emitTick();
  }
}
function dispatchGameCommand(msg) {
  if (_menuPaused && !/^(save\.|settings\.|stats\.)/.test(msg.name || '')) {
    _menuDeferredCommands.push(msg); return;
  }
  var result = runCommand(msg.name, msg.args, true);
  var data = result.result, transfer;
  if (msg.name === 'chest.open' && result.ok && data && (data.rewardPack || (data.rewards && data.rewards.length >= 512))) {
    var pack = data.rewardPack || chestPackResult(data);
    data = { chestId: data.chestId, opened: data.opened, doubled: data.doubled, equip: data.equip, rewardPack: pack };
    transfer = [pack.codes.buffer, pack.openings.buffer, pack.amounts.buffer];
  }
  post(MSG_OUT.ACK, { id: msg.id, ok: result.ok, result: data, error: result.error }, transfer);
  if (result.ok) emitTick();
}
// 與離線收益同上限：背景掛機不該比關掉遊戲更優待。typeof 保護是因為既有測試會以
// importScripts 空實作載入本檔（模擬層未載入），不能讓模組載入期就炸掉。
var MAX_CATCHUP_DEBT_SEC = (typeof OFFLINE_MAX_HOURS === 'number' ? OFFLINE_MAX_HOURS : 24) * 3600;
var CATCHUP_BUDGET_MS = 30;    // 單次 loop 最多花在補進度的 CPU 時間
var MAX_CATCHUP_STEPS = 2000;  // 保險絲：單次 loop 的步數硬上限（200 秒遊戲時間）
var CATCHUP_YIELD_MS = 24;     // 批次間讓 Worker 處理玩家指令與存檔

/* 回報給主執行緒的「正在補進度」門檻。每次 loop 進來時 _catchupDebt 本來就有一個
   TICK_MS，那是正常節奏不是欠帳；超過一秒才代表真的落後了。
   主執行緒拿它放寬 watchdog 的判定門檻（見 bridge.js 的存活監測）。 */
var CATCHUP_REPORT_MIN_SEC = 1;

/* 補進度期間的視覺靜默（見 shim.js shimSetCatchupSilent）：欠帳超過 ENTER 秒、而且單步便宜（真的在快轉，
   一個 loop 能跑好幾步）才進入；欠帳補到 LEAVE 秒以內恢復，所以回到前景後只播最後約 2 秒。
   單步很貴（≥EXPENSIVE_STEP_MS，模擬本身比現實慢）時不靜默——那是慢動作而不是快轉，
   把畫面關掉比慢動作更像當機。 */
var CATCHUP_SILENT_ENTER_SEC = 4;
var CATCHUP_SILENT_LEAVE_SEC = 2;
var CATCHUP_CHEAP_STEP_MS = 15;
var CATCHUP_EXPENSIVE_STEP_MS = 25;
var _catchupSilent = false;
var _stepMsEma = 0;            // 單步耗時的指數平均（真實時間）
function catchupSilentDecide(cur, debt) {
  if (cur) return !(debt <= CATCHUP_SILENT_LEAVE_SEC || _stepMsEma >= CATCHUP_EXPENSIVE_STEP_MS);
  return debt > CATCHUP_SILENT_ENTER_SEC && _stepMsEma < CATCHUP_CHEAP_STEP_MS;
}

/* 補進度的計時來源要與遊戲時間分開：Date.now() 在測試裡是可控的假時鐘，
   拿它當預算計時會失效。performance.now() 是單調時鐘，正是這裡要的。 */
function catchupClock() {
  return (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
    ? performance.now()
    : Date.now();
}

/* ---- 由 ui.js 搬回 Worker 的狀態維護 ----
   這三段原本寫在渲染函式裡，等於「畫面更新時順便改存檔」。渲染有副作用本身就是問題：
   切到別的頁籤就不會發生，開了 PiP 又會重複發生。狀態維護屬於模擬層，搬回這裡。
   P3 請把 ui.js 對應的那幾段刪掉，只保留讀取。 */

/* 資源列首次顯示旗標：數量大於 0 就永久解鎖（原 ui.js renderHeader 內）。
   鍵名沿用 DOM id（r-essence…），因為既有存檔就是這樣存的，不能為了好看而破壞相容。 */
var SHOWN_RES_KEYS = [
  ['r-essence', 'essence'], ['r-dust', 'dust'], ['r-ancient-essence', 'ancientEssence'],
  ['r-soul-origin', 'soulOrigin'], ['r-demon-seed', 'demonSeed']
];

/* 旗標是**設了就不會再清除**的，所以已經是 true 的就不必再算一次。
   這個 early-skip 不改變任何語意，純粹省掉重複計算——而它省掉的量不小：
   本函式每 0.2 秒跑一次，其中 totalGemsAll() 會掃過全部寶石種類 × 5 個等級，
   `for in p.books` 又是一次物件走訪。headless 縮時模擬的 profile 顯示這一支
   （含 totalGemsAll/gemCount）佔掉總 CPU 的 39%，只為了決定頂欄圖示要不要顯示。
   瀏覽器端同樣每秒跑 5 次，玩家的機器也一直在付這筆錢。 */
function updateShownRes() {
  var p = G && G.player;
  if (!p) return;
  if (!p.shownRes) p.shownRes = {};
  var sr = p.shownRes;
  for (var i = 0; i < SHOWN_RES_KEYS.length; i++) {
    var key = SHOWN_RES_KEYS[i][0];
    if (!sr[key] && (p[SHOWN_RES_KEYS[i][1]] || 0) > 0) sr[key] = true;
  }
  if (!sr['r-gems'] && typeof totalGemsAll === 'function' && totalGemsAll() > 0) sr['r-gems'] = true;
  if (!sr['r-books']) {
    var books = 0;
    for (var bk in p.books) books += p.books[bk] || 0;
    if (books > 0) sr['r-books'] = true;
  }
}

/* 鑲孔補齊：舊存檔的裝備可能缺 sockets 欄位。原本靠 ui.js 渲染詳情時才補
   （`ensureSockets(it)`），代表沒點開過的裝備永遠不會被補到，鑲孔數也就時有時無。
   改在讀檔後一次補齊全部裝備。 */
function backfillItemSockets() {
  if (typeof ensureSockets !== 'function' || !G) return;
  var seen = [];
  function walk(list) {
    if (!list) return;
    for (var k in list) {
      var it = list[k];
      if (it && it.id && seen.indexOf(it) === -1) {
        seen.push(it);
        ensureSockets(it);
        if (typeof normalizeTwoHandItemCounts === 'function') normalizeTwoHandItemCounts(it);
        if (typeof rwMigrateSocketRunes === 'function') rwMigrateSocketRunes(it);   // 舊版共用鑲孔的符文 → 符文孔
      }
    }
  }
  walk(G.inventory);
  walk(G.equipment);
  if (Array.isArray(G.equipmentSets)) G.equipmentSets.forEach(walk);
  if (typeof newForgeAllQueuedItems === 'function') walk(newForgeAllQueuedItems(G));
}

/* 戰鬥中每個 emit 週期都把 battle 標髒。

   為什麼需要這一支：血條畫在 battle 面板裡，面板不推就不會重畫。而 combat.js 的
   10 處 UI.dirty.battle 全部落在**結構性事件**上（暫停、敵人清單變動、復活、新波生成、
   清波、死亡退場、換關），傷害套用的路徑上一處都沒有。

   實測（2.5 分鐘、1500 個 200ms 週期）：血量有變化的 824 幀裡，只有 157 幀（19%）
   通知了畫面；兩次刷新最長間隔 3.6 秒。玩家看到的是「好幾秒不掉血，然後忽然見底」——
   累積數秒的傷害在下一次結構性事件時一次現形。

   刻意不逐一去傷害來源補標記：DoT、反傷、多段技、敵人技能、吸血各有各的路徑，
   補得完也保證不了下一個新增的傷害來源會記得補。改成「戰鬥中就是每幀都要重畫」，
   一處涵蓋全部。battle 面板實測 2.8 KB，5Hz 約 14 KB/秒，成本可忽略。 */
function markCombatDirty() {
  if (typeof isCombatPaused === 'function' && isCombatPaused()) return; // 暫停時沒有東西會動
  /* 既有測試有些用精簡 context 直接驅動 loop()，那裡沒有 UI 替身。
     沿用 js/combat.js:26 的既有寫法防護，不要求測試為了這支去補環境。 */
  if (typeof UI !== 'undefined' && UI.dirty) UI.dirty.battle = true;
}

/* 神鑄開放公告：原本由 uiTick 偵測並寫旗標。改由 Worker 在解鎖當下設旗標並送一次事件，
   UI 只負責顯示。旗標寫在存檔裡，所以只會提示一次。 */
function checkForgeUnlockNotice() {
  if (typeof forgeUnlocked !== 'function' || !forgeUnlocked()) return;
  var fs = forgeState();
  if (fs.unlockNotified) return;
  fs.unlockNotified = true;
  UI.dirty.header = true;
  shimPushEvent('notice', { key: 'forgeUnlocked' });
}

/* ---- 模擬時鐘 ----
   與 js/util.js:4 的 GT 只差一件事：GT 在戰鬥暫停時停住，SIM_T 照走。

   GT 停住是它的語意（它衡量「打了多久」），但暫停期間 simStep 仍然在跑
   factoryTick / newForgeTick / forgeTick——狀態有在動，只是 GT 沒記錄到。
   於是任何想用時間軸把兩次執行對齊的東西（真人軌跡重播、瀏覽器↔headless 交叉驗證）
   一碰到暫停就整批錯開，而分岔點會落在暫停之後好幾秒，看起來像別的原因。

   SIM_T 是那條不會停的軸。與 GT 同樣是每步累加、從 0 起算、不進存檔，
   所以兩次執行只要從同一份存檔開機，它就是同一條刻度。 */
var SIM_T = 0;

/* 慢單步診斷：Worker 一旦被某段同步工作塞住，主執行緒只看得到「Worker 靜默 N 秒」，
   看不出是哪一段。這裡記下「最近 30 秒內最慢的一次 loop」與它各階段的耗時，隨 tick 的 diag 帶出，
   平常（<100ms）不帶，所以不增加訊息量。階段只計五個 tick 函式與 emit／persist，成本是每步 7 次計時。 */
var SLOW_LOOP_MS = 100, SLOW_KEEP_MS = 30000;
var _slowWorst = null;       // { ms, at, ph:{forge,field,tower,factory,newForge,emit,persist}, steps }
var _stepPh = { forge: 0, field: 0, tower: 0, factory: 0, newForge: 0 };
var _loopPh = { forge: 0, field: 0, tower: 0, factory: 0, newForge: 0, emit: 0, persist: 0 };
function _phNow() { return performance.now(); }
function simStep(dt) {
  if (typeof SG_STEP_ATTACKS === 'undefined') return runSimStep(dt);
  var previous = SG_STEP_ATTACKS;
  SG_STEP_ATTACKS = {};
  try {
    return runSimStep(dt);
  } finally {
    SG_STEP_ATTACKS = previous;
  }
}

function runSimStep(dt) {
  SIM_T += dt;
  if (typeof angelAfterglowTick === 'function') angelAfterglowTick();
  var combatPaused = typeof isCombatPaused === 'function' && isCombatPaused();
  if (!combatPaused) GT += dt;
  var t0 = _phNow(), t1;
  if (typeof forgeTick === 'function') forgeTick(Date.now());
  t1 = _phNow(); _loopPh.forge += t1 - t0; t0 = t1;
  if (combatPaused && typeof demonRealmPortalTick === 'function') demonRealmPortalTick();
  if (!combatPaused) {
    if (typeof fieldTick === 'function') fieldTick(dt);
    t1 = _phNow(); _loopPh.field += t1 - t0; t0 = t1;
    if (typeof towerTick === 'function') towerTick(dt);
    /* 遺物「急行令」：封魔塔連續挑戰時，塔戰（含場間倒數）多走一段時間＝加速。
       GT 跟著多走，技能冷卻、BOSS 動作鎖等以 GT 計時的東西一起加速；野外在塔戰期間不動，熔爐不受影響。
       速度上限 ×2（數值強度 100%），額外的這段永遠不超過一步，不會跳過判定。 */
    var towerSpeed = (typeof towerAutoSpeedMult === 'function') ? towerAutoSpeedMult() : 1;
    if (towerSpeed > 1) {
      var towerExtra = dt * Math.min(1, towerSpeed - 1);
      GT += towerExtra;
      towerTick(towerExtra);
    }
    t1 = _phNow(); _loopPh.tower += t1 - t0; t0 = t1;
  }
  if (typeof factoryTick === 'function') factoryTick(dt);
  t1 = _phNow(); _loopPh.factory += t1 - t0; t0 = t1;
  if (typeof newForgeTick === 'function') newForgeTick(dt);
  _loopPh.newForge += _phNow() - t0;
  if (typeof achTick === 'function') achTick(dt);
  if (typeof relicTick === 'function') relicTick();   // 遺物「晨鐘」到期時作廢屬性快取
}
function slowLoopBegin() { for (var k in _loopPh) _loopPh[k] = 0; return _phNow(); }
function slowLoopEnd(t0, steps) {
  var ms = _phNow() - t0;
  if (ms < SLOW_LOOP_MS) return;
  var now = Date.now();
  if (_slowWorst && now - _slowWorst.at <= SLOW_KEEP_MS && _slowWorst.ms >= ms) return;
  var ph = {};
  for (var k in _loopPh) ph[k] = Math.round(_loopPh[k]);
  _slowWorst = { ms: Math.round(ms), at: now, ph: ph, steps: steps };
}
function slowLoopSnapshot() {
  if (!_slowWorst) return null;
  if (Date.now() - _slowWorst.at > SLOW_KEEP_MS) { _slowWorst = null; return null; }
  return _slowWorst;
}

/* 決定論測試模式的迴圈：每次計時器只走**一整步**，維護區塊固定每 N 步跑一次。
   刻意寫成獨立分支而不是在正式路徑上灑條件式——正式路徑一行都不該被這個模式影響。

   測試模式下遊戲時間會落後真實時間（每個計時器週期只走 0.1 秒），這是刻意的：
   要的是可重現的步序，不是即時性。

   同時**不做非自願的落地存檔**——不去動測試用 origin 的儲存空間。這件事由
   requestPersist 把關（見該處說明），不是靠這個迴圈剛好沒呼叫自動存檔：
   onVisibility 的 SHUTDOWN 不經過這裡，只靠迴圈是擋不住的。 */
var _detSteps = 0;
function emitUrgentVisualEvents() {
  if (typeof shimDrainUrgentVisualEvents !== 'function') return;
  var events = shimDrainUrgentVisualEvents();
  if (events.length) post(MSG_OUT.VISUAL, { events: events });
}

function deterministicLoop() {
  if (!_booted) return;
  try {
    simStep(TICK_MS / 1000);
    emitUrgentVisualEvents();
    _detSteps++;
    if (_detSteps % Math.round(TICK_EMIT_MS / TICK_MS) === 0) {
      updateShownRes();
      checkForgeUnlockNotice();
      markCombatDirty();
      emitTick();
    }
  } catch (e) {
    reportError('deterministicLoop', e);
  }
}

function loop() {
  if (!_booted) return;
  if (typeof expireMysteryMerchant === 'function' && expireMysteryMerchant()) emitTick();
  if (_menuPaused) return;
  if (offlineProgressPending()) return;
  if (DETERMINISTIC_STEPS) { deterministicLoop(); return; }
  var _lt0 = slowLoopBegin();
  try {
    var now = Date.now();
    /* 經過時間一律進欠帳，不截斷——截斷等於把背景降頻期間的時間送給瀏覽器。
       上限只擋「分頁被凍結好幾天」這種極端值。 */
    _catchupDebt = Math.min(_catchupDebt + (now - _lastTickAt) / 1000, MAX_CATCHUP_DEBT_SEC);
    _lastTickAt = now;

    /* 用 CPU 預算而非固定秒數收斂：不同裝置與不同存檔大小的每步成本差很多，
       固定秒數要嘛在慢機器上卡住 Worker、要嘛在快機器上補得沒必要地慢。
       預算用完就把剩下的留到下一次 loop，期間 Worker 仍能回應面板與指令。 */
    var budgetUntil = catchupClock() + CATCHUP_BUDGET_MS;
    var stepped = 0;
    var steps = 0;
    while (_catchupDebt > 0.0001) {
      var dt = Math.min(_catchupDebt, TICK_MS / 1000);
      _catchupSilent = catchupSilentDecide(_catchupSilent, _catchupDebt);
      if (typeof shimSetCatchupSilent === 'function') shimSetCatchupSilent(_catchupSilent);
      var _stepT0 = _phNow();
      simStep(dt);
      emitUrgentVisualEvents();
      _stepMsEma += ((_phNow() - _stepT0) - _stepMsEma) * 0.2;
      _catchupDebt -= dt;
      stepped += dt;
      /* 步數上限是保險絲：計時來源若被替換成不會前進的假時鐘（既有測試就是這樣），
         只靠 CPU 預算會一路把欠帳跑完，變成一次很長的同步工作。 */
      if (++steps >= MAX_CATCHUP_STEPS || catchupClock() >= budgetUntil) break;
    }

    if (_catchupSilent && _catchupDebt <= CATCHUP_SILENT_LEAVE_SEC) {
      _catchupSilent = false;
      if (typeof shimSetCatchupSilent === 'function') shimSetCatchupSilent(false);
    }

    /* 一律以 now（真實時間）判斷，`stepped` 只用來推進模擬，不參與節流——見宣告處的說明。
       補進度期間 UI 照樣 5Hz 更新、自動存檔照樣 15 秒一次，與正常遊玩完全相同。 */
    var _tp = _phNow();
    if (now - _lastEmitAt >= TICK_EMIT_MS) {
      _lastEmitAt = now;
      updateShownRes();
      checkForgeUnlockNotice();
      markCombatDirty();
      emitTick();
    }
    var _te = _phNow();
    _loopPh.emit = _te - _tp;

    if (now - _lastAutoAt >= AUTOSAVE_SEC * 1000) {
      _lastAutoAt = now;
      requestPersist(PERSIST_KINDS.AUTO);
    }

    if (now - _lastFolderAt >= FOLDER_AUTOSAVE_SEC * 1000) {
      _lastFolderAt = now;
      requestPersist(PERSIST_KINDS.FOLDER);
    }
    _loopPh.persist = _phNow() - _te;
  } catch (e) {
    reportError('loop', e);
  }
  slowLoopEnd(_lt0, steps);
  // 進度大量落後時，不必每批都等下一個正常 tick。保留事件迴圈空檔，讓指令與存檔先進來。
  if (_loopTimer && !_backgroundHidden && !_catchupTimer && _catchupDebt > CATCHUP_SILENT_LEAVE_SEC) {
    _catchupTimer = setTimeout(function () {
      _catchupTimer = 0;
      loop();
    }, CATCHUP_YIELD_MS);
  }
}

/* ---- 高頻視圖 ----
   只放 TICK_VIEW_KEYS 列出的純量。背包、技能樹等大型結構一律走 panel。 */
function buildView() {
  var p = (G && G.player) || {};
  var st = (G && G.stage) || {};
  /* 血／魔／護盾是「正在打的那一場」的玩家：塔戰期間野外凍結，讀 FIELD.player
     會讓戰場上的血瓶整場停在進塔前的值。 */
  var fp = (G && G.tower && G.tower.active && typeof TOWER !== 'undefined' && TOWER && TOWER.player)
    ? TOWER.player
    : ((typeof FIELD !== 'undefined' && FIELD) ? FIELD.player : null);
  var stats = (typeof getStats === 'function') ? getStats() : null;
  var tv = (G && typeof taskQuickView === 'function') ? taskQuickView() : null;
  // 附魔書在狀態裡是每種一格的物件；頂欄只顯示總數，別把整個物件塞進高頻視圖
  var bookTotal = 0;
  for (var bk in p.books) bookTotal += p.books[bk] || 0;
  return {
    gold: p.gold || 0,
    scrap: p.scrap || 0,
    essence: p.essence || 0,
    dust: p.dust || 0,
    ancientEssence: p.ancientEssence || 0,
    soulOrigin: p.soulOrigin || 0,
    demonSeed: p.demonSeed || 0,
    gems: (typeof totalGemsAll === 'function') ? totalGemsAll() : 0,
    books: bookTotal,
    level: p.level || 0,
    xp: p.xp || 0,
    xpMax: (typeof xpForLevel === 'function') ? xpForLevel(p.level || 1) : 0,
    hp: fp ? fp.hp : 0,
    hpMax: stats ? stats.hp : 0,
    mp: fp ? fp.mp : 0,
    mpMax: stats ? stats.mp : 0,
    shield: fp ? fp.shield : 0,
    stage: st.current || 0,
    zone: st.zone || '',
    gt: GT,
    /* 見 SIM_T 宣告處：暫停時 gt 停住、simT 照走，對齊用的是後者。 */
    simT: SIM_T,
    paused: typeof isCombatPaused === 'function' ? !!isCombatPaused() : false,
    towerActive: !!(G && G.tower && G.tower.active),
    forgeBusy: typeof forgeIsBusy === 'function' ? !!forgeIsBusy() : false,
    /* 任務快捷列（v18）：三個純量；名稱與獎勵文字由主執行緒讀共載 TASKS 表 */
    taskIdx: tv ? tv.idx : -1,
    taskProg: tv ? tv.prog : 0,
    taskReady: tv ? tv.ready : false
  };
}

/* 每遊戲秒的玩家傷害計算次數：取最近約 1 遊戲秒的視窗，除以視窗內走過的模擬時間。
   以遊戲時間計而不是現實時間——平衡看的是「每遊戲秒幾次」，模擬落後時兩者會不同。 */
var _hitWin = [];
function hitRateSnapshot() {
  if (typeof HIT_CALLS === 'undefined') return 0;
  _hitWin.push([SIM_T, HIT_CALLS + (typeof HIT_DIRECT === 'undefined' ? 0 : HIT_DIRECT)]);
  while (_hitWin.length > 2 && SIM_T - _hitWin[1][0] >= 1) _hitWin.shift();
  var a = _hitWin[0], b = _hitWin[_hitWin.length - 1];
  var span = b[0] - a[0];
  return span > 0.05 ? (b[1] - a[1]) / span : 0;
}

function emitTick() {
  post(MSG_OUT.TICK, {
    hitRate: hitRateSnapshot(),
    view: buildView(),
    dirty: shimDrainDirty(),
    events: shimDrainEvents(),
    diag: shimDiagSnapshot(),
    slow: slowLoopSnapshot(),
    measure: measureSnapshot(),
    // 一個數字，成本可忽略；主執行緒靠它判斷 Worker 是「忙著補進度」還是「死了」
    catchup: _catchupDebt > CATCHUP_REPORT_MIN_SEC ? Math.round(_catchupDebt) : 0
  });
}

/* ---- 面板資料 ----
   P4 會依實測結果再裁切；目前先給該面板需要的狀態切片，不整份丟。 */
/* ---- 背包投影 ----
   背包格子只用到 7 個直接欄位，加上 itemEnchants() 的 enchant/enchants
   與 ancientStarBadgeHTML() 需要的太古詞條數。詞條本身不送：
   實測後期存檔 800 件完整資料 305 KB，投影後 122 KB（少 60%），
   而保留 affixes 只能少 17%——詞條就是主體。

   需要完整資料的地方（詳情面板、格子 tooltip）改用 params.detailIds 按需索取。 */
var INV_CELL_FIELDS = ['id', 'rarity', 'slot', 'level', 'upgrade', 'synthesized',
                       'locked', 'name', 'weaponType', 'enchant', 'enchants', 'runes', 'kind'];
var INV_DETAIL_MAX = 200; // 單次索取明細的上限，避免一次要回整包

function inventoryCellView(it, includeEvaluation, forgeEligibilityCache) {
  var out = {};
  for (var i = 0; i < INV_CELL_FIELDS.length; i++) {
    var f = INV_CELL_FIELDS[i];
    if (it[f] !== undefined) out[f] = it[f];
  }
  /* getItemAncientCount 住在 item.js（importScripts 順序在本檔之前），直接呼叫。
     這裡傳的是真實物品（有 affixes、沒有 ancientCount），走的是逐條計數那條路徑；
     item.js 裡的 ancientCount 短路分支是給主執行緒讀投影用的。 */
  out.ancientCount = getItemAncientCount(it);
  out.ancientForgeCount = divineForgeAncientCount(it);
  out.ancientForgeOrders = divineForgeAncientOrders(it);
  // 以真裝備驗證，不把passive／imprint明細塞回精簡背包。同次投影共用相同資格條件的結果。
  var enchantKey = [it.kind, it.rarity, it.slot, it.weaponType || '', divineForgeEnchantPassives(it).length].join(':');
  var eligible = forgeEligibilityCache && forgeEligibilityCache[enchantKey];
  if (typeof eligible !== 'boolean') {
    eligible = divineForgeItemEligible(it, 'enchant');
    if (forgeEligibilityCache) forgeEligibilityCache[enchantKey] = eligible;
  }
  out.forgeEnchantEligible = eligible;
  // 格線自己依目前的修羅狀態計算可穿部位，且不讀換裝評分。
  if (includeEvaluation === false) return out;
  /* 裝備強弱評分。與 ancientCount 同理：投影裁掉了 affixes/sockets，
     而 itemScore() 需要那些欄位，所以只能在還握有真實物品的這裡算。

     加這個欄位是為了讓「換裝」這個動作有依據。背包投影原本只有品質與等級，
     光看品質換裝是錯的——R0+6 可能比 R2+0 強。評分是遊戲既有的判準
     （js/formula.js:1325，背包滿載「捨弱留強」用的就是它），
     暴露出來之後，模擬器的策略層才能像玩家一樣「看數字挑最好的穿」，
     而不需要自己實作一套強弱比較。 */
  out.score = (typeof itemScore === 'function') ? itemScore(it) : 0;
  /* 這件裝備可以裝在哪些部位（js/data.js:346 的 equipSlotsForItem）。
     不能靠「把部位鍵結尾的數字去掉」來推：雙手武器的合法部位只有 weapon，
     推出來的 weapon2 會讓遊戲為了騰出副手而把主手卸下（js/player.js:291），
     結果主手變空、武器躺在副手。哪件能裝哪裡是遊戲的規則，讓遊戲自己講。 */
  out.slots = (typeof equipSlotsForItem === 'function') ? equipSlotsForItem(it) : [];
  return out;
}

/* ---- 神鑄法陣投影 ----

   params.craft 為 falsy 時只回原本的 forge 狀態（UI 走這條，行為不變）。
   宣告 craft 的策略才會付掃背包的成本。

   為什麼要在遊戲這一側算：
   1. **產物等級 ＝ 六件素材中最高那一件**（js/forge.js resolveForge 的
      `maxLv = Math.max(maxLv, it.level)`）。所以只要一件高等就夠，另外五件是
      同品質的垃圾也無所謂。策略要挑「等級最高的一件 ＋ 等級最低的五件」，
      而背包是策略讀不到的（ROI 策略刻意關掉 panels.inv.items，見 buildInventoryPanel）。
   2. 成功率、每魔塵加成與金幣成本三者都有 CHAOS 例外分支
      （forgeBaseRateFor / forgeDustRateFor / forgeGoldCostFor），抄一份到策略裡
      遲早跟遊戲脫鉤。

   ⚠️ 純讀取：只呼叫遊戲的查詢函式，一個欄位都不寫回 G。 */
function buildForgePanel(params) {
  var f = forgeState();
  var turn = reincarnationCount();
  var unlocked = !!f.unlocked || progressReached(G.player.level, turn, FORGE_UNLOCK_LEVEL, FORGE_UNLOCK_REINCARNATION);
  var out = { forge: f, unlocked: unlocked,
    rate: forgeRateInfo(), slotsNeeded: divineForgeSlotCount(f.operation),
    craftProgress: f.crafting ? { durationMs: f.crafting.durationMs,
      elapsedMs: Math.max(0, Math.min(f.crafting.durationMs, (_menuPaused ? _menuPausedAt : Date.now()) - f.crafting.startedAt)),
      paused: _menuPaused } : null,
    modes: unlocked ? Object.keys(DIVINE_FORGE_MODES).filter(function (mode) { return turn >= divineForgeUnlock(mode); }) : [] };
  if (params && params.craft) {
    out.equip = {};
    out.placed = f.slots.filter(Boolean).length;
    out.dustOwned = G.player.dust || 0;
    [6, 7, 10].forEach(function (r) {
      var items = G.inventory.filter(function (it) { return it && !it.locked && it.rarity === r; });
      items.sort(function (a, b) { return b.level - a.level; });
      var keep = Math.max(DIVINE_FORGE.equipCount, Math.floor(Number(params.keepPerRarity) || 8));
      var info = divineForgeRateInfo({ operation:'equip', slots:[{rarity:r}], stones:0 }, G.player.dust);
      out.equip[r] = { count:items.length, top:items.slice(0,keep), low:items.slice(-keep).reverse(),
        base:info.base, cost:info.cost, maxStones:info.maxStones };
    });
  }
  return out;
}

function buildInventoryPanel(params) {
  var items = Array.isArray(G.inventory) ? G.inventory : [];
  var details = null;
  var forgeEligibilityCache = Object.create(null);
  var i, j;

  /* params.items === false：呼叫端明講「我不看這份清單」，那就別建。

     投影一格要跑一次 itemScore（遍歷詞條、寶石、附魔），深局背包 300 件時
     整份清單約 4.4 ms——而 AI 模擬器的 ROI 策略每 5 遊戲秒建一次面板卻**從不讀
     items**（它改用 panels.eval.slotUpgrades 挑換裝）。實測那是 headless 總 CPU
     的 16%，外加每次 129KB 的序列化與深拷貝，全部丟掉。

     其餘欄位一個都不動：count / cap / equipmentScores / equipmentRarities …
     都還在，所以「背包有多滿」「身上那件多強」這些判斷不受影響。
     遊戲 UI 仍要格子與明細，以 itemEvaluation:false 略過策略專用的逐件計算。 */
  var wantItems = !(params && params.items === false);
  var evaluateItems = !(params && params.itemEvaluation === false);

  /* params.full：一次要回全部裝備的完整資料。
     這是給關鍵字搜尋用的——它要比對詞條、傳奇特效、太古詞條，就是投影裁掉的那些。
     關鍵字篩選只在內網／本機出現（ui.js 的 isInternalServer()），正式環境的玩家
     看不到那個輸入框，所以這條路徑不會落到玩家身上。
     ⚠️ 不要為了搜尋把這些欄位加回投影：實測加回 affixes 後裁切效益從 56% 掉到 17%。 */
  if (params && params.full === true) {
    details = {};
    for (j = 0; j < items.length; j++) if (items[j]) details[items[j].id] = items[j];
  } else {
    var ids = params && params.detailIds;
    if (Array.isArray(ids) && ids.length) {
      details = {};
      var wanted = {};
      for (i = 0; i < ids.length && i < INV_DETAIL_MAX; i++) wanted[ids[i]] = true;
      for (j = 0; j < items.length; j++) {
        if (items[j] && wanted[items[j].id]) details[items[j].id] = items[j];
      }
    }
  }

  return {
    items: wantItems ? items.map(function (it) { return inventoryCellView(it, evaluateItems, forgeEligibilityCache); }) : [],
    details: details,
    count: items.length,
    cap: inventoryCapacityNow(),
    settings: G.settings,                     // compareEq：詳情是否顯示與現有裝備的比較
    equipment: G.equipment,                   // 比較對象＝目前穿戴那套
    viewEquipment: (typeof viewedEquipment === 'function') ? viewedEquipment() : G.equipment,
    /* 目前穿戴那套的評分，與 items[].score 同一把尺（js/formula.js:1325 的 itemScore）。
       沒有這組數字，就只能拿「背包最好的一件」跟空氣比——換裝會變成無條件換，
       把 R0+6 換成 R2+0 反而更弱。 */
    equipmentScores: (function () {
      var out = {};
      var eq = G.equipment || {};
      for (var slot in eq) {
        if (!eq[slot]) { out[slot] = 0; continue; }
        out[slot] = (typeof itemScore === 'function') ? itemScore(eq[slot]) : 0;
      }
      return out;
    })(),
    equipmentRarities: (function () {
      var out = {};
      var eq = G.equipment || {};
      for (var slot in eq) {
        if (!eq[slot]) { out[slot] = -1; continue; }
        out[slot] = typeof eq[slot].rarity === 'number' ? eq[slot].rarity : 0;
      }
      return out;
    })(),
    /* 身上最低品質（空部位不算）。equipmentRarities 是逐部位的表，
       而條件式（策略的 targets.when / rules.if）只比得了純量——
       「全身穿到神話以上了嗎」這種前提沒有這個欄位就表達不出來。
       全空回 -1，語意與逐部位的空值一致。 */
    equipmentRarityMin: (function () {
      var eq = G.equipment || {}, min = null;
      for (var slot in eq) {
        if (!eq[slot]) continue;
        var rv = typeof eq[slot].rarity === 'number' ? eq[slot].rarity : 0;
        if (min === null || rv < min) min = rv;
      }
      return min === null ? -1 : min;
    })(),
    /* 附魔書庫存（逐種）。view.books 只有總數，決定「這件要附什麼」時不夠用。 */
    books: G.player ? (G.player.books || {}) : {},
    /* 下一次背包擴充的金幣成本；已達上限時為 null。
       沒有這個數字的話，外面只能「先送出再看它回金幣不足」——實測一次 101 小時
       的模擬送了 1,212 次擴充、其中 1,014 次是金幣不足的空轉。 */
    expandCost: (function () {
      if (typeof inventoryExpandCost !== 'function') return null;
      var upg = (G.player && G.player.invUpgrades) || 0;
      if (typeof INVENTORY_CAP === 'number' && typeof INVENTORY_MAX === 'number'
        && INVENTORY_CAP + upg >= inventoryExpandMax()) return null;
      return inventoryExpandCost(upg);
    })(),
    /* 每個部位能用的附魔類別與可放幾條——兩者都由遊戲的函式算，不在外面重推。
       部位與類別的對應（武器/戒指/手套/護腕＝攻擊，項鍊/鞋子＝功能，其餘＝防禦）
       是遊戲規則，抄一份到策略裡遲早會跟遊戲脫鉤，而 manualEnchant 只會回一句
       「XX 只能使用 OO 類附魔」，看報表完全不會發現整條規則沒生效過。 */
    equipmentEnchantInfo: (function () {
      var out = {};
      var eq = G.equipment || {};
      for (var slot in eq) {
        if (!eq[slot]) continue;
        out[slot] = {
          cat: (typeof enchantCatForType === 'function') ? enchantCatForType(eq[slot].slot) : null,
          cap: (typeof enchantCapFor === 'function') ? enchantCapFor(eq[slot]) : 0
        };
      }
      return out;
    })()
  };
}

/* 熔爐頁只需要佇列數量、傳送帶圖示與零件設定；不要把數千件完整裝備
   透過 structured clone 傳到主執行緒。大量拆解後，完整 queue 會拖慢 DOM
   與點擊事件，讓升級按鈕看似沒有反應。 */
function newForgePanelView(nf) {
  nf = nf || {};
  var furnaces = Array.isArray(nf.furnaces) ? nf.furnaces : [];
  return {
    queueCount: Array.isArray(nf.queue) ? nf.queue.length : 0,
    furnaces: furnaces.map(function (fu) {
      fu = fu || {};
      var speed = newForgeFurnaceSpeed(fu);
      return {
        id: fu.id,
        enabled: !!fu.enabled,
        cycleDurationSec: NEW_FORGE_INTERVAL / speed,
        cycleRemainingSec: Math.max(0, Number(fu.timer) || 0) / speed,
        qualities: Array.isArray(fu.qualities) ? fu.qualities.slice() : [],
        parts: Array.isArray(fu.parts) ? fu.parts.map(function (p) { return p && p.key ? { key: p.key } : null; }).filter(Boolean) : [],
        partSlots: Number(fu.partSlots) || 0,
        queueCount: Array.isArray(fu.queue) ? fu.queue.length : 0,
        belt: (Array.isArray(fu.belt) ? fu.belt : []).slice(0, NEW_FORGE_BELT_SHOW).map(function (it) {
          return it ? { id: it.id, rarity: it.rarity, slot: it.slot, name: it.name, weaponType: it.weaponType || null } : null;
        }).filter(Boolean)
      };
    }),
    stats: {
      salvaged: nf.stats && Number(nf.stats.salvaged) || 0,
      kept: nf.stats && Number(nf.stats.kept) || 0
    },
    tabSeen: nf.tabSeen,
    noticeShown: nf.noticeShown
  };
}

function buildPanel(name, params) {
  if (!G) return null;
  var p = G.player || {};
  switch (name) {
    case 'header':
      /* stats 是使用中那套的屬性；viewStats 是面板檢視中那套（未穿上時的預覽）。
         兩者在檢視使用中那套時是同一份，getViewStats 內部會直接回 getStats。
         dps 取自 FIELD.dpsWindow（最多 10 筆），成本可忽略。 */
      return {
        player: p, stage: G.stage,
        stats: (typeof getStats === 'function') ? playerPanelStats(getStats()) : null,
        viewStats: (typeof getViewStats === 'function') ? playerPanelStats(getViewStats()) : null,
        dps: (typeof currentDps === 'function') ? currentDps() : 0,
        settings: G.settings,
        systemUnlocks: systemUnlockSnapshot(G),
        autoEquip: !!(G.factory && G.factory.autoEquip),
        equipView: G.equipView, equipActive: G.equipActive
      };
    case 'battle':
      /* gt：這份快照是在哪一刻拍的。
         技能冷卻、復活倒數這些欄位存的是「還剩幾秒」而不是絕對時刻，
         而面板只在髒區時才更新——主執行緒若照著舊快照直接顯示，倒數會卡住好幾秒
         再突然歸零。有了 gt 就能扣掉「拍照到現在」經過的時間，變成真正的碼錶。 */
      return {
        combatRating: typeof playerCombatRatingProjection === 'function' && typeof legendaryCurrentPlayer === 'function'
          ? playerCombatRatingProjection(legendaryCurrentPlayer()) : null,
        skillTimers: (typeof skills2BattleTimers === 'function')
          ? skills2BattleTimers((G.tower && G.tower.active && typeof TOWER !== 'undefined' && TOWER && TOWER.player)
            || (typeof FIELD !== 'undefined' && FIELD && FIELD.player)) : {},
        gt: GT,
        rebirthCharges: (typeof skills2RebirthAvailableCharges === 'function')
          ? skills2RebirthAvailableCharges((G.tower && G.tower.active && typeof TOWER !== 'undefined' && TOWER && TOWER.player)
            || (typeof FIELD !== 'undefined' && FIELD && FIELD.player)) : null,
        field: (typeof FIELD !== 'undefined') ? FIELD : null,
        demonRealm: typeof demonRealmView === 'function' ? demonRealmView() : null,
        tower: (typeof TOWER !== 'undefined') ? TOWER : null,
        stage: G.stage, zoneProgress: G.zoneProgress,
        /* ---- 我現在站的這一關，掉得出哪些品質 ----

           呼叫的是掉落路徑本人用的那一支（js/combat.js 的
           fieldDropRatesFor(關卡, 怪物等級, 地圖)；怪物等級＝關卡，見
           formula.js monsterStatsFor 的 level: stage）。刻意不投影
           ZONE_STAGE_DROP_TABLE 原表：那會繞過 fieldDropRatesFor 內部
           「外部工具替換 FIELD_DROP_TABLE 時保留舊語意」那條覆寫路徑，
           於是面板說的和實際掉的會不一樣。

           為什麼要有這個欄位：關卡閘門會「品質沒到就退回去刷」，
           但如果那個品質在停下來的那一段**根本掉不出來**，那就不是門檻，
           是死鎖——實測 20 小時 × 5 個 seed 全部卡在同一關，10,185 件掉落裡
           史詩 0 件。門檻能不能達成只有遊戲知道，策略不該自己抄一份掉落表。 */
        dropRates: (typeof fieldDropRatesFor === 'function' && G.stage)
          ? fieldDropRatesFor(G.stage.current, G.stage.current, G.stage.zone)
          : null,
        /* ---- 有哪些地圖、開了沒、各自打得到第幾關 ----

           關卡改造之後每張地圖都是**有限關卡**（荒漠 200、冰原 300、沼澤 400、
           亡靈山脈 500），打到頂就再也推不動，必須換圖。解鎖條件（前置地圖與
           關卡、轉生數）由遊戲的 isZoneUnlocked 判斷，不能讓讀面板的一方自己抄
           一份 Zones.csv——那張表使用者會改。

           沒有這個欄位的話 AI 會在荒漠 200 關永久停住，而且完全沒有徵兆：
           推關指令照送、遊戲照回 ok，只是 stage.current 再也不動。 */
        zones: (function () {
          if (typeof ZONE_LIST === 'undefined' || typeof ZONES === 'undefined') return null;
          var out = [];
          for (var zi = 0; zi < ZONE_LIST.length; zi++) {
            var zk = ZONE_LIST[zi], zd = ZONES[zk];
            if (!zd) continue;
            var zp = (G.zoneProgress && G.zoneProgress[zk]) || null;
            out.push({
              key: zk,
              order: zi,
              maxStage: (typeof zoneMaxStage === 'function') ? zoneMaxStage(zk) : 0,
              unlocked: (typeof isZoneUnlocked === 'function') ? !!isZoneUnlocked(zk) : false,
              // demo 版：依進度已解鎖、但不在開放範圍（入口置灰並提示未開放）
              demoLocked: (typeof demoZoneOpen === 'function') && !demoZoneOpen(zk) && zoneUnlockedByProgress(zk),
              current: (zk === G.stage.zone) ? G.stage.current : (zp ? zp.current : 0),
              best: (zk === G.stage.zone) ? G.stage.best : (zp ? zp.best : 0)
            });
          }
          return out;
        })(),
        runStats: self.RUN_STATS || null, lootStats: self.LOOT_STATS || null,
        edition: (typeof GAME_EDITION !== 'undefined') ? GAME_EDITION : null   // 版本旗標（Worker 端讀到的；桌面版冒煙測試核對）
      };
    case 'equip':
      return {
        equipment: G.equipment, sets: G.equipmentSets, equipSetNames: G.equipSetNames,
        equipActive: G.equipActive, equipView: G.equipView,
        settings: G.settings,
        stats: (typeof getStats === 'function') ? playerPanelStats(getStats()) : null,
        viewStats: (typeof getViewStats === 'function') ? playerPanelStats(getViewStats()) : null,
        /* 每種詞條能出現在哪些部位、要什麼品質才會出現。取自 AFFIX_POOL，
           是靜態的遊戲規則，不隨狀態改變。

           為什麼要送出來：不送的話，任何「想洗出某條詞條」的一方都得自己抄一份
           部位清單——抄錯就會把精華花在洗不出來的部位上，而且完全沒有徵兆。
           實測踩過：AI 策略手寫的清單裡放了 weapon（命中率根本不能出現在武器上）
           與 bracers（遊戲的鍵是 wrist），375 次洗煉一條都沒洗出來。
           規則的唯一來源是 AFFIX_POOL，讀它就不會有第二份會過期的副本。 */
        affixRules: (function () {
          if (typeof AFFIX_POOL === 'undefined') return null;
          var out = {};
          for (var k in AFFIX_POOL) {
            var d = AFFIX_POOL[k];
            if (!d) continue;
            /* gateLevel：裝備等級 ≤ 此值時這條詞條洗不出來（AFFIX_LEVEL_GATES → data.js；0＝沒有門檻）。
               與 slots／minR 同理——想洗出某條詞條的一方要連同「等級」一起看，否則會把精華花在洗不出來的裝備上。
               新增的可選欄位，舊的讀取端不認得就忽略，協議版本不動。 */
            out[k] = { slots: d.slots || null, minR: (d.minR === undefined) ? null : d.minR, gateLevel: (typeof affixGateLevel === 'function') ? affixGateLevel(k) : 0 };
          }
          return out;
        })()
      };
    case 'inv':
      return buildInventoryPanel(params);
    case 'forge':
      return buildForgePanel(params);
    case 'newforge':
      return {
        newForge: newForgePanelView(G.newForge),
        /* 熔爐寶箱（js/chest.js）：{ 編號: { lv, xp, n, on } }；定義由主執行緒自己讀 CHESTS。 */
        chests: typeof chestPanelView === 'function' ? chestPanelView() : {},
        /* 下一格零件格的解鎖金幣（逐爐，與 furnaces 同索引；已達上限為 null）。
           理由與上面 inv 的 expandCost 完全相同：沒有這個數字，外面只能「先送出
           再看它回金幣不足」。而且這條成本與**熔爐座數和轉生數連動**
           （newForgePartSlotCost），抄一份到策略裡遲早會跟遊戲脫鉤。
           ⚠️ 另開一個陣列而不是塞進 fu——furnaces 就是存檔本體，寫進去會污染存檔。 */
        partSlotCost: (function () {
          var nf = G.newForge;
          if (!nf || typeof newForgePartSlotCost !== 'function') return null;
          var reinc = (typeof reincarnationCount === 'function') ? reincarnationCount() : 0;
          var out = [];
          for (var i = 0; i < nf.furnaces.length; i++) {
            var fu = nf.furnaces[i];
            out.push(fu.partSlots >= NEW_FORGE_PART_SLOTS_MAX
              ? null
              : newForgePartSlotCost(reinc, fu.partSlots, nf.furnaces.length));
          }
          return out;
        })(),
        partSlotsMax: (typeof NEW_FORGE_PART_SLOTS_MAX === 'number') ? NEW_FORGE_PART_SLOTS_MAX : null,
        partLevels: (function () {
          var f = G.factory, out = {};
          Object.keys(PART_TYPES).forEach(function (key) {
            out[key] = partLevelFor(key, f && f.partLevels);
          });
          return out;
        })(),
        /* 策略契約：ownedParts 是目前各分解槽零件可裝配的最高階。
           保留舊欄位名，避免策略端把缺欄位當成「永遠值得保留」。 */
        ownedParts: (function () {
          var f = G.factory, out = {};
          Object.keys(PART_TYPES).forEach(function (key) {
            if (PART_TYPES[key].node === 'salvage') out[key] = partLevelFor(key, f && f.partLevels);
          });
          (f && f.parts || []).forEach(function (p) {
            if (!p || !PART_TYPES[p.key] || PART_TYPES[p.key].node !== 'salvage') return;
            var level = Number(p.level !== undefined ? p.level : p.tier);
            if (isFinite(level)) out[p.key] = Math.max(Number(out[p.key]) || 0, Math.floor(level));
          });
          return out;
        })(),
        partUpgradeCosts: (function () {
          var f = G.factory, out = {};
          Object.keys(PART_TYPES).forEach(function (key) {
            var lv = partLevelFor(key, f && f.partLevels);
            out[key] = lv >= PART_MAX_TIER ? null : partUpgradeCost(lv + 1);
          });
          return out;
        })()
      };
    case 'factory':
      return { factory: G.factory, salvageSettings: p.salvageSettings };
    case 'tower':
      // gt 同 battle：塔內技能冷卻也是「還剩幾秒」，主執行緒要據此把倒數補到現在
      return { gt: GT, tower: G.tower, runtime: (typeof TOWER !== 'undefined') ? TOWER : null, merchant: merchantPanelView() };
    case 'gems':
      // 一般寶石是 { type: { lv: n } } 計數；融合寶石才是個別實體
      return {
        gems: p.gems, fusedGems: p.fusedGems, runes: p.runes || {},
        resonance: p.resonance || { holes: {} },   // v53：寶石共鳴孔位
        runewordSeen: p.runewordSeen || {},   // v58：資訊已永久解鎖（成功成形或封魔塔通關）{ id: 1 }
        shop: (typeof gemShop === 'function') ? gemShop() : p.gemShop
      };
    case 'skills':
      // mastery 供熟練度條；skills2.points 為權威投資餘額。
      return {
        loadout: p.loadout,
        loadoutSize: (typeof loadoutSize === 'function') ? loadoutSize() : 0,
        /* 新版技能群組（v19，js/skills2.js）：只投影會變動的各階等級；
           名稱／說明／費用公式由兩端共載的 SKILLS2 表與純函式計算，不進協議。 */
        skills2: (typeof skills2PanelView === 'function') ? skills2PanelView() : null,
        mastery: (function () {
          var m = (typeof ensureSkillMastery === 'function') ? ensureSkillMastery() : (p.skillMastery || { level: 0, xp: 0 });
          return {
            level: m.level, xp: m.xp,
            xpMax: (typeof skillMasteryXpForLevel === 'function') ? skillMasteryXpForLevel(m.level) : 0,
            maxLevel: (typeof SKILL_MASTERY_MAX_LEVEL !== 'undefined') ? SKILL_MASTERY_MAX_LEVEL : 1000
          };
        })()
      };
    case 'achv':
      // 成就頁：只送達成時間與進度；名稱、圖示、條件文字由主執行緒讀共載的 ACHIEVEMENTS（js/achievement_data.js）
      return (typeof achPanelData === 'function') ? achPanelData() : null;
    case 'task':
      // 任務總覽（v18）：只送動態欄位（進度/已領/可領）；
      // 名稱、目標數量、獎勵文字由主執行緒讀共載的 TASKS 表（js/data.js）
      return (typeof taskPanelData === 'function') ? taskPanelData() : null;
    case 'talents':
      // 威能等級在 player.talents.levels。
      /* canReincarnate：轉生按鈕的亮燈條件，由遊戲算給面板。
         門檻（可轉生等級）是參數表的值，不該讓讀面板的一方自己抄一份——
         AI 策略就是靠這個欄位決定何時送 player.reincarnate。 */
      return {
        talents: p.talents, reincarnations: p.reincarnations,
        gold: p.gold, soulOrigin: p.soulOrigin || 0,
        canReincarnate: (typeof canReincarnateAt === 'function')
          ? canReincarnateAt(p.level, p.reincarnations) : false
      };
    default: return null;
  }
}

/* ---- 存檔 ----
   序列化在 Worker，落地在主執行緒。savedAt 只能在收到 saveResult{ok:true} 後才算數，
   否則寫入失敗時離線結算的基準會錯位，造成收益漏算或重複結算。 */
/* 決定論測試模式下**不做非自願的落地**。

   檔頭 installTestSeed 那段寫著測試模式「不落地存檔」，但先前那句話只涵蓋
   deterministicLoop 沒有週期性自動存檔而已——onVisibility 在分頁切走時仍會
   requestPersist(SHUTDOWN)，而本函式沒有檢查 DETERMINISTIC_STEPS。
   於是以 ?seed=N 錄製或比對時只要切一次分頁，那一局用種子化亂數跑出來的狀態
   就會蓋掉玩家真正的 auto_current。實測確認過會發生。

   分辨標準是「玩家有沒有要求」，不是「會不會寫檔」：
     擋   auto / folder / shutdown   玩家沒有要求，寫入是副作用
     放行 manual / manualFolder      玩家明確按了存檔，而且寫到 IC_manual_* 另一個位置
     放行 restart                    重新開局的目的就是取代存檔，擋掉會讓它靜靜失敗
   （app.handoff 也走 shutdown，一併擋下；主執行緒等的是 _pendingWrites 歸零，
     沒有寫入就是立刻歸零，不會卡住交接。） */
/* typeof 保護的理由同 MAX_CATCHUP_DEBT_SEC：既有測試會以空的 importScripts 載入本檔，
   那時 protocol.js 沒有載入，PERSIST_KINDS 不存在。所以判斷寫在函式裡、不在載入期求值，
   也不把 'auto' / 'folder' / 'shutdown' 抄成字串字面值——那會變成契約的第二份副本。 */
function isUnattendedPersist(kind) {
  if (typeof PERSIST_KINDS === 'undefined') return false;
  return kind === PERSIST_KINDS.AUTO ||
         kind === PERSIST_KINDS.FOLDER ||
         kind === PERSIST_KINDS.SHUTDOWN;
}

function requestPersist(kind, opts) {
  if (!G) return null;
  if (DETERMINISTIC_STEPS && isUnattendedPersist(kind)) return null;
  if (_restarting && kind !== PERSIST_KINDS.RESTART) return null;
  opts = opts || {};
  if ((!opts.state || opts.state === G) && offlineProgressPending()) return null;
  try {
    var token = 'p' + (++_persistSeq);
    var prevSavedAt = G.savedAt;
    var state = opts.state || G;
    /* savedAt 的語意是「模擬已經推進到哪個時刻」，不是「這份檔案什麼時候寫的」。
       平常兩者只差一個 tick，但補欠帳時可能差好幾小時——那段時間已經進了 _catchupDebt，
       卻還沒被模擬掉。若照實寫成 Date.now()，玩家在補完之前關掉分頁或 Worker 被重啟，
       下次開機的離線結算會以為那幾小時已經結算過，整段掛機時間就此蒸發。
       往回扣掉欠帳，剩下的部分自然會由離線結算補回，不重複也不漏。
       （寫入時間本身仍記在 meta.savedAt 與檔案的 lastModified 上，存檔清單顯示不受影響。） */
    if (state === G) {
      var now = Date.now();
      // 存檔可能比恢復後第一個 loop 先到。上次 tick 後經過的時間也還沒模擬。
      var uncounted = !_menuPaused && _lastTickAt ? Math.max(0, now - _lastTickAt) / 1000 : 0;
      G.savedAt = now - Math.round(Math.min(_catchupDebt + uncounted, MAX_CATCHUP_DEBT_SEC) * 1000);
    }
    /* 記下是哪個 origin 寫的。存檔資料夾是實體目錄、不分 origin，這個欄位讓開機流程
       能認出「這份不是我寫的」並先問過玩家，出事時也查得出檔案的來歷。
       typeof 保護的理由同 MAX_CATCHUP_DEBT_SEC：既有測試會以空的 importScripts 載入本檔。 */
    if (typeof SAVE_ORIGIN_TAG_V2 === 'string') state.savedBy = SAVE_ORIGIN_TAG_V2;
    var serialState = state;
    // 暫停期間存檔也必須保留神鑄剩餘時間，不能在刷新後把菜單時間算入。
    if (state === G && _menuPaused && state.forge && state.forge.crafting) {
      serialState = Object.assign({}, state, { forge: Object.assign({}, state.forge, {
        crafting: Object.assign({}, state.forge.crafting, {
          startedAt: Number(state.forge.crafting.startedAt) + Math.max(0, Date.now() - _menuPausedAt)
        })
      }) });
    }
    var json = JSON.stringify(serialState);
    // meta 用模擬層既有的 saveRecMeta 產生（只讀 G、不碰儲存），主執行緒不必再自行推算
    var meta = opts.meta || saveRecMeta('auto', 'auto_current', AUTO_FOLDER_FILE_V2);
    _pendingPersist[token] = { kind: kind, savedAt: G.savedAt, prevSavedAt: prevSavedAt, rollback: state === G };
    var payload = { json: json, meta: meta };
    /* Steam 排行榜分數（js/leaderboards.js）：只對「目前這局」算，重開新局存的 fresh 狀態不算。
       主執行緒在寫入成功後才轉給桌面外殼（js/desktop-leaderboards.js），網頁版直接忽略。 */
    if (state === G && typeof leaderboardScores === 'function') payload.lb = leaderboardScores(G);
    post(MSG_OUT.PERSIST, { token: token, kind: kind, payload: payload });
    return opts.returnToken ? token : meta;
  } catch (e) {
    reportError('requestPersist', e);
    return null;
  }
}

/* ---- 儲存 I/O 攔截 ----
   模擬層有 53 處 localStorage 呼叫，全部集中在 save.js 這幾個函式裡。
   Worker 不能碰儲存，但也不該去改 save.js（那 17 支是 116 支既有測試的受測對象）。
   作法：載入後就地換掉這幾個全域函式，讓它們改發 persist 訊息。
   模擬層其他地方照常呼叫 saveGame()，行為維持不變，只是落地端換人。

   沒被攔截到的漏網路徑會撞上 shim.js 的 localStorage 陷阱並拋出明確錯誤，
   不會靜靜寫進一個不會落地的地方。 */
function installStorageGuards() {
  self.saveGame = function () {
    requestPersist(PERSIST_KINDS.AUTO);
    return true;
  };

  self.syncSaveFolder = function () {
    requestPersist(PERSIST_KINDS.FOLDER);
    return Promise.resolve(true);
  };

  /* 檔名一律以 `IC_manual_` 開頭，標籤接在後面。
     這不是美觀問題：存檔資料夾的手動存檔掃描只認 `IC_manual_` 與 `IC_before_bulk_salvage_`
     兩種開頭（save.js 的 scanManualMetadataV2），檔名一旦不符就整個被跳過——檔案確實寫進
     資料夾，卻永遠不會出現在「存檔記錄」清單裡。

     舊版把標籤直接當成前綴，而 ui.js 的「立即存檔」傳的標籤是**存檔資料夾的名稱**，
     於是資料夾叫 Saves 的玩家產生的是 `IC_Saves_<時間戳>.json`，全部掃不到。
     實測某位使用者 7/28 之後按的 8 次立即存檔都在資料夾裡躺著，清單上一筆都沒有。 */
  function buildManualMeta(label) {
    var tag = label ? String(label).replace(/[^a-z0-9_-]+/ig, '_').replace(/^_+|_+$/g, '') : '';
    return saveRecMeta('manual', 'manual_' + Date.now().toString(36) + '_' + ri(100, 999),
      'IC_manual_' + (tag ? tag + '_' : '') + saveStamp(Date.now()) + '.json');
  }

  /* 一般手動存檔：未連接資料夾時仍要落地（舊路徑是寫進瀏覽器存檔記錄）。 */
  self.manualSave = function (label) {
    if (offlineProgressPending()) return null;
    var meta = buildManualMeta(label);
    requestPersist(PERSIST_KINDS.MANUAL, { meta: meta });
    return meta;
  };

  /* 明確「另存到資料夾」：沒接資料夾就該失敗，不要偷偷存到別的地方 */
  self.createManualSaveToFolderV2 = function (label) {
    if (offlineProgressPending()) return null;
    var meta = buildManualMeta(label);
    requestPersist(PERSIST_KINDS.MANUAL_FOLDER, { meta: meta });
    return meta;
  };

  /* 重新開局。
     ⚠️ 這裡刻意「不」先存一次舊局：舊局與新局的落地目標是同一個 auto_current
     （IndexedDB 同一個 key、資料夾同一個 IC_autosave.json），先存舊局並不會保住它，
     只會和新局的寫入賽跑——實測舊局的非同步寫入在新局完成後 7ms 才落地，直接蓋掉新局，
     玩家按下重新開局後重載回來看到的仍是舊存檔。 */
  self.restartGame = function () {
    _restarting = true;
    var fresh = newGameState();
    fresh.runId = Math.max(_maxRunId, G.runId || 1) + 1; // 新局換一個局號，舊局的手動存檔不受影響
    fresh.savedAt = Date.now();
    /* saveRecMeta 是從 G 現場取值，而此刻 G 仍是舊局——直接沿用會讓存檔索引
       標成「等級 13、第 7 關」卻配著一份全新存檔。meta 必須描述 fresh。 */
    var meta = saveRecMeta('auto', 'auto_current', AUTO_FOLDER_FILE_V2);
    meta.runId = fresh.runId;
    meta.savedAt = fresh.savedAt;
    meta.level = fresh.player.level;
    meta.stage = (fresh.stage && fresh.stage.current) || 1;
    meta.zone = (fresh.stage && fresh.stage.zone) || 'desert';
    requestPersist(PERSIST_KINDS.RESTART, { state: fresh, meta: meta });
    return true;
  };

  // 讀檔一律由主執行緒讀出後以 boot / load 訊息送進來
  self.loadGame = function () { return null; };
  self.loadLatestFolderSave = function (cb) { if (cb) cb(null); };
}

function onSaveResult(msg) {
  var rec = _pendingPersist[msg.token];
  if (!rec) return;
  delete _pendingPersist[msg.token];
  /* 重新開局寫入失敗時不會 reload，這顆 Worker 得繼續活下去——
     若不解除 _restarting，之後的自動存檔會全部被靜靜丟掉。 */
  if (rec.kind === PERSIST_KINDS.RESTART && !msg.ok) {
    _restarting = false;
    shimPushEvent('log', { msg: STR(80, (msg.error || STR(79))), cls: 'warn' });
  }
  if (!msg.ok && G && rec.rollback) {
    // 落地失敗：把 savedAt 退回上一次成功的值，讓下次離線結算仍以真正落地的時間點為準
    G.savedAt = rec.prevSavedAt;
    shimPushEvent('log', { msg: STR(2012, (msg.error || STR(79))), cls: 'warn' });
  }
}

/* ---- 指令 ----
   跨執行緒不能傳物件參考，所以 itemId / gemId / partId 在此解析回物件後，
   再呼叫模擬層原本的函式。

   ⚠️ P3 注意：以下用「spec.args 的鍵順序 = 原函式參數順序」做通用派送。
   多數指令成立，但吃 eq、ref 等特殊參數的（equipItem、fuseGemsV2、
   forgePlaceItem、newForgeInstallPart…）必須逐一核對簽章後補上專屬轉接，
   不要假設通用路徑一定對。 */
/* 由 id 找出物件。搜尋範圍刻意限定「背包 + 目前穿戴的裝備欄」，與 ui.js 的
   findItemById 一致（不含神鑄法陣槽位——那邊要用 slotIndex 取回）。

   存檔會同時序列化 G.equipment 與 active 的 G.equipmentSets，同一件裝備可能有兩份
   同 id 的複本。命中多個代表兩端指的不是同一個物件，這種情況一律拒絕執行，
   不猜——猜錯會複製或吃掉玩家的裝備。 */
function resolveItem(id) {
  if (!id || !G) return { err: 'bad item id' };
  var hits = [];
  var i;
  if (Array.isArray(G.inventory)) {
    for (i = 0; i < G.inventory.length; i++) {
      if (G.inventory[i] && G.inventory[i].id === id) hits.push(G.inventory[i]);
    }
  }
  var eq = G.equipment || {};
  for (var s in eq) if (eq[s] && eq[s].id === id) hits.push(eq[s]);

  if (!hits.length) return { err: 'item not found: ' + id };
  for (i = 1; i < hits.length; i++) {
    // 同一個物件被兩處參考（背包與裝備欄指向同一份）不算歧義
    if (hits[i] !== hits[0]) return { err: STR(81, id, hits.length) };
  }
  return { item: hits[0] };
}

/* ============ fn:null 指令的 Worker 端實作 ============
   協議裡 fn 為 null 的指令，代表沒有一個既有函式可以直接呼叫：邏輯目前散在 ui.js 裡，
   而且多半不只一步（裝備要先從背包移除、換下來的要退回背包）。這些必須搬進 Worker
   成為單一原子操作，否則指令中途的狀態會被下一個 tick 看見。

   實作原則：
   - 行為與 ui.js 現況**逐行對齊**，這是遷移不是改版；發現可疑之處記錄下來，不順手改
   - 只做狀態轉移，畫面回饋（浮動文字、彈窗）留給主執行緒依 ack 與事件處理
   - 領域層面的拒絕（背包滿、金幣不足）回傳 { err }，不丟例外；
     丟例外保留給協議層面的錯誤（找不到物件、參數非法） */

/* 操作對象是「檢視中那套」裝備，與 ui.js 的 viewedEquipment() 同語意。
   G.equipView 存在狀態裡，所以 Worker 這邊有完整保真度。 */
function targetEquipment(setIndex) {
  if (typeof setIndex === 'number' && typeof equipmentSetAt === 'function') {
    return equipmentSetAt(setIndex);
  }
  return (typeof viewedEquipment === 'function') ? viewedEquipment() : G.equipment;
}

function mustResolve(id) {
  var r = resolveItem(id);
  if (r.err) throw new Error(r.err);
  return r.item;
}

function inventoryCapacityNow() {
  return (typeof inventoryCapacityWithTalents === 'function')
    ? inventoryCapacityWithTalents()
    : INVENTORY_CAP + (G.player.invUpgrades || 0);
}

var COMMAND_IMPL = {
  /* ---- 關卡 ---- */
  'stage.setAutoAdvance': function (a) {
    G.stage.autoAdvance = !!a.on;
    UI.dirty.battle = true;
    return true;
  },
  'stage.goMax': function (a) {
    if (typeof stageGoMax === 'function') stageGoMax();
    else if (G && G.stage) G.stage.current = G.stage.best || 1;
    UI.dirty.battle = true; UI.dirty.header = true;
    return true;
  },
  'stage.go': function (a) {
    if (typeof stageGo === 'function') stageGo(a.delta || 0);
    UI.dirty.battle = true; UI.dirty.header = true;
    return true;
  },

  /* ---- 裝備、背包 ---- */
  'item.equip': function (a) {
    var it = mustResolve(a.itemId);
    var eq = targetEquipment(a.setIndex);
    var idx = G.inventory.indexOf(it);
    if (idx >= 0) G.inventory.splice(idx, 1);
    /* 裝到「另一套」時，這件若正穿在使用中那套（resolveItem 會從那裡找到它），要先拿下來：
       裝到別套的語意是移動，不是複製。少了這段，同一件會同時在兩套裡——存檔寫成兩份、讀回來是
       兩個共用 id 的物件，之後 resolveItem 一律回「ambiguous」，那件裝備從此不能強化、洗煉、卸下。
       實測 96 小時模擬：同一輪先把背包的手套穿到第 1 套，再以同一個 id 送「裝到第 3 套」，就在兩套各留一份。 */
    if (eq !== G.equipment) {
      for (var ask in G.equipment) {
        if (G.equipment[ask] === it) { G.equipment[ask] = null; markStatsDirty(); }
      }
    }
    var old = equipItem(it, a.slotKey || null, eq);
    if (old) { old.locked = false; addToInventory(old); } // 換下來的解鎖後退回背包
    UI.dirty.inv = true; UI.dirty.equip = true; UI.dirty.header = true;
    return { equipped: it.id, replaced: old ? old.id : null };
  },

  'item.unequip': function (a) {
    var it = mustResolve(a.itemId);
    if (G.inventory.length >= inventoryCapacityNow()) {
      blog(STR(1171), 'warn');
      return { err: STR(1172) };
    }
    var eq = targetEquipment();
    // 依 id 找出實際佔用的欄位：武器與戒指有主副兩欄，不能只看 slotKey
    for (var sk in eq) {
      if (eq[sk] && eq[sk].id === it.id) { eq[sk] = null; break; }
    }
    if (eq === G.equipment) markStatsDirty(); // 只有動到使用中那套才需要重算
    addToInventory(it);
    UI.dirty.inv = true; UI.dirty.equip = true; UI.dirty.header = true;
    return { unequipped: it.id };
  },

  'item.setLock': function (a) {
    var it = mustResolve(a.itemId);
    it.locked = !!a.locked;
    UI.dirty.inv = true; UI.dirty.equip = true;
    return { id: it.id, locked: it.locked };
  },

  'item.upgrade': function (a) {
    var it = mustResolve(a.itemId);
    if (!it) return false;
    var res = (typeof manualUpgrade === 'function') ? manualUpgrade(it) : null;
    UI.dirty.inv = true; UI.dirty.equip = true; UI.dirty.header = true;
    return res;
  },

  'item.rerollAffix': function (a) {
    var it = mustResolve(a.itemId);
    if (!it) return false;
    var res = (typeof rerollSingleAffix === 'function') ? rerollSingleAffix(it, a.affixKey) : null;
    UI.dirty.inv = true; UI.dirty.equip = true; UI.dirty.header = true;
    return res;
  },

  'gem.socket': function (a) {
    var it = mustResolve(a.itemId);
    if (!it) return false;
    var res = (typeof socketGem === 'function') ? socketGem(it, a.type, a.index, a.level) : null;
    UI.dirty.inv = true; UI.dirty.equip = true; UI.dirty.gems = true; UI.dirty.header = true;
    return res;
  },

  'item.salvage': function (a) {
    var it = mustResolve(a.itemId);
    var idx = G.inventory.indexOf(it);
    if (idx < 0) return { err: STR(1173) };
    if (it.locked) throw new Error(STR(2163));
    G.inventory.splice(idx, 1);
    var res = doSalvage(it);
    UI.dirty.inv = true;
    return res;
  },

  /* 一鍵分解前保存完整快照，覆寫既有自動存檔；系統保護不建立手動另存記錄。 */
  'item.salvageBulk': function (a) {
    var maxRarity = a.maxRarity, maxLevel = a.maxLevel, maxAncient = a.maxAncient;
    var hasRarityLimit = typeof maxRarity === 'number' && !isNaN(maxRarity) && maxRarity >= 0;
    var hasLevelLimit = typeof maxLevel === 'number' && !isNaN(maxLevel) && maxLevel > 0;
    var hasAncientLimit = typeof maxAncient === 'number' && !isNaN(maxAncient) && maxAncient >= 0;
    var kept = [], targets = [], count = 0, scrap = 0;

    G.inventory.forEach(function (it) {
      if (it.locked) { kept.push(it); return; }
      if (hasRarityLimit && it.rarity > maxRarity) { kept.push(it); return; }
      if (hasLevelLimit && it.level > maxLevel) { kept.push(it); return; }
      if (hasAncientLimit && getItemAncientCount(it) > maxAncient) { kept.push(it); return; }
      targets.push(it);
    });

    if (targets.length) {
      var rec = requestPersist(PERSIST_KINDS.AUTO);
      if (rec) flog(STR(2013, rec.fname), 'info');
    }
    targets.forEach(function (it) {
      var res = doSalvage(it, true);
      scrap += res.scrap;
      count++;
    });
    G.inventory = kept;
    if (count) flog(STR(1174, count, fmt(scrap)), 'info');
    UI.dirty.inv = true;
    return { count: count, scrap: scrap };
  },

  /* ---- 角色 ---- */
  'player.renameEquipSet': function (a) {
    if (!Array.isArray(G.equipmentSets)) return { err: STR(1175) };
    var idx = clamp(Math.floor(Number(a.index) || 0), 0, G.equipmentSets.length - 1);
    if (!equipmentSetUnlocked(idx)) return { err: STR(1176) };
    if (!Array.isArray(G.equipSetNames)) G.equipSetNames = [];
    G.equipSetNames[idx] = String(a.name == null ? '' : a.name).trim().slice(0, 12); // 上限 12 字
    UI.dirty.equip = true;
    return { index: idx, name: G.equipSetNames[idx] };
  },

  'player.buyInvUpgrade': function () {
    var upg = G.player.invUpgrades || 0;
    if (INVENTORY_CAP + upg >= inventoryExpandMax()) {
      blog(STR(1177, inventoryExpandMax()), 'warn', 'system');
      return { err: STR(82) };
    }
    var cost = inventoryExpandCost(upg);
    if (G.player.gold < cost) {
      blog(STR(83, fmt(cost)), 'warn', 'system');
      return { err: STR(91) };
    }
    G.player.gold -= cost;
    G.player.invUpgrades = upg + 1;
    blog(STR(1178, (INVENTORY_CAP + G.player.invUpgrades)), 'good', 'system');
    UI.dirty.inv = true; UI.dirty.header = true;
    return { cap: INVENTORY_CAP + G.player.invUpgrades, cost: cost };
  },

  /* 排序模式索引存在存檔裡，但模式清單是 UI 的知識，所以由主執行緒指定索引 */
  'player.setInvSort': function (a) {
    var mode = Math.max(0, Math.floor(Number(a.index) || 0));
    G._invSortIdx = mode;
    if (Array.isArray(G.inventory)) {
      G.inventory.sort(function (itemA, itemB) {
        if (!itemA) return 1;
        if (!itemB) return -1;
        var ancientA = typeof getItemAncientCount === 'function' ? getItemAncientCount(itemA) : 0;
        var ancientB = typeof getItemAncientCount === 'function' ? getItemAncientCount(itemB) : 0;
        var lvA = Number(itemA.level) || 0;
        var lvB = Number(itemB.level) || 0;
        var rarA = rarityRank(Number(itemA.rarity) || 0);
        var rarB = rarityRank(Number(itemB.rarity) || 0);
        var idA = Number(itemA.id) || 0;
        var idB = Number(itemB.id) || 0;

        if (mode === 0) { // 等級優先
          return (lvB - lvA) || (rarB - rarA) || (ancientB - ancientA) || (idA - idB);
        } else if (mode === 1) { // 太古優先
          return (ancientB - ancientA) || (lvB - lvA) || (rarB - rarA) || (idA - idB);
        } else if (mode === 2) { // 品質優先
          return (rarB - rarA) || (lvB - lvA) || (ancientB - ancientA) || (idA - idB);
        }
        return 0;
      });
    }
    UI.dirty.inv = true;
    return { index: G._invSortIdx };
  },

  /* ---- 技能 ---- */
  'skill.reorderLoadout': function (a) {
    var lo = G.player.loadout || [];
    var from = a.from, to = a.to;
    var cap = (typeof loadoutSize === 'function') ? loadoutSize() : 10;
    if (from < 0 || from >= cap || to < 0 || to >= cap || from === to) return { err: STR(84) };

    var maxIdx = Math.max(from, to);
    while (lo.length <= maxIdx) {
      lo.push(null);
    }

    var tmp = lo[from] || null;
    lo[from] = lo[to] || null;
    lo[to] = tmp;

    while (lo.length > 0 && !lo[lo.length - 1]) {
      lo.pop();
    }

    G.player.loadout = lo;
    UI.dirty.skills = true; UI.dirty.battle = true;
    return { loadout: lo.slice() };
  },

  /* ---- 神鑄 ---- */
  /* ---- 熔爐 ---- */
  'newforge.setQuality': function (a) {
    var fu = findNewForgeFurnace(a.furnaceId);
    if (!fu) return { err: STR(1404, a.furnaceId) };
    if (a.rarity < 0 || a.rarity >= RARITIES.length || isGodforgedRarity(a.rarity)) return { err: STR(1179) };
    fu.qualities[a.rarity] = !!a.on;
    if (a.rarity === 1 && G.factory && G.factory.stats) G.factory.stats.forgeFineClicked = 1;   // 任務「熔爐設定精良自動分解」：點過精良標籤即達成（勾選或取消皆算）
    newForgeReturnUnroutable(fu); // 取消勾選的品質自專屬佇列退回總佇列重新派發
    UI.dirty.newforge = true;
    return true;
  },

  'newforge.setEnabled': function (a) {
    var fu = findNewForgeFurnace(a.furnaceId);
    if (!fu) return { err: STR(1404, a.furnaceId) };
    fu.enabled = !!a.on;
    newForgeReturnUnroutable(fu); // 停用：專屬佇列退回總佇列
    UI.dirty.newforge = true;
    return true;
  },

  'newforge.markTabSeen': function () {
    var nf = newForgeState();
    nf.tabSeen = true;
    UI.dirty.header = true;
    return true;
  },

  'newforge.markNoticeShown': function () {
    newForgeState().noticeShown = true;
    return true;
  },

  /* ---- 分解設定 ---- */
  'factory.setSalvageSettings': function (a) {
    G.player.salvageSettings = G.player.salvageSettings || {};
    G.player.salvageSettings.maxRarity = (typeof a.maxRarity === 'number') ? a.maxRarity : -1;
    G.player.salvageSettings.maxLevel = (typeof a.maxLevel === 'number' && a.maxLevel > 0) ? a.maxLevel : null;
    G.player.salvageSettings.maxAncient = (typeof a.maxAncient === 'number') ? a.maxAncient : -1;
    UI.dirty.factory = true;
    return G.player.salvageSettings;
  },

  'factory.setAutoEquip': function (a) {
    G.factory.autoEquip = !!a.on;
    UI.dirty.factory = true;
    return true;
  },

  /* ---- 新版技能群組指令 ---- */
  'skill2.max': function (a) {
    var g = (typeof SKILLS2 !== 'undefined') ? SKILLS2[a.group] : null;
    if (!g) return { err: STR(675) };
    var tier = Math.floor(Number(a.tier));
    /* 超神進化那一格：一鍵滿級＝反覆呼叫 skills2UltLearn（技能點或金幣不足就停），
       解鎖條件與「必須先選一個」的判定都在那一支裡，這裡不再複製一份規則。 */
    if (typeof sgIsUltSlot === 'function' && sgIsUltSlot(a.group, tier)) {
      var ultErr = null, ultUp = 0;
      while (ultUp < (typeof SG_TIER_MAX_LV === 'number' ? SG_TIER_MAX_LV : 10)) {
        ultErr = skills2UltLearn(a.group);
        if (ultErr) break;
        ultUp++;
      }
      if (!ultUp && ultErr) return { err: ultErr };
      return true;
    }
    if (!(tier >= 0 && tier < g.tiers.length)) return { err: STR(92) };
    var lvs = (typeof skills2Levels === 'function') ? skills2Levels(a.group) : (G.player.skills2 && G.player.skills2.levels && G.player.skills2.levels[a.group]);
    if (!lvs) lvs = [];
    /* 批次與單級共用 skills2Learn，點數、金幣與門檻不另建第二套規則。 */
    if (typeof sgTierUnlockedBy === 'function' && typeof sgUnlockProgress === 'function') {
      var maxPrg = sgUnlockProgress(null);
      if (maxPrg && !sgTierUnlockedBy(g.tiers[tier].unlock, maxPrg.level, maxPrg.reinc, maxPrg.towerHighest)) {
        return { err: sgUnlockMessage(g.tiers[tier].unlock, null, 94) };
      }
    }
    if (tier > 0 && (lvs[tier - 1] || 0) < 1) return { err: STR(93) };
    var tierMax = (typeof SG_TIER_MAX_LV === 'number') ? SG_TIER_MAX_LV : 10;
    var upgraded = 0;
    var upgradeErr = null;
    while ((lvs[tier] || 0) < tierMax) {
      upgradeErr = skills2Learn(a.group, tier);
      if (upgradeErr) break;
      lvs = skills2Levels(a.group);
      upgraded++;
    }
    if (!upgraded && upgradeErr) return { err: upgradeErr };
    return true;
  },

  'skill2.delete': function (a) {
    var g = (typeof SKILLS2 !== 'undefined') ? SKILLS2[a.group] : null;
    if (!g) return { err: STR(675) };
    var tier = Math.floor(Number(a.tier));
    /* 超神進化那一格：刪除＝整個清掉選擇（等級歸零、可重新三選一，不退金幣）。 */
    if (typeof sgIsUltSlot === 'function' && sgIsUltSlot(a.group, tier)) {
      if (sgUltPickOf(G.player.skills2 && G.player.skills2.ult, a.group)) skills2PreservePointCredit();
      if (G.player.skills2 && G.player.skills2.ult) delete G.player.skills2.ult[a.group];
      /* 超神進化的異動會開關【修羅亂舞】，進而改變屬性聚合；
         收尾一律走 js/skills2.js 的 sgAfterSkillChange，與面板端的三支指令保持一致。 */
      if (typeof sgAfterSkillChange === 'function') sgAfterSkillChange();
      else { UI.dirty.skills = true; UI.dirty.header = true; }
      return true;
    }
    if (!(tier >= 0 && tier < g.tiers.length)) return { err: STR(92) };
    var lvs = (typeof skills2Levels === 'function') ? skills2Levels(a.group) : (G.player.skills2 && G.player.skills2.levels && G.player.skills2.levels[a.group]);
    if (!lvs) return true;
    lvs = skills2StoredLevels(a.group);
    var minLv = 0;
    var removedPoints = lvs[tier] - minLv;
    for (var refundTier = tier + 1; refundTier < lvs.length; refundTier++) removedPoints += lvs[refundTier];
    var refundUlt = sgUltPickOf(G.player.skills2 && G.player.skills2.ult, a.group);
    if (removedPoints > 0 || refundUlt) skills2PreservePointCredit();
    for (var i = tier + 1; i < lvs.length; i++) {
      lvs[i] = 0;
    }
    lvs[tier] = minLv;
    if (!G.player.skills2) G.player.skills2 = { levels: {} };
    if (!G.player.skills2.levels) G.player.skills2.levels = {};
    G.player.skills2.levels[a.group] = lvs;
    /* 明確重置連帶清除後續的超神選擇與等級；不同於降級時保留投資。
       即使此階已在保底，也要清除舊重置留下的超神資料。 */
    if (G.player.skills2.ult) delete G.player.skills2.ult[a.group];
    /* 超神進化異動連帶開關【修羅亂舞】，需同步屬性及面板。 */
    if (typeof sgAfterSkillChange === 'function') sgAfterSkillChange(a.group);
    else { UI.dirty.skills = true; UI.dirty.header = true; }
    return true;
  },

  /* ---- 寶石批次 ----
     同階保留原批次上限；toMax沿正式配方逐階處理完整庫存，一次跑完再回報。 */
  'gem.composeAll': function (a) {
    if (a.toMax) {
      var types = a.type === GEM_TYPE_ALL ? Object.keys(GEM_TYPES).filter(isGemEnabled) : [a.type];
      if (types.some(function (type) {
        for (var lv = 1; lv < GEM_FORGE_MAX_LEVEL; lv++) {
          var n = gemCount(type, lv);
          if (!Number.isSafeInteger(n) || n < 0) return true;
        }
        return false;
      })) return { made: 0, err: STR(43) };
      var total = 0, lastError = null;
      for (var level = 1; level < GEM_FORGE_MAX_LEVEL; level++) {
        var count = 0;
        // 每次仍走正式配方，保留遺物節省、金幣與任務統計；產出接著參與下一階。
        while (!(lastError = composeGems(a.type, level))) count++;
        total += count;
        if (count) {
          var everyType = a.type === GEM_TYPE_ALL;
          blog(STR(85, (everyType ? STR(1547, GEM_NAMES[level]) : gemLabel(a.type, level)), (count * gemComposeInputCount(level)), (everyType ? STR(1548, GEM_NAMES[level + 1]) : gemLabel(a.type, level + 1)), count), 'good', 'factory');
        }
      }
      UI.dirty.gems = true;
      return { made: total, err: total > 0 ? null : lastError };
    }
    var made = 0, err = null;
    while (made < 2500 && !(err = composeGems(a.type, a.level))) made++;
    if (made > 0) {
      // 「全部類型寶石」不是 GEM_TYPES 的鍵，gemLabel 查不到會拋例外（合成已完成卻回報失敗）。
      var all = a.type === GEM_TYPE_ALL;
      blog(STR(85, (all ? STR(1547, GEM_NAMES[a.level]) : gemLabel(a.type, a.level)), (made * gemComposeInputCount(a.level)), (all ? STR(1548, GEM_NAMES[a.level + 1]) : gemLabel(a.type, a.level + 1)), made), 'good', 'factory');
    }
    UI.dirty.gems = true;
    return { made: made, err: made > 0 ? null : err };
  },

  /* 符文全部合成：與 gem.composeAll 同樣在 Worker 內一次跑完（上限 2500 次）。 */
  'rune.composeAll': function (a) {
    var made = 0, err = null;
    var limit = a.maxCount === undefined ? 2500 : Math.max(1, Math.min(2500, Math.floor(Number(a.maxCount) || 1)));
    while (made < limit && !(err = composeRune(a.runeId))) made++;
    if (made > 0) {
      var r = RUNE_BY_ID[a.runeId];
      blog(STR(1764, runeLabel(a.runeId), (made * RUNE_COMPOSE_COUNT), runeLabel(RUNES[r.tier].id), made), 'good', 'factory');
    }
    UI.dirty.gems = true;
    return { made: made, err: made > 0 ? null : err };
  },

  'gem.dismantleAll': function (a) {
    var count = 0, gain = 0, r = null;
    while (count < 999) {
      r = dismantleGem(a.type, a.level);
      if (r.err) break;
      count++; gain += r.n;
    }
    if (count > 0) {
      blog(STR(1180, gemLabel(a.type, a.level), count, gemLabel(a.type, a.level - 1), gain), 'good', 'factory');
    }
    UI.dirty.gems = true;
    return { count: count, gain: gain, err: count > 0 ? null : (r && r.err) };
  },

  /* ---- 高塔 ----
     手動挑戰同時代表「取消等待中的連挑」；ui.js 現行是先清 TOWER.auto 再開打，
     兩步必須在同一個指令內完成。 */
  'tower.start': function (a) {
    TOWER.auto = null;
    TOWER.autoNextCd = 0;
    startTowerFight(a.floor);
    UI.dirty.tower = true; UI.dirty.battle = true;
    return { active: !!(G.tower && G.tower.active) };
  },

  /* ---- 統計 ---- */
  'stats.reset': function () {
    if (self.RUN_STATS) {
      RUN_STATS.skills = {};
      RUN_STATS.maxStage = (G && G.stage) ? G.stage.current : 1;
    }
    if (typeof resetLootStats === 'function') resetLootStats();
    UI.dirty.battle = true;
    return true;
  },

  /* ---- 設定 ---- */
  'ui.markUnlockSeen': function (a) {
    var entry = systemUnlockEntries(G).filter(function (item) { return item.id === a.id; })[0];
    if (!entry || !entry.notify || !entry.unlocked) throw new Error('Unlock is not available');
    if (!G.uiUnlockSeen || typeof G.uiUnlockSeen !== 'object' || Array.isArray(G.uiUnlockSeen)) G.uiUnlockSeen = {};
    G.uiUnlockSeen[entry.id] = true;
    if (entry.id === 'demonRealm.firstPortal') saveGame();
    UI.dirty.header = true;
    return true;
  },
  'settings.set': function (a) {
    G.settings = G.settings || {};
    G.settings[a.key] = a.value; // key 已由協議的 enum 白名單擋過
    UI.dirty.header = true; UI.dirty.inv = true; UI.dirty.equip = true;
    return true;
  },

  /* ---- 存檔 ---- */
  'save.auto': function () {
    var token = requestPersist(PERSIST_KINDS.AUTO_NOW, { returnToken: true });
    if (!token) throw new Error('目前無法建立自動存檔');
    return token;
  },
  'save.manual': function (a) { return manualSave(a && a.label); },
  'save.toFolder': function (a) { return createManualSaveToFolderV2(a && a.label); },
  'save.restart': function () { return restartGame(); },

  /* ---- 分頁交接（v8）----
     另一個分頁要接管，這顆 Worker 從此不再是權威。先停迴圈再落地，順序不能反：
     反過來的話，落地與停迴圈之間仍可能插進一次自動存檔，而那正是要避免的多寫入。
     落地用 SHUTDOWN（語意就是「這個分頁要收工了」），主執行緒等它寫完才放開鎖。 */
  'app.handoff': function () {
    if (_loopTimer) { clearInterval(_loopTimer); _loopTimer = 0; }
    _booted = false;
    requestPersist(PERSIST_KINDS.SHUTDOWN);
    return true;
  },

  /* ---- GM ----
     執行層在 js/gm_exec.js（主執行緒與 Worker 共用同一份實作）。
     回傳 { ok, message }，面板依此顯示結果。 */
  'gm.exec': function (a) {
    if (typeof executeGMCommand !== 'function') {
      return { ok: false, message: STR(86) };
    }
    return executeGMCommand(a.line);
  }
};

function runCommand(name, args, forWire) {
  var spec = commandSpec(name);
  if (!spec) return { ok: false, error: 'unknown command: ' + name };
  var invalid = validateCommand(name, args);
  if (invalid) return { ok: false, error: invalid };
  if (G && G.tower && G.tower.active && bossFightBlocksCommand(name)) {
    return { ok: false, error: STR(164) };
  }
  if (typeof demonRealmActive === 'function' && demonRealmActive() &&
      ((bossFightBlocksCommand(name) && name !== 'talent.devSetPage') || /^(stage\.|tower\.|player\.(reincarnate|rebirth))/.test(name))) {
    return { ok: false, error: STR(2685) };
  }
  if (COMMAND_IMPL[name]) {
    try {
      return { ok: true, result: COMMAND_IMPL[name](args) };
    } catch (e) {
      return { ok: false, error: (e && e.message) ? e.message : String(e) };
    }
  }
  if (!spec.fn) {
    // 協議中 fn 為 null 的 13 條：邏輯目前仍在 ui.js，P3 搬進 Worker 後才實作
    return { ok: false, error: 'not implemented until P3: ' + name };
  }
  var fn = self[spec.fn];
  if (typeof fn !== 'function') return { ok: false, error: 'missing sim function: ' + spec.fn };

  var needResolve = resolveKeys(name);
  var params = [];
  for (var key in spec.args) {
    if (!Object.prototype.hasOwnProperty.call(spec.args, key)) continue;
    var v = args ? args[key] : undefined;
    if (needResolve.indexOf(key) !== -1) {
      var r = resolveItem(v);
      if (r.err) return { ok: false, error: r.err };
      v = r.item;
    }
    params.push(v);
  }
  try {
    if (forWire && name === 'chest.open') params.push(true);
    return { ok: true, result: fn.apply(null, params) };
  } catch (e) {
    return { ok: false, error: (e && e.message) ? e.message : String(e) };
  }
}

/* 由 1 號熔爐實際勾選的品質產生新手提示文案。
   連續區間縮寫成「普通~史詩」，不連續則逐項列出，一個都沒勾則改寫成另一句。 */
function defaultSalvageHintText() {
  var furnace = G && G.player && G.player.newForge &&
    Array.isArray(G.player.newForge.furnaces) ? G.player.newForge.furnaces[0] : null;
  var flags = furnace && Array.isArray(furnace.qualities) ? furnace.qualities : [];
  var picked = [];
  for (var r = 0; r < RARITIES.length; r++) {
    if (flags[r] && RARITIES[r]) picked.push(r);
  }
  if (!picked.length) {
    return STR(1405);
  }
  var contiguous = picked[picked.length - 1] - picked[0] === picked.length - 1;
  var label;
  if (picked.length === 1) {
    label = RARITIES[picked[0]].name;
  } else if (contiguous) {
    label = RARITIES[picked[0]].name + '~' + RARITIES[picked[picked.length - 1]].name;
  } else {
    label = picked.map(function (r) { return RARITIES[r].name; }).join('、');
  }
  return STR(1181, label);
}

/* ---- 開機 ---- */
function boot(msg) {
  _menuPaused = false; _menuDeferredCommands = [];
  if (typeof GameClock !== 'undefined') GameClock.setPaused(false);
  var loaded = null;
  var notices = [];
  var deferOfflineProgress = false;

  installStorageGuards();
  _maxRunId = msg.maxRunId || 1;

  if (msg.save) {
    loaded = (typeof migrateSave === 'function') ? migrateSave(msg.save) : msg.save;
  }
  MYSTERY_MERCHANT_OPEN = false;
  MYSTERY_MERCHANT_EXPIRES_AT = 0;
  G = loaded || newGameState();
  if (!loaded) G.runId = _maxRunId;
  // 存檔中的 xp 可能是舊升級公式留下的溢出值；先完成升級再建立戰鬥實體。
  if (typeof settlePlayerXp === 'function') settlePlayerXp({ silent: true });
  backfillItemSockets();
  updateShownRes();
  if (typeof markStatsDirty === 'function') markStatsDirty();
  if (typeof initFieldPlayer === 'function') initFieldPlayer();

  /* 安全模式跳過離線結算。這是開機流程裡最會爆的一段——它要讀存檔裡的時間戳、
     重跑一段模擬、再結算獎勵，任何一環碰到異常資料都會拋錯，而拋錯就等於開不了機。
     跳過它的代價只是「這次不補離線收益」，換來的是玩家進得去、匯得出存檔。 */
  if (loaded && msg.safeMode) {
    notices.push({ key: '_safeModeNotice', text: STR(2014) });
  } else if (loaded && typeof applyOfflineProgress === 'function') {
    /* 離線收益可能要逐筆處理數千次掉落。不要在 BOOTED 前同步執行，
       否則主執行緒只能顯示 HTML 的預設 0/60，直到整段計算結束才拿到面板。 */
    deferOfflineProgress = true;
  }

  /* migrateSave 會把改版公告掛在 G 上，交給主執行緒顯示後刪除旗標。
     P5 起文案在這裡組完整：那些「可用 N 點」之類的補充值只有 Worker 算得出來，
     主執行緒沒有 G，不可能自己接上去。 */
  /* ONE-TIME MIGRATION: legacySkillRemovalV1 的公告（舊版技能系統已移除；統計由 migrateSave 記錄）。 */
  if (G._legacySkillRemoval) {
    var lgs = G._legacySkillRemoval;
    var lgsParts = [];
    if (lgs.skills) lgsParts.push(STR(670, lgs.skills, (lgs.fusions ? STR(87, lgs.fusions) : '')));
    else if (lgs.fusions) lgsParts.push(STR(88, lgs.fusions));
    if (lgs.equipped) lgsParts.push(STR(671, lgs.equipped));
    if (lgs.scrolls) lgsParts.push(STR(89, lgs.scrolls));
    notices.push({ key: '_legacySkillRemoval', text: STR(672, lgsParts.join('，')), cls: 'warn' });
    delete G._legacySkillRemoval;
  }
  // ONE-TIME MIGRATION: loadoutCapClampV1 的公告（裝載欄上限下修，超額格數已卸下）
  if (G._loadoutCapClampNotice) {
    notices.push({ key: '_loadoutCapClampNotice', text: '🎒 ' + G._loadoutCapClampNotice + '。', cls: 'warn' });
    delete G._loadoutCapClampNotice;
  }
  if (G._talentRespecNotice) {
    notices.push({ key: '_talentRespecNotice', text: STR(841, G._talentRespecNotice), cls: 'warn' });
    delete G._talentRespecNotice;
  }
  /* 帶 modal 的公告要彈窗，不是寫進日誌，UI 端據此分辨。
     ⚠️ 2026-07-28 移除全部一次性遷移後，目前只有 _skillPointRepairNotice 還有產生者；
     其餘三個旗標暫時沒有人設定。這段傳輸機制刻意保留——日後若再需要開機公告，
     直接在 migrateSave 設旗標即可，不必重接一次管線。 */
  if (G._talentRespecConfirm) {
    notices.push({ key: '_talentRespecConfirm', text: STR(842), modal: true });
    delete G._talentRespecConfirm;
  }

  /* 開機提示。P5 之前這幾則寫在 main.js，靠主執行緒自己那份 G 產生；
     主執行緒不再持有 G 之後，只有這裡算得出來。 */
  /* 新手提示的品質範圍必須跟著實際預設走，不能寫死。
     原文寫「預設普通~傳說品質會自動拆解」，但 newForgeDefaultFurnace 只勾普通
     （player.js 的 `qualities.push(r === 0)`），玩家照著訊息做就會滿包。
     文案與預設值分屬兩個檔案，寫死等於保證日後再次不同步。 */
  if (loaded) {
    notices.push({ key: 'welcomeBack', text: STR(2015), cls: 'good' });
    var invCapNow = (typeof inventoryCapacityWithTalents === 'function')
      ? inventoryCapacityWithTalents()
      : INVENTORY_CAP + (G.player.invUpgrades || 0);
    if (G.inventory.length > invCapNow) {
      notices.push({ key: 'inventoryOverCap', cls: 'warn',
        text: STR(1182, G.inventory.length, invCapNow) });
    }
  } else {
    notices.push({ key: 'welcomeNew', cls: 'good', text: STR(90) });
    notices.push({ key: 'welcomeNew2', cls: 'info', text: STR(1406) });
    notices.push({ key: 'welcomeNew3', cls: 'info', text: defaultSalvageHintText() });
    flog(STR(1407), 'info');
  }

  /* 開機時把所有面板標記為髒。正常開機這是多餘的（UI 本來就會索取），
     但自動重啟後主執行緒手上是上一個 Worker 的快取，必須全部換掉。 */
  for (var pi = 0; pi < PANEL_KEYS.length; pi++) UI.dirty[PANEL_KEYS[pi]] = true;

  _booted = true;
  _lastTickAt = Date.now();
  if (msg.menuPaused) setMenuPaused(true);
  _lastEmitAt = _lastAutoAt = _lastFolderAt = _lastTickAt;
  if (_loopTimer) clearInterval(_loopTimer);
  _loopTimer = setInterval(loop, TICK_MS);

  post(MSG_OUT.BOOTED, {
    protocolVersion: WORKER_PROTOCOL_VERSION,
    snapshot: { view: buildView(), fresh: !loaded },
    offlineSummary: null,
    notices: notices,
    events: shimDrainEvents()
  });

  if (deferOfflineProgress) scheduleOfflineProgress(false);
}

function offlineProgressPending() {
  return _offlineBootTimer || (typeof _offlineProgressState !== 'undefined' && _offlineProgressState === G);
}

function scheduleOfflineProgress(persistIfEmpty) {
  if (_offlineBootTimer) clearTimeout(_offlineBootTimer);
  var state = G;
  _offlineBootTimer = setTimeout(function () {
    _offlineBootTimer = 0;
    if (!_booted || G !== state) return;
    var result = applyOfflineProgress({ done: function () {
      emitTick();
      requestPersist(PERSIST_KINDS.AUTO);
    }});
    if (result === undefined && persistIfEmpty) requestPersist(PERSIST_KINDS.AUTO);
  }, 0);
}

/* ---- 執行中讀檔（v2 新增）----
   舊路徑的做法是寫進 localStorage 後 location.reload()，靠重新載入換掉整份狀態。
   Worker 架構下不需要重載：主執行緒讀出存檔內容送進來，這裡直接替換 G。
   讀檔前先把目前進度落地，避免玩家切換存檔時弄丟當前這局。 */
function loadIntoRunningSim(msg) {
  if (!msg.save) { reportError('load', new Error('load 訊息沒有帶存檔內容')); return; }
  requestPersist(PERSIST_KINDS.AUTO); // 目前進度先保底
  G = (typeof migrateSave === 'function') ? migrateSave(msg.save) : msg.save;
  closeMysteryMerchant();
  if (typeof settlePlayerXp === 'function') settlePlayerXp({ silent: true });
  backfillItemSockets();
  updateShownRes();
  if (typeof markStatsDirty === 'function') markStatsDirty();
  if (typeof initFieldPlayer === 'function') initFieldPlayer();
  _lastTickAt = Date.now();
  _lastEmitAt = _lastAutoAt = _lastFolderAt = _lastTickAt;
  PANEL_KEYS.forEach(function (k) { UI.dirty[k] = true; });
  post(MSG_OUT.FULL, { snapshot: { view: buildView() }, events: shimDrainEvents() });
  if (typeof applyOfflineProgress === 'function') scheduleOfflineProgress(true);
  else requestPersist(PERSIST_KINDS.AUTO);
}

/* ---- 分頁顯示狀態（v9 起）----
   隱藏不再改變模擬行為——背景就是在線掛機。這裡只剩一件事：切走時落地一次，
   讓「分頁後來被瀏覽器丟棄」的情況至少有個新的存檔點。

   **切回前景時刻意不重設 `_lastTickAt`。** 那正是背景期間累積的時間，
   要讓 loop 把它當成欠帳補完；重設等於把玩家掛機的時間丟掉。 */
function onVisibility(msg) {
  if (_backgroundHidden === !!msg.hidden) return;
  _backgroundHidden = !!msg.hidden;
  if (typeof shimSetBackground === 'function') shimSetBackground(_backgroundHidden);
  if (_backgroundHidden) {
    if (_catchupTimer) { clearTimeout(_catchupTimer); _catchupTimer = 0; }
    requestPersist(PERSIST_KINDS.SHUTDOWN);
  }
}

self.onmessage = function (e) {
  var msg = e.data || {};
  try {
    switch (msg.type) {
      case MSG_IN.BOOT:
        boot(msg);
        break;
      case MSG_IN.LOAD:
        loadIntoRunningSim(msg);
        break;
      case MSG_IN.CMD:
        dispatchGameCommand(msg);
        break;
      case MSG_IN.MENU_PAUSE:
        setMenuPaused(msg.paused);
        break;
      case MSG_IN.PANEL:
        if (!isPanelKey(msg.name)) { reportError('panel', new Error('unknown panel: ' + msg.name)); break; }
        post(MSG_OUT.PANEL, { name: msg.name, data: buildPanel(msg.name, msg.params) });
        break;
      case MSG_IN.VISIBILITY:
        onVisibility(msg);
        break;
      case MSG_IN.SAVE_RESULT:
        onSaveResult(msg);
        break;
      case MSG_IN.PING:
        post(MSG_OUT.PONG, { t: msg.t, booted: _booted });
        break;
      default:
        reportError('onmessage', new Error('unknown message type: ' + msg.type));
    }
  } catch (err) {
    reportError('onmessage:' + msg.type, err);
  }
};

self.onerror = function (message, filename, lineno) {
  post(MSG_OUT.ERROR, { where: 'worker', message: String(message), stack: filename + ':' + lineno });
};
