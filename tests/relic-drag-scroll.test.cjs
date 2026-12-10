'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

function mount(scale = 1) {
  const listeners = {}, windowListeners = {}, classes = new Set(), captures = new Set(), frames = new Map();
  let frameId = 0, scrollWrites = 0;
  const list = {
    scrollTop: 100, scrollLeft: 50, scrollHeight: 1200, clientHeight: 300,
    scrollWidth: 700, clientWidth: 400, clientLeft: 1, clientTop: 1,
    classList: { add: x => classes.add(x), remove: x => classes.delete(x) },
    addEventListener(type, fn, capture) { (listeners[type] ||= []).push({ fn, capture: capture === true }); },
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    scrollTo(left, top) { scrollWrites++; this.scrollLeft = left; this.scrollTop = top; },
    setPointerCapture: id => captures.add(id), hasPointerCapture: id => captures.has(id),
    releasePointerCapture(id) { captures.delete(id); emit('lostpointercapture', { pointerId: id }); }
  };
  let hidden = 0, sent = 0;
  const player = { relics: { 1: { lv: 1, n: 20 } } };
  const c = { console, UI: { tab: 'relics' }, document: { hidden: false },
    $id: id => id === 'relic-list' ? list : null, UiCanvas: { scale }, esc: String,
    addEventListener: (name, fn) => { windowListeners[name] = fn; },
    requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
    peekUiPanelData: () => ({ player }), hideTooltip: () => { hidden++; },
    makeUpgradeSuccessFeedback: () => () => {},
    sendGemUiCommand: () => { sent++; return Promise.resolve(null); }
  };
  c.window = c; vm.createContext(c);
  for (const f of ['strings_data', 'strings', 'relic_data', 'relic', 'ui-relic']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'js', f + '.js'), 'utf8'), c);
  }
  c.renderRelics = () => {}; c.bindRelicUi();
  const button = { disabled: false, getAttribute: () => '1' };
  const select = { closest: selector => selector === '[data-relic-select]' ? button : null };
  const upgrade = { closest: selector => selector === '[data-relic-up]' ? button : null };
  function emit(type, values = {}) {
    const e = { pointerType: 'mouse', pointerId: 1, button: 0, buttons: 1,
      clientX: 150, clientY: 150, detail: 1, target: select,
      preventDefault() { this.defaultPrevented = true; },
      stopImmediatePropagation() { this.stopped = true; }, ...values };
    for (const item of (listeners[type] || []).slice().sort((a, b) => Number(b.capture) - Number(a.capture))) {
      item.fn(e); if (e.stopped) break;
    }
    return e;
  }
  return { c, list, classes, captures, emit, select, upgrade, windowListeners,
    hidden: () => hidden, sent: () => sent, frames, scrollWrites: () => scrollWrites,
    paint() { for (const [id, fn] of frames) { frames.delete(id); fn(); } } };
}

test('左鍵在卡片上拖曳上下／水平捲動，UI縮放維持相同螢幕手感', () => {
  for (const scale of [1, 0.5]) {
    const s = mount(scale);
    s.emit('pointerdown', { clientX: 100, clientY: 100 });
    const move = s.emit('pointermove', { clientX: 70, clientY: 60 });
    s.paint();
    assert.equal(s.list.scrollTop, 100 + 40 / scale);
    assert.equal(s.list.scrollLeft, 50 + 30 / scale);
    assert.equal(move.defaultPrevented, true);
    assert.ok(s.classes.has('is-dragging')); assert.ok(s.hidden() > 0);
    s.emit('pointerup');
    assert.equal(s.captures.size, 0); assert.equal(s.classes.size, 0);
  }
});

test('同一幀只寫入最後一個拖曳位置，放開前保留尚未畫出的位移', () => {
  const s = mount();
  s.emit('pointerdown');
  for (let y = 140; y >= 100; y -= 10) s.emit('pointermove', { clientY: y });
  assert.equal(s.list.scrollTop, 100);
  assert.equal(s.frames.size, 1);
  s.paint();
  assert.equal(s.scrollWrites(), 1);
  assert.equal(s.list.scrollTop, 150);
  s.emit('pointermove', { clientY: 80 });
  s.emit('pointerup');
  assert.equal(s.list.scrollTop, 170);
  assert.equal(s.scrollWrites(), 2);
  assert.equal(s.frames.size, 0);
});

