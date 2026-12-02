'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const quiet = { log() {}, info() {}, warn() {}, error() {} };

function menu() {
  const nodes = {}, actions = [], timers = [], docEvents = new EventEmitter(), winEvents = new EventEmitter();
  const node = id => nodes[id] || (nodes[id] = {
    style: { display: 'none' }, textContent: '', disabled: false, listeners: {},
    setAttribute() {}, focus() {}, querySelectorAll: () => [],
    addEventListener(name, fn) { this.listeners[name] = fn; }
  });
  let finish, saves = 0;
  const state = { booted: true, started: true };
  const ctx = {
    console: quiet, STR: (id, ...args) => [id, ...args].join(' '),
    document: { getElementById: node, addEventListener: docEvents.on.bind(docEvents) },
    window: { addEventListener: winEvents.on.bind(winEvents), close() { actions.push('close'); } },
    location: { reload() { actions.push('reload'); }, replace() { actions.push('blank'); } },
    setTimeout(fn) { timers.push(fn); }, GameClock: { setPaused(v) { actions.push(['pause', v]); } },
    showLoadingScreen() { actions.push('loading'); },
    WorkerBridge: { status: () => state, stop() { actions.push('stop'); },
      saveAutoNow() { saves++; return new Promise((resolve, reject) => { finish = error => error ? reject(error) : resolve(true); }); } }
  };
  vm.createContext(ctx); vm.runInContext(read('js/game-menu.js'), ctx); ctx.GameMenu.init();
  return { ctx, node, actions, state, timers, docEvents, winEvents, saves: () => saves, finish: error => finish(error) };
}

test('頂欄更新等權威快照落地後才顯示Loading與刷新；失敗保留選單供重試', async () => {
  const onclick = read('index.html').match(/id="update-banner"[^>]*onclick="([^"]+)"/)[1];
  const m = menu();
  vm.runInContext(onclick, m.ctx); await flush();
  assert.equal(m.saves(), 1); assert.ok(!m.actions.includes('reload')); assert.ok(!m.actions.includes('loading'));
  m.finish(new Error('disk full')); await flush();
  assert.equal(m.node('game-menu').style.display, 'flex');
  assert.match(m.node('game-menu-status').textContent, /disk full/);
  assert.ok(!m.actions.includes('reload'));
  vm.runInContext(onclick, m.ctx); await flush(); m.finish(); await flush();
  assert.deepEqual(m.actions.slice(-2), ['loading', 'reload']);
});

test('F5／Ctrl+R／Cmd+R共用存檔再重載；重複快捷鍵不重複存檔', async () => {
  for (const key of [{ key: 'F5' }, { key: 'r', ctrlKey: true }, { key: 'R', metaKey: true, shiftKey: true }]) {
    const m = menu(); let prevented = 0;
    const event = { ...key, preventDefault() { prevented++; } };
    m.docEvents.emit('keydown', event); m.docEvents.emit('keydown', event); await flush();
    assert.equal(prevented, 2); assert.equal(m.saves(), 1); assert.ok(!m.actions.includes('reload'));
    m.finish(); await flush(); assert.equal(m.actions.at(-1), 'reload');
  }
});

test('網頁離頁嘗試即時存檔；已存檔離開／未啟動／種子測試不補寫', async () => {
  const m = menu(); m.winEvents.emit('beforeunload'); await flush(); assert.equal(m.saves(), 1);
  m.finish(); await flush();
  m.winEvents.emit('pagehide'); await flush(); assert.equal(m.saves(), 2); m.finish(); await flush();
  const p = m.ctx.GameMenu.runAction('reload'); await flush(); m.finish(); await p;
  m.winEvents.emit('beforeunload'); m.winEvents.emit('pagehide'); await flush(); assert.equal(m.saves(), 3);
  const idle = menu(); idle.state.booted = false; idle.winEvents.emit('beforeunload'); await flush(); assert.equal(idle.saves(), 0);
  const seeded = menu(); seeded.ctx.WorkerBridge.isDeterministicTest = () => true;
  seeded.winEvents.emit('pagehide'); await flush(); assert.equal(seeded.saves(), 0);
});

