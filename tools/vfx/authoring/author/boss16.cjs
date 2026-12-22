'use strict';
/* boss16.cjs — 第16隻封魔塔BOSS（冥火女妖，鬼火法師）的全部特效。
   模型與動作見 docs/assets/BOSS16_SOURCE.md；播放邏輯在 js/boss-wraith-fx.js。
   三套顏色：紫色（第 1 套，id 如下）、青色（第 2 套蒼焰女妖，id 加 -cyan）、橘紅色（第 3 套赤焰女妖，id 加 -ember）；
   形狀與時序完全相同、只換圖集與色票。

     boss16-ghostfire     雙手常駐鬼火（循環；掛在 Fx_FireL／Fx_FireR，原點＝火焰根部＝掌心上緣）
     boss16-charge        施法蓄力：手上的火變大、周圍的火星與火苗被吸進手裡（循環，跟著手走）
     boss16-muzzle        出手閃光（一次）
     boss16-bolt          攻擊1 鬼火彈（循環；Runtime 每幀移動，火焰是世界座標粒子，自然拖出火尾）
     boss16-bolt-hit      鬼火彈命中
     boss16-orb-big       攻擊2／3 大鬼火球（循環，同上）
     boss16-orb-big-hit   大鬼火球命中
     boss16-pillar        攻擊3 落地後從目標腳下噴出的鬼火柱（一次；原點＝地面）

   座標：+X 向右、+Y 向下。尺寸基準：每個模型公尺約 80 畫面像素（與 js/boss-wraith-fx.js 的 PX_PER_MODEL_M 相同）。
   火焰全部用同一張寫實火焰圖集：素材庫 claude-authored/boss16-void-empress-20261217/vfx/ghostfire-photo_256x256.png，
   取自 CC0 的 new_materials/fire/fire_31~40（10 種小火焰形狀），依亮度重新上成紫色，產生器 tools/ghostfire_photo_sheet.py；
   青色／橘紅色版是同一支產生器加 --palette cyan／ember 的 ghostfire-cyan／ember_256x256.png。
   每顆粒子隨機拿一種形狀（sheet randomStart、fps 0.01＝不換格），重疊、往上竄、淡出，就是會翻騰的火。
   圖集每格火焰根部對齊格子底部往上 12%：anchor y = 0.88 讓火從原點長出來；飛行的火球用 0.6（火的中段在原點）。

   濃淡：加法混合疊太多片就會變成看不到背景的實心白塊（2026-12-18 使用者回報），
   所以每層的 rate × lifetime（同時疊幾片）與 alpha 都壓著，淡出時顏色也從白漸變成紫（半透明的白在加法下是灰）。
   用法：node tools/vfx/authoring/author/boss16.cjs */
const kit = require('../preset-kit.cjs');
const { A, C, sprite, particle } = kit;

const PKG = 'claude-authored/boss16-void-empress-20261217/vfx/';
const PALETTES = {
  '': { fire: PKG + 'ghostfire-photo_256x256.png',
    P: { glow: '#7a2cd6', spark: '#f0c8ff', outer: '#a35cff', flash: '#d6a4ff', deep: '#8a3cff', hot: '#f4dcff' },
    fade: [[0, '#ffffff'], [0.45, '#e8b8ff'], [1, '#9a4dff']] },
  '-cyan': { fire: PKG + 'ghostfire-cyan_256x256.png',
    P: { glow: '#1f8fb8', spark: '#c8f6ff', outer: '#38c8f0', flash: '#9ae8ff', deep: '#1fa6d6', hot: '#dcfcff' },
    fade: [[0, '#ffffff'], [0.45, '#b8f2ff'], [1, '#2fb6e6']] },
  '-ember': { fire: PKG + 'ghostfire-ember_256x256.png',
    P: { glow: '#c83a10', spark: '#ffd2a0', outer: '#ff6a28', flash: '#ffaa70', deep: '#e04a14', hot: '#ffe6c8' },
    fade: [[0, '#ffffff'], [0.45, '#ffc690'], [1, '#ff5a1e']] }
};
let FIRE, P, FADE;   // build() 依色票設定
const SHAPES = { columns: 5, rows: 2, count: 10, mode: 'fps', fps: 0.01, loop: true, randomStart: true };   // fps 0.01：每顆粒子一生只用自己那一格（Core 要求 fps 為正數）
const ROOT = { x: 0.5, y: 0.88 };   // 火從原點往上長
const MID = { x: 0.5, y: 0.6 };     // 火焰中段在原點（飛行中的火球、爆開的火團）
const cell = h => +(h / 256).toFixed(4);          // 想要的格子邊長（像素）→ scale
/* 加法混合下，半透明的白色就是灰色：外焰整層染色（P.outer），主火焰淡出時也從白漸變成主色（FADE），才不會出現灰霧。 */
const local = l => { l.worldSpace = false; return l; };   // 跟著特效走（吸進手裡的火星），不留在原地

