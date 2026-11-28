#!/usr/bin/env node
/**
 * 《神力之巔》電影級序章全片（93.5s）— 電影旁白字幕燒錄腳本
 *
 * 依 opening_animation/旁白.md 11 句正式文案，精準對齊 93.5 秒電影級全片每個分鏡節拍點，
 * 以 ASS 電影級暖白明晰排版 + 毫秒級柔化淡入淡出渲染，音軌無損直通。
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
const ASS_FILE = path.join(__dirname, 'review', 'opening_cinematic_subtitles.ass');
const OUTPUT_VIDEO = path.join(__dirname, 'opening_cinematic_full_subtitled.mp4');

// 精準對齊 93.5s 電影級全片（Part 1: 0-33s, Part 2: 32.2-58.2s, Part 3: 57.5-93.5s）
const SUBTITLES = [
  { start: 1.8, end: 6.8, fadeIn: 580, fadeOut: 680, text: '我們曾以為，天界的光永遠不會熄滅' },
  { start: 8.2, end: 14.2, fadeIn: 580, fadeOut: 680, text: '直到魔軍踏入至高聖殿...' },
  { start: 17.0, end: 21.5, fadeIn: 560, fadeOut: 490, text: '神殿破碎，天界失守' },
  { start: 23.2, end: 28.8, fadeIn: 590, fadeOut: 600, text: '連熾天使也墜入了深淵' },
  { start: 33.5, end: 37.5, fadeIn: 400, fadeOut: 520, text: '薩爾維恩，黑暗與光明的交界' },
  { start: 38.2, end: 41.5, fadeIn: 400, fadeOut: 520, text: '黑暗逐漸蔓延' },
  { start: 43.0, end: 52.0, fadeIn: 450, fadeOut: 550, text: '然而希望之光並未熄滅' },
  { start: 59.0, end: 64.5, fadeIn: 450, fadeOut: 550, text: '凝聚最後的力量' },
  { start: 66.5, end: 72.5, fadeIn: 450, fadeOut: 550, text: '為了守護最後的淨土' },
  { start: 74.5, end: 80.5, fadeIn: 450, fadeOut: 550, text: '再次舉起手中之劍' },
  { start: 82.8, end: 89.5, fadeIn: 450, fadeOut: 700, text: '哪怕孤身一人' },
];

function formatAssTime(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const cs = Math.round((sec - Math.floor(sec)) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function buildAssContent() {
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

  const lines = SUBTITLES.map((item) => {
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

  fs.mkdirSync(path.dirname(ASS_FILE), { recursive: true });
  fs.writeFileSync(ASS_FILE, '\uFEFF' + buildAssContent(), 'utf8');

  // FFmpeg Windows filter path escaping for ass=filename=...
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

  console.log('開始渲染《神力之巔》電影級序章（含旁白字幕版）...');
  const result = spawnSync('ffmpeg', args, { stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`[錯誤] ffmpeg 字幕燒錄失敗（exit code ${result.status}）。`);
    process.exit(result.status ?? 1);
  }

  console.log(`含旁白版本輸出完成：${OUTPUT_VIDEO}`);
}

main();
