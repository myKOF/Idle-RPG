const test = require('node:test');
const { readExpanded } = require('./helpers/str-expand.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

/* 符文頁（js/ui-runeword.js）：用最小 DOM 載入真正的 ui.js＋ui-runeword.js，
   餵 Worker 面板快照，檢查渲染內容、篩選、材料齊全旗標與指令送出。 */
function el(id) {
  const e = {
    id, style: {}, _attrs: {}, _html: '', _text: '', checked: false, listeners: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute(k, v) { this._attrs[k] = v; }, getAttribute(k) { return this._attrs[k] ?? null; },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    querySelectorAll() { return []; }, querySelector() { return null; }
  };
  Object.defineProperty(e, 'innerHTML', { get() { return this._html; }, set(v) { this._html = v; }, configurable: true });
  Object.defineProperty(e, 'textContent', { get() { return this._text; }, set(v) { this._text = v; } });
  return e;
}

/* opts.internal：模擬內測版（isInternalServer 為真，符文頁有「詳細說明」開關、預設全部攤開）；預設 true，
   讓既有的版面／篩選／材料齊全測試維持原樣。傳 false ＝正式版：沒有開關、沒成形過的符文真言一律問號。 */
function mount(opts) {
  const internal = !opts || opts.internal !== false;
  const els = {};
  ['tab-runes', 'rune-grid', 'rune-focus', 'rune-tier-filter', 'rune-slot-filter', 'rune-slot-choices', 'rune-slot-label', 'rune-slot-apply', 'rune-slot-all', 'rune-slot-none', 'runeword-list',
    'rune-total', 'rune-worn', 'rune-unlocked', 'rune-codex-count', 'rune-detail-toggle'].forEach((id) => { els[id] = el(id); });
  els['rune-detail-toggle'].hidden = true;
  const c = {
    console, Math: Object.create(Math), UI: { dirty: {} }, setTimeout() {}, clearTimeout() {},
    document: { addEventListener() {}, getElementById: (id) => els[id] || null, querySelectorAll() { return []; }, querySelector() { return null; } },
    blog() {}, flog() {}, GT: 0
  };
  let clock = 0, timerId = 0;
  const timers = new Map();
  c.setTimeout = (fn, delay) => { timers.set(++timerId, { fn, at: clock + delay }); return timerId; };
  c.clearTimeout = id => timers.delete(id);
  c.advance = ms => {
    const end = clock + ms;
    while (true) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      clock = next[1].at; timers.delete(next[0]); next[1].fn();
    }
    clock = end;
  };
  c.events = {}; c.document.events = {};
  c.addEventListener = (type, fn) => { c.events[type] = fn; };
  c.document.addEventListener = (type, fn) => { c.document.events[type] = fn; };
  c.window = c;
  const store = {};
  c.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  c.store = store;
  vm.createContext(c);
  ['worker/protocol.js', 'util.js', 'strings_data.js', 'strings.js', 'data.js', 'runeword_data.js', 'status.js', 'formula.js', 'item.js', 'runeword.js', 'ui.js', 'ui-runeword.js'].forEach((f) => {
    vm.runInContext(readExpanded(path.join(root, 'js', f)), c, { filename: 'js/' + f });
  });
  c.isInternalServer = () => internal;   // ui.js 的版本在 vm 裡讀不到 location，直接蓋掉
  c.UI.tab = 'runes';
  c.confirmHistory = [];
  c.showConfirmDialog = (msg, ok, opts) => {
    c.confirmHistory.push({ msg, opts });
    if (ok) ok();
  };
  c.els = els;
  const inputs = [];
  Object.defineProperty(els['rune-slot-choices'], 'innerHTML', {
    get() { return this._html; },
    set(v) {
      this._html = v;
      inputs.length = 0;
      for (const m of v.matchAll(/data-rune-slot="([^"]+)"/g)) {
        const input = el(m[1]);
        input.setAttribute('data-rune-slot', m[1]);
        inputs.push(input);
      }
    }, configurable: true
  });
  els['rune-slot-filter'].querySelectorAll = () => inputs;
  els['rune-slot-filter'].getBoundingClientRect = () => ({left:0});
  els['rune-slot-filter'].closest = () => ({getBoundingClientRect:()=>({left:0,right:900})});
  els['rune-slot-filter'].querySelector = () => ({style:{},getBoundingClientRect:()=>({width:260})});
  c.slotInputs = inputs;
  c.setPanels = (gems, equip) => {
    c.UI_WORKER_STATE.panels.gems = gems;
    c.UI_WORKER_STATE.panels.equip = equip || null;
  };
  c.sent = [];
  c.sendGemUiCommand = (name, args, ref, panels, ok) => { c.sent.push({ name, args: JSON.parse(JSON.stringify(args)) }); if (ok) ok(name === 'rune.dismantle' ? { id: 'r04', n: 2 } : null); };
  return c;
}

