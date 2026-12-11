'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine } = require('../scripts/sim/engine.js');
const { SCHEMAS } = require('../tools/config_tables.cjs');

function boot(save) {
  return createEngine({ seed: 63 }).boot(save || null);
}
function adjust(e, key, delta) {
  const reply = e.cmd('player.adjustAttribute', { key, delta });
  assert.equal(reply.ok, true, reply.error);
  return reply.result;
}

test('升級、離線連升與轉生依轉數取不同欄位，不計起始等級', () => {
  const e = boot(), c = e.ctx, p = e.state().player;
  assert.equal(c.attributePointBudget(p), 0);
  assert.equal(Object.keys(c.AFFIX_POOL).length, 79);
  assert.ok(Object.values(c.AFFIX_POOL).every(a => a.pointValue === 1));
  assert.equal(Object.keys(c.AFFIX_POOL).filter(k => c.attributePointValue(k)).length, 74);
  for (let turn = 0; turn <= 10; turn++) {
    assert.equal(c.attributePointsPerLevel(turn), 1);
    if (turn) assert.equal(c.attributePointsForTurn(turn), 100);
  }
  c.ATTRIBUTE_POINTS.level0 = 2;
  c.ATTRIBUTE_POINTS.level1 = 3;
  c.ATTRIBUTE_POINTS.turn1 = 59;
  p.xp = c.xpForLevel(1) + c.xpForLevel(2);
  assert.equal(c.settlePlayerXp({ silent: true }), 2);
  assert.equal(c.attributePointBudget(p), 4);
  assert.equal(adjust(e, 'agi', 3).available, 1);
  p.level = 1000;
  assert.equal(e.cmd('player.reincarnate').result, null);
  assert.equal(p.level, 1);
  assert.equal(c.attributePointState(p).available, 1998 + 59 - 3);
  c.gainXp(c.xpForLevel(1));
  assert.equal(c.attributePointState(p).available, 2057);
  assert.equal(p.attributeAllocations.agi, 3);
  assert.equal(typeof e.cmd('player.reincarnate').result, 'string');
  assert.equal(c.attributePointBudget(p), 2060);
  c.ATTRIBUTE_POINTS.turn10 = 23;
  c.ATTRIBUTE_POINTS.level10 = 0;
  assert.equal(c.attributePointBudget({level: 1000, reincarnations: 10}), 999 * 13 + 59 + 800 + 23);
});

test('單項加減與重置不透支，不影響其他屬性，切換裝備預覽及戰鬥皆生效', () => {
  const e = boot(), c = e.ctx, p = e.state().player;
  p.level = 21;
  c.markStatsDirty();
  const before = e.panel('header').stats;
  assert.equal(adjust(e, 'str', 6).allocated, 6);
  assert.equal(adjust(e, 'vit', 10000).allocated, 14);
  assert.equal(adjust(e, 'int', 1).available, 0);
  const after = e.panel('header');
  assert.equal(after.stats.str, before.str + 6);
  assert.equal(after.stats.vit, before.vit + 14);
  assert.ok(after.stats.atk > before.atk);
  assert.ok(after.stats.hp > before.hp);
  assert.equal(c.getStats().hp, after.stats.hp);
  assert.equal(c.computeStats({}).str, after.stats.str);
  c.FIELD.player.hp = after.stats.hp;
  assert.equal(adjust(e, 'vit', -2).available, 2);
  assert.equal(adjust(e, 'vit', 0).available, 14);
  assert.equal(c.FIELD.player.hp, before.hp);
  assert.equal(c.getStats().str, after.stats.str);
  assert.equal(adjust(e, 'vit', -5).available, 14);
  assert.equal(adjust(e, 'str', -50).available, 20);
  assert.equal(c.getStats().atk, before.atk);
});

