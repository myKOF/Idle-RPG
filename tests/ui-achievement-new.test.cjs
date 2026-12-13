'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
function mount() {
  const nodes = {}, events = {}, panels = [];
  for (const id of ['achv-modal','achv-list','achv-modal-close','achv-filter-all','achv-filter-done','achv-filter-todo','game-menu-achv-new']) {
    nodes[id] = { hidden: true, style: {display:'none'}, attrs:{}, innerHTML:'', classList:{toggle(){}},
      setAttribute(k,v){this.attrs[k]=v;}, getAttribute(k){return this.attrs[k];}, addEventListener(){}, focus(){} };
  }
  const defs = Array.from({length:12},(_,i)=>({id:'a'+i,name:'Achievement '+i,desc:'Condition '+i,count:1,icon:'ach_001'}));
  const snap = {list:defs.map((d,i)=>({id:d.id,at:i===0?1:0,prog:0,goal:1})),got:1};
  const c = { document:{readyState:'loading',addEventListener(){},getElementById:id=>nodes[id]||null},
    ACHIEVEMENTS:defs, UI:{}, esc:String, fmt:String,
    setHtmlIfChanged:(n,h)=>{n.innerHTML=h;}, peekUiPanelData:()=>snap,
    requestPanelData:(...args)=>panels.push(args),setInterval:()=>1,clearInterval(){},setTimeout(){},
    addEventListener:(key,fn)=>{events[key]=fn;} };
  c.window=c;
  vm.createContext(c);
  for(const f of ['strings_data.js','strings.js','ui-achievements.js']) vm.runInContext(fs.readFileSync(path.join(root,'js',f),'utf8'),c,{filename:f});
  c.AchievementUI.init();
  const badge=()=>!nodes['game-menu-achv-new'].hidden;
  const newCards=()=>(nodes['achv-list'].innerHTML.match(/class="achv-new"/g)||[]).length;
  const earn=id=>{snap.list.find(s=>s.id===id).at=100; c.AchievementUI.onUnlocked({id});};
  return {c,nodes,events,panels,snap,badge,newCards,earn};
}

test('既有存檔／快照的已達成項目不標新；首次查看當批卡片後再次開啟清除',()=>{
  const s=mount(),a=s.c.AchievementUI;
  a.render(); assert.equal(s.badge(),false); assert.equal(s.newCards(),0);
  s.earn('a1');s.earn('a2');assert.equal(s.badge(),true);
  a.open(); assert.equal(s.badge(),false);assert.equal(s.newCards(),2);
  assert.match(s.nodes['achv-list'].innerHTML,/>新<\/span>/);
  a.render();a.open();assert.equal(s.newCards(),2,'重繪／重複open保持當批提示');
  a.close();a.open();assert.equal(s.newCards(),0);assert.equal(s.badge(),false);
});

test('清單篩選／延遲快照重繪不丟新標記；未達成的快照卡片不提前標新',()=>{
  const s=mount(),a=s.c.AchievementUI;
  a.onUnlocked({id:'a1'});a.open();assert.equal(s.newCards(),0);
  s.snap.list[1].at=100;a.render();assert.equal(s.newCards(),1);
  a.setFilter('todo');assert.equal(s.newCards(),0);
  a.setFilter('done');assert.equal(s.newCards(),1);
  a.setFilter('all');assert.equal(s.newCards(),1);
});

