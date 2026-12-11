'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');

function harness() {
  let now = 0, seq = 0, current = null, columns = 10;
  const timers = new Map(), observers = [], frames = new Map();
  class Node {
    constructor() {
      this.listeners = {};
      this.attrs = {};
      this.children = [];
      this.style = { setProperty(k, v) { this[k] = v; } };
      const classes = new Set();
      this.classList = {
        add: (...names) => names.forEach(n => classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        contains: n => classes.has(n),
        toggle(n, on = !classes.has(n)) { if (on) classes.add(n); else classes.delete(n); }
      };
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k]; }
    addEventListener(k, f) { (this.listeners[k] ||= []).push(f); }
    emit(k, props = {}) {
      const e = { preventDefault() { this.defaultPrevented = true; }, ...props };
      (this.listeners[k] || []).forEach(f => f(e));
      return e;
    }
    parse(html) {
      return Array.from(html.matchAll(/<li data-nfc-index="(\d+)"([^>]*)>/g), m => {
        const n = new Node(); n.parentNode = this; n.setAttribute('data-nfc-index', m[1]);
        n.setAttribute('aria-hidden', m[2].match(/aria-hidden="([^"]+)"/)[1]);
        n.classList.add(...m[2].match(/class="([^"]+)"/)[1].split(' '));
        return n;
      });
    }
    set innerHTML(html) {
      this.html = html;
      this.writes = (this.writes || 0) + 1;
      this.children = this.parse(html);
    }
    get innerHTML() { return this.html; }
    get firstElementChild() { return this.children[0]; }
    get lastElementChild() { return this.children.at(-1); }
    remove() { this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); }
    insertAdjacentHTML(position, html) {
      const nodes = this.parse(html);
      if (position === 'afterbegin') this.children.unshift(...nodes);
      else this.children.push(...nodes);
    }
    focus() { this.focused = true; }
    setPointerCapture(id) { this.capture = id; }
    hasPointerCapture(id) { return this.capture === id; }
    releasePointerCapture() { this.capture = null; this.emit('lostpointercapture'); }
  }
  function gridNodes() {
    const viewport = new Node(), grid = new Node(), track = new Node();
    viewport.querySelector = () => grid;
    viewport.clientHeight = 112;
    viewport.scrollHeight = 56000;
    viewport.scrollTop = 0;
    grid.parentNode = track;
    return { viewport, grid, track };
  }
  const stage = { appendChild(n) { current = n; } };
  const c = {
    console, window: {}, performance: { now: () => now },
    setTimeout(f, delay) { const id = ++seq; timers.set(id, { f, at: now + Math.max(0, delay) }); return id; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(fn) { const id = ++seq; frames.set(id, fn); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    getComputedStyle: () => ({ rowGap: '6', gridAutoRows: '50', gridTemplateColumns: Array(columns).fill('50px').join(' ') }),
    ResizeObserver: class {
      constructor(fn) { this.fn = fn; this.active = true; observers.push(this); }
      observe() {}
      disconnect() { this.active = false; }
    },
    hideTooltip() {}, itemFrameColor: () => '#fff', itemRarityEffectClass: () => '', ancientStarBadgeHTML: () => '',
    document: {
      body: stage,
      getElementById: id => id === 'ui-stage' ? stage : current,
      querySelectorAll: () => [],
      createElement() {
        const el = new Node(), nodes = gridNodes(), confirm = new Node(), panel = new Node();
        panel.inert = true;
        panel.setAttribute('aria-hidden', 'true');
        el.panel = panel;
        el.nodes = nodes; el.confirm = confirm;
        confirm.hidden = confirm.disabled = true;
        nodes.viewport.hidden = true;
        el.querySelector = q => q === '.nfc-res-confirm' ? confirm : q === '.nfc-res-rewards' ? panel : nodes.viewport;
        el.querySelectorAll = () => [{ decode: () => c.decode() }];
        el.showModal = () => { el.open = true; };
        el.close = () => { el.open = false; el.emit('close'); };
        el.remove = () => { if (current === el) current = null; };
        el.getAnimations = () => [{ animationName: 'nfc-chest-charge', currentTime: c.animationTime, get ready() { return c.animationReady(); }, cancel() { el.animationsCancelled = true; } }];
        return el;
      }
    },
    decode: () => Promise.resolve(),
    animationReady: () => Promise.resolve(), animationTime: 0
  };
  c.window = c;
  vm.createContext(c);
  for (const file of ['util', 'strings_data', 'strings', 'data', 'runeword_data', 'chest_data', 'chest', 'ui-chest']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'js', file + '.js'), 'utf8'), c, { filename: file });
  }
  const ui = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
  vm.runInContext(ui.match(/var GEM_TIER_COLORS = \{[\s\S]*?\n\};/)[0], c);
  for (const name of ['itemFrameColor', 'itemRarityEffectClass']) {
    vm.runInContext(ui.match(new RegExp('function ' + name + '\\([^]*?\\n\\}'))[0], c);
  }
  c.gemIconHTML = () => '<img src="gem.png">';
  c.runeStoneSrc = () => 'rune.png';
  c.relicIconHTML = () => '<span class="rl-icon"><img src="relic.png"></span>';
  return {
    c, timers, observers, frames, gridNodes, current: () => current,
    paint() { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn(now)); },
    columns(n) { columns = n; observers.filter(o => o.active).forEach(o => o.fn()); },
    async flush() { for (let i = 0; i < 16; i++) await Promise.resolve(); },
    advance(ms) {
      const until = now + ms;
      while (true) {
        const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > until) break;
        now = next[1].at;
        timers.delete(next[0]); next[1].f();
      }
      now = until;
    }
  };
}