test('詞條欄位可改每點數值並套用轉生倍率，空白、無效鍵和塔戰不能投點', () => {
  const e = boot(), c = e.ctx, p = e.state().player;
  p.reincarnations = 2;
  c.markStatsDirty();
  const start = c.getStats();
  c.AFFIX_POOL.int.pointValue = 5;
  assert.equal(adjust(e, 'int', 4).allocated, 4);
  assert.equal(c.getStats().int - start.int, 20 * c.reincarnationStatMultiplier(2));
  assert.ok(c.getStats().mp > start.mp);
  delete c.AFFIX_POOL.hpFlat.pointValue;
  for (const key of ['hpFlat','unknown','constructor','__proto__']) assert.equal(typeof adjust(e, key, 1), 'string');
  for (const key of ['castSpeed','moveSpeed','decomposeYield','hybridMutation','enrageThreshold']) {
    assert.equal(c.AFFIX_POOL[key].pointValue, 1);
    assert.equal(c.attributePointValue(key), 0);
    assert.equal(typeof adjust(e, key, 1), 'string');
  }
  assert.equal(e.cmd('player.adjustAttribute', {key:'int',delta:0.5}).ok, false);
  assert.equal(typeof c.adjustAttributePoints('int', Infinity), 'string');
  e.state().tower.active = true;
  assert.equal(e.cmd('player.adjustAttribute', {key:'int', delta:0}).ok, false);
  assert.equal(p.attributeAllocations.int, 4);
  delete c.AFFIX_POOL.int.pointValue;
  assert.equal(c.attributePointState(p).available, 2198);
});

test('所有開放詞條各有唯一操作列，百分比與全抗走原公式和解鎖門檻', () => {
  const e = boot(), c = e.ctx, p = e.state().player;
  const keys = Object.keys(c.AFFIX_POOL).filter(key => !c.affixIsAllLocked(key));
  const rows = c.STAT_GROUPS.flatMap(group => group.rows);
  const shown = Array.from(rows, row => row[3]).filter(key => c.attributePointValue(key));
  assert.deepEqual(shown.sort(), keys.sort());
  p.level = 200;
  const all = rows.find(row => row[3] === 'resAll');
  assert.equal(c.statPanelRowHiddenAtLevel(all, p.level), true);
  assert.equal(typeof adjust(e, 'resAll', 1), 'string');
  p.level++;
  c.markStatsDirty();
  const before = c.getStats();
  c.AFFIX_POOL.hpPct.pointValue = 0.25;
  assert.equal(adjust(e, 'hpPct', 8).available, 192);
  assert.equal(adjust(e, 'resAll', 10).available, 182);
  const after = c.getStats();
  assert.equal(after.A.hpPct, before.A.hpPct + 2);
  assert.ok(after.hp > before.hp);
  assert.equal(after.A.resAll, 10);
  for (const element of c.ELEMENTS) assert.equal(after.resist[element], before.resist[element] + 10);
  assert.equal(c.statPanelRowHiddenAtLevel(all, p.level), false);
  assert.match(all[1](after), /10/);
});

test('格擋率按穿戴中的小數加成精算，批次與重複指令只收能完整生效的點數', () => {
  const e = boot(), c = e.ctx, p = e.state().player;
  p.level = 600;
  const chest = c.makeEquipment(10, { rarity: 2, slot: 'chest' });
  chest.affixes = [{key:'blockRate',roll:5000}];
  e.state().equipment.chest = chest;
  c.markStatsDirty();
  const bonus = c.getStats().blockRate;
  assert.ok(bonus > 0 && !Number.isInteger(bonus));
  const max = Math.floor(c.STAT_CAPS.blockRate - bonus);
  assert.equal(adjust(e, 'blockRate', 10000).allocated, max);
  assert.equal(c.getStats().blockRate, bonus + max);
  assert.equal(c.attributePointRoom('blockRate', e.panel('header').stats), 0);
  assert.equal(adjust(e, 'blockRate', 1).available, 599 - max);
  assert.equal(adjust(e, 'blockRate', -2).allocated, max - 2);
  assert.equal(adjust(e, 'blockRate', 500).allocated, max);
  delete e.state().equipment.chest;
  c.markStatsDirty();
  assert.equal(adjust(e, 'blockRate', 500).allocated, 50);
  assert.equal(adjust(e, 'blockRate', 1).available, 549);
  e.state().equipment.chest = chest;
  c.markStatsDirty();
  assert.equal(adjust(e, 'blockRate', 1).available, 549);
  assert.equal(adjust(e, 'blockRate', 0).available, 599);
  assert.equal(c.getStats().blockRate, bonus);
});

