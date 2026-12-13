'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { compile } = require('../tools/demon-realm-config.cjs');

const root = path.resolve(__dirname, '..');
const worker = path.join(root, 'js', 'worker');

function game(random = 0, unlocked = true) {
    const wire = [];
    let now = Date.now();
    const clock = class extends Date { static now() { return now; } };
    const context = vm.createContext({ console, Date: clock, Math: Object.create(Math), performance,
        postMessage(message) { wire.push(message); }, setTimeout() { return 0; }, clearTimeout() {},
        setInterval() { return 0; }, clearInterval() {} });
    context.self = context;
    context.Math.random = () => random;
    context.location = { search: '', hostname: 'localhost' };
    context.importScripts = (...files) => {
        for (const file of files) {
            const resolved = path.join(worker, file.split('?')[0]);
            vm.runInContext(fs.readFileSync(resolved, 'utf8'), context, { filename: resolved });
        }
    };
    context.importScripts('sim.worker.js');
    context.boot({ maxRunId: 1 });
    if (unlocked) {
        context.markZoneCleared('desert', 100);
        context.markZoneCleared('Icefield', 150);
    }
    return { context, wire, advance(ms) { now += ms; } };
}

function readyPortal(c) {
    c.demonRealmPortalTick();
    if (!c.G.demonRealm.portal) {
        c.G.demonRealm.nextPortalAt = c.Date.now();
        c.demonRealmPortalTick();
    }
    return c.G.demonRealm.portal;
}

function start(c) {
    const portal = readyPortal(c);
    assert.ok(portal);
    assert.equal(c.runCommand('invasion.start', { id: portal.id }, false).result, null);
    return c.demonRealmRun();
}

test('the native configuration has all 140 effects and weighted draws are unique in each category', () => {
    const csv = fs.readFileSync(path.join(root, 'config', 'CSV', 'demon_realm_effect.csv'), 'utf8');
    const config = compile(csv);
    const { context: c } = game();
    assert.equal(Object.keys(config.effects).length, 140);
    for (const [difficulty, limits] of Object.entries(config.difficulties)) {
        for (const roll of [0, 0.999]) {
            const effects = c.demonRealmRollEffects(difficulty, () => roll);
            assert.equal(new Set(effects).size, effects.length);
            const expected = roll ? limits.effectCountMax : limits.effectCountMin;
            for (const category of Object.keys(config.categories)) {
                assert.equal(effects.filter(id => id.startsWith(`${category}-`)).length, expected);
            }
        }
    }
});

test('the Worker locks portal effects when it spawns and keeps the same effects after loading and entering', () => {
    const { context: c } = game(0.999);
    readyPortal(c);
    const preview = c.buildPanel('battle', {}).demonRealm.portal;
    const effects = Array.from(preview.effects);
    assert.equal(preview.difficulty, 'blackPurple');
    assert.equal(effects.length, 18);
    const save = JSON.parse(JSON.stringify(c.G));
    c.Math.random = () => 0;
    c.boot({ maxRunId: 1, save, safeMode: true });
    c.demonRealmPortalTick();
    assert.deepEqual(Array.from(c.demonRealmView().portal.effects), effects);

    c.demonRealmRollEffects = () => assert.fail('entering must use the advertised effects');
    const run = start(c);
    assert.equal(c.demonRealmView().portal, null);
    assert.deepEqual(Object.keys(run.effects), effects);
    assert.deepEqual(Array.from(c.buildPanel('battle', {}).demonRealm.active.effects), effects);
    for (const id of effects) assert.ok(c.demonRealmEffect(id));
    c.fieldTick(0.1);
    assert.deepEqual(Array.from(c.demonRealmView().active.effects), effects);
});

test('loading a portal from an older save fills in its effects once and preserves an empty roll', () => {
    const { context: c } = game();
    readyPortal(c);
    const save = JSON.parse(JSON.stringify(c.G));
    const portal = save.demonRealm.portal;
    delete portal.effects;
    c.boot({ maxRunId: 1, save, safeMode: true });
    const preview = c.demonRealmView().portal;
    assert.equal(preview.id, portal.id);
    assert.equal(preview.difficulty, 'red');
    assert.deepEqual(Array.from(preview.effects), []);

    c.Math.random = () => 0.999;
    assert.deepEqual(Array.from(c.demonRealmView().portal.effects), []);
    assert.deepEqual(Object.keys(start(c).effects), []);
});