function result(c, n = 40, chestId = c.CHESTS[0].id) {
  return { chestId, opened: 1, rewards: n ? [{ k: 'equip', r: 1, n, items: [{ n, level: 12, ancientCount: 0, icon: 'equipment/icon_chest.png' }] }] : [] };
}
const visible = grid => grid.children.filter(n => !n.classList.contains('is-pending')).map(n => Number(n.getAttribute('data-nfc-index')));

test('預留完整獎勵格版面時不消耗揭示時間，開箱後啟動且重複啟動不重置', () => {
  const h = harness(), { viewport, grid } = h.gridNodes();
  const ctrl = h.c.chestBindResultGrid(viewport, { total: 40, slots: [{ end: 40, html: '<li class="nfc-res-slot">item</li>' }] }, true);
  assert.ok(grid.children.length > 0, '先量好格位和完整高度');
  h.advance(5000);
  assert.deepEqual(visible(grid), []);
  assert.equal(h.timers.size, 0);
  ctrl.start();
  assert.equal(visible(grid).length, 10);
  h.advance(99);
  ctrl.start();
  assert.equal(visible(grid).length, 10);
  h.advance(1);
  assert.equal(visible(grid).length, 20);
  ctrl.disconnect();
  ctrl.start();
  assert.equal(h.timers.size, 0);
});

test('搖晃結束1500ms先出光效，1650ms才出獎勵與確認，Esc及點擊不可提早跳過', async () => {
  const h = harness(), c = h.c;
  c.chestShowResult(result(c, 105));
  const el = h.current();
  el.nodes.viewport.clientHeight = 560; h.columns(10);
  assert.equal(el.confirm.hidden, true);
  assert.deepEqual(visible(el.nodes.grid), []);
  assert.equal(el.panel.inert, true);
  await h.flush();
  assert.equal(el.style['--nfc-shake-time'], '1500ms');
  assert.equal(el.style['--nfc-lid-open-time'], '150ms');
  assert.ok(el.classList.contains('is-opening'));
  h.advance(1499);
  assert.equal(el.classList.contains('has-opening-fx'), false);
  assert.deepEqual(visible(el.nodes.grid), []);
  h.advance(1);
  assert.ok(el.classList.contains('has-opening-fx'));
  assert.ok(el.classList.contains('is-opening'));
  assert.equal(el.confirm.hidden, true);
  assert.deepEqual(visible(el.nodes.grid), []);
  h.advance(149);
  el.emit('cancel'); el.confirm.emit('click'); el.emit('keydown', { key: 'Escape' });
  assert.equal(h.current(), el);
  assert.equal(el.confirm.hidden, true);
  h.advance(1);
  assert.ok(el.classList.contains('is-opened'));
  assert.ok(el.classList.contains('has-opening-fx'));
  assert.equal(el.nodes.viewport.hidden, false);
  assert.equal(el.confirm.hidden, false);
  assert.equal(el.confirm.disabled, false);
  assert.equal(el.confirm.focused, true);
  assert.equal(el.panel.inert, false);
  assert.equal(el.panel.getAttribute('aria-hidden'), 'false');
  assert.deepEqual(visible(el.nodes.grid), Array.from({ length: 10 }, (_, i) => i));
  h.advance(99); assert.equal(visible(el.nodes.grid).length, 10);
  h.advance(1); assert.equal(visible(el.nodes.grid).length, 20);
  h.advance(799); assert.equal(visible(el.nodes.grid).length, 90);
  h.advance(1); assert.equal(visible(el.nodes.grid).length, 100);
  h.advance(99); assert.equal(visible(el.nodes.grid).length, 100);
  h.advance(1); assert.equal(visible(el.nodes.grid).length, 105);
  assert.equal(h.timers.size, 0);
});

test('開箱音效在1500ms掀蓋時攜帶寶箱ID，只觸發一次，關閉取消待播並停止尾音', async () => {
  for (const def of harness().c.CHESTS) {
    const h = harness(), c = h.c, prepared = [], heard = [], stopped = [];
    let current;
    c.UISound = { prepareChestOpening: id => prepared.push(id),
      chestOpened(id, guard) { heard.push(id); current = guard; }, stopChestOpening: id => stopped.push(id) };
    c.chestShowResult(result(c, 1, def.id)); await h.flush();
    const el = h.current();
    assert.deepEqual(prepared, [def.id]); assert.deepEqual(heard, []);
    h.advance(1499); assert.deepEqual(heard, []);
    h.advance(1); assert.deepEqual(heard, [def.id]); assert.equal(current(), true);
    el.emit('animationstart', { animationName: 'nfc-open-sheet' });
    el.emit('animationend', { animationName: 'nfc-chest-charge' });
    h.advance(150); assert.deepEqual(heard, [def.id]);
    el.confirm.emit('click');
    assert.equal(current(), false); assert.deepEqual(stopped, [def.id]);
  }
});

