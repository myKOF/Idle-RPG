'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js

var DEMON_REALM_RUN = null;
var DEMON_REALM_ENTRY_BLOCK = null;

function demonRealmRun() {
    return DEMON_REALM_RUN && typeof G !== 'undefined' && DEMON_REALM_RUN.owner === G ? DEMON_REALM_RUN : null;
}

function demonRealmState() {
    if (!G.demonRealm || typeof G.demonRealm !== 'object') G.demonRealm = { nextPortalAt: 0, serial: 0 };
    var state = G.demonRealm;
    var portal = state.portal;
    if (!portal) return state;
    demonRealmKeepPortalOnLand(portal);
    // 舊版存檔的傳送門尚無詞綴，第一次讀取時補抽並隨遊戲存檔保留。
    if (!Array.isArray(portal.effects) && Object.hasOwn(DEMON_REALM_CONFIG.difficulties, portal.difficulty)) {
        portal.effects = demonRealmRollEffects(portal.difficulty, Math.random);
    }
    return state;
}

function demonRealmKeepPortalOnLand(portal) {
    var locations = DEMON_REALM_CONFIG.rules.portalLocations;
    if (locations.some(function (point) {
        return point[0] === portal.realm && point[1] === portal.x && point[2] === portal.y;
    })) return;

    // 已存在的傳送門在座標退役時移到同一界最近的候選點，保留門色與詞綴。
    var sameRealm = locations.filter(function (point) { return point[0] === portal.realm; });
    var candidates = sameRealm.length ? sameRealm : locations;
    var nearest = candidates[0];
    var distance = Infinity;
    candidates.forEach(function (point) {
        var next = Math.hypot(point[1] - portal.x, point[2] - portal.y);
        if (next < distance) { nearest = point; distance = next; }
    });
    portal.realm = nearest[0];
    portal.x = nearest[1];
    portal.y = nearest[2];
}

function demonRealmWeighted(values, weights, random) {
    var total = weights.reduce(function (sum, weight) { return sum + weight; }, 0);
    if (!(total > 0)) return null;
    var roll = random() * total;
    for (var i = 0; i < weights.length; i++) {
        if (weights[i] > 0 && roll < weights[i]) return values[i];
        roll -= weights[i];
    }
    return null;
}

function demonRealmRollEffects(difficulty, random) {
    var cfg = DEMON_REALM_CONFIG;
    var settings = cfg.difficulties[difficulty];
    var color = ['red', 'purple', 'blackPurple'].indexOf(difficulty);
    var result = [];
    Object.keys(cfg.categories).forEach(function (category) {
        var candidates = cfg.categories[category].slice();
        var weights = candidates.map(function (id) { return cfg.effects[id].weights[color]; });
        var count = demonRealmWeighted(settings.countWeights.map(function (_, i) {
            return i + settings.effectCountMin;
        }), settings.countWeights, random);
        for (var i = 0; i < count; i++) {
            var id = demonRealmWeighted(candidates, weights, random);
            if (id === null) break;
            var index = candidates.indexOf(id);
            result.push(id);
            candidates.splice(index, 1);
            weights.splice(index, 1);
        }
    });
    return result;
}

function demonRealmCurrentRealm() {
    var zone = G && G.stage && G.stage.zone;
    return demonRealmUnlocked() && zone && isZoneUnlocked(zone) ? ZONES[zone].realm : null;
}

function demonRealmUnlocked() {
    var rules = DEMON_REALM_CONFIG.rules;
    var progress = G && G.zoneProgress && G.zoneProgress[rules.unlock.zone];
    return !!(rules.enabled && progress && progress.cleared >= rules.unlock.clearedStage && isZoneUnlocked(rules.unlock.zone));
}

function demonRealmCooldownMs() {
    var range = DEMON_REALM_CONFIG.rules.portalCooldownSecRange;
    return (range[0] + Math.floor(Math.random() * (range[1] - range[0] + 1))) * 1000;
}

