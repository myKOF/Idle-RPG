'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createEngine } = require('../scripts/sim/engine.js');
const root = path.resolve(__dirname, '..');
const plain = value => JSON.parse(JSON.stringify(value));

function element() {
  const classes = new Set(), attrs = {};
  return { innerHTML: '', textContent: '', options: [], style: {}, handlers: {},
    addEventListener(name, fn) { this.handlers[name] = fn; },
    setAttribute(name, value) { attrs[name] = String(value); }, removeAttribute(name) { delete attrs[name]; },
    querySelectorAll() { return []; },
    classList: { toggle(name, on) { on ? classes.add(name) : classes.delete(name); }, contains(name) { return classes.has(name); } }
  };
}
function load(snapshot = { gems: { ruby: { 1: 2 } }, fusedGems: [] }) {
  const nodes = new Map(), get = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  const c = { console, setTimeout() {}, clearTimeout() {},
    document: { getElementById: get, addEventListener() {}, querySelectorAll() { return []; } } };
  c.window = c; vm.createContext(c);
  for (const file of ['util', 'strings_data', 'strings', 'data', 'status', 'formula', 'item', 'ui']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'js', file + '.js'), 'utf8'), c, { filename: file });
  }
  c.uiGemsPanelSnapshot = () => snapshot;
  c.uiHeaderPanelSnapshot = () => ({ player: { level: 500, reincarnations: 10 }, systemUnlocks: { available: [], seen: [] } });
  c.fillGemTypeSelect = c.renderFuseInfo = c.renderGemConvert = c.renderGemDismantle = () => {};
  const ui = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
  const start = ui.indexOf("    gemsTab.addEventListener('click', function (e) {");
  const end = ui.indexOf("    var gemOwnedOnly =", start);
  assert.ok(start >= 0 && end > start);
  c.gemsTab = get('tab-gems');
  vm.runInContext(ui.slice(start, end), c);
  function click(attribute, value) {
    get('tab-gems').handlers.click({ target: { closest(selector) {
      return selector === '[' + attribute + ']' ? { getAttribute: () => value } : null;
    } } });
  }
  return { c, get, snapshot, click };
}
function divine(id = 'divine-1') {
  return { id, divine: true, level: 10, stats: [{ type: 'ruby', divine: true }, { type: 'diamond', divine: true }] };
}

test('神級寶石逐顆列入寶石庫、總量與雙屬性提示，渲染不改快照', () => {
  const stock = { gems: { ruby: { 1: 2 } }, fusedGems: [divine(), divine('divine-2')] };
  const before = JSON.stringify(stock), { c, get } = load(stock);
  c.renderGems();
  const html = get('gem-table').innerHTML;
  assert.equal((html.match(/data-divine-gem-pick=/g) || []).length, 2);
  assert.match(html, /神級寶石/); assert.match(html, /紅寶石/); assert.match(html, /鑽石/);
  assert.match(html, /is-divine/); assert.match(html, /gem-divine-orb/);
  assert.equal(String(get('gem-total').textContent), '4');
  assert.equal(JSON.stringify(stock), before);
});

test('神級雙屬性可由任一分類找到；只看持有與空庫存維持正確', () => {
  const { c, get, snapshot } = load({ gems: {}, fusedGems: [divine()] });
  for (const filter of ['all', c.gemCategoryOf('ruby'), c.gemCategoryOf('diamond')]) {
    c.UI.gemBrowse.filter = filter; c.renderGems();
    assert.match(get('gem-table').innerHTML, /data-divine-gem-pick="divine-1"/, filter);
  }
  c.UI.gemBrowse.filter = 'res'; c.renderGems();
  assert.doesNotMatch(get('gem-table').innerHTML, /data-divine-gem-pick/);
  c.UI.gemBrowse.filter = 'all'; snapshot.fusedGems = []; c.renderGems();
  assert.doesNotMatch(get('gem-table').innerHTML, /data-divine-gem-pick/);
  assert.equal(String(get('gem-total').textContent), '0');
});

