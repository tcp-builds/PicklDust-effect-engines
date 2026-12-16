// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Oscillate engine: one color whose brightness rises and falls in a repeating
// wave, all lights together or staggered along them.
// Patches: breathe, swell, tide.

'use strict';

// One tick is one whole wave, so `speed` (seconds per tick) is the wave's
// period, and every tick after the first is a cycle boundary. The motion
// happens in renderFrame, timed from _cycleStartedAt, which the loop re-stamps
// at each boundary. Each light moves between a shared low (min) and its own
// peak (no higher than max). min, max and a light's peak are percentages,
// 0 to 100, unlike brightness elsewhere.

const color = require('../color');

// Defaults for fields the scene leaves out. min and max are percentages.
const PATCHES = {
  breathe: { label: 'Breathe', curve: 'sine',     period: 6.0, stagger: 0,  min: 50, max: 100, cyclic: true },
  swell:   { label: 'Swell',   curve: 'slowFast', period: 4.5, stagger: 0,  min: 20, max: 100, cyclic: true },
  tide:    { label: 'Tide',    curve: 'sine',     period: 4.0, stagger: 40, min: 30, max: 100, cyclic: true },
};

// Brightness multiplier (0 to 1) at phase t, where 0 and 1 are both the low
// point. t is wrapped, not clamped: it is a repeating phase, and stagger
// pushes it past 1. (Wash's curve clamps instead, because its input is a
// fraction of one segment.) Clamping here would hold every light at the low
// point after the first cycle. Every curve but snap is 0 at both ends, so
// the wrap causes no jump; snap's jump is its nature.
function oscillateCurve(t, shape) {
  t = ((t % 1) + 1) % 1;
  if (shape === 'sine') {
    return (1 - Math.cos(t * 2 * Math.PI)) / 2;
  }
  if (shape === 'linear') {
    // Triangle wave
    return t < 0.5 ? t * 2 : (1 - t) * 2;
  }
  if (shape === 'snap') {
    // Square wave: low for the first half, high for the second
    return t < 0.5 ? 0 : 1;
  }
  if (shape === 'fastSlow') {
    // Quick rise to a peak at 15%, then a long linear fall
    const peakAt = 0.15;
    if (t < peakAt) return t / peakAt;
    return 1 - (t - peakAt) / (1 - peakAt);
  }
  if (shape === 'slowFast') {
    // Long rise to a peak at 85%, then a quick fall
    const peakAt = 0.85;
    if (t < peakAt) return t / peakAt;
    return 1 - (t - peakAt) / (1 - peakAt);
  }
  return 0;
}

// Scene: effectParameters { patch, curve, period, speed, stagger, min, max,
// color }, fixtures [{ id, peak? }]. Stagger follows the order of the lights.
// `period` (seconds per wave) wins over `speed`. The loop ticks on `speed`,
// so set both to the same value.
function buildRuntimeState(scene, hueFixtures) {
  const ep = scene.effectParameters || {};
  const patchName = PATCHES[ep.patch] ? ep.patch : 'breathe';
  const patch = PATCHES[patchName];

  const curve = (typeof ep.curve === 'string') ? ep.curve : patch.curve;

  const rawPeriod = (typeof ep.period === 'number') ? ep.period
                  : (typeof ep.speed === 'number')  ? ep.speed
                  : null;
  const period = (rawPeriod != null && rawPeriod > 0) ? rawPeriod : patch.period;

  const stagger = (typeof ep.stagger === 'number') ? ep.stagger : patch.stagger;
  // Percentages in, fractions out.
  const minPct = (typeof ep.min === 'number') ? ep.min : patch.min;
  const maxPct = (typeof ep.max === 'number') ? ep.max : patch.max;
  const globalMin = Math.max(0, Math.min(1, minPct / 100));
  let   globalMax = Math.max(0, Math.min(1, maxPct / 100));
  if (globalMax < globalMin) globalMax = globalMin;

  // The color may be an { x, y } object or a hex string. Either way it is
  // stored as xy once, so no frame converts it again.
  const rawColor = ep.color;
  let colorXY;
  if (rawColor && typeof rawColor === 'object' && rawColor.x != null && rawColor.y != null) {
    colorXY = { x: rawColor.x, y: rawColor.y };
  } else if (typeof rawColor === 'string') {
    colorXY = color.hexToXY(rawColor) || { x: 0.45, y: 0.41 };   // warm white fallback
  } else {
    colorXY = color.hexToXY('#f5c57a');   // engine default
  }

  const fixtureIds = hueFixtures.map(f => f.id);

  // A light's own peak is a percentage on its entry in scene.fixtures; lights
  // without one use max. It is clamped to min..max when drawn.
  const peakByFixture = {};
  (scene.fixtures || []).forEach(f => {
    if (!f || !f.id) return;
    if (typeof f.peak === 'number') {
      peakByFixture[f.id] = Math.max(0, Math.min(1, f.peak / 100));
    }
  });
  fixtureIds.forEach(fid => {
    if (peakByFixture[fid] == null) peakByFixture[fid] = globalMax;
  });

  return {
    patchName,
    patch,
    curve,
    period,             // seconds per wave
    speed: period,      // the same value, under the name the other engines use
    stagger,            // 0..100 (0 = unison, 100 = full-period spread)
    globalMin,
    globalMax,
    colorXY,
    fixtureIds,
    peakByFixture,

    cycleNum: -1,   // the first tick (to 0) starts the wave; it is not a boundary
  };
}

