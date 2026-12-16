// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Chase engine: patterns that travel along the lights in order.
// Patches: spark (one or more points travel), sweep (a head paints lights as
// it passes), comet (a bright head with a fading tail).

'use strict';

// Two jobs. tick() owns position: one tick moves the head one light. Between
// ticks, renderFrame() shapes the head's brightness by how far into the step
// it is (the curves: attack, bright at once then fading; swell, rising to a
// cut; bloom, a pulse that peaks mid-step). At slow speeds a step spans many
// frames and the curve shows; at fast speeds it collapses to a plain snap
// without special handling. Comet needs no renderFrame: its tail fades by
// position, which is already fixed for the whole step.
//
// Direction is forward, reverse, pingpong or random. Random never wraps, so
// it is the one non-cyclic direction. Random choices use Math.random, so the
// tests check structure, not exact positions.

const color = require('../color');

// `usesCurve`: whether renderFrame shapes the head. Comet's tail is its curve.
const PATCHES = {
  spark: { label: 'Travel', usesCurve: true,  maxColors: 9 },
  sweep: { label: 'Sweep',  usesCurve: true,  maxColors: 3 },
  comet: { label: 'Comet',  usesCurve: false, maxColors: 2 },
};

// Brightness multiplier at fraction t (0 to 1) through a step.
//   snap:   1.0 across the step (the default)
//   attack: e^(-3t): bright at once, then fades fast
//   swell:  t² — slow rise to a hard cut at step end
//   bloom:  sin(πt) — symmetric pulse, peaks mid-step
function curveBrightness(t, shape) {
  if (t < 0) t = 0; else if (t > 1) t = 1;
  if (shape === 'attack') return Math.exp(-3 * t);
  if (shape === 'swell')  return t * t;
  if (shape === 'bloom')  return Math.sin(t * Math.PI);
  return 1.0;   // snap / null / unknown
}

// Head position for a step number, for the three directions that don't need
// randomness (random picks its head in advanceRandomHead).
//
// Two different "ends" come back:
//   isWrap:  the head is back at its start (forward: 0, reverse: n-1,
//            pingpong: the start of a forward leg). It resets sweep's paint
//            and marks the cycle boundary. Never true on step 0.
//   passEnd: the head has reached the far end (forward: n-1, reverse: 0).
//            A run that stops after N cycles stops here, so it rests on the
//            finished picture rather than one step into the next cycle.
// For pingpong the round trip ends back at the first light, so the two match.
function advancePosition(stepNum, n, dir) {
  let headIdx = 0;
  let pingPongLeg = null;
  let isWrap = false;
  let passEnd = false;

  if (n <= 1) {
    return { headIdx: 0, isWrap: false, passEnd: false, pingPongLeg: (dir === 'pingpong') ? 'fwd' : null };
  }

  if (dir === 'forward') {
    headIdx = ((stepNum % n) + n) % n;
    isWrap = (stepNum > 0 && headIdx === 0);
    passEnd = (headIdx === n - 1);              // head reached the last light
  } else if (dir === 'reverse') {
    headIdx = (((n - 1 - stepNum) % n) + n) % n;
    isWrap = (stepNum > 0 && headIdx === n - 1);
    passEnd = (headIdx === 0);                  // head reached the first light
  } else if (dir === 'pingpong') {
    const period = 2 * (n - 1);
    const t = ((stepNum % period) + period) % period;
    if (t < n) { headIdx = t; pingPongLeg = 'fwd'; }
    else       { headIdx = (2 * (n - 1)) - t; pingPongLeg = 'rev'; }
    isWrap = (stepNum > 0 && t === 0);
    passEnd = isWrap;                           // the round trip ends at the first light
  }
  return { headIdx, isWrap, passEnd, pingPongLeg };
}

