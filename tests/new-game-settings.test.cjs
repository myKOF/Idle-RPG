'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync(require.resolve('../js/' + file), 'utf8');
const flush = () => new Promise(setImmediate);

function mount({ desktop = true, deferInit = false, failVsync = false } = {}) {
  const nodes = new Map(), calls = [], warnings = [];
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { checked: true, listeners: {}, querySelector: () => null, querySelectorAll: () => [],
      addEventListener(name, fn) { this.listeners[name] = fn; } });
    return nodes.get(id);
  };
  let releaseInit;
  let native = { mode: 'fullscreen', vsync: false, activeVsync: false, hasWindowBounds: true };
  const c = { console: { warn: (...args) => warnings.push(args) },
    localStorage: { getItem: () => '{"displayResolution":"1280x720","renderScale":50,"fpsLimit":30}', setItem() {} },
    document: { getElementById: node, addEventListener() {}, fullscreenElement: {}, fullscreenEnabled: true,
      async exitFullscreen() { calls.push(['exitFullscreen']); this.fullscreenElement = null; } },
    setPerfModeEnabled(value, quiet) { calls.push(['perf', value, quiet]); },
    window: desktop ? { ApexHost: { display: {
      onChange() {},
      get() { return deferInit ? new Promise(resolve => { releaseInit = () => resolve(native); }) : Promise.resolve(native); },
      async setResolution(w, h) { calls.push(['resolution', w, h]); },
      async setVsync(value) {
        calls.push(['vsync', value]);
        if (failVsync) throw new Error('native display unavailable');
        native = { ...native, vsync: value }; return native;
      },
      async setMode(value) { calls.push(['mode', value]); native = { ...native, mode: value }; return native; }
    } } } : {} };
  vm.createContext(c);
  vm.runInContext(read('game-settings.js'), c);
  vm.runInContext(read('display-settings-ui.js'), c);
  c.DisplaySettingsUI.init();
  return { c, calls, warnings, node, releaseInit: () => releaseInit() };
}

test('新遊戲等待桌面初始化再恢復解析度、垂直同步與全螢幕視窗', async () => {
  const m = mount({ deferInit: true });
  m.c.GameSettings.reset();
  let finished = false;
  const reset = m.c.DisplaySettingsUI.resetForNewGame().then(() => { finished = true; });
  await flush();
  assert.equal(finished, false);
  assert.deepEqual(m.calls, [], '舊顯示設定尚未讀完不可重設');
  m.releaseInit();
  await reset;
  assert.deepEqual(m.calls, [['resolution', 1920, 1080], ['vsync', true], ['mode', 'borderless']]);
  assert.equal(m.node('set-vsync').checked, true);
  assert.equal(m.node('display-settings-status').hidden, false, '目前仍是停用垂直同步，需重啟的提示保持');
  assert.equal(m.warnings.length, 0);
});

test('新遊戲重設排在進行中的顯示模式切換之後，不被忙碌狀態丟棄', async () => {
  const m = mount(); await flush();
  let finishMode;
  m.c.window.ApexHost.display.setMode = value => new Promise(resolve => {
    m.calls.push(['mode', value]);
    if (value === 'windowed') finishMode = () => resolve({ mode: value, vsync: false, activeVsync: false });
    else resolve({ mode: value, vsync: true, activeVsync: false });
  });
  m.node('settings-pane-display').listeners.change({ target: { name: 'display-mode', value: 'windowed' } });
  m.c.GameSettings.reset();
  const reset = m.c.DisplaySettingsUI.resetForNewGame();
  await flush();
  assert.deepEqual(m.calls, [['mode', 'windowed']]);
  finishMode(); await reset;
  assert.deepEqual(m.calls, [['mode', 'windowed'], ['resolution', 1920, 1080], ['vsync', true], ['mode', 'borderless']]);
  assert.equal(m.warnings.length, 0);
});

test('顯示頁原恢復預設按鈕仍恢復渲染／效能／桌面模式', async () => {
  const m = mount(); await flush();
  m.node('reset-display-settings').listeners.click(); await flush();
  assert.equal(m.c.GameSettings.get('displayResolution'), '1920x1080');
  assert.equal(m.c.GameSettings.get('renderScale'), 100);
  assert.equal(m.c.GameSettings.get('fpsLimit'), 60);
  assert.equal(m.node('set-reduce-fx').checked, false);
  assert.deepEqual(m.calls, [['perf', false, true], ['resolution', 1920, 1080], ['vsync', true], ['mode', 'borderless']]);
  assert.equal(m.warnings.length, 0);
});

test('網頁新遊戲回到視窗模式，不呼叫桌面API', async () => {
  const m = mount({ desktop: false });
  m.c.GameSettings.reset();
  await m.c.DisplaySettingsUI.resetForNewGame();
  assert.equal(m.c.document.fullscreenElement, null);
  assert.deepEqual(m.calls, [['exitFullscreen']]);
  assert.equal(m.warnings.length, 0);
});

test('桌面設定失敗沿用原錯誤提示並解除忙碌，不阻塞新遊戲後續處理', async () => {
  const m = mount({ failVsync: true }); await flush();
  m.c.GameSettings.reset();
  await m.c.DisplaySettingsUI.resetForNewGame();
  assert.equal(m.warnings.length, 1);
  assert.match(m.warnings[0][1].message, /native display unavailable/);
  assert.equal(m.node('display-settings-status').hidden, false);
  assert.equal(m.node('reset-display-settings').disabled, false);
  assert.equal(m.c.GameSettings.get('mute'), false);
});
