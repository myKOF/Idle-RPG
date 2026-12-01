const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine } = require('../scripts/sim/engine');
const protocol = require('../js/worker/protocol.js');

test('正式Worker十次合成只升選中階，回傳產量並保留單次與全部合成', () => {
  const e = createEngine({ seed: 20261201 }).boot(null), p = e.state().player;
  p.runes = { r01: 100, r03: 7 };
  let result = e.cmd('rune.composeAll', { runeId: 'r01', maxCount: 10 }).result;
  assert.equal(result.made, 10); assert.equal(result.err, null);
  assert.equal(p.runes.r01, 70); assert.equal(p.runes.r02, 10); assert.equal(p.runes.r03, 7);
  assert.equal(e.cmd('rune.compose', { runeId: 'r01' }).ok, true);
  assert.equal(p.runes.r01, 67); assert.equal(p.runes.r02, 11);
  result = e.cmd('rune.composeAll', { runeId: 'r01' }).result;
  assert.equal(result.made, 22); assert.equal(p.runes.r01, 1); assert.equal(p.runes.r02, 33);
});

test('十次合成遇到不足提前停止，完全不足或超過合成階數不扣料', () => {
  const e = createEngine({ seed: 20261201 }).boot(null), p = e.state().player;
  p.runes = { r01: 8, r21: 100 };
  let r = e.cmd('rune.composeAll', { runeId: 'r01', maxCount: 10 }).result;
  assert.equal(r.made, 2); assert.equal(r.err, null);
  assert.equal(p.runes.r01, 2); assert.equal(p.runes.r02, 2);
  r = e.cmd('rune.composeAll', { runeId: 'r01', maxCount: 10 }).result;
  assert.equal(r.made, 0); assert.ok(r.err); assert.equal(p.runes.r01, 2);
  r = e.cmd('rune.composeAll', { runeId: 'r21', maxCount: 10 }).result;
  assert.equal(r.made, 0); assert.ok(r.err); assert.equal(p.runes.r21, 100);
});

test('批次合成逐次套用遺物節省且保留成就通知，上限與參數型別受保護', () => {
  const e = createEngine({seed:20261201}).boot(null), c = e.ctx, p = e.state().player;
  const batch = args => e.cmd('rune.composeAll', args).result;
  p.runes = { r01: 30 };
  let rolls = 0, notes = 0;
  c.relicRoll = key => { assert.equal(key, 'runeComposeSave'); rolls++; return true; };
  c.achNoteRune = id => { assert.equal(id, 'r02'); notes++; };
  const r = batch({ runeId: 'r01', maxCount: 10 });
  assert.equal(r.made, 10); assert.equal(p.runes.r01, 10); assert.equal(p.runes.r02, 10);
  assert.equal(rolls, 10); assert.equal(notes, 10);
  p.runes = { r01: 100000 };
  assert.equal(batch({ runeId: 'r01', maxCount: 99999 }).made, 2500);
  assert.equal(protocol.validateCommand('rune.composeAll', { runeId: 'r01', maxCount: 10 }), null);
  assert.equal(typeof protocol.validateCommand('rune.composeAll', { runeId: 'r01', maxCount: '10' }), 'string');
});
