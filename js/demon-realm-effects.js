'use strict';

function demonRealmElement(key) {
    return key === 'water' ? 'ice' : key === 'holy' ? 'light' : key;
}

function demonRealmParams(id) { return DEMON_REALM_CONFIG.effects[id].params; }
function demonRealmPick(list) { return list[Math.floor(Math.random() * list.length)]; }
function demonRealmFraction(pct) { return Math.max(0, 1 - pct / 100); }

function demonRealmDamagePlayer(run, amount, element, mode) {
    var p = FIELD.player;
    if (!(amount > 0) || !(p.hp > 0) || p._sgRevival || effectActive(p, 'invuln') || gmHpLockActive(p)) return 0;
    element = demonRealmElement(element);
    var st = getStats();
    var damage = amount;
    var shielded = 0;
    if (element && element !== 'physical') damage *= elementalResistanceMultiplier(st.resist, element);
    if (mode === 'combat' || mode === 'life') {
        var physical = element === 'physical' || (!element && mode === 'life');
        var cfg = playerDefCfg(p);
        var stage = demonRealmCurrentStage(run);
        damage = playerDamageAfterDefense(damage, physical ? cfg.def : cfg.mdef, stage, cfg.level);
        damage *= 1 - (physical ? physicalResistanceReduction(cfg.pRes) : magicResistanceReduction(cfg.mRes));
        damage *= globalDamageMultiplier(cfg.globalDmgRed);
        damage *= 1 + ((demonRealmEffect('stats-05') || {}).damageTakenIncreasePct || 0) / 100;
        if (mode === 'combat') {
            shielded = Math.min(p.shield || 0, damage);
            p.shield = Math.max(0, (p.shield || 0) - shielded);
            damage -= shielded;
        }
    }
    var applied = Math.max(0, Math.min(p.hp - gmHpFloor(p), damage));
    p.hp -= applied;
    if ((applied > 0 || shielded > 0) && !(run.afflictionFxUntil > run.elapsed) && typeof playCombatVfx === 'function') {
        // 反傷、持續傷害與疊加的場地減益合用一個短提示，避免同一幀在角色身上疊光。
        run.afflictionFxUntil = run.elapsed + 0.42;
        playCombatVfx({ fxKind: 'impact', variant: 'invasion-affliction', targets: ['pv-float'], presetOnly: true, elem: element,
            dur: 0.42, count: 1, vfx: { hit: 'invasion-affliction' } });
    }
    return applied;
}

function demonRealmNpcDamage(run, pct) {
    if (!(pct > 0)) return 0;
    var stage = demonRealmCurrentStage(run);
    return monsterStatsFor(stage, false, false).atk * ZONES[demonRealmZone(stage)].atkMult * pct / 100;
}

function demonRealmHurtByNpc(run, pct, element, mode) {
    return demonRealmDamagePlayer(run, demonRealmNpcDamage(run, pct), element, mode || 'life');
}

function demonRealmFieldDamage(run, at) {
    var st = getStats();
    var ratio = FIELD.player.hp / st.hp;
    DEMON_REALM_CONFIG.categories.field.forEach(function (id) {
        if (!run.effects[id]) return;
        var p = demonRealmParams(id);
        var pct = p.hpPct;
        var elements = p.elements;
        switch (id) {
            case 'field-14':
                var period = Math.floor(at / p.elementPeriodSec);
                if (!run.fieldElement || run.fieldElement.period !== period) {
                    var previous = run.fieldElement && run.fieldElement.element;
                    run.fieldElement = { period: period, element: demonRealmPick(ELEMENTS.filter(function (key) { return key !== previous; })) };
                }
                elements = [run.fieldElement.element];
                break;
            case 'field-15': pct = Math.min(p.capPct, pct + Math.floor(at / p.rampPeriodSec) * p.increasePctPoints); break;
            case 'field-16': if (Math.abs(at % p.burstPeriodSec) < 1e-6) pct = p.burstPct; break;
            case 'field-17': if (ratio * 100 < p.lowHpThresholdPct) pct = p.lowHpDamagePct; break;
            case 'field-18': pct += (p.capPct - pct) * Math.max(0, 1 - ratio); break;
            case 'field-19':
                elements = [ELEMENTS.reduce(function (weak, el) {
                    return (st.resist[el] || 0) < (st.resist[weak] || 0) ? el : weak;
                })];
                break;
        }
        elements.forEach(function (element) { demonRealmDamagePlayer(run, st.hp * pct / 100, element); });
    });
}

function demonRealmStack(run, id, key, amount, seconds, maximum) {
    var bucket = run.counters[id] || (run.counters[id] = []);
    for (var i = bucket.length - 1; i >= 0; i--) if (bucket[i].expires <= run.elapsed) bucket.splice(i, 1);
    var matching = bucket.filter(function (stack) { return stack.key === key; });
    if (matching.length >= maximum) bucket.splice(bucket.indexOf(matching[0]), 1);
    bucket.push({ key: key, amount: amount, expires: run.elapsed + seconds });
    run.statRevision = (run.statRevision || 0) + 1;
}

