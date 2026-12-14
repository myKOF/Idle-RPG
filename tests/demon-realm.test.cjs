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
    if (!c.G.demonRealm.portals[0]) {
        c.G.demonRealm.nextPortalAt = c.Date.now();
        c.demonRealmPortalTick();
    }
    return c.G.demonRealm.portals[0];
}

function start(c) {
    const portal = readyPortal(c);
    assert.ok(portal);
    assert.equal(c.runCommand('invasion.start', { id: portal.id }, false).result, null);
    c.fieldTick(c.TOWER_INTRO_SEC);
    return c.demonRealmRun();
}

test('the native configuration has all 140 effects and weighted draws are unique in each category', () => {
    const csv = fs.readFileSync(path.join(root, 'config', 'CSV', 'demon_realm_effect.csv'), 'utf8');
    const config = compile(csv);
    const { context: c } = game();
    assert.equal(Object.keys(config.effects).length, 140);
    assert.equal(Object.values(config.effects).filter(effect => effect.params.npcDamagePct > 0).length, 57);
    assert.ok(config.categories.field.every(id => config.effects[id].params.hpPct > 0));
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
    c.markZoneCleared('mist_forest', 200);
    c.markZoneCleared('lava_mountain', 250);
    readyPortal(c);
    const preview = c.buildPanel('battle', {}).demonRealm.portals[0];
    const effects = Array.from(preview.effects);
    assert.equal(preview.difficulty, 'blackPurple');
    assert.equal(effects.length, 18);
    const save = JSON.parse(JSON.stringify(c.G));
    c.Math.random = () => 0;
    c.boot({ maxRunId: 1, save, safeMode: true });
    c.demonRealmPortalTick();
    assert.deepEqual(Array.from(c.demonRealmView().portals[0].effects), effects);

    c.demonRealmRollEffects = () => assert.fail('entering must use the advertised effects');
    const run = start(c);
    assert.equal(c.demonRealmView().portals[0].id, preview.id);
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
    const portal = save.demonRealm.portal = save.demonRealm.portals[0];
    delete save.demonRealm.portals;
    delete portal.effects;
    delete portal.expiresAt;
    c.boot({ maxRunId: 1, save, safeMode: true });
    c.demonRealmPortalTick();
    const preview = c.demonRealmView().portals[0];
    assert.equal(c.G.demonRealm.portals[0].expiresAt, c.Date.now() + 7200000);
    assert.equal(preview.id, portal.id);
    assert.equal(preview.difficulty, 'red');
    assert.deepEqual(Array.from(preview.effects), []);

    c.Math.random = () => 0.999;
    assert.deepEqual(Array.from(c.demonRealmView().portals[0].effects), []);
    assert.deepEqual(Object.keys(start(c).effects), []);
});

test('a failed invasion keeps its portal and expiry and gives every attempt a separate settlement', () => {
    const { context: c, advance } = game();
    const portal = readyPortal(c);
    portal.effects = ['hazard-01'];
    const original = JSON.stringify(portal);
    assert.equal(portal.expiresAt - c.Date.now(), 7200000);
    const first = start(c);
    c.demonRealmFinish(first, 'death');
    assert.notEqual(c.demonRealmStart(portal.id), null, 'settlement must be confirmed before retrying');
    assert.equal(c.demonRealmConfirm(first.id), null);
    c.fieldTick(c.TOWER_EXIT_SPAWN_HOLD_SEC);
    advance(60000);
    const save = JSON.parse(JSON.stringify(c.G));
    c.boot({ maxRunId: 1, save, safeMode: true });
    assert.equal(JSON.stringify(c.G.demonRealm.portals[0]), original);
    const retry = start(c);
    assert.equal(retry.portalId, first.portalId);
    assert.notEqual(retry.id, first.id);
    assert.deepEqual(Object.keys(retry.effects), ['hazard-01']);
    c.demonRealmFinish(retry, 'timeout');
    assert.notEqual(c.demonRealmConfirm(first.id), null);
    assert.equal(c.demonRealmView().result.id, retry.id);
    assert.equal(c.demonRealmConfirm(retry.id), null);
    assert.equal(JSON.stringify(c.G.demonRealm.portals[0]), original);
});