function demonRealmPortalPoints(realm) {
    return DEMON_REALM_CONFIG.rules.portalLocations.filter(function (point) {
        return point[0] === realm;
    });
}

function demonRealmSpawnPortal(state, point, color, effects) {
    var difficulties = DEMON_REALM_CONFIG.difficulties;
    if (!color) {
        var colors = Object.keys(difficulties);
        color = demonRealmWeighted(colors, colors.map(function (key) { return difficulties[key].weight; }), Math.random);
    }
    state.serial = (Number(state.serial) || 0) + 1;
    state.portal = { id: String(state.serial), difficulty: color, realm: point[0], x: point[1], y: point[2],
        effects: effects || demonRealmRollEffects(color, Math.random) };
    UI.dirty.header = true;
    if (typeof saveGame === 'function') saveGame();
    UI.dirty.battle = true;
    return state.portal;
}

function demonRealmPortalTick() {
    if (!G || !G.stage) return;
    if (DEMON_REALM_RUN && DEMON_REALM_RUN.owner !== G) DEMON_REALM_RUN = null;
    var state = demonRealmState();
    var realm = demonRealmCurrentRealm();
    var portal = state.portal;
    if (!realm) {
        var resetCooldown = !demonRealmUnlocked() && !state.result && !demonRealmRun();
        if (portal || (state.nextPortalAt && resetCooldown)) {
            state.portal = null;
            if (resetCooldown) state.nextPortalAt = 0;
            DEMON_REALM_ENTRY_BLOCK = null;
            UI.dirty.header = UI.dirty.battle = true;
            if (typeof saveGame === 'function') saveGame();
        }
        return;
    }
    if (portal && portal.realm === realm) {
        var entryBlock = demonRealmEntryBlock();
        if (entryBlock !== DEMON_REALM_ENTRY_BLOCK) {
            DEMON_REALM_ENTRY_BLOCK = entryBlock;
            UI.dirty.battle = true;
        }
        return;
    }
    DEMON_REALM_ENTRY_BLOCK = null;
    if (!portal) {
        if (state.result || demonRealmRun() || G.tower.active) return;
        var now = Date.now();
        if (!state.nextPortalAt) {
            state.nextPortalAt = now + demonRealmCooldownMs();
            if (typeof saveGame === 'function') saveGame();
        }
        if (now < state.nextPortalAt) return;
    }
    var candidates = demonRealmPortalPoints(realm);
    if (candidates.length) {
        var point = candidates[Math.floor(Math.random() * candidates.length)];
        // 跨界時替換舊入口，保留門色和詞綴，舊門號即失效。
        demonRealmSpawnPortal(state, point, portal && portal.difficulty, portal && portal.effects);
    } else if (portal) {
        state.portal = null;
        if (typeof saveGame === 'function') saveGame();
        UI.dirty.header = UI.dirty.battle = true;
    }
}

function demonRealmActive() {
    return !!(demonRealmRun() || (G && G.demonRealm && G.demonRealm.result));
}

function demonRealmEffect(id) {
    var run = demonRealmRun();
    return run && run.effects[id] ? DEMON_REALM_CONFIG.effects[id].params : null;
}

function demonRealmBaseline() {
    var highest = 1;
    ZONE_LIST.forEach(function (key) {
        if (isZoneUnlocked(key)) highest = Math.max(highest, zoneBestProgress(key));
    });
    return highest;
}

function demonRealmEntryBlock() {
    if (demonRealmActive() || G.tower.active || (typeof TOWER !== 'undefined' && TOWER.auto) || FIELD._gmArena || FIELD._testMap) {
        return STR(2680);
    }
    var player = FIELD.player;
    var revival = player && player._sgRevival;
    var rise = FIELD.reviveCd > 0 ? REVIVE_RISE_SEC : FIELD.riseCd || 0;
    var remaining = (FIELD.dieCd || 0) + (FIELD.reviveCd || 0) + rise;
    if (revival) remaining = Math.max(remaining, revival.endAt - GT);
    if (remaining > 0 || revival || (player && player.hp <= 0)) {
        return STR(447, Math.max(1, Math.ceil(remaining || 0)));
    }
    return null;
}