// Picks the next random head (or heads) and stores it on engineState.
// Spark avoids recent positions, neighbors of its other points, and three
// steps in a row in one direction, then relaxes those rules one by one when
// no pick fits. Sweep visits every light once before starting over. Comet
// avoids landing on its own tail.
function advanceRandomHead(engineState, n) {
  const { patchName, palette } = engineState;

  if (patchName === 'spark') {
    const k = Math.min(palette.length, n);
    if (n === 0) {
      engineState.sparkRandomPositions = [];
      engineState.randomHeadIdx = null;
      return;
    }
    const prev  = engineState.sparkRandomPrev  || [];
    const prev2 = engineState.sparkRandomPrev2 || [];
    const prev3 = engineState.sparkRandomPrev3 || [];

    const buildRecentSet = (depth) => {
      const set = new Set();
      const sources = [];
      if (depth >= 1) sources.push(prev);
      if (depth >= 2) sources.push(prev2);
      if (depth >= 3) sources.push(prev3);
      sources.forEach(arr => {
        if (Array.isArray(arr)) arr.forEach(p => { if (p != null) set.add(p); });
      });
      return set;
    };

    const wouldFormThreeAdjacent = (pos, i) => {
      const p1 = prev[i];
      const p2 = prev2[i];
      if (p1 == null || p2 == null) return false;
      const step1 = ((pos - p1 + n) % n);
      const step2 = ((p1 - p2 + n) % n);
      return (step1 === step2) && (step1 === 1 || step1 === n - 1);
    };

    let picked = null;
    for (let pass = 0; pass < 7 && picked == null; pass++) {
      const bufferDepth = (pass <= 0) ? 3 : (pass === 1) ? 2 : (pass <= 4) ? 1 : 0;
      const recent = buildRecentSet(bufferDepth);
      const allowSelfAdj = (pass >= 3);
      const allow3Adj    = (pass >= 4);
      const allowRepeat  = (pass >= 5);
      attemptLoop:
      for (let attempt = 0; attempt < 50; attempt++) {
        const trial = new Array(k);
        for (let i = 0; i < k; i++) {
          const candidates = [];
          for (let p = 0; p < n; p++) {
            if (trial.indexOf(p) !== -1) continue;
            if (recent.has(p)) continue;
            if (!allowRepeat && prev[i] === p) continue;
            if (!allow3Adj && wouldFormThreeAdjacent(p, i)) continue;
            if (!allowSelfAdj) {
              let adjacent = false;
              for (let j = 0; j < i; j++) {
                const other = trial[j];
                if (other == null) continue;
                if (Math.abs(p - other) === 1 || Math.abs(p - other) === n - 1) {
                  adjacent = true; break;
                }
              }
              if (adjacent) continue;
            }
            candidates.push(p);
          }
          if (candidates.length === 0) continue attemptLoop;
          trial[i] = candidates[Math.floor(Math.random() * candidates.length)];
        }
        picked = trial;
        break;
      }
    }
    engineState.sparkRandomPositions = picked || [0];
    engineState.randomHeadIdx = engineState.sparkRandomPositions[0];
  }
  else if (patchName === 'sweep') {
    if (!engineState.sweepRandomVisited) engineState.sweepRandomVisited = new Set();
    if (engineState.sweepRandomVisited.size >= n) {
      engineState.sweepRandomVisited = new Set();
      engineState.sweepPainted = new Map();
    }
    const unvisited = [];
    for (let i = 0; i < n; i++) if (!engineState.sweepRandomVisited.has(i)) unvisited.push(i);
    const pick = unvisited[Math.floor(Math.random() * unvisited.length)];
    engineState.sweepRandomVisited.add(pick);
    engineState.randomHeadIdx = pick;
  }
  else if (patchName === 'comet') {
    const tailLen = Math.max(1, Math.min(engineState.tailLength || 2, n - 1));
    const history = engineState.cometHistory || [];
    const excludeCount = Math.min(tailLen, history.length);
    const excluded = new Set(history.slice(0, excludeCount));
    let candidates = [];
    for (let i = 0; i < n; i++) if (!excluded.has(i)) candidates.push(i);
    if (candidates.length === 0) {
      const headOnly = history.length > 0 ? history[0] : -1;
      for (let i = 0; i < n; i++) if (i !== headOnly) candidates.push(i);
    }
    engineState.randomHeadIdx = (candidates.length === 0)
      ? 0
      : candidates[Math.floor(Math.random() * candidates.length)];
  }
}