test('expiry survives reload, rejects a stale entry click, and allows an active attempt to finish', () => {
    const { context: c, advance } = game();
    const portal = readyPortal(c);
    const save = JSON.parse(JSON.stringify(c.G));
    advance(7200000 - 1);
    c.boot({ maxRunId: 1, save, safeMode: true });
    assert.equal(c.demonRealmView().portals[0].id, portal.id);
    assert.equal(c.G.demonRealm.portals[0].expiresAt, portal.expiresAt);
    const run = start(c);
    advance(1);
    c.demonRealmPortalTick();
    assert.equal(c.demonRealmView().portals.some(door => door.id === portal.id), false);
    assert.equal(c.demonRealmRun(), run);
    c.demonRealmFinish(run, 'timeout');
    assert.equal(c.demonRealmConfirm(run.id), null);
    c.fieldTick(c.TOWER_EXIT_SPAWN_HOLD_SEC);
    assert.notEqual(c.demonRealmStart(portal.id), null);

    c.boot({ maxRunId: 1, save, safeMode: true });
    assert.equal(c.demonRealmView().portals.some(door => door.id === portal.id), false);
    assert.notEqual(c.demonRealmStart(portal.id), null, 'even a click before the cleanup tick is rejected');
});

test('retired water and void portal positions move to a land slot without rerolling the portal', () => {
    for (const [realm, x, y] of [['human', 39, 73], ['god', 77, 73]]) {
        const { context: c } = game();
        c.markZoneCleared('mist_forest', 200);
        if (realm === 'god') assert.equal(c.runCommand('gm.exec', { line: 'stage_jump god_battlefield 1' }, true).result.ok, true);
        const save = JSON.parse(JSON.stringify(c.G));
        const original = { id: '17', realm, x, y, difficulty: 'purple', effects: ['field-01'] };
        save.demonRealm = { serial: 17, nextPortalAt: 0, portal: original };
        c.boot({ maxRunId: 1, save, safeMode: true });
        const portal = c.buildPanel('battle', {}).demonRealm.portals[0];
        assert.equal(portal.realm, realm);
        assert.equal(portal.id, '17');
        assert.equal(portal.difficulty, 'purple');
        assert.deepEqual(Array.from(portal.effects), ['field-01']);
        assert.notDeepEqual([portal.x, portal.y], [x, y]);
        assert.ok(c.DEMON_REALM_CONFIG.rules.portalLocations.some(point =>
            point[0] === realm && point[1] === portal.x && point[2] === portal.y));
        const migrated = { ...portal };
        c.demonRealmPortalTick();
        const current = c.demonRealmView().portals[0];
        assert.deepEqual({ ...current }, migrated);
    }
});

