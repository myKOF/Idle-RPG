'use strict';
const table = require('./helpers/skill-table.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const ui = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function sectionBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, '找不到區段：' + startMarker);
  return source.slice(start, end);
}

test('戰鬥技能列以每格 key 保留既有 DOM，只在技能或槽位種類改變時替換', () => {
  const render = // 區段結尾綁函式名，不綁註解文字：註解一改就斷，而斷掉時 sectionBetween 回空字串，
  // 底下每一條斷言都會失敗，讀起來像是功能壞了——實際上只是動了一行註解。
  sectionBetween(ui, 'function renderBattleSkillBar(', 'function startBattleSkillBarAnimation(');
  assert.match(render, /data-battle-skill-key/);
  assert.match(render, /slot\.getAttribute\('data-battle-skill-key'\) !== state\.key/);
  assert.match(render, /bar\.replaceChild\(replacement, slot\)/);
  assert.doesNotMatch(render, /setHtmlIfChanged\(bar,\s*h\)/);
  assert.match(ui, /function syncBattleSkillSlot\(slot, state\)/);
});

test('技能列的動態冷卻資料不會進入 DOM 身分 key', () => {
  const keyFn = sectionBetween(ui, 'function battleSkillSlotKey(', 'function battleSkillSlotMarkup');
  assert.match(keyFn, /state\.kind,\s*state\.index,\s*state\.entry/);
  assert.doesNotMatch(keyFn, /snapshotGt|rawCdVal|cdText|cdDeg/);
  assert.match(ui, /setAttrIfChanged\(slot, 'data-snap-gt', state\.snapshotGt \|\| 0\)/);
});

test('同一技能 tooltip 不會因重複 hover 事件重建或重新定位', () => {
  const tooltip = sectionBetween(ui, 'function showSkillTooltipHTML(', '/* ---- 技能懸停提示 ---- */');
  assert.match(tooltip, /UI\.tooltipAnchor === anchorEl/);
  assert.match(tooltip, /tip\.innerHTML === html/);
  assert.match(ui, /cell\.contains\(e\.relatedTarget\)/);
  assert.match(ui, /outTipCell\.contains\(e\.relatedTarget\)/);
});

test('ui.js 快取版號已同步更新', () => {
  // 2026-09-11 迷你視窗按鈕移至關卡列上方並增加內部版戰鬥區FPS → 1.0.60 → 1.0.61
  table.versioned(html,'js/ui.js');
});

function dragHoverFixture() {
  const handlers = {}, tip = { style: { display: 'block' } }, swaps = [];
  const slots = [];
  function slot(index, kind = 'battle') {
    const classes = new Set();
    const el = {
      closest(selector) {
        if (selector.includes(kind === 'battle' ? '.battle-skill-slot' : '.loadout-slot')) return el;
        if (selector === '[data-sk]') return el;
        return null;
      },
      getAttribute: key => key === 'data-sk' ? 'sg:knife' : String(index),
      classList: { add: value => classes.add(value), remove: (...values) => values.forEach(v => classes.delete(v)), contains: value => classes.has(value) },
      kind
    };
    slots.push(el);return el;
  }
  const c = {
    UI: { tooltipAnchor: null, tooltipOpenByClick: true, gemBrowse: { tool: '' } },
    $id: () => tip, bossFightConfigLocked: () => false, panelScrollHoverSuppressed: () => false,
    document: { addEventListener: (type, fn) => { handlers[type] = fn; }, querySelectorAll: () => slots },
    showSkillTooltip: (ref, anchor) => { tip.style.display = 'block';c.UI.tooltipAnchor = anchor; },
    showStatTooltip: () => { tip.style.display = 'block'; },
    handleSkillLoadoutSwap: (from, to) => swaps.push([from, to])
  };
  const hide = sectionBetween(ui, 'function hideTooltip()', 'function hideAffixPool(');
  const events = sectionBetween(ui, '  var draggedSlotIndex = null;', '  // 戰鬥區技能欄點擊');
  vm.runInNewContext(hide + events, c);
  const data = {};
  function dispatch(type, target) {
    const e = { target, prevented: false, preventDefault() { this.prevented = true; },
      dataTransfer: { setData: (key, value) => { data[key] = value; }, getData: key => data[key] } };
    handlers[type](e);return e;
  }
  return { c, tip, swaps, slot, dispatch };
}

test('技能拖曳立即關閉提示，拖過其他槽或tips不重開，drop後可正常hover', () => {
  for (const kind of ['battle', 'loadout']) {
    const h = dragHoverFixture(), source = h.slot(0, kind), destination = h.slot(1, kind);
    h.c.UI.tooltipAnchor = source;
    const start = h.dispatch('dragstart', source);
    assert.equal(start.prevented, false);assert.equal(start.dataTransfer.effectAllowed, 'move');
    assert.equal(h.tip.style.display, 'none');assert.equal(h.c.UI.tooltipAnchor, null);assert.equal(h.c.UI.tooltipOpenByClick, false);
    h.dispatch('mouseover', source);h.dispatch('mouseover', destination);
    h.dispatch('mouseover', { closest: selector => selector === '[data-tip]' ? { getAttribute: () => 'tip' } : null });
    assert.equal(h.tip.style.display, 'none');
    assert.equal(h.dispatch('dragover', destination).prevented, true);
    h.dispatch('drop', destination);assert.deepEqual(h.swaps, [[0, 1]]);
    h.dispatch('dragend', source);h.dispatch('mouseover', destination);
    assert.equal(h.tip.style.display, 'block');assert.equal(h.c.UI.tooltipAnchor, destination);
    assert.equal(source.classList.contains('dragging'), false);assert.equal(destination.classList.contains('drag-over'), false);
  }
});

test('取消／同槽放下不交換且恢復提示，拒絕拖曳不留下抑制狀態', () => {
  for (const end of ['dragend', 'drop']) {
    const h = dragHoverFixture(), source = h.slot(0);h.c.UI.tooltipAnchor = source;
    h.dispatch('dragstart', source);h.dispatch(end, source);
    assert.equal(h.swaps.length, 0);h.dispatch('mouseover', source);assert.equal(h.tip.style.display, 'block');
  }
  for (const locked of [false, true]) {
    const h = dragHoverFixture(), source = h.slot(0);h.c.bossFightConfigLocked = () => locked;
    const invalid = { closest: () => null };
    const start = h.dispatch('dragstart', locked ? source : invalid);
    assert.equal(start.prevented, true);h.dispatch('mouseover', source);assert.equal(h.tip.style.display, 'block');
  }
});
