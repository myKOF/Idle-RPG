'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../js/ui.js'), 'utf8');

function mount(count = 1200) {
  const calls = { html: 0, grid: 0, detail: 0, selection: 0, writes: 0 };
  const nodes = new Map();
  function node(id) {
    if (nodes.has(id)) return nodes.get(id);
    const attrs = new Map();
    const el = { value: '', scrollTop: 0, clientWidth: 640, offsetParent: {},
      style: { setProperty() { calls.writes++; } },
      setAttribute(k, v) { attrs.set(k, v); calls.writes++; },
      getAttribute: k => attrs.get(k) || null,
      removeAttribute(k) { attrs.delete(k); calls.writes++; },
      querySelectorAll: () => [] };
    for (const key of ['innerHTML', 'textContent', 'disabled', 'hidden']) {
      let value;
      Object.defineProperty(el, key, { get: () => value, set(v) { value = v; calls.writes++; } });
    }
    nodes.set(id, el); return el;
  }
  const items = Array.from({ length: count }, (_, i) => ({ id: 'i' + i, rarity: i % 2 + 5, slot: 'weapon' }));
  const c = {
    UI: { tab: 'equip', inventoryVisibleRows: 3, inventorySortIndex: 0, inventoryScrolling: true },
    UI_WORKER_STATE: { panelVersions: { inv: 1 }, panelRequests: {} },
    uiPanelRefreshScheduled: false,
    snapshot: { items, count, cap: 2000 }, header: { player: {} },
    $id: node, STR: n => String(n), fmt: String,
    inventoryExpandMax: () => 2000, inventoryExpandCost: () => 1,
    isUiCommandPending: () => false, nodePendingKey: String, itemPendingKey: String,
    isInternalServer: () => false, forgeShowsEquipped: () => false,
    forgeInventoryItems: snap => snap.items, forgeViewState: s => s,
    uiInventoryPanelSnapshot: () => c.snapshot, uiHeaderPanelSnapshot: () => c.header,
    forgeSnapshot: { operation: 'equip', quality: 6 },
    uiForgePanelSnapshot: () => c.forgeSnapshot,
    INVENTORY_VISIBLE_ROWS_DEFAULT: 3, INVENTORY_VISIBLE_ROWS_MAX: 9,
    INVENTORY_GRID_ROW_HEIGHT: 58, INVENTORY_GRID_ROW_GAP: 6,
    INVENTORY_VIRTUAL_MIN_ITEMS: 150, INVENTORY_VIRTUAL_BUFFER_ROWS: 4,
    getItemAncientCount: () => 0, divineForgeBaseRarity: n => n,
    divineForgeItemEligible: () => true, forgeViewMode: () => 'equip',
    itemCellHTML(it, src) { calls.html++; return it.id + ':' + src; },
    syncItemGridCells(box, keys, htmls) { calls.grid++; box.keys = Array.from(keys); box.htmls = Array.from(htmls); },
    updateSelectionUI() { calls.selection++; }, renderDetail() { calls.detail++; }
  };
  const names = ['inventoryVisibleRows', 'inventoryGridRowCount', 'invalidateInventoryGridColumns',
    'inventoryForgeMode', 'inventoryBoxVisible', 'cachedInventoryGridColumnCount', 'inventoryGridColumnCount',
    'inventoryGridTotalRowCount', 'virtualGridWindow', 'inventoryVirtualSpacerHTML',
    'applyInventoryVisibleRows', 'renderInventory'];
  vm.createContext(c);
  vm.runInContext(names.map(name => {
    const match = source.match(new RegExp('^function ' + name + '\\([^]*?^}', 'm'));
    assert.ok(match, name); return match[0];
  }).join('\n'), c);
  const box = node('inventory-grid'); box._invGridColumns = 10;
  const reset = () => Object.keys(calls).forEach(k => { calls[k] = 0; });
  return { c, box, calls, node, reset };
}

