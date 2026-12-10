'use strict';
/* 炎斧魔王 BOSS11：三套材質從素材庫 → 遊戲。
   node tools/boss11/export.cjs --apply   匯出模型與頭像到遊戲
   node tools/boss11/export.cjs --check   驗證素材庫檔案與 manifest、遊戲檔與素材庫一致（預設） */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveLibraryRoot } = require('../vfx/vfx-library-root.cjs');

const project = path.resolve(__dirname, '../..');
const libraryRoot = resolveLibraryRoot().root;
const mode = process.argv[2] || '--check';
if (!['--check', '--apply'].includes(mode)) throw new Error('Use --check or --apply');
const packages = {
  'claude-authored/boss11-axe-demon-20261210': [''],
  'codex-authored/boss11-materials-20261210': ['_lv2', '_lv3']
};
const sha = (bytes, file) => crypto.createHash('sha256').update(/\.(py|cjs|json|md)$/.test(file)
  ? bytes.toString('utf8').replace(/\r\n/g, '\n') : bytes).digest('hex');
let verified = 0;
for (const [directory, suffixes] of Object.entries(packages)) {
  const library = path.join(libraryRoot, directory);
  const manifest = JSON.parse(fs.readFileSync(path.join(library, 'manifest.json'), 'utf8'));
  const assets = new Map(manifest.files.map(entry => {
    const source = path.resolve(library, entry.source);
    if (!source.startsWith(library + path.sep)) throw new Error('Invalid library path');
    const bytes = fs.readFileSync(source);
    if (sha(bytes, entry.source) !== entry.sha256) throw new Error('Library asset differs: ' + source);
    return [entry.source, { ...entry, bytes }];
  }));
  for (const suffix of suffixes) {
    for (const [name, targetDir] of [
      [`boss11${suffix}.glb`, 'images/models/npc3d'],
      [`boss11_axe_demon${suffix}.png`, 'images/sprites/boss']
    ]) {
      const entry = assets.get('exports/' + name);
      if (!entry) throw new Error('Missing runtime asset: ' + name);
      const target = path.join(project, targetDir, name);
      if (mode === '--apply') fs.writeFileSync(target, entry.bytes);
      if (sha(fs.readFileSync(target), name) !== entry.sha256) throw new Error('Runtime asset differs: ' + target);
    }
  }
  verified += assets.size;
}
console.log('BOSS11 source and runtime exports verified:', verified, mode);
