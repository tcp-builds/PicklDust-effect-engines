// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tests for the wash engine: the palette step per tick, cycle signals,
// direction, carousel phases, renderFrame blends, drift, and the fade out.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const wash = require('../src/engines/wash');
const color = require('../src/color');

function makeHueFixtures(n) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    out.push({
      id: `fx-${i}`, name: `Test ${i}`, adapter: 'hue',
      hueId: String(100 + i), bridge: 'test-bridge', ea: 'test-ea', channelId: i - 1,
    });
  }
  return out;
}

function makeWashScene(opts) {
  opts = opts || {};
  const ep = {
    patch:     opts.patch || 'flow',
    curve:     (opts.curve !== undefined) ? opts.curve : 'linear',
    speed:     opts.speed || 2,
    colors:    opts.colors || ['#FF0000', '#00FF00', '#0000FF'],
    direction: opts.direction || 'forward',
    loop:      opts.loop || { mode: 'loop' },
  };
  if (opts.driftPositions) ep.driftPositions = opts.driftPositions;
  if (opts.extra) Object.assign(ep, opts.extra);
  return {
    id: opts.id || 'test-wash-scene',
    engine: 'wash',
    effectParameters: ep,
    fixtures: opts.fixtures || makeHueFixtures(opts.n || 3).map(f => ({ id: f.id })),
  };
}

// Blends go through OKLCh and back, which moves xy by about 3e-8. The wire
// carries xy in steps of 1/65535 (about 1.5e-5), so 1e-6 is still finer than
// any light can show.
const EPS = 1e-6;
const RED = '#FF0000', GREEN = '#00FF00', BLUE = '#0000FF';

// What the light shows: brightness times presence.
function effective(slot) {
  const p = (slot.presence == null) ? 1 : slot.presence;
  return slot.brightness * p;
}

// A lit slot of exactly this color at full brightness.
function isColor(slot, hex) {
  const xy = color.hexToXY(hex);
  return !!slot
    && Math.abs(slot.x - xy.x) < EPS
    && Math.abs(slot.y - xy.y) < EPS
    && Math.abs(effective(slot) - 1) < EPS;
}

function isDark(slot) {
  return !!slot && effective(slot) === 0;
}

// The OKLCh blend of two hex colors at t, as xy, at full brightness.
function isBlend(slot, hexA, hexB, t) {
  const a = color.xyToOklch(color.hexToXY(hexA));
  const b = color.xyToOklch(color.hexToXY(hexB));
  const xy = color.oklchToXY(color.lerpOklch(a, b, t));
  return !!slot
    && Math.abs(slot.x - xy.x) < EPS
    && Math.abs(slot.y - xy.y) < EPS
    && Math.abs(effective(slot) - 1) < EPS;
}

function build(scene, n) {
  return wash.buildRuntimeState(scene, makeHueFixtures(n || (scene.fixtures || []).length || 3));
}

test('API surface present', () => {
  assert.equal(wash.name, 'wash');
  assert.equal(typeof wash.buildRuntimeState, 'function');
  assert.equal(typeof wash.tick, 'function');
  assert.equal(typeof wash.renderFrame, 'function');
  assert.equal(typeof wash.buildClearFrames, 'function');
  assert.equal(typeof wash.isCyclic, 'function');
  assert.ok(wash.PATCHES.flow && wash.PATCHES.carousel && wash.PATCHES.drift);
});

test('isCyclic — flow/carousel cyclic, drift not', () => {
  assert.equal(wash.isCyclic(build(makeWashScene({ patch: 'flow' }))), true);
  assert.equal(wash.isCyclic(build(makeWashScene({ patch: 'carousel' }))), true);
  assert.equal(wash.isCyclic(build(makeWashScene({ patch: 'drift' }))), false);
});

// Flow ticks: one palette color per tick; the boundary comes with the wrap.

test('Flow tick — snaps all lights to palette[colorStep], walks forward', () => {
  const es = build(makeWashScene({ patch: 'flow' }), 3);
  assert.equal(es.colorStep, -1);

  let r = wash.tick(es);   // → 0 (red)
  assert.equal(es.colorStep, 0);
  assert.ok(isColor(r.frame['fx-1'], RED));
  assert.ok(isColor(r.frame['fx-2'], RED));   // flow: all lights together
  assert.ok(isColor(r.frame['fx-3'], RED));
  assert.equal(r.cycleBoundary, false);
  assert.equal(r.cycleProgress, 1 / 3);

  r = wash.tick(es);   // → 1 (green)
  assert.ok(isColor(r.frame['fx-1'], GREEN));
  r = wash.tick(es);   // → 2 (blue), full cycle shown, progress 1
  assert.ok(isColor(r.frame['fx-1'], BLUE));
  assert.equal(r.cycleProgress, 1);
  assert.equal(r.cycleBoundary, false);   // boundary fires on the next tick

  r = wash.tick(es);   // → 0 (wrap): boundary
  assert.equal(es.colorStep, 0);
  assert.equal(r.cycleBoundary, true);
  assert.equal(r.cycleComplete, true);    // Wash: complete === boundary
});