test('GM progress, crossing realms and old saves immediately reconcile the available land portal', () => {
    const { context: c } = game(0.999);
    const gm = line => c.runCommand('gm.exec', { line }, true).result;
    const portal = () => c.buildPanel('battle', {}).demonRealm?.portals.find(door => door.difficulty === 'purple');
    const land = (door, realm) => assert.ok(c.DEMON_REALM_CONFIG.rules.portalLocations.some(([key, x, y]) =>
        key === realm && door.realm === key && door.x === x && door.y === y));
    assert.equal(gm('stage_clear undead_mountains 400').ok, true);
    assert.equal(c.isZoneUnlocked('god_battlefield'), true);
    readyPortal(c);
    land(c.demonRealmView().portals[0], 'human');
    assert.equal(gm('invasion spawn red god none').ok, false);
    assert.equal(gm('invasion spawn purple human field-01').ok, true);
    const human = {...portal()};
    assert.match(gm('invasion status red').message, /目前沒有地獄兵團入侵.*現有：.*人界 地獄魔將入侵/);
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
    saved.demonRealm.portals = [god];
    c.boot({maxRunId: 1, save: saved, safeMode: true});
    assert.equal(portal(), undefined);
    c.demonRealmPortalTick();
    land(portal(), 'human');
    assert.deepEqual(Array.from(portal().effects), ['field-01']);

    c.GAME_EDITION = 'demo';
    assert.equal(gm('stage_jump god_battlefield 1').ok, true);
    assert.equal(c.G.demonRealm.portals.length, 0);
    assert.equal(portal(), undefined);
    assert.equal(gm('invasion spawn red').ok, false);
    assert.equal(gm('stage_jump desert 1').ok, true);
    assert.equal(c.demonRealmView().portals.length, 0);
    assert.equal(gm('stage_clear Icefield 150').ok, true);
    assert.equal(c.demonRealmView().portals.length, 0);
    land(readyPortal(c), 'human');
    c.G.demonRealm.portals.length = 0;
    const cooldown = Date.now() + 60000;
    c.G.demonRealm.nextPortalAt = cooldown;
    assert.equal(gm('stage_clear Icefield 150').ok, true);
    assert.equal(c.demonRealmView().portals.length, 0);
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
    assert.equal(c.demonRealmView().portals.length, 0);
    assert.ok(!c.systemUnlockSnapshot(c.G).available.includes(notice));
    const pending = JSON.parse(JSON.stringify(c.G));
    c.boot({maxRunId: 1, save: pending, safeMode: true});
    c.Math.random = () => 0.999;
    advance(earliest - c.Date.now() - 1);
    c.demonRealmPortalTick();
    assert.equal(c.G.demonRealm.nextPortalAt, earliest);
    assert.equal(c.demonRealmView().portals.length, 0);
    advance(1);
    c.demonRealmPortalTick();
    assert.equal(c.demonRealmView().portals[0].realm, 'human');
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
    assert.equal(c.demonRealmView().portals.length, 1);
    c.fieldTick(c.TOWER_EXIT_SPAWN_HOLD_SEC);
    assert.equal(gm('stage_jump Icefield 149').ok, true);
    assert.equal(c.G.demonRealm.nextPortalAt, 0);
    assert.ok(c.systemUnlockSnapshot(c.G).seen.includes(notice));
});

test('portal countdown fills five distinct land slots, stops at capacity, and refills during combat pause', () => {
    const { context: c, advance } = game(0.99, false);
    const gm = line => c.runCommand('gm.exec', { line }, true).result;
    const rules = c.DEMON_REALM_CONFIG.rules;
    const portals = () => c.demonRealmView().portals;
    assert.equal(gm('stage_clear Icefield 150').ok, true);
    for (let next = 1; next <= 5; next++) {
        const remaining = c.G.demonRealm.nextPortalAt - c.Date.now();
        assert.ok(remaining >= 8000 && remaining <= 12000);
        advance(remaining - 1);
        c.demonRealmPortalTick();
        assert.equal(portals().length, next - 1);
        advance(1);
        c.demonRealmPortalTick();
        assert.equal(portals().length, next);
    }
    assert.equal(rules.maxActivePortals, 5);
    const ids = Array.from(portals(), door => door.id);
    assert.equal(new Set(Array.from(portals(), door => [door.x, door.y].join(','))).size, 5);
    assert.equal(c.G.demonRealm.nextPortalAt, 0);
    advance(120000);
    c.demonRealmPortalTick();
    assert.deepEqual(Array.from(portals(), door => door.id), ids);
    assert.equal(gm('invasion spawn red human none').ok, false);
    assert.equal(c.runCommand('invasion.start', { id: ids[1] }, false).result, null);
    assert.deepEqual(Array.from(portals(), door => door.id), ids);
    assert.equal(gm('invasion finish timeout').ok, true);
    assert.equal(gm('invasion confirm').ok, true);
    assert.equal(c.G.demonRealm.nextPortalAt, 0);
    const expiresAt = c.G.demonRealm.portals[0].expiresAt;
    advance(expiresAt - c.Date.now() - 1);
    assert.equal(portals().length, 5);
    c.Math.random = () => 0;
    c.isCombatPaused = () => true;
    advance(1);
    c.runSimStep(0.05);
    assert.deepEqual(Array.from(portals(), door => door.id), ids.slice(1));
    const refillAt = c.G.demonRealm.nextPortalAt;
    assert.ok(refillAt > c.Date.now());
    advance(refillAt - c.Date.now());
    c.runSimStep(0.05);
    assert.equal(portals().length, 5);
    assert.equal(c.G.demonRealm.nextPortalAt, 0);
});

