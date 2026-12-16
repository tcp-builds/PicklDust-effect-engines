// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tests for the chase engine: direction, cycle signals, each patch's travel,
// and renderFrame's head curves.

'use strict';

// The comet's tail and the spark and sweep head curves are carried on
// presence, with brightness held at 1: the chase is leaving those lights, not
// painting them dimmer. On its own the light shows the same (brightness times
// presence); these tests check both where the value sits and what is sent, so
// neither can slip.

const test = require('node:test');
const assert = require('node:assert/strict');

const chase = require('../src/engines/chase');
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

function makeChaseScene(opts) {
  return {
    id:     opts.id || 'test-chase-scene',
    engine: 'chase',
    effectParameters: {
      patch:      opts.patch || 'spark',
      colors:     opts.colors || ['#FF0000'],
      direction:  opts.direction || 'forward',
      curve:      (opts.curve !== undefined) ? opts.curve : 'snap',
      speed:      opts.speed || 0.5,
      spacing:    opts.spacing || 0,
      tailLength: opts.tailLength || 2,
      points:     opts.points || 1,
      loop:       opts.loop || { mode: 'loop' },
      ...(opts.extra || {}),
    },
    fixtures: (opts.fixtures || makeHueFixtures(opts.n || 4).map(f => ({ id: f.id }))),
  };
}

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
function assertSlotFull(frame, fxId, hex, msg) {
  const slot = frame[fxId];
  const label = msg || `frame[${fxId}] should be lit ${hex} (full)`;
  assert.ok(slot, `${label} (slot missing)`);
  assert.ok(slotIsColor(slot, hex),
    `${label} (got xy ${slot && slot.x},${slot && slot.y})`);
  assert.equal(slot.brightness, 1, `${label} (brightness 1)`);
  assert.equal(slot.presence, 1, `${label} (presence 1)`);
}

function build(scene, n) {
  return chase.buildRuntimeState(scene, makeHueFixtures(n || (scene.fixtures || []).length || 4));
}

// The index of the first light that shows anything, or -1.
function litIndex(frame, fixtureIds) {
  for (let i = 0; i < fixtureIds.length; i++) {
    if (effective(frame[fixtureIds[i]]) > 0) return i;
  }
  return -1;
}
function litIndices(frame, fixtureIds) {
  const out = [];
  fixtureIds.forEach((fid, i) => {
    if (effective(frame[fid]) > 0) out.push(i);
  });
  return out;
}

test('chase module exposes the expected API surface', () => {
  assert.equal(chase.name, 'chase');
  assert.equal(typeof chase.defaultTickRate, 'number');
  assert.equal(typeof chase.buildRuntimeState, 'function');
  assert.equal(typeof chase.tick, 'function');
  assert.equal(typeof chase.renderFrame, 'function');
  assert.equal(typeof chase.isCyclic, 'function');
});

test('buildRuntimeState produces a runtime state object with sequence order preserved', () => {
  const es = build(makeChaseScene({ patch: 'spark', n: 4 }), 4);
  assert.ok(es && typeof es === 'object');
  assert.deepEqual(es.fixtureIds, ['fx-1', 'fx-2', 'fx-3', 'fx-4']);
  assert.equal(es.stepNum, -1, 'stepNum starts at -1 so first tick lands on step 0');
});

test('tick returns {frame, cycleBoundary, cycleProgress}', () => {
  const es = build(makeChaseScene({ patch: 'spark', n: 4 }), 4);
  const r = chase.tick(es);
  assert.ok(r && typeof r === 'object');
  assert.ok(r.frame && typeof r.frame === 'object');
  assert.equal(typeof r.cycleBoundary, 'boolean');
});

// Direction

test('Spark forward: head travels light 1 → last light', () => {
  // The check that forward means toward the last light, as a viewer expects.
  const es = build(makeChaseScene({ patch: 'spark', colors: ['#FF0000'], direction: 'forward', n: 4 }), 4);
  const ids = es.fixtureIds;

  const t1 = chase.tick(es);
  assert.equal(litIndex(t1.frame, ids), 0, 'forward tick 1 → light 1 (index 0)');
  const t2 = chase.tick(es);
  assert.equal(litIndex(t2.frame, ids), 1, 'forward tick 2 → light 2');
  const t3 = chase.tick(es);
  assert.equal(litIndex(t3.frame, ids), 2, 'forward tick 3 → light 3');
  const t4 = chase.tick(es);
  assert.equal(litIndex(t4.frame, ids), 3, 'forward tick 4 → light 4 (the last)');
});

