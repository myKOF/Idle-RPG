'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const {createEngine} = require('../scripts/sim/engine.js');
const tables = require('../tools/config_tables.cjs');
const root = path.resolve(__dirname, '..');
const ui = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
function source(name) {
  const start = ui.indexOf('function ' + name + '('), open = ui.indexOf('{', start);
  assert.ok(start >= 0, name);
  let depth = 0;
  for (let i = open; i < ui.length; i++) {
    if (ui[i] === '{') depth++;
    if (ui[i] === '}' && --depth === 0) return ui.slice(start, i + 1);
  }
  assert.fail(name);
}
function setup() {
  const e = createEngine({seed: 135}).boot(null), c = e.ctx;
  c.setCombatPaused(true); c.G.player.reincarnations = 5;
  c.forgeSetOperation('enchant'); c.SKILL_ICON_VER = '7';
  vm.runInContext(['skillIconGid','skillIconHTML','forgeEnchantGroups','forgeEnchantMenuHTML',
    'forgeEnchantTargetHTML','closeForgeEnchantMenu','closeTopmostModalOrOverlay'].map(source).join('\n'), c);
  const it = c.makeEquipment(500, {rarity: 10, slot: 'chest'});
  c.G.inventory.push(it); assert.equal(c.forgePlaceItem(it.id), null);
  return {e, c, it, f:c.G.forge};
}

test('最新Excel／CSV／執行分類一致，所有合法特效按關聯技能恰好出現一次', () => {
  const {c, it} = setup(), csv = tables.csvParse(fs.readFileSync(path.join(root,'config/CSV/Equipment_Affix.csv'),'utf8'));
  // Git checkout 依 .gitattributes 使用 LF；Excel 儲存格內換行可能是 CRLF。
  // 只統一換行表示，仍逐格核對所有文字、欄位及數值，不略過任何配置。
  const canonicalRows = rows => rows.map(row => row.map(value =>
    typeof value === 'string' ? value.replace(/\r\n/g, '\n') : value));
  assert.deepEqual(canonicalRows(csv), canonicalRows(tables.readXlsxRows(path.join(root,'config/Excel/Equipment_Affix.xlsx'))));
  const related = csv[0].indexOf('關聯技能');
  csv.filter(r => r[0] === '傳奇特效').forEach(r => assert.equal(c.PASSIVE_POOL[r[1]].relatedSkill || '', r[related] || '', r[1]));
  const groups = Array.from(c.forgeEnchantGroups(it)), pool = Array.from(c.passiveKeysForItem(it));
  const flat = groups.flatMap(g => Array.from(g.keys));
  assert.equal(new Set(flat).size, pool.length);
  assert.deepEqual(flat.sort(), pool.sort());
  groups.forEach(g => g.keys.forEach(key => assert.equal(c.PASSIVE_POOL[key].relatedSkill, g.id, key)));
  assert.ok(groups.find(g => g.id === 'knife').keys.includes('knifeChain'));
  assert.ok(groups.find(g => g.id === 'attack').keys.includes('sunder'));
});

test('效果類型不覆寫關聯技能分類，未知分類安全歸其他且不擴大合法池', () => {
  const {c, it} = setup();
  c.PASSIVE_POOL.knifeChain.type = 'defense';
  assert.ok(c.forgeEnchantGroups(it).find(g => g.id === 'knife').keys.includes('knifeChain'));
  c.PASSIVE_POOL.knifeChain.relatedSkill = 'unrecognized';
  assert.ok(c.forgeEnchantGroups(it).find(g => g.id === 'other').keys.includes('knifeChain'));
  const flat = c.forgeEnchantGroups(it).flatMap(g => g.keys);
  for (const key of Object.keys(c.LEGACY_LEGENDARY_DISABLED).concat(Object.keys(c.RUNEWORD_ONLY_LEGENDARY))) assert.ok(!flat.includes(key));
});

test('分類以原生details／summary展開，技能圖示與三張新圖存在，選定分類重開時展開', () => {
  const {c, f} = setup();
  let html = c.forgeEnchantMenuHTML(f, 0);
  assert.match(html, /data-enchant-category="knife"><summary>/);
  assert.match(html, /images\/skills\/knife\.png/);
  for (const id of ['attack','defense','other']) assert.ok(html.includes('images/skills/' + id + '.png'));
  assert.doesNotMatch(html, /<details[^>]* open/);
  f.enchantTargets = ['knifeChain']; html = c.forgeEnchantMenuHTML(f, 0);
  assert.match(html, /data-enchant-category="knife" open>/);
  assert.equal((html.match(/<details[^>]* open/g) || []).length, 1);
  assert.match(html, /forge-enchant-tree/);
});

