// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Stack engine: stacks several engines on top of one another in layers, each
// on its own clock and set of lights, and combines their frames with the
// compositor. It has no patches; its layers are other engines' scenes.

'use strict';

// To the loop a stack is one more engine. Give it a small `speed`, such as 0.05
// s (DEFAULT_SCHEDULER_S): the loop ticks it that often, and on each tick the
// stack advances only the layers that are due, each by its own speed. So a 0.3
// s chase and a 1.5 s blink run independently, with at most one stack tick of
// jitter. The stack stamps each layer's _stepStartedAt and _cycleStartedAt
// itself, so every layer's renderFrame runs on its own clock.
//
// Scene:
//   effectParameters: {
//     speed: 0.05,         // how often the stack checks its layers, in seconds
//     floor: 'black',      // or 'clear'; see compositor.js
//     layers: [            // bottom first
//       {
//         scene:   { engine, effectParameters, fixtures },   // any engine but stack
//         opacity: 1,
//         paint:   'color',      // or 'reveal', a mask; see compositor.js
//         loop:    { mode: 'loop' },   // or 'once' / 'repeat' with count: the
//                                      // layer then holds its last frame while
//                                      // the others keep running
//         scope:   ['light-1', ...],   // optional; default: the layer scene's lights
//       },
//     ],
//   }
//   fixtures: [{ id }, ...]   // every light the stack covers
//
// A layer can never reach a light outside the stack's own lights.
//
// Optional layer fields for timed stacks: enterAt and exitAt (ms after the
// stack starts), and edgeIn and edgeOut ({ type: 'dissolve', ms }) to fade a
// layer in or out at those times. A stack with a top-level `length` (ms)
// loops its timeline and reports a cycle at each loop.

const compositor = require('./compositor');

// Required inside a function, not at the top: index.js requires this file, so
// a top-level require back would get index's exports while still empty.
function getRegistry() {
  return require('./index');
}

const color = require('../color');

const DEFAULT_SCHEDULER_S = 0.05;   // fine enough for layers at 0.1 s

function buildRuntimeState(scene, hueFixtures) {
  const ep = (scene && scene.effectParameters) || {};
  const floor = (ep.floor === 'clear') ? 'clear' : 'black';
  // Layers may sit on the scene itself or in effectParameters; the scene wins.
  const layerConfigs = (scene && Array.isArray(scene.layers) && scene.layers.length)
    ? scene.layers
    : (Array.isArray(ep.layers) ? ep.layers : []);

  const fixtureIds = hueFixtures.map(f => f.id);
  const registry = getRegistry();

  const layers = [];
  layerConfigs.forEach((cfg, i) => {
    if (!cfg || !cfg.scene || typeof cfg.scene !== 'object') {
      console.warn(`[Stack] layer ${i}: missing scene record — skipped`);
      return;
    }
    const childScene = cfg.scene;
    const engineName = childScene.engine;
    const engineModule = registry.getEngine(engineName);
    if (!engineModule) {
      console.warn(`[Stack] layer ${i}: unknown engine '${engineName}' — skipped`);
      return;
    }
    if (engineName === 'stack') {
      // The compositor supports nesting; this engine doesn't, so refuse it
      // plainly.
      console.warn(`[Stack] layer ${i}: nested stacks are not supported — skipped`);
      return;
    }

    // Only the stack's own lights are candidates, so scope can't reach further.
    const scopeIds = Array.isArray(cfg.scope) && cfg.scope.length
      ? cfg.scope
      : (childScene.fixtures || []).map(f => f && f.id).filter(Boolean);
    const scopeSet = new Set(scopeIds);
    const childHueFixtures = hueFixtures.filter(f => scopeSet.has(f.id));
    if (!childHueFixtures.length) {
      console.warn(`[Stack] layer ${i} (${engineName}): no lights in scope — layer will contribute nothing`);
    }

    // The same 1.5 s default a loop uses for a single engine
    const speed = Number(childScene.effectParameters && childScene.effectParameters.speed);
    const tickIntervalMs = 1000 * (speed > 0 ? speed : 1.5);

    const loop = (cfg.loop && typeof cfg.loop === 'object') ? cfg.loop : { mode: 'loop' };
    const normLoop = {
      mode: (loop.mode === 'once' || loop.mode === 'repeat') ? loop.mode : 'loop',
      count: Number(loop.count) || 1,
    };
    const dials = {
      loop: normLoop,
      opacity: (cfg.opacity == null) ? 1 : Math.max(0, Math.min(1, cfg.opacity)),
      paint: (cfg.paint === 'reveal') ? 'reveal' : 'color',
      maskSource: (cfg.maskSource === 'brightness') ? 'brightness' : 'presence',
      // Timing fields, copied only when present
      ...(cfg.enterAt != null ? { enterAt: cfg.enterAt } : {}),
      ...(cfg.exitAt != null ? { exitAt: cfg.exitAt } : {}),
      ...(cfg.edgeIn != null ? { edgeIn: cfg.edgeIn } : {}),
      ...(cfg.edgeOut != null ? { edgeOut: cfg.edgeOut } : {}),
    };

    layers.push({
      index: i,
      engineName,
      engineModule,
      engineState: engineModule.buildRuntimeState(childScene, childHueFixtures),
      tickIntervalMs,
      nextTickAt: 0,               // due on the first stack tick
      lastFrame: {},
      cyclesCompleted: 0,
      done: false,                 // finished its once/repeat run; holds its last frame
      exited: false,               // past exitAt
      ...dials,
    });
  });

  return {
    floor,
    fixtureIds,
    layers,
    // Start of the stack's timeline. Entry and exit times are computed from
    // it, never stored, so shifting it after a pause moves them all.
    epochMs: Date.now(),
    // Only for a stack with a `length`. tick needs effectParameters.loop
    // to know whether a loop of the timeline is the last one: the last holds
    // its picture instead of resetting. once ends
    // after one loop, repeat after `count`.
    ...(scene && scene.length != null ? {
      length: scene.length,
      loop: (() => {
        const sl = (scene.effectParameters && scene.effectParameters.loop) || {};
        const mode = (sl.mode === 'once' || sl.mode === 'repeat')
          ? sl.mode : 'loop';
        return { mode, count: Number(sl.count) || 1 };
      })(),
      wrapsDone: 0,
    } : {}),
    // The loop's clock stamps land here and go unused; layers get their own
    // in tick().
  };
}

