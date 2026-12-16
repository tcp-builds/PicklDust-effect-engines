// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tests for the stack engine, run with real layer engines (step, chase).
// Time is passed to tick() directly, so layer timing is deterministic.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const stack = require('../src/engines/stack');
const color = require('../src/color');

const EPS = 1e-9;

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

// The simplest steady layer, a "field": a one-color step blink, so every
// light in scope shows that color on every tick.
function fieldScene(hex, fixtureIds, speed) {
  return {
    id: `field-${hex}`,
    engine: 'step',
    effectParameters: { patch: 'blink', palette: [hex], speed: speed || 0.5 },
    fixtures: fixtureIds.map(id => ({ id })),
  };
}

function chaseScene(opts) {
  return {
    id: opts.id || 'test-chase',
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
    },
    fixtures: opts.fixtureIds.map(id => ({ id })),
  };
}

function stackScene(layers, opts) {
  const o = opts || {};
  return {
    id: 'test-stack',
    engine: 'stack',
    effectParameters: {
      speed:  o.speed || 0.05,
      floor:  o.floor || 'black',
      layers,
    },
    fixtures: (o.fixtureIds || []).map(id => ({ id })),
  };
}

function slotIsColor(slot, hex) {
  const xy = color.hexToXY(hex);
  return slot
    && Math.abs(slot.x - xy.x) < EPS
    && Math.abs(slot.y - xy.y) < EPS;
}

function effective(slot) {
  if (!slot) return 0;
  const p = (slot.presence == null) ? 1 : slot.presence;
  return slot.brightness * p;
}

const IDS5 = ['fx-1', 'fx-2', 'fx-3', 'fx-4', 'fx-5'];

test('stack module exposes the engine interface the loop uses', () => {
  assert.equal(stack.name, 'stack');
  assert.equal(typeof stack.defaultTickRate, 'number');
  assert.equal(typeof stack.buildRuntimeState, 'function');
  assert.equal(typeof stack.tick, 'function');
  assert.equal(typeof stack.renderFrame, 'function');
  assert.equal(typeof stack.isCyclic, 'function');
  assert.equal(stack.isCyclic({}), false, 'the stack never cycles as a whole (v1)');
});

test('a chase runs through a live field', () => {
  const fixtures = makeHueFixtures(5);
  const scene = stackScene([
    { scene: fieldScene('#00FF00', IDS5, 0.5) },                       // bottom: green field
    { scene: chaseScene({ colors: ['#FF0000'], fixtureIds: IDS5, speed: 0.5 }) },  // top: red chase
  ], { fixtureIds: IDS5 });

  const es = stack.buildRuntimeState(scene, fixtures);
  assert.equal(es.layers.length, 2, 'both layers built');

  const t0 = 1000000;
  const r1 = stack.tick(es, t0);   // both due: field paints all, chase head at fx-1

  assert.ok(slotIsColor(r1.frame['fx-1'], '#FF0000'), 'head shows the chase');
  for (const fid of ['fx-2', 'fx-3', 'fx-4', 'fx-5']) {
    assert.ok(slotIsColor(r1.frame[fid], '#00FF00'), `${fid}: the field streams through the absent chase`);
    assert.ok(Math.abs(effective(r1.frame[fid]) - 1) < EPS, `${fid}: field at full`);
  }

  // Past both layers' intervals: the head moves on and the field fills in behind.
  const r2 = stack.tick(es, t0 + 600);
  assert.ok(slotIsColor(r2.frame['fx-2'], '#FF0000'), 'head advanced');
  assert.ok(slotIsColor(r2.frame['fx-1'], '#00FF00'),
    'the light the chase left shows the live field again');
});

test('independent clocks: layers advance on their own speeds', () => {
  const fixtures = makeHueFixtures(5);
  // Slow field (1.0s) under a fast chase (0.2s).
  const scene = stackScene([
    { scene: fieldScene('#00FF00', IDS5, 1.0) },
    { scene: chaseScene({ colors: ['#FF0000'], fixtureIds: IDS5, speed: 0.2 }) },
  ], { fixtureIds: IDS5 });
  const es = stack.buildRuntimeState(scene, fixtures);

  const t0 = 2000000;
  stack.tick(es, t0);                      // both tick once: head fx-1
  // +250ms: chase due again (0.2s), field not (1.0s).
  const r2 = stack.tick(es, t0 + 250);
  assert.ok(slotIsColor(r2.frame['fx-2'], '#FF0000'), 'fast layer advanced (head fx-2)');
  // +450ms: chase due again, field still holding its first tick.
  const r3 = stack.tick(es, t0 + 450);
  assert.ok(slotIsColor(r3.frame['fx-3'], '#FF0000'), 'fast layer advanced again (head fx-3)');
  assert.ok(slotIsColor(r3.frame['fx-1'], '#00FF00'), 'slow layer still present underneath');

  // The field has ticked once, the chase three times; the deadlines show it.
  assert.ok(es.layers[0].nextTickAt === t0 + 1000, 'field next due at +1000ms');
  assert.ok(es.layers[1].nextTickAt === t0 + 600, 'chase stays on its own beat grid');
});

