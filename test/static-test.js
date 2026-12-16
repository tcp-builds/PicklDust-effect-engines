// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tests for the static engine: fade timing, the fade color rule, holding at
// rest, snaps, and progress reporting.

'use strict';

const test = require('node:test');
const assert = require('assert');
const eng = require('../src/engines/static');
const color = require('../src/color');

const RED = { x: 0.675, y: 0.322 };
const BLUE = { x: 0.167, y: 0.04 };
const D65 = { x: 0.3127, y: 0.3290 };

function makeScene(over = {}) {
  return {
    engine: 'static',
    effectParameters: {
      fadeMs: 1000,
      fromFrame: { 'fx-1': { ...RED, brightness: 1 } },
      targetFrame: { 'fx-1': { ...BLUE, brightness: 0.5 } },
      ...over,
    },
    fixtures: [{ id: 'fx-1' }],
  };
}

test('midpoint of a lit→lit fade blends color and brightness', () => {
  const st = eng.buildRuntimeState(makeScene(), [{ id: 'fx-1' }]);
  const half = eng._frameAt(st, st.startedAt + 500).frame['fx-1'];
  assert.ok(Math.abs(half.brightness - 0.75) < 1e-9, 'brightness lerps linearly');
  // The color sits strictly between the ends
  assert.ok(half.x < RED.x && half.x > BLUE.x, 'x between endpoints');
  // and matches the OKLCh blend wash uses
  const expect = color.oklchToXY(color.lerpOklch(color.xyToOklch(RED), color.xyToOklch(BLUE), 0.5));
  assert.ok(Math.abs(half.x - expect.x) < 1e-9 && Math.abs(half.y - expect.y) < 1e-9, 'OKLCh path');
});

test('fade-up from dark blooms in the target color (no fade through white)', () => {
  const st = eng.buildRuntimeState(makeScene({
    fromFrame: { 'fx-1': { ...D65, brightness: 0 } },
  }), [{ id: 'fx-1' }]);
  const q = eng._frameAt(st, st.startedAt + 250).frame['fx-1'];
  assert.ok(Math.abs(q.x - BLUE.x) < 1e-9, 'holds target chromaticity throughout');
  assert.ok(Math.abs(q.brightness - 0.125) < 1e-9, 'brightness ramps 0 → 0.5');
});

test('fade to dark keeps the departing color', () => {
  const st = eng.buildRuntimeState(makeScene({
    targetFrame: { 'fx-1': { ...D65, brightness: 0 } },
  }), [{ id: 'fx-1' }]);
  const half = eng._frameAt(st, st.startedAt + 500).frame['fx-1'];
  assert.ok(Math.abs(half.x - RED.x) < 1e-9, 'holds departing chromaticity');
  assert.ok(Math.abs(half.brightness - 0.5) < 1e-9);
});

test('after fadeMs the target holds forever (settled)', () => {
  const st = eng.buildRuntimeState(makeScene(), [{ id: 'fx-1' }]);
  const late = eng._frameAt(st, st.startedAt + 99999).frame['fx-1'];
  assert.deepStrictEqual(late, { ...BLUE, brightness: 0.5 });
  assert.strictEqual(st.settled, true);
  const later = eng._frameAt(st, st.startedAt + 999999).frame['fx-1'];
  assert.deepStrictEqual(later, late, 'frame is stable at rest');
});

test('fadeMs 0 snaps to target immediately', () => {
  const st = eng.buildRuntimeState(makeScene({ fadeMs: 0 }), [{ id: 'fx-1' }]);
  const now = eng._frameAt(st, st.startedAt).frame['fx-1'];
  assert.deepStrictEqual(now, { ...BLUE, brightness: 0.5 });
});

test('light missing from fromFrame snaps (nothing to fade from)', () => {
  const st = eng.buildRuntimeState(makeScene({ fromFrame: {} }), [{ id: 'fx-1' }]);
  const early = eng._frameAt(st, st.startedAt + 1).frame['fx-1'];
  assert.deepStrictEqual(early, { ...BLUE, brightness: 0.5 });
});

test('light missing from targetFrame is never emitted', () => {
  const st = eng.buildRuntimeState(makeScene(), [{ id: 'fx-1' }, { id: 'fx-ghost' }]);
  const f = eng._frameAt(st, st.startedAt + 500).frame;
  assert.strictEqual(f['fx-ghost'], undefined);
});

test('tick reports fade progress, then goes quiet at rest', () => {
  const st = eng.buildRuntimeState(makeScene(), [{ id: 'fx-1' }]);
  st.startedAt = Date.now() - 500;
  const mid = eng.tick(st);
  assert.ok(mid.cycleProgress > 0.4 && mid.cycleProgress < 0.6, 'progress follows the crossfade');
  assert.strictEqual(mid.cycleBoundary, false);
  st.startedAt = Date.now() - 5000;
  const done = eng.tick(st);
  assert.strictEqual(done.cycleProgress, null, 'quiet at rest');
});

test('contract: non-cyclic, frame-faithful preview', () => {
  assert.strictEqual(eng.isCyclic(), false);
  assert.strictEqual(eng.computePreviewMode(), 'frame');
  assert.strictEqual(eng.name, 'static');
});