test('實際搖晃仍在執行或暫停時，計時器與重複CSS事件不提前播放開箱音效', async () => {
  for (const state of ['running', 'paused']) {
    const h = harness(), c = h.c, heard = [];
    c.UISound = { prepareChestOpening() {}, chestOpened(id) { heard.push(id); }, stopChestOpening() {} };
    c.chestShowResult(result(c, 1));
    const el = h.current();
    let finish;
    const charge = { animationName: 'nfc-chest-charge', currentTime: 0, playState: state,
      ready: Promise.resolve(), finished: new Promise(resolve => { finish = resolve; }), cancel() {} };
    el.getAnimations = () => [charge];
    await h.flush();
    h.advance(1500); await h.flush(); assert.deepEqual(heard, [], state);
    el.emit('animationstart', { animationName: 'nfc-open-sheet' });
    await h.flush(); assert.deepEqual(heard, [], state);
    charge.currentTime = 1500; charge.playState = 'finished'; finish();
    await h.flush(); assert.deepEqual(heard, [1]);
    el.emit('animationend', { animationName: 'nfc-chest-charge' });
    await h.flush(); assert.deepEqual(heard, [1]);
  }
});

test('搖晃結束前關閉寶箱，晚到的動畫完成不播放音效', async () => {
  const h = harness(), c = h.c, heard = [], stopped = [];
  c.UISound = { prepareChestOpening() {}, chestOpened: id => heard.push(id), stopChestOpening: id => stopped.push(id) };
  c.chestShowResult(result(c, 1));
  const el = h.current();
  let finish;
  const charge = { animationName: 'nfc-chest-charge', currentTime: 0, playState: 'running',
    ready: Promise.resolve(), finished: new Promise(resolve => { finish = resolve; }), cancel() {} };
  el.getAnimations = () => [charge];
  await h.flush(); h.advance(1500); el.close();
  charge.playState = 'finished'; finish(); await h.flush();
  assert.deepEqual(heard, []); assert.deepEqual(stopped, [1]); assert.equal(h.timers.size, 0);
});

test('虛擬格捲動或縮放不會提前顯示尚未揭示的物品，離屏物品仍依全域次序揭示', () => {
  const h = harness(), { viewport, grid } = h.gridNodes();
  const ctrl = h.c.chestBindResultGrid(viewport, { total: 100000, slots: [{ end: 100000, html: '<li class="nfc-res-slot">item</li>' }] });
  assert.ok(grid.children.length <= 40);
  viewport.scrollTop = 5600; viewport.emit('scroll'); h.paint();
  assert.deepEqual(visible(grid), []);
  h.advance(250); assert.deepEqual(visible(grid), []);
  viewport.clientHeight = 336;
  h.columns(7); assert.deepEqual(visible(grid), []);
  viewport.scrollTop = 0; viewport.emit('scroll'); h.paint();
  assert.deepEqual(visible(grid), Array.from({ length: 30 }, (_, i) => i));
  assert.equal(grid.children[30].getAttribute('aria-hidden'), 'true');
  h.advance(49); assert.equal(visible(grid).length, 30);
  h.advance(1); assert.equal(visible(grid).length, 35);
  h.advance(100); assert.equal(visible(grid).length, 42);
  viewport.emit('pointerdown', { pointerType: 'mouse', button: 0, pointerId: 7, clientY: 50 });
  assert.equal(viewport.hasPointerCapture(7), true);
  ctrl.disconnect();
  assert.equal(viewport.hasPointerCapture(7), false);
  assert.equal(h.timers.size, 0);
});

for (const event of ['click', 'cancel', 'keydown', 'close']) {
  test(`${event}中止未播完獎勵、旋轉光效、觀察器及排隊演出，後續開箱重新計時`, async () => {
    const h = harness(), c = h.c;
    c.chestShowResult(result(c)); await h.flush(); h.advance(1650);
    const el = h.current();
    c.chestShowResult(result(c)); assert.equal(c.CHEST_UI.results.length, 1);
    if (event === 'click') el.confirm.emit('click');
    else if (event === 'keydown') el.emit('keydown', { key: 'Escape', repeat: false, isComposing: false });
    else if (event === 'close') el.close();
    else el.emit(event);
    assert.equal(h.current(), null);
    assert.equal(h.timers.size, 0);
    assert.ok(h.observers.every(o => !o.active));
    assert.equal(c.CHEST_UI.results.length, 0);
    assert.equal(el.animationsCancelled, true);
    h.advance(50000); assert.equal(h.current(), null);
    c.chestShowResult(result(c)); await h.flush();
    assert.equal(h.current().confirm.hidden, true);
    h.advance(1650); assert.equal(visible(h.current().nodes.grid).length, 10);
  });
}

test('同一幀捲動合併一次，只替換進出視區的列並保留重疊格；關閉取消待繪影格', () => {
  const h = harness(), { viewport, grid } = h.gridNodes();
  const ctrl = h.c.chestBindResultGrid(viewport, { total: 100000, slots: [{ end: 100000, html: '<li class="nfc-res-slot">item</li>' }] }, true);
  const keep = grid.children[15], writes = grid.writes;
  for (const top of [56, 80, 112]) { viewport.scrollTop = top; viewport.emit('scroll'); }
  assert.equal(h.frames.size, 1);
  assert.equal(grid.children[15], keep);
  h.paint();
  assert.equal(grid.writes, writes);
  assert.equal(grid.children[5], keep);
  assert.equal(grid.children[0].getAttribute('data-nfc-index'), '10');
  assert.equal(grid.children.at(-1).getAttribute('data-nfc-index'), '49');
  viewport.scrollTop = 0; viewport.emit('scroll'); h.paint();
  assert.equal(grid.children[15], keep);
  assert.equal(grid.writes, writes);
  viewport.scrollTop = 200; viewport.emit('scroll');
  ctrl.disconnect();
  assert.equal(h.frames.size, 0);
  h.paint(); assert.equal(grid.children[15], keep);
});

