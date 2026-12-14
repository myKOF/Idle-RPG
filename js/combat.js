'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ 戰鬥引擎（野外 + 共用攻擊邏輯 + 技能） ============ */

// 野外戰鬥狀態
var FIELD = {
    player: null,      // { hp, mp, shield, atkCd, skillCd, effects:{}, buffs:{}, dots:[] }
    monster: null,
    monsters: [],
    spawnCd: 0,
    reviveCd: 0,
    dieCd: 0,          // 死亡動作剩餘秒數（REVIVE_DIE_SEC）：播完才開始 reviveCd 倒數
    riseCd: 0,        // 死亡復活倒數結束後的起身動作剩餘秒數（REVIVE_RISE_SEC）
    dpsWindow: []      // [ [GT, dmg], ... ] 供 DPS 顯示
};

var COMBAT_PAUSED = false;
var FIELD_ENEMY_FLOAT_SEQ = 0;
var BASIC_DAMAGE_FLOAT_GROUP_SEQ = 0;

function isCombatPaused() {
    return COMBAT_PAUSED;
}

function setCombatPaused(paused) {
    COMBAT_PAUSED = !!paused;
    if (COMBAT_PAUSED && typeof clearTowerFloatLayers === 'function' &&
        typeof G !== 'undefined' && G && G.tower && G.tower.active) {
        clearTowerFloatLayers();
    }
    if (typeof UI !== 'undefined' && UI.dirty) UI.dirty.battle = true;
    return COMBAT_PAUSED;
}

function toggleCombatPaused() {
    return setCombatPaused(!COMBAT_PAUSED);
}

/* 玩家保留控制狀態，但 act／aspd 不生效（ccLockOn）。死亡復甦與施法時間
   仍走各自閘門；GM 鎖血沿用既有的倒地例外。 */
function playerActionControlBlocked(pEnt, includeDowned) {
    if (typeof gmHpLockActive === 'function' && gmHpLockActive(pEnt)) return false;
    if (ccActionLocked(pEnt)) return true;
    return includeDowned !== false &&
        (typeof skill2DownedActive === 'function') && skill2DownedActive();
}

function newPlayerEntity(st) {
    var ent = { hp: st.hp, mp: st.mp, shield: 0, shieldMax: 0, shieldMaxVersion: SHIELD_MAX_VERSION, atkCd: 1 / st.aspd, _targetSwitchCd: 0, skillCds: {}, buffs: {}, dots: [], effects: {}, _lastStandAt: 0, _skillCastRemaining: 0, _skillCastId: '' };
    // 純執行期身分，不加入戰鬥快照或存檔欄位。
    Object.defineProperty(ent, 'isPlayer', { value: true });
    ent.angelAfterglowUntil = typeof G !== 'undefined' && G && G.player ? G.player.angelAfterglowUntil || 0 : 0;
    return ent;
}

function targetSwitchDelaySeconds() {
    return (typeof TARGET_SWITCH_DELAY === 'number' && TARGET_SWITCH_DELAY > 0)
        ? TARGET_SWITCH_DELAY : 0;
}

function applyTargetSwitchDelay(pEnt, delaySec) {
    if (!pEnt || !(delaySec > 0)) return;
    pEnt._targetSwitchCd = Math.max(Number(pEnt._targetSwitchCd) || 0, delaySec);
}

function tickTargetSwitchDelay(pEnt, dt) {
    if (!pEnt) return true;
    var remaining = Number(pEnt._targetSwitchCd) || 0;
    if (!(remaining > 0)) {
        pEnt._targetSwitchCd = 0;
        return true;
    }
    var elapsed = Number(dt) || 0;
    pEnt._targetSwitchCd = Math.max(0, remaining - Math.max(0, elapsed));
    return pEnt._targetSwitchCd <= 0;
}

// 普攻擊殺後換目標的最短間隔沿用技能施放最短間隔；attackRate 用來換算成 atkCd 計時器單位，
// 確保攻速增益或減速不會把實際的固定間隔縮短或意外延長。
function applyBasicAttackKillGap(pEnt, attackRate) {
    if (!pEnt) return;
    var gapSec = (typeof skillMinimumInterval === 'function') ? skillMinimumInterval() : 0.4;
    var rate = (typeof attackRate === 'number' && attackRate > 0) ? attackRate : 1;
    pEnt.atkCd = Math.max(pEnt.atkCd || 0, gapSec * rate);
    applyTargetSwitchDelay(pEnt, targetSwitchDelaySeconds());
}

function initFieldPlayer() {
    FIELD.player = newPlayerEntity(getStats());
    // 野外玩家實體重建（開局/讀檔/死亡重生等）＝新一場戰鬥，清空技能執行期狀態
    if (typeof resetSkillRT === 'function') resetSkillRT();
}

function fieldEnemyList() {
    if (Array.isArray(FIELD.monsters) && (FIELD.monsters.length || !FIELD.monster)) return FIELD.monsters;
    return FIELD.monster ? [FIELD.monster] : [];
}

function syncFieldPrimary() {
    var enemies = Array.isArray(FIELD.monsters) ? FIELD.monsters : fieldEnemyList();
    var live = enemies.filter(function (m) { return m && m.hp > 0; });
    FIELD.monster = live.length ? live[0] : (enemies.length ? enemies[0] : null);
    FIELD.monsters = enemies;
}

function liveFieldEnemies() {
    return fieldEnemyList().filter(function (m) { return m && m.hp > 0; });
}
/* 預置怪群共用 FIELD 與棋盤總容量，但不擠掉持續波次的名額。 */
function fieldWavePopulation(enemies) {
    var n = 0;
    for (var i = 0; i < enemies.length; i++) if (enemies[i] && enemies[i].hp > 0 && !enemies[i]._encounterKey) n++;
    return n;
}

/* 「已經進場」＝走到定位、可以打人也可以被打。
   進場中的敵人仍然活著（liveFieldEnemies 看得到，所以它照樣佔格、照樣顯示、
   也算在補波的空格計算裡），只是還沒加入戰鬥。 */
function fieldEnemyEntering(m) {
    return !!(m && m._enterCd > 0);
}
function fieldCombatReady(m) {
    return !!(m && m.hp > 0 && !(m._enterCd > 0));
}
/* 可交戰的敵人：選目標、範圍展開、持續傷害、技能排程器一律只看這一份。 */
function combatFieldEnemies() {
    return fieldEnemyList().filter(fieldCombatReady);
}

/* 進場倒數，回傳「本輪剛走到定位」的敵人。
   抵達的當下 atkCd 歸零並立刻補一擊（由 fieldTick 在玩家行動之前執行）：
   原本「新怪至少完成一次攻擊、即使被秒殺也算數」的保證因此完整保留——
   只是從「生成當輪」移到「抵達當輪」。進場期間牠不會被打死，一定活得到那一刻。
   這條保證不能省：少了它，高 DPS 玩家會在每隻怪抵達的瞬間秒殺，永遠不吃傷害，
   波次串流「撐不住就會失敗」的壓力設計就整個失效。 */
function tickFieldEnterDelays(dt) {
    var enemies = fieldEnemyList();
    var arrived = [];
    for (var i = 0; i < enemies.length; i++) {
        var m = enemies[i];
        if (!m || !(m._enterCd > 0)) continue;
        m._enterCd -= dt;
        if (m._enterCd <= 0) {
            m._enterCd = 0;
            m.atkCd = 0;
            arrived.push(m);
        }
    }
    if (arrived.length) UI.dirty.battle = true;
    return arrived;
}

function isFieldEnemyVisible(m) {
    return !!(m && (m.hp > 0 || (m._rewarded && (m._deathClearCd || 0) > 0)));
}

function visibleFieldEnemies() {
    return fieldEnemyList().filter(isFieldEnemyVisible);
}

function hasFieldDeathHolds() {
    return fieldEnemyList().some(function (m) {
        return m && m.hp <= 0 && m._rewarded && (m._deathClearCd || 0) > 0;
    });
}

function tickFieldDeathClears(dt) {
    var enemies = fieldEnemyList();
    if (!enemies.length) return false;
    var kept = [];
    var changed = false;
    for (var i = 0; i < enemies.length; i++) {
        var m = enemies[i];
        if (m && m.hp <= 0 && m._rewarded) {
            if (m._deathClearCd === undefined || m._deathClearCd === null) m._deathClearCd = FIELD_ENEMY_DEATH_CLEAR_DELAY;
            m._deathClearCd -= dt;
            if (m._deathClearCd > 0) {
                kept.push(m);
            } else {
                changed = true;
            }
        } else {
            kept.push(m);
        }
    }
    if (!changed) return false;
    FIELD.monsters = kept;
    markFieldEnemyFloatTargets(kept);
    syncFieldPrimary();
    UI.dirty.battle = true;
    return true;
}

function markFieldEnemyFloatTargets(enemies) {
    for (var i = 0; i < enemies.length; i++) {
        var enemy = enemies[i];
        if (!enemy) continue;
        // 浮字圖層不能使用目前陣列索引：死敵清除後，剩餘敵人的索引會前移，
        // 延遲中的傷害事件便會落到錯誤卡片，且 UI 可能因此整批重建 DOM。
        if (!/^mv-float-\d+$/.test(enemy.floatSel || '')) {
            enemy.floatSel = 'mv-float-' + (FIELD_ENEMY_FLOAT_SEQ++);
        }
    }
}

/* 場上還有沒有活著的 BOSS。BOSS 關一關只有一隻，串流補波時要跳過，
   否則每隔幾秒就多冒一隻 BOSS（而且 isFieldBossDefeated 要通關才會標記）。 */
function hasLiveFieldBoss() {
    var live = liveFieldEnemies();
    for (var i = 0; i < live.length; i++) if (live[i].isBoss) return true;
    return false;
}

function requiresFieldBoss(stage, zone) {
    return isFieldBossStage(stage) && !isFieldBossDefeated(zone || 'desert', stage);
}

/* ---- 波次串流下的關卡推進 ----
   出怪改成「每隔幾秒補一波、不等清場」之後，場上幾乎不會空，
   原本「整波清空才算過關」的判定永遠不會成立、關卡會卡住不動。
   改用擊殺數：每關要殺的隻數＝該關原本一波的隻數（同一張權重表擲骰），殺滿即過關。
   單關的產出與推進節奏因此維持不變，多出來的敵人是壓力，不是額外的關卡進度。
   配額綁在關卡編號上：推關、換地圖、死亡退關都會讓編號改變，計數自動重置。 */
function fieldStageQuota() {
    if (FIELD.quotaStage !== G.stage.current || !(FIELD.stageQuota > 0)) {
        FIELD.quotaStage = G.stage.current;
        FIELD.stageKills = 0;
        var s = G.stage.current;
        var isBoss = requiresFieldBoss(s, G.stage.zone);
        var isElite = !isBoss && isEliteStage(s);
        if (isElite && typeof eliteEquip === 'function' && typeof planEliteWave === 'function' &&
            typeof ELITE_GROUP !== 'undefined') {
            /* 菁英關的配額＝這一輪菁英群的總隻數（含帶隊的小兵）：每隻都要打掉才算過關。 */
            var quotaPlan = planEliteWave(s, G.stage.zone || 'desert', true);
            var quotaMembers = 0;
            for (var qi = 0; qi < quotaPlan.length; qi++) quotaMembers += quotaPlan[qi].size;
            FIELD.stageQuota = Math.max(1, quotaMembers);
        } else {
            FIELD.stageQuota = Math.max(1, rollFieldEnemyCount(
                isBoss ? 'boss' : (isElite ? 'elite' : 'normal'), s, G.stage.zone || 'desert'));
        }
    }
    return FIELD.stageQuota;
}

/* NPC 表的移動／攻擊三項 → 這一隻敵人的戰鬥參數（生成時算一次，存在敵人身上）。
   - aspd：NPC 表的攻擊速度（次/秒，絕對值）× 階級係數（base.aspd：普通/菁英/BOSS，
     FIELD_MONSTER_GROWTH／FIELD_ELITE／FIELD_BOSS_ASPD）× 場景攻速倍率。
     表格留白＝以 1 次/秒計，與改版前「基礎攻速 1」相同。
   - runSpeed／atkRange：NPC 表以「米」填寫，這裡換成戰場座標單位（js/battlefield.js
     bfMeterPx：10 單位 = 1 米）。留白＝0＝戰場使用預設值（BF_ENEMY_SPEED／近戰或魔法射程）。 */
function npcSightRange(mtype, tier) {
    var meters = Number(mtype && (mtype.sightRanges ? mtype.sightRanges[tier || 'normal'] : mtype.sightRange));
    if (!(meters > 0) || !isFinite(meters)) meters = 50;
    return (typeof bfMeterPx === 'function') ? bfMeterPx(meters) : meters * 10;
}
function npcCombatProfile(mtype, base, zn, tier) {
    var tableAspd = Number(mtype.atkSpeed) > 0 ? Number(mtype.atkSpeed) : 1;
    var tierAspd = Number(base.aspd) > 0 ? Number(base.aspd) : 1;
    var zoneAspd = Number(zn && zn.aspdMult) > 0 ? Number(zn.aspdMult) : 1;
    var px = (typeof bfMeterPx === 'function') ? bfMeterPx : function (m) { return m * 10; };
    return {
        aspd: tableAspd * tierAspd * zoneAspd,
        runSpeed: Number(mtype.runSpeed) > 0 ? px(mtype.runSpeed) : 0,
        atkRange: Number(mtype.atkRange) > 0 ? px(mtype.atkRange) : 0,
        sightRange: npcSightRange(mtype, tier)
    };
}

/* NPC 表各階級的五倍率。缺省＝1；防禦／命中／閃避的 0 有效。 */
function npcFieldStatMult(mtype, tier, key) {
    var mults = mtype && mtype.statMults && mtype.statMults[tier];
    if (!mults || mults[key] == null) return 1;
    var value = Number(mults[key]);
    return isFinite(value) && value >= 0 ? value : 1;
}

/* 一隻野外敵人。普通波、菁英群、召喚與分裂都從這裡出，欄位語意只有一份。
   mtype＝NPC 表一列；base＝monsterStatsFor 的階級基準；zn＝地圖倍率；s＝所屬關卡。
   o：{ elite, boss, hpMult, atkMult, rewardMult, enterCd }（hpMult／atkMult 是額外倍率，給小兵與分身用） */
function makeFieldEnemy(mtype, base, zn, s, o) {
    o = o || {};
    var tier = o.tier || (o.boss ? 'boss' : (o.elite ? 'elite' : 'normal'));
    var hpMult = (Number(mtype.hpMult) > 0 ? Number(mtype.hpMult) : 1) * (Number(o.hpMult) > 0 ? Number(o.hpMult) : 1);
    var atkMult = (Number(mtype.atkMult) > 0 ? Number(mtype.atkMult) : 1) * (Number(o.atkMult) > 0 ? Number(o.atkMult) : 1);
    var defMult = Number(mtype.defMult) > 0 ? Number(mtype.defMult) : 1;
    hpMult *= npcFieldStatMult(mtype, tier, 'hpMult');
    atkMult *= npcFieldStatMult(mtype, tier, 'atkMult');
    defMult *= npcFieldStatMult(mtype, tier, 'defMult');
    var rewardMult = (o.rewardMult !== undefined && Number(o.rewardMult) >= 0) ? Number(o.rewardMult) : 1;
    var profile = npcCombatProfile(mtype, base, zn, tier);
    var mAspd = profile.aspd; // NPC 表攻速 × 階級係數 × 場景攻速倍率
    return {
        // 名稱一律用 NPC 原名，不加「菁英・」前綴；階級改由圖示、名稱顏色與血條樣式表示。
        name: mtype.name, emoji: mtype.emoji, npcId: mtype.id || null, appearance: mtype.appearance || mtype.emoji || '',
        level: base.level,
        _npcTier: tier,
        _powerLevelBonus: typeof monsterPowerLevelBonus === 'function' ? monsterPowerLevelBonus() : 0,
        maxHp: base.hp * zn.hpMult * hpMult, hp: base.hp * zn.hpMult * hpMult,
        atk: base.atk * zn.atkMult * atkMult,
        def: base.def * zn.defMult * defMult, mdef: base.mdef * zn.defMult * defMult,
        magic: !!mtype.magic,          // 魔法系怪物：攻擊對玩家魔防
        attr: mtype.attr || null,      // 屬性標籤（六大屬性；對X屬性傷害加成與 tips 顯示）
        aspd: mAspd,
        dodge: base.dodge * npcFieldStatMult(mtype, tier, 'dodgeMult'),
        hit: base.hit * npcFieldStatMult(mtype, tier, 'hitMult'), // 先依等級成長，再乘本列倍率
        runSpeed: profile.runSpeed, atkRange: profile.atkRange, // 座標單位；0＝用戰場預設 → js/battlefield.js
        sightRange: profile.sightRange, _alerted: false,
        elite: !!o.elite, isBoss: !!o.boss,
        gold: base.gold * zn.rewardMult * rewardMult, xp: base.xp * zn.rewardMult * rewardMult, // 金幣/經驗 x場景倍率
        atkCd: 1 / mAspd, effects: {}, ctrlRes: 0, _spawnAt: GT, // 帶 _spawnAt ＝ 吃控場遞減（→ formula.js「控場效果遞減」）
        _stage: s,   // 這一隻屬於哪一關（過關配額只認本關的擊殺，見 onFieldKill）
        /* 進場倒數：走進畫面前不可攻擊也不可被攻擊（→ fieldCombatReady）。
           同一波逐隻錯開，避免整排同時抵達。 */
        _enterCd: Number(o.enterCd) >= 0 ? Number(o.enterCd) : FIELD_ENEMY_ENTER_DELAY,
        shield: 0, buffs: {}, dots: []
    };
}
/* 這張地圖的敵人表抽一種（沒有敵人表就退回舊的怪物池）。 */
function pickZoneMonsterType(zn) {
    var enemyTable = zn.enemyTable || [];
    var enemyPairs = enemyTable.map(function (entry) {
        return [NPC_CONFIG_TABLE && NPC_CONFIG_TABLE[entry.npcId], Number(entry.weight) || 0];
    }).filter(function (pair) { return pair[0] && pair[1] > 0; });
    return enemyPairs.length ? wpick(enemyPairs) : pick(zn.pool);
}

/* append=true：波次串流補怪——保留場上既有敵人與站位，只把新的一波填進空格。
   不帶參數＝原本的「整批換波」行為（死亡重來、測試直接呼叫）。
   回傳這一波實際站上棋盤的敵人（沒有空位時回傳空陣列）。 */
function spawnFieldMonster(append) {
    if (FIELD.mapComplete) return [];
    if (!append) FIELD._waveClearPending = false;
    var s = G.stage.current;
    var zone = G.stage.zone || 'desert';
    /* 野外 BOSS 規則 → formula.js §4（優先於菁英）；每個 BOSS 只能打一次，
       該關通關後 BOSS 不再出現（isFieldBossDefeated → data.js），退回菁英規則。 */
    var boss = requiresFieldBoss(s, zone);
    var eliteStage = !boss && isEliteStage(s); // 菁英規則 → formula.js §4（打過的 BOSS 階由此接手）
    /* 菁英群：菁英關每一波都是菁英群；普通關每一波有一定機率改成菁英群。
       參數與擲骰 → data.js ELITE_GROUP／formula.js planEliteWave；
       詞條引擎（js/elite.js，只在 Worker 載入）沒載入的環境（部分單元測試）維持原本的單隻菁英。 */
    var rank = rollFieldWaveRank(s, zone, boss, typeof eliteEquip === 'function' && typeof ELITE_GROUP !== 'undefined');
    if (rank === 'eliteGroup') {
        var wave = spawnEliteWave(append, eliteStage);
        if (wave) return wave;
        rank = eliteStage ? 'elite' : 'normal';
    }
    var elite = eliteStage;
    var base = monsterStatsFor(s, elite, boss);
    var zn = currentZoneDef();
    // 數量依敵種各自擲骰（小怪／菁英／BOSS 三張權重表 → data.js）
    var count = rollFieldEnemyCount(rank, s, zone);
    /* 串流補波：一次最多只能生「棋盤剩幾格」那麼多隻，超過的在配格時會被丟掉，
       白白吃掉浮字序號與掉落擲骰。屍體不佔格（它們只是還在播淡出）。 */
    var standing = append ? liveFieldEnemies() : [];
    if (append) {
        var cellsEach = boss
            ? Math.max(1, Number(typeof BF_BOSS_W !== 'undefined' ? BF_BOSS_W : 2) || 1) *
              Math.max(1, Number(typeof BF_BOSS_H !== 'undefined' ? BF_BOSS_H : 2) || 1)
            : 1;
        var free = (typeof bfFreeCellCount === 'function') ? bfFreeCellCount(standing) : count;
        // 波次與遠方群共用參數表的戰場容量，配格時再扣除全部存活敵人。
        var room = fieldMaxLiveEnemiesFor() - fieldWavePopulation(standing);
        count = Math.min(count, room, Math.floor(free / cellsEach));
        if (count < 1) return [];   // 場上滿了：這一波跳過，下一個間隔再試
    }
    var enemies = [];
    for (var i = 0; i < count; i++) {
        var mt0 = pickZoneMonsterType(zn);
        var e0 = makeFieldEnemy(mt0, base, zn, s, {
            elite: elite, boss: boss, enterCd: FIELD_ENEMY_ENTER_DELAY + i * FIELD_ENEMY_ENTER_STAGGER
        });
        /* 野外 BOSS：NPC 表的 boss 列（專屬技能＋隨機技能）、體型 3.4 倍、會跑位 */
        if (boss) { e0._gid = ++FIELD_ELITE_GROUP_SEQ; equipEliteEnemy(e0, mt0, 'boss', count); }
        enemies.push(e0);
    }
    return placeFieldWave(enemies, standing, append);
}
/* 站位與併入場上清單（普通波與菁英波共用）。 */
function placeFieldWave(enemies, standing, append, encounter) {
    // 站位：座標制，生成在離我方 BF_SPAWN_DIST 的圓周上；容量放不下的敵人直接捨棄 → js/battlefield.js
    var placed = bfPlaceEnemies(enemies, standing);
    if (typeof eliteClusterGroups === 'function') eliteClusterGroups(placed);   // 同一群擠在一起進場
    if (encounter && placed.length) {
        var dx = encounter.x - placed[0].pos.x, dy = encounter.y - placed[0].pos.y;
        for (var ei = 0; ei < placed.length; ei++) {
            placed[ei].pos.x += dx; placed[ei].pos.y += dy;
            bfInitRoam(placed[ei]);
        }
    }
    if (append) {
        // 串流補波：接在既有清單後面（含還在淡出的屍體），不動場上任何人的站位；
        // 也不清普攻鎖定——目標還活著，沒有理由因為旁邊來了新怪就改打別隻。
        FIELD.monsters = fieldEnemyList().concat(placed);
    } else {
        FIELD.monsters = placed;
        if (FIELD.player) FIELD.player._lockTarget = null; // 整批換波＝重新選目標，順便釋放上一波的實體參照
    }
    markFieldEnemyFloatTargets(FIELD.monsters);
    syncFieldPrimary();
    UI.dirty.battle = true;
    return placed;
}

var FIELD_ELITE_GROUP_SEQ = 0;
/* 僅記錄世界地點、抽定群數與上次活群鍵；敵人仍只存 FIELD。
   初次抽定目標群數，整群死亡後在遠方隨機空位補回；活群不重置。 */
