'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ 天堂威能：升級消耗金幣（2026-10-22 取消轉生威能點） ============ */
var TALENT_COMPLETE_EFFECT_MULTIPLIER = 1.25;

/* 升到目標等級的金幣成本 = 升級金幣基數 × 升級金幣倍率^(目標等級 - 1)（威能表欄位，取整）。
   Lv.1 費用＝基數；目標等級 0 以下或超過上限＝0。 */
function talentUpgradeCost(id, targetLv) {
  targetLv = Math.floor(Number(targetLv) || 0);
  if (targetLv < 1 || targetLv > TALENT_MAX_LEVEL) return 0;
  var def = (typeof talentDef === 'function') ? talentDef(id) : null;
  if (!def) return 0;
  var grow = Number(def.goldGrow) || 1;
  return Math.floor((Number(def.goldBase) || 0) * Math.pow(grow, targetLv - 1));
}

/* 升到目標等級另需消耗魔魂本源（soulOrigin），數量＝目標等級（Lv.1 要 1 個、Lv.2 要 2 個…）。 */
function talentSoulCost(targetLv) {
  targetLv = Math.floor(Number(targetLv) || 0);
  return (targetLv < 1 || targetLv > TALENT_MAX_LEVEL) ? 0 : targetLv;
}

/* 升到 Lv.lv 的累計金幣成本（清除退還與已投入金額計算用） */
function talentTotalCost(id, lv) {
  lv = clamp(Math.floor(Number(lv) || 0), 0, TALENT_MAX_LEVEL);
  var sum = 0;
  for (var i = 1; i <= lv; i++) sum += talentUpgradeCost(id, i);
  return sum;
}

/* 天賦節點清單（轉數 + 定義）。內容只由 TALENT_TREES 與 TALENT_IMPLEMENTED_REINCARNATIONS
   決定，兩者都是 js/data.js 的靜態設定表（參數表是改寫 data.js 後整頁重載，
   見 js/param_autoreload.js:52，沒有執行期改寫路徑），所以整份清單建一次就好。

   為什麼要快取：talentStatBonuses 每次 computeStats 都會呼叫它，而 talentDef /
   talentTurn 還會各自再建一份再 filter 一次。實測 headless 模擬器裡光是天賦查找
   就佔總 CPU 的 17%——評估器每次規劃要跑約 47 次 computeStats，每一次都把
   80 個節點的清單重建一遍。

   ⚠️ 回傳的是同一個陣列，呼叫端不得就地改它（現行 8 個呼叫點都是 forEach/filter/map）。 */
var _TALENT_LIST_CACHE = null;
function talentList() {
  if (_TALENT_LIST_CACHE) return _TALENT_LIST_CACHE;
  var list = [];
  for (var turn = 1; turn <= TALENT_IMPLEMENTED_REINCARNATIONS; turn++) {
    (TALENT_TREES[turn] || []).forEach(function (def) {
      list.push({ turn: turn, def: def });
    });
  }
  _TALENT_LIST_CACHE = list;
  return list;
}

function talentDef(id) {
  var found = talentList().filter(function (entry) { return entry.def.id === id; })[0];
  return found ? found.def : null;
}

function talentTurn(id) {
  var found = talentList().filter(function (entry) { return entry.def.id === id; })[0];
  return found ? found.turn : 0;
}

function talentState() {
  if (!G.player.talents || typeof G.player.talents !== 'object') G.player.talents = {};
  if (!G.player.talents.levels || typeof G.player.talents.levels !== 'object') G.player.talents.levels = {};
  return G.player.talents;
}

/* 等級取用的唯一一份規則。拆成「吃 levels 表」的版本，是為了讓每次
   computeStats 只取一次 talentState()——talentStatBonuses 一輪要查約 160 次等級，
   每次都走 talentState() 的初始化檢查是白付的。規則本身仍然只有這一份。 */
function talentLevelIn(levels, id) {
  return clamp(Math.floor(Number(levels ? levels[id] : 0) || 0), 0, TALENT_MAX_LEVEL);
}

function talentLevel(id) {
  return talentLevelIn(talentState().levels, id);
}

function reincarnationCountSafe() {
  return typeof reincarnationCount === 'function' ? reincarnationCount() : Math.max(0, Math.floor(Number(G.player.reincarnations) || 0));
}

function talentUnlocked(id) {
  var turn = talentTurn(id);
  return turn > 0 && turn <= TALENT_IMPLEMENTED_REINCARNATIONS && reincarnationCountSafe() >= turn;
}

