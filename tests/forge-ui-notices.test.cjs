'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createEngine } = require('../scripts/sim/engine');
const ui = fs.readFileSync(path.join(__dirname, '../js/ui.js'), 'utf8');

function harness() {
  const engine = createEngine({ seed: 81 }).boot();
  const c = engine.ctx;
  for (const name of ['nfPartDescHTML', 'nfPartSlotsHTML', 'nfPartsListHTML', 'updateForgeAddBadge', 'bindWorkerUiState']) {
    const start = ui.indexOf('function ' + name + '(');
    assert.ok(start >= 0);
    vm.runInContext(ui.slice(start, ui.indexOf('\n}', start) + 2), c);
  }
  c.pendingUiButtonAttributes = () => '';
  c.furnacePendingKey = String;
  c.partIconHTML = () => '';
  const nf = c.G.newForge;
  nf.partLevels = c.G.factory.partLevels;
  return { engine, c, nf };
}

/* 零件與核心數值由使用者調整（核心每級 7.5+5、太古精華 40+20…），期望字串由零件說明與核心值推導：
   說明裡的數值（已含機率折半）× 核心加成總和 = 綠色括號內的額外百分點。 */
function expectedDesc(c, p, cores, coreLv) {
  const desc = c.partDesc(p), m = desc.match(/([\d.]+)%/), base = Number(m[1]);
  const extra = Math.round(base * cores * c.partValueForLevel('furnaceCore', coreLv) / 100 * 100) / 100;
  return { html: desc.replace(m[0], m[0] + '<span style="color:var(--good)">(+' + extra + '%)</span>'), extra };
}

test('逐爐tips保留原值，核心額外百分點以綠色括號顯示，與權威效果一致', () => {
  const { c, nf } = harness();
  nf.partLevels.speedGear = 7;
  nf.partLevels.furnaceCore = 7;
  const fu = { id: 1, partSlots: 4, parts: [{ key: 'speedGear' }, { key: 'furnaceCore' }, { key: 'furnaceCore' }] };
  const p = { key: 'speedGear', level: 7 };
  const e7 = expectedDesc(c, p, 2, 7);
  assert.equal(c.nfPartDescHTML(p, fu, nf, {}), e7.html);
  const speed = c.partValue(p);
  assert.ok(Math.abs(c.newForgePartBonus(fu, 'speedGear') - (speed + e7.extra)) < 1e-9, '顯示的額外值與權威效果一致');
  nf.partLevels.furnaceCore = 1;
  assert.equal(c.nfPartDescHTML(p, fu, nf, {}), expectedDesc(c, p, 2, 1).html);
  const other = { parts: [{ key: 'speedGear' }] };
  assert.equal(c.nfPartDescHTML(p, other, nf, {}), c.partDesc(p));
  assert.equal(c.nfPartDescHTML({ key: 'furnaceCore', level: 1 }, fu, nf, {}), c.partDesc({ key: 'furnaceCore', level: 1 }));
});

test('核心加成涵蓋不同零件與機率折半，裝配清單以目標爐預覽，HTML屬性安全', () => {
  const { c, nf } = harness();
  nf.partLevels.furnaceCore = 3;
  const fu = { id: 1, partSlots: 3, parts: [{ key: 'ancientEssenceRate' }, { key: 'furnaceCore' }] };
  const before = JSON.stringify(c.G);
  const anc = expectedDesc(c, { key: 'ancientEssenceRate', level: 1 }, 1, 3);
  assert.equal(c.nfPartDescHTML({ key: 'ancientEssenceRate', level: 1 }, fu, nf, {}), anc.html);
  assert.equal(c.nfPartDescHTML({ key: 'gemCollector', level: 1 }, fu, nf, {}), expectedDesc(c, { key: 'gemCollector', level: 1 }, 1, 3).html);
  const tip = '&lt;span style=&quot;color:var(--good)&quot;&gt;(+' + anc.extra + '%)&lt;/span&gt;';
  for (const html of [c.nfPartSlotsHTML(fu, nf, {}, {}), c.nfPartsListHTML(fu, {}, nf)]) {
    assert.ok(html.includes(tip), '提示框內的綠色括號已跳脫');
    assert.doesNotMatch(html, /data-tip="[^"]*<span style="/);
  }
  assert.equal(JSON.stringify(c.G), before, '顯示不改存檔');
});

test('驚嘆號隨目前上限、增刪、轉生及最大12座切換，快照未齊保持隱藏', () => {
  const { c, nf } = harness();
  const badge = { hidden: true };
  const panels = { header: { player: { reincarnations: 0 } }, newforge: { newForge: nf } };
  c.$id = id => id === 'forge-add-badge' ? badge : null;
  c.peekUiPanelData = name => panels[name];
  for (const [turns, count, visible] of [[0, 0, true], [0, 1, true], [0, 2, false], [1, 2, true], [1, 3, false], [10, 11, true], [10, 12, false], [100, 12, false]]) {
    panels.header.player.reincarnations = turns;
    nf.furnaces = Array(count).fill({});
    c.updateForgeAddBadge();
    assert.equal(!badge.hidden, visible, `${turns}轉${count}座`);
  }
  delete panels.header; c.updateForgeAddBadge(); assert.equal(badge.hidden, true);
  delete panels.newforge; c.updateForgeAddBadge(); assert.equal(badge.hidden, true);
  c.$id = () => null; assert.doesNotThrow(() => c.updateForgeAddBadge());
});

test('非熔爐頁收到header／newforge快照即更新驚嘆號，無須訂閱大佇列', () => {
  const { c, nf, engine } = harness();
  const badge = { hidden: true }, handlers = {};
  c.$id = id => id === 'forge-add-badge' ? badge : null;
  c.WorkerBridge = { on: (key, fn) => { handlers[key] = fn; } };
  c.UI_WORKER_STATE = { panels: {}, panelRequests: {}, panelResponseSeq: {}, panelVersions: {}, panelQueued: {} };
  c.UI = { tab: 'skills', dirty: {} };
  c.peekUiPanelData = name => c.UI_WORKER_STATE.panels[name];
  c.validUiPanelKey = () => true;
  for (const name of ['handleWorkerDead', 'handleWorkerRestarting', 'handleWorkerRestarted', 'hideWorkerDeadNotice',
    'updateWorkerSafeModeMarker', 'refreshUiPanelSubscriptions', 'requestPanelData', 'releaseUiPendingByPanel',
    'showPendingTowerResultModalIfReady', 'updateForgeChestBadge', 'updateForgeTabGlow', 'showForgeRebuildNotice', 'markNewForgeTabSeenIfNeeded']) c[name] = () => {};
  c.bindWorkerUiState();
  const send = name => handlers[c.MSG_OUT.PANEL]({ name, data: engine.panel(name) });
  nf.furnaces = [{}, {}]; send('newforge'); assert.equal(badge.hidden, true);
  send('header'); assert.equal(badge.hidden, true);
  c.G.player.reincarnations = 1; send('header'); assert.equal(badge.hidden, false);
  engine.cmd('newforge.addFurnace'); send('newforge'); assert.equal(badge.hidden, true);
  engine.cmd('newforge.removeFurnace', { furnaceId: nf.furnaces[2].id }); send('newforge'); assert.equal(badge.hidden, false);
});