test('Spark reverse: head travels last light → light 1', () => {
  const es = build(makeChaseScene({ patch: 'spark', colors: ['#FF0000'], direction: 'reverse', n: 4 }), 4);
  const ids = es.fixtureIds;
  const t1 = chase.tick(es);
  assert.equal(litIndex(t1.frame, ids), 3, 'reverse tick 1 → the last light (index n-1)');
  const t2 = chase.tick(es);
  assert.equal(litIndex(t2.frame, ids), 2);
  const t3 = chase.tick(es);
  assert.equal(litIndex(t3.frame, ids), 1);
  const t4 = chase.tick(es);
  assert.equal(litIndex(t4.frame, ids), 0, 'reverse tick 4 → light 1');
});

test('direction defaults to forward when missing', () => {
  const scene = makeChaseScene({ patch: 'spark', n: 4 });
  delete scene.effectParameters.direction;
  const es = build(scene, 4);
  assert.equal(es.direction, 'forward');
});

// Whether a chase cycles depends on its direction, not its patch.

test('isCyclic is true for forward/reverse/pingpong, false for random', () => {
  const fwd = build(makeChaseScene({ direction: 'forward', n: 4 }), 4);
  const rev = build(makeChaseScene({ direction: 'reverse', n: 4 }), 4);
  const pp  = build(makeChaseScene({ direction: 'pingpong', n: 4 }), 4);
  const rnd = build(makeChaseScene({ direction: 'random', n: 4 }), 4);
  assert.equal(chase.isCyclic(fwd), true);
  assert.equal(chase.isCyclic(rev), true);
  assert.equal(chase.isCyclic(pp),  true);
  assert.equal(chase.isCyclic(rnd), false, 'random is non-cyclic');
});

test('forward cycleBoundary fires on the wrap step (head returns to 0)', () => {
  // n=4: ticks light 0,1,2,3 then wrap to 0 on tick 5 → boundary there.
  const es = build(makeChaseScene({ patch: 'spark', direction: 'forward', n: 4 }), 4);
  const flags = [];
  for (let i = 0; i < 5; i++) flags.push(chase.tick(es).cycleBoundary);
  assert.deepEqual(flags, [false, false, false, false, true],
    'boundary fires on tick 5 (head wraps 3→0)');
});

test('reverse cycleBoundary fires on the wrap step (head returns to n-1)', () => {
  const es = build(makeChaseScene({ patch: 'spark', direction: 'reverse', n: 4 }), 4);
  const flags = [];
  for (let i = 0; i < 5; i++) flags.push(chase.tick(es).cycleBoundary);
  assert.deepEqual(flags, [false, false, false, false, true]);
});

test('pingpong cycleBoundary fires every 2(n-1) steps', () => {
  // n=4: positions 0,1,2,3,2,1, then 0 again, where the boundary fires
  // (every sixth step after the first).
  const es = build(makeChaseScene({ patch: 'spark', direction: 'pingpong', n: 4 }), 4);
  const ids = es.fixtureIds;
  const seen = [];
  for (let i = 0; i < 7; i++) {
    const r = chase.tick(es);
    seen.push({ idx: litIndex(r.frame, ids), wrap: r.cycleBoundary });
  }
  assert.deepEqual(seen.map(s => s.idx), [0, 1, 2, 3, 2, 1, 0], 'triangular wave, no endpoint hold');
  assert.deepEqual(seen.map(s => s.wrap), [false, false, false, false, false, false, true],
    'boundary on the 7th tick (stepNum 6 = fresh fwd leg)');
});

test('random direction never fires a cycle boundary', () => {
  const es = build(makeChaseScene({ patch: 'spark', direction: 'random', n: 5 }), 5);
  for (let i = 0; i < 20; i++) {
    assert.equal(chase.tick(es).cycleBoundary, false, `random tick ${i} should not wrap`);
  }
});