test('微動保留點擊；拖完不選卡、不升級，下一次正常點擊與鍵盤保持', async () => {
  const s = mount();
  s.emit('pointerdown'); s.emit('pointermove', { clientY: 148 }); s.emit('pointerup');
  s.emit('click'); assert.equal(s.c._relicUiSelected, 1);
  s.emit('pointerdown'); s.emit('pointermove', { clientY: 100 }); s.emit('pointerup');
  assert.equal(s.emit('click').stopped, true); assert.equal(s.c._relicUiSelected, 1);
  s.emit('pointerdown', { target: s.upgrade });
  s.emit('pointermove', { target: s.upgrade, clientY: 100 }); s.emit('pointerup');
  s.emit('click', { target: s.upgrade }); assert.equal(s.sent(), 0);
  s.emit('click', { detail: 0 }); assert.equal(s.c._relicUiSelected, 0, '鍵盤啟動不被誤擋');
  s.emit('pointerdown', { target: s.upgrade }); s.emit('pointerup', { target: s.upgrade });
  s.emit('click', { target: s.upgrade }); assert.equal(s.sent(), 1);
  await new Promise(setImmediate);
});

test('拖曳限制在清單邊界，取消／失焦／失去捕捉皆釋放', () => {
  for (const end of ['pointercancel', 'lostpointercapture', 'blur', 'releasedButtons']) {
    const s = mount();
    s.emit('pointerdown'); s.emit('pointermove', { clientY: -5000, clientX: -5000 });
    s.paint();
    assert.equal(s.list.scrollTop, 900); assert.equal(s.list.scrollLeft, 300);
    if (end === 'blur') s.windowListeners.blur();
    else if (end === 'releasedButtons') s.emit('pointermove', { buttons: 0 });
    else s.emit(end);
    const top = s.list.scrollTop;
    s.emit('pointermove', { clientY: 5000 });
    assert.equal(s.list.scrollTop, top); assert.equal(s.classes.size, 0); assert.equal(s.captures.size, 0);
  }
  const s = mount(); s.emit('pointerdown'); s.emit('pointermove', { clientX: 5000, clientY: 5000 });
  s.paint();
  assert.equal(s.list.scrollTop, 0); assert.equal(s.list.scrollLeft, 0);
});

test('觸控／右鍵／中鍵、原生捲軸與無溢出清單不被左鍵拖曳攔截', () => {
  for (const args of [{ pointerType: 'touch' }, { button: 1 }, { button: 2 }, { clientX: 405 }]) {
    const s = mount(); s.emit('pointerdown', args); s.emit('pointermove', { clientY: 50 });
    assert.equal(s.list.scrollTop, 100); assert.equal(s.captures.size, 0);
  }
  const s = mount(); s.list.scrollHeight = 300; s.list.scrollWidth = 400;
  s.emit('pointerdown'); s.emit('pointermove', { clientY: 50 });
  assert.equal(s.list.scrollTop, 100); assert.equal(s.emit('click').stopped, undefined);
});

test('綠點只在已擁有、未滿級、足夠件數且非升級等待中的遺物出現', () => {
  const s = mount(), r = s.c.RELICS[0];
  const html = entry => s.c.relicCardHTML(r, { 1: entry });
  assert.doesNotMatch(html({ lv: 0, n: 99 }), /rl-ready-dot/);
  assert.doesNotMatch(html({ lv: 1, n: 0 }), /rl-ready-dot/);
  assert.match(html({ lv: 1, n: 1 }), /rl-ready-dot" aria-hidden="true"/);
  s.c._relicUiBusy[1] = true;
  assert.doesNotMatch(html({ lv: 1, n: 1 }), /rl-ready-dot/);
  delete s.c._relicUiBusy[1];
  assert.doesNotMatch(html({ lv: 50, n: 99 }), /rl-ready-dot/);
  assert.doesNotMatch(html({ lv: 2, n: 0 }), /rl-ready-dot/, '升級扣件後立即收起');
  assert.match(html({ lv: 2, n: 99 }), /rl-ready-dot/, '仍夠下一級時繼續提示');
});