function build(sfx) {
FIRE = PALETTES[sfx].fire; P = PALETTES[sfx].P; FADE = PALETTES[sfx].fade;
/* ---------- 雙手常駐鬼火 ---------- */
kit.write({
  id: 'boss16-ghostfire' + sfx, duration: 1.6, loop: true,
  sizing: { authored: { radius: 24 }, shape: 'circle' },
  layers: [
    // 火光照在手上：很淡，不是光球
    sprite({ id: 'glow', asset: A.dot, z: 0, y: -10, size: 48, alpha: 0.15, tint: P.glow, blend: 'add', duration: 1.6,
      alphaOverLife: [[0, 0.8], [0.3, 1], [0.55, 0.75], [0.8, 1], [1, 0.8]] }),
    // 外焰：大、淡，撐出火的體積
    particle({ id: 'outer', asset: FIRE, z: 1, rate: 4, lifetime: [0.5, 0.7], spawnRadius: 4, speed: [26, 40], direction: -90, spread: 10,
      startScale: [cell(62), cell(74)], rotationStart: [-0.12, 0.12], rotationSpeed: [-0.3, 0.3], anchor: ROOT, sheet: SHAPES,
      tint: P.outer, blend: 'add', alpha: 0.22, alphaOverLife: [[0, 0], [0.2, 1], [0.6, 0.5], [1, 0]], scaleOverLife: [[0, 0.85], [0.3, 1], [1, 0.45]] }),
    // 火焰主體：往上竄、越高越細，疊起來就是收尖的火舌
    particle({ id: 'fire', asset: FIRE, z: 2, rate: 9, lifetime: [0.32, 0.5], spawnRadius: 3, speed: [34, 56], direction: -90, spread: 8,
      startScale: [cell(46), cell(58)], rotationStart: [-0.1, 0.1], rotationSpeed: [-0.4, 0.4], anchor: ROOT, sheet: SHAPES,
      tint: '#ffffff', tintOverLife: FADE, blend: 'add', alpha: 0.42,
      alphaOverLife: [[0, 0], [0.12, 1], [0.55, 0.7], [1, 0]], scaleOverLife: [[0, 0.9], [0.25, 1], [1, 0.35]] }),
    // 白熱根部：小、亮、貼著手不走
    particle({ id: 'root', asset: FIRE, z: 3, rate: 7, lifetime: [0.18, 0.28], spawnRadius: 2, speed: [4, 10], direction: -90, spread: 25,
      startScale: [cell(26), cell(32)], rotationStart: [-0.2, 0.2], anchor: ROOT, sheet: SHAPES,
      blend: 'add', alpha: 0.45, alphaOverLife: [[0, 0], [0.25, 1], [1, 0]], scaleOverLife: [[0, 0.8], [1, 1.05]] }),
    // 冥火星
    particle({ id: 'sparks', asset: A.dot, z: 5, y: -16, rate: 8, lifetime: [0.6, 1.1], spawnRadius: 9, speed: [26, 50], direction: -90, spread: 40,
      startPx: [2, 3.5], tint: P.spark, blend: 'add', alpha: 0.9, alphaOverLife: [[0, 0], [0.2, 1], [1, 0]], scaleOverLife: [[0, 1], [1, 0.4]] })
  ]
});

/* ---------- 施法蓄力：火變大，周圍的火星、火苗被吸進手裡 ---------- */
kit.write({
  id: 'boss16-charge' + sfx, duration: 0.6, loop: true,
  sizing: { authored: { radius: 46 }, shape: 'circle' },
  layers: [
    sprite({ id: 'glow', asset: A.dot, z: 0, y: -6, size: 76, alpha: 0.3, tint: P.deep, blend: 'add', duration: 0.6,
      alphaOverLife: [[0, 0.7], [0.5, 1], [1, 0.7]], scaleOverLife: [[0, 0.9], [0.5, 1.1], [1, 0.9]] }),
    local(particle({ id: 'suckSparks', asset: A.dot, z: 4, rate: 36, lifetime: [0.32, 0.45], spawnRadius: 48, speed: [0, 0], radialSpeed: -120,
      startPx: [2.5, 4.5], tint: P.spark, blend: 'add', alpha: 0.9, alphaOverLife: [[0, 0], [0.3, 1], [1, 0.3]], scaleOverLife: [[0, 1], [1, 0.5]] })),
    local(particle({ id: 'suckFlames', asset: FIRE, z: 2, rate: 10, lifetime: [0.34, 0.42], spawnRadius: 40, speed: [0, 0], radialSpeed: -95,
      startScale: [cell(26), cell(34)], rotationStart: [-0.3, 0.3], anchor: MID, sheet: SHAPES, tint: P.outer, blend: 'add', alpha: 0.4,
      alphaOverLife: [[0, 0], [0.35, 1], [1, 0]], scaleOverLife: [[0, 1], [1, 0.4]] })),
    // 手上的火燒得更旺
    particle({ id: 'flare', asset: FIRE, z: 3, rate: 12, lifetime: [0.26, 0.4], spawnRadius: 4, speed: [30, 50], direction: -90, spread: 14,
      startScale: [cell(58), cell(72)], rotationStart: [-0.12, 0.12], anchor: ROOT, sheet: SHAPES, tint: '#ffffff', tintOverLife: FADE,
      blend: 'add', alpha: 0.4, alphaOverLife: [[0, 0], [0.15, 1], [0.6, 0.6], [1, 0]], scaleOverLife: [[0, 0.8], [0.3, 1], [1, 0.4]] })
  ]
});

/* ---------- 出手閃光 ---------- */
kit.write({
  id: 'boss16-muzzle' + sfx, duration: 0.45,
  sizing: { authored: { radius: 40 }, shape: 'circle' },
  layers: [
    sprite({ id: 'flash', asset: A.dot, z: 2, size: 80, alpha: 0.5, tint: P.flash, blend: 'add', duration: 0.3,
      alphaOverLife: C.flash, scaleOverLife: [[0, 0.5], [0.3, 1.1], [1, 1.3]] }),
    sprite({ id: 'ring', asset: A.ringSoft, z: 1, size: 40, alpha: 0.7, tint: P.outer, blend: 'add', duration: 0.35,
      alphaOverLife: C.fadeOut, scaleOverLife: [[0, 0.4], [1, 2.4]] }),
    particle({ id: 'burst', asset: FIRE, z: 3, burst: 8, lifetime: [0.25, 0.4], spawnRadius: 4, speed: [70, 140], direction: 0, spread: 360, drag: 3,
      startScale: [cell(30), cell(44)], rotationStart: [-3.14, 3.14], anchor: MID, sheet: SHAPES, tint: '#ffffff', tintOverLife: FADE,
      blend: 'add', alpha: 0.5, alphaOverLife: [[0, 1], [1, 0]], scaleOverLife: [[0, 0.8], [1, 0.4]] }),
    particle({ id: 'sparks', asset: A.dot, z: 4, burst: 16, lifetime: [0.25, 0.45], spawnRadius: 4, speed: [90, 220], direction: 0, spread: 360, drag: 2.5,
      startPx: [2, 3.5], tint: P.spark, blend: 'add', alpha: 1, alphaOverLife: C.fadeOut })
  ]
});

/* ---------- 飛行中的鬼火：頭部是一團火，火焰與火星是世界座標，飛過的路徑自然留下火尾 ---------- */
function projectile(id, k, o) {
  return {
    id, duration: 0.6, loop: true,
    sizing: { authored: { radius: Math.round(20 * k) }, shape: 'circle' },
    layers: [
      sprite({ id: 'glow', asset: A.dot, z: 0, size: Math.round(50 * k), alpha: 0.38, tint: P.deep, blend: 'add', duration: 0.6,
        alphaOverLife: [[0, 0.85], [0.5, 1], [1, 0.85]], scaleOverLife: [[0, 0.95], [0.5, 1.08], [1, 0.95]] }),
      sprite({ id: 'core', asset: A.dot, z: 4, size: Math.round(14 * k), alpha: 0.75, tint: P.hot, blend: 'add', duration: 0.6 }),
      particle({ id: 'flames', asset: FIRE, z: 2, rate: o.rate, lifetime: [0.25, 0.42], spawnRadius: Math.round(4 * k), speed: [10, 34], direction: -90, spread: 50,
        startScale: [cell(40 * k), cell(54 * k)], rotationStart: [-0.4, 0.4], rotationSpeed: [-1, 1], anchor: MID, sheet: SHAPES,
        tint: '#ffffff', tintOverLife: FADE, blend: 'add', alpha: 0.3,
        alphaOverLife: [[0, 0], [0.1, 1], [0.5, 0.6], [1, 0]], scaleOverLife: [[0, 1], [0.3, 0.9], [1, 0.3]] }),
      particle({ id: 'embers', asset: A.dot, z: 5, rate: o.embers, lifetime: [0.3, 0.6], spawnRadius: Math.round(6 * k), speed: [10, 40], direction: -90, spread: 300,
        startPx: [2, 3.5], tint: P.spark, blend: 'add', alpha: 0.9, alphaOverLife: [[0, 1], [1, 0]], scaleOverLife: [[0, 1], [1, 0.4]] })
    ].concat(o.extra || [])
  };
}
/* 火焰發射率要夠高，飛行時一片接一片才是連續的火尾（太低會變成一顆顆斷開的小火） */
kit.write(projectile('boss16-bolt' + sfx, 1.4, { rate: 90, embers: 30 }));
kit.write(projectile('boss16-orb-big' + sfx, 2.2, { rate: 110, embers: 40, extra: [
  // 繞著大火球轉的火星
  local(particle({ id: 'orbit', asset: A.dot, z: 5, rate: 22, lifetime: [0.4, 0.6], spawnRadius: 42, speed: [0, 0], orbitRps: 1.6, radialSpeed: -20,
    startPx: [2.5, 4], tint: P.spark, blend: 'add', alpha: 0.9, alphaOverLife: [[0, 0], [0.3, 1], [1, 0]] }))
] }));

/* ---------- 命中：紫火爆開，往上散成火苗 ---------- */
function impact(id, k, dur) {
  return {
    id, duration: dur,
    sizing: { authored: { radius: Math.round(36 * k) }, shape: 'circle' },
    layers: [
      sprite({ id: 'flash', asset: A.dot, z: 3, size: Math.round(80 * k), alpha: 0.45, tint: P.flash, blend: 'add', duration: 0.3,
        alphaOverLife: C.flash, scaleOverLife: [[0, 0.5], [0.3, 1.1], [1, 1.2]] }),
      sprite({ id: 'ring', asset: A.ringSoft, z: 1, size: Math.round(44 * k), alpha: 0.6, tint: P.outer, blend: 'add', duration: 0.4,
        alphaOverLife: C.fadeOut, scaleOverLife: [[0, 0.5], [1, 2.6]] }),
      particle({ id: 'burst', asset: FIRE, z: 2, burst: Math.round(12 * k), lifetime: [0.4, 0.65], spawnRadius: Math.round(6 * k),
        speed: [50 * k, 130 * k], direction: -90, spread: 240, drag: 2.6, gravity: { x: 0, y: -70 },
        startScale: [cell(48 * k), cell(66 * k)], rotationStart: [-0.5, 0.5], rotationSpeed: [-1, 1], anchor: MID, sheet: SHAPES,
        tint: '#ffffff', tintOverLife: FADE, blend: 'add', alpha: 0.45,
        alphaOverLife: [[0, 0.4], [0.1, 1], [0.5, 0.6], [1, 0]], scaleOverLife: [[0, 0.6], [0.25, 1], [1, 0.5]] }),
      // 爆完還燒一下的殘火
      particle({ id: 'linger', asset: FIRE, z: 2, rate: Math.round(18 * k), duration: 0.3, lifetime: [0.3, 0.5], spawnRadius: Math.round(12 * k),
        speed: [30, 60], direction: -90, spread: 20, startScale: [cell(34 * k), cell(46 * k)], anchor: ROOT, sheet: SHAPES,
        tint: P.outer, blend: 'add', alpha: 0.38, alphaOverLife: [[0, 0], [0.2, 1], [1, 0]], scaleOverLife: [[0, 0.9], [1, 0.35]] }),
      particle({ id: 'sparks', asset: A.dot, z: 4, burst: Math.round(20 * k), lifetime: [0.35, 0.7], spawnRadius: 5, speed: [80 * k, 220 * k],
        direction: -90, spread: 300, drag: 2, gravity: { x: 0, y: 60 },
        startPx: [2, 4], tint: P.spark, blend: 'add', alpha: 1, alphaOverLife: C.fadeOut })
    ]
  };
}
kit.write(impact('boss16-bolt-hit' + sfx, 1, 0.75));
kit.write(impact('boss16-orb-big-hit' + sfx, 1.5, 0.9));

/* ---------- 攻擊3 落地：目標腳下噴出鬼火柱（原點＝地面） ---------- */
kit.write({
  id: 'boss16-pillar' + sfx, duration: 1.1,
  sizing: { authored: { radius: 40 }, shape: 'circle' },
  layers: [
    // 地面的紫光（壓扁的圓）
    sprite({ id: 'ground', asset: A.dot, z: 0, size: 150, sy: 0.09, sx: 0.29, alpha: 0.5, tint: P.deep, blend: 'add', duration: 1.0,
      alphaOverLife: [[0, 0], [0.1, 1], [0.6, 0.7], [1, 0]] }),
    sprite({ id: 'ring', asset: A.ringSoft, z: 1, size: 60, sy: 0.04, sx: 0.12, alpha: 0.6, tint: P.outer, blend: 'add', duration: 0.5,
      alphaOverLife: C.fadeOut, scaleOverLife: [[0, 0.6], [1, 2.6]] }),
    // 火柱：從地面一路往上噴
    particle({ id: 'column', asset: FIRE, z: 2, rate: 60, duration: 0.6, lifetime: [0.4, 0.6], spawnBox: [46, 6],
      speed: [240, 360], direction: -90, spread: 6, startScale: [cell(80), cell(104)], rotationStart: [-0.1, 0.1], anchor: ROOT, sheet: SHAPES,
      tint: '#ffffff', tintOverLife: FADE, blend: 'add', alpha: 0.36,
      alphaOverLife: [[0, 0], [0.12, 1], [0.6, 0.55], [1, 0]], scaleOverLife: [[0, 0.6], [0.25, 1], [1, 0.45]] }),
    // 底部翻滾的火
    particle({ id: 'base', asset: FIRE, z: 3, rate: 20, duration: 0.7, lifetime: [0.3, 0.5], spawnBox: [60, 4],
      speed: [20, 50], direction: -90, spread: 30, startScale: [cell(44), cell(58)], anchor: ROOT, sheet: SHAPES,
      tint: P.outer, blend: 'add', alpha: 0.4, alphaOverLife: [[0, 0], [0.2, 1], [1, 0]], scaleOverLife: [[0, 0.8], [1, 0.4]] }),
    particle({ id: 'sparks', asset: A.dot, z: 4, rate: 40, duration: 0.55, lifetime: [0.5, 0.9], spawnBox: [40, 4],
      speed: [220, 400], direction: -90, spread: 24, drag: 1.2, startPx: [2, 4], tint: P.spark, blend: 'add', alpha: 1,
      alphaOverLife: [[0, 1], [1, 0]], scaleOverLife: [[0, 1], [1, 0.4]] })
  ]
});
}

Object.keys(PALETTES).forEach(sfx => {
  build(sfx);
  ['boss16-ghostfire', 'boss16-charge', 'boss16-muzzle', 'boss16-bolt', 'boss16-bolt-hit', 'boss16-orb-big', 'boss16-orb-big-hit', 'boss16-pillar']
    .forEach(id => console.log(JSON.stringify(kit.probe(id + sfx))));
});
