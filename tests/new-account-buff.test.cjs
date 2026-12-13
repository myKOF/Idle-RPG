'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createEngine, EPOCH_MS } = require('../scripts/sim/engine.js');
const { SCHEMAS, csvParse, readXlsxRows, evalLiteral, extractLiteral } = require('../tools/config_tables.cjs');
const root = path.resolve(__dirname, '..');
const plain = x => JSON.parse(JSON.stringify(x));
/* 天使餘輝持續秒數讀 Status 表（12-04 平衡調整由 7200 改為 14400）。 */
const DUR = evalLiteral(extractLiteral(fs.readFileSync(path.join(root, 'js/status.js'), 'utf8'), 'STATUS').literal).angelAfterglow.dur;
function boot(edition = 'full') { return createEngine({ seed: 120301, edition }).boot(null); }
function kill(c) {
  const m = { id: 501, name: 'fixture', hp: 0, maxHp: 100, gold: 100, xp: 200, level: 1, _stage: 1 };
  c.rollFieldDrops = () => [];
  c.specialGrantsOnKill = () => {};
  c.FIELD.monsters = [m];
  c.onFieldKill(m);
}
function offlineSetup(e, untilSeconds) {
  const c = e.ctx;
  c.G.player.angelAfterglowUntil = untilSeconds > 0 ? EPOCH_MS + untilSeconds * 1000 : 0;
  c.G.player.level = 300;
  c.G.player.loadout = [];
  c.markStatsDirty();
  c.G.stage.current = 1;
  c.rollFieldWaveRank = () => 'normal';
  c.rollFieldEnemyCount = () => 1;
  c.monsterStatsFor = () => ({ xp: 200, gold: 100, level: 1, elite: false, isBoss: false });
  c.ZONES.desert.rewardMult = 1;
  c.rollDropCount = () => 0;
  c.chance = () => false;
}

test('天使餘輝配置：Excel、CSV、JS往返與來源數值一致，其他狀態無金幣加成', () => {
  const rows = csvParse(fs.readFileSync(path.join(root, 'config/CSV/Status.csv'), 'utf8'));
  const xlsx = readXlsxRows(path.join(root, 'config/Excel/Status.xlsx'));
  assert.deepEqual(rows, xlsx);
  const src = fs.readFileSync(path.join(root, 'js/status.js'), 'utf8');
  const def = evalLiteral(extractLiteral(src, 'STATUS').literal);
  const rebuilt = SCHEMAS.Status.rebuild(rows.slice(1), rows[0]).STATUS;
  assert.deepEqual(evalLiteral(extractLiteral(rebuilt, 'STATUS').literal), def);
  assert.equal(def.angelAfterglow.name, '天使餘輝');
  assert.equal(def.angelAfterglow.val, 50);
  assert.equal(def.angelAfterglow.goldBonus, 100);
  assert.ok(def.angelAfterglow.dur > 0 && def.angelAfterglow.dur % 60 === 0, '持續秒數為整分鐘');
  assert.match(def.angelAfterglow.desc, /技能熟練經驗\+50%/);
  assert.equal(def.angelAfterglow.vfx, undefined);
  for (const [sid, d] of Object.entries(def)) if (sid !== 'angelAfterglow') assert.equal(d.goldBonus, undefined);
});

test('新帳號正式與Demo都自動獲得一次獎勵，Worker面板及狀態列同源', () => {
  for (const edition of ['full', 'demo']) {
    const e = boot(edition), c = e.ctx;
    assert.equal(c.G.player.angelAfterglowUntil, EPOCH_MS + DUR * 1000);
    const h = e.panel('header');
    assert.equal(h.stats.xpBonus, 50);
    assert.equal(h.stats.goldBonus, 100);
    const ent = plain(e.panel('battle').field.player);
    const entry = c.statusEntries(ent).find(x => x.sid === 'angelAfterglow');
    assert.equal(entry.remain, DUR);
    assert.equal(entry.dur, DUR);
    assert.equal(entry.name, '天使餘輝');
    assert.equal(entry.val, 0, '複合效果不顯示成單一百分比');
    assert.equal(c.activePlayerBuffs(ent).find(x => x.key === 'angelAfterglow').noVal, true);
    assert.equal(c.statusEntries({ maxHp: 100, buffs: {} }).some(x => x.sid === 'angelAfterglow'), false);
  }
});