function demonRealmStackAmount(run, id, key) {
    return (run.counters[id] || []).reduce(function (amount, stack) {
        return stack.key === key && stack.expires > run.elapsed ? amount + stack.amount : amount;
    }, 0);
}

function demonRealmInitEffects(run) {
    run.skillSeals = [];
    demonRealmInitSeals(run);
    run.mobStats = new WeakMap();
    run.clockSerial = 0;
    var here = bfPlayerPos();
    run.lastPos = { x: here.x, y: here.y };
    markStatsDirty();
    if (typeof clearSkills2LevelsCache === 'function') clearSkills2LevelsCache();
}

function demonRealmStatReductions(st) {
    var run = demonRealmRun();
    if (!run || run.stopped) return st;
    var memo = run.statMemo;
    if (memo && memo.source === st && memo.at === run.elapsed && memo.revision === run.statRevision) return memo.result;
    var out = Object.assign({}, st);
    var reductions = { 'stats-01': ['hp'], 'stats-02': ['mp'], 'stats-04': ['def', 'mdef'],
        'stats-10': ['aspd'], 'stats-12': ['critRate'], 'stats-13': ['hit', 'evasion'] };
    Object.keys(reductions).forEach(function (id) {
        var effect = demonRealmEffect(id);
        if (!effect) return;
        reductions[id].forEach(function (key) { out[key] *= demonRealmFraction(effect.reductionPct); });
    });
    var crit = demonRealmEffect('stats-12');
    if (crit) out.critDmg = DERIVED_COEF.critDmgBase + (st.critDmg - DERIVED_COEF.critDmgBase) * demonRealmFraction(crit.reductionPct);
    var res = (demonRealmEffect('stats-06') || {}).resistanceReductionPctPoints || 0;
    res += demonRealmStackAmount(run, 'enemy-16', 'all');
    out.resist = Object.assign({}, st.resist);
    ELEMENTS.forEach(function (el) {
        out.resist[el] -= res + demonRealmStackAmount(run, 'player-29', el);
    });
    var def = demonRealmFraction(demonRealmStackAmount(run, 'enemy-11', 'def'));
    out.def *= def;
    out.mdef *= def;
    out.hp = Math.max(1, out.hp * demonRealmFraction(demonRealmStackAmount(run, 'player-27', 'hp')));
    run.statMemo = { source: st, at: run.elapsed, revision: run.statRevision, result: out };
    return out;
}

function demonRealmRate(id, field) {
    var cfg = demonRealmEffect(id);
    return cfg ? 1 + cfg[field] / 100 : 1;
}

function demonRealmHealing(p, amount, st, opts) {
    var run = demonRealmRun();
    if (!run || !p || FIELD.player !== p) return amount;
    if (run.effects['stats-26']) return 0;
    var penalty = demonRealmEffect('stats-07');
    if (penalty) amount *= demonRealmFraction(penalty.reductionPct);
    var actual = Math.min(amount, Math.max(0, st.hp - p.hp));
    if (!(actual > 0)) return amount;
    var id = opts && opts.drain ? 'player-13' : !(opts && opts.noShield) ? 'player-12' : '';
    var cfg = id && demonRealmEffect(id);
    if (cfg) {
        demonRealmQueueDot(run, demonRealmNpcDamage(run, cfg.npcDamagePct), cfg.durationSec, cfg.element);
    }
    return amount;
}

function demonRealmShieldAmount(p, amount) {
    var run = demonRealmRun();
    if (!run || FIELD.player !== p) return amount;
    if (run.effects['stats-27']) return 0;
    var cfg = demonRealmEffect('stats-09');
    return cfg ? amount * demonRealmFraction(cfg.reductionPct) : amount;
}

function demonRealmShieldGain(p, amount) {
    var run = demonRealmRun();
    var cfg = demonRealmEffect('player-11');
    if (run && cfg && FIELD.player === p && amount > 0) demonRealmHurtByNpc(run, cfg.npcDamagePct);
}

function demonRealmQueueDot(run, damage, time, element) {
    var dots = run.counters.dots || (run.counters.dots = []);
    if (damage > 0 && time > 0) dots.push({ dps: damage / time, remaining: time, element: element });
}

function demonRealmRepeat(run, id, interval, callback) {
    if (!run.effects[id]) return;
    if (!(run.clocks[id] >= 0)) run.clocks[id] = interval();
    if (run.elapsed + 1e-7 >= run.clocks[id]) {
        run.clocks[id] = run.elapsed + interval();
        callback();
    }
}

