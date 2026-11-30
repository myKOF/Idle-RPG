#!/usr/bin/env node
'use strict';
/* 符文取得難度探針（平衡校準用，不是測試）。

     node tools/rw_econ_probe.cjs [每小時擊殺數=3000] [掉寶加成倍率=2] [模擬次數=60]

   回答「湊齊每組符文真言的配方，大約要打幾小時」：
   - 掉落率直接讀 Zone_Stage_Drops 野外各區間的「符文掉落率」，在「配方最高階那顆符文最早能掉的區間」打；
   - 合成（composeCount 顆 → 下一階，到 composeMaxTier）與拆解降階頂替（1 顆高階 → 1 顆低一階）都算進去；
   - 每小時各階掉落數 ＝ 每小時擊殺 × 該區間該階掉落率 × 該地圖的獎勵倍率 × 掉寶加成倍率（用 Poisson 抽樣）。
   取得難度只由「最高階那顆符文」決定（階越高越稀有）；各級距的目標見 js/runeword_data.js 的 RUNE_SETTINGS 註解。
   這是估算：真實擊殺速度、掉寶加成與菁英倍率會不同，要整體校準就改 Zone_Stage_Drops 的符文掉落率。 */
const path = require('node:path');
const { loadRuneEnv } = require(path.join(__dirname, '..', 'tests', 'helpers', 'runeword-env.cjs'));

const KILLS_PER_HOUR = Number(process.argv[2] || 3000);
const LOOT_MULT = Number(process.argv[3] || 2);
const RUNS = Number(process.argv[4] || 60);

const c = loadRuneEnv({ noState: true });
const S = c.RUNE_SETTINGS, N = c.RUNES.length;
let seed = 12345;
c.Math.random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

/* 這組需求（各階要幾顆）能不能由持有的符文湊出：由高階往低階掃，
   多的往下一階頂替（拆解 1:1），缺的由下一階合成補（composeCount:1，且該階要能合成）。 */
function canMake(have, need) {
  let carry = 0, spare = 0;
  for (let t = N; t >= 1; t--) {
    const want = (need[t] || 0) + carry;
    const got = (have[t] || 0) + spare;
    if (got >= want) { spare = got - want; carry = 0; continue; }
    spare = 0;
    if (t === 1 || t - 1 >= S.composeMaxTier) return false;
    carry = (want - got) * S.composeCount;
  }
  return true;
}
/* 該階符文最早能掉的地方：照地圖順序、區間順序找第一個「該階掉落率 > 0」的區間，在那裡打。 */
function farmSpotFor(tier) {
  const keys = Object.keys(c.ZONES);
  for (const zone of keys) {
    for (const band of c.ZONE_STAGE_DROP_TABLE[zone]) {
      if ((band.materials.runeRates[tier - 1] || 0) > 0) return { zone, band, mult: c.ZONES[zone].rewardMult || 1 };
    }
  }
  return null;
}
function poisson(lambda) {   // 小 λ 用 Knuth，大 λ 用常態近似
  if (lambda > 30) { const u = Math.max(1e-12, c.Math.random()), v = c.Math.random(); return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v))); }
  const L = Math.exp(-lambda); let k = 0, p = 1;
  do { k++; p *= c.Math.random(); } while (p > L);
  return k - 1;
}
/* 每 0.1 小時抽一次各階掉落數，直到湊得出配方；回傳中位數小時。 */
function hoursNeeded(word, spot) {
  const need = {};
  word.runes.forEach((id) => { const t = c.RUNE_BY_ID[id].tier; need[t] = (need[t] || 0) + 1; });
  const step = 0.1, res = [];
  const lam = spot.band.materials.runeRates.map((r) => KILLS_PER_HOUR * step * (r / 100) * spot.mult * LOOT_MULT);
  for (let r = 0; r < RUNS; r++) {
    const have = []; let h = 0;
    while (h < 5e5) { h += step; lam.forEach((l, i) => { if (l > 0) have[i + 1] = (have[i + 1] || 0) + poisson(l); }); if (canMake(have, need)) break; }
    res.push(h);
  }
  res.sort((a, b) => a - b);
  return res[Math.floor(res.length / 2)];
}

const rows = [];
c.RUNEWORDS.forEach((w) => {
  const top = Math.max(...w.runes.map((id) => c.RUNE_BY_ID[id].tier));
  const spot = farmSpotFor(top);
  const hours = spot ? hoursNeeded(w, spot) : Infinity;
  rows.push({ tier: w.tier, name: w.name, tiers: w.runes.map((id) => c.RUNE_BY_ID[id].tier).join(','), top, zone: spot ? spot.zone + ' ' + spot.band.min + '~' + spot.band.max : '無處可掉', hours });
});
console.log(`每小時 ${KILLS_PER_HOUR} 次擊殺｜掉寶加成 ×${LOOT_MULT}｜符文掉落率讀 Zone_Stage_Drops 野外各區間｜合成 ${S.composeCount}→1｜${RUNS} 次模擬取中位數`);
for (const t of [1, 2, 3, 4]) {
  const list = rows.filter((r) => r.tier === t).sort((a, b) => a.hours - b.hours);
  console.log(`\n第 ${t} 級（${c.RUNEWORD_TIER_NAMES[t]}）`);
  list.forEach((r) => console.log(`  ${r.name.padEnd(6, '　')} 符文階 [${r.tiers.padEnd(11)}] 最高階 ${String(r.top).padStart(2)}（${r.zone}）≈ ${r.hours.toFixed(1).padStart(6)} 小時`));
  const h = list.map((r) => r.hours);
  console.log(`  → 最少 ${h[0].toFixed(1)}／中位 ${h[Math.floor(h.length / 2)].toFixed(1)}／最多 ${h[h.length - 1].toFixed(1)} 小時`);
}