// One tick is one wave. The frame (every light at the low point) is only a
// fallback in case renderFrame fails. cycleBoundary and cycleComplete are
// the same here and fire on every tick after the first.
function tick(engineState) {
  const { fixtureIds, colorXY, globalMin } = engineState;
  const n = fixtureIds.length;
  if (!n) {
    return { frame: {}, cycleBoundary: false, cycleComplete: false, cycleProgress: null };
  }

  const before = engineState.cycleNum;
  engineState.cycleNum = before + 1;

  const boundary = (before >= 0);

  const trough = { x: colorXY.x, y: colorXY.y, brightness: globalMin };
  const frame = {};
  for (const fid of fixtureIds) frame[fid] = trough;

  // At a tick a cycle has just ended (1), or, on the first tick, not begun
  // (0). Within a wave, progress follows renderFrame's time.
  const cycleProgress = boundary ? 1 : 0;

  return {
    frame,
    cycleBoundary: boundary,
    cycleComplete: boundary,
    cycleProgress,
  };
}

// The wave at `nowMs`, for every light:
//   phase      = (now - _cycleStartedAt) / period, plus the light's stagger
//                offset, (stagger / 100) * (index / n)
//   brightness = min + (peak - min) * curve(phase), peak clamped to min..max
function renderFrame(engineState, nowMs) {
  if (!engineState) return null;
  const { fixtureIds, curve, period, stagger, colorXY,
          globalMin, globalMax, peakByFixture } = engineState;
  const n = fixtureIds.length;
  if (!n) return null;

  // Without a stamp, draw the low point rather than throw.
  const cycleStartedAt = engineState._cycleStartedAt;
  let baseT = 0;
  if (cycleStartedAt != null && period > 0) {
    baseT = (nowMs - cycleStartedAt) / (period * 1000);
    // Not clamped: a late tick can push this past 1, and the curve's wrap
    // carries the wave on instead of freezing it.
  }

  const staggerFrac = (stagger || 0) / 100;
  const frame = {};
  fixtureIds.forEach((fid, idx) => {
    const offset = staggerFrac * (idx / Math.max(1, n));
    const t = baseT + offset;
    const c = oscillateCurve(t, curve);

    const storedPeak = (peakByFixture[fid] != null) ? peakByFixture[fid] : globalMax;
    const effectivePeak = Math.max(globalMin, Math.min(globalMax, storedPeak));
    const brightness = globalMin + (effectivePeak - globalMin) * c;

    // Color stays fixed and only brightness moves; dimming by darkening the
    // color instead would flicker near black.
    frame[fid] = { x: colorXY.x, y: colorXY.y, brightness };
  });
  return frame;
}

// Frames for ending the effect, one per tick: a fade to black in four steps
// from the wave at its start (the low point, unless stagger spreads the
// lights), then a dark frame. One dark frame if there is nothing to fade.
function buildClearFrames(engineState) {
  const { fixtureIds, colorXY } = engineState;
  const n = fixtureIds.length;
  if (!n) return [];

  // Off keeps the engine's color at brightness 0, so the xy stays valid.
  const off = { x: colorXY.x, y: colorXY.y, brightness: 0 };
  const darkFrame = () => {
    const f = {};
    for (const fid of fixtureIds) f[fid] = off;
    return f;
  };

  // Rendering at the cycle's own start gives the wave at its start, a safe
  // frame to fade from.
  let current = null;
  try {
    const nowRef = engineState._cycleStartedAt || Date.now();
    current = renderFrame(engineState, nowRef);
  } catch (_) { current = null; }
  if (!current || !Object.keys(current).length) return [darkFrame()];

  const STEPS = 4;
  const frames = [];
  for (let s = 1; s <= STEPS; s++) {
    const m = 1 - (s / STEPS);   // 0.75, 0.5, 0.25, 0
    const f = {};
    for (const fid of fixtureIds) {
      const slot = current[fid] || off;
      f[fid] = { x: slot.x, y: slot.y, brightness: slot.brightness * m };
    }
    frames.push(f);
  }
  frames.push(darkFrame());
  return frames;
}

// Length of one cycle in ms, from the scene alone: the period, resolved as in
// buildRuntimeState.
function naturalLengthMs(scene) {
  const ep = (scene && scene.effectParameters) || {};
  const patch = PATCHES[ep.patch] || PATCHES.breathe;
  const rawPeriod = (typeof ep.period === 'number') ? ep.period
                  : (typeof ep.speed === 'number')  ? ep.speed
                  : null;
  const period = (rawPeriod != null && rawPeriod > 0) ? rawPeriod : patch.period;
  return period * 1000;
}

module.exports = {
  name:            'oscillate',
  defaultTickRate: 1,    // informational; the real rate comes from speed
  isCyclic:        (/* engineState */) => true,
  buildRuntimeState,
  tick,
  renderFrame,
  buildClearFrames,
  naturalLengthMs,
  PATCHES,
  // for tests
  _oscillateCurve: oscillateCurve,
};