function talentSystemUnlockedAt(level, reincarnations) {
  return progressReached(level, reincarnations, TALENT_UNLOCK_LEVEL, TALENT_UNLOCK_REINCARNATION);
}

function talentSystemUnlocked() {
  return talentSystemUnlockedAt(G.player.level, reincarnationCountSafe());
}

function talentLevelValue(def, lv) {
  if (!def) return 0;
  lv = clamp(Math.floor(Number(lv) || 0), 0, TALENT_MAX_LEVEL);
  return lv * (Number(def.per) || 0);
}

/* 首次點亮只計一次威脅；純讀取，UI 可以傳入 Worker 的 levels 快照。 */
function talentThreatTotal(levels) {
  var source = levels || (typeof G !== 'undefined' && G && G.player && G.player.talents && G.player.talents.levels) || {};
  return talentList().reduce(function (sum, entry) {
    return sum + (!entry.def.disabled && talentLevelIn(source, entry.def.id) > 0 ? Math.max(0, Number(entry.def.threat) || 0) : 0);
  }, 0);
}

function monsterPowerLevelBonus() {
  return Math.floor(talentThreatTotal() / 10);
}

/* ONE-TIME MIGRATION powerThreatV1：在新上限夾限前，按舊制退還投入。 */
function migratePowerSave(data) {
  if (data.powerThreatV1) return;
  var p = data.player;
  var state = p.talents || { levels: {} };
  var refund = 0, goldRefund = 0;
  talentList().forEach(function (entry) {
    var lv = clamp(Math.floor(Number((state.levels || {})[entry.def.id]) || 0), 0, 100);
    refund += (Math.min(lv, 50) + Math.max(0, lv - 50) * 2) * (entry.turn + 9);
  });
  // 已刪除的四個舊解鎖節點仍依歷史成本退還，避免早期存檔遺失投資。
  [3, 4, 7, 10].forEach(function (turn) {
    var lv = clamp(Math.floor(Number((state.levels || {})['t' + turn + '_potential']) || 0), 0, 100);
    refund += (Math.min(lv, 50) + Math.max(0, lv - 50) * 2) * (turn + 9);
  });
  var oldMax = Math.min(30, 10 + Math.max(0, Math.floor(Number(p.reincarnations) || 0)) * 2);
  var oldLevels = state.potentialLevels || {};
  ['velocityForce', 'lightningOverdrive', 'chronoCollapse', 'absoluteSanctuary', 'lastStandUndying',
    'timeBarrier', 'dualCoreFusion', 'omegaImpact', 'sacredInversion', 'chronosStasis'].forEach(function (id) {
    var lv = clamp(Math.floor(Number(oldLevels[id]) || 0), 0, oldMax);
    for (var i = 0; i < lv; i++) goldRefund += Math.min(5000000, Math.floor(1000 * i + Math.pow(20, 1 + i / 10)));
  });
  p.reincarnationTalentPoints = Math.max(0, Number(p.reincarnationTalentPoints) || 0) + refund;
  p.gold = Math.max(0, Number(p.gold) || 0) + goldRefund;
  p.talents = { levels: {} };
  p.loadout = (p.loadout || []).filter(function (ref) { return typeof ref !== 'string' || ref.indexOf('potential:') !== 0; });
  data.powerThreatV1 = true;
  if (refund || goldRefund) {
    data._talentRespecNotice = STR(843, refund, goldRefund);
    data._talentRespecConfirm = true;
  }
}

/* levels 可省略（省略＝當場取）。傳進來是給 talentStatBonuses 用的：
   它一輪要問 10 個轉數，每個都重取一次 levels 表沒有意義。 */
function talentTreeComplete(turn, levels) {
  var tree = (TALENT_TREES[turn] || []).filter(function (def) { return !def.disabled; });
  // 節點數不再寫死 8：5/6/8/9 轉在 2026-08-07 各補了一個地屬性節點而成為 9 個。
  // 這個判斷只是「這一轉有節點、且全部滿級」，節點數量本身不該是條件。
  if (!tree.length) return false;
  var lv = levels || talentState().levels;
  for (var i = 0; i < tree.length; i++) {
    if (talentLevelIn(lv, tree[i].id) < TALENT_MAX_LEVEL) return false;
  }
  return true;
}