function demonRealmCreateHazards(run, id, location, attackParams) {
    var cfg = attackParams || demonRealmParams(id);
    var player = bfPlayerPos();
    var origin = location || player;
    var count = cfg.countMin ? cfg.countMin + Math.floor(Math.random() * (cfg.countMax - cfg.countMin + 1)) : cfg.count || 1;
    var radius = bfMeterPx(cfg.radiusM);
    var spread = bfMeterPx(cfg.spreadM || 0);
    var projectile = ['hazard-14', 'hazard-19', 'enemy-04', 'enemy-05', 'enemy-20'].indexOf(id) >= 0;
    var follows = ['hazard-06', 'hazard-19', 'enemy-04', 'enemy-05', 'enemy-20'].indexOf(id) >= 0;
    var randomField = ['hazard-05', 'hazard-08', 'hazard-12', 'hazard-16', 'hazard-18'].indexOf(id) >= 0;
    var line = ['hazard-12', 'hazard-13', 'hazard-17'].indexOf(id) >= 0;
    var angles = Array.from({ length: count }, function (_, i) { return i / count * Math.PI * 2; });
    var offset = Math.random() * Math.PI * 2;
    if (id === 'hazard-13') offset = Math.random() < 0.5 ? 0 : Math.PI / 2;
    var points = angles.map(function (angle) {
        var dist = (location ? 0 : projectile || id === 'hazard-13' ? DEMON_REALM_CONFIG.rules.spawnRadiusM * 0.7 : 0);
        if (randomField || (count > 1 && !projectile && id !== 'hazard-10')) dist += cfg.spreadM * Math.sqrt(Math.random());
        return { x: origin.x + Math.cos(angle + offset) * bfMeterPx(dist),
            y: origin.y + Math.sin(angle + offset) * bfMeterPx(dist) };
    });
    points.forEach(function (point, index) {
        var delay = (cfg.delaySec || cfg.telegraphSec || 0) + (cfg.burstIntervalSec || 0) * index;
        var end = run.elapsed + delay + (cfg.durationSec || 0);
        var next = points[(index + 1) % points.length];
        var angle = Math.atan2(player.y - point.y, player.x - point.x);
        var hazard = {
            id: ++run.clockSerial, effect: id, x: point.x, y: point.y, r: radius,
            activate: run.elapsed + delay, expires: end, tick: run.elapsed + delay,
            element: demonRealmElement(cfg.element) || demonRealmPick(ELEMENTS),
            damage: demonRealmNpcDamage(run, cfg.npcDamagePct), interval: cfg.tickSec || DEMON_REALM_CONFIG.rules.fieldDamageIntervalSec,
            moving: follows || projectile || id === 'hazard-13', follows: follows || id === 'hazard-13',
            speed: bfMeterPx(cfg.moveMPerSec || 0), angle: angle, projectile: projectile,
            pull: bfMeterPx(cfg.pullMPerSec || 0), freeze: cfg.freezeSec || 0, persistent: cfg.durationSec > 0,
            triggerR: bfMeterPx(cfg.triggerRadiusM || 0), line: line, rotation: cfg.rotationTurns || 0
        };
        if (line) {
            hazard.width = bfMeterPx(cfg.lineWidthM);
            hazard.angle = id === 'hazard-12' ? Math.atan2(next.y - point.y, next.x - point.x) : offset;
            hazard.length = id === 'hazard-12' ? Math.hypot(next.x - point.x, next.y - point.y) : bfMeterPx(cfg.lineLengthM) || radius;
            if (id === 'hazard-13') {
                hazard.x -= Math.cos(offset) * hazard.length / 2;
                hazard.y -= Math.sin(offset) * hazard.length / 2;
            }
        }
        if (id === 'hazard-13') hazard.direction = angle;
        if (id === 'hazard-14') hazard.x += Math.cos(angle) * (spread - spread / 2);
        run.zones.push(hazard);
    });
}

function demonRealmHazards(run, dt) {
    var player = bfPlayerPos();
    run.zones = run.zones.filter(function (zone) {
        if (run.elapsed < zone.activate) return true;
        if (run.elapsed > zone.expires && zone.persistent) return false;
        var dx = player.x - zone.x, dy = player.y - zone.y;
        var distance = Math.hypot(dx, dy);
        if (zone.moving && distance > 0) {
            var direction = zone.follows ? Math.atan2(dy, dx) : zone.angle;
            if (zone.effect === 'hazard-13') direction = zone.direction;
            var travel = zone.follows && zone.effect !== 'hazard-13' ? Math.min(distance, zone.speed * dt) : zone.speed * dt;
            zone.x += Math.cos(direction) * travel;
            zone.y += Math.sin(direction) * travel;
            dx = player.x - zone.x;
            dy = player.y - zone.y;
            distance = Math.hypot(dx, dy);
        }
        if (zone.rotation) zone.angle += dt * zone.rotation * Math.PI * 2 / (zone.expires - zone.activate);
        var hit = distance <= (zone.triggerR || zone.r);
        if (zone.line) {
            var forward = dx * Math.cos(zone.angle) + dy * Math.sin(zone.angle);
            var cross = dy * Math.cos(zone.angle) - dx * Math.sin(zone.angle);
            hit = forward >= 0 && forward <= zone.length && Math.abs(cross) <= zone.width / 2;
        }
        if (zone.pull > 0 && hit && distance > 0) {
            var pull = Math.min(distance, zone.pull * dt) / distance;
            player.x -= dx * pull;
            player.y -= dy * pull;
        }
        if (hit && run.elapsed >= zone.tick) {
            demonRealmDamagePlayer(run, zone.damage, zone.element, 'combat');
            if (zone.freeze) {
                applyStatus(FIELD.player, 'sgFrozen', { dur: zone.freeze });
                applyEffect(FIELD.player, 'stun', zone.freeze);
            }
            zone.tick = run.elapsed + zone.interval;
            if (zone.projectile || zone.triggerR > 0) return false;
        }
        return zone.persistent;
    });
}

