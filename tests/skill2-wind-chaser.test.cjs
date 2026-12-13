const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const plain = value => JSON.parse(JSON.stringify(value));
/* 逐風者數值讀 Skills2.csv（使用者會在 Excel 調整；曾為 20%／四段／150%+15）。 */
const table = require('./helpers/skill-table.cjs');
const WC = {
  hits: table.fx('cleave', 'windChaser', 'hits'), chance: table.fx('cleave', 'windChaser', 'chance'),
  atk: lv => 1000 * table.fx('cleave', 'windChaser', 'pct', lv) / 100,          // 物攻 1000 × 真空迴旋 pct
  boost: lv => 1 + table.fx('cleave', 'windChaser', 'cleavePct', lv) / 100      // 迴旋斬本體乘法增傷
};

function fixture(level = 1, selected = true) {
  const c = { console, Math: Object.create(Math), setTimeout() {}, clearTimeout() {},
    document: { addEventListener() {}, getElementById() { return null; }, querySelectorAll() { return []; } },
    UI: { dirty: {} }, blog() {}, floatText() {} };
  c.window = c;
  vm.createContext(c);
  for (const name of ['util', 'strings_data', 'strings', 'data', 'status', 'formula', 'battlefield', 'combat', 'skills', 'skills2']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'js', name + '.js'), 'utf8'), c);
  }
  c.G = { player: { level: 800, gold: 1e15, skills2: { levels: { cleave: Array(7).fill(10) }, ult: {} },
    loadout: ['sg:cleave'] }, stage: { current: 1 }, tower: { highest: 999 } };   // 超神有塔層解鎖門檻（配置表）
  if (selected) c.G.player.skills2.ult.cleave = { pick: c.sgUltIndexOfId('cleave', 'windChaser'), lv: level };
  c.GT = 0;
  const st = { atk: 1000, matk: 500, hp: 1000, mp: 10000, level: 800, aspd: 2, cdr: 0,
    critRate: 0, critDmg: 150, hit: 100, tenacity: 0, passives: {}, legendaryEffects: {}, legendaryEffectMults: {},
    elemDmgUp: {}, elemDmgPct: 0, totalDmgPct: 0, aoeDmg: 0 };
  c.getStats = () => st;
  const p = { hp: 1000, mp: 10000, skillCds: {}, buffs: {}, dots: [], effects: {}, shield: 0 };
  const enemy = { name: '目標', hp: 1e9, maxHp: 1e9, def: 0, mdef: 0, level: 1,
    buffs: {}, effects: {}, dots: [], resist: {}, pos: { x: 20, y: 0 } };
  c.FIELD = { player: p };
  const hits = [], events = [], records = [], reported = [];
  c.Math.random = () => 0.05;
  c.resolveHit = (_, target, cfg) => {
    const dmg = cfg.atk;
    hits.push({ target, cfg }); target.hp -= dmg;
    return { dmg, crit: false, miss: false, blocked: false, killed: target.hp <= 0 };
  };
  c.trackDps = c.applySkillFinalDamageMultiplier = () => {};
  c.recordRunDamage = (...args) => records.push(args);
  c.playCombatVfx = spec => events.push(plain(spec));
  c.enemyEventFloatTarget = target => target.name;
  const out = { dmg: 0, crit: false, killed: false };
  const ctx = { pEnt: p, getEnemies: () => [enemy], floatSel: 'mv-float',
    onDamage: dmg => reported.push(dmg), onDeaths() {} };
  const u = c.sgUlt('cleave', 'windChaser');
  const hook = { pEnt: p, st, out, floatSel: 'mv-float',
    vacuum: u ? { chance: c.sgUltVal(u, 'chance'), pct: c.sgUltVal(u, 'pct'), hits: c.sgUltVal(u, 'hits'), gap: c.sgUltVal(u, 'gap') } : null };
  return { c, st, p, enemy, hits, events, records, reported, ctx, out, hook };
}

function advance(f, seconds = 3) {
  for (let i = 0; i < seconds * 20; i++) { f.c.GT += 0.05; f.c.tickSkill2(0.05, f.ctx); }
}