test('實際寶石庫點擊顯示神級明細及禁止加工說明，普通寶石選取可恢復', () => {
  const { c, get, click } = load({ gems: { ruby: { 1: 2 } }, fusedGems: [divine()] });
  c.renderGems(); click('data-divine-gem-pick', 'divine-1');
  assert.equal(c.UI.gemBrowse.divineSel, 'divine-1');
  assert.ok(get('tab-gems').classList.contains('has-divine-selection'));
  assert.doesNotMatch(get('gem-table').innerHTML, /class="gx-item is-sel"[^>]*data-gem-pick/);
  assert.match(get('gem-focus').innerHTML, /gi-divine-focus/);
  assert.match(get('gem-focus').innerHTML, /神級寶石無法拆解或再次融合/);
  assert.match(get('gem-focus').innerHTML, new RegExp(c.fusedGemStatText({ stats: [divine().stats[0]] }).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  click('data-gem-pick', 'ruby');
  assert.equal(c.UI.gemBrowse.divineSel, null);
  assert.equal(get('tab-gems').classList.contains('has-divine-selection'), false);
  assert.match(get('gem-focus').innerHTML, /data-gem-lv="1"/);
});

test('鑲入／移除、分類變更與切共鳴清除過期神級選取，作業中不切換來源', () => {
  const { c, get, snapshot } = load({ gems: { ruby: { 1: 2 } }, fusedGems: [divine()] });
  c.selectDivineGem('divine-1'); snapshot.fusedGems = []; c.renderGems();
  assert.equal(c.UI.gemBrowse.divineSel, null);
  assert.equal(get('tab-gems').classList.contains('has-divine-selection'), false);
  snapshot.fusedGems = [divine()]; c.selectDivineGem('divine-1');
  c.UI.gemBrowse.filter = 'res'; c.renderGems(); assert.equal(c.UI.gemBrowse.divineSel, null);
  c.UI.gemBrowse.filter = 'all'; c.selectDivineGem('divine-1');
  c.UI.gemBrowse.tool = 'resonance'; c.renderGems(); assert.equal(c.UI.gemBrowse.divineSel, null);
  c.UI.gemBrowse.tool = 'convert'; c.UI.gemConvertFx = {}; c.selectDivineGem('divine-1');
  assert.equal(c.UI.gemBrowse.divineSel, null);
  c.UI.gemConvertFx = null; c.selectDivineGem('missing'); assert.equal(c.UI.gemBrowse.divineSel, null);
});

test('神級各尺寸保留兩寶石並共用七彩底石／外框，舊融合維持原圖', () => {
  const { c } = load();
  for (const size of ['gi-cell', 'gi-lib', 'gi-divine-focus', 'gi-socket', 'gi-inline']) {
    const html = c.fusedGemIconHTML(divine(), size);
    assert.match(html, /is-divine/); assert.match(html, /gem-divine-frame/); assert.match(html, /gem-divine-orb/);
    assert.equal((html.match(/<img /g) || []).length, 2);
    assert.match(html, /gem-ruby-10/); assert.match(html, /gem-diamond-10/);
  }
  const legacy = c.fusedGemIconHTML({ level: 5, stats: [{ type: 'ruby', mult: 1 }, { type: 'diamond', mult: 1 }] }, 'gi-lib');
  assert.doesNotMatch(legacy, /is-divine|gem-divine-/);
  const css = fs.readFileSync(path.join(root, 'css/gems.css'), 'utf8');
  assert.match(css, /has-divine-selection[\s\S]*?\.gx-panel\s*\{\s*display: none !important/);
  assert.match(css, /prefers-reduced-motion: reduce[\s\S]*?gem-divine-sparks\s*\{\s*animation: none/);
});

test('真Worker成功神鑄、存讀與鑲拆後，寶石庫使用同一份神級實體', () => {
  const e = createEngine({ seed: 192 }).boot(null), c = e.ctx;
  c.setCombatPaused(true); Object.assign(c.G.player, { reincarnations: 10, gold: 1e15, dust: 100000 });
  const cmd = (name, args) => { const r = e.cmd(name, args); assert.equal(r.ok, true); assert.ok(r.result === null || r.result === true, JSON.stringify(r)); };
  cmd('forge.setOperation', { mode: 'gem' });
  for (const type of ['ruby', 'diamond']) {
    c.addGem(type, 10, 3); for (let i = 0; i < 3; i++) cmd('forge.placeGem', { type, level: 10 });
  }
  cmd('forge.setStones', { count: 100000 }); assert.equal(c.forgeRateInfo().total, 100);
  cmd('forge.start', {}); e.stepSeconds(3.2);
  const stock = plain(e.panel('gems')), fg = stock.fusedGems[0], screen = load(stock);
  screen.c.renderGems(); assert.ok(screen.get('gem-table').innerHTML.includes(fg.id));
  assert.ok(screen.c.equipGemGridHTML(stock).includes('data-gem-socket-fused="' + fg.id + '"'));
  const restored = createEngine({ seed: 193 }).boot(JSON.parse(e.saveJson()));
  assert.equal(restored.panel('gems').fusedGems[0].id, fg.id);
  const it = c.makeEquipment(100, { rarity: 6, slot: 'chest' }); c.G.inventory.push(it);
  cmd('gem.socketFused', { itemId: it.id, fusedId: fg.id, index: 0 });
  stock.fusedGems = plain(e.panel('gems').fusedGems); screen.c.renderGems();
  assert.doesNotMatch(screen.get('gem-table').innerHTML, /data-divine-gem-pick/);
  cmd('gem.unsocket', { itemId: it.id, index: 0 });
  stock.fusedGems = plain(e.panel('gems').fusedGems); screen.c.renderGems();
  assert.ok(screen.get('gem-table').innerHTML.includes(fg.id));
});
