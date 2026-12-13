'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { compile } = require('../tools/demon-realm-config.cjs');

const root = path.resolve(__dirname, '..');
const worker = path.join(root, 'js', 'worker');

function game(random = 0) {
    const wire = [];
    const context = vm.createContext({ console, Date, Math: Object.create(Math), performance,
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
    return { context, wire };
}

function start(c) {
    c.demonRealmPortalTick();
    const portal = c.G.demonRealm.portal;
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
    c.demonRealmPortalTick();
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
    c.demonRealmPortalTick();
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
    const { context: c } = game();
    for (const [realm, x, y] of [['human', 39, 73], ['god', 77, 73]]) {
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

test('the portal advertises the revival wait and only consumes the entry after the player stands up', () => {
    const { context: c } = game();
    c.demonRealmPortalTick();
    const portal = c.G.demonRealm.portal;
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
    assert.ok(c.G.demonRealm.nextPortalAt > Date.now());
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