var FIELD_ENCOUNTER_RT = { root: null, zones: {}, targetGroups: null, groups: {}, pending: false };
function tickFieldEncounters() {
    if (typeof FIELD_ENCOUNTER === 'undefined' || typeof eliteEquip !== 'function' ||
        FIELD._gmArena || FIELD.mapComplete || G.tower.active || hasLiveFieldBoss() ||
        requiresFieldBoss(G.stage.current, G.stage.zone)) return [];
    if (FIELD_ENCOUNTER_RT.root !== G) FIELD_ENCOUNTER_RT = { root: G, zones: {}, targetGroups: null, groups: {}, pending: false };
    var cfg = FIELD_ENCOUNTER, home = bfPlayerPos();
    var world = FIELD_ENCOUNTER_RT;
    var maxGroups = Math.max(0, Math.floor(Number(cfg.maxGroups) || 0));
    var minGroups = Math.min(maxGroups, Math.max(0, Math.floor(Number(cfg.minGroups) || 0)));
    if (world.targetGroups === null) world.targetGroups = minGroups + Math.floor(Math.random() * (maxGroups - minGroups + 1));
    var target = Math.min(maxGroups, world.targetGroups);
    var cell = bfMeterPx(Math.max(1, Number(cfg.cellM) || 1));
    var radius = bfMeterPx(Math.max(0, Number(cfg.preloadM) || 0));
    var minimum = bfMeterPx(Math.max(0, Number(cfg.minDistanceM) || 0));
    var zx = Math.floor(home.x / cell + 0.5), zy = Math.floor(home.y / cell + 0.5);
    var zone = G.stage.zone || 'desert';
    var rt = FIELD_ENCOUNTER_RT.zones[zone];
    if (!rt) rt = FIELD_ENCOUNTER_RT.zones[zone] = { seen: {}, x: null, y: null };
    var groups = {}, live = liveFieldEnemies();
    for (var i = 0; i < live.length; i++) if (live[i]._encounterKey) groups[live[i]._encounterKey] = true;
    var lost = Object.keys(world.groups).some(function (key) { return !groups[key]; });
    var moved = rt.x !== zx || rt.y !== zy;
    world.groups = groups;
    if (!moved && !lost && !world.pending) return [];
    rt.x = zx; rt.y = zy;
    var room = Math.max(0, target - Object.keys(groups).length);
    world.pending = room > 0;
    if (!room || bfFreeCellCount(live) <= 0) return [];
    var candidates = [], reach = Math.ceil(radius / cell);
    for (var x = zx - reach; x <= zx + reach; x++) {
        for (var y = zy - reach; y <= zy + reach; y++) {
            var key = x + ',' + y, wx = x * cell, wy = y * cell;
            var dx = wx - home.x, dy = wy - home.y, d2 = dx * dx + dy * dy;
            if (groups[zone + ':' + key] || d2 > radius * radius || d2 < minimum * minimum) continue;
            candidates.push({ key: zone + ':' + key, x: wx, y: wy, seen: !!rt.seen[key] });
        }
    }
    // 先洗牌再把新地點排前面；死亡補群也可重用空出的遠方地點。
    for (var si = candidates.length - 1; si > 0; si--) {
        var sj = Math.floor(Math.random() * (si + 1)), swap = candidates[si];
        candidates[si] = candidates[sj]; candidates[sj] = swap;
    }
    candidates.sort(function (a, b) { return Number(a.seen) - Number(b.seen); });
    var made = [];
    for (var ci = 0; ci < candidates.length && room > 0; ci++) {
        var added = spawnEliteWave(true, false, candidates[ci]);
        if (added && added.length) {
            made = made.concat(added); room--;
            world.groups[candidates[ci].key] = true;
            rt.seen[candidates[ci].x / cell + ',' + candidates[ci].y / cell] = true;
        }
    }
    world.pending = room > 0 && bfFreeCellCount(liveFieldEnemies()) <= 0;
    return made;
}
/* 高級敵人的數值：相對「同階段普通怪」的倍率。
   菁英＝FIELD_ELITE；高級菁英＝ELITE_GROUP.adv*（參數表「高級菁英倍率」）。
   makeFieldEnemy 吃的是「相對 base 的額外倍率」，而 eliteBase 已經含菁英倍率，所以這裡換算成比例。 */
function eliteAdvMults() {
    var f = FIELD_ELITE;
    var g = ELITE_GROUP;
    return {
        hp: (Number(g.advHp) > 0 ? Number(g.advHp) : f.hpMult) / (f.hpMult || 1),
        atk: (Number(g.advAtk) > 0 ? Number(g.advAtk) : f.atkMult) / (f.atkMult || 1)
    };
}
/* 替一隻已建好的敵人配技能與體型（技能由 NPC 表決定 → js/elite.js eliteRollSkills）。
   tier：elite／elite_adv／boss；groupSize＝同群幾隻（單獨一隻抽不到火鏈、復仇這類要同伴的技能）。 */
function equipEliteEnemy(e, mt, tier, groupSize, extra) {
    e.sightRange = npcSightRange(mt, tier);
    if (typeof eliteEquip !== 'function') return e;
    var range = Number(e.atkRange) > 0 ? Number(e.atkRange) : (typeof bfEnemyAttackRange === 'function' ? bfEnemyAttackRange(e) : 0);
    var ids = (extra && extra.ids) ? extra.ids.slice() : eliteRollSkills(mt, tier, {
        stage: G.stage.current, group: groupSize, tower: false, atkRange: range
    });
    eliteEquip(e, ids, { tier: tier });
    return e;
}
/* 菁英波：依 planEliteWave 的計畫生成若干「群」。
   每群 size 隻；全員菁英，或前 leaders 隻是菁英、其餘是小兵（普通怪，數值乘 ELITE_GROUP.minion*）。
   每一隻菁英各自擲骰要不要升級成高級菁英（ELITE_GROUP.advChance：[普通關%, 菁英關%]），
   各自依 NPC 表配技能（菁英 2 個隨機、高級菁英 3 個隨機）；小兵沒有技能。
   回傳站上場的敵人陣列。 */
function spawnEliteWave(append, eliteStage, encounter) {
    var s = G.stage.current;
    var zoneKey = G.stage.zone || 'desert';
    var zn = currentZoneDef();
    var plan = planEliteWave(s, zoneKey, eliteStage);
    if (encounter) {
        plan = plan.slice(0, 1);
        if (plan.length) plan[0].size = Math.min(plan[0].size, Math.max(1, Math.floor(FIELD_ENCOUNTER.maxGroupSize)));
    }
    var eliteBase = monsterStatsFor(s, true, false);
    var normalBase = monsterStatsFor(s, false, false);
    var standing = append ? liveFieldEnemies() : [];
    var room = Infinity;
    if (append) {
        var free = (typeof bfFreeCellCount === 'function') ? bfFreeCellCount(standing) : Infinity;
        room = encounter ? free : Math.min(fieldMaxLiveEnemiesFor() - fieldWavePopulation(standing), free);
        if (room < 1) return [];
    }
    var adv = eliteAdvMults();
    var enemies = [];
    var summary = [];
    for (var gi = 0; gi < plan.length; gi++) {
        var g = plan[gi];
        var gid = ++FIELD_ELITE_GROUP_SEQ;
        var leaders = eliteGroupLeaderCount(g);
        var enterCd = FIELD_ENEMY_ENTER_DELAY + gi * FIELD_ENEMY_ENTER_STAGGER * 2;
        var shown = [];   // 這一群實際帶的技能，給戰鬥日誌用
        var advCount = 0;
        for (var k = 0; k < g.size; k++) {
            var rank = rollEliteGroupMember(k, leaders, eliteStage);
            var isElite = rank !== 'minion';
            var isAdv = rank === 'elite_adv';
            var mt = pickZoneMonsterType(zn);
            var e = makeFieldEnemy(mt, isElite ? eliteBase : normalBase, zn, s, {
                elite: isElite, tier: isAdv ? 'elite_adv' : (isElite ? 'elite' : 'normal'), enterCd: enterCd + k * 0.03,
                hpMult: isElite ? (isAdv ? adv.hp : 1) : ELITE_GROUP.minionHp,
                atkMult: isElite ? (isAdv ? adv.atk : 1) : ELITE_GROUP.minionAtk,
                rewardMult: eliteGroupMemberRewardMult(rank)
            });
            e._gid = gid;
            if (encounter) e._encounterKey = encounter.key;
            e._gRole = isElite ? (k === 0 ? 'leader' : 'elite') : 'minion';
            if (isElite) {
                equipEliteEnemy(e, mt, isAdv ? 'elite_adv' : 'elite', g.size);
                if (isAdv) advCount++;
                (e.affixes || []).forEach(function (id) { if (shown.indexOf(id) < 0) shown.push(id); });
            }
            enemies.push(e);
        }
        summary.push({ affixes: shown, size: g.size, pure: g.pure, adv: advCount });
    }
    if (enemies.length > room) enemies.length = Math.max(0, Math.floor(room));   // 放不下就從最後一群的尾端（小兵）砍起
    if (!enemies.length) return [];
    var placed = placeFieldWave(enemies, standing, append, encounter);
    if (placed.length && typeof blog === 'function' && typeof eliteAffixLabel === 'function') {
        summary.forEach(function (sm) {
            var names = (sm.affixes || []).map(eliteAffixLabel).join('、') || STR(452);
            blog(STR(456, sm.size, (sm.pure ? STR(453) : STR(454)), (sm.adv ? STR(455, sm.adv) : ''), names), 'warn', 'combat');
        });
    }
    return placed;
}
/* 召喚用的怪：和召喚者同屬性（火屬性菁英只會召出火屬性普通敵人）；這張地圖沒有同屬性的才退回隨便一種。 */
function pickSummonMonsterType(zn, owner) {
    var attr = owner && owner.attr;
    if (attr) {
        var enemyTable = zn.enemyTable || [];
        var pairs = enemyTable.map(function (entry) {
            var t = NPC_CONFIG_TABLE && NPC_CONFIG_TABLE[entry.npcId];
            return [t, Number(entry.weight) || 0];
        }).filter(function (pair) { return pair[0] && pair[1] > 0 && pair[0].attr === attr; });
        if (pairs.length) return wpick(pairs);
        var same = (zn.pool || []).filter(function (t) { return t && t.attr === attr; });
        if (same.length) return pick(same);
    }
    return pickZoneMonsterType(zn);
}
/* 召喚師：在 owner 身邊生出 n 隻小兵（同一群、不計過關配額、不掉寶、經驗極少）。 */
function spawnEliteSummons(owner, n) {
    var demonic = typeof demonRealmRun === 'function' && demonRealmRun();
    var s = demonic ? demonRealmWaveStage(demonic, owner._demonWave || demonic.wave) : G.stage.current;
    var zn = demonic ? ZONES[demonRealmZone(s)] : currentZoneDef();
    var base = monsterStatsFor(s, false, false);
    var home = owner.pos || bfPlayerPos();
    var made = [];
    for (var i = 0; i < n; i++) {
        var e = makeFieldEnemy(pickSummonMonsterType(zn, owner), base, zn, s, {
            hpMult: ELITE_GROUP.minionHp, atkMult: ELITE_GROUP.minionAtk, rewardMult: 0.15, enterCd: 0.5
        });
        var ang = Math.random() * Math.PI * 2;
        e.pos = { x: home.x + Math.cos(ang) * 70, y: home.y + Math.sin(ang) * 70 };
        e._gid = owner._gid;
        e._gRole = 'summon';
        e._summoner = owner;   // 召喚者死亡時，這些怪的最大生命會縮水（js/elite.js eliteOnAllyDeath）
        e._stage = -1;      // 召喚物不計入過關配額
        e._noDrop = true;
        if (demonic) e._demonWave = owner._demonWave;
        made.push(e);
    }
    return addFieldEnemies(made);
}
/* 分裂：owner 死亡處留下 n 隻較弱的分身。 */
function spawnEliteSplits(owner, def) {
    var demonic = typeof demonRealmRun === 'function' && demonRealmRun();
    var s = demonic ? demonRealmWaveStage(demonic, owner._demonWave || demonic.wave) : G.stage.current;
    var zn = demonic ? ZONES[demonRealmZone(s)] : currentZoneDef();
    var base = monsterStatsFor(s, false, false);
    var home = owner.pos || bfPlayerPos();
    var made = [];
    for (var i = 0; i < def.n; i++) {
        var e = makeFieldEnemy(pickZoneMonsterType(zn), base, zn, s, { rewardMult: 0.2, enterCd: 0.35 });
        e.name = owner.name; e.emoji = owner.emoji; e.npcId = owner.npcId; e.appearance = owner.appearance;
        e.maxHp = Math.max(1, owner.maxHp * def.hp / 100); e.hp = e.maxHp;
        e.atk = owner.atk * def.atk / 100;
        var ang = Math.PI * 2 * i / def.n + Math.random();
        e.pos = { x: home.x + Math.cos(ang) * 48, y: home.y + Math.sin(ang) * 48 };
        e._gid = owner._gid;
        e._gRole = 'split';
        e._stage = -1;
        e._noDrop = true;
        if (demonic) e._demonWave = owner._demonWave;
        made.push(e);
    }
    return addFieldEnemies(made);
}
function addFieldEnemies(list) {
    var placed = list.filter(function (e) { return !!e; });
    if (!placed.length) return placed;
    FIELD.monsters = fieldEnemyList().concat(placed);
    markFieldEnemyFloatTargets(FIELD.monsters);
    syncFieldPrimary();
    UI.dirty.battle = true;
    return placed;
}

/* ---- GM 演武場（技能測試模式；僅由本機 GM 指令 spawn 呼叫 → js/gm_exec.js）----
   技能平衡測試需要「場上敵人數量完全受控」：進入演武場後暫停自然出怪與過關結算
   （fieldTick 內的兩道 _gmArena 閘門），場面由指令重建。
   - 旗標與敵人都存 FIELD（執行期狀態，不入存檔）；重新整理或 spawn off 即恢復正常出怪。
   - 敵人 _stage = -1：擊殺不計入過關配額（onFieldKill 只認 _stage === 當前關卡）。
   - 站位直接寫 pos 均勻圍圈，繞過棋盤容量上限（測試允許同場超過自然上限的敵人數）。
   - hpMult 放大生命做「木樁」：量測 DPS 時目標不會頻繁死亡重生干擾數據。 */
function gmArenaSpawn(count, kind, hpMult) {
    count = Math.max(1, Math.floor(Number(count) || 1));
    var boss = kind === 'boss';
    var elite = !boss && kind === 'elite';
    var mult = Number(hpMult) > 0 ? Number(hpMult) : 1;
    var s = G.stage.current;
    var base = monsterStatsFor(s, elite, boss);
    var zn = currentZoneDef();
    var home = (typeof bfPlayerPos === 'function') ? bfPlayerPos() : { x: 0, y: 0 };
    var ringDist = (typeof bfContactDist === 'function') ? bfContactDist() * 2.5 : 120;
    var enemies = [];
    for (var i = 0; i < count; i++) {
        var enemyTable = zn.enemyTable || [];
        var enemyPairs = enemyTable.map(function (entry) {
            return [NPC_CONFIG_TABLE && NPC_CONFIG_TABLE[entry.npcId], Number(entry.weight) || 0];
        }).filter(function (pair) { return pair[0] && pair[1] > 0; });
        var mtype = enemyPairs.length ? wpick(enemyPairs) : pick(zn.pool);
        var tier = boss ? 'boss' : (elite ? 'elite' : 'normal');
        var npcHpMult = (Number(mtype.hpMult) > 0 ? Number(mtype.hpMult) : 1) * npcFieldStatMult(mtype, tier, 'hpMult');
        var npcAtkMult = (Number(mtype.atkMult) > 0 ? Number(mtype.atkMult) : 1) * npcFieldStatMult(mtype, tier, 'atkMult');
        var npcDefMult = (Number(mtype.defMult) > 0 ? Number(mtype.defMult) : 1) * npcFieldStatMult(mtype, tier, 'defMult');
        var profile = npcCombatProfile(mtype, base, zn, boss ? 'boss' : (elite ? 'elite' : 'normal'));
        var mAspd = profile.aspd;
        var ang = Math.PI * 2 * i / count;
        enemies.push({
            name: mtype.name, emoji: mtype.emoji, npcId: mtype.id || null, appearance: mtype.appearance || mtype.emoji || '',
            level: base.level,
            _npcTier: tier,
            maxHp: base.hp * zn.hpMult * npcHpMult * mult, hp: base.hp * zn.hpMult * npcHpMult * mult,
            atk: base.atk * zn.atkMult * npcAtkMult,
            def: base.def * zn.defMult * npcDefMult, mdef: base.mdef * zn.defMult * npcDefMult,
            magic: !!mtype.magic, attr: mtype.attr || null,
            aspd: mAspd, dodge: base.dodge * npcFieldStatMult(mtype, tier, 'dodgeMult'), hit: base.hit * npcFieldStatMult(mtype, tier, 'hitMult'),
            runSpeed: profile.runSpeed, atkRange: profile.atkRange,
            sightRange: profile.sightRange, _alerted: false,
            elite: elite, isBoss: boss,
            gold: base.gold * zn.rewardMult, xp: base.xp * zn.rewardMult,
            atkCd: 1 / mAspd, effects: {}, ctrlRes: 0, _spawnAt: GT,
            _stage: -1,     // 演武場敵人不計入過關配額
            _enterCd: 0,    // 立即參戰：測試不等進場動畫
            pos: { x: home.x + Math.cos(ang) * ringDist, y: home.y + Math.sin(ang) * ringDist },
            shield: 0, buffs: {}, dots: []
        });
    }
    if (typeof eliteReset === 'function') eliteReset();
    FIELD._gmArena = true;
    FIELD._testMap = false;   // 改用演武場出怪＝離開測試場景
    FIELD._waveClearPending = false;
    FIELD.monsters = enemies;
    if (FIELD.player) FIELD.player._lockTarget = null; // 整批換場＝重新選目標
    markFieldEnemyFloatTargets(enemies);
    syncFieldPrimary();
    UI.dirty.battle = true;
    return enemies.length;
}
/* GM 演武場：菁英群。groups 群、每群 size 隻（全員菁英）、詞條指定或隨機。
   用來看某個詞條的施放與特效：elite 1 meteor；elite 2 all 3 1000（兩群、每群三隻、隨機詞條、千倍血）。
   敵人生成在我方前方不遠處，立刻參戰（不走進場動畫），數量不受自然同時上限約束。 */
function gmArenaSpawnElite(groups, affixIds, size, hpMult, tier) {
    tier = (tier === 'elite_adv' || tier === 'boss') ? tier : 'elite';
    groups = Math.max(1, Math.floor(Number(groups) || 1));
    size = Math.max(1, Math.floor(Number(size) || 2));
    var mult = Number(hpMult) > 0 ? Number(hpMult) : 1;
    var s = G.stage.current;
    var zn = currentZoneDef();
    var base = monsterStatsFor(s, true, false);
    var home = (typeof bfPlayerPos === 'function') ? bfPlayerPos() : { x: 0, y: 0 };
    var enemies = [];
    for (var gi = 0; gi < groups; gi++) {
        var gid = ++FIELD_ELITE_GROUP_SEQ;
        var cx = home.x + 300 + Math.cos(gi * 2.1) * 120, cy = home.y + Math.sin(gi * 2.1) * 220;
        for (var k = 0; k < size; k++) {
            var mt = pickZoneMonsterType(zn);
            var e = makeFieldEnemy(mt, base, zn, s, { elite: tier !== 'boss', boss: tier === 'boss', tier: tier, enterCd: 0.2 });
            e.maxHp *= mult; e.hp = e.maxHp;
            e._gid = gid; e._gRole = k === 0 ? 'leader' : 'elite';
            e._stage = -1;
            var ang = Math.PI * 2 * k / size;
            e.pos = { x: cx + (k ? Math.cos(ang) * 58 : 0), y: cy + (k ? Math.sin(ang) * 58 : 0) };
            equipEliteEnemy(e, mt, tier, size, (affixIds && affixIds.length) ? { ids: affixIds } : null);
            enemies.push(e);
        }
    }
    eliteReset();
    FIELD._gmArena = true;
    FIELD._testMap = false;   // 改用演武場出怪＝離開測試場景
    FIELD._waveClearPending = false;
    FIELD.monsters = enemies;
    if (FIELD.player) FIELD.player._lockTarget = null;
    markFieldEnemyFloatTargets(enemies);
    syncFieldPrimary();
    UI.dirty.battle = true;
    return enemies.length;
}
/* ---- GM 測試場景（test_map；僅由本機 GM 指令呼叫 → js/gm_exec.js）----
   用來逐隻檢查 NPC 外觀與動作：全空的方格地板，NPC 表所有 NPC（含封魔塔 BOSS）從原點按場景分列，
   同場景向右排列，後續場景向上另起一列；全部是被動怪物——被打了才還擊，不攻擊就不理人。
   - 沿用演武場旗標 FIELD._gmArena（暫停自然出怪與過關結算），另加 FIELD._testMap 讓顯示層換成方格地板、
     移除地形，並讓玩家改成「點擊移動／點怪攻擊」（模擬層 testMapMovePlayer，不再自動索敵）。
   - 站位、重生計時等執行期資料放在 TEST_MAP_RT（不進 FIELD，免得每次面板快照都帶一份）。
   - 被打死的 NPC 過 TEST_MAP_RESPAWN_SEC 秒在原位重生，方便反覆看死亡動作。 */
var TEST_MAP_STEP_M = 20;          // 相鄰兩隻與相鄰列的間距（米）
var TEST_MAP_HP_MULT = 10;         // 血量倍率：讓每隻能撐住幾下，方便看受擊與攻擊動作
var TEST_MAP_RESPAWN_SEC = 4;      // 死亡後原地重生的等待秒數（從陣亡起算）
var TEST_MAP_RT = { slots: [], target: null, move: null };

/* 要擺進場景的 NPC：各地圖的 NPC（依 ZONE_LIST 順序，每個識別碼一隻）＋ NPC 表其餘條目＋封魔塔 BOSS。 */
function testMapNpcList() {
    var out = [], seen = {}, row = 0;
    function appendRow(pool, tower) {
        var col = 0;
        (pool || []).forEach(function (mt, i) {
            if (!mt || !mt.id || seen[mt.id]) return;
            seen[mt.id] = true;
            /* 封魔塔 BOSS 每關一列（NPC 表 tower_boss_1~50），多數關只是沿用同一副外觀：
               場景只看外觀，同名稱＋同圖像＋同模型的只放第一隻。 */
            if (tower) {
                var look = 'tower|' + mt.name + '|' + (mt.img || '') + '|' + ((mt.model3d && mt.model3d.file) || '');
                if (seen[look]) return;
                seen[look] = true;
            }
            out.push({ mt: mt, tower: tower ? i : -1, row: row, col: col++ });
        });
        if (col) row++;
    }
    var zoneKeys = (typeof ZONE_LIST !== 'undefined' && ZONE_LIST) ? ZONE_LIST : Object.keys(ZONES);
    zoneKeys.forEach(function (zk) {
        var zd = ZONES[zk];
        appendRow(zd && zd.pool, false);
    });
    appendRow(Object.keys(NPC_CONFIG_TABLE || {}).map(function (id) { return NPC_CONFIG_TABLE[id]; }), false);
    appendRow(typeof BOSS_LIST !== 'undefined' ? BOSS_LIST : [], true);
    return out;
}
function testMapMakeEnemy(entry, pos) {
    var s = G.stage.current;
    var boss = entry.tower >= 0;
    var e = makeFieldEnemy(entry.mt, monsterStatsFor(s, false, boss), currentZoneDef(), s,
        { boss: boss, enterCd: 0, rewardMult: 0 });
    e.maxHp *= TEST_MAP_HP_MULT; e.hp = e.maxHp;
    e.gold = 0; e.xp = 0;
    e._stage = -1;          // 不計入過關配額
    e._noDrop = true;
    e.pos = { x: pos.x, y: pos.y };
    // 被動：視野縮到幾乎為零，沒被打過就永遠「沒發現」玩家（bfEnemyAlerted）；被打後由 testMapTick 喚醒
    e.sightRange = 0.001; e._alerted = false;
    e._passive = true; e._passiveHp = e.hp;
    if (boss) {
        // 封魔塔 BOSS 的外觀與體型沿用塔戰（js/tower.js makeBoss）；不裝技能，也不啟用跑位
        e.img = entry.mt.img; e.elem = entry.mt.elem; e.magic = !!entry.mt.elem;
        if (typeof eliteTierSize === 'function') {
            e._tier = 'tower';
            e._size = eliteTierSize('tower', entry.tower, BOSS_LIST.length);
            e._bodyR = (typeof bfBodyRadius === 'function' ? bfBodyRadius() : 20) * e._size;
            e._elColor = eliteTierColor('tower', e.attr);
        }
    }
    return e;
}
function gmTestMapEnter() {
    var list = testMapNpcList();
    var step = bfMeterPx(TEST_MAP_STEP_M);
    bfResetPlayer();
    TEST_MAP_RT = { slots: [], target: null, move: null };
    var enemies = [];
    for (var i = 0; i < list.length; i++) {
        var pos = { x: list[i].col * step, y: list[i].row ? -list[i].row * step : 0 };
        var e = testMapMakeEnemy(list[i], pos);
        TEST_MAP_RT.slots.push({ entry: list[i], pos: pos, ent: e, deadAt: null });
        enemies.push(e);
    }
    if (typeof eliteReset === 'function') eliteReset();
    FIELD._gmArena = true;
    FIELD._testMap = true;
    FIELD._waveClearPending = false;
    FIELD.monsters = enemies;
    if (FIELD.player) FIELD.player._lockTarget = null;
    markFieldEnemyFloatTargets(enemies);
    syncFieldPrimary();
    UI.dirty.battle = true;
    return enemies.length;
}
function gmTestMapOff() {
    TEST_MAP_RT = { slots: [], target: null, move: null };
    gmArenaOff();
}
/* 顯示層點地面：往該點走；點怪：走過去攻擊。 */
function testMapSetMove(x, y) {
    TEST_MAP_RT.move = { x: x, y: y };
    TEST_MAP_RT.target = null;
}
function testMapSetTarget(floatSel) {
    var list = fieldEnemyList();
    for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].floatSel === floatSel && list[i].hp > 0) {
            TEST_MAP_RT.target = list[i];
            TEST_MAP_RT.move = null;
            return list[i];
        }
    }
    return null;
}
function testMapAttackTarget() {
    var t = TEST_MAP_RT.target;
    if (t && !(t.hp > 0)) TEST_MAP_RT.target = t = null;
    return t;
}
/* 每個 tick：被打過的被動怪醒來；死掉的過一會兒原位重生。 */
function testMapTick() {
    var list = fieldEnemyList(), i;
    for (i = 0; i < list.length; i++) {
        var m = list[i];
        if (!m || !m._passive || m._alerted || !(m.hp > 0)) continue;
        if (m.hp < m._passiveHp) bfAlertEnemy(m);
        m._passiveHp = m.hp;
    }
    var born = [], gone = [];
    for (i = 0; i < TEST_MAP_RT.slots.length; i++) {
        var slot = TEST_MAP_RT.slots[i];
        if (slot.ent && slot.ent.hp > 0) continue;
        if (slot.deadAt === null) slot.deadAt = GT;
        if (GT - slot.deadAt < TEST_MAP_RESPAWN_SEC) continue;
        gone.push(slot.ent);
        slot.ent = testMapMakeEnemy(slot.entry, slot.pos);
        slot.deadAt = null;
        born.push(slot.ent);
    }
    if (born.length) {
        // 舊屍體若還沒被清掉就一併移走，免得同一格疊兩隻
        FIELD.monsters = fieldEnemyList().filter(function (e) { return gone.indexOf(e) < 0; });
        addFieldEnemies(born);
    }
}
/* 測試場景的我方移動：沒有目標就不動；有點擊目標就走過去（攻擊目標走到近戰距離為止）。
   閘門與 bfTickPlayer 一致（施法硬直、站定、被拉扯）。 */
