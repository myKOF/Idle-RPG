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

test('LVPURGE-1 升級：小怪全清、菁英目前生命-35%（不致死）、BOSS 不受影響', () => {
  const c = load();
  const swept = [];
  c.onFieldDeaths = () => { for (const m of c.FIELD.monsters) if (m.hp <= 0) swept.push(m.id); };
  const normal = mon({ id: 'n1' }), normal2 = mon({ id: 'n2', hp: 1, enterCd: 10 });
  const elite = mon({ id: 'e', elite: true, hp: 1000 }), tiny = mon({ id: 'e2', elite: true, hp: 1 });
  const wounded = mon({ id: 'e3', elite: true, hp: 400, maxHp: 1000 });
  const eliteBoss = mon({ id: 'eb', elite: true, isBoss: true, hp: 8000 });
  const boss = mon({ id: 'b', isBoss: true, hp: 5000 }), dead = mon({ id: 'd', hp: 0 });
  c.FIELD.monsters = [normal, normal2, elite, tiny, wounded, boss, eliteBoss, dead];
  c.levelUpFieldPurge();
  assert.equal(normal.hp, 0); assert.equal(normal2.hp, 0);
  assert.equal(elite.hp, 650);
  assert.equal(wounded.hp, 260, '以目前血量計算，並非最大生命35%');
  assert.equal(tiny.hp, 1, '菁英至少剩 1 點，不會被直接殺死');
  assert.equal(boss.hp, 5000);
  assert.equal(eliteBoss.hp, 8000, 'BOSS優先豁免，即使帶菁英旗標');
  assert.deepEqual(swept.sort(), ['d', 'n1', 'n2']);
});

test('LVPURGE-3 連續震懾按剩餘生命扣35%，沒有普通怪死亡時不觸發擊殺清算', () => {
  const c = load();
  const elite = mon({ elite: true, hp: 1000, maxHp: 1000 });
  const boss = mon({ isBoss: true, hp: 5000 });
  c.FIELD.monsters = [elite, boss];
  let settlements = 0;
  c.onFieldDeaths = () => settlements++;
  c.levelUpFieldPurge();
  c.levelUpFieldPurge();
  assert.equal(elite.hp, 422.5);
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
    const boss = mon({ id: 'b', floatSel: 'b', isBoss: true, hp: 5000, maxHp: 5000 });
    c.FIELD.monsters = [elite, boss];
    assert.equal(c.settlePlayerXp({ silent }), 1);
    assert.equal(c.G.player.level, 2);
    assert.equal(elite.hp, silent ? 1000 : 650);
    assert.equal(boss.hp, 5000);
    const monsters = e.panel('battle').field.monsters;
    assert.equal(monsters.find(m => m.floatSel === 'e').hp, elite.hp);
    assert.equal(monsters.find(m => m.floatSel === 'b').hp, boss.hp);
  }
});

test('LVPURGE-2 settlePlayerXp 升級時呼叫；靜默（讀檔／離線）不觸發', () => {
  const src = fs.readFileSync(path.join(root, 'js/player.js'), 'utf8');
  assert.match(src, /options\.silent !== true && typeof levelUpFieldPurge === 'function'\) levelUpFieldPurge\(\)/);
});
