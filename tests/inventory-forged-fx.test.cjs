'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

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

test('syncItemGridCells 重建前摘下 canvas、之後掛回並重新量測', () => {
  const ui = read('js/ui.js');
  assert.ok(/ForgedFx\.detach\(box\)/.test(ui) && /ForgedFx\.attach\(box/.test(ui) && /ForgedFx\.invalidate\(box\)/.test(ui));
  assert.ok(/ForgedFx\.invalidate\(document\.getElementById\('inventory-grid'\)\)/.test(ui), '選取置灰後要重新量測');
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
  global.window = { requestAnimationFrame() { return 1; } };
  const code = read('js/ui-forged-fx.js') + '\nglobalThis.__ForgedFx = ForgedFx;';
  new Function(code)();
  const fx = global.__ForgedFx;
  assert.strictEqual(fx.FRAMES, 96);
  assert.doesNotThrow(() => fx.invalidate(null));
  assert.doesNotThrow(() => fx.invalidate({ querySelector: () => null }));
  assert.strictEqual(fx.detach({}), null);
  delete global.window; delete global.__ForgedFx;
});