test('Flow reverse — descends the palette, boundary on wrap to n-1', () => {
  const es = build(makeWashScene({ patch: 'flow', direction: 'reverse' }), 3);
  let r = wash.tick(es);   // -1 → 1
  assert.equal(es.colorStep, 1);
  assert.ok(isColor(r.frame['fx-1'], GREEN));
  r = wash.tick(es);       // 1 → 0
  assert.equal(es.colorStep, 0);
  assert.ok(isColor(r.frame['fx-1'], RED));
  assert.equal(r.cycleBoundary, false);
  r = wash.tick(es);       // 0 → 2 (wrap): boundary
  assert.equal(es.colorStep, 2);
  assert.equal(r.cycleBoundary, true);
});

// Carousel phases

test('Carousel — phase offsets from phaseAssign letters', () => {
  const scene = makeWashScene({ patch: 'carousel' });
  scene.fixtures = [
    { id: 'fx-1', phaseAssign: 'A' },   // offset 0
    { id: 'fx-2', phaseAssign: 'B' },   // offset 1
    { id: 'fx-3', phaseAssign: 'C' },   // offset 2
  ];
  const es = wash.buildRuntimeState(scene, makeHueFixtures(3));
  assert.equal(es.phaseByFixture['fx-1'], 0);
  assert.equal(es.phaseByFixture['fx-2'], 1);
  assert.equal(es.phaseByFixture['fx-3'], 2);

  const r = wash.tick(es);   // colorStep → 0
  // Offsets 0, 1, 2 give red, green, blue.
  assert.ok(isColor(r.frame['fx-1'], RED));
  assert.ok(isColor(r.frame['fx-2'], GREEN));
  assert.ok(isColor(r.frame['fx-3'], BLUE));
});

test('Carousel — default phase round-robin when unassigned', () => {
  const es = build(makeWashScene({ patch: 'carousel' }), 3);
  // idx % palette.length → 0,1,2
  assert.equal(es.phaseByFixture['fx-1'], 0);
  assert.equal(es.phaseByFixture['fx-2'], 1);
  assert.equal(es.phaseByFixture['fx-3'], 2);
});

// renderFrame blends

test('Flow renderFrame — blends palette[i]→palette[next] by segment fraction', () => {
  const es = build(makeWashScene({ patch: 'flow', curve: 'linear', speed: 2 }), 3);
  wash.tick(es);                 // colorStep → 0 (red), next = green
  es._stepStartedAt = 10000;

  // t=0 → exactly palette[0] (red)
  let f = wash.renderFrame(es, 10000);
  assert.ok(isColor(f['fx-1'], RED));

  // t=1 (2s later) → exactly palette[1] (green)
  f = wash.renderFrame(es, 10000 + 2000);
  assert.ok(isColor(f['fx-1'], GREEN));

  // t=0.5 linear → the OKLCh blend halfway from red to green
  f = wash.renderFrame(es, 10000 + 1000);
  assert.ok(isBlend(f['fx-1'], RED, GREEN, 0.5));
  assert.ok(!isColor(f['fx-1'], RED) && !isColor(f['fx-1'], GREEN));
});

test('Flow renderFrame — last color blends back to palette[0] (loop)', () => {
  const es = build(makeWashScene({ patch: 'flow', curve: 'linear', speed: 2 }), 3);
  wash.tick(es); wash.tick(es); wash.tick(es);   // colorStep → 2 (blue), next = red
  es._stepStartedAt = 0;
  const f = wash.renderFrame(es, 2000);   // t=1 → palette[0] (red)
  assert.ok(isColor(f['fx-1'], RED));
});

test('renderFrame curve — sine eases (t=0.5 sine === linear 0.5 here, endpoints exact)', () => {
  const es = build(makeWashScene({ patch: 'flow', curve: 'sine', speed: 2 }), 3);
  wash.tick(es);                 // red → green
  es._stepStartedAt = 0;
  // sine(0)=0 → red
  assert.ok(isColor(wash.renderFrame(es, 0)['fx-1'], RED));
  // sine(1)=1 → green
  assert.ok(isColor(wash.renderFrame(es, 2000)['fx-1'], GREEN));
  // sine(0.5) is 0.5, the same midpoint as linear
  const mid = wash.renderFrame(es, 1000)['fx-1'];
  assert.ok(isBlend(mid, RED, GREEN, 0.5));
});

// A null palette entry is off.

