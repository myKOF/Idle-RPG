const test = require('node:test');
const assert = require('node:assert/strict');
const { loadRuneEnv } = require('./helpers/runeword-env.cjs');

/* 符文真言資料表的完整性：拼字、引用、強度分級與可達性。
   這些都是「資料表打錯一個字就靜默失效」的類型，所以逐項釘死。 */
const c = loadRuneEnv({ noState: true });
const RUNES = c.RUNES, WORDS = c.RUNEWORDS;

test('符文 33 種，id 連號、階數遞增，兩側屬性都是合法且未鎖定的詞條', () => {
  assert.equal(RUNES.length, 33);
  RUNES.forEach((r, i) => {
    assert.equal(r.id, 'r' + String(i + 1).padStart(2, '0'));
    assert.equal(r.tier, i + 1);
    assert.ok(r.name && r.glyph && r.color, r.id + ' 缺名稱／字形／顏色');
    ['w', 'a'].forEach((side) => {
      const [key, mult] = r[side];
      assert.ok(c.AFFIX_POOL[key], `${r.id}.${side} 詞條 ${key} 不存在`);
      assert.ok(!c.affixIsAllLocked(key), `${r.id}.${side} 詞條 ${key} 已被鎖定（all_lock）`);
      assert.ok(mult > 0, `${r.id}.${side} mult 必須為正`);
    });
  });
  assert.equal(new Set(RUNES.map((r) => r.name)).size, 33, '符文名稱不得重複');
  assert.equal(new Set(RUNES.map((r) => r.glyph)).size, 33, '符文字形不得重複');
});

test('符文真言至少 40 組，前三級數量接近、傳說級不少於主技能數，id／名稱／配方都唯一', () => {
  assert.ok(WORDS.length >= 40, '至少 40 組，實際 ' + WORDS.length);
  const byTier = [0, 0, 0, 0, 0];
  WORDS.forEach((w) => { byTier[w.tier]++; });
  for (let t = 1; t <= 4; t++) assert.ok(byTier[t] >= 10, `第 ${t} 級只有 ${byTier[t]} 組`);
  // 2 孔的真言只能放第 1 級（符文數範圍 2～3），為了每個裝備部位都有 2 孔真言而補的第 1 級組數，讓差距放寬到 4
  const spread = Math.max(...byTier.slice(1, 4)) - Math.min(...byTier.slice(1, 4));
  assert.ok(spread <= 4, '前三級數量應大約平均：' + byTier.slice(1, 4).join('/'));
  // 傳說級（第 4 級）每個主技能至少要有一組帶它的傳奇特效，所以數量不得少於主技能數（23）
  assert.ok(byTier[4] >= Object.keys(c.SKILLS2).length, `傳說級 ${byTier[4]} 組，少於主技能數 ${Object.keys(c.SKILLS2).length}`);
  assert.equal(new Set(WORDS.map((w) => w.id)).size, WORDS.length);
  assert.equal(new Set(WORDS.map((w) => w.name)).size, WORDS.length);
  assert.equal(new Set(WORDS.map((w) => w.runes.join(','))).size, WORDS.length, '配方（符文序列）不得重複');
});

test('每組的符文數與強度級距相稱、不超過符文孔上限，且所有符文 id 存在', () => {
  const range = { 1: [2, 3], 2: [3, 4], 3: [3, 4], 4: [3, 5] };
  WORDS.forEach((w) => {
    assert.ok(w.runes.length <= c.RUNE_SETTINGS.maxSlots, `${w.id} 的符文數 ${w.runes.length} 超過符文孔上限 ${c.RUNE_SETTINGS.maxSlots}`);
    const [lo, hi] = range[w.tier];
    assert.ok(w.runes.length >= lo && w.runes.length <= hi, `${w.id}（第 ${w.tier} 級）符文數 ${w.runes.length} 不在 ${lo}~${hi}`);
    w.runes.forEach((id) => assert.ok(c.RUNE_BY_ID[id], `${w.id} 引用不存在的符文 ${id}`));
  });
});

