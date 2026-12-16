// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tests for the oscillate engine: one wave per tick, the brightness envelope
// in renderFrame, the phase wrap, stagger, per-light peaks, and the fade out.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const oscillate = require('../src/engines/oscillate');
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

function makeOscScene(opts) {
  opts = opts || {};
  const ep = {
    patch:   opts.patch   || 'breathe',
    curve:   (opts.curve !== undefined) ? opts.curve : 'sine',
    period:  (opts.period !== undefined) ? opts.period : 6.0,
    stagger: (opts.stagger !== undefined) ? opts.stagger : 0,
    min:     (opts.min !== undefined) ? opts.min : 50,
    max:     (opts.max !== undefined) ? opts.max : 100,
    color:   opts.color || '#FFFFFF',
    loop:    opts.loop || { mode: 'loop' },
  };
  if (opts.speed !== undefined) { ep.speed = opts.speed; delete ep.period; }
  if (opts.extra) Object.assign(ep, opts.extra);
  let fixtures;
  if (opts.fixtures) {
    fixtures = opts.fixtures;
  } else {
    fixtures = makeHueFixtures(opts.n || 3).map(f => ({ id: f.id }));
  }
  return {
    id: opts.id || 'test-osc-scene',
    engine: 'oscillate',
    effectParameters: ep,
    fixtures,
  };
}

function build(scene, n) {
  return oscillate.buildRuntimeState(scene, makeHueFixtures(n || (scene.fixtures || []).length || 3));
}

function eq(a, b) {
  return a && b && a.x === b.x && a.y === b.y && a.brightness === b.brightness;
}
// Equal xy, and brightness equal up to floating-point error.
function near(a, b, slack) {
  slack = slack || 1e-9;
  return a && b
    && a.x === b.x && a.y === b.y
    && Math.abs(a.brightness - b.brightness) <= slack;
}

const WHITE = '#FFFFFF';
const WHITE_XY = color.hexToXY(WHITE);

// The expected slot for a white light at brightness m: the color stays put
// and only brightness moves.
function whiteAt(m) {
  return { x: WHITE_XY.x, y: WHITE_XY.y, brightness: m };
}

test('API surface present', () => {
  assert.equal(oscillate.name, 'oscillate');
  assert.equal(typeof oscillate.buildRuntimeState, 'function');
  assert.equal(typeof oscillate.tick, 'function');
  assert.equal(typeof oscillate.renderFrame, 'function');
  assert.equal(typeof oscillate.buildClearFrames, 'function');
  assert.equal(typeof oscillate.isCyclic, 'function');
  assert.ok(oscillate.PATCHES.breathe && oscillate.PATCHES.swell && oscillate.PATCHES.tide);
});

test('isCyclic — always true (every patch is a repeating wave)', () => {
  assert.equal(oscillate.isCyclic(build(makeOscScene({ patch: 'breathe' }))), true);
  assert.equal(oscillate.isCyclic(build(makeOscScene({ patch: 'swell' }))), true);
  assert.equal(oscillate.isCyclic(build(makeOscScene({ patch: 'tide' }))), true);
});

// tick: every light at the low point; a boundary on every tick after the first

test('tick — snaps all lights to the trough (globalMin); no boundary on first tick', () => {
  const es = build(makeOscScene({ min: 50, max: 100, color: WHITE }), 3);
  assert.equal(es.cycleNum, -1);

  const r = oscillate.tick(es);   // -1 → 0 (initial paint)
  assert.equal(es.cycleNum, 0);
  assert.ok(eq(r.frame['fx-1'], whiteAt(0.5)));
  assert.ok(eq(r.frame['fx-2'], whiteAt(0.5)));
  assert.ok(eq(r.frame['fx-3'], whiteAt(0.5)));
  assert.equal(r.cycleBoundary, false);   // first tick is the initial paint
  assert.equal(r.cycleComplete, false);
});