function demonRealmStart(id) {
    var state = demonRealmState();
    var portal = state.portal;
    if (!portal || portal.id !== id || portal.realm !== demonRealmCurrentRealm()) return STR(2680);
    var blocked = demonRealmEntryBlock();
    if (blocked) return blocked;
    var rules = DEMON_REALM_CONFIG.rules;
    var difficulty = DEMON_REALM_CONFIG.difficulties[portal.difficulty];
    if (!difficulty) return STR(2680);
    var effects = Object.create(null);
    portal.effects.forEach(function (effectId) {
        if (Object.hasOwn(DEMON_REALM_CONFIG.effects, effectId)) effects[effectId] = true;
    });
    var originalPos = bfPlayerPos();
    var stage = Math.max(1, demonRealmBaseline() + difficulty.stageOffset);
    var limit = effects['special-14'] ? Math.min(rules.challengeLimitSec, DEMON_REALM_CONFIG.effects['special-14'].params.limitSec) : rules.challengeLimitSec;
    var run = {
        owner: G, id: portal.id, difficulty: portal.difficulty, effects: effects, baseStage: stage,
        field: FIELD, x: originalPos.x, y: originalPos.y, elapsed: 0, deadline: limit,
        wave: 0, nextWaveAt: 0, waveRewards: [], cleared: 0, gold: 0, xp: 0, clocks: {}, zones: [],
        nextFieldDamage: rules.fieldDamageIntervalSec, counters: {}, stopped: false
    };
    DEMON_REALM_RUN = run;
    state.portal = null;
    state.nextPortalAt = Date.now() + limit * 1000 + demonRealmCooldownMs();
    bfResetPlayer();
    FIELD = { player: null, monster: null, monsters: [], reviveCd: 0, dieCd: 0, riseCd: 0,
        dpsWindow: [], playerPos: bfPlayerPos(), _demonRealm: true };
    eliteReset();
    resetSkillRT();
    if (typeof demonRealmInitEffects === 'function') demonRealmInitEffects(run);
    initFieldPlayer();
    if (typeof saveGame === 'function') saveGame();
    UI.dirty.battle = true;
    UI.dirty.header = true;
    return null;
}

function demonRealmZone(stage) {
    for (var i = 0; i < ZONE_LIST.length; i++) {
        var key = ZONE_LIST[i];
        if (stage <= zoneMaxStage(key)) return key;
    }
    return ZONE_LIST[ZONE_LIST.length - 1];
}

function demonRealmWaveStage(run, wave) {
    return run.baseStage + (wave - 1) * DEMON_REALM_CONFIG.rules.stageIncrementPerWave;
}

function demonRealmNewEnemy(stage, zone, rank, group, count) {
    var zn = ZONES[zone];
    var monster = pickZoneMonsterType(zn);
    var boss = rank === 'boss';
    var elite = rank === 'elite' || rank === 'elite_adv';
    var adv = rank === 'elite_adv' ? eliteAdvMults() : null;
    var minion = rank === 'minion';
    var stats = monsterStatsFor(stage, elite, boss);
    var entity = makeFieldEnemy(monster, stats, zn, stage, {
        elite: elite, boss: boss, tier: minion ? 'normal' : rank, enterCd: 0,
        hpMult: adv ? adv.hp : (minion ? ELITE_GROUP.minionHp : 1),
        atkMult: adv ? adv.atk : (minion ? ELITE_GROUP.minionAtk : 1),
        rewardMult: minion || elite ? eliteGroupMemberRewardMult(rank) : 1
    });
    entity._gid = group;
    entity._gRole = minion ? 'minion' : 'leader';
    if (elite || boss) equipEliteEnemy(entity, monster, rank, count);
    bfAlertEnemy(entity);
    return entity;
}

