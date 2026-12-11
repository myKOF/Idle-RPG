'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine } = require('../scripts/sim/engine.js');

function setup() {
  const c = createEngine({ seed: 123 }).boot(null).ctx;
  c.GM_TEST.skillUnlock = true;
  c.G.player.skills2.ult = {};
  for (const gid of Object.keys(c.SKILLS2)) c.G.player.skills2.levels[gid] = [10, 10, 10, 10, 10, 10, 10];
  c.markStatsDirty();
  c.forgeTick = c.towerTick = c.factoryTick = c.newForgeTick = () => {};
  c.shimDrainEvents();
  return c;
}
function enemy(id) {
  return { hp: 1e12, maxHp: 1e12, level: 1, def: 0, mdef: 0, resist: {}, floatSel: 'mv-float-' + id,
    buffs: {}, effects: {}, dots: [] };
}

test('所有技能的命中入口共用施法資料，仍逐擊套用易傷、屬性、命中與額外加成', () => {
  const c = setup(), st = c.getStats(), p = c.newPlayerEntity(st);
  const a = enemy(0), b = enemy(1), out = { dmg: 0 };
  a.buffs.sgWaterPrison = { val: 30, until: 10 };
  a.buffs.sgIceRevert = { val: 50, until: 10 };
  const reads = c.skills2AllDamageUpPct;
  let builds = 0, hits = 0;
  c.skills2AllDamageUpPct = actor => { builds++; return reads(actor); };
  c.resolveHit = (actor, target, attack) => {
    hits++;
    assert.equal(attack.atk, target === a ? 33 : 42);
    assert.equal(attack.totalDmgPct, st.totalDmgPct + (target === a ? 35 : 0));
    assert.equal(attack.skillElemAmp?.ice, target === a ? 1.5 : undefined);
    assert.equal(attack.hit, target === a ? 100 : 173);
    return { dmg: 1, miss: false };
  };
  c.fieldTick = () => {
    const stats = { ...st, hit: 173 };
    for (const gid of Object.keys(c.SKILLS2)) {
      c.sgAreaHitOne(p, stats, a, 33, gid, 'mv-float', out, 0, 5, null, true);
      c.sgAreaHitOne(p, stats, b, 42, gid, 'mv-float', out, 0, 0, null, false);
    }
  };
  c.simStep(0.1);
  assert.equal(builds, Object.keys(c.SKILLS2).length);
  assert.equal(hits, builds * 2);
  assert.equal(out.dmg, hits);
});

test('同一步內攻擊端換人、狀態、場域、屬性及單體範圍改變時立即重算', () => {
  const c = setup(), st = c.getStats(), p = c.newPlayerEntity(st), other = c.newPlayerEntity(st);
  const m = enemy(0), out = { dmg: 0 }, configs = [];
  c.resolveHit = (actor, target, attack) => { configs.push(attack); return { dmg: 1 }; };
  c.sgThunderorbFieldAmpPct = () => c.SKILL2_RT.grounds.length * 20;
  c.fieldTick = () => {
    const hit = (actor, stats = st, elem = 'fire', area = false) =>
      c.sgHitOne(actor, stats, m, 10, 'fireball', 'mv-float', out, 0, 0, elem, false, null, area);
    hit(p);
    c.applyBuff(p, 'sgCritUp', 25, 2);
    hit(p);
    c.SKILL2_RT.grounds.push({ gid: 'thunderorb', kind: 'orb' });
    hit(p);
    hit(p, st, 'wind', true);
    hit(p, { ...st, critRate: 50 }, 'wind', true);
    hit(other);
  };
  c.simStep(0.1);
  assert.equal(configs[1].critRate, configs[0].critRate + 25);
  assert.equal(configs[2].elemDmgUp.lightning, (configs[1].elemDmgUp.lightning || 0) + 20);
  assert.equal(configs[3].skillElem, 'wind');
  assert.equal(configs[3].isArea, true);
  assert.equal(configs[4].critRate, 75);
  assert.equal(configs[5].critRate, configs[0].critRate);
});

test('普攻、持續傷害與反擊共用輸入，逐次副本不污染下一擊，神怒及增益即時生效', () => {
  const c = setup(), st = c.getStats(), p = c.newPlayerEntity(st);
  st.passives.godWrath = 50;
  p.hp = st.hp;
  let builds = 0;
  c.skills2AllDamageUpPct = () => { builds++; return 0; };
  c.fieldTick = () => {
    const initial = c.playerAtkCfg(p);
    const atk = initial.atk;
    initial.atk = 0;
    assert.equal(c.playerAtkCfg(p).atk, atk);
    assert.equal(builds, 1);
    p.hp = st.hp * 0.2;
    assert.equal(c.playerAtkCfg(p).atk, atk * 1.5);
    c.applyBuff(p, 'atkUp', 100, 1);
    assert.equal(c.playerAtkCfg(p).atk, atk * 3);
  };
  c.simStep(0.1);
  c.fieldTick = () => assert.equal(c.playerAtkCfg(p).atk, st.atk * 1.5);
  c.simStep(2);
  assert.equal(builds, 4);
});

