'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const cfg = require('../tools/config_tables.cjs');
const { createEngine } = require('../scripts/sim/engine.js');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'js/data.js'), 'utf8');
const schema = cfg.SCHEMAS.NPC;
const fields = [['生命倍率', 'hpMult', ['hp', 'maxHp']], ['攻擊倍率', 'atkMult', ['atk']],
  ['防禦倍率', 'defMult', ['def', 'mdef']], ['命中倍率', 'hitMult', ['hit']], ['閃避倍率', 'dodgeMult', ['dodge']]];
const col = name => schema.header.indexOf(name);
const rows = () => schema.extract(source).map(row => row.slice());
const bossRow = data => data.find(row => row[col('NPC識別碼')] === 'desert_1' && row[col('類型')] === 'boss');
const pool = (data, original = source) => cfg.evalLiteral(cfg.extractLiteral(schema.rebuild(data, schema.header, original).DESERT_POOL, 'DESERT_POOL').literal);
const plain = x => JSON.parse(JSON.stringify(x));
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) <= Math.max(1, Math.abs(expected)) * 1e-12, `${actual} != ${expected}`);
function setup() {
  const engine = createEngine({ seed: 120304 }).boot(null), c = engine.ctx;
  c.G.stage.zone = 'desert'; c.G.stage.current = 50;
  c.G.zoneProgress.desert = { current: 50, best: 50, cleared: 49 };
  c.FIELD.mapComplete = false;
  const npc = c.NPC_CONFIG_TABLE.desert_1;
  delete npc.statMults; // 使用中性的合成目標，策劃日後調表不會改變測試基準。
  c.pickZoneMonsterType = () => npc;
  return { engine, c, npc };
}
function enemy(c, npc, boss, elite = false) {
  return c.makeFieldEnemy(npc, c.monsterStatsFor(50, elite, boss, 0), c.ZONES.desert, 50, { boss, elite });
}

test('所有NPC五倍率：Excel、CSV與反向匯出一致，五種階級每欄都有數值', () => {
  const csv = cfg.csvParse(fs.readFileSync(path.join(root, 'config/CSV/NPC.csv'), 'utf8')).filter(row => row.length > 1);
  const excel = cfg.readXlsxRows(path.join(root, 'config/Excel/NPC.xlsx'), 'NPC');
  const key = row => row[col('NPC識別碼')] + '|' + row[col('類型')];
  const originals = new Map(excel.slice(1).map(row => [key(row), row]));
  const exported = new Map(schema.extract(source).map(row => [key(row), row]));
  const bosses = csv.slice(1);
  assert.ok(bosses.length > 0);
  for (const row of bosses) for (const [label] of fields) {
    const value = row[col(label)];
    assert.notEqual(value, '', key(row) + label);
    assert.ok(Number.isFinite(Number(value)));
    assert.equal(Number(originals.get(key(row))[col(label)]), Number(value));
    assert.equal(Number(exported.get(key(row))[col(label)]), Number(value));
  }
});

test('套表逐欄寫入boss專用倍率，反向匯出與重套保持；其他NPC與塔王保持', () => {
  const data = rows(), values = [0.8, 1.2, 0.5, 1.3, 0];
  fields.forEach(([label], i) => { bossRow(data)[col(label)] = String(values[i]); });
  const rebuilt = schema.rebuild(data, schema.header, source);
  const result = pool(data);
  assert.deepEqual(result[0].statMults.boss, Object.fromEntries(fields.map(([, key], i) => [key, values[i]])));
  assert.deepEqual(result.slice(1), cfg.evalLiteral(cfg.extractLiteral(source, 'DESERT_POOL').literal).slice(1));
  assert.deepEqual(cfg.evalLiteral(cfg.extractLiteral(rebuilt.BOSS_LIST, 'BOSS_LIST').literal),
    cfg.evalLiteral(cfg.extractLiteral(source, 'BOSS_LIST').literal));
  const updated = source.replace(cfg.extractLiteral(source, 'DESERT_POOL').literal, cfg.extractLiteral(rebuilt.DESERT_POOL, 'DESERT_POOL').literal);
  const exported = schema.extract(updated), reset = exported.map(row => row.slice());
  fields.forEach(([label], i) => assert.equal(Number(bossRow(exported)[col(label)]), values[i]));
  assert.deepEqual(pool(exported, updated), result, '重套不累乘');
  for (const value of ['', '1']) {
    fields.forEach(([label]) => { bossRow(reset)[col(label)] = value; });
    assert.equal(pool(reset, updated)[0].statMults?.boss, undefined, '留白／1會移除本階級舊倍率');
  }
});

