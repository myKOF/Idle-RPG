'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { extractFunction } = require('./helpers/battle-scene.cjs');
const { createEngine } = require('../scripts/sim/engine');
const source = fs.readFileSync(require.resolve('../js/battle-renderer.js'), 'utf8');
const flush = () => new Promise(setImmediate);

function renderer() {
  let now = 0, hidden = false;
  const played = [], warnings = [];
  const S = {ready:true,layers:{},player:{dead:false},fx:[]};
  const c = vm.createContext({S,Math,POS_BUFFER_MS:100,LEVEL_UP_QUEUE_MAX:10,LEVEL_UP_GAP_MS:200,
    nowMs:()=>now,documentHidden:()=>hidden,loadLevelUpPreset:()=>Promise.resolve({id:'level-up'}),
    spawnLevelUpPreset:p=>played.push({at:now,id:p.id}),console:{warn:e=>warnings.push(e)},
    killFx(){},sweepOrphanFxNodes(){}});
  for (const f of ['onLevelUp','tickLevelUpQueue','clearAllFx']) vm.runInContext(extractFunction(source,f),c);
  return {c,S,played,warnings,setHidden:v=>{hidden=v;},async at(t){now=t;c.tickLevelUpQueue();await flush();}};
}

test('1／10／100級事件每200ms播一次，缺count沿舊事件一次；第一則沿位置緩衝', async () => {
  for (const count of [undefined,1,10,100]) {
    const r = renderer(); r.c.onLevelUp({level:101,count});
    await r.at(99); assert.equal(r.played.length,0);
    await r.at(100); assert.equal(r.played.length,1);
    await r.at(299); assert.equal(r.played.length,1);
    for(let i=1;i<15;i++) await r.at(100+i*200);
    const n=count===undefined?1:Math.min(10,count);
    assert.equal(r.played.length,n);
    assert.deepEqual(r.played.map(x=>x.at),Array.from({length:n},(_,i)=>100+i*200));
    assert.equal(r.S.levelUpPending,0);
  }
});

test('播放期間可補入，等待數始終最多十次；下一則事件不重設播放節拍', async () => {
  const r=renderer();r.c.onLevelUp({count:10});
  await r.at(100);await r.at(300);await r.at(500);
  assert.equal(r.S.levelUpPending,7);
  r.c.onLevelUp({count:100});assert.equal(r.S.levelUpPending,10);
  r.c.onLevelUp({count:100});assert.equal(r.S.levelUpPending,10);
  await r.at(699);assert.equal(r.played.length,3);
  for(let i=0;i<11;i++)await r.at(700+i*200);
  assert.equal(r.played.length,13);assert.equal(r.S.levelUpPending,0);
  // 空佇列在最近一次播放之後收到事件，仍守住200ms間距。
  const s=renderer();s.c.onLevelUp({});await s.at(100);await s.at(120);
  s.c.onLevelUp({});await s.at(299);assert.equal(s.played.length,1);
  await s.at(300);assert.equal(s.played.length,2);
});

test('冷載入只發一次，期間追加受十次上限；載入完成後不齊發，掉幀不追播', async () => {
  const r=renderer();let resolve,loads=0;
  const loading=new Promise(done=>{resolve=done;});
  r.c.loadLevelUpPreset=()=>{loads++;return loading;};
  r.c.onLevelUp({count:5});await r.at(100);
  r.c.onLevelUp({count:100});await r.at(500);await r.at(5000);
  assert.equal(loads,1);assert.equal(r.S.levelUpPending,10);assert.equal(r.played.length,0);
  resolve({id:'level-up'});await flush();assert.equal(r.played.length,1);
  await r.at(5199);assert.equal(r.played.length,1);
  await r.at(5200);assert.equal(r.played.length,2);
  await r.at(20000);assert.equal(r.played.length,3,'單幀最多播一次');
});