// Scene: effectParameters { patch, colors, direction, curve, speed, spacing,
// tailLength, points }. For spark, `points` heads travel together (no more
// than there are colors), `spacing` lights apart. The order of the lights is
// the path the chase travels, so callers must keep it.
function buildRuntimeState(scene, hueFixtures) {
  const ep = scene.effectParameters || {};
  const patchName = PATCHES[ep.patch] ? ep.patch : 'spark';
  const patch = PATCHES[patchName];

  let palette = Array.isArray(ep.colors) ? ep.colors.slice() : ['#f5c57a'];
  if (palette.length === 0) palette = ['#f5c57a'];
  if (palette.length > patch.maxColors) palette = palette.slice(0, patch.maxColors);

  const dir = ['forward', 'reverse', 'pingpong', 'random'].includes(ep.direction)
    ? ep.direction : 'forward';

  return {
    patchName,
    patch,
    palette,
    direction:  dir,
    curve:      (ep.curve != null) ? ep.curve : 'snap',
    speed:      Number(ep.speed) > 0 ? Number(ep.speed) : 0.5,
    spacing:    Number(ep.spacing) >= 0 ? Number(ep.spacing) : 0,
    tailLength: Number(ep.tailLength) > 0 ? Number(ep.tailLength) : 2,
    points:     Number(ep.points) > 0 ? Number(ep.points) : 1,
    fixtureIds: hueFixtures.map(f => f.id),

    stepNum: -1,   // the first tick lands on step 0, each direction's start

    sweepPainted:    new Map(),    // light index → color painted by sweep
    sweepLastHead:   null,
    sweepLastPpLeg:  null,
    sweepNearPaint:  null,
    sweepRandomVisited: null,
    cometHistory:    [],           // recent head positions, newest first
    sparkRandomPositions: null,
    sparkRandomPrev:  null,
    sparkRandomPrev2: null,
    sparkRandomPrev3: null,
    randomHeadIdx:    null,

    // What the last tick painted before any curve: light id →
    // { color, isHead }. renderFrame shapes from this instead of recomputing
    // positions on every frame.
    basePaint: {},
  };
}

// Moves one step. Returns { frame, cycleBoundary, cycleComplete,
// cycleProgress } and records basePaint for renderFrame.
function tick(engineState) {
  const { palette, fixtureIds, direction, patchName } = engineState;
  const n = fixtureIds.length;
  if (!palette.length || !n) {
    engineState.basePaint = {};
    return { frame: {}, cycleBoundary: false, cycleProgress: null };
  }

  engineState.stepNum += 1;
  const stepNum = engineState.stepNum;

  const { headIdx, isWrap, passEnd, pingPongLeg } = advancePosition(stepNum, n, direction);

  if (direction === 'random') {
    advanceRandomHead(engineState, n);
  }
  const head = (direction === 'random' && engineState.randomHeadIdx != null)
    ? engineState.randomHeadIdx
    : headIdx;

  // cycleBoundary follows isWrap and cycleComplete follows passEnd; see
  // advancePosition. Random has no wrap, so it counts n steps as one cycle.
  const cycleBoundary = (direction !== 'random' && n > 1 && isWrap);
  const cycleComplete = (direction === 'random')
    ? ((stepNum + 1) % n === 0)
    : (n > 1 && passEnd);

  // A cycle is n steps, or 2(n-1) for pingpong. Random reports no progress.
  let cycleProgress = null;
  if (direction === 'forward' || direction === 'reverse') {
    cycleProgress = ((stepNum % n) + 1) / n;
  } else if (direction === 'pingpong') {
    const period = 2 * (n - 1);
    cycleProgress = period > 0 ? (((stepNum % period) + 1) / period) : null;
  }

  const frame = {};
  const basePaint = {};
  for (const fid of fixtureIds) basePaint[fid] = { color: null, isHead: false };

  if (patchName === 'spark') {
    paintTravel(engineState, frame, basePaint, head, n);
  } else if (patchName === 'sweep') {
    paintSweep(engineState, frame, basePaint, head, n, isWrap, pingPongLeg);
  } else if (patchName === 'comet') {
    paintComet(engineState, frame, basePaint, head, n);
  }

  engineState.basePaint = basePaint;
  return { frame, cycleBoundary, cycleComplete, cycleProgress };
}

function paintTravel(es, frame, basePaint, head, n) {
  const { palette, direction, spacing } = es;
  const pointCount = Math.min(es.points || 1, palette.length);
  const stride = 1 + (spacing || 0);
  const litPositions = new Map();   // pos → color

  if (direction === 'random') {
    const positions = es.sparkRandomPositions || [];
    for (let i = 0; i < pointCount; i++) {
      const pos = positions[i];
      if (pos != null && pos < n) litPositions.set(pos, palette[i]);
    }
    // Keep the last three picks; advanceRandomHead avoids them.
    es.sparkRandomPrev3 = es.sparkRandomPrev2 || null;
    es.sparkRandomPrev2 = es.sparkRandomPrev  || null;
    es.sparkRandomPrev  = es.sparkRandomPositions ? es.sparkRandomPositions.slice() : null;
  } else {
    for (let i = 0; i < pointCount; i++) {
      const pos = ((head + i * stride) % n + n) % n;
      litPositions.set(pos, palette[i]);
    }
  }

  es.fixtureIds.forEach((fid, idx) => {
    const palColor = litPositions.get(idx);
    if (palColor != null) {
      frame[fid] = color.emitSlot(palColor);
      basePaint[fid] = { color: palColor, isHead: true };   // every spark point takes the curve
    } else {
      frame[fid] = color.emitSlot(null);
      basePaint[fid] = { color: null, isHead: false };
    }
  });
}

