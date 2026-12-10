const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const root=path.resolve(__dirname,'..'),ui=fs.readFileSync(path.join(root,'js/ui.js'),'utf8');
function classList() {
  const values=new Set();
  return {add(...names){names.forEach(n=>values.add(n));},remove(...names){names.forEach(n=>values.delete(n));},toggle(n,on){if(on)values.add(n);else values.delete(n);},contains:n=>values.has(n)};
}
// 鑲嵌元件使用的最小 DOM：innerHTML 更新會替換子按鈕，屬性更新保留其實例。
function section() {
  const el={scrollTop:0,buttons:[],getBoundingClientRect:()=>({top:0,bottom:200})};let html='';
  Object.defineProperty(el,'innerHTML',{get:()=>html,set(value){html=value;el.buttons=Array.from(value.matchAll(/<button\b([^>]*)>[\s\S]*?<\/button>/g),m=>{
    const attrs=Object.fromEntries(Array.from(m[1].matchAll(/([\w-]+)="([^"]*)"/g),a=>[a[1],a[2]]));
    const row={classList:classList(),getBoundingClientRect:()=>({top:10,bottom:40})};
    return {attrs,disabled:/\sdisabled\b/.test(m[1]),parentNode:row,getAttribute:n=>attrs[n]??null,setAttribute(n,v){attrs[n]=v;}};
  });}});
  el.querySelectorAll=selector=>el.buttons.filter(b=>Array.from(selector.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)).some(m=>b.attrs[m[1]]!==undefined&&(m[2]===undefined||b.attrs[m[1]]===m[2])));
  el.querySelector=selector=>selector==='.is-socket-selected'?el.buttons.find(b=>b.parentNode.classList.contains('is-socket-selected'))?.parentNode:el.querySelectorAll(selector)[0];
  return el;
}
function pane() {
  const el={style:{setProperty(){}},classList:classList()};let html='';
  Object.defineProperty(el,'innerHTML',{get:()=>html,set(value){html=value;el.header=el.holes=el.gems=null;
    const match=value.match(/^<div class="equip-socket-header">([\s\S]*?)<\/div><div class="equip-socket-page">([\s\S]*)<\/div><div class="equip-socket-gems">([\s\S]*)<\/div>$/);
    if(match){el.header=section();el.header.innerHTML=match[1];el.holes=section();el.holes.innerHTML=match[2];el.gems=section();el.gems.innerHTML=match[3];}
  }});
  el.querySelector=s=>s==='.equip-socket-header'?el.header:s==='.equip-socket-page'?el.holes:s==='.equip-socket-gems'?el.gems:el.querySelectorAll(s)[0];
  el.querySelectorAll=s=>[...(el.holes?el.holes.querySelectorAll(s):[]),...(el.gems?el.gems.querySelectorAll(s):[])];
  return el;
}
function mount(){
  const elements=Object.fromEntries(['detail-pane','equip-action-bar','equip-material-panel'].map(id=>[id,{innerHTML:'',style:{},classList:{add(){},remove(){}}}]));
  elements['detail-pane']=pane();
  const c={console,setTimeout(){return 0;},document:{addEventListener(){},querySelectorAll(){return[];},getElementById(id){return elements[id]||null;}}};c.window=c;vm.createContext(c);
  for(const name of ['util','strings_data','strings','data','runeword_data','status','formula','item','runeword','ui','ui-runeword'])vm.runInContext(fs.readFileSync(path.join(root,'js',name+'.js'),'utf8'),c);
  c.it={id:'gear',slot:'weapon',name:'劍',level:50,rarity:5,affixes:[{key:'str',roll:1}],sockets:[null,null,null,null],enchants:[{key:'fire',gemLv:1}],runes:['r01',null,null,null],upgrade:0};
  c.player={level:300,reincarnations:0,gold:1e12,scrap:1e12,essence:1e12};
  c.findSelItem=()=>c.it;c.uiHeaderPanelSnapshot=()=>({player:c.player});c.uiInventoryPanelSnapshot=()=>null;
  c.uiGemsPanelSnapshot=()=>({gems:{ruby:{1:3,5:2},sapphire:{2:1}},fusedGems:[{id:'f',level:5,stats:[{type:'ruby',mult:1}],fusions:1}]});
  c.hideAffixPool=c.hideTooltip=c.updateSelectionUI=()=>{};c.UI.tab='equip';c.UI.sel={id:'gear',source:'equip'};c.pending=new Set();c.isUiCommandPending=k=>c.pending.has(k);
  c.commands=[];c.sendUiCommand=(name,args,opts)=>{c.commands.push({name,args:JSON.parse(JSON.stringify(args))});opts.keys.forEach(k=>c.pending.add(k));c.renderDetail();return new Promise(resolve=>c.finish=result=>{c.pending.clear();resolve(result);});};
  const start=ui.indexOf('    // 洗煉模式：點詞條'),end=ui.indexOf('    // 寶石商店：單顆購買',start);assert(start>=0&&end>start);
  vm.runInContext('function areaClick(e){'+ui.slice(start,end)+'}',c);
  const enchantStart=ui.indexOf("    var er = e.target.closest('[data-enchant-remove]');"),enchantEnd=ui.indexOf("    var tf = e.target.closest('[data-tower-floor]');",enchantStart);
  assert(enchantStart>=0&&enchantEnd>enchantStart);vm.runInContext('function enchantClick(e){'+ui.slice(enchantStart,enchantEnd)+'}',c);
  const runeStart=ui.indexOf('    // 符文鑲嵌（符文鑲嵌頁點符文圖示'),runeEnd=ui.indexOf('    // 融合寶石鑲嵌',runeStart);
  assert(runeStart>=0&&runeEnd>runeStart);vm.runInContext('function runeClick(e){'+ui.slice(runeStart,runeEnd)+'}',c);
  c.click=attrs=>{const event={target:{closest(selector){
    const match=selector.match(/\[data-([a-z-]+)(?:\]|=)/);
    if(match){const key=match[1];if(attrs[key]===undefined)return null;return {disabled:false,getAttribute:n=>attrs[n.replace('data-','')]};}
    if(selector.includes('.btn')&&attrs.act!==undefined)return {disabled:false,getAttribute:n=>n==='data-act'?attrs.act:null};
    return null;
  }}};c.areaClick(event);c.runeClick(event);c.enchantClick(event);};c.elements=elements;c.renderDetail();return c;
}

