'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '../js/quest-guide.js'), 'utf8');
const highlightClass = 'quest-guide-highlight';

function button(isVisible = () => true) {
  const classes = new Set();
  return {
    classList: { add: value => classes.add(value), remove: value => classes.delete(value) },
    get glowing() { return classes.has(highlightClass); },
    getClientRects: () => isVisible() ? [{}] : [],
    matches: () => false,
    closest: () => null,
    scrolls: 0,
    scrollIntoView() { this.scrolls++; },
    focus() {}
  };
}

function setup(skillSetup) {
  let tabVisible = true;
  let target = button(() => tabVisible);
  let observer;
  let targetVisibility;
  let selectedZone;
  const queries = [];
  const scope = { hidden: false, querySelectorAll: selector => { queries.push(selector); return [target]; },
    querySelector: () => selectedZone && { getAttribute: () => selectedZone } };
  const tip = { hidden: true, offsetWidth: 220, offsetHeight: 72, firstElementChild: {}, dataset: {},
    style: { setProperty(name, value) { this[name] = value; } } };
  const canvas = { width: 800, height: 480, rect: node => node.rect };
  const input = new Map();
  const timers = [];
  const window = {
    addEventListener(type, listener, options) {
      assert.equal(options.capture, true);
      input.set(type, listener);
    },
    removeEventListener(type, listener, capture) {
      assert.equal(capture, true);
      assert.equal(input.get(type), listener);
      input.delete(type);
    }
  };
  class MutationObserver {
    constructor(update) { this.update = update; observer = this; }
    observe(element) { assert.equal(element, scope); }
    disconnect() { this.disconnected = true; }
  }
  class IntersectionObserver {
    constructor(update) { targetVisibility = update; }
    observe() {}
    disconnect() {}
  }
  const context = {
    window, MutationObserver, IntersectionObserver, clamp: (n, min, max) => Math.min(max, Math.max(min, n)),
    UI: {}, localStorage: { getItem: () => null },
    document: { querySelector: () => button() },
    $id: id => id === 'quest-action-guide' ? tip : id.startsWith('tab-') || id === 'world-map-modal' ? scope :
      id === 'btn-world-map' ? button() : { classList: { contains: () => false } },
    getComputedStyle: () => ({ visibility: 'visible' }),
    closeQuestModal() {},
    switchTab() { tabVisible = true; context.QuestGuide.refresh(); },
    WorldMapUI: { openForQuest(key) { selectedZone = key; return true; } },
    setTimeout(callback, ms) { timers.push({ callback, ms }); return timers.length; },
    clearTimeout(id) { if (id) timers[id - 1].callback = null; }
  };
  window.UiCanvas = canvas;
  Object.assign(context, skillSetup);
  vm.runInNewContext(script, context);
  return {
    input, tip, canvas, queries,
    open(def = { type: 'upgradeCount', count: 3 }, index = 2, view = { taskIdx: index, taskProg: 0 }) {
      context.QuestGuide.follow(def, null, null, index);
      context.QuestGuide.updateProgress(view);
    },
    move(left, top, width = 60, height = 30) {
      target.rect = { left, top, width, height, right: left + width, bottom: top + height };
      input.get('scroll')?.();
    },
    send(type, event = {}) { input.get(type)?.({ isTrusted: true, composedPath: () => [], ...event }); },
    scrollVisibility(isIntersecting) { targetVisibility([{ target, isIntersecting }]); },
    showTab(visible) { tabVisible = visible; context.QuestGuide.refresh(); },
    showQuestModal(open) { context.UI.questPanelOpen = open; context.QuestGuide.refresh(); },
    showMap(open, selection) { scope.hidden = !open; selectedZone = selection; observer.update(); },
    progress(view) { context.QuestGuide.updateProgress(view); },
    login() { context.QuestGuide.start({ runId: 1 }); },
    get target() { return target; },
    get observer() { return observer; },
    replaceTarget() { target = button(() => tabVisible); observer.update(); },
    advance(ms) { for (const timer of timers) if (timer.ms <= ms) timer.callback?.(); }
  };
}

test('任務導引在按鈕與熔爐品質標籤的原邊框外加亮綠框', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/quest-guide.css'), 'utf8');
  const rule = css.match(/\.quest-guide-highlight:not\(\.nf-qchip\),\s*\.nf-qchip\.quest-guide-highlight > span\)\s*\{([^}]+)\}/);
  assert.ok(rule, '按鈕與品質標籤的可見部分共用高亮樣式');
  assert.match(rule[1], /outline:\s*4px solid #39ff70\b/i);
  assert.match(rule[1], /outline-offset:\s*2px\b/);
});

