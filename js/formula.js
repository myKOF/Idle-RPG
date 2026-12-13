'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============================================================
   遊戲公式總集（formula.js）
   ------------------------------------------------------------
   整個遊戲的數值公式集中在本檔案，依系統分為十個區塊：

     §1  成長與經驗（升級經驗、等級基礎四維）
     §2  玩家屬性彙總 computeStats（50+ 屬性派生）
     §3  戰鬥核心（防禦減傷、命中/暴擊/元素/格擋、治療護盾）
     §4  敵方屬性（野外怪物成長、菁英、高塔 BOSS）
     §5  掉落與獎勵（稀有度、掉落表規則、材料、高塔獎勵）
     §6  裝備數值（詞條、被動、附魔、評分、分解產出）
     §7  強化 / 洗煉 / 合成 / 生產線容量
     §8  寶石（能力值、插槽、合成、融合、商店）
     §9  技能（冷卻、裝載欄、技能熟練度、等級上限）
     §10 離線收益

   ⚙️ 調整遊戲平衡：改這裡（數值資料表在 data.js，如稀有度表、
      詞條池、掉落表；本檔負責「怎麼算」，data.js 負責「查表值」）。
   📖 全部公式的中文文字說明請見根目錄 game_formula.md。
   ============================================================ */

/* ============================================================
   §1 成長與經驗
   ============================================================ */

// 轉生次數只接受 0~10，避免舊存檔或外部資料造成倍率失控。
function reincarnationCount() {
  var n = (typeof G !== 'undefined' && G && G.player) ? Number(G.player.reincarnations) : 0;
  return clamp(Math.floor(isFinite(n) ? n : 0), 0, REINCARNATION_MAX);
}
function reincarnationRankName(count) {
  var n = count === undefined ? reincarnationCount() : clamp(Math.floor(Number(count) || 0), 0, REINCARNATION_MAX);
  return REINCARNATION_RANKS[n] || REINCARNATION_RANKS[REINCARNATION_RANKS.length - 1];
}
/* 可不可以轉生。刻意收 (等級, 轉生次數) 而不是讀 G——
   ui.js 在主執行緒渲染，那裡沒有 G，它拿到的是 header 面板的快照；
   Worker 這端則要投影同一個答案給面板。兩邊只有這樣才可能共用同一支判斷。

   ⚠️ 可轉生等級是**參數表的值**（「可轉生等級 參數 a」→ REINCARNATION_LEVEL），
   使用者會在 Excel 裡改。任何一端自己抄一個 1000 進去，參數表一改就會靜靜地錯，
   而且錯的形式是「按鈕不亮／AI 不轉生」這種沒有錯誤訊息的沉默失效。
   真正的閘門在 player.js reincarnate()（那裡要分辨兩種失敗訊息所以分開寫），
   tests/reincarnate-gate.test.cjs 釘住兩者必須同進同出。 */
function canReincarnateAt(level, reincarnations) {
  var lv = Math.max(0, Math.floor(Number(level) || 0));
  var rc = clamp(Math.floor(Number(reincarnations) || 0), 0, REINCARNATION_MAX);
  return lv >= REINCARNATION_LEVEL && rc < REINCARNATION_MAX;
}

// 每輪的 1 級也給點，包含新角色。以進度計總額，舊檔補足、連升與離線升級不需另記餘額。
function attributePointsPerLevel(turn) {
  return ATTRIBUTE_POINTS['level' + Math.min(turn, 10)] || 0;
}
function attributePointsForTurn(turn) {
  return ATTRIBUTE_POINTS['turn' + turn] || 0;
}
function attributePointBudget(p) {
  var turns = clamp(Math.floor(Number(p.reincarnations) || 0), 0, REINCARNATION_MAX);
  var level = clamp(Math.floor(Number(p.level) || 1), 1, MAX_LEVEL);
  var total = level * attributePointsPerLevel(turns);
  for (var i = 0; i < turns; i++) {
    total += REINCARNATION_LEVEL * attributePointsPerLevel(i) + attributePointsForTurn(i + 1);
  }
  return total;
}
function attributePointValue(key) {
  if (!Object.prototype.hasOwnProperty.call(AFFIX_POOL, key) || affixIsAllLocked(key)) return 0;
  var value = AFFIX_POOL[key].pointValue;
  return Number.isFinite(value) && value > 0 ? value : 0;
}

// 只計能完整生效的點數。用穿戴中的最終屬性扣掉裝備、天賦和既有投點占用的空間。
// 裝備切換造成的溢出不自動洗點，仍可手動退回。上限 0 沿用原公式的無上限語意。
function attributePointRoom(key, st) {
  var step = attributePointValue(key);
  if (!step || !st) return 0;
  var cap = STAT_CAPS[key], current = st[key];
  if (key === 'blockDmgRed') {
    cap = st.blockDmgRedCap;
    current = BLOCK_DMG_RED_BASE + st.blockDmgRed;
  } else if (key === 'aspd') {
    // 投點單位是攻速加成百分比，上限則以每秒攻擊次數設定。
    cap = ASPD_CAP;
    step *= ASPD_BASE / 100;
  } else if (key === 'globalDmgRed' && GLOBAL_DMG_RED_CAP > 0 && GLOBAL_DMG_RED_CAP < 100) {
    // 反解全局減傷曲線，並計入天賦對每點定值的乘算。
    cap = Math.max(1, GLOBAL_DMG_RED_DENOMINATOR) * GLOBAL_DMG_RED_CAP / (100 - GLOBAL_DMG_RED_CAP);
    step *= 1 + (st.talent && st.talent.globalDmgRed || 0) / 100;
  }
  if (!(cap > 0)) return Infinity;
  if (!(step > 0) || !(current < cap)) return 0;
  // 消除十進位小數加總後的浮點尾差，不能因此少投整整一點。
  return Math.floor((cap - current + Number.EPSILON * cap * 8) / step);
}

function attributePointState(p) {
  var available = attributePointBudget(p);
  var allocated = {};
  var saved = p.attributeAllocations;
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    var level = zeroRebirthLevel(p.level, p.reincarnations);
    Object.keys(saved).forEach(function (key) {
      var n = saved[key];
      if (!Number.isSafeInteger(n) || n <= 0 || !attributePointValue(key) || !affixAvailableAtLevel(key, level)) return;
      n = Math.min(n, available);
      if (n) allocated[key] = n;
      available -= n;
    });
  }
  return { available: available, allocated: allocated };
}
/* 轉生最終倍率：生命／法力／四維各一張表（參數表「1-轉生對照表」a／b／c 欄）。
   count 省略時讀 G（Worker）；UI 在主執行緒沒有 G，必須傳快照裡的轉生次數。
   表格缺值或非正數一律視為 1，不讓壞資料把屬性歸零。 */
function reincarnationTableMultiplier(table, count) {
  var n = count === undefined ? reincarnationCount() : clamp(Math.floor(Number(count) || 0), 0, REINCARNATION_MAX);
  var v = Number(table && table[n]);
  return (isFinite(v) && v > 0) ? v : 1;
}
function reincarnationHpMultiplier(count) { return reincarnationTableMultiplier(REINCARNATION_HP_MULTIPLIERS, count); }
function reincarnationMpMultiplier(count) { return reincarnationTableMultiplier(REINCARNATION_MP_MULTIPLIERS, count); }
function reincarnationStatMultiplier(count) { return reincarnationTableMultiplier(REINCARNATION_STAT_MULTIPLIERS, count); }
function reincarnationExpMultiplier(count) {
  var n = clamp(Math.floor(count === undefined ? reincarnationCount() : count), 0, REINCARNATION_MAX);
  if (typeof REINCARNATION_EXP_MULTIPLIERS !== 'undefined' && REINCARNATION_EXP_MULTIPLIERS[n] !== undefined) {
    return Number(REINCARNATION_EXP_MULTIPLIERS[n]) || 1;
  }
  return Math.pow(10, Math.min(10, n));
}
// 升級經驗基礎增加值（依轉生次數，於括號外相加；轉生 0 次為 0）
function reincarnationExpBaseAdd(count) {
  var n = clamp(Math.floor(count === undefined ? reincarnationCount() : count), 0, REINCARNATION_MAX);
  return REINCARNATION_EXP_BASE_ADD[n] || 0;
}

// 升到下一級所需經驗 =（係數 × 等級^次方 + 常數）× 轉生經驗倍率（各轉倍數累積連乘）＋ 升級經驗基礎增加值（依轉生次數）
// 係數／次方／常數取自參數表「1-成長經驗／升級所需經驗」，由 tools/apply_params.cjs 寫入。
function xpForLevel(l) {
  return Math.floor((XP_LEVEL_COEF.a * Math.pow(l, XP_LEVEL_COEF.b) + XP_LEVEL_COEF.c) *
    reincarnationExpMultiplier() + reincarnationExpBaseAdd());
}

/* 等級基礎四維主屬性（不含裝備）：力/敏/智/耐 相同
   = 5 + (等級 - 1) × 2 */
function basePrimaryFor(level) {
  var v = PRIMARY_STAT_GROWTH.base + (level - 1) * PRIMARY_STAT_GROWTH.perLevel;
  return { str: v, agi: v, int: v, vit: v };
}

// 轉生後僅屬性派生固定視為此等級，角色實際等級仍供升級與戰鬥結算使用。
function attributeDerivationLevel(level, reincarnations) {
  return Number(reincarnations) >= 1 ? 1000 : level;
}

/* ============================================================
   §2 玩家屬性彙總（50+ 屬性系統核心）
   流程：等級基礎四維 → 累加裝備詞條 / 被動技能 / 鑲嵌寶石
        → 派生出面板上的所有數值（含上限 clamp）
   ============================================================ */

/* 元素零值表：欄位一律跟著 ELEMENTS 走。以前這類表是逐處寫死的六個鍵，
   新增一個屬性就得記得補七、八個地方，漏一處就是「該屬性抗性永遠是 0」這種安靜的錯。
   extra 用來塞非元素鍵（例如 resist 的 ctrl）。 */
function zeroElemMap(extra) {
  var m = {};
  for (var i = 0; i < ELEMENTS.length; i++) m[ELEMENTS[i]] = 0;
  if (extra) for (var k in extra) m[k] = extra[k];
  return m;
}
// 元素 key → 詞條/天賦鍵的駝峰片段（fire → Fire，接在 dmgVs / elemDmg / resVs / elem 之後）
function elemKeySuffix(e) { return e.charAt(0).toUpperCase() + e.slice(1); }
// 以 ELEMENTS 為準，把 prefix + 元素名 的天賦鍵攤成 {元素: 值} 表
function talentElemBucket(talent, prefix) {
  var m = {};
  for (var i = 0; i < ELEMENTS.length; i++) {
    m[ELEMENTS[i]] = (talent && talent[prefix + elemKeySuffix(ELEMENTS[i])]) || 0;
  }
  return m;
}
// 元素抗性詞條 key（resFire...）→ 元素 key（resAll 為「全屬性抗性」，非單一元素，另行處理）
function affixResElem(key) {
  if (!/^res[A-Z]/.test(key) || key === 'resAll') return null;
  var e = key.slice(3);
  return e.charAt(0).toLowerCase() + e.slice(1); // fire / ice / lightning / poison / light / dark / earth
}
// 對屬性敵人傷害詞條 key（dmgVsFire...）→ 元素 key
function affixDmgVsElem(key) {
  if (!/^dmgVs[A-Z]/.test(key)) return null;
  var e = key.slice(5);
  return e.charAt(0).toLowerCase() + e.slice(1);
}
// 屬性傷害提升 key（elemDmgFire...）→ 元素 key（2026-07-23 新增：提升「自身」該屬性元素傷害輸出）
function affixElemDmgUp(key) {
  if (!/^elemDmg[A-Z]/.test(key)) return null;
  var e = key.slice(7);
  e = e.charAt(0).toLowerCase() + e.slice(1);
  return ELEMENTS.indexOf(e) >= 0 ? e : null;
}