function testMapMovePlayer(p, dt) {
    if (p && Number(p._skillHold) > 0) { p._skillHold = Math.max(0, p._skillHold - (dt > 0 ? dt : 0)); return false; }
    if (!(dt > 0)) return false;
    if (typeof elitePlayerLocked === 'function' && elitePlayerLocked()) return false;
    var home = bfPlayerPos();
    var step = bfPlayerSpeed() * bfPlayerSpeedFactor(p) * dt;
    var pad = (typeof ELITE_PLAYER_BODY_R === 'number' ? ELITE_PLAYER_BODY_R : bfBodyRadius()) * 0.6;
    var target = testMapAttackTarget();
    if (target && bfPos(target)) {
        var stopAt = bfContactDist() * 0.8;
        if (bfEntityDistance(target) <= stopAt) return false;
        return bfMoveToward(home, target.pos, step, pad, stopAt + bfEntityRadius(target));
    }
    var mv = TEST_MAP_RT.move;
    if (!mv) return false;
    var moved = bfMoveToward(home, mv, step, pad, 0);
    if (!moved || Math.hypot(mv.x - home.x, mv.y - home.y) < 1) TEST_MAP_RT.move = null;
    return moved;
}
function gmArenaOff() {
    if (FIELD._testMap) {
        TEST_MAP_RT = { slots: [], target: null, move: null };
        if (typeof GM_TEST !== 'undefined' && GM_TEST) GM_TEST.god = false;
        if (typeof resetSkillRT === 'function') resetSkillRT();
        FIELD_ENCOUNTER_RT.pending = true;
    }
    if (typeof eliteReset === 'function') eliteReset();
    FIELD._gmArena = false;
    FIELD._testMap = false;
    FIELD.monsters = [];
    FIELD.monster = null;
    FIELD.spawnCd = 0;
    if (FIELD.player) FIELD.player._lockTarget = null;
    syncFieldPrimary();
    UI.dirty.battle = true;
}

/* 切換關卡／地圖之後，下一波要隔一段時間才出現——場上既有的敵人留著，
   新的一波不要在切換的瞬間憑空冒出來（設計要求：不突然出現、也不突然消失）。
   出怪只看 FIELD.spawnCd 一個計時器：一波出完就填「同關內間隔」（參數 a），
   切換關卡則填「換關間隔」（參數 b）。 */
function holdFieldSpawn(sec) {
    FIELD.spawnCd = Math.max(0, Number(sec) || 0);
}

/* 陣亡後場上的敵人不會立刻消失：定格 FIELD_DEATH_DESPAWN_DELAY 秒後整批移除，
   顯示層看到牠們從清單裡不見（且不是被打死）就會播淡出。 */
function tickFieldDeathDespawn(dt) {
    if (!(FIELD.despawnCd > 0)) return;
    FIELD.despawnCd -= dt;
    if (FIELD.despawnCd > 0) return;
    FIELD.despawnCd = 0;
    FIELD.monster = null;
    FIELD.monsters = [];
    if (FIELD.player) FIELD.player._lockTarget = null;
    UI.dirty.battle = true;
}

/* ---- 場景切換：各場景獨立保存進度與最高階段 ---- */
function switchZone(zoneKey) {
    if (!ZONES[zoneKey]) return;
    if (G.stage.zone === zoneKey) {
        if (FIELD._testMap) gmTestMapOff();
        return;
    }
    var zd = ZONES[zoneKey];
    if (!isZoneUnlocked(zoneKey)) return;
    if (zd.reqZone) {
        var cleared = zoneClearedStage(zd.reqZone);
        if (cleared < zd.reqStage) return;
    }
    if (FIELD._testMap) gmTestMapOff();
    // 保存目前場景進度（cleared 只住在 zoneProgress，整包覆寫時必須帶著走）
    if (!G.zoneProgress) G.zoneProgress = {};
    var fromKey = G.stage.zone || 'desert';
    var fromZp = G.zoneProgress[fromKey] || {};
    G.zoneProgress[fromKey] = { current: G.stage.current, best: G.stage.best, cleared: Math.max(0, Math.floor(Number(fromZp.cleared) || 0)) };
    // 載入目標場景進度
    var zp = G.zoneProgress[zoneKey] || { current: 1, best: 1 };
    G.stage.zone = zoneKey;
    G.stage.current = zp.current || 1;
    G.stage.best = zp.best || 1;
    G.stage.kills = 0;
    /* 換場景＝整個舞台換掉：前一個場景的敵人與其排程中的技能一併清掉
       （顯示層在黑圈轉場全黑那一刻換景，js/battle-renderer.js sceneKeyOf 以地圖為場景鍵）。
       下一波由 FIELD_STAGE_SWITCH_DELAY（≥ 黑圈整段 2.4 秒）延後，等黑圈展開後才出現。 */
    if (typeof eliteReset === 'function') eliteReset();
    if (typeof resetSkillRT === 'function') resetSkillRT();
    FIELD.monster = null;
    FIELD.monsters = [];
    FIELD.despawnCd = 0;
    if (FIELD.player) {
        FIELD.player._lockTarget = null;
        cleanse(FIELD.player);   // 原場景敵人留下的控場、減益與持續傷害不帶進新場景
    }
    FIELD._waveClearPending = false;
    FIELD.mapComplete = false;
    holdFieldSpawn(FIELD_STAGE_SWITCH_DELAY);
    var zn = ZONES[zoneKey];
    blog(STR(457, zn.emoji, zn.name, G.stage.current, G.stage.best, (zn.rewardMult > 1 ? STR(458, zn.rewardMult) : '')), 'info');
    UI.dirty.battle = true;
}

/* 是否還有更後面的地圖配置。下一張可能因前置關卡或轉生條件尚未解鎖，
   但這不代表目前地圖已經是整個推圖流程的終點。 */
function hasConfiguredHigherZone(zoneKey) {
    if (typeof ZONE_LIST === 'undefined' || !Array.isArray(ZONE_LIST)) return false;
    var currentMax = zoneMaxStage(zoneKey);
    var index = ZONE_LIST.indexOf(zoneKey);
    if (index < 0) return false;
    for (var i = index + 1; i < ZONE_LIST.length; i++) {
        if (zoneMaxStage(ZONE_LIST[i]) > currentMax) return true;
    }
    return false;
}

/* ---- 持續型效果的低階寫入器（控場 / 持續傷害 / 增益減益） ----
   授權入口是 js/status.js 的 applyStatus（狀態表是唯一的狀態定義來源）；
   本節只負責「戰鬥規則」——控場遞減、BOSS 控制免疫、無敵免疫、同名取高——
   以及把實例寫進 effects／dots／buffs 三個索引。每筆實例都帶 sid 指回狀態表，
   舊呼叫點沒帶 sid 時由鍵值／名稱反查補上（statusIdByKey／statusIdByName）。 */

/* ---- 控場效果遞減（規則與參數 → formula.js「控場效果遞減」）----
   狀態與控場效果是兩份記錄：
     狀態  ent.effects／ent.buffs   完整的數值與持續時間（UI 狀態列、「暈眩中增傷」「凍結中」等判定都讀它）
     控場  ent.ccLock[cat]          控場實際生效到什麼時候＝施加時間 + 持續時間 × 遞減倍率
           ent.ccDr[cat]            { n 已計次數, last 上次計次時刻, f 這一輪的遞減倍率 }
   遞減歸零只代表「控場效果沒有了」，狀態依然完整掛在身上。
   只有帶 _spawnAt 的敵人實體會遞減；玩家不遞減，另由 ccLockOn 排除出手控制。 */
function ccTracked(ent) { return !!(ent && ent._spawnAt !== undefined && ent._spawnAt !== null); }

/* 登記一次控場：依類別決定算不算新的一次、定下這一輪的遞減倍率，並把控場生效時間往後推。
   cats＝statusControlCats(效果鍵)；dur＝狀態的完整持續秒數。 */
function ccRegister(ent, cats, dur) {
    if (!ccTracked(ent) || !cats) return;
    if (!ent.ccDr) { ent.ccDr = {}; ent.ccLock = {}; }
    for (var i = 0; i < cats.length; i++) {
        var c = cats[i];
        var rec = ent.ccDr[c] || (ent.ccDr[c] = { n: 0, last: -1e9, f: 1 });
        var lockUntil = ent.ccLock[c] || 0;
        var active = lockUntil > GT;
        var counts = (c === 'act') ? (GT - rec.last >= CONTROL_DECAY_MERGE_SEC) : !active;
        if (counts) {
            rec.f = controlDecayFactor(c, rec.n);
            rec.n++;
            rec.last = GT;
        }
        var until = GT + dur * rec.f;
        ent.ccLock[c] = active ? Math.max(lockUntil, until) : until;
    }
}
/* 玩家只免疫出手控制，狀態與移動控制仍保留；未追蹤的其他實體不吃控場遞減。 */
function ccLockOn(ent, cat) {
    if (ent && ent.isPlayer === true && (cat === 'act' || cat === 'aspd')) return false;
    if (!ccTracked(ent)) return true;
    return !!(ent.ccLock && (ent.ccLock[cat] || 0) > GT);
}
/* 敵人現在是不是被限制行動（無法普攻與施放技能）。暈眩狀態還在，但「無法行動」的控場已經遞減掉時回傳 false。 */
function ccActionLocked(ent) { return effectActive(ent, 'stun') && ccLockOn(ent, 'act'); }

/* 控制類狀態的寫入：狀態一律以完整持續時間寫入，控場遞減另記在 ccLock（見上）。
   BOSS 對攻擊頻率類控制完全免疫（回傳 false）；其餘一律成功並回傳狀態的持續秒數。 */
function applyEffect(ent, key, dur) {
    if (key !== 'invuln' && effectActive(ent, 'invuln')) return false; // 無敵：免疫負面效果（暈眩/減速等）
    if (isBossControlImmune(ent) && isAttackFrequencyControlKey(key)) return false;
    if (typeof legendaryControlDuration === 'function') dur = legendaryControlDuration(ent, key, dur);
    var categories = statusControlCats(key);
    var demonControl = categories && categories.length && typeof demonRealmPlayerControl === 'function';
    if (demonControl) dur = demonRealmPlayerControl(ent, dur, false);
    ccRegister(ent, categories, dur);
    // 無敵來源各自從施加時倒數，重疊只保留較晚到期，不相加或縮短。
    ent.effects[key] = key === 'invuln' ? Math.max(ent.effects[key] || 0, GT + dur) : GT + dur;
    invalidateCombatTarget(ent);
    if (demonControl) demonRealmPlayerControl(ent, dur, true);
    return dur;
}
function effectActive(ent, key) { return ((ent && ent.effects && ent.effects[key]) || 0) > GT; }
/* 所有玩家復活出口共用既有無敵狀態，傷害／控制免疫及畫面投影沿原流程。 */
function grantPlayerReviveProtection(ent) {
    if (!ent || !(ent.hp > 0) || !(PLAYER_REVIVE_INVULN_SEC > 0)) return;
    if (!ent.effects) ent.effects = {};
    ent._reviveInvulnUntil = Math.max(ent._reviveInvulnUntil || 0, GT + PLAYER_REVIVE_INVULN_SEC);
    applyStatus(ent, 'invuln', { dur: PLAYER_REVIVE_INVULN_SEC });
    UI.dirty.battle = true;
}
// 減速攻速倍率公式 slowFactor → js/formula.js §3

/* 中毒不再自成一套（原 poisonDps／poisonUntil 已移除）：它就是狀態表的 poison，
   與其他持續傷害走同一條 dots 索引、同一支 tickStatuses。 */
function applyPoison(ent, dps, dur) {
    return applyDot(ent, dps, dur, STR(7), 'poison');
}
// 直接扣血的持續傷害原本只更新 HP，沒有留下戰鬥日誌，導致敵人可能在沒有任何
// 傷害行的情況下死亡。只對敵方實體記錄，避免把玩家承受的 DoT 誤報成玩家輸出。
function logEnemyDirectDamage(ent, source, damage, killed) {
    if (!ent || !ent.maxHp || !(damage > 0) || typeof blog !== 'function') return;
    var target = ent.name || STR(459);
    var shown = typeof fmt === 'function' ? fmt(damage) : String(Math.round(damage));
    blog(STR(461, target, (source || STR(460)), shown, (killed ? STR(462) : '')), 'log-player-skill', 'combat');
}
/* 淨化：只清除負面狀態（狀態表 kind＝debuff／ctrl），不誤傷自身增益。 */
function cleanse(ent) {
    if (!ent) return;
    var k;
    if (ent.effects) {
        for (k in ent.effects) {
            if (statusIsDebuff(statusIdByKey(k)) || k === 'stun' || k === 'slow') ent.effects[k] = 0;
        }
    }
    if (ent.buffs) {
        for (k in ent.buffs) {
            var cb = ent.buffs[k];
            if (cb && statusIsDebuff(cb.sid || statusIdByKey(k))) cb.until = 0;
        }
    }
    ent.dots = [];
    invalidateCombatTarget(ent);
}

// 共用的是由狀態推導出的值，不保存命中結果、血盾、位置或擲骰。
// 一步中可能包含兩段塔戰，GT 前進時即使沒有寫入，也要重新判斷到期狀態。
function combatTargetFacts(ent) {
    var step = typeof SG_STEP_ATTACKS !== 'undefined' && SG_STEP_ATTACKS;
    if (!step || !ent) return null;
    var targets = step.targets || (step.targets = new Map());
    var facts = targets.get(ent);
    if (!facts || facts.time !== GT || facts.buffs !== ent.buffs || facts.effects !== ent.effects ||
        facts.dots !== ent.dots || facts.dotCount !== (ent.dots && ent.dots.length)) {
        facts = { time: GT, buffs: ent.buffs, effects: ent.effects, dots: ent.dots,
            dotCount: ent.dots && ent.dots.length };
        targets.set(ent, facts);
    }
    return facts;
}
function invalidateCombatTarget(ent) {
    if (typeof SG_STEP_ATTACKS !== 'undefined' && SG_STEP_ATTACKS && SG_STEP_ATTACKS.targets) {
        SG_STEP_ATTACKS.targets.delete(ent);
    }
}

/* ---- 增益 / 減益（技能系統用） ----
   攻速／移速類減益同樣登記「控場遞減」（狀態照寫完整時間，控場效果另記）；
   成功回傳持續秒數，BOSS 對攻擊頻率類控制免疫回傳 false。 */
function applyBuff(ent, key, val, dur, sid, stackCfg) {
    if ((key === 'atkDown' || key === 'defDown' || key === 'sgDefBrk') && effectActive(ent, 'invuln')) return false; // 無敵：免疫敵方減益
    if (isBossControlImmune(ent) && isAttackFrequencyControlKey(key)) return false;
    ccRegister(ent, statusControlCats(key), dur);
    if (!ent.buffs) ent.buffs = {};
    var prev = ent.buffs[key];
    var st = stackStep(legendaryDebuffStackCfg(ent, sid || statusIdByKey(key), stackCfg), prev && prev.until > GT ? prev : null, val);
    // sid＝狀態表 ID（未帶時由增益鍵反查），供 UI 取狀態圖標與名稱。
    // unit／stacks＝疊層規則用（單層值與層數；val 恆為 unit × stacks）。
    ent.buffs[key] = { val: st.value, until: GT + dur, dur: dur, sid: sid || statusIdByKey(key),
        unit: st.unit, stacks: st.stacks };
    if (typeof sgInvalidateAttackInputs === 'function') sgInvalidateAttackInputs(ent);
    invalidateCombatTarget(ent);
    return dur;
}
function buffVal(ent, key) {
    if (!ent || !ent.buffs) return 0;
    var b = ent.buffs[key];
    var value = (b && b.until > GT) ? b.val : 0;
    return value + (typeof rwStackedBuffValue === 'function' ? rwStackedBuffValue(ent, key) : 0);
}
function activeBuffKeys(ent) {
    var out = [];
    if (ent && ent.buffs) for (var k in ent.buffs) if (ent.buffs[k].until > GT) out.push(k);
    return out;
}

/* ---- 疊加規則（狀態表 stack 欄）----
   refresh   ＝ 後蓋前（增益的預設）
   strongest ＝ 單層值取高並重新計時（持續傷害的預設）
   stack     ＝ 單層值取高、層數 +1 至上限；實際效果值＝單層值 × 層數
   prev＝目前生效中的同一筆（沒有就傳 null）；回傳 { value, unit, stacks }。 */
function stackStep(cfg, prev, incoming) {
    var rule = (cfg && cfg.rule) || 'refresh';
    if (rule === 'stack') {
        var max = Math.max(1, Math.floor((cfg && cfg.max) || 1));
        var unit = prev ? Math.max(prev.unit || prev.val || prev.dps || 0, incoming) : incoming;
        var stacks = Math.min(max, (prev ? (prev.stacks || 1) : 0) + 1);
        return { value: unit * stacks, unit: unit, stacks: stacks };
    }
    if (rule === 'strongest' && prev) {
        var keep = Math.max(prev.unit || prev.val || prev.dps || 0, incoming);
        return { value: keep, unit: keep, stacks: 1 };
    }
    return { value: incoming, unit: incoming, stacks: 1 };
}

/* ---- 吸收護盾（狀態表 shield）----
   護盾量＝施法者最大生命 × pctOfMaxHp%，吃護盾效率並受技能護盾上限限制（→ formula.js §3）。
   取 max 而非累加：同一護盾技能重放只把護盾補回該比例，不疊高。
   granted 記在 ent.buffs.shield.val，到期時由 tickStatuses 回收「還沒被打掉的部分」。 */
function applyShield(ent, pctOfMaxHp, dur, sid, stats, stackCfg) {
    if (!ent || !(dur > 0)) return false;
    var maxHp = (stats && stats.hp) || ent.maxHp || 0;
    if (!(maxHp > 0) || !(pctOfMaxHp > 0)) return false;
    var before = Math.max(0, ent.shield || 0);
    var prev = ent.buffs && ent.buffs.shield && ent.buffs.shield.until > GT ? ent.buffs.shield : null;
    var step = stackStep(stackCfg, prev, pctOfMaxHp);
    var pct = step.value * (1 + ((stats && stats.shieldEff) || 0) / 100);
    var target = Math.min(maxHp * (pct / 100), maxHp * (SHIELD_SKILL_CAP_PCT / 100));
    if (typeof demonRealmShieldAmount === 'function' && target > before) {
        target = before + demonRealmShieldAmount(ent, target - before);
        if (target <= before) return false;
    }
    ent.shield = Math.max(before, target);
    refreshShieldMaxAfterGain(ent, before);
    if (typeof demonRealmShieldGain === 'function') demonRealmShieldGain(ent, ent.shield - before);
    if (!ent.buffs) ent.buffs = {};
    ent.buffs.shield = { val: Math.max(0, ent.shield), until: GT + dur, dur: dur, sid: sid || 'shield',
        unit: step.unit, stacks: step.stacks };
    return dur;
}

/* 持續傷害的歸屬（DPS 統計與戰鬥日誌）。新版技能的狀態以 Skills2「敵方狀態／我方狀態」欄的角色反查
   （skills2StatusRoleOf），表格換掉狀態時歸屬跟著走；角色 → 歸屬的對照維持改造前的分組。 */