test('tick — every tick after the first is a full-cycle boundary; complete === boundary', () => {
  const es = build(makeOscScene({}), 3);
  oscillate.tick(es);                 // -1 → 0 (no boundary)
  let r = oscillate.tick(es);         // 0 → 1
  assert.equal(r.cycleBoundary, true);
  assert.equal(r.cycleComplete, true);
  assert.equal(r.cycleProgress, 1);
  r = oscillate.tick(es);             // 1 → 2
  assert.equal(r.cycleBoundary, true);
  assert.equal(r.cycleComplete, true);
});

test('tick — empty light set returns inert result', () => {
  const scene = makeOscScene({});
  scene.fixtures = [];
  const es = oscillate.buildRuntimeState(scene, []);
  const r = oscillate.tick(es);
  assert.deepEqual(r.frame, {});
  assert.equal(r.cycleBoundary, false);
  assert.equal(r.cycleComplete, false);
});

// renderFrame draws the wave

test('renderFrame — sine envelope maps trough→peak→trough across the cycle', () => {
  // Breathe: sine, min 50, max 100, unison. period 6s.
  const es = build(makeOscScene({ curve: 'sine', min: 50, max: 100, stagger: 0, period: 6, color: WHITE }), 3);
  oscillate.tick(es);                  // cycleNum → 0
  es._cycleStartedAt = 100000;

  // t=0 → trough → brightness = min (0.5)
  let f = oscillate.renderFrame(es, 100000);
  assert.ok(near(f['fx-1'], whiteAt(0.5)));

  // t=0.5 (3s in) → sine peak (c=1) → brightness = peak (1.0)
  f = oscillate.renderFrame(es, 100000 + 3000);
  assert.ok(near(f['fx-1'], whiteAt(1.0)));

  // t=0.25 (1.5s) → curve 0.5 → brightness 0.5 + 0.5 * 0.5 = 0.75
  f = oscillate.renderFrame(es, 100000 + 1500);
  assert.ok(near(f['fx-1'], whiteAt(0.75)));

  // t=1.0 (6s) → back to the low point (0.5), through the wrap
  f = oscillate.renderFrame(es, 100000 + 6000);
  assert.ok(near(f['fx-1'], whiteAt(0.5)));
});

// The phase wraps; it must not be clamped. A tick can land exactly on t = 1,
// which must give the same low point as t = 0, and the wave must carry on
// into the next cycle. Clamping, as wash does for its segment fraction, would
// hold every light at the low point after one cycle.

test('curve wrap — t=1 lands on the trough exactly (forward boundary)', () => {
  assert.equal(oscillate._oscillateCurve(1.0, 'sine'), oscillate._oscillateCurve(0.0, 'sine'));
  assert.equal(oscillate._oscillateCurve(1.0, 'sine'), 0);
  // linear (triangle), snap, fastSlow, slowFast all return 0 at the boundary too.
  assert.equal(oscillate._oscillateCurve(1.0, 'linear'), oscillate._oscillateCurve(0.0, 'linear'));
  assert.equal(oscillate._oscillateCurve(1.0, 'snap'),   oscillate._oscillateCurve(0.0, 'snap'));
  assert.equal(oscillate._oscillateCurve(1.0, 'fastSlow'), 0);
  assert.equal(oscillate._oscillateCurve(1.0, 'slowFast'), 0);
});

test('curve wrap — envelope continues past one full cycle (does not freeze)', () => {
  // t = 1.25 must match t = 0.25.
  const es = build(makeOscScene({ curve: 'sine', min: 50, max: 100, period: 6, color: WHITE }), 1);
  oscillate.tick(es);
  es._cycleStartedAt = 0;
  const atQuarter      = oscillate.renderFrame(es, 1500)['fx-1'];          // t=0.25
  const atCycleQuarter = oscillate.renderFrame(es, 6000 + 1500)['fx-1'];   // t=1.25
  assert.ok(eq(atQuarter, atCycleQuarter));
  // and be partway up, not stuck at the low point
  assert.ok(atQuarter.brightness > whiteAt(0.5).brightness);
});

