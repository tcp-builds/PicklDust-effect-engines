// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tests for the step engine: tick math for blink, checker, rotate and mosaic,
// directions, cycle signals, and the slots null and PALETTE_OFF entries make.

'use strict';

// Starting state worth knowing: the counters begin just outside 0..len-1, so
// the first tick lands on palette[0] (blink) with no false wrap, and
// cycleBoundary fires on the tick after the wrap (with two colors: ticks 1
// and 2 false, tick 3 true).

const test = require('node:test');
const assert = require('node:assert/strict');

const step = require('../src/engines/step');
const color = require('../src/color');

function makeHueFixtures(n) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    out.push({
      id: `fx-${i}`,
      name: `Test ${i}`,
      adapter: 'hue',
      hueId: String(100 + i),
      bridge: 'test-bridge',
      ea: 'test-ea',
      channelId: i - 1,
    });
  }
  return out;
}

// The scene's `fixtures` carry per-light settings (phaseAssignment);
// buildRuntimeState reads only the ids of the lights passed to it.
function makeStepScene(opts) {
  return {
    id:     opts.id || 'test-step-scene',
    engine: 'step',
    effectParameters: {
      patch:    opts.patch || 'blink',
      speed:    opts.speed || 0.25,
      palette:  opts.palette || ['#FF0000', '#0000FF'],
      logic:    opts.logic || 'unison',
      loop:     opts.loop || { mode: 'loop' },
      ...(opts.extra || {}),
    },
    fixtures: (opts.fixtures || makeHueFixtures(4).map(f => ({ id: f.id }))),
  };
}

// Expected xy comes from color.hexToXY, the conversion the engine uses, so
// these tests check which palette color lands where, not the color math.

const EPS = 1e-9;

function xyOf(hex) { return color.hexToXY(hex); }

function slotIsColor(slot, hex) {
  const xy = xyOf(hex);
  return slot
    && Math.abs(slot.x - xy.x) < EPS
    && Math.abs(slot.y - xy.y) < EPS;
}

// What the light shows: brightness times presence, as the loop sends it.
function effective(slot) {
  if (!slot) return 0;
  const p = (slot.presence == null) ? 1 : slot.presence;
  return slot.brightness * p;
}

// A lit slot of this color at full brightness and presence.
function assertFrameColor(frame, fxId, hex, msg) {
  const slot = frame[fxId];
  const label = msg || `frame[${fxId}] should be lit ${hex}`;
  assert.ok(slot, `${label} (slot missing)`);
  assert.ok(slotIsColor(slot, hex),
    `${label} (got xy ${slot.x},${slot.y}, want ${JSON.stringify(xyOf(hex))})`);
  assert.equal(slot.brightness, 1, `${label} (brightness should be 1)`);
  assert.equal(slot.presence, 1, `${label} (presence should be 1)`);
}

// An absent slot: brightness 0, presence 0.
function assertFrameClear(frame, fxId, msg) {
  const slot = frame[fxId];
  const label = msg || `frame[${fxId}] should be absent`;
  assert.ok(slot, `${label} (slot missing: absent is a slot in the frame, not a gap)`);
  assert.equal(slot.brightness, 0, `${label} (brightness 0)`);
  assert.equal(slot.presence, 0, `${label} (presence 0: absent, shows the layer below)`);
}

test('step module exposes the expected API surface', () => {
  assert.equal(step.name, 'step');
  assert.equal(typeof step.defaultTickRate, 'number');
  assert.equal(typeof step.buildRuntimeState, 'function');
  assert.equal(typeof step.tick, 'function');
});

test('buildRuntimeState produces a runtime state object', () => {
  const scene = makeStepScene({ patch: 'blink' });
  const hueFixtures = makeHueFixtures(4);
  const engineState = step.buildRuntimeState(scene, hueFixtures);
  assert.ok(engineState && typeof engineState === 'object');
});