function computeStats(equipmentOverride) {
  // equipmentOverride：計算指定裝備套的屬性（屬性面板預覽「檢視中」那套用）；省略＝穿著中 G.equipment。
  var equipment = equipmentOverride || G.equipment;
  var invasion = typeof demonRealmRun === 'function' ? demonRealmRun() : null;
  var seals = invasion ? invasion.effects : {};
  if (invasion && (invasion.equipSeals || seals['stats-17'])) {
    equipment = Object.assign({}, equipment);
    (invasion.equipSeals || []).forEach(function (slot) { delete equipment[slot]; });
    if (seals['stats-17']) SLOT_LIST.forEach(function (slot) {
      var item = equipment[slot];
      if (item && item.imprint) equipment[slot] = Object.assign({}, item, { imprint: null });
    });
  }
  var p = G.player;
  var lv = attributeDerivationLevel(p.level, reincarnationCount());
  var prim = basePrimaryFor(lv);
  // 聚合桶（詞條 key 與桶名一致；特例：aspd → aspdPct、resX → resist）
  var A = {
    str: prim.str, agi: prim.agi, int: prim.int, vit: prim.vit,
    hpFlat: 0, hpPct: 0, atkFlat: 0, atkPct: 0, matkFlat: 0, matkPct: 0,
    defFlat: 0, defPct: 0, mdefFlat: 0, mdefPct: 0, mpFlat: 0,
    hpRegen: 0, mpRegen: 0, aspdPct: 0, critRate: 0, critDmg: 0,
    pPen: 0, mPen: 0, hit: 0, cdr: 0, castSpeed: 0, lifesteal: 0, manaSteal: 0,
    eliteDmg: 0, bossDmg: 0, normalDmg: 0, aoeDmg: 0, globalDmgRed: 0,
    normalDmgRed: 0, eliteDmgRed: 0, bossDmgRed: 0,
    blockRate: 0, blockDmgRed: 0, evasion: 0, tenacity: 0, shieldEff: 0, pRes: 0, mRes: 0,
    ccRed: 0, moveSpeed: 0, loot: 0, xpBonus: 0, goldBonus: 0, luck: 0,
    enhanceSuccess: 0, decomposeYield: 0, hybridMutation: 0, enrageThreshold: 0, affixCap: 0, gemEff: 0
  };
  var resist = zeroElemMap({ ctrl: 0 });
  var passives = {};
  var legendaryEffects = {};
  var legendaryEffectMults = {};
  var godAttackMultiplier = 1;
  var elemAtk = zeroElemMap();
  // 附魔元素抗性獨立乘區：不併入 resist 加總桶，最後以 其他來源合計 × (1 + 同系附魔合計%) 套用
  var enchantRes = zeroElemMap();
  // 對屬性敵人傷害（七大屬性；來源：詞條與寶石，加總後於 resolveHit 對帶該屬性的敵人乘 (1+%)）
  var dmgVsElem = zeroElemMap();
  // 屬性傷害提升（七大屬性；提升「自身」該屬性元素傷害輸出，於 resolveHit 元素附加段乘 (1+%)；
  // 聚合管線已通（詞條/寶石/天賦），目前尚無取得來源＝預設 0，供武器專屬能力等後續來源掛入）
  var elemDmgUp = zeroElemMap();
  var socketed = []; // 鑲嵌的寶石（gemEff 需在詞條聚合完成後才知道，先蒐集）
  /* 詞條式屬性併入聚合桶的唯一入口：裝備詞條與符文／符文真言（js/runeword.js）共用，
     特例（aspd → aspdPct、resX → resist、dmgVs／elemDmg 分桶）只寫這一份。 */
  function addAffixLike(k, v) {
    var re = affixResElem(k);
    var dv = affixDmgVsElem(k);
    var du = affixElemDmgUp(k);
    if (k === 'aspd') A.aspdPct += v;
    else if (k === 'resAll') {
      A.resAll = (A.resAll || 0) + v;
      ELEMENTS.forEach(function (e) { resist[e] += v; });
    }
    else if (re) resist[re] = (resist[re] || 0) + v;
    else if (dv) dmgVsElem[dv] += v;
    else if (du) elemDmgUp[du] += v;
    else if (A[k] !== undefined) A[k] += v;
  }
  // 投點先進詞條桶，之後與裝備共用四維派生、轉生倍率與上限。
  if (p.attributeAllocations && Object.keys(p.attributeAllocations).length) {
    var allocated = attributePointState(p).allocated;
    Object.keys(allocated).forEach(function (key) {
      addAffixLike(key, allocated[key] * attributePointValue(key));
    });
  }
  var rwAgg = (typeof rwNewAggregate === 'function') ? rwNewAggregate() : null; // 符文真言聚合

  /* ---- 超神進化【修羅亂舞】（雙刀亂舞，js/skills2.js）----
     它做兩件事：可以同時裝備兩把雙手武器，且雙手武器的詞條效果提升。
     沒生效時，副手上的雙手武器完全不計入（詞條／特效／神鑄／附魔／鑲嵌一律跳過），
     等同沒穿——「卸下該超神進化後副手武器不再生效、詞條加成恢復原樣」就是這兩個值。
     物品本身仍留在裝備欄裡不會遺失，重新選回修羅亂舞立刻恢復。
     ⚠️ 這一段是唯一的閘門：legendaryEffects 也是這個迴圈的產物，因此副手雙手武器上的
     傳奇特效會連帶失效，戰鬥端（legendaryHas／legendaryFx／legendarySkill2Mods）不必各自判斷。 */
  var asuraOn = (typeof skills2AsuraDualWield === 'function') && skills2AsuraDualWield();
  var asuraAffixMult = 1 + (asuraOn ?
    ((typeof skills2AsuraAffixPct === 'function') ? skills2AsuraAffixPct() : 0) : 0) / 100;
  var passiveOwners = equippedPassiveOwners(equipment, asuraOn);

  SLOT_LIST.forEach(function (slot) {
    var it = equipment[slot];
    if (!it) return;
    var twoHand = (typeof isTwoHandItem === 'function') && isTwoHandItem(it);
    if (slot === 'weapon2' && twoHand && !asuraOn) return;   // 修羅亂舞沒生效＝副手的雙手武器不生效
    if (!seals['stats-15'] && it.sockets) {
      it.sockets.forEach(function (g, index) { if (g && (g.fused || GEM_TYPES[g.type])) socketed.push({ gem: g, mult: divineSocketMultiplier(it, index) }); });
    }
    var um = seals['stats-21'] ? 1 : upgradeMult(it);
    it.affixes.forEach(function (a) {
      if (typeof affixIsAllLocked === 'function' && affixIsAllLocked(a.key)) return;
      // 詞條值由強度值當場算出（affixValue → §6）；修羅亂舞只放大雙手武器的詞條，不含特效／附魔／寶石
      addAffixLike(a.key, affixValue(it, a) * um * (twoHand ? asuraAffixMult : 1));
    });
    if (it.imprint && it.imprint.affix) {
      var extra = it.imprint.affix;
      addAffixLike(extra.key, affixValue(it, extra) * um * (twoHand ? asuraAffixMult : 1));
    }
    // 符文與符文真言（js/runeword.js）：屬性條目併入同一組桶；機制（fx／procs）由聚合器彙整
    if (rwAgg && !seals['stats-16']) rwAddItem(rwAgg, it).forEach(function (e) { addAffixLike(e.key, e.val); });
    itemPassives(it).forEach(function (passive) {
      if (passiveOwners[passive.key] !== slot) return;
      passives[passive.key] = passiveValue(it, passive);
      var pd = PASSIVE_POOL[passive.key];
      if (pd && pd.fx && pd.fx.xpBonus) A.xpBonus += passives[passive.key];
      if (pd && pd.fx && pd.fx.goldBonus) A.goldBonus += passives[passive.key];
      // 符文真言專屬傳奇（js/data.js RUNEWORD_ONLY_LEGENDARY）：舊裝備上殘留的同名詞條不生效，只認符文真言借用
      if (pd && pd.legendary && !(typeof RUNEWORD_ONLY_LEGENDARY !== 'undefined' && RUNEWORD_ONLY_LEGENDARY[passive.key])) {
        legendaryEffects[passive.key] = true;
      }
    });
    itemEnchants(it).forEach(function (en) {
      var ek = en.key, ev = enchantValue(it, en);   // 由附魔當下的寶石等級當場算出（§6）
      var e = ENCHANTS[ek];
      if (!e) return;
      if (e.cat === 'atk' && e.elem) elemAtk[e.elem] += ev;
      else if (ENCHANT_RES_MAP[ek]) enchantRes[ENCHANT_RES_MAP[ek]] += ev;
      else if (ek === 'ctrlRes') resist.ctrl += ev;
      else if (ek === 'loot') A.loot += ev;
      else if (ek === 'haste') A.moveSpeed += ev;
      else if (ek === 'vigor') A.hpPct += ev;
      else if (ek === 'clarity') A.mpRegen += ev;
      else if (ek === 'focus') A.cdr += ev;
      else if (ek === 'fortune') A.goldBonus += ev;
      else if (ek === 'wisdom') A.xpBonus += ev;
    });
  });

  var talent = (!seals['stats-18'] && typeof talentStatBonuses === 'function') ? talentStatBonuses() : {};

  // 鑲嵌寶石加成（受「寶石鑲嵌效率」屬性放大；融合寶石逐屬性計入）
  // 10 轉「寶石共鳴」天賦與詞條等來源的寶石鑲嵌效率直接相加。
  var gemEffTotal = A.gemEff + (talent.gemEff || 0);
  var gemMult = 1 + gemEffTotal / 100;
  function applyGemStat(gemType, rawVal) {
    var v = rawVal * gemMult;
    var key = GEM_TYPES[gemType].stat;
    var re = affixResElem(key);
    var dv = affixDmgVsElem(key);
    var du = affixElemDmgUp(key);
    if (key === 'aspd') A.aspdPct += v;
    else if (key === 'resAll') addAffixLike(key, v);
    else if (re) resist[re] = (resist[re] || 0) + v;
    else if (dv) dmgVsElem[dv] += v;
    else if (du) elemDmgUp[du] += v;
    else if (A[key] !== undefined) A[key] += v;
  }
  socketed.forEach(function (entry) {
    var g = entry.gem;
    if (g.fused) {
      g.fused.stats.forEach(function (s) { applyGemStat(s.type, fusedStatValue(s) * entry.mult); });
    } else if (GEM_TYPES[g.type]) {
      applyGemStat(g.type, gemStatValue(g.type, g.level) * entry.mult);
    }
  });
  // 寶石共鳴：孔內寶石自身能力＋孔等級帶來的相鄰加成（js/gem_resonance.js），與裝備鑲嵌同樣受鑲嵌效率放大。
  if (!seals['stats-15'] && typeof resonanceEntries === 'function') {
    resonanceEntries(p.resonance).forEach(function (e) {
      if (GEM_TYPES[e.type]) applyGemStat(e.type, gemStatValue(e.type, e.level) * e.mult);
    });
  }

  /* 天賦效果在裝備、寶石與被動技能彙總後套用。
     《天賦V2》語意：「額外」＝於對應總值上乘算（獨立乘區、無其他來源時不憑空提供定值）；
     沒寫「額外」＝與現有同類加成直接相加。加總類在此處理，乘算類於派生段套用。 */
  A.str *= 1 + (talent.strPct || 0) / 100;
  A.agi *= 1 + (talent.agiPct || 0) / 100;
  A.int *= 1 + (talent.intPct || 0) / 100;
  A.vit *= 1 + (talent.vitPct || 0) / 100;
  if (seals['stats-22']) {
    var primaryFactor = demonRealmFraction(demonRealmParams('stats-22').reductionPct);
    A.str *= primaryFactor; A.agi *= primaryFactor; A.int *= primaryFactor; A.vit *= primaryFactor;
  }
  // 天賦「物防/魔防鍛體、重甲/魔鎧共鳴」＝獨立乘區（連乘），於派生段套用，不併入裝備物防%/魔防%桶。
  A.critRate += talent.critRate || 0;
  A.critDmg += talent.critDmg || 0;
  A.hit += talent.hit || 0;
  A.evasion += talent.evasion || 0;
  // 6 轉「對Ｘ屬性敵人傷害」＝與詞條/寶石的同名加成直接相加。
  ELEMENTS.forEach(function (e3) {
    dmgVsElem[e3] += talent['dmgVs' + elemKeySuffix(e3)] || 0;
    // 屬性傷害提升：天賦同名鍵（elemDmgFire…）直接相加（目前無此類天賦，預留管線）。
    elemDmgUp[e3] += talent['elemDmg' + elemKeySuffix(e3)] || 0;
  });
  // 生命/護盾/物抗/魔抗/全屬性(七元素)抗性/敵種傷害/敵種抗性/全局減傷的「額外」天賦皆為乘算，於派生段套用。

  /* ---- 派生公式（st.base = 純等級/四維的基礎值，供屬性面板拆解顯示） ---- */
  // 轉生最終倍率：生命／法力／四維各自一欄（參數表「1-轉生對照表」a／b／c）
  var reincHpMult = reincarnationHpMultiplier(), reincMpMult = reincarnationMpMultiplier();
  var reincStatMult = reincarnationStatMultiplier();
  if (seals['stats-29']) reincHpMult = reincMpMult = reincStatMult = 1;
  var rawStr = Math.round(A.str), rawAgi = Math.round(A.agi);
  var rawInt = Math.round(A.int), rawVit = Math.round(A.vit);
  var st = { level: p.level, reincarnationHpMultiplier: reincHpMult, reincarnationMpMultiplier: reincMpMult,
    reincarnationStatMultiplier: reincStatMult };
  // 四維主屬性：原始總值完成後，再套用轉生四維倍率。
  st.str = Math.round(rawStr * reincStatMult); st.agi = Math.round(rawAgi * reincStatMult);
  st.int = Math.round(rawInt * reincStatMult); st.vit = Math.round(rawVit * reincStatMult);
  // 基礎：生命 = (基底 + (等級-1)×每級 + 體質×vitHp + 定值) × (1 + 生命%) × (1 + 天賦生命%［生命洪流，獨立乘區］)
  st.base = {};
  st.base.hp = DERIVED_COEF.hpBase + (lv - 1) * DERIVED_COEF.hpPerLevel + rawVit * PRIMARY_STAT_EFFECTS.vitHp;
  var rawHp = (st.base.hp + A.hpFlat) * Math.max(0.1, 1 + A.hpPct / 100);   // 下限 0.1：保險，避免任何負值來源把生命推到 0 以下
  /* 新版技能的兩個生命上限乘區（js/skills2.js）：
       【大地守護】（earthguard T1）＝常駐；
       【金剛不壞】（岩甲術超神）＝只在岩甲護盾存在期間，兩端各自 markStatsDirty 一次。
     兩者相乘而非相加：來源不同層，比照天賦【生命洪流】的獨立乘區。 */
  st.hp = Math.round(rawHp * reincHpMult * (1 + (talent.hpPct || 0) / 100) *
    ((typeof skill2MaxHpFactor === 'function') ? skill2MaxHpFactor() : 1) *
    ((typeof skill2RockMaxHpFactor === 'function') ? skill2RockMaxHpFactor() : 1) *
    // 符文真言的最大生命乘區（正負皆可；負值是代價，如血月、時之沙），下限 0.1
    ((rwAgg && rwAgg.fx.maxHpPct) ? Math.max(0.1, 1 + rwAgg.fx.maxHpPct / 100) : 1));
  st.hpRegen = A.hpRegen + st.str * PRIMARY_STAT_EFFECTS.strHpRegen + st.vit * PRIMARY_STAT_EFFECTS.vitHpRegen; // 額外生命恢復/秒（野外另加 BASE_HP_REGEN 定值基礎回復）
  // 法力 =（基底 +（派生等級-1）×每級 + 原始智力×每智力係數 + 定值）×轉生法力倍率
  st.base.mp = DERIVED_COEF.mpBase + (lv - 1) * DERIVED_COEF.mpPerLevel + rawInt * PRIMARY_STAT_EFFECTS.intMp;
  var rawMp = st.base.mp + A.mpFlat;
  st.mp = Math.round(rawMp * reincMpMult);
  st.mpRegen = DERIVED_COEF.mpRegenBase + st.int * PRIMARY_STAT_EFFECTS.intMpRegen + st.vit * PRIMARY_STAT_EFFECTS.vitMpRegen + A.mpRegen;
  // 進攻／防禦定值的轉生指數強化：flatMult × 定值 × reincBase^轉生次數（0 轉時 = flatMult×定值）
  var reincN = seals['stats-29'] ? 0 : reincarnationCount();
  st.reincFlatBonus = {
    atk: DERIVED_COEF.atkFlatMult * A.atkFlat * Math.pow(DERIVED_COEF.atkReincBase, reincN),
    matk: DERIVED_COEF.matkFlatMult * A.matkFlat * Math.pow(DERIVED_COEF.matkReincBase, reincN),
    def: DERIVED_COEF.defFlatMult * A.defFlat * Math.pow(DERIVED_COEF.defReincBase, reincN),
    mdef: DERIVED_COEF.mdefFlatMult * A.mdefFlat * Math.pow(DERIVED_COEF.mdefReincBase, reincN)
  };
  // 進攻：物攻 = (atkBase + 物攻定值 + 轉生定值強化 + 力量×strAtk) × (1 + 物攻%) × (1 + 天賦物攻%［武力賁張，獨立乘區］)
  st.base.atk = DERIVED_COEF.atkBase + st.str * PRIMARY_STAT_EFFECTS.strAtk;
  st.atk = Math.round((st.base.atk + A.atkFlat + st.reincFlatBonus.atk) * (1 + A.atkPct / 100) * godAttackMultiplier * (1 + (talent.patkPct || 0) / 100));
  // 魔攻 = (matkBase + 魔攻定值 + 轉生定值強化 + 智力×intMatk) × (1 + 魔攻%) × (1 + 天賦魔攻%［奧能賁張，獨立乘區］)
  st.base.matk = DERIVED_COEF.matkBase + st.int * PRIMARY_STAT_EFFECTS.intMatk;
  st.matk = Math.round((st.base.matk + A.matkFlat + st.reincFlatBonus.matk) * (1 + A.matkPct / 100) * godAttackMultiplier * (1 + (talent.matkPct || 0) / 100));
  st.critRate = capValue(DERIVED_COEF.critRateBase + st.agi * PRIMARY_STAT_EFFECTS.agiCritRate + A.critRate, STAT_CAPS.critRate);   // 暴擊率：基礎 5% + 敏捷係數
  st.critDmg = DERIVED_COEF.critDmgBase + st.agi * PRIMARY_STAT_EFFECTS.agiCritDmg + A.critDmg;                                  // 暴擊傷害：基礎 150%
  // 穿透不設上限（STAT_CAPS.pPen/mPen = 0）：實際忽略防禦% 由 penIgnorePct 的飽和曲線換算（§3）。
  // 4 轉威能【武技穿透／法術穿透】：與詞條、寶石穿透直接相加（沒寫「額外」＝相加）。
  st.pPen = capValue(A.pPen + (talent.pPen || 0), STAT_CAPS.pPen);
  st.mPen = capValue(A.mPen + (talent.mPen || 0), STAT_CAPS.mPen);
  st.hit = DERIVED_COEF.hitBase + st.agi * PRIMARY_STAT_EFFECTS.agiHit + A.hit;                          // 命中率：基礎 100% + 敏捷×a + 額外加成（無上限；戰鬥結算再 clamp 5~100）
  // 攻速：基礎攻速、敏捷係數與上限皆由 data.js 控制。
  st.aspdBonusBase = A.aspdPct + st.agi * PRIMARY_STAT_EFFECTS.agiAspdPct; // 玩家原始攻速加成%（未夾攻速上限）
  st.aspd = ASPD_CAP > 0
    ? clamp(ASPD_BASE * (1 + st.aspdBonusBase / 100), ASPD_MIN, ASPD_CAP)
    : Math.max(ASPD_MIN, ASPD_BASE * (1 + st.aspdBonusBase / 100));
  // 連擊數：暴擊率／攻速／冷卻縮減各自「溢出」門檻後的部分衍生（用未夾限的原始值：夾限吃掉的部分正是溢出）。僅普攻／技能直接傷害，持續傷害不計。
  st.comboHits = comboHitsTotal(st.critRate, st.aspdBonusBase, A.cdr);
  st.cdr = capValue(A.cdr, STAT_CAPS.cdr);
  st.castSpeed = capValue(A.castSpeed, STAT_CAPS.castSpeed);                      // 施法速度上限（上限 0＝無上限）
  // 吸血／吸魔是定值（每次對敵人造成傷害回復的固定量），與每秒回復無關（§3 lifestealHealAmount）；不設上限（STAT_CAPS = 0）。
  st.lifesteal = capValue(A.lifesteal, STAT_CAPS.lifesteal);
  st.manaSteal = capValue(A.manaSteal, STAT_CAPS.manaSteal);
  // 敵種傷害天賦（清場/破菁/弒王法則）＝「額外」乘算：對應傷害加成總合 ×(1+天賦%)；無其他來源時不憑空提供。
  st.eliteDmg = A.eliteDmg * (1 + (talent.eliteDmg || 0) / 100);
  st.bossDmg = A.bossDmg * (1 + (talent.bossDmg || 0) / 100);
  st.normalDmg = A.normalDmg * (1 + (talent.normalDmg || 0) / 100);
  st.aoeDmg = A.aoeDmg;
  st.globalDmgRed = A.globalDmgRed * (1 + (talent.globalDmgRed || 0) / 100); // 傷害偏折/絕對偏折：全局減傷總值 ×(1+天賦%)
  // 敵種傷害抗性（定值；減傷公式 enemyTypeDamageReduction → §3）：天賦「額外」＝抗性總合 ×(1+天賦%)。
  st.normalDmgRed = A.normalDmgRed * (1 + (talent.normalDmgRed || 0) / 100);
  st.eliteDmgRed = A.eliteDmgRed * (1 + (talent.eliteDmgRed || 0) / 100);
  st.bossDmgRed = A.bossDmgRed * (1 + (talent.bossDmgRed || 0) / 100);
  // 7/10 轉「總傷害額外增加」＝攻擊端最終獨立乘區（resolveHit 於敵種/屬性加成後套用）。
  st.totalDmgPct = talent.totalDmgPct || 0;
  // 防禦：物防 = (defBase + 物防定值 + 轉生定值強化 + 力量×strDef + 體質×vitDef) × (1 + 物防%) × (1 + 天賦物防%［獨立乘區］)
  st.base.def = DERIVED_COEF.defBase + st.str * PRIMARY_STAT_EFFECTS.strDef + st.vit * PRIMARY_STAT_EFFECTS.vitDef;
  st.def = Math.round((st.base.def + A.defFlat + st.reincFlatBonus.def) * (1 + A.defPct / 100) * (1 + (talent.defPct || 0) / 100));
  // 魔防 = (mdefBase + 魔防定值 + 轉生定值強化 + 智力×intMdef + 體質×vitMdef) × (1 + 魔防%) × (1 + 天賦魔防%［獨立乘區］)
  st.base.mdef = DERIVED_COEF.mdefBase + st.int * PRIMARY_STAT_EFFECTS.intMdef + st.vit * PRIMARY_STAT_EFFECTS.vitMdef;
  st.mdef = Math.round((st.base.mdef + A.mdefFlat + st.reincFlatBonus.mdef) * (1 + A.mdefPct / 100) * (1 + (talent.mdefPct || 0) / 100));
  st.blockRate = capValue(A.blockRate, STAT_CAPS.blockRate);                      // 格擋率上限（上限 0＝無上限）
  st.blockDmgRedCap = passives.shieldWall > 0 ? Math.max(blockDmgRedTotalCap(), passives.shieldWall) : blockDmgRedTotalCap();
  st.blockDmgRed = capValue(A.blockDmgRed, st.blockDmgRedCap > 0 ? Math.max(0, st.blockDmgRedCap - BLOCK_DMG_RED_BASE) : 0);
  st.evasion = capValue(st.agi * PRIMARY_STAT_EFFECTS.agiEvasion + A.evasion, STAT_CAPS.evasion);          // 閃避：敏捷係數（上限 0＝無上限）
  // 韌性（上限見 STAT_CAPS.tenacity）：同時作用於「被控場機率」（resistCtrl）、
  // 「被控場持續時間」（ccFactor）與「被爆擊機率」（resolveHit 暴擊段）三處。
  st.tenacity = capValue(A.tenacity, STAT_CAPS.tenacity);
  // 護盾總值額外（護盾脈衝）＝獨立乘區：與其他護盾效率% 連乘後折算回單一效率值，供既有護盾公式沿用。
  // 新版技能【護盾增幅】（岩甲術 T4，js/skills2.js）同為獨立乘區，一併折算回效率值——
  // 收斂在這一處，applyShield／grantShield／溢出轉護盾三條路徑就都吃得到。
  st.shieldEff = ((1 + A.shieldEff / 100) * (1 + (talent.shieldEff || 0) / 100) - 1) * 100 *
    ((typeof skill2ShieldEffFactor === 'function') ? skill2ShieldEffFactor() : 1);
  // 物理、魔法與元素抗性不設上限；仍保留下限 0，避免負抗性反向增傷。
  // 物抗/魔抗天賦「額外」＝抗性總值 ×(1+天賦%)。
  st.pRes = Math.max(0, Number(A.pRes) || 0) * (1 + (talent.pRes || 0) / 100);
  st.mRes = Math.max(0, Number(A.mRes) || 0) * (1 + (talent.mRes || 0) / 100);
  // 七系元素抗性 = 其他來源（詞條/寶石）合計 × (1 + 天賦全屬性抗性額外%) × (1 + 同系附魔抗性合計%)；
  // 天賦「全屬性抗性額外」對七大屬性各自乘算、附魔為獨立乘區。
  ELEMENTS.forEach(function (e2) {
    var resBase = Math.max(0, Number(resist[e2]) || 0);
    resist[e2] = resBase * (1 + (talent.elemRes || 0) / 100) * (1 + (enchantRes[e2] || 0) / 100);
  });
  resist.ctrl = capValue(resist.ctrl, STAT_CAPS.ctrlRes);
  st.resist = resist;
  st.enchantRes = enchantRes;
  st.dmgVsElem = dmgVsElem;
  st.elemDmgUp = elemDmgUp; // 屬性傷害提升（自身元素輸出；resolveHit 元素附加段乘區）
  // 8 轉「對Ｘ屬性敵人抗性」＝對帶該屬性標籤敵人的傷害抗性（定值；與敵種抗性共用減傷曲線）。
  st.resVsElem = talentElemBucket(talent, 'resVs');
  // 特殊與機制
  // 4 轉威能【不屈意志】與詞條控制時間縮減相加，再受上限限制。
  st.ccRed = capValue(A.ccRed + (talent.ccRed || 0), STAT_CAPS.ccRed);         // 控制時間縮減上限（上限 0＝無上限）
  /* ⚠️ 2026-08-13：出怪間隔改為純定值（參數表「出怪間隔」a／b），不再乘 (1-移動速度%)，
     而這是移動速度原本唯一的作用——目前這個屬性**沒有任何效果**，等重新定位。
     最自然的去處是我方在戰場上的實際移動速度（BF_PLAYER_SPEED），座標化之後角色真的會跑。 */
  st.moveSpeed = capValue(A.moveSpeed, STAT_CAPS.moveSpeed);                      // 移動速度上限（上限 0＝無上限）
  st.loot = effectiveDropRateEffect(A.loot);
  // 4 轉威能【智慧昇華／點金昇華】與詞條、傳奇、神鑄的經驗／金幣加成相加。
  st.xpBonus = A.xpBonus + (talent.xpBonus || 0);
  st.goldBonus = A.goldBonus + (talent.goldBonus || 0);
  if (typeof angelAfterglowRemaining === 'function' && angelAfterglowRemaining(p) > 0) {
    var angelBuff = statusDef('angelAfterglow');
    if (angelBuff) { st.xpBonus += angelBuff.val; st.goldBonus += angelBuff.goldBonus || 0; }
  }
  /* 遺物「晨鐘」：回到遊戲後限時經驗值與掉寶率 +10%（js/relic.js；到期由 relicTick 作廢屬性快取）。
     直接加在最終值上，不吃掉寶效果的折算倍率（DROP_RATE_EFFECT_MULT）。 */
  if (!seals['stats-19'] && typeof relicReturnBuffPct === 'function') {
    var relicBuff = relicReturnBuffPct();
    if (relicBuff) { st.loot += relicBuff; st.xpBonus += relicBuff; }
  }
  st.luck = capValue(A.luck, STAT_CAPS.luck);                               // 幸運值上限（上限 0＝無上限）
  st.enhanceSuccess = A.enhanceSuccess;
  st.decomposeYield = A.decomposeYield;
  st.hybridMutation = capValue(A.hybridMutation, STAT_CAPS.hybridMutation);            // 合成變異率上限（上限 0＝無上限）
  st.enrageThreshold = capValue(A.enrageThreshold, STAT_CAPS.enrageThreshold);          // 狂暴閾值上限（上限 0＝無上限）
  st.affixCap = capValue(A.affixCap, STAT_CAPS.affixCap);                             // 詞條上限率（上限 0＝無上限）
  st.gemEff = gemEffTotal;
  // 被動上限取自 STAT_CAPS（上限 0＝無上限）
  if (passives.doubleHit) passives.doubleHit = capValue(passives.doubleHit, STAT_CAPS.doubleHit);
  if (passives.stun) passives.stun = capValue(passives.stun, STAT_CAPS.stun);
  st.passives = passives;
  st.legendaryEffects = legendaryEffects;
  // 符文真言：被動併入 passives、借用的傳奇特效併入 legendaryEffects，其餘機制掛在 st.rw
  st.rw = rwAgg ? rwFinishAggregate(rwAgg, passives, legendaryEffects) : { words: [], fx: {}, procs: [] };
  st.legendaryEffectMults = legendaryEffectMults;
  /* 符文真言借用的傳奇特效中，直接改屬性的兩個（其餘由 js/legendary.js 在戰鬥期讀取）：
     傳奇【不屈護衛】格擋減傷額外加成（不受上限，由 resolveHit 加在上限之後）、
     傳奇【元素之心】所有元素抗性乘以倍率。 */
  st.blockDmgRedExtra = (legendaryEffects.unyieldingGuard && PASSIVE_POOL.unyieldingGuard && PASSIVE_POOL.unyieldingGuard.fx)
    ? (Number(PASSIVE_POOL.unyieldingGuard.fx.blockDmgRedExtra) || 0) : 0;
  if (legendaryEffects.elementHeart && PASSIVE_POOL.elementHeart && PASSIVE_POOL.elementHeart.fx) {
    var heartMult = Number(PASSIVE_POOL.elementHeart.fx.elemResMult);
    if (heartMult >= 0 && isFinite(heartMult)) {
      ELEMENTS.forEach(function (eh) { st.resist[eh] = Math.max(0, Number(st.resist[eh]) || 0) * heartMult; });
    }
  }
  st.talent = talent;
  // 5/9 轉元素天賦：攻擊時附加「當次傷害 × 天賦%」的元素傷害（結算於 resolveHit 元素附加段）；
  var talentElemMap = talentElemBucket(talent, 'elem');
  var elemDmgPct = {};
  ELEMENTS.forEach(function (e4) {
    elemDmgPct[e4] = talentElemMap[e4];
  });
  st.elemDmgPct = elemDmgPct;
  st.elemAtk = elemAtk;
  st.A = A;
  /* GM 測試屬性覆寫（僅本機 GM 指令 statset／maxstats；旗標存執行期 GM_TEST，
     不入存檔、重新整理即清除 → js/gm_exec.js）。放在所有上限夾制之後：
     技能測試要的是「固定基準值」，不受裝備與其他加成影響，跨存檔可比較。 */
  if (typeof GM_TEST !== 'undefined' && GM_TEST && GM_TEST.statOverride) {
    for (var gmKey in GM_TEST.statOverride) st[gmKey] = GM_TEST.statOverride[gmKey];
  }
  return st;
}

/* ============================================================
   §3 戰鬥核心
   ============================================================ */

/* 防禦比例減傷 = 防禦 / (防禦 + a)，不再依等級差變動。
   我方承傷 = max(1, 同類型攻擊 − 有效防禦) × (1 − 防禦比例減傷)。
   物攻對物防、魔攻對魔防；未造成該類傷害的零攻擊段不憑空產生傷害。
   敵人承傷與DoT沿用比例段，不額外扣除定值防禦。
   a 取自參數表「3-戰鬥核心／防禦減傷率」，由 tools/apply_params.cjs 寫入。 */
var DEF_REDUCTION_CONST = 5000000;   // 參數表「3-戰鬥核心／防禦減傷率」a
function defReduction(def) {
  var defense = Math.max(0, Number(def) || 0);
  if (defense <= 0) return 0;
  var a = Math.max(1, Number(DEF_REDUCTION_CONST) || 1);
  return defense / (defense + a);
}

function playerDamageAfterDefense(attack, def) {
  var offense = Math.max(0, Number(attack) || 0);
  if (offense <= 0) return 0;
  var defense = Math.max(0, Number(def) || 0);
  var attackAfterDefense = Math.max(1, offense - defense);
  var a = Math.max(1, Number(DEF_REDUCTION_CONST) || 1);
  // a / (防禦 + a) 等價於 1 − 防禦 / (防禦 + a)，避免極高防禦時相減捨入成零。
  return attackAfterDefense * (a / (defense + a));
}

function playerDefenseReduction(attack, def) {
  var offense = Math.max(0, Number(attack) || 0);
  return offense > 0 ? 1 - playerDamageAfterDefense(offense, def) / offense : 0;
}

// 面板以同級普通敵人的原始攻擊力估算，額外怪物等級明確為零，不讀取執行期加成。
function sameLevelDefenseReduction(def, level) {
  var enemy = monsterStatsFor(Math.max(1, Number(level) || 1), false, false, 0);
  return playerDefenseReduction(enemy.atk, def);
}

// 元素附傷減免：只套用對應元素抗性，不重複套用魔法抗性
// 減傷率 = 1 - a / (1 + (抗性值 / b)^c)
// percentage=true 時，輸入的 141.45 代表 141.45%，公式內要轉成 1.4145；
// 定值抗性則維持原數值，不做百分比換算。
function resistanceReduction(total, a, b, c, percentage) {
  var resistance = Math.max(0, Number(total) || 0) / (percentage ? 100 : 1);
  if (resistance <= 0) return 0;
  var remainingBase = Number(a);
  var scale = Number(b);
  var exponent = Number(c);
  if (!Number.isFinite(remainingBase) || !Number.isFinite(scale) || !Number.isFinite(exponent) || scale <= 0) return 0;
  var remaining = remainingBase / (1 + Math.pow(resistance / scale, exponent));
  return Math.max(0, Math.min(1, 1 - remaining));
}

var PHYSICAL_RESISTANCE_A = 1;
var PHYSICAL_RESISTANCE_B = 100;
var PHYSICAL_RESISTANCE_C = 1.45;
var MAGIC_RESISTANCE_A = 1;
var MAGIC_RESISTANCE_B = 100;
var MAGIC_RESISTANCE_C = 1.45;
var ELEMENTAL_RESISTANCE_A = 1;
var ELEMENTAL_RESISTANCE_B = 100;
var ELEMENTAL_RESISTANCE_C = 1.45;

function physicalResistanceReduction(total) {
  return resistanceReduction(total, PHYSICAL_RESISTANCE_A, PHYSICAL_RESISTANCE_B, PHYSICAL_RESISTANCE_C, true);
}
function magicResistanceReduction(total) {
  return resistanceReduction(total, MAGIC_RESISTANCE_A, MAGIC_RESISTANCE_B, MAGIC_RESISTANCE_C, true);
}
function elementalResistanceReduction(total) {
  return resistanceReduction(total, ELEMENTAL_RESISTANCE_A, ELEMENTAL_RESISTANCE_B, ELEMENTAL_RESISTANCE_C, true);
}

function elementalResistanceMultiplier(resist, element, enemyLevel) {
  var value = resist && resist[element] || 0;
  return 1 - elementalResistanceReduction(value, enemyLevel);
}

// 全局減傷：減傷率 = min(GLOBAL_DMG_RED_CAP%, 全局減傷總合 /（全局減傷總合 + GLOBAL_DMG_RED_DENOMINATOR）)。
// globalDamageReduction 回傳減傷率；globalDamageMultiplier 回傳套用後的
// 剩餘傷害倍率 = 1 − 減傷率。只在有該詞綴（total>0）時啟用，否則維持原傷害（倍率 1）。
var GLOBAL_DMG_RED_CAP = 99.9;   // 全局減傷上限（%）；設 0＝無上限（減傷率自然趨近 100%）
var GLOBAL_DMG_RED_DENOMINATOR = 8000; // 全局減傷曲線分母；越大代表同數值減傷越低。
function globalDamageReduction(total) {
  total = Number(total) || 0;
  if (total <= 0) return 0;
  var denom = Math.max(1, Number(GLOBAL_DMG_RED_DENOMINATOR) || 1);
  var capFrac = GLOBAL_DMG_RED_CAP > 0 ? GLOBAL_DMG_RED_CAP / 100 : 1;   // 上限 0＝無上限
  return Math.min(capFrac, total / (total + denom));
}
function globalDamageMultiplier(total) {
  return 1 - globalDamageReduction(total);
}

/* ---- 敵種傷害抗性（普通敵人/普通菁英/普通BOSS，三屬性共用曲線）----
   減傷率 = 1 - a / (1 + (抗性值總合 / b)^c)。
   於 resolveHit 全局減傷之後、最低傷害之前的最末端套用；
   依攻擊者敵種（普通/菁英/BOSS）選用防守方對應的抗性總合。 */
var DAMAGE_VARIANCE_MIN = 0.8;            // 參數表「3-戰鬥核心／傷害浮動」a
var DAMAGE_VARIANCE_MAX = 1.2;            // 同上 b
var DAMAGE_MIN = 1;                       // 參數表「3-戰鬥核心／最低傷害下限」
var GODFORGED_SANCTUARY_RED_CAP = 50;     // 參數表「3-戰鬥核心／聖佑(神鑄)減傷上限」
var GODFORGED_UNDYING_COOLDOWN_SEC = 60;  // 參數表「3-戰鬥核心／不朽(神鑄)回復」b
var ENEMY_TYPE_DMG_RED_A = 1;
var ENEMY_TYPE_DMG_RED_B = 10000;
var ENEMY_TYPE_DMG_RED_C = 1.35;
function enemyTypeDamageReduction(total) {
  return resistanceReduction(total, ENEMY_TYPE_DMG_RED_A, ENEMY_TYPE_DMG_RED_B, ENEMY_TYPE_DMG_RED_C, false);
}

var SLOW_ASPD_FACTOR = 0.7;   // 減速狀態：攻速 -30%（攻擊冷卻累積 ×0.7）
var BASE_HP_REGEN = 5;  // 野外每秒基礎生命回復定值（高塔內無此回復）
/* 野外過關回復：整波敵人清空時回復最大生命 %。
   ⚠️ 溢出**不**轉護盾——呼叫端傳 { noShield: true }（見 combat.js 的 completeFieldWave）。
   高塔沒有這個回復，也沒有每秒基礎回復，是純爆發戰。
   2026-08 之前這裡是「擊殺回復 12%」，每擊殺一隻觸發；改為整波清空才回復一次。 */
