'use strict';
/* 封魔塔魔王祭壇（js/battle-arena.js）與野外 ⇄ 魔王戰的轉場（js/battle-renderer.js）。
   好不好看要人眼看；這裡守的是「壞了不會報錯、只會安靜地不見或越長越多」的部分：
   畫法有沒有拋例外、進出場有沒有洩漏節點、標題卡會不會收掉、轉場會不會卡在全黑、
   以及轉場長度有沒有跟模擬層的「登場」對齊。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const { readExpanded } = require('./helpers/str-expand.cjs');
const read = (f) => readExpanded(path.join(root, f));

function fakeContext() {
  const gradient = { addColorStop() {} };
  return new Proxy({}, {
    get(t, key) {
      if (key in t) return t[key];
      if (key === 'createLinearGradient' || key === 'createRadialGradient' || key === 'createPattern') return () => gradient;
      if (key === 'measureText') return () => ({ width: 10 });
      return () => {};
    },
    set(t, key, value) { t[key] = value; return true; }
  });
}

function fakePixi() {
  let alive = 0;
  const point = () => ({ x: 1, y: 1, set(a, b) { this.x = a; this.y = b === undefined ? a : b; } });
  class Container {
    constructor() { alive++; this.children = []; this.parent = null; this.visible = true; this.x = 0; this.y = 0; this.alpha = 1; this.scale = point(); this.rotation = 0; this.skew = { x: 0 }; }
    addChild(c) { if (c.parent) c.parent.removeChild(c); this.children.push(c); c.parent = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parent = null; return c; }
    destroy(o) {
      if (this.destroyed) return;
      alive--; this.destroyed = true;
      if (o && o.children) this.children.slice().forEach((c) => c.destroy(o));
      if (this.parent) this.parent.removeChild(this);
    }
  }
  /* 與真的 Pixi 一樣：anchor 是 getter，底層放在 _anchor（自訂屬性撞名就會讓 anchor.set 消失） */
  class Sprite extends Container { constructor(tex) { super(); this.texture = tex; this._anchor = point(); this.tint = 0xffffff; } get anchor() { return this._anchor; } }
  class Text extends Container { constructor(o) { super(); this.text = o.text; this.style = o.style; this.anchor = point(); } }
  class Graphics extends Container { rect() { return this; } fill() { return this; } }
  class Texture { constructor(o) { this.o = o; } }
  class CanvasSource { constructor(o) { this.o = o; } }
  return { PIXI: { Container, Sprite, Text, Graphics, Texture, CanvasSource }, alive: () => alive, Container };
}

function loadArena(search) {
  const warnings = [];
  const ctx = {
    console: { warn: (...a) => warnings.push(a.join(' ')), log() {}, info() {} },
    document: { createElement: () => ({ width: 0, height: 0, getContext: () => fakeContext() }) },
    location: { search: search || '' },
    Math, Map
  };
  vm.createContext(ctx);
  vm.runInContext(read('js/decor-sculpt.js'), ctx);
  vm.runInContext(read('js/decor-nature.js'), ctx);
  ctx.DecorNature.registerImages(Object.fromEntries(Object.keys(ctx.DecorNature.spriteFiles).map(key=>[key,{width:128,height:192}])));
  vm.runInContext(read('js/battle-decor.js'), ctx);
  vm.runInContext(read('js/battle-arena.js'), ctx);
  return { BossArena: ctx.BossArena, BattleDecor: ctx.BattleDecor, warnings };
}

function makeArena(BossArena, P) {
  const layers = { base: new P.Container(), glow: new P.Container(), prop: new P.Container(), ambient: new P.Container(), title: new P.Container() };
  const arena = BossArena.create({
    PIXI: P.PIXI, groundScale: 0.5,
    planeBase: layers.base, planeGlow: layers.glow, propLayer: layers.prop,
    ambientLayer: layers.ambient, titleLayer: layers.title
  });
  return { arena, layers };
}

