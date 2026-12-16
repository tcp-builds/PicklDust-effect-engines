// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Static engine: one fixed look, reached by an optional crossfade from a
// previous look, then held. It has no patches.

'use strict';

// Why an engine for a still picture: sent through the same stream as moving
// effects, a change of look is as smooth as any effect, and one stream can
// carry a whole run of looks with no gap between them. Lights changed one by
// one over the bridge's ordinary interface arrive out of step.
//
// Scene:
//   effectParameters: {
//     fadeMs:      900,                              // 0 = snap
//     fromFrame:   { lightId: { x, y, brightness } }, // the look to fade from;
//                                                     // a light missing here snaps
//     targetFrame: { lightId: { x, y, brightness } }, // the look to hold
//   }
//   fixtures: [{ id }, ...]   // only lights with a target are drawn
//
// Every light in the look stays in every frame, even ones that only hold
// dark. A light left out of the stream stops being controlled by it.
//
// Fade color, the same rule as wash: two lit ends blend in OKLCh; fading up
// from dark holds the target color, so it blooms in that color rather than
// passing through gray; fading to dark holds the departing color. Brightness
// changes linearly.

const color = require('../color');

function buildRuntimeState(scene, fixtures) {
  const ep = (scene && scene.effectParameters) || {};
  const fadeMs = Math.max(0, Number(ep.fadeMs) || 0);
  const fromFrame = (ep.fromFrame && typeof ep.fromFrame === 'object') ? ep.fromFrame : {};
  const targetFrame = (ep.targetFrame && typeof ep.targetFrame === 'object') ? ep.targetFrame : {};

  // Optional presence ramp, { from, to }, over the same fade. As the top
  // layer of a stack, a static look whose presence falls from 1 to 0
  // dissolves into whatever the layers below are doing. Without it, slots
  // carry no presence at all, which counts as 1.
  let presence = null;
  if (ep.presence && typeof ep.presence === 'object'
      && ep.presence.from != null && ep.presence.to != null) {
    presence = {
      from: clamp01(Number(ep.presence.from)),
      to:   clamp01(Number(ep.presence.to)),
    };
  }

  // Optional per-light timing for the presence ramp: light id →
  // { startMs, endMs } within the fade. Equal start and end flip at once.
  // Staggered along the lights, this makes a wipe.
  let presenceSchedule = null;
  if (presence && ep.presenceSchedule && typeof ep.presenceSchedule === 'object') {
    presenceSchedule = {};
    for (const [fxId, w] of Object.entries(ep.presenceSchedule)) {
      if (!w) continue;
      const startMs = Math.max(0, Number(w.startMs) || 0);
      const endMs = Math.max(startMs, Number(w.endMs) || 0);
      presenceSchedule[fxId] = { startMs, endMs };
    }
  }

  // Work out each light's fade ends once, so renderFrame is arithmetic only.
  const slots = [];
  for (const f of fixtures) {
    if (!f || !f.id) continue;
    const tgt = targetFrame[f.id];
    if (!tgt) continue;   // not part of the look; never drawn
    const from = fromFrame[f.id] || null;

    const tgtB = clamp01(tgt.brightness || 0);
    const fromB = from ? clamp01(from.brightness || 0) : tgtB;  // nothing to fade from: snap

    // Null where that end is dark; the fade color rule keys off this.
    const tgtLch = (tgtB > 0) ? color.xyToOklch({ x: tgt.x, y: tgt.y }) : null;
    const fromLch = (from && fromB > 0) ? color.xyToOklch({ x: from.x, y: from.y }) : null;

    slots.push({
      id: f.id,
      fromB, tgtB,
      fromLch, tgtLch,
      // xy held at a dark end, and for the finished frame
      fromXY: from ? { x: from.x, y: from.y } : { x: tgt.x, y: tgt.y },
      tgtXY: { x: tgt.x, y: tgt.y },
      snap: !from,
    });
  }

  return {
    fadeMs,
    startedAt: Date.now(),   // the fade's clock; onResume moves it past a pause
    settled: fadeMs === 0,
    presence,                // null: slots carry no presence
    presenceSchedule,        // null: one ramp for every light
    // Easing name (see PRESENCE_CURVES). With a schedule it shapes each
    // light's ramp; without one it shapes the whole fade.
    presenceCurve: (typeof ep.presenceCurve === 'string')
      ? ep.presenceCurve : null,
    slots,
  };
}