function demonRealmEnemySpawned(run, enemy) {
    var aspd = demonRealmEffect('enemy-09');
    run.mobStats.set(enemy, { aspd: enemy.aspd, resist: enemy.resist, revenge: [] });
    if (aspd) enemy.aspd *= 1 + aspd.attackSpeedIncreasePct / 100;
}

function demonRealmEnemyAttack(enemy, cfg) {
    var run = demonRealmRun();
    if (!run || !enemy || !enemy._demonWave) return cfg;
    var mult = demonRealmRate('enemy-08', 'attackIncreasePct');
    var low = demonRealmEffect('enemy-17');
    if (low && enemy.hp / enemy.maxHp * 100 < low.hpThresholdPct) mult *= 1 + low.attackIncreasePct / 100;
    var rt = run.mobStats.get(enemy);
    if (rt) mult *= 1 + rt.revenge.filter(function (stack) { return stack.expires > run.elapsed; }).reduce(function (sum, stack) {
        return sum + stack.amount;
    }, 0) / 100;
    cfg.atk *= mult;
    if (cfg.elemAtk && mult !== 1) {
        cfg.elemAtk = Object.assign({}, cfg.elemAtk);
        Object.keys(cfg.elemAtk).forEach(function (key) { cfg.elemAtk[key] *= mult; });
    }
    var crit = demonRealmEffect('enemy-10');
    if (crit) {
        cfg.critRate += crit.critChancePctPoints;
        cfg.critDmg *= 1 + crit.critDamageIncreasePct / 100;
    }
    return cfg;
}

function demonRealmEnemyMoved(run, enemy) {
    var rt = run.mobStats.get(enemy);
    if (!rt) return;
    var speed = demonRealmRate('enemy-09', 'attackSpeedIncreasePct');
    var low = demonRealmEffect('enemy-17');
    if (low && enemy.hp / enemy.maxHp * 100 < low.hpThresholdPct) speed *= 1 + low.attackSpeedIncreasePct / 100;
    enemy.aspd = rt.aspd * speed;
    if (run.resistCycle) {
        enemy.resist = Object.assign({}, rt.resist);
        var cfg = demonRealmParams('special-12');
        enemy.resist[run.resistCycle[0]] = (enemy.resist[run.resistCycle[0]] || 0) + cfg.highResistancePctPoints;
        enemy.resist[run.resistCycle[1]] = (enemy.resist[run.resistCycle[1]] || 0) - cfg.lowResistancePctPoints;
    }
}

function demonRealmEnemyHit(run, enemy, out, shieldWasUp) {
    var p = FIELD.player;
    var st = getStats();
    var cfg;
    if (out.miss) {
        cfg = demonRealmEffect('player-21');
        if (cfg) p.mp = Math.max(0, p.mp - st.mp * cfg.mpPct / 100);
        return;
    }
    if (out.invuln) return;
    cfg = demonRealmEffect('enemy-11');
    if (cfg) demonRealmStack(run, 'enemy-11', 'def', cfg.defenseReductionPct, cfg.durationSec, cfg.maxStacks);
    cfg = demonRealmEffect('enemy-12');
    if (cfg) enemy.hp = Math.min(enemy.maxHp, enemy.hp + demonRealmHurtByNpc(run, cfg.npcDamagePct));
    cfg = demonRealmEffect('enemy-13');
    if (cfg) p.mp = Math.max(0, p.mp - st.mp * cfg.mpPct / 100);
    ['enemy-14', 'enemy-15', 'enemy-16'].forEach(function (id) {
        var effect = demonRealmEffect(id);
        if (effect) demonRealmStack(run, id, effect.element || 'all', effect.npcDamagePct ?? effect.resistanceReductionPctPoints,
            effect.durationSec, effect.maxStacks);
    });
    cfg = demonRealmEffect('enemy-19');
    if (cfg && shieldWasUp && !(p.shield > 0)) demonRealmHurtByNpc(run, cfg.npcDamagePct, null, 'combat');
    cfg = demonRealmEffect('player-22');
    if (cfg && out.blocked) demonRealmHurtByNpc(run, cfg.npcDamagePct, cfg.element);
}

function demonRealmEnemyHitDamage(enemy, amount, cfg, elementParts, damageBase) {
    var run = demonRealmRun();
    if (!run || !enemy || !(amount > 0) || !enemy._demonWave) return;
    var reflect = demonRealmEffect('enemy-06');
    if (reflect) demonRealmHurtByNpc(run, reflect.npcDamagePct, 'physical');
    reflect = demonRealmEffect('enemy-07');
    if (reflect && damageBase > 0 && elementParts) {
        Object.keys(elementParts).forEach(function (element) {
            demonRealmHurtByNpc(run, reflect.npcDamagePct * elementParts[element] / damageBase, element);
        });
    } else if (reflect && cfg && (cfg.skillElem || cfg.elem)) {
        demonRealmHurtByNpc(run, reflect.npcDamagePct, cfg.skillElem || cfg.elem);
    }
    var retaliation = demonRealmEffect('enemy-20');
    var rt = run.mobStats.get(enemy);
    if (retaliation && rt && amount / enemy.maxHp * 100 > retaliation.hitThresholdHpPct && !(rt.counterAt > run.elapsed)) {
        rt.counterAt = run.elapsed + retaliation.cooldownSec;
        demonRealmCreateHazards(run, 'enemy-20', enemy.pos);
    }
    var friendly = demonRealmEffect('special-04');
    if (friendly && cfg && cfg.isSkill) {
        demonRealmHurtByNpc(run, friendly.npcDamagePct, cfg.skillElem);
    }
}

