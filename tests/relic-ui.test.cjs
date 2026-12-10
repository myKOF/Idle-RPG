'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname,'..');
function mount() {
  const handlers = {}, documentHandlers = {}, heard = [], played = [], floats=[];
  const list = {addEventListener:(name,fn)=>{handlers[name]=fn;}};
  const batch = {disabled:true,addEventListener:(_name,fn)=>{handlers.batch=fn;}};
  const player = {relics:{1:{lv:1,n:20}}};
  const document = {hidden:false,readyState:'loading',addEventListener:(name,fn)=>{documentHandlers[name]=fn;}};
  const c = {console,UI:{tab:'relics'},document,$id:id=>id==='relic-list'?list:id==='relic-upgrade-all'?batch:null,
    peekUiPanelData:()=>({player}),esc:s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;'),
    UISound:{relicUpgraded:()=>heard.push('upgrade')}};
  vm.createContext(c);
  c.window=c;c.UiCanvas={rect:()=>({left:20,top:80,width:100,height:30})};c.hideTooltip=()=>{};
  c.showFloatingText=(_button,text,_color,point)=>{floats.push({text,point});return {style:{}};};
  const ui=fs.readFileSync(path.join(root,'js/ui.js'),'utf8');
  vm.runInContext(ui.slice(ui.indexOf('function isSuccessfulUpgradeResult('),ui.indexOf('/* ---- 生產線與合成 ---- */')),c);
  for (const f of ['strings_data','strings','relic_data','relic','ui-relic','ui-chest']) vm.runInContext(fs.readFileSync(path.join(root,'js',f+'.js'),'utf8'),c);
  const celebrate = c.relicCelebrate;
  c.renderRelics=()=>{};c.relicCelebrate=(r,before)=>played.push([r.id,before]);
  documentHandlers.DOMContentLoaded();
  const btn={disabled:false,getAttribute:()=> '1',getClientRects:()=>[{}]};
  const target={closest:selector=>selector==='[data-relic-up]'?btn:null};
  return {c,player,heard,played,floats,handlers,celebrate,batch,click:()=>handlers.click({target}),clickBatch:()=>handlers.batch.call(batch)};
}
test('藏品只顯示圖標／名稱／等級，效果在tips，升級操作預設收起',()=>{
  const {c}=mount(), r=c.RELICS[0];
  let html=c.relicCardHTML(r,{});
  assert.match(html,/relic-01.webp/);assert.match(html,/長夜沙漏/);assert.match(html,/<span class="rl-lv">0\/50<\/span>/);
  assert.match(html,/data-tt-title="長夜沙漏"/);assert.match(html,/data-tt-desc=/);
  assert.match(html,/id="rl-actions-1" hidden/);assert.ok(!html.includes(r.levels[0].desc));
  assert.match(c.relicTooltipHTML(r,{}),/離線收益時間上限 \+0.5 小時/);
  c._relicUiSelected=1;
  html=c.relicCardHTML(r,{1:{lv:1,n:0}});
  assert.match(html,/data-relic-up="1" disabled/);assert.match(html,/0\/1 需求/);
  html=c.relicCardHTML(r,{1:{lv:20,n:11}});
  assert.match(html,/<span class="rl-lv">20\/50<\/span>/);assert.match(html,/11\/11 需求/);
  assert.doesNotMatch(html,/data-relic-up="1" disabled/);
  assert.match(c.relicTooltipHTML(r,{1:{lv:49,n:50}}),/下一級：離線收益時間上限 \+25 小時/);
  html=c.relicCardHTML(r,{1:{lv:50,n:7}});
  assert.match(html,/<span class="rl-lv">50\/50<\/span>/);
  assert.match(html,/已滿級/);assert.match(html,/庫存 7 件/);assert.doesNotMatch(html,/data-relic-up/);
});
test('等待Worker成功前無演出／音效，重複點擊只送一次，成功才播一次',async()=>{
  const s=mount();let resolve,success,sent=0;
  s.c.sendGemUiCommand=(name,args,key,panels,cb)=>{assert.equal(name,'relic.upgrade');sent++;success=cb;return new Promise(r=>resolve=r);};
  s.click();s.click();assert.equal(sent,1);assert.deepEqual(s.heard,[]);assert.deepEqual(s.played,[]);
  success(null);resolve(null);await new Promise(setImmediate);
  assert.deepEqual(s.heard,['upgrade']);assert.deepEqual(s.played,[[1,1]]);assert.equal(s.c.relicUiPending(1),false);
  assert.equal(s.floats.length,1);assert.equal(s.floats[0].text,'升級成功');assert.equal(s.floats[0].point.x,70);
});
test('Worker拒絕或傳輸失敗不觸發演出／音效並釋放本機等待狀態',async()=>{
  const s=mount();
  s.c.sendGemUiCommand=()=>Promise.resolve(null);s.click();await new Promise(setImmediate);
  assert.deepEqual(s.heard,[]);assert.deepEqual(s.played,[]);assert.equal(s.c.relicUiPending(1),false);
  assert.equal(s.floats.length,0);
});
function mountCelebration(c) {
  const listeners = {};
  const button = { closest: () => button, focus() {} };
  const rows = [];
  const list = {
    scrollHeight: 0, scrollTop: 0, clientHeight: 0,
    insertAdjacentHTML: (_position, html) => rows.push(...html.match(/<li\b[\s\S]*?<\/li>/g))
  };
  const overlay = {
    setAttribute() {},
    addEventListener: (name, fn) => { listeners[name] = fn; },
    querySelector: selector => selector === '.rl-batch-list' ? list : button
  };
  let attached = false, restored = 0, timer = null, now = 0;
  const idAtMount = c.$id;
  c.document.createElement = () => overlay;
  c.document.getElementById = () => null;
  c.document.body = { appendChild: () => { attached = true; } };
  c.$id = id => {
    if (id === 'relic-celebration') return attached ? overlay : null;
    if (id === 'relic-list') return { querySelector: () => ({ focus: () => { restored++; } }) };
    return idAtMount(id);
  };
  c.setTimeout = (reveal, delay) => { timer = { reveal, delay }; return 1; };
  c.clearTimeout = () => { timer = null; };
  c.performance = { now: () => now };
  return {
    overlay, button, rows, listeners, get timer() { return timer; }, get restored() { return restored; },
    advance(elapsed = timer.delay) { const next = timer.reveal; timer = null; now += elapsed; next(); }
  };
}
test('點擊昇華卡片、關閉鈕或遮罩會關閉展示並把焦點還給遺物', () => {
  const {c, celebrate} = mount();
  const modal = mountCelebration(c);
  const {overlay, button, listeners} = modal;

  for (const target of [{ closest: () => null }, button, overlay]) {
    celebrate(c.RELICS[0], 1);
    assert.equal(overlay.hidden, false);
    assert.equal(modal.timer.delay, 4500);
    let stopped = false;
    listeners.click({ target, stopPropagation: () => { stopped = true; } });
    assert.equal(overlay.hidden, true);
    assert.equal(modal.timer, null);
    assert.equal(stopped, true);
  }
  assert.equal(modal.restored, 3);
});
test('一鍵升級等待單次 ACK，中央展示每 100 毫秒加入一件並在關閉時停止', async () => {
  const {c, player, batch, heard, click, clickBatch} = mount();
  const modal = mountCelebration(c);
  let sent = 0, resolve;
  c.nodePendingKey = key => key;
  c.sendUiCommand = (name, args, options) => {
    assert.equal(name, 'relic.upgradeAll');
    assert.equal(Object.keys(args).length, 0);
    assert.equal(options.keys, 'relic:all');
    sent++;
    return new Promise(done => { resolve = done; });
  };
  c.renderRelics = () => c.updateRelicUpgradeBadge(player);
  c.renderRelics();
  assert.equal(batch.disabled, false);
  clickBatch();
  clickBatch();
  click();
  assert.equal(sent, 1);
  assert.equal(batch.disabled, true);
  assert.deepEqual(heard, []);
  assert.equal(modal.rows.length, 0);

  player.relics[1] = { lv: 8, n: 0 };
  resolve(Array.from(c.RELICS.slice(0, 12), relic => ({ relicId: relic.id, before: 1, after: 8 })));
  await new Promise(setImmediate);
  assert.deepEqual(heard, ['upgrade']);
  assert.equal(batch.disabled, true);
  assert.equal(modal.rows.length, 1);
  assert.match(modal.rows[0], /relic-01\.webp/);
  assert.match(modal.rows[0], /nfc-res-quality-fx/);
  assert.match(modal.rows[0], /Lv\.1 → Lv\.8/);
  assert.ok(modal.rows[0].includes(c.relicDescAt(c.RELICS[0], 8)));
  modal.advance(260);
  assert.equal(modal.rows.length, 3);
  assert.equal(modal.timer.delay, 40);
  modal.advance();
  assert.equal(modal.rows.length, 4);
  for (let index = 5; index <= 10; index++) {
    assert.equal(modal.timer.delay, 100);
    modal.advance();
    assert.equal(modal.rows.length, index);
  }
  modal.listeners.click({ stopPropagation() {} });
  assert.equal(modal.overlay.hidden, true);
  assert.equal(modal.timer, null);
  assert.equal(modal.restored, 1);
});
test('35件均有獨立圖標，主端與Worker配置快取一致',()=>{
  const {c}=mount();for(const r of c.RELICS) assert.ok(fs.statSync(path.join(root,c.relicIconPath(r.id).split('?')[0])).size>2000);
  const html=fs.readFileSync(path.join(root,'index.html'),'utf8'),worker=fs.readFileSync(path.join(root,'js/worker/sim.worker.js'),'utf8');
  for(const name of ['relic','relic_data']){
    const version=html.match(new RegExp('js/'+name+'\\.js\\?v=([^"\\s]+)'))[1];
    assert.ok(worker.includes('../'+name+'.js?v='+version));
  }
});
