const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const ui = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const display = fs.readFileSync(path.join(root, 'js/display-settings-ui.js'), 'utf8');

test('頂欄保留攻防資訊與更新按鈕，移除舊全螢幕按鈕', () => {
  const topbar = index.match(/<header id="topbar"[\s\S]*?<\/header>/)[0];
  assert.doesNotMatch(topbar, /\bbtn-fullscreen\b/);
  assert.doesNotMatch(ui, /\bbtn-fullscreen\b/);
  assert.match(topbar, /class="brand-sub"[\s\S]*?class="topbar-combat-stats"[\s\S]*?<\/div>\s*<button id="update-banner"[\s\S]*?id="res-bar"/);
});

test('顯示設定與戰鬥工具列仍提供各自的全螢幕控制', () => {
  assert.match(index, /name="display-mode" value="fullscreen"/);
  assert.match(index, /name="display-mode" value="windowed"/);
  assert.match(display, /document\.documentElement\.requestFullscreen\(\)/);
  assert.match(display, /document\.exitFullscreen\(\)/);
  assert.match(index, /id="btn-battle-fullscreen"/);
});

async function mountDisplay(mode, desktop, options = {}) {
  const calls = [], warnings = [];
  function element(tag = 'span', parent = null, role = '') {
    return { parent, role, tag };
  }
  let doubleClick;
  const topbar = Object.assign(element('header'), {
    querySelector(selector) { return { '.brand': brand, '.brand-sub': brandSub, '.topbar-combat-stats': stats }[selector] || null; },
    addEventListener(name, fn) { if (name === 'dblclick') doubleClick = fn; }
  });
  const brand = Object.assign(element('div', topbar), { getBoundingClientRect: () => ({ right: 800 }) });
  const brandSub = Object.assign(element('span', brand), { right: 200, getBoundingClientRect() { return { right: this.right }; } });
  const resources = Object.assign(element('div', topbar), { id: 'res-bar', left: 1400, getBoundingClientRect() { return { left: this.left }; } });
  const stats = element('span', brand), statLabel = element('span', stats), statValue = element('b', statLabel);
  const nodes = {
    topbar, 'res-bar': resources,
    'settings-pane-display': { querySelectorAll: () => [], addEventListener() {} }
  };
  const document = {
    fullscreenElement: mode === 'fullscreen' ? {} : null,
    fullscreenEnabled: true,
    documentElement: { async requestFullscreen() {
      calls.push('requestFullscreen');
      if (options.error) throw options.error;
      document.fullscreenElement = this;
    } },
    getElementById(id) { return nodes[id] ??= { addEventListener() {} }; },
    addEventListener() {},
    async exitFullscreen() { calls.push('exitFullscreen'); this.fullscreenElement = null; }
  };
  let nativeMode = mode, change;
  const lastMode = mode === 'windowed' ? options.lastMode || 'borderless' : mode;
  const snapshot = () => ({ mode: nativeMode, vsync: true, activeVsync: true, hasWindowBounds: true });
  const window = desktop ? { ApexHost: { display: {
    onChange(fn) { change = fn; }, async get() { return snapshot(); }, async setResolution() {},
    async setMode(next) { calls.push('setMode:' + next); nativeMode = next; return snapshot(); },
    async toggle() {
      calls.push('toggle');
      if (options.wait) await options.wait;
      if (options.error) throw options.error;
      nativeMode = nativeMode === 'windowed' ? lastMode : 'windowed';
      return snapshot();
    }
  } } } : {};
  const context = vm.createContext({ document, window, GameSettings: { get: () => '1920x1080' },
    console: { warn: (...args) => warnings.push(args) } });
  vm.runInContext(display, context);
  context.DisplaySettingsUI.init();
  const settled = () => new Promise(resolve => setImmediate(resolve));
  await settled();
  return { calls, warnings, nodes, document, topbar, brand, brandSub, resources, stats, statLabel, statValue, element, settled,
    mode: () => desktop ? nativeMode : document.fullscreenElement ? 'fullscreen' : 'windowed',
    changeMode(next) { nativeMode = next; change(snapshot()); },
    click(overrides) { doubleClick({ target: topbar, button: 0, clientX: 750, ...overrides }); } };
}