test('新帳號真擊殺：經驗與熟練各加一次，金幣翻倍，Demo倍率各自乘入', () => {
  for (const edition of ['full', 'demo']) {
    const e = boot(edition), c = e.ctx;
    let xp, mastery;
    c.gainXp = n => { xp = n; };
    c.gainSkillMasteryXp = n => { mastery = n; };
    const gold = c.G.player.gold;
    kill(c);
    assert.equal(c.G.player.gold - gold, 200);
    assert.equal(xp, Math.round(300 * c.demoMult(c.DEMO_ENEMY_XP_MULT)));
    assert.equal(mastery, Math.round(300 * c.SKILL_MASTERY_XP_RATE / 100 * c.demoMult(c.DEMO_MASTERY_XP_MULT)));
  }
});

test('到期邊界：快取即時失效，GT加速／暫停不改實際倒數', () => {
  const e = boot(), c = e.ctx;
  let now = EPOCH_MS + DUR * 1000 - 1;
  c.Date.now = () => now;
  assert.equal(c.getStats().xpBonus, 50);
  c.GT = 100000;
  assert.ok(c.statusActive(c.FIELD.player, 'angelAfterglow'));
  assert.ok(c.statusEntries(c.FIELD.player).some(x => x.sid === 'angelAfterglow'));
  now++;
  c.angelAfterglowTick();
  assert.equal(c.getStats().xpBonus, 0);
  assert.equal(c.getStats().goldBonus, 0);
  assert.equal(c.statusActive(c.FIELD.player, 'angelAfterglow'), false);
  assert.equal(c.statusEntries(c.FIELD.player).some(x => x.sid === 'angelAfterglow'), false);
  let xp, mastery;
  c.gainXp = n => { xp = n; }; c.gainSkillMasteryXp = n => { mastery = n; };
  const gold = c.G.player.gold; kill(c);
  assert.equal(c.G.player.gold - gold, 100);
  assert.equal(xp, 200);
  assert.equal(mastery, Math.round(200 * c.SKILL_MASTERY_XP_RATE / 100));
});

test('存讀與舊檔：保留原到期時間，缺欄／無效值不補發，已過期不刷新', () => {
  const e = boot();
  for (const until of [EPOCH_MS + 900000, EPOCH_MS + 3600000, EPOCH_MS - 1, 0, undefined, 'invalid', Infinity]) {
    const save = JSON.parse(e.saveJson());
    if (until === undefined) delete save.player.angelAfterglowUntil;
    else save.player.angelAfterglowUntil = until;
    const c = createEngine({ seed: 120302 }).boot(save).ctx;
    const expected = Number.isFinite(until) && until > 0 ? until : 0;
    assert.equal(c.G.player.angelAfterglowUntil, expected);
    assert.equal(c.migrateSave(plain(c.G)).player.angelAfterglowUntil, expected);
    assert.equal(c.getStats().xpBonus, expected > EPOCH_MS ? 50 : 0);
  }
});

test('死亡重建、清除戰鬥狀態、切塔與轉生不重置帳號到期時間', () => {
  const e = boot(), c = e.ctx, until = c.G.player.angelAfterglowUntil;
  c.Date.now = () => EPOCH_MS + 120000;
  c.initFieldPlayer();
  c.cleanse(c.FIELD.player);
  assert.equal(c.angelAfterglowEntry(c.FIELD.player).remain, DUR - 120);
  const tower = c.newPlayerEntity(c.getStats());
  assert.equal(c.angelAfterglowEntry(tower).remain, DUR - 120);
  c.G.player.level = c.REINCARNATION_LEVEL;
  assert.equal(c.reincarnate(), null);
  assert.equal(c.G.player.reincarnations, 1);
  c.initFieldPlayer();
  assert.equal(c.G.player.angelAfterglowUntil, until);
  assert.equal(c.FIELD.player.angelAfterglowUntil, until);
});

test('離線真收益依每波完成時刻分段，跨到期不整段加成，熟練不重乘', () => {
  for (const [until, boosted] of [[0, 0], [28, 6], [30, 7], [60, 14], [120, 15]]) {
    const e = boot(), c = e.ctx; offlineSetup(e, until);
    let mastery; c.gainSkillMasteryXp = n => { mastery = n; };
    const gold = c.G.player.gold, xp = c.G.player.xp;
    const sum = e.offlineFor(60);
    assert.equal(sum.kills, 15);
    assert.equal(sum.gold, 1500 + boosted * 100);
    assert.equal(sum.xp, 3000 + boosted * 100);
    assert.equal(c.G.player.gold - gold, sum.gold);
    assert.equal(c.G.player.xp - xp, sum.xp);
    assert.equal(mastery, Math.round(sum.xp * c.SKILL_MASTERY_XP_RATE / 100));
  }
});

