'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createEngine } = require('../scripts/sim/engine');
const root = path.resolve(__dirname, '..');
const plain = value => JSON.parse(JSON.stringify(value));

function setup(edition = 'demo') {
  const e = createEngine({ seed: 42, edition }).boot(null), c = e.ctx;
  c.G.player.level = 1;
  c.G.player.reincarnations = 0;
  c.G.tower.highest = 0;
  c.G.player.gold = 1e15;
  c.G.player.skillMastery = { level: 480, xp: 0 };
  c.G.player.skills2 = { levels: {}, ult: {}, upgradeCount: 0 };
  return { e, c };
}

function uiContext(edition) {
  const c = vm.createContext({ console, Math, GAME_EDITION: edition,
    setTimeout() {}, clearTimeout() {}, document: {
      addEventListener() {}, getElementById() { return null; }, querySelectorAll() { return []; }
    } });
  c.window = c;
  for (const file of ['util', 'strings_data', 'strings', 'data', 'status', 'formula',
    'battlefield', 'skills', 'skills2', 'talents', 'ui']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'js', file + '.js'), 'utf8'), c,
      { filename: 'js/' + file + '.js' });
  }
  return c;
}

test('Demo 新局不免費學技能或發點；1級零通關可學全部普通階與每個終極選項', () => {
  const fresh = createEngine({ seed: 42, edition: 'demo' }).boot(null);
  const normal = createEngine({ seed: 42, edition: 'full' }).boot(null);
  assert.deepEqual(plain(fresh.ctx.G.player.skills2), plain(normal.ctx.G.player.skills2));
  assert.deepEqual(plain(fresh.ctx.skills2PointView()), plain(normal.ctx.skills2PointView()));
  const { e, c } = setup();
  for (const [gid, g] of Object.entries(c.SKILLS2)) {
    c.G.player.skills2 = { levels: {}, ult: {}, upgradeCount: 0 };
    for (const [tier, def] of g.tiers.entries()) {
      assert.equal(c.sgTierUnlockedBy(def.unlock, 1, 0, 0), true, gid + ':' + tier);
      const before = c.skills2PointView().available, gold = c.G.player.gold;
      const cost = c.skills2UpgradeCost(gid, tier, 0);
      assert.equal(e.cmd('skill2.learn', { group: gid, tier }).result, null, gid + ':' + tier);
      assert.equal(c.skills2Levels(gid)[tier], 1);
      assert.equal(c.skills2PointView().available, before - 1);
      assert.equal(c.G.player.gold, gold - cost);
    }
    for (const [opt, def] of (g.ult || []).entries()) {
      assert.equal(c.sgTierUnlockedBy(def.unlock, 1, 0, 0), true, gid + ':' + def.id);
      const before = c.skills2PointView().available, gold = c.G.player.gold;
      const cost = c.skills2UltCost(gid, opt, 0);
      assert.equal(e.cmd('skill2.ultPick', { group: gid, opt }).result, null, gid + ':' + def.id);
      assert.equal(c.skills2Ult(gid).id, def.id);
      assert.equal(c.skills2PointView().available, before - 1);
      assert.equal(c.G.player.gold, gold - cost);
      assert.equal(e.cmd('skill2.downgrade', { group: gid, tier: c.SG_ULT_SLOT }).result, null);
      assert.equal(c.skills2PointView().available, before);
    }
  }
  assert.equal(c.G.player.level, 1);
  assert.equal(c.G.player.reincarnations, 0);
  assert.equal(c.G.tower.highest, 0);
  assert.equal(!!(c.GM_TEST && c.GM_TEST.skillUnlock), false);
});

test('Demo 單級／批次／終極仍檢查技能點、金幣、循序投資與等級上限', () => {
  const { e, c } = setup(), p = c.G.player;
  p.skillMastery.level = 0;
  const gold = p.gold;
  assert.equal(e.cmd('skill2.learn', { group: 'bloodrage', tier: 0 }).result, c.STR(2134));
  assert.equal(e.cmd('skill2.max', { group: 'bloodrage', tier: 0 }).result.err, c.STR(2134));
  assert.equal(p.gold, gold);
  assert.deepEqual(plain(p.skills2.levels), {});
  p.skillMastery.level = 3;
  assert.equal(e.cmd('skill2.learn', { group: 'bloodrage', tier: 1 }).result, c.STR(93));
  assert.equal(e.cmd('skill2.ultPick', { group: 'thrust', opt: 2 }).result,
    c.STR(683, c.SKILLS2.thrust.tiers.length));
  p.gold = 0;
  assert.equal(e.cmd('skill2.learn', { group: 'bloodrage', tier: 0 }).result, c.STR(91));
  assert.equal(c.skills2PointView().available, 3);
  p.gold = gold;
  assert.equal(e.cmd('skill2.max', { group: 'bloodrage', tier: 0 }).result, true);
  assert.equal(c.skills2Levels('bloodrage')[0], 3);
  assert.equal(c.skills2PointView().available, 0);
  assert.equal(e.cmd('skill2.learn', { group: 'bloodrage', tier: 0 }).result, c.STR(2134));

  p.skills2 = { levels: { thrust: Array(7).fill(1) }, ult: {} };
  p.skillMastery.level = 7;
  const cash = p.gold;
  assert.equal(e.cmd('skill2.ultPick', { group: 'thrust', opt: 2 }).result, c.STR(2134));
  assert.equal(p.gold, cash);
  assert.equal(c.skills2Ult('thrust'), null);
  p.skillMastery.level = 9;
  assert.equal(e.cmd('skill2.ultPick', { group: 'thrust', opt: 2 }).result, null);
  assert.equal(e.cmd('skill2.max', { group: 'thrust', tier: c.SG_ULT_SLOT }).result, true);
  assert.equal(c.skills2Ult('thrust').lv, 2);
  assert.equal(c.skills2PointView().available, 0);
  assert.equal(e.cmd('skill2.learn', { group: 'thrust', tier: c.SG_ULT_SLOT }).result, c.STR(2134));
  p.skillMastery.level = 480;
  assert.equal(e.cmd('skill2.max', { group: 'thrust', tier: c.SG_ULT_SLOT }).result, true);
  assert.equal(c.skills2Ult('thrust').lv, c.SG_TIER_MAX_LV);
  assert.equal(e.cmd('skill2.learn', { group: 'thrust', tier: c.SG_ULT_SLOT }).result, c.STR(693));
});