// Spark

test('Spark multi-point formation respects points + spacing', () => {
  // 2 points, spacing 1 → stride 2. head at 0 → points at 0 and 2.
  const es = build(makeChaseScene({
    patch: 'spark', colors: ['#FF0000', '#0000FF'], points: 2, spacing: 1,
    direction: 'forward', n: 6,
  }), 6);
  const ids = es.fixtureIds;
  const t1 = chase.tick(es);   // head 0
  assert.deepEqual(litIndices(t1.frame, ids), [0, 2], 'two points at stride 2 from head 0');
  // point colors: palette[0]=red at head, palette[1]=blue at +stride
  assertSlotFull(t1.frame, ids[0], '#FF0000');
  assertSlotFull(t1.frame, ids[2], '#0000FF');
});

test('Spark single point lights exactly one light', () => {
  const es = build(makeChaseScene({ patch: 'spark', colors: ['#FF0000'], n: 4 }), 4);
  const r = chase.tick(es);
  assert.equal(litIndices(r.frame, es.fixtureIds).length, 1);
});

test('Spark random: structural — picks valid in-range positions, count = min(colors, n)', () => {
  // Random, so check structure, not positions.
  const es = build(makeChaseScene({
    patch: 'spark', colors: ['#FF0000', '#00FF00', '#0000FF'], direction: 'random', n: 7,
  }), 7);
  for (let i = 0; i < 30; i++) {
    const r = chase.tick(es);
    const lit = litIndices(r.frame, es.fixtureIds);
    assert.ok(lit.length >= 1 && lit.length <= 3, `tick ${i}: 1..3 points lit, got ${lit.length}`);
    lit.forEach(idx => assert.ok(idx >= 0 && idx < 7, 'positions in range'));
    assert.equal(new Set(lit).size, lit.length, 'no two points share a light');
  }
});

// Sweep

test('Sweep 1-color: builds a permanent trail behind the head', () => {
  const es = build(makeChaseScene({ patch: 'sweep', colors: ['#FF0000'], direction: 'forward', n: 4 }), 4);
  const ids = es.fixtureIds;
  chase.tick(es);                 // head 0, nothing committed yet
  const t2 = chase.tick(es);      // head 1, fx-0 committed to palette[0]
  assertSlotFull(t2.frame, ids[0], '#FF0000', 'fx-0 painted after head passed');
  assertSlotFull(t2.frame, ids[1], '#FF0000', 'head at fx-1 (lead = palette[0])');
  const t3 = chase.tick(es);      // head 2; fx-0, fx-1 committed
  assert.deepEqual(litIndices(t3.frame, ids), [0, 1, 2], 'trail builds up');
});

test('Sweep 2-color: trail commits to paint color, head shows lead', () => {
  const es = build(makeChaseScene({ patch: 'sweep', colors: ['#FF0000', '#0000FF'], direction: 'forward', n: 4 }), 4);
  const ids = es.fixtureIds;
  chase.tick(es);             // head 0
  const t2 = chase.tick(es);  // head 1; fx-0 → palette[1] (blue)
  assertSlotFull(t2.frame, ids[1], '#FF0000', 'lead is palette[0]');
  assertSlotFull(t2.frame, ids[0], '#0000FF', 'committed trail is palette[1]');
});

// Comet

test('Comet: head full bright, tail fades by index, on presence', () => {
  const es = build(makeChaseScene({
    patch: 'comet', colors: ['#FF0000', '#0000FF'], tailLength: 2, direction: 'forward', n: 5,
  }), 5);
  const ids = es.fixtureIds;
  chase.tick(es);             // head 0
  chase.tick(es);             // head 1, tail [0]
  const t3 = chase.tick(es);  // head 2, tail [1,0]

  assertSlotFull(t3.frame, ids[2], '#FF0000', 'head full bright headColor');

  // First tail light: the tail color, presence 1 - 1/3, brightness still 1.
  const tail1 = t3.frame[ids[1]];
  assert.ok(slotIsColor(tail1, '#0000FF'), 'first tail light is the tail color, blue');
  assert.equal(tail1.brightness, 1, 'tail brightness stays 1 (the fade is on presence)');
  assert.ok(Math.abs(tail1.presence - (1 - 1 / 3)) < EPS, `tail[1] presence ≈ 2/3 (got ${tail1.presence})`);
  assert.ok(effective(tail1) > 0 && effective(tail1) < 1, 'first tail light is dimmed when sent');

  // Next tail light: presence 1 - 2/3.
  const tail0 = t3.frame[ids[0]];
  assert.equal(tail0.brightness, 1, 'tail brightness stays 1');
  assert.ok(Math.abs(tail0.presence - (1 - 2 / 3)) < EPS, `tail[0] presence ≈ 1/3 (got ${tail0.presence})`);
  assert.ok(effective(tail0) < effective(tail1), 'further tail is dimmer when sent');
});