test("per-layer loop: 'once' freezes the layer while the stack runs on", () => {
  const fixtures = makeHueFixtures(3);
  const ids = ['fx-1', 'fx-2', 'fx-3'];
  // A chase that plays once, over a field that keeps running.
  const scene = stackScene([
    { scene: fieldScene('#00FF00', ids, 0.1) },
    { scene: chaseScene({ colors: ['#FF0000'], fixtureIds: ids, speed: 0.1 }), loop: { mode: 'once' } },
  ], { fixtureIds: ids });
  const es = stack.buildRuntimeState(scene, fixtures);

  // With three lights the chase completes a cycle within about four ticks.
  let t = 3000000;
  for (let i = 0; i < 8 && !es.layers[1].done; i++) {
    stack.tick(es, t);
    t += 100;
  }
  assert.equal(es.layers[1].done, true, 'once-layer completed and froze');
  const frozen = JSON.stringify(es.layers[1].lastFrame);

  stack.tick(es, t + 100);
  stack.tick(es, t + 200);
  assert.equal(JSON.stringify(es.layers[1].lastFrame), frozen, 'frozen frame is stable');
});

test('scope: a layer touches only its scoped lights', () => {
  const fixtures = makeHueFixtures(5);
  const scene = stackScene([
    { scene: fieldScene('#00FF00', IDS5, 0.5) },
    // Chase scoped to the middle three only.
    { scene: chaseScene({ colors: ['#FF0000'], fixtureIds: ['fx-2', 'fx-3', 'fx-4'], speed: 0.5 }) },
  ], { fixtureIds: IDS5 });
  const es = stack.buildRuntimeState(scene, fixtures);

  const t0 = 4000000;
  const r1 = stack.tick(es, t0);
  assert.ok(slotIsColor(r1.frame['fx-2'], '#FF0000'), 'scoped head at the scope start');
  assert.ok(slotIsColor(r1.frame['fx-1'], '#00FF00'), 'outside scope: field untouched');
  assert.ok(slotIsColor(r1.frame['fx-5'], '#00FF00'), 'outside scope: field untouched');
});

test('opacity: a see-through top layer tints instead of covering', () => {
  const ids = ['fx-1'];
  const fixtures = makeHueFixtures(1);
  const scene = stackScene([
    { scene: fieldScene('#FF0000', ids, 0.5) },
    { scene: fieldScene('#00FF00', ids, 0.5), opacity: 0.4 },
  ], { fixtureIds: ids });
  const es = stack.buildRuntimeState(scene, fixtures);
  const r = stack.tick(es, 5000000);
  const slot = r.frame['fx-1'];
  const red = color.hexToXY('#FF0000'), green = color.hexToXY('#00FF00');
  const dRed = Math.hypot(slot.x - red.x, slot.y - red.y);
  const dGreen = Math.hypot(slot.x - green.x, slot.y - green.y);
  assert.ok(dRed < dGreen, 'the top layer tints; the bottom layer dominates');
  assert.ok(dGreen > EPS, 'but the top layer is there');
});

test("floor 'black': the stack covers all its lights", () => {
  const fixtures = makeHueFixtures(5);
  // One layer on one light; the stack has five.
  const scene = stackScene([
    { scene: chaseScene({ colors: ['#FF0000'], fixtureIds: ['fx-3'], speed: 0.5 }) },
  ], { fixtureIds: IDS5, floor: 'black' });
  const es = stack.buildRuntimeState(scene, fixtures);
  const r = stack.tick(es, 6000000);
  assert.equal(Object.keys(r.frame).length, 5, 'the result covers all the lights in the stack');
  assert.equal(r.frame['fx-1'].presence, 1, 'an unpainted light is present and dark');
  assert.equal(effective(r.frame['fx-1']), 0, 'that light is dark');
});