function talentCompleteMultiplier(turn, levels) {
  return talentTreeComplete(turn, levels) ? TALENT_COMPLETE_EFFECT_MULTIPLIER : 1;
}

/* GM 直接切換轉生次數：威能升級改花金幣後沒有點數池可重建，只清空等級。 */
function resetTalentsForReincarnationGM(count) {
  var state = talentState();
  talentList().forEach(function (entry) { state.levels[entry.def.id] = 0; });
  talentRefresh();
}

function talentSpentGold() {
  var spent = 0;
  talentList().forEach(function (entry) {
    spent += talentTotalCost(entry.def.id, talentLevel(entry.def.id));
  });
  return spent;
}

/* ⚠️ 這份範本同時是「白名單」：talentStatBonuses 只累加 out[stat] !== undefined 的欄位，
   所以漏一個鍵＝那個天賦節點點了也沒有效果，而且不會噴任何錯。
   元素三族（elemX / dmgVsX / resVsX）因此改由 ELEMENTS 生成，新增屬性時不必回頭補這裡。 */
function talentBonusesTemplate() {
  var t = {
    strPct: 0, agiPct: 0, intPct: 0, vitPct: 0, defPct: 0, mdefPct: 0,
    pRes: 0, mRes: 0, elemRes: 0, globalDmgRed: 0, critRate: 0,
    critDmg: 0, evasion: 0, hit: 0, hpPct: 0, shieldEff: 0, normalDmg: 0,
    eliteDmg: 0, bossDmg: 0, normalDmgRed: 0, eliteDmgRed: 0, bossDmgRed: 0,
    patkPct: 0, matkPct: 0, totalDmgPct: 0, gemEff: 0,
    // 4 轉（2026-11-06 取代舊技能分類加成 skillPhys／skillMagic／skillDef／skillSpecial／skillPassive，
    // 那五個在舊技能系統移除後沒有任何讀取點）
    pPen: 0, mPen: 0, ccRed: 0, goldBonus: 0, xpBonus: 0
  };
  for (var i = 0; i < ELEMENTS.length; i++) {
    var suffix = ELEMENTS[i].charAt(0).toUpperCase() + ELEMENTS[i].slice(1);
    t['elem' + suffix] = 0;
    t['dmgVs' + suffix] = 0;
    t['resVs' + suffix] = 0;
  }
  return t;
}

/* computeStats 熱路徑：每轉只判斷一次全滿倍率，再累加各節點效果。 */
function talentStatBonuses() {
  var out = talentBonusesTemplate();
  var levels = talentState().levels;
  var list = talentList();
  var multipliers = {};
  for (var turn = 1; turn <= TALENT_IMPLEMENTED_REINCARNATIONS; turn++) {
    multipliers[turn] = talentCompleteMultiplier(turn, levels);
  }
  for (var j = 0; j < list.length; j++) {
    var def = list[j].def;
    var value = def.disabled ? 0 : talentLevelValue(def, talentLevelIn(levels, def.id)) * multipliers[list[j].turn];
    if (out[def.stat] !== undefined) out[def.stat] += value;
  }
  return out;
}

function talentRefresh() {
  refreshMonsterPower();
  if (typeof markStatsDirty === 'function') markStatsDirty();
  if (typeof UI !== 'undefined' && UI.dirty) {
    UI.dirty.header = true; UI.dirty.talents = true; UI.dirty.skills = true; UI.dirty.battle = true; UI.dirty.tower = true;
  }
}

