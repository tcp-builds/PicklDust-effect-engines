// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Wash engine: colors that blend smoothly from one to the next. Patches: flow
// (all lights move through the palette together), carousel (each light starts
// at a different palette color), drift (each light wanders on its own).

'use strict';

// The motion lives in renderFrame. tick() advances one palette color per tick
// (speed is seconds per color), reports the wrap for flow and carousel, and
// returns a snapped frame as a fallback. renderFrame blends from that color to
// the next, timed from _stepStartedAt. Drift has no shared clock: each light
// travels between random points on the palette over random durations, and
// never reports a cycle.
//
// Colors blend in OKLCh, a perceptual color space, so blue to yellow passes
// through a clear green instead of a muddy gray.
//
// Drift's renderFrame changes state: it moves each light's journey along and
// picks a new one when it ends. Tying new journeys to the tick (which may be
// 8 seconds) would make every light move in step. So call renderFrame with
// time that never runs backwards.

const color = require('../color');

const PATCHES = {
  flow:     { label: 'Flow',     curve: 'sine',   cyclic: true,  maxColors: 5 },
  carousel: { label: 'Carousel', curve: 'sine',   cyclic: true,  maxColors: 5 },
  drift:    { label: 'Drift',    curve: 'wander', cyclic: false, maxColors: 5 },
};

// Eased progress (0 to 1) at fraction t through one segment (flow, carousel)
// or one journey (drift).
function washCurve(t, shape) {
  // Clamp, don't wrap. A tick can land exactly at t = 1, and that must reach
  // the next color, not jump back to the first. (Oscillate wraps instead,
  // because its t is a repeating phase.)
  if (t < 0) t = 0; else if (t > 1) t = 1;
  if (shape === 'sine') {
    // Slow at both ends, fast through the middle
    return (1 - Math.cos(t * Math.PI)) / 2;
  }
  if (shape === 'linear') {
    return t;
  }
  if (shape === 'fastSlow') {
    // Arrives by t = 0.3, then holds
    if (t < 0.3) return t / 0.3;
    return 1;
  }
  if (shape === 'slowFast') {
    // Slow for most of the way, quick at the end
    if (t < 0.7) return t * (0.3 / 0.7);
    return 0.3 + (t - 0.7) / 0.3 * 0.7;
  }
  if (shape === 'wander') {
    // Plain sine. Drift's wandering comes from its random targets and
    // durations, not from the curve.
    return (1 - Math.cos(t * Math.PI)) / 2;
  }
  return t;
}

// Blends palette entries i and j (indexes into paletteOklch) at t, giving
// { x, y, brightness }. A null palette entry gives no light. Blending toward
// or away from it holds the other color and fades only brightness, so the
// color doesn't drift on its way to black:
//   both null:      an absent slot
//   null to color:  that color, brightness 0 to 1
//   color to null:  that color, brightness 1 to 0
//   two colors:     blended in OKLCh at full brightness
function lerpPaletteSlot(paletteOklch, i, j, t) {
  const u = Math.max(0, Math.min(1, t));
  const a = paletteOklch[i];   // may be null
  const b = paletteOklch[j];

  if (!a && !b) return color.emitSlot(null);

  if (!a) {
    const xy = color.oklchToXY(b);
    return { x: xy.x, y: xy.y, brightness: u };
  }
  if (!b) {
    const xy = color.oklchToXY(a);
    return { x: xy.x, y: xy.y, brightness: 1 - u };
  }

  const lch = color.lerpOklch(a, b, u);
  const xy  = color.oklchToXY(lch);
  return { x: xy.x, y: xy.y, brightness: 1 };
}