var WAVE_CLEAR_HEAL_PCT = 12;

/* 攻擊冷卻累積倍率：舊的 slow 控場（固定 -30%）× 新版技能的場域型可變緩速
   （泥沼術【泥沼緩速】×冰系【寒霜】，收斂在 skill2SlowAspdFactor）。
   兩者是不同機制（控場 vs. 場域減益），故相乘而非取其一。 */
function slowFactor(ent) {
  // 攻速降低類的控場效果只在「攻速控場」生效期間作用（狀態本身可以還掛著，見下方控場遞減）
  if (typeof ccLockOn === 'function' && !ccLockOn(ent, 'aspd')) return 1;
  var f = effectActive(ent, 'slow') ? SLOW_ASPD_FACTOR : 1;
  if (typeof skill2SlowAspdFactor === 'function') f *= skill2SlowAspdFactor(ent);
  else if (typeof skill2MireAspdFactor === 'function') f *= skill2MireAspdFactor(ent);
  if (typeof demonRealmControlSlow === 'function') f *= demonRealmControlSlow(ent);
  return f;
}

/* 玩家 slow 沿用既有減速幅度，但只影響移動；複合減益也只取移動那一半。
   攻速免控由 ccLockOn 的 aspd 特例處理，不刪除任何狀態。 */
function playerMoveSlowFactor(ent) {
  if (!ent) return 1;
  var f = typeof effectActive === 'function' && effectActive(ent, 'slow') ? SLOW_ASPD_FACTOR : 1;
  if (typeof skill2SlowMoveFactor === 'function') f *= skill2SlowMoveFactor(ent);
  if (typeof demonRealmControlSlow === 'function') f *= demonRealmControlSlow(ent);
  return f;
}

// 高塔 BOSS 不受會改變攻擊頻率的控制效果影響。
function isBossControlImmune(ent) { return !!(ent && ent.isBoss); }
function isAttackFrequencyControlKey(key) {
  return key === 'stun' || key === 'slow' || key === 'aspdDown' || key === 'attackSpeedDown';
}

/* ---- 控場效果遞減（2026-10-05 改為依「被控場次數」遞減）----
   控場＝讓敵人傷害降低或移動變慢的效果，分三類各自獨立計次與遞減：
     act   無法普攻、施放技能與行動（暈眩、凍結、石化的行動限制、時空凝滯）
     aspd  攻速降低（減速、時間結界、泥沼、寒霜、僵化）
     move  移動速度降低（泥沼、寒霜、風切、狂風緩速、僵化）
   該類每被控場 1 次，之後同類控場的持續時間再 −N%（線性）：
     實際控場時間 = 原持續時間 × max(0, 1 − 已被控次數 × 每次遞減%/100)
   例：每次 5%、冰凍 2 秒 → 第 1 次 2 秒、第 2 次 1.9 秒、…、第 20 次起完全免疫。
   遞減只作用在「控場效果」這份獨立記錄（ent.ccLock／ent.ccDr，→ combat.js），
   狀態本身（暈眩／凍結／減益）的數值與持續時間不受影響，依然完整掛在身上。
   次數怎麼算（→ combat.js ccRegister）：
     act    每次施加算 1 次；CONTROL_DECAY_MERGE_SEC 秒內的重複施加視為同一次（多段命中不連扣）
     aspd／move 同類控場還在生效中就不算新的一次（延長即可）——場域型緩速每 0.5 秒重塗一次，
            站在場域裡只算進入的那一次，離開再進來才算下一次
   套用點＝combat.js applyEffect／applyBuff 與 ccLockOn 讀取點；玩家實體無 _spawnAt → 不遞減；
   BOSS 對攻擊頻率類控場另有完全免疫（isBossControlImmune）。
   每次遞減% 填 0 ＝該類不遞減。三個數字與合併秒數由參數表「3-戰鬥核心／控場遞減」調整。 */
var CONTROL_DECAY_PER_HIT_ACT = 10;   // 無法行動類：每被控 1 次，持續時間 −5%
var CONTROL_DECAY_PER_HIT_ASPD = 10;  // 攻速降低類：每被控 1 次，持續時間 −5%
var CONTROL_DECAY_PER_HIT_MOVE = 10;  // 移速降低類：每被控 1 次，持續時間 −5%
var CONTROL_DECAY_MERGE_SEC = 0.5;   // 無法行動類：這麼短的間隔內重複施加視為同一次
function controlDecayFactor(cat, hits) {
  var rate = cat === 'act' ? CONTROL_DECAY_PER_HIT_ACT : (cat === 'aspd' ? CONTROL_DECAY_PER_HIT_ASPD : CONTROL_DECAY_PER_HIT_MOVE);
  return Math.max(0, 1 - (Number(hits) || 0) * (Number(rate) || 0) / 100);
}

/* ---- 連擊數（暴擊率／攻速／冷卻縮減「溢出」衍生的多段攻擊） ----
   定義（2026-10-14 改版）：每次攻擊命中時有 trigger% 機率造成「連擊數」那麼多次額外攻擊。
   連擊數 = 暴擊溢出 + 攻速溢出 + 冷卻縮減溢出，各項有效溢出為 max(0.01, a·ln(溢出%))，溢出% ＝（數值 − 門檻）換成比例：
     暴擊：門檻 100%（完全爆擊）。例：暴擊率 250% → 溢出 150% → 0.5·ln(1.5)≈0.203     a = COMBO_HITS_COEF.crit
     攻速：用攻速加成%（裝備詞條上寫的那個值，未夾上限）。門檻＝攻速剛好到 ASPD_CAP（5 次/秒）所需的加成%＝(5÷ASPD_BASE − 1)×100≈481.4%，
           溢出% ＝ 攻速加成% − 門檻                                                          a = COMBO_HITS_COEF.aspd
     冷卻：門檻 STAT_CAPS.cdr（參數表「冷卻縮減 上限」，預設 60%），溢出% ＝ 原始冷卻縮減 − 門檻  a = COMBO_HITS_COEF.cdr
           用未夾上限的原始冷卻縮減
   2026-11-27：只要超出門檻且係數 > 0，該項至少 0.01；200% 暴擊附近仍保底，不會因恢復對數曲線掉回 0。
   未溢出或係數停用時為 0；舊對數曲線高於 0.01 的區段不變。
   觸發率與三個 a 由參數表「2-屬性派生／連擊數」（參數 a／b／c／d）控制；暴擊的 100% 門檻為程式常數（不在參數表），
   攻速與冷卻縮減的門檻跟著各自的上限（ASPD_CAP＋ASPD_BASE／STAT_CAPS.cdr；上限為 0＝無上限時退回 critAt／aspdAt／cdrAt 預設值）。
   僅作用於普攻與技能直接傷害，持續傷害不計。 */
// 溢出% = (value − threshold) ÷ per；有效溢出至少 0.01，否則不產生連擊。
function comboOverflowHits(value, threshold, per, a) {
  var v = Number(value) || 0;
  var coefficient = Number(a) || 0;
  if (!(threshold > 0) || !(per > 0) || v <= threshold || !(coefficient > 0)) return 0;
  var n = coefficient * Math.log((v - threshold) / per);
  return Math.max(0.01, n);
}
function comboHitsFor(critRate) {
  return comboOverflowHits(critRate, COMBO_HITS_COEF.critAt, 100, COMBO_HITS_COEF.crit);
}
function comboHitsTotal(critRate, aspdBonusPct, rawCdr) {
  // 攻速門檻：攻速剛好到上限時的攻速加成%（攻速 = ASPD_BASE × (1 + 加成%/100)）
  var aspdAt = ((ASPD_CAP > 0 ? ASPD_CAP : COMBO_HITS_COEF.aspdAt) / ASPD_BASE - 1) * 100;
  var cdrAt = STAT_CAPS.cdr > 0 ? STAT_CAPS.cdr : COMBO_HITS_COEF.cdrAt;
  return comboHitsFor(critRate) +
    comboOverflowHits(aspdBonusPct, aspdAt, 100, COMBO_HITS_COEF.aspd) +
    comboOverflowHits(rawCdr, cdrAt, 100, COMBO_HITS_COEF.cdr);
}

// 依連擊數擲骰出本次實際追加攻擊次數：先過觸發率（COMBO_HITS_COEF.trigger%），再整數部分固定追加、小數部分為機率再追加一次
function rollComboHits(st) {
  var c = (st && st.comboHits) || 0;
  if (typeof skill2FrenzyComboBonus === 'function') c += skill2FrenzyComboBonus();
  if (c <= 0) return 0;
  var trigger = (typeof skill2ComboTriggerChance === 'function')
    ? skill2ComboTriggerChance(COMBO_HITS_COEF.trigger) : COMBO_HITS_COEF.trigger;
  if (!chance(trigger)) return 0;
  var n = Math.floor(c);
  if (chance((c - n) * 100)) n++;
  return n;
}

/* 元素特效總開關：false＝只保留屬性傷害本身，不觸發減速／連鎖電擊／中毒／淨化／暗影汲取／岩甲（2026-10-22 取消） */
var ELEM_PROC_ENABLED = false;

/* ---- 元素特效觸發參數 ----
   技能屬性化段與元素附加段合併後，每系只判定一次（避免同屬性重複觸發）。
   2026-07-26 技能屬性化改造後，這些係數的作用基數由「元素附加值」放大為
   「技能整段屬性傷害」，數值集中於此處供調整。 */
var ELEM_PROC = {
  iceSlowChance: 15,        // 冰：觸發減速機率%
  iceSlowDur: 2,            // 冰：減速秒數（再乘控場遞減 ccFactor）
  lightningChance: 10,      // 雷：觸發連鎖電擊機率%
  lightningChainMult: 0.8,  // 雷：連鎖電擊追加傷害＝該系元素傷害 × 此倍率
  poisonChance: 25,         // 毒：觸發中毒機率%
  poisonTickMult: 0.5,      // 毒：每秒跳傷＝該系元素傷害 × 此倍率
  poisonDur: 4,             // 毒：中毒秒數
  lightCleanseChance: 20,   // 光：淨化自身負面狀態機率%
  darkDrainMult: 0.25,      // 暗：汲取回復＝攻擊者當前生命值 × 此倍率
  earthShieldChance: 25,    // 地：觸發岩甲護盾機率%
  earthShieldMult: 0.02     // 地：岩甲護盾量＝攻擊者當前生命值 × 此倍率
};

/* ---- 技能屬性化：解析本次傷害段的屬性歸屬 ----
   回傳 null（無屬性歸屬，維持純物理/純魔法）或 {屬性鍵: 權重}（權重合計為 1）。
   skillElem＝單一屬性鍵；skillElemMix＝各屬性歸屬權重，僅歸屬比例正規化。 */
function skillElemMixOf(aCfg) {
  if (!aCfg) return null;
  if (aCfg.skillElemMix) {
    var mix = {}, sum = 0;
    for (var i = 0; i < ELEMENTS.length; i++) {
      var key = ELEMENTS[i], weight = aCfg.skillElemMix[key];
      if (typeof weight === 'number' && isFinite(weight) && weight > 0) {
        mix[key] = weight; sum += weight;
      }
    }
    if (sum > 0 && isFinite(sum)) {
      for (var elem in mix) mix[elem] /= sum;
      return mix;
    }
  }
  if (aCfg.skillElem) { var one = {}; one[aCfg.skillElem] = 1; return one; }
  return null;
}

/* ---- 穿透 → 忽略防禦（2026-08-06 改版：飽和曲線；2026-11-06 改為等級差）----
   忽略敵人防禦比率 = 穿透倍率 ÷ (穿透倍率 + max(c, a + b × (受攻擊者等級 − 攻擊者等級)))
     穿透倍率 = 總穿透加成% ÷ 100（穿透 350% → 3.5）；a、b、c 與穿透倍率同一單位
     等級：攻擊者＝aCfg.level、受攻擊者＝dCfg.level（怪物＝關卡等級、玩家＝角色等級）
     受攻擊者等級比攻擊者高，分母變大、穿透變弱；反之變強，但分母項最低只到 c。
     防禦比例減傷本身不看等級差；等級差只影響此穿透曲線。
   a、b、c 由參數表「3-戰鬥核心／穿透忽略防禦」控制，因此下面不列對照數字——調參數就會全錯。
   與參數無關的性質只有一條：穿透倍率 = 分母項 時剛好忽略 50%。
   穿透本身不設上限（STAT_CAPS.pPen/mPen = 0），改由這條飽和曲線收斂：
   曲線趨近但到不了 100%，敵方防禦永遠保留一小部分，也不存在溢出增傷。
   分母項另外保底一個極小正數，c 填 0 也不會變成 100% 忽略。 */
var PEN_IGNORE_A = 5;
var PEN_IGNORE_B = 0.01;
var PEN_IGNORE_C = 5;
function penIgnoreTerm(attackerLevel, defenderLevel) {
  var levelGap = (Number(defenderLevel) || 1) - (Number(attackerLevel) || 1);
  return Math.max(PEN_IGNORE_C, PEN_IGNORE_A + PEN_IGNORE_B * levelGap, 1e-6);
}
function penIgnoreRatio(penPct, attackerLevel, defenderLevel) {
  var rate = Math.max(0, Number(penPct) || 0) / 100;
  if (rate <= 0) return 0;
  return clamp(rate / (rate + penIgnoreTerm(attackerLevel, defenderLevel)), 0, 1);
}
// 面板／說明用：實際忽略防禦%（趨近但到不了 100%）
function penIgnorePct(penPct, attackerLevel, defenderLevel) { return penIgnoreRatio(penPct, attackerLevel, defenderLevel) * 100; }
// 有效防禦乘區：忽略防禦比率直接折在防禦上，不會出現負防禦
function penDefMultiplier(ignoreRatio) { return Math.max(0, 1 - ignoreRatio); }
/* 有效穿透 = 屬性穿透% + 技能增益 penUp%
   penUp＝狀態表 penUp 給予的穿透增益，同時作用於物理與魔法穿透（2026-09-29 舊版技能移除後，目前沒有技能授予它；保留供之後的技能／狀態使用）。
   buffVal 定義於 combat.js（同時載入；獨立載入 formula.js 的測試環境以 typeof 保護）。 */
function penBuffValue(ent) {
  return (typeof buffVal === 'function' && ent) ? (buffVal(ent, 'penUp') || 0) : 0;
}
function effectivePPen(st, ent) { return ((st && st.pPen) || 0) + penBuffValue(ent); }
function effectiveMPen(st, ent) { return ((st && st.mPen) || 0) + penBuffValue(ent); }

/* ---- 共用攻擊流程（傷害結算總公式） ----
   結算順序：命中 → 防禦減傷（含破甲/穿透）→ 物/魔抗性 → 技能屬性化（元素抗性＋屬性傷害提升）
           → ±20% 浮動 → 暴擊 → 元素附加 → 元素特效（屬性化段＋附加段合計判定）
           → 真實傷害 → 對普通/菁英/BOSS 加成 → 對屬性敵人加成
           → 總傷害額外增幅 → 範圍傷害增幅 → 格擋 → 聖佑 → 全局減傷 → 敵種傷害抗性 → 對屬性敵人抗性
           → 護盾吸收 → 扣血 → 反震
   aCfg: { atk, dmgType('phys'|'magic'|'both'), level, critRate, critDmg, hit, sunder, pen,
     trueDmgPct, skillElem, skillElemMix, skillElemDmgUpPct, elemAtk, elemDmgPct, elemDmgUp,
     eliteDmg, bossDmg, normalDmg, totalDmgPct, aoeDmg, isArea, isSkill, dmgVsElem, attr, isElite, isBoss, isPlayer }
         （skillElem = 技能屬性化：本體傷害段整段歸屬該屬性，於防禦/抗性之後、
           浮動與暴擊之前套用元素抗性與屬性傷害提升；因此屬性傷害吃得到暴擊倍率）
         （skillElemMix = 多屬性本體歸屬比例；skillElemDmgUpPct = 已加權合計的本體增傷%，
           只取代本體的逐系提升，裝備與天賦附傷仍使用原本各系提升）
         （elemAtk = 固定值元素攻擊；elemDmgPct = 5/9 轉天賦附傷%，按當次傷害附加）
         （elemDmgUp = 屬性傷害提升% {fire..earth}：自身該屬性元素傷害合計 ×(1+%)，僅玩家攻擊端傳入）
         （eliteDmg/bossDmg/normalDmg = 已含天賦「額外」乘算後的敵種傷害加成總合）
         （totalDmgPct = 7/10 轉天賦「總傷害額外增加」%，攻擊端最終獨立乘區）
         （isElite/isBoss = 攻擊者自身敵種，attr = 攻擊者屬性標籤，供防守方敵種/屬性抗性選值）
         （dmgVsElem = 對屬性敵人傷害%合計 {fire..earth}，對 dCfg.attr 對應屬性的敵人生效）
   dCfg: { def, mdef, level, dodge, blockRate, blockDmgRed, pRes, mRes, resist{六元素+ctrl},
           ctrlRes, ccFactor, tenacity, thornsPct, maxHp, isElite, isBoss, towerBoss, attr,
           normalDmgRed, eliteDmgRed, bossDmgRed, resVsElem{fire..earth} }
         （tenacity = 防守方韌性%：折減被爆擊機率［暴擊段］與被控場機率［resistCtrl］；
           ccFactor 另含韌性對控場「持續時間」的縮短）
   回傳 { dmg, crit, miss, blocked, killed, thorns, heal, procs[],
          randomDamageMultiplier, highCritRandomRoll }                   */
var CRIT_HIGH_RANDOM_MULTIPLIER = 1.195; // 暴擊且隨機倍率達 119.5% 時，使用高倍率暴擊飄字樣式
/* 高塔（封魔塔）BOSS 的單次生命傷害上限（% 最大生命）；護盾吸收仍由各傷害流程先處理，只有實際扣血量受限。
   2026-11-09 使用者決策：20% → 5%。例外只有兩種：
     ・特殊技能指定：技能自己寫明對 BOSS 扣多少（如【地爆天星】的 BOSS 欄），
       呼叫 applyEnemyHpDamage(..., { towerCapExempt: true }) 不經此上限
     ・本機 GM 最終扣血覆寫（gmDamageOverrideAmount），原本就跳過此上限 */
var TOWER_BOSS_DAMAGE_CAP_PCT = 5;
function towerBossHpDamage(ent, damage) {
  var amount = Math.max(0, Number(damage) || 0);
  if (!ent || !ent.towerBoss || !(ent.maxHp > 0)) return amount;
  return Math.min(amount, ent.maxHp * TOWER_BOSS_DAMAGE_CAP_PCT / 100);
}
/* GM 資源鎖定是執行期測試旗標，不進入存檔；玩家戰鬥實體沿用「沒有 maxHp」辨識，
   與魔法盾、既有 god 鎖血和 tickStatuses 的口徑一致。 */
function gmHpLockActive(ent) {
  return !!(ent && !(ent.maxHp > 0) && typeof GM_TEST !== 'undefined' && GM_TEST && GM_TEST.hpLock);
}
function gmHpFloor(ent) {
  return ent && !(ent.maxHp > 0) && typeof GM_TEST !== 'undefined' && GM_TEST && GM_TEST.god ? 1 : 0;
}
function gmMpLockActive(ent) {
  return !!(ent && typeof GM_TEST !== 'undefined' && GM_TEST && GM_TEST.mpLock);
}
/* GM 最終扣血覆寫：讀取執行期旗標，不改屬性或存檔；null＝走正常傷害管線。 */
function gmDamageOverrideAmount(ent) {
  var cfg = typeof GM_TEST !== 'undefined' && GM_TEST && GM_TEST.damageOverride;
  if (!cfg || !ent || !(ent.maxHp > 0) || !Number.isFinite(cfg.value) || cfg.value < 0) return null;
  if (ent._el && typeof GT === 'number' && ent._el.invulnUntil > GT) return null;
  if (cfg.mode === 'fixed') return cfg.value;
  if (cfg.mode === 'percent' && cfg.value <= 100) return ent.maxHp * (cfg.value / 100);
  return null;
}
/* 系統內建隱藏設定：「直接扣減目標生命百分比」類效果（占敵人最大生命 N% 的扣血／流血）對 BOSS 的倍率。
   不進設定表。⚠️ 新增這類效果時，扣血量必須乘 bossPctHpFactor(目標)；
   清單見 docs/BOSS_PCT_HP_EFFECTS.md。 */
var BOSS_PCT_HP_DAMAGE_MULT = 0.5;
function bossPctHpFactor(ent) {
  return (ent && (ent.isBoss || ent.towerBoss)) ? BOSS_PCT_HP_DAMAGE_MULT : 1;
}
// 非 resolveHit 的直接傷害也必須經過同一個高塔 BOSS 上限。
// opts.fixedPct＝這一筆是「固定扣最大生命 N%」：不吃任何增傷乘區（海淵葬界的易傷等），
// 目前只有超神【地爆天星】（2026-10-26 使用者決策）。
// opts.towerCapExempt＝特殊技能指定的 BOSS 扣血量，不受高塔 BOSS 單次 5% 上限（2026-11-09 使用者決策）。
function applyEnemyHpDamage(ent, damage, drainHits, opts) {
  if (ent && typeof effectActive === 'function' && effectActive(ent, 'invuln')) return 0;
  HIT_DIRECT++;
  var wasAlive = ent && ent.hp > 0;
  var amount = Math.max(0, Number(damage) || 0);
  var invasion = typeof demonRealmRun === 'function' ? demonRealmRun() : null;
  if (invasion && ent) {
    if (ent._demonWave) {
      var weak = demonRealmEffect('stats-03');
      if (weak) amount *= demonRealmFraction(weak.reductionPct);
      amount = demonRealmGuardian(invasion, ent, amount);
    } else if (ent === FIELD.player) amount *= demonRealmRate('stats-05', 'damageTakenIncreasePct');
  }
  if (!(opts && opts.fixedPct) && ent && ent.maxHp > 0 && typeof skill2AbyssDamageTakenMultiplier === 'function') {
    amount *= skill2AbyssDamageTakenMultiplier(ent);
  }
  if (ent && !(ent.maxHp > 0) && typeof skill2RebirthDamageTakenMultiplier === 'function') {
    amount *= skill2RebirthDamageTakenMultiplier(ent);
  }
  if (!(opts && opts.towerCapExempt)) amount = towerBossHpDamage(ent, amount);
  // 菁英詞條（js/elite.js）：減傷／無敵／鏈結分擔；持續傷害與衍生傷害也要吃到
  if (ent && ent.affixes && typeof eliteIncomingDamage === 'function') amount = eliteIncomingDamage(ent, amount, null);
  var gmDamage = gmDamageOverrideAmount(ent);
  if (gmDamage !== null && damage > 0) {
    // 持續傷害可能將多跳合批；每跳仍各算一次覆寫，不因 Tick 合批少算。
    amount = gmDamage * (drainHits > 0 ? drainHits : 1);
  }
  if (ent) {
    if (gmHpLockActive(ent) || ent._sgRevival) amount = 0;
    /* GM 鎖血（僅本機 GM 指令 god → js/gm_exec.js）：我方生命最低鎖 1。
       只對玩家戰鬥實體生效——實體判別沿用 tickStatuses 慣例（敵人才有 maxHp）。 */
    var gmFloor = gmHpFloor(ent);
    /* 新版技能【魔法盾】（大地守護 T5）：持續傷害等「不經 resolveHit 的直接扣血」
       同樣是「你的生命減少」。玩家實體以「沒有 maxHp」辨識（沿用 tickStatuses 慣例）。 */
    if (amount > 0 && !(ent.maxHp > 0) && typeof skills2ManaShieldAbsorb === 'function') {
      amount = Math.max(0, amount - skills2ManaShieldAbsorb(ent, amount));
    }
    if (amount > 0 && !(ent.maxHp > 0) && typeof legendaryIncomingDamageMultiplier === 'function') {
      amount *= legendaryIncomingDamageMultiplier(ent);
      amount = legendaryDeferHit(ent, amount, getStats().hp);
    }
    var hpBeforeDirect = ent.hp;
    ent.hp = Math.max(gmFloor, ent.hp - amount);
    // 持續／衍生傷害同樣會暴露玩家位置，與視野發現共用警戒轉換。
    if (wasAlive && amount > 0 && ent.maxHp > 0 && typeof bfAlertEnemy === 'function') bfAlertEnemy(ent);
    if (!(ent.maxHp > 0) && typeof sgWarGodBodyOnDamaged === 'function') sgWarGodBodyOnDamaged(hpBeforeDirect - ent.hp, ent);
    // 新版技能【血飲術】反噬：持續傷害／衍生傷害等直接扣血也是「敵人受傷」
    //（僅敵方實體＝有 maxHp；玩家自身流血不通知，天然阻斷遞迴）
    if (wasAlive && amount > 0 && ent.maxHp > 0 && typeof playerDrainOnDamage === 'function') {
      playerDrainOnDamage(ent, amount, null, drainHits);
    }
    if (amount > 0 && ent.maxHp > 0 && typeof skills2OnEnemyDamaged === 'function') {
      skills2OnEnemyDamaged(ent, amount);
    }
    if (amount > 0 && ent.affixes && typeof eliteOnDamaged === 'function') eliteOnDamaged(ent, amount, null);
    if (invasion && ent._demonWave) demonRealmEnemyHitDamage(ent, Math.max(0, hpBeforeDirect - ent.hp), opts);
  }
  return amount;
}
/* 玩家對敵人的傷害計算累計次數：FPS 疊層的「命中 N/s」讀 HIT_CALLS＋HIT_DIRECT（Worker 以遊戲秒換算）。
   平衡調整要看的是「每秒算了幾次傷害」，連鎖類技能一秒上千次，這是 Worker 單步成本的主要來源。
   HIT_CALLS＝進 resolveHit 的玩家攻擊（含未命中）；HIT_DIRECT＝不經 resolveHit 的直接傷害，
   一律從 applyEnemyHpDamage 出去（衍生傷害、持續傷害跳段、傳奇、潛能、符文真言），兩者不重複。 */
