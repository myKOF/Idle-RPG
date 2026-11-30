'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine } = require('../scripts/sim/engine.js');

function setup(groups) {
  const e = createEngine({ seed: 20261130 }).boot(null), c = e.ctx;
  c.G.player.level = c.REINCARNATION_LEVEL;
  for (const gid of groups) c.G.player.skills2.levels[gid] = Array(7).fill(10);
  c.G.player.loadout = groups.map(gid => 'sg:' + gid);
  c.markStatsDirty();
  c.initFieldPlayer();
  c.gmArenaSpawn(1, 'elite', 1e9);
  const p = c.FIELD.player, m = c.FIELD.monsters[0];
  m.hp = m.maxHp = 1e30;
  m.pos = { x: 0, y: 0 }; m._enterCd = 0;
  return { e, c, p, m };
}

function reincarnate(s) {
  const before = s.c.G.player.reincarnations;
  const result = s.e.cmd('player.reincarnate');
  assert.equal(result.ok, true);
  assert.equal(s.c.G.player.reincarnations, before + 1, '必須真正完成轉生');
  assert.equal(s.c.FIELD.player, s.p, '轉生保留同一個玩家實體');
  s.p.mp = 1e9; // 足額法力隔離本案；法力限制另測。
}

function castNext(s) {
  const start = s.c.pickAndCastSkill(s.p, [s.m], 'mv-float');
  assert.ok(start, '冷卻清空後應重新進入自動施放');
  const id = s.p._skillCastId;
  if (start.casting) assert.ok(s.c.tickSkillCast(s.p, 10).completed);
  return id;
}

// 掃過正式資料的全部群組，含本次實際漏施放的岩甲、雷球與火狩。
const catalog = createEngine({ seed: 1 }).boot(null).ctx;
const activeGroups = Object.keys(catalog.SKILLS2).filter(gid => !catalog.skills2IsPassive(gid));
for (const gid of activeGroups) {
  test('轉生後仍自動施放並正常重新冷卻：' + gid, () => {
    const s = setup([gid]), key = 'sg:' + gid;
    s.p.skillCds[key] = 4;
    s.c.ensureSkillReadyOrder(s.p);
    assert.equal(s.c.pickAndCastSkill(s.p, [s.m], 'mv-float'), null, '轉生前仍遵守冷卻');
    reincarnate(s);
    assert.equal(castNext(s), gid);
    assert.ok(s.p.skillCds[key] > 0, '施放完成後重新進入正常冷卻');
    assert.equal(s.c.pickAndCastSkill(s.p, [s.m], 'mv-float'), null, '不得同一冷卻重複施放');
    s.c.tickSkillCds(s.p, 1e6);
    assert.equal(castNext(s), gid, '後續冷卻結束仍可再次施放');
    if (gid === 'rockarmor') assert.ok(s.p.shield > 0, '真正得到岩甲護盾');
  });
}

test('混合就緒／冷卻／吟唱、空技能欄：轉生後各主動技能都能接續施放', () => {
  const s = setup(['thunderstrike', 'rockarmor', 'firehunt', 'thunderorb']);
  s.c.G.player.loadout.splice(1, 0, null);
  for (const gid of ['rockarmor', 'firehunt', 'thunderorb']) s.p.skillCds['sg:' + gid] = 5;
  s.p.mp = 1e9;
  assert.ok(s.c.pickAndCastSkill(s.p, [s.m], 'mv-float').casting);
  assert.equal(s.p._skillCastId, 'thunderstrike');
  reincarnate(s);
  assert.equal(s.c.skillCastInProgress(s.p), false, '轉生中斷原吟唱');
  assert.equal(s.p._skillCastRemaining, 0);
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push(castNext(s));
  assert.deepEqual(ids, ['thunderstrike', 'rockarmor', 'firehunt', 'thunderorb']);
  assert.equal(s.c.pickAndCastSkill(s.p, [s.m], 'mv-float'), null, '各技能只施放一次後等待冷卻');
});

