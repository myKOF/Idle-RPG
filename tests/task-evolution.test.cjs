'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createEngine} = require('../scripts/sim/engine');
const {useTaskFormat13} = require('./helpers/task-v13.cjs');

function setup() {
  const e = createEngine({seed: 31}).boot(null), c = e.ctx, p = c.G.player;
  p.level = 1000; p.reincarnations = 10; p.gold = 1e15;
  p.skillMastery = {level: 1000, xp: 0}; c.G.tower.highest = 150;
  return {e, c, p};
}
/* 任務表會增刪重排、獎勵也會調整：三個飛刀任務依類型／參數定位，獎勵讀定義。 */
const KIND = {
  tier2: t => t.type === 'skillTier' && t.param === 'knife' && t.count === 2,
  tier3: t => t.type === 'skillTier' && t.param === 'knife' && t.count === 3,
  ult: t => t.type === 'skillUlt' && t.param === 'knife:petalStorm'
};
const BAL = { scrap: p => p.scrap, gold: p => p.gold, essence: p => p.essence };
function bal(c, p, def) { return def.rewardType === 'merchantInvitation' ? c.merchantInvitationCount(p) : BAL[def.rewardType] ? BAL[def.rewardType](p) : null; }
function select(c, kind) {
  const idx = c.TASKS.findIndex(KIND[kind]);
  assert.ok(idx >= 0); c.G.taskState.idx = idx; return c.TASKS[idx];
}
function maxNormal(e, c) {
  for (let tier = 0; tier < c.SKILLS2.knife.tiers.length; tier++) {
    assert.equal(e.cmd('skill2.max', {group: 'knife', tier}).result, true);
  }
}

test('三個指定任務與獎勵參數符合使用者確認內容', () => {
  const {c} = setup();
  const defs = ['tier2','tier3','ult'].map(k => select(c, k));
  assert.deepEqual(defs.map(t => [t.type,t.param,t.count]), [
    ['skillTier','knife',2], ['skillTier','knife',3], ['skillUlt','knife:petalStorm',1]]);
  assert.ok(defs.every(t => t.rewardQty > 0));
  assert.ok(defs[0].order < defs[1].order && defs[1].order < defs[2].order);
});

test('普通進階必須實際學會指定階，無須裝配；實際發放表定獎勵，領取不重複', () => {
  const {e,c,p} = setup();
  p.loadout = [];
  const first = select(c, 'tier2'), scrap = bal(c, p, first);
  assert.equal(c.taskProgressFor(first), 1);
  assert.ok(e.cmd('task.claim').result.err);
  assert.equal(bal(c, p, first), scrap);
  assert.equal(c.skills2Learn('thrust',0), null);
  assert.equal(c.taskProgressFor(first), 1, '其他技能不算飛刀進化');
  assert.equal(c.skills2Learn('knife',1), null);
  assert.equal(c.taskQuickView().ready, true);
  assert.equal(e.cmd('task.claim').result.claimed, first.order);
  assert.equal(bal(c, p, first), scrap + first.rewardQty);
  assert.ok(e.cmd('task.claim').result.err, '下一項任務尚未完成');
  assert.equal(bal(c, p, first), scrap + first.rewardQty);

  const second = select(c, 'tier3');
  assert.equal(c.taskProgressFor(second), 2);
  assert.ok(e.cmd('task.claim').result.err);
  assert.equal(c.skills2Learn('knife',2), null);
  assert.equal(e.panel('task').tasks[c.TASKS.indexOf(second)].ready, true);
  const gold = bal(c, p, second);
  assert.equal(e.cmd('task.claim').result.claimed, second.order);
  assert.equal(bal(c, p, second), gold + second.rewardQty);
  assert.ok(e.cmd('task.claim').result.err);
  assert.equal(bal(c, p, second), gold + second.rewardQty);
});

test('更高普通階符合前階目標，未領前重置／降級重新計算；錯誤群組不達成', () => {
  const {c,p} = setup();
  const first = select(c, 'tier2'), second = c.TASKS.find(KIND.tier3);
  for (let tier = 1; tier <= 3; tier++) assert.equal(c.skills2Learn('knife',tier), null);
  assert.equal(c.taskProgressFor(first), 4);
  assert.equal(c.taskProgressFor(second), 4);
  for (let tier = 3; tier >= 1; tier--) assert.equal(c.skills2Downgrade('knife',tier), null);
  assert.equal(c.taskQuickView().ready, false);
  assert.equal(c.taskProgressFor({type:'skillTier',param:'missing'}), 0);
  p.skills2.levels = {};
  assert.equal(c.taskProgressFor(first), 0, '重置後未學習，不再保留免費初始等級');
  assert.equal(c.taskQuickView().ready, false);
});

