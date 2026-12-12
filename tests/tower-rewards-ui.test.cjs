'use strict';
const test = require('node:test');
const { readExpanded } = require('./helpers/str-expand.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadEliteEnv } = require('./helpers/elite-env.cjs');
const root = path.resolve(__dirname, '..');
const ui = readExpanded(path.join(root, 'js/ui.js'));

function loadUiFunctions(c, names) {
  for (const name of names) {
    const start = ui.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    vm.runInContext(ui.slice(start, ui.indexOf('\n}', start) + 2), c);
  }
}

function uiContext() {
  const c = loadEliteEnv();
  c.UI.towerBrowse = { tier: 'trial', sel: 35 };
  c.towerBossImageFailed = () => false;
  c.uiTalentPanelSnapshot = () => ({});
  c.talentViewLevels = () => ({});
  c.talentThreatTotal = () => 0;
  loadUiFunctions(c, ['divineStoneIconHTML', 'soulOriginIconHTML', 'divineStoneTextHTML', 'towerTiers', 'towerTierOf', 'towerBossOf', 'towerBossIconHTML',
    'towerGemDropTexts', 'towerRewardRows', 'towerEquipDropRows', 'towerFloorRowHTML', 'towerDetailHTML', 'towerViewActive',
    'showEnemyTooltip', 'enemyBossElementBadgeHTML', 'enemyStatsTooltipHTML', 'towerFloorBossTooltipHTML', 'showSkillTooltipHTML']);
  return c;
}

for (const floor of [1, 35, 51, 101, 150]) {
  test(`第${floor}層首通與重複通關皆只扣挑戰費、不給金幣或記錄金幣掉落`, () => {
    const c = loadEliteEnv();
    c.G.player.gold = 1e14;
    c.G.tower.highest = floor - 1;
    // 本項隔離驗證單場獎勵；預設開啟的接關另由 tower-auto-advance 覆蓋。
    c.setTowerAutoAdvance(false);
    c.showTowerResultModal = () => {};
    const goldEvents = [];
    c.recordLootGold = (...args) => goldEvents.push(args);
    for (const firstClear of [true, false]) {
      const goldBefore = c.G.player.gold;
      const essenceBefore = c.G.player.essence;
      const reward = c.towerRewardFor(floor, firstClear);
      c.startTowerFight(floor);
      assert.equal(c.G.tower.active, true);
      assert.equal(c.G.player.gold, goldBefore - c.towerChallengeCost(floor));
      // 模擬已擊殺的終態，僅測結算，不觸發BOSS免死／復活技能。
      c.TOWER.boss = { hp: 0, maxHp: 100, xp: 10 };
      c.endTowerFight(true);
      assert.equal(c.TOWER.result.win, true);
      assert.equal(c.G.tower.highest, floor);
      assert.equal(c.G.player.gold, goldBefore - c.towerChallengeCost(floor));
      assert.equal(c.G.player.essence, essenceBefore + reward.essence);
      assert.doesNotMatch(c.TOWER.result.rewards.join('、'), /金幣|首通.*倍/);
      assert.ok(c.TOWER.result.rewards.some(s => s.includes('經驗')));
      assert.ok(c.TOWER.result.rewards.some(s => s.includes('附魔精華')));
      c.confirmTowerResult();
      assert.equal(c.G.tower.active, false);
    }
    assert.deepEqual(goldEvents, []);
  });
}

test('全塔以 BOSS 卡片右上角按鈕顯示屬性，樓層列與配置的真言解鎖維持', () => {
  const c = uiContext();
  for (let floor = 1; floor <= c.TOWER_MAX_FLOOR; floor++) {
    const row = c.towerFloorRowHTML(floor, floor - 1);
    const html = c.towerDetailHTML(floor, floor - 1);
    assert.match(row, /role="button" tabindex="0"/);
    assert.match(row, new RegExp('data-tower-pick="' + floor + '"'));
    assert.doesNotMatch(row, /data-tower-tip|data-tip|title=/);
    assert.ok(html.includes('id="btn-tower-floor-boss-tip" class="btn sm info-btn" type="button" data-boss-floor="' + floor + '"'));
    assert.doesNotMatch(html, /twx-boss-skillnote|BOSS 專屬技能|BOSS 每場隨機|BOSS 額外隨機|首通.*倍/);
    for (const word of c.RUNEWORDS.filter(w => w.towerUnlockFloor === floor)) {
      assert.ok(html.includes('第 ' + word.tier + ' 級（' + c.RUNEWORD_TIER_NAMES[word.tier] + '）【' + word.name + '】'));
    }
    assert.equal(html.includes('twx-word-unlocks'), c.RUNEWORDS.some(w => w.towerUnlockFloor === floor));
    const rewards = c.towerRewardRows(floor);
    const labels = rewards.map(r => r.label);
    assert.ok(!labels.includes('金幣'));
    assert.ok(labels.includes('經驗') && labels.includes('附魔精華') && labels.includes('隨機寶石'));
    const expectedRune = Array.from(c.RUNES).filter(r => c.towerBossDropFor(floor).runeRates[r.tier - 1] > 0)
      .sort((a, b) => b.tier - a.tier)[0];
    const runeRows = rewards.filter(r => r.label.startsWith('最高掉落'));
    assert.equal(runeRows.length, expectedRune ? 1 : 0, '第 ' + floor + ' 層');
    if (expectedRune) {
      const label = '最高掉落 ' + expectedRune.tier + '階【' + expectedRune.name + '】符文';
      const value = c.towerBossDropFor(floor).runeRates[expectedRune.tier - 1] + '%';
      assert.equal(runeRows[0].label, label);
      assert.equal(runeRows[0].value, value);
      assert.ok(html.includes(label + '</span><b>' + value + '</b>'));
    }
  }
  assert.doesNotMatch(ui, /showTowerTooltip|data-tower-tip/);
});

test('符文掉落列依最高有機率的階級，顯示原機率與必掉件數，無符文時省略', () => {
  const c = uiContext();
  const floor = 31;
  const runeRow = () => c.towerRewardRows(floor).find(r => r.label.startsWith('最高掉落'));
  assert.equal(runeRow().label, '最高掉落 18階【寒月】符文');
  assert.equal(runeRow().value, '0.015%');
  const rates = Array(c.RUNES.length).fill(0);
  c.TOWER_BOSS_DROP_TABLE[floor].runeRates = rates;
  assert.equal(runeRow(), undefined);
  rates[1] = 99;
  rates[17] = 150.125;
  assert.equal(runeRow().label, '最高掉落 18階【寒月】符文');
  assert.equal(runeRow().value, '×1 +50.125%');
  rates[17] = 100;
  assert.equal(runeRow().value, '100%');
  rates[17] = 200;
  assert.equal(runeRow().value, '×2');
  assert.match(c.towerDetailHTML(floor, 30), /裝備與符文顯示基礎機率，實際掉落受加成影響/);
});

test('同層多個真言完整列出，停用／非整數門檻不顯示，原技能解鎖保留', () => {
  const c = uiContext();
  c.RUNEWORDS = [
    { name: '第一真言', tier: 1, towerUnlockFloor: 35 },
    { name: '第二真言', tier: 4, towerUnlockFloor: 35 },
    { name: '停用', tier: 1, towerUnlockFloor: 0 },
    { name: '留白', tier: 1, towerUnlockFloor: '' },
    { name: '非整數', tier: 1, towerUnlockFloor: 35.5 },
    { name: '未來', tier: 1, towerUnlockFloor: 151 }
  ];
  c.skills2TowerUnlocks = () => ['烈陽星環'];
  const html = c.towerDetailHTML(35, 34);
  assert.match(html, /第 1 級.*第一真言/);
  assert.match(html, /第 4 級.*第二真言/);
  assert.doesNotMatch(html, /停用|留白|非整數|未來/);
  assert.match(html, /解鎖【烈陽星環】技能/);
  assert.doesNotMatch(c.towerDetailHTML(36, 35), /twx-word-unlocks/);
});

test('附魔開關兩種狀態均不再顯示附魔書獎勵，其他材料仍顯示', () => {
  const c = uiContext();
  c.ENCHANT_ENABLED = true;
  assert.ok(!c.towerRewardRows(35).some(r => r.label === '附魔書'));
  assert.ok(c.towerRewardRows(35).some(r => r.label === '附魔精華'));
  c.ENCHANT_ENABLED = false;
  assert.ok(c.towerRewardRows(35).every(r => r.label !== '附魔書'));
});

test('選中樓層提示使用基礎屬性與配置的固定技能，且內容省略掉落', () => {
  const c = uiContext();
  const preview = c.towerFloorBossTooltipHTML(8, null);
  const bd = c.towerBossOf(8);
  const expected = c.bossStatsFor(8, 0);
  assert.match(preview, /石像鬼.*聖屬性/s);
  for (const [label, value] of [
    ['生命值', c.fmt(expected.hp)], ['魔法攻擊力', c.fmt(expected.atk)], ['物理防禦', c.fmt(expected.def)],
    ['魔法防禦', c.fmt(expected.mdef)], ['攻擊速度', c.fmt1(bd.atkSpeed)],
    ['命中率', expected.hit.toFixed(2) + '%'], ['閃避率', expected.dodge.toFixed(2) + '%']
  ]) assert.ok(preview.includes(label + '：' + value), label);
  for (const id of bd.skills.ex) assert.ok(preview.includes(c.eliteAffixDef(id).name));
  assert.doesNotMatch(preview, /可能掉落|附魔精華|闖關獎勵/);

  const fixed = c.bskOptionList().find(option => Number(option.ult.unlock?.tower) > 0);
  assert.ok(fixed, '至少一層具有固定超神進化技能');
  assert.ok(c.towerFloorBossTooltipHTML(Number(fixed.ult.unlock.tower), null).includes(fixed.ult.name));
  assert.match(c.towerFloorBossTooltipHTML(4, null), /雷屬性[\s\S]*物理攻擊力/);
  assert.ok(c.towerFloorBossTooltipHTML(17, null).includes('命中率：' + c.bossStatsFor(17, 0).hit.toFixed(2) + '%'));
});

test('開戰時右上角只對相同樓層使用當場屬性和抽到的技能', () => {
  const c = uiContext(), tooltip = { style: {} };
  const boss = c.makeBoss(8);
  const randomSkill = c.eliteSkillIds('random')[0];
  boss.affixes.push(randomSkill);
  boss.hit = 0;
  boss.mdef = 0;
  const snapshot = { tower: { active: true }, runtime: { floor: 8, boss } };
  c.$id = () => tooltip;
  c.uiTowerPanelSnapshot = () => snapshot;
  c.positionSkTooltip = () => {};
  c.setHtmlIfChanged = (element, html) => { element.innerHTML = html; };
  const anchor = { id: 'btn-tower-floor-boss-tip', getAttribute: () => '8' };
  c.showEnemyTooltip(anchor);
  assert.equal(c.UI.tooltipAnchor, anchor);
  assert.equal(tooltip.style.display, 'block');
  assert.match(tooltip.innerHTML, /魔法防禦：0<.*命中率：0\.00%/s);
  assert.ok(tooltip.innerHTML.includes(c.eliteAffixDef(randomSkill).name));
  assert.doesNotMatch(tooltip.innerHTML, /可能掉落/);
  assert.ok(!c.towerFloorBossTooltipHTML(4, snapshot).includes(c.eliteAffixDef(randomSkill).name));
  snapshot.tower.active = false;
  c.showEnemyTooltip(anchor);
  assert.ok(!tooltip.innerHTML.includes(c.eliteAffixDef(randomSkill).name));
});

test('BOSS三個提示入口列出當層裝備品質與機率，支援必掉加餘數並省略零機率', () => {
  const c = uiContext(), tooltip = { style: {} };
  const snapshot = { tower: { highest: 150 }, runtime: { floor: 1, boss: c.makeBoss(1) } };
  c.$id = () => tooltip;
  c.viewState = () => ({ towerActive: true });
  c.uiHeaderPanelSnapshot = () => ({});
  c.uiTowerPanelSnapshot = () => snapshot;
  c.towerViewActive = () => true;
  c.positionSkTooltip = () => {};
  const anchors = ['btn-boss-tip', 'btn-tower-result-boss-tip', 'btn-enemy-tip'].map(id => ({ id }));
  // 刻意讓瀏覽選中的樓層不同，掉落提示必須使用正在戰鬥的runtime樓層。
  c.UI.towerBrowse.sel = 150;
  for (const floor of [1, 5, 6, 10, 11, 15, 16, 17, 20, 21, 25, 26, 30, 31, 51, 101, 150]) {
    snapshot.runtime.floor = floor;
    snapshot.runtime.boss = c.makeBoss(floor);
    const rows = c.towerEquipDropRows(floor);
    for (const anchor of anchors) {
      c.showEnemyTooltip(anchor);
      const text = tooltip.innerHTML.replace(/<[^>]*>/g, '');
      assert.ok(text.includes('命中率：' + snapshot.runtime.boss.hit.toFixed(2) + '%'), anchor.id + ' 第' + floor + '層');
      const drops = tooltip.innerHTML.split('【可能掉落】')[1];
      assert.equal((drops.match(/⚔️/g) || []).length, rows.length, anchor.id + ' 第' + floor + '層');
      for (const row of rows) assert.ok(text.includes(row.name + ' (' + row.rate + ')'), row.name + ' 第' + floor + '層');
      assert.match(text, /經驗|附魔精華/);
    }
  }
  const rates = Array(c.RARITIES.length).fill(0);
  rates[0] = 250; rates[1] = 100; rates[2] = 12.5;
  c.TOWER_BOSS_DROP_TABLE[150] = Object.assign({}, c.TOWER_BOSS_DROP_TABLE[150], { equipmentRates: rates });
  c.showEnemyTooltip(anchors[0]);
  let text = tooltip.innerHTML.replace(/<[^>]*>/g, '');
  assert.ok(text.includes(c.RARITIES[0].name + '裝備 (必定 2 件 + 50% 再 1 件)'));
  assert.ok(text.includes(c.RARITIES[1].name + '裝備 (必定 1 件)'));
  assert.ok(text.includes(c.RARITIES[2].name + '裝備 (12.5%)'));
  rates.fill(0);
  c.showEnemyTooltip(anchors[0]);
  assert.doesNotMatch(tooltip.innerHTML.split('【可能掉落】')[1], /⚔️/);
  assert.match(tooltip.innerHTML, /附魔精華/);
});

test('塔層獎勵和BOSS提示使用相同邀請券機率，零機率時隱藏', () => {
  const c = uiContext();
  c.TOWER_BOSS_DROP_TABLE[40] = Object.assign({}, c.TOWER_BOSS_DROP_TABLE[40], { invitationRate: 20 });
  c.relicPct = () => 0.5;
  const tooltip = { style: {} };
  const snapshot = { tower: { highest: 40 }, runtime: { floor: 39, boss: c.makeBoss(39) } };
  c.$id = () => tooltip;
  c.viewState = () => ({ towerActive: true });
  c.uiHeaderPanelSnapshot = () => ({});
  c.uiTowerPanelSnapshot = () => snapshot;
  c.towerViewActive = () => true;
  vm.runInContext(ui.slice(ui.indexOf('function positionSkTooltip('), ui.indexOf('function showSkillTooltipHTML(')), c);
  for (const id of ['btn-boss-tip', 'btn-tower-result-boss-tip', 'btn-enemy-tip']) {
    const anchor = { id, getBoundingClientRect: () => ({ right: 100, top: 100 }) };
    snapshot.runtime.floor = 39;
    c.showEnemyTooltip(anchor);
    assert.match(tooltip.innerHTML, /神祕邀請券 24% 機率/);
    assert.match(c.towerDetailHTML(39, 40), /神祕邀請券[\s\S]*24% 機率/);
    snapshot.runtime.floor = 35;
    c.showEnemyTooltip(anchor);
    assert.doesNotMatch(tooltip.innerHTML, /神祕邀請券/);
    assert.doesNotMatch(c.towerDetailHTML(35, 40), /神祕邀請券/);
  }
});
