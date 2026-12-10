'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ BOSS 高塔（試煉之塔／地獄之塔／煉獄之塔） ============ */

var TOWER = {
  floor: 0,
  boss: null,        // NPC 表指定的首領
  bosses: [],        // 本場全部首領，保留已死亡實體供快照播放退場
  player: null,
  elapsed: 0,
  enrageChecked: false,
  enraged: false,
  dmgDealt: 0,
  bossDmgDealt: 0,
  playerPos: null,    // 我方戰場座標（＝ bfPlayerPos() 的參照，見 placeTowerCombatants）
  arena: null,        // 固定世界中心與範圍；同時投影給法陣顯示
  introCd: 0,         // 登場倒數（秒）：轉場期間戰鬥不開始、限時不走（見 TOWER_INTRO_SEC）
  result: null,       // 結束後的結算資料（顯示用）
  showingResult: false,
  auto: null,         // 連續挑戰 { floor, total, done, wins }；null = 未啟用
  autoNextCd: 0       // 連續挑戰下一場倒數（秒）
};
var TOWER_AUTO_DELAY = 1.0;   // 連續挑戰場與場之間的間隔（秒）
var TOWER_AUTO_RESULT_DELAY = 3.0; // 連續挑戰結果畫面停留秒數
var TOWER_AUTO_MAX = 999;     // 連續挑戰次數上限
/* 原接戰站位用來錨定法陣中心；玩家起點固定在法陣左側，首領沿用追擊與停步距離計算起點。
   未載入戰場幾何的環境仍以此作為相對我方的生成距離。 */
var TOWER_BOSS_SPAWN_DIST = 260;
var TOWER_PLAYER_SPAWN_LEFT_RATIO = 0.375;
/* 野外 ⇄ 魔王戰的轉場（js/battle-renderer.js 的黑圈收合：收 1.0 秒、全黑 0.35 秒、展開 1.05 秒）。
   模擬是即時的，畫面黑掉的那段戰鬥若照跑，60 秒限時會被吃掉、開場也看不到——
   所以塔戰開場先有一段「登場」：計時與雙方行動不走，黑圈展開完才互相靠近並開打。
   回到野外時同理，出怪延後同樣長度，黑幕中不會被偷打。兩個數字改了，渲染器的轉場要一起改。 */
var TOWER_INTRO_SEC = 2.4;
var TOWER_EXIT_SPAWN_HOLD_SEC = 2.4;

function setTowerAutoAdvance(on) {
  G.tower.autoAdvance = !!on;
  if (!on && TOWER.result && TOWER.result.advanceFloor) {
    TOWER.result.autoContinue = false;
    TOWER.result.autoCountdown = false;
  }
  UI.dirty.tower = true;
}

function towerLivingBosses() {
  return towerCombatBosses(TOWER).filter(function (boss) { return boss.hp > 0; });
}