test('同一步共用解鎖與進化判定，進度改變、下一步與例外都會清除', () => {
  const c = setup(), player = c.G.player;
  const gid = 'waterball', opt = c.SKILLS2[gid].ult[0];
  player.skills2.ult[gid] = { pick: 0, lv: 3 };
  let reads = 0;
  const read = c.skills2Levels;
  c.skills2Levels = id => { if (id === gid) reads++; return read(id); };
  c.fieldTick = () => {
    for (let i = 0; i < 1000; i++) {
      assert.equal(c.sgUlt(gid, opt.id).lv, 3);
      assert.equal(c.sgDamageLevel(gid), 70);
    }
    assert.equal(reads, 1);
    c.G.tower.highest++;
    assert.equal(c.sgDamageLevel(gid), 70);
    assert.equal(reads, 2);
    throw new Error('interrupt');
  };
  assert.throws(() => c.simStep(0.1), /interrupt/);
  assert.equal(c.SG_STEP_ATTACKS, null);
  player.skills2.ult[gid].lv = 4;
  c.fieldTick = () => assert.equal(c.sgUlt(gid, opt.id).lv, 4);
  c.simStep(0.1);
  assert.equal(c.SG_STEP_ATTACKS, null);
});

test('大量擴散仍逐擊扣血、記錄次數與總傷，只有飄字加總', () => {
  const c = setup(), m = [enemy(0), enemy(1)], out = { dmg: 0 };
  c.fieldTick = () => {
    for (let i = 0; i < 1000; i++) c.sgDerivedHit(m[i % 2], 5, 'thrust', 'mv-float', out, '', 0);
  };
  c.simStep(0.1);
  const floats = c.shimDrainEvents().filter(e => e.kind === 'float');
  assert.equal(floats.length, 258);
  assert.equal(floats.reduce((sum, e) => sum + e.damageValue, 0), 5000);
  assert.equal(out.dmg, 5000);
  assert.equal(c.RUN_STATS.skills['skill2:thrust'].hits, 1000);
  assert.equal(c.RUN_STATS.skills['skill2:thrust'].damage, 5000);
  for (const target of m) assert.equal(target.hp, target.maxHp - 2500);
});

test('反擊和一般技能的飄字分開，背景或靜默切換不帶入上一批數值', () => {
  const c = setup(), m = enemy(0);
  c.SHIM_DAMAGE_FLOAT_GROUP_AFTER = 0;
  const hit = (damage, counter) => c.sgDamageFloat(m, 'mv-float', damage, 30, { crit: true }, counter);
  hit(5, true);
  hit(8, false);
  hit(10, true);
  const floats = c.shimDrainEvents();
  assert.equal(floats.length, 2);
  assert.equal(floats[0].text, c.STR(720, c.STR(9, c.fmt(15))));
  assert.equal(floats[1].text, c.STR(9, c.fmt(8)));
  hit(2, true);
  c.shimSetBackground(true);
  hit(3, true);
  hit(4, true);
  c.shimSetBackground(false);
  c.shimSetCatchupSilent(true);
  hit(50, false);
  c.shimSetCatchupSilent(false);
  hit(6, true);
  assert.deepEqual(Array.from(c.shimDrainEvents(), e => e.damageValue), [4, 6]);
});

test('元素特效關閉仍逐系計傷，開啟則本體與附加段只觸發一次', () => {
  const c = setup(), p = c.newPlayerEntity(c.getStats());
  c.chance = pct => pct >= 100;
  c.rnd = () => 1;
  c.ELEM_PROC.lightningChance = 100;
  c.ELEM_PROC.lightningChainMult = 0.5;
  const attack = { atk: 100, level: 1, hit: 100, dmgType: 'magic', critRate: 100, critDmg: 200,
    skillElemMix: { lightning: 1, wind: 1 }, elemAtk: { lightning: 20 }, elemDmgUp: { wind: 50 } };
  const hit = () => c.resolveHit(p, enemy(0), attack, { dodge: 0, mdef: 0, resist: {} });
  c.ELEM_PROC_ENABLED = false;
  assert.equal(hit().dmg, 270);
  c.ELEM_PROC_ENABLED = true;
  const result = hit();
  assert.equal(result.dmg, 330);
  assert.equal(result.procs.length, 1);
});

test('真言索引僅讀取配置中的疊層，數值和到期時間即時更新', () => {
  const c = setup(), e = enemy(0);
  e.buffs.aspdUp = { val: 2, until: 5 };
  e.buffs['rw:rw_awakening:aspdUp'] = { val: 6, until: 1 };
  e.buffs['rw:rw_galeeye:aspdUp'] = { val: 12, until: 2 };
  e.buffs['rw:unknown:aspdUp'] = { val: 100, until: 3 };
  assert.equal(c.buffVal(e, 'aspdUp'), 20);
  e.buffs['rw:rw_galeeye:aspdUp'].val = 18;
  c.GT = 1;
  assert.equal(c.buffVal(e, 'aspdUp'), 20);
  c.GT = 2;
  assert.equal(c.buffVal(e, 'aspdUp'), 2);
});

test('傳奇的負面狀態摘要與狀態列一致，保留去重、流血與失效判斷', () => {
  const c = setup(), e = enemy(0);
  e.buffs = { atkUp: { val: 5, until: 2 }, atkDown: { val: 5, until: 2 }, shield: { until: 5 } };
  e.shield = 30;
  e.effects = { stun: 3, custom: 1 };
  e.dots = [{ sid: 'bleed', until: 1 }, { sid: 'bleed', until: 2 }, { name: 'other', until: 4 }];
  for (c.GT = 0; c.GT < 5; c.GT++) {
    const entries = c.statusEntries(e).filter(s => ['ctrl', 'debuff'].includes(s.kind));
    const summary = c.statusDebuffSummary(e);
    assert.equal(summary.count, new Set(entries.map(s => s.sid || s.name)).size);
    assert.equal(summary.bleed, c.GT < 2);
  }
});