test('retired water and void portal positions move to a land slot without rerolling the portal', () => {
    for (const [realm, x, y] of [['human', 39, 73], ['god', 77, 73]]) {
        const { context: c } = game();
        if (realm === 'god') assert.equal(c.runCommand('gm.exec', { line: 'stage_jump god_battlefield 1' }, true).result.ok, true);
        const save = JSON.parse(JSON.stringify(c.G));
        const original = { id: '17', realm, x, y, difficulty: 'purple', effects: ['field-01'] };
        save.demonRealm = { serial: 17, nextPortalAt: 0, portal: original };
        c.boot({ maxRunId: 1, save, safeMode: true });
        const portal = c.buildPanel('battle', {}).demonRealm.portal;
        assert.equal(portal.realm, realm);
        assert.equal(portal.id, '17');
        assert.equal(portal.difficulty, 'purple');
        assert.deepEqual(Array.from(portal.effects), ['field-01']);
        assert.notDeepEqual([portal.x, portal.y], [x, y]);
        assert.ok(c.DEMON_REALM_CONFIG.rules.portalLocations.some(point =>
            point[0] === realm && point[1] === portal.x && point[2] === portal.y));
        const migrated = { ...portal };
        c.demonRealmPortalTick();
        const current = c.demonRealmView().portal;
        assert.deepEqual({ ...current }, migrated);
    }
});

test('GM progress, crossing realms and old saves immediately reconcile the available land portal', () => {
    const { context: c } = game(0.999);
    const gm = line => c.runCommand('gm.exec', { line }, true).result;
    const portal = () => c.buildPanel('battle', {}).demonRealm?.portal;
    const land = (door, realm) => assert.ok(c.DEMON_REALM_CONFIG.rules.portalLocations.some(([key, x, y]) =>
        key === realm && door.realm === key && door.x === x && door.y === y));
    assert.equal(gm('stage_clear undead_mountains 400').ok, true);
    assert.equal(c.isZoneUnlocked('god_battlefield'), true);
    readyPortal(c);
    land(portal(), 'human');
    assert.equal(gm('invasion spawn red god none').ok, false);
    assert.equal(gm('invasion spawn purple human field-01').ok, true);
    const human = {...portal()};
    assert.match(gm('invasion status red').message, /目前沒有地獄兵團入侵.*現有：人界 地獄魔將入侵/);
    assert.equal(portal().id, human.id);

    assert.equal(gm('stage_jump god_battlefield 1').ok, true);
    const god = {...portal()};
    land(god, 'god');
    assert.notEqual(god.id, human.id);
    assert.equal(god.difficulty, human.difficulty);
    assert.deepEqual(god.effects, human.effects);
    assert.notEqual(c.runCommand('invasion.start', { id: human.id }, true).result, null);
    assert.equal(gm('stage_jump god_battlefield 20').ok, true);
    assert.deepEqual({...portal()}, god);

    assert.equal(gm('stage_jump lava_mountain 172').ok, true);
    assert.equal(c.isZoneUnlocked('god_battlefield'), false);
    land(portal(), 'human');
    const saved = JSON.parse(JSON.stringify(c.G));
    saved.demonRealm.portal = god;
    c.boot({maxRunId: 1, save: saved, safeMode: true});
    assert.equal(portal(), null);
    c.demonRealmPortalTick();
    land(portal(), 'human');
    assert.deepEqual(Array.from(portal().effects), ['field-01']);

    c.GAME_EDITION = 'demo';
    assert.equal(gm('stage_jump god_battlefield 1').ok, true);
    assert.equal(c.G.demonRealm.portal, null);
    assert.equal(portal(), null);
    assert.equal(gm('invasion spawn red').ok, false);
    assert.equal(gm('stage_jump desert 1').ok, true);
    assert.equal(portal(), null);
    assert.equal(gm('stage_clear Icefield 150').ok, true);
    assert.equal(portal(), null);
    land(readyPortal(c), 'human');
    c.G.demonRealm.portal = null;
    const cooldown = Date.now() + 60000;
    c.G.demonRealm.nextPortalAt = cooldown;
    assert.equal(gm('stage_clear Icefield 150').ok, true);
    assert.equal(portal(), null);
    assert.equal(c.G.demonRealm.nextPortalAt, cooldown);
});