test('700／1200件：同一虛擬區間的逐像素捲動不重建格子或寫入DOM', () => {
  for (const count of [700, 1200]) {
    const m = mount(count); m.c.renderInventory(); m.reset();
    for (let i = 1; i < 64 * 5; i++) { m.box.scrollTop = i; m.c.renderInventory(true); }
    assert.equal(m.calls.html, 0); assert.equal(m.calls.grid, 0);
    assert.equal(m.calls.selection, 0); assert.equal(m.calls.writes, 0);
    m.box.scrollTop = 64 * 5; m.c.renderInventory(true);
    assert.equal(m.calls.grid, 1); assert.equal(m.box.keys[0], '__inv-spacer-top');
    assert.equal(m.box.keys[1], 'i10');
    assert.equal(m.calls.html, 10, '只替進入視窗的一排建立格子內容'); assert.equal(m.box.scrollTop, 320);
    assert.equal(m.calls.detail, 0, '捲動不重繪詳情');
  }
});

test('離開背包取消捲動影格與明細計時，隱藏後略過格線繪製', () => {
  const { c, box, calls, reset } = mount(1000);
  c.renderInventory();
  reset();
  const canceled = [];
  c.cancelAnimationFrame = id => canceled.push(id);
  c.clearTimeout = id => canceled.push(id);
  c.ForgedFx = { setScrolling(grid, scrolling) {
    assert.strictEqual(grid, box);
    assert.equal(scrolling, false);
  } };
  vm.runInContext(source.match(/^function stopInventoryScroll\([^]*?^}/m)[0], c);
  c.UI.inventoryScrollTimer = 11;
  c.UI.inventoryDetailRefreshPending = true;
  box.__virtualScrollFrame = 12;
  box._invPaintNext = {};
  c.stopInventoryScroll(box);
  c.UI.tab = 'gems';
  c.renderInventory(true);
  assert.deepEqual(canceled, [12, 11]);
  assert.equal(c.UI.inventoryScrolling, false);
  assert.equal(c.UI.inventoryDetailRefreshPending, false);
  assert.equal(box._invPaintNext, null);
  assert.deepEqual(calls, { html: 0, grid: 0, detail: 0, selection: 0, writes: 0 });
});

test('正常刷新不能被捲動快取吞掉：資料／篩選／pending／選取仍由完整渲染處理', () => {
  const m = mount(); m.c.renderInventory(); m.reset();
  m.c.renderInventory(); assert.equal(m.calls.grid, 1);
  m.node('inv-rarity-filter').value = '6'; m.c.renderInventory();
  assert.ok(m.box.keys.filter(k => !k.startsWith('__')).every(k => Number(k.slice(1)) % 2 === 1));
  m.reset(); m.c.renderInventory(true); assert.equal(m.calls.grid, 0);
  m.c.snapshot = { ...m.c.snapshot, items: m.c.snapshot.items.slice(1), count: 1199 };
  m.c.UI_WORKER_STATE.panelVersions.inv++; m.c.renderInventory(true);
  assert.equal(m.calls.grid, 1, '新快照必須失效');
});

test('展開／縮放／切神鑄／空篩選結果再還原會重算視窗，底部與回頂不跳格', () => {
  const m = mount(); m.c.renderInventory(); m.reset();
  m.c.UI.inventoryVisibleRows = 9; m.c.renderInventory(true);
  assert.equal(m.calls.html, 170);
  m.c.invalidateInventoryGridColumns(); m.box.clientWidth = 320; m.c.renderInventory(true);
  assert.ok(m.box.keys.includes('i84'), '縮窄後仍覆蓋9排與緩衝');
  m.c.UI.tab = 'forge'; m.c.renderInventory(true);
  assert.ok(m.box.htmls.some(h => h.endsWith(':forgeinv')));
  m.c.UI.tab = 'equip'; m.node('inv-rarity-filter').value = '10'; m.c.renderInventory();
  m.node('inv-rarity-filter').value = ''; m.c.renderInventory();
  m.box.scrollTop = 999999; m.c.renderInventory(true);
  assert.ok(m.box.keys.includes('i1199')); assert.equal(m.box.keys.at(-1), 'i1199');
  m.box.scrollTop = 0; m.c.renderInventory(true);
  assert.equal(m.box.keys[0], 'i0');
  m.reset(); m.c.renderInventory(true); assert.equal(m.calls.grid, 0);
});

test('小背包不走虛擬捲動快取', () => {
  const m = mount(20); m.c.renderInventory(); m.reset(); m.c.renderInventory(true);
  assert.equal(m.calls.html, 20); assert.equal(m.calls.grid, 1);
});

