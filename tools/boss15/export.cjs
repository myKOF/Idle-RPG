'use strict';
/* 骸骨騎士 BOSS15：從素材庫 → 遊戲。
   node tools/boss15/export.cjs --apply   匯出模型與頭像到遊戲
   node tools/boss15/export.cjs --check   驗證素材庫檔案與 manifest、遊戲檔與素材庫一致（預設） */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveLibraryRoot } = require('../vfx/vfx-library-root.cjs');

const project = path.resolve(__dirname, '../..');
const libraryRoot = resolveLibraryRoot().root;
const mode = process.argv[2] || '--check';
if (!['--check', '--apply'].includes(mode)) throw new Error('Use --check or --apply');
const library = path.join(libraryRoot, 'claude-authored/boss15-skull-knight-20261215');
const targets = {
  'exports/boss15.glb': 'images/models/npc3d/boss15.glb',
  'exports/boss15_skull_knight.png': 'images/sprites/boss/boss15_skull_knight.png',
  'exports/boss15_lv2.glb': 'images/models/npc3d/boss15_lv2.glb',
  'exports/boss15_skull_knight_lv2.png': 'images/sprites/boss/boss15_skull_knight_lv2.png',
  'exports/boss15_lv3.glb': 'images/models/npc3d/boss15_lv3.glb',
  'exports/boss15_skull_knight_lv3.png': 'images/sprites/boss/boss15_skull_knight_lv3.png'
};
const sha = (bytes, file) => crypto.createHash('sha256').update(/\.(py|cjs|json|md)$/.test(file)
  ? bytes.toString('utf8').replace(/\r\n/g, '\n') : bytes).digest('hex');
const manifest = JSON.parse(fs.readFileSync(path.join(library, 'manifest.json'), 'utf8'));
const assets = new Map(manifest.files.map(entry => {
  const source = path.resolve(library, entry.source);
  if (!source.startsWith(library + path.sep)) throw new Error('Invalid library path');
  const bytes = fs.readFileSync(source);
  if (sha(bytes, entry.source) !== entry.sha256) throw new Error('Library asset differs: ' + source);
  return [entry.source, { ...entry, bytes }];
}));
for (const [source, file] of Object.entries(targets)) {
  const entry = assets.get(source);
  if (!entry || entry.project !== file) throw new Error('Missing runtime asset: ' + source);
  const target = path.join(project, file);
  if (mode === '--apply') fs.writeFileSync(target, entry.bytes);
  if (sha(fs.readFileSync(target), file) !== entry.sha256) throw new Error('Runtime asset differs: ' + target);
}
console.log('BOSS15 source and runtime exports verified:', assets.size, mode);