test('tick returns {frame, cycleBoundary?, cycleProgress?}', () => {
  const scene = makeStepScene({ patch: 'blink' });
  const hueFixtures = makeHueFixtures(4);
  const engineState = step.buildRuntimeState(scene, hueFixtures);
  const result = step.tick(engineState);
  assert.ok(result && typeof result === 'object');
  assert.ok(result.frame && typeof result.frame === 'object');
});

test('Step Blink (unison) alternates palette colors across all lights', () => {
  // Ticks: all red, all blue, all red (the wrap, so cycleBoundary), all blue.
  const scene = makeStepScene({
    patch: 'blink',
    palette: ['#FF0000', '#0000FF'],
  });
  const engineState = step.buildRuntimeState(scene, makeHueFixtures(4));

  const t1 = step.tick(engineState);
  assertFrameColor(t1.frame, 'fx-1', '#FF0000');
  assertFrameColor(t1.frame, 'fx-2', '#FF0000');
  assertFrameColor(t1.frame, 'fx-3', '#FF0000');
  assertFrameColor(t1.frame, 'fx-4', '#FF0000');
  assert.equal(t1.cycleBoundary, false, 'tick 1 should not be a cycle boundary');
  assert.equal(t1.cycleProgress, 0.5, 'tick 1 cycleProgress 1/2');

  const t2 = step.tick(engineState);
  assertFrameColor(t2.frame, 'fx-1', '#0000FF');
  assertFrameColor(t2.frame, 'fx-2', '#0000FF');
  assertFrameColor(t2.frame, 'fx-3', '#0000FF');
  assertFrameColor(t2.frame, 'fx-4', '#0000FF');
  assert.equal(t2.cycleBoundary, false, 'tick 2 should not be a cycle boundary');
  assert.equal(t2.cycleProgress, 1, 'tick 2 cycleProgress 2/2');

  const t3 = step.tick(engineState);
  assertFrameColor(t3.frame, 'fx-1', '#FF0000');
  assert.equal(t3.cycleBoundary, true, 'tick 3 should be cycle boundary (wrapped 1→0)');

  const t4 = step.tick(engineState);
  assertFrameColor(t4.frame, 'fx-1', '#0000FF');
  assert.equal(t4.cycleBoundary, false, 'tick 4 should not be a cycle boundary');
});

test('Step Checker (phase) bipartite alternation — default forward', () => {
  // Phases 0/1/0/1. Forward walks phaseOffset down from palette.length (2):
  //   tick 1: phaseOffset 2→1. fx-1 (assigned=0) → palette[(0+1)%2]=blue. fx-2 (assigned=1) → palette[(1+1)%2]=red.
  //   tick 2: phaseOffset 1→0. fx-1 → palette[0]=red. fx-2 → palette[1]=blue.
  //   tick 3: phaseOffset 0→1 (wrap). cycleBoundary=true.
  const scene = makeStepScene({
    patch: 'checker',
    palette: ['#FF0000', '#0000FF'],
    fixtures: [
      { id: 'fx-1', phaseAssignment: 0 },
      { id: 'fx-2', phaseAssignment: 1 },
      { id: 'fx-3', phaseAssignment: 0 },
      { id: 'fx-4', phaseAssignment: 1 },
    ],
  });
  const engineState = step.buildRuntimeState(scene, makeHueFixtures(4));

  const t1 = step.tick(engineState);
  assertFrameColor(t1.frame, 'fx-1', '#0000FF');
  assertFrameColor(t1.frame, 'fx-2', '#FF0000');
  assertFrameColor(t1.frame, 'fx-3', '#0000FF');
  assertFrameColor(t1.frame, 'fx-4', '#FF0000');
  assert.equal(t1.cycleBoundary, false);

  const t2 = step.tick(engineState);
  assertFrameColor(t2.frame, 'fx-1', '#FF0000');
  assertFrameColor(t2.frame, 'fx-2', '#0000FF');
  assertFrameColor(t2.frame, 'fx-3', '#FF0000');
  assertFrameColor(t2.frame, 'fx-4', '#0000FF');

  const t3 = step.tick(engineState);
  assertFrameColor(t3.frame, 'fx-1', '#0000FF');
  assertFrameColor(t3.frame, 'fx-2', '#FF0000');
  assert.equal(t3.cycleBoundary, true, 'tick 3 wraps phaseOffset 0→1 (forward boundary)');
});