test('從達成提示開頁會暫停並捲到指定卡片，延遲快照保留定位且不干擾後續捲動', () => {
  const s = mount(), a = s.c.AchievementUI;
  const pauses = [], scrolls = [];
  s.c.GameClock = { setPaused: value => pauses.push(value) };
  const originalGet = s.c.document.getElementById;
  s.c.document.getElementById = id => {
    if (id === 'achv-card-a10' && s.nodes['achv-list'].innerHTML.includes('id="achv-card-a10"')) {
      return { scrollIntoView() { scrolls.push(s.nodes['achv-modal'].style.display); } };
    }
    return originalGet(id);
  };
  vm.runInContext(fs.readFileSync(path.join(root, 'js/game-menu.js'), 'utf8'), s.c);
  a.setFilter('todo');
  a.onUnlocked({ id: 'a10' });
  assert.equal(s.c.GameMenu.openAchievements(null, 'a10'), true);
  assert.deepEqual(pauses, [true]);
  assert.deepEqual(scrolls, ['flex']);
  const html = () => s.nodes['achv-list'].innerHTML;
  assert.match(html(), /id="achv-card-a0" class="achv-card done"/);
  assert.match(html(), /id="achv-card-a10" class="achv-card todo achv-target"/);
  s.snap.list[10].at = 100;
  a.render();
  assert.match(html(), /id="achv-card-a10" class="achv-card done achv-target"/);
  assert.equal(s.newCards(), 1);
  assert.deepEqual(scrolls, ['flex']);
  a.setFilter('todo');
  assert.doesNotMatch(html(), /achv-target|id="achv-card-a10"/);
});

test('存檔預覽不消耗本局未讀，也不在預覽中顯示其他存檔的新標記',()=>{
  const s=mount(),a=s.c.AchievementUI,save={a0:1,a1:100};
  s.earn('a1');const before=JSON.stringify(save);
  a.open(save);assert.equal(s.badge(),true);assert.equal(s.newCards(),0);
  a.close();a.open();assert.equal(s.badge(),false);assert.equal(s.newCards(),1);
  assert.equal(JSON.stringify(save),before);
});

test('開著成就頁的新通知直接標在卡片；關閉後的新成就重新提示，重複與未知通知不誤標',()=>{
  const s=mount(),a=s.c.AchievementUI;
  a.open();s.earn('a1');a.render();assert.equal(s.badge(),false);assert.equal(s.newCards(),1);
  a.close();a.onUnlocked({id:'a1'});a.onUnlocked({id:'missing'});a.onUnlocked(null);
  assert.equal(s.badge(),false,'已看過的同一通知不可再次標新');
  s.earn('a2');assert.equal(s.badge(),true);a.open();assert.equal(s.newCards(),1);
  assert.doesNotMatch(s.nodes['achv-list'].innerHTML.split('Achievement 1')[1].split('achv-card')[0],/class="achv-new"/);
});

test('新成就批次不受浮出提示的佇列上限影響',()=>{
  const s=mount();for(let i=1;i<=11;i++)s.earn('a'+i);
  assert.equal(s.badge(),true);s.c.AchievementUI.open();assert.equal(s.newCards(),11);
});

test('離開頁面或新上線清除標記，不更動永久成就且重新建立UI不恢復未讀',()=>{
  const s=mount(),a=s.c.AchievementUI;
  s.earn('a1');const before=JSON.stringify(s.snap);s.events.pagehide();
  assert.equal(s.badge(),false);a.open();assert.equal(s.newCards(),0);
  assert.equal(JSON.stringify(s.snap),before);
  a.close();s.earn('a2');assert.equal(s.badge(),true);a.resetSession();assert.equal(s.badge(),false);
  a.open();s.earn('a3');a.render();assert.equal(s.newCards(),1);s.events.pagehide();assert.equal(s.newCards(),0);
  assert.equal(mount().badge(),false);
});

test('真正enterGame接線在成功啟動本局時重置；啟動失敗不誤清除',()=>{
  const s=mount(),a=s.c.AchievementUI;
  let startOk=false;
  s.c.WorkerBridge={start:()=>startOk};s.c.QuestGuide={start(){}};s.c.waitForStartupUi=()=>{};s.c.uiTickGuarded=()=>{};
  s.c.initBattleCanvasMode=()=>{};   // enterGame 後來在啟動成功後切換戰鬥畫布模式
  s.c.document.body={classList:{remove(){}}};
  const main=fs.readFileSync(path.join(root,'js/main.js'),'utf8');
  vm.runInContext(main.match(/function enterGame\(save, maxRunId\) \{[\s\S]*?\n\}/)[0],s.c);
  s.earn('a1');assert.equal(s.c.enterGame({},1),false);assert.equal(s.badge(),true);
  startOk=true;assert.equal(s.c.enterGame({},1),true);assert.equal(s.badge(),false);a.open();assert.equal(s.newCards(),0);
});