/* 配點時同步已在場敵人的強度；保持血量比例、階級、站位與戰鬥進度。 */
function refreshMonsterPower() {
  var bonus = monsterPowerLevelBonus();
  var enemies = typeof fieldEnemyList === 'function' ? fieldEnemyList() : [];
  if (typeof TOWER !== 'undefined' && TOWER) enemies = enemies.concat(towerCombatBosses(TOWER));
  enemies.forEach(function (enemy) {
    if (!enemy || enemy.hp <= 0 || enemy._powerLevelBonus === bonus) return;
    var oldBonus = Number(enemy._powerLevelBonus) || 0;
    var before, after;
    if (enemy.towerBoss) {
      before = bossStatsFor(TOWER.floor, oldBonus);
      after = bossStatsFor(TOWER.floor, bonus);
    } else if (enemy._stage) {
      before = monsterStatsFor(enemy._stage, false, false, oldBonus);
      after = monsterStatsFor(enemy._stage, false, false, bonus);
    } else return;
    var hpRatio = enemy.hp / enemy.maxHp;
    enemy.maxHp *= after.hp / before.hp;
    enemy.hp = enemy.maxHp * hpRatio;
    ['atk', 'def', 'mdef'].forEach(function (key) { enemy[key] *= after[key] / before[key]; });
    if (enemy.towerBoss && enemy.elemAtk && enemy.elem) enemy.elemAtk[enemy.elem] *= after.elemAtkVal / before.elemAtkVal;
    var npc = !enemy.towerBoss && typeof NPC_CONFIG_TABLE !== 'undefined' && NPC_CONFIG_TABLE[enemy.npcId];
    var tier = enemy._npcTier || enemy._tier || (enemy.isBoss ? 'boss' : (enemy.elite ? 'elite' : 'normal'));
    enemy.hit += (after.hit - before.hit) * (npc && typeof npcFieldStatMult === 'function' ? npcFieldStatMult(npc, tier, 'hitMult') : 1);
    enemy.dodge += (after.dodge - before.dodge) * (npc && typeof npcFieldStatMult === 'function' ? npcFieldStatMult(npc, tier, 'dodgeMult') : 1);
    enemy.level += bonus - oldBonus;
    enemy._powerLevelBonus = bonus;
  });
}

/* 內測頁面捷徑兩端共用主機規則；Worker 仍以自己的 location 驗證。 */
function talentDevServer() {
  var loc = (typeof window !== 'undefined' && window.location) || (typeof location !== 'undefined' && location);
  if (!loc) return false;
  var host = loc.hostname || '';
  return loc.protocol === 'file:' ||
    ['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0'].indexOf(host) !== -1 ||
    /^192\.168\.\d+\.\d+$/.test(host) || /^10\.\d+\.\d+\.\d+$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(host) || /\.(local|test)$/.test(host);
}

/* 內測直接設定，不經金幣升級／退款；一次完成後沿正式路徑刷新。 */
function talentDevSetPage(turn, full) {
  if (!talentDevServer()) throw new Error('Internal server only');
  if (!Number.isInteger(turn) || turn < 1 || turn > TALENT_IMPLEMENTED_REINCARNATIONS || !TALENT_TREES[turn] || typeof full !== 'boolean') throw new Error('Invalid talent page');
  if (G.tower && G.tower.active) return STR(164);
  if (reincarnationCountSafe() < turn) return STR(846, turn);
  var levels = talentState().levels;
  TALENT_TREES[turn].forEach(function (def) {
    if (!def.disabled) levels[def.id] = full ? TALENT_MAX_LEVEL : 0;
  });
  talentRefresh();
  return null;
}

function talentUpgrade(id) {
  var def = talentDef(id);
  if (!def) return STR(844);
  if (def.disabled) return def.disabledReason || STR(845);
  if (!talentUnlocked(id)) return reincarnationCountSafe() < talentTurn(id) ? STR(846, talentTurn(id)) : STR(847);
  var lv = talentLevel(id);
  if (lv >= TALENT_MAX_LEVEL) return STR(848);
  var cost = talentUpgradeCost(id, lv + 1);
  if ((G.player.gold || 0) < cost) return STR(849, fmtFull(cost));
  var soulCost = talentSoulCost(lv + 1);
  if ((G.player.soulOrigin || 0) < soulCost) return STR(2590, fmtFull(soulCost));
  G.player.gold -= cost;
  G.player.soulOrigin = (G.player.soulOrigin || 0) - soulCost;
  talentState().levels[id] = lv + 1;
  talentRefresh();
  return null;
}

function talentMax(id) {
  var start = talentLevel(id), changed = false;
  while (talentLevel(id) < TALENT_MAX_LEVEL && talentUpgrade(id) === null) changed = true;
  if (changed) return null;
  return start >= TALENT_MAX_LEVEL ? STR(848) : STR(91);
}

function talentDowngrade(id) {
  var def = talentDef(id);
  if (!def) return STR(844);
  var lv = talentLevel(id);
  if (!lv) return STR(850);
  talentState().levels[id] = lv - 1;
  talentRefresh();
  return null;
}

function talentDelete(id) {
  var def = talentDef(id);
  if (!def) return STR(844);
  talentState().levels[id] = 0;
  talentRefresh();
  return null;
}

function inventoryCapacityWithTalents(base) {
  return (base === undefined ? INVENTORY_CAP + (G.player.invUpgrades || 0) : base);
}