test('Step Rotate (phase) round-robin advancement — default forward (color travels light 1 → last light)', () => {
  // Phases 0..3; forward walks phaseOffset down from 4. Follow red: fx-2 on
  // tick 1, fx-3, fx-4, then fx-1, so it travels toward the last light.
  const scene = makeStepScene({
    patch: 'rotate',
    palette: ['#FF0000', '#00FF00', '#0000FF', '#FFFFFF'],
    fixtures: [
      { id: 'fx-1', phaseAssignment: 0 },
      { id: 'fx-2', phaseAssignment: 1 },
      { id: 'fx-3', phaseAssignment: 2 },
      { id: 'fx-4', phaseAssignment: 3 },
    ],
  });
  const engineState = step.buildRuntimeState(scene, makeHueFixtures(4));
  assert.equal(engineState.direction, 'forward');
  assert.equal(engineState.phaseOffset, 4, 'forward init sentinel is palette.length');

  const t1 = step.tick(engineState);
  assertFrameColor(t1.frame, 'fx-1', '#FFFFFF');
  assertFrameColor(t1.frame, 'fx-2', '#FF0000');
  assertFrameColor(t1.frame, 'fx-3', '#00FF00');
  assertFrameColor(t1.frame, 'fx-4', '#0000FF');
  assert.equal(t1.cycleProgress, 0.25, '1/4');

  const t2 = step.tick(engineState);
  assertFrameColor(t2.frame, 'fx-1', '#0000FF');
  assertFrameColor(t2.frame, 'fx-2', '#FFFFFF');
  assertFrameColor(t2.frame, 'fx-3', '#FF0000');
  assertFrameColor(t2.frame, 'fx-4', '#00FF00');
  assert.equal(t2.cycleProgress, 0.5);

  const t3 = step.tick(engineState);
  assertFrameColor(t3.frame, 'fx-1', '#00FF00');
  assertFrameColor(t3.frame, 'fx-2', '#0000FF');
  assertFrameColor(t3.frame, 'fx-3', '#FFFFFF');
  assertFrameColor(t3.frame, 'fx-4', '#FF0000');

  const t4 = step.tick(engineState);
  assertFrameColor(t4.frame, 'fx-1', '#FF0000');
  assertFrameColor(t4.frame, 'fx-2', '#00FF00');
  assertFrameColor(t4.frame, 'fx-3', '#0000FF');
  assertFrameColor(t4.frame, 'fx-4', '#FFFFFF');
  assert.equal(t4.cycleProgress, 1);
  assert.equal(t4.cycleBoundary, false, 'tick 4 has not yet wrapped');

  const t5 = step.tick(engineState);
  assertFrameColor(t5.frame, 'fx-1', '#FFFFFF');
  assert.equal(t5.cycleBoundary, true, 'tick 5 wraps phaseOffset 0→3');
});