var DOT_SOURCE_BY_SKILL2_ROLE = {
    mireSlow: 'mire', mirePoison: 'mire', mireLava: 'mire', burn: 'fireball',
    bleed: 'bloodblade', poison: 'bloodblade', ironBleed: 'bloodblade', ironBleedSelf: 'bloodblade',
    frostBite: ':frostbite', windCut: ':windcut'
};
function resolveDotSource(sid) {
    if (!sid) return null;
    var sRole = (typeof skills2StatusRoleOf === 'function') ? skills2StatusRoleOf(sid) : null;
    var sGroup = sRole ? DOT_SOURCE_BY_SKILL2_ROLE[sRole.role] : '';
    if (sGroup === 'mire') {
        var mlv = (typeof skills2Levels === 'function' && typeof sgTotalLevel === 'function')
            ? sgTotalLevel(skills2Levels('mire')) : undefined;
        return { name: (typeof SKILLS2 !== 'undefined' && SKILLS2.mire) ? SKILLS2.mire.name : STR(463), key: 'skill2:mire', level: mlv };
    }
    if (sGroup === 'fireball') {
        var flv = (typeof skills2Levels === 'function' && typeof sgTotalLevel === 'function')
            ? sgTotalLevel(skills2Levels('fireball')) : undefined;
        return { name: (typeof SKILLS2 !== 'undefined' && SKILLS2.fireball) ? SKILLS2.fireball.name : STR(464), key: 'skill2:fireball', level: flv };
    }
    if (sGroup === 'bloodblade') {
        var blv = (typeof skills2Levels === 'function' && typeof sgTotalLevel === 'function')
            ? sgTotalLevel(skills2Levels('bloodblade')) : undefined;
        return { name: (typeof SKILLS2 !== 'undefined' && SKILLS2.bloodblade) ? SKILLS2.bloodblade.name : STR(465), key: 'skill2:bloodblade', level: blv };
    }
    if (sGroup === ':frostbite') {
        if (typeof skills2Equipped === 'function' && typeof skills2Levels === 'function' && typeof sgTotalLevel === 'function') {
            if (skills2Equipped('waterball')) {
                return { name: (typeof SKILLS2 !== 'undefined' && SKILLS2.waterball) ? SKILLS2.waterball.name : STR(466), key: 'skill2:waterball', level: sgTotalLevel(skills2Levels('waterball')), subType: STR(8) };
            }
            if (skills2Equipped('icearrow')) {
                return { name: (typeof SKILLS2 !== 'undefined' && SKILLS2.icearrow) ? SKILLS2.icearrow.name : STR(467), key: 'skill2:icearrow', level: sgTotalLevel(skills2Levels('icearrow')), subType: STR(8) };
            }
            if (skills2Equipped('frostnova')) {
                return { name: (typeof SKILLS2 !== 'undefined' && SKILLS2.frostnova) ? SKILLS2.frostnova.name : STR(468), key: 'skill2:frostnova', level: sgTotalLevel(skills2Levels('frostnova')), subType: STR(8) };
            }
        }
        return { name: STR(469), key: 'skill2:frostbite', subType: STR(8) };
    }
    if (sGroup === ':windcut') {
        if (typeof skills2Equipped === 'function' && typeof skills2Levels === 'function' && typeof sgTotalLevel === 'function') {
            if (skills2Equipped('windblade')) {
                return { name: (typeof SKILLS2 !== 'undefined' && SKILLS2.windblade) ? SKILLS2.windblade.name : STR(470), key: 'skill2:windblade', level: sgTotalLevel(skills2Levels('windblade')), subType: STR(471) };
            }
            if (skills2Equipped('vacuumslash')) {
                return { name: (typeof SKILLS2 !== 'undefined' && SKILLS2.vacuumslash) ? SKILLS2.vacuumslash.name : STR(472), key: 'skill2:vacuumslash', level: sgTotalLevel(skills2Levels('vacuumslash')), subType: STR(471) };
            }
            if (skills2Equipped('stormbarrier')) {
                return { name: (typeof SKILLS2 !== 'undefined' && SKILLS2.stormbarrier) ? SKILLS2.stormbarrier.name : STR(473), key: 'skill2:stormbarrier', level: sgTotalLevel(skills2Levels('stormbarrier')), subType: STR(471) };
            }
        }
        return { name: STR(471), key: 'skill2:windcut', subType: STR(471) };
    }
    var sdef = (typeof statusDef === 'function') ? statusDef(sid) : (typeof STATUS !== 'undefined' ? STATUS[sid] : null);
    if (sdef && sdef.name) {
        return { name: sdef.name, key: 'dot:' + sid };
    }
    return null;
}

/* ---- 持續傷害（流血/燃燒/中毒/詛咒…；疊加規則見 stackStep） ----
   dps＝每秒傷害；interval＝作用間隔（秒，來自狀態表；0＝不分段連續結算）。
   儲存採 dps 而非「每跳量」，既有的 DoT 引爆（剩餘總值＝dps×剩餘秒數）、轉移與延長
   機制才不必改算法；每跳實際傷害＝dps×interval，由 tickStatuses 結算。 */
function applyDot(ent, dps, dur, name, sid, interval, stackCfg, sourceCtx) {
    if (effectActive(ent, 'invuln')) return; // 無敵：免疫持續傷害
    sid = sid || statusIdByName(name);
    // 未指定間隔就吃狀態表；表上查不到（融合技隨機命名的 DoT）採連續結算，行為與改造前相同
    if (interval === undefined || interval === null) {
        var sdef = statusDef(sid);
        interval = sdef ? sdef.interval : 0;
    }
    if (stackCfg === undefined || stackCfg === null) {
        var sdef2 = statusDef(sid);
        stackCfg = sdef2 ? { rule: sdef2.stack, max: sdef2.maxStacks } : { rule: 'strongest' };
    }
    stackCfg = legendaryDebuffStackCfg(ent, sid, stackCfg);
    var sKey = (sourceCtx && (sourceCtx.sourceKey || sourceCtx.statKey)) || '';
    var sName = (sourceCtx && (sourceCtx.sourceName || sourceCtx.skillName)) || '';
    var sLv = (sourceCtx && sourceCtx.sourceLevel !== undefined) ? sourceCtx.sourceLevel : undefined;
    var subType = (sourceCtx && (sourceCtx.subType || sourceCtx.detailName)) || (sid === 'sgFrostBite' ? STR(8) : '');
    var frostFormula = sourceCtx && sourceCtx.frostFormula;
    var frostBodyDmg = sourceCtx && sourceCtx.bodyDmg;
    var frostMult = sourceCtx && sourceCtx.frostMult;
    if (!sName && sid) {
        var resDef = resolveDotSource(sid);
        if (resDef) {
            sName = resDef.name;
            sKey = sKey || resDef.key;
            if (sLv === undefined) sLv = resDef.level;
            if (!subType && resDef.subType) subType = resDef.subType;
        }
    }

    if (!ent.dots) ent.dots = [];
    invalidateCombatTarget(ent);
    var matchKey = (sKey || '') + ':' + (sid || name);
    for (var i = 0; i < ent.dots.length; i++) {
        var existingKey = (ent.dots[i].sourceKey || '') + ':' + (ent.dots[i].sid || ent.dots[i].name);
        if (existingKey === matchKey || (!sKey && ent.dots[i].name === name)) {
            var cur = ent.dots[i];
            var step2 = stackStep(stackCfg, cur.until > GT ? cur : null, dps);
            cur.dps = step2.value;
            cur.unit = step2.unit;
            cur.stacks = step2.stacks;
            cur.until = GT + dur;
            cur.dur = dur;
            cur.sid = sid;
            cur.interval = interval;
            if (frostFormula) cur.frostFormula = frostFormula;
            if (frostBodyDmg !== undefined) cur.bodyDmg = frostBodyDmg;
            if (frostMult !== undefined) cur.frostMult = frostMult;
            if (sName) cur.sourceName = sName;
            if (sKey) cur.sourceKey = sKey;
            if (sLv !== undefined) cur.sourceLevel = sLv;
            if (subType) cur.subType = subType;
            if (sourceCtx && sourceCtx.srcAtk) cur.srcAtk = sourceCtx.srcAtk;
            return;
        }
    }
    // acc＝距離下次作用已累積的秒數；unit／stacks＝疊層規則用
    var step3 = stackStep(stackCfg, null, dps);
    ent.dots.push({
        dps: step3.value, until: GT + dur, name: name, dur: dur, sid: sid,
        interval: interval, acc: 0, unit: step3.unit, stacks: step3.stacks,
        frostFormula: frostFormula, bodyDmg: frostBodyDmg, frostMult: frostMult,
        sourceName: sName || undefined, sourceKey: sKey || undefined, sourceLevel: sLv,
        subType: subType || undefined,
        srcAtk: (sourceCtx && sourceCtx.srcAtk) || undefined   // 施放者的敵種／等級／屬性（承受端減傷用）
    });
}
/* 持續傷害結算：依各狀態的「作用間隔」分段跳傷；回傳是否致死。
   間隔 0＝連續結算。到期時把不足一次間隔的餘額補跳，總傷害維持 dps×持續時間
   （＝改造前的總量，只是改成一跳一跳給），本次改造對數值平衡因此是中性的。 */
/* ---- 狀態的 Preset 特效：每跳（作用特效）與第一次上身（施加特效）----
   （2026-09-03 VFX Preset 化；2026-09-18 狀態的畫面一律只由狀態表決定）
   同一個模擬步驟裡，同一個狀態打在多個敵人身上只送一則事件（最多 8 個目標）；
   逐個敵人各送一則會讓事件量被敵人數放大，那正是 2026-08-18 卡頓那一輪的成因。
   只有狀態表填了該特效的狀態才送，而且標成 presetOnly——
   沒有接上 Preset Runtime 的顯示層必須整則忽略，退回泛用受擊爆點會讓
   每秒兩跳的 DoT 變成滿畫面的火花。
   每跳的特效只在這裡送：燃燒／寒霜凍傷／流血／中毒不再由 js/skills2.js 的節拍器另外畫
   （以前那三支會退回技能表的受擊特效，換了階數畫面就跟著變）。
   施加特效由 js/status.js applyStatus 在「施加前不在、施加後在」時收集。 */
var STATUS_TICK_VFX = null;
var STATUS_APPLY_VFX = null;
var STATUS_TICK_VFX_MAX_TARGETS = 8;
function statusVfxPush(buffer, ent, sid) {
    var id = (ent && ent.maxHp) ? enemyEventFloatTarget(ent, null) : 'pv-float';
    var list = buffer[sid] || (buffer[sid] = []);
    if (list.length < STATUS_TICK_VFX_MAX_TARGETS && list.indexOf(id) < 0) list.push(id);
}
function statusTickVfxCollect(ent, sid) {
    if (!sid || typeof statusVfxRoles !== 'function') return;
    if (!statusVfxRoles(sid, 'tick')) return;
    if (!STATUS_TICK_VFX) STATUS_TICK_VFX = {};
    statusVfxPush(STATUS_TICK_VFX, ent, sid);
}
function statusApplyVfxCollect(ent, sid) {
    if (!sid || typeof statusVfxRoles !== 'function') return;
    if (!statusVfxRoles(sid, 'apply')) return;
    if (!STATUS_APPLY_VFX) STATUS_APPLY_VFX = {};
    statusVfxPush(STATUS_APPLY_VFX, ent, sid);
}
function statusVfxEmit(buffer, role, variant, dur) {
    if (!buffer) return;
    for (var sid in buffer) {
        if (!Object.prototype.hasOwnProperty.call(buffer, sid)) continue;
        var def = (typeof statusDef === 'function') ? statusDef(sid) : null;
        playCombatVfx({
            fxKind: 'impact', variant: variant,
            elem: (def && def.elem) || null, cat: 'magic',
            glyph: (def && def.icon) || '✨', color: '#c9c9c9',
            targets: buffer[sid], dur: dur, count: 1,
            presetOnly: true,
            vfx: statusVfxRoles(sid, role)
        });
    }
}
/* 兩種都在每個模擬步驟的尾端送出（名稱沿用既有呼叫點）：先上身、再跳傷。 */
function statusTickVfxFlush() {
    var apply = STATUS_APPLY_VFX, tick = STATUS_TICK_VFX;
    STATUS_APPLY_VFX = null;
    STATUS_TICK_VFX = null;
    if (typeof playCombatVfx !== 'function') return;
    statusVfxEmit(apply, 'apply', 'status-apply', 0.6);
    statusVfxEmit(tick, 'tick', 'status-tick', 0.45);
}

/* 傷害事件的屬性汲取。DoT 同幀合併扣血時帶入實際跳數，O(1) 回復，
   不新增 Timer／浮字；技能自帶治療仍由技能自行處理。 */
function playerDrainOnDamage(target, damage, player, hits, triggerPct) {
    if (!(damage > 0) || !target || target._sgPreview) return;
    player = player || (typeof sgCurrentPlayerEnt === 'function' ? sgCurrentPlayerEnt() : null);
    if (!player || !(player.hp > 0) || player === target || player._sgPreview) return;
    if (typeof getStats !== 'function') return;
    var st = getStats();
    var omni = (st.passives && st.passives.omniDrain) || 0;
    var hpVal = (st.lifesteal || 0) + omni, mpVal = (st.manaSteal || 0) + omni;
    if (!(hpVal > 0 || mpVal > 0)) return;
    var count = hits === undefined ? 1 : Math.max(0, Math.floor(Number(hits) || 0));
    if (!(count > 0)) return;
    /* 技能的擊中回復觸發系數：吸血與吸魔各擲一次（未帶系數＝必定觸發，普攻與持續傷害走這條） */
    var gated = typeof triggerPct === 'number' && triggerPct < 100;
    var drain = typeof demonRealmEffect === 'function' && demonRealmEffect('stats-08');
    var factor = drain ? demonRealmFraction(drain.reductionPct) : 1;
    if (hpVal > 0 && (!gated || chance(triggerPct))) healPlayer(player, lifestealHealAmount(hpVal) * count * factor, st, { noShield: true, drain: true });
    if (mpVal > 0 && (!gated || chance(triggerPct))) gainPlayerMana(player, manaStealAmount(mpVal) * count * factor, st);
}

/* 玩家持續傷害的輸出加成（2026-10-25）：玩家施放的 DoT 在每一跳結算時吃爆擊率／爆擊傷害、
   總傷害額外增幅與該狀態元素的屬性傷害提升%。dps 仍是施放當下定版的平坦值（不經 resolveHit，
   因此不吃防禦、浮動與敵種加成），這三個乘區改在這裡逐跳套上。連擊數不計（見 game_formula.md §3）。
   只對「玩家打到敵人」的 DoT 生效：玩家自己身上的 DoT（敵方施放）回傳 null。 */
function dotOffenseCfg(ent) {
    var pEnt = (typeof legendaryCurrentPlayer === 'function') ? legendaryCurrentPlayer() : null;
    if (!pEnt || ent === pEnt) return null;
    return playerAtkCfg(pEnt);
}

/* 持續傷害的承受端減傷（2026-10-31）：防禦／抗性／元素抗性／聖佑／敵種抗性等「減傷類」乘區逐跳套用，
   命中、閃避、格擋、浮動、爆擊不走。曲線與 resolveHit 同源，數學在 js/formula.js dotDamageAfterMitigation。
   攻擊者設定依來源判定：打敵人＝玩家（playerAtkCfg，帶破甲與穿透）；打玩家且來源是玩家技能（sourceKey 為 skill2:）
   ＝自傷，用玩家自己的攻擊設定、且不吃敵種抗性；打玩家的敵方 DoT 讀 applyDot 記下的 srcAtk（等級、敵種、屬性），
   沒記的退回只帶玩家等級。dmgSource 為最大生命%的狀態是固定比例扣血，不吃防禦（清單見 docs/BOSS_PCT_HP_EFFECTS.md）。
   ctx 由 tickStatuses 每次呼叫建立一份（惰性取得，沒有持續傷害時零成本）。 */
function dotMitigationCtx(ent) {
    var isPlayer = !(ent.maxHp > 0);
    var pEnt = (typeof legendaryCurrentPlayer === 'function') ? legendaryCurrentPlayer() : null;
    var ctx = { ok: false, isPlayer: isPlayer, pEnt: pEnt, dCfg: null, atk: null };
    if (isPlayer) {
        if (typeof playerDefCfg !== 'function' || typeof getStats !== 'function') return ctx;
        ctx.dCfg = playerDefCfg(ent);
    } else {
        if (typeof monsterDefCfg !== 'function') return ctx;
        ctx.dCfg = monsterDefCfg(ent);
        if (pEnt && typeof playerAtkCfg === 'function') ctx.atk = playerAtkCfg(pEnt);
    }
    ctx.ok = true;
    return ctx;
}
function dotMitigate(ctx, ent, d, dmg) {
    if (!ctx.ok || !(dmg > 0)) return dmg;
    var def = d.sid ? statusDef(d.sid) : null;
    if (def && def.dmgSource === 'maxHp') return dmg;
    var aCfg, skipTypeRed = false, magic = false;
    if (!ctx.isPlayer) {
        aCfg = ctx.atk;
    } else if (d.sourceKey && String(d.sourceKey).indexOf('skill2:') === 0) {
        aCfg = (ctx.pEnt && typeof playerAtkCfg === 'function') ? playerAtkCfg(ctx.pEnt) : null;
        skipTypeRed = true;   // 自己打自己：沒有「敵種」可言
    } else if (d.srcAtk) {
        aCfg = d.srcAtk;
        magic = !!d.srcAtk.magic;
    } else {
        aCfg = { level: getStats().level };
    }
    var out = dotDamageAfterMitigation(dmg, aCfg, ctx.dCfg,
        { elem: def && def.elem || '', magic: magic, skipTypeRed: skipTypeRed });
    if (ctx.isPlayer && typeof skill2DamageTakenMultiplier === 'function') {
        out *= skill2DamageTakenMultiplier(ent, null, true);   // 大地守護／岩甲／風系等我方減傷乘區（重生保護已在 applyEnemyHpDamage 乘過）
    }
    return out;
}

/* 一批跳傷（tickCount 跳、合計 baseDamage）套上輸出加成：每一跳各自擲一次爆擊。 */
function dotOffenseDamage(cfg, d, baseDamage, tickCount) {
    var def = d.sid ? statusDef(d.sid) : null;
    var elemUp = (def && def.elem && cfg.elemDmgUp) ? (Number(cfg.elemDmgUp[def.elem]) || 0) : 0;
    var perTick = baseDamage / Math.max(1, tickCount) * (1 + elemUp / 100) * (1 + (cfg.totalDmgPct || 0) / 100);
    var critRate = Math.max(0, Number(cfg.critRate) || 0);
    var critMult = (cfg.critDmg || 150) / 100;
    var total = 0;
    for (var t = 0; t < Math.max(1, tickCount); t++) total += chance(critRate) ? perTick * critMult : perTick;
    return total;
}

function tickStatuses(ent, dt, dotContext) {
    tickShieldExpiry(ent);
    if (effectActive(ent, 'invuln')) return false; // 無敵：持續傷害不生效
    if (!ent.dots || !ent.dots.length) return false;
    var dtEff = dt;
    var total = 0, drainHits = 0;
    var dotNames = [];
    var dotDamageItems = [];
    var endedDots = [];
    var live = [];
    var dotOffense;   // 玩家輸出組態（惰性取得；undefined＝尚未取、null＝這個目標不吃玩家輸出加成）
    var mitigation;   // 承受端減傷組態（惰性取得；dotMitigationCtx）
    for (var i = 0; i < ent.dots.length; i++) {
        var d = ent.dots[i];
        var expired = !(d.until > GT);
        var seconds = 0, tickCount = 0; // 本幀實際結算的秒數與作用次數
        if (expired) {
            endedDots.push(d);
            // 到期：只補「存續期間已累積、還沒跳出來」的餘額，不多算本幀
            seconds = d.acc || 0;
            tickCount = seconds > 0 ? 1 : 0;
            d.acc = 0;
        } else if (!(d.interval > 0)) {
            seconds = dtEff;                            // 不分段：連續結算
            tickCount = 1;
            d.acc = 0;
        } else {
            var elapsed = (d.acc || 0) + dtEff;
            while (elapsed >= d.interval) { seconds += d.interval; elapsed -= d.interval; tickCount++; }
            d.acc = elapsed;
        }
        var burnMult = 1;   // 傳奇【燃燒法則】：燃燒傷害提高；機率把剩餘作用次數用盡（js/legendary.js）
        if (seconds > 0 && ent.maxHp && typeof legendaryBurnDot === 'function') {
            var burnAdj = legendaryBurnDot(ent, d, seconds, tickCount, expired);
            if (burnAdj) { seconds = burnAdj.seconds; tickCount = burnAdj.tickCount; burnMult = burnAdj.mult; }
        }
        if (seconds > 0 && d.dps > 0) {
            /* 新版技能超神【惡疫魔沼】（泥沼術，js/skills2.js）：依狀態表的「傷害屬性」欄
               分流的持續傷害乘區（未啟用時恆為 1）。放在這裡而不是 resolveHit，
               是因為本專案的持續傷害是施放當下定版的平坦 dps，不經過 resolveHit。 */
            var dElemMult = (ent.maxHp && typeof skill2DotElemFactor === 'function')
                ? skill2DotElemFactor(ent, d.sid) : 1;
            var dDmg = d.dps * seconds * dElemMult * burnMult;
            if (dDmg > 0) {
                if (dotOffense === undefined) dotOffense = dotOffenseCfg(ent);
                if (dotOffense) dDmg = dotOffenseDamage(dotOffense, d, dDmg, tickCount);
                if (!mitigation) mitigation = dotMitigationCtx(ent);
                dDmg = dotMitigate(mitigation, ent, d, dDmg);
            }
            if (dDmg > 0) drainHits += tickCount;
            statusTickVfxCollect(ent, d.sid);
            total += dDmg;
            dotDamageItems.push({ d: d, baseDamage: dDmg, tickCount: tickCount });
            if (d.name && dotNames.indexOf(d.name) < 0) dotNames.push(d.name);
        }
        if (!expired) live.push(d);
    }
    ent.dots = live;
    if (total > 0) {
        var legendaryDotMult = (ent.maxHp && typeof legendaryDotDamageMultiplier === 'function')
            ? legendaryDotDamageMultiplier(ent) : 1;
        var dotScale = globalDamageMultiplierForEntity(ent) * legendaryDotMult;
        var dotDealt = applyEnemyHpDamage(ent, total * dotScale, drainHits);
        if (dotDealt > 0 && typeof recordRunDamage === 'function' && ent.maxHp) {
            for (var k = 0; k < dotDamageItems.length; k++) {
                var item = dotDamageItems[k];
                var dItem = item.d;
                var itemRatio = item.baseDamage / total;
                var itemDealt = dotDealt * itemRatio;
                var sourceName = dItem.sourceName;
                var sourceKey = dItem.sourceKey;
                var sourceLevel = dItem.sourceLevel;
                var subType = dItem.subType;
                if (!subType) {
                    if (dItem.sid === 'sgFrostBite' || dItem.sid === 'sgFrost') {
                        subType = STR(8);
                    } else if (dItem.name) {
                        subType = dItem.name;
                    }
                }
                if (!sourceName && dItem.sid) {
                    var sResolved = resolveDotSource(dItem.sid);
                    if (sResolved) {
                        sourceName = sResolved.name;
                        sourceKey = sResolved.key;
                        if (sourceLevel === undefined) sourceLevel = sResolved.level;
                        if (!subType && sResolved.subType) subType = sResolved.subType;
                    }
                }
                if (sourceName) {
                    recordRunDamage(sourceName, itemDealt, sourceKey, sourceLevel, subType);
                } else if (dItem.name) {
                    recordRunDamage(dItem.name, itemDealt, 'dot:' + (dItem.sid || dItem.name), undefined, subType);
                }
            }
        }
        if (dotDealt > 0 && !(ent.maxHp > 0) && window.recordPlayerDamageHit) {
            var lastDotItem = dotDamageItems.length ? dotDamageItems[dotDamageItems.length - 1].d : null;
            var isSelfDot = !!(lastDotItem && lastDotItem.sourceKey && String(lastDotItem.sourceKey).indexOf('skill2:') === 0);
            var dotAttacker = isSelfDot
                ? ((typeof playerSelfDeathName === 'function') ? playerSelfDeathName() : STR(371))
                : ((lastDotItem && lastDotItem.sourceName) ||
                   (typeof FIELD !== 'undefined' && FIELD && FIELD.monster && FIELD.monster.name) ||
                   (typeof TOWER !== 'undefined' && TOWER && TOWER.boss && TOWER.boss.name) ||
                   STR(459));
            var dotSkill = isSelfDot
                ? ((lastDotItem && (lastDotItem.name || lastDotItem.sourceName)) || STR(733))
                : ((lastDotItem && lastDotItem.subType) || (dotNames.length === 1 ? dotNames[0]
                    : STR(474, (dotNames.length ? '（' + dotNames.join('、') + '）' : ''))));
            window.recordPlayerDamageHit(dotAttacker, dotSkill, dotDealt);
        }
        // 單一狀態直接報狀態名（例：「受到中毒」），多個才合併報「持續傷害（流血、燃燒）」
        logEnemyDirectDamage(ent, dotNames.length === 1 ? dotNames[0]
            : STR(474, (dotNames.length ? '（' + dotNames.join('、') + '）' : '')), dotDealt, ent.hp <= 0);
    }
    // 崩解只在狀態結束並補完殘額後爆炸；沒有殘額的到期仍須觸發一次。
    var disintegrate = endedDots.length && ent.maxHp && typeof sgUlt === 'function' && sgUlt('bloodblade', 'disintegrate');
    if (disintegrate && typeof sgDisintegrate === 'function') {
        for (var bi = 0; bi < endedDots.length; bi++) {
            var bloodDot = endedDots[bi];
            if (!skills2StatusRoleHas('bleed', bloodDot.sid) && !skills2StatusRoleHas('poison', bloodDot.sid)) continue;
            sgDisintegrate(ent, bloodDot.sid, bloodDot, bloodDot.dur, disintegrate, dotContext);
        }
    }
    if (total > 0 && ent.hp <= 0) { ent.hp = 0; return true; }
    return false;
}

/* 護盾到期：回收「當初給的量裡還沒被打掉的部分」。
   其他來源（岩甲、聖痕等）另外加上來的護盾若已被吸收，回收量會相應變少——
   與傳奇【聖盾】既有的回收寫法一致（js/legendary.js）。 */