test('一般詳情只展示寶石與符文孔（附魔已關閉不顯示）；寶石卸下與符文抹除只能在對應功能頁、防止連送；抹除要連按兩次確認',()=>{
  const c=mount();c.it.sockets[0]={type:'ruby',level:5};c.renderDetail();
  const h=c.elements['detail-pane'].innerHTML;assert.match(h,/符文孔 1／4/);assert.match(h,/五級紅寶石/);assert.doesNotMatch(h,/it-enchant|data-socket-remove|data-enchant-remove|data-rune-erase|data-rune-undraft|點擊取下/);
  c.click({'socket-remove':'0'});c.click({'rune-erase':'0'});assert.equal(c.commands.length,0);
  c.click({act:'toggle-socket'});c.click({'rune-erase':'0'});c.click({'rune-erase':'0'});assert.equal(c.commands.length,0);
  c.click({'socket-remove':'0'});assert.equal(c.commands[0].name,'gem.unsocket');c.pending.clear();
  c.click({act:'toggle-rune'});const html=c.elements['detail-pane'].innerHTML;assert.match(html,/data-rune-erase="0"/);assert.match(html,/>抹除</);assert.doesNotMatch(html,/data-socket-remove|卸下/);
  c.click({'socket-remove':'0'});assert.equal(c.commands.length,1);
  c.click({'rune-erase':'0'});assert.equal(c.commands.length,1,'第一次只是預備（按鈕變「確定抹除？」）');
  c.click({'rune-erase':'0'});assert.deepEqual(c.commands[1],{name:'rune.erase',args:{itemId:'gear',index:0}});
  c.click({'rune-erase':'0'});c.click({'rune-erase':'0'});assert.equal(c.commands.length,2,'等待中不重送');c.pending.clear();
  c.UI.equipMatMode.itemId='other';c.click({'rune-erase':'0'});c.click({'rune-erase':'0'});assert.equal(c.commands.length,2);
});
test('符文鑲嵌頁：標題＋符文孔列＋下方符文格（高階在前），只有符文鈕紅色且重按不退出，右側素材面板不再使用',()=>{
  const c=mount(),stock={gems:{},fusedGems:[],runes:{r01:2,r10:3}};c.uiGemsPanelSnapshot=()=>stock;
  const bar=()=>c.elements['equip-action-bar'].innerHTML,panel=()=>c.elements['equip-material-panel'].innerHTML,p=c.elements['detail-pane'];
  assert.match(bar(),/data-act="toggle-rune"/);assert.doesNotMatch(bar(),/toggle-enchant|附魔/);assert.equal(panel(),'');
  c.click({act:'toggle-rune'});
  assert.equal((bar().match(/btn-primary/g)||[]).length,1);assert.match(bar(),/btn btn-primary" data-act="toggle-rune"/);assert.equal(panel(),'');
  const h=p.innerHTML;assert.match(h,/it-name/);assert.match(h,/it-sub/);assert.doesNotMatch(h,/it-affixes|it-enchant|data-gem-socket|data-socket-remove/);
  assert.equal((p.holes.innerHTML.match(/data-socket-pick=/g)||[]).length,4,'四個符文孔都能選');assert.match(p.holes.innerHTML,/data-rune-erase="0"/);
  assert.ok(p.gems.innerHTML.indexOf('data-rune-socket="r10"')>0&&p.gems.innerHTML.indexOf('data-rune-socket="r10"')<p.gems.innerHTML.indexOf('data-rune-socket="r01"'),'高階在前');
  assert.equal(c.UI.equipMatMode.selIdx,1,'預設選第一個空孔');
  const mode=c.UI.equipMatMode;c.click({act:'toggle-rune'});assert.equal(c.UI.equipMatMode,mode);assert.equal(c.commands.length,0);
  c.click({act:'upgrade'});assert.equal(c.UI.equipMatMode,null);assert.doesNotMatch(p.innerHTML,/data-rune-socket/);
});
const tick=()=>new Promise(r=>setImmediate(r));
test('符文暫放與刻印：點符文只暫放（不送指令、庫存格先扣）、符文鈕變「刻印」，按刻印才依孔位順序逐顆送 rune.socket；可取消暫放',async()=>{
  const c=mount(),stock={gems:{},fusedGems:[],runes:{r01:1,r10:3}};c.uiGemsPanelSnapshot=()=>stock;c.click({act:'toggle-rune'});
  const p=c.elements['detail-pane'],bar=()=>c.elements['equip-action-bar'].innerHTML;
  c.click({'socket-pick':'3'});c.click({'rune-socket':'r10'});
  assert.equal(c.commands.length,0,'只是暫放，沒送任何指令');
  assert.match(bar(),/data-act="engrave-rune"[^>]*>刻印</);assert.doesNotMatch(bar(),/toggle-rune/);
  assert.match(p.holes.innerHTML,/is-draft/);assert.match(p.holes.innerHTML,/data-rune-undraft="3"/);assert.doesNotMatch(p.holes.innerHTML,/data-rune-erase="3"/);
  assert.match(p.gems.innerHTML,/data-rune-socket="r10"[\s\S]*?×2</,'r10 庫存格 ×3 → ×2');
  assert.equal(c.UI.equipMatMode.selIdx,1,'暫放後跳到下一個空孔');
  c.click({'rune-socket':'r01'});c.click({'rune-socket':'r01'});
  assert.deepEqual(Object.keys(c.UI.equipMatMode.draft),['1','3'],'r01 只有 1 顆，第二次放不進去');
  assert.doesNotMatch(p.gems.innerHTML,/data-rune-socket="r01"/,'暫放完的符文不再列出');
  c.click({'rune-undraft':'1'});assert.deepEqual(Object.keys(c.UI.equipMatMode.draft),['3']);assert.match(p.gems.innerHTML,/data-rune-socket="r01"/);
  c.click({'socket-pick':'1'});c.click({'rune-socket':'r01'});
  c.click({act:'engrave-rune'});await tick();
  assert.deepEqual(c.commands,[{name:'rune.socket',args:{itemId:'gear',runeId:'r01',index:1}}],'由小到大逐顆送，先送孔 1');
  c.it.runes[1]='r01';c.finish(null);await tick();
  assert.deepEqual(c.commands[1],{name:'rune.socket',args:{itemId:'gear',runeId:'r10',index:3}});
  c.it.runes[3]='r10';c.finish(null);await tick();
  assert.deepEqual(Object.keys(c.UI.equipMatMode.draft),[],'刻印完暫放清空');assert.match(bar(),/data-act="toggle-rune"/);
});
test('刻印中途失敗就停：沒送的符文仍留在暫放',async()=>{
  const c=mount(),stock={gems:{},fusedGems:[],runes:{r01:2,r10:3}};c.uiGemsPanelSnapshot=()=>stock;c.click({act:'toggle-rune'});
  c.click({'rune-socket':'r01'});c.click({'rune-socket':'r10'});assert.deepEqual(Object.keys(c.UI.equipMatMode.draft),['1','2']);
  c.click({act:'engrave-rune'});await tick();assert.equal(c.commands.length,1);c.finish('符文不足');await tick();
  assert.equal(c.commands.length,1,'第一顆失敗就不再送後面的');assert.deepEqual(Object.keys(c.UI.equipMatMode.draft),['1','2']);
});

for (const stockFirst of [false, true]) for (const withWord of [false, true]) test('刻印等待 ACK 與分開的面板快照時保持詳情，整批完成才更新（真言='+withWord+'、庫存先到='+stockFirst+'）',async()=>{
  const c=mount(),stock={gems:{},fusedGems:[],runes:{r01:3,r02:3,r10:3}};
  c.setTimeout=setTimeout;c.uiGemsPanelSnapshot=()=>stock;
  c.it.runes=[null,null,null,null];c.it.weaponType='sword1h';c.click({act:'toggle-rune'});
  c.click({'rune-socket':'r01'});c.click({'rune-socket':withWord?'r02':'r10'});
  const p=c.elements['detail-pane'],before=p.holes.innerHTML,stockBefore=p.gems.innerHTML,header=p.header;
  const errors=[];c.reportUiCommandFailure=(...args)=>errors.push(args);
  c.sendUiCommand=(name,args)=>{
    c.commands.push({name,args:JSON.parse(JSON.stringify(args))});c.pending.add(c.itemPendingKey(c.it.id));c.syncEquipSocketPending();
    return new Promise(resolve=>c.ack=resolve);
  };
  c.click({act:'engrave-rune'});await tick();
  c.ack(null);await tick();c.renderDetail();
  assert.equal(p.holes.innerHTML,before,'ACK 不代表裝備已回來，不得把暫放變空孔');
  assert.equal(p.gems.innerHTML,stockBefore,'不得短暫退回暫放符文的庫存');
  c.click({act:'engrave-rune'});c.click({'rune-undraft':'1'});c.click({'socket-pick':'3'});c.socketRuneToSelected('r10');
  assert.equal(c.commands.length,1,'整批等待期間不得重送或更改草稿');
  assert.equal(c.UI.equipMatMode.selIdx,2);assert.equal(c.UI.equipMatMode.draft[1],withWord?'r02':'r10');
  for(let i=0;i<2;i++){
    const args=c.commands[i].args;
    if(stockFirst){stock.runes[args.runeId]--;c.renderDetail();assert.equal(p.gems.innerHTML,stockBefore);}
    c.it=JSON.parse(JSON.stringify(c.it));c.it.runes[args.index]=args.runeId;c.renderDetail();
    assert.equal(p.holes.innerHTML,before,'中間裝備快照不逐顆重建符文列');
    if(!stockFirst)stock.runes[args.runeId]--;c.renderDetail();
    assert.equal(p.gems.innerHTML,stockBefore,'庫存快照不造成中間跳動');
    c.pending.clear();c.syncEquipSocketPending();
    if(i===0){
      await new Promise(r=>setTimeout(r,65));assert.equal(c.commands.length,2);c.ack(null);await tick();
    }
  }
  await new Promise(r=>setTimeout(r,65));
  assert.equal(p.header,header);assert.doesNotMatch(p.holes.innerHTML,/is-draft/);
  assert.equal((p.holes.innerHTML.match(/data-rune-erase=/g)||[]).length,2);
  assert.equal(/it-runeword-name/.test(p.holes.innerHTML),withWord);
  assert.deepEqual(Object.keys(c.UI.equipMatMode.draft),[]);assert.equal(c.UI.equipMatMode.engraving,false);
  assert.match(c.elements['equip-action-bar'].innerHTML,/data-act="toggle-rune"/);assert.deepEqual(errors,[]);
});

test('刻印第二顆失敗或傳輸失敗：已刻印的保留、未刻印的仍暫放並解除整批鎖',async()=>{
  for(const reject of [false,true]){
    const c=mount();c.uiGemsPanelSnapshot=()=>({runes:{r01:3,r10:3}});c.click({act:'toggle-rune'});
    c.click({'rune-socket':'r01'});c.click({'rune-socket':'r10'});
    const errors=[];c.reportUiCommandFailure=(...args)=>errors.push(args);
    const send=c.sendUiCommand;
    c.sendUiCommand=(name,args,opts)=>{
      if(reject&&c.commands.length===1){c.commands.push({name,args});return Promise.reject(new Error('模擬斷線'));}
      return send(name,args,opts);
    };
    const run=c.engraveRuneDrafts();await tick();c.it.runes[1]='r01';c.finish(null);await tick();
    assert.equal(c.commands.length,2);
    if(!reject)c.finish('符文不足');
    await run;
    assert.equal(c.UI.equipMatMode.engraving,false);assert.deepEqual(Object.keys(c.UI.equipMatMode.draft),['2']);
    assert.match(c.elements['detail-pane'].holes.innerHTML,/data-rune-erase="1"/);
    assert.match(c.elements['detail-pane'].holes.innerHTML,/data-rune-undraft="2"/);
    assert.equal(c.commands.length,2);
    if(reject)assert.match(errors[0][1].message,/模擬斷線/);
  }
});

test('刻印晚到的 ACK 不清除新模式或新裝備；換頁後不再送下一顆',async()=>{
  const c=mount();c.uiGemsPanelSnapshot=()=>({runes:{r01:3,r10:3}});c.click({act:'toggle-rune'});
  c.click({'rune-socket':'r01'});c.click({'rune-socket':'r10'});
  const oldMode=c.UI.equipMatMode,run=c.engraveRuneDrafts();await tick();
  c.it={...c.it,id:'other',runes:[null,null,null,null]};c.UI.sel.id='other';c.renderDetail();
  const newMode=c.UI.equipMatMode,html=c.elements['detail-pane'].holes.innerHTML;
  c.finish(null);await run;
  assert.equal(oldMode.engraving,false);assert.equal(c.UI.equipMatMode,newMode);
  assert.equal(c.elements['detail-pane'].holes.innerHTML,html);assert.equal(c.commands.length,1);
});

test('等待面板逾時停止後續刻印、保留草稿並回報；晚到快照仍能正常更新',async()=>{
  const c=mount();c.uiGemsPanelSnapshot=()=>({runes:{r01:3,r10:3}});c.click({act:'toggle-rune'});
  c.click({'rune-socket':'r01'});c.click({'rune-socket':'r10'});
  const errors=[];c.reportUiCommandFailure=(...args)=>errors.push(args);
  const wait=c.waitUiCommandIdle;c.waitUiCommandIdle=key=>wait(key,0);
  c.sendUiCommand=(name,args)=>{c.commands.push({name,args});c.pending.add(c.itemPendingKey(c.it.id));return Promise.resolve(null);};
  await c.engraveRuneDrafts();
  assert.equal(c.commands.length,1);assert.equal(c.UI.equipMatMode.engraving,false);
  assert.deepEqual(Object.keys(c.UI.equipMatMode.draft),['1','2']);assert.match(errors[0][1].message,/逾時/);
  assert.match(c.elements['detail-pane'].holes.innerHTML,/data-rune-undraft="1"/);
  c.it.runes[1]='r01';c.pending.clear();c.renderDetail();
  assert.match(c.elements['detail-pane'].holes.innerHTML,/data-rune-erase="1"/);
  assert.deepEqual(Object.keys(c.UI.equipMatMode.draft),['2']);
});
test('已刻印的孔不能暫放；切換寶石／符文時丟掉暫放；沒有符文孔時說明原因；互切整頁重建',()=>{
  const c=mount(),stock={gems:{ruby:{5:1}},fusedGems:[],runes:{r01:2}};c.uiGemsPanelSnapshot=()=>stock;const p=c.elements['detail-pane'];
  c.click({act:'toggle-rune'});c.click({'socket-pick':'0'});c.click({'rune-socket':'r01'});assert.deepEqual(Object.keys(c.UI.equipMatMode.draft),[],'孔 1 已刻印，不能暫放');
  c.click({'socket-pick':'1'});c.click({'rune-socket':'r01'});assert.equal(Object.keys(c.UI.equipMatMode.draft).length,1);
  const holes=p.holes;c.click({act:'toggle-socket'});assert.notEqual(p.holes,holes);assert.match(p.gems.innerHTML,/data-gem-socket="ruby"/);assert.doesNotMatch(p.gems.innerHTML,/data-rune-socket/);
  const sockHoles=p.holes;c.click({act:'toggle-rune'});assert.notEqual(p.holes,sockHoles);assert.match(p.gems.innerHTML,/data-rune-socket/);assert.doesNotMatch(p.gems.innerHTML,/data-gem-socket/);
  assert.deepEqual(Object.keys(c.UI.equipMatMode.draft),[],'離開符文頁後暫放不留');
  c.it.rarity=0;c.it.runes=[];c.renderDetail();
  assert.match(p.holes.innerHTML,/沒有符文孔/);assert.doesNotMatch(p.holes.innerHTML,/data-socket-pick/);assert.ok(p.gems.buttons.length>0&&p.gems.buttons.every(b=>b.disabled));
  c.socketRuneToSelected('r01');assert.equal(Object.keys(c.UI.equipMatMode.draft).length,0,'沒有符文孔時暫放不了');assert.equal(c.commands.length,0);
});

for(const action of ['upgrade','toggle-reroll','toggle-socket','toggle-rune']) test('換選裝備保留功能頁：'+action,()=>{
  for(const source of ['equip','inv']){
    const c=mount();c.rememberEquipmentSelection=()=>{};
    if(action==='upgrade'){c.click({act:'toggle-socket'});c.click({act:'upgrade'});}
    else c.click({act:action});
    const oldMode=c.UI.equipMatMode||c.UI.equipRerollMode;
    if(c.UI.equipMatMode){c.UI.equipMatMode.selIdx=3;c.UI.equipMatMode.advanceFrom=3;c.UI.equipMatMode.eraseConfirm=0;}
    if(action==='toggle-rune')c.UI.equipMatMode.draft={3:'r01'};
    c.selectFilledCell({getAttribute:key=>({'data-id':'other','data-src':source,'data-slot':'helmet'})[key]});
    c.it={...c.it,id:'other',slot:'helmet',name:'新頭盔',affixes:[{key:'unused',roll:1},{key:'str',roll:1}],
      sockets:[{type:'ruby',level:1},null],runes:[null,null]};
    c.renderDetail();
    const bar=c.elements['equip-action-bar'].innerHTML;
    const active=action==='toggle-reroll'?'reroll-affix':action==='upgrade'&&source==='inv'?'equip':action;
    assert.match(bar,new RegExp('class="btn btn-primary[^\"]*" data-act="'+active+'"'));
    assert.equal(c.UI.sel.id,'other');assert.equal(c.commands.length,0,'換件不執行養成或扣款');
    if(action==='upgrade'){assert.equal(c.UI.equipMatMode,null);assert.equal(c.UI.equipRerollMode,null);}
    else if(action==='toggle-reroll'){
      assert.equal(c.UI.equipRerollMode.itemId,'other');assert.equal(c.UI.equipRerollMode.selIdx,1,'改選新裝備第一條有效詞條');
      assert.notEqual(c.UI.equipRerollMode,oldMode);
    }else{
      const mode=c.UI.equipMatMode;assert.notEqual(mode,oldMode);assert.equal(mode.itemId,'other');
      assert.equal(mode.selIdx,action==='toggle-socket'?1:0,'依新裝備重選空孔');
      assert.equal(mode.advanceFrom,undefined);assert.equal(mode.eraseConfirm,undefined);assert.equal(mode.engraving,undefined);
      if(action==='toggle-rune')assert.deepEqual(Object.keys(mode.draft),[],'舊裝備暫放不移植到新裝備');
      c.renderDetail();assert.equal(c.UI.equipMatMode,mode,'同件重繪不重設操作');
    }
  }
});

test('寶石指令晚到只更新舊裝備，換件自動保留寶石頁且不跳新裝備的孔',async()=>{
  const c=mount();c.click({act:'toggle-socket'});c.click({'gem-socket':'ruby','gem-level':'5'});
  assert.equal(c.commands.length,1);assert.equal(c.commands[0].args.itemId,'gear');
  c.it={...c.it,id:'other',sockets:[null,null]};c.UI.sel.id='other';c.renderDetail();
  const mode=c.UI.equipMatMode;c.finish(null);await tick();
  assert.equal(mode.itemId,'other');assert.equal(c.UI.equipMatMode,mode);assert.equal(mode.selIdx,0);
  assert.equal(mode.advanceFrom,undefined);assert.equal(c.commands.length,1);
});

test('換到空裝備格再選無孔裝備仍保留功能，洗煉無詞條時停用原操作',()=>{
  for(const action of ['toggle-reroll','toggle-socket','toggle-rune']){
    const c=mount();c.click({act:action});const old=c.it;
    c.it=null;c.UI.sel={source:'equip-slot',slot:'helmet'};c.renderDetail();
    c.it={...old,id:'other',rarity:0,affixes:[],sockets:[],runes:[]};c.UI.sel={id:'other',source:'equip',slot:'helmet'};c.renderDetail();
    if(action==='toggle-reroll'){
      assert.equal(c.UI.equipRerollMode.itemId,'other');assert.equal(c.UI.equipRerollMode.selIdx,-1);
      assert.match(c.elements['equip-action-bar'].innerHTML,/data-act="reroll-affix" disabled/);
    }else{
      assert.equal(c.UI.equipMatMode.itemId,'other');assert.equal(c.UI.equipMatMode.selIdx,-1);
      assert.ok(c.elements['detail-pane'].classList.contains('is-socket-page'));
    }
    assert.equal(c.commands.length,0);
  }
});
test('鑲嵌頁有標題、孔及每類最高級寶石與數量，只有鑲嵌紅色且重按不退出',()=>{
  const c=mount();c.click({act:'toggle-socket'});
  const h=c.elements['detail-pane'].innerHTML,bar=c.elements['equip-action-bar'].innerHTML;
  assert.match(h,/it-name/);assert.match(h,/it-sub/);assert.doesNotMatch(h,/it-affixes|it-enchant|data-rune-socket/);assert.equal(c.elements['equip-material-panel'].innerHTML,'');
  assert.equal((h.match(/data-gem-level=/g)||[]).length,2);assert.match(h,/data-gem-socket-fused="f"/);
  assert.doesNotMatch(h,/data-gem-level="1"/);assert.match(h,/socket-gem-count">×2/);assert.match(h,/socket-gem-count">×1/);
  assert.equal((bar.match(/btn-primary/g)||[]).length,1);assert.match(bar,/btn btn-primary" data-act="toggle-socket"/);
  const mode=c.UI.equipMatMode;c.click({act:'toggle-socket'});assert.equal(c.UI.equipMatMode,mode);assert.equal(c.commands.length,0);
});

test('標題即時更新強化、鎖定及評分，保留未變的孔與寶石節點',()=>{
  const c=mount();c.click({act:'toggle-socket'});const p=c.elements['detail-pane'];
  const header=p.header,holes=p.holes,gems=p.gems,gem=p.querySelector('[data-gem-level="5"]'),pick=p.holes.querySelector('[data-socket-pick="2"]');
  c.it.name='新裝備';c.it.upgrade=34;c.it.level=200;c.it.locked=true;c.renderDetail();
  assert.equal(p.header,header);assert.match(header.innerHTML,/新裝備/);assert.match(header.innerHTML,/it-up">\+34/);assert.match(header.innerHTML,/等級 200/);assert.match(header.innerHTML,/btn-it-lock locked/);
  assert.equal(p.holes,holes);assert.equal(p.gems,gems);assert.equal(p.querySelector('[data-gem-level="5"]'),gem);assert.equal(p.holes.querySelector('[data-socket-pick="2"]'),pick);
  const before=header.innerHTML;c.it.sockets[0]={type:'ruby',level:5};c.renderDetail();
  assert.notEqual(header.innerHTML,before);assert.match(header.innerHTML,new RegExp('評分 '+c.fmt(c.itemScore(c.it))));assert.equal(p.gems,gems);assert.equal(p.querySelector('[data-gem-level="5"]'),gem);
  c.it.sockets[0]=null;c.renderDetail();assert.equal(header.innerHTML,before);
});

test('跨面板先到的背包摘要等待完整詳情，不覆寫標題或孔位',()=>{
  const c=mount();c.click({act:'toggle-socket'});const p=c.elements['detail-pane'],header=p.header,holes=p.holes,html=header.innerHTML;
  const affixes=c.it.affixes,requests=[];c.requestPanelData=(...args)=>requests.push(JSON.parse(JSON.stringify(args)));
  delete c.it.affixes;c.renderDetail();assert.deepEqual(requests,[['inv',true,{detailIds:['gear']}]]);assert.equal(p.header,header);assert.equal(p.holes,holes);assert.equal(header.innerHTML,html);
  c.it.affixes=affixes;c.it.upgrade=5;c.renderDetail();assert.equal(p.header,header);assert.match(header.innerHTML,/it-up">\+5/);
});

test('最高級庫存耗盡後顯示下一持有級別與其數量；無庫存類型消失',async()=>{
  const c=mount(),stock={gems:{ruby:{1:9,5:1},sapphire:{2:7}},fusedGems:[]};c.uiGemsPanelSnapshot=()=>stock;c.click({act:'toggle-socket'});
  const p=c.elements['detail-pane'];assert.match(p.gems.innerHTML,/data-gem-socket="ruby" data-gem-level="5"/);assert.match(p.gems.innerHTML,/socket-gem-count">×7/);
  c.click({'gem-socket':'ruby','gem-level':'5'});assert.deepEqual(c.commands[0].args,{itemId:'gear',type:'ruby',index:0,level:5});
  stock.gems.ruby[5]=0;c.it.sockets[0]={type:'ruby',level:5};c.finish(null);await Promise.resolve();c.renderDetail();
  assert.match(p.gems.innerHTML,/data-gem-socket="ruby" data-gem-level="1"/);assert.match(p.gems.innerHTML,/socket-gem-count">×9/);assert.doesNotMatch(p.gems.innerHTML,/data-gem-level="5"/);assert.equal(c.UI.equipMatMode.selIdx,1);
  stock.gems.ruby[1]=0;c.renderDetail();assert.doesNotMatch(p.gems.innerHTML,/data-gem-socket="ruby"/);
  stock.gems.sapphire[2]=0;c.renderDetail();assert.match(p.gems.innerHTML,/尚無寶石庫存/);
});
test('選非第一孔及最高級寶石，等待中鎖定；新快照才自動跳下一空孔',async()=>{
  const c=mount();c.click({act:'toggle-socket'});c.click({'socket-pick':'2'});assert.equal(c.commands.length,0);
  c.click({'gem-socket':'ruby','gem-level':'5'});assert.deepEqual(c.commands,[{name:'gem.socket',args:{itemId:'gear',type:'ruby',index:2,level:5}}]);
  c.click({'socket-pick':'0'});c.click({'gem-socket':'ruby','gem-level':'5'});assert.equal(c.UI.equipMatMode.selIdx,2);assert.equal(c.commands.length,1);
  c.finish(null);await Promise.resolve();assert.equal(c.UI.equipMatMode.selIdx,2);
  c.it.sockets[2]={type:'ruby',level:5};c.renderDetail();assert.equal(c.UI.equipMatMode.selIdx,3);
  c.click({'socket-pick':'3'});c.socketSelectedGem(null,null,'f');assert.equal(c.commands[1].args.index,3);
  c.it.sockets[3]={fused:{id:'f',stats:[{type:'ruby',mult:1}]}};c.finish(null);await Promise.resolve();assert.equal(c.UI.equipMatMode.selIdx,0);
});
test('失敗不跳孔；晚到的成功回覆不影響新模式或新裝備',async()=>{
  const c=mount();c.click({act:'toggle-socket'});c.click({'socket-pick':'2'});c.socketSelectedGem('ruby',1,null);c.finish('沒有這種寶石');await Promise.resolve();assert.equal(c.UI.equipMatMode.selIdx,2);
  c.socketSelectedGem('ruby',1,null);c.click({act:'upgrade'});assert.equal(c.UI.equipMatMode,null);c.finish(null);await Promise.resolve();assert.equal(c.UI.equipMatMode,null);
  c.click({act:'toggle-socket'});c.socketSelectedGem('ruby',1,null);c.it.id='other';c.UI.sel.id='other';c.click({act:'toggle-socket'});const newMode=c.UI.equipMatMode;c.finish(null);await Promise.resolve();assert.equal(c.UI.equipMatMode,newMode);assert.equal(newMode.selIdx,0);
});
test('滿孔仍显示全部庫存及各孔卸下按钮，選已鑲孔不能鑲入',()=>{
  const c=mount();c.it.sockets=c.it.sockets.map(()=>({type:'ruby',level:1}));c.click({act:'toggle-socket'});
  assert.equal((c.elements['detail-pane'].innerHTML.match(/class="socket-remove"/g)||[]).length,4);
  assert.equal(c.elements['detail-pane'].querySelector('[data-gem-level="5"]').disabled,true);
  c.socketSelectedGem('ruby',1,null);assert.equal(c.commands.length,0);c.click({'socket-remove':'3'});
  assert.deepEqual(c.commands,[{name:'gem.unsocket',args:{itemId:'gear',index:3}}]);c.click({'socket-remove':'3'});assert.equal(c.commands.length,1);
});

test('選孔與相同快照重繪保留寶石節點、孔位節點及捲動',()=>{
  const c=mount();c.click({act:'toggle-socket'});const p=c.elements['detail-pane'];
  const gem=p.querySelector('[data-gem-level="5"]'),pick=p.holes.querySelector('[data-socket-pick="2"]');p.gems.scrollTop=90;
  c.click({'socket-pick':'2'});assert.equal(p.querySelector('[data-gem-level="5"]'),gem);assert.equal(p.holes.querySelector('[data-socket-pick="2"]'),pick);assert.equal(pick.getAttribute('aria-pressed'),'true');
  c.renderDetail();assert.equal(p.querySelector('[data-gem-level="5"]'),gem);assert.equal(p.holes.querySelector('[data-socket-pick="2"]'),pick);assert.equal(p.gems.scrollTop,90);
});

test('等待解除立即恢復孔位和寶石，已鑲孔仍禁止覆蓋',()=>{
  const c=mount();c.click({act:'toggle-socket'});const p=c.elements['detail-pane'],gem=p.querySelector('[data-gem-level="5"]');
  c.pending.add(c.itemPendingKey(c.it.id));c.syncEquipSocketPending();assert.equal(gem.disabled,true);assert.equal(p.holes.buttons[0].disabled,true);
  c.pending.clear();c.syncEquipSocketPending();assert.equal(gem.disabled,false);assert.equal(p.holes.buttons[0].disabled,false);
  c.it.sockets[0]={type:'ruby',level:1};c.syncEquipSocketPending();assert.equal(gem.disabled,true);
  c.it.sockets[0]=null;c.renderDetail();assert.equal(p.querySelector('[data-gem-level="5"]'),gem);assert.equal(gem.disabled,false);
});

test('相同可鑲狀態切孔不掃寶石或重寫未變aria，只更新新舊孔位',()=>{
  const c=mount();c.it.sockets[1]={type:'ruby',level:5};c.it.sockets[3]={type:'ruby',level:1};c.click({act:'toggle-socket'});
  const p=c.elements['detail-pane'],gems=p.gems,buttons=gems.buttons.slice();let queries=0,ariaWrites=0,renders=0;
  const query=gems.querySelectorAll;gems.querySelectorAll=s=>{queries++;return query(s);};
  p.holes.querySelectorAll('[data-socket-pick]').forEach(b=>{const set=b.setAttribute;b.setAttribute=(n,v)=>{if(n==='aria-pressed')ariaWrites++;set(n,v);};});
  const render=c.renderDetail;c.renderDetail=()=>{renders++;render();};
  c.click({'socket-pick':'2'});assert.equal(queries,0);assert.equal(ariaWrites,2);assert.equal(renders,0);assert.deepEqual(gems.buttons,buttons);
  c.click({'socket-pick':'2'});assert.equal(queries,0);assert.equal(ariaWrites,2);
  c.click({'socket-pick':'1'});assert.equal(queries,1);assert.ok(buttons.every(b=>b.disabled));
  c.click({'socket-pick':'3'});assert.equal(queries,1);assert.ok(buttons.every(b=>b.disabled));
  c.click({'socket-pick':'0'});assert.equal(queries,2);assert.ok(buttons.every(b=>!b.disabled));assert.equal(c.commands.length,0);
});

test('庫存清單替換後重新同步禁用，pending及換件仍正確',()=>{
  const c=mount(),stock={gems:{ruby:{5:2}},fusedGems:[]};c.uiGemsPanelSnapshot=()=>stock;c.it.sockets[0]={type:'ruby',level:5};c.click({act:'toggle-socket'});c.click({'socket-pick':'0'});
  const p=c.elements['detail-pane'],gems=p.gems,before=gems.buttons[0];assert.equal(before.disabled,true);
  stock.gems.ruby[5]=1;c.renderDetail();assert.equal(p.gems,gems);assert.notEqual(gems.buttons[0],before);assert.equal(gems.buttons[0].disabled,true);
  c.click({'socket-pick':'2'});assert.equal(gems.buttons[0].disabled,false);
  c.pending.add(c.itemPendingKey(c.it.id));c.syncEquipSocketPending();assert.equal(gems.buttons[0].disabled,true);
  stock.gems.sapphire={2:3};c.renderDetail();assert.ok(gems.buttons.every(b=>b.disabled));
  c.pending.clear();c.syncEquipSocketPending();assert.ok(gems.buttons.every(b=>!b.disabled));
  c.it.id='other';c.UI.sel.id='other';c.click({act:'toggle-socket'});assert.notEqual(p.gems,gems);assert.ok(p.gems.buttons.every(b=>!b.disabled));
  c.click({'socket-pick':'0'});assert.ok(p.gems.buttons.every(b=>b.disabled));
});

test('裝備符文入口：零轉200級開放，轉生後低等級仍開放；以角色進度判斷',()=>{
  for(const [level,reincarnations,unlocked] of [[1,0,false],[30,0,false],[199,0,false],[200,0,true],[201,0,true],[1,1,true],[1,2,true]]){
    const c=mount();Object.assign(c.player,{level,reincarnations});c.it.level=500;c.renderDetail();
    const button=c.elements['equip-action-bar'].innerHTML.match(/<button[^>]*data-act="toggle-rune"[^>]*>/)[0];
    assert.equal(/\sdisabled\b/.test(button),!unlocked,level+'級／'+reincarnations+'轉');
    assert.equal(button.match(/data-tip="([^"]+)"/)?.[1],unlocked?undefined:'200 級開放');
    c.click({act:'toggle-rune'});assert.equal(!!c.UI.equipMatMode,unlocked,'繞過disabled的事件仍受門檻保護');
    assert.equal(c.commands.length,0);
  }
});
test('符文入口提示會依配置更新角色等級與轉生條件',()=>{
  const c=mount();
  c.RUNE_UNLOCK_LEVEL=400;c.RUNE_UNLOCK_REINCARNATION=2;c.player.reincarnations=1;
  c.renderDetail();
  assert.match(c.elements['equip-action-bar'].innerHTML,/data-act="toggle-rune"[^>]*disabled data-tip="2 轉 400 級開放"/);
  c.RUNE_UNLOCK_LEVEL=1;c.renderDetail();
  assert.match(c.elements['equip-action-bar'].innerHTML,/data-act="toggle-rune"[^>]*disabled data-tip="2 轉開放"/);
});
test('未達符文門檻仍可用寶石；缺少角色快照鎖入口，舊符文草稿不可刻印',()=>{
  const c=mount();c.player.level=199;c.renderDetail();c.click({act:'toggle-socket'});
  assert.equal(c.UI.equipMatMode.mode,'socket');
  c.click({act:'toggle-rune'});assert.equal(c.UI.equipMatMode.mode,'socket');
  c.player.level=200;c.click({act:'toggle-rune'});c.UI.equipMatMode.draft={1:'r01'};
  c.player.level=199;c.click({act:'engrave-rune'});assert.equal(c.commands.length,0);
  c.renderDetail();assert.equal(c.UI.equipMatMode,null);assert.doesNotMatch(c.elements['equip-action-bar'].innerHTML,/engrave-rune/);
  c.uiHeaderPanelSnapshot=()=>null;c.renderDetail();assert.match(c.elements['equip-action-bar'].innerHTML,/data-act="toggle-rune"[^>]* disabled/);
});

test('角色快照抵達即同步符文入口：初次載入與199升200級，不必重選裝備',()=>{
  const c=mount(),callbacks={};
  vm.runInContext(fs.readFileSync(path.join(root,'js/worker/protocol.js'),'utf8'),c);
  c.WorkerBridge={on:(name,fn)=>{callbacks[name]=fn;}};
  c.refreshUiPanelSubscriptions=c.updateWorkerSafeModeMarker=c.requestPanelData=c.releaseUiPendingByPanel=c.showPendingTowerResultModalIfReady=()=>{};
  c.uiHeaderPanelSnapshot=()=>c.UI_WORKER_STATE.panels.header;
  c.renderDetail();assert.match(c.elements['equip-action-bar'].innerHTML,/data-act="toggle-rune"[^>]* disabled/);
  assert.equal(c.bindWorkerUiState(),true);
  for(const [level,reincarnations,unlocked] of [[200,0,true],[199,0,false],[200,0,true],[1,1,true],[1,0,false]]){
    callbacks[c.MSG_OUT.PANEL]({name:'header',data:{player:{...c.player,level,reincarnations}}});
    const button=c.elements['equip-action-bar'].innerHTML.match(/<button[^>]*data-act="toggle-rune"[^>]*>/)[0];
    assert.equal(/\sdisabled\b/.test(button),!unlocked);
  }
});
