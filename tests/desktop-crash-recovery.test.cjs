'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { bindCrashRecovery } = require('../electron/crash-recovery.cjs');

function fake() {
  const wc = Object.assign(new EventEmitter(), { reloads: 0, isDestroyed: () => false, reload() { this.reloads++; } });
  const win = { webContents: wc, isDestroyed: () => false };
  const logs = [];
  let t = 0;
  bindCrashRecovery(win, (...a) => logs.push(a.join(' ')), { now: () => t, delayMs: 0 });
  return { wc, logs, setNow: v => { t = v; } };
}
const tick = () => new Promise(r => setTimeout(r, 5));

test('畫面行程崩潰後自動重載，正常結束不重載', async () => {
  const f = fake();
  f.wc.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 });
  await tick(); assert.equal(f.wc.reloads, 0);
  f.wc.emit('render-process-gone', {}, { reason: 'crashed', exitCode: -36861 });
  await tick(); assert.equal(f.wc.reloads, 1);
});

test('一分鐘內連續崩潰超過 3 次就不再重載，過了視窗後恢復', async () => {
  const f = fake();
  for (let i = 0; i < 5; i++) { f.wc.emit('render-process-gone', {}, { reason: 'oom', exitCode: 1 }); await tick(); }
  assert.equal(f.wc.reloads, 3);
  f.setNow(61000);
  f.wc.emit('render-process-gone', {}, { reason: 'oom', exitCode: 1 });
  await tick(); assert.equal(f.wc.reloads, 4);
});