test('authoritative arena keeps identical world geometry across small and fullscreen viewports', () => {
  const {BossArena}=loadArena(),P=fakePixi(),{arena,layers}=makeArena(BossArena,P);
  const bounds={cx:2400,cy:-600,viewWidth:800,viewHeight:800,halfWidth:800,halfHeight:1600};
  let center;
  for(const [W,H] of [[320,480],[1440,1000],[1920,1080]]){
    arena.enter({cx:bounds.cx,cy:bounds.cy,tier:'trial',W,H,arena:bounds});
    const actual=arena.stats();
    if(center)assert.deepEqual(actual.center,center);else center=actual.center;
    assert.equal(actual.bounds,bounds);
    assert.equal(layers.base.children[0].width,bounds.halfWidth*8);
    assert.equal(layers.base.children[0].height,bounds.halfHeight*8);
    arena.exit();assert.equal(arena.stats().bounds,null);
  }
});

test('ARENA-ELEMENT 正式 BOSS 屬性優先，未知或物理屬性保留塔色', () => {
  const {BossArena}=loadArena();
  assert.equal(BossArena.elementOf({elem:'poison',attr:'light',hell:true}),'poison');
  assert.equal(BossArena.elementOf({elem:null,attr:'light'}),'light');
  assert.equal(BossArena.elementOf({elem:'physical',attr:'unknown'}),null);
  assert.equal(BossArena.elementOf({elem:'toString'}),null);
  assert.equal(BossArena.paletteFor('hell',null),BossArena.TIERS.hell);
  const green=BossArena.paletteFor('hell','poison'),holy=BossArena.paletteFor('hell','light');
  assert.equal(green.glow,'#79df48');assert.equal(holy.glow,'#ffe8a0');
  assert.equal(holy.fire2,'#ffffff');assert.notEqual(green.light,holy.light);
  assert.equal(BossArena.TIERS.hell.glow,'#ff8a14','元素不能污染塔別預設');
});

test('ARENA-ELEMENT 同塔連挑換屬性會換全場光色，共用法陣及物件，退出回收', () => {
  const {BossArena,warnings}=loadArena(),P=fakePixi();
  const {arena,layers}=makeArena(BossArena,P),baseline=P.alive();
  let ring,prop,flame,count;
  for(const element of Object.keys(BossArena.ELEMENT_LIGHTS)) {
    arena.enter({cx:0,cy:0,tier:'trial',element,W:800,H:800});
    arena.update({W:800,H:800,dt:1,playerX:0,playerScreenY:0});
    const pal=BossArena.paletteFor('trial',element);
    assert.equal(arena.stats().element,element);assert.equal(arena.stats().lightColor,pal.glow);
    assert.ok(layers.glow.children.filter(s=>!s._cracks).every(s=>s.tint===pal.light));
    const body=layers.prop.children.find(s=>!s._bbParent),fire=layers.prop.children.find(s=>s._sc);
    const bodies=layers.prop.children.filter(s=>s._w);
    assert.ok(bodies.every(s=>s.tint===pal.material),'石材必須承接 BOSS 的環境色');
    assert.ok(bodies.every(s=>layers.base.children.some(f=>f.x===s.x&&f.y*.5===s.y&&f.width>s._w&&f.tint===s.tint)),'每件物件的地面過渡跟隨腳點、覆蓋本體並承接同色');
    if(ring){assert.equal(layers.glow.children[0].texture,ring);assert.equal(body.texture,prop);assert.notEqual(fire.texture,flame);assert.equal(P.alive(),count);}
    ring=layers.glow.children[0].texture;prop=body.texture;flame=fire.texture;count=P.alive();
    assert.equal(layers.prop.children.filter(s=>s._sc).length,16,'四盆火＋十二道燭火');
  }
  arena.exit();assert.equal(P.alive(),baseline);assert.deepEqual(warnings,[]);
});

test('ARENA-ELEMENT Renderer 接收 Worker 塔戰實體 elem／attr 並傳入祭壇', () => {
  const source=read('js/battle-renderer.js'),{BossArena}=loadArena(),calls=[];
  const c={S:{W:800,H:800,arena:{enter:o=>calls.push(o),floorTexture:()=>null}},BossArena,isFinite,String};
  vm.createContext(c);vm.runInContext(extractFunction(source,'towerFieldView')+'\n'+extractFunction(source,'enterArena'),c);
  const panel={tower:{boss:{name:'第35層・劇毒之母',elem:'poison',attr:'poison',hell:true,pos:{x:20,y:30}},player:{hp:100},playerPos:{x:0,y:0},floor:35}};
  c.enterArena(c.towerFieldView(panel),panel);assert.equal(calls[0].element,'poison');assert.equal(calls[0].tier,'hell');
  panel.tower.boss.elem=null;panel.tower.boss.attr='light';c.enterArena(c.towerFieldView(panel),panel);assert.equal(calls[1].element,'light');
});