function tickShieldExpiry(ent) {
    if (!ent || !ent.buffs || !ent.buffs.shield) return;
    var sb = ent.buffs.shield;
    if (sb.until > GT) return;
    var remove = Math.min(Math.max(0, ent.shield || 0), Math.max(0, sb.val || 0));
    delete ent.buffs.shield;
    if (remove <= 0) return;
    ent.shield = Math.max(0, (ent.shield || 0) - remove);
    if (ent.shield <= 0) { ent.shieldMax = 0; ent.shieldMaxVersion = SHIELD_MAX_VERSION; }
    if (typeof UI !== 'undefined' && UI.dirty) UI.dirty.battle = true;
}

function globalDamageMultiplierForEntity(ent) {
    var total = ent && ent.globalDmgRed || 0;
    if (ent === FIELD.player && typeof getStats === 'function') {
        var st = getStats();
        total = st.globalDmgRed || 0;
    }
    return globalDamageMultiplier(total);
}

/* ---- 共用攻擊流程 ----
   傷害結算總公式 resolveHit 與控制抵抗判定 resistCtrl → js/formula.js §3 */

/* ---- 攻防組態（pEnt 可帶入戰鬥實體以套用技能增益） ---- */
function playerAtkCfg(pEnt) {
    var st = getStats();
    // 普攻、反擊和持續傷害共用攻擊端。血量跨過神怒門檻時必須立刻重算。
    var wrath = pEnt && (st.passives.godWrath || 0) > 0 && pEnt.hp < st.hp * 0.3;
    var inputs = pEnt && typeof SG_STEP_ATTACKS !== 'undefined' && SG_STEP_ATTACKS &&
        sgStepInputs(SG_STEP_ATTACKS, pEnt);
    var cached = inputs && inputs.basic;
    if (cached && cached.stats === st && cached.wrath === wrath) return { ...cached.base };
    // 敵方菁英【衰弱詛咒】會在我方身上掛 atkDown（js/elite.js）；下限 10%，不會被減到沒有輸出
    var atkMul = Math.max(0.1, 1 + (buffVal(pEnt, 'atkUp') - buffVal(pEnt, 'atkDown')) / 100);
    // 神鑄特效【神怒】：生命低於門檻時，造成的傷害提高
    if (wrath) {
        atkMul *= 1 + st.passives.godWrath / 100;
    }
    var base = {
        atk: st.atk * atkMul, matk: st.matk * atkMul, dmgType: 'both', level: st.level,
        // 新版技能【狂暴之舞】：爆擊率／爆擊傷害增益（sgCritUp／sgCritDmgUp，普攻同樣受惠）
        // 新版技能【嗜血狂怒·狂暴】：爆擊傷害乘算（js/skills2.js，狂怒期間生效）
        critRate: st.critRate + buffVal(pEnt, 'sgCritUp'),
        critDmg: (st.critDmg + buffVal(pEnt, 'critDmgUp') + buffVal(pEnt, 'sgCritDmgUp')) *
            ((typeof skill2RageCritDmgFactor === 'function') ? skill2RageCritDmgFactor() : 1),
        hit: st.hit,
        sunder: st.passives.sunder || 0, pen: effectivePPen(st, pEnt), mPen: effectiveMPen(st, pEnt),
        trueDmgPct: st.passives.trueDmg || 0, elemAtk: st.elemAtk, elemDmgPct: st.elemDmgPct,
        elemDmgUp: (typeof legendaryElementDamageUp === 'function') ? legendaryElementDamageUp(st, pEnt) : st.elemDmgUp,
        globalDmgRed: st.globalDmgRed,
        annihilate: st.passives.annihilate || 0,
        eliteDmg: st.eliteDmg, bossDmg: st.bossDmg, normalDmg: st.normalDmg,
        /* 「你造成的所有傷害提高」的來源由 js/skills2.js skills2AllDamageUpPct 統一加總
          （符文真言／死亡收割者／殺神領域／不屈之誓）；新版技能的 sgAtkCfg 讀同一支。 */
        totalDmgPct: (st.totalDmgPct || 0) + ((typeof skills2AllDamageUpPct === 'function')
            ? skills2AllDamageUpPct(pEnt) : buffVal(pEnt, 'allDmgUp')),
        dmgVsElem: st.dmgVsElem,
        isPlayer: true
    };
    if (!inputs) return base;
    inputs.basic = { stats: st, wrath: wrath, base: base };
    return { ...base };
}
function playerDefCfg(pEnt) {
    var st = getStats();
    /* 傳奇【風之壁】：暴風屏障作用中的防禦乘算（判定的唯一入口在 js/skills2.js）。
       乘在 defUp 之後＝與舊技能【鐵壁】的增益相乘，兩者互不覆寫。 */
    var defMul = Math.max(0.1, 1 + (buffVal(pEnt, 'defUp') - buffVal(pEnt, 'defDown')) / 100) *
        ((typeof skill2DefFactor === 'function') ? skill2DefFactor(pEnt) : 1);
    return {
        def: st.def * defMul, mdef: st.mdef * defMul, level: st.level,
        dodge: st.evasion + buffVal(pEnt, 'evasionUp'),
        blockRate: st.blockRate + buffVal(pEnt, 'blockUp'), blockDmgRed: st.blockDmgRed, blockDmgRedCap: st.blockDmgRedCap, blockDmgRedExtra: st.blockDmgRedExtra || 0,
        pRes: st.pRes, mRes: st.mRes, resist: st.resist, ctrlRes: st.resist.ctrl,
        // 韌性：控場持續時間縮短（ccFactor）＋ 控場機率與被爆擊機率折減（resistCtrl／resolveHit 暴擊段）
        ccFactor: (1 - st.tenacity / 100) * (1 - st.ccRed / 100),
        tenacity: st.tenacity,
        dmgRed: (st.passives.sanctuary || 0) + buffVal(pEnt, 'legendaryGuardRed') +
            buffVal(pEnt, 'legendaryLightShieldRed'),
        globalDmgRed: st.globalDmgRed, undying: st.passives.undying || 0,
        invuln: !!pEnt._sgRevival || !!effectActive(pEnt, 'invuln'), // 復甦期間由獨立狀態保護
        /* 超神進化【幻影八方陣】的絕對閃避：與命中率無關的獨立擲骰（formula.js resolveHit
           在命中判定之前先擲一次）。這裡是它唯一的出口，因此野外與高塔一體生效。 */
        absDodge: (typeof buffVal === 'function') ? Math.max(0, buffVal(pEnt, 'sgPhantomDodge')) : 0,
        normalDmgRed: st.normalDmgRed, eliteDmgRed: st.eliteDmgRed, bossDmgRed: st.bossDmgRed, // 敵種傷害抗性 → formula.js §3
        resVsElem: st.resVsElem, // 對屬性敵人抗性（8 轉天賦）→ formula.js §3
        // 新版技能【嗜血反震】：反震傷害乘算（js/skills2.js，狂怒期間生效）
        thornsPct: ((st.passives.thorns || 0) + buffVal(pEnt, 'thornsUp')) *
            ((typeof skill2RageThornsFactor === 'function') ? skill2RageThornsFactor() : 1),
        maxHp: st.hp, isPlayer: true,
        maxHitPct: (typeof rwMaxHitPct === 'function') ? rwMaxHitPct() : 0 // 符文真言：單次受傷上限（js/runeword.js）
    };
}

// 將實際攻防組態投影給屬性提示。條件型減傷各自列出，避免當成所有攻擊都會套用。
function playerCombatRatingProjection(pEnt) {
    if (!pEnt) return null;
    var atk = playerAtkCfg(pEnt);
    var def = playerDefCfg(pEnt);
    var st = getStats();
    var reductions = {};
    var skillMultiplier = typeof skill2DamageTakenMultiplier === 'function'
        ? skill2DamageTakenMultiplier(pEnt, null, false, reductions) : 1;
    var outgoing = typeof legendaryOutgoingDamageMultiplier === 'function'
        ? legendaryOutgoingDamageMultiplier(pEnt, null, atk) : 1;
    var rage = typeof skill2RageDamageMultiplier === 'function' ? skill2RageDamageMultiplier(pEnt) : 1;
    var rock = typeof skill2RockAmpPct === 'function' ? skill2RockAmpPct(pEnt) : 0;
    var blockRate = capValue(def.blockRate || 0, STAT_CAPS.blockRate);
    return {
        atk: atk.atk, matk: atk.matk, critDmg: atk.critDmg,
        totalDmgPct: ((1 + atk.totalDmgPct / 100) * outgoing * rage * (1 + rock / 100) - 1) * 100,
        elemDmgUp: atk.elemDmgUp,
        rageBonus: (rage - 1) * 100,
        rockBonus: rock,
        frenzySkillBonus: typeof skill2FrenzySkillDamageMultiplier === 'function'
            ? (skill2FrenzySkillDamageMultiplier(pEnt) - 1) * 100 : 0,
        def: def.def, mdef: def.mdef,
        sanctuaryPool: clamp(def.dmgRed, 0, GODFORGED_SANCTUARY_RED_CAP) / 100,
        guard: buffVal(pEnt, 'legendaryGuardRed') / 100,
        lightShield: buffVal(pEnt, 'legendaryLightShieldRed') / 100,
        skillMultiplier: skillMultiplier,
        reductions: reductions,
        fortify: typeof legendaryIncomingDamageMultiplier === 'function' ? 1 - legendaryIncomingDamageMultiplier(pEnt) : 0,
        deferHitPct: typeof legendaryValue === 'function' ? legendaryValue(st, 'softenBlow') : 0,
        manaShield: typeof skills2ManaShieldResult === 'function' ? skills2ManaShieldResult(pEnt, 1, true).damage : 0,
        rangedReduction: typeof skill2WaterPrisonRangedReduction === 'function'
            ? skill2WaterPrisonRangedReduction(pEnt) : 0,
        invuln: def.invuln,
        blockRate: blockRate,
        absDodge: def.absDodge,
        block: blockRate > 0
            ? Math.min(100, blockDmgReduction(def.blockDmgRed, def.blockDmgRedCap) + def.blockDmgRedExtra) / 100 : 0,
        maxHitPct: def.maxHitPct,
        baseAtk: st.atk, baseMatk: st.matk, baseDef: st.def, baseMdef: st.mdef
    };
}
var ENEMY_FRENZY_DELAY_SEC = 10;
var ENEMY_FRENZY_INTERVAL_SEC = 1;
var ENEMY_FRENZY_STEP_PCT = 1;
var ENEMY_FRENZY_FAST_COUNT_THRESHOLD = 30;
var ENEMY_FRENZY_FAST_MULTIPLIER = 2;
// game_parameters 的百分比以倍率存放，依 Zones 順序套用到地圖識別碼。
var FIELD_FRENZY_NORMAL = {
    desert: 1, Icefield: 1, mist_forest: 1, lava_mountain: 1, swamp: 1,
    thunder_peak: 1, undead_mountains: 1.25, god_battlefield: 1.5, god_chaos: 1.75, god_sanctuary: 2
};
var FIELD_FRENZY_ELITE = {
    desert: 1, Icefield: 1, mist_forest: 1, lava_mountain: 1, swamp: 1,
    thunder_peak: 1.25, undead_mountains: 1.5, god_battlefield: 2, god_chaos: 2.5, god_sanctuary: 3.5
};
var FIELD_FRENZY_BOSS = {
    desert: 1, Icefield: 1, mist_forest: 1, lava_mountain: 1, swamp: 1,
    thunder_peak: 1.5, undead_mountains: 2, god_battlefield: 2.5, god_chaos: 3.5, god_sanctuary: 5
};
/* 只有離玩家這個距離（米，中心距離）以內的敵人才會累積狂暴化；遠處的敵人計時暫停，
   不會因為遲遲沒進入視野就一路增強。走出範圍不歸零，回到範圍內從原本的進度繼續。 */
var ENEMY_FRENZY_RANGE_M = 60;

function enemyFrenzyInRange(m) {
    if (typeof bfPos !== 'function' || typeof bfPlayerPos !== 'function') return true;
    var p = bfPos(m), c = bfPlayerPos();
    if (!p || !c) return true; // 沒有座標的實體（測試替身）維持原行為
    var r = bfMeterPx(ENEMY_FRENZY_RANGE_M), dx = p.x - c.x, dy = p.y - c.y;
    return dx * dx + dy * dy <= r * r;
}

function enemyFrenzyPct(m, now) {
    return m && Number.isFinite(m._frenzyPct) ? m._frenzyPct : 0;
}

function enemyFrenzySpeed(m) {
    if (m.towerBoss) return 1;
    var zone = (typeof G !== 'undefined' && G && G.stage && G.stage.zone) || 'desert';
    var speeds = m.isBoss ? FIELD_FRENZY_BOSS : (m.elite ? FIELD_FRENZY_ELITE : FIELD_FRENZY_NORMAL);
    return Number.isFinite(speeds[zone]) ? speeds[zone] : 1;
}

function tickEnemyFrenzy(enemies, now) {
    var count = 0;
    for (var i = 0; i < enemies.length; i++) {
        var enemy = enemies[i];
        if (fieldCombatReady(enemy) &&
            ((!enemy._encounterKey && !(enemy.sightRange > 0)) || enemy._alerted)) count++;
    }
    var increment = ENEMY_FRENZY_STEP_PCT *
        (count > ENEMY_FRENZY_FAST_COUNT_THRESHOLD ? ENEMY_FRENZY_FAST_MULTIPLIER : 1);
    for (var j = 0; j < enemies.length; j++) {
        var m = enemies[j];
        if (!m || m.hp <= 0 || !Number.isFinite(m._spawnAt)) continue;
        if (m._encounterKey && !m._alerted) continue;
        var frenzyStart = Number.isFinite(m._frenzyStartAt) ? m._frenzyStartAt : m._spawnAt;
        // 範圍外：把起算點順延同樣的時間＝這段期間不計
        var since = Number.isFinite(m._frenzySeenAt) ? m._frenzySeenAt : now;
        m._frenzySeenAt = now;
        if (!enemyFrenzyInRange(m)) {
            m._frenzyStartAt = frenzyStart + Math.max(0, now - since);
            continue;
        }
        var age = Math.max(0, now - frenzyStart - ENEMY_FRENZY_DELAY_SEC);
        var steps = Math.floor(age / ENEMY_FRENZY_INTERVAL_SEC + 1e-9);
        var previous = m._frenzySteps || 0;
        if (steps > previous) {
            m._frenzyPct = enemyFrenzyPct(m, now) + (steps - previous) * increment * enemyFrenzySpeed(m);
            m._frenzySteps = steps;
        }
    }
}

function enemyFrenzyAverage(enemies, now) {
    var total = 0, count = 0;
    for (var i = 0; i < enemies.length; i++) {
        if (!enemies[i] || enemies[i].hp <= 0 || (enemies[i]._encounterKey && !enemies[i]._alerted)) continue;
        total += enemyFrenzyPct(enemies[i], now);
        count++;
    }
    return count ? total / count : 0;
}

function monsterAtkCfg(m, mult) {
    mult = (mult || 1) * (1 + enemyFrenzyPct(m, GT) / 100);
    var ea = m.elemAtk || null;
    if (ea && mult !== 1) { // 狂暴/重擊倍率也要套用到元素傷害
        var scaled = {};
        for (var i = 0; i < ELEMENTS.length; i++) scaled[ELEMENTS[i]] = (ea[ELEMENTS[i]] || 0) * mult;
        ea = scaled;
    }
    var config = {
        /* 新版技能超神【超重力場】的【僵化】（js/skills2.js）：敵人造成的傷害下降。
           掛在攻擊力這一格＝敵人的普攻與技能一體變弱，與【風切】的命中折減同一個位置。 */
        atk: m.atk * mult * (1 - buffVal(m, 'atkDown') / 100) *
            ((typeof skill2EnemyDamageFactor === 'function') ? skill2EnemyDamageFactor(m) : 1) *
            ((typeof eliteAtkFactor === 'function') ? eliteAtkFactor(m) : 1),   // 菁英詞條：狂暴、血祭
        dmgType: m.magic ? 'magic' : 'phys', level: m.level,
        // 敵人爆擊：爆擊率依敵種（普通/菁英/BOSS）、爆傷共用，數值 → formula.js §4 ENEMY_CRIT_*
        critRate: enemyCritRateFor(m), critDmg: ENEMY_CRIT_DMG_PCT,
        /* 新版技能【風切】（真空斬 T3／暴風屏障 T3，js/skills2.js）：命中率折減。
           這裡是全專案「攻擊方命中率」的唯一出口，因此敵人的普攻與技能一體變不準。 */
        hit: (m.hit == null ? MONSTER_DEFAULT_HIT : m.hit) *
            ((typeof skill2WindRendHitFactor === 'function') ? skill2WindRendHitFactor(m) : 1),
        elemAtk: ea, globalDmgRed: m.globalDmgRed || 0,
        isElite: !!m.elite, isBoss: !!m.isBoss, // 攻擊者敵種：供玩家的敵種傷害抗性選值
        attr: ((typeof skill2ForcedAttr === 'function') ? skill2ForcedAttr(m) : '') || m.attr || null // 攻擊者屬性標籤（含石化轉地）
    };
    return typeof demonRealmEnemyAttack === 'function' ? demonRealmEnemyAttack(m, config) : config;
}
function monsterDefCfg(m) {
    var facts = combatTargetFacts(m);
    // 新版技能【破甲擊】sgDefBrk（獨立鍵、可疊層）與舊 defDown 減益加總；下限 0＝防禦最多被剝光、不為負
    var defMul = facts && facts.defMul;
    if (defMul == null) {
        defMul = Math.max(0, 1 - (buffVal(m, 'defDown') + buffVal(m, 'sgDefBrk')) / 100);
        if (facts) facts.defMul = defMul;
    }
    /* 新版技能【寒冰逆轉】（水流彈 T2，js/skills2.js）：屬性標籤強制改為寒冰。
       這裡是全專案「防守方屬性標籤」的唯一出口，因此攻方的「對屬性敵人傷害%」與
       守方的「對屬性敵人抗性%」兩條既有規則會一起認得改寫，不必在各傷害端各補一次。 */
    var forcedAttr = facts && facts.forcedAttr;
    if (forcedAttr == null) {
        forcedAttr = (typeof skill2ForcedAttr === 'function') ? skill2ForcedAttr(m) : '';
        if (facts) facts.forcedAttr = forcedAttr;
    }
    return {
        def: m.def * defMul, mdef: (m.mdef || m.def * 0.75) * defMul, level: m.level, dodge: m.dodge || 0,
        resist: m.resist || {}, ctrlRes: m.ctrlRes || 0, maxHp: m.maxHp,
        isElite: !!m.elite, isBoss: !!m.isBoss, towerBoss: !!m.towerBoss,
        attr: forcedAttr || m.attr || null, globalDmgRed: m.globalDmgRed || 0
    };
}

/* ---- 治療公式 healPlayer → js/formula.js §3 ----
   戰鬥端的回復（吸血／汲取／過關回復／吸魂）皆為非技能來源，一律以 { noShield: true } 呼叫，
   溢出不再轉護盾，因此不需要「溢出轉護盾」的浮動字提示。 */

/* 同一次主普攻的連擊傷害共用一個浮字群組；攻速產生的下一次主普攻會拿到新的群組。
   群組只存在於顯示 class，不改變傷害結算或 Worker FLOAT 欄位。 */
function basicDamageFloatGroupClass(cls, groupId) {
    if (!groupId) return cls;
    return (cls || '') + ' damage-group-' + groupId;
}

/* 冷卻推進與近戰動畫共用實際攻速倍率。 */
function playerBasicAttackRate(p, st) {
    return slowFactor(p) * (1 + buffVal(p, 'aspdUp') / 100) *
        (typeof legendaryAttackSpeedMultiplier === 'function' ? legendaryAttackSpeedMultiplier(p, st) : 1) *
        (typeof skill2AspdFactor === 'function' ? skill2AspdFactor(p) : 1);
}