function demonRealmSpawn(run, stage, boss, groups, wave) {
    var zone = demonRealmZone(stage);
    var settings = DEMON_REALM_CONFIG.rules;
    var groupRadius = bfMeterPx(settings.spawnRadiusM);
    var groupSpread = bfMeterPx(settings.groupSpreadM);
    var origin = bfPlayerPos();
    var angle = Math.random() * Math.PI * 2;
    var added = [];
    var eliteStage = isEliteStage(stage);
    for (var i = 0; i < groups; i++) {
        var direction = angle + i * Math.PI * 2 / groups;
        var size = boss ? 1 : rollEliteGroupSize(stage, zone);
        var leaders = boss ? 1 : eliteGroupLeaderCount({ size: size, pure: rollEliteGroupPure(stage, zone) });
        var group = ++FIELD_ELITE_GROUP_SEQ;
        for (var j = 0; j < size; j++) {
            var rank = boss ? 'boss' : rollEliteGroupMember(j, leaders, eliteStage);
            if (rank === 'minion' && run.effects['special-06']) rank = 'elite';
            var entity = demonRealmNewEnemy(stage, zone, rank, group, size);
            var offset = (j - (size - 1) / 2) * groupSpread;
            entity.pos = {
                x: origin.x + Math.cos(direction) * groupRadius - Math.sin(direction) * offset,
                y: origin.y + Math.sin(direction) * groupRadius + Math.cos(direction) * offset
            };
            entity._demonWave = wave;
            entity._demonStage = stage;
            if (typeof demonRealmEnemySpawned === 'function') demonRealmEnemySpawned(run, entity);
            added.push(entity);
        }
    }
    FIELD.monsters = fieldEnemyList().concat(added);
    var guardian = demonRealmEffect('special-09');
    if (guardian) added.filter(function (entity) { return entity.elite || entity.isBoss; })
        .slice(0, guardian.guardiansPerWave).forEach(function (entity) {
            entity._demonGuardian = true;
            entity.name = DEMON_REALM_CONFIG.effects['special-09'].name + ' · ' + entity.name;
        });
    var twins = boss && demonRealmEffect('special-11');
    if (twins && twins.pairCount >= 2) {
        if (!run.twins) run.twins = [];
        for (var k = 0; k + twins.pairCount <= added.length; k += twins.pairCount) {
            var members = added.slice(k, k + twins.pairCount);
            var pair = { members: members, downAt: members.map(function () { return null; }) };
            run.twins.push(pair);
            pair.members.forEach(function (monster, index) { monster._demonTwinIndex = index; });
            // Pair references stay on the Worker rather than crossing snapshots with enemies.
            if (!run.twinPairs) run.twinPairs = new WeakMap();
            pair.members.forEach(function (monster) { run.twinPairs.set(monster, pair); });
        }
    }
    markFieldEnemyFloatTargets(FIELD.monsters);
    syncFieldPrimary();
    return added;
}

function demonRealmAccountCleared(run, living) {
    var occupied = Object.create(null);
    living.forEach(function (enemy) { occupied[enemy._demonWave] = true; });
    (run.twins || []).forEach(function (pair) {
        if (pair.downAt.some(function (value) { return value == null; })) occupied[pair.members[0]._demonWave] = true;
    });
    run.waveRewards.forEach(function (reward, i) {
        if (reward.cleared || occupied[i + 1]) return;
        reward.cleared = true;
        run.cleared++;
        run.gold += reward.gold;
        run.xp += reward.xp;
    });
}