test('portal color rolls and GM use require each zone clear and relock after jumping back', () => {
    const { context: c } = game(0.999);
    const gm = line => c.runCommand('gm.exec', { line }, true).result;
    const ready = () => {
        c.G.demonRealm.nextPortalAt = c.Date.now();
        c.demonRealmPortalTick();
        return c.demonRealmView().portals.at(-1).difficulty;
    };
    assert.equal(readyPortal(c).difficulty, 'red');
    assert.match(gm('invasion spawn purple').message, /迷霧森林第 200 關/);
    assert.equal(gm('stage_clear mist_forest 199').ok, true);
    assert.equal(ready(), 'red');
    assert.equal(gm('stage_clear mist_forest 200').ok, true);
    assert.equal(ready(), 'purple');
    assert.match(gm('invasion spawn blackpurple').message, /熔岩山第 250 關/);
    assert.equal(gm('stage_clear lava_mountain 249').ok, true);
    assert.equal(ready(), 'purple');
    assert.equal(gm('stage_clear lava_mountain 250').ok, true);
    assert.equal(ready(), 'blackPurple');
    assert.equal(gm('stage_jump mist_forest 200').ok, true);
    assert.deepEqual(Array.from(c.demonRealmView().portals, door => door.difficulty), ['red', 'red']);
    assert.ok(c.G.demonRealm.nextPortalAt > c.Date.now());
});

test('the portal advertises the revival wait and only starts an attempt after the player stands up', () => {
    const { context: c } = game();
    const portal = readyPortal(c);
    c.FIELD.player.hp = 0;
    c.onPlayerFieldDeath();

    const entry = () => c.runCommand('invasion.start', { id: portal.id }, false).result;
    const projected = () => c.buildPanel('battle', {}).demonRealm.entryBlock;
    const wait = Math.ceil(c.FIELD.dieCd + c.FIELD.reviveCd + c.REVIVE_RISE_SEC);
    assert.equal(projected(), c.STR(447, wait));
    assert.equal(entry(), projected());
    assert.equal(c.G.demonRealm.portals[0], portal);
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
    assert.equal(c.G.demonRealm.portals[0], portal);

    c.FIELD.riseCd = 0;
    assert.equal(projected(), null);
    assert.equal(entry(), null);
    assert.equal(c.G.demonRealm.portals[0], portal);
    const run = c.demonRealmRun();
    assert.equal(run.portalId, portal.id);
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
    assert.equal(gm('stage_clear mist_forest 200').ok, true);
    assert.equal(gm('invasion spawn red human none').ok, true);
    const first = c.demonRealmView().portals[0];
    assert.equal(first.difficulty, 'red');
    assert.equal(first.effects.length, 0);

    c.G.demonRealm.nextPortalAt = Date.now() + 600000;
    assert.equal(gm('invasion spawn purple human field-01,stats-01').ok, true);
    const portal = c.demonRealmView().portals[1];
    assert.notEqual(portal.id, first.id);
    assert.equal(portal.difficulty, 'purple');
    assert.deepEqual(Array.from(portal.effects), ['field-01', 'stats-01']);
    assert.ok(c.DEMON_REALM_CONFIG.rules.portalLocations.some(point =>
        point[0] === 'human' && point[1] === portal.x && point[2] === portal.y));
    has('invasion status', /人界.*地獄魔將入侵.*大地崩壞.*field-01/);
    assert.equal(gm('invasion start blackpurple').ok, false);
    c.FIELD.riseCd = 1;
    has('invasion start purple', /還有1秒復活/);
    assert.equal(c.demonRealmView().portals[1].id, portal.id);
    c.FIELD.riseCd = 0;
    assert.equal(gm('invasion start purple').invasionStarted, true);
    const previousField = c.demonRealmRun().field;
    assert.equal(gm('gold 100').ok, true);
    assert.equal(gm('god 1').ok, true);
    assert.equal(gm('skill_unlock on').skillUnlock, true);
    assert.equal(gm('invasion spawn red human none').ok, true);

    c.fieldTick(c.TOWER_INTRO_SEC);
    c.fieldTick(0.1);
    has('invasion status', /1\/30 波/);
    const count = c.liveFieldEnemies().length;
    assert.ok(count > 0);
    has('invasion clear_wave', new RegExp(String(count)));
    assert.equal(c.liveFieldEnemies().length, 0);
    c.fieldTick(c.DEMON_REALM_CONFIG.rules.minimumWaveIntervalSec);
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
    assert.equal(gm('god 1').ok, true);
    assert.equal(gm('stage_clear lava_mountain 250').ok, true);
    assert.equal(gm('invasion spawn blackpurple human none').ok, true);
    assert.equal(gm('invasion start blackpurple').ok, true);
    assert.equal(gm('invasion finish death').ok, true);
    const battle = c.buildPanel('battle', {});
    assert.equal(battle.demonRealm.result.reason, 'death');
    assert.ok(battle.demonRealm.active, 'the defeated run remains behind the result');
    assert.equal(battle.field.player.hp, 0);
    assert.equal(battle.field.reviveCd, 0, 'invasion defeat never starts the field revival sequence');
});