test('ARENA-1 三座塔的貼圖都畫得出來，畫法不拋例外', () => {
  const { BossArena, warnings } = loadArena();
  const P = fakePixi();
  for (const tier of ['trial', 'hell', 'purgatory']) {
    const { arena } = makeArena(BossArena, P);
    assert.ok(arena.enter({ cx: 0, cy: 0, tier, W: 800, H: 800, title: 'BOSS', subtitle: 'x' }));
    assert.ok(arena.floorTexture(), tier + ' 要有地板貼圖');
    arena.exit();
  }
  assert.deepEqual(warnings, [], '畫法不得失敗：' + warnings.join(' / '));
});

test('ARENA-2 三座塔各一套配色；塔別由 BOSS 旗標決定', () => {
  const { BossArena } = loadArena();
  const glows = ['trial', 'hell', 'purgatory'].map((k) => BossArena.TIERS[k].glow);
  assert.equal(new Set(glows).size, 3);
  assert.equal(BossArena.tierOf({}), 'trial');
  assert.equal(BossArena.tierOf({ hell: true }), 'hell');
  assert.equal(BossArena.tierOf({ hell: true, purgatory: true }), 'purgatory');
});

test('ARENA-3 進出場不洩漏節點；連續進場（連挑）會先清掉上一座', () => {
  const { BossArena } = loadArena();
  const P = fakePixi();
  const { arena, layers } = makeArena(BossArena, P);
  arena.enter({ cx: 0, cy: 0, tier: 'trial', W: 800, H: 800, title: 'BOSS' });   // 第一次進場會建貼圖快取，之後才比節點數
  arena.exit();
  const baseline = P.alive();
  arena.enter({ cx: 100, cy: 50, tier: 'trial', W: 800, H: 800, title: 'BOSS' });
  const once = P.alive();
  assert.ok(once > baseline + 20, '祭壇要有一整圈擺件與粒子');
  assert.ok(layers.prop.children.length >= 15, '圓場邊緣一圈擺件（魔門、火盆、尖刺、燭台）');
  arena.enter({ cx: 300, cy: 50, tier: 'hell', W: 800, H: 800, title: 'BOSS2' });
  assert.equal(P.alive(), once, '再次進場不得疊出第二座');
  arena.exit();
  assert.equal(P.alive(), baseline, '離場要全部收乾淨');
  for (const l of Object.values(layers)) assert.equal(l.children.length, 0);
  assert.equal(arena.active(), false);
  assert.equal(arena.floorTexture(), null);
});

test('ARENA-MOTION 三塔局部煙霧固定六團、跟遺物腳點投影，dt=0凍結且退出全部回收', () => {
  const {BossArena}=loadArena(),P=fakePixi(),{arena,layers}=makeArena(BossArena,P);
  const baseline=P.alive();
  for(const tier of ['trial','hell','purgatory']){
    arena.enter({cx:100,cy:60,tier,W:800,H:800});
    assert.equal(arena.stats().localParticles,6);
    const local=layers.prop.children.filter(s=>s._arenaLocal);
    const view={W:800,H:800,dt:.1,playerX:100,playerScreenY:30};
    arena.update(view);
    const snap=()=>JSON.stringify(local.map(s=>[s.x,s.y,s.alpha,s.scale.x,s.scale.y]));
    const first=snap();arena.update({...view,dt:0});assert.equal(snap(),first);
    arena.update(view);assert.notEqual(snap(),first,'局部煙霧應動態升起');
    assert.ok(local.every(s=>Number.isFinite(s.x)&&Number.isFinite(s.y)));
    arena.exit();assert.equal(P.alive(),baseline,'每個塔別離場均無煙霧節點殘留');
  }
});