function demonRealmGuardian(run, target, amount) {
    if (!target._demonWave) return amount;
    if (run.immortalUntil > run.elapsed) return 0;
    if (run.effects['special-09'] && !target._demonGuardian && !target._demonAltar &&
        liveFieldEnemies().some(function (enemy) { return enemy._demonGuardian; })) return 0;
    if (!run.link || run.link.indexOf(target) < 0) return amount;
    var partners = run.link.filter(function (entity) { return entity !== target && entity.hp > 0; });
    var shared = amount / (partners.length + 1);
    partners.forEach(function (other) { other.hp = Math.max(0, other.hp - shared); });
    return shared;
}

function demonRealmAddSpecial(run, source, type, count, setup) {
    var wave = Math.max(1, run.wave);
    var stage = demonRealmWaveStage(run, wave);
    var enemies = [];
    var home = source ? source.pos : bfPlayerPos();
    for (var i = 0; i < count; i++) {
        var entity = demonRealmNewEnemy(stage, demonRealmZone(stage), type, ++FIELD_ELITE_GROUP_SEQ, count);
        var angle = i * Math.PI * 2 / count;
        var distance = bfMeterPx(source ? DEMON_REALM_CONFIG.rules.groupSpreadM : DEMON_REALM_CONFIG.rules.spawnRadiusM);
        entity.pos = { x: home.x + Math.cos(angle) * distance, y: home.y + Math.sin(angle) * distance };
        entity._demonWave = source ? source._demonWave : wave;
        demonRealmEnemySpawned(run, entity);
        if (setup) setup(entity);
        enemies.push(entity);
    }
    return addFieldEnemies(enemies);
}

function demonRealmReviveEnemy(run, enemy) {
    if (enemy._demonAltar) return false;
    var revives = demonRealmEffect('special-02');
    var rt = run.mobStats.get(enemy);
    if (revives && rt && (rt.revives || 0) < revives.reviveCount) {
        rt.revives = (rt.revives || 0) + 1;
        enemy.hp = enemy.maxHp * revives.reviveHpPct / 100;
        reviveFieldEnemy(enemy);
        return true;
    }
    return false;
}

function demonRealmEnemyDeath(run, enemy) {
    if (enemy._demonAltar || enemy._demonDeathChecked) return;
    enemy._demonDeathChecked = true;
    for (var i = 1; i <= 5; i++) {
        var id = 'enemy-0' + i;
        if (run.effects[id] && enemy.pos) demonRealmCreateHazards(run, id, enemy.pos);
    }
    var revenge = demonRealmEffect('enemy-18');
    if (revenge && enemy.pos) {
        liveFieldEnemies().forEach(function (nearby) {
            var live = run.mobStats.get(nearby);
            if (!live || !nearby.pos || Math.hypot(nearby.pos.x - enemy.pos.x, nearby.pos.y - enemy.pos.y) > bfMeterPx(revenge.radiusM)) return;
            live.revenge = live.revenge.filter(function (x) { return x.expires > run.elapsed; });
            if (live.revenge.length >= revenge.maxStacks) live.revenge.shift();
            live.revenge.push({ expires: run.elapsed + revenge.durationSec, amount: revenge.attackIncreasePct });
        });
    }
    var split = demonRealmEffect('special-05');
    if (split && enemy.pos && !enemy.elite && !enemy.isBoss && (enemy._demonSplit || 0) < split.maxSplitDepth) {
        demonRealmAddSpecial(run, enemy, 'normal', split.splitCount, function (child) {
            child._demonSplit = (enemy._demonSplit || 0) + 1;
            child.maxHp *= split.childHpMultiplier;
            child.hp = child.maxHp;
            child.atk *= split.childDamageMultiplier;
            child._bodyR = bfEntityRadius(enemy) * Math.sqrt(split.childHpMultiplier);
        });
    }
    run.kills = (run.kills || 0) + 1;
    var kill = demonRealmEffect('player-15');
    if (kill && run.kills % kill.killCount === 0) demonRealmHurtByNpc(run, kill.npcDamagePct, kill.element);
    var fusion = demonRealmEffect('special-19');
    if (fusion && run.kills % fusion.deathCount === 0) {
        demonRealmAddSpecial(run, enemy.pos ? enemy : null, 'elite_adv', 1, function (fused) {
            fused.maxHp *= fusion.hpMultiplier;
            fused.hp = fused.maxHp;
            fused.atk *= fusion.damageMultiplier;
        });
    }
    var pair = run.twinPairs && run.twinPairs.get(enemy);
    if (pair) pair.downAt[enemy._demonTwinIndex] = run.elapsed;
}

