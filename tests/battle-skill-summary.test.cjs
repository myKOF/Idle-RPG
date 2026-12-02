const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const root=path.resolve(__dirname,'..');
function mount() {
  const tip={innerHTML:'',style:{},classList:{add(){}}};
  const c={console,document:{addEventListener(){},querySelectorAll(){return[];},getElementById:id=>id==='sk-tooltip'?tip:null}};c.window=c;vm.createContext(c);
  for(const file of ['util','strings_data','strings','data','status','formula','battlefield','skills','skills2','ui'])vm.runInContext(fs.readFileSync(path.join(root,'js',file+'.js'),'utf8'),c,{filename:file});
  c.tip=tip;c.snap={skills2:{levels:{earthguard:Array(7).fill(10)},progress:{level:2000,reinc:20,towerHighest:150},ult:{earthguard:{pick:0,lv:10}}}};
  c.uiSkillsPanelSnapshot=()=>c.snap;c.uiTalentPanelSnapshot=()=>({});c.uiHeaderPanelSnapshot=()=>({player:{}});c.positionSkTooltip=()=>{};
  return c;
}
function slotAnchor(container) {
  return { closest: selectors => selectors.split(',').some(s => s.trim() === container) ? {} : null };
}
test('快捷列超神滿級總80，只顯示第八階效果；其他技能群組提示保留完整進化',()=>{
  const c=mount();c.showSkillTooltip('sg:earthguard',slotAnchor('#battle-skill-bar'));
  assert.match(c.tip.innerHTML,/總 Lv\.80 \/ 80/);assert.match(c.tip.innerHTML,/第8階【終極進化】/);
  assert.doesNotMatch(c.tip.innerHTML,/第[1-7]階|sg-tier-list/);
  c.showSkillTooltip('sg:earthguard',{closest:()=>null});assert.match(c.tip.innerHTML,/總 Lv\.80/);assert.match(c.tip.innerHTML,/第1階/);assert.match(c.tip.innerHTML,/第8階/);
});
test('未選超神及失效超神回到最高已學普通階，未學沒有虛構效果',()=>{
  const c=mount();delete c.snap.skills2.ult.earthguard;
  let h=c.battleSkillGroupTooltipHTML('earthguard',Array(7).fill(10),c.snap);assert.match(h,/總 Lv\.70 \/ 80/);assert.match(h,/第7階/);assert.doesNotMatch(h,/第[1-6]階/);
  c.snap.skills2.ult.earthguard={pick:0,lv:3};const lvs=[10,10,3,0,0,0,0];h=c.battleSkillGroupTooltipHTML('earthguard',lvs,c.snap);assert.match(h,/總 Lv\.26 \/ 80/);assert.match(h,/第3階/);assert.doesNotMatch(h,/第8階|第1階|第2階/);
  delete c.snap.skills2.ult.earthguard;h=c.battleSkillGroupTooltipHTML('earthguard',Array(7).fill(0),c.snap);assert.match(h,/尚未學習/);assert.match(h,/總 Lv\.0 \/ 80/);
});
test('不同超神等級加入總等級，未開放超神的群組保留原上限',()=>{
  const c=mount();c.snap.skills2.ult.earthguard.lv=4;let h=c.battleSkillGroupTooltipHTML('earthguard',Array(7).fill(10),c.snap);assert.match(h,/總 Lv\.74 \/ 80/);assert.match(h,/Lv\.4/);
  // 現有群組皆已開放超神；以未開放的定義 fixture 驗證舊群組上限。
  const gid='earthguard';c.SKILLS2[gid].ult=null;const count=c.SKILLS2[gid].tiers.length;h=c.battleSkillGroupTooltipHTML(gid,Array(count).fill(10),c.snap);assert.match(h,new RegExp('總 Lv\\.'+(count*10)+' / '+count*10));
});
test('反擊雖是被動，快捷列與群組提示都顯示每次反擊的法力；其他被動不顯示',()=>{
  const c=mount();const lvs=Array(7).fill(10);c.snap.skills2.levels.counter=lvs;c.snap.skills2.progress.towerHighest=100;
  const ultIdx=c.SKILLS2.counter.ult.findIndex(u=>u.id==='holyBody');c.snap.skills2.ult.counter={pick:ultIdx,lv:10};
  const mp=c.skills2PassiveMinMp('counter',lvs,c.sgUiUltRaw(c.snap),c.sgUiUnlockProgress(c.snap));
  assert.ok(mp>0);assert.equal(mp,c.skills2TierManaCost('counter',0,'holyBody',c.sgUiUnlockProgress(c.snap)));
  const mark='<span class="skt-mp">🔵 '+mp+' MP／次反擊</span>';
  assert.ok(c.battleSkillGroupTooltipHTML('counter',lvs,c.snap).includes(mark));
  c.showSkillTooltip('sg:counter',{closest:()=>null});assert.ok(c.tip.innerHTML.includes('🔵 '+mp+' MP／次反擊'));
  // 沒選超神：取最高已學階段那一份
  delete c.snap.skills2.ult.counter;const lv3=[10,10,3,0,0,0,0];
  const mp3=c.skills2TierManaCost('counter',2,null,c.sgUiUnlockProgress(c.snap));assert.ok(mp3>0);
  assert.ok(c.battleSkillGroupTooltipHTML('counter',lv3,c.snap).includes('🔵 '+mp3+' MP／次反擊'));
  // 沒有觸發費用的被動（大地守護）維持不顯示法力
  assert.doesNotMatch(c.battleSkillGroupTooltipHTML('earthguard',Array(7).fill(10),c.snap),/skt-mp/);
});