test('Null palette slot renders black', () => {
  const es = build(makeWashScene({ patch: 'flow', colors: ['#FF0000', null], curve: 'linear', speed: 2 }), 3);
  wash.tick(es);   // colorStep → 0 (red)
  es._stepStartedAt = 0;
  // t=1 blends red → null(black)
  const f = wash.renderFrame(es, 2000);
  assert.ok(isDark(f['fx-1']));
  // On the way down the color holds red; only brightness falls.
  const half = wash.renderFrame(es, 1000)['fx-1'];
  const red = color.hexToXY(RED);
  assert.ok(Math.abs(half.x - red.x) < EPS && Math.abs(half.y - red.y) < EPS);
  assert.ok(Math.abs(effective(half) - 0.5) < EPS);
});

// Drift is random, so these check structure.

test('Drift — non-cyclic: tick never fires a boundary', () => {
  const es = build(makeWashScene({ patch: 'drift', speed: 8 }), 3);
  for (let i = 0; i < 10; i++) {
    const r = wash.tick(es);
    assert.equal(r.cycleBoundary, false);
    assert.equal(r.cycleComplete, false);
    assert.equal(r.cycleProgress, null);
  }
});

test('Drift — seeds a journey per light', () => {
  const es = build(makeWashScene({ patch: 'drift', speed: 8 }), 4);
  assert.equal(Object.keys(es.driftJourneys).length, 4);
  for (const fid of es.fixtureIds) {
    const j = es.driftJourneys[fid];
    assert.ok(j.pos >= 0 && j.pos <= 1);
    assert.ok(j.target >= 0 && j.target <= 1);
    assert.ok(j.duration > 0);
  }
});

test('Drift renderFrame — paints all lights with in-range xy and brightness', () => {
  const es = build(makeWashScene({ patch: 'drift', speed: 8 }), 3);
  const now = Date.now();
  const f = wash.renderFrame(es, now + 500);
  assert.equal(Object.keys(f).length, 3);
  for (const fid of es.fixtureIds) {
    const c = f[fid];
    assert.ok(c.x >= 0 && c.x <= 1);
    assert.ok(c.y >= 0 && c.y <= 1);
    assert.ok(c.brightness >= 0 && c.brightness <= 1);
  }
});

test('Drift renderFrame — reseeds a journey on completion', () => {
  const es = build(makeWashScene({ patch: 'drift', speed: 8 }), 1);
  const fid = es.fixtureIds[0];
  const j0 = es.driftJourneys[fid];
  const startedAt = j0.startedAtMs;
  const oldTarget = j0.target;
  // Well past the journey's end, so a new one starts.
  wash.renderFrame(es, startedAt + (j0.duration * 1000) + 5000);
  const j1 = es.driftJourneys[fid];
  assert.ok(j1.startedAtMs > startedAt);
  assert.equal(j1.pos, oldTarget);
});

// Drift's palette strip

test('sampleStripSlot — holds flat outside extremes, lerps within', () => {
  const pal = ['#FF0000', '#0000FF'];     // red at 0, blue at 1
  const pos = [0, 1];
  const pOk = pal.map(e => color.paletteEntryToOklch(e));
  const sample = (p) => wash._sampleStripSlot(pOk, pal, pos, p);
  assert.ok(isColor(sample(0), RED));
  assert.ok(isColor(sample(1), BLUE));
  assert.ok(isColor(sample(-5), RED));   // clamp/hold
  assert.ok(isColor(sample(9), BLUE));   // clamp/hold
  assert.ok(isBlend(sample(0.5), RED, BLUE, 0.5));
});

// speed

test('buildRuntimeState — reads speed', () => {
  const es = build(makeWashScene({ speed: 3.5 }), 3);
  assert.equal(es.speed, 3.5);
});

test('buildRuntimeState — defaults speed to 5 when neither present', () => {
  const scene = makeWashScene({});
  delete scene.effectParameters.speed;
  const es = wash.buildRuntimeState(scene, makeHueFixtures(3));
  assert.equal(es.speed, 5.0);
});

// Fade out

test('buildClearFrames — fades to dark, ends all-dark', () => {
  const es = build(makeWashScene({ patch: 'flow', curve: 'linear' }), 3);
  wash.tick(es);
  es._stepStartedAt = Date.now();
  const frames = wash.buildClearFrames(es);
  assert.ok(frames.length >= 2);
  const last = frames[frames.length - 1];
  for (const fid of es.fixtureIds) {
    assert.ok(isDark(last[fid]));
  }
  // Monotonic non-increasing brightness on fx-1 across the ramp.
  let prev = Infinity;
  for (const f of frames) {
    const b = effective(f['fx-1']);
    assert.ok(b <= prev);
    prev = b;
  }
  assert.ok(effective(frames[0]['fx-1']) > 0, 'the ramp starts lit');
});

test('buildClearFrames — empty light set returns []', () => {
  const scene = makeWashScene({});
  scene.fixtures = [];
  const es = wash.buildRuntimeState(scene, []);
  assert.deepEqual(wash.buildClearFrames(es), []);
});
