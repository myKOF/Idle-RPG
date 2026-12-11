'use strict';
// 原生技能繪圖來源 → 素材庫 → 遊戲。只輸出三個新分類，不重畫現有技能圖示。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {launchHeadless} = require('../lib/headless-browser.cjs');
const {resolveLibraryRoot} = require('../vfx/vfx-library-root.cjs');
const ROOT = path.resolve(__dirname, '../..');
const IDS = ['attack', 'defense', 'other'];
async function main() {
  const library = resolveLibraryRoot();
  const destination = path.join(library.root, 'ui', 'legendary-enchant');
  const sourcePath = path.join(ROOT, 'tools/skill-icons/skill-icon-painter.js');
  const browser = await launchHeadless({prefix:'idle-legendary-icons-', maxLifetimeMs:120000});
  let ws;
  try {
    const page = await browser.waitForPage();
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {ws.onopen = resolve; ws.onerror = reject;});
    let next = 1;
    const pending = new Map();
    ws.onmessage = e => {
      const m = JSON.parse(e.data), waiter = pending.get(m.id);
      if (!waiter) return;
      pending.delete(m.id); if (m.error) waiter.reject(Error(JSON.stringify(m.error))); else waiter.resolve(m.result);
    };
    const send = (method, params) => new Promise((resolve, reject) => {
      const id = next++; pending.set(id, {resolve, reject}); ws.send(JSON.stringify({id, method, params}));
    });
    const loaded = await send('Runtime.evaluate', {expression:fs.readFileSync(sourcePath, 'utf8')});
    if (loaded.exceptionDetails) throw Error(JSON.stringify(loaded.exceptionDetails));
    const result = await send('Runtime.evaluate', {expression:
      'JSON.stringify(Object.fromEntries(' + JSON.stringify(IDS) + '.map(id=>{const cv=document.createElement("canvas");cv.width=cv.height=128;cv.getContext("2d").drawImage(SkillIconPainter.paint(id,128),0,0);return [id,cv.toDataURL("image/png")];})))', returnByValue:true});
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
    const urls = JSON.parse(result.result.value), hashes = {};
    fs.mkdirSync(path.join(destination, 'source'), {recursive:true});
    for (const id of IDS) {
      const png = Buffer.from(urls[id].split(',')[1], 'base64');
      if (png.readUInt32BE(16) !== 128 || png.readUInt32BE(20) !== 128) throw Error('尺寸錯誤 ' + id);
      const asset = path.join(destination, id + '.png');
      fs.writeFileSync(asset, png);
      fs.copyFileSync(asset, path.join(ROOT, 'images/skills', id + '.png'));
      hashes[id] = crypto.createHash('sha256').update(png).digest('hex');
    }
    fs.copyFileSync(sourcePath, path.join(destination, 'source/skill-icon-painter.js'));
    const manifest = {author:'Idle-RPG project original procedural artwork', date:'2026-12-12',
      source:'source/skill-icon-painter.js', exportTool:'tools/skill-icons/export-legendary-categories.cjs',
      dimensions:[128,128], hashes, license:'Project-owned original art; no external pixels or assets.',
      workflow:'RPG Mote Studio inspected; pixel animation workflow did not match existing smooth skill icons. Extended the project-native Canvas skill painter with three original compositions.'};
    fs.writeFileSync(path.join(destination, 'provenance.json'), JSON.stringify(manifest, null, 2) + '\n');
    console.log(JSON.stringify({library:library.libraryId, destination, hashes}, null, 2));
  } finally {if (ws) ws.close(); await browser.close();}
}
main().catch(e => {console.error(e); process.exitCode = 1;});
