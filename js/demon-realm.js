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
    if (Array.isArray(state.portals)) return state;
    var portal = state.portal;
    state.portals = portal && Object.hasOwn(DEMON_REALM_CONFIG.difficulties, portal.difficulty) ? [portal] : [];
    delete state.portal;
    var maxCooldown = DEMON_REALM_CONFIG.rules.portalCooldownSecRange[1] * 1000;
    if (state.nextPortalAt - Date.now() > maxCooldown) state.nextPortalAt = 0;
    if (state.portals.length) {
        demonRealmKeepPortalOnLand(portal);
        if (!Array.isArray(portal.effects)) portal.effects = demonRealmRollEffects(portal.difficulty, Math.random);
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
    return DEMON_REALM_CONFIG.rules.enabled && demonRealmDifficultyUnlocked('red');
}

function demonRealmDifficultyUnlocked(color) {
    var unlock = DEMON_REALM_CONFIG.rules.colorUnlocks[color];
    var progress = unlock && G && G.zoneProgress && G.zoneProgress[unlock.zone];
    return !!(progress && progress.cleared >= unlock.clearedStage && isZoneUnlocked(unlock.zone));
}

function demonRealmCooldownMs() {
    var range = DEMON_REALM_CONFIG.rules.portalCooldownSecRange;
    return (range[0] + Math.floor(Math.random() * (range[1] - range[0] + 1))) * 1000;
}

function demonRealmPortalPoints(realm, portals) {
    return DEMON_REALM_CONFIG.rules.portalLocations.filter(function (point) {
        return point[0] === realm && !portals.some(function (portal) {
            return portal.realm === realm && portal.x === point[1] && portal.y === point[2];
        });
    });
}

function demonRealmNextPortalAt(state) {
    return state.portals.length < DEMON_REALM_CONFIG.rules.maxActivePortals ? Date.now() + demonRealmCooldownMs() : 0;
}

function demonRealmPortalExpired(portal, now) {
    return Number.isFinite(portal.expiresAt) && portal.expiresAt <= now;
}

function demonRealmExpirePortals(state, now) {
    var active = state.portals.filter(function (portal) { return !demonRealmPortalExpired(portal, now); });
    if (active.length === state.portals.length) return false;
    state.portals = active;
    if (!state.nextPortalAt) state.nextPortalAt = demonRealmNextPortalAt(state);
    return true;
}

function demonRealmSavePortals() {
    UI.dirty.header = UI.dirty.battle = true;
    if (typeof saveGame === 'function') saveGame();
}

function demonRealmSpawnPortal(state, point, color, effects) {
    var difficulties = DEMON_REALM_CONFIG.difficulties;
    if (!color) {
        var colors = Object.keys(difficulties).filter(demonRealmDifficultyUnlocked);
        color = demonRealmWeighted(colors, colors.map(function (key) { return difficulties[key].weight; }), Math.random);
    }
    state.serial = (Number(state.serial) || 0) + 1;
    var portal = { id: String(state.serial), difficulty: color, realm: point[0], x: point[1], y: point[2],
        expiresAt: Date.now() + DEMON_REALM_CONFIG.rules.portalLifetimeSec * 1000,
        effects: effects || demonRealmRollEffects(color, Math.random) };
    state.portals.push(portal);
    state.nextPortalAt = demonRealmNextPortalAt(state);
    demonRealmSavePortals();
    return portal;
}

