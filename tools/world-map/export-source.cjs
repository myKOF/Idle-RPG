'use strict';
// 沿既有素材庫Root解析，僅複製核准地圖／游標／名稱覆片，不重新生成／調色／縮放。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveLibraryRoot, REPO_ROOT } = require('../vfx/vfx-library-root.cjs');
const mode = process.argv[2] || '--check';
if (!['--apply', '--check'].includes(mode)) throw new Error('用法：node tools/world-map/export-source.cjs [--apply|--check]');
const sourceRoot = path.join(resolveLibraryRoot({ libraryId: 'effects-materials' }).root, 'codex-authored/world-map');
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const record = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'source.json'), 'utf8'));
if (hash(path.join(sourceRoot, 'location-cursor-original.png')) !== record.cursor.originalSha256) throw new Error('所在地游標母圖與紀錄不同');
if (!record.labelCovers || hash(path.join(sourceRoot, record.labelCovers.original)) !== record.labelCovers.originalSha256) throw new Error('名稱覆片母圖與紀錄不同');
for (const entry of [{ file: 'salvien.png', sha256: record.sha256 }, record.cursor, ...record.labelCovers.files]) {
  if (!['salvien.png', 'location-cursor.png'].includes(entry.file) && !/^label-cover-(desert|icefield|mist_forest|lava_mountain|swamp|thunder_peak|undead_mountains)\.png$/.test(entry.file)) throw new Error('未知世界地圖素材');
  const source = path.join(sourceRoot, entry.file);
  const target = path.join(REPO_ROOT, 'images/world-map', entry.file);
  if (entry.sha256 !== hash(source)) throw new Error(entry.file + '來源與核准紀錄不同');
  if (mode === '--apply') {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  }
  if (!fs.existsSync(target) || hash(target) !== entry.sha256) throw new Error(entry.file + '素材庫與遊戲匯出不同');
}
console.log('薩爾維恩世界地圖／游標／名稱覆片：素材庫與遊戲SHA256一致。');

const godRoot = path.join(resolveLibraryRoot({ libraryId: 'effects-materials' }).root, 'codex-authored/god-world-map');
const godRecord = JSON.parse(fs.readFileSync(path.join(godRoot, 'source.json'), 'utf8'));
if (godRecord.file !== 'god-realm.png' || godRecord.original.file !== 'god-world-user-original.jpg') throw new Error('未知神界地圖來源');
if (hash(path.join(godRoot, godRecord.original.file)) !== godRecord.original.sha256) throw new Error('神界使用者原稿與紀錄不同');
if (hash(path.join(godRoot, godRecord.file)) !== godRecord.sha256) throw new Error('神界編修圖與紀錄不同');
const godTarget = path.join(REPO_ROOT, 'images/world-map', godRecord.file);
if (mode === '--apply') fs.copyFileSync(path.join(godRoot, godRecord.file), godTarget);
if (!fs.existsSync(godTarget) || hash(godTarget) !== godRecord.sha256) throw new Error('神界地圖素材庫與遊戲匯出不同');
console.log('神界大地圖：使用者原稿與編修圖SHA256驗證通過，素材庫與遊戲一致。');

const invasionRoot = path.join(sourceRoot, '..', 'demon-realm-portal');
const invasion = JSON.parse(fs.readFileSync(path.join(invasionRoot, 'source.json'), 'utf8'));
for (const [entry, file] of [[invasion.reference, 'reference-user.png'], [invasion.original, 'portal-generated.png'], [invasion.game, 'demon-realm-portal.webp']]) {
  if (entry.file !== file || hash(path.join(invasionRoot, file)) !== entry.sha256) throw new Error(file + ' 與素材來源紀錄不同');
}
const invasionTarget = path.join(REPO_ROOT, 'images/world-map', invasion.game.file);
if (mode === '--apply') fs.copyFileSync(path.join(invasionRoot, invasion.game.file), invasionTarget);
if (!fs.existsSync(invasionTarget) || hash(invasionTarget) !== invasion.game.sha256) throw new Error('魔軍傳送門素材庫與遊戲匯出不同');
console.log('魔軍傳送門：參考圖、生成母圖與遊戲匯出 SHA256 驗證通過。');

const alertRoot = path.join(sourceRoot, '..', 'demon-realm-alert');
const alertRecord = JSON.parse(fs.readFileSync(path.join(alertRoot, 'source.json'), 'utf8'));
for (const [entry, file] of [[alertRecord.original, 'demon-realm-alert.mote'], [alertRecord.game, 'demon-realm-alert.png']]) {
  if (entry.file !== file || hash(path.join(alertRoot, file)) !== entry.sha256) throw new Error(file + ' 與素材來源紀錄不同');
}
const alertTarget = path.join(REPO_ROOT, 'images/world-map', alertRecord.game.file);
if (mode === '--apply') fs.copyFileSync(path.join(alertRoot, alertRecord.game.file), alertTarget);
if (!fs.existsSync(alertTarget) || hash(alertTarget) !== alertRecord.game.sha256) throw new Error('魔軍提示圖示素材庫與遊戲匯出不同');
console.log('魔軍提示圖示：Mote 來源與遊戲匯出 SHA256 驗證通過。');