test('進入大背包時分幀補格，從目前可見排開始且每一步保持捲動高度', () => {
  const { c, box, calls } = mount();
  const frames = [];
  c.requestAnimationFrame = fn => frames.push(fn);
  c.uiRenderingSuspended = () => false;
  c.UI.inventoryEntryTab = 'equip';
  c.UI.inventoryVisibleRows = 9;
  box.scrollTop = 64 * 50;
  c.renderInventory();
  assert.equal(box.keys[1], 'i500');
  assert.equal(calls.html, 30);
  assert.equal(box._invVirtualRender, null);
  function gridRows() {
    const spacers = box.htmls.filter(html => html.startsWith('<div'));
    const spacerRows = spacers.reduce((sum, html) => sum + Number(html.match(/grid-row: span (\d+)/)[1]), 0);
    return spacerRows + (box.keys.length - spacers.length) / 10;
  }
  assert.equal(gridRows(), 120);
  while (frames.length) {
    const htmlBefore = calls.html;
    frames.shift()();
    assert.ok(calls.html - htmlBefore <= 30);
    assert.equal(gridRows(), 120);
    assert.equal(box.scrollTop, 64 * 50);
  }
  assert.equal(box.keys[1], 'i460');
  assert.equal(box.keys.at(-2), 'i629');
  assert.equal(calls.html, 170);
  assert.equal(box._invVirtualRender.first, 460);
});

test('離開背包或有新捲動時，上一個分批畫面不能蓋回去', () => {
  const { c, box, calls } = mount();
  const frames = [];
  c.requestAnimationFrame = fn => frames.push(fn);
  c.uiRenderingSuspended = () => false;
  c.UI.inventoryEntryTab = 'equip';
  c.renderInventory();
  c.UI.tab = 'gems';
  frames.shift()();
  assert.equal(calls.grid, 1);
  c.UI.tab = c.UI.inventoryEntryTab = 'equip';
  c.renderInventory();
  box.scrollTop = 64 * 90;
  c.renderInventory(true);
  assert.equal(calls.grid, 3);
  assert.equal(box.keys[1], 'i860');
  frames.shift()();
  assert.equal(calls.grid, 3);
});

test('切到另一個共用背包頁時，尚未換掉的格子不觸發上一頁的操作', () => {
  const start = source.indexOf("var cell = e.target.closest('.item-cell, .eq-slot');");
  const end = source.indexOf('    // 洗煉模式：', start);
  const calls = [];
  const c = vm.createContext({
    UI: { tab: 'equip' },
    hideTooltip() {}, isUiCommandPending: () => false, nodePendingKey: String, itemPendingKey: String,
    selectFilledCell() { calls.push('select'); }, renderDetail() {},
    sendUiCommand(name) { calls.push(name); return Promise.resolve(); }
  });
  vm.runInContext('function click(e) {' + source.slice(start, end) + '}', c);
  function click(itemSource) {
    const cell = { getAttribute: name => name === 'data-src' ? itemSource : 'item-1',
      classList: { contains: () => false } };
    c.click({ target: { closest: () => cell } });
  }
  click('forgeinv');
  assert.deepEqual(calls, []);
  click('inv');
  c.UI.tab = 'forge';
  click('inv');
  click('forgeinv');
  assert.deepEqual(calls, ['select', 'forge.placeItem']);
});

test('捲軸或容器改變實際寬度時，沒有resize事件也會重新量欄數', () => {
  const m = mount(); m.c.renderInventory(); assert.equal(m.box._invGridColumns, 10);
  m.box.clientWidth = 630; m.c.renderInventory(true);
  assert.equal(m.box._invGridColumns, 9);
  assert.equal(m.box.keys.filter(k => !k.startsWith('__')).length, 99);
});

test('神鑄共用捲動快取，切換操作或穿戴裝備來源時必須刷新', () => {
  const m = mount(); m.c.UI.tab = 'forge'; m.c.renderInventory(); m.reset();
  m.box.scrollTop = 80; m.c.renderInventory(true); assert.equal(m.calls.grid, 0);
  m.c.forgeSnapshot = { operation: 'ancient', quality: 6 }; m.c.renderInventory(true);
  assert.equal(m.calls.grid, 1);
  m.c.UI.forgeEquipment = true; m.c.renderInventory(true); assert.equal(m.calls.grid, 2);
  m.reset(); m.c.renderInventory(true); assert.equal(m.calls.grid, 0);
});

