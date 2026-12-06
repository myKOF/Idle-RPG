'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'css/style.css'), 'utf8');

function ruleBody(selectorStart) {
  const i = css.indexOf(selectorStart);
  assert.ok(i >= 0, selectorStart);
  return css.slice(css.indexOf('{', i) + 1, css.indexOf('}', i));
}

test('背包格的神鑄流光預設靜態：同時旋轉的合成層數量決定幀率', () => {
  // 預設規則不得帶 animation（實測 90 格同時旋轉 128→32 FPS）
  assert.doesNotMatch(ruleBody('.item-forged-lite::before {'), /animation\s*:/);
});

test('只有游標所在與被選取的背包格才流動，且減少動態效果時全部關閉', () => {
  const active = ruleBody('.item-cell:hover > .item-forged-lite::before,');
  assert.match(active, /animation:\s*item-forged-light-spin/);
  assert.match(css, /\.item-cell\.selected > \.item-forged-lite::before/);
  const reduced = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)', css.indexOf('.item-forged-lite::before,\n  .item-cell:hover')));
  assert.match(reduced.slice(0, 400), /animation:\s*none/);
});