test('actual Icefield clear schedules a persistent random countdown and the first-portal hint is recorded once', () => {
    const { context: c, advance } = game(0, false);
    const gm = line => c.runCommand('gm.exec', { line }, true).result;
    const notice = 'demonRealm.firstPortal';
    assert.equal(gm('stage_jump Icefield 150').ok, true);
    assert.match(gm('invasion status').message, /通關冰原第 150 關/);
    assert.equal(c.G.demonRealm.nextPortalAt, 0);
    assert.equal(gm('invasion spawn red').ok, false);
    assert.equal(gm('stage_clear Icefield 150').ok, true);
    const earliest = c.Date.now() + c.DEMON_REALM_CONFIG.rules.portalCooldownSecRange[0] * 1000;
    assert.equal(c.G.demonRealm.nextPortalAt, earliest);
    assert.equal(c.demonRealmView().portal, null);
    assert.ok(!c.systemUnlockSnapshot(c.G).available.includes(notice));
    const pending = JSON.parse(JSON.stringify(c.G));
    c.boot({maxRunId: 1, save: pending, safeMode: true});
    c.Math.random = () => 0.999;
    advance(earliest - c.Date.now() - 1);
    c.demonRealmPortalTick();
    assert.equal(c.G.demonRealm.nextPortalAt, earliest);
    assert.equal(c.demonRealmView().portal, null);
    advance(1);
    c.demonRealmPortalTick();
    assert.equal(c.demonRealmView().portal.realm, 'human');
    assert.ok(c.systemUnlockSnapshot(c.G).available.includes(notice));
    assert.ok(!c.systemUnlockSnapshot(c.G).seen.includes(notice));
    assert.equal(c.runCommand('ui.markUnlockSeen', {id: notice}, true).result, true);
    assert.ok(c.systemUnlockSnapshot(c.G).seen.includes(notice));
    const seen = JSON.parse(JSON.stringify(c.G));
    c.boot({maxRunId: 1, save: seen, safeMode: true});
    assert.ok(c.systemUnlockSnapshot(c.G).seen.includes(notice));
    assert.equal(gm('invasion start').ok, true);
    assert.equal(gm('invasion finish timeout').ok, true);
    assert.equal(gm('invasion confirm').ok, true);
    assert.equal(c.G.demonRealm.nextPortalAt, c.Date.now() + c.DEMON_REALM_CONFIG.rules.portalCooldownSecRange[1] * 1000);
    assert.equal(c.demonRealmView().portal, null);
    assert.equal(gm('stage_jump Icefield 149').ok, true);
    assert.equal(c.G.demonRealm.nextPortalAt, 0);
    assert.ok(c.systemUnlockSnapshot(c.G).seen.includes(notice));
});

test('the portal advertises the revival wait and only consumes the entry after the player stands up', () => {
    const { context: c } = game();
    const portal = readyPortal(c);
    c.FIELD.player.hp = 0;
    c.onPlayerFieldDeath();

    const entry = () => c.runCommand('invasion.start', { id: portal.id }, false).result;
    const projected = () => c.buildPanel('battle', {}).demonRealm.entryBlock;
    const wait = Math.ceil(c.FIELD.dieCd + c.FIELD.reviveCd + c.REVIVE_RISE_SEC);
    assert.equal(projected(), c.STR(447, wait));
    assert.equal(entry(), projected());
    assert.equal(c.G.demonRealm.portal, portal);
    assert.equal(c.demonRealmRun(), null);
    c.demonRealmPortalTick();
    c.UI.dirty.battle = false;
    c.demonRealmPortalTick();
    assert.equal(c.UI.dirty.battle, false);
    c.FIELD.reviveCd -= 1;
    c.demonRealmPortalTick();
    assert.equal(c.UI.dirty.battle, true);
    assert.equal(projected(), c.STR(447, wait - 1));

    c.FIELD.dieCd = 0;
    c.FIELD.reviveCd = 0;
    c.initFieldPlayer();
    c.FIELD.riseCd = 0.5;
    assert.equal(projected(), c.STR(447, 1));
    assert.equal(entry(), projected());
    assert.equal(c.G.demonRealm.portal, portal);

    c.FIELD.riseCd = 0;
    assert.equal(projected(), null);
    assert.equal(entry(), null);
    assert.equal(c.G.demonRealm.portal, null);
    const run = c.demonRealmRun();
    assert.equal(run.id, portal.id);
    assert.notEqual(entry(), null);
    assert.equal(c.demonRealmRun(), run);
});