test('Step Mosaic balanced quota + statistical non-repeat preference', () => {
  // Only the quota is guaranteed (with n a multiple of k, each color gets
  // exactly n/k lights). "Don't repeat your last color" and "differ from your
  // neighbor" are soft rules that give up when no swap works, so they can only
  // be checked statistically: (a) every light present, (b) every color from
  // the palette, (c) exact quota, (d) repeats well below random (about 33%
  // with three colors).
  const PALETTE_HEX = ['#FF0000', '#00FF00', '#0000FF'];
  const PALETTE_XY = PALETTE_HEX.map(h => xyOf(h));
  const N = 9;   // a multiple of 3, so the quota is exact every tick
  const K = PALETTE_HEX.length;
  const QUOTA = N / K;   // 3 lights per color per tick

  const scene = makeStepScene({
    patch: 'mosaic',
    palette: PALETTE_HEX,
    fixtures: Array.from({ length: N }, (_, i) => ({ id: `fx-${i + 1}` })),
  });
  const engineState = step.buildRuntimeState(scene, makeHueFixtures(N));

  const TICKS = 30;
  let prevFrame = null;
  let totalRepeats = 0;
  let totalComparisons = 0;

  function slotPaletteIndex(slot) {
    return PALETTE_XY.findIndex(xy =>
      Math.abs(slot.x - xy.x) < EPS && Math.abs(slot.y - xy.y) < EPS);
  }

  for (let i = 1; i <= TICKS; i++) {
    const r = step.tick(engineState);

    // (a)
    for (let f = 1; f <= N; f++) {
      assert.ok(r.frame[`fx-${f}`], `tick ${i}: fx-${f} missing from frame`);
    }

    // (b) and (c). Every mosaic slot is a lit palette color.
    const colorCounts = [0, 0, 0];
    for (const fxId of Object.keys(r.frame)) {
      const c = r.frame[fxId];
      const idx = slotPaletteIndex(c);
      assert.notEqual(
        idx, -1,
        `tick ${i}, ${fxId}: emitted color ${JSON.stringify(c)} not in palette`
      );
      assert.equal(c.brightness, 1, `tick ${i}, ${fxId}: lit slot brightness 1`);
      assert.equal(c.presence, 1, `tick ${i}, ${fxId}: lit slot presence 1`);
      colorCounts[idx]++;
    }
    for (let s = 0; s < K; s++) {
      assert.equal(
        colorCounts[s], QUOTA,
        `tick ${i}: color slot ${s} should have ${QUOTA} lights, has ${colorCounts[s]}`
      );
    }

    // (d)
    if (prevFrame) {
      for (const fxId of Object.keys(r.frame)) {
        totalComparisons++;
        if (slotPaletteIndex(r.frame[fxId]) === slotPaletteIndex(prevFrame[fxId])) {
          totalRepeats++;
        }
      }
    }
    prevFrame = r.frame;
  }

  // 15% is loose enough not to fail on chance, tight enough to catch the
  // repair not running at all.
  const repeatRate = totalRepeats / totalComparisons;
  assert.ok(
    repeatRate < 0.15,
    `expected repeat rate < 15% (random baseline ~33%); got ${(repeatRate * 100).toFixed(1)}% ` +
    `(${totalRepeats}/${totalComparisons} adjacent-tick comparisons)`
  );
});

test('Palette with null slots: null slots emit absent slots (presence 0)', () => {
  // A null entry means the engine is absent that tick: on its own the light
  // is dark, and in a stack the blink's off beat shows the layer below. That
  // is deliberate. The slot is still in the frame.
  // Ticks: red, absent, blue, absent, red (the wrap).
  const scene = makeStepScene({
    patch: 'blink',
    palette: ['#FF0000', null, '#0000FF', null],
    fixtures: [{ id: 'fx-1' }, { id: 'fx-2' }],
  });
  const engineState = step.buildRuntimeState(scene, makeHueFixtures(2));

  const t1 = step.tick(engineState);
  assertFrameColor(t1.frame, 'fx-1', '#FF0000');
  assertFrameColor(t1.frame, 'fx-2', '#FF0000');

  const t2 = step.tick(engineState);
  assertFrameClear(t2.frame, 'fx-1', 'null slot → absent');
  assertFrameClear(t2.frame, 'fx-2', 'null slot → absent');
  assert.equal(effective(t2.frame['fx-1']), 0, 'absent is dark when sent');

  const t3 = step.tick(engineState);
  assertFrameColor(t3.frame, 'fx-1', '#0000FF');
  assertFrameColor(t3.frame, 'fx-2', '#0000FF');

  const t4 = step.tick(engineState);
  assertFrameClear(t4.frame, 'fx-1');

  const t5 = step.tick(engineState);
  assertFrameColor(t5.frame, 'fx-1', '#FF0000');
  assert.equal(t5.cycleBoundary, true, 'tick 5 wraps idx 3→0');
});