test('invasion shares tower timing before the first wave and before field combat resumes', () => {
    const { context: c } = game();
    const portal = readyPortal(c);
    portal.effects = ['field-01', 'hazard-01'];
    const field = c.FIELD;
    field.spawnCd = 0;
    c.bfPlayerPos().x = 22;
    const cmd = (action, args) => c.runCommand('invasion.' + action, args || { id: portal.id }, false).result;
    assert.equal(cmd('start'), null);
    const run = c.demonRealmRun();
    const active = () => c.buildPanel('battle', {}).demonRealm.active;
    c.fieldTick(c.TOWER_INTRO_SEC - 0.25);
    assert.equal(active().id, run.id);
    assert.equal(active().entering, true);
    assert.equal(active().wave, 0);
    assert.equal(active().timeLeft, run.deadline);
    assert.equal(c.FIELD.monsters.length, 0);
    assert.equal(run.zones.length, 0);
    c.fieldTick(0.25);
    assert.equal(active().entering, false);
    assert.equal(active().wave, 0);
    c.fieldTick(0.05);
    assert.equal(active().wave, 1);
    assert.equal(run.elapsed, 0.05);
    c.demonRealmFinish(run, 'timeout');
    assert.equal(active().id, run.id, 'the result keeps the invasion scene until confirmed');
    assert.equal(cmd('confirm', { id: run.id }), null);
    assert.equal(c.FIELD, field);
    assert.equal(c.bfPlayerPos().x, 22);
    assert.equal(active(), null);
    c.fieldTick(c.TOWER_EXIT_SPAWN_HOLD_SEC - 0.25);
    assert.equal(c.demonRealmActive(), true);
    assert.equal(c.FIELD.spawnCd, 0);
    assert.equal(c.FIELD.monsters.length, 0);
    c.fieldTick(0.25);
    assert.equal(c.demonRealmActive(), false);
    c.fieldTick(0.05);
    assert.ok(c.FIELD.monsters.length > 0);
});