// Drift's palette strip: the palette laid out along 0..1, each color at its
// position in `positions` (sorted, one per color), blended between neighbors.
// Past the first or last color the strip holds that color; it does not wrap,
// since drift has no cycle. Mismatched positions fall back to even spacing.
function sampleStripSlot(paletteOklch, palette, positions, pos) {
  pos = Math.max(0, Math.min(1, pos));
  const n = palette.length;
  if (n === 0) return color.emitSlot(null);
  if (n === 1) return color.emitSlot(palette[0]);

  let pp;
  if (Array.isArray(positions) && positions.length === n) {
    pp = positions;
  } else {
    pp = [];
    for (let i = 0; i < n; i++) pp.push(i / (n - 1));
  }

  // Hold flat outside the extremes.
  if (pos <= pp[0])     return color.emitSlot(palette[0]);
  if (pos >= pp[n - 1]) return color.emitSlot(palette[n - 1]);

  // A linear scan is fine: at most five colors.
  for (let i = 0; i < n - 1; i++) {
    const a = pp[i], b = pp[i + 1];
    if (pos >= a && pos <= b) {
      if (b === a) return color.emitSlot(palette[i + 1]);   // two colors at one spot
      const frac = (pos - a) / (b - a);
      return lerpPaletteSlot(paletteOklch, i, i + 1, frac);
    }
  }
  return color.emitSlot(palette[n - 1]);
}

// Even spacing over 0..1; a single color sits at 0.5.
function defaultDriftPositions(n) {
  if (n <= 0) return [];
  if (n === 1) return [0.5];
  const out = [];
  for (let i = 0; i < n; i++) out.push(i / (n - 1));
  return out;
}

// n positions, each clamped to 0..1, sorted.
function sanitizeDriftPositions(arr, n) {
  if (n <= 0) return [];
  const defaults = defaultDriftPositions(n);
  const out = [];
  for (let i = 0; i < n; i++) {
    const raw = (Array.isArray(arr) && Number.isFinite(arr[i])) ? arr[i] : defaults[i];
    out.push(Math.max(0, Math.min(1, raw)));
  }
  out.sort((a, b) => a - b);
  return out;
}

// Scene: effectParameters { patch, curve, speed, colors, direction,
// driftPositions }, fixtures [{ id, phaseAssign? }].
function buildRuntimeState(scene, hueFixtures) {
  const ep = scene.effectParameters || {};
  const patchName = PATCHES[ep.patch] ? ep.patch : 'flow';
  const patch = PATCHES[patchName];

  let palette = Array.isArray(ep.colors) ? ep.colors.slice() : ['#f5c57a', '#e8694a', '#a78be8'];
  if (palette.length === 0) palette = ['#f5c57a', '#e8694a', '#a78be8'];
  if (palette.length > patch.maxColors) palette = palette.slice(0, patch.maxColors);

  // Converted once here so no frame converts a palette color again.
  const paletteOklch = palette.map(entry => color.paletteEntryToOklch(entry));

  const rawSpeed = (typeof ep.speed === 'number') ? ep.speed : null;
  const speed = (rawSpeed != null && rawSpeed > 0) ? rawSpeed : 5.0;

  const direction = (ep.direction === 'reverse') ? 'reverse' : 'forward';
  const curve = (typeof ep.curve === 'string') ? ep.curve : patch.curve;

  // Carousel phase: a letter, 'A' to 'E', gives an offset of 0 to 4. Lights
  // without one take their position modulo the palette length.
  const fixtureIds = hueFixtures.map(f => f.id);
  const phaseByFixture = {};
  (scene.fixtures || []).forEach((f, idx) => {
    if (!f || !f.id) return;
    let offset;
    if (typeof f.phaseAssign === 'string' && f.phaseAssign.length) {
      offset = f.phaseAssign.toUpperCase().charCodeAt(0) - 65;   // 'A'→0
      if (!Number.isFinite(offset) || offset < 0) offset = 0;
    } else {
      offset = idx % palette.length;
    }
    phaseByFixture[f.id] = offset;
  });
  // Every light gets an offset, even one missing from scene.fixtures.
  fixtureIds.forEach((fid, idx) => {
    if (phaseByFixture[fid] == null) phaseByFixture[fid] = idx % palette.length;
  });

  const driftPositions = sanitizeDriftPositions(ep.driftPositions, palette.length);

  const state = {
    patchName,
    patch,
    palette,
    paletteOklch,
    curve,
    speed,
    direction,
    fixtureIds,
    phaseByFixture,
    driftPositions,

    colorStep: -1,   // the first tick lands on palette color 0

    // Drift only: light id → { pos, target, duration, startedAtMs }
    driftJourneys: {},
  };

  if (patchName === 'drift') seedDriftJourneys(state, Date.now());
  return state;
}

