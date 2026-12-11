'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname,'../js/ui.js'), 'utf8');
const {createEngine} = require('../scripts/sim/engine.js');

function controls() {
  const handlers = {}, calls = [];
  let now = 0, timer = null, used = 10000;
  const listen = (key, f) => { handlers[key] = f; };
  const classes = () => ({toggle(key,v){this[key]=v;}});
  const balance = {classList:classes(), 'aria-expanded':'false',
    addEventListener:(_,f)=>{handlers.toggle=f;}, setAttribute(k,v){this[k]=v;}, getAttribute(k){return this[k];}};
  const buttons = [0,-1,1,10,100].map(delta=>({delta,getAttribute:()=>String(delta)}));
  const box = {dataset:{pointKey:'str'},parentElement:{classList:classes()},querySelectorAll:()=>buttons,querySelector:()=>({})};
  const panel = { dataset: {}, addEventListener: listen, classList:classes(),pointControls:[box] };
  const player = {total:10000,available:10000,allocated:{},room:Infinity};
  const button = { closest: () => button, getClientRects: () => [1], setPointerCapture() {},
    dataset: {pointDelta:'1'}, parentElement:{dataset:{pointKey:'str'}} };
  const c = vm.createContext({
    clamp: (n,min,max) => Math.min(max,Math.max(min,n)), UI: {tab:'char'},
    window:{addEventListener:listen}, document:{hidden:false,addEventListener:listen},
    performance:{now:()=>now}, bossFightConfigLocked:()=>false,
    $id:id=>id==='attribute-points'?balance:null, uiHeaderPanelSnapshot:()=>({player}),
    setTextIfChanged:(el,v)=>{el.textContent=v;}, setAttrIfChanged:(el,k,v)=>{el[k]=v;},
    attributePointState:p=>p, attributePointBudget:p=>p.total, attributePointRoom:()=>player.room,
    attributePointValue:()=>1, attributePointsPerLevel:()=>1, AFFIX_POOL:{str:{name:'力量'}},
    STR:(k,v)=>k+' '+v, fmtFull:String,fmt:String,
    setTimeout(fn,delay) { timer = {fn,at:now+delay};return timer; },
    clearTimeout() { timer = null; },
    sendUiCommand(name,args) {
      assert.equal(name,'player.adjustAttribute');
      calls.push({at:now,delta:args.delta});
      used = args.delta ? used + args.delta : 0;
      return Promise.resolve({available:10000,allocated:used});
    }
  });
  vm.runInContext(src.slice(src.indexOf('function attributePointText('),src.indexOf('function renderAttrPanel(')),c);
  c.bindAttributePoints(panel);
  const pointer = {button:0,isPrimary:true,pointerId:1,target:button};
  async function advance(ms) {
    const end = now + ms;
    await Promise.resolve();
    while (timer && timer.at <= end) {
      now=timer.at;
      const fn=timer.fn;
      timer=null;
      fn();
      await Promise.resolve();
    }
    now=end;
  }
  const render=()=>c.renderAttributePoints(panel,player,{},player);
  return {handlers,button,c,pointer,calls,advance,render,player,balance,panel,buttons,box};
}

test('餘額按鈕切換投點，依總額解鎖倍數，投完停止閃爍且能退點',()=>{
  const {handlers:h,player,panel,box,render,buttons,balance,c}=controls();
  render();
  assert.equal(balance.classList['has-unspent'],true);
  assert.equal(panel.classList.allocating,false);
  assert.equal(box.hidden,true);
  h.toggle();
  assert.equal(panel.classList.allocating,true);
  assert.equal(balance.classList['has-unspent'],true);
  assert.equal(box.hidden,false);
  for(const [total,steps] of [[999,[1]],[1000,[1,10]],[9999,[1,10]],[10000,[1,10,100]]]){
    player.total=total;player.available=1;player.allocated.str=total-1;
    render();
    assert.deepEqual(buttons.slice(2).filter(b=>!b.hidden).map(b=>b.delta),steps);
  }
  player.available=0;player.allocated.str++;render();
  assert.equal(balance.classList['has-unspent'],false);
  assert.deepEqual(buttons.map(b=>b.disabled),[false,false,true,true,true]);
  h.toggle();h.toggle();
  assert.equal(balance['aria-expanded'],'true');
  player.available=10;player.room=0;render();
  assert.equal(balance.classList['has-unspent'],true);
  assert.ok(buttons.slice(2).every(b=>b.disabled));
  c.bossFightConfigLocked=()=>true;render();
  assert.ok(buttons.every(b=>b.disabled));
});