test('正式scroll繫結合併同幀事件並走捲動路徑，停止後仍補選取詳情', () => {
  const frames = [], timers = new Map(), calls = [];
  const listeners = {};
  let serial = 0;
  const box = { hasAttribute: () => true, addEventListener(name, fn, options) {
    if (name === 'scroll') assert.equal(options.passive, true);
    if (name === 'click') assert.equal(options, true);
    listeners[name] = fn;
  } };
  const c = { UI: { tab: 'equip' }, $id: () => box, inventoryBoxVisible: () => true,
    setTimeout(fn) { timers.set(++serial, fn); return serial; }, clearTimeout: id => timers.delete(id),
    requestAnimationFrame(fn) { frames.push(fn); return frames.length; },
    hideTooltip() {}, renderInventory: arg => calls.push(arg), renderDetail: () => calls.push('detail') };
  vm.createContext(c); vm.runInContext(source.slice(source.indexOf("  var inventoryGrid = $id('inventory-grid');"),
    source.indexOf('  /* 主捲動區捲動期間')), c);
  box._invPaintNext = () => {};
  listeners.scroll(); listeners.scroll(); assert.equal(frames.length, 1); assert.equal(c.UI.inventoryScrolling, true);
  assert.equal(box._invPaintNext, null);
  assert.equal(c.UI.inventoryEntryTab, 'equip');
  frames.shift()(); assert.deepEqual(calls, [true]);
  c.UI.inventoryDetailRefreshPending = true;
  assert.equal(timers.size, 1); [...timers.values()][0]();
  assert.equal(c.UI.inventoryScrolling, false); assert.equal(c.UI.inventoryDetailRefreshPending, false);
  assert.deepEqual(calls, [true, 'detail']);

  const attrs = { 'data-id': 'before', 'data-src': 'inv' };
  const cell = { getAttribute: key => attrs[key], contains: () => true };
  const target = { closest: () => cell };
  let prevented = false;
  const click = { detail: 1, target, stopPropagation: () => { prevented = true; } };
  listeners.pointerdown({ target });
  attrs['data-id'] = 'after';
  listeners.click(click);
  assert.equal(prevented, true, '節點已換裝備時，原本按下的點擊不能選中另一件');
  prevented = false;
  listeners.pointerdown({ target });
  listeners.click(click);
  assert.equal(prevented, false, '同一件裝備的點擊正常送往操作委派');
});

test('1000 件虛擬背包重用同一批實際格子，跨列只重綁進入視窗的格子', () => {
  const children = [], writes = [], created = [];
  const box = {
    insertBefore(node) { children.push(node); },
    removeChild(node) { children.splice(children.indexOf(node), 1); }
  };
  const context = {
    INVENTORY_GRID_ROW_HEIGHT: 58, INVENTORY_GRID_ROW_GAP: 6, INVENTORY_VIRTUAL_BUFFER_ROWS: 1,
    uiAsuraDualWield: () => false, clearInventoryPoolHover() {},
    syncItemGridCellsCore() {},
    bindInventoryPoolCell(cell, it, source, extra, pending) { cell.item = it.id; writes.push([cell, it.id, source, extra, pending]); },
    document: { createElement() { const node = { style: {}, setAttribute() {}, removeAttribute() {} }; created.push(node); return node; } }
  };
  vm.createContext(context);
  vm.runInContext(source.match(/^function syncInventoryCellPool\([^]*?^}/m)[0], context);
  const items = Array.from({ length: 1000 }, (_, n) => ({ id: 'item-' + n }));
  const grid = { totalRows: 100, columns: 10, rows: 4 };
  const paint = (first, last, source, reuse) => context.syncInventoryCellPool(box, first, last, grid,
    items, source, () => '', it => it.id, reuse);

  paint(0, 60, 'inv', false);
  const original = [...children];
  assert.equal(original.length, 61, '60 個格子及一個維持捲軸高度的墊片');
  assert.equal(children[0].style.gridRowEnd, 'span 100');
  writes.length = 0;
  paint(10, 70, 'inv', true);
  assert.equal(created.length, 61, '沒有建立新的格子');
  assert.deepEqual(children, original, '沒有移除或搬動已掛載的節點');
  assert.equal(writes.length, 10);
  assert.equal(writes[0][1], 'item-60');
  assert.equal(writes[0][0].style.transform, 'translateY(384px)');

  paint(940, 1000, 'forgeinv', false);
  assert.equal(created.length, 61);
  assert.deepEqual(children, original);
  assert.deepEqual(writes.at(-1).slice(1), ['item-999', 'forgeinv', '', 'item-999']);
});