test('localhost GM can inspect, refresh, enter, clear a wave, finish, and confirm an invasion through the Worker', () => {
    const { context: c } = game();
    const gm = line => c.runCommand('gm.exec', { line }, true).result;
    const has = (line, expected) => assert.match(gm(line).message, expected);
    has('invasion status', /目前沒有傳送門/);
    assert.equal(gm('invasion spawn purple god').ok, false);
    assert.equal(gm('invasion spawn purple human field-99').ok, false);
    assert.equal(gm('invasion spawn purple human field-01,field-01').ok, false);
    assert.equal(c.G.demonRealm, undefined);
    assert.equal(gm('invasion spawn red human none').ok, true);
    const first = c.demonRealmView().portal;
    assert.equal(first.difficulty, 'red');
    assert.equal(first.effects.length, 0);

    c.G.demonRealm.nextPortalAt = Date.now() + 600000;
    assert.equal(gm('invasion spawn purple human field-01,stats-01').ok, true);
    const portal = c.demonRealmView().portal;
    assert.notEqual(portal.id, first.id);
    assert.equal(portal.difficulty, 'purple');
    assert.deepEqual(Array.from(portal.effects), ['field-01', 'stats-01']);
    assert.ok(c.DEMON_REALM_CONFIG.rules.portalLocations.some(point =>
        point[0] === 'human' && point[1] === portal.x && point[2] === portal.y));
    has('invasion status', /人界.*地獄魔將入侵.*大地崩壞.*field-01/);
    assert.equal(gm('invasion start red').ok, false);
    c.FIELD.riseCd = 1;
    has('invasion start purple', /還有1秒復活/);
    assert.equal(c.demonRealmView().portal.id, portal.id);
    c.FIELD.riseCd = 0;
    assert.equal(gm('invasion start purple').invasionStarted, true);
    const previousField = c.demonRealmRun().field;
    assert.equal(c.runCommand('gm.exec', { line: 'gold 100' }, true).ok, false);
    assert.equal(gm('invasion spawn red human none').ok, false);

    c.fieldTick(0.1);
    has('invasion status', /1\/30 波/);
    const count = c.liveFieldEnemies().length;
    assert.ok(count > 0);
    has('invasion clear_wave', new RegExp(String(count)));
    assert.equal(c.liveFieldEnemies().length, 0);
    c.fieldTick(0.1);
    assert.equal(c.demonRealmView().active.wave, 2);
    assert.equal(gm('invasion finish win').ok, false);
    assert.equal(gm('invasion finish timeout').ok, true);
    const result = c.demonRealmView().result;
    assert.equal(result.reason, 'timeout');
    assert.equal(result.waves, 1);
    has('invasion status', /待結算：超時，完成 1\/30 波/);
    const before = c.G.player.gold;
    assert.equal(gm('invasion confirm').ok, true);
    assert.equal(c.G.player.gold, before + result.gold);
    assert.equal(c.FIELD, previousField);
    assert.equal(gm('invasion confirm').ok, false);
    assert.equal(c.G.player.gold, before + result.gold);
});

test('invasion GM remains localhost-only and can end a test as a failure', () => {
    const { context: c } = game();
    const gm = line => c.runCommand('gm.exec', { line }, true).result;
    c.location.hostname = 'game.example.com';
    assert.equal(gm('invasion spawn blackpurple human none').ok, false);
    assert.equal(c.G.demonRealm, undefined);
    c.location.hostname = 'localhost';
    assert.equal(gm('invasion spawn blackpurple human none').ok, true);
    assert.equal(gm('invasion start blackpurple').ok, true);
    assert.equal(gm('invasion finish death').ok, true);
    const battle = c.buildPanel('battle', {});
    assert.equal(battle.demonRealm.result.reason, 'death');
    assert.ok(battle.demonRealm.active, 'the defeated run remains behind the result');
    assert.equal(battle.field.player.hp, 0);
    assert.equal(battle.field.reviveCd, 0, 'invasion defeat never starts the field revival sequence');
});