function paintSweep(es, frame, basePaint, head, n, isWrap, pingPongLeg) {
  const { palette, direction } = es;
  if (!es.sweepPainted) es.sweepPainted = new Map();

  const isPpLegFlipToFwd = (direction === 'pingpong'
    && pingPongLeg === 'fwd'
    && es.sweepLastPpLeg === 'rev');

  // Paint is cleared on a wrap and when pingpong turns forward again; on the
  // reverse leg the head erases as it goes. With three colors the head leaves
  // palette[1] just behind it and palette[2] further back.
  if (es.sweepLastHead == null) {
    es.sweepLastHead = head;
    es.sweepLastPpLeg = pingPongLeg;
  } else {
    if (isWrap || isPpLegFlipToFwd) {
      es.sweepPainted = new Map();
      es.sweepNearPaint = null;
    } else if (direction === 'pingpong' && pingPongLeg === 'rev' && es.sweepLastHead != null) {
      es.sweepPainted.delete(es.sweepLastHead);
    } else if (es.sweepLastHead != null && es.sweepLastHead !== head) {
      const prev = es.sweepLastHead;
      if (palette.length === 1) {
        es.sweepPainted.set(prev, palette[0]);
      } else if (palette.length === 2) {
        es.sweepPainted.set(prev, palette[1]);
      } else if (palette.length >= 3) {
        es.sweepPainted.set(prev, palette[1]);
        if (es.sweepNearPaint != null) {
          es.sweepPainted.set(es.sweepNearPaint, palette[2]);
        }
        es.sweepNearPaint = prev;
      }
    }
    es.sweepLastHead = head;
    es.sweepLastPpLeg = pingPongLeg;
  }

  es.fixtureIds.forEach((fid, idx) => {
    if (idx === head) {
      frame[fid] = color.emitSlot(palette[0]);
      basePaint[fid] = { color: palette[0], isHead: true };   // the head takes the curve
    } else if (es.sweepPainted.has(idx)) {
      const c = es.sweepPainted.get(idx);
      frame[fid] = color.emitSlot(c);
      basePaint[fid] = { color: c, isHead: false };           // painted lights stay solid
    } else {
      frame[fid] = color.emitSlot(null);
      basePaint[fid] = { color: null, isHead: false };
    }
  });
}

// The tail is the last few head positions, newest first. It fades by place
// in the tail, so nothing changes within a step.
function paintComet(es, frame, basePaint, head, n) {
  const { palette } = es;
  const tailLen = Math.max(1, Math.min(es.tailLength || 2, n - 1));
  const headColor = palette[0];
  const tailColor = (palette.length >= 2) ? palette[1] : headColor;

  if (!es.cometHistory) es.cometHistory = [];
  es.cometHistory.unshift(head);
  if (es.cometHistory.length > tailLen + 1) es.cometHistory.length = tailLen + 1;

  // The tail fades through presence, not brightness: the comet is leaving
  // those lights rather than painting them dimmer. On its own the result is
  // the same (the loop multiplies brightness by presence); in a stack the
  // fading tail shows the layer below. The color stays fixed.
  const trail = new Map();   // light index → {x, y, brightness, presence}
  es.cometHistory.forEach((pos, i) => {
    if (i === 0) {
      trail.set(pos, color.emitSlot(headColor));
    } else {
      const presence = 1.0 - (i / (tailLen + 1));
      if (!trail.has(pos)) {
        trail.set(pos, color.emitSlot(tailColor, 1, presence));
      }
    }
  });

  es.fixtureIds.forEach((fid, idx) => {
    if (trail.has(idx)) {
      frame[fid] = trail.get(idx);
    } else {
      frame[fid] = color.emitSlot(null);
    }
    basePaint[fid] = { color: null, isHead: false };
  });
}