test('ARENA-4 標題卡播完自己收掉；狂暴時法陣更亮、心跳光暈更重', () => {
  const { BossArena } = loadArena();
  const P = fakePixi();
  const { arena, layers } = makeArena(BossArena, P);
  arena.enter({ cx: 0, cy: 0, tier: 'purgatory', W: 800, H: 800, title: '冰霜女皇', subtitle: '封魔塔 第 22 層' });
  assert.equal(layers.title.children.length, 1);
  const view = (enraged) => ({ W: 800, H: 800, dt: 1 / 30, enraged, playerX: 0, playerScreenY: 0 });
  for (let i = 0; i < 30 * 4; i++) arena.update(view(false));
  assert.equal(layers.title.children.length, 0, '標題卡約 2.7 秒後收掉');
  assert.equal(arena.stats().title, false);
  const edge = layers.ambient.children[0];
  const glow = layers.glow.children.find((c) => c.blendMode === 'add' && c.width > 300);
  let calmEdge = 0, calmGlow = 0, hotEdge = 0, hotGlow = 0;
  for (let i = 0; i < 60; i++) { arena.update(view(false)); calmEdge = Math.max(calmEdge, edge.alpha); calmGlow = Math.max(calmGlow, glow.alpha); }
  for (let i = 0; i < 90; i++) arena.update(view(true));   // 先讓狂暴的閃光退掉
  for (let i = 0; i < 60; i++) { arena.update(view(true)); hotEdge = Math.max(hotEdge, edge.alpha); hotGlow = Math.max(hotGlow, glow.alpha); }
  assert.ok(hotEdge > calmEdge * 1.5, '狂暴心跳光暈更重');
  assert.ok(hotGlow > calmGlow, '狂暴法陣更亮');
});

test('ARENA-5 ?arena=0 關閉；載入順序 battle-decor → battle-arena → battle-renderer', () => {
  const { BossArena } = loadArena('?arena=0');
  const P = fakePixi();
  const { arena } = makeArena(BossArena, P);
  assert.equal(arena.enabled, false);
  assert.equal(arena.enter({ cx: 0, cy: 0, tier: 'trial', W: 800, H: 800 }), false);
  assert.ok(read('index.html').indexOf('js/battle-decor.js?v=') < read('index.html').indexOf('js/battle-arena.js?v='));
  assert.ok(read('index.html').indexOf('js/battle-arena.js?v=') < read('index.html').indexOf('js/battle-renderer.js?v='));
});

/* ---- 轉場 ---- */
function extractFunction(src, name) {
  const head = src.indexOf('function ' + name + '(');
  assert.notEqual(head, -1, '找不到函式 ' + name);
  let i = src.indexOf('{', head), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(head, i + 1);
  }
  throw new Error(name + ' 大括號沒有配對');
}

test('TRANS-1 黑圈三段（收合＋全黑＋展開）約 2～3 秒，且與模擬層的登場、回野外的出怪延後對齊', () => {
  const renderer = read('js/battle-renderer.js');
  const m = /var IRIS_CLOSE_SEC = ([0-9.]+), IRIS_HOLD_SEC = ([0-9.]+), IRIS_OPEN_SEC = ([0-9.]+);/.exec(renderer);
  assert.ok(m, '找不到轉場常數');
  const total = Number(m[1]) + Number(m[2]) + Number(m[3]);
  assert.ok(total >= 2 && total <= 3, '使用者要求約 2～3 秒（實際 ' + total + '）');
  const tower = read('js/tower.js');
  const intro = Number(/var TOWER_INTRO_SEC = ([0-9.]+);/.exec(tower)[1]);
  const hold = Number(/var TOWER_EXIT_SPAWN_HOLD_SEC = ([0-9.]+);/.exec(tower)[1]);
  assert.ok(Math.abs(intro - total) < 1e-9, '登場長度＝整段轉場（黑圈展開完才開打）');
  assert.ok(Math.abs(hold - total) < 1e-9, '回野外的出怪延後＝整段轉場');
});