var HIT_CALLS = 0;
var HIT_DIRECT = 0;
/* 範圍傷害%為獨立乘區；未提供、非有限值或負加成都不產生額外增傷。 */
function areaDamageMultiplier(value) {
  var pct = Number(value);
  return 1 + (isFinite(pct) ? Math.max(0, pct) : 0) / 100;
}

// 只索引同一份玩家屬性快照中有附傷的元素，順序沿用 ELEMENTS。
// 其他攻擊組態（敵人、臨時覆寫等）照常讀完整清單。屬性重算後立即換表。
function attackElementKeys(aCfg, elem, pct) {
  if (!aCfg.isPlayer || typeof SG_STEP_ATTACKS === 'undefined' || !SG_STEP_ATTACKS ||
      typeof _statsCache === 'undefined' || !_statsCache ||
      elem !== _statsCache.elemAtk || pct !== _statsCache.elemDmgPct) return ELEMENTS;
  var step = SG_STEP_ATTACKS;
  if (step.elemStats !== _statsCache || step.elemAtk !== elem || step.elemPct !== pct) {
    step.elemStats = _statsCache;
    step.elemAtk = elem;
    step.elemPct = pct;
    step.elemKeys = ELEMENTS.filter(function (key) { return (elem && elem[key]) || (pct && pct[key]); });
  }
  return step.elemKeys;
}

function skillElementPart(aCfg, res, key, amount) {
  var part = amount * elementalResistanceMultiplier(res, key, aCfg.level || 1);
  // 雙屬性技能可傳入已加權合計的增傷；基礎傷害僅分攤一次，增傷係數不正規化。
  var up = typeof aCfg.skillElemDmgUpPct === 'number' && isFinite(aCfg.skillElemDmgUpPct)
    ? aCfg.skillElemDmgUpPct : (aCfg.elemDmgUp && aCfg.elemDmgUp[key]) || 0;
  if (up) part *= 1 + up / 100;
  if (aCfg.skillElemAmp && aCfg.skillElemAmp[key]) part *= aCfg.skillElemAmp[key];
  return part;
}

function resolveHit(attacker, defender, aCfg, dCfg) {
  if (aCfg && aCfg.isPlayer) HIT_CALLS++;
  var invasion = typeof demonRealmRun === 'function' ? demonRealmRun() : null;
  var defenderWasAlive = defender.hp > 0;
  var out = { dmg: 0, crit: false, miss: false, blocked: false, killed: false, thorns: 0, heal: 0, shield: 0, absorbed: 0, manaShield: 0, procs: [] };
  // 命中率 = clamp(攻擊者命中 - 防守者閃避, 下限, 上限)；玩家命中已含基礎值。
  var attackerHit = Number(aCfg.hit);
  if (!isFinite(attackerHit)) attackerHit = 100;
  var defenderDodge = Number(dCfg.dodge);
  if (!isFinite(defenderDodge)) defenderDodge = 0;
  /* 絕對閃避（超神進化【幻影八方陣】）：與命中率無關的獨立擲骰，先於命中判定。
     一般閃避是「命中率 − 閃避」且夾在 5%~100%，因此再高的閃避也擋不掉 5% 的保底命中；
     「絕對閃避」的語意就是繞過那個保底，所以必須放在這一行之前，不能併進 dodge。 */
  if (dCfg.absDodge > 0 && chance(dCfg.absDodge)) {
    out.miss = true;
    if (invasion && defender === FIELD.player && attacker._demonWave) demonRealmEnemyHit(invasion, attacker, out, false);
    return out;
  }
  var hitChance = clamp(attackerHit - defenderDodge, 5, 100);
  if (!chance(hitChance)) {
    out.miss = true;
    if (invasion && defender === FIELD.player && attacker._demonWave) demonRealmEnemyHit(invasion, attacker, out, false);
    return out;
  }
  if (dCfg.invuln) { out.invuln = true; return out; }
  // Recovery procs are based on the attacker's current HP, never on dealt damage.
  var attackerCurrentHp = Math.max(0, Number(attacker && attacker.hp) || 0);
  // 防禦選型（物理/魔法）＋破甲＋穿透：有效防禦 = 防禦 × (1-破甲%) × (1-忽略防禦%)
  // 忽略防禦% 由穿透經 penIgnoreRatio 換算（不再等於穿透%本身）；飽和曲線，不會到 100%，也不轉增傷。
  // 穿透看（受攻擊者 − 攻擊者）的等級差；防禦比例減傷只依有效防禦與參數 a。
  var attackerLevel = aCfg.level || 1;
  var defenderLevel = dCfg.level || 1;
  var elementalPen = invasion && aCfg.isPlayer && (aCfg.skillElem || aCfg.skillElemMix) && demonRealmEffect('stats-25');
  var penetration = elementalPen ? demonRealmFraction(elementalPen.reductionPct) : 1;
  var dmg = 0;
  if (aCfg.dmgType !== 'magic') {
    var pIgnore = penIgnoreRatio(penetration === 1 ? aCfg.pen : (aCfg.pen || 0) * penetration, attackerLevel, defenderLevel);
    var pDef = (dCfg.def || 0) * (1 - (aCfg.sunder || 0) / 100) * penDefMultiplier(pIgnore);
    var pDmg = dCfg.isPlayer
      ? playerDamageAfterDefense(aCfg.atk, pDef, attackerLevel, defenderLevel)
      : (aCfg.atk || 0) * (1 - defReduction(pDef, attackerLevel, defenderLevel));
    pDmg *= 1 - physicalResistanceReduction(dCfg.pRes, aCfg.level || 1);   // 物理抗性：結算防禦後套用抗性曲線
    dmg += pDmg;
  }
  if (aCfg.dmgType === 'magic' || aCfg.dmgType === 'both') {
    var mPen = (aCfg.dmgType === 'both') ? (aCfg.mPen || 0) : (aCfg.pen || 0);
    var mIgnore = penIgnoreRatio(penetration === 1 ? mPen : (mPen || 0) * penetration, attackerLevel, defenderLevel);
    var baseMAtk = (aCfg.dmgType === 'both') ? (aCfg.matk || 0) : (aCfg.atk || 0);
    var mDef = (dCfg.mdef || 0) * (1 - (aCfg.sunder || 0) / 100) * penDefMultiplier(mIgnore);
    var mDmg = dCfg.isPlayer
      ? playerDamageAfterDefense(baseMAtk, mDef, attackerLevel, defenderLevel)
      : baseMAtk * (1 - defReduction(mDef, attackerLevel, defenderLevel));
    mDmg *= 1 - magicResistanceReduction(dCfg.mRes, aCfg.level || 1);   // 魔法抗性：結算防禦後套用抗性曲線
    dmg += mDmg;
  }
  /* ---- 技能屬性化（skillElem）----
     技能標籤為某屬性時，本體傷害段整段即為該屬性傷害（不再拆成「純魔法段＋元素附加段」）。
     位置在防禦/物魔抗之後、浮動與暴擊之前：套對應元素抗性與自身屬性傷害提升%，
     之後照常吃浮動、暴擊、對敵種/對屬性敵人/總傷加成。 */
  var skillElemParts = null;       // {屬性鍵: 該系傷害值}；供元素特效與後續縮放使用
  var skillElemBase = 0;           // 屬性化後、浮動與暴擊前的合計值（縮放基準）
  var reflectElements = invasion && aCfg.isPlayer && defender._demonWave && demonRealmEffect('enemy-07');
  // 單一元素不需為每一擊建立只有一個鍵的權重表。
  var singleElem = !aCfg.skillElemMix && aCfg.skillElem;
  var skillMix = singleElem ? null : skillElemMixOf(aCfg);
  if ((singleElem || skillMix) && dmg > 0) {
    var sRes = dCfg.resist || {};
    // 只有元素特效會讀取各系小計。關閉時仍逐系套用抗性與增傷，但免建表及二次縮放。
    if (ELEM_PROC_ENABLED || reflectElements) skillElemParts = {};
    if (singleElem) {
      skillElemBase = skillElementPart(aCfg, sRes, singleElem, dmg);
      if (skillElemParts) skillElemParts[singleElem] = skillElemBase;
    } else {
      for (var sk in skillMix) {
        var part = skillElementPart(aCfg, sRes, sk, dmg * skillMix[sk]);
        if (skillElemParts) skillElemParts[sk] = part;
        skillElemBase += part;
      }
    }
    dmg = skillElemBase;
  }
  var randomDamageMultiplier = rnd(DAMAGE_VARIANCE_MIN, DAMAGE_VARIANCE_MAX);
  dmg *= randomDamageMultiplier;   // 傷害浮動 80%～120%
  out.randomDamageMultiplier = randomDamageMultiplier;
  // 暴擊：傷害 × 暴傷%（基礎值見屬性表）；神鑄特效【破滅】暴擊時機率翻倍
  // 防守方韌性折減被爆擊機率：實際爆擊率 = 攻擊者爆擊率 × (1 - 韌性%)
  //（敵方暴擊率 × (1 - 玩家韌性)；怪物無韌性欄位，玩家攻擊端不受影響）
  var effCritRate = Math.max(0, Number(aCfg.critRate) || 0) * (1 - clamp(Number(dCfg.tenacity) || 0, 0, 100) / 100);
  if (chance(effCritRate)) {
    dmg *= (aCfg.critDmg || 150) / 100; out.crit = true;
    out.highCritRandomRoll = randomDamageMultiplier >= CRIT_HIGH_RANDOM_MULTIPLIER - 1e-12;
    if (aCfg.annihilate && chance(aCfg.annihilate)) { dmg *= 2; out.procs.push(STR(560)); }
  }
  // 技能屬性化各段同步吃到浮動與暴擊（供元素特效以最終屬性傷害值判定）
  if (skillElemParts && skillElemBase > 0) {
    var sScale = dmg / skillElemBase;
    for (var sk2 in skillElemParts) skillElemParts[sk2] *= sScale;
  }
  // 元素附加（各自受對應抗性影響）
  // 每系元素值 = 固定值元素攻擊 + 附傷基底 × 天賦附傷%；附傷基底 = 元素附加前的當次傷害（含防禦/抗性/浮動/暴擊）
  var elemTotals = skillElemParts;   // 技能屬性化段先入列，稍後與附加段合併判定元素特效
  var elem = aCfg.elemAtk || null;
  var elemPct = aCfg.elemDmgPct || null;
  if (elem || elemPct) {
    var res = dCfg.resist || {};
    var attachBase = dmg;
    // 玩家承受元素攻擊時，先比照「魔法傷害」吃魔防＋魔抗（含破甲/穿透），最後才套對應屬性抗性；
    // 怪物承受端維持原本設計（僅受對應屬性抗性影響），避免動到玩家的元素輸出。
    var elemMagicMit = 1;
    if (dCfg.isPlayer) {
      var elemMPen = (aCfg.dmgType === 'both') ? (aCfg.mPen || 0) : (aCfg.pen || 0);
      var elemMIgnore = penIgnoreRatio(elemMPen, attackerLevel, defenderLevel);
      var elemMDef = (dCfg.mdef || 0) * (1 - (aCfg.sunder || 0) / 100) * penDefMultiplier(elemMIgnore);
      elemMagicMit = (1 - defReduction(elemMDef, attackerLevel, defenderLevel)) *
        (1 - magicResistanceReduction(dCfg.mRes, aCfg.level || 1));
    }
    var elemKeys = attackElementKeys(aCfg, elem, elemPct);
    for (var i = 0; i < elemKeys.length; i++) {
      var ek = elemKeys[i];
      var ev = (elem && elem[ek] || 0) + attachBase * (elemPct && elemPct[ek] || 0) / 100;
      if (!ev) continue;
      // 屬性傷害提升：自身該屬性元素傷害合計 ×(1+%)（元素特效的衍生值——連鎖電擊/中毒/暗影汲取——一併放大）
      if (aCfg.elemDmgUp && aCfg.elemDmgUp[ek]) ev *= 1 + aCfg.elemDmgUp[ek] / 100;
      var edmg = ev * elemMagicMit * elementalResistanceMultiplier(res, ek, aCfg.level || 1);
      dmg += edmg;
      if (ELEM_PROC_ENABLED || reflectElements) {
        if (!elemTotals) elemTotals = {};
        elemTotals[ek] = (elemTotals[ek] || 0) + edmg;
      }
    }
  }
  // 元素特效：以「技能屬性化段＋元素附加段」的該系合計值判定，每系只觸發一次
  // 冰 減速｜雷 追加連鎖電擊｜毒 中毒｜光 淨化自身｜暗 汲取回復｜地 岩甲護盾（係數 → ELEM_PROC）
  // 暗的回復與地的護盾同樣只回報數值（out.heal / out.shield），實際套用在呼叫端（js/combat.js）。
  if (elemTotals && ELEM_PROC_ENABLED) {
    var ccF = (dCfg.ccFactor === undefined) ? 1 : dCfg.ccFactor;
    for (var pi = 0; pi < ELEMENTS.length; pi++) {
      var pk = ELEMENTS[pi];
      var pv = elemTotals[pk] || 0;
      if (pv <= 0) continue;
      if (pk === 'ice' && chance(ELEM_PROC.iceSlowChance) && !resistCtrl(dCfg)) { if (applyEffect(defender, 'slow', ELEM_PROC.iceSlowDur * ccF) && ccLockOn(defender, 'aspd')) out.procs.push(STR(561)); } // 狀態照上，但攻速控場已遞減歸零時不誤報
      else if (pk === 'lightning' && chance(ELEM_PROC.lightningChance)) { dmg += pv * ELEM_PROC.lightningChainMult; out.procs.push(STR(562)); }
      else if (pk === 'poison' && chance(ELEM_PROC.poisonChance)) { applyPoison(defender, pv * ELEM_PROC.poisonTickMult, ELEM_PROC.poisonDur); out.procs.push(STR(7)); }
      else if (pk === 'light' && chance(ELEM_PROC.lightCleanseChance)) { cleanse(attacker); out.procs.push(STR(563)); }
      else if (pk === 'dark') { out.heal += attackerCurrentHp * ELEM_PROC.darkDrainMult; } // 暗影汲取
      else if (pk === 'earth' && chance(ELEM_PROC.earthShieldChance)) { out.shield += attackerCurrentHp * ELEM_PROC.earthShieldMult; out.procs.push(STR(564)); }
    }
  }
  // 真實傷害（無視防禦與抗性）= 攻擊力 × 真傷%
  if (aCfg.trueDmgPct) dmg += aCfg.atk * aCfg.trueDmgPct / 100;
  var damageBeforeMultipliers = dmg;
  // 對敵種傷害：加成總合已含 3/6/8 轉天賦的「額外」乘算（總合 ×(1+天賦%)，computeStats）。
  var typeDmg = dCfg.isBoss ? (aCfg.bossDmg || 0)
    : (dCfg.isElite ? (aCfg.eliteDmg || 0) : (aCfg.normalDmg || 0));
  if (typeDmg) dmg *= 1 + typeDmg / 100;
  // 對屬性敵人傷害：防守方帶屬性標籤（attr）時，乘 (1 + 對應「對X屬性傷害%」合計/100)
  var attrDmg = (aCfg.dmgVsElem && dCfg.attr) ? (aCfg.dmgVsElem[dCfg.attr] || 0) : 0;
  if (attrDmg) dmg *= 1 + attrDmg / 100;
  // 總傷害額外增幅（7/10 轉天賦）：攻擊端最終獨立乘區。
  if (aCfg.totalDmgPct) dmg *= 1 + aCfg.totalDmgPct / 100;
  // 範圍由傷害段標記；不依命中人數，不改傷害半徑、次數或命中時序。
  if (aCfg.isPlayer && aCfg.isSkill && aCfg.isArea) dmg *= areaDamageMultiplier(aCfg.aoeDmg);
  // 傳奇特效最終輸出乘區（受控增傷、無盾／低血增傷、狂暴、凍傷）。
  if (typeof legendaryOutgoingDamageMultiplier === 'function') {
    dmg *= legendaryOutgoingDamageMultiplier(attacker, defender, aCfg);
  }
  // 新版技能【嗜血狂怒】最終輸出乘區（狂怒／血飲術／狂血盛宴，js/skills2.js；僅玩家攻擊端）
  if (aCfg.isPlayer && typeof skill2RageDamageMultiplier === 'function') {
    dmg *= skill2RageDamageMultiplier(attacker);
  }
  if (aCfg.isPlayer && aCfg.isSkill && typeof skill2FrenzySkillDamageMultiplier === 'function') {
    dmg *= skill2FrenzySkillDamageMultiplier(attacker);
  }
  // 新版技能【岩甲增幅】（岩甲術 T6，js/skills2.js）：損失護盾換得的總傷害乘算
  if (aCfg.isPlayer && typeof skill2RockAmpPct === 'function') {
    var rockAmp = skill2RockAmpPct(attacker);
    if (rockAmp > 0) dmg *= 1 + rockAmp / 100;
  }
  // 格擋（機率減傷）：機率與減傷上限共用 STAT_CAPS，0 代表不設上限。
  var blockChance = capValue(dCfg.blockRate || 0, STAT_CAPS.blockRate);
  if (blockChance > 0 && chance(blockChance)) {
    // 傳奇【不屈護衛】的額外格擋減傷加在上限之後（可突破上限）
    dmg *= 1 - Math.min(100, blockDmgReduction(dCfg.blockDmgRed || 0, dCfg.blockDmgRedCap) + (dCfg.blockDmgRedExtra || 0)) / 100;
    out.blocked = true;
  }
  // 神鑄特效【聖佑】：受到的所有傷害按比例降低（上限見特效設定）
  if (dCfg.dmgRed) dmg *= 1 - clamp(dCfg.dmgRed, 0, GODFORGED_SANCTUARY_RED_CAP) / 100;
  /* 新版技能的我方減傷乘區（大地守護【傷害減免】×岩甲術【天地逆返】，js/skills2.js）。
     刻意與【聖佑】的 dmgRed 分開：那條是加算池且夾 50% 上限，混在一起會互相吃掉空間。 */
  if (dCfg.isPlayer && typeof skill2DamageTakenMultiplier === 'function') {
    dmg *= skill2DamageTakenMultiplier(defender, attacker);
  }
  if (dCfg.isPlayer && typeof legendaryIncomingDamageMultiplier === 'function') {
    dmg *= legendaryIncomingDamageMultiplier(defender);
  }
  if (!dCfg.isPlayer && typeof skill2AbyssDamageTakenMultiplier === 'function') {
    dmg *= skill2AbyssDamageTakenMultiplier(defender);
  }
  // 全局減傷：所有既有傷害計算完成後才套用，之後才進入最低傷害與護盾結算。
  if (dCfg.globalDmgRed) dmg *= globalDamageMultiplier(dCfg.globalDmgRed);
  // 敵種傷害抗性：依攻擊者敵種（普通/菁英/BOSS）選用對應抗性值，於全局減傷之後的最末端套用。
  var typeRedTotal = aCfg.isBoss ? (dCfg.bossDmgRed || 0)
    : (aCfg.isElite ? (dCfg.eliteDmgRed || 0) : (dCfg.normalDmgRed || 0));
  if (typeRedTotal > 0) dmg *= 1 - enemyTypeDamageReduction(typeRedTotal, aCfg.level || 1);
  // 對屬性敵人抗性（8 轉天賦）：攻擊者帶屬性標籤時，依對應抗性值套用敵種抗性同曲線的減傷。
  var attrRedTotal = (dCfg.resVsElem && aCfg.attr) ? (dCfg.resVsElem[aCfg.attr] || 0) : 0;
  if (attrRedTotal > 0) dmg *= 1 - enemyTypeDamageReduction(attrRedTotal, aCfg.level || 1);
  if (invasion && aCfg.isPlayer && defender._demonWave) {
    var weak = demonRealmEffect('stats-03');
    if (weak) dmg *= demonRealmFraction(weak.reductionPct);
  }
  if (invasion && defender === FIELD.player) dmg *= demonRealmRate('stats-05', 'damageTakenIncreasePct');
  dmg = Math.max(DAMAGE_MIN, Math.round(dmg));   // 最低傷害由參數表決定
  if (invasion && defender._demonWave) dmg = demonRealmGuardian(invasion, defender, dmg);
  // 菁英詞條（js/elite.js）：減傷／無敵／鏈結分擔等「菁英受到傷害」的最終修正；非菁英或未載入時零成本
  if (!dCfg.isPlayer && defender.affixes && typeof eliteIncomingDamage === 'function') {
    dmg = eliteIncomingDamage(defender, dmg, attacker);
  }
  // 符文真言【單次受傷上限】：玩家為防守方時，單次傷害最多為最大生命的 N%（護盾吸收之前）
  if (dCfg.isPlayer && dCfg.maxHitPct > 0 && dCfg.maxHp > 0) {
    dmg = Math.min(dmg, Math.max(1, Math.round(dCfg.maxHp * dCfg.maxHitPct / 100)));
  }
  // 戰神體使用本次扣盾前的上限；破盾會在下方立即清空 shieldMax。
  var shieldMaxBeforeHit = dCfg.isPlayer ? Math.max(0, defender.shieldMax || 0, defender.shield || 0) : 0;
  var gmDamage = aCfg.isPlayer && !dCfg.isPlayer ? gmDamageOverrideAmount(defender) : null;
  // 護盾吸收
  if (gmDamage === null && defender.shield && defender.shield > 0) {
    var shieldRate = invasion && defender === FIELD.player && attacker._demonWave ? demonRealmEffect('enemy-19') : null;
    var shieldScale = shieldRate ? Math.max(0.01, shieldRate.shieldDamagePct / 100) : 1;
    out.absorbed = Math.min(defender.shield, dmg * shieldScale);
    defender.shield = Math.max(0, defender.shield - out.absorbed);
    if (defender.shield <= 0) {
      defender.shieldMax = 0;
      defender.shieldMaxVersion = SHIELD_MAX_VERSION;
    }
    dmg -= out.absorbed / shieldScale;
  }
  dmg = gmDamage === null ? towerBossHpDamage(defender, dmg) : gmDamage;
  /* 新版技能【魔法盾】（大地守護 T5，js/skills2.js）：護盾吸收之後、扣生命之前，
     把一部分傷害改由法力承擔；manaRed 只降低實際扣除的 MP，不改變轉換的生命傷害量。 */
  if (dCfg.isPlayer && dmg > 0 &&
      (typeof skills2ManaShieldResult === 'function' || typeof skills2ManaShieldAbsorb === 'function')) {
    var manaResult;
    if (typeof skills2ManaShieldResult === 'function') {
      manaResult = skills2ManaShieldResult(defender, dmg);
    } else {
      var legacyManaDamage = skills2ManaShieldAbsorb(defender, dmg);
      manaResult = { damage: legacyManaDamage, mana: legacyManaDamage };
    }
    if (manaResult.damage > 0) {
      dmg = Math.max(0, dmg - manaResult.damage);
      out.manaShield = manaResult.mana;
    }
  }
  if (dCfg.isPlayer && gmHpLockActive(defender)) dmg = 0;
  if (dCfg.isPlayer && typeof legendaryDeferHit === 'function') dmg = legendaryDeferHit(defender, dmg, dCfg.maxHp);
  out.hpDamage = dmg;
  var hpBeforeHit = defender.hp;
  defender.hp -= dmg;
  // GM 鎖血（僅本機 GM 指令 god）：我方生命最低鎖 1，不進入下方致死分支；HP_lock 直接不扣血
  if (dCfg.isPlayer && gmHpFloor(defender) && defender.hp < 1) defender.hp = 1;
  var actualHpLoss = Math.max(0, hpBeforeHit - Math.max(0, defender.hp));
  out.dmg = dmg + out.absorbed; // 統計上含護盾吸收量
  if (defenderWasAlive && !dCfg.isPlayer && out.dmg > 0 && typeof bfAlertEnemy === 'function') bfAlertEnemy(defender);
  // 菁英詞條（js/elite.js）：受傷後的反應（反震、生命鏈結分攤、狂暴門檻…）
  if (!dCfg.isPlayer && defender.affixes && out.dmg > 0 && typeof eliteOnDamaged === 'function') {
    eliteOnDamaged(defender, out.dmg, attacker);
  }
  if (defender.hp <= 0) {
    // 神鑄特效【不朽】：致命攻擊時機率保留 1 點生命並回復一定比例最大生命（有內部冷卻）
    if (dCfg.undying && (!defender._undyingAt || GT - defender._undyingAt >= GODFORGED_UNDYING_COOLDOWN_SEC) && chance(dCfg.undying)) {
      defender._undyingAt = GT;
      defender.hp = Math.max(1, Math.round((dCfg.maxHp || 1) * 0.3));
      out.procs.push(STR(47));
    } else {
      defender.hp = 0; out.killed = true;
    }
  }
  if (dCfg.isPlayer && typeof sgWarGodBodyOnDamaged === 'function') sgWarGodBodyOnDamaged(actualHpLoss, defender, out.absorbed, shieldMaxBeforeHit);
  if (dCfg.isPlayer && out.absorbed > 0 && typeof sgValgrOnShieldLost === 'function') sgValgrOnShieldLost(out.absorbed);
  // 所有普通／技能命中共用一次汲取；同一擊的物理與附加元素不重複計次。
  if (aCfg.isPlayer && defenderWasAlive && typeof playerDrainOnDamage === 'function') {
    playerDrainOnDamage(defender, out.dmg, attacker, undefined, aCfg.drainChance);
  }
  // 新版技能【血飲術】反噬：玩家攻擊端的敵方受傷事件通知（js/skills2.js，未啟用時零成本）
  if (aCfg.isPlayer && out.dmg > 0 && typeof skills2OnEnemyDamaged === 'function') {
    skills2OnEnemyDamaged(defender, out.dmg);
  }
  // 傳奇【雷紋刻印】／【冰霜尖刺】：玩家技能命中後的機率觸發（js/legendary.js；未生效時零成本）
  if (aCfg.isPlayer && aCfg.isSkill && !out.miss && out.dmg > 0 && typeof legendaryOnPlayerSkillHit === 'function') {
    legendaryOnPlayerSkillHit(attacker, defender, aCfg, out);
  }
  // 反震（防守方被動）= 防守方最大生命 × 反震%
  if (dCfg.thornsPct && !out.killed) {
    out.thorns = Math.max(1, Math.round(dCfg.maxHp * dCfg.thornsPct / 100 * globalDamageMultiplier(aCfg.globalDmgRed)));
    /* 魔法投射物的反傷由 combat.js 排到投射物命中時結算；其他攻擊維持同步結算。 */
    if (!dCfg.deferThorns) {
      var thornsTargetAlive = attacker.hp > 0;
      if (gmHpLockActive(attacker)) {
        out.thorns = 0;
      } else {
        var hpBeforeThorns = attacker.hp;
        attacker.hp = Math.max(gmHpFloor(attacker), attacker.hp - out.thorns);
        if (aCfg.isPlayer && typeof sgWarGodBodyOnDamaged === 'function') sgWarGodBodyOnDamaged(hpBeforeThorns - attacker.hp, attacker);
      }
      // 反震也是「敵人受傷」：血飲術反噬同樣通知（防守方為玩家＝攻擊者為敵人）
      if (dCfg.isPlayer && thornsTargetAlive && typeof playerDrainOnDamage === 'function') {
        playerDrainOnDamage(attacker, out.thorns, defender);
      }
      if (dCfg.isPlayer && typeof skills2OnEnemyDamaged === 'function') {
        skills2OnEnemyDamaged(attacker, out.thorns);
      }
    }
  }
  if (invasion) {
    if (defender === FIELD.player && attacker._demonWave) demonRealmEnemyHit(invasion, attacker, out, shieldMaxBeforeHit > 0);
    if (aCfg.isPlayer && defender._demonWave && out.dmg > 0) {
      demonRealmEnemyHitDamage(defender, actualHpLoss + out.absorbed, aCfg, elemTotals, damageBeforeMultipliers);
      if (out.crit) demonRealmPlayerCrit(invasion);
    }
  }
  return out;
}