// Advances every layer that is due and returns the combined tick frames.
// `nowMs` is optional (tests pass it); otherwise Date.now().
function tick(engineState, nowMs) {
  const now = (nowMs != null) ? nowMs : Date.now();
  let epoch = (typeof engineState.epochMs === 'number') ? engineState.epochMs : null;

  // A timed stack loops when `length` has passed. The start moves forward by
  // whole lengths, not to `now`, so lateness doesn't creep into every later
  // loop. Each layer's timing resets: entry and exit, finished runs, last
  // frame, next deadline. Layer engines are not rebuilt; they carry on where
  // they were. The loop point is a hard cut.
  const len = Number(engineState.length);
  const timed = Number.isFinite(len) && len > 0 && epoch != null;
  // A finished run keeps showing its last picture. The loop should stop at
  // the completion signal, so this is a second guard.
  if (timed && engineState.runComplete) {
    return {
      // Fades held at their state at the end of the timeline
      frame: composeLayers(engineState, null, epoch + len),
      cycleBoundary: false,
      cycleProgress: null,
      cycleComplete: false,
    };
  }
  let wrapped = false;
  if (timed && now - epoch >= len) {
    // Reset only if another loop will play. On the last loop a reset would
    // erase the very picture the run should end on, so the completion
    // signal comes with the last frame before the loop point, and nothing is
    // reset.
    const lp = engineState.loop || { mode: 'loop', count: 1 };
    const nextWraps = (engineState.wrapsDone || 0) + 1;
    const final = (lp.mode === 'once' && nextWraps >= 1)
      || (lp.mode === 'repeat' && nextWraps >= lp.count);
    engineState.wrapsDone = nextWraps;
    if (final) {
      engineState.runComplete = true;
      return {
        frame: composeLayers(engineState, null, epoch + len),
        cycleBoundary: true,
        cycleProgress: null,
        cycleComplete: true,
      };
    }
    engineState.epochMs += Math.floor((now - epoch) / len) * len;
    epoch = engineState.epochMs;
    wrapped = true;
    for (const layer of engineState.layers) {
      layer.exited = false;
      layer.done = false;
      layer.cyclesCompleted = 0;
      layer.lastFrame = {};
      layer.nextTickAt = (layer.enterAt != null) ? epoch + layer.enterAt : epoch;
      const cs = layer.engineState;
      if (cs && cs._cycleStartedAt != null) cs._cycleStartedAt = null;
    }
  }

  for (const layer of engineState.layers) {
    if (layer.done) continue;

    // Checked before the due test, so a slow layer leaves on time rather
    // than up to a whole tick late.
    if (!layer.exited && layer.exitAt != null && epoch != null
        && now >= epoch + layer.exitAt) {
      layer.exited = true;
    }
    if (layer.exited) continue;

    // The layer exists from the start but isn't used until enterAt. Its
    // first deadline is set from the timeline, not `now`, so two runs of the
    // same stack enter on the same beat.
    if (layer.enterAt != null && epoch != null) {
      const entryAt = epoch + layer.enterAt;
      if (now < entryAt) continue;
      if (!(Number(layer.nextTickAt) > 0)) layer.nextTickAt = entryAt;
    }

    if (now < layer.nextTickAt) continue;

    // Each deadline moves forward by the layer's interval, not to `now`
    // plus the interval. Otherwise each late tick would push all later beats
    // back, and two runs of the same scene would slowly drift apart. Each beat
    // ticks at its own scheduled time: a layer that missed beats catches up
    // by ticking each one (240 at most), then jumps forward.
    const iv = layer.tickIntervalMs;
    let deadline = (Number(layer.nextTickAt) > 0) ? layer.nextTickAt : now;
    let guard = 0;
    while (now >= deadline && !layer.done) {
      const beatAt = deadline;
      const cs = layer.engineState;
      // The same stamps a loop gives a single engine, at the beat's own time
      if (cs) {
        cs._stepStartedAt = beatAt;
        if (cs._cycleStartedAt == null) cs._cycleStartedAt = beatAt;
      }

      let result;
      try {
        result = layer.engineModule.tick(cs);
      } catch (e) {
        console.warn(`[Stack] layer ${layer.index} (${layer.engineName}) tick threw:`, e.message);
        result = null;
      }
      if (result && result.frame) layer.lastFrame = result.frame;

      if (result && result.cycleBoundary && cs) {
        cs._cycleStartedAt = beatAt;
      }

      // Count cycles for once/repeat, preferring cycleComplete over
      // cycleBoundary, as a loop does.
      const stopSignal = (result && result.cycleComplete != null)
        ? result.cycleComplete
        : (result && result.cycleBoundary);
      if (stopSignal) {
        layer.cyclesCompleted++;
        const m = layer.loop.mode;
        if ((m === 'once' && layer.cyclesCompleted >= 1)
         || (m === 'repeat' && layer.cyclesCompleted >= layer.loop.count)) {
          layer.done = true;   // holds lastFrame; renderFrame no longer runs for it
        }
      }

      deadline += iv;
      if (++guard >= 240) { deadline = now + iv; break; }   // too far behind: jump ahead
    }
    layer.nextTickAt = deadline;
  }

  // A timed stack reports a cycle at each loop, as both cycleBoundary and
  // cycleComplete. An untimed stack must leave the cycleComplete key out
  // entirely: the loop uses cycleComplete whenever the key is present.
  const ret = {
    frame: composeLayers(engineState, null, now),
    cycleBoundary: timed ? wrapped : false,
    cycleProgress: null,
  };
  if (timed) ret.cycleComplete = wrapped;
  return ret;
}