test('技能介面與戰鬥裝配格共用摘要，所有群組普通階與終極選項顯示一致',()=>{
  const c=mount();
  for(const gid of Object.keys(c.SKILLS2)) {
    const group=c.SKILLS2[gid];
    const levels=Array(group.tiers.length).fill(0);levels[0]=1;
    const cases=[{levels,ult:null}, {levels:Array(group.tiers.length).fill(10),ult:null}];
    for(let pick=0;pick<(group.ult||[]).length;pick++) {
      cases.push({levels:Array(group.tiers.length).fill(10),ult:{pick,lv:4}});
      cases.push({levels,ult:{pick,lv:4}}); // 已保留但普通階不足，進化失效。
    }
    for(const state of cases) {
      c.snap.skills2.levels[gid]=state.levels;
      c.snap.skills2.ult[gid]=state.ult;
      c.showSkillTooltip('sg:'+gid,slotAnchor('#battle-skill-bar'));
      const battle=c.tip.innerHTML;
      c.showSkillTooltip('sg:'+gid,slotAnchor('#skill-loadout'));
      assert.equal(c.tip.innerHTML,battle,gid+' '+JSON.stringify(state));
      assert.match(c.tip.innerHTML,/總 Lv\.\d+ \/ \d+/);
      assert.doesNotMatch(c.tip.innerHTML,/sg-tier-list|skill-icon-img/);
    }
  }
});

test('正式技能裝配欄不被簡易提示攔截，空格鎖格提示及卸下拖曳標記保留',()=>{
  const c=mount(), nodes={};
  for(const id of ['skill-trees','skill-loadout','loadout-cap']) nodes[id]={innerHTML:'',textContent:''};
  c.document.getElementById=id=>nodes[id]||null;
  c.document.querySelector=()=>null;
  c.renderSkillBrowser=()=>{};
  c.syncSkillUnlockToggle=()=>{};
  c.snap.loadout=['sg:earthguard'];c.snap.loadoutSize=2;
  c.UI.selectedSkillLoadoutIndex=0;
  c.renderSkills();
  const slots=Array.from(nodes['skill-loadout'].innerHTML.matchAll(/<div\b([^>]+)>/g),m=>m[1]);
  assert.equal(slots.length,c.LOADOUT_SIZE.max);
  assert.match(slots[0],/data-sk="sg:earthguard"/);
  assert.doesNotMatch(slots[0],/data-tt-title|data-tt-desc/);
  assert.match(slots[0],/draggable="true"/);
  assert.match(slots[0],/data-loadout-slot-index="0"/);
  assert.match(nodes['skill-loadout'].innerHTML,/data-skill-unequip="sg:earthguard"/);
  assert.match(slots[1],/empty.*data-tt-title=.*data-tt-desc=/);
  assert.match(slots[2],/locked.*data-tt-title=.*data-tt-desc=/);
});