test('skill and resource GM commands work inside invasion and a GM scene change restores the field', () => {
    const { context: c } = game();
    const gm = line => c.runCommand('gm.exec', { line }, true).result;
    const run = start(c);
    assert.equal(gm('skill_unlock on').skillUnlock, true);
    assert.equal(c.buildPanel('skills', {}).skills2.skillUnlock, true);
    assert.equal(gm('skill_unlock off').skillUnlock, false);
    assert.equal(gm('mp_lock').ok, true);
    assert.equal(gm('stage_jump desert 99999').ok, false);
    assert.equal(c.demonRealmRun(), run);
    assert.equal(gm('stage_jump Icefield 150').ok, true);
    assert.equal(c.demonRealmRun(), null);
    assert.equal(c.FIELD, run.field);
    assert.equal(c.G.stage.zone, 'Icefield');
    assert.equal(c.demonRealmView().portals.length, 0);
});

test('GM life floor and full HP lock survive invasion entry and apply to periodic damage', () => {
    const { context: c } = game();
    const gm = line => c.runCommand('gm.exec', { line }, true).result;
    const portal = readyPortal(c);
    portal.effects = ['field-01'];
    assert.equal(gm('god 1').ok, true);
    assert.equal(gm('hp_lock').ok, true);
    const run = start(c);
    const player = c.FIELD.player;
    player.hp = 2;
    const hit = () => c.demonRealmFieldDamage(run, run.nextFieldDamage);
    hit();
    assert.equal(player.hp, 2, 'full HP lock prevents any HP loss');
    assert.equal(gm('hp_lock').ok, true, 'can adjust the lock while inside');
    hit();
    assert.equal(player.hp, 1, 'god allows damage and leaves one HP');
    run.nextFieldDamage = 0.1;
    c.demonRealmUntilNextWave(run, 0.1);
    assert.equal(player.hp, 1);
    assert.equal(c.demonRealmView().result, null);
    assert.equal(gm('lockhp 0').ok, true);
    run.nextFieldDamage = 0.2;
    c.demonRealmUntilNextWave(run, 0.1);
    assert.equal(c.demonRealmView().result.reason, 'death');
});