// Frames for ending the effect by walking it off the lights, one frame per
// tick. Read after the last tick. Each patch ends its own way:
//   spark:  the head leaves; one all-dark frame.
//   sweep:  the head leaves and every light turns the trail color.
//   comet:  head and tail move off the end over tailLen+1 steps, then dark.
//   random: one dark frame.
// Forward walks off past the last light, reverse past the first. An empty
// array means hold the last frame.
function buildClearFrames(engineState) {
  const { patchName, palette, fixtureIds, direction } = engineState;
  const n = fixtureIds.length;
  if (!n || !palette.length) return [];

  // An absent slot: white xy, brightness 0, presence 0.
  const off = color.emitSlot(null);
  const darkFrame = () => {
    const f = {};
    for (const fid of fixtureIds) f[fid] = off;
    return f;
  };

  if (direction === 'random') return [darkFrame()];

  const dirSign = (direction === 'reverse'
    || (direction === 'pingpong' && engineState.sweepLastPpLeg === 'rev')) ? -1 : 1;

  if (patchName === 'spark') {
    return [darkFrame()];
  }

  if (patchName === 'sweep') {
    const trailColor = (palette.length >= 2) ? palette[1] : palette[0];
    const slot = color.emitSlot(trailColor);
    const f = {};
    for (const fid of fixtureIds) f[fid] = slot;
    return [f];
  }

  if (patchName === 'comet') {
    const tailLen = Math.max(1, Math.min(engineState.tailLength || 2, n - 1));
    const history = Array.isArray(engineState.cometHistory)
      ? engineState.cometHistory.slice() : [];
    const headColor = palette[0];
    const tailColor = (palette.length >= 2) ? palette[1] : headColor;
    const steps = tailLen + 1;
    const frames = [];
    for (let step = 1; step <= steps; step++) {
      const f = {};
      for (const fid of fixtureIds) f[fid] = off;
      for (let i = 0; i < history.length; i++) {
        const pos = history[i] + dirSign * step;
        if (pos < 0 || pos >= n) continue;   // walked off the end
        const fid = fixtureIds[pos];
        const brightness = (i === 0) ? 1.0 : 1.0 - (i / (tailLen + 1));
        f[fid] = color.emitSlot(i === 0 ? headColor : tailColor, brightness);
      }
      frames.push(f);
    }
    frames.push(darkFrame());
    return frames;
  }

  return [];
}

// Shapes the head by how far into the step `nowMs` is, measured from the
// loop's _stepStartedAt stamp. Returns null when there is nothing to shape
// (snap, comet, nothing painted), and the loop then re-sends the tick's frame.
// Runs on every frame, so it stays cheap: one curve value per call.
function renderFrame(engineState, nowMs) {
  if (!engineState) return null;
  const { patch, curve, basePaint, speed } = engineState;

  if (!patch || !patch.usesCurve) return null;
  if (curve == null || curve === 'snap') return null;
  if (!basePaint || !Object.keys(basePaint).length) return null;

  const stepStartedAt = engineState._stepStartedAt;
  // Without a stamp, t stays 1, the end of the step (dark for attack and
  // bloom), rather than throwing.
  // A late tick can push t past 1; clamp it.
  let t = 1.0;
  if (stepStartedAt != null && speed > 0) {
    t = (nowMs - stepStartedAt) / (speed * 1000);
    if (t < 0) t = 0; else if (t > 1) t = 1;
  }
  const b = curveBrightness(t, curve);

  const frame = {};
  for (const [fid, bp] of Object.entries(basePaint)) {
    if (bp.color == null) {
      frame[fid] = color.emitSlot(null);
    } else if (bp.isHead) {
      // The curve goes on presence, as with comet's tail: the head is
      // arriving or leaving. In a stack, a swelling head rises out of the
      // layer below rather than out of black.
      frame[fid] = color.emitSlot(bp.color, 1, b);
    } else {
      frame[fid] = color.emitSlot(bp.color);
    }
  }
  return frame;
}

// Length of one cycle in ms, from the scene alone, using buildRuntimeState's
// defaults. A cycle is n steps, or 2(n-1) for pingpong. Null when the chase
// never completes a cycle: no lights, or one light in a non-random direction.
function naturalLengthMs(scene) {
  const ep = (scene && scene.effectParameters) || {};
  const dir = ['forward', 'reverse', 'pingpong', 'random'].includes(ep.direction)
    ? ep.direction : 'forward';
  const speed = Number(ep.speed) > 0 ? Number(ep.speed) : 0.5;
  const n = Array.isArray(scene && scene.fixtures) ? scene.fixtures.length : 0;
  if (n < 1) return null;
  if (n === 1 && dir !== 'random') return null;
  const steps = (dir === 'pingpong') ? 2 * (n - 1) : n;
  return steps * speed * 1000;
}

module.exports = {
  name:            'chase',
  defaultTickRate: 2,    // informational; the real rate comes from speed
  isCyclic:        (engineState) => engineState.direction !== 'random',
  buildRuntimeState,
  tick,
  renderFrame,
  buildClearFrames,
  naturalLengthMs,
  PATCHES,
};