/* ---- 持續傷害（DoT）每一跳的減傷（2026-10-31）----
   DoT 的 dps 是施放當下定版的平坦值、不經 resolveHit，因此命中、閃避、格擋、浮動、爆擊都不走；
   但承受端的「減傷類」乘區在這裡逐跳補上，與 resolveHit 同一套曲線：
     ① 防禦減傷率（有狀態元素或魔法來源走魔防＋魔抗＋該元素抗性，其餘走物防＋物抗；含破甲與穿透）
     ② 神鑄【聖佑】dmgRed（上限同 resolveHit）
     ③ 敵種傷害抗性（依攻擊者敵種）與對屬性敵人抗性
   刻意不含：全局減傷（tickStatuses 已套）、承傷乘數／魔法盾／深淵易傷／重生（applyEnemyHpDamage 已套）、
   以及 resolveHit 的「攻擊力 − 防禦」定值相減——DoT 每跳量只有 dps×間隔，相減會讓小跳量歸零，
   且結果隨作用間隔而變，因此我方承受端也只用比例段 defReduction。
   aCfg：{ level, pen, mPen, sunder, isElite, isBoss, attr }（來源不明時只帶 level）
   dCfg：monsterDefCfg／playerDefCfg 的輸出
   opts：{ elem, magic, skipTypeRed }　回傳：減傷後的傷害量。 */
function dotDamageAfterMitigation(amount, aCfg, dCfg, opts) {
  var dmg = Number(amount) || 0;
  if (dmg <= 0 || !dCfg) return dmg;
  aCfg = aCfg || {};
  opts = opts || {};
  var lvl = aCfg.level || 1;
  var defLvl = dCfg.level || 1;   // 穿透看雙方等級差；防禦比例減傷不看等級
  var sunder = (aCfg.sunder || 0) / 100;
  if (opts.elem || opts.magic) {
    var mPen = (aCfg.mPen !== undefined && aCfg.mPen !== null) ? aCfg.mPen : (aCfg.pen || 0);
    var mDef = (dCfg.mdef || 0) * (1 - sunder) * penDefMultiplier(penIgnoreRatio(mPen, lvl, defLvl));
    dmg *= 1 - defReduction(mDef, lvl, defLvl);
    dmg *= 1 - magicResistanceReduction(dCfg.mRes);
    if (opts.elem) dmg *= elementalResistanceMultiplier(dCfg.resist, opts.elem, lvl);
  } else {
    var pDef = (dCfg.def || 0) * (1 - sunder) * penDefMultiplier(penIgnoreRatio(aCfg.pen || 0, lvl, defLvl));
    dmg *= 1 - defReduction(pDef, lvl, defLvl);
    dmg *= 1 - physicalResistanceReduction(dCfg.pRes);
  }
  if (dCfg.dmgRed) dmg *= 1 - clamp(dCfg.dmgRed, 0, GODFORGED_SANCTUARY_RED_CAP) / 100;
  if (!opts.skipTypeRed) {
    var typeRedTotal = aCfg.isBoss ? (dCfg.bossDmgRed || 0)
      : (aCfg.isElite ? (dCfg.eliteDmgRed || 0) : (dCfg.normalDmgRed || 0));
    if (typeRedTotal > 0) dmg *= 1 - enemyTypeDamageReduction(typeRedTotal, lvl);
    var attrRedTotal = (dCfg.resVsElem && aCfg.attr) ? (dCfg.resVsElem[aCfg.attr] || 0) : 0;
    if (attrRedTotal > 0) dmg *= 1 - enemyTypeDamageReduction(attrRedTotal, lvl);
  }
  return Math.max(0, dmg);
}

/* 控制抵抗判定：完全抵抗暈眩/減速的機率
   控制抵抗% 與韌性% 為兩道獨立擲骰，任一成功即抵抗：總機率 = 1 - (1-控抗%)×(1-韌性%)
  （韌性 60% + 控抗 50% → 1-0.4×0.5 = 80%；怪物 dCfg 無 tenacity 欄位，行為與改版前一致） */
function resistCtrl(dCfg) {
  var r = clamp(Number(dCfg.ctrlRes) || 0, 0, 100);
  var t = clamp(Number(dCfg.tenacity) || 0, 0, 100);
  var total = (1 - (1 - r / 100) * (1 - t / 100)) * 100;
  return total > 0 && chance(total);
}

/* ---- 治療公式 ----
   溢出治療的 SHIELD_OVERFLOW_PCT% 轉為護盾；
   護盾上限 = 最大生命 × SHIELD_HEAL_CAP_PCT% × (1 + 護盾效率%)

   2026-07-30 改版：溢出轉護盾**僅限技能本身的治療效果**。
   生命回復、吸血、元素汲取、過關回復、神鑄回復等非技能來源以 opts.noShield 呼叫，
   溢出直接捨棄（回滿即止）。呼叫端不傳 opts 時維持原行為（技能路徑）。 */
var SHIELD_HEAL_CAP_PCT = 10;   // 治療轉化護盾上限（占最大生命 %）
var SHIELD_OVERFLOW_PCT = 1;    // 溢出治療轉護盾比例（%）
var SHIELD_SKILL_CAP_PCT = 1000; // 技能直接給予的護盾上限（占最大生命 %；10000 = 100 倍生命）
var SHIELD_MAX_VERSION = 2;
function refreshShieldMaxAfterGain(ent, beforeShield) {
  if (!ent) return;
  var shield = Math.max(0, ent.shield || 0);
  if (shield <= 0) {
    ent.shield = 0;
    ent.shieldMax = 0;
    ent.shieldMaxVersion = SHIELD_MAX_VERSION;
    return;
  }
  beforeShield = Math.max(0, beforeShield || 0);
  if (shield > beforeShield || !(ent.shieldMax > 0) || ent.shieldMax < shield) ent.shieldMax = shield;
  ent.shieldMaxVersion = SHIELD_MAX_VERSION;
}
function healPlayer(pEnt, amount, st, opts) {
  if (pEnt && pEnt._sgRevival) return; // 復甦血量由進度唯一控制
  if (typeof demonRealmHealing === 'function') amount = demonRealmHealing(pEnt, amount, st, opts);
  if (amount <= 0) return;
  var space = st.hp - pEnt.hp;
  if (amount <= space) { pEnt.hp += amount; return; }
  pEnt.hp = st.hp;
  var over = amount - Math.max(0, space);
  /* 新版技能（大地守護，js/skills2.js）：溢出的生命是傳奇【生命滋養】與
     超神【光耀之堂】的來源。刻意放在 noShield 判斷**之前**——那個旗標管的是
     「治療溢出轉護盾」這條既有規則，與大地守護的轉換是兩回事；而且回復、吸血
     這些非技能來源（一律帶 noShield）正好就是設計文檔說的「溢出的生命」。 */
  if (over > 0 && typeof skills2OnResourceOverflow === 'function') {
    skills2OnResourceOverflow(pEnt, st, 'hp', over);
  }
  if (opts && opts.noShield) return;   // 非技能來源：溢出不轉護盾
  /* 【戰神屠錄】：溢出轉護盾是護盾的第二條入口，不一起擋的話代價會被整個繞過去。 */
  if (typeof skills2ShieldBlocked === 'function' && skills2ShieldBlocked()) return;
  var cap = st.hp * (SHIELD_HEAL_CAP_PCT / 100) * (1 + (st.shieldEff || 0) / 100);
  var beforeShield = Math.max(0, pEnt.shield || 0);
  var shieldGain = over * (SHIELD_OVERFLOW_PCT / 100);
  if (typeof demonRealmShieldAmount === 'function') shieldGain = demonRealmShieldAmount(pEnt, shieldGain);
  var nextShield = Math.min(cap, beforeShield + shieldGain);
  pEnt.shield = Math.max(beforeShield, nextShield);
  refreshShieldMaxAfterGain(pEnt, beforeShield);
  if (typeof demonRealmShieldGain === 'function') demonRealmShieldGain(pEnt, pEnt.shield - beforeShield);
}

/* ---- 法力入帳的唯一收斂點（比照 healPlayer）----
   2026-08-25 新增。在此之前每個入帳點各自 `Math.min(st.mp, mp + x)`，溢出直接丟掉，
   大地守護的傳奇【魔力滋養】與超神【光耀之堂】因此沒有東西可以接。
   回傳實際入帳量；溢出交給 js/skills2.js 的轉換掛點（未啟用時零成本）。 */
function gainPlayerMana(pEnt, amount, st) {
  if (!pEnt || !st || !(amount > 0)) return 0;
  var space = Math.max(0, (Number(st.mp) || 0) - (Number(pEnt.mp) || 0));
  var gain = Math.min(amount, space);
  pEnt.mp = (Number(pEnt.mp) || 0) + gain;
  var over = amount - gain;
  if (over > 0 && typeof skills2OnResourceOverflow === 'function') {
    skills2OnResourceOverflow(pEnt, st, 'mp', over);
  }
  return gain;
}

/* 直接給予護盾（大地元素特效【岩甲】等非治療來源）。
   沿用技能護盾上限（最大生命 × SHIELD_SKILL_CAP_PCT%）並吃護盾效率%；
   既有護盾已超過上限時只維持、不再往上加。 */
function grantShield(pEnt, amount, st) {
  if (!pEnt || !(amount > 0) || !st) return 0;
  /* 新版技能超神【戰神屠錄】（嗜血狂怒，js/skills2.js）：狂怒期間完全無法獲得護盾。 */
  if (typeof skills2ShieldBlocked === 'function' && skills2ShieldBlocked()) return 0;
  if (typeof demonRealmShieldAmount === 'function') amount = demonRealmShieldAmount(pEnt, amount);
  var before = Math.max(0, pEnt.shield || 0);
  var cap = st.hp * (SHIELD_SKILL_CAP_PCT / 100);
  var next = Math.min(Math.max(before, cap), before + amount * (1 + (st.shieldEff || 0) / 100));
  pEnt.shield = next;
  refreshShieldMaxAfterGain(pEnt, before);
  if (typeof demonRealmShieldGain === 'function') demonRealmShieldGain(pEnt, pEnt.shield - before);
  return Math.max(0, pEnt.shield - before);
}

/* ---- 吸血／吸魔（定值）----
   每次對敵人造成一次傷害，固定回復「吸血值」點生命、「吸魔值」點法力：
     吸血回復 = 吸血值 × 吸血倍率      吸魔回復 = 吸魔值 × 吸魔倍率
   與造成的傷害、最大生命、每秒生命回復／法力恢復完全無關，單獨計算。
   吸血值／吸魔值是裝備詞條、寶石等聚合出來的屬性（st.lifesteal／st.manaSteal，不設上限）；
   舊版的百分比以 1%＝1 轉成定值。倍率只來自 skill2DrainFactor（大地守護 T3／T4、戰神屠錄）。
   溢出不轉護盾（healPlayer 的 noShield 路徑）。 */
/* 新版技能【生命再生】／【魔力再生】（大地守護 T3／T4，js/skills2.js）：
   同一階給兩個**不同倍率**的乘區：「回復」（每秒回復）與「吸血／吸魔」（本節的定值）各自獨立。 */
function playerRegenSkillFactor(kind) {
  return (typeof skill2RegenFactor === 'function') ? skill2RegenFactor(kind) : 1;
}
function playerDrainSkillFactor(kind) {
  return (typeof skill2DrainFactor === 'function') ? skill2DrainFactor(kind) : 1;
}
function playerHpRegenBasePerSec(st) {
  if (!st) return 0;
  return BASE_HP_REGEN + (st.hpRegen || 0);
}
function playerHpRegenPerSec(st) {
  return playerHpRegenBasePerSec(st) * playerRegenSkillFactor('hp');
}
function playerMpRegenBasePerSec(st) {
  return st ? (st.mpRegen || 0) : 0;
}
function playerMpRegenPerSec(st) {
  return playerMpRegenBasePerSec(st) * playerRegenSkillFactor('mp');
}
function lifestealHealAmount(value) {
  return Math.max(0, (Number(value) || 0) * playerDrainSkillFactor('hp'));
}
function manaStealAmount(value) {
  return Math.max(0, (Number(value) || 0) * playerDrainSkillFactor('mp'));
}

/* ============================================================
   §4 敵方屬性
   ============================================================ */

/* ---- 敵人爆擊（2026-07-30 新增；數值以參數表「3-戰鬥核心／敵人爆擊」為準）----
   敵人攻擊玩家時同樣會爆擊，爆擊率依敵種區分、爆傷倍率共用：
     普通 ENEMY_CRIT_RATE_NORMAL%｜菁英 ENEMY_CRIT_RATE_ELITE%｜BOSS ENEMY_CRIT_RATE_BOSS%
     爆擊傷害 = 傷害 × ENEMY_CRIT_DMG_PCT%
   玩家韌性折減被爆擊機率（resolveHit 暴擊段：爆擊率 × (1 - 韌性%)）。 */
var ENEMY_CRIT_RATE_NORMAL = 5;
var ENEMY_CRIT_RATE_ELITE = 3;
var ENEMY_CRIT_RATE_BOSS = 2;
var ENEMY_CRIT_DMG_PCT = 300;
function enemyCritRateFor(m) {
  if (!m) return ENEMY_CRIT_RATE_NORMAL;
  if (m.isBoss) return ENEMY_CRIT_RATE_BOSS;
  if (m.elite) return ENEMY_CRIT_RATE_ELITE;
  return ENEMY_CRIT_RATE_NORMAL;
}

/* ---- 野外怪物成長曲線（指數 × 線性；數值以參數表「4-野外怪物」為準）----
   生命 = (30 + 階段×8)   × 1.095^(階段-1)
   攻擊 = (6 + 階段×1.2)  × 1.11^(階段-1)
   防禦 = (2 + 階段×0.5)  × 1.08^(階段-1)（魔防 = 物防×0.75）
   金幣 = (20 + 階段)     × 1.02^(階段-1)
   經驗 = (8 + 階段)      × 1.06^(階段-1)
   命中率／閃避率 = 基礎值 + 各等級區間的每級增加值累加（敵人等級 = 階段；於 resolveHit 相減後最低 5%）
   菁英：生命×3、攻擊×2、金幣/經驗×2、閃避 +5%、攻速 3
   ※ 場景倍率（ZONES 的 hpMult/atkMult/defMult/rewardMult）在
     spawnFieldMonster（combat.js）套用。 */
function segmentedLevelGrowth(base, level, brackets) {
  var lv = Math.max(0, Math.floor(Number(level) || 0));
  var total = Number(base) || 0;
  (brackets || []).forEach(function (bracket) {
    var min = Math.max(1, Math.floor(Number(bracket.min) || 1));
    var max = bracket.max == null ? Infinity : Math.floor(Number(bracket.max));
    if (lv < min || max < min) return;
    var count = Math.min(lv, max) - min + 1;
    total += count * (Number(bracket.rate) || 0);
  });
  return total;
}

function monsterStatsFor(stage, elite, boss, powerBonus) {
  var rewardStage = stage;
  stage += powerBonus === undefined ? (typeof monsterPowerLevelBonus === 'function' ? monsterPowerLevelBonus() : 0) : powerBonus;
  var hp = (FIELD_MONSTER_GROWTH.hpA + stage * FIELD_MONSTER_GROWTH.hpB) * Math.pow(FIELD_MONSTER_GROWTH.hpC, stage - 1);
  var atk = (FIELD_MONSTER_GROWTH.atkA + stage * FIELD_MONSTER_GROWTH.atkB) * Math.pow(FIELD_MONSTER_GROWTH.atkC, stage - 1);
  var def = (FIELD_MONSTER_GROWTH.defA + stage * FIELD_MONSTER_GROWTH.defB) * Math.pow(FIELD_MONSTER_GROWTH.defC, stage - 1);
  var gold = (FIELD_MONSTER_GROWTH.goldA + rewardStage) * Math.pow(FIELD_MONSTER_GROWTH.goldC, rewardStage - 1);
  var xp = (FIELD_MONSTER_GROWTH.xpA + rewardStage) * Math.pow(FIELD_MONSTER_GROWTH.xpC, rewardStage - 1);
  var m = {
    level: stage, hp: hp, atk: atk,
    def: def,                 // 物理防禦
    mdef: def * 0.75,         // 魔法防禦
    aspd: FIELD_MONSTER_GROWTH.aspd,
    dodge: segmentedLevelGrowth(FIELD_MONSTER_DODGE_BASE, stage, FIELD_MONSTER_DODGE_GROWTH),
    hit: segmentedLevelGrowth(FIELD_MONSTER_HIT_BASE, stage, FIELD_MONSTER_HIT_GROWTH),
    gold: gold, xp: xp, elite: !!elite && !boss, isBoss: !!boss
  };
  // 野外 BOSS 優先於菁英（同一階同時符合兩者時出 BOSS）；倍率 → data.js FIELD_BOSS_*
  if (boss) {
    m.hp *= FIELD_BOSS_HP_MULT; m.atk *= FIELD_BOSS_ATK_MULT;
    // 區間依照地圖關卡，魔物威能加上的等級只用於成長計算。
    var stageMultiplier = FIELD_BOSS_STAGE_MULTIPLIERS.find(function (range) {
      return rewardStage >= range.min && rewardStage <= range.max;
    });
    if (stageMultiplier) {
      m.hp *= stageMultiplier.hp;
      m.atk *= stageMultiplier.atk;
    }
    m.def *= FIELD_BOSS_DEF_MULT; m.mdef *= FIELD_BOSS_DEF_MULT;
    m.gold *= FIELD_BOSS_REWARD_MULT; m.xp *= FIELD_BOSS_REWARD_MULT;
    m.dodge += FIELD_BOSS_DODGE_ADD; m.aspd = FIELD_BOSS_ASPD;
  } else if (elite) {
    m.hp *= FIELD_ELITE.hpMult; m.atk *= FIELD_ELITE.atkMult;
    m.gold *= FIELD_ELITE.rewardMult; m.xp *= FIELD_ELITE.rewardMult;
    m.dodge += FIELD_ELITE.dodgeAdd; m.aspd = FIELD_ELITE.aspd;
  }
  return m;
}

// 菁英出現規則：階段為 10 的倍數
function isEliteStage(stage) { return stage % 10 === 0; }

// 高塔分區：1~50 試煉之塔、51~100 地獄之塔、101~150 煉獄之塔。
function isHellTowerFloor(floor) {
  floor = Math.floor(Number(floor) || 0);
  return floor > TOWER_TRIAL_MAX_FLOOR && floor <= TOWER_HELL_MAX_FLOOR;
}

function isPurgatoryTowerFloor(floor) {
  floor = Math.floor(Number(floor) || 0);
  return floor > TOWER_HELL_MAX_FLOOR && floor <= TOWER_PURGATORY_MAX_FLOOR;
}

/* 出怪間隔可以是單一數值，也可以是一組候選值：參數表填 {0.75,1,1.5,2} 時，
   apply_params 會寫成陣列，這裡每次**等機率**抽一個。
   節奏不固定，玩家就無法背拍子，壓力來得比較自然。 */
function pickWaveInterval(value, fallback) {
  if (Object.prototype.toString.call(value) === '[object Array]') {
    var pool = [];
    for (var i = 0; i < value.length; i++) {
      var n = Number(value[i]);
      if (isFinite(n) && n > 0) pool.push(n);
    }
    if (!pool.length) return fallback;
    return pool[Math.floor(Math.random() * pool.length)];
  }
  var v = Number(value);
  return (isFinite(v) && v > 0) ? v : fallback;
}

/* 全部地圖與關卡共用參數表「出怪間隔」的 a，不另查關卡區間。
   保留最短間隔保護，避免錯誤配置造成每個 tick 都出怪。 */
function fieldWaveIntervalFor() {
  var fallback = 2;
  var base = (typeof FIELD_WAVE_SPAWN_INTERVAL !== 'undefined') ? FIELD_WAVE_SPAWN_INTERVAL : fallback;
  return Math.max(0.2, pickWaveInterval(base, fallback));
}

/* 全部地圖與關卡直接使用參數表「棋盤格數」的總容量，不另設波次數量上限。
   遠方預置群與近身波次仍共用這份戰場總容量。 */
function fieldMaxLiveEnemiesFor() {
  var cells = (typeof bfCellCount === 'function') ? bfCellCount() : 16;
  return Math.max(1, Math.floor(cells));
}

/* 地圖出怪設定（ZONE_ENCOUNTER → data.js；Zones 表右側六欄）：取該地圖 rows 中涵蓋此關卡的第一列。 */
function zoneEncounterRows(key, zone) {
  var z = zone == null && typeof G !== 'undefined' && G && G.stage ? G.stage.zone : zone;
  z = z || 'desert';
  var e = (typeof ZONE_ENCOUNTER !== 'undefined' && ZONE_ENCOUNTER) ? ZONE_ENCOUNTER[z] : null;
  return (e && e[key]) || [];
}
/* 每波敵人數量的權重表挑選：小怪 mobCount、菁英群數 eliteCount、BOSS bossCount，
   各自依「地圖＋關卡區間」從 Zones 表挑列；沒有任何區間涵蓋時只出 1 隻。
   權重 0 的列由 rollFieldEnemyCount 濾掉，數量再夾到棋盤總格數。 */
function fieldCountTableFor(rank, stage, zone) {
  var s = stage == null && typeof G !== 'undefined' && G && G.stage ? G.stage.current : stage;
  s = Math.floor(Number(s) || 0);
  var key = rank === 'boss' ? 'bossCount' : (rank === 'elite' ? 'eliteCount' : 'mobCount');
  var rows = zoneEncounterRows(key, zone);
  for (var ri = 0; ri < rows.length; ri++) {
    var row = rows[ri];
    if (row && s >= Number(row[0]) && s <= Number(row[1]) && row[2] && row[2].length) return row[2];
  }
  return [[1, 1]];
}

/* rank：'normal'（預設）／'elite'／'boss'，三者各有一張權重表。
   同樣出 16 隻，小怪打得動、菁英打不動、BOSS 佔 2×2 根本放不下，所以必須分開。 */
function rollFieldEnemyCount(rank, stage, zone) {
  var table = fieldCountTableFor(rank, stage, zone) || [];
  var pairs = [];
  for (var i = 0; i < table.length; i++) {
    if (table[i][1] > 0) pairs.push(table[i]);
  }
  if (!pairs.length) return 1;
  var n = wpick(pairs);
  var cap = (typeof bfCellCount === 'function') ? bfCellCount() : n;
  return Math.max(1, Math.min(n, cap));
}

/* ---- 菁英群組（表本體與欄位語意 → data.js ELITE_GROUP）----
   這一組函式只負責「擲骰」：這一波要不要出菁英群、出幾群、每群幾隻、全員菁英還是帶小兵、
   逐隻抽一般或高級菁英。線上出怪與離線戰鬥共用；敵人技能由 NPC 表決定。 */
