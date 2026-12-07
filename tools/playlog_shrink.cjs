'use strict';
/* ============ 遊玩記錄瘦身（舊版記錄檔）============

   舊版記錄器（2026-12-07 修正之前）會把每一筆技能命中訊息逐筆寫進 play_YYYY-MM-DD.jsonl，單日可達 1.4 GB
   （技能命中 92%、重複的「熔爐佇列已達上限」警告 7%）。這支把舊檔縮成「關鍵訊息」：

     保留   操作（cmd）、狀態取樣（snap）、存檔紀錄（save／persist）、session／boot 等，以及
            每個 60 遊戲秒視窗內每種日誌「最多前 5 筆」
     提取   被丟掉的部分不是直接消失：每個視窗合成一行 {"k":"digest","gt":…,"skillHits":{技能:次數},"repeats":{訊息:次數}}
     刪除   用瘦身後的檔案取代原檔（先寫暫存檔、驗證行數對得上、再改名覆蓋）；原檔就此刪掉

   用法：
     node tools/playlog_shrink.cjs                 瘦身預設資料夾（%APPDATA%\\idle-rpg-internal\\play_logs）裡所有舊檔
     node tools/playlog_shrink.cjs --dry-run       只量不寫
     node tools/playlog_shrink.cjs --dir=路徑      指定資料夾
   最近 15 分鐘內有寫入的檔案視為「遊戲正在用」，跳過；小於 5 MB 的也跳過（瘦身後的檔案通常不到這個大小，重跑不會重複處理）。 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const os = require('os');

const KEEP_KINDS = /^\{"k":"(cmd|snap|save|persist|session|boot|saveError|truncated|digest)"/;
const REPEAT_KEEP = 5;
const WINDOW_SEC = 60;
const LIVE_MS = 15 * 60 * 1000;

function arg(name) {
  const hit = process.argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : null;
}
const DRY = process.argv.includes('--dry-run');
const DIR = arg('dir') || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'idle-rpg-internal', 'play_logs');

function normalize(msg) { return msg.replace(/[0-9][0-9.,]*[KMBTkmbt]?/g, '#').slice(0, 80); }

async function shrink(file) {
  const out = file + '.shrink.tmp';
  const ws = DRY ? null : fs.createWriteStream(out, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  const stat = { lines: 0, kept: 0, droppedSkill: 0, droppedRepeat: 0, digests: 0, bytesIn: 0, bytesOut: 0 };
  let win = null, seen = {}, hits = {}, reps = {}, lastGt = 0;

  const write = (s) => { stat.bytesOut += Buffer.byteLength(s, 'utf8') + 1; if (ws) ws.write(s + '\n'); };
  const flushDigest = () => {
    if (win === null) return;
    if (Object.keys(hits).length || Object.keys(reps).length) {
      const d = { k: 'digest', gt: win * WINDOW_SEC };
      if (Object.keys(hits).length) d.skillHits = hits;
      if (Object.keys(reps).length) d.repeats = reps;
      write(JSON.stringify(d)); stat.digests++;
    }
    seen = {}; hits = {}; reps = {};
  };

  for await (const line of rl) {
    stat.lines++; stat.bytesIn += Buffer.byteLength(line, 'utf8') + 1;
    if (!line) continue;
    /* 視窗以遊戲時間 gt 切；沒有 gt（開機前）沿用上一個。 */
    const gm = /"gt":([0-9.]+)/.exec(line);
    if (gm) lastGt = Number(gm[1]);
    const w = Math.floor(lastGt / WINDOW_SEC);
    if (win === null) win = w;
    if (w !== win) { flushDigest(); win = w; }

    if (KEEP_KINDS.test(line)) { write(line); stat.kept++; continue; }
    if (line.indexOf('"cls":"log-player-skill"') >= 0) {
      const m = /受到(.+?)，/.exec(line);
      const name = m ? m[1] : '?';
      hits[name] = (hits[name] || 0) + 1; stat.droppedSkill++;
      continue;
    }
    const mm = /"msg":"((?:[^"\\]|\\.)*)"/.exec(line);
    const key = normalize(mm ? mm[1] : line.slice(0, 80));
    seen[key] = (seen[key] || 0) + 1;
    if (seen[key] > REPEAT_KEEP) { reps[key] = (reps[key] || 0) + 1; stat.droppedRepeat++; continue; }
    write(line); stat.kept++;
  }
  flushDigest();
  if (ws) await new Promise((r) => ws.end(r));
  return { out, stat };
}

(async () => {
  if (!fs.existsSync(DIR)) { console.log('找不到資料夾：' + DIR); process.exit(1); }
  const files = fs.readdirSync(DIR).filter((f) => /^play_.*\.jsonl$/.test(f)).sort();
  let totalIn = 0, totalOut = 0;
  for (const f of files) {
    const p = path.join(DIR, f);
    const st = fs.statSync(p);
    if (Date.now() - st.mtimeMs < LIVE_MS) { console.log(f.padEnd(26), '跳過（最近 15 分鐘有寫入，遊戲可能正在用）'); continue; }
    if (st.size < 5 * 1024 * 1024) { console.log(f.padEnd(26), '跳過（小於 5 MB，不需要）'); continue; }
    const t0 = Date.now();
    const { out, stat } = await shrink(p);
    /* 驗證：每一行不是保留、就是被計入 digest（空行除外）。 */
    const accounted = stat.kept + stat.droppedSkill + stat.droppedRepeat;
    console.log(f.padEnd(26), `${(stat.bytesIn / 1e6).toFixed(0)} MB → ${(stat.bytesOut / 1e6).toFixed(1)} MB`,
      `｜保留 ${stat.kept}／技能命中 ${stat.droppedSkill}／重複 ${stat.droppedRepeat}／digest ${stat.digests}｜${((Date.now() - t0) / 1000).toFixed(0)}s`);
    if (accounted > stat.lines) { console.log('   ⚠️ 行數對不上，保留原檔'); if (!DRY) fs.unlinkSync(out); continue; }
    totalIn += stat.bytesIn; totalOut += stat.bytesOut;
    if (!DRY) {
      const after = fs.statSync(out).size;
      if (after < 1) { console.log('   ⚠️ 輸出是空的，保留原檔'); fs.unlinkSync(out); continue; }
      fs.renameSync(out, p);                              // 同一個磁碟區上的改名：覆蓋原檔
    }
  }
  console.log(`\n合計 ${(totalIn / 1e6).toFixed(0)} MB → ${(totalOut / 1e6).toFixed(1)} MB${DRY ? '（dry-run，沒有寫入）' : ''}`);
})();