test('十萬個獨立獎勵分組深處跳捲只讀視區及二分搜尋，沒有線性掃過全部分組', () => {
  const h = harness(), { viewport, grid } = h.gridNodes();
  let reads = 0;
  const slots = Array.from({ length: 100000 }, (_, i) => ({
    get end() { reads++; return i + 1; }, html: '<li class="nfc-res-slot">item</li>'
  }));
  const ctrl = h.c.chestBindResultGrid(viewport, { total: 100000, slots }, true);
  reads = 0; viewport.scrollTop = 9000 * 56; viewport.emit('scroll'); h.paint();
  assert.ok(reads < 100, '分組查找不得隨捲動深度增加：' + reads);
  assert.equal(grid.children[0].getAttribute('data-nfc-index'), '89990');
  assert.equal(grid.children.at(-1).getAttribute('data-nfc-index'), '90029');
  ctrl.disconnect();
});

for (const input of ['drag', 'wheel', 'touch', 'key']) {
  test(`玩家${input}略過逐行演出，全部物品立即可見；程式捲動與開箱前操作不提前揭示`, () => {
    const h = harness(), { viewport, grid } = h.gridNodes();
    const ctrl = h.c.chestBindResultGrid(viewport, { total: 100000, slots: [{ end: 100000, html: '<li class="nfc-res-slot">item</li>' }] }, true);
    viewport.emit('wheel', { deltaY: 100 }); assert.deepEqual(visible(grid), []);
    ctrl.start(); h.advance(50); assert.equal(visible(grid).length, 10);
    viewport.emit('wheel', { deltaY: 0 }); assert.equal(h.timers.size, 1);
    viewport.scrollTop = 5600; viewport.emit('scroll'); h.paint();
    assert.deepEqual(visible(grid), []);
    if (input === 'drag') {
      viewport.emit('pointerdown', { pointerType: 'mouse', button: 0, pointerId: 1, clientY: 100 });
      viewport.emit('pointermove', { pointerId: 1, clientY: 90 });
    } else if (input === 'wheel') viewport.emit('wheel', { deltaY: 100 });
    else if (input === 'touch') viewport.emit('touchmove');
    else viewport.emit('keydown', { key: 'PageDown' });
    assert.ok(visible(grid).length > 0);
    assert.equal(visible(grid).length, grid.children.length);
    h.advance(121);
    assert.equal(viewport.classList.contains('is-scrolling'), false);
    assert.equal(h.timers.size, 0);
    h.advance(5000); ctrl.start(); assert.equal(h.timers.size, 0);
    viewport.scrollTop = 0; viewport.emit('scroll'); h.paint();
    assert.equal(visible(grid).length, grid.children.length);
    ctrl.disconnect();
  });
}

function fling(h, viewport, distance, scale = 1) {
  h.c.UiCanvas = { scale };
  viewport.emit('pointerdown', { pointerType: 'mouse', button: 0, pointerId: 3, clientY: 200 });
  h.advance(20);
  viewport.emit('pointermove', { pointerId: 3, clientY: 200 - distance });
  viewport.emit('pointerup', { pointerId: 3 });
}

test('左鍵放開後依速度慣性滑動並逐漸減速，快速拖曳距離較遠，UI縮放不改變螢幕手感', () => {
  function measure(distance, scale) {
    const h = harness(), { viewport } = h.gridNodes();
    const ctrl = h.c.chestBindResultGrid(viewport, { total: 100000, slots: [{ end: 100000, html: '<li class="nfc-res-slot">item</li>' }] });
    viewport.scrollTop = 1000;
    fling(h, viewport, distance, scale);
    const released = viewport.scrollTop, deltas = [];
    let previous = released;
    for (let i = 0; i < 180 && h.frames.size; i++) {
      h.advance(16); h.paint();
      deltas.push(viewport.scrollTop - previous); previous = viewport.scrollTop;
    }
    assert.ok(deltas[0] > 0, '放開後繼續滑動');
    assert.ok(deltas.every((d, i) => i === 0 || d < deltas[i - 1]), '速度持續降低');
    assert.equal(h.frames.size, 0);
    assert.equal(viewport.hasPointerCapture(3), false);
    const travelled = (viewport.scrollTop - released) * scale;
    ctrl.disconnect(); return travelled;
  }
  const slow = measure(10, 1), fast = measure(40, 1), scaled = measure(40, .5);
  assert.ok(fast > slow * 3);
  assert.ok(Math.abs(fast - scaled) < 5, '相同螢幕速度的慣性距離保持');
});