test('invasion damage emits a throttled preset-only cue through the Worker', () => {
    const { context: c } = game();
    const run = start(c);
    const player = c.FIELD.player;
    const cues = () => c.shimDrainUrgentVisualEvents().filter(event => event.variant === 'invasion-affliction');
    c.shimDrainEvents();
    assert.equal(c.demonRealmDamagePlayer(run, 0, 'fire'), 0);
    assert.equal(cues().length, 0);
    player.shield = 10;
    const hp = player.hp;
    assert.equal(c.demonRealmDamagePlayer(run, 1, 'fire', 'combat'), 0);
    assert.equal(player.hp, hp);
    assert.ok(player.shield < 10);
    assert.ok(c.demonRealmDamagePlayer(run, 1, 'ice') > 0);
    const [event, duplicate] = cues();
    assert.equal(duplicate, undefined);
    assert.equal(event.vfx.hit, 'invasion-affliction');
    assert.equal(event.presetOnly, true);
    assert.equal(event.targets[0], 'pv-float');
    run.elapsed += 0.45;
    c.demonRealmDamagePlayer(run, 1, 'dark');
    assert.equal(cues().length, 1);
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

test('the portal projects the actual first stage and invasion strength advances with its own waves', () => {
    const { context: c } = game();
    c.G.zoneProgress.Icefield.best = 150;
    readyPortal(c);
    const preview = c.demonRealmView().portals[0];
    assert.equal(preview.stage, 130);
    const run = start(c);
    assert.equal(c.demonRealmView().active.stage, preview.stage);
    c.demonRealmUntilNextWave(run, 0.1);
    assert.equal(c.demonRealmView().active.stage, preview.stage);
    c.FIELD.monsters.forEach(enemy => { enemy.hp = 0; });
    c.demonRealmUntilNextWave(run, c.DEMON_REALM_CONFIG.rules.minimumWaveIntervalSec);
    assert.equal(c.demonRealmView().active.stage, preview.stage + 1);
    assert.equal(c.G.stage.current, 1);
    c.demonRealmFinish(run, 'timeout');
    c.demonRealmConfirm(run.id);
    assert.equal(c.demonRealmView().exiting, true);
    c.fieldTick(c.TOWER_EXIT_SPAWN_HOLD_SEC);
    assert.equal(c.demonRealmView().exiting, false);
});

test('settlement keeps acquired drops from an unfinished wave and awards mastery only once after reload', () => {
    const { context: c } = game();
    const run = start(c);
    c.demonRealmUntilNextWave(run, 0.1);
    c.FIELD.monsters.forEach(enemy => { enemy.hp = 0; });
    c.demonRealmUntilNextWave(run, c.DEMON_REALM_CONFIG.rules.minimumWaveIntervalSec);
    c.fieldDropRatesFor = () => [1];
    c.fieldEnemyDropMult = () => 1;
    c.fieldMaterialConfigFor = () => ({ gemRates: [1], runeRates: [1], ancientEssenceRate: 100, dustRate: 100 });
    c.makeEquipment = () => ({ name: 'Recorded item', rarity: 0, level: 100, slot: 'weapon' });
    const deposited = [];
    c.pushConveyor = item => { deposited.push(item); return deposited.length === 1; };
    const oldMastery = JSON.stringify(c.G.player.skillMastery);
    const [first, second] = c.liveFieldEnemies();
    for (const enemy of [first, second]) { enemy.hp = 0; c.onFieldKill(enemy); }
    c.demonRealmFinish(run, 'timeout');
    const result = c.G.demonRealm.result;
    assert.equal(result.waves, 1);
    assert.equal(deposited.length, 2);
    assert.equal(result.masteryXp, Math.round(result.xp * c.SKILL_MASTERY_XP_RATE / 100));
    assert.equal(JSON.stringify(c.G.player.skillMastery), oldMastery);
    assert.deepEqual(Object.fromEntries(Array.from(result.loot, drop => [drop.kind, drop.count])),
        { equip: 1, gem: 2, rune: 2, ancientEssence: 2, dust: 2 });
    const saved = JSON.parse(JSON.stringify(c.G));
    c.boot({ maxRunId: 1, save: saved, safeMode: true });
    assert.equal(JSON.stringify(c.demonRealmView().result), JSON.stringify(result));
    const banked = JSON.stringify({ gems: c.G.player.gems, runes: c.G.player.runes, dust: c.G.player.dust,
        essence: c.G.player.ancientEssence });
    const gold = c.G.player.gold;
    c.demonRealmConfirm(result.id);
    assert.equal(c.G.player.gold, gold + result.gold);
    assert.notEqual(JSON.stringify(c.G.player.skillMastery), oldMastery);
    const mastery = JSON.stringify(c.G.player.skillMastery);
    c.demonRealmConfirm(result.id);
    assert.equal(JSON.stringify(c.G.player.skillMastery), mastery);
    assert.equal(JSON.stringify({ gems: c.G.player.gems, runes: c.G.player.runes, dust: c.G.player.dust,
        essence: c.G.player.ancientEssence }), banked);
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
        c.demonRealmUntilNextWave(run, c.DEMON_REALM_CONFIG.rules.minimumWaveIntervalSec + 0.01);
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
    assert.equal(c.demonRealmView().portals.some(door => door.id === run.portalId), false);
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
    const npcAtk = stage => c.monsterStatsFor(stage, false, false).atk * c.ZONES[c.demonRealmZone(stage)].atkMult;
    assert.equal(hazard.damage, npcAtk(run.baseStage) * 2);
    run.wave = 2;
    c.demonRealmCreateHazards(run, 'hazard-01', { x: hazard.x + hazard.r * 2, y: hazard.y });
    assert.equal(run.zones[1].damage, npcAtk(run.baseStage + 1) * 2);
    assert.ok(run.zones[1].damage > hazard.damage);
    assert.equal(hazard.damage, npcAtk(run.baseStage) * 2, 'a pending strike retains its telegraphed wave strength');
    run.elapsed = hazard.activate;
    const shield = p.shield;
    const cfg = c.playerDefCfg(p);
    const afterResist = hazard.damage * c.elementalResistanceMultiplier(c.getStats().resist, 'lightning');
    const damage = c.playerDamageAfterDefense(afterResist, cfg.mdef) *
        (1 - c.magicResistanceReduction(cfg.mRes)) * c.globalDamageMultiplier(cfg.globalDmgRed);
    c.demonRealmHazards(run, 0.1);
    assert.ok(Math.abs(p.shield - Math.max(0, shield - damage)) < 1e-6);
    assert.equal(run.zones.length, 0, 'a single strike outside its radius does not hit');
});

test('non-field curse damage scales with the wave and bypasses shield without using the size of the trigger', () => {
    const { context: c } = game();
    c.G.stage.best = 100;
    const run = start(c);
    run.effects['player-10'] = true;
    const p = c.FIELD.player;
    p.shield = 100;
    p.hp = 1000000;
    const hit = mana => {
        const before = p.hp;
        c.demonRealmOnCast(p, 'thrust', 'physical', mana, false);
        return before - p.hp;
    };
    assert.equal(hit(0), 0);
    const first = hit(1);
    assert.ok(first > 0);
    assert.equal(hit(500), first);
    assert.equal(p.shield, 100);
    run.wave = 5;
    assert.ok(hit(1) > first);
});

test('early waves wait for the configured minimum and stay on the normal schedule at six enemies', () => {
    const { context: c } = game();
    const run = start(c);
    c.demonRealmUntilNextWave(run, 0.1);
    const sample = c.FIELD.monsters[0];
    c.FIELD.monsters = Array.from({ length: 6 }, () => ({ ...sample, hp: 100 }));
    c.demonRealmUntilNextWave(run, 1);
    assert.equal(run.wave, 1);
    c.FIELD.monsters[0].hp = 0;
    c.demonRealmUntilNextWave(run, 0.1);
    assert.equal(run.wave, 1);
    c.demonRealmUntilNextWave(run, 2);
    assert.equal(run.wave, 2);
    assert.equal(run.nextWaveAt - run.elapsed, 10);
});

test('Elite World adds two real elites per non-boss group at a safe spawning distance', () => {
    const { context: c } = game();
    const run = start(c);
    c.rollEliteGroupSize = () => 3;
    c.rollEliteGroupPure = () => false;
    c.bfPlayerPos().x = 110;
    const counts = enemies => {
        const byGroup = new Map();
        for (const enemy of enemies) {
            const group = byGroup.get(enemy._gid) || { elites: 0, other: 0 };
            group[enemy.elite ? 'elites' : 'other']++;
            byGroup.set(enemy._gid, group);
            assert.ok(Math.hypot(enemy.pos.x - c.bfPlayerPos().x, enemy.pos.y - c.bfPlayerPos().y) >= c.bfMeterPx(50));
            assert.equal(c.fieldCombatReady(enemy), false);
        }
        return [...byGroup.values()];
    };
    const baseline = counts(c.demonRealmSpawn(run, 150, false, 4, 1));
    run.effects['special-06'] = true;
    const extra = counts(c.demonRealmSpawn(run, 150, false, 4, 2));
    assert.deepEqual(extra, baseline.map(group => ({ ...group, elites: group.elites + 2 })));
    assert.equal(c.demonRealmSpawn(run, 160, true, 4, 10).filter(enemy => enemy.isBoss).length, 4);
    const before = c.bfEntityDistance(c.FIELD.monsters[0]);
    c.tickFieldEnterDelays(c.FIELD_ENEMY_ENTER_DELAY);
    c.bfTickApproach(c.FIELD.monsters, 0.1);
    assert.ok(c.bfEntityDistance(c.FIELD.monsters[0]) < before);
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