function demonRealmSpecials(run, dt) {
    function every(id, callback) {
        var cfg = demonRealmEffect(id);
        if (cfg) demonRealmRepeat(run, id, function () { return cfg.repeatSec; }, function () { callback(cfg); });
    }
    var living = liveFieldEnemies();
    every('special-03', function (cfg) { demonRealmAddSpecial(run, null, 'boss', cfg.bossCount); });
    every('special-08', function (cfg) { demonRealmAddSpecial(run, null, 'normal', cfg.count); });
    every('special-12', function () {
        var upper = demonRealmPick(ELEMENTS);
        run.resistCycle = [upper, demonRealmPick(ELEMENTS.filter(function (el) { return el !== upper; }))];
    });
    every('special-13', function (cfg) { run.immortalUntil = run.elapsed + cfg.durationSec; });
    every('special-15', function (cfg) { run.nightUntil = run.elapsed + cfg.durationSec; FIELD.player._lockTarget = null; });
    every('special-16', function () { demonRealmRemovePlayerBuffs(); });
    every('special-17', function () {
        var candidates = living.filter(function (entity) { return !entity.isBoss && !entity._demonAltar; });
        if (!candidates.length) return;
        var selected = demonRealmPick(candidates);
        var stage = demonRealmWaveStage(run, selected._demonWave || run.wave);
        var replacement = demonRealmNewEnemy(stage, demonRealmZone(stage), selected.elite ? 'boss' : 'elite', selected._gid, 1);
        replacement._demonWave = selected._demonWave;
        replacement._demonGuardian = selected._demonGuardian;
        replacement.pos = selected.pos;
        demonRealmEnemySpawned(run, replacement);
        FIELD.monsters = fieldEnemyList().map(function (enemy) { return enemy === selected ? replacement : enemy; });
        markFieldEnemyFloatTargets(FIELD.monsters);
        syncFieldPrimary();
    });
    every('special-18', function (cfg) {
        demonRealmAddSpecial(run, null, 'normal', 1, function (altar) {
            altar._demonAltar = true;
            altar.name = DEMON_REALM_CONFIG.effects['special-18'].name;
            altar.maxHp *= cfg.altarHpMultiplier;
            altar.hp = altar.maxHp;
            altar.atk = 0;
        });
    });
    every('special-20', function (cfg) {
        if ((run.extraEffects || 0) >= cfg.maxExtraEffects) return;
        var pool = Object.keys(DEMON_REALM_CONFIG.effects).filter(function (id) { return !run.effects[id]; });
        var selected = demonRealmPick(pool);
        if (!selected) return;
        run.effects[selected] = true;
        run.extraEffects = (run.extraEffects || 0) + 1;
        if (selected === 'special-14') run.deadline = Math.min(run.deadline, run.elapsed + demonRealmParams(selected).limitSec);
        if (selected === 'stats-14' || selected === 'stats-24') demonRealmInitSeals(run);
        if (typeof clearSkills2LevelsCache === 'function') clearSkills2LevelsCache();
        markStatsDirty();
    });
    var altar = demonRealmEffect('special-18');
    if (altar) {
        living.filter(function (entity) { return entity._demonAltar; }).forEach(function (entity) {
            living.forEach(function (target) {
                if (!target._demonAltar && Math.hypot(target.pos.x - entity.pos.x, target.pos.y - entity.pos.y) <= bfMeterPx(altar.radiusM)) {
                    target.hp = Math.min(target.maxHp, target.hp + target.maxHp * altar.healHpPctPerSec * dt / 100);
                }
            });
        });
    }
    if (run.effects['special-10'] && (!run.link || run.link.some(function (m) { return m.hp <= 0; }))) {
        var pool = living.filter(function (m) { return !m._demonAltar; });
        var link = [];
        while (link.length < demonRealmParams('special-10').linkCount && pool.length) {
            var index = Math.floor(Math.random() * pool.length);
            link.push(pool.splice(index, 1)[0]);
        }
        run.link = link.length >= 2 ? link : null;
    }
    demonRealmTwinCheck(run);
    living.forEach(function (enemy) { demonRealmEnemyMoved(run, enemy); });
}

function demonRealmTwinCheck(run) {
    var cfg = demonRealmEffect('special-11');
    if (!cfg || !run.twins) return;
    run.twins = run.twins.filter(function (pair) {
        if (pair.downAt.every(function (at) { return at != null; }) &&
            Math.max.apply(null, pair.downAt) - Math.min.apply(null, pair.downAt) <= cfg.windowSec) return false;
        pair.members.forEach(function (entity, i) {
            if (pair.downAt[i] == null || run.elapsed - pair.downAt[i] < cfg.windowSec) return;
            pair.downAt[i] = null;
            entity._demonDeathChecked = false;
            entity.hp = entity.maxHp * cfg.reviveHpPct / 100;
            if (fieldEnemyList().indexOf(entity) < 0) addFieldEnemies([entity]);
            reviveFieldEnemy(entity);
        });
        return true;
    });
}