test('Demo 主端技能列表與終極選項和 Worker 同源，不顯示未達成塔層或 GM 提示', () => {
  const { e, c } = setup();
  for (const [gid, g] of Object.entries(c.SKILLS2)) {
    c.G.player.skills2.levels[gid] = g.tiers.map(() => 1);
  }
  const before = JSON.stringify(c.G), snap = plain(e.panel('skills'));
  assert.equal(JSON.stringify(c.G), before, '面板查詢不寫入存檔');
  assert.equal(snap.skills2.progress.reinc, 0, '耗魔使用真實轉數');
  const u = uiContext('demo');
  assert.equal(u.G, null, '主端只讀快照');
  for (const [gid, g] of Object.entries(u.SKILLS2)) {
    const lvs = u.sgUiLevels(snap, gid);
    for (const [tier, def] of g.tiers.entries()) {
      assert.equal(u.sgStageUnlocked(gid, lvs, tier, snap), true);
      assert.equal(u.skillTowerUnlockHintHTML(def, snap), '');
    }
    for (const [idx, def] of (g.ult || []).entries()) {
      assert.equal(u.sgUiUltUnlocked(gid, lvs, snap, idx), true);
      assert.equal(u.skillTowerUnlockHintHTML(def, snap), '');
      assert.equal(u.skillTowerUnlockHintHTML(def, snap, true), '');
    }
    assert.equal(u.skills2ManaCost(gid, lvs, snap.skills2.ult, snap.skills2.progress),
      c.skills2ManaCost(gid), gid + ' 主端／Worker 耗魔相同');
  }
});

test('Demo 存讀保持投資；同存檔在正式版仍受原角色及封魔塔門檻限制', () => {
  const { e, c } = setup();
  c.G.player.skills2.levels = { bloodrage: [2, 0, 0, 0, 0, 0, 0], thrust: Array(7).fill(1) };
  c.G.player.skills2.ult.thrust = { pick: 2, lv: 3 };
  const save = JSON.parse(e.saveJson());
  const demo = createEngine({ seed: 42, edition: 'demo' }).boot(save).ctx;
  const full = createEngine({ seed: 42, edition: 'full' }).boot(save).ctx;
  assert.equal(demo.skills2Levels('bloodrage')[0], 2);
  assert.equal(demo.skills2Ult('thrust').lv, 3);
  assert.equal(full.skills2Levels('bloodrage')[0], 0);
  assert.equal(full.skills2Ult('thrust'), null);
  assert.deepEqual(plain(demo.G.player.skills2.levels), plain(full.G.player.skills2.levels));
  assert.deepEqual(plain(demo.G.player.skills2.ult), plain(full.G.player.skills2.ult));
  assert.deepEqual(plain(demo.skills2PointView()), plain(full.skills2PointView()));
  const u = uiContext('full'), snap = plain(full.skills2PanelView());
  assert.equal(u.sgStageUnlocked('bloodrage', u.sgUiLevels({ skills2: snap }, 'bloodrage'), 0, { skills2: snap }), false);
  assert.match(u.skillTowerUnlockHintHTML(u.SKILLS2.thrust.ult[2], { skills2: snap }), /需通關/);
});

test('版本與 GM 旗標切換時生效等級快取不殘留，Demo 不依賴 GM 開關', () => {
  const { c } = setup('full');
  c.G.player.skills2.levels.bloodrage = [2, 0, 0, 0, 0, 0, 0];
  assert.equal(c.skills2Levels('bloodrage')[0], 0);
  c.GAME_EDITION = 'demo';
  assert.equal(c.skills2Levels('bloodrage')[0], 2);
  c.GM_TEST = { skillUnlock: true };
  assert.equal(c.skills2Levels('bloodrage')[0], 2);
  c.GM_TEST.skillUnlock = false;
  assert.equal(c.skills2Levels('bloodrage')[0], 2);
  c.GAME_EDITION = 'full';
  assert.equal(c.skills2Levels('bloodrage')[0], 0);
  c.GAME_EDITION = undefined;
  assert.equal(c.skills2Levels('bloodrage')[0], 0);
  assert.equal(c.G.player.skills2.levels.bloodrage[0], 2);
});