function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

// Easings for the fade, each rising from 0 to 1 without overshoot.
// Unknown names mean linear.
const PRESENCE_CURVES = {
  linear: (t) => t,
  'ease-out': (t) => 1 - (1 - t) * (1 - t),
  'ease-in-out': (t) => t * t * (3 - 2 * t),
  'ease-in': (t) => t * t,
};

function slotAt(s, t, presence, elapsedMs, window, curveFn) {
  let out;
  if (t >= 1 || s.snap) {
    out = { x: s.tgtXY.x, y: s.tgtXY.y, brightness: s.tgtB };
  } else {
    const b = s.fromB + (s.tgtB - s.fromB) * t;
    // The fade color rule (see the top of the file)
    if (s.fromLch && s.tgtLch) {
      const xy = color.oklchToXY(color.lerpOklch(s.fromLch, s.tgtLch, t));
      out = { x: xy.x, y: xy.y, brightness: b };
    } else if (!s.fromLch && s.tgtLch) {   // up from dark: the target's color
      out = { x: s.tgtXY.x, y: s.tgtXY.y, brightness: b };
    } else if (s.fromLch && !s.tgtLch) {   // down to dark: the departing color
      out = { x: s.fromXY.x, y: s.fromXY.y, brightness: b };
    } else {
      // Dark at both ends
      out = { x: s.tgtXY.x, y: s.tgtXY.y, brightness: 0 };
    }
  }
  // Presence ramps even for a light that snaps: its color jumps, but it can
  // still fade in over the layers below. With a window, the light's ramp
  // runs on its own stretch of the fade.
  if (presence) {
    let pT = t;
    if (window) {
      if (elapsedMs < window.startMs) pT = 0;
      else if (elapsedMs >= window.endMs) pT = 1;
      else pT = (elapsedMs - window.startMs) / (window.endMs - window.startMs);
      if (curveFn) pT = curveFn(pT);
    }
    // Without a window, frameAt has already eased t for the whole frame.
    out.presence = clamp01(presence.from + (presence.to - presence.from) * pT);
  }
  return out;
}

function frameAt(engineState, nowMs) {
  const now = (nowMs != null) ? nowMs : Date.now();
  const elapsedMs = now - engineState.startedAt;
  const t = engineState.fadeMs > 0
    ? clamp01(elapsedMs / engineState.fadeMs)
    : 1;
  if (t >= 1) engineState.settled = true;
  const frame = {};
  const sched = engineState.presenceSchedule;
  const curveFn = engineState.presenceCurve
    ? (PRESENCE_CURVES[engineState.presenceCurve] || null) : null;
  // Without a schedule, the easing bends the whole fade, color and presence
  // alike. With one, time stays linear and each light's ramp is eased in
  // slotAt.
  let tEff = t;
  if (!sched && curveFn) tEff = curveFn(t);
  for (const s of engineState.slots) {
    frame[s.id] = slotAt(s, tEff, engineState.presence, elapsedMs,
      sched ? sched[s.id] : null, curveFn);
  }
  return { frame, t };
}

// The smooth fade comes from renderFrame; tick only reports the fade's
// progress, then null once it is done. Static never cycles.
function tick(engineState) {
  const { frame, t } = frameAt(engineState, null);
  return {
    frame,
    cycleBoundary: false,
    cycleProgress: engineState.settled ? null : t,
  };
}

function renderFrame(engineState, nowMs) {
  return frameAt(engineState, nowMs).frame;
}

// A still look can always be drawn faithfully on a preview ('frame'), not
// only suggested ('concept'), however fast its ticks.
function computePreviewMode() {
  return 'frame';
}

// After a pause, a loop shifts the clock stamps it owns, but `startedAt` is
// this engine's own. Without this hook a fade paused halfway snaps to its
// target on resume, because its clock kept running through the pause.
function onResume(engineState, pausedMs) {
  if (engineState && engineState.startedAt != null && pausedMs > 0) {
    engineState.startedAt += pausedMs;
    if (engineState.fadeMs > 0) engineState.settled = false;
  }
}

module.exports = {
  name:            'static',
  defaultTickRate: 10,     // Hz, informational; smoothness comes from renderFrame
  isCyclic:        () => false,
  buildRuntimeState,
  tick,
  renderFrame,
  computePreviewMode,
  onResume,
  // for tests
  _frameAt: frameAt,
};