function demonRealmRemovePlayerBuffs() {
    var p = FIELD.player;
    Object.keys(p.buffs || {}).forEach(function (key) {
        var cfg = statusDef(p.buffs[key].sid || key);
        if (cfg && (cfg.beneficial === true || cfg.kind === 'buff' || cfg.type === 'buff')) delete p.buffs[key];
    });
    Object.keys(p.effects || {}).forEach(function (key) {
        var cfg = statusDef(key);
        if (cfg && cfg.kind === 'buff') delete p.effects[key];
    });
    markStatsDirty();
}

function demonRealmInitSeals(run) {
    var equipment = demonRealmEffect('stats-14');
    if (equipment && !run.equipSeals) {
        var equipped = SLOT_LIST.filter(function (key) { return G.equipment[key]; });
        run.equipSeals = [];
        while (equipped.length && run.equipSeals.length < equipment.slotCount) {
            var index = Math.floor(Math.random() * equipped.length);
            run.equipSeals.push(equipped.splice(index, 1)[0]);
        }
    }
    var cfg = demonRealmEffect('stats-24');
    if (!cfg || run.skillSeals.length) return;
    var slots = Array.from({ length: cfg.eligibleSlots }, function (_, i) { return i; });
    while (slots.length && run.skillSeals.length < cfg.slotCount) {
        var i = Math.floor(Math.random() * slots.length);
        run.skillSeals.push(slots.splice(i, 1)[0]);
    }
}

function demonRealmSkillSealed(gid) {
    var run = demonRealmRun();
    return !!(run && run.skillSeals && run.skillSeals.some(function (slot) {
        return (G.player.loadout || [])[slot] === 'sg:' + gid;
    }));
}

function demonRealmSkillLevels(levels, gid) {
    if (demonRealmSkillSealed(gid)) return levels.map(function () { return 0; });
    var cfg = demonRealmEffect('stats-23');
    return cfg ? levels.map(function (level) {
        return level > 0 ? Math.max(cfg.minLevel, Math.floor(level * demonRealmFraction(cfg.reductionPct))) : 0;
    }) : levels;
}

function demonRealmOnCast(p, gid, element, mana, ult) {
    var run = demonRealmRun();
    if (!run || FIELD.player !== p || run.stopped) return;
    var cfg;
    element = demonRealmElement(element);
    for (var i = 1; i <= 8; i++) {
        cfg = demonRealmEffect('player-0' + i);
        if (cfg && demonRealmElement(cfg.element) === element) demonRealmHurtByNpc(run, cfg.npcDamagePct, element);
    }
    cfg = demonRealmEffect('player-09');
    if (cfg) demonRealmStack(run, 'player-09', 'bleed', cfg.npcDamagePct, cfg.durationSec, cfg.maxStacks);
    cfg = demonRealmEffect('player-10');
    if (cfg && mana > 0) demonRealmHurtByNpc(run, cfg.npcDamagePct, cfg.element);
    cfg = demonRealmEffect('player-16');
    if (cfg) {
        var recent = (run.counters.casts || []).filter(function (time) { return time > run.elapsed - cfg.windowSec; });
        recent.push(run.elapsed);
        if (recent.length > cfg.castCountThreshold) {
            demonRealmHurtByNpc(run, cfg.npcDamagePct, cfg.element);
            recent.length = 0;
        }
        run.counters.casts = recent;
    }
    cfg = demonRealmEffect('player-17');
    if (cfg && ult) demonRealmHurtByNpc(run, cfg.npcDamagePct);
    cfg = demonRealmEffect('player-18');
    if (cfg) {
        var chain = run.counters.element || { key: '', count: 0 };
        chain.count = element && chain.key === element ? chain.count + 1 : 1;
        chain.key = element;
        if (element && chain.count >= cfg.castCount) {
            demonRealmHurtByNpc(run, cfg.npcDamagePct, element);
            chain.count = 0;
        }
        run.counters.element = chain;
    }
    cfg = demonRealmEffect('player-27');
    if (cfg) {
        demonRealmStack(run, 'player-27', 'hp', cfg.maxHpReductionPct, cfg.durationSec, cfg.maxStacks);
        p.hp = Math.min(p.hp, getStats().hp);
    }
    cfg = demonRealmEffect('player-28');
    if (cfg) {
        var fatigue = run.counters.fatigue || { key: '', count: 0 };
        if (fatigue.key !== gid) fatigue = { key: gid, count: 0 };
        if (fatigue.count >= cfg.castCount && p.skillCds && p.skillCds['sg:' + gid] > 0) {
            p.skillCds['sg:' + gid] *= 1 + cfg.cooldownIncreasePct / 100;
            fatigue.count = 0;
        } else fatigue.count++;
        run.counters.fatigue = fatigue;
    }
    cfg = demonRealmEffect('player-29');
    if (cfg && element) demonRealmStack(run, 'player-29', element, cfg.resistanceReductionPctPoints, cfg.durationSec, cfg.maxStacksPerElement);
    cfg = demonRealmEffect('player-30');
    if (cfg && p.hp / getStats().hp * 100 < cfg.hpThresholdPct) demonRealmHurtByNpc(run, cfg.npcDamagePct);
}

