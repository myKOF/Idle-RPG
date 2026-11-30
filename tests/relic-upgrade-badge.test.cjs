'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createEngine } = require('../scripts/sim/engine');
const root = path.resolve(__dirname, '..');

function mount(cachedPlayer = null) {
  const badge = { hidden: true }, ready = [], subscribers = [], pending = new Set();
  let player = cachedPlayer, exists = true;
  const c = { console, UI: { tab: 'equip' }, esc: String,
    document: { readyState: 'loading', addEventListener: (name, fn) => { if (name === 'DOMContentLoaded') ready.push(fn); } },
    $id: id => id === 'relic-upgrade-badge' && exists ? badge : null,
    peekUiPanelData: () => player && ({ player }),
    MSG_OUT: { PANEL: 'panel' }, WorkerBridge: { on: (name, fn) => { assert.equal(name, 'panel'); subscribers.push(fn); } },
    nodePendingKey: key => key, isUiCommandPending: key => pending.has(key)
  };
  vm.createContext(c);
  for (const name of ['relic_data', 'relic', 'ui-relic']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'js', name + '.js'), 'utf8'), c);
  }
  ready.forEach(fn => fn());
  return { c, badge, pending, subscribers, removeBadge: () => { exists = false; },
    header(value) { player = value; subscribers.forEach(fn => fn({ name: 'header', data: { player } })); } };
}

test('未進遺物頁也隨header更新；只訂閱一次，開頁不消除可升級提示', () => {
  const s = mount();
  assert.equal(s.badge.hidden, true);
  s.c.bindRelicUpgradeBadge(); s.c.bindRelicUpgradeBadge();
  assert.equal(s.subscribers.length, 1);
  s.header({ relics: { 1: { lv: 1, n: 1 } } });
  assert.equal(s.c.UI.tab, 'equip'); assert.equal(s.badge.hidden, false);
  s.c.UI.tab = 'relics'; s.c.renderRelics();
  assert.equal(s.badge.hidden, false);
  s.subscribers[0]({ name: 'inv', data: {} });
  assert.equal(s.badge.hidden, false, '其他面板不可清掉提示');
  s.header(null); assert.equal(s.badge.hidden, true);
  s.header({ relics: { 1: { lv: 1, n: 1 } } });
  s.subscribers[0]({ name: 'header' }); assert.equal(s.badge.hidden, true);
  s.removeBadge(); assert.doesNotThrow(() => s.header({ relics: {} }));
});

test('已快取header於綁定時即顯示；所有遺物按實際上限和下一級費用判斷，且只讀', () => {
  const s = mount({ relics: { 1: { lv: 1, n: 1 } } });
  assert.equal(s.badge.hidden, false);
  for (const r of s.c.RELICS) {
    const max = r.levels.length;
    for (const lv of [0, 1, max - 1, max]) {
      const cost = lv < max ? r.levels[lv].cost : 0;
      for (const n of [0, Math.max(0, cost - 1), cost, cost + 1]) {
        const p = { relics: { [r.id]: { lv, n } } }, before = JSON.stringify(p);
        s.header(p);
        assert.equal(s.badge.hidden, !(lv > 0 && lv < max && n >= cost), `${r.id}: lv${lv}, n${n}`);
        assert.equal(JSON.stringify(p), before);
      }
    }
  }
  s.header({}); assert.equal(s.badge.hidden, true);
});

test('升級等待期間隱藏該件提示，其他可升級遺物仍可提示，等待釋放恢復', () => {
  const s = mount(), p = { relics: { 1: { lv: 1, n: 1 } } };
  s.header(p); assert.equal(s.badge.hidden, false);
  s.c._relicUiBusy[1] = true; s.c.renderRelics(); assert.equal(s.badge.hidden, true);
  p.relics[2] = { lv: 1, n: 1 }; s.header(p); assert.equal(s.badge.hidden, false);
  s.pending.add('relic:2'); s.header(p); assert.equal(s.badge.hidden, true);
  delete s.c._relicUiBusy[1]; s.c.renderRelics(); assert.equal(s.badge.hidden, false);
  s.pending.clear(); s.header({ relics: {} }); assert.equal(s.badge.hidden, true);
});

test('正式Worker取得及升級快照：首次解鎖不提示，累積足額顯示，扣件後收起，再足額恢復', () => {
  const e = createEngine({ seed: 121 }).boot(null), s = mount();
  const refresh = () => s.header(e.panel('header').player);
  refresh(); assert.equal(s.badge.hidden, true);
  e.ctx.relicGrant(1, 1); refresh(); assert.equal(s.badge.hidden, true);
  e.ctx.relicGrant(1, 1); refresh(); assert.equal(s.badge.hidden, false);
  const result = e.cmd('relic.upgrade', { relicId: 1 });
  assert.equal(result.ok, true); assert.equal(result.result, null);
  refresh(); assert.equal(s.badge.hidden, true);
  assert.equal(e.ctx.G.player.relics[1].lv, 2);
  assert.equal(e.ctx.G.player.relics[1].n, 0);
  e.ctx.relicGrant(1, e.ctx.relicNextCost(1)); refresh(); assert.equal(s.badge.hidden, false);
});
