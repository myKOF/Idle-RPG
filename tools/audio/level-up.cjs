'use strict';
// 原創程序音效：升級提示「戰鼓號角」（2026-12-01 使用者從 8 個候選選定 H）。
// 低沉鼓擊 → 兩聲短號角（鋸齒波＋低通）→ 尾端一個鈴音。不引用外部錄音或音色庫。
// 輸出 assets/audio/level-up.wav（單聲道 16-bit 44.1kHz，1.5 秒），響度對齊舊檔的 RMS（用法：node tools/audio/level-up.cjs）。
const fs = require('node:fs');
const path = require('node:path');
const RATE = 44100, TAU = 2 * Math.PI, LEN = 1.5;
const OUT = path.join(__dirname, '..', '..', 'assets', 'audio', 'level-up.wav');
const buf = new Float64Array(Math.round(RATE * LEN));
const midi = n => 440 * Math.pow(2, (n - 69) / 12);

function lowpass(x, fc, q) {   // RBJ biquad
  const w = TAU * fc / RATE, al = Math.sin(w) / (2 * q), c = Math.cos(w);
  const b0 = (1 - c) / 2, b1 = 1 - c, b2 = b0, a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
  const y = new Float64Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const o = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = o; y[i] = o;
  }
  return y;
}
function mix(at, arr) { const s = Math.round(at * RATE); for (let i = 0; i < arr.length && s + i < buf.length; i++) buf[s + i] += arr[i]; }

// 指數衰減的正弦（可掃頻）：attack 線性升到 peak，之後指數降到 0.0001
function sine(at, f0, f1, dur, peak, attack) {
  const n = Math.round(dur * RATE), a = new Float64Array(n); let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE, f = f1 ? f0 * Math.pow(f1 / f0, t / dur) : f0;
    ph += TAU * f / RATE;
    const env = t < attack ? peak * t / attack : peak * Math.pow(0.0001 / peak, (t - attack) / (dur - attack));
    a[i] = Math.sin(ph) * env;
  }
  mix(at, a);
}
function bell(at, f, dur, peak) {
  [[1, 1, 1], [2.76, 0.35, 1.6], [5.4, 0.15, 1.6]].forEach(([r, a, dv]) => sine(at, f * r, 0, dur / dv, peak * a, 0.004));
}
function drum(at) {
  sine(at, 110, 45, 0.5, 0.7, 0.003);
  let s = 12345; const rng = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 2147483648 - 1; };
  const n = Math.round(0.2 * RATE), x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = rng();
  const y = lowpass(x, 900, 0.7);
  for (let i = 0; i < n; i++) y[i] *= 0.3 * Math.pow(0.0001 / 0.3, Math.min(1, i / RATE / 0.18));
  mix(at, y);
}
function horn(at, notes, d) {
  const n = Math.round((d + 0.05) * RATE), sum = new Float64Array(n);
  for (const note of notes) for (const dt of [-6, 6]) {
    const f = midi(note) * Math.pow(2, dt / 1200); let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / RATE; ph += f / RATE; ph -= Math.floor(ph);
      const env = t < 0.04 ? 0.07 * t / 0.04 : t < d * 0.5 ? 0.07 : 0.07 * Math.pow(0.0001 / 0.07, Math.min(1, (t - d * 0.5) / (d * 0.5)));
      sum[i] += (2 * ph - 1) * env;
    }
  }
  mix(at, lowpass(lowpass(sum, 1800, 0.7), 1800, 0.7));
}

drum(0);
horn(0.22, [67, 72], 0.22);
horn(0.48, [72, 79, 84], 0.85);
bell(0.55, midi(96), 0.7, 0.07);

// 響度對齊舊檔（旋律版升級音）1.5 秒的 RMS 0.173
const TARGET_RMS = Number(process.env.TARGET_RMS) || 0.173;
let sq = 0; for (const v of buf) sq += v * v;
const rms = Math.sqrt(sq / buf.length);
const k = TARGET_RMS ? TARGET_RMS / rms : 1;
let peak = 0; for (let i = 0; i < buf.length; i++) { buf[i] *= k; peak = Math.max(peak, Math.abs(buf[i])); }
const lim = peak > 0.95 ? 0.95 / peak : 1;
const fade = Math.round(0.02 * RATE);
const pcm = Buffer.alloc(44 + buf.length * 2);
pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + buf.length * 2, 4); pcm.write('WAVEfmt ', 8);
pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
pcm.writeUInt32LE(RATE, 24); pcm.writeUInt32LE(RATE * 2, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34);
pcm.write('data', 36); pcm.writeUInt32LE(buf.length * 2, 40);
for (let i = 0; i < buf.length; i++) {
  const tail = Math.min(1, (buf.length - i) / fade);
  pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, buf[i] * lim * tail)) * 32767), 44 + i * 2);
}
fs.writeFileSync(OUT, pcm);
console.log(`rms(before gain)=${rms.toFixed(4)} gain=${k.toFixed(3)} peak=${(peak * lim).toFixed(3)} -> ${OUT}`);