test('invasion enemies can send equipment to the conveyor before settlement', () => {
    const { context: c } = game();
    c.G.stage.best = 80;
    const deposited = [];
    c.pushConveyor = item => deposited.push(item);
    c.demonRealmUntilNextWave(start(c), 0.1);
    const enemy = c.liveFieldEnemies()[0];
    assert.ok(enemy && enemy._demonStage);
    enemy.hp = 0;
    c.onFieldKill(enemy);
    assert.ok(deposited.length > 0);
    assert.equal(c.demonRealmView().result, null);
});

test('Earthguard revival during invasion emits its beam, fills HP and resumes the same encounter', () => {
    const { context: c } = game();
    c.G.player.skills2.levels.earthguard = Array(7).fill(1);
    c.G.player.loadout = ['sg:earthguard'];
    c.G.player.level = 1000;
    c.markStatsDirty();
    const run = start(c);
    c.demonRealmUntilNextWave(run, 0.1);
    const player = c.FIELD.player;
    const wave = run.wave;
    const enemies = Array.from(c.liveFieldEnemies());
    let beams = 0;
    const emit = c.sgEmitRebirthBeam;
    c.sgEmitRebirthBeam = function (riseSec) { beams++; return emit(riseSec); };
    player.hp = 0;
    c.fieldTick(0.1);
    const revival = player._sgRevival;
    assert.ok(revival);

    c.GT = revival.startAt - 0.1;
    c.fieldTick(0.1);
    assert.equal(player.hp, 0);
    assert.equal(beams, 0);
    c.GT = (revival.startAt + revival.endAt) / 2;
    c.fieldTick(0.1);
    assert.equal(player.hp, c.getStats().hp / 2);
    assert.equal(beams, 1);
    assert.equal(c.demonRealmView().result, null);
    c.GT = revival.endAt;
    c.fieldTick(0.1);
    assert.equal(player._sgRevival, undefined);
    assert.equal(player.hp, c.getStats().hp);
    assert.equal(c.effectActive(player, 'invuln'), true);
    assert.equal(c.demonRealmRun(), run);
    assert.equal(run.wave, wave);
    assert.deepEqual(Array.from(c.liveFieldEnemies()), enemies);
    assert.equal(beams, 1);
});

test('the authoritative Worker spawns four directions, does not advance field progress, and rewards only once', () => {
    const { context: c } = game();
    c.G.stage.best = 30;
    const field = c.FIELD;
    const gold = c.G.player.gold;
    c.bfPlayerPos().x = 125;
    const run = start(c);
    assert.equal(run.baseStage, 10);
    assert.equal(c.runCommand('stage.switchZone', { zoneKey: 'desert' }, false).ok, false);
    c.fieldTick(0.1);
    assert.equal(run.wave, 1);
    assert.equal(c.G.stage.current, 1);
    const groups = new Map(c.FIELD.monsters.map(enemy => [enemy._gid, enemy]));
    assert.equal(groups.size, 4);
    assert.ok([...groups.values()].every(enemy => enemy._demonStage === 10));
    assert.ok([...groups.values()].some(enemy => enemy.pos.x < 0));
    assert.ok([...groups.values()].some(enemy => enemy.pos.x > 0));
    assert.ok([...groups.values()].some(enemy => enemy.pos.y < 0));
    assert.ok([...groups.values()].some(enemy => enemy.pos.y > 0));
    run.effects['special-07'] = true;
    while (run.wave < 30) {
        c.FIELD.monsters.forEach(enemy => { enemy.hp = 0; });
        c.demonRealmUntilNextWave(run, 0.1);
        if (run.wave % 10 === 0) {
            const bosses = c.FIELD.monsters.filter(enemy => enemy.hp > 0 && enemy.isBoss);
            assert.equal(bosses.length, run.wave === 30 ? 6 : 4);
        }
    }
    assert.equal(c.demonRealmView().result, null);
    assert.equal(c.G.player.gold, gold);
    c.FIELD.monsters.forEach(enemy => { enemy.hp = 0; });
    c.demonRealmUntilNextWave(run, 0.1);
    const result = c.demonRealmView().result;
    assert.equal(result.reason, 'win');
    assert.equal(result.waves, 30);
    assert.ok(result.gold > 0 && result.xp > 0);
    c.runCommand('invasion.confirm', { id: result.id }, false);
    assert.equal(c.G.player.gold, gold + result.gold);
    assert.equal(c.FIELD, field);
    assert.equal(c.bfPlayerPos().x, 125);
    assert.ok(c.G.demonRealm.nextPortalAt > c.Date.now());
    c.runCommand('invasion.confirm', { id: result.id }, false);
    assert.equal(c.G.player.gold, gold + result.gold);
});

