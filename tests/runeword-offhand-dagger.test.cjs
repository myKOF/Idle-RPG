'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {createEngine}=require('../scripts/sim/engine.js');
const plain=x=>JSON.parse(JSON.stringify(x));
function boot(){const e=createEngine({seed:71}).boot(null),c=e.ctx;c.G.player.reincarnations=8;c.G.player.gold=1e12;c.G.player.scrap=1e12;c.G.player.essence=1e12;return {e,c};}
function dagger(c,word,type='dagger1h'){
 const rarity=c.RARITIES.findIndex((_,r)=>c.rwSlotCountAt(r,false)>=word.runes.length);
 assert.ok(rarity>=0,'配置有足夠符文孔');
 const it=c.makeEquipment(350,{rarity,slot:'weapon',weaponType:type});
 it.affixes=[];it.passives=[];it.sockets=[];it.upgrade=40;it.runes=Array.from(word.runes);return it;
}
const CASTER_IDS=['rw_frostwhisper','rw_burnstar','rw_winterherald','rw_poisoncloud','rw_chainstorm','rw_thunderemperor','rw_permafrost','rw_glacier'];

test('小刀依原生主副手資格匹配兩側真言，其他武器與明確類型限制維持',()=>{
 const {c}=boot(),it={slot:'weapon',weaponType:'dagger1h'};
 for(const base of ['mainHand','oneHand','melee','offHand','caster','dagger1h'])assert.equal(c.rwItemMatches(it,[base]),true,base);
 for(const base of ['twoHand','shield','focus','staff2h','armor','jewelry'])assert.equal(c.rwItemMatches(it,[base]),false,base);
 for(const type of ['sword1h','magicSword1h','greatsword2h','axe2h','magicSword2h']){
  assert.equal(c.rwItemMatches({slot:'weapon',weaponType:type},['offHand']),false,type);
  assert.equal(c.rwItemMatches({slot:'weapon',weaponType:type},['caster']),false,type);
 }
 for(const type of ['focus','spellbook','orb']){
  assert.equal(c.rwItemMatches({slot:'weapon',weaponType:type},['offHand']),true,type);
  assert.equal(c.rwItemMatches({slot:'weapon',weaponType:type},['caster']),true,type);
 }
 assert.equal(c.rwItemMatches({slot:'weapon',weaponType:'shield'},['caster']),false);
 assert.equal(c.rwItemMatches({slot:'weapon',weaponType:'wand1h'},['offHand']),false);
});

test('全部8組施法類／副手配方在小刀成形，屬性與觸發聚合及說明與法器一致',()=>{
 const {c}=boot();
 assert.deepEqual(Array.from(c.RUNEWORDS.filter(w=>w.bases.includes('caster')),w=>w.id),CASTER_IDS);
 for(const id of CASTER_IDS){
  const w=c.RUNEWORD_BY_ID[id],it=dagger(c,w),focus=dagger(c,w,'focus');
  assert.equal(c.rwActiveWord(it)?.word.id,id,id);
  assert.deepEqual(plain(c.rwItemStatEntries(it)),plain(c.rwItemStatEntries(focus)),id+'數值同源');
  const agg=c.rwNewAggregate();c.rwAddItem(agg,it);assert.deepEqual(plain(agg.words),[id]);
  assert.deepEqual(plain(agg.fx),plain(w.fx||{}));assert.equal(agg.procs.length,(w.procs||[]).length);
  assert.match(c.itemRuneHTML(it,null),new RegExp(w.name));
  assert.equal((c.itemRuneHTML(it,null).match(/runeword-socket/g)||[]).length,w.runes.length);
 }
});