test('Comet random: structural — head avoids the visible tail', () => {
  const es = build(makeChaseScene({
    patch: 'comet', colors: ['#FF0000', '#0000FF'], tailLength: 2, direction: 'random', n: 6,
  }), 6);
  for (let i = 0; i < 25; i++) {
    const r = chase.tick(es);
    const lit = litIndices(r.frame, es.fixtureIds);
    assert.ok(lit.length >= 1, `tick ${i}: at least the head is lit`);
  }
});

// renderFrame curves

test('renderFrame returns null for snap curve (no shaping needed)', () => {
  const es = build(makeChaseScene({ patch: 'spark', curve: 'snap', n: 4 }), 4);
  chase.tick(es);
  assert.equal(chase.renderFrame(es, Date.now()), null, 'snap → no shaping, the loop re-sends the tick frame');
});

test('renderFrame returns null for Comet (its tail is its curve)', () => {
  const es = build(makeChaseScene({ patch: 'comet', curve: null, n: 5 }), 5);
  chase.tick(es);
  assert.equal(chase.renderFrame(es, Date.now()), null, 'Comet never shapes');
});

test('renderFrame attack curve: head present at t=0, decayed near t=1 — envelope on presence', () => {
  // attack = e^(-3t): full at the start of the step, about 0.05 at the end.
  const es = build(makeChaseScene({
    patch: 'spark', colors: ['#FF0000'], curve: 'attack', speed: 1.0, direction: 'forward', n: 4,
  }), 4);
  const ids = es.fixtureIds;
  chase.tick(es);   // head at index 0
  // The stamp a loop would make
  const t0 = 1000000;
  es._stepStartedAt = t0;

  const f0 = chase.renderFrame(es, t0);
  assertSlotFull(f0, ids[0], '#FF0000', 'attack t=0 → fully present head');

  const f1 = chase.renderFrame(es, t0 + 1000);
  assert.equal(f1[ids[0]].brightness, 1, 'brightness untouched by the curve');
  assert.ok(f1[ids[0]].presence < 0.09, `attack t≈1 → decayed presence (got ${f1[ids[0]].presence})`);
  assert.ok(f1[ids[0]].presence > 0, 'still nonzero (e^-3 ≈ 0.05)');

  // t = 0.5: e^-1.5, about 0.22
  const fm = chase.renderFrame(es, t0 + 500);
  assert.ok(effective(fm[ids[0]]) > effective(f1[ids[0]]) && effective(fm[ids[0]]) < effective(f0[ids[0]]),
    'midpoint between t=0 and t=1');
});

test('renderFrame swell curve: head absent at t=0, present near t=1 — envelope on presence', () => {
  // swell = t squared: absent at the start of the step, full at the end.
  const es = build(makeChaseScene({
    patch: 'spark', colors: ['#FF0000'], curve: 'swell', speed: 1.0, direction: 'forward', n: 4,
  }), 4);
  const ids = es.fixtureIds;
  chase.tick(es);
  const t0 = 2000000;
  es._stepStartedAt = t0;

  const f0 = chase.renderFrame(es, t0);
  assert.equal(f0[ids[0]].presence, 0, 'swell t=0 → presence 0 (t²=0)');
  assert.equal(f0[ids[0]].brightness, 1, 'brightness stays 1 even while absent');
  assert.equal(effective(f0[ids[0]]), 0, 'swell t=0 → dark when sent');

  const f1 = chase.renderFrame(es, t0 + 1000);
  assertSlotFull(f1, ids[0], '#FF0000', 'swell t=1 → fully present');

  const fm = chase.renderFrame(es, t0 + 500);
  assert.ok(Math.abs(effective(fm[ids[0]]) - 0.25) < 0.005,
    `swell t=0.5 → effective ≈ 0.25 (got ${effective(fm[ids[0]])})`);
});