function loadScene() {
  const renderer = read('js/battle-renderer.js');
  const consts = /var IRIS_CLOSE_SEC = [^;]+;/.exec(renderer)[0];
  const calls = [];
  const style = { display: 'none', width: '0px', height: '0px' };
  const c = {
    Math, isFinite, String,
    S: { W: 400, H: 300, scene: { key: 'field', phase: '', t: 0 }, lastPanel: null, ready: true,
      iris: { root: { style }, hole: { style } }, floats: [], floatMerge: {}, lastPos: {}, entities: { 'mv-float-1': {} }, bossBar: null,
      decor: { setVisible: (v) => calls.push(['decor', v]) }, arena: null, arenaEnraged: false },
    documentHidden: () => false,
    clearAllFx: () => calls.push(['clearFx']),
    killFx() {}, destroyEntity: (id) => { calls.push(['destroy', id]); delete c.S.entities[id]; },
    setTestMapScene: () => {},   // GM 測試場景的地板切換；與塔戰轉場無關
    enterArena: (tv) => calls.push(['enterArena', tv.monsters[0].name]),
    exitArena: () => calls.push(['exitArena']),
    reconcileBattle: (panel, field) => calls.push(['reconcile', field.towerView ? 'tower' : 'field'])
  };
  vm.createContext(c);
  vm.runInContext(consts + ['towerFieldView', 'sceneKeyOf', 'irisSet', 'beginSceneTransition', 'tickScene', 'applySceneSwitch',
    'sampleDemonRealm', 'syncBattle']
    .map((n) => extractFunction(renderer, n)).join('\n'), c);
  return { c, calls, style };
}
const fieldPanel = () => ({ field: { monsters: [], playerPos: { x: 0, y: 0 } }, tower: { boss: null } });
const towerPanel = (spawnAt, name) => ({
  field: { monsters: [], playerPos: { x: 0, y: 0 } },
  tower: { floor: 3, boss: { name: name || 'B', _spawnAt: spawnAt, floatSel: 'tb-float', hp: 10, maxHp: 10, pos: { x: 260, y: 0 } }, player: { hp: 1 }, playerPos: { x: 0, y: 0 } }
});
function run(c, sec) { for (let t = 0; t < sec; t += 0.05) c.tickScene(0.05); }

test('TRANS-2 進塔：收合期間凍結舊畫面，全黑那一刻才換場景，展開後照常同步', () => {
  const { c, calls, style } = loadScene();
  c.syncBattle(towerPanel(5));
  assert.equal(c.S.scene.phase, 'closing');
  assert.equal(c.S.scene.key, 'field', '黑圈收起來之前還是野外');
  assert.equal(style.display, '');
  assert.ok(!calls.some((x) => x[0] === 'reconcile'), '收合中不 reconcile');
  run(c, 1.02);
  assert.equal(c.S.scene.phase, 'black');
  assert.equal(c.S.scene.key, 'tower:5');
  assert.equal(style.width, '0px', '全黑');
  assert.deepEqual(calls.filter((x) => x[0] !== 'destroy'), [['clearFx'], ['enterArena', 'B'], ['decor', false], ['reconcile', 'tower']]);
  assert.ok(calls.some((x) => x[0] === 'destroy' && x[1] === 'mv-float-1'), '野外的實體在黑幕中清掉');
  run(c, 1.5);
  assert.equal(c.S.scene.phase, '');
  assert.equal(style.display, 'none', '展開完遮罩收起來');
  calls.length = 0;
  c.syncBattle(towerPanel(5));
  assert.deepEqual(calls, [['reconcile', 'tower']]);
});

test('TRANS-3 出塔與連挑都會轉場；轉場中場景又變了（登場中撤退）會接著再轉一次', () => {
  const { c, calls } = loadScene();
  c.syncBattle(towerPanel(5)); run(c, 2.5);
  // 連挑：下一場 BOSS（生成時刻不同）→ 再轉一次、祭壇重擺
  calls.length = 0;
  c.syncBattle(towerPanel(9, 'B2'));
  assert.equal(c.S.scene.phase, 'closing');
  run(c, 1.1);
  assert.ok(calls.some((x) => x[0] === 'enterArena' && x[1] === 'B2'));
  // 黑幕中就撤退了：展開完發現場景不對，馬上再轉回野外
  c.syncBattle(fieldPanel());
  run(c, 1.5);
  assert.equal(c.S.scene.phase, 'closing', '展開完立刻再收合');
  run(c, 1.1);
  assert.equal(c.S.scene.key, 'field');
  assert.ok(calls.some((x) => x[0] === 'exitArena'));
  assert.ok(calls.some((x) => x[0] === 'decor' && x[1] === true), '回野外地形裝飾重新出現');
  run(c, 1.5);
  assert.equal(c.S.scene.phase, '');
});