test('視窗跨排只移除離開的格子並新增進入的格子，不搬動所有保留節點', () => {
  const children = [], ops = { insert: 0, remove: 0 };
  const box = {
    get firstElementChild() { return children[0] || null; },
    insertBefore(node, cursor) {
      ops.insert++;
      const old = children.indexOf(node); if (old >= 0) children.splice(old, 1);
      children.splice(cursor ? children.indexOf(cursor) : children.length, 0, node);
    },
    removeChild(node) { ops.remove++; children.splice(children.indexOf(node), 1); },
    replaceChild(node, old) { children[children.indexOf(old)] = node; }
  };
  const c = { supportsIncrementalCells: () => true, itemCellNodeFromHtml(html) {
    return { _cellHtml: html, get nextElementSibling() { return children[children.indexOf(this) + 1] || null; } };
  } };
  c.ForgedFx = { detach: () => null, attach() {}, invalidate() {} };
  vm.createContext(c);
  vm.runInContext(source.match(/^function syncItemGridCells\([^]*?^}/m)[0], c);
  vm.runInContext(source.match(/^function syncItemGridCellsCore\([^]*?^}/m)[0], c);
  c.syncItemGridCells(box, ['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'd']);
  const retained = children.slice(1); ops.insert = ops.remove = 0;
  c.syncItemGridCells(box, ['b', 'c', 'd', 'e'], ['b', 'c', 'd', 'e']);
  assert.deepEqual(children.map(n => n._cellKey), ['b', 'c', 'd', 'e']);
  assert.deepEqual(children.slice(0, 3), retained);
  assert.equal(ops.insert, 1); assert.equal(ops.remove, 1);
  c.syncItemGridCells(box, ['e', 'b', 'b'], ['E', 'B', 'B']);
  assert.deepEqual(children.map(n => n._cellHtml), ['E', 'B', 'B']);
  assert.notEqual(children[1], children[2], '重複key仍建立獨立節點');
  c.syncItemGridCells(box, [], []); assert.equal(children.length, 0);
});

test('選取狀態相同時不反覆改class，取消與神鑄切換仍清除舊標記', () => {
  let writes = 0;
  const classes = new Set(['item-cell', 'dimmed']);
  const el = { getAttribute: n => n === 'data-slot' ? 'ring' : 'i1', classList: {
    contains: n => classes.has(n),
    add(...ns) { writes++; ns.forEach(n => classes.add(n)); },
    remove(...ns) { writes++; ns.forEach(n => classes.delete(n)); }
  } };
  const c = { UI: { tab: 'equip', sel: { source: 'equip-slot', slot: 'weapon' } },
    selectionItemForGrid: () => null, selectionSlotForItem: () => 'weapon',
    selectionEquipSlotsForItem: () => ['weapon'], cellMatchesEquipSlot: () => false,
    document: { querySelectorAll: () => [el] } };
  vm.createContext(c); vm.runInContext(source.match(/^function updateSelectionUI\([^]*?^}/m)[0], c);
  c.updateSelectionUI(); assert.equal(writes, 0); assert.ok(classes.has('dimmed'));
  c.UI.sel = null; c.updateSelectionUI(); assert.equal(writes, 1); assert.ok(!classes.has('dimmed'));
  c.UI.sel = { source: 'equip-slot', slot: 'weapon' }; c.updateSelectionUI();
  c.UI.tab = 'forge'; c.updateSelectionUI(); assert.ok(!classes.has('dimmed'));
});