function demonRealmPlayerCrit(run) {
    var cfg = demonRealmEffect('player-14');
    if (!cfg) return;
    var hits = (run.counters.crit || []).filter(function (at) { return at > run.elapsed - 1; });
    if (hits.length < cfg.maxPerSec) {
        hits.push(run.elapsed);
        demonRealmHurtByNpc(run, cfg.npcDamagePct);
    }
    run.counters.crit = hits;
}

function demonRealmPlayerControl(target, duration, applied) {
    var run = demonRealmRun();
    if (!run || !target._demonWave) return duration;
    var cfg = demonRealmEffect('stats-30');
    if (!applied) return cfg ? duration * demonRealmFraction(cfg.reductionPct) : duration;
    cfg = demonRealmEffect('player-20');
    if (cfg && !(run.controlReady > run.elapsed) && !effectActive(FIELD.player, 'invuln')) {
        run.controlReady = run.elapsed + cfg.cooldownSec;
        run.controlSlowUntil = run.elapsed + cfg.durationSec;
    }
    return duration;
}

function demonRealmControlSlow(player) {
    var run = demonRealmRun();
    return run && FIELD.player === player && run.controlSlowUntil > run.elapsed
        ? demonRealmFraction(demonRealmParams('player-20').slowPct) : 1;
}

function demonRealmPlayerSummon(p, count) {
    var run = demonRealmRun();
    var cfg = demonRealmEffect('player-26');
    if (run && cfg && FIELD.player === p) demonRealmHurtByNpc(run, cfg.npcDamagePct * count);
}

function demonRealmSkillTarget(p, cast, target) {
    var run = demonRealmRun();
    var cfg = demonRealmEffect('player-24');
    if (!run || !cfg || FIELD.player !== p || !cast || !target._demonWave) return;
    if (!run.targetsByCast) run.targetsByCast = new WeakMap();
    var hit = run.targetsByCast.get(cast);
    if (!hit) {
        hit = new Set();
        run.targetsByCast.set(cast, hit);
    }
    if (hit.has(target)) return;
    hit.add(target);
    if (hit.size === cfg.targetCountThreshold + 1) demonRealmHurtByNpc(run, cfg.npcDamagePct);
}

function demonRealmPlayerLoot(count) {
    var run = demonRealmRun();
    var cfg = demonRealmEffect('player-23');
    if (run && cfg && count) demonRealmHurtByNpc(run, cfg.npcDamagePct * count, cfg.element);
}

function demonRealmTickEffects(run, dt) {
    var rules = DEMON_REALM_CONFIG.rules;
    var st = getStats();
    var p = FIELD.player;
    p.hp = Math.min(st.hp, p.hp);
    p.mp = Math.min(st.mp, p.mp);
    if (run.effects['stats-27']) p.shield = p.shieldMax = 0;
    var player = bfPlayerPos();
    var move = demonRealmEffect('player-19');
    if (move) {
        run.distance = (run.distance || 0) + Math.hypot(player.x - run.lastPos.x, player.y - run.lastPos.y);
        var interval = bfMeterPx(move.distanceM);
        if (interval > 0 && run.distance >= interval) {
            var count = Math.floor(run.distance / interval);
            run.distance -= count * interval;
            demonRealmHurtByNpc(run, move.npcDamagePct * count, move.element);
        }
    }
    run.lastPos = { x: player.x, y: player.y };
    var dots = run.counters.dots;
    if (dots) run.counters.dots = dots.filter(function (dot) {
        demonRealmDamagePlayer(run, dot.dps * Math.min(dt, dot.remaining), dot.element, 'life');
        dot.remaining -= dt;
        return dot.remaining > 0;
    });
    while (run.elapsed + 1e-7 >= run.nextFieldDamage) {
        demonRealmFieldDamage(run, run.nextFieldDamage);
        demonRealmHurtByNpc(run, demonRealmStackAmount(run, 'enemy-14', 'poison'), 'poison');
        demonRealmHurtByNpc(run, demonRealmStackAmount(run, 'enemy-15', 'physical'), 'physical');
        demonRealmHurtByNpc(run, demonRealmStackAmount(run, 'player-09', 'bleed'));
        var area = demonRealmEffect('player-25');
        if (area && typeof SKILL2_RT !== 'undefined' && SKILL2_RT.grounds) {
            demonRealmHurtByNpc(run, area.npcDamagePct * SKILL2_RT.grounds.length);
        }
        run.nextFieldDamage += rules.fieldDamageIntervalSec;
    }
    DEMON_REALM_CONFIG.categories.hazard.forEach(function (id) {
        var cfg = demonRealmEffect(id);
        if (!cfg) return;
        demonRealmRepeat(run, id, function () {
            return cfg.repeatSecMin ? cfg.repeatSecMin + Math.random() * (cfg.repeatSecMax - cfg.repeatSecMin) : cfg.repeatSec;
        }, function () { demonRealmCreateHazards(run, cfg.choices ? demonRealmPick(cfg.choices) : id); });
    });
    demonRealmHazards(run, dt);
    if (p.hp > 0) demonRealmSpecials(run, dt);
}