test('慣性遇到頂底停止；靜止再放開、取消拖曳、重新按下、滾輪與關閉不殘留滑動', () => {
  for (const action of ['top', 'bottom', 'stale', 'cancel', 'press', 'wheel', 'close']) {
    const h = harness(), { viewport } = h.gridNodes();
    const ctrl = h.c.chestBindResultGrid(viewport, { total: 100000, slots: [{ end: 100000, html: '<li class="nfc-res-slot">item</li>' }] });
    viewport.scrollTop = action === 'top' ? 10 : action === 'bottom' ? 55880 : 1000;
    if (action === 'stale' || action === 'cancel') {
      viewport.emit('pointerdown', { pointerType: 'mouse', button: 0, pointerId: 3, clientY: 200 });
      h.advance(20); viewport.emit('pointermove', { pointerId: 3, clientY: 100 });
      if (action === 'stale') h.advance(100);
      else viewport.emit('pointercancel');
      viewport.emit('pointerup', { pointerId: 3 });
    } else {
      fling(h, viewport, action === 'top' ? -40 : 40);
      if (action === 'press') viewport.emit('pointerdown', { pointerType: 'mouse', button: 0, pointerId: 4, clientY: 100 });
      if (action === 'wheel') viewport.emit('wheel', { deltaY: 100 });
      if (action === 'close') ctrl.disconnect();
    }
    const released = viewport.scrollTop;
    h.advance(16); h.paint();
    assert.equal(h.frames.size, 0, action + '停止慣性');
    if (action === 'top') assert.equal(viewport.scrollTop, 0);
    else if (action === 'bottom') assert.equal(viewport.scrollTop, 55888);
    else assert.equal(viewport.scrollTop, released, action + '不再移動');
    ctrl.disconnect(); assert.equal(h.timers.size, 0);
  }
});

test('冷圖解碼前不耗用開箱時長，解碼失敗仍可完成，外部提前關閉不殘留計時', async () => {
  const h = harness(), c = h.c;
  let complete;
  c.decode = () => new Promise(r => { complete = r; });
  c.chestShowResult(result(c)); h.advance(10000);
  assert.equal(h.timers.size, 0);
  complete(); await h.flush();
  h.advance(1649); assert.equal(h.current().confirm.hidden, true);
  h.current().close(); assert.equal(h.timers.size, 0);
  c.decode = () => Promise.reject(new Error('missing image'));
  c.chestShowResult(result(c, 0)); await h.flush(); h.advance(1650);
  assert.equal(h.current().confirm.hidden, false);
  assert.ok(h.current().classList.contains('is-art-fallback'));
  h.current().close();
  c.decode = () => new Promise(r => { complete = r; });
  c.chestShowResult(result(c)); h.current().close(); complete(); await h.flush();
  assert.equal(h.timers.size, 0); assert.equal(h.current(), null);
});

test('CSS首幀尚未起播不消耗倒數，提前關閉／取消ready後不殘留光效計時', async () => {
  const h = harness(), c = h.c;
  let begin;
  c.animationReady = () => new Promise(resolve => { begin = resolve; });
  c.chestShowResult(result(c)); await h.flush();
  const el = h.current();
  h.advance(300);
  assert.equal(h.timers.size, 0);
  assert.equal(el.classList.contains('has-opening-fx'), false);
  assert.equal(el.confirm.hidden, true);
  begin(); await h.flush();
  h.advance(1499); assert.equal(el.classList.contains('has-opening-fx'), false);
  h.advance(1); assert.equal(el.classList.contains('has-opening-fx'), true);
  h.advance(149); assert.equal(el.confirm.hidden, true);
  h.advance(1); assert.equal(el.confirm.hidden, false);
  el.confirm.emit('click');
  c.chestShowResult(result(c)); await h.flush();
  const complete = begin;
  h.current().close(); complete(); await h.flush();
  assert.equal(h.timers.size, 0); assert.equal(h.current(), null);
  c.animationReady = () => Promise.reject(new Error('animation cancelled'));
  c.chestShowResult(result(c)); await h.flush(); h.advance(1650);
  assert.equal(h.current().confirm.hidden, false);
  h.current().close();
});

test('CSS ready回呼延遲時扣除已播放時間，掀蓋起播事件保證光效先可見', async () => {
  const h = harness(), c = h.c;
  c.animationTime = 20;
  c.chestShowResult(result(c)); await h.flush();
  const el = h.current();
  h.advance(1479); assert.equal(el.classList.contains('has-opening-fx'), false);
  h.advance(1); assert.equal(el.classList.contains('has-opening-fx'), true);
  h.advance(149); assert.equal(el.confirm.hidden, true);
  h.advance(1); assert.equal(el.confirm.hidden, false);
  el.close();
  c.animationTime = 0;
  c.chestShowResult(result(c)); await h.flush();
  const next = h.current();
  next.emit('animationstart', { animationName: 'nfc-chest-charge' });
  assert.equal(next.classList.contains('has-opening-fx'), false);
  next.emit('animationstart', { animationName: 'nfc-open-sheet' });
  assert.equal(next.classList.contains('has-opening-fx'), true);
  assert.equal(next.confirm.hidden, true);
  next.close(); assert.equal(h.timers.size, 0);
});

test('五種品質依配置選擇色系與箱圖，空獎勵仍有確認，所有格完成後停止計時', async () => {
  const h = harness(), c = h.c;
  for (const def of c.CHESTS) {
    c.chestShowResult(result(c, 0, def.id));
    assert.equal(h.current().className, 'nfc-result q-' + def.quality);
    assert.ok(h.current().innerHTML.includes('images/chests/' + c.CHEST_ART_FILES[def.quality] + '.webp'));
    await h.flush(); h.advance(1650);
    assert.equal(h.current().nodes.viewport.hidden, true);
    assert.equal(h.current().confirm.disabled, false);
    assert.equal(h.timers.size, 0);
    h.current().confirm.emit('click');
  }
  c.chestShowResult(result(c, 2)); await h.flush(); h.advance(1650);
  assert.deepEqual(visible(h.current().nodes.grid), [0, 1]);
  assert.equal(h.timers.size, 0);
});

