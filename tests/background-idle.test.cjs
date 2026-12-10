const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const mainSrc = fs.readFileSync(path.join(root, 'js/main.js'), 'utf8');
const bridgeSrc = fs.readFileSync(path.join(root, 'js/bridge.js'), 'utf8');
const workerSrc = fs.readFileSync(path.join(root, 'js/worker/sim.worker.js'), 'utf8');
const shimSrc = fs.readFileSync(path.join(root, 'js/worker/shim.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
const autoreloadSrc = fs.readFileSync(path.join(root, 'js/param_autoreload.js'), 'utf8');

/* 遊戲規則（使用者定案）：分頁在背景＝仍在線上掛機，只有整個遊戲被關掉才算離線。
   所以隱藏分頁必須持續即時模擬，離線結算只在開機時發生。

   技術上唯一要處理的是瀏覽器對背景分頁計時器的降頻：計時器晚回來時 elapsed 會很大，
   舊碼直接截成 10 秒，等於把降頻期間的時間送掉。改為記成欠帳，分次補完。 */
function loadWorkerContext(initialNow = 100000, perfStepMs = 0) {
  const clock = { now: initialNow, perf: 0 };
  const context = {
    console,
    location: { search: '' },
    performance: { now: () => (clock.perf += perfStepMs) },
    importScripts() {},
    self: { postMessage() {} },
    setInterval() { return 1; },
    clearInterval() {},
    Date: { now: () => clock.now },
    // protocol.js 與模擬層在此harness 不載入（importScripts 為空實作），補上被引用到的常數
    PERSIST_KINDS: { SHUTDOWN: 'shutdown', AUTO: 'auto', FOLDER: 'folder' }
  };
  vm.createContext(context);
  vm.runInContext(workerSrc, context, { filename: 'js/worker/sim.worker.js' });
  /* loop() 有 try/catch，錯誤會被 reportError 吃掉變成「測試通過但什麼都沒跑」。
     這裡改成往外丟，讓測試看得到真正的失敗。 */
  context.reportError = (where, err) => { throw err; };
  // 每次 emit 會呼叫的模擬層鉤子；本 harness 不載入模擬層，一律空實作
  context.updateShownRes = () => {};
  context.maintainGemShop = () => {};
  context.checkForgeUnlockNotice = () => {};
  context.emitTick = () => {};
  context.requestPersist = () => {};
  return { context, clock };
}

function driveLoop(context, clock, { advanceMs, times = 1 }) {
  const steps = [];
  context.simStep = (dt) => steps.push(dt);
  for (let i = 0; i < times; i++) {
    clock.now += advanceMs;
    context.loop();
  }
  return steps.reduce((a, b) => a + b, 0);
}

test('隱藏分頁仍持續模擬——背景就是在線掛機', () => {
  const { context, clock } = loadWorkerContext();
  context._booted = true;
  context._lastTickAt = clock.now;
  context.requestPersist = () => {};

  context.onVisibility({ hidden: true, at: clock.now });
  const stepped = driveLoop(context, clock, { advanceMs: 1000, times: 5 });

  assert.ok(Math.abs(stepped - 5) < 1e-6, `隱藏期間應照常推進 5 秒，實際 ${stepped}`);
  assert.doesNotMatch(workerSrc, /backgroundSuspended|BG_SUSPEND_AFTER_MS/,
    '背景休眠機制應已完全移除');
});

test('背景降頻造成的長 elapsed 不得被截斷，一律記成欠帳', () => {
  const { context, clock } = loadWorkerContext();
  context._booted = true;
  context._lastTickAt = clock.now;
  context.requestPersist = () => {};

  // 模擬計時器被降頻到 60 秒才回來一次
  const stepped = driveLoop(context, clock, { advanceMs: 60000, times: 1 });

  assert.ok(Math.abs(stepped + context._catchupDebt - 60) < 1e-6,
    `已模擬 ${stepped} 秒 + 欠帳 ${context._catchupDebt} 秒必須等於經過的 60 秒，不得憑空消失`);
});

test('CPU 預算用完時把剩餘欠帳留到下一次 loop，不在單次呼叫裡跑完', () => {
  // 每次讀時鐘前進 1ms：預算 30ms → 單次 loop 約補 30 步（3 秒遊戲時間）
  const { context, clock } = loadWorkerContext(100000, 1);
  context._booted = true;
  context._lastTickAt = clock.now;
  context.requestPersist = () => {};

  const first = driveLoop(context, clock, { advanceMs: 60000, times: 1 });
  assert.ok(first < 60, `單次 loop 不應把 60 秒一次跑完（實際 ${first} 秒）`);
  assert.ok(context._catchupDebt > 0, '剩餘時間應留在欠帳裡');

  const before = context._catchupDebt;
  driveLoop(context, clock, { advanceMs: 100, times: 1 });
  assert.ok(context._catchupDebt < before, '後續 loop 應繼續消化欠帳');
});

test('前景欠帳以可讓出事件迴圈的批次加快補算，背景維持原排程', () => {
  const { context, clock } = loadWorkerContext(100000, 1);
  const timers = [];
  context.setTimeout = (fn, ms) => timers.push({ fn, ms });
  context._loopTimer = 1;
  context._booted = true;
  context._lastTickAt = clock.now;
  context.onVisibility({ hidden: true });
  driveLoop(context, clock, { advanceMs: 60000 });
  assert.equal(timers.length, 0);
  context.onVisibility({ hidden: false });
  driveLoop(context, clock, { advanceMs: 100, times: 2 });
  assert.equal(timers.length, 1);
  const before = context._catchupDebt;
  const batch = timers.shift();
  assert.ok(batch.ms > 0 && batch.ms < context.TICK_MS);
  clock.now += batch.ms;
  batch.fn();
  assert.ok(context._catchupDebt < before);
  assert.equal(timers.length, 1);
});

test('刷新比恢復後第一步早到時，存檔保留尚未計入欠帳的背景時間', () => {
  const { context, clock } = loadWorkerContext();
  vm.runInContext(workerSrc.match(/^function requestPersist\([^]*?^}/m)[0], context);
  context.G = { savedAt: 0 };
  context._booted = true;
  context._lastTickAt = clock.now;
  context._catchupDebt = 12;
  context.MSG_OUT = { PERSIST: 'persist' };
  context.AUTO_FOLDER_FILE_V2 = 'IC_autosave.json';
  context.saveRecMeta = () => ({});
  let saved;
  context.post = (_kind, msg) => { saved = JSON.parse(msg.payload.json); };
  clock.now += 3600000;
  context.requestPersist('shutdown');
  assert.equal(saved.savedAt, clock.now - 3612000);
  assert.equal(context._catchupDebt, 12, '存檔只讀取欠帳，不重複推進模擬');
});

test('欠帳上限與離線收益一致，背景掛機不比關掉遊戲更優待', () => {
  const { context, clock } = loadWorkerContext();
  context._booted = true;
  context._lastTickAt = clock.now;
  context.requestPersist = () => {};
  context.simStep = () => {};

  clock.now += 72 * 3600 * 1000; // 分頁被凍結三天
  context.loop();

  assert.equal(context.MAX_CATCHUP_DEBT_SEC, 24 * 3600);
  assert.ok(context._catchupDebt <= 24 * 3600,
    `欠帳不得超過 24 小時，實際 ${context._catchupDebt}`);
});

test('分頁隱藏只落地存檔，不再結算離線收益', () => {
  const { context, clock } = loadWorkerContext(10000);
  const actions = [];
  context.PERSIST_KINDS = { SHUTDOWN: 'shutdown', AUTO: 'auto' };
  context.requestPersist = (kind) => actions.push(['persist', kind]);
  context.applyOfflineProgress = () => { actions.push(['offline']); return { seconds: 61 }; };
  context._lastTickAt = clock.now;

  context.onVisibility({ hidden: true, at: clock.now });
  context.onVisibility({ hidden: true, at: clock.now });
  assert.deepEqual(actions, [['persist', 'shutdown']]);

  const lastTickBefore = context._lastTickAt;
  clock.now += 61000;
  context.onVisibility({ hidden: false, at: clock.now });

  assert.deepEqual(actions, [['persist', 'shutdown']], '回前景不得再跑一次離線結算');
  assert.equal(context._lastTickAt, lastTickBefore,
    '切回前景不得重設 _lastTickAt——那段正是玩家掛機的時間，重設等於丟掉');
});

test('開機與手動讀檔都結算離線收益，分頁切換只維持即時戰鬥', () => {
  assert.match(workerSrc, /if \(deferOfflineProgress\) scheduleOfflineProgress\(false\)/);
  assert.match(workerSrc, /function loadIntoRunningSim\(msg\)[\s\S]*?scheduleOfflineProgress\(true\)/);
  const visibilityFn = workerSrc.slice(workerSrc.indexOf('function onVisibility'));
  const body = visibilityFn.slice(0, visibilityFn.indexOf('\n}'));
  assert.doesNotMatch(body, /applyOfflineProgress|scheduleOfflineProgress/,
    'onVisibility 不得再結算離線收益');
});

test('PiP 狀態不再隨 visibility 轉發（休眠機制移除後已無接收端）', () => {
  const payloads = bridgeSrc.match(/post\(MSG_IN\.VISIBILITY,[^)]+\)/g) || [];
  assert.ok(payloads.length > 0, 'bridge 仍應轉發分頁顯示狀態');
  assert.ok(payloads.every((p) => !/pip/i.test(p)), 'visibility 不應再帶 pip');
  assert.doesNotMatch(bridgeSrc, /miniMonitorActive/, 'bridge 不應再讀 ui.js 的 MINI');
});

test('背景分頁跳過非必要渲染與輪詢，只保留最新傷害浮字', () => {
  // 模擬照跑，非必要面板與輪詢省下來；背景不建立歷史浮字，切回只補最新一筆。
  assert.match(uiSrc, /function rememberBackgroundEnemyFloat\(/);
  assert.match(uiSrc, /function clearBackgroundEnemyFloats\(/);
  assert.match(uiSrc, /function showBackgroundLatestEnemyFloat\(/);
  assert.match(uiSrc, /function floatText\([^)]*\) \{[\s\S]*?uiRenderingSuspended\(\)[\s\S]*?rememberBackgroundEnemyFloat/);
  assert.match(uiSrc, /function handleVisibilityChange\(\)[\s\S]*?clearBackgroundEnemyFloats\(\)[\s\S]*?showBackgroundLatestEnemyFloat\(\)/);
  assert.match(shimSrc, /function shimSetBackground\(hidden\)/);
  assert.match(shimSrc, /kind === 'float' && _shimBackground/);
  assert.match(workerSrc, /function onVisibility\([\s\S]*?_backgroundHidden = !!msg\.hidden[\s\S]*?shimSetBackground\(_backgroundHidden\)/);
  assert.match(uiSrc, /function renderStatsPanel\([^)]*\) \{\s*if \(uiRenderingSuspended\(\)\) return;/);
  assert.match(mainSrc, /function checkForUpdates\(\) \{\s*if \(typeof document !== 'undefined' && document\.hidden\) return;/);
  assert.match(autoreloadSrc, /function poll\(\) \{\s*if \(document\.hidden\) return;/);
  assert.match(uiSrc, /WorkerBridge\.on\('workerDead', handleWorkerDead\)/);
  assert.match(uiSrc, /WorkerBridge\.on\('workerRecovered', hideWorkerDeadNotice\)/);
  assert.match(uiSrc, /id = 'worker-dead-notice'[\s\S]*location\.reload\(\)/);
  assert.doesNotMatch(uiSrc, /UI_WORKER_HEARTBEAT_TIMEOUT_MS|function checkWorkerHealth\(/);
});

test('Worker 背景事件只保留最新 float，切回時再送出', () => {
  const context = { self: { window: null }, console };
  context.self.window = context.self;
  vm.createContext(context);
  vm.runInContext(shimSrc, context, { filename: 'js/worker/shim.js' });

  context.shimPushEvent('log', { msg: '保留日誌' });
  context.shimPushEvent('vfx', { fxKind: 'projectile' });
  context.shimSetBackground(true);
  assert.equal(context.shimDrainUrgentVisualEvents().length, 0);
  context.shimPushEvent('float', { text: '第一筆' });
  context.shimPushEvent('float', { text: '最新一筆' });
  for (let i = 0; i < context.SHIM_EVENT_CAP * 2; i++) {
    context.shimPushEvent('vfx', { fxKind: 'hit' });
    context.shimPushEvent('act', { animation: 'attack' });
    context.shimPushEvent('levelup', { level: i });
  }
  context.shimPushEvent('notice', { key: 'achievementUnlocked' });
  const hiddenEvents = context.shimDrainEvents();
  assert.deepEqual(Array.from(hiddenEvents, event => event.kind), ['log', 'notice']);

  context.shimPushEvent('float', { text: '切回前最後一筆' });
  context.shimSetBackground(false);
  const visibleEvents = context.shimDrainEvents();
  assert.equal(visibleEvents.filter((event) => event.kind === 'float').map((event) => event.text).join('|'), '切回前最後一筆');
  context.shimPushEvent('act', { animation: 'attack' });
  assert.equal(context.shimDrainUrgentVisualEvents()[0].kind, 'act');
});

test('回前景與連續切頁合併成一次首畫後的可見面板請求', () => {
  const frames = [], tasks = [], requested = [], effects = [];
  const c = vm.createContext({
    UI: { tab: 'gems' }, hidden: true,
    uiLastRenderingSuspended: null, uiPanelRefreshScheduled: false, uiPanelRefreshOnResume: false,
    UI_WORKER_STATE: { panelSubscriptions: { battle: true, gems: true }, panelRequests: {} },
    uiRenderingSuspended: () => c.hidden,
    validUiPanelKey: () => true,
    inventoryBoxVisible: () => c.UI.tab === 'equip',
    noteInventoryPanelRequested() {},
    requestPanelData: key => requested.push(key),
    requestAnimationFrame: fn => frames.push(fn),
    setTimeout: fn => tasks.push(fn),
    vfxSetEnabled: on => effects.push(on),
    hideTooltip() {}, clearBackgroundEnemyFloats() {}, showBackgroundLatestEnemyFloat() {},
    uiInvalidateFloatLayout() {}, markVisibleUiDirty() {}
  });
  for (const name of ['scheduleVisibleUiPanelRefresh', 'handleVisibilityChange']) {
    vm.runInContext(uiSrc.match(new RegExp('^function ' + name + '\\([^]*?^}', 'm'))[0], c);
  }
  c.handleVisibilityChange();
  c.handleVisibilityChange();
  c.hidden = false;
  c.handleVisibilityChange();
  c.handleVisibilityChange();
  frames.shift()(); // 寶石頁原本排定的第一幀
  c.UI.tab = 'equip';
  c.UI_WORKER_STATE.panelSubscriptions = { battle: true, equip: true, inv: true };
  c.scheduleVisibleUiPanelRefresh(false);
  assert.deepEqual(effects, [false, true]);
  assert.equal(frames.length, 1);
  assert.deepEqual(requested, []);
  frames.shift()();
  assert.deepEqual(requested, []);
  assert.equal(tasks.length, 0);
  frames.shift()();
  assert.deepEqual(requested, []);
  tasks.shift()();
  assert.deepEqual(requested, ['battle', 'equip', 'inv']);
});

test('背景停止被動面板請求，前景補算時降低戰場請求頻率', () => {
  const start = uiSrc.indexOf('var lastCatchupBattleRefreshAt');
  const body = uiSrc.slice(start, uiSrc.indexOf('WorkerBridge.on(MSG_OUT.VISUAL,', start));
  const requests = [];
  let tick, now = 100000;
  const c = vm.createContext({
    WorkerBridge: { on(_kind, fn) { tick = fn; } }, MSG_OUT: { TICK: 'tick' },
    Date: { now: () => now },
    UI: { tab: 'gems', dirty: {} }, MINI: { desktop: false },
    uiPanelRefreshScheduled: false, hidden: true,
    UI_WORKER_STATE: { panelSubscriptions: { battle: true, gems: true, header: true } },
    uiSyncGameTime() {}, handleWorkerUiEvents() {}, uiRenderingSuspended: () => c.hidden,
    validUiPanelKey: () => true, requestPanelData: key => requests.push(key)
  });
  vm.runInContext(body, c);
  const dirty = ['battle', 'gems', 'header'];
  tick({ dirty });
  assert.deepEqual(requests, []);
  c.MINI.desktop = true;
  tick({ dirty });
  assert.deepEqual(requests, ['battle', 'header']);
  requests.length = 0;
  c.hidden = false;
  c.uiPanelRefreshScheduled = true;
  tick({ dirty });
  assert.deepEqual(requests, ['battle', 'header']);
  c.uiPanelRefreshScheduled = false;
  requests.length = 0;
  tick({ dirty, catchup: 400 });
  now += 200;
  tick({ dirty, catchup: 380 });
  assert.deepEqual(requests, ['battle', 'gems', 'header', 'gems', 'header']);
  requests.length = 0;
  now += 800;
  tick({ dirty, catchup: 100 });
  now += 200;
  tick({ dirty, catchup: 0 });
  assert.deepEqual(requests, ['battle', 'gems', 'header', 'battle', 'gems', 'header']);
});

test('寶石頁在首畫後使用快照，缺少資料時等待面板回應', () => {
  const frames = [], tasks = [], requested = [];
  const cached = { header: {} };
  let paints = 0;
  const c = vm.createContext({
    UI: { tab: 'gems', dirty: { gems: true }, gemsEntryPending: true },
    UI_WORKER_STATE: { panelRequests: {} },
    uiPanelRefreshScheduled: false, uiPanelRefreshOnResume: false,
    uiRenderingSuspended: () => false, inventoryBoxVisible: () => false,
    validUiPanelKey: () => true, requestPanelData: key => requested.push(key),
    requestAnimationFrame: fn => frames.push(fn), setTimeout: fn => tasks.push(fn),
    peekUiPanelData: key => cached[key], renderGems: () => paints++,
    uiTickStep(_name, fn) { fn(); return true; }
  });
  for (const name of ['scheduleVisibleUiPanelRefresh', 'paintGemsOnEntry']) {
    vm.runInContext(uiSrc.match(new RegExp('^function ' + name + '\\([^]*?^}', 'm'))[0], c);
  }
  function switchToGems() {
    c.scheduleVisibleUiPanelRefresh(false);
    frames.shift()();
    frames.shift()();
    tasks.shift()();
  }
  switchToGems();
  assert.deepEqual(requested, ['gems']);
  assert.equal(paints, 0);
  assert.equal(c.UI.gemsEntryPending, true);
  cached.gems = {};
  c.paintGemsOnEntry();
  c.paintGemsOnEntry();
  assert.equal(paints, 1);
  assert.equal(c.UI.dirty.gems, false);
  c.UI.gemsEntryPending = true;
  switchToGems();
  assert.equal(paints, 2);
  assert.equal(c.UI.gemsEntryPending, false);
});