test('說明框依空間選上、下、左、右並貼齊畫面內，說明以原文呈現', () => {
  const page = setup();
  const note = '第一行\n第二行 <b>純文字</b>';
  page.move(300, 180);
  page.open({ type: 'upgradeCount', guideNote: note });
  assert.equal(page.tip.firstElementChild.textContent, note);
  assert.equal(page.tip.hidden, false);
  assert.equal(page.tip.dataset.side, 'above');
  page.move(757, 5, 36, 30);
  assert.equal(page.tip.dataset.side, 'below');
  assert.equal(parseFloat(page.tip.style.left) + page.tip.offsetWidth, 784);
  page.canvas.height = 165;
  page.move(725, 62);
  assert.equal(page.tip.dataset.side, 'left');
  page.move(10, 62);
  assert.equal(page.tip.dataset.side, 'right');
  page.move(900, 62);
  assert.equal(page.tip.hidden, true);
  page.move(10, 62);
  assert.equal(page.tip.hidden, false);
  page.scrollVisibility(false);
  assert.equal(page.tip.hidden, true);
  assert.equal(page.target.glowing, true);
  page.scrollVisibility(true);
  assert.equal(page.tip.hidden, false);
  page.send('click', { composedPath: () => [page.target] });
  assert.equal(page.tip.hidden, true);
  assert.equal(page.tip.firstElementChild.textContent, '');
  assert.equal(page.input.size, 0);
  page.open({ type: 'upgradeCount' });
  assert.equal(page.target.glowing, true);
  assert.equal(page.tip.hidden, true);
});

test('技能裝配導引等候快照，優先符合條件的火狩，也能選其他已學未裝技能', () => {
  const groups = { knife: {}, thrust: {}, firehunt: {}, fireball: {} };
  for (const [loadout, levels, expected] of [
    [['sg:knife'], { knife: 1, firehunt: 1, fireball: 1 }, 'firehunt'],
    [['sg:knife'], { knife: 1, thrust: 1, firehunt: 1 }, 'firehunt'],
    [['sg:knife'], { knife: 1, thrust: 1, fireball: 1 }, 'thrust'],
    [['sg:knife', 'sg:firehunt'], { knife: 1, firehunt: 1, fireball: 1 }, 'fireball'],
    [['sg:knife'], { knife: 1 }, null]
  ]) {
    let snapshot = null;
    const select = [];
    const UI = { sgBrowse: { filter: 'phys' } };
    const page = setup({
      UI, SKILLS2: groups, uiSkillsPanelSnapshot: () => snapshot,
      skillViewLoadout: data => data.loadout, sgUiLevels: (data, gid) => [data.levels[gid] || 0],
      sgbSelectGroup: gid => select.push(gid), renderSkills() {}
    });
    page.open({ type: 'skillEquipCount' });
    assert.deepEqual(select, []);
    snapshot = { loadout, levels };
    page.observer.update();
    page.observer.update();
    assert.deepEqual(select, expected ? [expected] : []);
    assert.equal(page.queries[0], expected ? '[data-skill-equip="sg:' + expected + '"]' : undefined);
    assert.equal(page.target.glowing, !!expected);
    if (expected) assert.equal(UI.sgBrowse.filter, 'all');
  }
});

test('任務按鈕閃爍不限時間，重繪後仍指向新的按鈕', () => {
  const page = setup();
  page.open();
  const oldTarget = page.target;
  assert.equal(oldTarget.glowing, true);
  page.advance(60_000);
  assert.equal(oldTarget.glowing, true);
  page.replaceTarget();
  assert.equal(oldTarget.glowing, false);
  assert.equal(page.target.glowing, true);
});

