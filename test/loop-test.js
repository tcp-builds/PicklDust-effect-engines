// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tests for the loop, on a fake clock with an output that records frames.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLoop, beat } = require('../src/loop');
const wash = require('../src/engines/wash');

// Timers fire in time order as the clock is moved forward; at equal times,
// in the order they were made.
function fakeClock(start) {
  let now = start;
  let timers = [];
  let seq = 0;
  return {
    now: () => now,
    setInterval(fn, ms) {
      const t = { fn, ms, next: now + ms, seq: seq++ };
      timers.push(t);
      return t;
    },
    clearInterval(t) { timers = timers.filter(x => x !== t); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = timers.filter(t => t.next <= end)
          .sort((a, b) => a.next - b.next || a.seq - b.seq)[0];
        if (!due) break;
        now = due.next;
        due.next += due.ms;
        due.fn();
      }
      now = end;
    },
  };
}

function captureOutput() {
  return {
    frames: [], opened: 0, closed: 0,
    open() { this.opened++; },
    send(frame) { this.frames.push(frame); },
    close() { this.closed++; },
  };
}

// An engine that records what the loop gives it. A cycle wraps every
// `every` ticks.
function probeEngine(opts) {
  const o = Object.assign({ every: 3 }, opts);
  const log = { ticks: [], renders: [] };
  const engine = {
    log,
    buildRuntimeState: () => ({ n: 0 }),
    tick(state, now) {
      state.n++;
      log.ticks.push({ now, step: state._stepStartedAt, cycle: state._cycleStartedAt });
      const result = {
        frame: { 'light-1': { x: 0.3, y: 0.3, brightness: 0.8, presence: 0.5 } },
        cycleBoundary: state.n % o.every === 0,
      };
      if (o.completeKey) result.cycleComplete = false;
      return result;
    },
  };
  if (o.render) {
    engine.renderFrame = (state, now) => {
      log.renders.push(now);
      return o.render(state, now);
    };
  }
  return engine;
}

const T0 = 1000000;

test('ticks at the scene speed, once at start, and stamps the clock fields', async () => {
  const clock = fakeClock(T0);
  const engine = probeEngine({});
  const output = captureOutput();
  const loop = createLoop({ engine, output, clock, lights: ['light-1'],
    scene: { effectParameters: { speed: 0.5 } } });
  await loop.start();
  assert.equal(output.opened, 1);
  assert.equal(engine.log.ticks.length, 1, 'one tick at start');

  clock.advance(2000);
  const ticks = engine.log.ticks;
  assert.deepEqual(ticks.map(t => t.now - T0), [0, 500, 1000, 1500, 2000]);
  for (const t of ticks) assert.equal(t.step, t.now, '_stepStartedAt is the tick time');

  // _cycleStartedAt: set on the first tick, then moved only after a wrap
  // (ticks 3 and 6 wrap here, so it changes after tick 3, at 1000).
  assert.deepEqual(ticks.map(t => t.cycle - T0), [0, 0, 0, 1000, 1000]);
  await loop.stop();
});

test('sends frames at renderHz, through renderFrame when there is one', async () => {
  const clock = fakeClock(T0);
  const engine = probeEngine({ render: () => ({ 'light-1': { x: 0.4, y: 0.4, brightness: 1 } }) });
  const output = captureOutput();
  const loop = createLoop({ engine, output, clock, renderHz: 50, lights: ['light-1'],
    scene: { effectParameters: { speed: 1 } } });
  await loop.start();
  clock.advance(1000);
  assert.equal(output.frames.length, 51, 'one at start, then every 20 ms');
  assert.equal(engine.log.renders.length, 51);
  assert.equal(engine.log.renders[1] - T0, 20);
  assert.deepEqual(output.frames[10], { 'light-1': { x: 0.4, y: 0.4, brightness: 1 } });
  await loop.stop();
});

test('without renderFrame, sends the tick frame with presence folded in', async () => {
  const clock = fakeClock(T0);
  const output = captureOutput();
  const loop = createLoop({ engine: probeEngine({}), output, clock, lights: ['light-1'],
    scene: { effectParameters: { speed: 1 } } });
  await loop.start();
  clock.advance(100);
  const slot = output.frames[output.frames.length - 1]['light-1'];
  assert.deepEqual(slot, { x: 0.3, y: 0.3, brightness: 0.4 });   // 0.8 * 0.5
  await loop.stop();
});

test('falls back to the tick frame when renderFrame returns nothing or throws', async () => {
  const warn = console.warn;
  const warnings = [];
  console.warn = (m) => warnings.push(m);
  try {
    for (const render of [() => null, () => { throw new Error('boom'); }]) {
      const clock = fakeClock(T0);
      const output = captureOutput();
      const loop = createLoop({ engine: probeEngine({ render }), output, clock,
        lights: ['light-1'], scene: { effectParameters: { speed: 1 } } });
      await loop.start();
      clock.advance(100);
      assert.equal(output.frames.length, 6);
      for (const f of output.frames) assert.equal(f['light-1'].brightness, 0.4);
      await loop.stop();
    }
  } finally {
    console.warn = warn;
  }
  assert.equal(warnings.length, 1, 'a throwing renderFrame warns once');
});

