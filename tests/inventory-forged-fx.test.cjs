'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('背包神鑄流光改由單一 canvas 繪製，格子內不再有流光節點', () => {
  const ui = read('js/ui.js');
  const start = ui.indexOf('function itemCellHTML');
  const body = ui.slice(start, ui.indexOf('\nfunction ', start + 10));
  assert.ok(body.includes("' item-forged'"), '神鑄格需帶 item-forged 類別');
  assert.ok(!body.includes('itemForgedFrameHTML'), '背包格不得再產生流光 span');
  assert.ok(!read('css/style.css').includes('item-forged-lite'), '舊的精簡流光樣式已移除');
});

test('格線有變更才通知畫布重測，並保留畫布的節點位置', () => {
  const ui = read('js/ui.js');
  const overlay = { nextElementSibling: null };
  const original = { _cellKey: 'a', _cellHtml: 'a', nextElementSibling: overlay };
  let invalidations = 0;
  const box = {
    id: 'inventory-grid', firstElementChild: original,
    removeChild(node) { assert.strictEqual(node, original); this.firstElementChild = overlay; },
    insertBefore(node, cursor) { assert.strictEqual(cursor, overlay); this.firstElementChild = node; node.nextElementSibling = cursor; }
  };
  const c = vm.createContext({
    ForgedFx: { canvasFor: () => overlay, invalidate() { invalidations++; } },
    supportsIncrementalCells: () => true,
    itemCellNodeFromHtml: html => ({ _cellHtml: html })
  });
  vm.runInContext(ui.slice(ui.indexOf('function syncItemGridCells('), ui.indexOf('// 只映射顯示外觀')), c);
  c.syncItemGridCells(box, ['a'], ['a']);
  assert.strictEqual(box.firstElementChild, original);
  assert.strictEqual(original.nextElementSibling, overlay);
  assert.strictEqual(invalidations, 0);
  c.syncItemGridCells(box, ['b'], ['b']);
  assert.strictEqual(box.firstElementChild._cellKey, 'b');
  assert.strictEqual(box.firstElementChild.nextElementSibling, overlay);
  assert.strictEqual(invalidations, 1);
  assert.ok(read('index.html').includes('js/ui-forged-fx.js'));
});

test('ForgedFx：旋轉影格逐格不同、減少動態效果時不跑迴圈', () => {
  const src = read('js/ui-forged-fx.js');
  assert.ok(/FRAMES\s*=\s*96/.test(src));
  assert.ok(src.includes("prefers-reduced-motion: reduce"));
  assert.ok(src.includes('document.hidden'), '分頁隱藏時停止迴圈');
  assert.ok(src.includes('IntersectionObserver'));
});

test('ForgedFx 可在無 DOM 環境載入而不報錯，invalidate 對空節點安全', () => {
  const c = vm.createContext({ window: { requestAnimationFrame: () => 1 } });
  vm.runInContext(read('js/ui-forged-fx.js'), c);
  const fx = c.ForgedFx;
  assert.strictEqual(fx.FRAMES, 96);
  assert.doesNotThrow(() => fx.invalidate(null));
  assert.doesNotThrow(() => fx.invalidate({ querySelector: () => null }));
  assert.strictEqual(fx.canvasFor({}), null);
});

test('流光分幀建立圖集，只畫捲動視窗內的格子，離開畫面即停止更新', () => {
  const frames = [], draws = [], events = {}, media = { matches: false };
  let measures = 0, sizeWrites = 0, gradients = 0, observe;
  const cells = Array.from({ length: 17 }, (_, i) => ({
    offsetTop: i * 64, offsetLeft: 0, offsetWidth: 58, offsetHeight: 58,
    classList: { contains: name => i === 3 && name === 'dimmed' },
    style: { getPropertyValue: () => '#abcd00' }, getAttribute: () => String(i)
  }));
  const ctx = {
    save() {}, beginPath() {}, rect() {}, clip() {}, fillRect() {}, restore() {},
    createConicGradient() { gradients++; return { addColorStop() {} }; },
    clearRect() { draws.length = 0; }, drawImage(...args) { draws.push(args); }
  };
  const c = vm.createContext({
    window: { devicePixelRatio: 2, matchMedia: () => media, requestAnimationFrame: fn => frames.push(fn) },
    document: {
      addEventListener() {},
      createElement() {
        const canvas = { style: {}, setAttribute() {}, getContext: () => ctx };
        let height = 150;
        Object.defineProperty(canvas, 'height', { get: () => height, set(v) { height = v; if (canvas.className) sizeWrites++; } });
        return canvas;
      }
    },
    IntersectionObserver: function (notify) { observe = notify; this.observe = () => {}; }
  });
  const box = {
    isConnected: true, scrollTop: 0, clientWidth: 100, clientHeight: 128, offsetWidth: 100,
    getBoundingClientRect: () => ({ width: 100 }),
    querySelector: () => cells[0], querySelectorAll() { measures++; return cells; },
    appendChild(canvas) { canvas.parentNode = this; }, addEventListener(name, handler) { events[name] = handler; }
  };
  vm.runInContext(read('js/ui-forged-fx.js'), c);
  c.ForgedFx.invalidate(box);
  frames.shift()(0);
  assert.equal(gradients, 8);
  const overlay = c.ForgedFx.canvasFor(box);
  assert.strictEqual(overlay.height, 256);
  assert.deepStrictEqual(draws.map(args => args[6]), [0, 128]);
  box.scrollTop = 130;
  events.scroll();
  frames.shift()(10); // 同一張動畫影格，捲動仍須重畫及更新位置。
  assert.strictEqual(overlay.style.top, '130px');
  assert.deepStrictEqual(draws.map(args => args[6]), [-4, 252]);
  assert.strictEqual(measures, 1);
  assert.strictEqual(sizeWrites, 1);
  const gradientCount = gradients;
  observe([{ isIntersecting: false }]);
  frames.shift()(50);
  c.ForgedFx.invalidate(box);
  assert.strictEqual(frames.length, 0);
  assert.strictEqual(measures, 1);
  assert.equal(gradients, gradientCount);
  media.matches = true;
  observe([{ isIntersecting: true }]);
  frames.shift()(60);
  assert.strictEqual(measures, 2);
  assert.strictEqual(frames.length, 0);
  assert.deepStrictEqual(draws.map(args => args[6]), [-4, 252]);
  assert.ok(gradients < c.ForgedFx.FRAMES);
  media.matches = false;
  c.ForgedFx.invalidate(box);
  for (let t = 100; t < 900; t += 40) {
    const before = gradients;
    frames.shift()(t);
    assert.ok(gradients - before <= 8);
  }
  assert.equal(gradients, c.ForgedFx.FRAMES);
});