test('符文數分佈：2／3／4 顆各有足夠數量，3 顆不少於 4 顆，5 顆只給雙手武器且都是傳說級', () => {
  const n = {};
  WORDS.forEach((w) => { n[w.runes.length] = (n[w.runes.length] || 0) + 1; });
  [2, 3, 4].forEach((k) => assert.ok(n[k] >= 10, `${k} 顆的真言只有 ${n[k] || 0} 組：` + JSON.stringify(n)));
  assert.ok(n[3] >= n[4], '3 顆的數量應不少於 4 顆：' + JSON.stringify(n));
  Object.keys(n).forEach((k) => assert.ok(n[k] / WORDS.length <= 0.55, `${k} 顆佔了 ${Math.round(100 * n[k] / WORDS.length)}%：` + JSON.stringify(n)));
  assert.ok(n[5] >= 6, '至少 6 組 5 顆符文的真言（為雙手武器之後最多 5 孔預留）');
  WORDS.filter((w) => w.runes.length === 5).forEach((w) => {
    assert.equal(w.tier, 4, w.id + ' 5 顆符文的真言應為傳說級');
    assert.ok(c.rwWordTwoHandOnly(w), w.id + ' 5 顆符文的真言只能用在雙手武器');
  });
});

test('傳說級（第 4 級）每組至少帶一個傳奇特效；符文真言專屬的 15 個不重複借用，技能傳奇每個主技能最多被 2 組借用', () => {
  const groups = Object.keys(c.SKILLS2);
  const used = {};
  groups.forEach((g) => { used[g] = []; });
  const owners = {};
  WORDS.filter((w) => w.tier === 4).forEach((w) => {
    assert.ok((w.legend || []).length >= 1, w.id + '（傳說級）沒有傳奇特效');
  });
  WORDS.forEach((w) => {
    (w.legend || []).forEach((k) => {
      const p = c.PASSIVE_POOL[k];
      assert.ok(p && p.legendary, w.id + ' 借用不存在的傳奇特效 ' + k);
      if (c.RUNEWORD_ONLY_LEGENDARY[k]) {
        assert.ok(!owners[k], k + ' 符文真言專屬，只能被 1 組真言借用：' + owners[k] + '、' + w.id);
        owners[k] = w.id;
      } else if (p.relatedSkill && used[p.relatedSkill]) {
        used[p.relatedSkill].push(w.id);
      }
    });
    assert.ok((w.legend || []).length <= 1, w.id + ' 只帶 1 個傳奇特效');
  });
  assert.equal(Object.keys(owners).length, Object.keys(c.RUNEWORD_ONLY_LEGENDARY).length, '15 個專屬特效都有符文真言借用');
  groups.forEach((g) => {
    assert.ok(used[g].length <= 2, `主技能 ${g} 被 ${used[g].length} 組真言借用，不夠平均：` + used[g].join('、'));
  });
});

test('越強的符文真言越難做：配方最高階符文落在各級距的區間，且級距間平均階數遞增', () => {
  /* 取得難度只由「最高階那顆符文」決定（階越高越稀有，見 RUNE_SETTINGS.drop／rollRuneTier）。
     區間是設計目標（docs/RUNEWORD_DESIGN.md 的取得難度表）：第 1 級 ≤10、第 2 級 11～16、第 3 級 17～23、第 4 級 24～33。 */
  const band = { 1: [1, 10], 2: [11, 16], 3: [17, 23], 4: [24, 33] };
  const top = (w) => Math.max(...w.runes.map((id) => c.RUNE_BY_ID[id].tier));
  WORDS.forEach((w) => {
    const [lo, hi] = band[w.tier];
    assert.ok(top(w) >= lo && top(w) <= hi, `${w.id}（第 ${w.tier} 級）最高階 ${top(w)} 不在 ${lo}~${hi}`);
  });
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const avgTop = (t) => mean(WORDS.filter((w) => w.tier === t).map(top));
  assert.ok(avgTop(1) < avgTop(2) && avgTop(2) < avgTop(3) && avgTop(3) < avgTop(4));
  // 第 4 級要真的爬到終局：至少有一組用到第 33 階，且最高階不全擠在同一格
  assert.ok(WORDS.some((w) => top(w) === 33));
  assert.ok(new Set(WORDS.filter((w) => w.tier === 4).map(top)).size >= 6, '第 4 級最高階應分散成階梯');
});

test('裝備類型標記只能是已知標記、欄位類型或武器類型', () => {
  const slots = new Set(['weapon', 'helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet']);
  WORDS.forEach((w) => {
    assert.ok(Array.isArray(w.bases) && w.bases.length, w.id + ' 缺 bases');
    w.bases.forEach((b) => {
      const ok = c.RW_BASE_TOKENS.includes(b) || slots.has(b) || !!c.WEAPON_TYPES[b];
      assert.ok(ok, `${w.id} 的 bases 含未知標記 ${b}`);
    });
  });
});

