const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'js/main.js'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'css/style.css'), 'utf8');

test('頁面初始載入會先顯示全黑 Loading 覆蓋層', () => {
  assert.match(html, /id="loading-screen"[^>]*role="status"/);
  assert.match(html, /id="loading-screen-label"[^>]*>Loading\.<\/div>/);
  assert.match(html, /textContent\s*=\s*'Loading'\s*\+\s*'\.'\.repeat\(dots\)/);
  assert.match(css, /\.loading-screen\s*\{[\s\S]*?position:\s*fixed[\s\S]*?inset:\s*0[\s\S]*?z-index:\s*2147483647[\s\S]*?background:\s*#000/);
  assert.match(css, /\.loading-screen\.is-hidden\s*\{[\s\S]*?display:\s*none/);
});

// 執行正式入口與 UI 的訂閱規則；以可控 frame／Worker 重現讀檔與畫布的不同完成順序。
function setup({ canvas = true } = {}) {
  const frames = [];
  const handlers = {};
  const log = [];
  const bridge = { booted: false };
  const renderer = { ready: false, failed: false, sceneReady: true };
  let granted;
  let canvasClass = false;
  const c = {
    _saveSuppressed: false,
    UI: { tab: 'equip', dirty: {}, lastBattleRenderAt: 123 },
    UI_WORKER_STATE: { view: null, panels: {} },
    UI_COMMAND_PENDING: { byToken: {} },
    UI_PANEL_SUBSCRIPTIONS_BY_TAB: {
      equip: ['equip', 'inv', 'gems', 'header', 'skills'],
      skills: ['skills', 'talents', 'header']
    },
    UI_PERSISTENT_PANEL_SUBSCRIPTIONS: ['talents', 'header', 'battle'],
    validUiPanelKey: () => true,
    MSG_OUT: { BOOTED: 'booted' },
    WorkerBridge: {
      start: () => true,
      status: () => bridge,
      releaseStartupHold() {},
      prepare() {},
      on(type, fn) { (handlers[type] ||= []).push(fn); }
    },
    BattleRenderer: { status: () => renderer },
    TabLock: { onGranted(fn) { granted = fn; } },
    StartMenu: { init(start) { start(null, 1); } },
    window: {},
    document: {
      hidden: false,
      body: { classList: { contains: () => canvasClass, remove() {} } },
      getElementById: id => id === 'battle-canvas-host' && canvas ? {} : null
    },
    showLoadingScreen() { log.push('show'); },
    hideLoadingScreen() { log.push('hide'); },
    initUI() { log.push('init'); },
    initGM() { log.push('gm'); },
    /* 2026-12-10 起 enterGame／開始選單預備會先建立戰鬥畫布、啟動任務導引；這裡只需要它們存在 */
    initBattleCanvasMode() {},
    QuestGuide: { start() {} },
    markVisibleUiDirty() { c.UI.dirty.header = c.UI.dirty.battle = true; },
    uiRenderingSuspended: () => c.document.hidden,
    uiTick() {
      log.push('render');
      c.UI.dirty.header = c.UI.dirty.battle = false;
    },
    uiTickGuarded() {},   // main.js 的週期重繪掛的是這個包裝（見 ui.js UI_TICK_DIAG）；這裡只需要它存在
    requestAnimationFrame(fn) { frames.push(fn); },
    setInterval() {},
    setTimeout() {}
  };
  vm.createContext(c);
  const desired = ui.match(/function desiredUiPanelSubscriptions\(\) \{[\s\S]*?\n\}/)[0];
  vm.runInContext(desired, c);
  vm.runInContext(main, c);
  return {
    c, log, bridge, renderer,
    grant() { granted(); },
    emit(type) { (handlers[type] || []).forEach(fn => fn({})); },
    frame() { frames.splice(0).forEach(fn => fn()); },
    panels() {
      Object.keys(c.desiredUiPanelSubscriptions()).forEach(key => { c.UI_WORKER_STATE.panels[key] = {}; });
    },
    ready() { bridge.booted = true; c.UI_WORKER_STATE.view = {}; this.panels(); renderer.ready = true; canvasClass = true; },
    canvasClass(value) { canvasClass = value; }
  };
}

test('Loading 等待讀檔、每個初始面板與首次重繪，不在 initUI 後揭幕', () => {
  const e = setup({ canvas: false });
  e.grant();
  e.panels(); // 面板到齊仍不能取代 BOOTED／view。
  e.frame();
  assert.deepEqual(e.log, ['init', 'show', 'gm']);
  e.bridge.booted = true;
  e.frame();
  assert.ok(!e.log.includes('hide'));
  e.c.UI_WORKER_STATE.view = {};
  const keys = Object.keys(e.c.desiredUiPanelSubscriptions());
  for (const key of keys) {
    delete e.c.UI_WORKER_STATE.panels[key];
    e.frame();
    assert.ok(!e.log.includes('render'), key + ' 尚未到齊不能首畫');
    e.c.UI_WORKER_STATE.panels[key] = {}; // 新角色、空背包仍是有效面板。
  }
  e.frame();
  assert.deepEqual(e.log, ['init', 'show', 'gm', 'render']);
  assert.equal(e.c.UI.lastBattleRenderAt, 0);
  e.frame();
  assert.equal(e.log.at(-1), 'hide');
  e.frame();
  assert.equal(e.log.filter(x => x === 'hide').length, 1);
});

test('資料先到時，等待 Canvas 完成及版面切換後才揭幕', () => {
  const e = setup();
  e.grant();
  e.bridge.booted = true;
  e.c.UI_WORKER_STATE.view = {};
  e.panels();
  e.frame();
  assert.ok(!e.log.includes('render'));
  e.renderer.ready = true;
  e.frame();
  assert.ok(!e.log.includes('render'), '尚未切換 battle-canvas-mode');
  e.canvasClass(true);
  e.frame();
  e.frame();
  assert.deepEqual(e.log.slice(-2), ['render', 'hide']);
});

test('Canvas 先完成仍等待面板；初始化失敗沿用 DOM 備援', () => {
  for (const failed of [false, true]) {
    const e = setup();
    e.grant();
    e.renderer.ready = !failed;
    e.renderer.failed = failed;
    e.canvasClass(!failed);
    e.bridge.booted = true;
    e.c.UI_WORKER_STATE.view = {};
    e.frame();
    assert.ok(!e.log.includes('hide'));
    e.panels();
    e.frame();
    e.frame();
    assert.equal(e.log.at(-1), 'hide');
  }
});

test('背景不揭幕；回到前景完成首畫才顯示', () => {
  const e = setup();
  e.grant();
  e.ready();
  e.c.document.hidden = true;
  e.frame();
  assert.ok(!e.log.includes('render'));
  e.c.document.hidden = false;
  e.frame();
  e.frame();
  assert.equal(e.log.at(-1), 'hide');
});

test('戰鬥 dirty 尚未消費時繼續等待，不露出未完成畫面', () => {
  const e = setup();
  e.grant();
  e.ready();
  const render = e.c.uiTick;
  e.c.uiTick = () => { e.log.push('throttled'); e.c.UI.dirty.header = false; };
  e.frame();
  e.frame();
  assert.ok(!e.log.includes('hide'));
  e.c.uiTick = render;
  e.frame();
  e.frame();
  assert.equal(e.log.at(-1), 'hide');
});

test('等目前分頁訂閱資料，不依賴不顯示的裝備／背包', () => {
  const e = setup({ canvas: false });
  e.c.UI.tab = 'skills';
  e.grant();
  e.ready();
  assert.equal(e.c.UI_WORKER_STATE.panels.inv, undefined);
  e.frame();
  e.frame();
  assert.equal(e.log.at(-1), 'hide');
});

test('Worker 最終失效時取消等待並露出既有錯誤通知', () => {
  const e = setup();
  e.grant();
  e.emit('workerDead');
  e.ready();
  e.frame();
  assert.deepEqual(e.log, ['init', 'show', 'gm', 'hide']);
});

test('存檔來源確認後 BOOTED 恢復黑幕；進入遊戲後不重開 Loading', () => {
  const e = setup();
  e.grant();
  e.c.hideLoadingScreen(); // 模擬 SaveOrigin 為顯示確認視窗而收掉 Loading。
  e.emit('booted');
  assert.equal(e.log.at(-1), 'show');
  e.ready();
  e.frame();
  e.frame();
  e.emit('booted');
  assert.equal(e.log.at(-1), 'hide');
});

test('當前圖集與物件晚到時先同步首畫開始載入，持續 Loading 到場景就緒', () => {
  const e = setup(); e.grant(); e.ready(); e.renderer.sceneReady = false;
  e.frame(); e.frame(); e.frame();
  assert.ok(e.log.includes('render'), '必須先讓正式首畫觸發目前場景建圖，不能等待尚未啟動的載入');
  assert.ok(!e.log.includes('hide'), 'Canvas 初始化不能取代場景就緒');
  e.renderer.sceneReady = true; e.frame(); e.frame();
  assert.equal(e.log.at(-1), 'hide');
});

test('uiTick 更新當前場景後須重新讀就緒狀態，不能使用首畫前的舊值', () => {
  const e = setup(); e.grant(); e.ready();
  const render=e.c.uiTick;
  e.c.uiTick=()=>{ render(); e.renderer.sceneReady=false; };
  e.frame(); e.frame();
  assert.ok(!e.log.includes('hide'));
  e.c.uiTick=render; e.renderer.sceneReady=true; e.frame(); e.frame();
  assert.equal(e.log.at(-1), 'hide');
});

test('揭幕前一幀場景又變或轉為背景，續等場景與前景而非露出空場', () => {
  for(const reason of ['scene','hidden']) {
    const e = setup(); e.grant(); e.ready(); e.frame();
    if(reason==='scene') e.renderer.sceneReady=false; else e.c.document.hidden=true;
    e.frame(); assert.ok(!e.log.includes('hide'),reason);
    e.renderer.sceneReady=true; e.c.document.hidden=false; e.frame(); e.frame();
    assert.equal(e.log.at(-1),'hide');
  }
});

test('已安排揭幕時 Worker 失效不重複揭幕或恢復 Loading', () => {
  const e=setup(); e.grant(); e.ready(); e.frame(); e.emit('workerDead'); e.frame();
  assert.equal(e.log.filter(x=>x==='hide').length,1);
});

test('揭幕前持續收到 Worker 更新時先補畫最新資料，不等待資料停止', () => {
  const e = setup(); e.grant(); e.ready();
  e.frame();
  e.c.UI.dirty.header = e.c.UI.dirty.battle = true;
  e.c.UI.lastBattleRenderAt = 123;
  const render = e.c.uiTick;
  e.c.uiTick = () => {
    assert.equal(e.c.UI.lastBattleRenderAt, 0, '揭幕補畫不受戰鬥重繪節流擋住');
    render();
  };
  e.frame();
  assert.deepEqual(e.log.slice(-2), ['render', 'hide']);
  assert.equal(e.log.filter(x => x === 'hide').length, 1);
});

test('揭幕補畫失敗仍持續 Loading，成功後才顯示', () => {
  const e = setup(); e.grant(); e.ready(); e.frame();
  e.c.UI.dirty.header = e.c.UI.dirty.battle = true;
  const render = e.c.uiTick;
  e.c.uiTick = () => { e.c.UI.dirty.header = false; };
  e.frame(); e.frame();
  assert.ok(!e.log.includes('hide'));
  e.c.uiTick = render; e.frame(); e.frame();
  assert.equal(e.log.at(-1), 'hide');
});

test('揭幕補畫新資料觸發轉場時，須重新等待新場景就緒', () => {
  const e = setup(); e.grant(); e.ready(); e.frame();
  e.c.UI.dirty.battle = true;
  const render = e.c.uiTick;
  e.c.uiTick = () => { render(); e.renderer.sceneReady = false; };
  e.frame();
  assert.ok(!e.log.includes('hide'));
  e.c.uiTick = render; e.renderer.sceneReady = true; e.frame(); e.frame();
  assert.equal(e.log.at(-1), 'hide');
});

test('揭幕幀轉背景時不補畫，回前景才顯示最新資料', () => {
  const e = setup(); e.grant(); e.ready(); e.frame();
  e.c.UI.dirty.header = e.c.UI.dirty.battle = true;
  e.c.document.hidden = true;
  const renders = e.log.filter(x => x === 'render').length;
  e.frame();
  assert.equal(e.log.filter(x => x === 'render').length, renders);
  assert.ok(!e.log.includes('hide'));
  e.c.document.hidden = false; e.frame(); e.frame();
  assert.equal(e.log.at(-1), 'hide');
});