test('符文庫：33 格、持有量與選中符文的合成／拆解狀態', () => {
  const c = mount();
  c.setPanels({ gems: {}, fusedGems: [], runes: { r01: 7, r05: 1 } });
  c.renderRunes();
  const grid = c.els['rune-grid'].innerHTML;
  assert.equal((grid.match(/data-rune-pick=/g) || []).length, 33);
  assert.match(grid, /×7/);
  assert.equal(c.els['rune-total'].textContent, '8');
  // 預設選第 1 階：可合成（7 ≥ 3）、不可拆解；十次合成緊接單次右側，材料不足十次仍可操作。
  const focus = c.els['rune-focus'].innerHTML;
  assert.match(focus, /data-rune-act="compose">合成1次<\/button><button[^>]*data-rune-act="compose10">合成10</);
  assert.match(focus, /data-rune-act="composeAll"(?![^>]*disabled)>全部合成</);
  assert.match(focus, /data-rune-act="dismantle" disabled>拆解</);
  assert.match(focus, /用在這些符文真言/);
  // 選第 5 階（持有 1）：兩種合成皆停用、可拆解。
  c.selectRune('r05');
  const f5 = c.els['rune-focus'].innerHTML;
  assert.match(f5, /data-rune-act="compose" disabled>合成1次</);
  assert.match(f5, /data-rune-act="compose10" disabled>合成10</);
  assert.match(f5, /data-rune-act="dismantle"(?![^>]*disabled)>拆解</);
  // 符文庫詳情：寫法與真言一致用「基礎值 ×N」；下方是形容這顆符文的文字（不是每顆都一樣的制式說明）；拆解只寫獲得哪一顆
  c.selectRune('r04');
  const f4 = c.els['rune-focus'].innerHTML;
  assert.match(f4, /基礎值 ×0[.]3/);
  // 符文系統 V2：三個部位各一行（武器／防具／飾品），不再有「防具・飾品・副手」合併的一行
  assert.match(f4, /鑲在武器.*攻擊速度/);
  assert.match(f4, /鑲在防具.*閃避率/);
  assert.match(f4, /鑲在飾品.*敏捷/);
  assert.doesNotMatch(f4, /防具・飾品・副手/);
  assert.match(f4, /rx-flavor[^>]*>「風的聲息稍縱即逝，發出嘆息之悲鳴。」/);
  assert.doesNotMatch(f4, /rx-stat-note|與詞條同一套算法|只能降階頂替/);
  assert.match(f4, /拆解：可獲得 [0-9]+ 顆「霜痕」/);
});

test('符文庫：達階級上限時三個合成按鈕都停用並顯示掉落提示', () => {
  const c = mount();
  c.setPanels({ gems: {}, fusedGems: [], runes: { r19: 9, r20: 9 } });
  const buttons = id => Array.from(c.runeUiFocusHTML(c.uiGemsPanelSnapshot(), id)
    .matchAll(/<button[^>]+data-rune-act="([^"]+)"([^>]*)>/g));
  const actions = ['compose', 'compose10', 'composeAll'];
  for (const id of ['r20', 'r21']) {
    const all = buttons(id);
    assert.deepEqual(all.map(button => button[1]), [...actions, 'dismantle']);
    for (const [, , attrs] of all.slice(0, 3)) {
      assert.match(attrs, / disabled\b/);
      assert.match(attrs, / data-tip="20階以上符文無法合成，只能由怪物掉落"/);
    }
    assert.doesNotMatch(all[3][2], /data-tip/);
    assert.match(c.runeUiFocusHTML(c.uiGemsPanelSnapshot(), id), /只能靠擊殺與封魔塔掉落/);
  }
  assert.deepEqual(buttons('r19').slice(0, 3).map(button => button[2]), ['', '', '']);
  assert.deepEqual(buttons('r05').slice(0, 3).map(button => button[2]), [' disabled', ' disabled', ' disabled']);
});

test('圖鑑：全部配方、材料齊全旗標（含重複符文的數量需求）、穿戴中成形旗標', () => {
  const c = mount();
  c.setPanels({ gems: {}, fusedGems: [], runes: { r06: 1, r08: 1, r03: 1 } }, null);
  c.renderRunes();
  let list = c.els['runeword-list'].innerHTML;
  assert.equal((list.match(/class="rx-word[ "]/g) || []).length, c.RUNEWORDS.length);
  assert.match(list, /id="rxw-rw_viperkiss"[^>]*>/);
  const viper = list.slice(list.indexOf('id="rxw-rw_viperkiss"'), list.indexOf('id="rxw-rw_minorthunder"'));
  assert.match(viper, /材料齊全/);
  // 效果分色：創世紀的「全屬性傷害提升」（要求獨特以上）＝獨特色；傳奇特效＝傳說色；一行取代原本逐條列出的八種元素
  const gen = list.slice(list.indexOf('id="rxw-rw_genesis"'));
  const genEnd = gen.indexOf('rx-flavor');
  const genLines = genEnd > 0 ? gen.slice(0, genEnd) : gen;
  assert.equal((genLines.match(/全屬性傷害提升/g) || []).length, 1);
  assert.doesNotMatch(genLines, /火屬性傷害提升|冰屬性傷害提升/);
  assert.ok(genLines.includes('<li style="color:' + c.RARITIES[3].color + '">全屬性傷害提升'), '屬性行用詞條要求的稀有度色');
  assert.ok(genLines.includes('<li style="color:var(--ancient-affix-color, #fb923c)">傳奇特效【'), '傳奇特效用太古詞條深橘色');
  // 凜冬使者需要 2 顆霜痕（r03）；只有 1 顆 → 不算齊全
  const winter = list.slice(list.indexOf('id="rxw-rw_winterherald"'), list.indexOf('id="rxw-rw_bloodgulp"'));
  assert.doesNotMatch(winter, /材料齊全/);
  assert.match(winter, /×2/);
  // 穿戴中成形
  const item = { id: 'w', slot: 'weapon', weaponType: 'sword1h', rarity: 5, level: 100, sockets: [], runes: ['r06', 'r08', null, null], affixes: [] };
  c.setPanels({ gems: {}, fusedGems: [], runes: {} }, { equipment: { weapon: item }, sets: null });
  c.renderRunes();
  list = c.els['runeword-list'].innerHTML;
  assert.match(list, /穿戴中・已成形/);
  assert.equal(c.els['rune-worn'].textContent, '1');
});