test('CSS上移或開蓋比倒數晚結束時，物品與確認等實際抵達才顯示，等待期間關閉不復活', async () => {
  for (const kind of ['top', 'scale', 'nfc-open-sheet']) {
    const h = harness(), c = h.c;
    c.chestShowResult(result(c)); await h.flush();
    const el = h.current(), original = el.getAnimations;
    let finish;
    const animation = { playState: 'running', finished: new Promise(resolve => { finish = resolve; }),
      transitionProperty: kind === 'nfc-open-sheet' ? undefined : kind,
      animationName: kind === 'nfc-open-sheet' ? kind : undefined, cancel() { finish(); } };
    el.getAnimations = () => [...original(), animation];
    h.advance(1650);
    assert.equal(el.classList.contains('is-opened'), false);
    assert.equal(el.confirm.hidden, true);
    assert.deepEqual(visible(el.nodes.grid), []);
    h.advance(100);
    animation.playState = 'finished'; finish(); await h.flush();
    assert.ok(el.classList.contains('is-opened'));
    assert.equal(visible(el.nodes.grid).length, 10);
    h.advance(100); assert.equal(visible(el.nodes.grid).length, 20);
    el.close();
  }
  const h = harness(), c = h.c;
  c.chestShowResult(result(c)); await h.flush();
  const el = h.current(), original = el.getAnimations;
  let finish;
  const arriving = { playState: 'running', transitionProperty: 'top',
    finished: new Promise(resolve => { finish = resolve; }), cancel() { finish(); } };
  el.getAnimations = () => [...original(), arriving];
  h.advance(1650); el.close(); await h.flush();
  assert.equal(h.current(), null);
  assert.equal(h.timers.size, 0);
  assert.ok(h.observers.every(o => !o.active));
});

