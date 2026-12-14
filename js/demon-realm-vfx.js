/* 魔軍入侵：Worker 的場域快照決定範圍、移動及起爆時間，Preset 只負責演出。 */
var DemonRealmVfx = (function () {
  'use strict';

  var WARNING = 'invasion-warning';
  var MINE_BLAST = 'burst-fire-shockwave-small';
  var AFFLICTION = 'invasion-affliction';
  var palette = { earth: 0xf7b56f, fire: 0xff654f, wind: 0x6fdce8, ice: 0xa6eaff,
    lightning: 0xb6a0ff, poison: 0xafdf45, dark: 0xdc87ff, light: 0xffd482 };
  var profiles = {
    'hazard-01': { impact: 'bolt-sky-lightning', nominal: 60 },
    'hazard-02': { impact: MINE_BLAST, drop: 'proj-meteor-small', dropScale: 1.0 },
    'hazard-03': { impact: 'hit-icearrow-shatter', nominal: 30, drop: 'proj-ice-shard', dropScale: 0.8 },
    'hazard-04': { impact: 'pillar-rock-spike', nominal: 42 },
    'hazard-05': { body: 'ground-mire-magma-10', nominal: 120, ground: true },
    'hazard-06': { body: 'invasion-tornado', nominal: 56, tintMix: 0 },
    'hazard-07': { body: 'ground-mire-poison', ground: true },
    'hazard-08': { body: 'invasion-rift', ground: true },
    'hazard-09': { impact: 'pillar-light', nominal: 66 },
    'hazard-10': { impact: 'burst-rock-petrify', wide: true },
    'hazard-11': { impact: 'burst-ice-blast' },
    'hazard-12': { body: 'bolt-chain-lightning', lineWidth: 390.1952, lineHeight: 30 },
    'hazard-13': { body: 'invasion-fire-wall', lineWidth: 240, lineHeight: 24, lineAnchor: 0.5 },
    'hazard-14': { body: 'ground-homing-wind-crescent', nominal: 80 },
    'hazard-15': { body: 'invasion-acid-rain', wide: true },
    'hazard-16': { impact: 'burst-detonate-dark', charge: 'proj-dark-orb' },
    'hazard-17': { body: 'invasion-holy-beam', lineWidth: 200, lineHeight: 30, lineInset: 15, tintMix: 0, beamWarning: true },
    'hazard-18': { body: 'invasion-mine', nominal: 48 },
    'hazard-19': { body: 'proj-dark-orb', nominal: 18 },
    // hazard-20 會以實際抽中的災害 ID 建立場域。
    'enemy-01': { impact: MINE_BLAST },
    'enemy-02': { body: 'ground-mire-poison', ground: true },
    'enemy-03': { impact: 'burst-ice-blast' },
    'enemy-04': { body: 'proj-lightning', nominal: 26 },
    'enemy-05': { body: 'proj-dark-orb', nominal: 18 },
    'enemy-20': { body: 'burst-vacuum-shockwave', nominal: 38 }
  };
  var presetIds = Array.from(new Set([WARNING, AFFLICTION, MINE_BLAST].concat(
    Object.values(profiles).flatMap(function (p) { return [p.body, p.impact, p.drop, p.charge].filter(Boolean); })
  )));

  function create(groundScale) {
    var live = new Map();
    var maxVisuals = 24;
    var normalDensity = 0.55;
    var density, slots, rt;

    function stop(ref) {
      if (ref && ref.handle) ref.handle.stop();
    }

    function stopZone(state) {
      stop(state.warning);
      stop(state.windup);
      stop(state.body);
    }

    function clear() {
      live.forEach(stopZone);
      live.clear();
    }

    function params(x, y, sx, sy, rotation, color, tintMix) {
      return { position: { x: x, y: y * groundScale }, scaleX: sx, scaleY: sy,
        rotation: rotation, tint: color, tintMix: tintMix, density: density, loop: true };
    }

    function maintain(ref, id, transform, time, layer) {
      if (!rt || slots <= 0) {
        stop(ref);
        return null;
      }
      if (ref && ref.handle && !ref.handle.move(transform)) ref = null;
      if (!ref || (!ref.handle && time >= ref.retryAt)) {
        ref = { handle: rt.has(id) ? rt.playFree(id, transform, layer) : null, retryAt: time + 0.25 };
      }
      if (ref.handle) slots--;
      return ref;
    }

    function burst(id, transform, layer) {
      if (!rt || !id || slots <= 0 || !rt.has(id)) return;
      transform.loop = false;
      if (rt.playFree(id, transform, layer)) slots--;
    }

    function drawFootprint(graphics, zone, x, y, angle, radius, color, armed, detailed) {
      if (zone.line) {
        var cos = Math.cos(angle), sin = Math.sin(angle);
        var half = zone.width / 2;
        var tx = x + cos * zone.length, ty = y + sin * zone.length;
        graphics.poly([x - sin * half, y + cos * half, tx - sin * half, ty + cos * half,
          tx + sin * half, ty - cos * half, x + sin * half, y - cos * half]);
      } else {
        graphics.circle(x, y, radius);
      }
      graphics.fill({ color: color, alpha: detailed ? 0.035 : armed ? 0.18 : 0.10 });
      graphics.stroke({ color: color, alpha: detailed ? (armed ? 0.32 : 0.48) : 0.86, width: detailed ? 1.2 : 2 });
    }

    function playImpact(profile, x, y, radius, color) {
      if (!profile.impact) return;
      var scale = Math.min(profile.wide ? 1.7 : 2.0, radius * 2 / (profile.nominal || 200));
      burst(profile.impact, params(x, y, scale, scale, 0, color, 0.42));
    }

    function bodyTransform(zone, profile, x, y, angle, radius, color) {
      var cos = Math.cos(angle), sin = Math.sin(angle);
      var screenRatio = Math.hypot(cos, sin * groundScale);
      var direction = Math.atan2(sin * groundScale, cos);
      if (profile.lineWidth) {
        var widthRatio = groundScale / screenRatio;
        // 火浪居中。光束素材的前端有留白，讓可見的起點對回碰撞線。
        var anchor = (profile.lineAnchor || 0) + (profile.lineInset || 0) / profile.lineWidth;
        var inset = zone.length * anchor;
        return params(x + cos * inset, y + sin * inset, zone.length * screenRatio / profile.lineWidth,
          zone.width * widthRatio / profile.lineHeight, direction, color, profile.tintMix ?? 0.24);
      }
      var scale = profile.wide ? 1 : radius * 2 / (profile.nominal || 200);
      var body = params(x, y, scale, scale, zone.projectile ? direction : 0, color, profile.tintMix ?? 0.52);
      if (zone.projectile) body.position.y -= Math.min(radius * 0.5, 12);
      return body;
    }

    function draw(graphics, runtime, from, to, fraction, elapsed, lowFx) {
      graphics.clear();
      rt = runtime;
      density = lowFx ? 0.28 : normalDensity;
      slots = lowFx ? 14 : maxVisuals;

      // 先回收離場的 handle，才讓這幀的新區域占預算。
      live.forEach(function (state, id) {
        if (from.has(id)) return;
        stopZone(state);
        live.delete(id);
        var zone = state.zone;
        var profile = profiles[zone.effect];
        var color = palette[zone.element];
        if (!state.armed && profile.impact && elapsed >= zone.activate && elapsed - zone.activate <= 0.4) {
          // 一幀完成結算的災害在下一份快照已消失。
          playImpact(profile, zone.x, zone.y, zone.r, color);
        } else if (zone.triggerR > 0 && elapsed >= zone.activate && elapsed < zone.expires) {
          var scale = zone.r / 100;
          burst(MINE_BLAST, params(zone.x, zone.y, scale, scale, 0, color, 0.77));
        }
      });

      from.forEach(function (zone, id) {
        var profile = profiles[zone.effect];
        var color = palette[zone.element] || 0xff97c6;
        var next = to.get(id) || zone;
        var dx = next.x - zone.x, dy = next.y - zone.y;
        var x = zone.x + dx * fraction, y = zone.y + dy * fraction;
        var angle = zone.angle + (next.angle - zone.angle) * fraction;
        var radius = zone.triggerR || zone.r;
        var armed = elapsed >= zone.activate;
        if (!profile) {
          drawFootprint(graphics, zone, x, y, angle, radius, color, armed, false);
          return;
        }
        var state = live.get(id);
        if (!state) {
          state = { warning: null, windup: null, body: null, heading: angle, armed: false, zone: zone };
          live.set(id, state);
        }
        state.zone = zone;
        if (zone.follows && zone.projectile) {
          if (dx || dy) state.heading = Math.atan2(dy, dx);
          angle = state.heading;
        }

        if (profile.beamWarning) {
          var beam = bodyTransform(zone, profile, x, y, angle, radius, color);
          beam.opacity = armed ? 1 : 0.34;
          if (!armed) beam.scaleY *= 0.4;
          state.body = maintain(state.body, profile.body, beam, elapsed);
          if (!state.body || !state.body.handle) {
            graphics.moveTo(x, y).lineTo(x + Math.cos(angle) * zone.length, y + Math.sin(angle) * zone.length)
              .stroke({ color: color, alpha: armed ? 0.9 : 0.55, width: armed ? 5 : 2, cap: 'round' });
          }
          return;
        }

        if (armed) {
          stop(state.warning);
          stop(state.windup);
          state.warning = state.windup = null;
          if (!state.armed) playImpact(profile, x, y, radius, color);
          state.armed = true;
          if (zone.persistent) {
            if (profile.body) {
              var body = bodyTransform(zone, profile, x, y, angle, radius, color);
              state.body = maintain(state.body, profile.body, body, elapsed, profile.ground ? 'zone' : undefined);
            }
            var detailed = !!(state.body && state.body.handle);
            if (!zone.projectile || !detailed) drawFootprint(graphics, zone, x, y, angle, radius, color, true, detailed);
          }
          return;
        }

        if (!zone.line && !profile.wide) {
          var scale = radius / 100;
          var warning = params(x, y, scale, scale, 0, color, 0.68);
          if (zone.triggerR > 0) warning.opacity = 0.78;
          state.warning = maintain(state.warning, WARNING, warning, elapsed, 'zone');
        }
        if (profile.drop && zone.activate - elapsed <= 0.43) {
          var height = Math.max(0, (zone.activate - elapsed) / 0.43);
          var drop = params(x - height * 46, y - height * 144 / groundScale, profile.dropScale,
            profile.dropScale, Math.atan2(144, 46), color, 0.45);
          state.windup = maintain(state.windup, profile.drop, drop, elapsed);
        } else if (profile.charge) {
          state.windup = maintain(state.windup, profile.charge, params(x, y - 24 / groundScale,
            1.5, 1.5, 0, color, 0.62), elapsed);
        }
        drawFootprint(graphics, zone, x, y, angle, radius, color, false, !!(state.warning && state.warning.handle));
      });
      rt = null;
    }

    return { draw: draw, clear: clear };
  }

  return { create: create, presetIds: presetIds };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = DemonRealmVfx;
