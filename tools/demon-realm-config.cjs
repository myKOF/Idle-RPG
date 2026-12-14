'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { csvParse } = require('./config_tables.cjs');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'config', 'CSV', 'demon_realm_effect.csv');
const output = path.join(root, 'js', 'demon-realm-data.js');
const categories = { field: 20, hazard: 20, enemy: 20, stats: 30, player: 30, special: 20 };
const colors = ['red', 'purple', 'blackPurple'];
const legacyDamageKeys = ['hpPct', 'damageHpPct', 'breakHpPct', 'reflectPct', 'spentManaPct',
  'shieldGainPct', 'effectiveHealPct', 'effectiveLeechPct', 'rawDamagePct', 'hpPctPerArea'];

function compile(csv) {
  const [header, ...rows] = csvParse(csv);
  const expected = ['識別碼', '類別', '名稱', '說明', '紅門權重', '紫門權重', '黑紫門權重', '參數'];
  if (!expected.every((name, i) => header[i] === name)) throw new Error('demon_realm_effect: invalid headers');
  const data = { rules: {}, difficulties: {}, effects: {}, categories: {} };
  Object.keys(categories).forEach(category => { data.categories[category] = []; });
  const ids = new Set();
  for (const [id, category, name, description, ...values] of rows) {
    if (!id && !category) continue;
    if (!id || ids.has(id)) throw new Error(`demon_realm_effect: missing or duplicate id ${id}`);
    if (!description || !description.trim()) throw new Error(`demon_realm_effect: missing description for ${id}`);
    ids.add(id);
    let params;
    try { params = JSON.parse(values[3]); }
    catch { throw new Error(`demon_realm_effect: ${id} has invalid parameter JSON`); }
    if (category === 'rules') {
      data.rules[id] = params;
    } else if (category === 'difficulty' && colors.includes(id)) {
      if (!name || !Number.isFinite(params.weight) || params.weight < 0 || !/^#[0-9a-fA-F]{6}$/.test(params.color) ||
          !Number.isInteger(params.stageOffset) || !Number.isInteger(params.effectCountMin) ||
          !Number.isInteger(params.effectCountMax) || params.effectCountMin < 0 ||
          params.effectCountMax < params.effectCountMin || !Array.isArray(params.countWeights) ||
          params.countWeights.length !== params.effectCountMax - params.effectCountMin + 1 ||
          !params.countWeights.every(weight => Number.isFinite(weight) && weight >= 0) ||
          !params.countWeights.some(Boolean)) throw new Error(`demon_realm_effect: invalid difficulty ${id}`);
      data.difficulties[id] = { name, ...params };
    } else {
      const list = data.categories[category];
      const index = list && list.length + 1;
      const weights = values.slice(0, 3).map(Number);
      if (!list || id !== `${category}-${String(index).padStart(2, '0')}` || !name ||
          weights.length !== colors.length || weights.some(weight => !Number.isFinite(weight) || weight < 0) ||
          !params || typeof params !== 'object' || Array.isArray(params)) {
        throw new Error(`demon_realm_effect: invalid effect ${id}`);
      }
      if (category !== 'field' && legacyDamageKeys.some(key => Object.hasOwn(params, key))) {
        throw new Error(`demon_realm_effect: ${id} must use npcDamagePct for damage`);
      }
      if ((Object.hasOwn(params, 'npcDamagePct') || (category === 'hazard' && !params.choices)) &&
          !(Number.isFinite(params.npcDamagePct) && params.npcDamagePct >= 0)) {
        throw new Error(`demon_realm_effect: invalid ${id} npcDamagePct`);
      }
      list.push(id);
      data.effects[id] = { id, name, description, params, weights };
    }
  }
  for (const [category, count] of Object.entries(categories)) {
    if (data.categories[category].length !== count) throw new Error(`demon_realm_effect: missing effects in ${category}`);
  }
  for (const key of ['waveIntervalSec', 'eliteGroupsPerWave', 'bossWaveInterval', 'bossesPerBossWave',
    'waveCount', 'challengeLimitSec', 'fieldDamageIntervalSec', 'spawnRadiusM']) {
    if (!Number.isFinite(data.rules[key]) || !(data.rules[key] > 0)) throw new Error(`demon_realm_effect: invalid ${key}`);
  }
  for (const key of ['accelerateBelowEnemyCount', 'stageIncrementPerWave', 'groupSpreadM',
    'goldPerWaveMultiplier', 'xpPerWaveMultiplier']) {
    if (!Number.isFinite(data.rules[key]) || data.rules[key] < 0) throw new Error(`demon_realm_effect: invalid ${key}`);
  }
  for (const key of ['eliteGroupsPerWave', 'bossWaveInterval', 'bossesPerBossWave', 'waveCount',
    'accelerateBelowEnemyCount', 'stageIncrementPerWave']) {
    if (!Number.isInteger(data.rules[key])) throw new Error(`demon_realm_effect: ${key} must be an integer`);
  }
  const { colorUnlocks, portalCooldownSecRange, minimumWaveIntervalSec, waveIntervalSec, spawnRadiusM } = data.rules;
  if (!colorUnlocks || !colors.every(color => {
    const unlock = colorUnlocks[color];
    return unlock && typeof unlock.zone === 'string' && unlock.zone && Number.isSafeInteger(unlock.clearedStage) && unlock.clearedStage > 0;
  })) {
    throw new Error('demon_realm_effect: invalid colorUnlocks milestones');
  }
  if (!(minimumWaveIntervalSec > 0 && minimumWaveIntervalSec <= waveIntervalSec) || spawnRadiusM < 50) {
    throw new Error('demon_realm_effect: invalid minimumWaveIntervalSec or spawnRadiusM');
  }
  if (!Array.isArray(portalCooldownSecRange) || portalCooldownSecRange.length !== 2 ||
      !portalCooldownSecRange.every(value => Number.isInteger(value) && value >= 1) || portalCooldownSecRange[0] >= portalCooldownSecRange[1]) {
    throw new Error('demon_realm_effect: invalid portalCooldownSecRange');
  }
  if (typeof data.rules.enabled !== 'boolean' || typeof data.rules.enemyLoot !== 'boolean' || !Array.isArray(data.rules.portalLocations) ||
      !data.rules.portalLocations.length || data.rules.portalLocations.some(point => !Array.isArray(point) ||
        !['human', 'god'].includes(point[0]) || point.length !== 3 ||
        point.slice(1).some(value => !Number.isFinite(value) || value < 0 || value > 100))) {
    throw new Error('demon_realm_effect: invalid portal settings');
  }
  const { maxActivePortals, portalLocations } = data.rules;
  if (!Number.isSafeInteger(data.rules.portalLifetimeSec) || data.rules.portalLifetimeSec <= 0) {
    throw new Error('demon_realm_effect: invalid portalLifetimeSec');
  }
  if (new Set(portalLocations.map(point => point.join(','))).size !== portalLocations.length ||
    !Number.isSafeInteger(maxActivePortals) || maxActivePortals < 1 || ['human', 'god'].some(realm =>
      portalLocations.filter(point => point[0] === realm).length < maxActivePortals)) {
    throw new Error('demon_realm_effect: maxActivePortals must fit the unique portal locations in each realm');
  }
  if (!colors.every(color => data.difficulties[color]) || !(data.difficulties.red.weight > 0)) {
    throw new Error('demon_realm_effect: missing selectable difficulties');
  }
  const extraElites = data.effects['special-06'].params.extraElites;
  if (!Number.isSafeInteger(extraElites) || extraElites < 0) throw new Error('demon_realm_effect: invalid special-06 extraElites');
  return data;
}

if (require.main === module) {
  const data = compile(fs.readFileSync(source, 'utf8'));
  const values = JSON.stringify(data, null, 2);
  const version = createHash('sha256').update(values).digest('hex').slice(0, 8);
  const js = `'use strict';\n/* Generated from config/Excel/demon_realm_effect.xlsx. */\nvar DEMON_REALM_DATA_VERSION = '${version}';\nvar DEMON_REALM_CONFIG = ${values};\n`;
  const current = fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '';
  const index = path.join(root, 'index.html');
  const html = fs.readFileSync(index, 'utf8');
  const updated = html.replace(/(js\/demon-realm-data\.js\?v=)[\w-]+/, (_, prefix) => prefix + version);
  if (process.argv.includes('--check') && (js !== current || html !== updated)) throw new Error('demon-realm-data.js is out of date');
  if (js !== current) fs.writeFileSync(output, js, 'utf8');
  if (html !== updated) fs.writeFileSync(index, updated, 'utf8');
  console.log(`demon_realm_effect: ${Object.keys(data.effects).length} effects`);
}

module.exports = { compile };