test('stats／passives／legend／fx／procs 只用已實作的詞彙', () => {
  const passiveKeys = new Set(c.RW_PASSIVE_KEYS);
  WORDS.forEach((w) => {
    (w.stats || []).forEach(([key, mult]) => {
      // 符文專用的合成屬性（RW_STAT_ALIASES，例：全屬性傷害提升）：它背後的每一條詞條都要存在
      const al = c.RW_STAT_ALIASES[key];
      (al ? al.keys : [key]).forEach((k) => assert.ok(c.AFFIX_POOL[k], `${w.id} stats 詞條 ${k} 不存在`));
      assert.ok(!c.affixIsAllLocked(al ? al.like : key), `${w.id} stats 詞條 ${key} 已被鎖定`);
      assert.equal(typeof mult, 'number');
    });
    Object.keys(w.passives || {}).forEach((k) => assert.ok(passiveKeys.has(k), `${w.id} 未知被動 ${k}`));
    (w.legend || []).forEach((k) => assert.ok(c.PASSIVE_POOL[k] && c.PASSIVE_POOL[k].legendary, `${w.id} 借用不存在的傳奇特效 ${k}`));
    Object.keys(w.fx || {}).forEach((k) => assert.ok(c.RW_FX_KEYS.includes(k), `${w.id} 未知 fx 鍵 ${k}`));
    (w.procs || []).forEach((p) => {
      assert.ok(c.RW_PROC_TRIGGERS.includes(p.on), `${w.id} 未知觸發 ${p.on}`);
      if (p.on === 'tick') assert.ok(p.every > 0, `${w.id} tick 缺 every`);
      if (p.on === 'lowhp') assert.ok(p.below > 0, `${w.id} lowhp 缺 below`);
      assert.ok(Array.isArray(p.acts) && p.acts.length, `${w.id} 觸發沒有動作`);
      p.acts.forEach((a) => {
        assert.ok(c.RW_ACTS.includes(a.act), `${w.id} 未知動作 ${a.act}`);
        if (a.act === 'dmg') assert.ok(a.pct > 0, `${w.id} dmg 缺 pct`);
        if (a.act === 'buff') assert.ok(a.sid && a.val && a.sec, `${w.id} buff 欄位不全`);
        if (a.sid) assert.ok(c.statusDef(a.sid), `${w.id} 狀態 ${a.sid} 不在狀態表`);
        (a.from || []).forEach((o) => assert.ok(c.statusDef(o.sid), `${w.id} 隨機增益 ${o.sid} 不在狀態表`));
      });
      if (p.on === 'cast') assert.ok(true);
    });
  });
});

test('RUNE_SETTINGS／RARITIES.runeSlots：孔數表對得上稀有度、單調不減、不超過上限；合成／掉落常數合理', () => {
  const s = c.RUNE_SETTINGS;
  const slots = Array.from(c.RARITIES, (r,i)=>({slots:r.runeSlots,rank:r.baseRarity === undefined ? i : r.baseRarity + 0.5})).sort((a,b)=>a.rank-b.rank).map(r=>r.slots);
  assert.ok(!('slotsByRarity' in s), '各稀有度的孔數只有一個來源：game_parameters 的參數g → RARITIES.runeSlots');
  assert.equal(s.maxSlots, 5, '設計上限：配方最長 5 顆');
  slots.forEach((n, i) => {
    assert.ok(Number.isInteger(n) && n >= 0 && n <= s.maxSlots, `稀有度 ${i} 的孔數 ${n} 不合法`);
    if (i) assert.ok(n >= slots[i - 1], '同家族的品質越高孔數不減（神鑄神話依神話家族）');
  });
  assert.ok(Number.isInteger(s.twoHandBonusSlots) && s.twoHandBonusSlots >= 0, 'twoHandBonusSlots');
  assert.ok(slots[slots.length - 1] + s.twoHandBonusSlots <= s.maxSlots, '雙手加成不得超過上限');
  assert.ok(Number.isInteger(s.composeCount) && s.composeCount >= 2);
  assert.ok(Number.isInteger(s.composeMaxTier) && s.composeMaxTier >= 1 && s.composeMaxTier <= c.RUNES.length);
  assert.ok(Number.isInteger(s.dismantleYield) && s.dismantleYield >= 1 && s.dismantleYield < s.composeCount, '拆解不得賺：產出須小於合成所需');
  assert.ok(s.statScale > 0);
  ['basePct', 'towerBossPct', 'tierSpread', 'progressPerTier'].forEach((k) => assert.ok(s.drop[k] > 0, 'drop.' + k));
  assert.ok(s.drop.tierSpread < 1);
  // 具名常數都由設定衍生（唯一來源）
  assert.equal(c.RUNE_COMPOSE_COUNT, s.composeCount);
  assert.equal(c.RUNE_COMPOSE_MAX_TIER, s.composeMaxTier);
  assert.equal(c.RUNE_DISMANTLE_YIELD, s.dismantleYield);
  assert.equal(c.RUNE_DROP, s.drop);
});