test('PALETTE_OFF entries emit dark paint (presence 1), distinct from absent', () => {
  // PALETTE_OFF paints dark on purpose. On its own it looks the same as
  // absent, but in a stack it covers the layer below instead of showing it,
  // so the two must stay distinct.
  const scene = makeStepScene({
    patch: 'blink',
    palette: ['#FF0000', color.PALETTE_OFF],
    fixtures: [{ id: 'fx-1' }],
  });
  const engineState = step.buildRuntimeState(scene, makeHueFixtures(1));

  const t1 = step.tick(engineState);
  assertFrameColor(t1.frame, 'fx-1', '#FF0000');

  const t2 = step.tick(engineState);
  const slot = t2.frame['fx-1'];
  assert.equal(slot.brightness, 0, 'Off: brightness 0 (dark)');
  assert.equal(slot.presence, 1, 'Off: presence 1 (present: covers the layer below)');
  assert.equal(effective(slot), 0, 'Off is dark when sent, like absent on its own');
});

test('Speed parameter surfaces on engineState for the loop', () => {
  // Plumbing only, no timing: the state keeps the scene's speed.
  const slowScene = makeStepScene({ patch: 'blink', speed: 1.0 });
  const fastScene = makeStepScene({ patch: 'blink', speed: 0.1 });
  const slowState = step.buildRuntimeState(slowScene, makeHueFixtures(4));
  const fastState = step.buildRuntimeState(fastScene, makeHueFixtures(4));

  assert.equal(slowState.speed, 1.0, 'slow scene speed preserved');
  assert.equal(fastState.speed, 0.1, 'fast scene speed preserved');
  assert.notEqual(slowState.speed, fastState.speed, 'speeds differ between scenes');
});

// Direction

test('direction defaults to forward when effectParameters.direction is missing', () => {
  // Scenes without a direction play forward.
  const scene = makeStepScene({ patch: 'rotate', palette: ['#FF0000', '#00FF00', '#0000FF', '#FFFFFF'] });
  assert.equal(scene.effectParameters.direction, undefined);
  const engineState = step.buildRuntimeState(scene, makeHueFixtures(4));
  assert.equal(engineState.direction, 'forward', 'missing direction field reads as forward');
  // Forward starts at palette.length, just outside 0..len-1.
  assert.equal(engineState.phaseOffset, 4);
});

test('Step Rotate reverse — phase walks the other way (color travels last light → light 1)', () => {
  // Reverse walks phaseOffset up from -1. fx-1 shows red, green, blue,
  // white (progress 1, no wrap yet), then red with the wrap on tick 5.
  // Follow red: fx-1, fx-4, fx-3, fx-2, so it travels toward light 1.
  const scene = makeStepScene({
    patch: 'rotate',
    palette: ['#FF0000', '#00FF00', '#0000FF', '#FFFFFF'],
    extra: { direction: 'reverse' },
    fixtures: [
      { id: 'fx-1', phaseAssignment: 0 },
      { id: 'fx-2', phaseAssignment: 1 },
      { id: 'fx-3', phaseAssignment: 2 },
      { id: 'fx-4', phaseAssignment: 3 },
    ],
  });
  const engineState = step.buildRuntimeState(scene, makeHueFixtures(4));
  assert.equal(engineState.direction, 'reverse');
  assert.equal(engineState.phaseOffset, -1, 'reverse init sentinel is -1');

  const t1 = step.tick(engineState);
  assertFrameColor(t1.frame, 'fx-1', '#FF0000', 'fx-1 (assigned=0) shows palette[0] = red on tick 1 reverse');
  assertFrameColor(t1.frame, 'fx-2', '#00FF00');
  assertFrameColor(t1.frame, 'fx-3', '#0000FF');
  assertFrameColor(t1.frame, 'fx-4', '#FFFFFF');
  assert.equal(t1.cycleProgress, 0.25, 'reverse tick 1 progress = 1/4 (monotonic with forward)');
  assert.equal(t1.cycleBoundary, false);

  const t2 = step.tick(engineState);
  assertFrameColor(t2.frame, 'fx-1', '#00FF00');
  assert.equal(t2.cycleProgress, 0.5);

  const t3 = step.tick(engineState);
  assertFrameColor(t3.frame, 'fx-1', '#0000FF');
  assert.equal(t3.cycleProgress, 0.75);

  const t4 = step.tick(engineState);
  assertFrameColor(t4.frame, 'fx-1', '#FFFFFF', 'fx-1 reaches palette[3] on tick 4');
  assert.equal(t4.cycleProgress, 1);
  assert.equal(t4.cycleBoundary, false, 'tick 4 has not yet wrapped (matches forward)');

  const t5 = step.tick(engineState);
  assertFrameColor(t5.frame, 'fx-1', '#FF0000');
  assert.equal(t5.cycleBoundary, true, 'tick 5 wraps phaseOffset 3→0, fires boundary');
});

