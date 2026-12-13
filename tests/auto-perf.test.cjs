'use strict';
/* 自動降載（js/auto-perf.js）＋渲染器與按鈕的接線。
   判斷邏輯是純函式，直接用假時間驅動：每秒 fps 幀＝每 1000/fps ms 呼叫一次 frame()。 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const AutoPerf = require('../js/auto-perf.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/* 以固定 FPS 跑 secs 秒，回傳結束時的狀態與時間。 */
function drive(ap, t, fps, secs) {
  const step = 1000 / fps, end = t + secs * 1000;
  let on = ap.isActive();
  for (; t < end; t += step) on = ap.frame(t);
  return { t, on };
}

test('AP-1 流暢時不介入', () => {
  const ap = AutoPerf.create();
  const r = drive(ap, 1, 60, 30);
  assert.strictEqual(r.on, false);
});

test('AP-2 持續低於 30 FPS 三秒才進入；單一秒尖峰不觸發', () => {
  const ap = AutoPerf.create();
  let r = drive(ap, 1, 60, 5);
  r = drive(ap, r.t, 10, 1.5);                 // 一秒多的尖峰
  r = drive(ap, r.t, 60, 3);
  assert.strictEqual(r.on, false, '短暫掉幀不該觸發');
  r = drive(ap, r.t, 20, 4.5);
  assert.strictEqual(r.on, true, '連續 3 秒以上低於 30 要進入');
});

test('AP-3 進入後至少維持 15 秒，之後 FPS 回升才放回', () => {
  const ap = AutoPerf.create();
  let r = drive(ap, 1, 20, 5);
  assert.strictEqual(r.on, true);
  r = drive(ap, r.t, 60, 10);
  assert.strictEqual(r.on, true, '未滿維持時間不放回');
  r = drive(ap, r.t, 60, 8);
  assert.strictEqual(r.on, false, '滿 15 秒且最近 5 秒 ≥ 50 FPS 要放回');
});

test('AP-4 降載中 FPS 不夠高就不放回', () => {
  const ap = AutoPerf.create();
  let r = drive(ap, 1, 20, 5);
  r = drive(ap, r.t, 40, 60);
  assert.strictEqual(r.on, true);
});

test('AP-5 放回後很快又卡：下一次維持時間加倍，累積到上限；撐過觀察期後歸零', () => {
  const ap = AutoPerf.create();
  let r = drive(ap, 1, 20, 5);
  assert.strictEqual(ap.state().holdSecs, 15);
  r = drive(ap, r.t, 60, 25);                  // 放回
  assert.strictEqual(r.on, false);
  r = drive(ap, r.t, 20, 5);                   // 30 秒內又卡
  assert.strictEqual(r.on, true);
  assert.strictEqual(ap.state().holdSecs, 30);
  r = drive(ap, r.t, 60, 25);
  assert.strictEqual(r.on, true, '加倍後 25 秒還不能放回');
  r = drive(ap, r.t, 60, 10);
  assert.strictEqual(r.on, false);
  for (let i = 0; i < 10; i++) {               // 反覆放回又卡：不超過上限
    r = drive(ap, r.t, 20, 5);
    r = drive(ap, r.t, 60, ap.state().holdSecs + 10);
  }
  assert.strictEqual(ap.state().holdSecs, AutoPerf.DEFAULTS.maxHoldSecs);
  r = drive(ap, r.t, 60, 40);                  // 放回後撐過 30 秒
  assert.strictEqual(r.on, false);
  r = drive(ap, r.t, 20, 5);
  assert.strictEqual(ap.state().holdSecs, 15, '撐過觀察期後退避歸零');
});

test('AP-6 長停頓（分頁切走、暫停）不算掉幀', () => {
  const ap = AutoPerf.create();
  let t = 1;
  for (let i = 0; i < 10; i++) { ap.frame(t); t += 2000; }   // 每兩秒才一幀
  assert.strictEqual(ap.isActive(), false);
  drive(ap, t, 60, 3);
  assert.strictEqual(ap.isActive(), false);
});

test('AP-7 reset 回到未降載、退避歸零', () => {
  const ap = AutoPerf.create();
  let r = drive(ap, 1, 20, 5);
  r = drive(ap, r.t, 60, 25);
  r = drive(ap, r.t, 20, 5);
  assert.strictEqual(ap.state().holdSecs, 30);
  ap.reset();
  assert.strictEqual(ap.isActive(), false);
  assert.strictEqual(ap.state().holdSecs, 15);
});

test('AP-8 渲染器接線：每幀呼叫、玩家設定優先、可用網址關閉、對外報告狀態', () => {
  const src = read('js/battle-renderer.js');
  const tick = src.slice(src.indexOf('function tickWorld('), src.indexOf('function tickWorld(') + 400);
  assert.match(tick, /tickAutoPerf\(\)/, 'tickWorld 每幀要呼叫自動降載');
  const fn = src.slice(src.indexOf('function tickAutoPerf('), src.indexOf('function applyPerfMode('));
  assert.match(fn, /userPerfMode/, '玩家自己開了效能模式就不介入');
  assert.match(fn, /documentHidden\(\)/, '背景分頁不量');
  const set = src.slice(src.indexOf('function setPerfMode('), src.indexOf('function tickAutoPerf('));
  assert.match(set, /autoPerf\.reset\(\)/, '玩家切換後重新觀察');
  assert.match(src, /autoperf=0/, '要能用網址關掉（量測對照）');
  assert.match(src, /autoPerfActive:\s*function/);
});

test('AP-9 頁面載入順序：auto-perf.js 在 battle-renderer.js 之前', () => {
  const html = read('index.html');
  const a = html.indexOf('js/auto-perf.js'), b = html.indexOf('js/battle-renderer.js?');
  assert.ok(a > 0 && b > a);
});

test('AP-10 按鈕：自動降載中顯示 .is-auto 與專屬提示，且不閃爍催促', () => {
  const ui = read('js/ui.js');
  const upd = ui.slice(ui.indexOf('function updatePerfToggleButton('), ui.indexOf('function applyPerfMode('));
  assert.match(upd, /is-auto/);
  assert.match(upd, /STR\(2666\)/);
  assert.match(upd, /STR\(2667\)/);
  const hint = ui.slice(ui.indexOf('function perfHintTick('), ui.indexOf('function initPerfHint('));
  assert.match(hint, /!UI_PERF_MODE && !auto &&/, '自動降載中不閃爍提示');
  assert.match(read('css/style.css'), /#btn-toggle-perf\.is-auto:not\(\.is-on\)/);
});