// Each running layer draws through its own renderFrame; a finished layer
// shows its last frame. Then one compose.
function renderFrame(engineState, nowMs) {
  return composeLayers(engineState, (nowMs != null) ? nowMs : Date.now());
}

// The fade weight for a layer with edgeIn or edgeOut of type 'dissolve':
// 0 to 1 over edgeIn.ms after it enters, 1 to 0 over edgeOut.ms before it
// exits, so it is already dark at exitAt. The two multiply. Other edge types
// mean a plain cut.
function _edgeWeight(layer, epoch, eNow) {
  if (epoch == null || eNow == null) return 1;
  let w = 1;
  const ein = layer.edgeIn;
  if (ein && ein.type === 'dissolve' && Number(ein.ms) > 0) {
    const t = (eNow - (epoch + (layer.enterAt != null ? layer.enterAt : 0))) / Number(ein.ms);
    w *= (t <= 0) ? 0 : ((t >= 1) ? 1 : t);
  }
  const eout = layer.edgeOut;
  if (eout && eout.type === 'dissolve' && Number(eout.ms) > 0 && layer.exitAt != null) {
    const t = ((epoch + layer.exitAt) - eNow) / Number(eout.ms);
    w *= (t <= 0) ? 0 : ((t >= 1) ? 1 : t);
  }
  return w;
}