// Fresh random journeys for every light. `nowMs` must be on the same clock
// renderFrame is given (Date.now()).
function seedDriftJourneys(engineState, nowMs) {
  const j = {};
  const speed = engineState.speed;
  engineState.fixtureIds.forEach(fid => {
    j[fid] = {
      pos:        Math.random(),
      target:     Math.random(),
      duration:   speed * (0.5 + Math.random()),   // seconds
      startedAtMs: nowMs,
    };
  });
  engineState.driftJourneys = j;
}

// Moves to the next palette color. The frame (each light at its current
// color, unblended) is only a fallback in case renderFrame fails.
function tick(engineState) {
  const { palette, paletteOklch, fixtureIds, patchName, direction, phaseByFixture } = engineState;
  const n = palette.length;
  const fcount = fixtureIds.length;
  if (!n || !fcount) {
    return { frame: {}, cycleBoundary: false, cycleComplete: false, cycleProgress: null };
  }

  // Drift moves only in renderFrame; the tick just reports where it is.
  if (patchName === 'drift') {
    const frame = {};
    const positions = engineState.driftPositions;
    fixtureIds.forEach(fid => {
      const jr = engineState.driftJourneys[fid];
      const pos = jr ? jr.pos : 0;
      frame[fid] = sampleStripSlot(paletteOklch, palette, positions, pos);
    });
    return { frame, cycleBoundary: false, cycleComplete: false, cycleProgress: null };
  }

  const before = engineState.colorStep;
  let cycleBoundary = false;
  if (direction === 'reverse') {
    engineState.colorStep = ((before - 1) % n + n) % n;
    cycleBoundary = (before === 0 && engineState.colorStep === n - 1);
  } else {
    engineState.colorStep = (before + 1) % n;
    cycleBoundary = (before === n - 1 && engineState.colorStep === 0);
  }

  const i = engineState.colorStep;

  const frame = {};
  if (patchName === 'flow') {
    const slot = color.emitSlot(palette[i]);
    fixtureIds.forEach(fid => { frame[fid] = slot; });
  } else {  // carousel
    fixtureIds.forEach(fid => {
      const offset = phaseByFixture[fid] || 0;
      const k = ((i + offset) % n + n) % n;
      frame[fid] = color.emitSlot(palette[k]);
    });
  }

  const cycleProgress = ((((i % n) + n) % n) + 1) / n;

  // A cycle ends exactly where the palette wraps, so cycleComplete and
  // cycleBoundary are the same here.
  const cyclic = engineState.patch.cyclic;
  const boundary = cyclic && n > 1 && cycleBoundary;
  return {
    frame,
    cycleBoundary: boundary,
    cycleComplete: boundary,
    cycleProgress,
  };
}

// The blend at `nowMs`. Flow and carousel ease from the current palette color
// to the next, over the fraction of the tick elapsed since _stepStartedAt.
// Drift moves each light's journey along (see the note at the top).
function renderFrame(engineState, nowMs) {
  if (!engineState) return null;
  const { patchName, palette, paletteOklch, fixtureIds, curve, speed, direction } = engineState;
  const n = palette.length;
  if (!n || !fixtureIds.length) return null;

  if (patchName === 'drift') {
    return renderDrift(engineState, nowMs);
  }

  const stepStartedAt = engineState._stepStartedAt;
  let t = 0;
  if (stepStartedAt != null && speed > 0) {
    t = (nowMs - stepStartedAt) / (speed * 1000);
    if (t < 0) t = 0; else if (t > 1) t = 1;
  }
  const eased = washCurve(t, curve);

  // Blend toward the next color in the travel direction. colorStep is -1
  // only before the first tick.
  let i = engineState.colorStep;
  if (i < 0) i = 0;
  const nextIdx = (direction === 'reverse')
    ? ((i - 1) % n + n) % n
    : (i + 1) % n;

  const frame = {};
  if (patchName === 'flow') {
    const slot = lerpPaletteSlot(paletteOklch, i, nextIdx, eased);
    fixtureIds.forEach(fid => { frame[fid] = slot; });
  } else {  // carousel
    const phaseByFixture = engineState.phaseByFixture;
    fixtureIds.forEach(fid => {
      const offset = phaseByFixture[fid] || 0;
      const a = ((i + offset) % n + n) % n;
      const b = ((nextIdx + offset) % n + n) % n;
      frame[fid] = lerpPaletteSlot(paletteOklch, a, b, eased);
    });
  }
  return frame;
}

