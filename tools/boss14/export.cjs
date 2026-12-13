'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { resolveLibraryRoot } = require('../vfx/vfx-library-root.cjs');

const mode = process.argv[2] || '--check';
assert.ok(['--apply', '--check'].includes(mode), 'Use --apply or --check');
const project = path.resolve(__dirname, '../..');
const library = path.join(resolveLibraryRoot({ libraryId: 'effects-materials' }).root,
  'codex-authored', 'boss14-abyss-lord-20261213');
const manifest = JSON.parse(fs.readFileSync(path.join(library, 'manifest.json'), 'utf8'));
const targets = {
  'exports/boss14.glb': 'images/models/npc3d/boss14.glb',
  'exports/boss14_abyss_lord.png': 'images/sprites/boss/boss14_abyss_lord.png',
  'exports/boss14_lv2.glb': 'images/models/npc3d/boss14_lv2.glb',
  'exports/boss14_abyss_lord_lv2.png': 'images/sprites/boss/boss14_abyss_lord_lv2.png',
  'exports/boss14_lv3.glb': 'images/models/npc3d/boss14_lv3.glb',
  'exports/boss14_abyss_lord_lv3.png': 'images/sprites/boss/boss14_abyss_lord_lv3.png'
};
const sha256 = (bytes, file = '') => crypto.createHash('sha256')
  .update(/\.(?:md|cjs|py)$/.test(file) ? bytes.toString('utf8').replace(/\r\n/g, '\n') : bytes)
  .digest('hex');

const checkedExports = new Map();
for (const entry of manifest.files) {
  const source = path.resolve(library, entry.source);
  assert.ok(source.startsWith(library + path.sep), 'Invalid library path');
  const bytes = fs.readFileSync(source);
  assert.equal(sha256(bytes, entry.source), entry.sha256, entry.source);
  if (Object.hasOwn(targets, entry.source)) {
    assert.equal(entry.project, targets[entry.source]);
    checkedExports.set(entry.project, bytes);
  }
}
assert.equal(checkedExports.size, Object.keys(targets).length, 'Missing BOSS14 exports');
for (const [file, bytes] of checkedExports) {
  const target = path.join(project, file);
  if (mode === '--apply') fs.writeFileSync(target, bytes);
  assert.equal(sha256(fs.readFileSync(target)), sha256(bytes), file);
}
console.log('BOSS14 assets verified:', manifest.files.length, mode);