test('轉生只重建就緒，不繞過法力／目標條件，也不讓被動主動施放', () => {
  const s = setup(['earthguard', 'counter', 'rockarmor']);
  s.p.skillCds['sg:rockarmor'] = 4;
  s.c.ensureSkillReadyOrder(s.p);
  reincarnate(s);
  s.p.mp = 0;
  assert.equal(s.c.pickAndCastSkill(s.p, [s.m], 'mv-float'), null);
  s.p.mp = 1e9;
  assert.equal(s.c.pickAndCastSkill(s.p, [], 'mv-float'), null, '空場不施放');
  assert.equal(castNext(s), 'rockarmor', '有法力與目標後恢復，略過兩個主動型被動');
});

test('一般戰鬥重置保留冷卻，吟唱中斷後仍可重試', () => {
  const s = setup(['thunderstrike', 'rockarmor']);
  s.p.mp = 1e9; s.p.skillCds['sg:rockarmor'] = 4;
  assert.ok(s.c.pickAndCastSkill(s.p, [s.m], 'mv-float').casting);
  s.c.resetSkillRT();
  assert.equal(s.p.skillCds['sg:rockarmor'], 4, '一般重置不等同轉生清除冷卻');
  assert.equal(castNext(s), 'thunderstrike', '中斷的吟唱正常重新施放');
  assert.equal(s.c.pickAndCastSkill(s.p, [s.m], 'mv-float'), null);
  s.c.tickSkillCds(s.p, 4);
  assert.equal(castNext(s), 'rockarmor');
});

test('轉生後真Worker持續自動施放岩甲，battle面板同步新護盾', () => {
  const s = setup(['rockarmor']);
  s.p.skillCds['sg:rockarmor'] = 4;
  s.c.ensureSkillReadyOrder(s.p);
  reincarnate(s);
  s.m.pos = { x: 1500, y: 0 }; s.m._enterCd = 5;
  s.e.stepSeconds(0.8);
  assert.ok(s.p.shield > 0, '真正simStep與戰鬥排程已自動施放岩甲');
  assert.equal(s.e.panel('battle').field.player.shield, s.p.shield, '面板與權威護盾一致');
  assert.ok(s.p.skillCds['sg:rockarmor'] > 0);
});

test('同一局連續轉生：每次都恢復全部冷卻中的技能', () => {
  const s = setup(['rockarmor', 'thunderstrike']);
  for (let turn = 0; turn < 3; turn++) {
    s.c.G.player.level = s.c.REINCARNATION_LEVEL;
    for (const key of s.c.G.player.loadout) s.p.skillCds[key] = 5;
    // 模擬已施放完、等待冷卻的空就緒清單。
    for (const key of s.c.G.player.loadout) s.c.dequeueSkillReady(s.p, key);
    s.c.ensureSkillReadyOrder(s.p);
    reincarnate(s);
    assert.equal(castNext(s), 'rockarmor');
    assert.equal(castNext(s), 'thunderstrike');
  }
});

test('終極進化改為被動的技能，轉生後不誤進主動施放', () => {
  for (const [gid, ult] of [['cleave', 'stormGodSlash'], ['windblade', 'skyCollapse']]) {
    const s = setup([gid]);
    s.c.G.tower.highest = 999999;
    s.c.G.player.skills2.ult = {};
    s.c.G.player.skills2.ult[gid] = { pick: s.c.sgUltIndexOfId(gid, ult), lv: 1 };
    assert.equal(s.c.skills2ActsPassive(gid), true);
    s.p.skillCds['sg:' + gid] = 5;
    s.c.ensureSkillReadyOrder(s.p);
    reincarnate(s);
    assert.equal(s.c.skills2ActsPassive(gid), true);
    assert.equal(s.c.pickAndCastSkill(s.p, [s.m], 'mv-float'), null);
  }
});