test('品質光效共用卡片顏色，由提前光效狀態持續旋轉，系統減少動態只略過物品彈跳', () => {
  const css = fs.readFileSync(path.join(root, 'css/chest.css'), 'utf8');
  for (const quality of ['rare', 'epic', 'legendary', 'mythic']) {
    assert.match(css, new RegExp('\\.nfc-card\\.q-' + quality + ', \\.nfc-result\\.q-' + quality + ' \\{ --q:'));
  }
  assert.match(css, /\.has-opening-fx \.nfc-res-halo \{ animation: nfc-light-spin 24s linear infinite/);
  assert.match(css, /\.has-opening-fx \.nfc-res-rays \{ animation: nfc-light-spin 18s linear infinite reverse/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.doesNotMatch(reduced, /nfc-res-(?:chest|sheet|inner|halo|rays|fx|art|quality-fx)/);
  assert.match(css, /\.nfc-res-slot\.is-pending \{ visibility: hidden/);
});

test('五品質使用25幀透明立體開箱圖集，保留首幀、末幀及相同演出時鐘', () => {
  const crypto = require('node:crypto');
  const directory = path.join(root, 'images/chests/opening');
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json')));
  assert.equal(manifest.frames, 25);
  assert.equal(manifest.columns, 5);
  assert.equal(manifest.frameSize, 320);
  assert.equal(manifest.version, 3);
  assert.deepEqual(Object.keys(manifest.files).sort(), ['bronze.webp','epic.webp','fine.webp','legendary.webp','mythic.webp']);
  for (const [name, sha] of Object.entries(manifest.files)) {
    const geometry=manifest.geometry[path.basename(name,'.webp')];
    assert.ok(geometry.minShellThickness>.04, name+' positive solid thickness');
    assert.ok(geometry.liningRecessDepth>.3, name+' recessed curved cavity');
    assert.equal(geometry.edgeWalls, 4);
    assert.ok(geometry.innerSurfaceVertices>400, name+' curved lining, not a quad');
    assert.equal(geometry.opaqueTexturedEndCaps, 2, name+' complete painted end caps');
    assert.equal(geometry.slopedCavityWalls, 4, name+' visibly sloped cavity walls');
    assert.ok(geometry.recessedCenterWidth/geometry.mouthWidth<.75, name+' narrower recessed lining');
    assert.equal(geometry.mouthRimFaces, 4);
    assert.equal(geometry.cornerHighlights, 4);
    assert.ok(geometry.exposedRoofPixels>15, name+' outer roof remains in view');
    assert.ok(geometry.capSourceAlphaMin>.95, name+' UVs sample opaque painted pixels');
    assert.equal(geometry.endDegrees, 60);
    assert.equal(geometry.seamRails, 0, name+' no duplicate rods crossing the painted lock');
    const bytes = fs.readFileSync(path.join(directory, name));
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), sha, name);
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
    let found = false;
    for (let offset = 12; offset + 8 < bytes.length;) {
      const kind = bytes.toString('ascii', offset, offset + 4), size = bytes.readUInt32LE(offset + 4);
      if (kind === 'VP8L') {
        assert.equal(bytes[offset+8], 0x2f);
        const bits = bytes.readUInt32LE(offset+9);
        assert.equal((bits & 0x3fff)+1, 1600, name+' width');
        assert.equal(((bits >>> 14) & 0x3fff)+1, 1600, name+' height');
        found = true; break;
      }
      offset += 8 + size + (size % 2);
    }
    assert.ok(found, name+' lossless WebP');
  }
  const css = fs.readFileSync(path.join(root, 'css/chest.css'), 'utf8');
  assert.match(css, /nfc-open-sheet var\(--nfc-lid-open-time\) steps\(1, end\) var\(--nfc-shake-time\) both/);
  assert.match(css, /0\.000000% \{ transform: translate\(0, 0\)/);
  assert.match(css, /100\.000000% \{ transform: translate\(-80%, -80%\)/);
  assert.match(css, /\.is-opened \.nfc-res-sheet \{ transform: translate\(-80%, -80%\)/);
  assert.doesNotMatch(css, /nfc-res-lid|rotateX\(/);
});

test('中央大箱強烈抖動1.5秒，歸位後用同一0.15秒開蓋時鐘縮小上移，光暈獨立保留完整範圍', () => {
  const h=harness();
  const css=fs.readFileSync(path.join(root,'css/chest.css'),'utf8');
  assert.equal(h.c.CHEST_SHAKE_MS,1500);
  assert.equal(h.c.CHEST_LID_OPEN_MS,150);
  assert.equal(h.c.CHEST_OPENING_MS,1650);
  assert.match(css,/nfc-chest-charge var\(--nfc-shake-time\) ease-in-out both/);
  assert.match(css,/nfc-open-sheet var\(--nfc-lid-open-time\) steps\(1, end\) var\(--nfc-shake-time\) both/);
  const sheet=css.slice(css.indexOf('@keyframes nfc-open-sheet'),css.indexOf('@keyframes nfc-inner-opening'));
  const points=[...sheet.matchAll(/([\d.]+)% \{ transform: translate\(/g)].map(m=>Number(m[1]));
  assert.equal(points.length,25);
  assert.equal(points[0],0);
  assert.equal(points.at(-1),100);
  assert.ok(points.every((p,i)=>Math.abs(p-i*100/24)<.00001));
  const shake=css.slice(css.indexOf('@keyframes nfc-chest-charge'),css.indexOf('@keyframes nfc-open-sheet'));
  assert.match(shake,/0\.000000%, 100% \{ transform: translate\(0, 0\) rotate\(0\)/);
  const rotations=[...shake.matchAll(/rotate\((-?[\d.]+)deg\)/g)].map(m=>Math.abs(Number(m[1])));
  const moves=[...shake.matchAll(/translate\((-?[\d.]+)px, (-?[\d.]+)px\)/g)];
  assert.ok(rotations.length>=16);
  assert.equal(Math.max(...rotations),10.53);
  assert.equal(Math.max(...moves.map(m=>Math.abs(Number(m[1])))),13.41);
  assert.equal(Math.max(...moves.map(m=>Math.abs(Number(m[2])))),2.1);
  const art=css.slice(css.indexOf('.nfc-res-art {'),css.indexOf('.nfc-res-chest {'));
  assert.match(art,/left: 50%;[\s\S]*top: 50%/);
  assert.match(art,/transform: translate\(-50%, -50%\);/);
  assert.match(art,/transition: top var\(--nfc-lid-open-time\)/);
  assert.match(art,/\.has-opening-fx \.nfc-res-art \{[\s\S]*top: var\(--nfc-dock-top\)/);
  assert.match(css,/\.nfc-res-chest \{[^}]*scale: 2\.2;[^}]*transition: scale var\(--nfc-lid-open-time\)/);
  assert.match(css,/\.has-opening-fx \.nfc-res-chest \{ scale: var\(--nfc-dock-scale\); \}/);
  assert.match(css,/--nfc-dock-top: calc\(12px \+ var\(--nfc-fx-size\) \/ 2\)/);
  assert.match(css,/max-height: calc\(10 \* var\(--nfc-slot\) \+ 9 \* var\(--nfc-gap\)/);
  assert.match(css,/\.has-opening-fx \.nfc-res-fx \{ opacity: 1; \}/);
});

test('每種資源與遺物都有獨立旋轉光框，寶石和符文沿用自身階級色', () => {
  const {c}=harness();
  for (const k of ['gold','scrap','essence','ancientEssence','dust','soulOrigin','invitation','skillXp','xp','relic']) {
    const reward={k,n:5,id:1};
    const rows=c.chestResultSlots([reward]);
    assert.equal(rows.total,1);
    assert.match(rows.slots[0].html,/nfc-res-quality-fx/);
    assert.match(rows.slots[0].html,/×5/);
    assert.ok(rows.slots[0].html.includes('--nfc-rarity:'+c.CHEST_RESOURCE_FRAME_COLORS[k]));
    if(k==='relic')assert.match(rows.slots[0].html,/is-relic[\s\S]*rl-icon/);
  }
  for (let lv=1;lv<=10;lv++) {
    const html=c.chestResultSlots([{k:'gem',lv,type:'ruby',n:1}]).slots[0].html;
    assert.ok(html.includes('--nfc-rarity:'+c.GEM_TIER_COLORS[lv]));
    assert.match(html,/nfc-res-quality-fx/);
  }
  for (const rune of c.RUNES) {
    const html=c.chestResultSlots([{k:'rune',id:rune.id,n:1}]).slots[0].html;
    assert.ok(html.includes('--nfc-rarity:'+rune.color));
    assert.match(html,/nfc-res-quality-fx/);
  }
});

test('神話以上六種裝備品質加光框且保留原造型，物品數量與輸入順序保持', () => {
  const {c}=harness();
  const rewards=c.RARITIES.map((r,i)=>({k:'equip',r:i,n:2,items:[{n:2,level:12,ancientCount:1,icon:'equipment/icon_chest.png'}]}));
  const before=JSON.stringify(rewards), result=c.chestResultSlots(rewards);
  assert.equal(result.total,24);
  result.slots.forEach((slot,i)=>{
    const rarity=i, html=slot.html;
    assert.equal(html.includes('nfc-res-quality-fx'),rarity>=6);
    assert.ok(html.includes('--nfc-rarity:'+c.itemFrameColor(rarity)));
    assert.ok(html.includes(c.itemRarityEffectClass(rarity)));
    assert.match(html,/nfc-res-badges/);
    assert.equal(slot.end,(i+1)*2);
  });
  assert.equal(JSON.stringify(rewards),before);
});

test('結果格依單箱的混合掉落順序，重複金幣／材料／寶石／符文不合併或按種類重排', () => {
  const {c}=harness();
  const one = [{k:'gold',n:100},{k:'gem',type:'ruby',lv:3,n:1},{k:'scrap',n:5},{k:'rune',id:c.RUNES[0].id,n:1},{k:'relic',id:1,n:1}];
  const rewards=[...one,...one].map((rw,i)=>({...rw,opening:Math.floor(i/one.length)}));
  const before=JSON.stringify(rewards), result=c.chestResultSlots(rewards);
  assert.equal(result.total,10);
  result.slots.forEach((slot,i)=>{
    assert.equal(slot.end,i+1);
    assert.ok(slot.html.includes(c.chestRewardName(rewards[i])));
    if(rewards[i].k==='gold')assert.match(slot.html,/×100/);
  });
  assert.equal(JSON.stringify(rewards),before);
});

test('9999 箱只為可見位置製作格子，深捲保持原數量及箱序，Bridge 可還原獨立明細', async () => {
  const h = harness(), { c } = h;
  const rewards = Array.from({ length: 9999 }, (_, opening) => [
    { k: 'gold', n: 5000000000 + opening, opening },
    { k: 'equip', r: 6, n: 1, items: [{ icon: 'equipment/x.png', level: 250, ancientCount: opening % 2, n: 1 }], opening },
    { k: 'gem', type: 'ruby', lv: 3, n: 1, opening },
    { k: 'rune', id: c.RUNES[0].id, n: 1, opening },
    { k: 'relic', id: 7, n: 1, opening }
  ]).flat();
  const pack = c.chestPackResult({ rewards });
  assert.equal(pack.templates.length, 6);
  const received = structuredClone(pack, { transfer: [pack.codes.buffer, pack.openings.buffer, pack.amounts.buffer] });
  assert.equal(pack.codes.byteLength, 0);
  const result = { chestId: c.CHESTS[0].id, opened: 9999, rewardPack: received };
  c.chestUnpackResult(result);
  const original = c.chestSlotHTML;
  const built = [];
  c.chestSlotHTML = (rw, item) => { built.push(rw); return original(rw, item); };
  c.chestShowResult(result);
  await h.flush();
  assert.ok(c.chestResultPacks.has(result));
  assert.ok(built.length > 0 && built.length <= 40);
  const { viewport, grid } = h.gridNodes();
  const ctrl = c.chestBindResultGrid(viewport, { pack: received, total: received.codes.length });
  built.length = 0;
  viewport.scrollTop = 28000; viewport.emit('scroll'); h.paint();
  const index = Number(grid.children[0].getAttribute('data-nfc-index'));
  assert.ok(index > 4000);
  assert.ok(built.length > 0 && built.length <= 40);
  assert.deepEqual(JSON.parse(JSON.stringify(built)), rewards.slice(index, index + built.length));
  ctrl.disconnect();
  const all = result.rewards;
  assert.deepEqual(JSON.parse(JSON.stringify(all)), rewards);
  assert.equal(result.rewards, all);
  all[1].items[0].level = 1;
  assert.equal(all[11].items[0].level, 250);
});

test('全開的相鄰相同圖示共用模板，虛擬格仍逐箱顯示原數量且可深捲', () => {
  const h=harness(), {viewport,grid}=h.gridNodes();
  const result=h.c.chestResultSlots(Array.from({length:9999},(_,opening)=>({k:'gold',n:100,opening})));
  assert.equal(result.total,9999);
  assert.equal(result.slots.length,1);
  assert.match(result.slots[0].html,/×100/);
  assert.doesNotMatch(result.slots[0].html,/999,900/);
  const ctrl=h.c.chestBindResultGrid(viewport,result);
  viewport.scrollTop=28000;viewport.emit('scroll');h.paint();
  assert.ok(grid.children.length<=40);
  assert.ok(Number(grid.children[0].getAttribute('data-nfc-index'))>4000);
  assert.equal((grid.innerHTML.match(/<b aria-hidden="true">×100<\/b>/g)||[]).length,grid.children.length);
  assert.doesNotMatch(grid.innerHTML,/999,900/);
  ctrl.disconnect();
});

for (const ms of [1499,1500,1575]) {
  test(`外部在${ms}ms關閉會清掉提前光效與開蓋計時，下一次開箱重置`, async () => {
    const h=harness(), c=h.c;
    c.chestShowResult(result(c)); await h.flush(); h.advance(ms);
    const el=h.current();
    assert.equal(el.classList.contains('has-opening-fx'),ms>=1500);
    el.close();
    assert.equal(h.timers.size,0);
    assert.ok(h.observers.every(o=>!o.active));
    h.advance(10000); assert.equal(h.current(),null);
    c.chestShowResult(result(c)); await h.flush();
    const next=h.current();
    h.advance(1499); assert.equal(next.classList.contains('has-opening-fx'),false);
    h.advance(1); assert.equal(next.classList.contains('has-opening-fx'),true);
    assert.equal(next.confirm.hidden,true);
    h.advance(150); assert.equal(next.confirm.hidden,false);
    next.confirm.emit('click'); assert.equal(h.timers.size,0);
  });
}