test('每一組符文真言都有對應的稀有度可以做出來；比一般裝備最多孔數還長的配方只給雙手武器', () => {
  WORDS.forEach((w) => {
    const i = c.rwMinRarity(w);
    assert.ok(i >= 0, `${w.id} 需要 ${w.runes.length} 孔，目前沒有任何裝備放得下（孔數設定或雙手加成調太低）`);
    assert.ok(c.rwSlotCountAt(i, c.rwWordTwoHandOnly(w)) >= w.runes.length);
    if (w.runes.length > c.rwRegularMaxSlots()) assert.ok(c.rwWordTwoHandOnly(w), w.id + ' 比一般裝備最多孔數還長，只能是雙手武器專用');
  });
});

test('雙手武器比同稀有度的一般裝備多 twoHandBonusSlots 孔：雙手有 5 孔的稀有度，5 顆符文的真言做得出來並能成形；其他裝備不受影響', () => {
  const { makeItem, fillRunes, rarityForSlots } = require('./helpers/runeword-env.cjs');
  const e = require('./helpers/runeword-env.cjs').loadRuneEnv();
  const R5 = rarityForSlots(e, 5, true);                    // 雙手武器剛好 5 孔的最低稀有度（孔數來自配置表）
  const axe = makeItem(e, { rarity: R5, weaponType: 'axe2h' }), sword = makeItem(e, { rarity: R5, weaponType: 'sword1h' });
  assert.equal(e.RUNE_SETTINGS.twoHandBonusSlots, 1, '雙手武器 +1 孔');
  assert.equal(e.runeSlotCountFor(axe), e.runeSlotCountFor(sword) + 1, '雙手武器 +1 孔');
  assert.equal(e.runeSlotCountFor(axe), 5);
  assert.equal(e.runeSlotCountFor(makeItem(e, { rarity: R5, slot: 'chest', weaponType: undefined })), e.runeSlotCountFor(sword), '防具不受雙手加成影響');
  assert.equal(e.runeSlotCountFor(makeItem(e, { rarity: 3, weaponType: 'axe2h' })), e.RARITIES[3].runeSlots + 1, '獨特雙手 2+1（加法，不是加倍）');
  const five = e.RUNEWORDS.filter((w) => w.runes.length === 5);
  assert.ok(five.length >= 6);
  five.forEach((w) => {
    assert.ok(e.rwMinRarity(w) >= 0, w.id + ' 加孔後應做得出來');
    const wt = w.bases.includes('staff2h') ? 'staff2h' : 'axe2h';
    const it = fillRunes(makeItem(e, { rarity: R5, weaponType: wt }), w.runes);
    assert.equal(e.rwActiveWord(it).word.id, w.id, w.id + ' 在雙手武器上成形');
  });
  e.addRune('r01', 5);
  const full = makeItem(e, { rarity: R5, weaponType: 'axe2h' });
  for (let k = 0; k < 5; k++) assert.equal(e.socketRune(full, 'r01'), null);
  assert.match(e.socketRune(full, 'r01'), /已滿/, '第 6 顆放不下');
});

test('配方的說明文字能由資料產生，不含 undefined', () => {
  WORDS.forEach((w) => {
    const lines = c.rwDescribeLines(w);
    assert.ok(lines.length >= 1, w.id + ' 沒有任何說明');
    lines.slice(0, (w.stats || []).length).forEach((l) => assert.match(l, /（基礎值 ×[0-9.]+）$|（代價：基礎值 ×-/, w.id + '：屬性行要用「基礎值 ×N」，與符文同一寫法'));
    lines.concat([c.rwRecipeText(w), c.rwBasesText(w)]).forEach((l) => assert.doesNotMatch(l, /undefined|NaN/, w.id + '：' + l));
  });
});

test('每個裝備部位（含各武器類型）至少有 1 組 2 孔的符文真言', () => {
  const slots = ['helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'];
  const parts = slots.map((s) => ({ k: s, it: { slot: s } }));
  Object.keys(c.WEAPON_TYPES).forEach((t) => c.WEAPON_TYPES[t].slots.forEach((s) => parts.push({ k: s + '/' + t, it: { slot: s, weaponType: t } })));
  parts.forEach((p) => {
    assert.ok(WORDS.some((w) => w.runes.length === 2 && c.rwItemMatches(p.it, w.bases)), p.k + ' 沒有 2 孔的符文真言');
  });
});
