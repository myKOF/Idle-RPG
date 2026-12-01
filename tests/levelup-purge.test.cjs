'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.join(__dirname, '..');

function load() {
  const c = { console, Math, setTimeout() {}, clearTimeout() {}, document: { addEventListener() {}, getElementById() { return null; } }, UI: { dirty: {} }, blog() {} };
  c.window = c; vm.createContext(c);
  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/battlefield.js', 'js/stats.js', 'js/combat.js']
    .forEach((f) => vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), c, { filename: f }));
  return c;
}
const mon = (o) => Object.assign({ hp: 100, maxHp: 100, gold: 1, xp: 1 }, o);

test('LVPURGE-1 升級：目前生命扣普通怪最大生命35%／菁英10%（不致死）、BOSS 不受影響', () => {
  const c = load();
  const swept = [];
  c.onFieldDeaths = () => { for (const m of c.FIELD.monsters) if (m.hp <= 0) swept.push(m.id); };
  const normal = mon({ id: 'n1' }), normal2 = mon({ id: 'n2', hp: 1, enterCd: 10 });
  const elite = mon({ id: 'e', elite: true, hp: 1000, maxHp: 1000 }), tiny = mon({ id: 'e2', elite: true, hp: 1 });
  const woundedNormal = mon({ id: 'n3', hp: 400, maxHp: 1000, enterCd: 10 });
  const lowNormal = mon({ id: 'n4', hp: 200, maxHp: 1000 });
  const lowElite = mon({ id: 'e5', elite: true, hp: 50, maxHp: 1000 });
  const wounded = mon({ id: 'e3', elite: true, hp: 400, maxHp: 1000 });
  const advancedElite = mon({ id: 'e4', elite: 2, hp: 1000, maxHp: 1000, enterCd: 10 });
  const eliteBoss = mon({ id: 'eb', elite: true, isBoss: true, hp: 8000 });
  const boss = mon({ id: 'b', isBoss: true, hp: 5000 }), dead = mon({ id: 'd', hp: 0 });
  c.FIELD.monsters = [normal, normal2, woundedNormal, lowNormal, elite, tiny, wounded, lowElite, advancedElite, boss, eliteBoss, dead];
  c.levelUpFieldPurge();
  assert.equal(normal.hp, 65); assert.equal(normal2.hp, 1);
  assert.equal(woundedNormal.hp, 50, '進場普通怪從目前血量扣最大生命35%');
  assert.equal(elite.hp, 900);
  assert.equal(wounded.hp, 300, '從目前血量扣最大生命10%，並非按目前生命計算');
  assert.equal(advancedElite.hp, 900, '高級菁英與進場菁英沿同一比例');
  assert.equal(lowNormal.hp, 1, '目前生命不足扣除時普通怪也至少留1點');
  assert.equal(lowElite.hp, 1, '目前生命不足扣除時菁英至少留1點');
  assert.equal(tiny.hp, 1, '菁英至少剩 1 點，不會被直接殺死');
  assert.equal(boss.hp, 5000);
  assert.equal(eliteBoss.hp, 8000, 'BOSS優先豁免，即使帶菁英旗標');
  assert.equal(dead.hp, 0, '不復活原本的死怪');
  assert.equal(woundedNormal.maxHp, 1000);
  assert.equal(wounded.maxHp, 1000);
  assert.deepEqual(swept, [], '扣血不致死，不觸發擊殺清算或處理原有死怪');
});

test('LVPURGE-3 連續震懾各扣最大生命普通35%／菁英10%，不觸發擊殺清算', () => {
  const c = load();
  const elite = mon({ elite: true, hp: 1000, maxHp: 1000 });
  const boss = mon({ isBoss: true, hp: 5000 });
  const normal = mon({ hp: 1000, maxHp: 1000 });
  c.FIELD.monsters = [normal, elite, boss];
  let settlements = 0;
  c.onFieldDeaths = () => settlements++;
  c.levelUpFieldPurge();
  c.levelUpFieldPurge();
  assert.equal(normal.hp, 300);
  assert.equal(elite.hp, 800);
  assert.equal(boss.hp, 5000);
  assert.equal(settlements, 0);
});

test('LVPURGE-4 真正Worker升級與靜默升級遵守同一規則，面板使用權威血量', () => {
  const { createEngine } = require('../scripts/sim/engine');
  for (const silent of [false, true]) {
    const e = createEngine({ seed: 35 }).boot(null), c = e.ctx;
    c.G.player.level = 1;
    c.G.player.xp = c.xpForLevel(1);
    const elite = mon({ id: 'e', floatSel: 'e', elite: true, hp: 1000, maxHp: 1000 });
    const normal = mon({ id: 'n', floatSel: 'n', hp: 400, maxHp: 1000, enterCd: 10 });
    const boss = mon({ id: 'b', floatSel: 'b', isBoss: true, hp: 5000, maxHp: 5000 });
    c.FIELD.monsters = [normal, elite, boss];
    assert.equal(c.settlePlayerXp({ silent }), 1);
    assert.equal(c.G.player.level, 2);
    assert.equal(normal.hp, silent ? 400 : 50);
    assert.equal(elite.hp, silent ? 1000 : 900);
    assert.equal(boss.hp, 5000);
    const monsters = e.panel('battle').field.monsters;
    assert.equal(monsters.find(m => m.floatSel === 'n').hp, normal.hp);
    assert.equal(monsters.find(m => m.floatSel === 'e').hp, elite.hp);
    assert.equal(monsters.find(m => m.floatSel === 'b').hp, boss.hp);
  }
});

test('LVPURGE-2 settlePlayerXp 升級時呼叫；靜默（讀檔／離線）不觸發', () => {
  const src = fs.readFileSync(path.join(root, 'js/player.js'), 'utf8');
  assert.match(src, /options\.silent !== true && typeof levelUpFieldPurge === 'function'\) levelUpFieldPurge\(\)/);
});