// Combines the layers. With nowMs (from renderFrame) each layer draws through
// its renderFrame; without it (from tick) the last tick frames are used.
// edgeNowMs times the fades separately, so tick can place them, and so a
// finished run can hold them at the end of its timeline.
function composeLayers(engineState, nowMs, edgeNowMs) {
  const inputs = [];
  const epoch = (typeof engineState.epochMs === 'number') ? engineState.epochMs : null;
  const eNow = (edgeNowMs !== undefined) ? edgeNowMs : nowMs;
  for (const layer of engineState.layers) {
    // A layer that has left, or not yet entered, adds nothing. Before entry
    // it has never ticked, so its renderFrame must not run.
    if (layer.exited) continue;
    if (layer.enterAt != null && nowMs != null && epoch != null
        && nowMs < epoch + layer.enterAt) continue;
    let frame = layer.lastFrame;
    if (nowMs != null && !layer.done) {
      const fn = layer.engineModule.renderFrame;
      if (typeof fn === 'function') {
        try {
          const shaped = fn(layer.engineState, nowMs);
          if (shaped && typeof shaped === 'object') frame = shaped;
        } catch (e) {
          console.warn(`[Stack] layer ${layer.index} renderFrame threw:`, e.message);
        }
      }
    }
    const opacity = (layer.edgeIn != null || layer.edgeOut != null)
      ? layer.opacity * _edgeWeight(layer, epoch, eNow)
      : layer.opacity;
    inputs.push({ frame, opacity, paint: layer.paint, maskSource: layer.maskSource });
  }
  return compositor.compose(inputs, {
    floor: engineState.floor,
    fixtureIds: engineState.fixtureIds,
  });
}

// Frames for ending the effect, one per tick: the current picture fades to
// black, color held, then a dark frame. Changes no stack state, though a
// wash drift layer moves its own journeys when drawn.
function buildClearFrames(engineState) {
  const fixtureIds = (engineState && engineState.fixtureIds) || [];
  if (!fixtureIds.length) return [];

  const off = color.emitSlot(null);
  const darkFrame = () => {
    const f = {};
    for (const fid of fixtureIds) f[fid] = off;
    return f;
  };

  // Start from what the lights were showing (each layer's renderFrame), not
  // from the tick frames, which can be a whole color away from a blend in
  // progress.
  let current = null;
  try { current = composeLayers(engineState, Date.now()); }
  catch (_) { current = null; }
  if (!current || !Object.keys(current).length) {
    try { current = composeLayers(engineState, null); }
    catch (_) { current = null; }
  }
  if (!current || !Object.keys(current).length) return [darkFrame()];

  // 40 frames at the default 0.05 s tick: about two seconds. The other
  // engines' four steps would read as a power cut at this tick rate.
  const STEPS = 39;
  const frames = [];
  for (let s = 1; s <= STEPS; s++) {
    const m = 1 - (s / STEPS);
    const f = {};
    for (const fid of fixtureIds) {
      const slot = current[fid] || off;
      f[fid] = { x: slot.x, y: slot.y, brightness: (slot.brightness || 0) * m };
    }
    frames.push(f);
  }
  frames.push(darkFrame());
  return frames;
}

// For a preview: whether the stack can be drawn faithfully ('frame') or only
// suggested ('concept'). The stack's own fast tick is only a check, not
// visible motion, so judge by the layers: 'concept' if any running layer
// ticks faster than `thresholdMs`.
function computePreviewMode(engineState, thresholdMs) {
  const layers = (engineState && engineState.layers) || [];
  const anyFast = layers.some(l => l && !l.done && l.tickIntervalMs > 0
    && l.tickIntervalMs < thresholdMs);
  return anyFast ? 'concept' : 'frame';
}

// After a pause, a loop shifts only the stack's own stamps. Without this, every
// layer would fire at once on resume and pick up its motion from before the
// pause. So shift every layer's deadline and stamps by the pause, and pass
// the pause on to each layer engine's own onResume.
function onResume(engineState, pausedMs) {
  if (!engineState || !(pausedMs > 0)) return;
  // Entry and exit times hang off the start, so this one shift moves them
  // all. Finished and departed layers are shifted too.
  if (typeof engineState.epochMs === 'number') engineState.epochMs += pausedMs;
  for (const layer of (engineState.layers || [])) {
    if (!layer) continue;
    if (layer.nextTickAt > 0) layer.nextTickAt += pausedMs;
    const cs = layer.engineState;
    if (cs) {
      if (cs._stepStartedAt != null) cs._stepStartedAt += pausedMs;
      if (cs._cycleStartedAt != null) cs._cycleStartedAt += pausedMs;
    }
    const hook = layer.engineModule && layer.engineModule.onResume;
    if (typeof hook === 'function') {
      try { hook(cs, pausedMs); }
      catch (e) { console.warn(`[Stack] layer ${layer.index} onResume threw:`, e.message); }
    }
  }
}

module.exports = {
  name:            'stack',
  defaultTickRate: 20,        // Hz: 1 / DEFAULT_SCHEDULER_S
  isCyclic:        () => false,
  buildRuntimeState,
  tick,
  renderFrame,
  computePreviewMode,
  buildClearFrames,
  onResume,
  DEFAULT_SCHEDULER_S,
};