test('入侵與返回同一張野外地圖也走黑圈，結算時保留入侵場景', () => {
  const { c, calls, style } = loadScene();
  const field = { ...fieldPanel(), stage: { zone: 'volcano' } };
  const active = { id: '12', entering: true };
  const invasion = { ...field, demonRealm: { active } };
  c.syncBattle(field);
  assert.equal(c.S.scene.key, 'field:volcano');
  calls.length = 0;
  c.syncBattle(invasion);
  assert.equal(c.S.scene.phase, 'closing');
  assert.equal(c.S.scene.key, 'field:volcano');
  assert.equal(c.S.demonRealmVisible, undefined);
  assert.deepEqual(calls, []);
  run(c, 1.02);
  assert.equal(style.width, '0px');
  assert.equal(c.S.scene.key, 'invasion:12');
  assert.equal(c.S.demonRealmVisible, true);
  assert.ok(calls.some(([event, visible]) => event === 'decor' && visible === false));
  run(c, 1.5);

  c.syncBattle({ ...invasion, demonRealm: { active: { ...active, entering: false }, result: { reason: 'death' } } });
  assert.equal(c.S.scene.phase, '');
  assert.equal(c.S.demonRealmVisible, true);
  c.syncBattle(field);
  assert.equal(c.S.scene.phase, 'closing');
  assert.equal(c.S.demonRealmVisible, true);
  run(c, 1.02);
  assert.equal(c.S.scene.key, 'field:volcano');
  assert.equal(c.S.demonRealmVisible, false);
  assert.ok(calls.some(([event, visible]) => event === 'decor' && visible === true));
  run(c, 1.5);
  assert.equal(style.display, 'none');
});

test('TRANS-4 背景分頁不播轉場，直接換場景（不會卡在全黑）', () => {
  const { c, calls } = loadScene();
  c.documentHidden = () => true;
  c.syncBattle(towerPanel(5));
  assert.equal(c.S.scene.phase, '');
  assert.equal(c.S.scene.key, 'tower:5');
  assert.ok(calls.some((x) => x[0] === 'enterArena'));
});

test('ARENA-BB 透視抵銷（opts.billboard）：門、火盆、火焰、魔門眼睛的 anchor 完好，零件跟著本體的矩陣走', () => {
  /* 與 DECOR-BB 同一件事故：零件掛在本體上的屬性不能與 Pixi Sprite 內部的 _anchor 撞名。 */
  const { BossArena } = loadArena();
  const P = fakePixi();
  const layers = { base: new P.Container(), glow: new P.Container(), prop: new P.Container(), ambient: new P.Container(), title: new P.Container() };
  const shear = -0.15, w = 1.1;
  const arena = BossArena.create({
    PIXI: P.PIXI, groundScale: 0.5,
    planeBase: layers.base, planeGlow: layers.glow, propLayer: layers.prop,
    ambientLayer: layers.ambient, titleLayer: layers.title,
    billboard: () => ({ w, shear, skew: Math.atan2(shear, w), k: Math.hypot(shear, w) })
  });
  for (const tier of ['trial', 'hell', 'trial']) {   // 進場離場再進場：物件重建
    arena.enter({ cx: 0, cy: 0, tier, W: 800, H: 800, title: 'BOSS' });
    for (let i = 0; i < 10; i++) arena.update({ W: 800, H: 800, dt: 1 / 30, enraged: i > 5, playerX: 0, playerScreenY: 0 });
    for (const s of layers.prop.children) {
      assert.equal(typeof s.anchor.set, 'function', 'anchor 被蓋掉了（自訂屬性撞到 Pixi 內部欄位）');
      if (s._bbParent) {
        assert.ok(Math.abs(s.x - (s._bbParent.x + s._bbOffX + shear * s._bbOffY)) < 1e-9, '零件 x 跟著本體矩陣');
        assert.ok(Math.abs(s.y - (s._bbParent.y + w * s._bbOffY)) < 1e-9, '零件 y 跟著本體矩陣');
        assert.ok(Math.abs(s.skew.x - Math.atan2(shear, w)) < 1e-12);
      } else if (s._bbX !== undefined) {
        assert.ok(Math.abs(s.skew.x - Math.atan2(shear, w)) < 1e-12, '本體抵銷');
        assert.ok(Math.abs(s.scale.y - s._bbY * Math.hypot(shear, w)) < 1e-12);
      }
    }
    assert.ok(layers.prop.children.some((s) => s._bbParent), '有零件（火焰、魔門眼睛）');
    arena.exit();
  }
});
