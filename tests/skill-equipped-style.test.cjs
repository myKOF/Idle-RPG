const test = require('node:test');
const { readExpanded } = require('./helpers/str-expand.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('技能清單以加強藍框表示選取、低透明度黃底表示裝配，保留標籤與卸下按鈕', () => {
  const root = path.resolve(__dirname, '..');
  const css = fs.readFileSync(path.join(root, 'css/ashen-forge.css'), 'utf8');

  // 選取與裝配使用不同提示，同時成立時仍保留底色與外框。
  assert.match(
    css,
    /\.sgb-item\.is-eq\s*\{[^}]*background:\s*rgba\(244,\s*230,\s*173,\s*\.12\);/s,
    '已裝配技能卡片應使用12%透明度的淡黃色底'
  );
  assert.match(
    css,
    /\.sgb-item\.is-sel,\s*\.sgb-item\.is-sel:hover\s*\{[^}]*border-color:\s*#68b9ff;[^}]*outline:\s*1px solid #68b9ff;[^}]*outline-offset:\s*-2px;/s,
    '選中技能及其 hover 狀態應維持藍色外框與加強內描邊'
  );
  assert.doesNotMatch(css.match(/\.sgb-item\.is-sel,\s*\.sgb-item\.is-sel:hover\s*\{([^}]+)\}/s)[1], /background:/,
    '選取外框不可覆蓋已裝備的淺黃色底');

  // 2. 驗證 ui.js 中清單標籤與卡片 class
  const ui = readExpanded(path.join(root, 'js/ui.js'));

  // 標籤文字為「已裝配」
  assert.match(ui, /equipped \? '已裝配' : ''/);
  assert.ok(!ui.includes("equipped ? '已裝上' : ''"), '不得殘留舊已裝上文字');

  // 卡片帶有 is-eq class
  assert.match(ui, /equipped && !groupLocked \? ' is-eq' : ''/);

  // 詳情右上角卸下按鈕文字為「卸下」
  assert.match(ui, /data-skill-unequip="' \+ ref \+ '"' \+ equipPendingAttrs \+ '>(?:卸下|' \+ '卸下' \+ ')<\/button>/);
  assert.ok(!ui.includes('>已裝上 · 卸下</button>'), '右上角卸下按鈕不得殘留 已裝上 · 卸下');
});