test('逐風者四段依模擬時間結算，只判定一次，完整結算才釋放技能飄字', () => {
  const f = fixture(10); let rolls = 0;
  f.c.Math.random = () => { rolls++; return .05; };
  f.c.sgCleaveOnHit(f.hook, f.enemy, {miss:false}, f.ctx);
  assert.equal(f.hits.length,1); assert.equal(f.out._pendingProjectiles,1);
  const gap = f.hook.vacuum.gap;
  f.c.GT=gap-.001; f.c.sgTickWindChaserSpins(f.ctx); assert.equal(f.hits.length,1);
  for (let k = 1; k < WC.hits; k++) {
    f.c.GT=gap*k; f.c.sgTickWindChaserSpins(f.ctx); assert.equal(f.hits.length,k+1);
  }
  assert.equal(rolls,1); assert.equal(f.out._pendingProjectiles,0);
  assert.equal(f.events.filter(e=>e.vfx.attack).length,1);
  assert.equal(f.events.filter(e=>e.vfx.hit).length,WC.hits);
  assert.ok(Math.abs(f.events[0].dur-gap*WC.hits)<1e-9);
  assert.equal(f.out.dmg,WC.atk(10)*WC.hits);
});

test('逐風者後段MISS獨立判定、致死只通知一次且停止剩餘段', () => {
  const f = fixture(10); let calls=0,deaths=0;
  f.enemy.hp=3500; f.ctx.onDeaths=()=>deaths++;
  const hit=f.c.resolveHit;
  f.c.resolveHit=(...args)=>++calls===2 ? {miss:true} : hit(...args);
  f.c.sgCleaveOnHit(f.hook,f.enemy,{miss:false},f.ctx);advance(f,1);
  assert.equal(calls,3); assert.equal(f.hits.length,2); assert.equal(deaths,1);
  assert.equal(f.events.length,3);assert.deepEqual(f.events[1].vfx,{});
  assert.equal(f.out.dmg,4000);assert.equal(f.out._pendingProjectiles,0);
});

test('逐風者目標離場、我方死亡、換角色與reset取消後段，不改打其他敵人', () => {
  for(const kind of ['removed','dead','replaced','reset']) {
    const f=fixture();f.c.sgCleaveOnHit(f.hook,f.enemy,{miss:false},f.ctx);
    if(kind==='removed')f.ctx.getEnemies=()=>[];
    if(kind==='dead')f.p.hp=0;
    if(kind==='replaced')f.ctx.pEnt={hp:1000};
    if(kind==='reset')f.c.resetSkill2RT();
    advance(f,1);assert.equal(f.hits.length,1,kind);
    assert.equal(f.c.SKILL2_RT.windChaserSpins.length,0,kind);
    if(kind!=='reset')assert.equal(f.out._pendingProjectiles,0,kind);
  }
});

test('逐風者配置與表一致：機率固定，風系與本體傷害各自每級成長', () => {
  const f = fixture();
  const fx = f.c.SKILLS2.cleave.ult.find(u => u.id === 'windChaser').fx;
  const row = JSON.parse(table.row('cleave', 'windChaser')['效果參數(JSON)']);
  for (const [k, v] of Object.entries(row)) assert.equal(fx[k], v, k);
  assert.ok(fx.gap > 0, '段間隔來自表上的每段間隔欄');
  assert.equal(f.c.sgVal(fx, 'pct', 1), row.pct + row.pctPer);
  assert.equal(f.c.sgVal(fx, 'pct', 10), row.pct + row.pctPer * 10);
  assert.equal(f.c.sgVal(fx, 'cleavePct', 1), row.cleavePct + row.cleavePctPer);
  assert.equal(f.c.sgVal(fx, 'cleavePct', 10), row.cleavePct + row.cleavePctPer * 10);
  assert.equal(f.c.sgVal(fx, 'chance', 10), row.chance, '機率不隨等級成長');
});

test('逐風者命中機率邊界、MISS及未選技能都不多觸發', () => {
  const edge = WC.chance / 100;
  for (const [roll, miss, selected, expected] of [[edge - 1e-6, false, true, 1], [edge, false, true, 0],
    [0.5, false, true, 0], [0, true, true, 0], [0, false, false, 0]]) {
    const f = fixture(10, selected);
    f.c.Math.random = () => roll;
    f.c.sgCleaveOnHit(f.hook, f.enemy, { miss }, f.ctx);
    assert.equal(f.hits.length, expected, `${roll}, MISS=${miss}, selected=${selected}`);
    assert.equal(f.events.length, expected);
    assert.equal(f.c.SKILL2_RT.grounds.length, 0);
  }
});