test('桌面選單離開交給原生關窗流程，保留Worker直到最後寫入確認', async () => {
  const m = menu(); m.ctx.ApexHost = { quit() { m.actions.push('native-quit'); } };
  const p = m.ctx.GameMenu.runAction('exit'); await flush(); assert.ok(!m.actions.includes('native-quit'));
  m.finish(); assert.equal(await p, true); assert.equal(m.actions.at(-1), 'native-quit');
  assert.ok(!m.actions.includes('stop')); assert.ok(!m.actions.includes('close'));
});

function storage(desktop) {
  const writes = [], idle = [], folder = [], results = [];
  const ctx = { console: quiet, setTimeout, clearTimeout,
    _saveDir: { isDesktop: desktop }, AUTO_FOLDER_FILE_V2: 'IC_auto.json', SAVE_KEY: 'old',
    localStorage: { removeItem() {} }, requestIdleCallback(fn) { idle.push(fn); },
    idbSetAutoV2(json, done, opts) { writes.push({ json, done, strict: !!(opts && opts.strict) }); }, writeAutoMetaV2() {},
    writeRawToFolder(name, json) { return new Promise((resolve, reject) => folder.push({ name, json, resolve, reject })); }
  };
  vm.createContext(ctx); vm.runInContext(read('js/storage.js'), ctx);
  return { ctx, writes, idle, folder, results,
    persist(kind, json) { ctx.SaveStorage.persist(kind, json, {}, error => results.push({ json, error })); } };
}

test('立即存檔在網頁／桌面都等待已連接資料夾；實體寫檔失敗不能報成功', async () => {
  for (const desktop of [false, true]) {
    const s = storage(desktop); s.persist('autoNow', 'latest'); s.writes[0].done(null);
    assert.equal(s.folder.length, 1); assert.equal(s.results.length, 0);
    s.folder[0].reject(new Error('folder denied')); await flush();
    assert.match(s.results[0].error.message, /folder denied/);
    s.persist('autoNow', 'retry'); s.writes[1].done(null);
    s.folder[1].resolve({ lastModified: 123 }); await flush(); assert.equal(s.results[1].error, null);
  }
});

test('離頁shutdown與已排程auto共用順序，最後落地必須是最新快照', async () => {
  const s = storage(false); s.persist('auto', 'older'); s.persist('shutdown', 'latest');
  assert.equal(s.writes.length, 0, '新舊寫入不能競跑');
  s.idle.shift()(); assert.equal(s.writes[0].json, 'older'); s.writes[0].done(null);
  assert.equal(s.writes[1].json, 'latest'); assert.equal(s.writes[1].strict, true);
  s.writes[1].done(null); assert.equal(s.results.length, 1);
  s.folder[0].resolve({ lastModified: 124 }); await flush(); assert.equal(s.results.length, 2);
});

test('先前排隊的資料夾同步不能在離開存檔成功後覆蓋新檔', async () => {
  const s = storage(false); s.persist('folder', 'old-folder'); s.persist('autoNow', 'latest');
  s.writes[0].done(null); assert.equal(s.folder.length, 0);
  s.idle.shift()(); assert.equal(s.folder[0].json, 'old-folder');
  s.folder[0].resolve({ lastModified: 122 }); await flush();
  assert.equal(s.folder[1].json, 'latest'); assert.equal(s.results.length, 1);
  s.folder[1].resolve({ lastModified: 123 }); await flush(); assert.equal(s.results.length, 2);
});

test('週期桌面auto的實體檔失敗仍保持本機快取成功，明確保存失敗才阻止離開', async () => {
  const s = storage(true); s.persist('auto', 'periodic'); s.idle.shift()(); s.writes[0].done(null);
  s.folder[0].reject(new Error('cloud file locked')); await flush(); assert.equal(s.results[0].error, null);
});

function nativeClose() {
  const win = new EventEmitter(), calls = [];
  let settle;
  Object.assign(win, { isDestroyed: () => false, destroy() { calls.push('destroy'); },
    miniMonitor: { dispose() { calls.push('dispose'); } } });
  const ctx = { win, log() {}, runInPage(win, code) { calls.push({ code }); return Promise.resolve(); },
    flushSave() { calls.push('save'); return new Promise(resolve => { settle = resolve; }); } };
  vm.createContext(ctx);
  const main = read('electron/main.cjs');
  vm.runInContext(main.slice(main.indexOf('  var closing ='), main.indexOf("  win.on('closed'")), ctx);
  const close = () => win.emit('close', { preventDefault() { calls.push('prevent'); } });
  return { close, calls, settle: value => settle(value) };
}

