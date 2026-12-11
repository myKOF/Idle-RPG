'use strict';
/* ============ 批次模擬的 seed 參數解析 ============

   --seeds 有兩種寫法：
     --seeds=5            → 「跑 5 個 seed」（從 seedBase 起連號）
     --seeds=7,11,13      → 指定這幾個 seed
   另有 --seed=203661429 → 只跑這一個 seed。

   ⚠️ 踩過的坑：--seeds=203661429 想跑「這一個 seed」，卻被當成「跑兩億個 seed」，
   Array.from({ length: 203661429 }) 啟動兩秒就把 heap 撐爆
   （FATAL ERROR: invalid table size），連輸出目錄都還沒建立，看起來像模擬器壞掉。
   所以數量寫法設上限，超過就直接報錯並指出正確寫法，不要默默照做。 */

/* 一次批次合理的最大張數。實際上 5～50 張就要跑好幾個小時，上千張已經不可能是本意。 */
const MAX_SEED_COUNT = 1000;

function parseSeedList(text) {
  const out = [];
  for (const raw of String(text).split(',')) {
    const s = raw.trim();
    if (!s) continue; // 容許結尾逗號（--seeds=203661429,）
    const n = Number(s);
    if (!Number.isInteger(n) || n < 0) throw new Error(`--seeds 裡的「${s}」不是合法的 seed（要非負整數）`);
    out.push(n);
  }
  if (!out.length) throw new Error('--seeds 沒有任何 seed');
  return out;
}

/* seedsSpec：--seeds 的原始字串（沒給就 undefined）；seedSpec：--seed 的原始字串；seedBase：連號起點。 */
function resolveBatchSeeds({ seedsSpec, seedSpec, seedBase = 1 } = {}) {
  if (seedSpec != null && seedsSpec != null) {
    throw new Error('--seed 與 --seeds 只能擇一：單一 seed 用 --seed=X，多個用 --seeds=a,b,c');
  }
  if (seedSpec != null) return parseSeedList(seedSpec);

  const spec = String(seedsSpec == null ? '5' : seedsSpec).trim();
  if (spec.includes(',')) return parseSeedList(spec);

  const count = Number(spec);
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`--seeds=${spec} 不是合法的張數（要正整數）；指定 seed 請寫 --seeds=a,b,c 或 --seed=X`);
  }
  if (count > MAX_SEED_COUNT) {
    throw new Error(
      `--seeds=${spec} 會被當成「跑 ${count} 個 seed」（上限 ${MAX_SEED_COUNT}）。` +
      `若要只跑 seed ${spec}，請寫 --seed=${spec} 或 --seeds=${spec},`
    );
  }
  const base = Math.max(1, Math.floor(Number(seedBase)) || 1);
  return Array.from({ length: count }, (_, i) => base + i);
}

module.exports = { resolveBatchSeeds, MAX_SEED_COUNT };
