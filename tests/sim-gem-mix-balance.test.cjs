/* 寶石 mix 的比例平衡（scripts/sim/policy_interpreter.js unsocketOffPriority）。

   mix 只決定空孔先鑲哪一種，原本的拔換只換「不在分段裡」的寶石，所以哪一種先有庫存就先鑲滿，
   之後存到的其他種類永遠換不進去。實測 96 小時：黑曜石 19 顆、石榴石 0 顆，庫存有兩顆 9 級石榴石。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createPolicy } = require(path.join(__dirname, '..', 'scripts/sim/policy.js'));

function pol(mix) {
  return createPolicy({ name: 't', decideEveryGameSec: 1, needPanels: [], lists: {},
    rules: [{ id: 'uo', cmd: 'gem.unsocket', unsocketOffPriority: {
      equipment: 'panels.inv.equipment', gems: 'panels.gems.gems', replaceWith: 'gem.socket', maxPerDecision: 2,
      preferByLevel: [{ mix }] } }] });
}
function st(socketTypes, stock) {
  const eq = {};
  socketTypes.forEach((pair, i) => { eq['s' + i] = { id: 'it' + i, sockets: pair.map((t) => ({ type: t, level: 7 })) }; });
  const gems = {};
  for (const [t, n] of Object.entries(stock)) gems[t] = { 7: n };
  return { gameTimeSec: 10, view: {}, panels: { inv: { equipment: eq }, gems: { gems } } };
}
const swaps = (cmds) => cmds.filter((c) => c.name === 'gem.socket').map((c) => c.args.type);
const LATE = [['garnet'], ['onyx'], ['manastone']];

test('黑曜石鑲太多、石榴石有庫存：把多的黑曜石換成石榴石（每輪最多 2 顆）', () => {
  const cmds = pol(LATE).decide(st([['onyx', 'onyx'], ['onyx', 'onyx'], ['onyx', 'manastone']], { garnet: 3 }));
  assert.deepEqual(swaps(cmds), ['garnet', 'garnet']);
  assert.equal(cmds.filter((c) => c.name === 'gem.unsocket').length, 2);
});

test('比例已接近平均（差不超過 1）就不動', () => {
  const cmds = pol(LATE).decide(st([['onyx', 'onyx'], ['garnet', 'garnet'], ['manastone', 'manastone']], { garnet: 3, onyx: 3, manastone: 3 }));
  assert.deepEqual(swaps(cmds), []);
});

test('缺的那一種沒有庫存就不拆', () => {
  const cmds = pol(LATE).decide(st([['onyx', 'onyx'], ['onyx', 'onyx'], ['onyx', 'onyx']], {}));
  assert.deepEqual(swaps(cmds), []);
});

test('同一種在 mix 裡出現兩次＝佔兩份：紅寶石 4、黑曜石 2 是平衡的，不會把紅寶石換成紅寶石', () => {
  const cmds = pol([['ruby'], ['ruby'], ['onyx']]).decide(st([['ruby', 'ruby'], ['ruby', 'ruby'], ['onyx', 'onyx']], { ruby: 5, onyx: 5 }));
  assert.deepEqual(swaps(cmds), []);
});