/* 取「這一關落在哪一列」。列＝[最低關, 最高關, …]；沒有任何一列涵蓋時回 null。 */
function eliteBandRows(rows, stage) {
  var s = Math.floor(Number(stage) || 0);
  var out = [];
  for (var i = 0; i < (rows || []).length; i++) {
    var r = rows[i];
    if (r && s >= Number(r[0]) && s <= Number(r[1])) out.push(r);
  }
  return out;
}
/* 普通關：這一波變成菁英群的機率（%）。 */
function eliteNormalChanceFor(stage, zone) {
  var rows = eliteBandRows(zoneEncounterRows('eliteChance', zone), stage);
  return rows.length ? Math.max(0, Number(rows[0][2]) || 0) : 0;
}
/* 群內隻數。表上沒有任何一列涵蓋時退回最小的一群（2 隻）。 */
function rollEliteGroupSize(stage, zone) {
  var rows = eliteBandRows(zoneEncounterRows('eliteSize', zone), stage);
  var pairs = [];
  for (var i = 0; i < rows.length; i++) {
    var w = Number(rows[i][3]);
    if (w > 0) pairs.push([Math.max(1, Math.floor(Number(rows[i][2]) || 1)), w]);
  }
  return pairs.length ? wpick(pairs) : 2;
}
/* 這一群是不是全員菁英。 */
function rollEliteGroupPure(stage, zone) {
  var rows = eliteBandRows(zoneEncounterRows('elitePure', zone), stage);
  var pct = rows.length ? Number(rows[0][2]) || 0 : 0;
  return chance(pct);
}
/* 一次出幾群：菁英關沿用原本的「菁英數量」權重表（現在當群數用），普通關看 normalGroupCount。 */
function rollEliteGroupCount(stage, zone, onEliteStage) {
  if (onEliteStage) return rollFieldEnemyCount('elite', stage, zone);
  var tbl = (typeof ELITE_GROUP !== 'undefined' && ELITE_GROUP) ? ELITE_GROUP.normalGroupCount : null;
  var pairs = [];
  for (var i = 0; i < (tbl || []).length; i++) if (tbl[i][1] > 0) pairs.push(tbl[i]);
  return pairs.length ? Math.max(1, Math.floor(wpick(pairs))) : 1;
}
/* 一整個「菁英波」的計畫：[{ size, pure }, …]。
   過關配額（fieldStageQuota）與實際出怪共用這一支，所以配額算的隻數與場上出現的一致。 */
function planEliteWave(stage, zone, onEliteStage) {
  var groups = rollEliteGroupCount(stage, zone, onEliteStage);
  var plan = [];
  for (var i = 0; i < groups; i++) {
    plan.push({ size: rollEliteGroupSize(stage, zone), pure: rollEliteGroupPure(stage, zone) });
  }
  return plan;
}

function rollFieldWaveRank(stage, zone, bossAvailable, useEliteGroups) {
  if (bossAvailable) return 'boss';
  var eliteStage = isEliteStage(stage);
  if (useEliteGroups && (eliteStage || chance(eliteNormalChanceFor(stage, zone)))) return 'eliteGroup';
  return eliteStage ? 'elite' : 'normal';
}

function eliteGroupLeaderCount(group) {
  var leaders = Math.max(1, Math.floor(Number(ELITE_GROUP.leaders) || 1));
  return group.pure ? group.size : Math.min(group.size, leaders);
}

function rollEliteGroupMember(index, leaders, eliteStage) {
  if (index >= leaders) return 'minion';
  var rates = ELITE_GROUP.advChance;
  var pct = Array.isArray(rates) ? Number(rates[eliteStage ? 1 : 0]) || 0 : 0;
  return chance(pct) ? 'elite_adv' : 'elite';
}

// 群成員倍率乘在已含敵種基礎倍率的收益上。
function eliteGroupMemberRewardMult(rank) {
  if (rank === 'minion') {
    var minion = Number(ELITE_GROUP.minionReward);
    return minion >= 0 ? minion : 1;
  }
  if (rank === 'elite_adv') {
    var elite = FIELD_ELITE.rewardMult || 1;
    return (Number(ELITE_GROUP.advReward) > 0 ? Number(ELITE_GROUP.advReward) : elite) / elite;
  }
  return 1;
}

/* 野外 BOSS 階段：階段為 FIELD_BOSS_STAGE_INTERVAL 的倍數；與菁英階段重疊時 BOSS 優先。
   這裡只回答「這一階是不是 BOSS 階」；BOSS 是否還沒被打過要另外問 isFieldBossDefeated
   （data.js，需要地圖通關進度），兩者都成立才出 BOSS。 */
function isFieldBossStage(stage) {
  var iv = Math.floor(Number(FIELD_BOSS_STAGE_INTERVAL) || 0);
  var s = Math.floor(Number(stage) || 0);
  return iv > 0 && s > 0 && s % iv === 0;
}

/* ---- 高塔 BOSS 數值（三塔獨立參數） ----
   依樓層選用 TOWER_BOSS_TRIAL / TOWER_BOSS_HELL / TOWER_BOSS_PURGATORY（data.js）；
   每塔各自一整套：對應野外階段、等級加值、命中、生命/攻擊/防禦倍率（直接乘基準值、不鏈乘）、
   閃避、控制抵抗、元素附傷、經驗與戰鬥規則（限時/狂暴/蓄力）。
   再乘上該關 BOSS 自己的戰鬥倍率（NPC 表 tower_boss 列的生命／攻擊／防禦／命中／閃避倍率，留白＝1）。 */
function towerBossCfg(floor) {
  if (isPurgatoryTowerFloor(floor)) return TOWER_BOSS_PURGATORY;
  if (isHellTowerFloor(floor)) return TOWER_BOSS_HELL;
  return TOWER_BOSS_TRIAL;
}
/* 第 floor 層用哪一列 BOSS：NPC 表 tower_boss_N＝第 N 關；樓層超過列數就從第 1 列重新輪
   （目前 50 列：第 51、101 層都用第 1 關那列，數值仍套各自塔的公式）。 */
function towerBossDefFor(floor) {
  if (typeof BOSS_LIST === 'undefined' || !BOSS_LIST.length) return null;
  var n = Math.max(1, Math.floor(Number(floor) || 1));
  return BOSS_LIST[(n - 1) % BOSS_LIST.length];
}
function towerBossMult(bd, key) {
  var v = bd ? Number(bd[key]) : NaN;
  return (isFinite(v) && v >= 0) ? v : 1;
}
function bossStatsFor(floor, powerBonus) {
  var cfg = towerBossCfg(floor);
  var bd = towerBossDefFor(floor);
  var refStage = cfg.refStageBase + floor * cfg.refStagePerFloor;
  var base = monsterStatsFor(refStage, false, false, powerBonus);
  var bossAtk = base.atk * cfg.atkMult * towerBossMult(bd, 'atkMult');   // BOSS 總魔攻（該塔總倍率 × 該關倍率）
  var defMult = cfg.defMult * towerBossMult(bd, 'defMult');
  return {
    refStage: refStage,
    level: base.level + cfg.levelBonus,
    hell: isHellTowerFloor(floor),
    purgatory: isPurgatoryTowerFloor(floor),
    hp: base.hp * cfg.hpMult * towerBossMult(bd, 'hpMult'),
    atk: bossAtk,
    def: base.def * defMult,
    mdef: base.mdef * defMult,
    dodge: Math.min(cfg.dodgeBase + floor * cfg.dodgePerFloor, cfg.dodgeCap) * towerBossMult(bd, 'dodgeMult'),
    hit: (cfg.hitBase + floor * cfg.hitPerFloor) * towerBossMult(bd, 'hitMult'),
    ctrlRes: cfg.ctrlRes,
    // 元素附傷以「總魔攻 bossAtk」為基準再乘該塔元素係數
    elemAtkVal: bossAtk * cfg.elemMult,
    xp: base.xp * cfg.xpMult
  };
}

/* ============================================================
   §5 掉落與獎勵
   ============================================================ */

// 依地圖／關卡或高塔樓層從掉落表取機率列
// 掉寶率來源平衡：裝備詞條、附魔、技能與相關分解零件的效果統一減半。
// 存檔仍保留原始數值，透過此入口計算即可讓既有物品立即套用新規則。
var DROP_RATE_EFFECT_MULT = 0.5;
var DROP_RATE_PART_KEYS = {
  ancientEssenceRate: true
};
var PART_KEY_MIGRATIONS = {
  fortuneChip: 'luckHeart',
  archivist: 'knowledgeCore'
};
function effectiveDropRateEffect(value) {
  return (Number(value) || 0) * DROP_RATE_EFFECT_MULT;
}
function effectivePartEffectValue(key, value) {
  return DROP_RATE_PART_KEYS[key] ? effectiveDropRateEffect(value) : value;
}

/* ---- 自動機組零件的數值、等級與升級費用 ----
   效果值 = 基礎值 + 每級增加值 × (等級 - 1)。零件等級是全域資料，熔爐只存 key，
   因此升級後所有熔爐的同名零件會同步套用新值。 */
function partLevelFor(key, levels) {
  var pt = PART_TYPES[key];
  if (!pt) return 0;
  var source = levels || (typeof G !== 'undefined' && G && G.factory && G.factory.partLevels);
  var lv = source && Number(source[key]);
  return clamp(Math.floor(isFinite(lv) ? lv : 1), 1, PART_MAX_TIER);
}
function ensurePartLevels(factory) {
  if (!factory) return {};
  if (!factory.partLevels || typeof factory.partLevels !== 'object' || Array.isArray(factory.partLevels)) factory.partLevels = {};
  Object.keys(factory.partLevels).forEach(function (key) {
    var migratedKey = PART_KEY_MIGRATIONS[key];
    if (!migratedKey) return;
    var oldLevel = Number(factory.partLevels[key]);
    if (isFinite(oldLevel)) factory.partLevels[migratedKey] = Math.max(Number(factory.partLevels[migratedKey]) || 1, oldLevel);
    delete factory.partLevels[key];
  });
  // 零件改名／刪除後，舊存檔中的等級鍵不可繼續殘留。
  Object.keys(factory.partLevels).forEach(function (key) {
    if (!PART_TYPES[key]) delete factory.partLevels[key];
  });
  // 舊版測試工具／存檔可能同時帶有零件實體；載入時取各類型最高階，之後由
  // sanitizeNewForge 清除實體庫存。新制正常流程的 parts 為空，不會產生額外效果。
  (factory.parts || []).forEach(function (p) {
    if (!p || !PART_TYPES[p.key]) return;
    var oldLevel = Number(p.level !== undefined ? p.level : p.tier);
    if (isFinite(oldLevel)) {
      factory.partLevels[p.key] = Math.max(partLevelFor(p.key, factory.partLevels), clamp(Math.floor(oldLevel), 1, PART_MAX_TIER));
    }
  });
  Object.keys(PART_TYPES).forEach(function (key) {
    factory.partLevels[key] = partLevelFor(key, factory.partLevels);
  });
  return factory.partLevels;
}
function partValueForLevel(key, level) {
  var pt = PART_TYPES[key];
  if (!pt) return 0;
  var lv = clamp(Math.floor(Number(level) || 1), 1, PART_MAX_TIER);
  var base = Number(pt.base);
  var perLevel = Number(pt.perLevel);
  // 舊版測試／外部工具仍可能只提供 perTier；在遷移期間把它視為每級增加值。
  if (!isFinite(base)) base = Number(pt.perTier) || 0;
  if (!isFinite(perLevel)) perLevel = Number(pt.perTier) || 0;
  return Math.round((base + perLevel * (lv - 1)) * 100) / 100;
}
// 升級費用使用「升級後的目標等級」：T5 -> T6 會代入 6。
function partUpgradeCost(targetLevel) {
  var lv = Math.max(1, Math.floor(Number(targetLevel) || 1));
  return Math.max(0, Math.ceil(Number(PART_UPGRADE_COST_A) + Number(PART_UPGRADE_COST_B) * Math.pow(Number(PART_UPGRADE_COST_C), lv)));
}
function partValue(p) {
  if (!p) return 0;
  var pt = PART_TYPES[p.key];
  if (!pt) return Number(p.val) || 0;      // 零件已下架：沿用凍結值，不歸零
  return partValueForLevel(p.key, p.level !== undefined ? p.level : p.tier);
}
function partName(p) {
  if (!p) return '';
  var pt = PART_TYPES[p.key];
  if (!pt) return String(p.name || p.key || '');
  var level = p.level !== undefined ? p.level : p.tier;
  return 'T' + clamp(Math.floor(Number(level) || 1), 1, PART_MAX_TIER) + ' ' + pt.name;
}
// 舊存檔零件：val 與 name 都可推導 → 直接丟棄（冪等）
function ensurePartSource(p) {
  if (!p || !PART_TYPES[p.key] || !isFinite(Number(p.tier))) return p;
  delete p.val;
  delete p.name;
  return p;
}

function dropRatesFor(table, lvl) {
  for (var i = 0; i < table.length; i++) {
    if (lvl >= table[i].min) return table[i].rates;
  }
  return table[table.length - 1].rates;
}
// 關卡改造：掉落先依地圖/關卡區間查表，再由掉寶率與菁英倍率修正。
function zoneStageDropConfigFor(zone, stage) {
  var key = zone || (typeof G !== 'undefined' && G && G.stage ? G.stage.zone : 'desert') || 'desert';
  var rows = (typeof ZONE_STAGE_DROP_TABLE !== 'undefined' && ZONE_STAGE_DROP_TABLE[key]) || [];
  var s = Math.max(1, Math.floor(Number(stage) || 1));
  var matches = [];
  for (var i = 0; i < rows.length; i++) {
    if (s >= rows[i].min && s <= rows[i].max) matches.push(rows[i]);
  }
  if (!matches.length) return rows.length ? rows[rows.length - 1] : null;

  // 同一地圖同一關卡可由多列追加掉落；各欄位採加總，不互相覆蓋。
  var equipmentRates = [];
  var gemRates = [];
  var runeRates = [];
  var materials = { gemRates: gemRates, bookRate: 0, ancientEssenceRate: 0, dustRate: 0, runeRates: runeRates };
  for (var m = 0; m < matches.length; m++) {
    var row = matches[m];
    var equipment = Array.isArray(row.equipmentRates) ? row.equipmentRates : [];
    for (var e = 0; e < equipment.length; e++) equipmentRates[e] = (equipmentRates[e] || 0) + (Number(equipment[e]) || 0);
    var rowMaterials = row.materials || {};
    var gems = Array.isArray(rowMaterials.gemRates) ? rowMaterials.gemRates : [];
    for (var g = 0; g < gems.length; g++) gemRates[g] = (gemRates[g] || 0) + (Number(gems[g]) || 0);
    var runes = Array.isArray(rowMaterials.runeRates) ? rowMaterials.runeRates : [];
    for (var ru = 0; ru < runes.length; ru++) runeRates[ru] = (runeRates[ru] || 0) + (Number(runes[ru]) || 0);
    materials.bookRate += Number(rowMaterials.bookRate) || 0;
    materials.ancientEssenceRate += Number(rowMaterials.ancientEssenceRate) || 0;
    materials.dustRate += Number(rowMaterials.dustRate) || 0;
  }
  return {
    min: matches[0].min,
    max: matches[0].max,
    equipmentRates: equipmentRates,
    materials: materials
  };
}
function fieldDropRatesFor(stage, level, zone) {
  var cfg = zoneStageDropConfigFor(zone, stage);
  return cfg && Array.isArray(cfg.equipmentRates) ? cfg.equipmentRates : [];
}
function fieldMaterialConfigFor(zone, stage) {
  var cfg = zoneStageDropConfigFor(zone, stage);
  return (cfg && cfg.materials) || {};
}
// 機率 → 掉落件數（>100% 規則：150% = 必掉 1 件 + 50% 機率再 1 件）
function rollDropCount(pct) {
  if (pct <= 0) return 0;
  var n = Math.floor(pct / 100);
  if (chance(pct - n * 100)) n++;
  return n;
}
// 熔爐可設熔爐數：0 轉 2 座、每 1 轉 +1 座、上限 NEW_FORGE_MAX(12)
function newForgeMaxFurnaces(reinc) {
  var r = Math.max(0, Math.floor(Number(reinc) || 0));
  return clamp(NEW_FORGE_BASE_FURNACES + NEW_FORGE_FURNACE_PER_REINC * r, NEW_FORGE_BASE_FURNACES, NEW_FORGE_MAX);
}
// 熔爐零件格解鎖金幣 = (a + b×零件解鎖數量^c)×熔爐數量^d；上限 8 格。
// 零件解鎖數量採解鎖後的目標格數（第 4 格就代入 4）；reinc 僅保留舊呼叫介面。
function newForgePartSlotCost(reinc, unlocked, furnaceCount) {
  var current = Math.max(NEW_FORGE_PART_SLOTS_INITIAL,
    Math.floor(Number(unlocked) || NEW_FORGE_PART_SLOTS_INITIAL));
  var unlockCount = current + 1;
  var furnaces = Math.max(1, Math.floor(Number(furnaceCount) || 1));
  return Math.floor((NEW_FORGE_SLOT_COST_A +
    NEW_FORGE_SLOT_COST_B * Math.pow(unlockCount, NEW_FORGE_SLOT_COST_C)) *
    Math.pow(furnaces, NEW_FORGE_SLOT_COST_D));
}

/* ---- 稀有度擲骰（非掉落表路徑：合成產物等用）----
   權重加成 b = 1 + 掉寶加成/200 + 階段×0.006（各稀有度有權重與加成上限；
   史詩 8 階起、傳說 15 階起、神話 25 階起、創世 40 階起才可能出現） */
/* 各稀有度的基礎權重與加成上限，以及權重加成 b 的兩個係數。
   欄位名刻意各自唯一（xxxWeight / xxxCap），套用參數表的錨點才能綁到單一欄位。
   出現門檻（minStage）目前參數表是文字欄（「階段 8+」），未接自動套用，先具名收在這裡。 */
var RARITY_ROLL = {
  bonusDivisor: 200, bonusPerStage: 6.0000000000000001E-3,
  commonWeight: 55,                                          // 普通無加成上限
  uncommonWeight: 25, uncommonCap: 2,
  rareWeight: 12, rareCap: 2.5,
  uniqueWeight: 5.5, uniqueCap: 3,
  epicWeight: 1.8, epicCap: 3.5, epicMinStage: 8,
  legendaryWeight: 0.35, legendaryCap: 4, legendaryMinStage: 15,
  mythicWeight: 0.08, mythicCap: 4.5, mythicMinStage: 25,
  genesisWeight: 1.4999999999999999E-2, genesisCap: 5, genesisMinStage: 40
};

function rollRarity(stage, lootBonus) {
  var s = stage || 1;
  var R = RARITY_ROLL;
  var b = 1 + effectiveDropRateEffect(lootBonus || 0) / R.bonusDivisor + s * R.bonusPerStage;
  var w = [
    [0, R.commonWeight],
    [1, R.uncommonWeight * Math.min(b, R.uncommonCap)],
    [2, R.rareWeight * Math.min(b, R.rareCap)],
    [3, R.uniqueWeight * Math.min(b, R.uniqueCap)],                                    // 獨特（紫）
    [4, (s >= R.epicMinStage ? R.epicWeight : 0) * Math.min(b, R.epicCap)],            // 史詩（金）
    [5, (s >= R.legendaryMinStage ? R.legendaryWeight : 0) * Math.min(b, R.legendaryCap)], // 傳說（橘）
    [6, (s >= R.mythicMinStage ? R.mythicWeight : 0) * Math.min(b, R.mythicCap)],      // 神話（紅）
    [7, (s >= R.genesisMinStage ? R.genesisWeight : 0) * Math.min(b, R.genesisCap)]    // 創世（暗金）
  ];
  return wpick(w);
}

/* ---- 野外材料掉落（基礎機率由 Zone_Stage_Drops.csv 提供） ---- */
var ELITE_DROP_MULT = 1.5;       // 菁英掉落倍率：裝備與材料都在一般基礎上乘此值（野外與離線收益共用）

function fieldEnemyDropMult(elite, boss) {
  return boss ? FIELD_BOSS_DROP_MULT : (elite ? ELITE_DROP_MULT : 1);
}

/* ---- 太古詞條／太古精華機率 ---- */
// 裝備產出時擲骰太古詞條條數：依「詞條數量」查權重表 ANCIENT_COUNT_WEIGHTS（data.js），
// 權重索引 = 太古條數；低於表下限的詞條數量（0/1）一律 0 條。位置由呼叫端隨機決定後永久固定。
// 超過表上限（雙手詞條 +1 會出現 10+1=11）以表內最高列代替；參數表日後補上該列即直接生效。
function rollAncientAffixCount(affixCount, luck, batch) {
  // 同一組詞條數且幸運值未變才沿用權重，仍逐件抽取一次。
  var cache = batch && (batch.ancientPools || (batch.ancientPools = []));
  var prev = cache && cache[affixCount];
  if (prev && prev.luck === luck) return wpick(prev.pairs);
  var w = ANCIENT_COUNT_WEIGHTS[affixCount];
  if (!w) {
    var maxKey = 0;
    for (var key in ANCIENT_COUNT_WEIGHTS) { if (Number(key) > maxKey) maxKey = Number(key); }
    if (affixCount > maxKey) w = ANCIENT_COUNT_WEIGHTS[maxKey];
    if (!w) return 0;
  }
  var luckTotal = Math.max(0, Number(luck) || 0);
  var luckDenom = Math.max(0, Number(ANCIENT_LUCK_WEIGHT_DENOM) || 0);
  var m = luckDenom > 0
    ? ANCIENT_LUCK_WEIGHT_MULT * luckTotal / (luckTotal + luckDenom)
    : ANCIENT_LUCK_WEIGHT_MULT;
  var highCountFactor = 1 + m;
  var adjusted = [], total = 0;
  for (var i = 0; i < w.length; i++) {
    adjusted[i] = w[i] * Math.pow(highCountFactor, i);
    total += adjusted[i];
  }
  if (!(total > 0)) return 0;
  var pairs = [];
  for (var j = 0; j < adjusted.length; j++) pairs.push([j, adjusted[j] / total]);
  if (cache) cache[affixCount] = { luck: luck, pairs: pairs };
  return wpick(pairs);
}
function ancientEssenceDropChanceForBoss(floor) {
  return towerBossDropFor(floor).ancientEssenceRate;
}
function ancientEssenceSalvageChanceForRarity(rarity) {
  return ANCIENT_ESSENCE_SALVAGE_CHANCE[rarity] || 0;
}

// 高塔挑戰金幣消耗 = round(a × 樓層^b)，a/b 依樓層分層（TOWER_CHALLENGE_COST_TIERS → data.js）
function towerChallengeCost(floor) {
  var f = Math.max(1, Number(floor) || 1);
  var tiers = TOWER_CHALLENGE_COST_TIERS;
  var t = tiers[tiers.length - 1]; // 預設：超過最高段的樓層沿用最後一段
  for (var i = 0; i < tiers.length; i++) {
    if (f <= tiers[i].max) { t = tiers[i]; break; }
  }
  return Math.round(t.a * Math.pow(f, t.b));
}

/* ---- 封魔塔 BOSS 逐層掉落（Zone_Stage_Drops.csv，地圖識別碼 tower）----
   每一層掉什麼全由表決定（TOWER_BOSS_DROP_TABLE，data.js），這裡只負責查表；表外的樓層一律不掉。 */
var TOWER_NO_DROP = {
  floor: 0, equipmentRates: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], gemRates: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bookRate: 0,
  ancientEssenceRate: 0, dustRate: 0, runeRates: [], invitationRate: 0, essence: 0, soulOriginRate: 0, demonSeedRate: 0, itemLevel: 1
};
function towerBossDropFor(floor) {
  return TOWER_BOSS_DROP_TABLE[Math.floor(Number(floor) || 0)] || TOWER_NO_DROP;
}
// 高塔 BOSS 魔塵（神性之石）掉落率（%）
function bossDustRate(floor) {
  return towerBossDropFor(floor).dustRate;
}
// 魔魂本源掉落率（%）
function hellSoulOriginDropChance(floor) {
  return towerBossDropFor(floor).soulOriginRate;
}
// 魔種掉落率（%）
function demonSeedDropChanceForBoss(floor) {
  return towerBossDropFor(floor).demonSeedRate;
}

/* ---- 高塔通關獎勵 ----
   金幣 = 每層金幣 × 樓層（首通 ×2）；其餘（裝備、寶石、精華、符文、邀請券、各種材料、BOSS 裝備等級）
   全部逐層讀 TOWER_BOSS_DROP_TABLE，不走公式。裝備戰利品等級經 makeEquipment 取裝備套級（equipmentTierLevel）。 */
var TOWER_REWARD = { goldPerFloor: 200 };
/* 邀請券：基礎機率讀「該層（以已通關最高層為基準）」那一列；重打比最高通關層低的樓層，每低 1 層少 20%（相對基準）；遺物另乘。 */
function towerInvitationDropChance(floor, highestCleared, relicBonus) {
  var referenceFloor = Math.max(floor, highestCleared || 0);
  var retainedPct = Math.max(0, 100 - 20 * (referenceFloor - floor));
  var base = towerBossDropFor(referenceFloor).invitationRate;
  return base > 0 ? Math.min(100, base * retainedPct / 100 * (1 + (relicBonus || 0))) : 0;
}

function towerRewardFor(floor, firstClear) {
  var row = towerBossDropFor(floor), gemLevel = 0;
  for (var i = 0; i < row.gemRates.length; i++) if (row.gemRates[i] > 0) gemLevel = i + 1;   // 顯示用：掉得到的最高寶石等級
  return {
    gold: Math.round(TOWER_REWARD.goldPerFloor * floor * (firstClear ? 2 : 1)),
    gemLevel: gemLevel,
    essence: row.essence,
    itemLevel: row.itemLevel
  };
}