test('兩目標跨分類仍禁止重覆，禁用只影響另一格已選特效', () => {
  const {c, f, it} = setup();
  it.imprint = {kind:'legendary', passive:{key:'knifeChain'}};
  f.enchantTargets = ['sunder','knifeChain'];
  const html = c.forgeEnchantMenuHTML(f, 1);
  assert.match(html, /data-enchant-choice="sunder" disabled/);
  assert.match(html, /class="forge-enchant-option active" data-enchant-choice="knifeChain">/);
  assert.doesNotMatch(html, /data-enchant-choice="knifeSplitter" disabled/);
});

test('真全域Esc處理先關原生特效dialog，第二次才打開遊戲選單，連按不重入', () => {
  const {c} = setup(); let menuOpened = 0, prevented = 0;
  const dialog = {open:true, close() {this.open = false;}};
  c.UI.forgeEnchantMenu = {index:0}; c.$id = id => id === 'forge-enchant-menu' ? dialog : null;
  c.document.querySelector = () => null; c.document.querySelectorAll = () => [];
  c.GameMenu = {handleEscape() {menuOpened++; return true;}};
  const match = ui.match(/window\.addEventListener\('keydown', function \(e\) \{([\s\S]*?)\n    \}\);/);
  assert.ok(match); vm.runInContext('function escapeEvent(e) {' + match[1] + '\n}', c);
  const event = extra => ({key:'Escape', preventDefault() {prevented++;}, stopPropagation() {}, ...extra});
  c.escapeEvent(event());
  assert.equal(dialog.open, false); assert.equal(c.UI.forgeEnchantMenu, null); assert.equal(menuOpened, 0);
  c.escapeEvent(event({repeat:true})); assert.equal(menuOpened, 0);
  c.escapeEvent(event()); assert.equal(menuOpened, 1); assert.equal(prevented, 2);
  assert.match(ui, /forge-enchant-menu'\)\.addEventListener\('cancel', function \(event\) \{ event\.preventDefault\(\); closeForgeEnchantMenu\(\)/);
});

test('新圖示與技能同為128PNG且構圖各異，橘框／名稱與減少動態樣式存在', () => {
  const hashes = new Set();
  for (const id of ['attack','defense','other']) {
    const png = fs.readFileSync(path.join(root, 'images/skills', id+'.png'));
    assert.equal(png.subarray(1,4).toString(), 'PNG');
    assert.equal(png.readUInt32BE(16), 128); assert.equal(png.readUInt32BE(20), 128);
    hashes.add(crypto.createHash('sha256').update(png).digest('hex'));
  }
  assert.equal(hashes.size, 3);
  const css = fs.readFileSync(path.join(root,'css/divine-forge.css'),'utf8');
  assert.match(css, /is-targeted[^}]*forge-enchant-target-glow/);
  assert.match(css, /forge-enchant-target-name[^}]*left:calc\(100% \+ 12px\)/);
  assert.match(css, /prefers-reduced-motion:reduce[^\n]*animation:none/);
});

test('原生特效dialog開啟時Enter保留分類操作，關閉後才回復迷你視窗快捷鍵', () => {
  const {c} = setup(); let opened = 0, prevented = 0, visible = true;
  c.miniShortcutEnabled = () => true; c.document.hasFocus = () => true;
  c.document.querySelectorAll = selector => {
    assert.ok(selector.includes('dialog[open]'));
    return visible ? [{getClientRects: () => [{}]}] : [];
  };
  c.MINI = {win:null}; c.openMiniWindow = () => {opened++;};
  vm.runInContext(source('handleMiniShortcut'), c);
  const event = {key:'Enter', target:{tagName:'SUMMARY'}, preventDefault() {prevented++;}};
  c.handleMiniShortcut(event); assert.equal(opened, 0); assert.equal(prevented, 0);
  visible = false; c.handleMiniShortcut(event); assert.equal(opened, 1); assert.equal(prevented, 1);
});
