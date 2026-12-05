'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadEliteEnv } = require('./helpers/elite-env.cjs');
const { extractFunction } = require('./helpers/battle-scene.cjs');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const iconPath = 'images/icon_soul_origin.png';
function context() {
  const c = loadEliteEnv(), source = read('js/ui.js');
  for (const name of ['divineStoneIconHTML', 'soulOriginIconHTML', 'divineStoneTextHTML', 'towerGemDropTexts', 'towerRewardRows']) {
    vm.runInContext(extractFunction(source, name), c);
  }
  return c;
}

test('魔魂本源圖示是128像素RGBA PNG，置頂與其他基本資源圖示分開', () => {
  const png = fs.readFileSync(path.join(root, iconPath));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 128); assert.equal(png.readUInt32BE(20), 128);
  assert.equal(png[25], 6, '保留RGBA alpha');
  const header = read('index.html').split('\n').find(line => line.includes('id="r-soul-origin"'));
  assert.ok(header.includes('src="' + iconPath + '"')); assert.ok(!header.includes('🧿'));
  assert.ok(read('index.html').includes('images/icon_divine_stone.png'), '神性之石仍用自己的圖示');
});

test('塔獎勵依表定機率顯示魔魂本源，試煉25與36層也顯示，每次一個', () => {
  const c = context();
  for (const floor of [1, 24, 25, 36, 50, 51, 100, 101, 150]) {
    const rate = c.hellSoulOriginDropChance(floor);
    const row = c.towerRewardRows(floor, 150).find(row => row.label === c.STR(101));
    assert.equal(!!row, rate > 0, 'floor ' + floor);
    if (row) {
      assert.equal(row.value, c.fmt1(rate) + '%'); assert.equal(row.note, '×1');
      assert.ok(row.icon.includes(iconPath)); assert.ok(!row.icon.includes('🧿'));
    }
  }
  c.TOWER_BOSS_DROP_TABLE[1].soulOriginRate = 1.25;
  assert.equal(c.towerRewardRows(1).find(row => row.label === c.STR(101)).value, '1.3%');
  c.TOWER_BOSS_DROP_TABLE[36].soulOriginRate = 2.5;
  assert.equal(c.towerRewardRows(36).find(row => row.label === c.STR(101)).value, '2.5%');
  c.TOWER_BOSS_DROP_TABLE[36].soulOriginRate = 0;
  assert.ok(!c.towerRewardRows(36).some(row => row.label === c.STR(101)));
});

test('塔戰結果、提示與日誌的既有字串標記換圖，無關技能emoji保持', () => {
  const c = context();
  for (const text of [c.STR(1839), c.STR(654, '11')]) {
    const rendered = c.divineStoneTextHTML(text);
    assert.ok(rendered.includes(iconPath)); assert.ok(!rendered.includes('🧿'));
    assert.ok(rendered.includes(c.STR(101)));
  }
  const unrelated = '🧿 全域壁壘'; assert.equal(c.divineStoneTextHTML(unrelated), unrelated);
  assert.equal(c.divineStoneTextHTML(null), null);
  assert.ok(c.divineStoneTextHTML(c.STR(653, '9.2')).includes('images/icon_divine_stone.png'));
  const ui = read('js/ui.js');
  assert.match(ui, /rewardLines\.push\(divineStoneTextHTML\(STR\(654,/);
  assert.match(ui, /r\.rewards\.map\([\s\S]*divineStoneTextHTML\(x\)/);
});

test('掉落統計與寶箱結果也使用同一個新圖示', () => {
  const c = context(); vm.runInContext(read('js/stats.js'), c);
  const material = c.LOOT_MAT_DEFS.find(item => item.key === 'soulOrigin');
  assert.equal(material.icon, iconPath); assert.equal(material.emoji, undefined);
  const chest = read('js/ui-chest.js');
  for (const name of ['chestUiEsc', 'chestResultImage', 'chestRewardIconHTML']) vm.runInContext(extractFunction(chest, name), c);
  const result = c.chestRewardIconHTML({ k: 'soulOrigin' });
  assert.ok(result.includes(iconPath)); assert.ok(!result.includes('🧿'));
});