/* ============================================================
   §6 裝備數值
   ============================================================ */

/* ---- 裝備等級分段（2026-07-23 裝備等級改造） ----
   裝備等級不再隨關卡/怪物等級連續變化，改為固定套級：
   來源等級 1~49 → 1 級裝；50~99 → 50 級裝；100~149 → 100 級裝…（每 EQUIP_TIER_SIZE=50 級一套）。
   所有裝備生成入口（makeEquipment）統一套用；詞條等數值算法不變，僅代入的裝備等級為分段值。 */
function equipmentTierLevel(level) {
  level = Math.max(1, Math.floor(Number(level) || 1));
  if (level < EQUIP_TIER_SIZE) return 1;
  return Math.floor(level / EQUIP_TIER_SIZE) * EQUIP_TIER_SIZE;
}

// 裝備等級文字顏色：1 級套用 R0，50 級套用 R1，之後每 50 級提升一階，最高固定為最高品質。
function equipmentLevelRarityIndex(level) {
  level = Math.max(1, Math.floor(Number(level) || 1));
  return clamp(Math.floor(level / EQUIP_TIER_SIZE), 0, RARITIES.length - 1);
}

/* ---- 詞條數值 ----
   基準值 = (基礎值 + 成長基礎值 × lv係數 × (裝備等級-1)) × 稀有度倍率
   一般產出值 = 基準值 × (0.8 + 強度值/STRENGTH_ROLL_MAX × 0.4)（即洗煉區間 ±20%）
   洗煉／裝備神鑄（傳入 affixCap 時）先把數值區間平分為 A/B 兩段，再依權重選段。

   ---- 為什麼存檔不存數值（2026-08-01 裝備數值存檔改造）----
   裝備上所有隨機／衍生數值都不進存檔，存檔只留「能把數值重算出來的來源」：

     詞條       affixes:     { key, roll, ancient }   roll＝強度值（在隨機區間中的位置）
     傳奇特效   passive:     { key }                  數值完全由 key + 稀有度決定
     神鑄特效   godPassives: { key, roll }            強度值同一套刻度（base 的 80%~120%）
     附魔       enchants:    { key, gemLv, mult? }    附魔當下的寶石等級（手動附魔為 0）

   數值一律當場算（affixValue／passiveValue／godPassiveValue／enchantValue）。這樣參數表
   （config/Excel/game_parameters.xlsx → Equipment_Affix）或公式一改，**舊存檔既有裝備
   會跟著套用新值**，不會出現「新掉的裝備與背包裡同名效果數值不一致」，內測期間調平衡
   也不必刪檔。強化 +N 的 ×5% 本來就是讀取時乘（upgradeMult），這只是把同一原則
   推廣到隨機值與衍生值上。

   強度值刻度固定 1000，而不是「把隨機區間寬度等分」：區間寬度＝基準值×40%，
   會隨等級與稀有度從個位數暴增到數十萬（Lv1 生命值約 9 點、Lv500 神鑄創世超過 28 萬點），
   等分數若跟著裝備變，強度值本身就會再次被 base 變動污染。1000 階的取捨是
   舊存檔換算最壞飄移 0.049%（實測 724,423 → 724,574 生命，全詞條 × 等級 × 稀有度掃描）。 */
var STRENGTH_ROLL_MAX = 1000;

/* 強度值 → 區間倍率（0＝下限 80%、滿值＝上限 120%）。詞條與神鑄特效共用。
   刻意不夾限：區間外的舊值（GM 塞的、更早期公式產生的）照線性延伸仍還原成原數值。 */
function strengthMult(roll) {
  return 0.8 + (Number(roll) || 0) / STRENGTH_ROLL_MAX * 0.4;
}
// 擲一個強度值（0 ~ STRENGTH_ROLL_MAX 的整數，區間內均勻）
function rollStrength() {
  return Math.round(clamp(rnd(0, 1), 0, 1) * STRENGTH_ROLL_MAX);
}
// 數值 → 強度值（舊存檔換算用）；baseV＝該效果的基準值（區間中心的 100% 位置）
function strengthFromValue(val, baseV) {
  if (!(baseV > 0)) return 0;
  return Math.round(((Number(val) || 0) / baseV - 0.8) / 0.4 * STRENGTH_ROLL_MAX);
}

var AFFIX_REROLL_LOWER_WEIGHT = 1;
var AFFIX_REROLL_UPPER_BASE_WEIGHT = 1;
var AFFIX_REROLL_BIAS_EXPONENT = 0.3333;

function affixRerollUnit(affixCap) {
  var cap = Math.max(0, Number(affixCap) || 0);
  var lowerWeight = Math.max(0, Number(AFFIX_REROLL_LOWER_WEIGHT) || 0);
  var upperWeight = Math.max(0, Number(AFFIX_REROLL_UPPER_BASE_WEIGHT) || 0);
  var exponent = Math.max(0, Number(AFFIX_REROLL_BIAS_EXPONENT) || 0);
  // 詞條上限率是以「百分點」儲存（100 代表 100%）；0 時維持 A/B 等機率。
    if (cap > 0) upperWeight += Math.pow(cap / 100, exponent);
  var total = lowerWeight + upperWeight;
  if (!(total > 0)) return rnd(0, 1);
  return Math.random() * total < lowerWeight ? rnd(0, 0.5) : rnd(0.5, 1);
}

// 詞條基準值（不含隨機、不含強化）＝ (基礎值 + 每級成長×(裝備等級-1)) × 稀有度倍率
function affixBaseValue(key, itemLevel, rarityIdx) {
  var def = AFFIX_POOL[key];
  var r = RARITIES[rarityIdx];
  if (!def || !r) return 0;
  var base = Number(def.base) || 0;
  return (base + (Number(def.lv) || 0) * ((Number(itemLevel) || 1) - 1)) * r.mult;
}
// 依詞條定義進位：百分比類留一位小數，其餘取整（產出與顯示共用同一套進位）
function affixRoundValue(key, v) {
  var def = AFFIX_POOL[key];
  return (def && def.pct) ? Math.round(v * 10) / 10 : Math.round(v);
}
// 擲強度值：0 ~ STRENGTH_ROLL_MAX 的整數。洗煉與裝備神鑄以 affixCap（詞條上限率）偏重高數值段。
// ⚠️ 每次呼叫消耗的 Math.random 次數必須與改造前的 rollAffixValue 一致，
//    否則 ?seed=N 決定論模式與 headless 模擬器的逐檢查點比對會分岔。
function rollAffixStrength(affixCap) {
  if (affixCap === undefined) return rollStrength();
  return Math.round(clamp(affixRerollUnit(affixCap), 0, 1) * STRENGTH_ROLL_MAX);
}
// 強度值 → 最終詞條值。太古位置不看強度值：必為滿值再乘太古倍率（倍率日後可調且回溯生效）。
function affixValueFromStrength(key, itemLevel, rarityIdx, roll, ancient, valueMult) {
  var baseV = affixBaseValue(key, itemLevel, rarityIdx);
  if (!baseV) return 0;
  var v = ancient ? baseV * AFFIX_MAX_VALUE_MULT * ANCIENT_AFFIX_VALUE_MULT : baseV * strengthMult(roll);
  v *= Number(valueMult) > 0 ? Number(valueMult) : 1;
  return affixRoundValue(key, v);
}
// 最終詞條值 → 強度值（舊存檔換算用）；沒有基準值可推（詞條已下架／等級稀有度不明）時回 0
function affixStrengthFromValue(key, itemLevel, rarityIdx, val) {
  return strengthFromValue(val, affixBaseValue(key, itemLevel, rarityIdx));
}

/* ---- 詞條數值的唯一讀取入口 ----
   「這條詞條現在是多少」一律走這裡（不含強化倍率，由呼叫端自行乘 upgradeMult）。
   兩條相容路徑：
   1) 沒有 roll（舊存檔、或測試/GM 手寫的 {key,val}）→ 就地補上強度值後照算。
      存檔載入本來就會由 ensureItemAffixRolls 掃過，這裡是最後一道自癒，
      避免日後新增了裝備容器卻忘記掃，那些裝備會永久停在舊數值而且沒有任何錯誤訊息。
   2) 算不出基準值（詞條已從參數表下架／改名，或裝備的等級、稀有度不明）→ 沿用凍結的
      舊 val：既不會崩，也不會把玩家既有數值悄悄歸零。 */
function affixValue(it, a) {
  if (!a) return 0;
  if (a.roll === undefined || a.roll === null) ensureAffixRoll(it, a);
  if (a.roll === undefined || a.roll === null) return Number(a.val) || 0;
  var mult = (typeof isTwoHandItem === 'function' && isTwoHandItem(it))
    ? TWO_HAND_AFFIX_VALUE_MULT : 1;
  var imprint = it && it.imprint;
  var index = it && it.affixes ? it.affixes.indexOf(a) : -1;
  var affected = imprint && index >= 0 && imprint.index === index && !imprint.inactive;
  var ancient = a.ancient || (affected && imprint.kind === 'ancientAffix');
  if (affected && imprint.kind === 'sacredAffix') mult *= DIVINE_FORGE.sacredValue / ANCIENT_AFFIX_VALUE_MULT;
  return affixValueFromStrength(a.key, it ? it.level : 1, it ? it.rarity : 0,
    a.roll, ancient, mult);
}
/* 就地把舊格式（只有 val）換算為強度值並移除 val；已有 roll 則不動（冪等，可重複讀檔）。
   ⚠️ 換算用的是「現行參數」推出的基準值，所以只有在調整詞條參數**之前**完成換算才精確
   （見 ONE_TIME_MIGRATIONS.md 的說明：本次改造必須先於下一次詞條數值調整上線）。 */
function ensureAffixRoll(it, a) {
  if (!a || (a.roll !== undefined && a.roll !== null)) return a;
  var lv = it ? it.level : undefined, r = it ? it.rarity : undefined;
  if (!(affixBaseValue(a.key, lv, r) > 0)) return a;  // 推不出基準值：保留 val 當凍結值
  a.roll = a.ancient
    ? STRENGTH_ROLL_MAX                  // 太古位置必為滿值，舊值多少都重算為現行太古倍率
    : affixStrengthFromValue(a.key, lv, r, a.val);
  delete a.val;
  return a;
}
// 整件裝備的詞條正規化（存檔載入用；見 js/save.js fixLoadedItem）
function ensureItemAffixRolls(it) {
  if (!it || !Array.isArray(it.affixes)) return it;
  for (var i = 0; i < it.affixes.length; i++) ensureAffixRoll(it, it.affixes[i]);
  return it;
}

// 詞條可能範圍（洗煉區間顯示用）：基準值 × 0.8 ~ × 1.2
function getAffixLimits(key, itemLevel, rarityIdx, item) {
  var baseV = affixBaseValue(key, itemLevel, rarityIdx);
  var mult = (typeof isTwoHandItem === 'function' && isTwoHandItem(item))
    ? TWO_HAND_AFFIX_VALUE_MULT : 1;
  return {
    min: affixRoundValue(key, baseV * 0.8 * mult),
    max: affixRoundValue(key, baseV * AFFIX_MAX_VALUE_MULT * mult)
  };
}

// 強化倍率：每 +1 全詞條數值提高固定百分比（比率見下方算式）
/* 附魔威力：攻擊類 = (基底 + 裝備等級×每級) × 稀有度倍率 × (1 + 每寶石等級×寶石等級)；
   防禦／功能類 = 基底 + 稀有度×每階 + 寶石等級×每寶石等級（%，有上限）。 */
var ENCHANT_ATK = { base: 5, perLevel: 1.2, perGemLevel: 0.15 };
var ENCHANT_DEF = { base: 8, perRarity: 4, perGemLevel: 3, cap: 60 };
/* 分解產出：碎片 = (基底 + 等級×每級) × 稀有度分解倍率 × 隨機；金幣 = (基底 + 等級) × 稀有度分解倍率 × 倍率。 */
var SALVAGE_SCRAP = { base: 2, perLevel: 0.6 };
var SALVAGE_GOLD = { base: 3, mult: 10 };
/* 戰力評分的兩個乘區（參數表「6-裝備／戰力評分」a／b）。 */
var ITEM_SCORE_GODFORGED_PER_PASSIVE = 0.15;
var ITEM_SCORE_PER_RARITY = 0.06;
var UPGRADE_VALUE_MULT = 0.05;   // 參數表「6-裝備／強化倍率」：每 +1 全詞條數值提高的比率
function upgradeMult(item) { return 1 + UPGRADE_VALUE_MULT * (item.upgrade || 0); }

// 傳奇數值唯一來源為基礎值；不受裝備品質、等級、強化或雙手倍率影響。
function passiveValueFor(key, rarity) {
  var pd = PASSIVE_POOL[key];
  if (!pd) return 0;
  return Number(pd.base) || 0;
}
/* ---- 傳奇特效數值的唯一讀取入口 ----
   數值完全由 key 決定，所以存檔只留 { key }；下架效果才沿用凍結的舊 val。 */
function passiveValue(it, p) {
  if (!p) return 0;
  if (!PASSIVE_POOL[p.key]) return Number(p.val) || 0;
  return passiveValueFor(p.key);
}

/* 純函式：每套獨立選先穿者；舊檔未記順序時依裝備欄順序，早於後來的新穿戴。 */
function itemPassives(it) {
  if (!it || !(it.rarity >= PASSIVE_MIN_RARITY)) return [];
  var list = it && it.passive ? [it.passive] : [];
  if (it && it.imprint && it.imprint.passive && !it.imprint.inactive && !list.some(function (p) { return p.key === it.imprint.passive.key; })) list.push(it.imprint.passive);
  return list;
}
function divineSocketMultiplier(it, index) {
  return it && it.imprint && it.imprint.kind === 'sacredSocket' && !it.imprint.inactive && it.imprint.index === index ? DIVINE_FORGE.socketValue : 1;
}
function equippedPassiveOwners(equipment, asuraOn) {
  var owners = {}, ranks = {};
  SLOT_LIST.forEach(function (slot, i) {
    var it = equipment && equipment[slot];
    if (!it) return;
    if (slot === 'weapon2' && isTwoHandItem(it) && !asuraOn) return;
    var order = Number(it.legendaryEquipOrder);
    var rank = order > 0 && isFinite(order) ? order : i - SLOT_LIST.length;
    itemPassives(it).forEach(function (p) {
      if (!PASSIVE_POOL[p.key]) return;
      if (owners[p.key] === undefined || rank < ranks[p.key]) { owners[p.key] = slot; ranks[p.key] = rank; }
    });
  });
  return owners;
}
function equippedPassiveRepeated(it, equipment, asuraOn) {
  if (!it || !it.passive || !equipment) return false;
  var ownSlot = null;
  SLOT_LIST.some(function (slot) {
    var cur = equipment[slot];
    if (cur && (cur === it || (it.id !== undefined && cur.id === it.id))) { ownSlot = slot; return true; }
    return false;
  });
  var owner = equippedPassiveOwners(equipment, asuraOn)[it.passive.key];
  return ownSlot !== null && owner !== undefined && owner !== ownSlot;
}
// 舊存檔的傳奇特效：數值可推導 → 直接丟掉凍結值（冪等）
function ensurePassiveSource(it, p) {
  if (!p || p.val === undefined) return p;
  if (!PASSIVE_POOL[p.key]) return p;  // 已下架：保留 val 當凍結值
  delete p.val;
  return p;
}

/* ---- 神鑄創世專屬特效數值 ----
   ＝ base × (80% + 強度值/滿值 × 40%)，與詞條同一套強度值刻度。 */
function godPassiveValue(gp, item) {
  if (!gp) return 0;
  if (gp.roll === undefined || gp.roll === null) ensureGodPassiveSource(gp);
  var d = GODFORGE_POOL[gp.key];
  if (!d || gp.roll === undefined || gp.roll === null) return Number(gp.val) || 0;
  var mult = (typeof isTwoHandItem === 'function' && isTwoHandItem(item))
    ? TWO_HAND_EFFECT_VALUE_MULT : 1;
  return Math.round(d.base * strengthMult(gp.roll) * mult * 10) / 10;
}
// 舊存檔的神鑄特效：val → 強度值（冪等）
function ensureGodPassiveSource(gp) {
  if (!gp || (gp.roll !== undefined && gp.roll !== null)) return gp;
  var d = GODFORGE_POOL[gp.key];
  if (!d || !(d.base > 0)) return gp;                  // 推不出來：保留 val 當凍結值
  gp.roll = strengthFromValue(gp.val, d.base);
  delete gp.val;
  return gp;
}



/* ---- 附魔數值 ----
   攻擊類威力 = (5 + 裝備等級×1.2) × 稀有度倍率 × (1 + 0.15×寶石等級)
   （火焰附魔再 ×1.25，純高額傷害定位）
   防禦/功能類 = 8 + 稀有度×4 + 寶石等級×3（%，上限 60） */
function enchantPower(item, gemLevel) {
  var r = RARITIES[item.rarity];
  var v = (ENCHANT_ATK.base + item.level * ENCHANT_ATK.perLevel) * r.mult *
    (1 + ENCHANT_ATK.perGemLevel * (gemLevel || 0));
  return Math.round(v);
}
function enchantValueFor(item, bookKey, gemLevel) {
  var e = ENCHANTS[bookKey];
  if (e.cat === 'atk') {
    var v = enchantPower(item, gemLevel);
    if (bookKey === 'fire') v = Math.round(v * 1.25); // 火焰：純高額傷害
    return v;
  }
  // 抗性 / 功能類：百分比，隨稀有度與寶石成長，設定上限
  var val = Math.round((ENCHANT_DEF.base + legacyRarityIndex(item.rarity) * ENCHANT_DEF.perRarity +
    (gemLevel || 0) * ENCHANT_DEF.perGemLevel) * 10) / 10;
  return Math.min(val, ENCHANT_DEF.cap);
}

/* ---- 附魔數值的唯一讀取入口 ----
   附魔數值沒有隨機成分，但取決於「附魔當下用的寶石等級」（手動附魔為 0，混合合成為
   寶石等級 ×(1+寶石鑲嵌效率%)，故可能是小數），所以存檔留 { key, gemLv }，
   混合合成變異的 ×1.5 另存為 mult。數值一律由 enchantValueFor 當場算。 */
function enchantValue(it, en) {
  if (!en) return 0;
  if (en.gemLv === undefined || en.gemLv === null) ensureEnchantSource(it, en);
  if (en.gemLv === undefined || en.gemLv === null) return Number(en.val) || 0;
  var v = enchantValueFor(it, en.key, en.gemLv);
  var m = Number(en.mult);
  return (m > 0 && m !== 1) ? Math.round(v * m * 10) / 10 : v;
}
/* 附魔數值 → 附魔當下的寶石等級（舊存檔換算用）。
   反推的是 enchantValueFor 的逆；攻擊類的 base 取自 enchantPower 的 gemLevel=0 部分。
   ⚠️ 防禦／功能類有 60% 上限，若舊值已頂到上限，反推得到的是「剛好到上限的寶石等級」，
      重算後仍是 60%（值不變）；但日後若把上限調高，這件裝備只會漲到新上限的最低點。 */
function enchantGemLvFromValue(it, bookKey, val) {
  var e = ENCHANTS[bookKey];
  var r = it ? RARITIES[it.rarity] : null;
  var v = Number(val) || 0;
  if (!e || !r) return 0;
  if (e.cat === 'atk') {
    if (bookKey === 'fire') v = v / 1.25;   // 火焰附魔：純高額傷害，另乘 1.25
    var pow = (5 + (Number(it.level) || 1) * 1.2) * r.mult;
    if (!(pow > 0)) return 0;
    return (v / pow - 1) / 0.15;
  }
  return (v - 8 - legacyRarityIndex(Number(it.rarity) || 0) * 4) / 3;
}
// 舊存檔的附魔：val → gemLv（冪等）
function ensureEnchantSource(it, en) {
  if (!en || (en.gemLv !== undefined && en.gemLv !== null)) return en;
  if (!ENCHANTS[en.key] || !it || !RARITIES[it.rarity] || !isFinite(Number(it.level))) return en;
  en.gemLv = enchantGemLvFromValue(it, en.key, en.val);
  delete en.val;
  return en;
}

/* ---- 整件裝備的來源值正規化（存檔載入唯一入口：js/save.js fixLoadedItem）----
   把所有凍結數值換算成可重算的來源值。全部冪等：新格式進來就是 no-op。 */
function normalizeItemValueSources(it) {
  if (!it || typeof it !== 'object') return it;
  ensureItemAffixRolls(it);
  if (it.passive) ensurePassiveSource(it, it.passive);
  delete it.godPassives;
  if (it.imprint && it.imprint.affix) ensureAffixRoll(it, it.imprint.affix);
  var ens = (typeof itemEnchants === 'function') ? itemEnchants(it) : it.enchants;
  if (Array.isArray(ens)) {
    for (var i = 0; i < ens.length; i++) ensureEnchantSource(it, ens[i]);
  }
  return it;
}

/* ---- 裝備戰力評分（裝備比較與其他評估用）----
   評分 = Σ(詞條值 × 權重 × 強化倍率) + Σ(寶石值 × 權重)
        → 有被動 ×1.15 → + Σ(附魔值 × 1.2攻/2防) → ×(1 + 稀有度×0.06)
   未列出的詞條權重以 1 計。
   權重表 SCORE_WEIGHTS 已移至 js/data.js（由 Equipment_Affix 表「池=戰力權重」管理）。 */
function itemScore(it) {
  if (!it) return 0;
  var s = 0, um = upgradeMult(it);
  for (var i = 0; i < it.affixes.length; i++) {
    var a = it.affixes[i];
    s += (SCORE_WEIGHTS[a.key] || 1) * affixValue(it, a) * um;
  }
  if (it.imprint && it.imprint.affix) s += (SCORE_WEIGHTS[it.imprint.affix.key] || 1) * affixValue(it, it.imprint.affix) * um;
  // 鑲嵌的寶石計入評分；融合寶石逐屬性計
  if (it.sockets) {
    for (var j = 0; j < it.sockets.length; j++) {
      var g = it.sockets[j];
      if (!g) continue;
      if (g.fused) {
        g.fused.stats.forEach(function (fs) { s += fusedStatValue(fs) * divineSocketMultiplier(it, j) * (SCORE_WEIGHTS[GEM_TYPES[fs.type].stat] || 1); });
      } else if (GEM_TYPES[g.type]) {
        s += gemStatValue(g.type, g.level) * divineSocketMultiplier(it, j) * (SCORE_WEIGHTS[GEM_TYPES[g.type].stat] || 1);
      }
    }
  }
  // 符文與符文真言的屬性條目同樣計入評分；符文真言的機制以固定加成估價
  if (typeof rwItemStatEntries === 'function') {
    var rwEntries = rwItemStatEntries(it);
    for (var rj = 0; rj < rwEntries.length; rj++) s += rwEntries[rj].val * (SCORE_WEIGHTS[rwEntries[rj].key] || 1);
    if (typeof rwActiveWord === 'function' && rwActiveWord(it)) s *= 1 + 0.12 * rwActiveWord(it).word.tier;
  }
  if (it.rarity >= PASSIVE_MIN_RARITY && it.passive) s *= 1.15;
  if (it.rarity >= PASSIVE_MIN_RARITY && it.imprint && it.imprint.passive) s *= 1.15;
  var ens = itemEnchants(it);
  for (var ei = 0; ei < ens.length; ei++) {
    var e = ENCHANTS[ens[ei].key];
    if (e) s += (e.cat === 'atk') ? enchantValue(it, ens[ei]) * 1.2 : enchantValue(it, ens[ei]) * 2;
  }
  s *= 1 + rarityRank(it.rarity) * ITEM_SCORE_PER_RARITY;
  return s;
}

/* ---- 分解產出 ----
   碎片 = (2 + 裝備等級×0.6) × 稀有度分解係數 × rnd(0.85, 1.15)（最低 1）
   裝備分解金幣 = round((3 + 裝備等級) × 稀有度分解係數 × 10)。
   淘金濾網的當前關卡敵人金幣則由 factory.js 另計，作為額外金幣來源。
   附魔精華 = rollDropCount(稀有度基礎機率 × (1 + 精粹透鏡加成總合/100))
   鑲嵌寶石會在分解前取回，但分解本身不產出寶石。 */
var ANCIENT_AFFIX_SALVAGE_CHANCE = 50;
var ESSENCE_SALVAGE_CHANCE_BY_RARITY = [5, 7.5, 10, 15, 20, 25, 30, 100, 100, 0, 0, 0];
function essenceSalvageChanceForRarity(rarity) {
  var idx = clamp(Math.floor(Number(rarity) || 0), 0, ESSENCE_SALVAGE_CHANCE_BY_RARITY.length - 1);
  return ESSENCE_SALVAGE_CHANCE_BY_RARITY[idx];
}
function salvageResult(it, ancientEssenceBonus, essenceBonus) {
  var r = RARITIES[it.rarity];
  var out = {
    scrap: Math.max(1, Math.round((SALVAGE_SCRAP.base + it.level * SALVAGE_SCRAP.perLevel) * r.salv * rnd(0.85, 1.15))),
    gold: Math.round((SALVAGE_GOLD.base + it.level) * r.salv * SALVAGE_GOLD.mult),
    essence: 0, ancientEssence: 0
  };
  var essenceChance = essenceSalvageChanceForRarity(it.rarity) *
    (1 + Math.max(0, Number(essenceBonus) || 0) / 100);
  out.essence = rollDropCount(essenceChance);
  var ancientBaseChance = ancientEssenceSalvageChanceForRarity(it.rarity);
  var ancientSalvageChance = ancientBaseChance * (1 + (Number(ancientEssenceBonus) || 0) / 100);
  var ancientEssenceWon = ancientSalvageChance > 0 && chance(ancientSalvageChance);
  if (!ancientEssenceWon && it.affixes) {
    for (var ai = 0; ai < it.affixes.length; ai++) {
      if (it.affixes[ai] && it.affixes[ai].ancient && chance(ANCIENT_AFFIX_SALVAGE_CHANCE)) {
        ancientEssenceWon = true;
        break;
      }
    }
  }
  if (ancientEssenceWon) out.ancientEssence = 1;
  return out;
}