test('Step Rotate reverse — cycleProgress mirrors forward (both reach 1.0 at end of cycle)', () => {
  // Progress rises 1/N, 2/N, ... in both directions, so a progress display
  // needn't know the direction.
  const palette = ['#FF0000', '#00FF00', '#0000FF', '#FFFFFF'];
  const fwdScene = makeStepScene({ patch: 'rotate', palette, fixtures: [
    { id: 'fx-1', phaseAssignment: 0 },
  ]});
  const revScene = makeStepScene({ patch: 'rotate', palette, extra: { direction: 'reverse' }, fixtures: [
    { id: 'fx-1', phaseAssignment: 0 },
  ]});
  const fwd = step.buildRuntimeState(fwdScene, makeHueFixtures(1));
  const rev = step.buildRuntimeState(revScene, makeHueFixtures(1));

  // Same progress values across 8 ticks (two full cycles).
  for (let i = 1; i <= 8; i++) {
    const f = step.tick(fwd);
    const r = step.tick(rev);
    assert.equal(r.cycleProgress, f.cycleProgress,
      `tick ${i}: reverse progress (${r.cycleProgress}) should equal forward progress (${f.cycleProgress})`);
  }
});

test('Step Blink ignores direction (unison always walks palette forward)', () => {
  // All lights show the same color, so direction means nothing; it is stored but unused.
  const scene = makeStepScene({
    patch: 'blink',
    palette: ['#FF0000', '#0000FF'],
    extra: { direction: 'reverse' },
  });
  const engineState = step.buildRuntimeState(scene, makeHueFixtures(4));
  assert.equal(engineState.direction, 'reverse');
  const t1 = step.tick(engineState);
  assertFrameColor(t1.frame, 'fx-1', '#FF0000', 'Blink tick 1 = palette[0] regardless of direction');
  const t2 = step.tick(engineState);
  assertFrameColor(t2.frame, 'fx-1', '#0000FF', 'Blink tick 2 = palette[1]');
});

test('Step Checker reverse — bipartite groups swap with reverse-direction math (+1 walk)', () => {
  // Reverse walks phaseOffset up from -1: -1 to 0, 0 to 1, then 1 to 0,
  // the wrap, on tick 3.
  const scene = makeStepScene({
    patch: 'checker',
    palette: ['#FF0000', '#0000FF'],
    extra: { direction: 'reverse' },
    fixtures: [
      { id: 'fx-1', phaseAssignment: 0 },
      { id: 'fx-2', phaseAssignment: 1 },
      { id: 'fx-3', phaseAssignment: 0 },
      { id: 'fx-4', phaseAssignment: 1 },
    ],
  });
  const engineState = step.buildRuntimeState(scene, makeHueFixtures(4));
  const t1 = step.tick(engineState);
  assertFrameColor(t1.frame, 'fx-1', '#FF0000');
  assertFrameColor(t1.frame, 'fx-2', '#0000FF');
  assertFrameColor(t1.frame, 'fx-3', '#FF0000');
  assertFrameColor(t1.frame, 'fx-4', '#0000FF');
  assert.equal(t1.cycleBoundary, false);

  const t2 = step.tick(engineState);
  assertFrameColor(t2.frame, 'fx-1', '#0000FF');
  assertFrameColor(t2.frame, 'fx-2', '#FF0000');
  assert.equal(t2.cycleBoundary, false);

  const t3 = step.tick(engineState);
  assert.equal(t3.cycleBoundary, true, 'reverse cycle boundary fires on wrap (tick 3, palette len 2)');
});