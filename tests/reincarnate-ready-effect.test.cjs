const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'css', 'style.css'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'js', 'ui.js'), 'utf8');

test('可轉生按鈕掛上 ready class，保留高亮效果但不使用旋轉外框', () => {
  assert.match(ui, /reincBtn\.classList\.toggle\('reincarnate-ready', canReincarnate\)/);
  // 經驗條與按鈕共用這兩組樣式，選取器可為逗號分隔清單。
  const rules = Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g));
  const readyRule = rules.find(m => m[1].split(',').some(s => s.trim() === '.reincarnate-btn.reincarnate-ready'));
  const sweepRule = rules.find(m => m[1].split(',').some(s => s.trim() === '.reincarnate-btn.reincarnate-ready::after'));
  assert.ok(readyRule); assert.ok(sweepRule);
  assert.match(readyRule[2], /animation:\s*reincReadyBgFlow\s+0\.75s\s+linear\s+infinite,\s*reincReadyButtonPulse\s+0\.55s\s+ease-in-out\s+infinite\s+alternate/);
  assert.match(sweepRule[2], /animation:\s*reincReadySweep\s+0\.9s\s+linear\s+infinite/);
  assert.match(css, /@keyframes\s+reincReadyButtonPulse\s*\{/);
  assert.match(css, /@keyframes\s+reincReadySweep\s*\{/);
  assert.doesNotMatch(css, /\.reincarnate-btn\.reincarnate-ready::before/);
  assert.doesNotMatch(css, /reincReadyBorderSpin/);
});