test('stops after `cycles`, sending the last frame and closing the output', async () => {
  const clock = fakeClock(T0);
  const engine = probeEngine({ every: 2 });
  const output = captureOutput();
  const loop = createLoop({ engine, output, clock, cycles: 2, renderHz: 10,
    lights: ['light-1'], scene: { effectParameters: { speed: 1 } } });
  await loop.start();
  clock.advance(10000);
  await loop.done;
  assert.equal(engine.log.ticks.length, 4, 'wraps on ticks 2 and 4, then stops');
  assert.equal(loop.cyclesCompleted, 2);
  assert.equal(output.closed, 1);
  const sent = output.frames.length;
  clock.advance(5000);
  assert.equal(output.frames.length, sent, 'nothing sent after stopping');
});

test('a cycleComplete key, even false, takes precedence over cycleBoundary', async () => {
  const clock = fakeClock(T0);
  const loop = createLoop({ engine: probeEngine({ every: 1, completeKey: true }),
    output: captureOutput(), clock, cycles: 1, lights: ['light-1'],
    scene: { effectParameters: { speed: 1 } } });
  await loop.start();
  clock.advance(5000);
  assert.equal(loop.cyclesCompleted, 0);
  await loop.stop();
});

test('stop() is safe to call twice', async () => {
  const output = captureOutput();
  const loop = createLoop({ engine: probeEngine({}), output, clock: fakeClock(T0),
    lights: ['light-1'], scene: {} });
  await loop.start();
  await Promise.all([loop.stop(), loop.stop()]);
  assert.equal(output.closed, 1);
});

test('runs a real engine: wash flow over nine lights', async () => {
  // Wash reads Date.now() when it builds its state, so start the fake clock there.
  const clock = fakeClock(Date.now());
  const lights = Array.from({ length: 9 }, (_, i) => `light-${i + 1}`);
  const output = captureOutput();
  const loop = createLoop({ engine: wash, output, clock, lights,
    scene: { engine: 'wash', effectParameters: { patch: 'flow', speed: 2,
      colors: ['#f5c57a', '#e8694a', '#a78be8'] } } });
  await loop.start();
  clock.advance(5000);
  await loop.stop();
  assert.equal(output.frames.length, 251);
  for (const f of output.frames) {
    assert.deepEqual(Object.keys(f), lights);
    for (const s of Object.values(f)) {
      assert.ok(s.x > 0 && s.x < 1 && s.y > 0 && s.y < 1 && s.brightness === 1);
    }
  }
  // It moves: the frames at 0.5 s and 1.5 s differ.
  assert.notDeepEqual(output.frames[25], output.frames[75]);
});

// A clock whose timers always fire `lateMs` after they are due, as real
// timers do. `run(until)` fires everything due by then.
function lateClock(start, lateMs) {
  let now = start;
  let timers = [];
  return {
    now: () => now,
    setInterval(fn, ms) { const t = { fn, at: now + ms + lateMs }; timers.push(t); return t; },
    clearInterval(t) { timers = timers.filter(x => x !== t); },
    run(until) {
      for (;;) {
        const due = timers.filter(t => t.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter(x => x !== due);
        now = due.at;
        due.fn();
      }
      now = until;
    },
  };
}

test('beat keeps its deadlines when timers fire late, so it does not drift', () => {
  const clock = lateClock(0, 2);
  const at = [];
  const b = beat(clock, 20, () => at.push(clock.now()));
  clock.run(1000);
  b.cancel();
  // Each run is 2 ms after its deadline (20, 40, 60...), not 2 ms more each
  // time: 49 runs by 1000 ms (the 50th is due at 1000 and fires at 1002).
  assert.equal(at.length, 49);
  at.forEach((t, k) => assert.equal(t, 20 * (k + 1) + 2));
  // A fixed wait repeated instead falls 2 ms further behind each time:
  // runs 22 ms apart, 45 in the same second.
  const drift = [];
  let id = clock.setInterval(function again() { drift.push(clock.now()); id = clock.setInterval(again, 20); }, 20);
  clock.run(2000);
  clock.clearInterval(id);
  assert.equal(drift.length, 45);
});

test('beat starts again from now after falling more than a whole interval behind, with no burst', () => {
  const clock = lateClock(0, 0);
  const at = [];
  // The fifth run stalls for 75 ms, as a busy process might.
  const b = beat(clock, 20, () => {
    at.push(clock.now());
    if (at.length === 5) clock.run(clock.now() + 75);
  });
  clock.run(300);
  b.cancel();
  // Runs at 20..100; the stall ends at 175, more than an interval past the
  // 120 deadline, so the beat restarts from 175 instead of firing the missed
  // 120, 140 and 160 at once.
  assert.deepEqual(at, [20, 40, 60, 80, 100, 195, 215, 235, 255, 275, 295]);
});

test('the loop sends 50 frames a second even when every timer fires late', async () => {
  const clock = lateClock(T0, 2);
  const sent = [];
  const loop = createLoop({ engine: wash, lights: ['a', 'b'], clock,
    scene: { engine: 'wash', effectParameters: { patch: 'flow', speed: 1, colors: ['#ff0000', '#0000ff'] } },
    output: { send: () => sent.push(clock.now()) } });
  await loop.start();
  clock.run(T0 + 10000);
  await loop.stop();
  // The first frame is sent at start; then one at each 20 ms deadline, 2 ms
  // late: 499 by 10 s (the 500th fires at 10.002 s), none drifting.
  assert.equal(sent.length - 1, 499);
  sent.slice(1).forEach((t, k) => assert.equal(t - T0, 20 * (k + 1) + 2));
});