test('逐風者成功造成表定段數風系傷害，沿用物攻並計入來源及非同步傷害統計', () => {
  const f = fixture(10);
  f.c.sgCleaveOnHit(f.hook, f.enemy, { miss: false }, f.ctx);
  advance(f, 2);
  assert.equal(f.hits.length, WC.hits);
  assert.equal(f.hits[0].cfg.atk, WC.atk(10));
  assert.equal(f.hits[0].cfg.skillElem, 'wind');
  assert.equal(f.out.dmg, WC.atk(10) * WC.hits);
  assert.deepEqual(f.reported, Array(WC.hits).fill(WC.atk(10)));
  assert.equal(f.records[0][2], 'skill2:cleave');
  assert.equal(f.records[0][4], '逐風者真空迴旋');
  assert.deepEqual(f.events[0].vfx, { attack: 'slash-wind-spin', hit: 'hit-wind' });
  assert.equal(f.events[0].variant, 'wind-chaser-spin');
  assert.equal(f.events[0].count, 1);
  assert.equal(f.events[0].angle, 0);
  assert.deepEqual(f.events[0].targets, ['目標']);
  assert.equal(f.events[0].area, null, '單體搜敵距離不能放大傷害或特效');
});

test('逐風者觸發特效可配置、留白不繼承本體或龍捲風欄', () => {
  for (const custom of [{ attack: 'custom-slash', hit: 'custom-hit', ground: 'legacy-tornado' },
    { ground: 'legacy-tornado' }, {}]) {
    const f = fixture();
    f.c.SKILLS2.cleave.ult.find(u => u.id === 'windChaser').triggerVfx = custom;
    f.c.sgCleaveOnHit(f.hook, f.enemy, { miss: false }, f.ctx);
    const expected = {};
    if (custom.attack) expected.attack = custom.attack;
    if (custom.hit) expected.hit = custom.hit;
    assert.deepEqual(f.events[0].vfx, expected);
    advance(f, 2);
    assert.equal(f.hits.length, WC.hits, '配置外觀不影響傷害');
  }
});

test('逐風者追加段MISS只播放斬擊；擊殺仍保留受擊目標且回報死亡', () => {
  const miss = fixture();
  miss.c.resolveHit = () => ({ miss: true });
  miss.c.sgCleaveOnHit(miss.hook, miss.enemy, { miss: false }, miss.ctx);
  assert.deepEqual(miss.events[0].vfx, { attack: 'slash-wind-spin' });
  assert.equal(miss.out.dmg, 0);
  const kill = fixture(); let deaths = 0;
  kill.enemy.hp = 100;
  kill.ctx.onDeaths = () => deaths++;
  kill.c.sgCleaveOnHit(kill.hook, kill.enemy, { miss: false }, kill.ctx);
  assert.equal(deaths, 1);
  assert.deepEqual(kill.events[0].targets, ['目標']);
});

for (const level of [1, 10]) {
  test(`逐風者 Lv.${level} 迴旋斬乘法增傷與真空迴旋係數分離`, () => {
    const base = fixture(level, false), f = fixture(level);
    for (const item of [base, f]) {
      item.c.sgCastCleave(item.p, item.st, item.c.SKILLS2.cleave, Array(7).fill(10),
        [item.enemy], item.enemy, 'mv-float', item.out);
      advance(item);
    }
    const physical = f.hits.filter(h => !h.cfg.skillElem), wind = f.hits.filter(h => h.cfg.skillElem === 'wind');
    assert.equal(physical.length, base.hits.length, '增傷不額外增加本體刀波');
    assert.ok(physical.length > 0);
    assert.ok(Math.abs(physical[0].cfg.atk / base.hits[0].cfg.atk - WC.boost(level)) < 1e-12);
    assert.equal(wind.length, physical.length * WC.hits, '每次成功本體命中固定表定段數，不遞迴');
    assert.ok(wind.every(h => Math.abs(h.cfg.atk - WC.atk(level)) < 1e-9));
    assert.equal(f.c.SKILL2_RT.grounds.length, 0);
    assert.equal(f.out.dmg, f.hits.reduce((n, h) => n + h.cfg.atk, 0));
    assert.equal(f.reported.reduce((a, b) => a + b, 0), f.out.dmg);
  });
}