test('renderFrame applies child curve shaping into the composite', () => {
  const ids = ['fx-1', 'fx-2', 'fx-3'];
  const fixtures = makeHueFixtures(3);
  // A swell chase over a green field: at the start of a step the head is
  // absent and the field shows; partway through, the head blends in.
  const scene = stackScene([
    { scene: fieldScene('#00FF00', ids, 0.5) },
    { scene: chaseScene({ colors: ['#FF0000'], fixtureIds: ids, curve: 'swell', speed: 1.0 }) },
  ], { fixtureIds: ids });
  const es = stack.buildRuntimeState(scene, fixtures);

  const t0 = 7000000;
  stack.tick(es, t0);   // head at fx-1; the chase's _stepStartedAt is t0

  const f0 = stack.renderFrame(es, t0);
  assert.ok(slotIsColor(f0['fx-1'], '#00FF00'), 'swell t=0: head absent, field shows');

  // t = 0.5: presence 0.25, so both colors show
  const fm = stack.renderFrame(es, t0 + 500);
  const slot = fm['fx-1'];
  const red = color.hexToXY('#FF0000'), green = color.hexToXY('#00FF00');
  const dRed = Math.hypot(slot.x - red.x, slot.y - red.y);
  const dGreen = Math.hypot(slot.x - green.x, slot.y - green.y);
  assert.ok(dRed > EPS && dGreen > EPS, 'mid-swell: both contribute');

  const f1 = stack.renderFrame(es, t0 + 1000);
  assert.ok(slotIsColor(f1['fx-1'], '#FF0000'), 'swell t=1: head fully present');
});

test('unknown child engines and empty layer lists degrade gracefully', () => {
  const fixtures = makeHueFixtures(2);
  const ids = ['fx-1', 'fx-2'];
  const scene = stackScene([
    { scene: { engine: 'plaid', effectParameters: {}, fixtures: [{ id: 'fx-1' }] } },
    { scene: fieldScene('#00FF00', ids, 0.5) },
  ], { fixtureIds: ids });
  const es = stack.buildRuntimeState(scene, fixtures);
  assert.equal(es.layers.length, 1, 'unknown engine skipped, valid layer kept');

  const empty = stack.buildRuntimeState(stackScene([], { fixtureIds: ids }), fixtures);
  const r = stack.tick(empty, 8000000);
  assert.equal(Object.keys(r.frame).length, 2, 'empty stack still covers its lights (black floor)');
  assert.equal(effective(r.frame['fx-1']), 0, 'empty stack over black is darkness');
});

test('nested stacks are refused, with a warning', () => {
  const fixtures = makeHueFixtures(1);
  const inner = stackScene([], { fixtureIds: ['fx-1'] });
  const outer = stackScene([{ scene: inner }], { fixtureIds: ['fx-1'] });
  const es = stack.buildRuntimeState(outer, fixtures);
  assert.equal(es.layers.length, 0, 'nested stack layer skipped');
});

test('reveal: a spark chase as a mask over a live field', () => {
  const fixtures = makeHueFixtures(5);
  const scene = stackScene([
    { scene: fieldScene('#00FF00', IDS5, 0.5) },
    { scene: chaseScene({ colors: ['#FF0000'], fixtureIds: IDS5, speed: 0.5 }),
      paint: 'reveal' },
  ], { fixtureIds: IDS5 });
  const es = stack.buildRuntimeState(scene, fixtures);
  const r1 = stack.tick(es, 9000000);
  // Where the head is, the field shows (green), not the chase's red.
  assert.ok(slotIsColor(r1.frame['fx-1'], '#00FF00'), 'the mask shows the field, not its own color');
  assert.ok(Math.abs(effective(r1.frame['fx-1']) - 1) < EPS, 'revealed at full');
  for (const fid of ['fx-2', 'fx-3', 'fx-4', 'fx-5']) {
    assert.equal(effective(r1.frame[fid]), 0, `${fid}: outside the beam — dark`);
  }
  // The head moves on and the light it left goes dark again.
  const r2 = stack.tick(es, 9000600);
  assert.ok(slotIsColor(r2.frame['fx-2'], '#00FF00'), 'beam moved to fx-2');
  assert.equal(effective(r2.frame['fx-1']), 0, 'fx-1 dark again: spark uncovers only where it is');
});