test('一般點擊只操作一次，鍵盤點擊與單項重置可用',async()=>{
  const {handlers:h,button,pointer:p,calls,advance}=controls();
  h.pointerdown(p);await advance(399);h.pointerup(p);h.click({...p,detail:1});
  await advance(3000);
  assert.deepEqual(calls,[{at:0,delta:1}]);
  button.dataset.pointDelta='-1';h.click({...p,detail:0});
  button.dataset.pointDelta='0';h.pointerdown(p);h.click({...p,detail:1});
  await advance(2500);
  assert.deepEqual(calls.map(x=>x.delta),[1,-1,0]);
});

test('投點期間每份角色快照立即更新餘額與加成，不等一般角色頁重畫',()=>{
  const {handlers:h,c,panel,balance,player,box}=controls();
  const gain={};
  box.querySelector=()=>gain;
  h.toggle();
  let onPanel;
  Object.assign(c,{
    _attrPanelBuilt:true,uiPanelRefreshScheduled:false,uiRenderingSuspended:()=>false,
    MSG_OUT:{PANEL:'panel'},WorkerBridge:{on(_,fn){onPanel=fn;}},
    UI_WORKER_STATE:{panels:{},panelVersions:{},panelRequests:{},panelQueued:{},panelResponseSeq:{}},
    validUiPanelKey:key=>key==='header',isUiCommandPending:()=>true,
    $id:id=>id==='attr-panel'?panel:balance,releaseUiPendingByPanel(){},
    updateForgeChestBadge(){},updateForgeAddBadge(){},showPendingTowerResultModalIfReady(){}
  });
  c.UI.dirty={};
  const start=src.indexOf('WorkerBridge.on(MSG_OUT.PANEL,');
  vm.runInContext(src.slice(start,src.indexOf("WorkerBridge.on('workerDead'",start)),c);
  for(let used=1;used<=10;used++){
    onPanel({name:'header',data:{player:{...player,available:10000-used,allocated:{str:used}}}});
    assert.equal(balance.textContent,'2634 '+(10000-used));
    assert.equal(gain.textContent,'+'+used);
  }
});

test('按住 400ms 起每 100ms 單獨送一次，每種步長固定、不加速、不累積批扣',async()=>{
  for(const delta of [-1,1,10,100]){
    const {handlers:h,pointer:p,button,calls,advance}=controls();
    button.dataset.pointDelta=String(delta);
    h.pointerdown(p);
    await advance(399);assert.deepEqual(calls,[{at:0,delta}]);
    await advance(1);
    for(let i=0;i<31;i++){
      if(i)await advance(100);
      assert.equal(calls.length,i+2);
      assert.deepEqual(calls.at(-1),{at:400+i*100,delta});
    }
    h.pointerup(p);
    const last=calls.length;await advance(1000);assert.equal(calls.length,last);
  }
});

test('長按逐次退回，收起、失去捕獲、失焦、取消、切頁與文件隱藏皆停止',async()=>{
  for(const event of ['toggle','lostpointercapture','blur','pointercancel','visibilitychange','tab']) {
    const {handlers:h,button,pointer:p,calls,advance,c}=controls();
    h.toggle();
    button.dataset.pointDelta='-1';h.pointerdown(p);
    await advance(1200);
    assert.equal(calls.length,10);
    assert.ok(calls.every(x=>x.delta===-1));
    if(event==='tab')c.UI.tab='equip';else h[event](p);
    const last=calls.length;await advance(2000);assert.equal(calls.length,last,event);
  }
});