test('逐風者正式施放、無座標高塔與非飛行刀波都接命中掛鉤', () => {
  for (const noPosition of [false, true]) {
    const f = fixture(10);
    if (noPosition) delete f.enemy.pos;
    const cast = f.c.castSkill2(f.p, [f.enemy], 'cleave', 'mv-float');
    assert.ok(cast);
    advance(f);
    assert.ok(f.hits.some(h => h.cfg.skillElem === 'wind'));
  }
  const f = fixture();
  f.c.sgCastCleave(f.p, f.st, f.c.SKILLS2.cleave, [1, 0, 0, 0, 0, 0, 0],
    [f.enemy], f.enemy, 'mv-float', f.out);
  advance(f);
  assert.equal(f.hits.length, 1 + WC.hits);   // 本體一刀＋真空迴旋各段
  assert.equal(f.events.filter(e => e.variant === 'wind-chaser-spin' && e.vfx.attack).length, 1);
});

test('逐風者直接與飛行刀波對多個敵人各派送追加斬擊，不綁當前目標', () => {
  for (const flying of [false, true]) {
    const f = fixture();
    f.p.pos = { x: 0, y: 0 };
    const enemies = [f.enemy,
      { ...f.enemy, name: '側面敵人', pos: { x: 0, y: 30 } },
      { ...f.enemy, name: '後方敵人', pos: { x: -40, y: 0 } }];
    f.ctx.getEnemies = () => enemies;
    f.c.sgCastCleave(f.p, f.st, f.c.SKILLS2.cleave, [1, 0, 0, 0, 0, flying ? 1 : 0, 0],
      enemies, f.enemy, 'mv-float', f.out);
    advance(f);
    const windHits = f.hits.filter(h => h.cfg.skillElem === 'wind');
    const slashes = f.events.filter(e => e.variant === 'wind-chaser-spin' && e.vfx.attack);
    assert.equal(windHits.length, 3 * WC.hits, `飛行=${flying}：每個敵人各吃表定段數`);
    assert.deepEqual(slashes.map(e => e.targets[0]).sort(), [...new Set(windHits.map(h => h.target.name))].sort());
    for (const enemy of enemies) {
      const event = slashes.find(e => e.targets[0] === enemy.name);
      assert.ok(event, enemy.name);
      assert.equal(event.count, 1);
      assert.equal(event.area, null);
      assert.equal(event.angle, Math.atan2(enemy.pos.y, enemy.pos.x));
      assert.deepEqual(event.vfx, { attack: 'slash-wind-spin', hit: 'hit-wind' });
    }
  }
});

test('疾風傳奇風捲殘雲改為真空斬：即時範圍風系傷害，不建立龍捲風場域也不混入逐風者真空迴旋特效', () => {
  const f = fixture();
  const hits = [];
  f.c.sgHitOne = (...args) => { hits.push(args); return { miss: false }; };
  f.c.sgGaleVacuumSlash({ pEnt: f.p, st: f.st, dmgVal: 1000, floatSel: 'mv-float', pool: [f.enemy], out: { dmg: 0 },
    legendVacuum: { m: 6, pct: 50 } }, f.enemy);
  assert.equal(f.c.SKILL2_RT.grounds.length, 0, '不再建立龍捲風場域');
  assert.equal(typeof f.c.sgGaleTornado, 'undefined', '舊的龍捲風函式已移除');
  assert.equal(hits.length, 1);
  assert.equal(hits[0][3], 500, '傷害 ＝ 本體 × 50%');
  assert.equal(hits[0][4], 'gale');
  assert.equal(hits[0][9], 'wind', '風系傷害');
  assert.ok(f.events.some(e => e.variant === 'wind-spin'), '畫面借真空斬的 wind-spin');
  assert.equal(f.events.some(e => e.variant === 'wind-chaser-spin'), false);
});