test('離線分批與同步結算相同；其他經驗與金幣加成相加、塔經驗沿同一入口', () => {
  const a = boot(), b = boot(); offlineSetup(a, 30); offlineSetup(b, 30);
  const expected = plain(a.offlineFor(60));
  let now = EPOCH_MS + 60000, summary;
  b.ctx.G.savedAt = EPOCH_MS; b.ctx.Date.now = () => now;
  b.ctx.setTimeout = fn => { fn(); return 1; };
  b.ctx.applyOfflineProgress({chunkSize: 2, done: x => { summary = x; }});
  assert.equal(summary.gold, expected.gold);
  assert.equal(summary.xp, expected.xp);
  const c = boot().ctx;
  c.G.equipment.helmet = { affixes: [{key: 'xpBonus', val: 20}, {key: 'goldBonus', val: 30}], sockets: [] };
  const raw = c.computeStats();
  c.G.player.angelAfterglowUntil = 0;
  const off = c.computeStats();
  assert.equal(raw.xpBonus - off.xpBonus, 50);
  assert.equal(raw.goldBonus - off.goldBonus, 100);
  assert.equal(raw.xpBonus, 70);
  assert.equal(raw.goldBonus, 130);
  c.G.equipment.helmet = null;
  c.G.player.angelAfterglowUntil = EPOCH_MS + 3600000;
  c.markStatsDirty();
  let xp, mastery; c.gainXp = n => { xp = n; }; c.gainSkillMasteryXp = n => { mastery = n; };
  c.grantTowerBossRewards(1, false, 200);
  assert.equal(xp, 300);
  assert.equal(mastery, Math.round(300 * c.SKILL_MASTERY_XP_RATE / 100));
});

test('主端與Worker載入同版狀態／屬性／玩家／戰鬥／存檔及Worker資源', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const worker = fs.readFileSync(path.join(root, 'js/worker/sim.worker.js'), 'utf8');
  for (const name of ['status', 'formula', 'player', 'combat', 'save']) {
    const main = html.match(new RegExp('js/' + name + '\\.js\\?v=([^"\\s]+)'));
    const sim = worker.match(new RegExp("\\.\\./" + name + "\\.js\\?v=([^'\\s]+)"));
    assert.equal(main[1], sim[1], name);   /* 版本字串會隨後續修改更新，只要求主端與 Worker 同版 */
  }
  const bridge = fs.readFileSync(path.join(root, 'js/bridge.js'), 'utf8');
  assert.equal(html.match(/js\/bridge\.js\?v=([^"\s]+)/)[1], bridge.match(/WORKER_ASSET_VERSION = '([^']+)'/)[1]);
});

test('Buff圖示與tooltip以實際時間倒數，戰鬥暫停／加速不改倒數，原技能計時保持', () => {
  const ui = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
  let now = EPOCH_MS;
  const c = vm.createContext({ Date: {now: () => now}, uiCountdownRemain: value => value - 7 });
  for (const name of ['uiBuffBadgeRemain', 'getAnchorRemainText']) {
    vm.runInContext(ui.match(new RegExp('function ' + name + '\\([^]*?\\n\\}'))[0], c);
  }
  const anchor = {getAttribute: key => ({'data-wall-until': EPOCH_MS + 7200000, 'data-snap-until': 99999, 'data-snap-gt': 0})[key]};
  assert.equal(c.getAnchorRemainText(anchor), '7200.0s');
  now += 1500;
  assert.equal(c.getAnchorRemainText(anchor), '7198.5s');
  now += 7198500;
  assert.equal(c.uiBuffBadgeRemain(anchor), 0);
  assert.equal(c.getAnchorRemainText(anchor), '');
  assert.equal(c.uiBuffBadgeRemain({getAttribute: key => ({'data-snap-until': 30, 'data-snap-gt': 10})[key]}), 13);
});

test('天使餘輝兩小時仍顯示有限倒數，持續到死亡的其他長時Buff保留無限符號', () => {
  const ui = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
  const c = vm.createContext({ Math, BUFF_REMAIN_INFINITE_SEC: 3600,
    activePlayerBuffs: () => [{key:'angelAfterglow',remain:7200,noVal:true},{key:'sgWarGodKill',remain:99999,noVal:true}],
    currentCombatPlayerEntity: () => ({}), buffTipEmoji: () => '', buffLabel: k => k, esc: String });
  for (const name of ['buffRemainHtml', 'buffTooltipDesc']) vm.runInContext(ui.match(new RegExp('function ' + name + '\\([^]*?\\n\\}'))[0],c);
  const html=c.buffTooltipDesc();
  assert.match(html,/angelAfterglow[^]*?7200s/);
  assert.match(html,/sgWarGodKill[^]*?∞/);
  assert.equal((html.match(/∞/g)||[]).length,1);
});