test('curve wrap — exact t=1 in renderFrame equals exact t=0 (boundary parity)', () => {
  const es = build(makeOscScene({ curve: 'slowFast', min: 20, max: 100, period: 4.5, color: WHITE }), 1);
  oscillate.tick(es);
  es._cycleStartedAt = 0;
  const atZero = oscillate.renderFrame(es, 0)['fx-1'];          // t=0
  const atOne  = oscillate.renderFrame(es, 4500)['fx-1'];       // t=1.0 exactly
  assert.ok(eq(atZero, atOne));   // both the trough — no snap-back artifact
});

// Stagger

test('renderFrame — stagger lags each light by (stagger/100)*(idx/n)', () => {
  // stagger 100, n=3: offsets are 0, 1/3, 2/3 of a cycle.
  const es = build(makeOscScene({ curve: 'sine', min: 0, max: 100, stagger: 100, period: 3, color: WHITE }), 3);
  oscillate.tick(es);
  es._cycleStartedAt = 0;

  const f = oscillate.renderFrame(es, 0);
  // fx-1 at phase 0: brightness 0 (min is 0)
  assert.ok(near(f['fx-1'], whiteAt(0)));
  // fx-2 at phase 1/3: (1 - cos(2π/3)) / 2 = 0.75
  assert.ok(near(f['fx-2'], whiteAt(0.75)));
  // fx-3 at phase 2/3: also 0.75
  assert.ok(near(f['fx-3'], whiteAt(0.75)));
});

test('renderFrame — stagger 0 is unison (all lights identical)', () => {
  const es = build(makeOscScene({ curve: 'sine', stagger: 0, period: 4, color: WHITE }), 4);
  oscillate.tick(es);
  es._cycleStartedAt = 0;
  const f = oscillate.renderFrame(es, 1234);
  assert.ok(eq(f['fx-1'], f['fx-2']));
  assert.ok(eq(f['fx-2'], f['fx-3']));
  assert.ok(eq(f['fx-3'], f['fx-4']));
});

// Per-light peaks, clamped when drawn

test('renderFrame — per-light peak caps the swing at the peak', () => {
  // fx-2's peak is 60%, so at the top of the wave it reaches 0.6.
  const scene = makeOscScene({ curve: 'sine', min: 0, max: 100, stagger: 0, period: 4, color: WHITE });
  scene.fixtures = [
    { id: 'fx-1', peak: 100 },
    { id: 'fx-2', peak: 60 },
    { id: 'fx-3', peak: 100 },
  ];
  const es = oscillate.buildRuntimeState(scene, makeHueFixtures(3));
  oscillate.tick(es);
  es._cycleStartedAt = 0;
  const f = oscillate.renderFrame(es, 2000);   // t=0.5 → sine peak c=1
  assert.ok(near(f['fx-1'], whiteAt(1.0)));
  assert.ok(near(f['fx-2'], whiteAt(0.6)));    // capped at its peak
  assert.ok(near(f['fx-3'], whiteAt(1.0)));
});

test('renderFrame — stored peak is clamped to [min,max] but NOT mutated (survives a max dip)', () => {
  const scene = makeOscScene({ curve: 'sine', min: 0, max: 100, stagger: 0, period: 4, color: WHITE });
  scene.fixtures = [{ id: 'fx-1', peak: 90 }];
  const es = oscillate.buildRuntimeState(scene, makeHueFixtures(1));
  oscillate.tick(es);
  es._cycleStartedAt = 0;

  // max drops briefly to 0.5: the peak drawn is 0.5, the stored 0.9 stays.
  es.globalMax = 0.5;
  let f = oscillate.renderFrame(es, 2000);     // sine peak
  assert.ok(near(f['fx-1'], whiteAt(0.5)));    // clamped down to max
  assert.equal(es.peakByFixture['fx-1'], 0.9); // stored value preserved

  // max restored: the 0.9 peak is back
  es.globalMax = 1.0;
  f = oscillate.renderFrame(es, 2000);
  assert.ok(near(f['fx-1'], whiteAt(0.9)));
});