test('各種上限依公式換算，格擋減傷含基礎值、攻速按百分比，無上限不誤擋', () => {
  const e = boot(), c = e.ctx, p = e.state().player;
  p.level = 1000;
  c.markStatsDirty();
  for (const [key, cap] of Object.entries({blockRate:50,blockDmgRed:50,cdr:60,tenacity:80,ccRed:60})) {
    const budget = c.attributePointState(p).available;
    assert.equal(adjust(e,key,10000).allocated,cap,key);
    assert.equal(c.attributePointRoom(key,c.getStats()),0,key);
    assert.equal(adjust(e,key,1).available,budget-cap,key);
    assert.equal(adjust(e,key,0).available,budget,key);
  }
  const initial = c.getStats();
  const attackLimit = Math.floor((c.ASPD_CAP - initial.aspd) * 100 / c.ASPD_BASE);
  assert.equal(adjust(e,'aspd',9999).allocated,attackLimit);
  assert.equal(c.attributePointRoom('aspd',c.getStats()),0);
  assert.ok(c.getStats().aspd <= c.ASPD_CAP);
  adjust(e,'aspd',0);
  assert.equal(c.attributePointRoom('blockDmgRed',{blockDmgRedCap:90,blockDmgRed:42}),18);
  assert.equal(c.attributePointRoom('ccRed',{ccRed:56.5}),3);
  assert.equal(adjust(e,'critRate',120).allocated,120);
  assert.ok(c.getStats().critRate > 100);
  c.STAT_CAPS.blockRate = 0;
  assert.equal(adjust(e,'blockRate',125).allocated,125);
  c.GLOBAL_DMG_RED_CAP = 50;
  assert.equal(c.attributePointRoom('globalDmgRed',{globalDmgRed:4994,talent:{globalDmgRed:50}}),4);
});

test('每點小數不因浮點尾差少投或超收，調低上限後保留可退回的舊投入', () => {
  const e = boot(), c = e.ctx, p = e.state().player;
  p.level = 100;
  c.AFFIX_POOL.blockRate.pointValue = 0.1;
  c.STAT_CAPS.blockRate = 1;
  assert.equal(adjust(e,'blockRate',9).available,90);
  assert.equal(adjust(e,'blockRate',30).allocated,10);
  c.STAT_CAPS.blockRate = 0.5;
  c.markStatsDirty();
  assert.equal(adjust(e,'blockRate',10).available,89);
  assert.equal(adjust(e,'blockRate',0).available,99);
});

test('舊檔依進度補足，存讀不重複，移除不合法或超額的分配', () => {
  const saved = JSON.parse(boot().saveJson());
  saved.player.level = 390;
  saved.player.reincarnations = 8;
  delete saved.player.attributeAllocations;
  const e = boot(saved);
  assert.equal(e.ctx.attributePointState(e.state().player).available, 9181);
  assert.equal(adjust(e, 'agi', 500).available, 8681);
  const restored = boot(JSON.parse(e.saveJson()));
  assert.equal(restored.ctx.attributePointState(restored.state().player).available, 8681);
  assert.equal(restored.state().player.attributeAllocations.agi, 500);
  const broken = JSON.parse(restored.saveJson());
  broken.player.attributeAllocations = { castSpeed: 42, str: -5, agi: 1.2, int: 999999999, vit: 32 };
  const repaired = boot(broken);
  assert.deepEqual({...repaired.state().player.attributeAllocations}, {int: 9181});
  assert.equal(repaired.ctx.attributePointState(repaired.state().player).available, 0);
});

test('Equipment_Affix 往返保留小數，留白不生成投點欄位，錯誤值拒絕套用', () => {
  const schema = SCHEMAS.Equipment_Affix;
  const rebuild = value => schema.rebuild([['詞條池','hpFlat','生命',value]], ['池','id','名稱','屬性投點增加值']).AFFIX_POOL;
  assert.match(rebuild('0.25'), /pointValue: 0\.25/);
  assert.doesNotMatch(rebuild(''), /pointValue/);
  for (const value of ['0','-2','NaN','Infinity']) assert.throws(() => rebuild(value), /屬性投點增加值/);
});