// 完整的一次玩家普攻（含連擊/暈眩/減速/吸血/吸魔/暗影汲取）
// 可選末參 opts（不影響既有呼叫、回傳值不變）——
//   noProc：不再觸發連擊/連擊數等後續追加攻擊（引動攻擊防遞迴用）；
//   damageGroupId：沿用主普攻的連擊傷害浮字群組。
function doPlayerAttack(pEnt, mEnt, floatSel, depth, opts) {
    var st = getStats();
    var damageGroupId = (opts && opts.damageGroupId) ||
        (!depth ? 'basic-' + (++BASIC_DAMAGE_FLOAT_GROUP_SEQ) : '');
    var aCfg = playerAtkCfg(pEnt);
    // 新版技能【虛弱】：流血中的敵人受到的傷害提高（js/skills2.js；普攻端）
    if (typeof skill2VulnACfg === 'function') aCfg = skill2VulnACfg(aCfg, mEnt);
    /* 新版技能超神【殺神降臨】：狂怒期間的普攻傷害加成（js/skills2.js）。
       只掛在這裡——playerAtkCfg 同時服務反擊與新版技能，掛在那裡會變成「所有傷害」。 */
    if (typeof skill2RageBasicAtkACfg === 'function') aCfg = skill2RageBasicAtkACfg(aCfg);
    /* 近戰斬擊沒有飛行時間；追加連擊只錯開受擊與浮字，不重播角色動作。
       dur 傳遞本次實際攻速週期，讓完整揮擊能在下一次普攻前播完。 */
    var atkWaveDelayMs = (opts && opts.vfxDelayMs > 0) ? opts.vfxDelayMs : 0;
    var atkHitDelayMs = atkWaveDelayMs;
    var atkDuration = 1 / Math.max(0.01, st.aspd * playerBasicAttackRate(pEnt, st));
    var feastVfx = opts && opts.feastVfx;
    if (feastVfx && !depth) {
        sgEmitVfx('bloodrage', [mEnt], floatSel, { fxKind: 'burst', variant: 'bloodfeast',
            area: feastVfx.area, vfxRoles: { attack: feastVfx.roles.attack }, travelMs: [0] });
    }
    if (typeof playCombatVfx === 'function' && (!feastVfx || !depth)) {
        playCombatVfx({
            fxKind: 'slash', variant: depth ? 'melee-extra' : 'melee', cat: 'basic', elem: null,
            glyph: '⚔️', color: '#e6ddc8',
            targets: [enemyEventFloatTarget(mEnt, floatSel)],
            travelMs: [0], delayMs: atkWaveDelayMs, dur: atkDuration, count: 1,
            vfx: feastVfx ? { attack: vfxCombatRoles('basicAttack').attack } : vfxCombatRoles(depth ? 'basicAttackExtra' : 'basicAttack')
        });
    }
    var res = resolveHit(pEnt, mEnt, aCfg, monsterDefCfg(mEnt));
    if (feastVfx && !res.miss && res.dmg > 0) {
        sgEmitVfx('bloodrage', [mEnt], floatSel, { fxKind: 'impact', variant: 'bloodfeast-hit',
            vfxRoles: { hit: feastVfx.roles.hit }, preserveDeadTargets: true, travelMs: [0], delayMs: atkHitDelayMs });
    }
    var mName = mEnt.name || STR(475);
    var logMsg = (depth ? '' : STR(476, mName));
    var playerFloatSel = playerEventFloatTarget(floatSel);
    if (res.miss) {
        floatEnemyEvent(mEnt, floatSel, 'MISS', 'miss enemy-dodge', undefined, atkHitDelayMs);
        logMsg += (depth ? STR(477) : STR(478));
    } else {
        var dmgStr = fmt(res.dmg);
        if (res.crit) dmgStr = STR(9, dmgStr);
        if (res.blocked) dmgStr = STR(10, dmgStr);
        floatEnemyEvent(mEnt, floatSel, dmgStr,
            basicDamageFloatGroupClass(combatDamageFloatClass('enemy-attack', res), damageGroupId),
            res.dmg, atkHitDelayMs);
        trackDps(res.dmg);
        recordRunDamage(STR(479), res.dmg);
        logMsg += STR(482, (res.crit ? STR(480) + ' ' : STR(481) + ' ') + fmt(res.dmg));
        if (res.blocked) logMsg += STR(483);
        if (res.procs.length) logMsg += '<span class="log-hl-good">［' + res.procs.join('・') + '］</span>';
        if (res.thorns) logMsg += STR(484, fmt(res.thorns));
        // 屬性汲取已在 resolveHit 統一結算，這裡只處理暗影等自帶治療。
        var healAmt = res.heal || 0;
        if (healAmt > 0) {
            healPlayer(pEnt, healAmt, st, { noShield: true });
            floatText(playerFloatSel, '+' + fmt(Math.round(healAmt)), 'heal', Math.round(healAmt));
            logMsg += STR(485, fmt(healAmt));
        }
        // 大地元素特效【岩甲】：附加的地屬性傷害有機率轉為護盾（resolveHit 只回報數值，實際給盾在這裡）
        if (res.shield > 0) {
            var shieldGain = grantShield(pEnt, res.shield, st);
            if (shieldGain > 0) floatText(playerFloatSel, '🛡️+' + fmt(Math.round(shieldGain)), 'shield');
        }
        // 被動：暈眩 / 減速
        if (!res.killed) {
            if ((st.passives.stun || 0) > 0 && !isBossControlImmune(mEnt) && chance(st.passives.stun) && !resistCtrl(monsterDefCfg(mEnt))) {
                if (applyEffect(mEnt, 'stun', 1) && ccLockOn(mEnt, 'act')) logMsg += STR(486); // 控場遞減歸零（只剩狀態、沒有控場效果）時不誤報
            }
            if ((st.passives.slowHit || 0) > 0 && !isBossControlImmune(mEnt) && chance(st.passives.slowHit) && !resistCtrl(monsterDefCfg(mEnt))) {
                applyEffect(mEnt, 'slow', 3);
                logMsg += STR(487);
            }
            // 神鑄特效【天罰】：機率降下神雷，造成物理攻擊倍數的真實傷害（無視防禦）
            if ((st.passives.smite || 0) > 0 && chance(st.passives.smite)) {
                var smiteDmg = Math.max(1, Math.round(st.atk * 2.5));
                smiteDmg = applyEnemyHpDamage(mEnt, smiteDmg);
                trackDps(smiteDmg);
                recordRunDamage(STR(11), smiteDmg);
                // 天罰特效：劍氣命中那一刻，一道神雷從天頂劈在目標身上
                if (typeof playCombatVfx === 'function') {
                    playCombatVfx({
                        fxKind: 'rain', variant: 'smite', elem: 'lightning', cat: 'basic',
                        glyph: '⚡', color: '#f2b705',
                        targets: [enemyEventFloatTarget(mEnt, floatSel)],
                        travelMs: [0], delayMs: atkHitDelayMs, dur: 0.4, count: 1,
                        vfx: vfxCombatRoles('smite')
                    });
                }
                floatEnemyEvent(mEnt, floatSel, fmt(smiteDmg), 'crit enemy-attack', smiteDmg, atkHitDelayMs + 90);
                logMsg += STR(488, fmt(smiteDmg));
                if (mEnt.hp <= 0) { mEnt.hp = 0; res.killed = true; res.dmg += smiteDmg; }
            }
        }
    }
    // 連擊（僅一層）；補刀擊殺必須回報給呼叫端（opts.noProc：引動攻擊不再觸發追加攻擊）
    // 追加斬擊的受擊效果以固定間隔錯開（vfxDelayMs）；
    // 顯示層只保留主普攻的玩家動作，這裡的每段傷害則回到同一個累加浮字。
    var atkWaveStepMs = 130;
    if (!res.killed && !depth && !(opts && opts.noProc) && (st.passives.doubleHit || 0) > 0 && chance(st.passives.doubleHit)) {
        var res2 = doPlayerAttack(pEnt, mEnt, floatSel, 1, {
            vfxDelayMs: atkWaveDelayMs + atkWaveStepMs, damageGroupId: damageGroupId, feastVfx: feastVfx
        });
        logMsg += ' ' + STR(489, res2.logText);
        if (res2 && res2.killed) { res.killed = true; res.dmg += res2.dmg; }
    }
    // 連擊數（暴擊率破 100% 衍生）：主攻擊命中後追加整段普攻；僅主攻擊（depth 0）觸發，遞迴帶深度避免再觸連擊/連擊被動
    // 新版技能【狂化連殺】：狂怒期間基礎連擊數加成＋期間擊殺累積（js/skills2.js）
    if (!depth && !(opts && opts.noProc) && !res.miss && !res.killed) {
        var comboBonus = (typeof skill2ComboBonus === 'function') ? skill2ComboBonus() : 0;
        var comboN = rollComboHits(comboBonus > 0 ? { comboHits: (st.comboHits || 0) + comboBonus } : st);
        for (var cbi = 0; cbi < comboN && !res.killed; cbi++) {
            var resc = doPlayerAttack(pEnt, mEnt, floatSel, 1, {
                vfxDelayMs: atkWaveDelayMs + atkWaveStepMs * (cbi + 1), damageGroupId: damageGroupId, feastVfx: feastVfx
            });
            if (resc) { res.dmg += resc.dmg; if (resc.killed) res.killed = true; }
        }
        if (comboN > 0) logMsg += ' ' + STR(490, comboN);
    }
    // 普攻命中觸發（僅主攻擊 depth 0 分發；追加攻擊遞迴不重複觸發）
    if (!depth) {
        if (typeof legendaryOnBasicAttack === 'function') {
            var legendaryBasic = legendaryOnBasicAttack(pEnt, mEnt, res, floatSel, st);
            if (legendaryBasic) {
                res.dmg += legendaryBasic.dmg || 0;
                if (legendaryBasic.killed) res.killed = true;
                logMsg += ' ' + STR(491, fmt(legendaryBasic.dmg || 0));
            }
        }
        // 符文真言：普攻擴散、命中／暴擊觸發（js/runeword.js）；與傳奇特效同一條邊界，追加攻擊不重複觸發
        if (typeof rwOnBasicAttack === 'function') {
            var rwBasic = rwOnBasicAttack(pEnt, mEnt, res, floatSel, st);
            if (rwBasic) {
                res.dmg += rwBasic.dmg || 0;
                if (rwBasic.killed) res.killed = true;
                if (rwBasic.dmg > 0) logMsg += ' ' + STR(492, fmt(rwBasic.dmg));
            }
        }
        /* 新版技能超神【火神降臨】（火狩，js/skills2.js）：普攻同時射出數顆火狩星環。
           掛在 depth 0 段＝只有主攻擊會附加，追加攻擊（連擊／連擊數）不重複觸發，
           與【傳奇特效追加】同一條邊界。
           星環是飛行投射物，傷害要等抵達才結算，因此**不計入這一次普攻的傷害合計**
           （回傳的是射出幾顆，不是傷害）——併進去會變成「還沒命中就先記帳」。 */
        if (typeof skills2OnBasicAttack === 'function') {
            var sgOrbs = skills2OnBasicAttack(pEnt, mEnt, floatSel, st);
            if (sgOrbs > 0) {
                logMsg += ' ' + STR(493, sgOrbs);
            }
        }
    }
    res.logText = logMsg;
    if (!depth) {
        blog('⚔️ ' + logMsg, 'log-player-attack', 'combat');
    }
    return res;
}

// 怪物攻擊玩家
var THORN_FLOAT_MAP = { 'pv-float': 'mv-float', 'tp-float': 'tb-float' };
/* 敵方魔法投射物的畫面飛行時間。反傷／反擊必須在同一個命中時刻結算，
   否則反傷可能先殺死尚未把子彈送出去的敵人。 */
var ENEMY_PROJECTILE_HIT_DELAY_SEC = 0.26;
var DEFERRED_ENEMY_RETALIATIONS = [];

/* 這一隻敵人的攻擊是不是遠程（投射物飛行、反傷延後結算）。
   看射程不看 magic：魔法型只代表傷害類型，射程 6 米的魔法怪照樣是近身出手。
   → js/battlefield.js bfEnemyIsRanged（未載入時退回舊規則：魔法系＝遠程）。 */
function enemyAttackIsRanged(ent) {
    if (!ent) return false;
    if (typeof bfEnemyIsRanged === 'function') return bfEnemyIsRanged(ent);
    return !!ent.magic;
}

function enemyAttackProjectileTravelMs(ent) {
    return enemyAttackIsRanged(ent) ? Math.round(ENEMY_PROJECTILE_HIT_DELAY_SEC * 1000) : 0;
}

function enemyAttackRetaliationDelaySec(ent) {
    return enemyAttackProjectileTravelMs(ent) / 1000;
}

/* 敵人出手的來源不能再靠 Canvas 從下一張快照反推：反傷可能在同一個 tick
   把敵人殺掉，下一張快照只剩 dying 狀態。野外使用敵人的穩定 floatSel；
   高塔的目標是 tp-float，每隻首領也有自己的 floatSel。 */
function enemyAttackSourceId(ent, floatSel) {
    if (ent && ent.floatSel) return ent.floatSel;
    if (ent && ent.towerBoss) return 'tb-float';
    return (floatSel && floatSel.indexOf('mv-float-') === 0) ? floatSel : null;
}

function settleEnemyAttackRetaliation(event) {
    if (!event || !event.attacker || !event.target || !event.result) return;
    var attacker = event.attacker;
    var result = event.result;

    /* resolveHit 已先算好反震數值；只有延後事件才在這裡真正扣敵人生命，
       並補上原本由 resolveHit 觸發的「敵人受傷」掛點。 */
    if (!event.thornsApplied && result.thorns > 0) {
        var drainThorns = attacker.hp > 0 && !(typeof gmHpLockActive === 'function' && gmHpLockActive(attacker));
        if (!(typeof gmHpLockActive === 'function' && gmHpLockActive(attacker))) {
            attacker.hp = Math.max(gmHpFloor(attacker), attacker.hp - result.thorns);
        }
        if (drainThorns && event.defCfg && event.defCfg.isPlayer) {
            playerDrainOnDamage(attacker, result.thorns, event.target);
        }
        if (event.defCfg && event.defCfg.isPlayer && typeof skills2OnEnemyDamaged === 'function') {
            skills2OnEnemyDamaged(attacker, result.thorns);
        }
        event.thornsApplied = true;
    }

    /* 順序與同步攻擊完全一致：傳奇先，Skills2 後。這些入口包含魔法反震、
       格擋反射、岩甲尖刺、生命反射之盾與受擊反擊等效果。 */
    if (typeof legendaryOnPlayerDamaged === 'function') {
        legendaryOnPlayerDamaged(attacker, event.target, event.hpDamage, event.blocked, result, event.floatSel);
    }
    if (typeof skills2OnPlayerDamaged === 'function') {
        skills2OnPlayerDamaged(attacker, event.target, event.hpDamage, event.blocked, result, event.floatSel);
    }
    if (result.thorns) {
        floatEnemyEvent(attacker, THORN_FLOAT_MAP[event.floatSel] || event.floatSel,
            STR(494, fmt(result.thorns)), 'defend');
    }

    /* 延後反傷把敵人殺掉時，補走原本 fieldMonsterAttack／towerTick 的死亡出口。
       這不會改變攻擊已經發出的事實，只把死亡移到投射物命中之後。 */
    if (attacker.hp <= 0) {
        if (typeof FIELD !== 'undefined' && FIELD && FIELD.player === event.target &&
            typeof fieldEnemyList === 'function' && fieldEnemyList().indexOf(attacker) >= 0 &&
            typeof onFieldKill === 'function') {
            onFieldKill(attacker);
        } else if (typeof TOWER !== 'undefined' && TOWER && TOWER.player === event.target &&
            attacker.towerBoss && typeof towerCheckBossDeaths === 'function') {
            towerCheckBossDeaths();
        }
    }
}

function queueEnemyAttackRetaliation(mEnt, pEnt, floatSel, res, hpDamage, blocked, dCfg, delaySec) {
    DEFERRED_ENEMY_RETALIATIONS.push({
        at: GT + delaySec,
        attacker: mEnt,
        target: pEnt,
        floatSel: floatSel,
        result: res,
        hpDamage: hpDamage,
        blocked: blocked,
        defCfg: dCfg,
        thornsApplied: false
    });
}

function tickDeferredEnemyAttackRetaliations() {
    if (!DEFERRED_ENEMY_RETALIATIONS.length) return;
    var pending = DEFERRED_ENEMY_RETALIATIONS;
    DEFERRED_ENEMY_RETALIATIONS = [];
    for (var i = 0; i < pending.length; i++) {
        var event = pending[i];
        if (!event) continue;
        if (event.at > GT) {
            DEFERRED_ENEMY_RETALIATIONS.push(event);
            continue;
        }
        settleEnemyAttackRetaliation(event);
    }
}

function doMonsterAttack(mEnt, pEnt, floatSel, mult, skillName) {
    if (pEnt && pEnt._legendaryDoll && typeof legendaryMonsterAttackDoll === 'function') {
        return legendaryMonsterAttackDoll(mEnt, pEnt, floatSel, mult, skillName);
    }
    var dCfg = playerDefCfg(pEnt);
    var retaliationDelaySec = enemyAttackRetaliationDelaySec(mEnt);
    if (retaliationDelaySec > 0) dCfg.deferThorns = true;
    var res = resolveHit(mEnt, pEnt, monsterAtkCfg(mEnt, mult), dCfg);
    if (pEnt && Array.isArray(pEnt.dots) && mEnt && mEnt.name) {
        for (var pdi = 0; pdi < pEnt.dots.length; pdi++) {
            if (pEnt.dots[pdi] && !pEnt.dots[pdi].sourceName) {
                pEnt.dots[pdi].sourceName = mEnt.name;
                pEnt.dots[pdi].sourceKey = pEnt.dots[pdi].sourceKey || 'enemy';
            }
        }
    }
    var skillLabel = skillName ? ' ' + STR(495, skillName) : '';
    var logMsg = (mEnt.name || STR(475)) + skillLabel + (mult && mult > 1 ? ' ' + STR(496) : ' ' + STR(497));
    var playerFloatSel = playerEventFloatTarget(floatSel);
    var enemyVfxElem = (mEnt && mEnt.attr && typeof ELEM_INFO !== 'undefined' && ELEM_INFO[mEnt.attr])
        ? mEnt.attr : null;
    /* 攻擊視覺要在 resolveHit 後、反傷結算前送出。即使這一擊會同步反傷
       秒殺敵人，顯示層仍有足夠資料建立近戰攻擊或遠程子彈。魔法攻擊的
       travelMs 與 DEFERRED_ENEMY_RETALIATIONS 共用同一個 260ms 時序。 */
    if (typeof playCombatVfx === 'function') {
        var enemyTravelMs = enemyAttackProjectileTravelMs(mEnt);
        var enemyRanged = enemyTravelMs > 0;
        playCombatVfx({
            fxKind: 'enemy-attack',
            variant: enemyRanged ? 'enemy-projectile' : 'enemy-melee',
            elem: enemyVfxElem, cat: 'enemy',
            glyph: enemyRanged ? '✦' : '💢',
            color: enemyVfxElem ? ELEM_INFO[enemyVfxElem].color
                : (enemyRanged ? '#c084fc' : '#ff6b6b'),
            sourceId: enemyAttackSourceId(mEnt, floatSel),
            targets: [playerFloatSel],
            travelMs: enemyTravelMs > 0 ? [enemyTravelMs] : null,
            dur: enemyTravelMs > 0 ? enemyTravelMs / 1000 : 0.35,
            count: 1,
            hit: !res.invuln && !res.miss,
            vfx: vfxEnemyRoles(enemyRanged, enemyVfxElem)
        });
    }
    var hpDamage = 0;
    if (res.invuln) {
        floatPlayerEvent(playerFloatSel, STR(498), 'defend');
        logMsg += STR(499);
    } else if (res.miss) {
        floatPlayerEvent(playerFloatSel, STR(500), 'dodge defend');
        logMsg += STR(501);
    } else {
        // 敵人爆擊（res.crit，敵種爆擊率 × (1-玩家韌性)）與重擊/狂暴倍率（mult>1）共用爆擊樣式；
        // 但只有 res.crit 是真正的爆擊，才標「爆擊」字樣。
        var isCrit = !!res.crit || !!(mult && mult > 1);
        /* 我方被扣血一律帶負號：畫面上同一時間還有吸血、吸魔、護盾吸收等
           好幾個數字，沒有正負號分不出哪個是在扣血。 */
        var dmgStr = '-' + fmt(res.dmg);
        if (res.crit) dmgStr = STR(9, dmgStr);
        floatText(playerFloatSel, dmgStr, isCrit ? 'crit' : 'mdmg');
        if (res.blocked) floatPlayerEvent(playerFloatSel, STR(502), 'defend');
        hpDamage = Math.max(0, res.dmg - (res.absorbed || 0));
        if (res.dmg > 0 && window.recordPlayerDamageHit) {
            window.recordPlayerDamageHit((mEnt && mEnt.name) || STR(475), skillName || STR(479), res.dmg);
        }
        logMsg += STR(482, (res.crit ? STR(503) + ' ' : STR(481) + ' ') + fmt(res.dmg) + (mEnt.magic ? ' ' + STR(12) : ''));
        if (res.blocked) logMsg += STR(505);
        /* 護盾吸收量只寫進戰鬥紀錄，不再飄字（2026-09-21 使用者要求）。 */
        if (res.absorbed) {
            logMsg += STR(506, fmt(hpDamage), fmt(res.absorbed));
        }
        // 新版技能【魔法盾】（大地守護 T5）：改由法力承擔的那一段（→ formula.js resolveHit）
        if (res.manaShield > 0) {
            floatPlayerEvent(playerFloatSel, STR(507, fmt(res.manaShield)), 'shield');
            logMsg += STR(508, fmt(res.manaShield));
        }
        if (res.procs.length) {
            res.procs.forEach(function (proc) {
                floatPlayerEvent(playerFloatSel, proc + '!', proc === '不朽' ? 'buff' : 'debuff');
            });
            logMsg += '<span class="log-hl-bad">［' + res.procs.join('・') + '］</span>';
        }
    }
    // 菁英詞條（嗜血吸血、擊飛）：打中之後的反應 → js/elite.js
    if (mEnt && mEnt.affixes && typeof eliteOnAttackHit === 'function') eliteOnAttackHit(mEnt, pEnt, res, hpDamage);
    var retaliationQueued = retaliationDelaySec > 0 && !res.miss && !res.invuln;
    if (retaliationQueued) {
        queueEnemyAttackRetaliation(mEnt, pEnt, floatSel, res, hpDamage, !!res.blocked, dCfg, retaliationDelaySec);
    } else {
        settleEnemyAttackRetaliation({
            attacker: mEnt, target: pEnt, floatSel: floatSel, result: res,
            hpDamage: hpDamage, blocked: !!res.blocked, defCfg: dCfg,
            thornsApplied: true
        });
    }
    if (res.thorns) logMsg += STR(509, fmt(res.thorns));
    var cls = 'log-enemy-damage';
    if (mult && mult > 1) { cls = 'log-enemy-skill'; }
    if (skillName) { cls = 'log-enemy-skill'; }
    var hasDebuff = res.procs && res.procs.length > 0;
    if (hasDebuff) { cls = 'log-enemy-buff'; }
    var logCat = mEnt && mEnt.isBoss ? 'boss' : 'combat';
    blog('🛡️ ' + logMsg, cls, logCat);
    return res;
}

// 執行一次野外敵人攻擊。新波生成時也會走這個入口，讓首次攻擊不必等下一個 tick。
function fieldMonsterAttack(m, p) {
    if (m && m._demonAltar) return false;
    if (!m || m.hp <= 0 || ccActionLocked(m)) return false;
    // 菁英詞條施法／衝鋒中：站著不普攻（js/elite.js eliteLocked）
    if (typeof eliteLocked === 'function' && eliteLocked(m)) return false;
    /* 打不到就不打。座標制改版前這裡沒有任何距離判定——站在戰場最遠端的敵人
       照樣打得到玩家，畫面上就是隔空互毆。魔法系是遠程，其餘要貼到近戰距離。 */
    if (typeof bfInAttackRange === 'function' && !bfInAttackRange(m)) return false;
    var attackTarget = (typeof legendaryChooseEnemyAttackTarget === 'function')
        ? legendaryChooseEnemyAttackTarget(p) : p;
    doMonsterAttack(m, attackTarget, 'pv-float');
    m.atkCd += (1 / m.aspd);
    if (p.hp <= 0) { onPlayerFieldDeath(); return true; }
    if (m.hp <= 0) onFieldKill(m); // 反震擊殺
    return false;
}

function trackDps(dmg) {
    /* 同一個遊戲時刻的傷害併成一筆：連鎖類技能每步上千次命中，逐筆 push 再逐筆 shift，
       視窗會長到數萬筆、每次 shift 都是 O(n)（實測占天地雷鎖陣單步成本約 16%）。
       currentDps 只加總視窗內的傷害，併筆不改變總和（僅浮點加總次序不同）。 */
    var win = FIELD.dpsWindow, last = win.length ? win[win.length - 1] : null;
    if (last && last[0] === GT) last[1] += dmg;
    else win.push([GT, dmg]);
    while (win.length && win[0][0] < GT - 10) win.shift();
}
function currentDps() {
    var sum = 0;
    for (var i = 0; i < FIELD.dpsWindow.length; i++) sum += FIELD.dpsWindow[i][1];
    var span = Math.min(10, Math.max(1, GT - (G._startGT || 0)));
    return sum / Math.min(10, span);
}