test('暴雨梨花需學會指定終極，其他選項不算；券累加、面板更新、防重複與存讀', () => {
  const {e,c,p} = setup();
  const goal = select(c, 'ult');
  const petal = c.sgUltIndexOfId('knife','petalStorm'), other = c.SKILLS2.knife.ult.findIndex((u,i) => i !== petal);
  c.addMerchantInvitations(7);
  maxNormal(e,c);
  p.loadout = [];
  assert.equal(c.taskProgressFor(goal), 0, '只有解鎖尚未學會不算');
  assert.ok(e.cmd('task.claim').result.err);
  assert.equal(c.skills2UltPick('knife',other), null);
  assert.equal(c.taskProgressFor(goal), 0, '死亡收割者不算暴雨梨花');
  const current = c.skills2Ult('knife');
  const cost = c.skills2UltCost('knife',petal,0);
  assert.equal(c.skills2UltSwitch('knife',petal,current.idx,current.lv,cost), null);
  assert.equal(c.taskProgressFor(goal), 1);
  c.UI.dirty.tower = false;
  assert.equal(e.cmd('task.claim').result.claimed, goal.order);
  const want = 7 + goal.rewardQty;
  assert.equal(c.merchantInvitationCount(p), want);
  assert.equal(c.UI.dirty.tower, true);
  assert.ok(e.cmd('task.claim').result.err);
  assert.equal(c.merchantInvitationCount(p), want);
  const loaded = createEngine({seed:31}).boot(JSON.parse(e.saveJson())).ctx;
  assert.equal(loaded.G.taskState.idx, c.TASKS.indexOf(goal) + 1);
  assert.equal(loaded.merchantInvitationCount(loaded.G.player), want);
});

test('歷史格式2飛刀遷移的全部合法舊索引保持正確；新局及完整遷移鏈不變', () => {
  const {c} = setup();
  useTaskFormat13(c);
  const previous = Array.from(c.TASKS).filter(t=>t.type!=='attributePoints').map(t=>({...t,order:t.order-1})).filter(t => t.type !== 'defenseBoth' && t.type !== 'towerFloor' && t.order !== 7 && t.order !== 17 && t.order !== 18 && t.order !== 19 && ![12,13,15].includes(t.order));
  previous.splice(13,0,previous.splice(5,1)[0]);
  const oldTasks = previous.filter(t => t.type !== 'skillTier' && t.type !== 'skillUlt');
  const historical = {version:2,migrations:c.SAVE_SCHEMA_MIGRATIONS.filter(m=>m.to<=2)};
  for (const version of [0,1]) for (let idx = 0; idx <= 40; idx++) {
    const old = c.newGameState(); old.saveSchema = version; old.taskState.idx = idx;
    const want = idx + (idx > 4 ? 1 : 0) + (idx > 8 ? 1 : 0) + (idx > 24 ? 1 : 0);
    c.applySaveSchemaMigrations(old,version,historical);
    const out = old;
    assert.equal(out.taskState.idx, want, `格式${version}，舊索引${idx}`);
    if (idx < 40 && ![4,8,24].includes(idx)) assert.equal(previous[want].name, oldTasks[idx].name);
    assert.equal(out.saveSchema, 2);
    c.applySaveSchemaMigrations(out,2,historical);
    assert.equal(out.taskState.idx, want, '重複讀檔不再平移');
  }
  for (const idx of [0,4,9,26,48]) {
    const fresh = c.newGameState(); fresh.taskState.idx = idx;
    assert.equal(c.migrateSave(fresh).taskState.idx, idx);
  }
  const legacy = c.newGameState(); delete legacy.saveSchema; delete legacy.taskInsertChestRelicV1;
  legacy.taskState.idx = 38;
  assert.equal(c.migrateSave(legacy).taskState.idx, 55, '先處理舊38→40項，再轉43、46、48、50及54項');
});

test('新任務導航會進技能頁並展開指定飛刀階級／終極選項', () => {
  const {c} = setup();
  let tab;
  const node = {getClientRects:()=>[{}],matches:()=>false,closest:()=>null,focus(){}};
  const context = {
    UI:{sgBrowse:{filter:'fire',gid:'fireball'}}, SKILLS2:c.SKILLS2, sgUltIndexOfId:c.sgUltIndexOfId,
    $id:id=>id==='ui-shell'?{classList:{contains:()=>false}}:{hidden:false,querySelectorAll:()=>[]},
    document:{querySelector:()=>node},getComputedStyle:()=>({visibility:'visible'}),
    closeQuestModal(){},switchTab:value=>{tab=value;},
    window:{addEventListener(){},removeEventListener(){}}, MutationObserver:class {observe(){} disconnect(){}}
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../js/quest-guide.js'),'utf8'), context);
  for (const [kind,focus,index] of [['tier2','tier',1],['tier3','tier',2],['ult','ult',c.sgUltIndexOfId('knife','petalStorm')]]) {
    context.QuestGuide.follow(c.TASKS.find(KIND[kind]));
    assert.equal(tab,'skills');
    assert.equal(context.UI.sgBrowse.gid,'knife');
    assert.equal(context.UI.sgBrowse.filter,'all');
    assert.equal(context.UI.sgBrowse.focus,focus);
    assert.equal(context.UI.sgBrowse[focus==='tier'?'tier':'ultFocus'],index);
  }
});