test('截圖凜冬使者配方於副手實際增加屬性與命中暈眩，錯序不成形',()=>{
 const {c}=boot(),w=c.RUNEWORD_BY_ID.rw_winterherald,it=dagger(c,w);
 c.G.equipment.weapon=null;c.G.equipment.weapon2=it;
 it.runes=Array.from(w.runes).reverse();c.markStatsDirty();const before=c.getStats();assert.equal(c.rwActiveWord(it),null);
 it.runes=Array.from(w.runes);c.markStatsDirty();const after=c.getStats();
 assert.ok(after.matk>before.matk);assert.ok(after.rw.words.includes(w.id));assert.equal(after.rw.fx.dmgCtrlPct,w.fx.dmgCtrlPct);
 c.G.tower.active=false;const p=c.FIELD.player=c.newPlayerEntity(after);
 const foe={hp:1e8,maxHp:1e8,level:1,effects:{},buffs:{},dots:[],resist:{},ctrlRes:0};
 c.FIELD.monsters=[foe];c.FIELD.monster=foe;c.chance=()=>true;c.rwResetRT();
 c.rwOnBasicAttack(p,foe,{miss:false,dmg:1,crit:false},'mv-float',after);
 assert.ok(c.statusActive(foe,'stun'),'副手真言的命中暈眩實際觸發');
});

test('正式Worker鑲嵌、穿副手／換主手與抹除，即時刷新真言與永久發現紀錄',()=>{
 const {e,c}=boot(),w=c.RUNEWORD_BY_ID.rw_winterherald,it=dagger(c,w);it.runes=[];
 c.G.inventory.push(it);for(const id of w.runes)c.addRune(id,1);
 for(let i=0;i<w.runes.length;i++)assert.equal(e.cmd('rune.socket',{itemId:it.id,runeId:w.runes[i],index:i}).result,null);
 assert.equal(c.rwHasSeen(w.id),true);
 assert.equal(e.cmd('item.equip',{itemId:it.id,slotKey:'weapon2'}).ok,true);
 assert.equal(c.G.equipment.weapon2.id,it.id);assert.ok(c.getStats().rw.words.includes(w.id));
 const restored=createEngine({seed:71}).boot(JSON.parse(e.saveJson())).ctx;
 assert.ok(restored.getStats().rw.words.includes(w.id));assert.match(restored.itemRuneHTML(restored.G.equipment.weapon2,null),new RegExp(w.name));
 assert.equal(e.cmd('item.equip',{itemId:it.id,slotKey:'weapon'}).ok,true);
 assert.equal(c.G.equipment.weapon.id,it.id);assert.equal(c.G.equipment.weapon2,null);assert.ok(c.getStats().rw.words.includes(w.id));
 assert.equal(e.cmd('rune.erase',{itemId:it.id,index:1}).result,null);
 assert.ok(!c.getStats().rw.words.includes(w.id));assert.equal(c.rwHasSeen(w.id),true);
 assert.doesNotMatch(c.itemRuneHTML(it,null),/it-runeword-name/);
});

test('已刻好但舊版未成形的小刀存檔載入後直接生效，兩把同真言只觸發一份機制',()=>{
 const {e,c}=boot(),w=c.RUNEWORD_BY_ID.rw_winterherald,a=dagger(c,w),b=dagger(c,w);
 c.G.equipment.weapon=a;c.G.equipment.weapon2=b;delete c.G.player.runewordSeen[w.id];
 const state=JSON.parse(e.saveJson());const loaded=createEngine({seed:71}).boot(state).ctx;
 const st=loaded.getStats();assert.equal(Array.from(st.rw.words).filter(id=>id===w.id).length,1);
 assert.equal(st.rw.procs.filter(p=>p.wid===w.id).length,w.procs.length);
 assert.equal(st.rw.fx.dmgCtrlPct,w.fx.dmgCtrlPct);assert.equal(loaded.rwHasSeen(w.id),true);
 const agg=loaded.rwNewAggregate();const one=loaded.rwAddItem(agg,loaded.G.equipment.weapon),two=loaded.rwAddItem(agg,loaded.G.equipment.weapon2);
 assert.deepEqual(plain(one),plain(two));assert.ok(one.some(x=>x.src==='word'));
});

test('主端／Worker與Bridge快取一同更新',()=>{
 const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8'),html=read('index.html');
 const main=html.match(/src="js\/runeword\.js\?v=([^"]+)"/),worker=read('js/worker/sim.worker.js').match(/\.\.\/runeword\.js\?v=([^']+)'/);
 const bridge=html.match(/src="js\/bridge\.js\?v=([^"]+)"/),asset=read('js/bridge.js').match(/WORKER_ASSET_VERSION = '([^']+)'/);
 assert.ok(main&&worker&&bridge&&asset);assert.equal(main[1],worker[1]);assert.equal(bridge[1],asset[1]);
});