// Combat anomaly diagnostics: only log when two or more enemies die in one field tick.
function combatDebugFieldSnapshot(enemies) {
    var entries = [];
    for (var i = 0; i < (enemies || []).length; i++) {
        var ent = enemies[i];
        if (ent && ent.hp > 0) entries.push({ ent: ent, hp: ent.hp, damageHp: ent.hp });
    }
    return { entries: entries, reported: false };
}
function combatDebugAuditFieldDeaths(snapshot, phase) {
    if (!snapshot || snapshot.reported || typeof blog !== 'function') return;
    var dead = [];
    for (var i = 0; i < snapshot.entries.length; i++) {
        var item = snapshot.entries[i];
        if (item.ent && item.hp > 0 && item.ent.hp <= 0) {
            dead.push((item.ent.name || 'enemy') + ' ' + fmt(item.hp) + '->0');
        }
    }
    if (dead.length < 2) return;
    snapshot.reported = true;
    var stage = G && G.stage ? G.stage.current : '?';
    var alive = liveFieldEnemies().length;
    blog('DEBUG: stage ' + stage + ', same tick phase [' + phase + '] killed ' + dead.length +
        ' enemies: ' + dead.join(', ') + '; alive=' + alive, 'info', 'combat');
}
/* ---- 野外主迴圈 ---- */
function fieldTick(dt) {
    if (typeof demonRealmPortalTick === 'function') demonRealmPortalTick();
    if (G.tower.active) return; // 高塔戰鬥期間野外暫停
    // 確認入侵結算已恢復野外快照，等揭幕後才恢復舊敵行動及出怪。
    if (FIELD._demonRealmExitCd > 0) {
        FIELD._demonRealmExitCd = Math.max(0, FIELD._demonRealmExitCd - dt);
        if (!FIELD._demonRealmExitCd) UI.dirty.battle = true;
        return;
    }
    var invasion = typeof demonRealmRun === 'function' ? demonRealmRun() : null;
    if (invasion && !demonRealmUntilNextWave(invasion, dt)) return;
    if (!invasion && typeof demonRealmActive === 'function' && demonRealmActive()) return;
    var invasionNight = invasion && invasion.nightUntil > invasion.elapsed;
    tickEnemyFrenzy(fieldEnemyList(), GT);
    var st = getStats();
    if (!FIELD.player) initFieldPlayer();
    var p = FIELD.player;

    // 天地共生是同一場戰鬥中的五秒演出：保留敵人與關卡，暫停雙方行動。
    if (p._sgRevival && p._sgRevival.mode === 'earthguard') {
        tickSkillCds(p, dt);
        sgTickEarthguardRevival(p);
        UI.dirty.battle = true;
        return;
    }
    tickDeferredEnemyAttackRetaliations();

    // 死亡復活
    if (FIELD.reviveCd > 0) {
        // 死亡期間技能仍在走冷卻；否則 UI 以 GT 顯示的倒數會在下一份快照回到死亡瞬間的舊值。
        tickSkillCds(p, dt);
        tickFieldDeathDespawn(dt);   // 陣亡定格中的敵人：時間到就整批淡出
        // 死亡動作播完才開始復活倒數；播完當步剩下的時間算進倒數，不吃掉
        if (FIELD.dieCd > 0) {
            FIELD.dieCd -= dt;
            if (FIELD.dieCd > 0) { UI.dirty.battle = true; return; }
            dt = -FIELD.dieCd;
            FIELD.dieCd = 0;
        }
        FIELD.reviveCd -= dt;
        if (FIELD.reviveCd <= 0) {
            p.hp = st.hp; p.mp = st.mp; p.shield = 0; p.shieldMax = 0; p.shieldMaxVersion = SHIELD_MAX_VERSION;
            cleanse(p);
            blog(STR(510), 'info');
            FIELD.riseCd = REVIVE_RISE_SEC;   // 倒數結束才起身；起身播完才恢復戰鬥
            if (!(FIELD.riseCd > 0)) grantPlayerReviveProtection(p);
            UI.dirty.battle = true;
        }
        return;
    }
    // 起身動作：角色站起來之前不戰鬥、不移動（顯示層同步播起身）
    if (FIELD.riseCd > 0) {
        tickSkillCds(p, dt);
        tickFieldDeathDespawn(dt);
        FIELD.riseCd -= dt;
        if (FIELD.riseCd <= 0) grantPlayerReviveProtection(p);
        UI.dirty.battle = true;
        return;
    }

    /* 回復：每秒生命回復（基礎 BASE_HP_REGEN 定值 + 生命恢復屬性；formula.js §3）+ 再生增益；法力恢復；技能冷卻
       兩者都走 formula.js 的入帳收斂點（healPlayer／gainPlayerMana）：夾在上限的行為與
       改版前完全相同（noShield ＝ 溢出不轉護盾），差別只在**溢出量**現在有地方可以接——
       大地守護的傳奇【生命滋養】【魔力滋養】與超神【光耀之堂】就吃這一份。 */
    var hot = buffVal(p, 'hot');
    healPlayer(p, (playerHpRegenPerSec(st) + st.hp * hot / 100) * dt, st, { noShield: true });
    gainPlayerMana(p, playerMpRegenPerSec(st) * dt, st);
    tickSkillCds(p, dt);

    /* 普攻冷卻：每個 tick 都要走完，而且只夾在 0（＝ready），不累積負數欠債。
       ⚠️ 這一段必須留在「場上沒有可交戰敵人就 return」與「施放技能中」兩道閘門之**前**——
       atkCd 是「下一刀什麼時候好」的計時器，不是「現在有沒有人可以打」。
       放在閘門後面的話，整波清空的空窗、新怪還在進場、以及施放硬直那幾秒，
       冷卻會整個停住：玩家在原地站了好幾秒，等敵人終於走進近戰距離，
       還要再等一整個攻擊週期才出得了手＝「轉頭後不會馬上普攻」。
       施放硬直本來就不該影響普攻節奏（見 formula.js SKILL_CAST_LOCK：技能不改動 atkCd）。
       夾在 0 是 2026-08-16「追擊遠方敵人累積負數冷卻」修正的核心，必須保留：
       等待期間只保持 ready，不會在抵達當下連續補攻。
       實際被限制行動時才停止冷卻；玩家的暈眩狀態不影響出手。
          新版技能【狂風斬】同樣是突破上限的攻速乘算（js/skills2.js skill2AspdFactor）。
       ── 例外：**剛好在這一步歸零**時，超過 0 的那一點要留著（最多一步的量），出手後從週期裡扣掉。
          出手只發生在步與步的交界（一步 0.1 秒），整個夾掉的話，週期只要比步長的倍數多一點點
          就得多等一整步：攻速 5（0.2 秒）實測有三分之一的間隔變成 0.3 秒，實際每秒不到 4 下
          （2026-09-22）。上一步就已經是 0 的（等待中）照樣夾在 0，所以欠債最多一步、不會連續補攻。 */
    var playerAttackRate = playerBasicAttackRate(p, st);
    if (!ccActionLocked(p)) {
        var atkCdBefore = p.atkCd;
        var atkCdAfter = atkCdBefore - dt * playerAttackRate;
        p.atkCd = atkCdBefore > 0 ? atkCdAfter : Math.max(0, atkCdAfter);
    }

    // 持續傷害（玩家：中毒 / 詛咒等）
    var playerDotDeath = tickStatuses(p, dt);
    statusTickVfxFlush();
    if (playerDotDeath) { onPlayerFieldDeath(); return; }

    tickFieldDeathClears(dt);
    var arrivedEnemies = tickFieldEnterDelays(dt);   // 進場倒數：走到定位才加入戰鬥
    /* 擊殺後的換目標間隔先作用在「重新選目標」：等待結束前角色保持原地，
       不會先轉向或追到下一隻怪旁邊才停下來等普攻冷卻。技能仍沿用自己的冷卻規則。 */
    var targetSwitchReady = tickTargetSwitchDelay(p, dt);
    /* 我方移動：朝鎖定目標跑，進到近戰距離就停下來打（→ js/battlefield.js）。
       位移一律由模擬層產生，顯示層只負責畫。顯示層若自己讓角色跑，敵人的座標
       卻是模擬層算的，兩邊就會脫節——那正是「我方一動、整群敵人跟著平移」的成因。
       FIELD.playerPos 是 bfPlayerPos() 本人的參照（就地改寫），面板序列化時自然帶到最新值。 */
    if (typeof bfPlayerPos === 'function' && FIELD.playerPos !== bfPlayerPos()) FIELD.playerPos = bfPlayerPos();
    var skillCastTick = (typeof tickSkillCast === 'function') ? tickSkillCast(p, dt) : null;
    var playerMoveDt = dt;
    if (skillCastTick && skillCastTick.casting) playerMoveDt = 0;
    if (skillCastTick && skillCastTick.completed) {
        if (skillCastTick.killed) {
            onFieldDeaths();
            if (!combatFieldEnemies().length) return;
        }
        if (p.hp <= 0) { onPlayerFieldDeath(); return; }
        playerMoveDt = skillCastTick.remainingDt;
    }
    if (FIELD._testMap) {
        // GM 測試場景：被動怪醒來／重生；我方只聽點擊指令（點地面走、點怪走過去打），不自動索敵
        testMapTick();
        if (!p._sgRevival) testMapMovePlayer(p, playerMoveDt);
    } else if (!invasionNight && !p._sgRevival && targetSwitchReady && typeof bfTickPlayer === 'function') {
        bfTickPlayer(fieldEnemyList(), playerMoveDt, p._lockTarget, p);
    }
    /* 逼近與推擠：敵人朝我方走、走到接觸距離就停，同伴之間互相推開。
       這是「要走到面前才打得到」的前提（→ js/battlefield.js 座標制）。
       回傳「本輪剛踏進攻擊距離」的敵人，牠們稍後會先出手（見下方首擊保證）。 */
    // 菁英衝鋒進行中：沿路徑推進位置（模擬層決定座標，顯示層只內插）→ js/elite.js
    if (typeof eliteStepMotion === 'function') eliteStepMotion(fieldEnemyList(), dt);
    var reachedEnemies = (typeof bfTickApproach === 'function')
      ? bfTickApproach(fieldEnemyList(), dt) : [];
    var debugFieldTick = combatDebugFieldSnapshot(fieldEnemyList());

    // 技能排程器（js/skills2.js tickSkill2；tower.js 塔戰 tick 鏡射）——
    // 必須在「出怪」空場早退之「前」執行：整波清空到下一波出怪的間隙 GT 照常前進，若排程器停擺，
    // 場域補跳 while 迴圈會在新一波出怪的第一個 tick 把間隙內漏掉的每跳一次性全灌到新敵人身上（等效免費爆發）。
    if (typeof tickSkillSchedulers === 'function') {
        tickSkillSchedulers(dt, { pEnt: p, getEnemies: combatFieldEnemies, floatSel: 'mv-float', onDeaths: onFieldDeaths });
        combatDebugAuditFieldDeaths(debugFieldTick, 'skill scheduler');
        if (p.hp <= 0) { onPlayerFieldDeath(); return; }
    }
    if (typeof tickLegendaryEffects === 'function') {
        var legendaryTick = tickLegendaryEffects(dt, {
            pEnt: p,
            getEnemies: combatFieldEnemies,
            floatSel: 'mv-float',
            onDeaths: onFieldDeaths
        });
        combatDebugAuditFieldDeaths(debugFieldTick, 'legendary effects');
        if (legendaryTick && legendaryTick.playerKilled) { onPlayerFieldDeath(); return; }
    }

    /* 過關結算：改由「這一關殺滿配額」觸發（見 fieldStageQuota），不再等場上清空——
       波次串流之下場面幾乎不會空，等清空等於永遠不推進。
       GM 演武場（技能測試模式）暫停過關結算：測試擊殺不推進關卡。 */
    if (FIELD._waveClearPending && !FIELD._gmArena) completeFieldWave(st);

    /* 出怪：波次串流。每隔 fieldWaveIntervalFor（共用主參數表）補一波，
       不管上一波清了沒——敵人會愈積愈多，撐不住被打死就退關（設計如此）。
       BOSS 還活著時不補波：BOSS 一關只有一隻，補下去會變成每幾秒多一隻 BOSS。
       新波在本輪繼續往下走，讓敵人能在生成當下完成首次攻擊。
       GM 演武場暫停自然出怪：場上敵人數量完全由 spawn 指令控制。 */
    var spawnedEnemies = null;
    if (!invasion && !FIELD.mapComplete && !hasLiveFieldBoss() && !FIELD._gmArena) {
        FIELD.spawnCd = (typeof FIELD.spawnCd === 'number') ? FIELD.spawnCd - dt : 0;
        if (FIELD.spawnCd <= 0) {
            var added = spawnFieldMonster(true);
            FIELD.spawnCd = fieldWaveIntervalFor();
            if (added && added.length) spawnedEnemies = added;
        }
    }
    if (!invasion) tickFieldEncounters(); // 預置遠方地點，整群死亡後補群；與近身波次計時器無關
    // 自身防禦在敵人生成時便可起手；不等進場、射程或敵方首擊。
    var defensiveTargets = fieldEnemyList().filter(function (m) { return m && m.hp > 0; });
    if (!invasionNight && p.hp > 0 && defensiveTargets.length && !playerActionControlBlocked(p, true) &&
        (typeof skillCastInProgress !== 'function' || !skillCastInProgress(p))) {
        pickAndCastSkill(p, defensiveTargets, 'mv-float', { defensiveOnly: true });
    }
    /* 菁英詞條（js/elite.js）：冷卻、施放、預警、場域與延遲事件。
       放在「場上沒有敵人就返回」之前——菁英死後留下的毒雲、自爆倒數與排好的落雷仍要繼續結算。
       回傳 true＝你在這一輪被打死了。 */
    if (typeof eliteTick === 'function' && eliteTick(dt)) return;
    /* 以下所有戰鬥行為都只認「已經走進畫面」的敵人（→ fieldCombatReady）：
       選目標、範圍展開、持續傷害、敵人出手全部排除進場中的那些。
       新怪不再於生成當輪先出手——牠這時還在螢幕外；改成走到定位當下把
       atkCd 歸零立刻補一擊（見 tickFieldEnterDelays），保證仍不會漏掉首擊。 */
    var enemies = combatFieldEnemies();
    if (!enemies.length) return;

    /* 首擊保證：剛走進攻擊距離（或剛結束進場）的敵人先出手一次，再輪到玩家。
       即使玩家隨後在同一輪把牠秒殺，這一擊也已經完成。
       少了這條，雙方射程相同又是玩家先動，高 DPS 玩家會永遠不吃傷害。 */
    var firstStrikers = (arrivedEnemies || []).concat(reachedEnemies || []);
    if (firstStrikers.length) {
        var struck = [];
        for (var ai = 0; ai < firstStrikers.length; ai++) {
            var fs = firstStrikers[ai];
            if (!fs || fs.hp <= 0 || struck.indexOf(fs) >= 0) continue;
            struck.push(fs);
            if (fieldMonsterAttack(fs, p)) return;
        }
        firstStrikers = struck;
        enemies = combatFieldEnemies();
        if (!enemies.length) return;
    }

    // 持續傷害（怪物：中毒 / 流血 / 燃燒 / 詛咒）
    var dotOut = { killed: false, dmg: 0, crit: false };
    var dotContext = { enemies: enemies, floatSel: 'mv-float', out: dotOut };
    for (var di = 0; di < enemies.length; di++) {
        if (enemies[di].hp <= 0) continue;
        if (tickStatuses(enemies[di], dt, dotContext)) onFieldKill(enemies[di]);
    }
    if (dotOut.killed) onFieldDeaths();
    statusTickVfxFlush();
    combatDebugAuditFieldDeaths(debugFieldTick, 'poison/dots');
    enemies = combatFieldEnemies();
    if (!enemies.length) return;

    // 玩家行動（受減速時依減速比例放慢；時間扭曲等攻速增益加速）
    //（45 新技能共用排程器已上移至「出怪」空場檢查之前，避免波次間隙排程停擺）
    /* 復甦演出期間：普攻與技能一起停。
       倒地時普攻與技能共用同一個行動閘門。 */
    if (!invasionNight && !playerActionControlBlocked(p, true) &&
        (typeof skillCastInProgress !== 'function' || !skillCastInProgress(p))) {
        // GM 測試場景：只打點擊指定的目標（沒有目標就不出手）
        var testTarget = FIELD._testMap ? testMapAttackTarget() : null;
        if (FIELD._testMap) p._lockTarget = testTarget;
        // 技能優先（依裝載順序）
        var sres = (FIELD._testMap && !testTarget) ? null : pickAndCastSkill(p, FIELD._testMap ? [testTarget] : enemies, 'mv-float');
        combatDebugAuditFieldDeaths(debugFieldTick, 'skill cast');
        if (sres && sres.killed) {
            onFieldDeaths();
            enemies = combatFieldEnemies();
            if (!enemies.length) return;
        }
        if (p.hp <= 0) { onPlayerFieldDeath(); return; } // 技能自傷（如血飲術反噬）
        if (targetSwitchReady && p.atkCd <= 0 && (!FIELD._testMap || (testTarget && testTarget.hp > 0))) {
            // 自動普攻與追擊共用 40→100 米搜尋圈，圈內隨機；GM 點擊仍只打指定目標。
            var primary = FIELD._testMap ? testTarget : bfPickPlayerTarget(combatFieldEnemies(), p._lockTarget);
            p._lockTarget = primary;
            /* 普攻是近戰：目標還沒走到面前就不出手，也不進入冷卻——
               等牠走進距離的那一刻立刻補上這一擊。
               （座標制改版前只挑「最近的」而完全不看距離，所以會隔空砍人） */
            var inReach = primary && (typeof bfPlayerCanReach !== 'function' || bfPlayerCanReach(primary));
            if (primary && inReach) {
                p.atkCd += 1 / st.aspd;
                p._lockTarget = primary;
                if (typeof playerAttackHoldStart === 'function') playerAttackHoldStart(p, 1 / st.aspd);   // 揮擊播完才能再跑，不滑步
                // 殺神降臨追加範圍內目標；追加普攻不再遞迴觸發普攻特效。
                var basicTargets = (typeof skill2RageBasicAttackTargets === 'function')
                    ? skill2RageBasicAttackTargets(primary, combatFieldEnemies()) : [primary];
                var feastVfx = (typeof skill2BloodfeastVfx === 'function') ? skill2BloodfeastVfx(primary) : null;
                var res = doPlayerAttack(p, primary, primary.floatSel || 'mv-float', 0, { feastVfx: feastVfx });
                combatDebugAuditFieldDeaths(debugFieldTick, 'basic attack');
                if (res.killed) {
                    applyBasicAttackKillGap(p, playerAttackRate);
                    onFieldDeaths();
                }
                /* 普攻期間也可能把自己打死（新版技能【血飲術】反噬：敵人每次受傷都扣自身生命），
                   與上方技能施放段同樣補判——少了它，0 血玩家會被下一 tick 的基礎回復救回，
                   死亡從未成立（下面的空場提前返回也會跳過怪物攻擊那條唯一的判死路徑）。 */
                if (p.hp <= 0) { onPlayerFieldDeath(); return; }
                if (!combatFieldEnemies().length) return;
                for (var bti = 1; bti < basicTargets.length; bti++) {
                    var extraTarget = basicTargets[bti];
                    if (!extraTarget || extraTarget.hp <= 0) continue;
                    var extraRes = doPlayerAttack(p, extraTarget, extraTarget.floatSel || 'mv-float', 1, {
                        noProc: true, vfxDelayMs: feastVfx ? 0 : 130 * bti, feastVfx: feastVfx
                    });
                    if (extraRes) {
                        res.dmg += extraRes.dmg || 0;
                        if (extraRes.killed) res.killed = true;
                    }
                }
                if (res.killed) onFieldDeaths();
                if (p.hp <= 0) { onPlayerFieldDeath(); return; }
            }
        }
    }
    // 怪物攻擊
    enemies = combatFieldEnemies();
    for (var mi = 0; mi < enemies.length; mi++) {
        var m = enemies[mi];
        /* 本輪剛抵達的敵人已經在上面出過手，不要用同一個 dt 再算一次
           （高攻速敵人會同輪連攻兩下）。本輪剛「生成」的還在進場，
           combatFieldEnemies 已經篩掉，這裡一併防呆。 */
        if (firstStrikers.length && firstStrikers.indexOf(m) >= 0) continue;
        if (spawnedEnemies && spawnedEnemies.indexOf(m) >= 0) continue;
        if (!ccActionLocked(m)) {
            /* 倒數過零時保留超出的零頭；但已經 ≤0 卻打不出去（還在走向玩家、
               距離不夠、被施法鎖住）就釘在 0，不再往負數累積——否則走位期間欠下的
               計時會在進入射程後連續補打，看起來像剛接戰的 10～20 秒攻速爆衝
               （玩家那一側 2221 行同樣的寫法）。 */
            var mCdBefore = m.atkCd, mCdAfter = mCdBefore - dt * slowFactor(m);
            m.atkCd = mCdBefore > 0 ? mCdAfter : Math.max(0, mCdAfter);
            if (m.atkCd <= 0 && fieldMonsterAttack(m, p)) return;
        }
    }
    combatDebugAuditFieldDeaths(debugFieldTick, 'enemy attack/thorns');
}

function completeFieldWave(st) {
    if (!FIELD._waveClearPending) return;
    FIELD._waveClearPending = false;
    /* 過關回復：整波敵人清空時回復 WAVE_CLEAR_HEAL_PCT% 最大生命。
       非技能來源，溢出直接捨棄不轉護盾（與每秒回復／吸血同一類）。

       綁在「清空整波」而不是「stage.current++」：自動推進關閉時關卡不會前進，
       綁在推進上會變成「關掉自動推進就永遠不回血」，那不是玩家預期的行為。
       高塔走另一條結算路徑，不經過這裡，維持零回復的爆發戰設計。 */
    if (FIELD.player) {
        healPlayer(FIELD.player, st.hp * WAVE_CLEAR_HEAL_PCT / 100, st, { noShield: true });
    }
    G.stage.kills++;
    if (window.recordLootBattle) window.recordLootBattle('field'); // 整波敵人清空 = 一場戰鬥
    var maxStage = zoneMaxStage(G.stage.zone);
    var nextStage = Math.min(G.stage.current + 1, maxStage);
    // 完成戰鬥即解鎖下一關；自動推進只控制目前是否立刻切換。
    G.stage.best = Math.max(Number(G.stage.best) || 1, nextStage);
    /* 已通關關卡另外記一筆：best 在最後一關會被 maxStage 夾住，光看 best 無法分辨
       「打贏最後一關」與「只打到倒數第二關」。任務的 stageClear 讀這一欄。 */
    var firstMapClear = G.stage.current >= maxStage && zoneClearedStage(G.stage.zone) < maxStage;
    markZoneCleared(G.stage.zone, G.stage.current);
    var demoComplete = firstMapClear && G.stage.zone === 'mist_forest' && isDemoEdition();
    if (demoComplete && typeof shimPushEvent === 'function') {
        shimPushEvent('notice', { key: 'demoComplete', text: STR(2597), modal: true });
    }
    if (G.stage.autoAdvance) {
        if (G.stage.current >= maxStage) {
            // 自動推關只限目前場景；後續場景須由世界地圖主動前進。
            G.stage.current = maxStage;
            G.stage.best = Math.max(G.stage.best || 1, maxStage);
            FIELD.mapComplete = !hasConfiguredHigherZone(G.stage.zone);
            if (FIELD.mapComplete) FIELD.spawnCd = Infinity;
            if (firstMapClear) {
                blog(STR(2119, currentZoneDef().name, maxStage, (FIELD.mapComplete || demoComplete ? '' : STR(2120))), 'good');
            }
        } else {
            G.stage.current++;
            if (G.stage.current > G.stage.best) G.stage.best = G.stage.current;
            blog(STR(514, G.stage.current), 'good');
        }
    }
    /* 推進到下一關之後，下一波隔幾秒才出現（場上還沒打完的敵人照樣留著）。 */
    if (!FIELD.mapComplete) holdFieldSpawn(FIELD_STAGE_SWITCH_DELAY);
    /* 這一關的擊殺配額重新起算。自動推進關掉時關卡編號不變，
       只靠 fieldStageQuota 的關卡比對不會重置，必須在這裡明確歸零。 */
    FIELD.stageKills = 0;
    FIELD.quotaStage = null;
    UI.dirty.battle = true; UI.dirty.header = true;
}

