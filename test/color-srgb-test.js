// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tests for xyBriToSrgb, the screen-only conversion.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const color = require('../src/color');

// Linear sRGB to XYZ, the standard D65 matrix, written out here so the tests
// don't lean on the module's own copy.
const SRGB_TO_XYZ = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.0721750],
  [0.0193339, 0.1191920, 0.9503041],
];

function decode(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearOf(rgb) {
  return [decode(rgb.r), decode(rgb.g), decode(rgb.b)];
}

function xyOfLinear([r, g, b]) {
  const M = SRGB_TO_XYZ;
  const X = M[0][0] * r + M[0][1] * g + M[0][2] * b;
  const Y = M[1][0] * r + M[1][1] * g + M[1][2] * b;
  const Z = M[2][0] * r + M[2][1] * g + M[2][2] * b;
  return { x: X / (X + Y + Z), y: Y / (X + Y + Z) };
}

function inRange(rgb) {
  return [rgb.r, rgb.g, rgb.b].every(c => Number.isFinite(c) && c >= 0 && c <= 1);
}

function hueDiff(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

test('D65 white gives equal channels at full brightness', () => {
  const white = xyOfLinear([1, 1, 1]);   // the matrix's own white point
  const rgb = color.xyBriToSrgb(white.x, white.y, 1);
  for (const c of [rgb.r, rgb.g, rgb.b]) assert.ok(Math.abs(c - 1) < 1e-6, `channel ${c}`);

  // The rounded D65 coordinates come within 2e-4.
  const d65 = color.xyBriToSrgb(0.3127, 0.3290, 1);
  assert.ok(Math.abs(d65.r - d65.b) < 2e-4 && Math.abs(d65.g - d65.b) < 2e-4);
});

test('the sRGB primaries come back as pure red, green and blue', () => {
  const cases = [
    [[1, 0, 0], 'r'],
    [[0, 1, 0], 'g'],
    [[0, 0, 1], 'b'],
  ];
  for (const [lin, channel] of cases) {
    const xy = xyOfLinear(lin);
    const rgb = color.xyBriToSrgb(xy.x, xy.y, 1);
    for (const k of ['r', 'g', 'b']) {
      const want = (k === channel) ? 1 : 0;
      assert.ok(Math.abs(rgb[k] - want) < 1e-5, `${channel} primary, ${k} = ${rgb[k]}`);
    }
  }
});

test('hexToXY then xyBriToSrgb keeps the channel proportions of the hex', () => {
  for (const hex of ['#f5c57a', '#e8694a', '#a78be8', '#336699', '#ff0000', '#20c020']) {
    const v = parseInt(hex.slice(1), 16);
    const orig = [decode(((v >> 16) & 255) / 255), decode(((v >> 8) & 255) / 255), decode((v & 255) / 255)];
    const xy = color.hexToXY(hex);
    const got = linearOf(color.xyBriToSrgb(xy.x, xy.y, 1));
    const om = Math.max(...orig), gm = Math.max(...got);
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(orig[i] / om - got[i] / gm) < 1e-6,
        `${hex} channel ${i}: ${orig[i] / om} vs ${got[i] / gm}`);
    }
  }
});

test('brightness follows the wire curve, and 0 is black', () => {
  for (const b of [0.1, 0.25, 0.5, 0.9]) {
    const lin = linearOf(color.xyBriToSrgb(0.3127, 0.3290, b));
    const want = color.brightnessToWire(b);
    assert.ok(Math.abs(Math.max(...lin) - want) < 1e-6, `brightness ${b}`);
  }
  assert.deepEqual(color.xyBriToSrgb(0.4, 0.4, 0), { r: 0, g: 0, b: 0 });
  assert.deepEqual(color.xyBriToSrgb(0.4, 0, 1), { r: 0, g: 0, b: 0 });
});

test('colors outside sRGB land on its edge with their OKLCh hue kept', () => {
  // The corners of the lights' gamut, all beyond sRGB, and one far-out point.
  const outside = [
    { x: 0.6915, y: 0.3083 },
    { x: 0.1700, y: 0.7000 },
    { x: 0.1532, y: 0.0475 },
    { x: 0.0800, y: 0.8000 },
  ];
  for (const xy of outside) {
    const rgb = color.xyBriToSrgb(xy.x, xy.y, 1);
    assert.ok(inRange(rgb), `in range for ${xy.x}, ${xy.y}`);
    const lin = linearOf(rgb);
    assert.ok(Math.min(...lin) < 1e-6, 'on the edge: one channel at 0');
    const want = color.xyToOklch(xy);
    const got = color.xyToOklch(xyOfLinear(lin));
    assert.ok(hueDiff(want.h, got.h) < 0.5, `hue ${want.h} vs ${got.h}`);
    assert.ok(got.C < want.C, 'chroma reduced');
  }
});

test('never returns NaN or values outside 0..1', () => {
  for (let x = 0; x <= 0.8; x += 0.05) {
    for (let y = 0.01; y <= 0.85; y += 0.05) {
      if (x + y > 1) continue;
      assert.ok(inRange(color.xyBriToSrgb(x, y, 0.7)), `${x}, ${y}`);
    }
  }
});
