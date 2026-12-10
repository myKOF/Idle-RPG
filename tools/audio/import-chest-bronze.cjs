'use strict';
// 使用者核准第 3 款原創魔法水晶音；原樣保存，不再合成或改音量。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { resolveLibraryRoot, REPO_ROOT } = require('../vfx/vfx-library-root.cjs');
const LIBRARY_REL = 'codex-authored/chest-bronze-crystal-20261210';
const GAME_REL = 'audio/chests';
const FILE = 'bronze-open.wav';
const SHA = '5936657e803cd11fe6f0a6d801ffe29930076f56212cc390829aa1e82b9de225';
const args = process.argv.slice(2);
assert.equal(args.filter(arg => arg === '--apply' || arg === '--check').length, 1, '使用 --apply 或 --check');
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : null;
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const library = path.join(resolveLibraryRoot().root, LIBRARY_REL);
const game = path.join(REPO_ROOT, GAME_REL);
const bytes = fs.readFileSync(option('--source') || path.join(library, FILE));
assert.equal(digest(bytes), SHA, '只接受使用者核准的第 3 款原音檔');
assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
let position = 12, format, dataBytes;
while (position + 8 <= bytes.length) {
  const name = bytes.toString('ascii', position, position + 4);
  const size = bytes.readUInt32LE(position + 4), offset = position + 8;
  if (name === 'fmt ') format = { codec: bytes.readUInt16LE(offset), channels: bytes.readUInt16LE(offset + 2), sampleRate: bytes.readUInt32LE(offset + 4), bits: bytes.readUInt16LE(offset + 14) };
  if (name === 'data') dataBytes = size;
  position = offset + size + (size % 2);
}
assert.deepEqual(format, { codec: 1, channels: 2, sampleRate: 48000, bits: 16 });
assert.equal(dataBytes, 355200);
const manifest = {
  task: 'CHEST-BRONZE-SFX-20261210', author: 'Codex',
  origin: 'Original procedural synthesis: modal oscillators, filtered random noise, envelopes and finite stereo reflections. No third-party audio, samples, recordings or sound libraries.',
  source: 'Initial chest audition candidate 03-crystal-magic.wav, selected by user on 2026-12-10.',
  authorization: 'User selected candidate 3 exclusively for bronze chest (Chest ID 1).',
  file: FILE, sha256: SHA, bytes: bytes.length,
  format: { codec: 'PCM', channels: 2, sampleRate: 48000, bits: 16, frames: 88800, seconds: 1.85 },
  production: { generator: 'source/audition-generate.py', candidate: '03-crystal-magic', numpy: '2.5.5', scipy: '1.18.1', mastering: 'FFmpeg 9.0.2, two-pass loudnorm -21 LUFS / -2 dBTP; approved WAV copied byte-for-byte' },
  playback: 'Once at actual shake completion / lid opening, through UISound uiSfxGain and existing 0.65 mix level. Other chest IDs remain silent. Dismissal, background and mute cancel stale playback.',
  libraryRelativePath: LIBRARY_REL, gameRelativePath: GAME_REL + '/' + FILE
};
const outputs = new Map([[FILE, bytes], ['bronze-source.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n')]]);
if (args.includes('--apply')) {
  const recipe = option('--recipe');
  assert.ok(recipe || fs.existsSync(path.join(library, 'source/audition-generate.py')), '首次匯入需要 --recipe <原始製作腳本>');
  fs.mkdirSync(path.join(library, 'source'), { recursive: true });
  fs.mkdirSync(game, { recursive: true });
  if (recipe) fs.copyFileSync(recipe, path.join(library, 'source/audition-generate.py'));
  for (const [name, data] of outputs) fs.writeFileSync(path.join(library, name), data);
  fs.writeFileSync(path.join(library, 'import-chest-bronze.cjs'), fs.readFileSync(__filename));
  for (const name of outputs.keys()) fs.copyFileSync(path.join(library, name), path.join(game, name));
}
for (const [name, data] of outputs) {
  assert.equal(digest(fs.readFileSync(path.join(library, name))), digest(data), '素材庫不一致：' + name);
  assert.equal(digest(fs.readFileSync(path.join(game, name))), digest(data), '遊戲匯出不一致：' + name);
}
assert.ok(fs.statSync(path.join(library, 'source/audition-generate.py')).size > 0);
assert.equal(digest(fs.readFileSync(path.join(library, 'import-chest-bronze.cjs'))), digest(fs.readFileSync(__filename)));
console.log('PASS: 核准青銅音效原檔、來源、製作腳本與匯入工具雙庫一致；SHA ' + SHA);