test('renderFrame — brightness never dips below globalMin (the shared trough)', () => {
  const es = build(makeOscScene({ curve: 'sine', min: 30, max: 100, stagger: 0, period: 4, color: WHITE }), 2);
  oscillate.tick(es);
  es._cycleStartedAt = 0;
  const f = oscillate.renderFrame(es, 0);
  assert.ok(near(f['fx-1'], whiteAt(0.30)));
  assert.ok(f['fx-1'].brightness >= 0.30 - 1e-9);
});

test('renderFrame — empty light set returns null', () => {
  const scene = makeOscScene({});
  scene.fixtures = [];
  const es = oscillate.buildRuntimeState(scene, []);
  assert.equal(oscillate.renderFrame(es, 1000), null);
});

test('renderFrame — missing _cycleStartedAt falls back to trough, never throws', () => {
  const es = build(makeOscScene({ curve: 'sine', min: 40, max: 100, color: WHITE }), 2);
  oscillate.tick(es);
  es._cycleStartedAt = null;   // simulate missing clock
  const f = oscillate.renderFrame(es, 9999);
  assert.ok(near(f['fx-1'], whiteAt(0.40)));   // baseT defaults to 0 (trough)
});

// period, or speed in its place

test('buildRuntimeState — reads period', () => {
  const es = build(makeOscScene({ period: 3.5 }), 3);
  assert.equal(es.period, 3.5);
  assert.equal(es.speed, 3.5);   // the same value, for the loop
});

test('buildRuntimeState — falls back to speed when period absent', () => {
  const es = build(makeOscScene({ speed: 7.0 }), 3);   // makeOscScene drops period when speed given
  assert.equal(es.period, 7.0);
  assert.equal(es.speed, 7.0);
});

test('buildRuntimeState — defaults to the patch period when neither present', () => {
  const scene = makeOscScene({});
  delete scene.effectParameters.period;
  const es = oscillate.buildRuntimeState(scene, makeHueFixtures(3));
  assert.equal(es.period, 6.0);   // breathe default
});

test('buildRuntimeState — min/max normalized to fractions, min ≤ max enforced', () => {
  const es = build(makeOscScene({ min: 30, max: 80 }), 2);
  assert.equal(es.globalMin, 0.3);
  assert.equal(es.globalMax, 0.8);
  // min above max is corrected so min ≤ max.
  const es2 = build(makeOscScene({ min: 90, max: 40 }), 2);
  assert.ok(es2.globalMax >= es2.globalMin);
});

// Fade out

test('buildClearFrames — fades to dark, ends all-dark', () => {
  const es = build(makeOscScene({ curve: 'sine', min: 50, max: 100, color: WHITE }), 3);
  oscillate.tick(es);
  es._cycleStartedAt = Date.now();
  const frames = oscillate.buildClearFrames(es);
  assert.ok(frames.length >= 2);
  const last = frames[frames.length - 1];
  for (const fid of es.fixtureIds) {
    assert.equal(last[fid].brightness, 0);
  }
  // Monotonic non-increasing brightness on fx-1 across the ramp.
  let prev = Infinity;
  for (const f of frames) {
    const b = f['fx-1'].brightness;
    assert.ok(b <= prev);
    prev = b;
  }
});

test('buildClearFrames — empty light set returns []', () => {
  const scene = makeOscScene({});
  scene.fixtures = [];
  const es = oscillate.buildRuntimeState(scene, []);
  assert.deepEqual(oscillate.buildClearFrames(es), []);
});