test('無關操作保留導引，只有玩家點擊高亮按鈕或其子元素才收起', () => {
  const page = setup();
  page.move(300, 180);
  page.open({ type: 'upgradeCount', guideNote: 'Guide' });
  for (const [type, event] of [
    ['pointerdown', { pointerType: 'mouse' }],
    ['pointerdown', { pointerType: 'touch' }],
    ['click', {}],
    ['keydown', { key: 'Tab' }],
    ['keydown', { key: 'Enter', repeat: true }],
    ['wheel', { deltaY: 100 }]
  ]) {
    page.send(type, event);
    assert.equal(page.target.glowing, true, type);
    assert.equal(page.tip.hidden, false, type);
  }
  page.send('click', { isTrusted: false, composedPath: () => [page.target] });
  assert.equal(page.target.glowing, true);
  page.send('click', { composedPath: () => [{}, page.target] });
  assert.equal(page.target.glowing, false);
  assert.equal(page.tip.hidden, true);
  assert.equal(page.observer.disconnected, true);
  assert.equal(page.input.size, 0);
});

test('切換頁籤或暫開任務總覽時收起，返回時恢復且保留捲動位置', () => {
  const page = setup();
  page.move(300, 180);
  page.open({ type: 'upgradeCount', guideNote: 'Guide' });
  const oldTarget = page.target;
  assert.equal(oldTarget.scrolls, 1);
  page.showTab(false);
  assert.equal(oldTarget.glowing, false);
  assert.equal(page.tip.hidden, true);
  assert.equal(page.observer.disconnected, undefined);
  page.replaceTarget();
  page.move(320, 180);
  page.showTab(true);
  assert.equal(page.target.glowing, true);
  assert.equal(page.target.scrolls, 0);
  assert.equal(page.tip.hidden, false);
  page.showQuestModal(true);
  assert.equal(page.tip.hidden, true);
  page.showQuestModal(false);
  assert.equal(page.tip.hidden, false);
});

test('地圖導引只指向任務指定的場景，選回該場景後可恢復', () => {
  const page = setup();
  page.move(300, 180);
  page.open({ type: 'stageClear', param: 'icefield', guideNote: 'Guide' });
  assert.equal(page.target.glowing, true);
  page.showMap(true, 'forest');
  assert.equal(page.target.glowing, false);
  assert.equal(page.tip.hidden, true);
  page.send('click', { composedPath: () => [page.target] });
  page.showMap(false);
  page.showMap(true, 'icefield');
  assert.equal(page.target.glowing, true);
  assert.equal(page.tip.hidden, false);
});

test('只依引導中的任務進度收起，達標時無須先領獎', () => {
  const page = setup();
  page.move(300, 180);
  page.open({ type: 'upgradeCount', count: 3, guideNote: 'Guide' }, 2);
  page.progress({ taskIdx: 1, taskProg: 3, taskReady: true });
  page.progress({ taskIdx: 2, taskProg: 2, taskReady: false });
  assert.equal(page.target.glowing, true);
  page.showTab(false);
  page.progress({ taskIdx: 2, taskProg: 3, taskReady: false });
  page.showTab(true);
  assert.equal(page.target.glowing, false);
  assert.equal(page.tip.hidden, true);
  assert.equal(page.observer.disconnected, true);

  for (const taskIdx of [3, -1]) {
    page.open();
    page.progress({ taskIdx, taskProg: 0 });
    assert.equal(page.target.glowing, false);
  }
});

test('從總覽重開已達標或已領獎的任務時，仍會顯示高亮與說明', () => {
  for (const view of [
    { taskIdx: 2, taskProg: 3, taskReady: true },
    { taskIdx: 3, taskProg: 0 },
    { taskIdx: -1, taskProg: 0 }
  ]) {
    const page = setup();
    page.move(300, 180);
    page.open({ type: 'upgradeCount', count: 3, guideNote: 'Guide' }, 2, view);
    page.progress(view);
    assert.equal(page.target.glowing, true);
    assert.equal(page.tip.hidden, false);
    page.showTab(false);
    page.showTab(true);
    assert.equal(page.target.glowing, true);
    assert.equal(page.tip.hidden, false);
    page.send('click', { composedPath: () => [page.target] });
    assert.equal(page.target.glowing, false);
    assert.equal(page.tip.hidden, true);
  }
});

test('重新登入後清除本次引導，玩家可再次手動開啟', () => {
  const page = setup();
  page.move(300, 180);
  const def = { type: 'upgradeCount', guideNote: 'Guide' };
  page.open(def);
  page.login();
  assert.equal(page.target.glowing, false);
  assert.equal(page.tip.hidden, true);
  assert.equal(page.input.size, 0);
  page.open(def);
  assert.equal(page.target.glowing, true);
  assert.equal(page.tip.hidden, false);
});