test('倍率驗證：生命攻擊須正數，防禦命中閃避允許0；所有野外階級都能調整', () => {
  for (const [label, key] of fields) {
    for (const value of ['bad', 'Infinity', '-0.1', ...(key === 'hpMult' || key === 'atkMult' ? ['0'] : [])]) {
      const data = rows(); bossRow(data)[col(label)] = value;
      assert.throws(() => pool(data), new RegExp(label), label + '=' + value);
    }
    if (!['hpMult', 'atkMult'].includes(key)) {
      const data = rows(); bossRow(data)[col(label)] = '0';
      assert.equal(pool(data)[0].statMults.boss[key], 0);
    }
  }
  for (const type of ['normal', 'elite', 'elite_adv']) {
    const data = rows(); data.find(row => row[3] === type)[col('生命倍率')] = '2';
    assert.equal(pool(data)[0].statMults[type].hpMult, 2);
  }
});

test('實際生成逐欄倍率只改該NPC的野外BOSS，普通與菁英、其他NPC及塔王不變', () => {
  const { c, npc } = setup();
  const original = enemy(c, npc, true);
  const normal = plain(enemy(c, npc, false)), elite = plain(enemy(c, npc, false, true));
  const other = plain(enemy(c, c.NPC_CONFIG_TABLE.desert_2, true)), tower = plain(c.bossStatsFor(1));
  for (const [, key, stats] of fields) {
    npc.statMults = { boss: { [key]: 0.4 } };
    const actual = enemy(c, npc, true);
    for (const [, , properties] of fields) for (const property of properties) {
      close(actual[property], original[property] * (stats.includes(property) ? 0.4 : 1));
    }
    for (const property of ['level', 'aspd', 'gold', 'xp', 'magic', 'attr', 'runSpeed', 'atkRange']) assert.equal(actual[property], original[property]);
    assert.deepEqual(plain(enemy(c, npc, false)), normal);
    assert.deepEqual(plain(enemy(c, npc, false, true)), elite);
    assert.deepEqual(plain(enemy(c, c.NPC_CONFIG_TABLE.desert_2, true)), other);
    assert.deepEqual(plain(c.bossStatsFor(1)), tower);
  }
});

test('Worker真出怪、戰鬥快照及攻擊配置使用表定倍率，重新生成不累乘', () => {
  const { engine, c, npc } = setup();
  const before = plain(c.spawnFieldMonster()[0]);
  const data = rows(); fields.forEach(([label], i) => { bossRow(data)[col(label)] = String([0.8, 1.2, 0.5, 1.3, 0][i]); });
  npc.statMults = pool(data)[0].statMults;
  for (let i = 0; i < 2; i++) {
    const actual = c.spawnFieldMonster()[0];
    for (const [, key, stats] of fields) for (const property of stats) close(actual[property], before[property] * npc.statMults.boss[key]);
    const snapshot = engine.panel('battle').field.monsters[0];
    for (const property of ['hp', 'maxHp', 'atk', 'def', 'mdef', 'hit', 'dodge']) close(snapshot[property], actual[property]);
    assert.equal(c.monsterAtkCfg(actual).hit, actual.hit);
  }
});

test('野外BOSS的0防禦命中閃避有效，倍率1／缺省與修改前基準一致', () => {
  const { c, npc } = setup(); const before = plain(enemy(c, npc, true));
  npc.statMults = { boss: { defMult: 0, hitMult: 0, dodgeMult: 0 } };
  const zero = enemy(c, npc, true);
  for (const key of ['def', 'mdef', 'hit', 'dodge']) assert.equal(zero[key], 0);
  assert.equal(c.monsterAtkCfg(zero).hit, 0, '0命中不可退回預設100');
  npc.statMults = { boss: Object.fromEntries(fields.map(([, key]) => [key, 1])) };
  assert.deepEqual(plain(enemy(c, npc, true)), before);
  delete npc.statMults;
  assert.deepEqual(plain(enemy(c, npc, true)), before);
});

test('GM演武場野外BOSS使用相同倍率，木樁生命倍率另外相乘', () => {
  const { c, npc } = setup();
  c.wpick = pairs => pairs[0][0];
  c.gmArenaSpawn(1, 'boss', 1); const before = plain(c.FIELD.monsters[0]);
  npc.statMults = { boss: { hpMult: 0.8, atkMult: 1.2, defMult: 0.5, hitMult: 0, dodgeMult: 0 } };
  c.gmArenaSpawn(1, 'boss', 3); const actual = c.FIELD.monsters[0];
  for (const [, key, stats] of fields) for (const property of stats) close(actual[property], before[property] * npc.statMults.boss[key] * (key === 'hpMult' ? 3 : 1));
});