test('elemental field damage ignores armor and shield and the same hazard geometry hits players inside it', () => {
    const { context: c } = game();
    const run = start(c);
    run.effects['field-01'] = true;
    const p = c.FIELD.player;
    const max = c.getStats().hp;
    p.shield = max;
    c.demonRealmFieldDamage(run, 1);
    assert.equal(p.shield, max);
    assert.ok(Math.abs(max - p.hp - max * 0.2) < 1e-6);
    c.demonRealmCreateHazards(run, 'hazard-01');
    const [hazard] = c.demonRealmView().active.hazards;
    assert.equal(hazard.r, c.bfMeterPx(c.DEMON_REALM_CONFIG.effects['hazard-01'].params.radiusM));
    run.elapsed = hazard.activate;
    const shield = p.shield;
    c.demonRealmHazards(run, 0.1);
    assert.ok(p.shield < shield);
});

test('the next wave waits at six enemies and advances immediately at five', () => {
    const { context: c } = game();
    const run = start(c);
    c.demonRealmUntilNextWave(run, 0.1);
    const sample = c.FIELD.monsters[0];
    c.FIELD.monsters = Array.from({ length: 6 }, () => ({ ...sample, hp: 100 }));
    c.demonRealmUntilNextWave(run, 1);
    assert.equal(run.wave, 1);
    c.FIELD.monsters[0].hp = 0;
    c.demonRealmUntilNextWave(run, 0.1);
    assert.equal(run.wave, 2);
    assert.equal(run.nextWaveAt - run.elapsed, 10);
});

test('equipment, protection and cooldown affixes apply only to the active run', () => {
    const { context: c } = game();
    const initial = c.getStats();
    const run = start(c);
    run.effects['stats-01'] = true;
    run.effects['stats-27'] = true;
    run.effects['stats-11'] = true;
    run.statRevision = 1;
    assert.equal(c.getStats().hp, initial.hp * 0.5);
    assert.equal(c.grantShield(c.FIELD.player, initial.hp, c.getStats()), 0);
    assert.equal(c.FIELD.player.shield, 0);
    const effectiveCooldown = c.skills2Cooldown('thrust', [1], c.FIELD.player);
    c.demonRealmFinish(run, 'death');
    c.demonRealmConfirm(run.id);
    assert.equal(c.getStats().hp, initial.hp);
    assert.equal(c.skills2Cooldown('thrust', [1], c.FIELD.player) * 2, effectiveCooldown);
});

test('timeout remains claimable after loading, and death ends combat without field retreat', () => {
    const { context: c } = game();
    const run = start(c);
    c.demonRealmUntilNextWave(run, run.deadline);
    const result = c.G.demonRealm.result;
    assert.equal(result.reason, 'timeout');
    const saved = JSON.parse(JSON.stringify(c.G));
    c.boot({ maxRunId: 1, save: saved, safeMode: true });
    assert.equal(c.demonRealmRun(), null);
    assert.equal(c.demonRealmView().result.reason, 'timeout');
    assert.equal(c.runCommand('invasion.confirm', { id: result.id }, false).result, null);
    c.G.demonRealm.nextPortalAt = 0;
    start(c);
    c.FIELD.player.hp = 0;
    c.onPlayerFieldDeath();
    assert.equal(c.demonRealmView().result.reason, 'death');
    assert.equal(c.G.stage.current, 1);
});
