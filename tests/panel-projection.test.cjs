/* 面板投影（panelParams）：策略可以宣告「這一塊我不看，別建」。

   這個機制省的是**真錢**——背包清單要對每一件跑一次 itemScore（遍歷詞條、寶石、
   附魔），深局 300 件時單次 4.4 ms，而極限策略每 5 遊戲秒建一次面板。
   實測佔 headless 總 CPU 的 16%，而 ROI 策略一次都沒讀過它。

   代價是它會**靜靜壞掉**：宣告錯了不會報錯，只是規則永遠取不到值、永遠不觸發，
   報表上看起來只像「AI 就是不換裝」。所以這裡釘住三件事：

     1. 切掉 items 之後，其餘每一個欄位都必須一字不差——背包壓力閥（count / cap）、
        換裝門檻（equipmentScores / equipmentRarities）、附魔（books /
        equipmentEnchantInfo）全部靠它們，少一個就是另一種靜默失真。
     2. 不傳參數時行為完全不變，遊戲 UI 可單獨略過策略專用欄位。
     3. 宣告了不建、卻又有規則指到它時，策略必須**拒絕開跑**而不是安靜跑完。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEngine } = require('../scripts/sim/engine.js');
const { createPolicy } = require('../scripts/sim/policy.js');

const ROOT = path.resolve(__dirname, '..');
const SIM_DIR = path.join(ROOT, 'scripts', 'sim');

function bootedEngine() {
  const engine = createEngine({ seed: 4242 });
  engine.boot(null);
  /* 跑一段讓背包真的有東西——空背包的話這支測試會在兩邊都是空陣列的情況下通過。 */
  engine.stepSeconds(600);
  return engine;
}

test('inv 面板：items:false 只切掉清單，其餘欄位一字不差', () => {
  const engine = bootedEngine();
  const full = engine.panel('inv');
  const lean = engine.panel('inv', { items: false });

  assert.ok(full.items.length > 0, '前提：背包要有東西，否則這支測試證明不了任何事');
  /* 用長度而不是 deepEqual([])：面板是在 vm context 裡建的，那邊的 Array 是另一個
     realm 的原型，deepStrictEqual 會因為原型不同而失敗——與內容無關。 */
  assert.equal(lean.items.length, 0, 'items 應該被切掉');

  const keys = Object.keys(full).filter((k) => k !== 'items');
  assert.ok(keys.length >= 8, '欄位數不對，投影可能漏建了東西');
  for (const k of keys) {
    assert.deepEqual(lean[k], full[k], `欄位 ${k} 在切掉 items 之後必須完全相同`);
  }
  /* 背包壓力閥用的就是這兩個數字，切掉清單不能讓它們一起消失。 */
  assert.equal(lean.count, full.items.length, 'count 必須仍是真實件數');
  assert.ok(lean.cap > 0, 'cap 必須仍在');
});

test('inv 面板：不傳參數時保留策略所需的評分及可穿部位', () => {
  const engine = bootedEngine();
  const a = engine.panel('inv');
  const b = engine.panel('inv', undefined);
  const c = engine.panel('inv', {});
  assert.equal(a.items.length, b.items.length);
  assert.equal(a.items.length, c.items.length);
  assert.ok(a.items.length > 0);
  assert.ok(a.items.every(it => Number.isFinite(it.score) && Array.isArray(it.slots)));
});

test('inv 面板：UI 略過裝備評分與可穿部位，保留格線、選取與關鍵字資料', () => {
  const engine = bootedEngine();
  const { id } = engine.panel('inv').items[0];
  for (const params of [{ detailIds: [id] }, { full: true }]) {
    const full = engine.panel('inv', params);
    const lean = engine.panel('inv', { ...params, itemEvaluation: false });
    assert.ok(lean.details[id].affixes.length > 0);
    const plain = value => JSON.parse(JSON.stringify(value));
    const expected = plain(full);
    expected.items = expected.items.map(({ score, slots, ...cell }) => cell);
    assert.deepEqual(plain(lean), expected);
  }
});

