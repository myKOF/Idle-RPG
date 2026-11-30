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

function parseTimestamp(ts) {
  const m = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(ts);
  if (!m) return NaN;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function parseNarrationMd(mdPath) {
  const raw = fs.readFileSync(mdPath, 'utf8');
  const rows = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) continue;
    const cols = trimmed.split('|').slice(1, -1).map((c) => c.trim());
    if (cols.length < 6) continue;
    if (!/^\d+$/.test(cols[0])) continue; // 跳過表頭與分隔線
    const start = parseTimestamp(cols[1]);
    const end = parseTimestamp(cols[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    rows.push({
      shot: Number(cols[0]),
      start,
      end,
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

  const entries = parseNarrationMd(NARRATION_MD);
  entries.forEach((item, idx) => {
    console.log(`  [${idx + 1}] ${formatAssTime(item.start)} -> ${formatAssTime(item.end)} : ${item.text}`);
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
