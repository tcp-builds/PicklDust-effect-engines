// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The loop: runs one engine and passes its frames to an output. It knows
// nothing about Hue. ENGINES.md describes what it owes an engine.

'use strict';

const DEFAULT_SPEED_S = 1.5;

const realClock = {
  now: () => Date.now(),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id),
};

// Brightness times presence: what the light should actually show. Presence
// only matters inside a stack; on the way out it folds into brightness.
function foldPresence(frame) {
  const out = {};
  for (const id of Object.keys(frame)) {
    const slot = frame[id];
    if (!slot) continue;
    const p = (slot.presence == null) ? 1 : Math.max(0, Math.min(1, slot.presence));
    out[id] = { x: slot.x, y: slot.y, brightness: (slot.brightness || 0) * p };
  }
  return out;
}

// Runs fn every intervalMs, each time against a deadline counted from the
// start (start + k × interval), as the stack keeps its layers' beats. Timers
// fire a little late; repeating a fixed wait would add each delay to the
// next, and the beat would drift slow (a 20 ms frame timer ran at about 46
// frames a second instead of 50). A run that falls more than a whole
// interval behind starts its beat again from now, rather than firing a burst
// to catch up. Returns { cancel() }.
function beat(clock, intervalMs, fn) {
  let next = clock.now() + intervalMs;
  let id = null;
  let cancelled = false;
  function arm() {
    id = clock.setInterval(() => {
      clock.clearInterval(id);   // one run per timer; the next is armed below
      id = null;
      if (cancelled) return;
      fn();
      if (cancelled) return;
      next += intervalMs;
      if (clock.now() - next >= intervalMs) next = clock.now() + intervalMs;
      arm();
    }, Math.max(0, next - clock.now()));
  }
  arm();
  return {
    cancel() {
      cancelled = true;
      if (id != null) clock.clearInterval(id);
      id = null;
    },
  };
}

// createLoop({ engine, scene, lights, output, renderHz, cycles, clock })
//   engine    an engine module (see src/engines/index.js)
//   scene     { engine, effectParameters, fixtures? }; fixtures defaults to
//             the lights, in order
//   lights    light ids, in order, e.g. ['light-1', 'light-2']
//   output    { open?(), send(frame), close?() }; open and close may be async
//   renderHz  frames per second sent to the output (default 50)
//   cycles    stop after this many cycles; default: run until stop()
//   clock     { now, setInterval, clearInterval }, for tests
//   trace     optional, from createTracer (src/trace.js): told of each tick
//             and each frame sent, to print the numbers behind them
//
// Returns { start(), stop(), done, cyclesCompleted }. `done` resolves once the
// loop has stopped, by stop() or by finishing its cycles.
function createLoop(options) {
  const { engine, lights, output } = options;
  const renderHz = options.renderHz || 50;
  const cycles = (Number(options.cycles) > 0) ? Number(options.cycles) : null;
  const clock = options.clock || realClock;
  const trace = options.trace || null;
  if (!engine || typeof engine.tick !== 'function') throw new Error('createLoop: engine is required');
  if (!output || typeof output.send !== 'function') throw new Error('createLoop: output.send is required');
  if (!Array.isArray(lights) || !lights.length) throw new Error('createLoop: lights must be a non-empty array');

  const scene = Object.assign({}, options.scene);
  if (!Array.isArray(scene.fixtures)) scene.fixtures = lights.map(id => ({ id }));
  const speed = Number(scene.effectParameters && scene.effectParameters.speed);
  const tickMs = 1000 * (speed > 0 ? speed : DEFAULT_SPEED_S);

  let state = null;
  let lastFrame = {};
  let tickTimer = null;
  let renderTimer = null;
  let running = false;
  let stopping = null;
  let renderWarned = false;
  let resolveDone;
  const done = new Promise(r => { resolveDone = r; });

  const loop = {
    cyclesCompleted: 0,
    done,
    start,
    stop,
  };

  function doTick() {
    const now = clock.now();
    // The engine reads these to time motion within a step and within a cycle.
    state._stepStartedAt = now;
    if (state._cycleStartedAt == null) state._cycleStartedAt = now;

    const result = engine.tick(state, now) || {};
    lastFrame = result.frame || {};

    if (result.cycleBoundary) state._cycleStartedAt = now;
    if (trace) trace.tick({ state, result, now });

    // cycleComplete marks where a cycle should end (a chase's head at the far
    // end); cycleBoundary marks where it wraps. Use cycleComplete whenever the
    // engine includes the key.
    const ended = (result.cycleComplete != null) ? result.cycleComplete : result.cycleBoundary;
    if (ended) {
      loop.cyclesCompleted++;
      if (cycles && loop.cyclesCompleted >= cycles) {
        // Send the finished picture before stopping, or the lights would keep
        // the frame before it.
        render();
        stop();
      }
    }
  }

  // renderFrame shapes motion between ticks. When it is missing, returns
  // nothing, or throws, the last tick's frame is sent instead.
  function currentFrame() {
    const fn = engine.renderFrame;
    if (typeof fn === 'function') {
      try {
        const shaped = fn(state, clock.now());
        if (shaped && typeof shaped === 'object') return shaped;
      } catch (e) {
        if (!renderWarned) {
          renderWarned = true;
          console.warn(`renderFrame threw (${e.message}); sending tick frames instead`);
        }
      }
    }
    return lastFrame;
  }

  function render() {
    if (!running) return;
    const frame = foldPresence(currentFrame());
    if (!Object.keys(frame).length) return;
    output.send(frame);
    if (trace) trace.frame(frame, clock.now());
  }

  async function start() {
    if (running || stopping) throw new Error('createLoop: a loop can only start once');
    if (typeof output.open === 'function') await output.open();
    // Built after the output opens: static and timed stacks start their clocks
    // here, and opening a Hue stream can take a second or two.
    state = engine.buildRuntimeState(scene, lights.map(id => ({ id })));
    if (trace) trace.start({ scene, state, now: clock.now(), renderHz });
    running = true;
    // One tick before the first frame, so there is something to send.
    doTick();
    if (!running) return loop;   // finished within one tick
    render();
    tickTimer = beat(clock, tickMs, doTick);
    renderTimer = beat(clock, 1000 / renderHz, render);
    return loop;
  }

  function stop() {
    if (stopping) return stopping;
    running = false;
    if (tickTimer != null) tickTimer.cancel();
    if (renderTimer != null) renderTimer.cancel();
    tickTimer = renderTimer = null;
    if (trace) trace.stop();
    stopping = Promise.resolve()
      .then(() => (typeof output.close === 'function') ? output.close() : undefined)
      .then(() => { resolveDone(); });
    return stopping;
  }

  return loop;
}

module.exports = { createLoop, foldPresence, beat };
