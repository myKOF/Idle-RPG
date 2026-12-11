'use strict';
/* 批次模擬的 seed 參數：--seeds=203661429（沒有逗號）曾被當成「跑兩億個 seed」，
   啟動兩秒就 heap OOM（invalid table size）。這裡鎖住解析規則與報錯行為。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const { resolveBatchSeeds, MAX_SEED_COUNT } = require('../scripts/sim/batch_seeds');

const ROOT = path.resolve(__dirname, '..');

test('--seeds=N 是張數，從 seedBase 起連號', () => {
  assert.deepEqual(resolveBatchSeeds({ seedsSpec: '3' }), [1, 2, 3]);
  assert.deepEqual(resolveBatchSeeds({ seedsSpec: '3', seedBase: 100 }), [100, 101, 102]);
  assert.deepEqual(resolveBatchSeeds({}), [1, 2, 3, 4, 5], '沒給就是 5 張');
});

test('逗號清單與 --seed 指定 seed，容許結尾逗號', () => {
  assert.deepEqual(resolveBatchSeeds({ seedsSpec: '203661428,203661429,203661430' }), [203661428, 203661429, 203661430]);
  assert.deepEqual(resolveBatchSeeds({ seedsSpec: '203661429,' }), [203661429]);
  assert.deepEqual(resolveBatchSeeds({ seedSpec: '203661429' }), [203661429]);
});

test('張數過大、非法值、兩個參數並用都直接報錯', () => {
  assert.throws(() => resolveBatchSeeds({ seedsSpec: '203661429' }), /--seed=203661429/);
  assert.throws(() => resolveBatchSeeds({ seedsSpec: String(MAX_SEED_COUNT + 1) }), /上限/);
  assert.doesNotThrow(() => resolveBatchSeeds({ seedsSpec: String(MAX_SEED_COUNT) }));
  assert.throws(() => resolveBatchSeeds({ seedsSpec: '0' }), /正整數/);
  assert.throws(() => resolveBatchSeeds({ seedsSpec: 'abc' }), /正整數/);
  assert.throws(() => resolveBatchSeeds({ seedsSpec: '7,x' }), /不是合法的 seed/);
  assert.throws(() => resolveBatchSeeds({ seedsSpec: '3', seedSpec: '7' }), /擇一/);
});

test('run_batch.js --seeds=203661429 立刻報錯退出，不再 OOM', () => {
  const r = spawnSync(process.execPath, [
    path.join(ROOT, 'scripts/run_batch.js'), '--hours=1', '--seeds=203661429',
    '--out=' + path.join(ROOT, 'sim_batch_should_not_exist')
  ], { cwd: ROOT, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /--seed=203661429/);
  assert.doesNotMatch(r.stderr, /heap out of memory/);
  assert.equal(require('fs').existsSync(path.join(ROOT, 'sim_batch_should_not_exist')), false);
});