test('普通／菁英／高級菁英／野外BOSS各列獨立套用五倍率，不會疊乘其他階級', () => {
  const { c, npc } = setup(), data = rows();
  const tiers = ['normal', 'elite', 'elite_adv', 'boss'];
  const make = tier => c.makeFieldEnemy(npc, c.monsterStatsFor(50, tier.includes('elite'), tier === 'boss', 0), c.ZONES.desert, 50,
    { tier, elite: tier.includes('elite'), boss: tier === 'boss' });
  const before = Object.fromEntries(tiers.map(tier => [tier, plain(make(tier))]));
  for (let t = 0; t < tiers.length; t++) {
    const row = data.find(row => row[0] === 'desert_1' && row[3] === tiers[t]);
    fields.forEach(([label], i) => { row[col(label)] = String(0.2 + t * 0.3 + i * 0.05); });
  }
  npc.statMults = pool(data)[0].statMults;
  for (const tier of tiers) for (const [, key, stats] of fields) {
    for (const property of stats) close(make(tier)[property], before[tier][property] * (npc.statMults[tier][key] ?? 1));
  }
  c.planEliteWave = () => [{ size: 2, pure: true }];
  c.rollEliteGroupMember = k => k ? 'elite_adv' : 'elite';
  c.eliteRollSkills = () => []; // 本項隔離會另加生命的技能被動，技能流程由既有專項驗證。
  const group = c.spawnEliteWave(false, true);
  for (const [i, tier] of ['elite', 'elite_adv'].entries()) {
    assert.equal(group[i]._npcTier, tier);
    close(group[i].def, before[tier].def * npc.statMults[tier].defMult);
    close(group[i].hit, before[tier].hit * npc.statMults[tier].hitMult);
    close(group[i].maxHp, before[tier].maxHp * npc.statMults[tier].hpMult * (tier === 'elite_adv' ? c.eliteAdvMults().hp : 1));
  }
});

test('威能即時提高敵人等級時，各階級倍率仍有效，0命中閃避不會被加回', () => {
  for (const tier of ['normal', 'elite', 'elite_adv', 'boss']) {
    const { c, npc } = setup();
    npc.statMults = { [tier]: { hpMult: 0.8, atkMult: 1.2, defMult: 0.5, hitMult: 0, dodgeMult: 0.4 } };
    const make = () => c.makeFieldEnemy(npc, c.monsterStatsFor(50, tier.includes('elite'), tier === 'boss'), c.ZONES.desert, 50,
      { tier, elite: tier.includes('elite'), boss: tier === 'boss' });
    const live = make(); c.FIELD.monsters = [live];
    c.monsterPowerLevelBonus = () => 2;
    c.refreshMonsterPower(); const fresh = make();
    for (const property of ['hp', 'maxHp', 'atk', 'def', 'mdef', 'hit', 'dodge', 'level']) close(live[property], fresh[property]);
    c.refreshMonsterPower();
    for (const property of ['hp', 'hit', 'dodge']) close(live[property], fresh[property]);
  }
});

test('敵人提示讀取Worker快照的0命中，與實際戰鬥配置一致', () => {
  const { engine, c, npc } = setup();
  npc.statMults = { boss: { hitMult: 0, dodgeMult: 0 } }; c.spawnFieldMonster();
  const tip = { innerHTML: '', style: {} }, calls = [];
  Object.assign(c, { $id: () => tip, UI: {}, viewState: () => ({}), uiHeaderPanelSnapshot: () => engine.panel('header'),
    uiBattlePanelSnapshot: () => engine.panel('battle'), towerViewActive: () => false,
    zoneElementTagsList: () => [], positionSkTooltip() {}, fmt: String, fmt1: String,
    STR: (id, ...args) => { if (id === 646) calls.push(args); return ''; } });
  const ui = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
  vm.runInContext(ui.slice(ui.indexOf('function showEnemyTooltip('), ui.indexOf('\nfunction hideTooltip()', ui.indexOf('function showEnemyTooltip('))), c);
  c.showEnemyTooltip({ id: 'btn-enemy-tip' });
  assert.equal(calls.length, 1); assert.equal(calls[0][6], 0); assert.equal(calls[0][7], '0.00');
});
