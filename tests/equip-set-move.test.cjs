/* item.equip 帶 setIndex（裝到指定那套）時，若這件正穿在使用中那套，要先拿下來——移動，不是複製。
   少了這段，同一件同時在兩套裡，存檔讀回來是兩個共用 id 的物件，之後一律回 ambiguous、永久磚掉。
   實測 96 小時模擬（seed 371734465）在第 73.7 小時以重複 id 中止：同一輪先把背包的手套穿到第 1 套，
   再以同一個 id 送「裝到第 3 套」。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const vm = require('vm');
const { createEngine } = require(path.join(__dirname, '..', 'scripts/sim/engine.js'));

function setup() {
  const e = createEngine({ seed: 7 });
  e.boot(null);
  e.stepSeconds(5);
  const c = e.ctx;
  /* 背包放一件手套 */
  const it = vm.runInContext(`(function () {
    var it = { id: 'glove-x', kind: 'equip', slot: 'gloves', rarity: 4, level: 50, name: 'g', affixes: [], sockets: [], upgrade: 0 };
    G.inventory.push(it);
    return it.id;
  })()`, c);
  return { e, c, id: it };
}
/* 回傳這個 id 出現在哪些地方。vm 裡建的陣列屬於另一個 realm，deepEqual 比不過，所以轉成 JSON 帶出來。 */
const where = (c, id) => JSON.parse(vm.runInContext(`(function (id) {
  var out = [];
  (G.equipmentSets || []).forEach(function (s, i) { for (var k in s) if (s[k] && s[k].id === id) out.push('set' + i + '.' + k); });
  G.inventory.forEach(function (it) { if (it && it.id === id) out.push('inv'); });
  return JSON.stringify(out);
})(${JSON.stringify(id)})`, c));

test('穿在使用中那套的裝備，裝到另一套＝移動：使用中那套空出來，不會兩套各一份', () => {
  const { e, c, id } = setup();
  const sets = vm.runInContext('(G.equipmentSets || []).length', c);
  assert.ok(sets >= 3, '遊戲應該有三套裝備欄');
  const r1 = e.cmd('item.equip', { itemId: id });
  assert.ok(!r1 || r1.ok !== false, '穿到使用中那套');
  assert.deepEqual(where(c, id), ['set0.gloves']);
  e.cmd('item.equip', { itemId: id, setIndex: 2 });
  assert.deepEqual(where(c, id), ['set2.gloves'], '只能在第 3 套，第 1 套要空出來');
  assert.equal(vm.runInContext('G.equipment.gloves', c), null);
});
