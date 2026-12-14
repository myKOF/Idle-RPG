'use strict';

const kit = require('../preset-kit.cjs');
const playerTornado = require('../../../../vfx/presets/field-water-tornado.json');
const playerBeam = require('../../../../vfx/presets/beam-light.json');

const circle = 'particle-pack/png-black-background/circle_02.png';
const glow = 'particle-pack/png-black-background/light_03.png';
const swirl = 'particle-pack/png-black-background/twirl_03.png';
const spark = 'particle-pack/png-transparent/spark_01.png';
const pulse = [[0, 0.55], [0.5, 1], [1, 0.55]];
const flat = { x: 1, y: 0.5 };
const authoredCircle = radius => ({ shape: 'circle', authored: { radius } });

function build() {
  const tornadoColumn = playerTornado.layers.find(layer => layer.id === 'baked-water-column');
  const beamGlow = playerBeam.layers.find(layer => layer.id === 'glow');
  const beamBody = playerBeam.layers.find(layer => layer.id === 'body');
  return [
    {
      id: 'invasion-tornado', duration: playerTornado.duration, loop: true, sizing: playerTornado.sizing,
      layers: [{ ...tornadoColumn, tint: '#b7ff74', scale: { x: 0.57, y: 0.48 } }]
    },
    {
      id: 'invasion-holy-beam', duration: 0.8, loop: true, sizing: playerBeam.sizing,
      layers: [
        { ...beamGlow, tint: '#ffac50', alpha: 0.83, duration: 0.8, scale: { ...beamGlow.scale, y: 0.34 },
          alphaOverLife: [[0, 0.82], [0.5, 1], [1, 0.82]] },
        { ...beamBody, tint: '#fff2cf', alpha: 1, duration: 0.8, scale: { ...beamBody.scale, y: 0.255 } }
      ]
    },
    {
      id: 'invasion-warning', duration: 0.9, loop: true, sizing: authoredCircle(100),
      layers: [
        { ...kit.sprite({ id: 'heat', asset: glow, size: 196, tint: '#ff848e', alpha: 0.15, blend: 'add' }), projection: flat },
        { ...kit.sprite({ id: 'rim', asset: circle, size: 200, tint: '#ffa2a9', alpha: 0.75, blend: 'add', alphaOverLife: pulse }), projection: flat },
        { ...kit.sprite({ id: 'charge', asset: circle, size: 190, tint: '#ffc1b8', alpha: 0.36, blend: 'add',
          scaleOverLife: [[0, 0.32], [1, 1]], alphaOverLife: [[0, 0], [0.2, 1], [1, 0]] }), projection: flat }
      ]
    },
    {
      id: 'invasion-fire-wall', duration: 1.3, loop: true,
      sizing: { shape: 'custom', widthM: 24, heightM: 1.5, authored: { width: 240, height: 24 } },
      layers: [
        kit.sprite({ id: 'ember-bed', asset: 'particle-pack/png-black-background/fire_01.png',
          sizeX: 320, sizeY: 31, tint: '#bd260e', alpha: 0.82, blend: 'add', y: 2 }),
        { ...kit.sprite({ id: 'flame-front', asset: 'particle-pack/png-black-background/flame_01.png',
          sizeX: 330, sizeY: 126, tint: '#ff5719', alpha: 0.94, blend: 'add', y: -28,
          alphaOverLife: [[0, 0.82], [0.26, 1], [0.58, 0.7], [0.83, 0.96], [1, 0.82]],
          scaleYOverLife: [[0, 0.78], [0.26, 1], [0.58, 0.73], [0.83, 1.08], [1, 0.78]] }),
          offsetXOverLife: [[0, -4], [0.5, 7], [1, -4]] },
        kit.sprite({ id: 'hot-edge', asset: 'particle-pack/png-black-background/rotated/trace_02_rotated.png',
          sizeX: 294, sizeY: 32, tint: '#ffae52', alpha: 0.92, blend: 'add', alphaOverLife: pulse })
      ]
    },
    {
      id: 'invasion-rift', duration: 2, loop: true, sizing: authoredCircle(100),
      layers: [
        { ...kit.sprite({ id: 'shadow', asset: 'particle-pack/png-transparent/circle_05.png', size: 195, tint: '#160a25', alpha: 0.8 }), projection: flat },
        { ...kit.sprite({ id: 'inflow', asset: swirl, size: 210, tint: '#bd48ff', alpha: 0.78, blend: 'add' }),
          rotationSpeed: Math.PI, projection: flat },
        { ...kit.sprite({ id: 'edge', asset: circle, size: 192, tint: '#f36bea', alpha: 0.5, blend: 'add', alphaOverLife: pulse }), projection: flat },
        kit.sprite({ id: 'violet-core', asset: glow, sizeX: 90, sizeY: 65, tint: '#d334fc', alpha: 0.36, blend: 'add', alphaOverLife: pulse })
      ]
    },
    {
      id: 'invasion-acid-rain', duration: 2, loop: true,
      sizing: { shape: 'custom', widthM: 26, heightM: 14, authored: { width: 260, height: 140 } },
      layers: [
        kit.sprite({ id: 'acid-haze', asset: glow, sizeX: 290, sizeY: 100, tint: '#8b9b13', alpha: 0.15, blend: 'add', y: -49 }),
        kit.particle({ id: 'acid-drops', asset: spark, rate: 48, maxParticles: 32,
          lifetime: [0.3, 0.56], spawnBox: [260, 64], y: -143, scale: { x: 0.32, y: 1.9 },
          direction: 1.78, spread: 0.06, speed: [230, 280], startPx: [9, 18],
          tint: '#c8ff3c', blend: 'add', alphaOverLife: kit.C.fadeInOut })
      ]
    },
    {
      id: 'invasion-mine', duration: 1.2, loop: true, sizing: authoredCircle(24),
      layers: [
        { ...kit.sprite({ id: 'arming-ring', asset: circle, size: 48, alpha: 0.82, tint: '#ffffff', blend: 'add', alphaOverLife: pulse }), projection: flat },
        kit.sprite({ id: 'crystal-flare', asset: spark, size: 35, alpha: 0.85, y: -10, tint: '#ffffff', blend: 'add', alphaOverLife: pulse }),
        kit.sprite({ id: 'glow', asset: glow, size: 36, alpha: 0.7, y: -6, tint: '#ffffff', blend: 'add' })
      ]
    },
    {
      id: 'invasion-affliction', duration: 0.42, loop: false, sizing: authoredCircle(27),
      layers: [
        { ...kit.sprite({ id: 'rune-flash', asset: circle, size: 54, tint: '#fb4892', alpha: 0.8, blend: 'add',
          alphaOverLife: kit.C.flash, scaleOverLife: [[0, 0.62], [1, 1.22]] }), projection: flat },
        kit.sprite({ id: 'shadow-flare', asset: glow, sizeX: 50, sizeY: 77, tint: '#da3d91', alpha: 0.4, blend: 'add',
          y: -22, alphaOverLife: kit.C.flash })
      ]
    }
  ];
}

if (require.main === module) build().forEach(kit.write);
module.exports = { build };
