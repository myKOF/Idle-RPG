#!/usr/bin/env node
/**
 * 《神力之巔》電影級序章全片（93.5s）— 電影旁白字幕燒錄腳本
 *
 * 即時讀取 opening_animation/旁白.md 的最新文案與淡入淡出毫秒數，
 * 對應至 93.5 秒電影級全片的精準分鏡節拍點，以 ASS 電影級暖白排版渲染，音軌無損直通。
 *
 * 輸出：opening_animation/opening_cinematic_full_subtitled.mp4
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const INPUT_VIDEO = path.join(__dirname, 'opening_cinematic_full.mp4');
const NARRATION_MD = path.join(__dirname, '旁白.md');
const ASS_FILE = path.join(__dirname, 'review', 'opening_cinematic_subtitles.ass');
const OUTPUT_VIDEO = path.join(__dirname, 'opening_cinematic_full_subtitled.mp4');

// 93.5s 電影級全片的 11 個分鏡時間槽（對應 旁白.md 第 1~11 列）
const CINEMATIC_SLOTS = [
  { start: 1.8, end: 6.8 },   // 1: Shot 1A
  { start: 8.2, end: 14.2 },  // 2: Shot 1B
  { start: 17.0, end: 21.5 }, // 3: Shot 2A
  { start: 23.2, end: 28.8 }, // 4: Shot 2B
  { start: 33.5, end: 37.5 }, // 5: Shot 3A-1
  { start: 38.2, end: 41.5 }, // 6: Shot 3A-2
  { start: 43.0, end: 52.0 }, // 7: Shot 3B/D
  { start: 59.0, end: 64.5 }, // 8: Shot 4A
  { start: 66.5, end: 72.5 }, // 9: Shot 4B
  { start: 74.5, end: 80.5 }, // 10: Shot 4C
  { start: 82.8, end: 89.5 }, // 11: Shot 5
];

function parseNarrationMd(mdPath) {
  const raw = fs.readFileSync(mdPath, 'utf8');
  const rows = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) continue;
    const cols = trimmed.split('|').slice(1, -1).map((c) => c.trim());
    if (cols.length < 6) continue;
    if (!/^\d+$/.test(cols[0])) continue; // 跳過表頭與分隔線
    rows.push({
      shot: Number(cols[0]),
      fadeIn: Number(cols[3]) || 450,
      fadeOut: Number(cols[4]) || 550,
      text: cols[5],
    });
  }
  return rows;
}

function formatAssTime(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const cs = Math.round((sec - Math.floor(sec)) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function buildAssContent(entries) {
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Narration,Microsoft JhengHei,52,&H00E8F4FA,&H000000FF,&H400A0A0E,&H90000000,1,0,0,0,100,100,4,0,1,1.8,2.6,2,120,120,76,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const lines = entries.map((item) => {
    const startStr = formatAssTime(item.start);
    const endStr = formatAssTime(item.end);
    return `Dialogue: 0,${startStr},${endStr},Narration,,0,0,0,,{\\fad(${item.fadeIn},${item.fadeOut})}${item.text}`;
  });

  return header + lines.join('\n') + '\n';
}

function main() {
  if (!fs.existsSync(INPUT_VIDEO)) {
    console.error(`[錯誤] 找不到來源全片：${INPUT_VIDEO}`);
    process.exit(1);
  }
  if (!fs.existsSync(NARRATION_MD)) {
    console.error(`[錯誤] 找不到旁白檔：${NARRATION_MD}`);
    process.exit(1);
  }

  const rows = parseNarrationMd(NARRATION_MD);
  const entries = rows.map((row, idx) => {
    const slot = CINEMATIC_SLOTS[idx];
    if (!slot) {
      throw new Error(`旁白.md 第 ${idx + 1} 列超出預設 11 個時間槽，請擴充 CINEMATIC_SLOTS。`);
    }
    console.log(`  [${idx + 1}] ${formatAssTime(slot.start)} -> ${formatAssTime(slot.end)} : ${row.text}`);
    return { ...slot, fadeIn: row.fadeIn, fadeOut: row.fadeOut, text: row.text };
  });

  fs.mkdirSync(path.dirname(ASS_FILE), { recursive: true });
  fs.writeFileSync(ASS_FILE, '\uFEFF' + buildAssContent(entries), 'utf8');

  const escapedAss = ASS_FILE.replace(/\\/g, '/').replace(/:/g, '\\:');

  const args = [
    '-y',
    '-i', INPUT_VIDEO,
    '-vf', `ass=filename='${escapedAss}'`,
    '-c:v', 'libx264',
    '-preset', 'slow',
    '-crf', '17',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'copy',
    '-movflags', '+faststart',
    OUTPUT_VIDEO,
  ];

  console.log('開始渲染《神力之巔》電影級序章（即時同步 旁白.md 最新文案）...');
  const result = spawnSync('ffmpeg', args, { stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`[錯誤] ffmpeg 字幕燒錄失敗（exit code ${result.status}）。`);
    process.exit(result.status ?? 1);
  }

  console.log(`含最新旁白版本輸出完成：${OUTPUT_VIDEO}`);
}

main();