for (const mode of ['fullscreen', 'borderless', 'windowed']) {
  test(`桌面 ${mode}：頂欄、品牌、攻防及資源容器內的空白均可雙向切換`, async () => {
    const h = await mountDisplay(mode, true);
    for (const target of [h.topbar, h.brand, h.stats, h.resources]) {
      h.click({ target }); await h.settled();
      assert.equal(h.mode(), mode === 'windowed' ? 'borderless' : 'windowed');
      h.click({ target }); await h.settled();
      assert.equal(h.mode(), mode);
    }
    assert.deepEqual(h.calls, Array(8).fill('toggle'), '沿桌面既有切換保留上次全螢幕模式');
    assert.deepEqual(h.warnings, []);
  });
}

test('雙擊排除非左鍵、可見品牌文字、攻防資訊、資源及更新按鈕的子節點', async () => {
  const h = await mountDisplay('borderless', true);
  const update = h.element('button', h.topbar);
  for (const target of [h.brandSub, h.statLabel, h.statValue, h.element('b', h.resources), update, h.element('span', update),
    h.element('a', h.brand), h.element('input', h.topbar), h.element('select', h.topbar),
    h.element('textarea', h.topbar), h.element('span', h.topbar, 'button')]) h.click({ target });
  h.click({ button: 1 }); h.click({ button: 2 });
  await h.settled();
  assert.deepEqual(h.calls, []);
});

test('空白判定不依品牌或資源容器邊界，可點擊縮放與排版留下的空間', async () => {
  const h = await mountDisplay('borderless', true);
  h.click({ target: h.brand, clientX: 199 }); await h.settled();
  assert.equal(h.mode(), 'windowed');
  h.brandSub.right = 320; h.resources.left = 900;
  h.click({ target: h.resources, clientX: 1400 }); await h.settled();
  assert.equal(h.mode(), 'borderless');
  assert.deepEqual(h.calls, ['toggle', 'toggle']);
});

test('桌面視窗模式使用原生記錄的 fullscreen，並接受其他入口送來的狀態', async () => {
  const h = await mountDisplay('windowed', true, { lastMode: 'fullscreen' });
  h.click(); await h.settled(); assert.equal(h.mode(), 'fullscreen');
  h.changeMode('windowed'); h.click(); await h.settled();
  assert.equal(h.mode(), 'fullscreen');
  assert.deepEqual(h.calls, ['toggle', 'toggle']);
});

test('桌面切換未完成時抑制重複雙擊，失敗後解除忙碌並可重試', async () => {
  let release;
  const options = { wait: new Promise(resolve => { release = resolve; }), error: new Error('display unavailable') };
  const h = await mountDisplay('borderless', true, options);
  h.click(); h.click(); await h.settled();
  assert.deepEqual(h.calls, ['toggle']);
  release(); await h.settled();
  assert.equal(h.mode(), 'borderless');
  assert.equal(h.warnings.length, 1);
  assert.equal(h.nodes['display-settings-status'].hidden, false);
  options.error = null;
  h.click(); await h.settled();
  assert.equal(h.mode(), 'windowed');
  assert.equal(h.nodes['display-settings-status'].hidden, true);
});

for (const mode of ['fullscreen', 'windowed']) {
  test(`網頁 ${mode}：資訊列雙擊可進入及退出全螢幕`, async () => {
    const h = await mountDisplay(mode, false);
    h.click({ target: h.resources }); await h.settled();
    assert.equal(h.mode(), mode === 'fullscreen' ? 'windowed' : 'fullscreen');
    h.click(); await h.settled(); assert.equal(h.mode(), mode);
    assert.deepEqual(h.calls, mode === 'fullscreen' ? ['exitFullscreen', 'requestFullscreen'] : ['requestFullscreen', 'exitFullscreen']);
    assert.deepEqual(h.warnings, []);
  });
}

test('網頁拒絕全螢幕後仍能再試', async () => {
  const options = { error: new Error('permission denied') };
  const h = await mountDisplay('windowed', false, options);
  h.click(); await h.settled();
  assert.equal(h.mode(), 'windowed'); assert.equal(h.warnings.length, 1);
  options.error = null;
  h.click(); await h.settled(); assert.equal(h.mode(), 'fullscreen');
});