test('哨兵：宣告不建卻又有規則指到它，策略必須拒絕開跑', () => {
  const roi = JSON.parse(fs.readFileSync(path.join(SIM_DIR, 'policy.extreme.roi.json'), 'utf8'));
  /* 對照組：現行策略必須載得起來 */
  assert.doesNotThrow(() => createPolicy(roi));

  const bad = JSON.parse(JSON.stringify(roi));
  bad.rules.push({ id: 'x', bestPerSlot: { items: 'panels.inv.items' } });
  assert.throws(() => createPolicy(bad), /panels\.inv\.items/,
    '指到被切掉的面板欄位時必須大聲失敗');

  /* 前綴也要抓到：panels.inv.items[0].id 這種更深的路徑同樣取不到值 */
  const deeper = JSON.parse(JSON.stringify(roi));
  deeper.rules.push({ id: 'y', args: { $path: 'panels.inv.items.0.id' } });
  assert.throws(() => createPolicy(deeper), /panels\.inv\.items/);
});

test('哨兵不得被說明文字誤觸（_依據 裡提到路徑是正常的）', () => {
  const p = {
    name: 'x', decideEveryGameSec: 5, needPanels: ['inv'],
    panelParams: { inv: { items: false, items_依據: '本策略不讀 panels.inv.items，所以不建' } },
    rules: []
  };
  assert.doesNotThrow(() => createPolicy(p),
    '散文提及不算使用——否則「寫了註解就開不了機」');
});

test('ROI 策略確實宣告了不建 inv.items，而且真的沒有規則在讀它', () => {
  const roi = JSON.parse(fs.readFileSync(path.join(SIM_DIR, 'policy.extreme.roi.json'), 'utf8'));
  assert.equal(roi.panelParams && roi.panelParams.inv && roi.panelParams.inv.items, false);
  const policy = createPolicy(roi);
  assert.ok(policy.needPanels.indexOf('inv') >= 0, 'inv 面板本身仍然要建（其餘欄位還在用）');
});

/* 每份策略都宣告不建的欄位（docs/SIM_HARNESS.md ⑦）。battle.field.monsters 是場上每隻怪的
   完整物件，觀測每秒深拷貝一次；七份策略都只讀單數的 field.monster。 */
const OMITTED_BY_ALL = ['battle.field.monsters'];

test('其餘策略沒有宣告，行為不變', () => {
  for (const f of fs.readdirSync(SIM_DIR).filter((x) => /^policy\..+\.json$/.test(x))) {
    if (f === 'policy.extreme.roi.json') continue;
    const p = createPolicy(JSON.parse(fs.readFileSync(path.join(SIM_DIR, f), 'utf8')));
    /* 這條要守的是「只有 ROI 策略宣告了不建 inv.items 這類欄位」：其餘策略的規則還在讀它們。
       OMITTED_BY_ALL 是刻意對全部策略宣告的，另外由下一支測試把關。
       panelParams 也被拿來傳參數給 harness 專用面板（例如 equipSets 的詞條權重），
       那不是省略欄位，不能因此被擋。 */
    const omitted = [];
    for (const panel of Object.keys(p.panelParams || {})) {
      const cfg = p.panelParams[panel];
      if (cfg && typeof cfg === 'object') for (const k of Object.keys(cfg)) if (cfg[k] === false) omitted.push(panel + '.' + k);
    }
    assert.deepEqual(omitted.filter((x) => OMITTED_BY_ALL.indexOf(x) < 0), [], `${f} 不應該宣告不建其他面板欄位`);
  }
});

test('每份策略都宣告不建 battle.field.monsters，而且讀它的規則會在載入時被擋下', () => {
  for (const f of fs.readdirSync(SIM_DIR).filter((x) => /^policy\..+\.json$/.test(x))) {
    const raw = JSON.parse(fs.readFileSync(path.join(SIM_DIR, f), 'utf8'));
    assert.equal(raw.panelParams && raw.panelParams.battle && raw.panelParams.battle['field.monsters'], false,
      `${f} 應宣告 panelParams.battle["field.monsters"] = false`);
    assert.doesNotThrow(() => createPolicy(raw), `${f} 宣告後仍須能載入（沒有規則在讀 field.monsters）`);
    const bad = JSON.parse(JSON.stringify(raw));
    bad.rules = (bad.rules || []).concat([{ id: 'reads-monsters', cmd: 'x.y', args: { m: { $path: 'panels.battle.field.monsters' } } }]);
    assert.throws(() => createPolicy(bad), /field\.monsters/, `${f}：有規則讀 field.monsters 時必須拒絕載入`);
  }
});