function demonRealmUntilNextWave(run, dt) {
    var config = DEMON_REALM_CONFIG.rules;
    if (!run || run.stopped) return false;
    run.elapsed += dt;
    var living = liveFieldEnemies();
    demonRealmAccountCleared(run, living);
    if (FIELD.player.hp <= 0 && !FIELD.player._sgRevival) {
        onPlayerFieldDeath();
        return false;
    }
    if (run.wave >= config.waveCount && run.cleared >= config.waveCount && !living.length) {
        demonRealmFinish(run, 'win');
        return false;
    }
    if (run.elapsed >= run.deadline) {
        demonRealmFinish(run, 'timeout');
        return false;
    }
    if (run.wave < config.waveCount && (run.elapsed >= run.nextWaveAt || living.length < config.accelerateBelowEnemyCount)) {
        var wave = ++run.wave;
        var bossWave = wave % config.bossWaveInterval === 0;
        var extra = wave === config.waveCount && demonRealmEffect('special-07');
        var count = bossWave ? config.bossesPerBossWave + (extra ? extra.extraBosses : 0) : config.eliteGroupsPerWave;
        var spawned = demonRealmSpawn(run, demonRealmWaveStage(run, wave), bossWave, count, wave);
        run.waveRewards.push(spawned.reduce(function (total, entity) {
            total.gold += entity.gold * config.goldPerWaveMultiplier;
            total.xp += entity.xp * config.xpPerWaveMultiplier;
            return total;
        }, { gold: 0, xp: 0, cleared: false }));
        run.nextWaveAt = run.elapsed + config.waveIntervalSec;
    }
    if (typeof demonRealmTickEffects === 'function') demonRealmTickEffects(run, dt);
    // 復甦期間的零血是正常演出，讓 fieldTick 推進光柱、回血與起身。
    if (FIELD.player.hp <= 0 && !FIELD.player._sgRevival) {
        onPlayerFieldDeath();
        return false;
    }
    UI.dirty.battle = true;
    return true;
}

function demonRealmFinish(run, reason) {
    if (run.stopped) return;
    demonRealmAccountCleared(run, liveFieldEnemies());
    run.stopped = true;
    if (reason === 'death' && FIELD.player) {
        FIELD.player.hp = 0;
        resetSkillRT();
    }
    demonRealmState().result = {
        id: run.id, reason: reason, waves: run.cleared, waveCount: DEMON_REALM_CONFIG.rules.waveCount,
        gold: Math.round(run.gold), xp: Math.round(run.xp)
    };
    if (typeof saveGame === 'function') saveGame();
    UI.dirty.battle = true;
}

function demonRealmConfirm(id) {
    var state = demonRealmState();
    var result = state.result;
    if (!result || id !== result.id) return STR(2680);
    var run = demonRealmRun();
    if (run) {
        FIELD = run.field;
        bfResetPlayer();
        bfPlayerPos().x = run.x;
        bfPlayerPos().y = run.y;
        eliteReset();
        resetSkillRT();
    }
    DEMON_REALM_RUN = null;
    if (typeof markStatsDirty === 'function') markStatsDirty();
    if (typeof clearSkills2LevelsCache === 'function') clearSkills2LevelsCache();
    state.result = null;
    state.nextPortalAt = Date.now() + demonRealmCooldownMs();
    if (result.gold > 0) {
        G.player.gold += result.gold;
        if (typeof achAddGold === 'function') achAddGold(result.gold);
    }
    if (result.xp > 0) gainXp(result.xp);
    if (typeof saveGame === 'function') saveGame();
    UI.dirty.battle = true;
    UI.dirty.header = true;
    return null;
}

function demonRealmView() {
    if (!G.demonRealm) return null;
    var state = demonRealmState();
    var run = demonRealmRun();
    var portal = state.portal && state.portal.realm === demonRealmCurrentRealm() ? state.portal : null;
    return {
        portal: portal, entryBlock: portal ? demonRealmEntryBlock() : null, result: state.result || null,
        active: run ? { difficulty: run.difficulty, effects: Object.keys(run.effects), wave: run.wave,
            waveCount: DEMON_REALM_CONFIG.rules.waveCount, timeLeft: Math.max(0, run.deadline - run.elapsed),
            elapsed: run.elapsed, hazards: run.zones } : null
    };
}