test('圖鑑篩選：品質與裝備部位取交集，多部位為任一符合', () => {
  const c = mount();
  c.setPanels({ gems: {}, fusedGems: [], runes: { r06: 1, r08: 1 } });
  const st = c.runeUiState();
  st.tier = 4;
  c.renderRunes();
  let list = c.els['runeword-list'].innerHTML;
  assert.equal((list.match(/class="rx-word[ "]/g) || []).length, c.RUNEWORDS.filter((w) => w.tier === 4).length);
  st.tier = 0; st.slots = ['helmet', 'boots'];
  c.renderRunes();
  list = c.els['runeword-list'].innerHTML;
  const expected = c.RUNEWORDS.filter(w => c.rwItemMatches({slot:'helmet'}, w.bases) || c.rwItemMatches({slot:'boots'}, w.bases));
  assert.deepEqual([...list.matchAll(/id="rxw-([^"]+)"/g)].map(m=>m[1]), Array.from(expected, w=>w.id));
  assert.match(c.els['rune-codex-count'].textContent, new RegExp('顯示 ' + expected.length + ' / ' + c.RUNEWORDS.length));
  st.tier = 4;
  c.renderRunes();
  assert.deepEqual([...c.els['runeword-list'].innerHTML.matchAll(/id="rxw-([^"]+)"/g)].map(m=>m[1]), Array.from(expected.filter(w=>w.tier===4),w=>w.id));
});

test('按鈕送出對應的符文指令與二次確認彈窗邏輯', () => {
  const c = mount();
  c.setPanels({ gems: {}, fusedGems: [], runes: { r02: 5, r19: 1 } });
  c.selectRune('r02');
  // 1. 單次合成：直接送出，不彈窗
  c.runeUiAction('compose');
  assert.equal(c.confirmHistory.length, 0);
  // 2. 全部合成：彈出二次確認，載明合成數量、下一階名稱與消耗當前所有符文
  c.runeUiAction('composeAll');
  assert.equal(c.confirmHistory.length, 1);
  assert.match(c.confirmHistory[0].msg, /確定要全部合成嗎？/);
  assert.match(c.confirmHistory[0].msg, /將合成 1 個「霜痕」符文/);
  assert.match(c.confirmHistory[0].msg, /並且會消耗所有當前「餘燼」符文/);
  // 3. 低階（第 2 階，普通）拆解：直接送出，不彈窗
  c.runeUiAction('dismantle');
  assert.equal(c.confirmHistory.length, 1);
  // 4. 史詩/紫色符文（第 19 階驚蟄）：拆解彈出二次確認
  c.selectRune('r19');
  c.runeUiAction('dismantle');
  assert.equal(c.confirmHistory.length, 2);
  assert.match(c.confirmHistory[1].msg, /確定要拆解「驚蟄」符文嗎？/);
  assert.match(c.confirmHistory[1].msg, /此符文為史詩或以上品質/);

  // 指令都成功送出
  assert.deepEqual(c.sent.map((s) => s.name), ['rune.compose', 'rune.composeAll', 'rune.dismantle', 'rune.dismantle']);
  assert.deepEqual(c.sent[0].args, { runeId: 'r02' });
  assert.deepEqual(c.sent[1].args, { runeId: 'r02' });
  assert.deepEqual(c.sent[2].args, { runeId: 'r02' });
  assert.deepEqual(c.sent[3].args, { runeId: 'r19' });
});

function composePointer(c, act, extra) {
  const btn = el('compose-button');
  btn.setAttribute('data-rune-act', act);
  btn.closest = selector => selector === '[data-rune-act]' ? btn : null;
  return Object.assign({ target: btn, button: 0, pointerType: 'mouse', detail: 1, preventDefault() {} }, extra);
}

test('兩種合成左鍵長按每100ms一批，快照重繪保持且放開不追加click', () => {
  for (const act of ['compose', 'compose10']) {
    const c = mount();
    c.setPanels({ runes: { r01: 1000 } }); c.initRuneUi(); c.renderRunes();
    const e = composePointer(c, act), tab = c.els['tab-runes'];
    tab.listeners.pointerdown(e);
    assert.equal(c.sent.length, 1);
    c.advance(99); assert.equal(c.sent.length, 1);
    c.advance(1); assert.equal(c.sent.length, 2);
    c.setPanels({ runes: { r01: 900 } }); c.renderRunes();
    c.advance(900); assert.equal(c.sent.length, 11, '按下立即一批，其後每秒10批');
    assert.ok(c.sent.every(s => s.name === (act === 'compose' ? 'rune.compose' : 'rune.composeAll')));
    assert.ok(c.sent.every(s => s.args.maxCount === (act === 'compose' ? undefined : 10)));
    c.events.pointerup({button:0}); tab.listeners.click(e); c.advance(1000);
    assert.equal(c.sent.length, 11);
    tab.listeners.click(composePointer(c, act, {detail:0}));
    assert.equal(c.sent.length, 12, '鍵盤click仍可單次執行');
  }
});

test('長按只接受左鍵滑鼠；停用、觸控與右鍵不啟動，觸控click仍單次操作', () => {
  const c = mount(); c.setPanels({runes:{r01:30}}); c.initRuneUi();
  for (const extra of [{button:2}, {pointerType:'touch'}, {pointerType:'pen'}]) {
    c.els['tab-runes'].listeners.pointerdown(composePointer(c, 'compose10', extra));
    c.advance(1000); assert.equal(c.sent.length, 0);
  }
  const disabled = composePointer(c, 'compose'); disabled.target.disabled = true;
  c.els['tab-runes'].listeners.pointerdown(disabled); c.advance(500);
  assert.equal(c.sent.length, 0);
  c.els['tab-runes'].listeners.click(composePointer(c, 'compose10', {pointerType:'touch'}));
  assert.equal(c.sent.length, 1); assert.equal(c.sent[0].args.maxCount, 10);
});

test('長按在失焦、取消、離頁、切換工具／符文及材料耗盡停止', () => {
  const stops = [
    c => c.events.blur(), c => c.events.pointercancel(), c => c.events.pagehide(),
    c => { c.document.hidden = true; c.document.events.visibilitychange(); },
    c => { c.UI.tab = 'equip'; }, c => c.setRuneTool('codex'), c => c.selectRune('r02'),
    c => c.setPanels({runes:{r01:2}}), c => c.setPanels(null)
  ];
  for (const stop of stops) {
    const c = mount(); c.setPanels({runes:{r01:100}}); c.initRuneUi();
    c.els['tab-runes'].listeners.pointerdown(composePointer(c, 'compose10'));
    stop(c); c.advance(1000);
    assert.equal(c.sent.length, 1); assert.equal(c.RUNE_COMPOSE_HOLD, null);
  }
});

test('等待ACK略過重複批次，成功後恢復節拍，失敗清除長按且不自動重試', () => {
  const c = mount(); c.setPanels({runes:{r01:100}}); c.initRuneUi();
  const callbacks = [];
  c.sendGemUiCommand = (name, args, ref, panels, ok, fail) => { c.sent.push({name,args}); callbacks.push({ok,fail}); };
  c.els['tab-runes'].listeners.pointerdown(composePointer(c, 'compose10'));
  c.advance(500); assert.equal(c.sent.length, 1);
  callbacks[0].ok({made:10});
  c.UI_COMMAND_PENDING.byKey[c.nodePendingKey('rune:r01')] = {};
  c.advance(500); assert.equal(c.sent.length, 1, 'ACK後面板未到時仍跳過，不送重複指令或停止長按');
  delete c.UI_COMMAND_PENDING.byKey[c.nodePendingKey('rune:r01')];
  c.advance(100); assert.equal(c.sent.length, 2);
  callbacks[1].fail('offline'); c.advance(1000); assert.equal(c.sent.length, 2);
  assert.equal(c.RUNE_COMPOSE_HOLD, null); assert.equal(c.RUNE_COMPOSE_BUSY, false);
  c.els['tab-runes'].listeners.pointerdown(composePointer(c, 'compose'));
  c.events.pointerup({button:0}); callbacks[2].ok(null); c.advance(500);
  assert.equal(c.sent.length, 3, '放開後晚到ACK不重啟');
});

test('全部合成與史詩拆解：取消時不送出指令', () => {
  const c = mount();
  c.setPanels({ gems: {}, fusedGems: [], runes: { r02: 5, r20: 2 } });
  c.showConfirmDialog = (msg, ok) => { /* 玩家點擊取消，不呼叫 ok() */ };
  c.selectRune('r02');
  c.runeUiAction('composeAll');
  assert.equal(c.sent.length, 0, '全部合成取消後不送指令');
  c.selectRune('r20');
  c.runeUiAction('dismantle');
  assert.equal(c.sent.length, 0, '史詩符文拆解取消後不送指令');
});

test('index.html 與 ui.js 的接線：分頁、script／css、面板訂閱、socket 模式符文圖示', () => {
  const html = readExpanded(path.join(root, 'index.html'));
  assert.match(html, /data-tab="runes"/);
  assert.match(html, /<section id="tab-runes" class="tab"/);
  assert.match(html, /js\/runeword_data\.js\?v=/);
  assert.match(html, /js\/runeword\.js\?v=/);
  assert.match(html, /js\/ui-runeword\.js\?v=/);
  assert.match(html, /css\/runeword\.css\?v=/);
  // 載入順序：資料表要在 formula 之前（computeStats 會讀），ui-runeword 在 ui 之後
  assert.ok(html.indexOf('src="js/runeword_data.js?v=') < html.indexOf('src="js/formula.js?v='));
  assert.ok(html.indexOf('src="js/item.js?v=') < html.indexOf('src="js/runeword.js?v='));
  assert.ok(html.indexOf('src="js/ui.js?v=') < html.indexOf('src="js/ui-runeword.js?v='));
  const ui = readExpanded(path.join(root, 'js/ui.js'));
  assert.match(ui, /runes: \['gems', 'equip', 'header'\]/);
  assert.match(ui, /data-rune-socket/);
  assert.match(ui, /sendUiCommand\('rune\.socket'/);
  // 符文取代附魔的位置：裝備頁操作列是「符文」、不再有「附魔」按鈕；符文鑲嵌頁的鑲入與取下都走符文孔指令
  assert.match(ui, /data-act="toggle-rune"/);
  assert.doesNotMatch(ui, /data-act="toggle-enchant"/);
  assert.match(ui, /sendUiCommand\('rune\.erase'/);
  assert.match(ui, /data-act="engrave-rune"/);
  assert.match(ui, /equipRuneGridHTML/);
  assert.match(ui, /socketRuneToSelected/, '符文鑲嵌頁：選孔後點符文鑲進該孔（與寶石同一套選孔流程）');
  const worker = readExpanded(path.join(root, 'js/worker/sim.worker.js'));
  assert.match(worker, /runeword_data\.js\?v=/);
  assert.match(worker, /'\.\.\/runeword\.js\?v=/);
  assert.match(worker, /runes: p\.runes \|\| \{\}/);
});

/* ============ 符文真言隱藏（2026-10-07）：沒成形過的只顯示問號 ============ */
const wordBlock = (list, id, nextId) => list.slice(list.indexOf('id="rxw-' + id + '"'), list.indexOf('id="rxw-' + nextId + '"'));
const QUESTION8 = '？？？？？？？？';

test('正式版：圖鑑只留名稱／品質／孔數／適用裝備／風味，配方符文剩品質色外框、每條效果 8 個問號，沒有「材料齊全」', () => {
  const c = mount({ internal: false });
  c.setPanels({ gems: {}, fusedGems: [], runes: { r06: 1, r08: 1 }, runewordSeen: {} });
  c.renderRunes();
  const list = c.els['runeword-list'].innerHTML;
  const viper = wordBlock(list, 'rw_viperkiss', 'rw_minorthunder');
  assert.match(viper, /蛇吻/);
  assert.match(viper, /rx-badge">普通</);
  assert.match(viper, /需要 2 個符文孔/);
  assert.match(viper, /適用：單手劍、單手匕首、單手魔劍/);
  assert.match(viper, /rx-flavor/);
  // 配方：兩顆符文都只剩外框＋問號，沒有名稱、沒有字形、沒有可點的 data-rune-goto
  assert.equal((viper.match(/rx-chip is-unknown/g) || []).length, 2);
  assert.doesNotMatch(viper, /毒牙|暗影|data-rune-goto/);
  assert.match(viper, /--c:#4ade80/, '外框顏色＝符文自己的品質色帶（暗影是第 8 階→綠）');
  // 效果：蛇吻有 4 條（3 條屬性＋1 條觸發），每條都是 8 個問號，不得出現任何真正的數值描述
  assert.equal((viper.match(new RegExp('<li class="rx-unknown">' + QUESTION8 + '</li>', 'g')) || []).length, 4);
  assert.doesNotMatch(viper, /物理攻擊|毒屬性|機率/);
  // 就算材料齊全（持有毒牙＋暗影）也不能亮「材料齊全」，否則等於洩漏配方
  assert.doesNotMatch(list, /材料齊全/);
  assert.doesNotMatch(viper, /is-ready/);
});

test('正式版：沒有「詳細說明」開關，就算狀態被設成展開也一樣隱藏', () => {
  const c = mount({ internal: false });
  c.setPanels({ gems: {}, fusedGems: [], runes: {}, runewordSeen: {} });
  c.initRuneUi();
  c.renderRunes();
  assert.equal(c.els['rune-detail-toggle'].hidden, true, '按鈕維持 hidden');
  assert.equal(c.els['rune-detail-toggle'].listeners.click, undefined, '正式版連點擊都沒綁');
  c.runeUiState().detail = true;
  assert.equal(c.runeUiDetailOn(), false);
  c.renderRunes();
  assert.match(c.els['runeword-list'].innerHTML, /rx-unknown/);
  assert.equal(c.runeUiCanToggle(), false);
});

test('成形過一次（runewordSeen）才攤開：配方、效果與材料齊全旗標回來，沒成形過的仍是問號', () => {
  const c = mount({ internal: false });
  c.setPanels({ gems: {}, fusedGems: [], runes: { r06: 1, r08: 1 }, runewordSeen: { rw_viperkiss: 1 } });
  c.renderRunes();
  const list = c.els['runeword-list'].innerHTML;
  const viper = wordBlock(list, 'rw_viperkiss', 'rw_minorthunder');
  assert.match(viper, /毒牙/);
  assert.match(viper, /暗影/);
  assert.match(viper, /物理攻擊/);
  assert.match(viper, /材料齊全/);
  assert.doesNotMatch(viper, /rx-unknown|is-unknown/);
  const thunder = wordBlock(list, 'rw_minorthunder', 'rw_lightguard');
  assert.match(thunder, /rx-unknown/);
  assert.doesNotMatch(thunder, /雷屬性傷害提升/);
});

test('正式版：部位篩選不依材料或激活狀態，未知配方維持遮蔽', () => {
  const c = mount({ internal: false });
  c.setPanels({ gems: {}, fusedGems: [], runes: { r06: 1, r08: 1 }, runewordSeen: {} });
  const st = c.runeUiState();
  st.slots = ['chest'];
  c.renderRunes();
  const unknown = c.els['runeword-list'].innerHTML;
  const expected = c.RUNEWORDS.filter(w=>c.rwItemMatches({slot:'chest'}, w.bases));
  assert.equal((unknown.match(/class="rx-word[ "]/g) || []).length, expected.length);
  assert.match(unknown, /rx-unknown/);
  assert.doesNotMatch(unknown, /材料齊全|data-rune-goto/);
  c.setPanels({ gems: {}, fusedGems: [], runes: { r06: 1, r08: 1 }, runewordSeen: { rw_viperkiss: 1 } });
  c.renderRunes();
  assert.equal((c.els['runeword-list'].innerHTML.match(/class="rx-word[ "]/g) || []).length, expected.length);
});

test('符文庫：「用在這些符文真言」未激活的名稱換成問號（品質色、不可點）；已激活的照常可點', () => {
  const c = mount({ internal: false });
  c.setPanels({ gems: {}, fusedGems: [], runes: { r28: 2 }, runewordSeen: {} });
  c.selectRune('r28');   // 命運：用在 輪迴／時之沙／血月 等第 4 級真言
  let focus = c.els['rune-focus'].innerHTML;
  const uses = c.RUNEWORDS.filter((w) => w.runes.includes('r28'));
  assert.ok(uses.length >= 3);
  assert.match(focus, new RegExp('用在這些符文真言（' + uses.length + '）'));
  assert.equal((focus.match(/rx-use is-unknown/g) || []).length, uses.length);
  assert.doesNotMatch(focus, /data-word-goto/, '問號不能點進圖鑑');
  uses.forEach((w) => assert.doesNotMatch(focus, new RegExp(w.name)));
  assert.match(focus, /--c:#fb923c/, '第 4 級＝傳說，問號用傳說的橘色');
  assert.match(focus, /？？？/);
  // 其中一組激活後：那一組顯示名稱與品質、可點；其餘仍是問號
  c.setPanels({ gems: {}, fusedGems: [], runes: { r28: 2 }, runewordSeen: { rw_reincarnation: 1 } });
  c.renderRunes();
  focus = c.els['rune-focus'].innerHTML;
  assert.match(focus, /data-word-goto="rw_reincarnation"/);
  assert.match(focus, /輪迴<i>傳說<\/i>/);
  assert.equal((focus.match(/rx-use is-unknown/g) || []).length, uses.length - 1);
});

test('內測版：預設全部攤開；「詳細說明」開關可切換、記在 localStorage，關掉就和正式版一樣', () => {
  const c = mount({ internal: true });
  c.setPanels({ gems: {}, fusedGems: [], runes: {}, runewordSeen: {} });
  c.initRuneUi();
  c.renderRunes();
  const btn = c.els['rune-detail-toggle'];
  assert.equal(btn.hidden, false, '內測版顯示開關');
  assert.equal(btn.textContent, '詳細說明：開');
  assert.equal(btn.getAttribute('aria-pressed'), 'true');
  assert.doesNotMatch(c.els['runeword-list'].innerHTML, /rx-unknown/, '預設就是改版前的樣子');
  assert.match(c.els['runeword-list'].innerHTML, /物理攻擊/);
  btn.listeners.click();
  assert.equal(btn.textContent, '詳細說明：關');
  assert.equal(btn.getAttribute('aria-pressed'), 'false');
  assert.equal(c.store['idle-rpg.runeDetail.v1'], '0');
  const list = c.els['runeword-list'].innerHTML;
  assert.match(list, /rx-unknown/);
  assert.doesNotMatch(list, /rune-stone/, '關掉開關後連石頭圖也不能露出來');
  assert.equal(c.UI.dirty.equip, true, '裝備詳情的配方提示也要重畫');
  btn.listeners.click();
  assert.equal(c.store['idle-rpg.runeDetail.v1'], '1');
  assert.match(c.els['runeword-list'].innerHTML, /物理攻擊/);
});

test('內測版：重新載入後沿用上次的開關狀態', () => {
  const c = mount({ internal: true });
  c.store['idle-rpg.runeDetail.v1'] = '0';
  c.setPanels({ gems: {}, fusedGems: [], runes: {}, runewordSeen: {} });
  c.initRuneUi();
  c.renderRunes();
  assert.equal(c.els['rune-detail-toggle'].textContent, '詳細說明：關');
  assert.match(c.els['runeword-list'].innerHTML, /rx-unknown/);
});

test('裝備詳情沒有「再鑲入…即可成形」提示（不論是否激活、內測與否）；成形了就直接顯示名稱與效果', () => {
  const it = { id: 'w', slot: 'weapon', weaponType: 'sword1h', rarity: 5, level: 100, sockets: [], runes: ['r06', null, null, null], affixes: [] };
  const ext = mount({ internal: false });
  ext.setPanels({ gems: {}, fusedGems: [], runes: {}, runewordSeen: {} });
  assert.doesNotMatch(ext.itemRuneHTML(it), /再鑲入|即可成形|it-runeword-hint/);
  ext.setPanels({ gems: {}, fusedGems: [], runes: {}, runewordSeen: { rw_viperkiss: 1 } });
  assert.doesNotMatch(ext.itemRuneHTML(it), /再鑲入|即可成形/);
  const inn = mount({ internal: true });
  inn.setPanels({ gems: {}, fusedGems: [], runes: {}, runewordSeen: {} });
  assert.doesNotMatch(inn.itemRuneHTML(it), /再鑲入|即可成形/);
  // 成形了就直接顯示名稱與效果（那一刻就是激活）
  const formed = Object.assign({}, it, { runes: ['r06', 'r08', null, null] });
  const out = ext.itemRuneHTML(formed);
  assert.match(out, /符文真言【蛇吻】/);
  assert.doesNotMatch(out, /符文之語/);
});

test('品質沿用裝備品質：名稱與顏色讀 RARITIES（白普通／綠精良／紫史詩／橘傳說），圖鑑篩選鈕與卡片徽章同步', () => {
  const c = mount();
  assert.deepEqual(Array.from(c.RUNEWORD_TIER_NAMES), ['', '普通', '精良', '史詩', '傳說']);
  assert.deepEqual(Array.from(c.RUNEWORD_TIER_COLORS), ['', '#9aa5b1', '#4ade80', '#c084fc', '#fb923c']);
  [1, 2, 3, 4].forEach((t) => {
    const r = c.RARITIES[c.RUNEWORD_TIER_RARITY[t]];
    assert.equal(c.RUNEWORD_TIER_NAMES[t], r.name);
    assert.equal(c.RUNEWORD_TIER_COLORS[t], r.color);
  });
  c.setPanels({ gems: {}, fusedGems: [], runes: {}, runewordSeen: {} });
  c.renderRunes();
  const chips = c.els['rune-tier-filter'].innerHTML;
  ['全部', '普通', '精良', '史詩', '傳說'].forEach((n) => assert.match(chips, new RegExp('>' + n + '<')));
  assert.doesNotMatch(chips, /強力|極度特殊/);
});

test('用語：畫面與說明一律是「符文真言」，沒有殘留「符文之語」；頁面大標題只寫「符文」', () => {
  const html = readExpanded(path.join(root, 'index.html'));
  assert.match(html, /<h2 class="pg-title">符文<\/h2>/);
  assert.match(html, /data-rune-tool-btn="codex">符文真言圖鑑</);
  assert.match(html, /id="rune-detail-toggle"[^>]*hidden/);
  ['index.html', 'js/ui-runeword.js', 'js/item.js', 'js/runeword.js', 'js/runeword_data.js', 'js/ui.js', 'js/combat.js', 'js/tower.js',
    'css/runeword.css', 'GM_command.md', 'docs/RUNEWORD_DESIGN.md', 'config/CSV/Runes.csv'].forEach((f) => {
    assert.doesNotMatch(fs.readFileSync(path.join(root, f), 'utf8'), /符文之語/, f + ' 不得殘留舊名稱');
  });
  const c = mount();
  assert.doesNotMatch(c.runeUiHelpText(), /符文之語/);
  assert.match(c.runeUiHelpText(), /符文真言/);
});

test('接線：gems 面板帶 runewordSeen、協議版號與快取版號有帶', () => {
  const worker = readExpanded(path.join(root, 'js/worker/sim.worker.js'));
  assert.match(worker, /runewordSeen: p\.runewordSeen \|\| \{\}/);
  const proto = readExpanded(path.join(root, 'js/worker/protocol.js'));
  assert.match(proto, /WORKER_PROTOCOL_VERSION = \d+;/);
  const html = readExpanded(path.join(root, 'index.html'));
  assert.match(html, /js\/worker\/protocol\.js\?v=\d+/);
  assert.match(worker, /protocol\.js\?v=\d+/);
  assert.match(worker, /'\.\.\/runeword\.js\?v=[^']+'/);   // 只驗證有帶版號：確切字串每次改檔都會換，不釘
  assert.match(readExpanded(path.join(root, 'js/bridge.js')), /WORKER_ASSET_VERSION = '[^']+'/);
});

/* ============ 符文石圖（2026-10-07，images/runes）：每顆符文都有一張刻了字的石頭圖 ============ */
test('符文石圖檔：33 顆符文各一張 160×160 透明 PNG，runeStoneSrc 指到真的檔案，版本字尾可破快取', () => {
  const c = mount();
  assert.equal(c.RUNES.length, 33);
  c.RUNES.forEach((r) => {
    const src = c.runeStoneSrc(r.id);
    assert.match(src, new RegExp('^images/runes/stone-' + r.id + '\\.png\\?v=\\d+$'));
    const file = path.join(root, src.split('?')[0]);
    assert.ok(fs.existsSync(file), file + ' 不存在');
    const b = fs.readFileSync(file);
    assert.equal(b.slice(0, 8).toString('hex'), '89504e470d0a1a0a', r.id + ' 不是 PNG');
    assert.equal(b.readUInt32BE(16), 160, r.id + ' 寬度');
    assert.equal(b.readUInt32BE(20), 160, r.id + ' 高度');
    assert.equal(b[25], 6, r.id + ' 要有透明通道（RGBA）');
    assert.ok(b.length < 80 * 1024, r.id + ' 檔案過大：' + b.length);
  });
  assert.equal(fs.readdirSync(path.join(root, 'images', 'runes')).filter((f) => /\.png$/.test(f)).length, 33, '資料夾裡沒有多餘的圖');
});

test('runeStoneHTML：未知符文回空字串；有圖時帶 class 與 alt 空字串、不可拖曳', () => {
  const c = mount();
  assert.equal(c.runeStoneHTML('zz', 'rs-card'), '');
  const h = c.runeStoneHTML('r05', 'rs-chip');
  assert.match(h, /^<img class="rune-stone rs-chip" src="images\/runes\/stone-r05\.png\?v=\d+" alt="" draggable="false"/);
});

test('符文庫與圖鑑：格子、選中大圖、攤開的配方標籤用石頭圖；問號標籤與未激活的用途沒有任何圖', () => {
  const c = mount({ internal: false });
  c.setPanels({ gems: {}, fusedGems: [], runes: { r06: 1, r08: 1 }, runewordSeen: { rw_viperkiss: 1 } });
  c.renderRunes();
  const grid = c.els['rune-grid'].innerHTML;
  assert.equal((grid.match(/<img class="rune-stone rs-card"/g) || []).length, 33);
  assert.doesNotMatch(grid, /ᚠ|ᚢ/, '格子裡不再有 Unicode 字形');
  assert.match(grid, /stone-r01\.png/);
  assert.match(c.els['rune-focus'].innerHTML, /rx-focus-glyph"><img class="rune-stone rs-focus" src="images\/runes\/stone-r01\.png/);
  const list = c.els['runeword-list'].innerHTML;
  const viper = wordBlock(list, 'rw_viperkiss', 'rw_minorthunder');
  assert.equal((viper.match(/<img class="rune-stone rs-chip"/g) || []).length, 2, '蛇吻已激活：兩顆配方符文都是石頭圖');
  assert.match(viper, /stone-r06\.png/);
  assert.match(viper, /stone-r08\.png/);
  const thunder = wordBlock(list, 'rw_minorthunder', 'rw_lightguard');
  assert.doesNotMatch(thunder, /<img|stone-r/, '未激活的配方不得露出任何石頭圖（會洩漏是哪幾顆）');
  assert.match(thunder, /rx-chip is-unknown/);
  c.selectRune('r28');
  assert.doesNotMatch(c.els['rune-focus'].innerHTML.split('rx-uses')[1], /<img/, '未激活的用途不得有圖');
});

test('裝備詳情的符文孔、符文鑲嵌頁的符文格、背包角標都用石頭圖', () => {
  const c = mount();
  c.setPanels({ gems: {}, fusedGems: [], runes: { r13: 2, r25: 1 }, runewordSeen: {} });
  const it = { id: 'w', slot: 'weapon', weaponType: 'sword1h', rarity: 5, level: 100, sockets: [], runes: ['r13', 'r25', null, null], affixes: [] };
  const detail = c.itemRuneHTML(it);
  assert.equal((detail.match(/<img class="rune-stone rs-row"/g) || []).length, 2);
  assert.match(detail, /stone-r13\.png/);
  assert.match(detail, /stone-r25\.png/);
  const panel = c.equipRuneGridHTML(it, c.uiGemsPanelSnapshot());
  assert.equal((panel.match(/<img class="rune-stone rs-icon"/g) || []).length, 2, '只列出持有的符文');
  assert.match(panel, /data-rune-socket="r25"[^>]*>\s*<img/);
  const badge = c.itemRuneBadgeHTML(it);
  assert.match(badge, /<img class="rune-stone rs-badge" src="images\/runes\/stone-r13\.png/);
  assert.match(badge, /×2/);
});

test('符文石圖的接線：index.html 引用的 css／js 版號與快取、素材來源記錄', () => {
  const html = readExpanded(path.join(root, 'index.html'));
  assert.match(html, /css\/runeword\.css\?v=[\d.]+/);   // 版號只驗證存在（每次改檔都會 +1，不釘確切值）
  assert.match(html, /js\/ui-runeword\.js\?v=[\d.]+/);
  const css = fs.readFileSync(path.join(root, 'css/runeword.css'), 'utf8');
  ['rs-card', 'rs-focus', 'rs-chip', 'rs-row', 'rs-icon', 'rs-badge'].forEach((k) => assert.match(css, new RegExp('\\.' + k + '\\b'), '缺 ' + k + ' 的尺寸樣式'));
  assert.match(css, /\.rune-stone \{[^}]*pointer-events: none/);
  const data = readExpanded(path.join(root, 'js/runeword_data.js'));
  assert.match(data, /var RUNE_STONE_VER = \d+;/);
  assert.ok(fs.existsSync(path.join(root, 'tools/rune-stones/rune-stone-painter.js')), '產生器要隨專案保存');
});


test('永久解鎖數量：正式／內測同值，忽略未知ID與預覽開關，不受篩選影響', () => {
  for (const internal of [false,true]) {
    const c=mount({internal});
    const seen={rw_firstcry:1,rw_nightwatch:1,rw_viperkiss:1,rw_deleted:1,rw_frostwhisper:0};
    const snapshot={runes:{},runewordSeen:seen};
    c.setPanels(snapshot);
    c.initRuneUi();
    c.renderRunes();
    assert.equal(c.els['rune-unlocked'].textContent,'3/69');
    c.runeUiState().tier=4;
    c.runeUiState().slots=[];
    c.renderRunes();
    assert.equal(c.els['rune-unlocked'].textContent,'3/69');
    if(internal)c.els['rune-detail-toggle'].listeners.click();
    assert.equal(c.els['rune-unlocked'].textContent,'3/69');
    assert.equal(Object.keys(seen).length,5,'顯示不可寫入解鎖記錄');
    assert.equal(c.runeUiRevealed(snapshot,'rw_firstcry'),true,'塔解鎖與自行成形共用永久揭露');
    assert.match(c.runeUiHelpText(),/通關指定的封魔塔層數/);
  }
});


test('部位選單：12個獨立checkbox、確定才套用、未送出草稿不被快照重繪覆蓋', () => {
  const c=mount();
  c.setPanels({runes:{}}); c.initRuneUi(); c.renderRunes();
  assert.equal(c.slotInputs.length,12);
  assert.ok(c.slotInputs.every(i=>i.checked));
  assert.equal(c.slotInputs.filter(i=>i.id==='ring').length,1);
  assert.ok(!c.slotInputs.some(i=>i.id==='ring2'));
  const menu=c.els['rune-slot-filter'], apply=c.els['rune-slot-apply'];
  menu.open=true; menu.listeners.toggle();
  c.slotInputs.forEach(i=>i.checked=i.id==='helmet');
  const before=c.els['runeword-list'].innerHTML;
  c.renderRunes();
  assert.equal(c.els['runeword-list'].innerHTML,before);
  assert.equal(c.slotInputs.filter(i=>i.checked).length,1);
  apply.listeners.click();
  assert.deepEqual(Array.from(c.runeUiState().slots),['helmet']);
  assert.equal(menu.open,false);
  assert.ok(c.els['rune-slot-label'].textContent.includes('1/12'));
  menu.open=true; menu.listeners.toggle();
  c.slotInputs.forEach(i=>i.checked=false);
  menu.open=false; menu.open=true; menu.listeners.toggle();
  assert.equal(c.slotInputs.find(i=>i.id==='helmet').checked,true,'關閉未確定的草稿會還原');
  c.slotInputs.forEach(i=>i.checked=false); apply.listeners.click();
  assert.match(c.els['runeword-list'].innerHTML,/沒有符合/);
  assert.match(c.els['rune-codex-count'].textContent,/顯示 0/);
  assert.ok(c.els['rune-slot-label'].textContent.includes('0/12'));
});

test('部位匹配共用裝備規則：武器類型、副手雙持、防具、飾品與通用', () => {
  const c=mount();
  const fits=(bases,slot)=>c.runeUiWordMatchesSlots({bases},[slot]);
  assert.equal(fits(['offHand'],'weapon'),true,'原生可裝主副手的小刀可成形副手真言');
  assert.equal(fits(['offHand'],'weapon2'),true);
  assert.equal(fits(['shield'],'weapon2'),true);
  assert.equal(fits(['shield'],'weapon'),false);
  assert.equal(fits(['mainHand'],'weapon'),true);
  assert.equal(fits(['dagger1h'],'weapon2'),true);
  assert.equal(fits(['twoHand'],'weapon2'),true,'圖鑑包含可經雙持裝入的部位');
  assert.equal(fits(['sword1h'],'weapon2'),false);
  assert.equal(fits(['armor'],'wrist'),true);
  assert.equal(fits(['armor'],'ring'),false);
  assert.equal(fits(['jewelry'],'ring'),true);
  assert.equal(fits(['jewelry'],'amulet'),true);
  assert.equal(fits(['chest'],'helmet'),false);
  for(const slot of c.runeUiSlots()) assert.equal(fits(['any'],slot),true);
  assert.equal(c.runeUiWordMatchesSlots({bases:['any']},[]),false);
  for(const word of c.RUNEWORDS) assert.equal(c.runeUiWordMatchesSlots(word,c.runeUiSlots()),true,word.id+'全選時必須可見');
});

test('部位批次勾選：全選取／全取消與部分狀態同步，確定才套用且取消草稿可還原', () => {
  const c=mount();c.setPanels({runes:{}});c.initRuneUi();c.renderRunes();
  const menu=c.els['rune-slot-filter'],all=c.els['rune-slot-all'],none=c.els['rune-slot-none'];
  const change=target=>menu.listeners.change({target});
  menu.open=true;menu.listeners.toggle();
  assert.equal(all.checked,true);assert.equal(none.checked,false);
  const before=c.els['runeword-list'].innerHTML;
  none.checked=true;change(none);
  assert.ok(c.slotInputs.every(i=>!i.checked));assert.equal(all.checked,false);assert.equal(all.indeterminate,false);
  c.renderRunes();assert.equal(c.els['runeword-list'].innerHTML,before);
  assert.equal(c.runeUiState().slots.length,12);
  menu.open=false;menu.open=true;menu.listeners.toggle();
  assert.ok(c.slotInputs.every(i=>i.checked));assert.equal(all.checked,true);assert.equal(none.checked,false);
  c.slotInputs[0].checked=false;change(c.slotInputs[0]);
  assert.equal(all.checked,false);assert.equal(all.indeterminate,true);assert.equal(none.checked,false);
  all.checked=true;change(all);assert.ok(c.slotInputs.every(i=>i.checked));assert.equal(all.indeterminate,false);
  none.checked=true;change(none);c.els['rune-slot-apply'].listeners.click();
  assert.equal(c.runeUiState().slots.length,0);assert.match(c.els['rune-codex-count'].textContent,/顯示 0/);
  menu.open=true;menu.listeners.toggle();assert.equal(none.checked,true);
  all.checked=true;change(all);c.els['rune-slot-apply'].listeners.click();
  assert.equal(c.runeUiState().slots.length,12);assert.equal(c.els['runeword-list'].innerHTML,before);
});