function onFieldKill(m) {
    if (!m || m._rewarded) return;
    var invasion = typeof demonRealmRun === 'function' ? demonRealmRun() : null;
    if (invasion && demonRealmReviveEnemy(invasion, m)) return;
    // 菁英詞條：不死鳥重生（回 true＝沒真的死，不結算）；自爆與分裂在死後留下東西 → js/elite.js
    // （小兵與召喚物也要通知：復仇看的是「同伴死了幾隻」，召喚師看的是「牠召喚的怪」）
    if ((m.affixes || m._gid !== undefined || m._summoner) && typeof eliteOnDeath === 'function' && eliteOnDeath(m)) return;
    if (invasion) demonRealmEnemyDeath(invasion, m);
    // 死亡屍爆等（js/skills2.js）：須在清理死亡實體前結算
    if (typeof skills2OnEnemyDeath === 'function') skills2OnEnemyDeath(m, combatFieldEnemies());
    m.hp = 0;
    m._rewarded = true;
    // 普攻鎖定的目標死了就解鎖，下一次出手重新挑最近的（順便別把死掉的實體參照留在快照裡）
    if (FIELD.player && FIELD.player._lockTarget === m) {
        FIELD.player._lockTarget = null;
        /* 換目標的空檔：打死一隻之後不要在同一個 tick 就轉頭砍下一隻。
           壓在普攻冷卻上（技能各自使用自身冷卻，不受這裡影響）。 */
        var switchCd = targetSwitchDelaySeconds();
        if (switchCd > 0) {
            FIELD.player.atkCd = Math.max(Number(FIELD.player.atkCd) || 0, switchCd);
            applyTargetSwitchDelay(FIELD.player, switchCd);
        }
    }
    if (typeof legendaryOnEnemyKill === 'function') legendaryOnEnemyKill(FIELD.player, m);
    if (typeof rwOnKill === 'function') rwOnKill(FIELD.player, m);   // 符文真言：擊殺回復與觸發（js/runeword.js）
    m._deathClearCd = FIELD_ENEMY_DEATH_CLEAR_DELAY;
    var st = getStats();
    /* 2026-08：擊殺回復（每殺一隻回 12%）已移除，改為整波清空回復一次
       （見 completeFieldWave 的 WAVE_CLEAR_HEAL_PCT）。 */
    // 吸魂（神鑄特效；非技能效果：溢出不轉護盾）
    if ((st.passives.soulEater || 0) > 0) {
        healPlayer(FIELD.player, st.hp * st.passives.soulEater / 100, st, { noShield: true });
    }
    if (invasion) {
        if (DEMON_REALM_CONFIG.rules.enemyLoot && m._demonStage && !m._demonAltar) {
            var acquired = 0;
            var invasionDrops = rollFieldDrops(m, m._demonStage, demonRealmZone(m._demonStage), function (drop) {
                acquired++;
                demonRealmTrackLoot(invasion, drop);
            });
            if (acquired) demonRealmPlayerLoot(acquired);
            if (invasionDrops.length) {
                blog(invasionDrops.join('、'), 'good', 'loot');
            }
        }
        if (typeof skills2OnEnemyKill === 'function' && skills2OnEnemyKill(FIELD.player, m, 'mv-float')) {
            m._demonDeathChecked = false;
            reviveFieldEnemy(m);
        }
        UI.dirty.battle = true;
        return;
    }
    var goldGain = Math.round(m.gold * (1 + st.goldBonus / 100));
    var xpGain = Math.round(m.xp * (1 + st.xpBonus / 100));
    G.player.gold += goldGain;
    if (typeof achAddGold === 'function') achAddGold(goldGain);
    // 玩家經驗＋技能熟練度經驗（擊殺給怪物經驗 × SKILL_MASTERY_XP_RATE%；demo 倍率在 gainEnemyXp）
    xpGain = gainEnemyXp(xpGain);
    if (window.recordLootGold) window.recordLootGold(goldGain, 'field');
    if (window.recordLootKill) window.recordLootKill(undefined, 'field');

    var drops = rollFieldDrops(m);
    blog(STR(515, m.name), 'log-kill', 'combat');
    var lootMsg = STR(516, fmt(goldGain), fmt(xpGain));
    if (drops.length) lootMsg += ' ' + drops.join('、');
    blog(lootMsg, 'good', 'loot');
    // 進程一次性特規保底獎勵（30~33 級獨特、50~60 級史詩）；在 gainXp 之後呼叫，等級為最新。
    // 傳入被擊殺的怪物 m：窗口門檻看玩家等級，發放裝備等級看怪物等級。
    if (typeof specialGrantsOnKill === 'function') specialGrantsOnKill(m);
    var enemies = fieldEnemyList();
    FIELD.monsters = enemies;
    markFieldEnemyFloatTargets(enemies);
    syncFieldPrimary();
    /* 過關進度：波次串流之下不能再用「場上清空」判定（場面幾乎不會空），
       改成累計擊殺數達到本關配額。先讀一次配額，讓它在關卡剛換過時把計數歸零，
       否則這一刀的擊殺會被隨後的重置吃掉。

       首次 BOSS 通關必須擊敗本關 BOSS；遠方怪群也曾在 BOSS 等待登場時
       以相同關卡編號生成。一般及回刷關保留舊敵人缺少關卡欄位時的相容判定。 */
    var quota = fieldStageQuota();
    var sameStage = m._stage === G.stage.current;
    var countsForStage = requiresFieldBoss(G.stage.current, G.stage.zone)
        ? sameStage && m.isBoss
        : sameStage || m._stage === undefined;
    if (countsForStage) {
        FIELD.stageKills = (Number(FIELD.stageKills) || 0) + 1;
        if (FIELD.stageKills >= quota) FIELD._waveClearPending = true;
    }
    /* 新版技能的擊殺掛點（大地守護的三個效果，js/skills2.js）。
       放在整段結算的**最後**：這一次擊殺的獎勵、掉落與過關進度全部照算，
       超神【天地再造】重生出來的那一隻等同一隻新的敵人，再被殺死時同樣再算一次。
       同一隻只會重生一次（旗標記在敵人實體上），因此不會變成無限刷怪。 */
    if (typeof skills2OnEnemyKill === 'function' && skills2OnEnemyKill(FIELD.player, m, 'mv-float')) {
        reviveFieldEnemy(m);
    }
    UI.dirty.battle = true; UI.dirty.header = true;
}

/* 讓一隻已經結算完死亡的敵人回到戰鬥（目前唯一來源：超神【天地再造】）。
   生命值由 skills2 那一側先設好，這裡只負責把「死亡」的痕跡清乾淨——
   `_rewarded` 與 `_deathClearCd` 是野外戰鬥自己的簿記（決定牠還在不在場上、
   下一次死亡要不要再發獎勵），不清掉的話牠會站著卻既不掉東西也會被定時清除。 */
function reviveFieldEnemy(m) {
    if (!m) return;
    m._rewarded = false;
    m._deathClearCd = undefined;
    m._enterCd = 0;
    m.atkCd = 0;
    m.shield = 0;
    if (typeof cleanse === 'function') cleanse(m);
    var enemies = fieldEnemyList();
    FIELD.monsters = enemies;
    markFieldEnemyFloatTargets(enemies);
    syncFieldPrimary();
    /* 走 'combat' 頻道：滿級機率是 100%，每殺一隻就一行的話會把戰鬥日誌洗掉，
       與擊敗訊息（'log-kill', 'combat'）放在同一個可過濾的頻道才合理。 */
    blog(STR(517, m.name), 'info', 'combat');
    UI.dirty.battle = true;
}

/* 玩家升級的震懾：普通怪與菁英從目前生命扣除最大生命的指定比例，至少留下 1 點；
   BOSS 不受影響，不觸發擊殺清算。 */
var LEVELUP_NORMAL_HP_LOSS = 0.35;
var LEVELUP_ELITE_HP_LOSS = 0.10;
function levelUpFieldPurge() {
    var enemies = fieldEnemyList().slice();   // 含還在進場的敵人：全屏都算
    for (var i = 0; i < enemies.length; i++) {
        var m = enemies[i];
        if (!m || !(m.hp > 0) || m.isBoss) continue;
        var hpLoss = m.elite ? LEVELUP_ELITE_HP_LOSS : LEVELUP_NORMAL_HP_LOSS;
        m.hp = Math.max(1, m.hp - m.maxHp * hpLoss);
    }
}

function onFieldDeaths() {
    var enemies = fieldEnemyList().slice();
    for (var i = 0; i < enemies.length; i++) {
        if (enemies[i].hp <= 0) onFieldKill(enemies[i]);
    }
}

function fieldDeathRetreatStage(currentStage) {
    return Math.max(1, (currentStage || 1) - FIELD_DEATH_STAGE_RETREAT);
}

function onPlayerFieldDeath() {
    if (FIELD.player && FIELD.player.hp > 0) return;
    var invasion = typeof demonRealmRun === 'function' ? demonRealmRun() : null;
    // 不屈鬥魂先於復活類效果攔截致命傷；觸發後不進死亡統計或重置戰場。
    if (typeof skills2TryLastStand === 'function' && FIELD.player &&
        skills2TryLastStand(FIELD.player, combatFieldEnemies(), 'mv-float')) {
        UI.dirty.battle = true;
        return;
    }
    if (invasion && invasion.effects['special-01']) {
        demonRealmFinish(invasion, 'death');
        return;
    }
    /* 新版技能【天地共生】（大地守護 T7，js/skills2.js）：五秒復甦攔截。
       掛在這裡而不是 resolveHit 的致死分支，是因為野外有多條判死路徑
       （敵人攻擊、持續傷害、自傷技能、反震），這裡是它們唯一的共同出口。 */
    if (typeof skills2TryRebirth === 'function' && FIELD.player && skills2TryRebirth(FIELD.player)) {
        UI.dirty.battle = true;
        return;
    }
    /* 傳奇【不屈之誓】（雙刀亂舞，js/skills2.js）：暴風之舞期間的死亡延後 10 秒生效。
       排在天地共生之後；天地共生於原地復甦，不屈之誓只是延後死亡，
       兩者都可用時先走前者才不會浪費掉不屈之誓的那一次。 */
    if (typeof skills2TryDeathDefer === 'function' && FIELD.player && skills2TryDeathDefer(FIELD.player)) {
        UI.dirty.battle = true;
        return;
    }
    /* 符文真言【輪迴】（js/runeword.js）：技能類的救命手段都用完了才輪到它——最後一道防線。 */
    if (typeof rwTryRevive === 'function' && FIELD.player && rwTryRevive(FIELD.player)) {
        UI.dirty.battle = true;
        return;
    }
    if (invasion) {
        demonRealmFinish(invasion, 'death');
        return;
    }
    if (typeof eliteReset === 'function') eliteReset();   // 死前排好的菁英預警與場域不能在復活後炸人
    // 死亡＝該場戰鬥結束——比照 finishTowerFight 清空技能執行期狀態，
    // 避免死前排程的場域／延遲結算在復活後對退階新波次集中結算
    if (typeof resetSkillRT === 'function') resetSkillRT();
    var retreatStage = fieldDeathRetreatStage(G.stage.current);
    blog(STR(518, retreatStage, REVIVE_DELAY), 'bad');
    if (window.recordLootDeath) window.recordLootDeath('field');
    flushRunSummary(retreatStage);
    /* 場上的敵人不立刻消失：定格幾秒後才整批淡出（見 tickFieldDeathDespawn）。
       這是唯一會清場的情況——切關、換圖都不清。 */
    FIELD.despawnCd = FIELD_DEATH_DESPAWN_DELAY;
    FIELD._waveClearPending = false;
    FIELD.dieCd = REVIVE_DIE_SEC;
    FIELD.reviveCd = REVIVE_DELAY;
    G.stage.kills = 0;
    G.stage.current = retreatStage;
    UI.dirty.battle = true;
    UI.dirty.header = true;
}

/* ---- 掉落 ---- */
function rollFieldDrops(m, stage, zone, onDrop) {
    if (m && m._noDrop) return [];   // 召喚物與分裂體不掉寶（防刷）
    var st = getStats();
    var s = stage == null ? G.stage.current : stage;
    var zoneKey = zone == null ? G.stage.zone : zone;
    var lootBonus = st.loot + effectiveDropRateEffect(buffVal(FIELD.player, 'lootUp')); // 尋寶直覺增益已減半
    var drops = [];
    if (window.recordLootDrop) window.recordLootDrop('field');
    // 菁英掉落：裝備與材料都在一般基礎上乘 ELITE_DROP_MULT（→ formula.js §5，與離線收益共用）。
    var zoneDrop = fieldMaterialConfigFor(zoneKey, s);
    var rates = fieldDropRatesFor(s, m.level - (Number(m._powerLevelBonus) || 0), zoneKey);
    // 敵種掉落倍率：BOSS ＞ 菁英 ＞ 普通（BOSS 倍率 → data.js FIELD_BOSS_DROP_MULT）
    var eliteDropMult = fieldEnemyDropMult(m.elite, m.isBoss);
    var dropMult = (1 + lootBonus / 100) * eliteDropMult;
    for (var r = 0; r < rates.length; r++) {
        if (!rates[r]) continue;
        var n = rollDropCount(rates[r] * dropMult);
        for (var k = 0; k < n; k++) {
            var it = makeEquipment(s, { rarity: r });
            var accepted = pushConveyor(it);
            if (onDrop && accepted) onDrop({ kind: 'equip', name: it.name, rarity: r, level: it.level,
                slot: it.slot, weaponType: it.weaponType });
            if (window.recordLootEquip) window.recordLootEquip(r, 1, 'field');
            drops.push(STR(519, rarityTag(it)));
        }
    }
    // ===== 材料掉落：場景倍率由地圖表提供；>100% 依必掉+餘數規則
    //       基礎機率與寶石等級公式 → formula.js §5 =====
    var rw = (zone == null ? currentZoneDef() : ZONES[zoneKey]).rewardMult;
    // 寶石：依地圖／關卡區間查表，各階級獨立判定
    var gemRates = Array.isArray(zoneDrop.gemRates) ? zoneDrop.gemRates : [];
    for (var glv = 0; glv < gemRates.length; glv++) {
        if (!gemRates[glv]) continue;
        var gemN = rollDropCount(gemRates[glv] * (1 + lootBonus / 100) * rw * eliteDropMult);
        for (var gi = 0; gi < gemN; gi++) {
            var lv = glv + 1;
            var gtype = randomGemTypeForLevel(m.level - (Number(m._powerLevelBonus) || 0));
            if (!gtype) continue;
            addGem(gtype, lv, 1);
            if (onDrop) onDrop({ kind: 'gem', type: gtype, level: lv });
            if (window.recordLootGem) window.recordLootGem(gtype, lv, 1, 'field');
            drops.push('💎' + gemLabel(gtype, lv));
        }
    }
    // 符文（符文真言的素材）：每個階數的掉落率讀 Zone_Stage_Drops（符文掉落率），擲骰在 js/runeword.js
    if (typeof rwRollFieldRuneDrops === 'function') {
        rwRollFieldRuneDrops(zoneKey, s, lootBonus, rw, eliteDropMult, drops, onDrop);
    }
    // 太古精華：基礎機率由地圖／關卡掉落表提供，不受掉寶率與場景倍率影響。
    var ancientEssenceRate = Number(zoneDrop.ancientEssenceRate || 0) * eliteDropMult;
    if (ancientEssenceRate > 0 && chance(ancientEssenceRate)) {
        G.player.ancientEssence = (G.player.ancientEssence || 0) + 1;
        if (onDrop) onDrop({ kind: 'ancientEssence' });
        if (window.recordLootMat) window.recordLootMat('ancientEssence', 1, 'field');
        drops.push('<img src="images/icon_ancient_essence.png" class="res-icon" alt="' + STR(13) + '">' + STR(13));
        UI.dirty.header = true;
    }
    // 魔塵（神鑄材料）：基礎機率由地圖／關卡掉落表提供。
    var dustRate = Number(zoneDrop.dustRate || 0) * eliteDropMult;
    if (dustRate > 0 && chance(dustRate)) {
        G.player.dust = (G.player.dust || 0) + 1;
        if (onDrop) onDrop({ kind: 'dust' });
        if (window.recordLootMat) window.recordLootMat('dust', 1, 'field');
        drops.push(STR(521));
        blog(STR(522, fmt(G.player.dust)), 'loot', 'loot');
        UI.dirty.forge = true;
    }
    return drops;
}

/* ---- 手動階段控制 ---- */
function stageGo(delta) {
    var t = G.stage.current + delta;
    if (t < 1 || t > Math.min(G.stage.best, zoneMaxStage(G.stage.zone))) return;
    if (FIELD._testMap) gmTestMapOff();
    G.stage.current = t;
    G.stage.kills = 0;
    /* 手動切關同樣不清場：已經出現的敵人打完為止。 */
    FIELD._waveClearPending = false;
    FIELD.mapComplete = false;
    holdFieldSpawn(FIELD_STAGE_SWITCH_DELAY);
    UI.dirty.battle = true;
}
function stageGoMax() {
    var target = Math.min(G.stage.best, zoneMaxStage(G.stage.zone));
    stageGo(target - G.stage.current);
}
/* ---- 塔戰相關邏輯省略 ---- */

window.RUN_STATS = { runCount: 1, maxStage: 1, skills: {} };
function runStatBucket(skillName, statKey, skillLevel) {
    var key = statKey || skillName;
    if (!RUN_STATS.skills[key]) {
        RUN_STATS.skills[key] = { count: 0, damage: 0, subTypes: {} };
    }
    var stat = RUN_STATS.skills[key];
    if (!stat.subTypes) stat.subTypes = {};
    if (!stat.name) stat.name = skillName;
    if (typeof skillLevel === 'number') stat.level = Math.max(stat.level || 0, skillLevel);
    return stat;
}

function recordRunDamage(skillName, dmg, statKey, skillLevel, subType) {
    var stat = runStatBucket(skillName, statKey, skillLevel);
    stat.count++;
    stat.hits = (typeof stat.hits === 'number' ? stat.hits : 0) + 1;
    stat.damage += (dmg || 0);
    if (!stat.subTypes) stat.subTypes = {};
    var subKey = subType || skillName;
    if (!stat.subTypes[subKey]) {
        stat.subTypes[subKey] = { hits: 0, damage: 0 };
    }
    stat.subTypes[subKey].hits = (typeof stat.subTypes[subKey].hits === 'number' ? stat.subTypes[subKey].hits : 0) + 1;
    stat.subTypes[subKey].damage += (dmg || 0);
    var curStage = (typeof G !== 'undefined' && G && G.stage) ? G.stage.current : 1;
    RUN_STATS.maxStage = Math.max(RUN_STATS.maxStage || 1, curStage);
}

/* 成功進入技能效果函式才算一次施放；多段、追蹤、反彈與 DoT 仍由 recordRunDamage
   記為傷害事件。兩者分開，統計表才不會把飛刀的每次命中誤顯示成一次施放。 */
function recordRunSkillCast(skillName, statKey, skillLevel) {
    var stat = runStatBucket(skillName, statKey, skillLevel);
    stat.casts = (typeof stat.casts === 'number' ? stat.casts : 0) + 1;
    var curStage = (typeof G !== 'undefined' && G && G.stage) ? G.stage.current : 1;
    RUN_STATS.maxStage = Math.max(RUN_STATS.maxStage || 1, curStage);
}

function generateSummaryHtml(current) {
    var totalDmg = 0;
    var totalEvents = 0;
    var totalCasts = 0;
    var displayNames = {};
    var nameCounts = {};
    var nameSeen = {};
    for (var key in RUN_STATS.skills) {
        var stat = RUN_STATS.skills[key];
        totalDmg += (stat.damage || 0);
        totalEvents += (typeof stat.hits === 'number' ? stat.hits : (stat.count || 0));
        totalCasts += (typeof stat.casts === 'number' ? stat.casts : 0);
        if (typeof stat.level === 'number') {
            var rawName = stat.name || key;
            nameCounts[rawName] = (nameCounts[rawName] || 0) + 1;
        }
    }
    for (var key in RUN_STATS.skills) {
        var stat = RUN_STATS.skills[key];
        var rawName = (stat && stat.name) || key;
        var displayName = rawName;
        if (typeof stat.level === 'number') {
            displayName = STR(523, rawName, stat.level);
            if (nameCounts[rawName] > 1) {
                nameSeen[rawName] = (nameSeen[rawName] || 0) + 1;
                displayName += nameSeen[rawName];
            }
        }
        displayNames[key] = displayName;
    }
    if (totalDmg === 0 && totalEvents === 0 && totalCasts === 0) return '';
    var html = '<div class="summary-card"' + (current ? ' data-summary-current="true"' : '') + '>';
    html += '<div class="summary-card-title">------------' + (current ? STR(524) : STR(525, RUN_STATS.runCount)) + '--------------</div>';
    html += '<div class="summary-card-row">' + STR(526, RUN_STATS.maxStage) + '</div>';
    var skillList = [];
    for (var k in RUN_STATS.skills) {
        var sk = RUN_STATS.skills[k];
        skillList.push({
            key: k,
            rawName: (sk && sk.name) || k,
            name: displayNames[k] || (sk && sk.name) || k,
            casts: typeof sk.casts === 'number' ? sk.casts : null,
            hits: typeof sk.hits === 'number' ? sk.hits : (sk.count || 0),
            damage: sk.damage || 0,
            subTypes: sk.subTypes || null
        });
    }
    skillList.sort(function (a, b) {
        if (b.damage !== a.damage) return b.damage - a.damage;
        return b.hits - a.hits;
    });

    for (var i = 0; i < skillList.length; i++) {
        var item = skillList[i];
        var pct = totalDmg > 0 ? (item.damage / totalDmg * 100).toFixed(1) : '0.0';
        var eventText = item.casts === null
            ? STR(527, fmt(item.hits))
            : STR(528, fmt(item.casts), fmt(item.hits));

        var subItems = [];
        if (item.subTypes) {
            for (var subName in item.subTypes) {
                var subData = item.subTypes[subName];
                if (subData && (subData.damage > 0 || subData.hits > 0)) {
                    subItems.push({
                        name: subName,
                        hits: subData.hits || 0,
                        damage: subData.damage || 0
                    });
                }
            }
            subItems.sort(function (a, b) {
                if (b.damage !== a.damage) return b.damage - a.damage;
                return b.hits - a.hits;
            });
        }

        html += '<div class="summary-skill-block">';
        html += '<div class="summary-card-row"><span style="color:var(--accent); font-weight:bold;">' + item.name + '</span>' + STR(529, eventText, fmt(item.damage), pct) + '</div>';

        var hasDistinctSub = subItems.length > 1 || (subItems.length === 1 && subItems[0].name !== item.rawName && subItems[0].name !== item.name);
        if (hasDistinctSub) {
            html += '<div class="summary-sub-group">';
            for (var s = 0; s < subItems.length; s++) {
                var sub = subItems[s];
                var subPct = totalDmg > 0 ? (sub.damage / totalDmg * 100).toFixed(1) : '0.0';
                html += '<div class="summary-sub-row"><span class="summary-sub-bullet">└ </span><span class="summary-sub-name">' + sub.name + '</span>' + STR(530, fmt(sub.hits), fmt(sub.damage), subPct) + '</div>';
            }
            html += '</div>';
        }
        html += '</div>';
    }
    html += '</div>';
    return html;
}

function flushRunSummary(nextMaxStage) {
    var list = $id('battle-summary-list');
    if (list) {
        var current = list.querySelector('[data-summary-current]');
        if (current) current.remove();
    }
    var html = generateSummaryHtml();
    if (list && html) {
        var d = document.createElement('div');
        d.innerHTML = html;
        list.insertBefore(d.firstChild, list.firstChild);
    }
    RUN_STATS.runCount++;
    var fallbackStage = (typeof G !== 'undefined' && G && G.stage && G.stage.current > 1) ? 1 : ((typeof G !== 'undefined' && G && G.stage) ? G.stage.current : 1);
    RUN_STATS.maxStage = Math.max(1, nextMaxStage || fallbackStage);
    RUN_STATS.skills = {};
}

/* ---- 玩家技能增益取得 ---- */
var PLAYER_BUFF_ORDER = ['atkUp', 'defUp', 'aspdUp', 'evasionUp', 'critDmgUp', 'blockUp', 'thornsUp', 'lootUp', 'hot',
    'allDmgUp', // 符文真言共用的所有傷害增益
    // 新版技能增益（狂風斬/狂暴之舞/暴風之舞/嗜血狂怒，js/skills2.js）
    'sgGale', 'sgCritUp', 'sgCritDmgUp', 'sgStorm', 'sgBloodrage',
    // 超神進化【幻影八方陣】：施放突刺後的短時間絕對閃避（2 秒，玩家要看得到還剩幾秒）
    'sgPhantomDodge',
    // 超神進化【死亡收割者】：飛刀擊殺疊層的傷害增益（層數與剩餘時間都要看得到）
    'sgDeathReaper',
    // 超神進化【殺神領域】與傳奇【不屈之誓】：兩個都是有層數／倒數的所有傷害增益，玩家要看得到
    'sgSlayerMark', 'sgDeathDefer',
    // 2026-08-21 第四批：反擊【怒火】與嗜血狂怒【燃血】／【屠戮者】／
    // 超神【戰神屠錄】／【阿修羅霸王拳】——全部都是有層數或倒數的增益
    'sgCounterWrath', 'sgBurnBlood', 'sgThornsRage', 'sgWarGodKill', 'sgAsuraFist'];

function activePlayerBuffs(ent) {
    if (!ent) return [];
    var list = [];
    if (ent.buffs) {
        for (var i = 0; i < PLAYER_BUFF_ORDER.length; i++) {
            var key = PLAYER_BUFF_ORDER[i];
            var b = ent.buffs[key];
            if (b && typeof b.until === 'number' && b.until > GT) {
                list.push({
                    key: key,
                    val: b.val || 0,
                    remain: Math.ceil(b.until - GT)
                });
            }
        }
    }
    if (ent.buffs && typeof rwStackedStatusDef === 'function') {
        for (var sid in ent.buffs) {
            var rb = ent.buffs[sid];
            if (rb && rb.until > GT && rwStackedStatusDef(sid)) {
                list.push({ key: sid, val: rb.val || 0, remain: Math.ceil(rb.until - GT) });
            }
        }
    }
    // 無敵（絕對領域／不屈意志）存於 effects.invuln 時戳而非 buffs，補列為無數值狀態
    if (ent.effects && typeof ent.effects.invuln === 'number' && ent.effects.invuln > GT) {
        list.push({ key: 'invuln', val: 0, noVal: true, remain: Math.ceil(ent.effects.invuln - GT) });
    }
    var angel = typeof angelAfterglowEntry === 'function' ? angelAfterglowEntry(ent) : null;
    if (angel) list.push({ key: angel.sid, val: 0, noVal: true, remain: Math.ceil(angel.remain) });
    return list;
}