test('暫停保留佇列，載入途中暫停也不播；恢復後繼續200ms節拍', async () => {
  const r=renderer();r.c.onLevelUp({count:3});r.S.paused=true;
  await r.at(1000);assert.equal(r.played.length,0);assert.equal(r.S.levelUpPending,3);
  r.S.paused=false;await r.at(1100);assert.equal(r.played.length,1);
  let resolve;r.c.loadLevelUpPreset=()=>new Promise(done=>{resolve=done;});await r.at(1300);
  r.S.paused=true;resolve({id:'level-up'});await flush();assert.equal(r.played.length,1);
  assert.equal(r.S.levelUpPending,2);r.S.paused=false;
  r.c.loadLevelUpPreset=()=>Promise.resolve({id:'level-up'});await r.at(2100);await r.at(2300);
  assert.deepEqual(r.played.map(x=>x.at),[1100,2100,2300]);
});

test('清場／隱藏／死亡取消，晚到載入不重啟；新場次仍可播放', async () => {
  for(const stop of [r=>r.c.clearAllFx(),r=>r.setHidden(true),r=>{r.S.player.dead=true;},r=>{r.S.ready=false;}]) {
    const r=renderer();let resolve;
    r.c.loadLevelUpPreset=()=>new Promise(done=>{resolve=done;});
    r.c.onLevelUp({count:10});await r.at(100);stop(r);await r.at(200);
    r.setHidden(false);r.S.player.dead=false;r.S.ready=true;
    resolve({id:'level-up'});await flush();assert.equal(r.played.length,0);assert.equal(r.S.levelUpPending,0);
    r.c.loadLevelUpPreset=()=>Promise.resolve({id:'level-up'});
    r.c.onLevelUp({});await r.at(300);assert.equal(r.played.length,1);
  }
});

test('載入失敗清除待播，下一次升級可重試', async () => {
  const r=renderer();r.c.loadLevelUpPreset=()=>Promise.reject(Error('offline'));
  r.c.onLevelUp({count:10});await r.at(100);
  assert.equal(r.played.length,0);assert.equal(r.S.levelUpPending,0);assert.equal(r.S.levelUpLoading,false);
  assert.equal(r.warnings.length,1);r.c.loadLevelUpPreset=()=>Promise.resolve({id:'level-up'});
  r.c.onLevelUp({});await r.at(300);assert.equal(r.played.length,1);
});

test('清場後新事件可共用冷載入，舊場次回覆不會清除或消耗新佇列', async () => {
  const r=renderer();let resolve;
  const loading=new Promise(done=>{resolve=done;});r.c.loadLevelUpPreset=()=>loading;
  r.c.onLevelUp({count:10});await r.at(100);r.c.clearAllFx();
  r.c.onLevelUp({count:2});await r.at(200);
  resolve({id:'level-up'});await flush();assert.equal(r.played.length,1);assert.equal(r.S.levelUpPending,1);
  await r.at(400);assert.equal(r.played.length,2);assert.equal(r.S.levelUpPending,0);
});

test('原生Worker連升10／100級仍單則事件帶實際count，讀檔靜默不送', () => {
  for(const count of [1,10,100]) {
    const e=createEngine({seed:42}).boot(null),c=e.ctx,p=e.state().player;
    c.FIELD.monsters=[];c.FIELD.monster=null;c.shimDrainUrgentVisualEvents();e.events();
    p.level=1;p.xp=0;
    for(let level=1;level<=count;level++)p.xp+=c.xpForLevel(level);
    assert.equal(c.settlePlayerXp(),count);
    const events=c.shimDrainUrgentVisualEvents().filter(x=>x.kind==='levelup');
    assert.equal(events.length,1);assert.equal(events[0].level,count+1);assert.equal(events[0].count,count);
    p.xp=c.xpForLevel(p.level);c.settlePlayerXp({silent:true});
    assert.equal(c.shimDrainUrgentVisualEvents().filter(x=>x.kind==='levelup').length,0);
  }
});