/* ============================================================
   §7 強化 / 洗煉 / 合成 / 生產線容量
   ============================================================ */

/* 強化基礎成功率：低強化段必成（免費段），之後每級遞減固定百分點，並有下限。 */
var UPGRADE_SUCCESS = { guaranteedUpTo: 0, full: 100, decayPerLevel: 6, floor: 30 };
function upgradeSuccessBase(nextLevel) {
  if (nextLevel <= UPGRADE_SUCCESS.guaranteedUpTo) return UPGRADE_SUCCESS.full;
  return Math.max(UPGRADE_SUCCESS.floor,
    UPGRADE_SUCCESS.full - (nextLevel - UPGRADE_SUCCESS.guaranteedUpTo) * UPGRADE_SUCCESS.decayPerLevel);
}
/* 強化費用：係數 × 底^強化等級 × (1 + 裝備等級 × 每級)，金幣與碎片各一組；
   碎片另乘 (1 + 稀有度編號 × perRarity)（R0＝1 倍、每高一階多 perRarity 倍，perRarity=1 時 R11＝12 倍）。
   ⚠️ 這裡原本的註釋寫死了係數，而且與程式碼已經不一致（註釋 1.45／0.08，實際 1.3／0.2）——
      正是 AI_RULES 9.1 要防的情況：註釋看起來像權威來源，讀的人不會回頭核對。 */
var UPGRADE_COST_GOLD = { coef: 25, base: 1.3, perLevel: 0.2 };
var UPGRADE_COST_SCRAP = { coef: 8, base: 1.35, perLevel: 0.04, perRarity: 0 };
function upgradeCost(it) {
  var lv = it.upgrade || 0;
  return {
    gold: Math.max(1, Math.round(UPGRADE_COST_GOLD.coef * Math.pow(UPGRADE_COST_GOLD.base, lv) * (1 + it.level * UPGRADE_COST_GOLD.perLevel))),
    // 遺物「碎片再生爐」：碎片 -N%（兩端共載，強化按鈕顯示的費用與實際扣款同一支）
    scrap: Math.max(1, Math.round((typeof relicDiscount === 'function' ? relicDiscount('upgradeScrapDiscount', 1) : 1) *
      UPGRADE_COST_SCRAP.coef * Math.pow(UPGRADE_COST_SCRAP.base, lv) * (1 + it.level * UPGRADE_COST_SCRAP.perLevel) *
      (1 + (it.rarity || 0) * UPGRADE_COST_SCRAP.perRarity)))
  };
}
// 實際強化成功率 = 基礎 × (1 + 「強化成功率」屬性%)（夾在 100% 內）；失敗損失半數材料
// 例：基礎 20%、強化成功率 +100% → 20% × (1 + 100%) = 40%
function upgradeSuccessChance(it) {
  var next = (it.upgrade || 0) + 1;
  return Math.min(100, upgradeSuccessBase(next) * (1 + getStats().enhanceSuccess / 100));
}

/* 洗煉費用（整件或單詞條同價）：金幣 = 係數 × 底^稀有度 × (1 + 裝備等級 × 每級)；
   精華 = 基礎精華費用 × 裝備等級 ÷ 除數，無條件捨去。基礎費用沿用
   REROLL_ESSENCE_COST 的逐稀有度表，表上沒有的稀有度退回 1 + 稀有度。
   品質倍率：稀有度編號 R6 起每高一階多 2 倍（R6＝2 倍…R11＝12 倍），先乘品質倍率再套次數加成。
   次數加成：每件裝備記 it.rerollCount（整件洗煉與單詞條洗煉共用一個計數），
   金幣與精華都再乘 min(maxMult, 1 + perCount% × 已洗煉次數)，乘完無條件捨去；
   遺物「節約瓶」折扣在次數加成之後套用，最終各項資源費用至少為 1。 */
var REROLL_COST_GOLD = { coef: 40, base: 1.7, perLevel: 0.15 };
var REROLL_COUNT_COST = { perCount: 1, maxMult: 100 };
/* 品質倍率：稀有度編號 R ≥ from 時，金幣與精華都再乘 perTier × (R − from + 1)；
   from=6、perTier=2 → R6＝2 倍、R7＝4 倍 … R11＝12 倍，R0～R5 不加價。 */
var REROLL_RARITY_COST = { from: 6, perTier: 2 };
/* 特定品質加價：稀有度編號 = rarity 的裝備再乘 mult（R8 神鑄神話的基礎費用沿用神話，補償性加價 40%）。 */
var REROLL_RARITY_EXTRA = { rarity: 8, mult: 1.4 };
function rerollRarityMult(rarity) {
  var r = Math.floor(Number(rarity) || 0);
  var m = r >= REROLL_RARITY_COST.from ? REROLL_RARITY_COST.perTier * (r - REROLL_RARITY_COST.from + 1) : 1;
  if (r === REROLL_RARITY_EXTRA.rarity) m *= REROLL_RARITY_EXTRA.mult;
  return m;
}
function rerollCountScale(base, count) {
  var pct = Math.min(REROLL_COUNT_COST.maxMult * 100, 100 + REROLL_COUNT_COST.perCount * Math.max(0, Math.floor(Number(count) || 0)));
  return Math.floor(base * pct / 100 + 1e-9);
}
function rerollCost(it) {
  var costTier = it.rarity === 8 ? 6 : legacyRarityIndex(it.rarity);
  var baseEssence = REROLL_ESSENCE_COST[it.rarity === 8 ? 6 : it.rarity];
  if (baseEssence === undefined) baseEssence = 1 + costTier;
  var rarityMult = rerollRarityMult(it.rarity);
  var essence = rerollCountScale(Math.floor(baseEssence * it.level / REROLL_ESSENCE_LEVEL_DIVISOR) * rarityMult, it.rerollCount);
  // 遺物「節約瓶」：精華 -N%（無條件捨去，與原本取整方向一致）
  if (typeof relicDiscount === 'function') essence = Math.floor(relicDiscount('rerollEssenceDiscount', essence));
  return {
    gold: Math.max(1, rerollCountScale(Math.round(REROLL_COST_GOLD.coef * Math.pow(REROLL_COST_GOLD.base, costTier) * (1 + it.level * REROLL_COST_GOLD.perLevel)) * rarityMult, it.rerollCount)),
    essence: Math.max(1, essence)
  };
}

// 合成大成功率：合成功能停用後不再受已刪除的合成零件影響。
function synthGreatChanceNow() {
  return SYNTH_GREAT_BASE;
}

// 背包擴充費用：a + b × c^購買次數（購買次數 = 已擴充次數 + 1，即本次為第幾次擴充）
// a/b/c＝INVENTORY_EXPAND_COST_BASE/MULT/RATE（data.js，參數表「7-容量／背包擴充費用」）
function inventoryExpandCost(upg) {
  var n = (upg || 0) + 1;
  var cost = INVENTORY_EXPAND_COST_BASE + INVENTORY_EXPAND_COST_MULT * Math.pow(INVENTORY_EXPAND_COST_RATE, n);
  // 遺物「鍍金鈕扣」：費用 -N%（js/relic.js；兩端共載，主執行緒讀 header 面板的遺物等級）
  if (typeof relicDiscount === 'function') cost = relicDiscount('inventoryExpandDiscount', cost);
  return Math.max(1, Math.round(cost));
}
// 背包擴充上限（含基礎容量）＝參數表 INVENTORY_MAX ＋ 遺物「次元行囊」。擴充按鈕、Worker 指令與面板一律讀這支。
function inventoryExpandMax() {
  return INVENTORY_MAX + (typeof relicValue === 'function' ? relicValue('inventoryMax') : 0);
}

// 生產線容量（皆為固定值）
function conveyorCap() { return CONVEYOR_CAP; }                              // 輸送帶固定上限
function synthBufCap() { return SYNTH_BUFFER_CAP + (typeof relicValue === 'function' ? relicValue('synthBuffer') : 0); } // 合成暫存區上限（固定值＋遺物「蓄能瓶」）

// 分解槽零件安裝格數：由初始格數起，使用金幣逐格解鎖至上限（兩者見 data.js）。
// 舊存檔沒有 salvageSlots 欄位時由 migrateSave 保留既有格數。
var SALVAGE_SLOT_MAX = 20;
var SALVAGE_SLOT_INITIAL = 10;
var SALVAGE_SLOT_LEGACY_DEFAULT = 10;
var SALVAGE_SLOT_UNLOCK_GOLD_BASE = 10000;
var SALVAGE_SLOT_UNLOCK_GOLD_RATE = 3;
function salvageSlotCount() {
  if (typeof G === 'undefined' || !G || !G.factory || G.factory.salvageSlots === undefined) return SALVAGE_SLOT_LEGACY_DEFAULT;
  var slots = Math.floor(Number(G.factory.salvageSlots) || SALVAGE_SLOT_INITIAL);
  if (slots < SALVAGE_SLOT_INITIAL) {
    G.factory.salvageSlots = SALVAGE_SLOT_INITIAL;
    return SALVAGE_SLOT_INITIAL;
  }
  slots = clamp(slots, SALVAGE_SLOT_INITIAL, SALVAGE_SLOT_MAX);
  G.factory.salvageSlots = slots;
  return slots;
}
// 解鎖至第 N 格的費用：10,000 × 3^(N-1)，N 為解鎖後的目標格數。
function salvageSlotUnlockCost(currentSlots) {
  var current = clamp(Math.floor(Number(currentSlots) || SALVAGE_SLOT_INITIAL), SALVAGE_SLOT_INITIAL, SALVAGE_SLOT_MAX);
  if (current >= SALVAGE_SLOT_MAX) return 0;
  var target = current + 1;
  return SALVAGE_SLOT_UNLOCK_GOLD_BASE * Math.pow(SALVAGE_SLOT_UNLOCK_GOLD_RATE, target - 1);
}

/* ============================================================
   §8 寶石
   ============================================================ */

/* 寶石能力值：直接查 GEM_TYPES[type].values（1~10 階逐階寫在配置表 Gems 的「1級～10級」欄），
   不再用基礎值／線性公式推算。階數夾在 1~10；values 缺項視為 0。 */
function gemStatValue(type, level) {
  var vals = GEM_TYPES[type].values;
  var lv = Math.max(1, Math.min(GEM_FORGE_MAX_LEVEL, Math.floor(level) || 1));
  return Number(vals && vals[lv - 1]) || 0;
}
/* ---- 融合寶石的屬性數值 ----
   融合寶石的數值來自整條融合樹的隨機遞迴（每次融合取 rnd(較小值, 較大值×2)），
   沒辦法只靠參數重算，但可以改用「相當於幾顆 5 階寶石」的**倍率**來存：
     stats: [{ type, mult }]，數值 = 5 階寶石數值 × mult
   融合公式全是線性運算，改在倍率空間做完全等價；而寶石 base 或曲線一改，
   融合寶石的數值就會跟著等比變動——`gemAttrDmgBaseV1` 那種一次性遷移
   （改 base 後手動縮放所有融合寶石快照）從此不再需要。 */
function fusedStatValue(s) {
  if (!s) return 0;
  if (s.divine) return gemStatValue(s.type, GEM_FORGE_MAX_LEVEL) * DIVINE_FORGE.gemValue;
  if (s.mult === undefined || s.mult === null) return Number(s.val) || 0;  // 舊格式／已下架寶石
  var base5 = GEM_TYPES[s.type] ? gemStatValue(s.type, GEM_MAX_LEVEL) : 0;
  if (!(base5 > 0)) return Number(s.val) || 0;
  return Math.round(base5 * (Number(s.mult) || 0) * 100) / 100;
}
// 數值 → 5 階等值倍率（產出與舊存檔換算共用）
function fusedStatMult(type, val) {
  var base5 = GEM_TYPES[type] ? gemStatValue(type, GEM_MAX_LEVEL) : 0;
  if (!(base5 > 0)) return 0;
  return Math.round((Number(val) || 0) / base5 * 10000) / 10000;
}
// 舊存檔的融合寶石：val → mult（冪等；推不出倍率就保留 val 當凍結值）
function ensureFusedGemSource(fg) {
  if (!fg || !Array.isArray(fg.stats)) return fg;
  fg.stats.forEach(function (s) {
    if (fg.divine || (s && s.divine)) return;
    if (!s || (s.mult !== undefined && s.mult !== null)) return;
    if (!GEM_TYPES[s.type] || !(gemStatValue(s.type, GEM_MAX_LEVEL) > 0)) return;
    s.mult = fusedStatMult(s.type, s.val);
    delete s.val;
  });
  return fg;
}

// 插槽數：依稀有度表（普通~稀有 1、獨特 2、史詩 3、傳說 4、神話 5、創世/神鑄創世 6）；
// 帶入物品時，雙手武器 ×1.75 後捨去（TWO_HAND_SOCKET_MULT → js/data.js）
function socketCountFor(rarity, it) {
  var r = RARITIES[clamp(rarity, 0, RARITIES.length - 1)];
  var n = r.sockets;
  if (it && typeof isTwoHandItem === 'function' && isTwoHandItem(it)) {
    n = Math.floor(n * TWO_HAND_SOCKET_MULT);
  }
  return n;
}
// 附魔欄位數：依稀有度表（普通 0、精良~獨特 1、史詩~神話 2、創世/神鑄創世 3）；雙手武器 +1
function enchantCapFor(it) {
  if (!ENCHANT_ENABLED) return 0;   // 附魔功能關閉（data.js）：沒有附魔欄
  var n =RARITIES[clamp(it.rarity, 0, RARITIES.length - 1)].enchants;
  if (typeof isTwoHandItem === 'function' && isTwoHandItem(it)) n += TWO_HAND_BONUS_ENCHANTS;
  return n;
}
// 詞條數硬上限：參數表 MAX_AFFIXES 為稀有度表基準的安全上限；雙手武器另加詞條數加成
function maxAffixesFor(it) {
  var bonus = (typeof isTwoHandItem === 'function' && isTwoHandItem(it)) ? TWO_HAND_BONUS_AFFIXES : 0;
  return MAX_AFFIXES + bonus;
}

/* ---- 寶石合成 / 轉換 / 拆解換算 ----
   合成素材數依目標階級決定；金幣依 FUSE_GOLD_COST[素材等級]。
   一級等值為各階合成素材數的連乘，拆解沿用同一成本。 */
var GEM_CONVERT_SLOTS = 9;     // 寶石轉換九宮格格數
var GEM_CONVERT_STACK = 1000;   // 每格同種同級寶石上限
var GEM_CONVERT_INPUT_COUNT = 2; // 同階任意兩顆換一顆指定種類

// 共用轉換計畫：各階獨立湊組，依槽位順序扣完整組，未成組寶石不扣除。
// 呼叫端先驗證槽位種類、階級、數量及庫存；本函式不讀寫狀態。
function gemConvertPlan(slots) {
  var totals = {}, outputs = {}, remainingToConsume = {}, consumed = [], remaining = [];
  slots.forEach(function (s) { totals[s.lv] = (totals[s.lv] || 0) + s.n; });
  Object.keys(totals).forEach(function (lv) {
    var n = Math.floor(totals[lv] / GEM_CONVERT_INPUT_COUNT);
    if (n) outputs[lv] = n;
    remainingToConsume[lv] = n * GEM_CONVERT_INPUT_COUNT;
  });
  slots.forEach(function (s) {
    var n = Math.min(s.n, remainingToConsume[s.lv]);
    if (n) consumed.push({ type: s.type, lv: s.lv, n: n });
    if (n < s.n) remaining.push({ type: s.type, lv: s.lv, n: s.n - n });
    remainingToConsume[s.lv] -= n;
  });
  return { outputs: outputs, consumed: consumed, remaining: remaining };
}
var GEM_DISMANTLE_KEEP = 0.7;  // 舊融合寶石拆解保留比例；一般寶石無損拆回前一階

function gemComposeInputCount(lv) {
  if (!Number.isInteger(lv) || lv < 1 || lv >= GEM_FORGE_MAX_LEVEL) return 0;
  if (lv === GEM_FORGE_MAX_LEVEL - 1) return GEM_COMPOSE_TOP_INPUT_COUNT;
  return lv >= GEM_MAX_LEVEL ? GEM_COMPOSE_HIGH_INPUT_COUNT : GEM_COMPOSE_INPUT_COUNT;
}
// 1 顆 lv 級寶石換算多少顆 1 級寶石。
function gemL1Worth(lv) {
  if (!Number.isInteger(lv) || lv < 1 || lv > GEM_FORGE_MAX_LEVEL) return 0;
  var worth = 1;
  for (var from = 1; from < lv; from++) worth *= gemComposeInputCount(from);
  return worth;
}
// 一般寶石無損拆回前一階，產量沿同一合成配方，不收金幣。
function gemDismantleYield(lv) {
  return Number.isInteger(lv) && lv >= 2 && lv <= GEM_FORGE_MAX_LEVEL ? gemComposeInputCount(lv - 1) : 0;
}
// 呼叫端驗證槽位與庫存後使用；輸入各自只拆一階，沒有連鎖拆解。
function gemDismantlePlan(slots) {
  var outputs = {}, count = 0;
  slots.forEach(function (s) {
    var lv = s.lv - 1, key = s.type + ':' + lv;
    if (!outputs[key]) outputs[key] = { type: s.type, lv: lv, n: 0 };
    outputs[key].n += s.n * gemDismantleYield(s.lv);
    count += s.n;
  });
  return { outputs: Object.keys(outputs).map(function (key) { return outputs[key]; }), count: count };
}
/* 融合寶石拆解：融合素材樹的葉子都是 5 階寶石（3 合 1 時各值 81 顆 1 級）。
   fg.leaves 記錄素材 5 階總數（融合寶石已無玩家入口，僅神級寶石與舊存檔會有）
   → 總成本 = gemL1Worth(5) × leaves 顆 1 級，拆解產出 = ⌊總成本 × 0.7⌋（依屬性種類均分）。
   ※ fg.fusions 為「融合世代」，僅用於顯示；
     舊存檔無 leaves 欄位時以 (fusions+1) 後備（migrateSave 會補）。 */
function fusedGemL1Worth(fg) { return gemL1Worth(GEM_MAX_LEVEL) * (fg.leaves || ((fg.fusions || 0) + 1)); }
function fusedGemDismantleYield(fg) { return fg.divine ? 0 : Math.floor(fusedGemL1Worth(fg) * GEM_DISMANTLE_KEEP); }

// 寶石商店升級費用 = GEM_SHOP_UPGRADE_BASE + GEM_SHOP_UPGRADE_GROWTH_BASE^商店目前等級
//                     × GEM_SHOP_UPGRADE_COEF；達 GEM_SHOP_MAX_LEVEL 時為 0
function gemShopUpgradeCost(level) {
  level = clamp(level || 1, 1, GEM_SHOP_MAX_LEVEL);
  if (level >= GEM_SHOP_MAX_LEVEL) return 0;
  return GEM_SHOP_UPGRADE_BASE + Math.pow(GEM_SHOP_UPGRADE_GROWTH_BASE, level) * GEM_SHOP_UPGRADE_COEF;
}

/* ============================================================
   §9 技能
   ============================================================ */

var SKILL_CAST_LOCK = 0.2;       // 由參數表「9-技能／施放硬直」套用；技能不再改動普攻 atkCd
var SKILL_CAST_HOLD = 0.3;        // 由參數表「9-技能／施放硬直」的參數b套用：技能放出之後角色再多站定幾秒，讓 3D 技能動作播完才繼續移動（0＝不站定）；不影響技能放出時間與普攻 atkCd
var SKILL_MIN_CAST_INTERVAL = 0.5; // 由參數表「9-技能／技能施放最短間隔」套用；各技能獨立、不受冷卻縮減影響

function skillMinimumInterval() {
  return (typeof SKILL_MIN_CAST_INTERVAL === 'number' &&
    isFinite(SKILL_MIN_CAST_INTERVAL) && SKILL_MIN_CAST_INTERVAL > 0)
    ? SKILL_MIN_CAST_INTERVAL : 0.4;
}

function skillCooldownWithMinimum(cooldown) {
  return Math.max(skillMinimumInterval(), Math.max(0, Number(cooldown) || 0));
}

// 裝載欄：前 LOADOUT_BASE_SLOTS 格開局即有；之後每格各有一條解鎖門檻（system_unlock 表「技能裝載欄 第N格」，
// 等級/轉生次數，走 progressReached）。只寫等級的門檻在轉生過後視為已越過，所以 1 轉後自然全開。
var LOADOUT_BASE_SLOTS = 2;
var LOADOUT_SLOT_UNLOCKS = [
  { level: 100, reinc: 0 },
  { level: 200, reinc: 0 },
  { level: 300, reinc: 0 },
  { level: 400, reinc: 0 }
];
var LOADOUT_SIZE = { base: LOADOUT_BASE_SLOTS, max: LOADOUT_BASE_SLOTS + LOADOUT_SLOT_UNLOCKS.length };
// 第 index 格（0 起算）的解鎖門檻；開局就有的格回傳 null
function loadoutSlotUnlock(index) { return LOADOUT_SLOT_UNLOCKS[index - LOADOUT_SIZE.base] || null; }
/* 純函式版本：不讀 G，讓讀檔遷移（save.js）能對「存檔裡的」等級與轉數算格數。
   loadoutSize() 是它讀取現況 G 的包裝，兩者必須是同一套規則——分成兩份算法遲早會飄。 */
function loadoutSizeFor(level, reincarnations) {
  if (typeof GM_TEST !== 'undefined' && GM_TEST && GM_TEST.skillUnlock) return LOADOUT_SIZE.max;
  var size = LOADOUT_SIZE.base;
  LOADOUT_SLOT_UNLOCKS.forEach(function (u) {
    if (progressReached(level, reincarnations, u.level, u.reinc)) size++;
  });
  return Math.min(LOADOUT_SIZE.max, size);
}
function loadoutSize() {
  if (typeof GM_TEST !== 'undefined' && GM_TEST && GM_TEST.skillUnlock) return LOADOUT_SIZE.max;
  var rc = (typeof reincarnationCount === 'function') ? reincarnationCount() : 0;
  var lvl = (typeof G !== 'undefined' && G.player && G.player.level) ? G.player.level : 1;
  return loadoutSizeFor(lvl, rc);
}

/* ---- 技能熟練度 ----
   打怪／道具獲得技能經驗；初始 0 級、上限 SKILL_MASTERY_MAX_LEVEL。
   經驗需求曲線先沿用玩家升級公式的未轉生版：a × L^b + c。 */
var SKILL_MASTERY_MAX_LEVEL = 2000;   // 熟練度等級上限
var SKILL_MASTERY_XP_A = 600;          // 熟練度經驗需求 係數 a
var SKILL_MASTERY_XP_B = 3;           // 熟練度經驗需求 次方 b
var SKILL_MASTERY_XP_C = 10;          // 熟練度經驗需求 常數 c
var SKILL_MASTERY_XP_RATE = 50;      // 擊殺獲得技能經驗 =怪物經驗 × 此% （道具/GM 直接給值）
function skillMasteryXpForLevel(l) {
  return Math.floor(SKILL_MASTERY_XP_A * Math.pow(l, SKILL_MASTERY_XP_B) + SKILL_MASTERY_XP_C);
}

// 技能冷卻基準值 = 技能冷卻 × (1 - 冷卻縮減%)；實際寫入時再套用每技能最低施放間隔。
function skillCdFor(sk) {
  var cdr = Math.min(90, (getStats().cdr || 0));
  return sk.cd * (1 - cdr / 100);
}
/* ============================================================
   §10 離線收益
   ============================================================ */

/* 離線依存檔所在關卡抽野外波次。時間只決定戰鬥場次，敵種與隻數由每一波的權重決定。 */
var OFFLINE_MAX_HOURS = 24;      // 基礎離線上限（小時）
var OFFLINE_WAVE_INTERVAL = 4;  // 每隔此秒數結算一場野外戰鬥

function offlineWaveCount(elapsed) {
  var interval = Math.max(1, Number(OFFLINE_WAVE_INTERVAL) || 1);
  return Math.max(0, Math.floor(elapsed / interval));
}

/* 面板專用投影：只複製 stats，不覆寫戰鬥的基準回復與汲取倍率。
   在 Worker 建快照時呼叫，主執行緒不依賴 G 或技能執行期狀態。
   lifesteal／manaSteal＝套用汲取倍率後「每次實際回復的定值」。 */
function playerPanelStats(st) {
  if (!st) return null;
  var out = Object.assign({}, st);
  out.passivePanel = {
    hpRegen: playerHpRegenPerSec(st), mpRegen: playerMpRegenPerSec(st),
    lifesteal: lifestealHealAmount(st.lifesteal),
    manaSteal: manaStealAmount(st.manaSteal),
    elemPct: typeof skill2ElemDamageUpPct === 'function' ? skill2ElemDamageUpPct() : 0,
    damageRed: typeof skill2PassiveDamageTakenMultiplier === 'function' ? (1 - skill2PassiveDamageTakenMultiplier()) * 100 : 0
  };
  return out;
}
