// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tests for the compositor, with layer frames built by hand: covering and
// showing through, partial presence, opacity, floors, nesting, and masks.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const compositor = require('../src/engines/compositor');
const color = require('../src/color');

const EPS = 1e-9;

function lit(hex, brightness = 1, presence = 1) {
  const xy = color.hexToXY(hex);
  return { x: xy.x, y: xy.y, brightness, presence };
}
const CLEAR = () => ({ x: 0.3127, y: 0.3290, brightness: 0, presence: 0 });
const OFF   = () => ({ x: 0.3127, y: 0.3290, brightness: 0, presence: 1 });

function slotIsColor(slot, hex) {
  const xy = color.hexToXY(hex);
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

function close(a, b, eps = EPS) { return Math.abs(a - b) < eps; }

test('compositor exposes the expected API surface', () => {
  assert.equal(typeof compositor.compose, 'function');
});

test('unknown floor throws loudly', () => {
  assert.throws(() => compositor.compose([], { floor: 'plaid' }), /unknown floor/);
});

// One layer over black must send exactly what the engine alone would.

test('parity: one full-presence layer over black === the layer itself', () => {
  const frame = { 'fx-1': lit('#FF0000'), 'fx-2': lit('#0000FF', 0.6) };
  const out = compositor.compose([{ frame }], { floor: 'black' });
  assert.ok(slotIsColor(out['fx-1'], '#FF0000'));
  assert.equal(out['fx-1'].brightness, 1);
  assert.ok(slotIsColor(out['fx-2'], '#0000FF'));
  assert.ok(close(out['fx-2'].brightness, 0.6), 'brightness passes through');
  // Over a black floor presence is 1, so multiplying by it changes nothing.
  assert.equal(out['fx-1'].presence, 1);
  assert.ok(close(effective(out['fx-2']), 0.6), 'value sent matches the engine alone');
});

test('parity: partial presence over black gives brightness × presence (comet tail alone)', () => {
  const frame = { 'fx-1': lit('#0000FF', 1, 2 / 3) };
  const out = compositor.compose([{ frame }], { floor: 'black' });
  assert.ok(close(effective(out['fx-1']), 2 / 3), 'tail sent as 1 × 2/3, as the engine alone');
  assert.ok(slotIsColor(out['fx-1'], '#0000FF'), 'tail color unchanged');
});

test('covering: a full-presence layer hides the layer below', () => {
  const wash  = { 'fx-1': lit('#00FF00'), 'fx-2': lit('#00FF00') };
  const paint = { 'fx-1': lit('#FF0000') };   // scoped: only touches fx-1
  const out = compositor.compose([{ frame: wash }, { frame: paint }]);
  assert.ok(slotIsColor(out['fx-1'], '#FF0000'), 'top layer wins where present');
  assert.ok(slotIsColor(out['fx-2'], '#00FF00'), 'below shows where top is absent (scope)');
});

test('showing through: the chase runs through the wash (absent slots and missing keys show below)', () => {
  // A wash below, a chase above with its head at fx-3. The chase sends absent
  // slots for its unlit lights, and a light missing from its frame must count
  // the same.
  const wash = {};
  for (let i = 1; i <= 5; i++) wash[`fx-${i}`] = lit('#00FF00', 0.8);
  const chase = {
    'fx-1': CLEAR(), 'fx-2': CLEAR(),
    'fx-3': lit('#FF0000'),
    'fx-4': CLEAR(),
    // fx-5 left out on purpose
  };
  const out = compositor.compose([{ frame: wash }, { frame: chase }]);
  assert.ok(slotIsColor(out['fx-3'], '#FF0000'), 'head shows chase color');
  for (const fid of ['fx-1', 'fx-2', 'fx-4', 'fx-5']) {
    assert.ok(slotIsColor(out[fid], '#00FF00'), `${fid}: wash shows through the absent chase`);
    assert.ok(close(out[fid].brightness, 0.8), `${fid}: wash brightness untouched`);
  }
});

test('off vs absent: dark paint covers, absence shows below', () => {
  const wash = { 'fx-1': lit('#00FF00'), 'fx-2': lit('#00FF00') };
  const blink = { 'fx-1': OFF(), 'fx-2': CLEAR() };
  const out = compositor.compose([{ frame: wash }, { frame: blink }]);
  assert.equal(effective(out['fx-1']), 0, 'Off paints darkness OVER the wash');
  assert.ok(slotIsColor(out['fx-2'], '#00FF00'), 'absent shows the wash');
  assert.ok(close(out['fx-2'].brightness, 1), 'revealed wash at full brightness');
});

test('blend: comet tail at presence 2/3 mixes with the wash below, in OKLCh', () => {
  const wash  = { 'fx-1': lit('#00FF00', 0.6) };
  const tail  = { 'fx-1': lit('#0000FF', 1, 2 / 3) };
  const out = compositor.compose([{ frame: wash }, { frame: tail }]);
  const slot = out['fx-1'];
  // bP = (2/3)(1) + (1/3)(0.6), and p = 1 over black.
  assert.ok(close(slot.brightness, (2 / 3) + (1 / 3) * 0.6), 'brightness blends');
  // Color: the OKLCh blend at t = wBelow / (wTop + wBelow). It may leave
  // the straight line between the two xy points; that is the intent.
  const wTop = 2 / 3, wBelow = (1 / 3) * 0.6;
  const expected = color.oklchToXY(color.lerpOklch(
    color.xyToOklch(color.hexToXY('#0000FF')),
    color.xyToOklch(color.hexToXY('#00FF00')),
    wBelow / (wTop + wBelow)));
  assert.ok(close(slot.x, expected.x, 1e-12) && close(slot.y, expected.y, 1e-12),
    'color is exactly the OKLCh blend at these weights');
  // In plainer terms: a hue between blue and green, nearer the heavier tail.
  const h = color.xyToOklch(slot).h;
  const hBlue = color.xyToOklch(color.hexToXY('#0000FF')).h;   // ≈264°
  const hGreen = color.xyToOklch(color.hexToXY('#00FF00')).h;  // ≈142°
  assert.ok(h > hGreen && h < hBlue, 'hue sits on the shorter arc between the endpoints');
  assert.ok(Math.abs(h - hBlue) < Math.abs(h - hGreen),
    'mix leans toward the heavier (tail) contributor');
});

test('opacity: a 40% wash on top tints the chase instead of covering it', () => {
  const chase = { 'fx-1': lit('#FF0000') };
  const wash  = { 'fx-1': lit('#00FF00') };
  const out = compositor.compose([
    { frame: chase },
    { frame: wash, opacity: 0.4 },
  ]);
  const slot = out['fx-1'];
  // bP = 0.4 + 0.6 = 1. The color leans toward the heavier chase below.
  assert.ok(close(slot.brightness, 1));
  const red = color.hexToXY('#FF0000'), green = color.hexToXY('#00FF00');
  const expected = color.oklchToXY(color.lerpOklch(
    color.xyToOklch(green), color.xyToOklch(red), 0.6 / (0.4 + 0.6)));
  assert.ok(close(slot.x, expected.x, 1e-12) && close(slot.y, expected.y, 1e-12),
    'color is exactly the OKLCh blend');
  const dRed = Math.hypot(slot.x - red.x, slot.y - red.y);
  const dGreen = Math.hypot(slot.x - green.x, slot.y - green.y);
  assert.ok(dRed < dGreen, 'the wash tints; the chase still dominates');
});

// Why OKLCh, and where it must not apply

test('vivid midpoint: a 50/50 red/blue mix stays saturated, not grayed', () => {
  // Red below, blue at opacity 0.5. Mixing on the straight xy line gives a
  // grayish magenta; the OKLCh blend must be clearly more saturated.
  const below = { 'fx-1': lit('#FF0000') };
  const glaze = { 'fx-1': lit('#0000FF') };
  const out = compositor.compose([{ frame: below }, { frame: glaze, opacity: 0.5 }]);
  const red = color.hexToXY('#FF0000'), blue = color.hexToXY('#0000FF');
  const oldMid = { x: (red.x + blue.x) / 2, y: (red.y + blue.y) / 2 };   // straight-line mix
  const oldC = color.xyToOklch(oldMid).C;                                // ≈ 0.455
  const newC = color.xyToOklch(out['fx-1']).C;                           // ≈ 0.601
  assert.ok(newC > oldC + 0.05,
    `midpoint chroma ${newC.toFixed(4)} must exceed the straight-line mix ${oldC.toFixed(4)}`);
});

test('one-sided blends keep the color exact', () => {
  // Nothing lit below (a black floor, a fade to dark): the layer's xy passes
  // through exactly, at any opacity. A fade through black must not shift the
  // hue, nor pick up the ~1e-8 error of a trip through OKLCh.
  const amber = color.hexToXY('#FF8800');
  for (const op of [1, 0.6, 0.2, 0.05]) {
    const out = compositor.compose(
      [{ frame: { 'fx-1': lit('#FF8800', 0.9) }, opacity: op }], { floor: 'black' });
    assert.equal(out['fx-1'].x, amber.x, `opacity ${op}: x byte-exact`);
    assert.equal(out['fx-1'].y, amber.y, `opacity ${op}: y byte-exact`);
  }
  // Nothing lit on top (a dark, partly present layer): the wash's xy passes through exactly.
  const green = color.hexToXY('#00FF00');
  const out2 = compositor.compose([
    { frame: { 'fx-1': lit('#00FF00') } },
    { frame: { 'fx-1': { x: 0.5, y: 0.3, brightness: 0, presence: 0.5 } } },
  ]);
  assert.equal(out2['fx-1'].x, green.x, 'dark-over-lit: the below xy byte-exact');
  assert.equal(out2['fx-1'].y, green.y, 'dark-over-lit: the below xy byte-exact');
  // Everything dark: off keeps its white xy exactly.
  const off = compositor.compose([{ frame: { 'fx-1': OFF() } }], { floor: 'black' });
  assert.equal(off['fx-1'].x, 0.3127, 'off keeps its white xy');
  assert.equal(off['fx-1'].y, 0.3290, 'off keeps its white xy');
});

test('opacity 0 mutes a layer entirely', () => {
  const wash  = { 'fx-1': lit('#00FF00') };
  const paint = { 'fx-1': lit('#FF0000') };
  const out = compositor.compose([
    { frame: wash },
    { frame: paint, opacity: 0 },
  ]);
  assert.ok(slotIsColor(out['fx-1'], '#00FF00'), 'muted layer contributes nothing');
});

test("floor 'black' covers every light listed", () => {
  const chase = { 'fx-1': lit('#FF0000') };
  const out = compositor.compose([{ frame: chase }], {
    floor: 'black',
    fixtureIds: ['fx-1', 'fx-2', 'fx-3'],
  });
  assert.equal(out['fx-2'].presence, 1, 'an unpainted light is present and dark');
  assert.equal(out['fx-2'].brightness, 0);
  assert.equal(effective(out['fx-3']), 0);
});

test("floor 'clear' leaves unpainted lights absent", () => {
  const chase = { 'fx-1': lit('#FF0000') };
  const out = compositor.compose([{ frame: chase }], {
    floor: 'clear',
    fixtureIds: ['fx-1', 'fx-2'],
  });
  assert.equal(out['fx-2'].presence, 0, 'an unpainted light stays absent');
  assert.equal(out['fx-2'].brightness, 0);
});

test("floor 'clear' un-premultiplies, so presence is applied once downstream", () => {
  // The result must be { brightness: 1, presence: 0.5 }, not { 0.5, 0.5 },
  // or brightness times presence later would give 0.25 instead of 0.5.
  const frame = { 'fx-1': lit('#FF0000', 1, 0.5) };
  const out = compositor.compose([{ frame }], { floor: 'clear' });
  assert.ok(close(out['fx-1'].brightness, 1), 'straight brightness restored');
  assert.ok(close(out['fx-1'].presence, 0.5), 'presence carried to the outer stack');
  assert.ok(close(effective(out['fx-1']), 0.5), 'value sent correct, counted once');
});

test('associativity: composing a precomposed stack equals composing flat', () => {
  // compose([A, B, C]) must equal compose([compose([A, B] over clear), C]):
  // what lets a whole stack be one layer of another.
  const A = { 'fx-1': lit('#FF0000', 0.9), 'fx-2': lit('#FF0000', 0.9) };
  const B = { 'fx-1': lit('#00FF00', 1, 0.5) };                    // partly present
  const C = { 'fx-2': lit('#0000FF', 1, 0.7) };                    // partial elsewhere

  const flat = compositor.compose(
    [{ frame: A }, { frame: B }, { frame: C }],
    { floor: 'black', fixtureIds: ['fx-1', 'fx-2'] });

  const inner = compositor.compose(
    [{ frame: A }, { frame: B }],
    { floor: 'clear', fixtureIds: ['fx-1', 'fx-2'] });
  const nested = compositor.compose(
    [{ frame: inner }, { frame: C }],
    { floor: 'black', fixtureIds: ['fx-1', 'fx-2'] });

  for (const fid of ['fx-1', 'fx-2']) {
    assert.ok(close(effective(nested[fid]), effective(flat[fid]), 1e-9),
      `${fid}: nested wire brightness equals flat`);
    assert.ok(close(nested[fid].x, flat[fid].x, 1e-9), `${fid}: nested x equals flat`);
    assert.ok(close(nested[fid].y, flat[fid].y, 1e-9), `${fid}: nested y equals flat`);
  }
});

test('order: wash over chase buries the chase; chase over wash shows it', () => {
  const wash  = { 'fx-1': lit('#00FF00') };
  const chase = { 'fx-1': lit('#FF0000') };
  const rideOut = compositor.compose([{ frame: wash }, { frame: chase }]);
  const buried  = compositor.compose([{ frame: chase }, { frame: wash }]);
  assert.ok(slotIsColor(rideOut['fx-1'], '#FF0000'), 'chase on top shows');
  assert.ok(slotIsColor(buried['fx-1'], '#00FF00'), 'wash on top buries the chase');
});

test('empty stack over black → dark; over clear → absent', () => {
  const black = compositor.compose([], { floor: 'black', fixtureIds: ['fx-1'] });
  assert.equal(black['fx-1'].brightness, 0);
  assert.equal(black['fx-1'].presence, 1);
  const clear = compositor.compose([], { floor: 'clear', fixtureIds: ['fx-1'] });
  assert.equal(clear['fx-1'].presence, 0);
});

test('no light list: composes over every light any layer mentions', () => {
  const a = { 'fx-1': lit('#FF0000') };
  const b = { 'fx-2': lit('#0000FF') };
  const out = compositor.compose([{ frame: a }, { frame: b }]);
  assert.ok(out['fx-1'] && out['fx-2'], 'both lights present in the result');
  assert.equal(Object.keys(out).length, 2);
});

test('inputs are never mutated', () => {
  const slot = lit('#FF0000', 0.7, 0.5);
  const frame = { 'fx-1': slot };
  compositor.compose([{ frame }, { frame: { 'fx-1': lit('#00FF00') } }]);
  assert.equal(slot.brightness, 0.7);
  assert.equal(slot.presence, 0.5);
});

test('legacy slots without a presence field default to presence 1', () => {
  const legacy = { 'fx-1': { x: 0.4, y: 0.4, brightness: 0.6 } };
  const wash   = { 'fx-1': lit('#00FF00') };
  const out = compositor.compose([{ frame: wash }, { frame: legacy }]);
  assert.ok(close(out['fx-1'].brightness, 0.6), 'legacy slot occludes at full presence');
  assert.ok(close(out['fx-1'].x, 0.4), 'legacy chromaticity wins on top');
});

// Masks (paint: 'reveal')

test('mask: a sweep mask uncovers the live wash', () => {
  // A wash under every light; a sweep mask above that has covered fx-1 to
  // fx-3 so far and not yet reached fx-4 or fx-5.
  const wash = {};
  for (let i = 1; i <= 5; i++) wash[`fx-${i}`] = lit('#00FF00', 0.8);
  const mask = {
    'fx-1': { x: 0.3127, y: 0.3290, brightness: 1, presence: 1 },
    'fx-2': { x: 0.3127, y: 0.3290, brightness: 1, presence: 1 },
    'fx-3': { x: 0.3127, y: 0.3290, brightness: 1, presence: 0.5 },  // the head's falloff
    'fx-4': CLEAR(),
    'fx-5': CLEAR(),
  };
  const out = compositor.compose([
    { frame: wash },
    { frame: mask, paint: 'reveal' },
  ]);
  assert.ok(slotIsColor(out['fx-1'], '#00FF00'), 'uncovered lights show the wash color, not the mask');
  assert.ok(close(effective(out['fx-1']), 0.8), 'uncovered wash at its own brightness');
  assert.ok(close(effective(out['fx-3']), 0.8 * 0.5), 'the edge of the head half-uncovers');
  assert.equal(effective(out['fx-4']), 0, 'ahead of the sweep: dark');
  assert.equal(effective(out['fx-5']), 0, 'ahead of the sweep: dark');
});

test('mask scope: lights outside the mask frame pass through untouched', () => {
  const wash = { 'fx-1': lit('#00FF00'), 'fx-2': lit('#00FF00') };
  const mask = { 'fx-1': CLEAR() };   // scoped to fx-1 only; hides it
  const out = compositor.compose([
    { frame: wash },
    { frame: mask, paint: 'reveal' },
  ]);
  assert.equal(effective(out['fx-1']), 0, 'in-scope absence hides');
  assert.ok(close(effective(out['fx-2']), 1), 'a light outside the mask is untouched');
});

test('mask opacity is mask strength: 0 = no effect, partial = soft mask', () => {
  const wash = { 'fx-1': lit('#00FF00') };
  const hide = { 'fx-1': CLEAR() };
  const inert = compositor.compose([
    { frame: wash }, { frame: hide, paint: 'reveal', opacity: 0 }]);
  assert.ok(close(effective(inert['fx-1']), 1), 'opacity 0: mask does nothing');
  const soft = compositor.compose([
    { frame: wash }, { frame: hide, paint: 'reveal', opacity: 0.5 }]);
  assert.ok(close(effective(soft['fx-1']), 0.5), 'opacity 0.5: absent-mask region half-hidden');
  const full = compositor.compose([
    { frame: wash }, { frame: hide, paint: 'reveal', opacity: 1 }]);
  assert.equal(effective(full['fx-1']), 0, 'opacity 1: full mask');
});

test('mask associativity: a mask inside a precomposed stack equals flat', () => {
  const A = { 'fx-1': lit('#FF0000', 0.9) };
  const M = { 'fx-1': lit('#FFFFFF', 1, 0.6) };   // mask at presence 0.6
  const C = { 'fx-1': lit('#0000FF', 1, 0.3) };
  const flat = compositor.compose(
    [{ frame: A }, { frame: M, paint: 'reveal' }, { frame: C }],
    { floor: 'black', fixtureIds: ['fx-1'] });
  const inner = compositor.compose(
    [{ frame: A }, { frame: M, paint: 'reveal' }],
    { floor: 'clear', fixtureIds: ['fx-1'] });
  const nested = compositor.compose(
    [{ frame: inner }, { frame: C }],
    { floor: 'black', fixtureIds: ['fx-1'] });
  assert.ok(close(effective(nested['fx-1']), effective(flat['fx-1']), 1e-9), 'brightness sent equal');
  assert.ok(close(nested['fx-1'].x, flat['fx-1'].x, 1e-9), 'color equal');
});

test('brightness masks: a brightness-driven mask follows the wave', () => {
  const wash = { 'fx-1': lit('#00FF00'), 'fx-2': lit('#00FF00'), 'fx-3': lit('#00FF00') };
  // An oscillate-style mask: full presence everywhere, wave on brightness.
  const tide = {
    'fx-1': lit('#FFFFFF', 1.0),    // crest
    'fx-2': lit('#FFFFFF', 0.4),    // mid
    'fx-3': lit('#FFFFFF', 0.0),    // trough
  };
  // Driven by presence, which is 1 everywhere: the mask does nothing.
  const flat = compositor.compose([
    { frame: wash }, { frame: tide, paint: 'reveal' }]);
  assert.ok(close(effective(flat['fx-3']), 1), 'presence-source: waves on brightness do nothing');
  // Driven by brightness: the wave is the mask.
  const luma = compositor.compose([
    { frame: wash }, { frame: tide, paint: 'reveal', maskSource: 'brightness' }]);
  assert.ok(close(effective(luma['fx-1']), 1.0), 'crest fully reveals');
  assert.ok(close(effective(luma['fx-2']), 0.4), 'mid-wave partially reveals');
  assert.equal(effective(luma['fx-3']), 0, 'trough hides');
  assert.ok(slotIsColor(luma['fx-2'], '#00FF00'), 'revealed color is the wash, not the matte');
});

test('brightness masks: a comet tail masks by brightness × presence', () => {
  const wash = { 'fx-1': lit('#00FF00') };
  // Like a comet tail: brightness 1, presence 0.5.
  const tail = { 'fx-1': lit('#FFFFFF', 1, 0.5) };
  const luma = compositor.compose([
    { frame: wash }, { frame: tail, paint: 'reveal', maskSource: 'brightness' }]);
  assert.ok(close(effective(luma['fx-1']), 0.5), 'the mask uses brightness times presence');
});

test('brightness masks: opacity sets their strength the same way', () => {
  const wash = { 'fx-1': lit('#00FF00') };
  const dark = { 'fx-1': lit('#FFFFFF', 0) };   // luma 0 → full hide at strength 1
  const soft = compositor.compose([
    { frame: wash }, { frame: dark, paint: 'reveal', maskSource: 'brightness', opacity: 0.5 }]);
  assert.ok(close(effective(soft['fx-1']), 0.5), 'half-strength luma mask half-hides');
  const inert = compositor.compose([
    { frame: wash }, { frame: dark, paint: 'reveal', maskSource: 'brightness', opacity: 0 }]);
  assert.ok(close(effective(inert['fx-1']), 1), 'strength 0: the brightness mask does nothing');
});