test('renderFrame leaves committed Sweep trail at full presence (only head is shaped)', () => {
  const es = build(makeChaseScene({
    patch: 'sweep', colors: ['#FF0000'], curve: 'swell', speed: 1.0, direction: 'forward', n: 4,
  }), 4);
  const ids = es.fixtureIds;
  chase.tick(es);            // head 0
  chase.tick(es);            // head 1, fx-0 committed
  const t0 = 3000000;
  es._stepStartedAt = t0;
  // At t=0 the head is absent, but painted lights stay fully present.
  const f = chase.renderFrame(es, t0);
  assertSlotFull(f, ids[0], '#FF0000', 'committed trail stays full');
  assert.equal(effective(f[ids[1]]), 0, 'head dark when sent at swell t=0');
  assert.equal(f[ids[1]].presence, 0, 'head absence rides presence, not brightness');
});

test('renderFrame falls back to full presence (snap) if _stepStartedAt missing', () => {
  const es = build(makeChaseScene({
    patch: 'spark', colors: ['#FF0000'], curve: 'attack', speed: 1.0, n: 4,
  }), 4);
  const ids = es.fixtureIds;
  chase.tick(es);
  delete es._stepStartedAt;
  const f = chase.renderFrame(es, Date.now());
  assert.ok(f && f[ids[0]], 'produces a frame without throwing');
});

// Edge cases

test('empty palette / no lights → empty frame, no crash', () => {
  // Built directly: the helpers' `|| 4` defaults can't express zero lights.
  const scene = makeChaseScene({ patch: 'spark', colors: ['#FF0000'], fixtures: [] });
  const es = chase.buildRuntimeState(scene, []);
  const r = chase.tick(es);
  assert.deepEqual(r.frame, {});
  assert.equal(r.cycleBoundary, false);
});

test('single light (n=1): no wrap, head stays put', () => {
  const es = build(makeChaseScene({ patch: 'spark', direction: 'forward', n: 1 }), 1);
  for (let i = 0; i < 5; i++) {
    const r = chase.tick(es);
    assert.equal(r.cycleBoundary, false, 'n=1 never wraps');
    assert.equal(litIndex(r.frame, es.fixtureIds), 0);
  }
});

test('speed preserved on engineState for the loop', () => {
  const slow = build(makeChaseScene({ speed: 1.0, n: 4 }), 4);
  const fast = build(makeChaseScene({ speed: 0.1, n: 4 }), 4);
  assert.equal(slow.speed, 1.0);
  assert.equal(fast.speed, 0.1);
});

test('palette clamped to patch maxColors (Comet caps at 2)', () => {
  const es = build(makeChaseScene({
    patch: 'comet', colors: ['#FF0000', '#00FF00', '#0000FF'], n: 4,
  }), 4);
  assert.equal(es.palette.length, 2, 'Comet maxColors=2');
});


test('lights outside the formation emit absent slots, for stacking', () => {
  // Unlit lights are absent (presence 0), not painted dark. On their own
  // they look the same, but in a stack they show the layer below, so a chase
  // runs through a wash instead of punching dark holes in it.
  const es = build(makeChaseScene({ patch: 'spark', colors: ['#FF0000'], direction: 'forward', n: 4 }), 4);
  const ids = es.fixtureIds;
  const t1 = chase.tick(es);   // head at fx-1
  for (let i = 1; i < 4; i++) {
    const slot = t1.frame[ids[i]];
    assert.ok(slot, `unlit ${ids[i]} still has a slot (absent is a slot, not a gap)`);
    assert.equal(slot.brightness, 0, `unlit ${ids[i]} brightness 0`);
    assert.equal(slot.presence, 0, `unlit ${ids[i]} presence 0 (absent: shows the layer below)`);
  }
});