function demonRealmPortalTick() {
    if (!G || !G.stage) return;
    if (DEMON_REALM_RUN && DEMON_REALM_RUN.owner !== G) DEMON_REALM_RUN = null;
    var state = demonRealmState();
    var realm = demonRealmCurrentRealm();
    if (!realm) {
        var resetCooldown = !demonRealmUnlocked() && !state.result && !demonRealmRun();
        if (state.portals.length || (state.nextPortalAt && resetCooldown)) {
            state.portals.length = 0;
            if (resetCooldown) state.nextPortalAt = 0;
            DEMON_REALM_ENTRY_BLOCK = null;
            demonRealmSavePortals();
        }
        return;
    }
    var limit = DEMON_REALM_CONFIG.rules.maxActivePortals;
    var available = Object.keys(DEMON_REALM_CONFIG.difficulties).filter(demonRealmDifficultyUnlocked);
    var now = Date.now();
    var expired = demonRealmExpirePortals(state, now);
    var kept = state.portals.filter(function (portal) { return available.includes(portal.difficulty); });
    if (kept.length > limit) kept.length = limit;
    var changed = kept.length !== state.portals.length;
    if (changed) state.portals = kept;
    changed = changed || expired;
    var points;
    for (var i = 0; i < state.portals.length; i++) {
        var portal = state.portals[i];
        if (!Number.isFinite(portal.expiresAt)) {
            portal.expiresAt = now + DEMON_REALM_CONFIG.rules.portalLifetimeSec * 1000;
            changed = true;
        }
        if (portal.realm === realm) continue;
        if (!points) points = demonRealmPortalPoints(realm, state.portals);
        var point = points.splice(Math.floor(Math.random() * points.length), 1)[0];
        // 跨界時保留已抽到的門色和詞綴，回收舊門號，避免舊的預覽仍可進場。
        portal.realm = realm;
        portal.x = point[1];
        portal.y = point[2];
        portal.id = String(++state.serial);
        changed = true;
    }
    var entryBlock = state.portals.length ? demonRealmEntryBlock() : null;
    if (entryBlock !== DEMON_REALM_ENTRY_BLOCK) {
        DEMON_REALM_ENTRY_BLOCK = entryBlock;
        UI.dirty.battle = true;
    }
    if (state.portals.length < limit && state.nextPortalAt && Date.now() >= state.nextPortalAt) {
        if (!points) points = demonRealmPortalPoints(realm, state.portals);
        demonRealmSpawnPortal(state, points[Math.floor(Math.random() * points.length)]);
        return;
    }
    var nextPortalAt = state.portals.length >= limit ? 0 : state.nextPortalAt || demonRealmNextPortalAt(state);
    if (nextPortalAt !== state.nextPortalAt) {
        state.nextPortalAt = nextPortalAt;
        changed = true;
    }
    if (changed) demonRealmSavePortals();
}