// Moves each journey along, starts a new one when it ends, and samples the
// strip.
function renderDrift(engineState, nowMs) {
  const { palette, paletteOklch, fixtureIds, curve, speed, driftPositions } = engineState;
  if (!engineState.driftJourneys) seedDriftJourneys(engineState, nowMs);
  const journeys = engineState.driftJourneys;
  const frame = {};

  fixtureIds.forEach(fid => {
    let jr = journeys[fid];
    if (!jr) {
      jr = {
        pos: Math.random(), target: Math.random(),
        duration: speed * (0.5 + Math.random()), startedAtMs: nowMs,
      };
      journeys[fid] = jr;
    }
    const elapsed = (nowMs - jr.startedAtMs) / 1000;   // seconds
    let progress = (jr.duration > 0) ? elapsed / jr.duration : 1;
    if (progress >= 1) {
      jr.pos        = jr.target;
      jr.target     = Math.random();
      jr.duration   = speed * (0.5 + Math.random());
      jr.startedAtMs = nowMs;
      progress = 0;
    }
    const eased = washCurve(progress, curve);
    const pos = jr.pos + (jr.target - jr.pos) * eased;
    frame[fid] = sampleStripSlot(paletteOklch, palette, driftPositions, pos);
  });

  return frame;
}

// Frames for ending the effect, one per tick: the current color fades to
// black in four steps, then a dark frame. One dark frame if there is nothing
// to fade.
function buildClearFrames(engineState) {
  const { fixtureIds } = engineState;
  const n = fixtureIds.length;
  if (!n) return [];

  const off = color.emitSlot(null);
  const darkFrame = () => {
    const f = {};
    for (const fid of fixtureIds) f[fid] = off;
    return f;
  };

  // Rendering at the last tick's own time gives the color the tick began on.
  let current = null;
  try {
    const nowRef = engineState._stepStartedAt || Date.now();
    current = renderFrame(engineState, nowRef);
  } catch (_) { current = null; }
  if (!current || !Object.keys(current).length) return [darkFrame()];

  // Only brightness falls; the color holds all the way down.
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

// Length of one cycle in ms, from the scene alone: one tick per palette
// color, with buildRuntimeState's defaults. Null when there is no cycle: drift,
// or a palette of one color.
function naturalLengthMs(scene) {
  const ep = (scene && scene.effectParameters) || {};
  const patchName = PATCHES[ep.patch] ? ep.patch : 'flow';
  const patch = PATCHES[patchName];
  if (!patch.cyclic) return null;   // drift
  let palette = Array.isArray(ep.colors) ? ep.colors : ['#f5c57a', '#e8694a', '#a78be8'];
  if (palette.length === 0) palette = ['#f5c57a', '#e8694a', '#a78be8'];
  const n = Math.min(palette.length, patch.maxColors);
  if (n <= 1) return null;
  const rawSpeed = (typeof ep.speed === 'number') ? ep.speed : null;
  const speed = (rawSpeed != null && rawSpeed > 0) ? rawSpeed : 5.0;
  return n * speed * 1000;
}

module.exports = {
  name:            'wash',
  defaultTickRate: 1,    // informational; the real rate comes from speed
  isCyclic:        (engineState) => engineState.patch.cyclic,
  buildRuntimeState,
  tick,
  renderFrame,
  buildClearFrames,
  naturalLengthMs,
  PATCHES,
  // for tests
  _sampleStripSlot: sampleStripSlot,
};