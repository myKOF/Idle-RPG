'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const uiSource = fs.readFileSync(path.join(root, 'js', 'ui.js'), 'utf8');
const workerSource = fs.readFileSync(path.join(root, 'js', 'worker', 'sim.worker.js'), 'utf8');

function extractFunction(source, name) {
  const start = source.indexOf('function ' + name + '(');
  assert.notEqual(start, -1, 'missing function ' + name);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  assert.fail('unterminated function ' + name);
}

test('selected inventory item survives an ordinary panel refresh with detail data', () => {
  const item = {
    id: 'inv-1',
    rarity: 3,
    slot: 'weapon',
    level: 10,
    name: 'Test weapon',
    affixes: [{ key: 'atkFlat', val: 12 }]
  };

  const context = {
    G: { inventory: [item], settings: {}, equipment: {} },
    INV_CELL_FIELDS: ['id', 'rarity', 'slot', 'level', 'upgrade', 'synthesized',
      'locked', 'name', 'weaponType', 'enchant', 'enchants', 'kind'],
    INV_DETAIL_MAX: 200,
    getItemAncientCount: () => 0,
    inventoryCapacityNow: () => 100,
    viewedEquipment: () => ({}),
    UI: { sel: { id: item.id, source: 'inv' } },
    rememberEquipmentSelection: () => { context.selectionSaved = context.UI.sel; },
    UI_WORKER_STATE: {
      panels: { inv: null, equip: { equipment: {} } },
      panelRequests: {},
      panelQueued: {},
      panelRequestSeq: {},
      panelResponseSeq: {}
    },
    document: { getElementById: () => null },
    isInternalServer: () => true,
    $id: () => null,
    validUiPanelKey: key => key === 'inv',
    hasOwnUiState: (object, key) => Object.prototype.hasOwnProperty.call(object, key),
    WorkerBridge: {
      requestPanel: (key, params) => {
        context.sentPanel = { key, params };
        return true;
      }
    },
    peekUiPanelData: key => context.UI_WORKER_STATE.panels[key],
    equipViewEquipment: snapshot => snapshot && snapshot.equipment ? snapshot.equipment : {}
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, 'js/data.js'), 'utf8'), context);
  vm.runInContext([
    extractFunction(workerSource, 'inventoryCellView'),
    extractFunction(workerSource, 'buildInventoryPanel'),
    extractFunction(uiSource, 'inventoryViewItems'),
    extractFunction(uiSource, 'inventoryViewItem'),
    extractFunction(uiSource, 'mergeUiPanelParams'),
    extractFunction(uiSource, 'activeUiPanelParams'),
    extractFunction(uiSource, 'requestPanelData'),
    extractFunction(uiSource, 'inventoryForgeMode'),
    extractFunction(uiSource, 'findItemById'),
    extractFunction(uiSource, 'findSelItem'),
    extractFunction(uiSource, 'resolvePendingInventorySelection')
  ].join('\n'), context);

  // This is the intentionally compact ordinary response: no details are sent.
  context.UI_WORKER_STATE.panels.inv = context.buildInventoryPanel({});
  assert.equal(context.UI_WORKER_STATE.panels.inv.details, null);
  assert.equal(context.findSelItem(), null);

  // Execute the real request path without passing detailIds explicitly.
  context.requestPanelData('inv', true);
  assert.equal(context.sentPanel.key, 'inv');
  assert.deepEqual(Array.from(context.sentPanel.params.detailIds), [item.id]);
  context.resolvePendingInventorySelection(context.UI_WORKER_STATE.panels.inv);
  assert.equal(context.UI_WORKER_STATE.panelQueued.inv, undefined, '確認已有明細請求時不重送');

  // Execute the real worker projection with the request params, then resolve the selection.
  context.UI_WORKER_STATE.panels.inv = context.buildInventoryPanel(context.sentPanel.params);
  assert.equal(context.UI_WORKER_STATE.panels.inv.details[item.id], item);
  assert.equal(context.findSelItem(), item);
  assert.equal(context.findSelItem().affixes[0].val, 12);

  // 選取還在，切頁期間裝備已被分解。明細缺失且摘要確認不存在時才清除選取。
  context.resolvePendingInventorySelection(null);
  assert.equal(context.UI.sel.id, item.id);
  context.G.inventory = [];
  context.UI_WORKER_STATE.panels.inv = context.buildInventoryPanel(context.sentPanel.params);
  context.resolvePendingInventorySelection(context.UI_WORKER_STATE.panels.inv);
  assert.equal(context.UI.sel, null);
  assert.equal(context.selectionSaved, null);
  assert.equal(context.UI_WORKER_STATE.panelQueued.inv, undefined);
});

test('懸停明細沿用大量背包的格線，排隊的完整快照仍會送出', () => {
  const items = Array.from({ length: 650 }, (_, i) => ({ id: 'gear-' + i }));
  const snapshot = { items, count: items.length, cap: 800 };
  const sent = [];
  let receivePanel;
  const context = vm.createContext({
    UI: { tab: 'equip', dirty: {}, sel: { source: 'inv', id: items[0].id } },
    UI_WORKER_STATE: {
      panels: { inv: snapshot }, panelVersions: { inv: 6 }, panelRequests: {}, panelQueued: {},
      panelRequestSeq: {}, panelResponseSeq: {}
    },
    MSG_OUT: { PANEL: 'panel' },
    WorkerBridge: {
      on(_type, fn) { receivePanel = fn; },
      requestPanel(_key, params) { sent.push(params); return true; }
    },
    activeUiPanelParams: () => ({ detailIds: [items[0].id] }),
    validUiPanelKey: key => key === 'inv',
    uiPanelRefreshScheduled: false,
    uiRenderingSuspended: () => false,
    renderInventory: () => assert.fail('只取明細不需要重畫格線'),
    inventoryGridSnapshotEqual: () => assert.fail('只取明細不需要比對整包裝備'),
    renderDetail() {}, releaseUiPendingByPanel() {}
  });
  const sourceStart = uiSource.indexOf('WorkerBridge.on(MSG_OUT.PANEL,');
  const sourceEnd = uiSource.indexOf("WorkerBridge.on('workerDead'", sourceStart);
  vm.runInContext([
    extractFunction(uiSource, 'mergeUiPanelParams'),
    extractFunction(uiSource, 'requestPanelData'),
    uiSource.slice(sourceStart, sourceEnd)
  ].join('\n'), context);

  context.requestPanelData('inv', true, { items: false, detailIds: [items[1].id] });
  assert.equal(sent[0].items, false);
  assert.deepEqual(Array.from(sent[0].detailIds), [items[0].id, items[1].id]);
  assert.equal(context.requestPanelData('inv', true), 2, '裝備指令須等待下一份完整快照');
  context.requestPanelData('inv', true, { items: false, detailIds: [items[2].id] });
  const details = { [items[0].id]: { ...items[0], affixes: [] } };
  receivePanel({ name: 'inv', data: { items: [], details } });
  assert.equal(context.UI_WORKER_STATE.panels.inv, snapshot);
  assert.equal(snapshot.items, items);
  assert.equal(snapshot.details, details);
  assert.equal(context.UI_WORKER_STATE.panelVersions.inv, 6);
  assert.equal(context.UI_WORKER_STATE.panelResponseSeq.inv, 1);
  assert.notEqual(sent[1].items, false);
  assert.ok(sent[1].detailIds.includes(items[2].id));
});
