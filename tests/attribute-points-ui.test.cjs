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
  let now = 0, timer = null;
  const listen = (key, f) => { handlers[key] = f; };
  const panel = { dataset: {}, addEventListener: listen };
  const button = { closest: () => button, getClientRects: () => [1], setPointerCapture() {},
    dataset: {pointDelta:'1'}, parentElement:{dataset:{pointKey:'str'}} };
  const c = vm.createContext({
    clamp: (n,min,max) => Math.min(max,Math.max(min,n)), UI: {tab:'char'},
    window:{addEventListener:listen}, document:{hidden:false,addEventListener:listen},
    performance:{now:()=>now}, bossFightConfigLocked:()=>false,
    setTimeout(fn,delay) { timer = {fn,at:now+delay};return timer; },
    clearTimeout() { timer = null; },
    sendUiCommand(name,args) {
      assert.equal(name,'player.adjustAttribute');
      calls.push({at:now,delta:args.delta});
      return Promise.resolve({available:10000,allocated:10000});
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
  return {handlers,button,c,pointer,calls,advance};
}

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

test('按住 400ms 開始連投，2 秒達當前可用點數的一成，低餘額每秒 10 點',async()=>{
  const {handlers:h,pointer:p,calls,advance,c}=controls();
  assert.equal(c.attributeHoldRate(400,10000),10);
  assert.equal(c.attributeHoldRate(1200,10000),505);
  assert.equal(c.attributeHoldRate(2000,10000),1000);
  assert.equal(c.attributeHoldRate(3000,1200),120);
  assert.equal(c.attributeHoldRate(3000,50),10);
  h.pointerdown(p);
  await advance(399);assert.equal(calls.length,1);
  await advance(1);assert.equal(calls[1].at,400);
  await advance(2600);
  assert.equal(calls.filter(x=>x.at>2000).reduce((n,x)=>n+x.delta,0),1000);
  h.pointerup(p);
  const last=calls.length;await advance(1000);assert.equal(calls.length,last);
});

test('長按減點可批量退回，失去捕獲、失焦、取消、切頁與文件隱藏立即停止',async()=>{
  for(const event of ['lostpointercapture','blur','pointercancel','visibilitychange','tab']) {
    const {handlers:h,button,pointer:p,calls,advance,c}=controls();
    button.dataset.pointDelta='-1';h.pointerdown(p);
    await advance(1200);
    assert.ok(calls.some(x=>x.delta < -1));
    if(event==='tab')c.UI.tab='equip';else h[event](p);
    const last=calls.length;await advance(2000);assert.equal(calls.length,last,event);
  }
});

test('初始僅四維顯示操作，增加值與轉生確認文字取自配置',()=>{
  const e=createEngine({seed:12}).boot(null), c=e.ctx;
  vm.runInContext(src.slice(src.indexOf('function attributePointText('),src.indexOf('function renderAttributePoints(')),c);
  const rows=c.STAT_GROUPS.flatMap(g=>g.rows);
  const keys=Array.from(rows.filter(r=>c.attributePointControls(r[3])),r=>r[3]);
  assert.deepEqual(keys,['str','agi','int','vit']);
  assert.equal(c.attributePointText('str',200000000),'200M');
  c.AFFIX_POOL.hpFlat.pointValue=2.5;
  assert.match(c.attributePointControls(rows[0][3]),/data-point-key="hpFlat"/);
  assert.equal(c.attributePointText('hpFlat',3),'7.5');
  const confirm=c.STR(2146,...Array(13).fill(''),123,7);
  assert.match(confirm,/本次轉生獲得 123 點屬性點/);
  assert.match(confirm,/每升 1 級獲得 7 點屬性點/);
});