function towerBossAppearanceKeys(def) {
  // 同名首領、同一組 3D 模型及同一組 2D 備援圖都不能同場。
  var variant = /_lv\d+(?=\.[^.]+$)/i;
  var keys = ['name:' + def.name.replace(/[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+$/, '')];
  if (def.img) keys.push('img:' + def.img.toLowerCase().replace(variant, ''));
  if (def.model3d && def.model3d.file) keys.push('model:' + def.model3d.file.toLowerCase().replace(variant, ''));
  return keys;
}

function makeTowerBosses(floor) {
  var bosses = [makeBoss(floor)];
  var count = towerBossCfg(floor).bossCount || 1;
  if (count === 1) return bosses;

  var purgatory = isPurgatoryTowerFloor(floor);
  var hell = isHellTowerFloor(floor);
  var first = purgatory ? TOWER_HELL_MAX_FLOOR + 1 : (hell ? TOWER_TRIAL_MAX_FLOOR + 1 : 1);
  var last = purgatory ? TOWER_PURGATORY_MAX_FLOOR : (hell ? TOWER_HELL_MAX_FLOOR : TOWER_TRIAL_MAX_FLOOR);
  var used = new Set(towerBossAppearanceKeys(towerBossDefFor(floor)));
  var pool = new Map();
  for (var other = first; other <= last; other++) {
    if (other === floor) continue;
    var def = towerBossDefFor(other);
    pool.set(def.id, def);
  }
  var candidates = Array.from(pool.values(), function (def) {
    return { def: def, keys: towerBossAppearanceKeys(def) };
  });
  while (bosses.length < count) {
    candidates = candidates.filter(function (entry) {
      return !entry.keys.some(function (key) { return used.has(key); });
    });
    if (!candidates.length) break;
    var selected = pick(candidates);
    selected.keys.forEach(function (key) { used.add(key); });
    bosses.push(makeBoss(floor, selected.def, bosses.length, bosses[0].affixes));
  }
  return bosses;
}

function makeBoss(floor, appearance, slot, towerIds) {
  var bd = towerBossDefFor(floor);           // 該關 BOSS（NPC 表 tower_boss 列，超過列數從頭輪）→ formula.js §4
  var look = appearance || bd;
  var bs = bossStatsFor(floor);              // BOSS 數值公式（含該關戰鬥倍率）→ formula.js §4
  /* 移動速度／攻擊速度／攻擊距離／視野：讀 NPC 表的 tower_boss 列（與野外 NPC 同一套換算，js/combat.js npcCombatProfile）。
     攻速是表上的絕對值（次/秒），不再乘階級或場景倍率；留白＝1 次/秒，移速與射程留白＝戰場預設。 */
  var prof = npcCombatProfile(bd, { aspd: 1 }, null, 'tower_boss');
  var b = {
    name: STR(1821, floor, look.name), emoji: look.emoji, img: look.img,
    npcId: look.id || null, model3d: look.model3d || null,
    hell: !!bs.hell,
    purgatory: !!bs.purgatory,
    level: bs.level,
    _powerLevelBonus: typeof monsterPowerLevelBonus === 'function' ? monsterPowerLevelBonus() : 0,
    maxHp: bs.hp, hp: bs.hp,
    atk: bs.atk, def: bs.def, mdef: bs.mdef,
    magic: !!bd.elem,                        // 元素 BOSS 以魔法攻擊（對玩家魔防）
    aspd: prof.aspd, dodge: bs.dodge, hit: bs.hit, // 命中率 = 基礎值 + 樓層×每層值 → formula.js §4
    runSpeed: prof.runSpeed, atkRange: prof.atkRange, // 座標單位；0＝用戰場預設 → js/battlefield.js
    atkCd: 1.5, effects: {}, ctrlRes: bs.ctrlRes,
    sightRange: typeof bfMeterPx === 'function' ? bfMeterPx(BF_TOWER_SEARCH_RANGE_M) : prof.sightRange,
    _alerted: false,
    elite: false, isBoss: true, towerBoss: true, xp: bs.xp,
    /* 浮字／特效定址沿用塔戰原有的 tb-float（我方是 tp-float）；
       Canvas 戰場也用它當這隻 BOSS 的實體 id（js/battle-renderer.js）。 */
    floatSel: slot ? 'tb-float-' + slot : 'tb-float',
    elem: bd.elem, attr: bd.attr || bd.elem || null, elemAtk: null, resist: {}, stunCount: 0,
    shield: 0, buffs: {}, dots: []
  };
  if (typeof eliteEquip === 'function' && typeof eliteRollSkills === 'function') {
    var towerIdx = (floor - 1) % BOSS_LIST.length;
    /* 玩家技能（js/elite_data.js bskPickForFloor）：這層解鎖的超神進化技能固定帶上；沒解鎖的 BOSS 額外多抽 NPC 隨機技能，101 層起每場隨機抽玩家技能。 */
    if (!towerIds) {
      var psk = (typeof bskPickForFloor === 'function') ? bskPickForFloor(floor) : { ids: [], extraNpc: 0 };
      towerIds = eliteRollSkills(bd, 'tower', { stage: floor, group: 1, tower: true, atkRange: 0, extraRnd: psk.extraNpc }).concat(psk.ids);
    }
    eliteEquip(b, towerIds, { tier: 'tower', towerIdx: towerIdx, towerCount: BOSS_LIST.length });
  }
  if (bd.elem) {
    b.elemAtk = {};
    ELEMENTS.forEach(function (e) { b.elemAtk[e] = 0; });
    b.elemAtk[bd.elem] = bs.elemAtkVal;
  }
  return b;
}

function startTowerFight(floor) {
  if (G.tower.active) return;
  if (floor < 1 || floor > TOWER_MAX_FLOOR) {
    blog(STR(1822, TOWER_MAX_FLOOR), 'warn');
    return;
  }
  if (floor > G.tower.highest + 1) { blog(STR(1823), 'warn'); return; }
  if (floor > towerOpenMaxFloor()) { blog(STR(DEMO_NOT_OPEN_STR), 'warn'); return; }   // demo 版：超過開放樓層
  // 挑戰金幣消耗 = round(a × 高塔樓層^b)，a/b 依樓層分層（towerChallengeCost → formula.js §5）
  var cost = towerChallengeCost(floor);
  if (G.player.gold < cost) {
    blog(STR(1824, floor, fmt(cost), fmt(G.player.gold)), 'warn');
    return;
  }
  G.player.gold -= cost;
  UI.dirty.header = true;
  blog(STR(1825, fmt(cost)), 'info');
  var st = getStats();
  if (typeof closeMysteryMerchant === 'function') closeMysteryMerchant();
  G.tower.active = true;
  TOWER.floor = floor;
  TOWER.bosses = makeTowerBosses(floor);
  TOWER.boss = TOWER.bosses[0];
  var chargePeriod = towerBossCfg(floor).chargePeriod;
  TOWER.bosses.forEach(function (boss) {
    boss._spawnAt = GT;
    boss.specialCd = chargePeriod;
  });
  TOWER.player = newPlayerEntity(st);
  // 死亡後立即連挑只帶入尚未結束的復活保護，不重置計時或帶入其他技能無敵。
  var reviveUntil = FIELD.player && FIELD.player._reviveInvulnUntil || 0;
  if (reviveUntil > GT) {
    TOWER.player._reviveInvulnUntil = reviveUntil;
    applyStatus(TOWER.player, 'invuln', { dur: reviveUntil - GT });
  }
  placeTowerCombatants(TOWER.boss);
  if (typeof eliteReset === 'function') eliteReset();
  // 塔戰玩家實體全新建立＝新一場戰鬥，清空技能執行期狀態（比照 skillCds 全新重置）
  if (typeof resetSkillRT === 'function') resetSkillRT();
  TOWER.player.atkCd = 0.3;
  TOWER.elapsed = 0;
  TOWER.introCd = TOWER_INTRO_SEC;
  TOWER.enrageChecked = false;
  TOWER.enraged = false;
  TOWER.dmgDealt = 0;
  TOWER.bossDmgDealt = 0;
  TOWER.result = null;
  TOWER.showingResult = false;
  if (typeof clearTowerFloatLayers === 'function') clearTowerFloatLayers();
  TOWER.bosses.forEach(function (boss) {
    var elemName = boss.elem && ENCHANTS[boss.elem] ? ENCHANTS[boss.elem].name : boss.elem;
    blog(STR(1826, boss.name, boss.level, fmt(boss.maxHp), fmt(boss.atk), fmt(boss.def), fmt(boss.mdef), fmt1(boss.hit), fmt1(boss.dodge), (elemName ? STR(1827, elemName) : '')), 'info', 'boss');
  });
  var towerName = TOWER.boss.purgatory ? STR(1828) : (TOWER.boss.hell ? STR(1829) : STR(1830));
  blog(STR(1831, towerName, floor, TOWER.boss.name, towerTimeLimitWithTalents(floor)), 'info');
  UI.dirty.tower = true; UI.dirty.battle = true;
}

/* ---- 戰場站位 ----
   塔戰與野外共用同一個戰場座標系（js/battlefield.js）：我方就是 BF_PLAYER 本人，
   以野外當下位置錨定法陣，黑幕換場時將玩家放到法陣左側起點，不歸零世界座標。
   野外在塔戰期間凍結，結束時整批清怪重來（finishTowerFight）。
   TOWER.playerPos 與 FIELD.playerPos 同一個參照，面板序列化時自然帶到最新值。
   沒載入 battlefield.js 的環境（部分單元測試）維持舊的無座標行為：
   bfPos 回 null ⇒ 射程判定一律放行、技能幾何退化成單體。 */
function placeTowerCombatants(boss) {
  TOWER.arena = null;
  if (typeof bfPlayerPos !== 'function') { TOWER.playerPos = null; return; }
  var home = bfPlayerPos();
  TOWER.playerPos = home;
  if (boss) boss.pos = { x: home.x + TOWER_BOSS_SPAWN_DIST, y: home.y };
  if (boss && typeof bfTowerArenaGeometry === 'function') {
    TOWER.arena = bfTowerArenaGeometry((home.x + boss.pos.x) / 2, (home.y + boss.pos.y) / 2);
    /* 沿用原先以基準畫寬反推的首領起點，不因玩家新起點改動首領位置。
       雙方先按原速互相接近；遠程首領停步後，由玩家補至普攻距離。
       首次出手前必須先進入攻擊射程（eliteTickOne），不再以遠處施法的冷卻補償出生位置。
       玩家起點獨立錨定法陣左側，不再隨雙方移速／射程改變。 */
    var gap = TOWER.arena.viewWidth;
    var playerSpeed = bfPlayerSpeed() * bfPlayerSpeedFactor(TOWER.player);
    var bossSpeed = bfEnemyRunSpeed(boss) * bfEnemySpeedFactor(boss);
    var contact = bfMeleeRange() + bfEntityRadius(boss);
    var approach = Math.max(0, gap - Math.max(contact, bfStopDistance(boss)));
    var bossTravel = approach * bossSpeed / (playerSpeed + bossSpeed);
    boss.pos.x = TOWER.arena.cx + contact / 2 + bossTravel + bfMeterPx(5);
    home.x = TOWER.arena.cx - TOWER.arena.viewWidth * TOWER_PLAYER_SPAWN_LEFT_RATIO;
    // 挑戰首領從遠端直接追向玩家，不受野外索敵視野限制而停住／遊走。
    boss._alerted = true;
    var bosses = towerCombatBosses(TOWER);
    var spacing = bosses.reduce(function (radius, entry) {
      return Math.max(radius, bfEntityRadius(entry));
    }, 0) * 2 + bfMeterPx(5);
    bosses.slice(1).forEach(function (entry, index) {
      var offset = (index % 2 === 0 ? -1 : 1) * (Math.floor(index / 2) + 1);
      entry.pos = { x: boss.pos.x, y: boss.pos.y + spacing * offset };
      entry._alerted = true;
    });
  }
}

/* ---- 連續挑戰 ----
   同一樓層自動重複挑戰 count 場，場與場之間間隔 TOWER_AUTO_DELAY 秒；
   金幣不足或次數用完自動停止並回到野外；戰鬥中按「撤退」立即中止。 */
function startTowerAuto(floor, count) {
  if (G.tower.active) return;
  count = Math.floor(count);
  if (!(count >= 1)) { blog(STR(1832), 'warn'); return; }
  if (count > TOWER_AUTO_MAX) count = TOWER_AUTO_MAX;
  TOWER.auto = { floor: floor, total: count, done: 0, wins: 0 };
  TOWER.autoNextCd = 0;
  blog(STR(1833, floor, count), 'info', 'boss');
  startTowerFight(floor);
  if (!G.tower.active) TOWER.auto = null; // 開場失敗（金幣不足 / 樓層未解鎖）
}

/* 遺物「急行令」的塔戰速度倍率：只在連續挑戰中生效；登場轉場（黑圈）期間不加速，
   因為那段時間與主執行緒的轉場動畫綁定（TOWER_INTRO_SEC）。 */
function towerAutoSpeedMult() {
  if (!TOWER.auto || typeof relicTowerAutoSpeedMult !== 'function') return 1;
  if (G.tower && G.tower.active && TOWER.introCd > 0) return 1;
  return relicTowerAutoSpeedMult();
}

function towerTick(dt) {
  if (typeof bfClampTowerCombatants === 'function') bfClampTowerCombatants();
  try { return towerTickInsideArena(dt); }
  finally {
    // 技能衝鋒／推拉及提早結算也走此收斂，不能只限制普通跑位。
    if (typeof bfClampTowerCombatants === 'function') bfClampTowerCombatants();
  }
}
function towerBossActionLocked(boss) {
  return !!(boss && boss.towerBoss && boss._towerActionUntil > GT);
}
function towerBossActionDuration(boss, castSeconds) {
  var rate = Number(boss && boss.aspd);
  return Math.max(rate > 0 ? .85 / rate : 1.275, Number(castSeconds) || 0);
}
function towerBossNeedsMoveStep(boss) {
  return !!(boss && boss.towerBoss && boss._rp && !towerBossActionLocked(boss) &&
    (!(boss._towerLastMoveAt > (boss._towerActionUntil || 0))));
}
function towerBossHoldAction(boss, kind, castSeconds) {
  if (!boss || !boss.towerBoss) return;
  var seconds = towerBossActionDuration(boss, castSeconds);
  boss._towerActionUntil = GT + seconds;
  boss._towerActionKind = kind;
  if (!boss._towerHasActed && boss._el) boss._el.repoAt = GT + seconds + Math.max(1,
    typeof eliteG === 'function' ? eliteG('repoMin', 4) : 4);
  boss._towerHasActed = true;
  if (typeof emitEnemyAct === 'function') emitEnemyAct(kind, boss, seconds);
}

/* 保命／復活及真正死亡逐隻判定；本場通關只在最後一隻倒下時計一次。 */
function towerCheckBossDeaths() {
  if (!G.tower.active || TOWER.showingResult) return true;
  var bosses = towerCombatBosses(TOWER);
  for (var i = 0; i < bosses.length; i++) {
    var boss = bosses[i];
    if (boss.hp > 0 || boss._towerDefeated) continue;
    if (typeof eliteBossUndying === 'function' && eliteBossUndying(boss)) {
      if (bosses.length === 1) return true;
    } else {
      boss._towerDefeated = true;
    }
  }
  if (!bosses.length || towerLivingBosses().length) return false;
  endTowerFight(true);
  return true;
}
function towerTickInsideArena(dt) {
  if (!(TOWER.player && TOWER.player._sgRevival && TOWER.player._sgRevival.mode === 'earthguard') &&
      typeof tickDeferredEnemyAttackRetaliations === 'function') tickDeferredEnemyAttackRetaliations();
  // 連續挑戰：上一場結束後倒數，自動開始下一場
  if (!G.tower.active && TOWER.auto && TOWER.autoNextCd > 0) {
    TOWER.autoNextCd -= dt;
    if (TOWER.autoNextCd <= 0) {
      TOWER.autoNextCd = 0;
      var auto = TOWER.auto;
      startTowerFight(auto.floor);
      if (!G.tower.active) { // 意外無法開場（金幣被其他系統消耗等）
        blog(STR(1834, auto.done, auto.total, auto.wins), 'warn', 'boss');
        TOWER.auto = null;
      }
    }
    return;
  }
  if (!G.tower.active || TOWER.showingResult) return;
  tickEnemyFrenzy(towerCombatBosses(TOWER), GT);
  // 黑幕完全消失後，雙方才按各自原移速互相靠近並開始戰鬥。
  if (TOWER.introCd > 0) { TOWER.introCd = Math.max(0, TOWER.introCd - dt); return; }
  var st = getStats();
  var p = TOWER.player;
  if (p && p._sgRevival && p._sgRevival.mode === 'earthguard') {
    tickSkillCds(p, dt);
    sgTickEarthguardRevival(p);
    if (typeof UI !== 'undefined' && UI.dirty) UI.dirty.battle = true;
    return;
  }
  var bcfg = towerBossCfg(TOWER.floor);   // 該塔戰鬥規則（限時/狂暴/蓄力）
  TOWER.elapsed += dt;

  // 限時判定
  if (TOWER.elapsed >= towerTimeLimitWithTalents(TOWER.floor)) { endTowerFight(false, 'timeout'); return; }

  // 狂暴判定：該塔狂暴檢查秒數時血量高於門檻（50% + 玩家「狂暴閾值」屬性）則狂暴
  if (!TOWER.enrageChecked && TOWER.elapsed >= bcfg.enrageTime) {
    TOWER.enrageChecked = true;
    towerLivingBosses().forEach(function (boss) {
      if (!(boss.hp / boss.maxHp * 100 > TOWER_ENRAGE_HP + st.enrageThreshold)) return;
      boss._towerEnraged = true;
      TOWER.enraged = true;
      blog(STR(1835, boss.name, Math.round((bcfg.enrageMult - 1) * 100)), 'log-enemy-buff');
    });
  }

  // 回復與冷卻（含再生增益）
  /* 高塔沒有每秒基礎生命回復（formula.js BASE_HP_REGEN 只作用於野外），
     因此這裡不能直接改用 playerHpRegenPerSec；新版技能【生命再生】／【魔力再生】
     （大地守護 T3／T4）的乘算則兩邊都要吃，故單獨乘在屬性值上。 */
  var regenHpMul = (typeof skill2RegenFactor === 'function') ? skill2RegenFactor('hp') : 1;
  var regenMpMul = (typeof skill2RegenFactor === 'function') ? skill2RegenFactor('mp') : 1;
  /* 入帳一律走 formula.js 的收斂點（夾上限的行為與改版前相同），溢出量才有地方可以接
     ——大地守護的傳奇【生命滋養】【魔力滋養】與超神【光耀之堂】吃的就是這一份。 */
  gainPlayerMana(p, st.mpRegen * regenMpMul * dt, st);
  var hot = buffVal(p, 'hot');
  if (st.hpRegen > 0 || hot > 0) {
    healPlayer(p, (st.hpRegen * regenHpMul + st.hp * hot / 100) * dt, st, { noShield: true });
  }
  tickSkillCds(p, dt);

  // 持續傷害
  var towerPlayerDotDeath = tickStatuses(p, dt);
  if (!towerPlayerDotDeath) {
    towerLivingBosses().forEach(function (boss) { tickStatuses(boss, dt); });
  }
  /* 狀態跳動特效的緩衝每步都要送出（Canvas 戰場與野外一樣播 Preset），
     否則這一批目標會殘留到下一個模擬步驟才送出去。 */
  if (typeof statusTickVfxFlush === 'function') statusTickVfxFlush();
  if (towerPlayerDotDeath) { endTowerFight(false, 'death'); return; }
  if (towerCheckBossDeaths()) return;

  /* 高級敵人技能（js/elite.js）：封魔塔 BOSS 與野外共用同一套引擎，這裡只負責「驅動它、處理它的後果」。
     玩家被技能打死 → 失敗；BOSS 被反震等打死 → 勝利。 */
  towerLivingBosses().forEach(function (boss) {
    // 站定出手不消耗跑位的六秒行走期限。
    if (towerBossActionLocked(boss) && boss._rp) boss._rp.t0 += dt;
  });
  if (typeof eliteTick === 'function') {
    if (eliteTick(dt)) { endTowerFight(false, 'death'); return; }
    if (towerCheckBossDeaths()) return;
  }
  var skillContext = {
    pEnt: p,
    getEnemies: towerLivingBosses,
    floatSel: 'tb-float',
    onDeaths: towerCheckBossDeaths,
    onDamage: function (d) { TOWER.dmgDealt += Math.max(0, d || 0); }
  };
  // 技能排程器（js/skills2.js tickSkill2；鏡射 combat.js fieldTick 掛點）
  if (typeof tickSkillSchedulers === 'function') {
    tickSkillSchedulers(dt, skillContext);
    if (!G.tower.active || TOWER.showingResult) return; // 排程結算若擊殺 BOSS（後棒填入）即結束本場
    if (p.hp <= 0) { endTowerFight(false, 'death'); return; }
  }
  if (typeof tickLegendaryEffects === 'function') {
    var legendaryTick = tickLegendaryEffects(dt, skillContext);
    if (!G.tower.active || TOWER.showingResult) return;
    if (legendaryTick && legendaryTick.playerKilled) { endTowerFight(false, 'death'); return; }
  }

  // 玩家行動：控制狀態不降低攻速或禁止出手，攻速增益照常。
  var skillCastTick = (typeof tickSkillCast === 'function') ? tickSkillCast(p, dt) : null;
  if (skillCastTick && skillCastTick.completed) {
    TOWER.dmgDealt += Math.max(0, skillCastTick.dmg || 0);
    if (towerCheckBossDeaths()) return;
    if (p.hp <= 0) { endTowerFight(false, 'death'); return; }
  }

  /* 走位（→ js/battlefield.js，與野外 fieldTick 同一組呼叫）：
     我方朝 BOSS 跑、施放硬直中站定；BOSS 朝我方逼近，近戰貼身、元素 BOSS 進射程就能開火。
     位移只在模擬層產生，Canvas 戰場只負責畫（見 battlefield.js bfTickPlayer 的說明）。 */
  var playerMoveDt = dt;
  if (skillCastTick && skillCastTick.casting) playerMoveDt = 0;
  else if (skillCastTick && skillCastTick.completed) playerMoveDt = skillCastTick.remainingDt;
  var enemies = towerLivingBosses();
  var b = enemies.length > 1 && typeof bfPickPrimary === 'function' ? bfPickPrimary(enemies, p._lockTarget) : enemies[0];
  if (!b) return;
  if (!p._sgRevival && typeof bfTickPlayer === 'function') bfTickPlayer(enemies, playerMoveDt, b, p);
  towerMoveBosses(enemies, dt);

  if (!playerActionControlBlocked(p, false) &&
      (typeof skillCastInProgress !== 'function' || !skillCastInProgress(p))) {
    var sres = pickAndCastSkill(p, enemies.length > 1 ? enemies : b, 'tb-float');
    if (sres) {
      // 使用攻擊結果的實際輸出，包含護盾吸收與擊殺時超出生命的溢出傷害。
      TOWER.dmgDealt += Math.max(0, (sres.dmg || 0));
      if (towerCheckBossDeaths()) return;
      if (p.hp <= 0) { endTowerFight(false, 'death'); return; } // 自傷技能
    }
    // 新版技能【狂風斬】攻速乘算：與 combat.js 野外掛點鏡射
    p.atkCd -= dt * slowFactor(p) * (1 + buffVal(p, 'aspdUp') / 100) *
      (typeof legendaryAttackSpeedMultiplier === 'function' ? legendaryAttackSpeedMultiplier(p, st) : 1) *
      (typeof skill2AspdFactor === 'function' ? skill2AspdFactor(p) : 1);
    /* 普攻是近戰：還沒走到 BOSS 面前就不出手，冷卻只保持在 ready、不累積欠債，
       走進距離的那一刻立刻補上這一擊（與野外同一條規則）。 */
    if (p.atkCd <= 0 && (b.hp <= 0 || (typeof bfPlayerCanReach === 'function' && !bfPlayerCanReach(b)))) {
      p.atkCd = 0;
    } else if (p.atkCd <= 0) {
      var res = doPlayerAttack(p, b, 'tb-float');
      TOWER.dmgDealt += Math.max(0, (res.dmg || 0));
      p.atkCd += 1 / st.aspd;
      if (typeof playerAttackHoldStart === 'function') playerAttackHoldStart(p, 1 / st.aspd);   // 揮擊播完才能再跑，不滑步
      if (towerCheckBossDeaths()) return;
      // 普攻期間的自傷（新版技能【血飲術】反噬）也可能致死：與上方自傷技能同樣補判
      if (p.hp <= 0) { endTowerFight(false, 'death'); return; }
    }
  }

  for (var i = 0; i < enemies.length; i++) {
    if (towerTickBossAttack(enemies[i], p, bcfg, dt)) return;
  }
}

function towerMoveBosses(enemies, dt) {
  var before = enemies.map(function (boss) {
    boss._towerStopForAction = !towerBossNeedsMoveStep(boss) && !towerBossActionLocked(boss) && !ccActionLocked(boss) &&
      !(typeof eliteLocked === 'function' && eliteLocked(boss)) &&
      (boss.atkCd <= dt * slowFactor(boss) || boss.specialCd <= dt) &&
      (typeof bfInAttackRange !== 'function' || bfInAttackRange(boss));
    return boss.pos && { x: boss.pos.x, y: boss.pos.y };
  });
  if (typeof eliteStepMotion === 'function') eliteStepMotion(enemies, dt);
  if (typeof bfTickApproach === 'function') bfTickApproach(enemies, dt);
  enemies.forEach(function (boss, index) {
    var pos = before[index];
    boss._towerMovedThisTick = !!(pos && boss.pos && Math.hypot(boss.pos.x - pos.x, boss.pos.y - pos.y) > 1e-8);
    if (boss._towerMovedThisTick) boss._towerLastMoveAt = GT;
  });
}

function towerTickBossAttack(b, p, bcfg, dt) {
  if (b.hp <= 0) return false;
  if (!ccActionLocked(b)) {
    var mult = b._towerEnraged ? bcfg.enrageMult : 1;
    b.atkCd -= dt * slowFactor(b);
    /* 打不到就不打（同野外 fieldMonsterAttack）：冷卻停在 ready，進射程當下出手。 */
    /* 技能施放中（js/elite.js eliteLocked）站著不普攻：當作還沒進射程，冷卻停在 ready，施放完立刻出手。 */
    var bossInRange = !b._towerMovedThisTick && !towerBossNeedsMoveStep(b) && !towerBossActionLocked(b) &&
      (typeof bfInAttackRange !== 'function' || bfInAttackRange(b)) &&
      !(typeof eliteLocked === 'function' && eliteLocked(b));
    if (b.atkCd <= 0 && !bossInRange) {
      b.atkCd = 0;
    } else if (b.atkCd <= 0) {
      var bossTarget = (typeof legendaryChooseEnemyAttackTarget === 'function')
        ? legendaryChooseEnemyAttackTarget(p) : p;
      towerBossHoldAction(b, 'attack');
      var bossHit = doMonsterAttack(b, bossTarget, 'tp-float', mult);
      // 使用攻擊結果的實際輸出，包含護盾吸收與擊殺時超出生命的溢出傷害。
      TOWER.bossDmgDealt += Math.max(0, (bossHit.dmg || 0));
      b.atkCd += (1 / b.aspd);
      if (p.hp <= 0) { endTowerFight(false, 'death'); return true; }
      if (b.hp <= 0) return towerCheckBossDeaths();
    }
    // 特殊技：每「蓄力周期」秒重擊（各塔獨立）
    b.specialCd = (b.specialCd === undefined ? bcfg.chargePeriod : b.specialCd) - dt;
    if (b.specialCd <= 0 && !bossInRange) b.specialCd = 0;   // 蓄滿了等進射程再砸
    if (b.specialCd <= 0 && bossInRange && !towerBossActionLocked(b) && p.hp > 0) {
      b.specialCd = bcfg.chargePeriod;
      var bossSpecialTarget = (typeof legendaryChooseEnemyAttackTarget === 'function')
        ? legendaryChooseEnemyAttackTarget(p) : p;
      towerBossHoldAction(b, 'cast');
      var bossSpecialHit = doMonsterAttack(b, bossSpecialTarget, 'tp-float', 2.2 * mult, STR(1836));
      TOWER.bossDmgDealt += Math.max(0, (bossSpecialHit.dmg || 0));
      if (p.hp <= 0) { endTowerFight(false, 'death'); return true; }
      if (b.hp <= 0) return towerCheckBossDeaths();
    }
  }
}

/* ---- 結算與失敗分析 ---- */
function endTowerFight(win, reason) {
  if (TOWER.showingResult) return;
  if (!win && reason === 'death' && TOWER.player && TOWER.player.hp > 0) return;
  // 玩家技能【不屈鬥魂】【天地再造】【逆轉乾坤】（js/elite_boss.js）：BOSS 致命傷時保命／復活，戰鬥繼續，呼叫端本來就會 return
  if (win && TOWER.boss && !TOWER.boss._towerDefeated && typeof eliteBossUndying === 'function' && eliteBossUndying(TOWER.boss)) return;
  // 致命傷免死先於復活／挑戰結算，不清BOSS、不記死亡、不停止挑戰。
  if (!win && reason === 'death' && typeof skills2TryLastStand === 'function' && TOWER.player &&
      skills2TryLastStand(TOWER.player, towerLivingBosses(), 'tb-float')) return;
  /* 新版技能【天地共生】（大地守護 T7，js/skills2.js）：死亡攔截。
     高塔有十來處 `p.hp <= 0 → endTowerFight(false, 'death')`，這裡是它們的共同出口；
     啟動五秒復甦演出後保留目前 BOSS 與挑戰；呼叫端 return，演出期間由 towerTick 暫停戰鬥。 */
  if (!win && reason === 'death' && typeof skills2TryRebirth === 'function' &&
      TOWER.player && skills2TryRebirth(TOWER.player)) {
    return;
  }
  // 符文真言【輪迴】（js/runeword.js）：死亡攔截；復活後戰鬥繼續，呼叫端本來就會 return
  if (!win && reason === 'death' && typeof rwTryRevive === 'function' &&
      TOWER.player && rwTryRevive(TOWER.player)) {
    return;
  }
  var b = TOWER.boss;
  var floor = TOWER.floor;
  var hpPct = towerBossHpPct(TOWER);
  var myDps = TOWER.elapsed > 0.5 ? TOWER.dmgDealt / TOWER.elapsed : 0;
  var needDps = towerBossMaxHp(TOWER) / towerTimeLimitWithTalents(floor);
  TOWER.showingResult = true;
  if (window.recordLootBattle) window.recordLootBattle('tower'); // 每次高塔挑戰算一場戰鬥
  if (win && window.recordLootKill) window.recordLootKill(undefined, 'tower'); // 擊敗 BOSS 計入殺敵數
  if (!win && reason !== 'death' && window.clearLastPlayerDamage) window.clearLastPlayerDamage();
  if (!win && window.recordLootDeath) window.recordLootDeath('tower');

  var result = {
    win: win, floor: floor, reason: reason || null,
    bossHpPct: Math.round(hpPct), myDps: myDps, needDps: needDps,
    enraged: TOWER.enraged, analysis: [], rewards: []
  };

  if (win) {
    var firstClear = floor > G.tower.highest;
    if (firstClear) {
      G.tower.highest = floor;
      if (typeof sgAfterSkillChange === 'function') sgAfterSkillChange();
    }
    blog(STR(1837, floor), 'good');
    if (typeof rwUnlockTowerWords === 'function') {
      var unlockedWords = rwUnlockTowerWords(G.tower.highest);
      if (unlockedWords) result.rewards.push(STR(1838, unlockedWords));
    }
    grantTowerBossRewards(floor, firstClear, b ? b.xp : 0, result.rewards);

    blog(STR(1847, result.rewards.join('、')), 'good', 'boss');
  } else if (reason === 'flee') {
    blog(STR(1848), 'warn');
    result.analysis.push(STR(1849));
  } else {
    blog(STR(1850, floor), 'bad');
    // 失敗分析系統
    if (reason === 'death') {
      result.analysis.push(STR(1851, Math.round(TOWER.elapsed)));
      if (b && b.elem) result.analysis.push(STR(1852, ENCHANTS[b.elem === 'fire' ? 'fireRes' : (b.elem === 'ice' ? 'iceRes' : 'ctrlRes')].name.slice(0, 2)));
      if (TOWER.enraged) result.analysis.push(STR(1853));
    } else {
      if (hpPct > 50) {
        result.analysis.push(STR(1854, Math.round(100 - hpPct), fmt(myDps), fmt(needDps)));
      } else {
        result.analysis.push(STR(1855, Math.round(hpPct)));
      }
      if (TOWER.enraged) result.analysis.push(STR(1856));
      result.analysis.push(STR(1857));
    }
    result.analysis.forEach(function (a) { blog('📋 ' + a, 'warn'); });
  }

  TOWER.result = result;

  // 連續挑戰：不彈結算視窗，自動接續下一場；撤退 / 次數用完 / 金幣不足則停止並回到野外
  if (TOWER.auto) {
    var auto = TOWER.auto;
    auto.done++;
    if (win) auto.wins++;
    result.autoTotal = auto.total;
    result.autoDone = auto.done;
    result.autoWins = auto.wins;
    result.autoLosses = auto.done - auto.wins;
    result.autoCountdown = reason !== 'flee';
    result.autoContinue = false;
    var tail = STR(1858, auto.done, auto.total, auto.wins, (auto.done - auto.wins));
    if (reason === 'flee') {
      blog(STR(1859, auto.floor, tail), 'warn', 'boss');
      TOWER.auto = null;
    } else if (auto.done >= auto.total) {
      blog(STR(1860, auto.floor, tail), 'good', 'boss');
      TOWER.auto = null;
    } else if (G.player.gold < towerChallengeCost(auto.floor)) {
      blog(STR(1861, fmt(towerChallengeCost(auto.floor)), tail), 'warn', 'boss');
      TOWER.auto = null;
    } else {
      result.autoContinue = true;
    }
    if (typeof showTowerResultModal === 'function') {
      showTowerResultModal(result, TOWER.player, towerCombatBosses(TOWER), TOWER.dmgDealt, TOWER.bossDmgDealt, {
        autoCountdown: result.autoCountdown,
        countdown: TOWER_AUTO_RESULT_DELAY / towerAutoSpeedMult()   // 遺物「急行令」：場間結算倒數一起縮短
      });
    } else {
      confirmTowerResult();
    }
    return;
  }

  // 連挑分支已 return，包含次數用完而清空 auto 的最後一場。
  // 缺欄舊存檔與新局皆預設開啟；仍照常支付下一層的挑戰費。
  if (win && G.tower.autoAdvance !== false && floor < TOWER_MAX_FLOOR &&
      G.player.gold >= towerChallengeCost(floor + 1)) {
    result.advanceFloor = floor + 1;
    result.autoContinue = true;
    result.autoCountdown = true;
  }
  if (typeof showTowerResultModal === 'function') {
    showTowerResultModal(result, TOWER.player, towerCombatBosses(TOWER), TOWER.dmgDealt, TOWER.bossDmgDealt,
      result.autoCountdown ? { autoCountdown: true, countdown: TOWER_AUTO_RESULT_DELAY } : null);
  }
}

/* 封魔塔 BOSS 勝利獎勵（2026-11-09 自 endTowerFight 抽出）：經驗、魂源、裝備、寶石、精華、符文、邀請券、太古精華、魔種、魔塵。
   bossXp 省略時依樓層重算（離線「星圖殘頁」沒有實際的 BOSS 實體）；rewards 給陣列就把獎勵文字推進去。
   首通才有的符文真言解鎖不在這裡，仍由 endTowerFight 處理。
   scale＝獎勵比例（省略＝1，一場完整獎勵）。0～1 之間給「部分獎勵」（離線「星圖殘頁」的零頭，2026-11-10）：
   經驗按比例；各階寶石及其他隨機掉落率乘上比例；固定數量的附魔精華按比例機率取整，期望值＝完整獎勵 × scale。 */
function grantTowerBossRewards(floor, firstClear, bossXp, rewards, scale) {
  rewards = rewards || [];
  var playerLevel = zeroRebirthLevel(G.player.level, G.player.reincarnations);
  scale = (scale === undefined || scale === null) ? 1 : Math.max(0, Math.min(1, Number(scale) || 0));
  var scaledCount = function (n) { var x = n * scale, base = Math.floor(x); return base + (chance((x - base) * 100) ? 1 : 0); };
  if (bossXp === undefined || bossXp === null) bossXp = bossStatsFor(floor).xp;
  // 獎勵：資源（零件改由熔爐升級取得）
  var rw = towerRewardFor(floor, firstClear);
  var st2 = getStats();
  var xpGain = Math.round((bossXp || 0) * (1 + st2.xpBonus / 100) * scale);
  // 玩家經驗＋技能熟練度經驗：高塔通關比照野外擊殺（demo 倍率在 gainEnemyXp）
  xpGain = gainEnemyXp(xpGain);
  UI.dirty.header = true;
  rewards.push(STR(106, fmt(xpGain)));
  var soulOriginRate = hellSoulOriginDropChance(floor);
  if (soulOriginRate > 0 && chance(soulOriginRate * scale)) {
    G.player.soulOrigin = (G.player.soulOrigin || 0) + 1;
    if (window.recordLootMat) window.recordLootMat('soulOrigin', 1, 'tower');
    rewards.push(STR(1839));
    UI.dirty.header = true;
  }
  // 裝備戰利品：依 Zone_Stage_Drops 封魔塔該層那一列，各品質獨立擲骰（>100% 必掉 + 餘數機率）
  var dropRow = towerBossDropFor(floor);
  var bossRates = dropRow.equipmentRates;
  var bossMult = 1 + st2.loot / 100;
  var lootCounts = [];
  for (var br = 0; br < bossRates.length; br++) {
    if (!bossRates[br]) continue;
    var bn = rollDropCount(bossRates[br] * bossMult * scale);
    if (!bn) continue;
    for (var bk2 = 0; bk2 < bn; bk2++) {
      pushConveyor(makeEquipment(rw.itemLevel, {
        rarity: br,
        level: rw.itemLevel
      }));
    }
    if (window.recordLootEquip) window.recordLootEquip(br, bn, 'tower');
    lootCounts.push(STR(1840, RARITIES[br].color, RARITIES[br].name, bn));
  }
  if (lootCounts.length) {
    rewards.push(STR(1841));
    for (var i = 0; i < lootCounts.length; i++) {
      rewards.push(lootCounts[i]);
    }
  }
  // 寶石：各階級沿樓層配置獨立擲骰；種類依結算前的角色等級套用 Gems 權重。
  var gemLabels = [];
  for (var gl = 0; gl < dropRow.gemRates.length; gl++) {
    if (!dropRow.gemRates[gl]) continue;
    var gemLv = gl + 1;
    for (var gn = rollDropCount(dropRow.gemRates[gl] * scale); gn > 0; gn--) {
      var gt = randomGemTypeForLevel(playerLevel);
      if (!gt) break;
      addGem(gt, gemLv, 1);
      if (window.recordLootGem) window.recordLootGem(gt, gemLv, 1, 'tower');
      gemLabels.push(gemLabel(gt, gemLv));
    }
  }
  if (gemLabels.length) rewards.push('💎 ' + gemLabels.join('、'));
  var essenceGain = scale >= 1 ? rw.essence : scaledCount(rw.essence);
  if (essenceGain > 0) {
    G.player.essence += essenceGain;
    if (window.recordLootMat) window.recordLootMat('essence', essenceGain, 'tower');
    rewards.push(STR(1843, essenceGain));
  }
  // 符文（符文真言的素材）：該層每個階數的掉落率讀表（js/runeword.js），部分獎勵的比例直接乘進機率
  if (typeof rwRollTowerRuneDrop === 'function') {
    var towerRunes = rwRollTowerRuneDrop(floor, st2.loot, scale);
    if (towerRunes.length) {
      rewards.push('🔷 ' + towerRunes.map(function (rid) { return runeLabel(rid); }).join('、'));
    }
  }
  var ticketRate = towerInvitationDropChance(floor, G.tower.highest, typeof relicPct === 'function' ? relicPct('merchantTicketDrop') : 0);
  if (ticketRate > 0 && chance(ticketRate * scale)) {
    addMerchantInvitations(1);
    rewards.push('🎟 ' + STR(2444, 1));
    if (window.recordLootMat) window.recordLootMat('mystery_invitation', 1, 'tower');
  }
  // 太古精華（40 層以上；獨立機率，不受掉寶率影響）
  var ancientEssenceRate = ancientEssenceDropChanceForBoss(floor);
  if (ancientEssenceRate > 0 && chance(ancientEssenceRate * scale)) {
    G.player.ancientEssence = (G.player.ancientEssence || 0) + 1;
    if (window.recordLootMat) window.recordLootMat('ancientEssence', 1, 'tower');
    rewards.push('<img src="images/icon_ancient_essence.png" class="res-icon" alt="' + STR(13) + '"> ' + STR(1844));
    UI.dirty.header = true;
  }
  // 魔種：僅煉獄之塔 BOSS，獨立判定 1 個
  var demonSeedRate = demonSeedDropChanceForBoss(floor);
  if (demonSeedRate > 0 && chance(demonSeedRate * scale)) {
    G.player.demonSeed = (G.player.demonSeed || 0) + 1;
    if (window.recordLootMat) window.recordLootMat('demonSeed', 1, 'tower');
    rewards.push(STR(1845));
    UI.dirty.header = true;
  }
  // 魔塵（神鑄材料）：掉落率 = min(30%, 2% + 樓層 × 0.2%)（bossDustRate → formula.js §5）
  if (chance(bossDustRate(floor) * scale)) {
    G.player.dust = (G.player.dust || 0) + 1;
    if (window.recordLootMat) window.recordLootMat('dust', 1, 'tower');
    rewards.push(STR(1846));
    UI.dirty.forge = true;
  }
  return rewards;
}

function confirmTowerResult() {
  var result = TOWER.result;
  if (!result || !TOWER.showingResult) return;
  var auto = TOWER.auto;
  var shouldStartNext = !!(result && result.autoContinue && auto);
  var advanceFloor = result.win && result.autoContinue && !auto &&
    G.tower.autoAdvance !== false ? result.advanceFloor : 0;
  finishTowerFight();
  if (advanceFloor) {
    startTowerFight(advanceFloor);
    return;
  }
  if (!shouldStartNext) return;
  startTowerFight(auto.floor);
  if (!G.tower.active) {
    blog(STR(1862), 'warn', 'boss');
    TOWER.auto = null;
  }
}

function stopTowerAutoFromResult() {
  if (TOWER.result) {
    TOWER.result.autoContinue = false;
    TOWER.result.autoCountdown = false;
  }
  if (TOWER.auto) blog(STR(1863), 'warn', 'boss');
  TOWER.auto = null;
  TOWER.autoNextCd = 0;
}

function finishTowerFight() {
  var playerDied = !!(TOWER.player && TOWER.player.hp <= 0);
  var reviveUntil = TOWER.player && TOWER.player._reviveInvulnUntil || 0;
  TOWER.showingResult = false;
  G.tower.active = false;
  if (typeof eliteReset === 'function') eliteReset();
  TOWER.boss = null;
  TOWER.bosses = [];
  TOWER.player = null;
  TOWER.playerPos = null;
  TOWER.arena = null;
  // 45 新技能：塔戰結束回野外＝場景切換，清空技能執行期狀態（避免塔內殘留排程打進野外）
  if (typeof resetSkillRT === 'function') resetSkillRT();
  /* 野外重生：生命與法力一起補滿——與野外死亡復活（js/combat.js fieldTick 的 reviveCd 出口）
     同一條規則。塔戰失敗＝死亡，回到野外時只回血不回魔會讓玩家一落地就沒法力可放技能。 */
  if (FIELD.player) {
    var fieldSt = getStats();
    FIELD.player.hp = fieldSt.hp;
    FIELD.player.mp = fieldSt.mp;
    if (playerDied) grantPlayerReviveProtection(FIELD.player);
    else if (reviveUntil > GT) {
      FIELD.player._reviveInvulnUntil = Math.max(FIELD.player._reviveInvulnUntil || 0, reviveUntil);
      applyStatus(FIELD.player, 'invuln', { dur: reviveUntil - GT });
    }
  }
  FIELD.monster = null; FIELD.monsters = []; FIELD._waveClearPending = false;
  holdFieldSpawn(TOWER_EXIT_SPAWN_HOLD_SEC);   // 回野外的轉場期間不出怪（見 TOWER_INTRO_SEC 的說明）
  UI.dirty.tower = true; UI.dirty.battle = true; UI.dirty.header = true; UI.dirty.factory = true;
}

function fleeTower() {
  if (!G.tower.active) return;
  endTowerFight(false, 'flee');
}