test('原生X／Alt+F4等存檔成功再銷毀，重複關窗共用一次存檔', async () => {
  const n = nativeClose(); n.close(); n.close();
  assert.equal(n.calls.filter(x => x === 'save').length, 1); assert.ok(!n.calls.includes('destroy'));
  assert.ok(!n.calls.includes('dispose'), '存檔尚未成功，不先拆掉迷你視窗');
  n.settle('ok'); await flush(); assert.equal(n.calls.at(-1), 'destroy');
});

test('原生關窗失敗／逾時／頁面執行失敗保留遊戲並可重試，只有成功或尚未開局放行', async () => {
  for (const value of ['error: disk full', 'timeout', null]) {
    const n = nativeClose(); n.close(); n.settle(value); await flush();
    assert.ok(!n.calls.includes('destroy'), String(value));
    assert.ok(n.calls.some(x => x && x.code && x.code.includes('reportSaveFailure')));
    n.close(); assert.equal(n.calls.filter(x => x === 'save').length, 2);
    n.settle('ok'); await flush(); assert.equal(n.calls.at(-1), 'destroy');
  }
  const idle = nativeClose(); idle.close(); idle.settle('skip'); await flush(); assert.equal(idle.calls.at(-1), 'destroy');
});

test('原生flush腳本先暫停再保存，成功與逾時都清除外層計時器', async () => {
  const m = menu(), timers = [], cleared = [];
  const main = read('electron/main.cjs');
  const ctx = { log() {}, runInPage: () => vm.runInContext(ctx.FLUSH_SCRIPT, m.ctx),
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; }, clearTimeout(id) { cleared.push(id); } };
  vm.createContext(ctx);
  vm.runInContext(main.slice(main.indexOf('var FLUSH_SCRIPT ='), main.indexOf('function createWindow()')), ctx);
  const p = ctx.flushSave({}); await flush();
  assert.ok(m.actions.some(x => Array.isArray(x) && x[0] === 'pause' && x[1] === true));
  assert.equal(m.saves(), 1); m.finish(); assert.equal(await p, 'ok'); assert.deepEqual(cleared, [1]);
  const timeout = ctx.flushSave({}); await flush(); timers[1].fn();
  assert.equal(await timeout, 'timeout'); assert.deepEqual(cleared, [1, 2]); m.finish(); await flush();
});

test('Electron原生F5與Ctrl+R必須經過保存流程，不直接wc.reload', () => {
  const wc = new EventEmitter(), calls = [];
  const main = read('electron/main.cjs');
  const ctx = { wc, win: {}, OPTS: { dev: false }, runInPage(win, code) { calls.push(code); } };
  vm.createContext(ctx);
  vm.runInContext(main.slice(main.indexOf("  wc.on('before-input-event'"), main.indexOf('  // 外殼不是瀏覽器')), ctx);
  for (const input of [{ key: 'F5' }, { key: 'r', control: true }, { key: 'R', meta: true }]) {
    let prevented = false;
    wc.emit('before-input-event', { preventDefault() { prevented = true; } }, { type: 'keyDown', ...input });
    assert.equal(prevented, true);
  }
  assert.equal(calls.length, 3); assert.ok(calls.every(code => code.includes("GameMenu.runAction('reload')")));
});

test('參數更新存檔失敗不吞掉版本差異，下一輪可重試保存再重載', async () => {
  let poll, version = '1', saves = 0, reloaded = 0;
  const ctx = { console: quiet, document: { hidden: false },
    location: { hostname: 'localhost', reload() { reloaded++; } },
    setInterval(fn) { poll = fn; return 1; }, clearInterval() {},
    fetch: async () => ({ ok: true, text: async () => version }),
    GameMenu: { async runAction(action) { assert.equal(action, 'reload'); saves++; return saves > 1; } }
  };
  vm.createContext(ctx); vm.runInContext(read('js/param_autoreload.js'), ctx); await flush();
  version = '2'; poll(); await flush(); assert.equal(saves, 1); assert.equal(reloaded, 0);
  poll(); await flush(); assert.equal(saves, 2); assert.equal(reloaded, 0, '刷新只由共用保存流程執行');
});