test('角色切頁共用紅色驚嘆號，投完即消失、退點重現，可轉生時保留',()=>{
  const e=createEngine({seed:12}).boot(null), c=e.ctx, p=e.state().player;
  const badge={};
  c.$id=id=>id==='char-reincarnation-alert'?badge:null;
  c.setAttrIfChanged=(node,k,v)=>{node[k]=v;};
  const body=src.slice(src.indexOf('  var canReincarnate = canReincarnateAt('),src.indexOf("  var reincarnationControls = $id("));
  vm.runInContext('function refresh(p){var currentLevel=p.level,reinc=p.reincarnations;'+body+'}',c);
  c.refresh(p);
  assert.equal(badge.hidden,false);
  assert.match(badge['aria-label'],/可用屬性點\s+1$/);
  c.adjustAttributePoints('str',1);
  c.refresh(p);
  assert.equal(badge.hidden,true);
  c.gainXp(c.xpForLevel(1));
  c.refresh(p);
  assert.equal(badge.hidden,false);
  assert.match(badge['aria-label'],/可用屬性點/);
  assert.doesNotMatch(badge['aria-label'],/可轉生/);
  c.adjustAttributePoints('str',1);
  c.refresh(p);
  assert.equal(badge.hidden,true);
  c.adjustAttributePoints('str',0);
  c.refresh(p);
  assert.equal(badge.hidden,false);
  p.level=c.REINCARNATION_LEVEL;
  c.refresh(p);
  assert.match(badge['aria-label'],/可轉生.*可用屬性點/);
  c.adjustAttributePoints('str',9999);
  c.refresh(p);
  assert.equal(badge.hidden,false);
  assert.equal(badge['aria-label'],c.STR(126));
});

test('全部 74 項可投點，定值、百分比單位與轉生確認文字取自配置',()=>{
  const e=createEngine({seed:12}).boot(null), c=e.ctx;
  vm.runInContext(src.slice(src.indexOf('function attributePointText('),src.indexOf('function renderAttributePoints(')),c);
  const rows=c.STAT_GROUPS.flatMap(g=>g.rows);
  const keys=Array.from(rows.filter(r=>c.attributePointControls(r[3])),r=>r[3]);
  assert.equal(keys.length,74);
  assert.deepEqual(keys.sort(), Object.keys(c.AFFIX_POOL).filter(k=>!c.affixIsAllLocked(k)).sort());
  assert.equal(c.attributePointText('blockRate',1),c.AFFIX_POOL.blockRate.pointValue+'%');
  assert.equal(c.attributePointText('globalDmgRed',1),String(c.AFFIX_POOL.globalDmgRed.pointValue));
  assert.match(c.attributePointControls('str'),/data-point-delta="10".*?>×10<.*data-point-delta="100".*?>×100</);
  assert.equal(c.attributePointControls('castSpeed'),'');
  delete c.AFFIX_POOL.str.pointValue;
  assert.equal(c.attributePointControls('str'),'');
  c.AFFIX_POOL.str.pointValue=1;
  assert.equal(c.attributePointText('str',200000000),'200M');
  c.AFFIX_POOL.hpFlat.pointValue=2.5;
  assert.match(c.attributePointControls(rows[0][3]),/data-point-key="hpFlat"/);
  assert.equal(c.attributePointText('hpFlat',3),'7.5');
  const confirm=c.STR(2146,...Array(13).fill(''),123,7,130);
  assert.match(confirm,/本次轉生共獲得 130 點屬性點/);
  assert.match(confirm,/轉生獎勵 123 點，1 級獲得 7 點/);
  assert.match(confirm,/每升 1 級獲得 7 點屬性點/);
});