function demonRealmActive() {
    return !!(demonRealmRun() || FIELD._demonRealmExitCd > 0 || (G && G.demonRealm && G.demonRealm.result));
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

function demonRealmEntryStage(difficulty, baseline) {
    return Math.max(1, baseline + difficulty.stageOffset);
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
    var portal = state.portals.find(function (door) { return door.id === id; });
    if (!portal || demonRealmPortalExpired(portal, Date.now()) || portal.realm !== demonRealmCurrentRealm() ||
        !demonRealmDifficultyUnlocked(portal.difficulty)) return STR(2680);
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
    var stage = demonRealmEntryStage(difficulty, demonRealmBaseline());
    var limit = effects['special-14'] ? Math.min(rules.challengeLimitSec, DEMON_REALM_CONFIG.effects['special-14'].params.limitSec) : rules.challengeLimitSec;
    state.serial = (Number(state.serial) || 0) + 1;
    var run = {
        owner: G, id: 'run-' + state.serial, portalId: portal.id, difficulty: portal.difficulty, effects: effects, baseStage: stage,
        field: FIELD, x: originalPos.x, y: originalPos.y, introCd: TOWER_INTRO_SEC, elapsed: 0, deadline: limit,
        wave: 0, nextWaveAt: 0, waveRewards: [], cleared: 0, gold: 0, xp: 0, clocks: {}, zones: [],
        nextFieldDamage: rules.fieldDamageIntervalSec, counters: {}, loot: new Map(), stopped: false
    };
    DEMON_REALM_RUN = run;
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

function demonRealmCurrentStage(run) {
    return demonRealmWaveStage(run, Math.max(1, run.wave));
}

function demonRealmTrackLoot(run, drop) {
    var key = JSON.stringify(drop);
    var item = run.loot.get(key);
    if (item) item.count++;
    else run.loot.set(key, Object.assign({ count: 1 }, drop));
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
        elite: elite, boss: boss, tier: minion ? 'normal' : rank,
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
    var eliteWorld = !boss && demonRealmEffect('special-06');
    for (var i = 0; i < groups; i++) {
        var direction = angle + i * Math.PI * 2 / groups;
        var baseSize = boss ? 1 : rollEliteGroupSize(stage, zone);
        var leaders = boss ? 1 : eliteGroupLeaderCount({ size: baseSize, pure: rollEliteGroupPure(stage, zone) });
        var size = baseSize + (eliteWorld ? eliteWorld.extraElites : 0);
        var group = ++FIELD_ELITE_GROUP_SEQ;
        for (var j = 0; j < size; j++) {
            var rank = boss ? 'boss' : rollEliteGroupMember(j >= baseSize ? 0 : j, leaders, eliteStage);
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
    // 封魔塔與入侵共用黑圈演出。登場期間不召怪、不計挑戰時間，也不結算詞綴。
    if (run.introCd > 0) {
        run.introCd = Math.max(0, run.introCd - dt);
        return false;
    }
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
    var earliestNextWaveAt = run.nextWaveAt - config.waveIntervalSec + config.minimumWaveIntervalSec;
    var accelerated = living.length < config.accelerateBelowEnemyCount && run.elapsed >= earliestNextWaveAt;
    if (run.wave < config.waveCount && (run.elapsed >= run.nextWaveAt || accelerated)) {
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
    var xp = Math.round(run.xp);
    var state = demonRealmState();
    if (reason === 'win') {
        state.portals = state.portals.filter(function (portal) { return portal.id !== run.portalId; });
        if (!state.nextPortalAt) state.nextPortalAt = demonRealmNextPortalAt(state);
    }
    state.result = {
        id: run.id, reason: reason, waves: run.cleared, waveCount: DEMON_REALM_CONFIG.rules.waveCount,
        gold: Math.round(run.gold), xp: xp, masteryXp: enemySkillMasteryXp(xp),
        loot: Array.from(run.loot.values())
    };
    if (typeof saveGame === 'function') saveGame();
    UI.dirty.battle = true;
    UI.dirty.header = true;
}

function demonRealmRestoreField(run) {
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
}

function demonRealmLeaveForGM() {
    var run = demonRealmRun();
    if (run) demonRealmRestoreField(run);
    FIELD._demonRealmExitCd = 0;
    UI.dirty.battle = true;
    UI.dirty.header = true;
}

function demonRealmConfirm(id) {
    var state = demonRealmState();
    var result = state.result;
    if (!result || id !== result.id) return STR(2680);
    var run = demonRealmRun();
    demonRealmRestoreField(run);
    if (run) FIELD._demonRealmExitCd = TOWER_EXIT_SPAWN_HOLD_SEC;
    state.result = null;
    if (result.gold > 0) {
        G.player.gold += result.gold;
        if (typeof achAddGold === 'function') achAddGold(result.gold);
    }
    if (result.xp > 0) gainXp(result.xp);
    if (result.masteryXp > 0) gainSkillMasteryXp(result.masteryXp);
    if (typeof saveGame === 'function') saveGame();
    UI.dirty.battle = true;
    UI.dirty.header = true;
    return null;
}

function demonRealmView() {
    if (!G.demonRealm) return null;
    var state = demonRealmState();
    var run = demonRealmRun();
    var realm = demonRealmCurrentRealm();
    var now = Date.now();
    var portals = state.portals.filter(function (portal) {
        return portal.realm === realm && !demonRealmPortalExpired(portal, now) && demonRealmDifficultyUnlocked(portal.difficulty);
    });
    var baseline = portals.length ? demonRealmBaseline() : 0;
    return {
        portals: portals.map(function (portal) {
            return { id: portal.id, difficulty: portal.difficulty, realm: portal.realm, x: portal.x, y: portal.y, effects: portal.effects,
                stage: demonRealmEntryStage(DEMON_REALM_CONFIG.difficulties[portal.difficulty], baseline) };
        }),
        entryBlock: portals.length ? demonRealmEntryBlock() : null, result: state.result || null,
        exiting: FIELD._demonRealmExitCd > 0,
        active: run ? { id: run.id, entering: run.introCd > 0, difficulty: run.difficulty, effects: Object.keys(run.effects), wave: run.wave,
            stage: demonRealmCurrentStage(run),
            waveCount: DEMON_REALM_CONFIG.rules.waveCount, timeLeft: Math.max(0, run.deadline - run.elapsed),
            elapsed: run.elapsed, hazards: run.zones } : null
    };
}
