// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tests for examples/demo.js with the looks in examples/demo.json, run on a
// fake clock through the console output: order, durations, the endings, the
// showcase's steady brightness, the stack's sweep, the finale, and the speed
// limits.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { main, runDemo, narrate, describeStack, fitFinale, lightCountNote, HINT, toScene, activeSegments, finaleTimes, finaleParts, segmentMs,
  lastLook, rehearsal, finaleSteps, wrapText } = require('../examples/demo');
const { createConsoleOutput } = require('../src/outputs/console');
const { hexToXY } = require('../src/color');
const { chosenRun } = require('../examples/demo');
const FILE = require('../examples/demo.json');
// Most tests here run with the showcase and the score, so every segment is
// covered; main() still needs --showcase and --score to play them. DEFAULT is
// the run without either, SCORE adds only the score, SHOWCASE only the
// showcase.
const settings = chosenRun(FILE, { score: true, showcase: true });
const DEFAULT = chosenRun(FILE);
const SCORE = chosenRun(FILE, { score: true });
const SHOWCASE = chosenRun(FILE, { showcase: true });
const DEFAULT_SEGS = activeSegments(DEFAULT);
const active = activeSegments(settings);

const HZ = 50;
const LIGHTS = Array.from({ length: 9 }, (_, i) => `light-${i + 1}`);

// Timers fire in time order as the clock moves forward. Date.now follows the
// fake clock too, because some engines read it directly.
function fakeClock(start) {
  let now = start;
  let timers = [];
  let seq = 0;
  return {
    now: () => now,
    setInterval(fn, ms) { const t = { fn, ms, next: now + ms, seq: seq++ }; timers.push(t); return t; },
    clearInterval(t) { timers = timers.filter(x => x !== t); },
    async run(until) {
      for (let k = 0; k < 5; k++) await new Promise(r => setImmediate(r));
      for (;;) {
        const due = timers.filter(t => t.next <= until).sort((a, b) => a.next - b.next || a.seq - b.seq)[0];
        if (!due) break;
        now = due.next;
        due.next += due.ms;
        due.fn();
        for (let k = 0; k < 5; k++) await new Promise(r => setImmediate(r));   // let the demo's awaits run
      }
      now = until;
    },
  };
}

// A small seeded generator in place of Math.random, so wash drift's journeys
// are the same on every run.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Plays the demo, recording every frame with its time and segment. Frames of
// the ending are marked 'end'; `ending` says which ending played.
async function play(opts) {
  const look = (opts && opts.settings) || settings;
  const realNow = Date.now;
  const realRandom = Math.random;
  const clock = fakeClock(realNow());
  Date.now = clock.now;
  Math.random = seeded((opts && opts.seed) || 1);
  const lines = [];
  const consoleOut = createConsoleOutput({ every: 1000, plain: true, stream: { write: s => lines.push(s) } });
  const frames = [];
  const starts = [];
  let closed = 0;
  let segment = -1;
  let ending = null;   // set when the ending begins; later frames belong to it
  const told = [];     // what the demo announced, in order: segments, parts, ending
  const printed = [];  // the terminal's lines, as main() prints them, with their times
  const lights = (opts && opts.lights) || LIGHTS;
  // Wide unless a test sets the width, so most tests see each line whole
  const say = narrate(look, line => printed.push({ line, t: clock.now() }), undefined, lights,
    { width: () => (opts && opts.width) || 200 });
  const output = {
    send(frame) { frames.push({ t: clock.now(), segment: ending ? 'end' : segment, frame }); consoleOut.send(frame); },
    close() { closed++; },
  };
  try {
    const demo = runDemo({ settings: look, output, lights, clock, renderHz: HZ,
      trace: opts && opts.trace,
      onSegment: (seg, i) => {
        segment = i;
        starts.push({ i, name: seg.name, t: clock.now() });
        told.push({ kind: 'segment', text: seg.description, t: clock.now() });
        say.onSegment(seg, i);
      },
      onPart: (p) => { told.push({ kind: 'part', part: p.part, text: p.line, t: clock.now() }); say.onPart(p); },
      onEnd: (how) => { ending = how; told.push({ kind: 'end', how, t: clock.now() }); say.onEnd(how); } });
    const total = activeSegments(look).reduce((s, g) => s + segmentMs(g), 0) + 5000;
    const t0 = clock.now();
    if (opts && opts.stopAfterMs) {
      await clock.run(t0 + opts.stopAfterMs);
      demo.stop();
    }
    await clock.run(t0 + total);
    await demo.done;
    return { frames, starts, closed, lines, t0, ending, told, printed };
  } finally {
    Date.now = realNow;
    Math.random = realRandom;
  }
}

function effective(slot) { return slot.brightness; }

// A visible change: a jump between consecutive frames, in color or
// brightness, too big to be part of a glide. The showcase's fastest glide
// moves xy about 0.05 in one frame; the closest pair of demo colors is about
// 0.14 apart, so 0.1 separates the two. A light that is dark in either frame
// shows no color, so only its brightness can jump.
function jumped(a, b) {
  const lit = effective(a) > 0 && effective(b) > 0;
  return (lit && Math.hypot(a.x - b.x, a.y - b.y) > 0.1)
    || Math.abs(effective(a) - effective(b)) > 0.08;
}

// The most visible changes any one light makes within any 1-second window.
function maxChangesPerSecond(frames) {
  let worst = 0;
  for (const id of (frames.length ? Object.keys(frames[0].frame) : [])) {
    const times = [];
    for (let k = 1; k < frames.length; k++) {
      if (jumped(frames[k - 1].frame[id], frames[k].frame[id])) times.push(frames[k].t);
    }
    for (let a = 0; a < times.length; a++) {
      let b = a;
      while (b < times.length && times[b] < times[a] + 1000) b++;
      worst = Math.max(worst, b - a);
    }
  }
  return worst;
}

// How many times any one light goes from dark to lit within any 1-second window.
function maxOnsPerSecond(frames) {
  let worst = 0;
  for (const id of (frames.length ? Object.keys(frames[0].frame) : [])) {
    const ons = [];
    for (let k = 1; k < frames.length; k++) {
      if (effective(frames[k - 1].frame[id]) === 0 && effective(frames[k].frame[id]) > 0) ons.push(frames[k].t);
    }
    for (let a = 0; a < ons.length; a++) {
      let b = a;
      while (b < ons.length && ons[b] < ons[a] + 1000) b++;
      worst = Math.max(worst, b - a);
    }
  }
  return worst;
}

// Checks a fade ending: about one second of falling brightness, then dark.
function assertFade(frames) {
  const fade = frames.filter(f => f.segment === 'end');
  const lit = fade.filter(f => LIGHTS.some(id => f.frame[id].brightness > 0));
  assert.ok(lit.length >= HZ - 2 && lit.length <= HZ, `fade frames: ${lit.length}`);
  for (let k = 1; k < fade.length; k++) {
    for (const id of LIGHTS) assert.ok(fade[k].frame[id].brightness <= fade[k - 1].frame[id].brightness);
  }
  for (const id of LIGHTS) assert.equal(fade[fade.length - 1].frame[id].brightness, 0);
}

test('plays every segment in order, each for its duration, then ends once', async () => {
  const { frames, starts, closed, lines, t0, ending } = await play();
  assert.deepEqual(starts.map(s => s.name), active.map(s => s.name));
  assert.deepEqual(active.map(s => s.engine).slice(0, 5),
    ['step', 'oscillate', 'wash', 'chase', 'stack']);
  assert.ok(active[5].showcase, 'the showcase follows the engines');
  assert.ok(active[6].finale, 'the finale comes last');
  assert.equal(active.length, 7);

  let expected = t0;
  active.forEach((seg, i) => {
    assert.equal(starts[i].t, expected, `${seg.name} starts on time`);
    if (!seg.finale) assert.ok(seg.duration >= 10 && seg.duration <= 15, `${seg.name}: 10 to 15 s`);
    const n = frames.filter(f => f.segment === i).length;
    const ms = segmentMs(seg);
    assert.ok(Math.abs(n - ms * HZ / 1000) <= 2, `${seg.name}: ${n} frames for ${ms} ms`);
    expected += ms;
  });

  // The ending starts when the finale ends, and closes once.
  assert.equal(ending, settings.end);
  assert.equal(frames.find(f => f.segment === 'end').t, expected, 'the ending starts when the last segment ends');
  for (const id of LIGHTS) assert.equal(frames[frames.length - 1].frame[id].brightness, 0);
  assert.equal(closed, 1);
  assert.ok(lines.length > 60, 'the console output printed');
});

test('with "end": "fade", the demo fades to dark over about a second', async () => {
  const { frames, closed, ending } = await play({ settings: { ...settings, end: 'fade' } });
  assert.equal(ending, 'fade');
  assertFade(frames);
  assert.equal(closed, 1);
});

test('the showcase holds brightness steady and glides without jumps', async () => {
  const { frames } = await play();
  const i = active.findIndex(s => s.showcase);
  const show = frames.filter(f => f.segment === i);
  for (const f of show) for (const id of LIGHTS) assert.equal(f.frame[id].brightness, 1);
  assert.equal(maxChangesPerSecond(show), 0, 'no visible jumps, only gliding');
  // And it really moves: each light covers a lot of color in one second.
  const a = show[0].frame['light-1'], b = show[HZ / 2].frame['light-1'];
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 0.05);
  // Neighbors are out of step.
  assert.notDeepEqual(show[10].frame['light-1'], show[10].frame['light-2']);
});

test('no look goes past the speed limits', async () => {
  const { frames } = await play();
  active.forEach((seg, i) => {
    const f = frames.filter(x => x.segment === i);
    const changes = maxChangesPerSecond(f);
    assert.ok(changes <= 3, `${seg.name}: ${changes} changes in one second`);
    if (seg.engine === 'step') {
      assert.equal(seg.patch, 'rotate');
      assert.ok(changes <= 1, `step: ${changes} changes in one second`);
    }
    if (seg.engine === 'chase') {
      assert.ok(changes <= 2, `${seg.name}: ${changes} changes in one second`);
      assert.ok(maxOnsPerSecond(f) <= 2, `${seg.name}: lights switch on too often`);
    }
    if (seg.engine === 'stack' && !seg.finale) {
      assert.equal(changes, 0, `${seg.name}: every motion glides`);
    }
  });
});

// The stack's sweep: on the way out an amber head lights each light in turn,
// over dark, and the wash fades on behind it; on the way back the head
// passes over the wash and each light fades off one step behind it.
test('the stack: the head uncovers the wash on the way out and covers it on the way back', async () => {
  const { frames } = await play();
  const i = active.findIndex(s => s.engine === 'stack' && !s.finale);
  const sweep = active[i].layers.find(l => l.glide);
  const step = 1000 * sweep.speed, n = LIGHTS.length;
  const f = frames.filter(x => x.segment === i);
  const t0 = f[0].t;
  const at = ms => f.find(x => x.t - t0 >= ms).frame;
  const amber = hexToXY(sweep.colors[0]);
  // The wash on its own (segment 3) plays the same flow from its start, so
  // it gives the wash's color at any time during the stack.
  const w = frames.filter(x => x.segment === active.findIndex(g => g.engine === 'wash'));
  const washAt = ms => w.find(x => x.t - w[0].t >= ms).frame[LIGHTS[0]];
  const lit = (frame, k) => frame[LIGHTS[k]].brightness > 0.5;
  for (let s = 0; s < n; s++) {
    // Halfway through step s on the way out: the lights before the head
    // show the wash, the head is amber over a light that was dark, and the
    // lights ahead are dark.
    const out = at((s + 0.5) * step);
    for (let k = 0; k < s; k++) assert.ok(lit(out, k), `out, step ${s}: light ${k + 1} uncovered`);
    for (let k = s + 1; k < n; k++) assert.equal(out[LIGHTS[k]].brightness, 0, `out, step ${s}: light ${k + 1} dark`);
    // The head mixes a little with the wash rising under it, but stays far
    // nearer amber than the wash's own color.
    const head = out[LIGHTS[s]], wash = washAt((s + 0.5) * step);
    const toAmber = Math.hypot(head.x - amber.x, head.y - amber.y), toWash = Math.hypot(head.x - wash.x, head.y - wash.y);
    assert.ok(toAmber < toWash / 4, `out, step ${s}: the head is amber (${toAmber.toFixed(3)} from amber, ${toWash.toFixed(3)} from the wash)`);
    // At the end of step s on the way back (the head at light n - s), the
    // lights it has passed are dark again, and those before it still lit.
    const back = at((n + s + 1) * step + 1);
    for (let k = 0; k < n - s - 1; k++) assert.ok(lit(back, k), `back, step ${s}: light ${k + 1} still uncovered`);
    for (let k = n - s; k < n; k++) assert.equal(back[LIGHTS[k]].brightness, 0, `back, step ${s}: light ${k + 1} covered`);
  }
  // Every light reaches full brightness, and after one out-and-back all are dark.
  for (let k = 0; k < n; k++) assert.ok(f.some(x => x.frame[LIGHTS[k]].brightness > 0.95), `light ${k + 1} reaches full`);
  const end = at((2 * n + 1) * step - 5);
  for (const id of LIGHTS) assert.equal(end[id].brightness, 0, `${id} dark at the end of the out-and-back`);
});

test('a stack layer\'s own fields go on the layer, not into its engine settings', () => {
  const seg = activeSegments(SLOW).find(s => s.engine === 'stack' && !s.finale);
  const layer = toScene(seg, LIGHTS).effectParameters.layers[1];
  assert.equal(layer.paint, 'reveal');
  assert.equal(layer.scene.engine, 'chase');
  assert.equal(layer.scene.effectParameters.paint, undefined);
  assert.equal(layer.scene.effectParameters.points, 3);
});

// The gliding sweep is built from timed layers, each from the chase engine
// as it is: a forward sweep that reveals, a reverse sweep that paints dark
// one step behind the head, and the head out and back, at its opacity. The
// stack's timeline loops after 2n + 1 steps.
test('the gliding sweep: its timed layers and the stack\'s loop, from the settings', () => {
  const seg = active.find(s => s.engine === 'stack' && !s.finale);
  const sweep = seg.layers.find(l => l.glide);
  const scene = toScene(seg, LIGHTS);
  const step = 1000 * sweep.speed, n = LIGHTS.length;
  assert.equal(scene.length, (2 * n + 1) * step);
  assert.equal(scene.effectParameters.speed, 0.02, 'checked once a frame, so each step starts on time');
  const [under, reveal, cover, out, back] = scene.effectParameters.layers;
  assert.equal(under.scene.engine, 'wash');
  const ep = l => l.scene.effectParameters;
  assert.deepEqual([reveal, cover, out, back].map(l => `${l.scene.engine} ${ep(l).patch} ${ep(l).direction} ${ep(l).curve}`),
    ['chase sweep forward swell', 'chase sweep reverse swell', 'chase spark forward bloom', 'chase spark reverse bloom']);
  for (const l of [reveal, cover, out, back]) assert.equal(ep(l).speed, sweep.speed);
  assert.equal(reveal.paint, 'reveal');
  assert.deepEqual(ep(cover).colors, [{ off: true }], 'the cover paints dark');
  for (const l of [out, back]) {
    assert.deepEqual(ep(l).colors, [sweep.colors[0]]);
    assert.equal(l.opacity, sweep.headOpacity);
  }
  assert.deepEqual([reveal, cover, out, back].map(l => [l.enterAt, l.exitAt]),
    [[0, n * step], [(n + 1) * step, undefined], [0, n * step], [n * step, 2 * n * step]]);
  for (const l of [reveal, cover, out, back]) assert.equal(ep(l).glide, undefined);
  // Only a chase sweep going back and forth can glide.
  assert.throws(() => toScene({ ...seg, layers: [seg.layers[0], { ...sweep, direction: 'forward' }] }, LIGHTS),
    /"glide" works only on a chase sweep going back and forth/);
});

// The stack is segments 4 and 3 combined: the wash as it plays on its own,
// uncovered by segment 4's sweep, whose amber head stays and whose blue
// becomes the wash. The sweep's step is its own, so it doesn't keep time with
// the wash.
test('the stack combines the chase and the wash as they play on their own', () => {
  const chase = active.find(g => g.engine === 'chase');
  const wash = active.find(g => g.engine === 'wash' && !g.showcase);
  const stack = active.find(g => g.engine === 'stack' && !g.finale);
  assert.equal(stack.layers.length, 2);
  const [under, over] = stack.layers;
  for (const k of ['engine', 'patch', 'colors', 'speed']) assert.deepEqual(under[k], wash[k], `wash ${k}`);
  for (const k of ['engine', 'patch', 'direction']) assert.deepEqual(over[k], chase[k], `sweep ${k}`);
  assert.deepEqual(over.colors, chase.colors.slice(0, 1), 'the same amber head, and the wash in place of blue');
  assert.equal(over.paint, 'reveal');
  assert.equal(over.glide, true);
  // Not in unison: steps that never land on the wash's color changes within
  // the look, and an out-and-back that is neither a whole number of colors
  // nor fits a whole number of times into the wash's cycle.
  const n = LIGHTS.length, colorMs = 1000 * wash.speed, cycleMs = colorMs * wash.colors.length;
  const stepMs = 1000 * over.speed, passMs = (2 * n + 1) * stepMs;
  for (let t = stepMs; t < 1000 * stack.duration; t += stepMs) assert.ok(Math.abs(t % colorMs) > 1 && colorMs - (t % colorMs) > 1, `a step at ${t} ms`);
  assert.ok(passMs % colorMs > 1 && cycleMs % passMs > 1, `a pass of ${passMs} ms`);
  assert.ok(passMs <= 1000 * stack.duration, 'one whole out-and-back plays');
  // Within the speed limit: a step of at least half a second.
  assert.ok(over.speed >= 0.5);
  // Only one stack look.
  assert.equal(settings.segments.filter(g => g.engine === 'stack' && !g.finale).length, 1);
});

// The five looks, their colors and their sentences.
test('the looks: step, a two-color sweep, a flow through four colors in 12 s, an amber swell', () => {
  assert.deepEqual(DEFAULT_SEGS.map(g => g.name), ['Step: rotate', 'Oscillate: swell', 'Wash: flow',
    'Chase: sweep, back and forth', 'Stack: chase revealing wash']);
  const [, swell, wash, chase] = DEFAULT_SEGS;
  assert.equal(chase.patch, 'sweep');
  assert.equal(chase.direction, 'pingpong');
  assert.deepEqual(chase.colors, ['#ff8c00', '#0000ff'], 'an amber head painting blue, no red');
  assert.equal(wash.patch, 'flow');
  // No amber in the wash, so the stack's amber head stands out over it.
  assert.deepEqual(wash.colors, ['#0000ff', '#ff00c8', '#ff0000']);
  // Flow's speed is seconds per color, so every color shows within 12 s.
  assert.equal(wash.colors.length * wash.speed, 12);
  // Every light together, at the patch's own shape, two to three swells in 12 s.
  assert.equal(swell.patch, 'swell');
  assert.deepEqual(swell.colors, [{ kelvin: F.bridge.whiteKelvin }], 'the score\'s warm white');
  assert.equal(swell.stagger, undefined);
  assert.equal(swell.curve, undefined);
  assert.ok(swell.duration / swell.speed >= 2 && swell.duration / swell.speed <= 3);
  assert.deepEqual(DEFAULT_SEGS.map(g => g.description), [
    'Colors jump from light to light: red, blue, green and amber, once every 1.2 seconds.',
    'The lights swell to a bright warm white, then quickly dim.',
    'The whole room shifts through blue, magenta and red.',
    'An amber head paints the lights blue, then erases them on its way back.',
    'An amber head paints across the lights, leaving behind it a shifting wash of blue, magenta and red.',
  ]);
});

// The compositor blends the head's color into the wash's the shorter way
// round the hue wheel, so it flips to the other side in one frame if the
// wash passes the hue opposite the head's while a light is blending the two
// (see ENGINES.md, Known issues). Three checks: the wash keeps well clear of
// that hue; while a light blends, the side of the wheel the blend takes never
// changes; and no lit light's hue turns far in one frame.
test('the stack: the amber head over the wash never flips hue', async () => {
  const { xyToOklch } = require('../src/color');
  const { frames } = await play();
  const stack = active.find(g => g.engine === 'stack' && !g.finale);
  const head = hexToXY(stack.layers[1].colors[0]);
  const hHead = xyToOklch(head).h;
  const opposite = hHead + 180;
  const signed = (a, b) => ((a - b + 540) % 360) - 180;   // from b to a, -180 to 180
  const turn = (a, b) => Math.abs(signed(a, b));
  // The wash on its own (segment 3) plays the same flow from its start, so
  // it gives the wash under the head at any time during the stack.
  const wash = frames.filter(x => x.segment === active.findIndex(g => g.engine === 'wash'));
  for (const { frame } of wash) assert.ok(turn(xyToOklch(frame[LIGHTS[0]]).h, opposite) > 15, 'the wash keeps clear of the head\'s opposite');
  const f = frames.filter(x => x.segment === active.indexOf(stack));
  const washAt = k => wash.find(x => x.t - wash[0].t === f[k].t - f[0].t).frame[LIGHTS[0]];
  // The hue difference from the head to the wash: its sign is the side of
  // the wheel the blend takes. It changes sign smoothly where the wash
  // passes the head's own hue, and by a flip where it passes the opposite.
  const diff = k => signed(xyToOklch(washAt(k)).h, hHead);
  const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-4;
  let blends = 0;
  for (let k = 1; k < f.length; k++) {
    const under = washAt(k);
    for (const id of LIGHTS) {
      const a = f[k - 1].frame[id], b = f[k].frame[id];
      // Blending: lit, and neither the head's color nor the wash's alone
      if (b.brightness > 0 && !near(b, head) && !near(b, under)) {
        blends++;
        const flipped = Math.sign(diff(k)) !== Math.sign(diff(k - 1)) && Math.abs(diff(k)) > 90;
        assert.ok(!flipped, `${id} at ${f[k].t - f[0].t} ms: the head's blend flips to the other side of the hue wheel`);
      }
      if (a.brightness > 0 && b.brightness > 0) assert.ok(turn(xyToOklch(a).h, xyToOklch(b).h) < 45, `${id} at ${f[k].t}`);
    }
  }
  assert.ok(blends > 100, `the head blends with the wash (${blends} times)`);
});

// The swell's warm white is read from the score's settings, so the two stay
// matched: the swell plays the very color the score fades to, and follows a
// change to the score's color temperature.
test('the swell plays the score\'s warm white, read from the score\'s settings', async () => {
  const swell = DEFAULT_SEGS.find(g => g.engine === 'oscillate');
  assert.equal(FILE.segments.find(g => g.engine === 'oscillate').colors[0], 'warm white', 'named, not a number');
  const { frames } = await play();
  const i = active.findIndex(g => g.engine === 'oscillate');
  for (const { frame } of frames.filter(x => x.segment === i)) {
    for (const id of LIGHTS) assert.ok(near(frame[id].x, WARM.x) && near(frame[id].y, WARM.y), `${id} warm white`);
  }
  assert.deepEqual(toScene(swell, LIGHTS).effectParameters.color, WARM);
  // Change the score's color temperature and the swell follows, even in a
  // run that leaves the score out.
  const cooler = JSON.parse(JSON.stringify(FILE));
  cooler.segments.find(g => g.finale).finale.bridge.whiteKelvin = 3000;
  const moved = chosenRun(cooler).segments.find(g => g.engine === 'oscillate');
  assert.deepEqual(moved.colors, [{ kelvin: 3000 }]);
  assert.notDeepEqual(toScene(moved, LIGHTS).effectParameters.color, WARM);
});

// The sweep paints on the way out and erases on the way back: on the forward
// leg lights go dark, amber, blue; on the way back, blue, amber, dark.
test('the chase: the amber head leaves blue behind on the way out, and dark on the way back', async () => {
  const { frames } = await play();
  const i = active.findIndex(g => g.engine === 'chase');
  const f = frames.filter(x => x.segment === i);
  const amber = hexToXY('#ff8c00');
  const blue = hexToXY('#0000ff');
  const what = s => (s.brightness === 0 ? 'dark' : (Math.hypot(s.x - amber.x, s.y - amber.y) < 0.02 ? 'amber'
    : (Math.hypot(s.x - blue.x, s.y - blue.y) < 0.02 ? 'blue' : 'other')));
  const middle = 'light-5';
  const seen = [];
  for (const { frame } of f) { const w = what(frame[middle]); if (w !== seen[seen.length - 1]) seen.push(w); }
  assert.ok(!seen.includes('other'), `only amber, blue and dark: ${seen}`);
  // Out: amber then blue; back: amber then dark.
  assert.deepEqual(seen.slice(0, 5), ['dark', 'amber', 'blue', 'amber', 'dark']);
  // Never red.
  for (const { frame } of f) for (const id of LIGHTS) assert.notEqual(what(frame[id]), 'other');
});

test('stop() part way through fades out and closes once', async () => {
  const { frames, starts, closed, ending } = await play({ stopAfterMs: 15000 });
  assert.equal(starts.length, 2, 'stopped during the second segment');
  assert.equal(ending, 'fade');
  assertFade(frames);
  assert.equal(closed, 1);
});

test('stop() during the finale still fades, even though the finale ends with a cut', async () => {
  const before = active.slice(0, -1).reduce((s, g) => s + segmentMs(g), 0);
  const { frames, starts, closed, ending } = await play({ stopAfterMs: before + 4000 });
  assert.equal(starts.length, active.length, 'stopped during the finale');
  assert.equal(ending, 'fade');
  assertFade(frames);
  assert.equal(closed, 1);
});

// The finale on its own, so its times count from 0.
const finaleSeg = active[active.length - 1];
const F = finaleSeg.finale;
const T = finaleTimes(F);
const GROUP_LIGHTS = F.groups.map(w => w.lights.map(n => LIGHTS[n - 1]));

async function playFinale(seed) {
  const r = await play({ settings: { ...settings, segments: [finaleSeg] }, seed });
  const at = f => f.t - r.t0;
  return { ...r, part: r.frames.filter(f => f.segment === 0).map(f => ({ ...f, t: at(f) })), end: r.frames.filter(f => f.segment === 'end') };
}

// Mean brightness over the lights in the groups
const level = frame => GROUP_LIGHTS.flat().reduce((s, id) => s + frame[id].brightness, 0) / GROUP_LIGHTS.flat().length;
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

test('finale groups: exactly one group lit on every frame, in order, in its color, fading up', async () => {
  const { part } = await playFinale();
  const groups = part.filter(f => f.t > T.groupsStart && f.t < T.groupsEnd);
  assert.ok(groups.length >= (T.groupsEnd - T.groupsStart) * HZ / 1000 - 2);
  for (const { t, frame } of groups) {
    // The groups' level rises linearly over the fade-up, then holds at full.
    const up = Math.min(1, (t - T.groupsStart) / F.bridge.groupsFadeUpMs);
    const litGroups = GROUP_LIGHTS.map(ids => ids.every(id => near(frame[id].brightness, up, 1e-9)));
    const darkGroups = GROUP_LIGHTS.map(ids => ids.every(id => frame[id].brightness === 0));
    assert.equal(litGroups.filter(Boolean).length, 1, `one group lit at ${t} ms`);
    assert.equal(darkGroups.filter(Boolean).length, F.groups.length - 1, `the others dark at ${t} ms`);
    // The light moves group to group in the listed order, one switch per switchEvery.
    const expected = Math.floor((t - T.groupsStart) / (F.switchEvery * 1000)) % F.groups.length;
    assert.equal(litGroups.indexOf(true), expected, `group ${expected + 1} at ${t} ms`);
    const xy = hexToXY(F.groups[expected].color);
    for (const id of GROUP_LIGHTS[expected]) {
      assert.ok(near(frame[id].x, xy.x) && near(frame[id].y, xy.y), `${id} in ${F.groups[expected].name}'s color`);
    }
  }
});

test('finale groups: each light changes at most 1.5 times a second', async () => {
  const { part } = await playFinale();
  // After the fade-up, where every switch is a full on or off
  const groups = part.filter(f => f.t >= T.groupsUp && f.t < T.groupsEnd);
  const seconds = (T.groupsEnd - T.groupsUp) / 1000;
  for (const id of LIGHTS) {
    let changes = 0;
    for (let k = 1; k < groups.length; k++) if ((groups[k].frame[id].brightness > 0) !== (groups[k - 1].frame[id].brightness > 0)) changes++;
    assert.ok(changes / seconds <= 1.5, `${id}: ${(changes / seconds).toFixed(2)} changes a second`);
  }
  assert.ok(maxChangesPerSecond(groups) <= 2, 'at most on and off in any one second');
});

test('finale freeze: a cut to every group on, held, then a linear fade', async () => {
  const { part } = await playFinale();
  const before = part.filter(f => f.t < T.groupsEnd).pop();
  const first = part.find(f => f.t === T.groupsEnd);
  assert.equal(before.t, T.groupsEnd - 1000 / HZ);
  assert.ok(near(level(before.frame), 1 / F.groups.length), 'one group lit just before');
  F.groups.forEach((w, i) => {
    for (const id of GROUP_LIGHTS[i]) {
      assert.equal(first.frame[id].brightness, 1, `${id} on in the first freeze frame`);
      const color = hexToXY(w.color);
      assert.ok(near(first.frame[id].x, color.x) && near(first.frame[id].y, color.y), `${id} in ${w.name}'s color`);
    }
  });
  for (const f of part.filter(f => f.t >= T.groupsEnd && f.t <= T.fadeStart)) assert.ok(near(level(f.frame), 1), `held at ${f.t}`);
  // Before the drift arrives, the light is the freeze alone: a straight line.
  for (const f of part.filter(f => f.t >= T.fadeStart && f.t <= T.driftStart)) {
    const expected = 1 - (f.t - T.fadeStart) / F.freezeFadeMs;
    assert.ok(near(level(f.frame), expected, 1e-9), `linear at ${f.t}: ${level(f.frame)} vs ${expected}`);
  }
});

test('finale handoff: the drift starts at its set point, under the freeze, and the room never goes dark', async () => {
  const { part } = await playFinale();
  assert.equal(T.driftStart, T.fadeStart + F.driftStartsAt * F.freezeFadeMs);
  // Over the overlap the light is the freeze's linear fade plus the drift's
  // linear fade-in showing through what the freeze leaves uncovered.
  const overlap = part.filter(f => f.t > T.driftStart && f.t < T.fadeEnd);
  assert.ok(overlap.length > 0, 'the two overlap');
  for (const f of overlap) {
    const freeze = (T.fadeEnd - f.t) / F.freezeFadeMs;
    const drift = (f.t - T.driftStart) / F.driftFadeInMs;
    assert.ok(near(level(f.frame), freeze + (1 - freeze) * drift, 1e-9), `handoff at ${f.t}`);
    assert.ok(level(f.frame) > freeze, 'the drift adds light from its start');
  }
  const handoff = part.filter(f => f.t >= T.fadeStart && f.t <= T.driftFull);
  let lowest = handoff[0];
  for (const f of handoff) {
    for (const id of GROUP_LIGHTS.flat()) assert.ok(f.frame[id].brightness > 0, `${id} lit at ${f.t}`);
    if (level(f.frame) < level(lowest.frame)) lowest = f;
  }
  const expectedLow = (F.freezeFadeMs * (1 - F.driftStartsAt)) / F.driftFadeInMs;
  assert.equal(lowest.t, T.fadeEnd, 'lowest where the freeze has gone');
  assert.ok(near(level(lowest.frame), expectedLow, 1e-9), `lowest ${level(lowest.frame)}`);
  assert.ok(level(lowest.frame) >= 0.2);
});

test('finale drift: brightens to full after the handoff, with no jumps from the freeze on', async () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const { part } = await playFinale(seed);
    const after = part.filter(f => f.t >= T.fadeEnd && f.t <= T.driftFull);
    for (let k = 1; k < after.length; k++) assert.ok(level(after[k].frame) >= level(after[k - 1].frame) - 1e-12, 'brightening');
    assert.ok(near(level(after[after.length - 1].frame), 1, 1e-9), 'full when the fade-in ends');
    for (const f of part.filter(f => f.t >= T.driftFull)) assert.ok(near(level(f.frame), 1, 1e-9), 'held at full until the end');
    const glide = part.filter(f => f.t >= T.groupsEnd);
    assert.equal(maxChangesPerSecond(glide), 0, `seed ${seed}: no jumps from the freeze to the end`);
  }
});

test('finale end: a cut from full to dark, then the stream closes', async () => {
  const { part, end, closed, ending } = await playFinale();
  assert.equal(ending, 'cut');
  const last = part[part.length - 1];
  assert.ok(near(level(last.frame), 1, 1e-9), 'lit up to the last finale frame');
  assert.ok(end.length > 0);
  for (const f of end) for (const id of LIGHTS) assert.equal(f.frame[id].brightness, 0, 'dark from the first ending frame');
  assert.equal(closed, 1);
});

// The bridge, played after the showcase as in the full demo; times count from
// the start of the finale.
const showcaseSeg = active.find(seg => seg.showcase);
const B = F.bridge;

async function playBridge(extra, before = showcaseSeg) {
  const finale = extra ? { ...finaleSeg, finale: { ...F, bridge: { ...B, ...extra } } } : finaleSeg;
  const r = await play({ settings: { ...settings, segments: [before, finale] } });
  const start = r.starts[1].t;
  return { ...r, all: r.frames.filter(f => f.segment !== 'end').map(f => ({ ...f, t: f.t - start })),
    times: finaleTimes(finale.finale) };
}

const WARM = require('../src/color').paletteEntryToXY({ kelvin: B.whiteKelvin });

test('bridge: the showcase glides into warm white with no jumps', async () => {
  const { all } = await playBridge();
  const seam = all.filter(f => f.t >= -1000 && f.t <= T.white);
  assert.ok(seam.some(f => f.t < 0) && seam.some(f => f.t > 0), 'the window spans the seam');
  assert.equal(maxChangesPerSecond(seam), 0, 'a glide, not a jump');
  // The first frame of the finale is the last frame of the showcase.
  const lastShow = all.filter(f => f.t < 0).pop(), firstFinale = all.find(f => f.t >= 0);
  for (const id of LIGHTS) assert.ok(Math.hypot(lastShow.frame[id].x - firstFinale.frame[id].x, lastShow.frame[id].y - firstFinale.frame[id].y) < 0.06);
  const arrived = all.find(f => f.t === T.white);
  for (const id of LIGHTS) {
    assert.ok(near(arrived.frame[id].x, WARM.x) && near(arrived.frame[id].y, WARM.y), `${id} warm white`);
    assert.equal(arrived.frame[id].brightness, 1);
  }
});

// Without the showcase, the score follows the stack, and its bridge
// crossfades from the stack's last frame in the same way.
test('bridge: without the showcase, the stack glides into warm white with no jumps', async () => {
  const stackSeg = active.find(seg => seg.engine === 'stack' && !seg.finale);
  assert.equal(activeSegments(SCORE).slice(-2)[0].name, stackSeg.name, 'the stack plays just before the score');
  const { all } = await playBridge(null, stackSeg);
  const seam = all.filter(f => f.t >= -1000 && f.t <= T.white);
  assert.ok(seam.some(f => f.t < 0) && seam.some(f => f.t > 0), 'the window spans the seam');
  assert.equal(maxChangesPerSecond(seam), 0, 'a glide, not a jump');
  const lastStack = all.filter(f => f.t < 0).pop(), firstFinale = all.find(f => f.t >= 0);
  for (const id of LIGHTS) {
    // A dark light shows no color, so its color is compared only when lit.
    const a = lastStack.frame[id], b = firstFinale.frame[id];
    if (a.brightness > 0 && b.brightness > 0) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 0.06);
    assert.ok(Math.abs(a.brightness - b.brightness) < 0.08);
  }
  const arrived = all.find(f => f.t === T.white);
  for (const id of LIGHTS) {
    assert.ok(near(arrived.frame[id].x, WARM.x) && near(arrived.frame[id].y, WARM.y), `${id} warm white`);
    assert.equal(arrived.frame[id].brightness, 1);
  }
  // Named as a crossfade, as from the showcase.
  assert.equal(finaleParts(F, stackSeg)[0].engines, 'static, crossfade in 2.5 s');
});

test('bridge: warm white holds steady', async () => {
  const { all } = await playBridge();
  const hold = all.filter(f => f.t >= T.white && f.t <= T.whiteFade);
  assert.ok(hold.length >= B.whiteHoldMs * HZ / 1000);
  for (const f of hold) for (const id of LIGHTS) {
    assert.ok(near(f.frame[id].x, WARM.x) && near(f.frame[id].y, WARM.y));
    assert.equal(f.frame[id].brightness, 1);
  }
});

test('bridge: a linear fade from warm white to dark', async () => {
  const { all } = await playBridge();
  const fade = all.filter(f => f.t >= T.whiteFade && f.t <= T.black);
  for (const f of fade) {
    const expected = 1 - (f.t - T.whiteFade) / B.toBlackMs;
    for (const id of LIGHTS) assert.ok(near(f.frame[id].brightness, expected, 1e-9), `linear at ${f.t}`);
  }
  for (const id of LIGHTS) assert.equal(fade[fade.length - 1].frame[id].brightness, 0, 'dark at the end');
});

test('bridge: a dark hold, when set, keeps every light dark until the groups fade up', async () => {
  const { all, times } = await playBridge({ darkHoldMs: 2000 });
  assert.equal(times.groupsStart, times.black + 2000);
  const dark = all.filter(f => f.t >= times.black && f.t <= times.groupsStart);
  assert.ok(dark.length >= 2000 * HZ / 1000);
  for (const f of dark) for (const id of LIGHTS) assert.equal(f.frame[id].brightness, 0);
  const next = all.find(f => f.t > times.groupsStart);
  assert.ok(GROUP_LIGHTS[0].every(id => next.frame[id].brightness > 0), 'then the first group rises');
});

test('bridge: the rate limits hold across every seam', async () => {
  const { all } = await playBridge();
  assert.ok(maxChangesPerSecond(all) <= 3, 'never more than three changes a second');
  // Showcase into white, the hold and the fade to black are all glides.
  assert.equal(maxChangesPerSecond(all.filter(f => f.t >= -2000 && f.t <= T.black)), 0);
  // From dark into the rising groups: at most an on and an off in any second.
  const seam = all.filter(f => f.t >= T.black - 1000 && f.t <= T.groupsUp + 1000);
  assert.ok(maxChangesPerSecond(seam) <= 2);
  assert.ok(maxOnsPerSecond(seam) <= 1);
});

// What the terminal says, for a viewer watching the lights.

test('every segment that plays has a short plain description', () => {
  for (const seg of active) {
    assert.equal(typeof seg.description, 'string', `${seg.name} has a description`);
    assert.ok(seg.description.trim().length > 0);
    const words = seg.description.trim().split(/\s+/).length;
    assert.ok(words <= 22, `${seg.name}: ${words} words`);
  }
  // Disabled looks need one too, so switching them on is enough.
  for (const seg of settings.segments) assert.ok(seg.description, `${seg.name} has a description`);
});

test('descriptions and finale lines are plain text: no color codes or symbols', () => {
  const texts = [
    ...settings.segments.map(s => s.description),
    ...finaleParts(F).map(p => p.line),
    ...Object.values(settings.endLines),
  ];
  for (const text of texts) {
    assert.match(text, /^[A-Za-z0-9 ,.:;'()-]+$/, `plain: ${text}`);
  }
});

test('each description is told as its segment starts, in order', async () => {
  const { told, starts } = await play();
  const said = told.filter(x => x.kind === 'segment');
  assert.deepEqual(said.map(x => x.text), active.map(s => s.description));
  said.forEach((x, i) => assert.equal(x.t, starts[i].t, `${active[i].name}: told as it starts`));
});

// The finale's steps in order, with the time each begins, from demo.json
const STEPS = ['white', 'black', 'groups', 'freeze', 'fade', 'drift', 'hold'];
const STEP_AT = { white: T.white, black: T.whiteFade, groups: T.groupsStart, freeze: T.groupsEnd,
  fade: T.fadeStart, drift: T.driftStart, hold: T.driftFull };

test('the finale lines are told at their steps\' start times, in order, then the ending', async () => {
  const { told, starts, t0 } = await play();
  const finaleStart = starts[starts.length - 1].t;
  const parts = told.filter(x => x.kind === 'part');
  assert.deepEqual(parts.map(x => x.part), STEPS);
  assert.deepEqual(parts.map(x => x.text), STEPS.map(p => F.lines[p]));
  for (const x of parts) assert.equal(x.t - finaleStart, STEP_AT[x.part], `${x.part} at ${STEP_AT[x.part]} ms`);
  // The times follow the settings: the warm white once its crossfade has
  // finished, the hold once the drift is at full.
  assert.equal(STEP_AT.white, F.bridge.toWhiteMs);
  assert.equal(STEP_AT.hold, T.driftStart + F.driftFadeInMs);
  // Everything is told in time order, and the ending comes last, at the cut.
  for (let k = 1; k < told.length; k++) assert.ok(told[k].t >= told[k - 1].t);
  assert.equal(told[told.length - 1].kind, 'end');
  assert.equal(told[told.length - 1].how, 'cut');
  assert.equal(told[told.length - 1].t - finaleStart, T.end);
  assert.ok(t0 <= finaleStart);
});

test('a stop during the finale tells no parts after the stop', async () => {
  const before = active.slice(0, -1).reduce((s, g) => s + segmentMs(g), 0);
  const { told } = await play({ stopAfterMs: before + 4000 });
  const parts = told.filter(x => x.kind === 'part');
  assert.deepEqual(parts.map(x => x.part), ['white'], 'only the step already begun');
  assert.equal(told[told.length - 1].how, 'fade');
});

test('nothing prints between the finale\'s heading and the end of its crossfade to warm white', async () => {
  const { printed, starts } = await play();
  const finaleStart = starts[starts.length - 1].t;
  const heading = printed.findIndex(p => p.line.startsWith(`${active.length}/${active.length}  `));
  // The heading and its description print together, alone.
  assert.equal(printed[heading + 1].line, '     A short score for a performer.');
  assert.equal(printed[heading + 1].t, finaleStart);
  assert.equal(printed[heading + 2].line, '     Warm white.');
  assert.equal(printed[heading + 2].t, finaleStart + F.bridge.toWhiteMs);
  assert.ok(!printed.some(p => p.t > finaleStart && p.t < finaleStart + F.bridge.toWhiteMs));
});

test('the terminal prints each title, its description beneath, the engines in brackets on a line of their own, then the finale steps', async () => {
  const { printed, starts } = await play();
  const text = printed.map(p => p.line);
  const indent = '     ';
  const inner = '        ';
  // Each look: title, description, then its bracket, three further in
  const at = text.indexOf('5/7  Stack: chase revealing wash (12 s)');
  assert.ok(at >= 0);
  assert.deepEqual(text.slice(at + 1, at + 3), [
    `${indent}An amber head paints across the lights, leaving behind it a shifting wash of blue, magenta and red.`,
    `${inner}[stack: chase sweep revealing wash flow beneath]`,
  ]);
  active.filter(s => !s.finale).forEach((seg, i) => {
    const k = text.findIndex(l => l.startsWith(`${i + 1}/${active.length}  ${seg.name}`));
    assert.equal(text[k + 2], `${inner}[${seg.engine === 'stack' ? describeStack(seg, LIGHTS) : `${seg.engine} ${seg.patch}`}]`, seg.name);
  });
  assert.ok(text.includes('6/7  Showcase: every light on its own (12 s)'));
  assert.ok(text.includes(`${inner}[wash carousel]`));
  // The finale's steps, as G wrote them, each with its bracket beneath
  const finale = text.slice(text.indexOf('7/7  Finale: groups, freeze, drift (46 s)'));
  assert.deepEqual(finale, [
    '7/7  Finale: groups, freeze, drift (46 s)',
    `${indent}A short score for a performer.`,
    `${indent}Warm white.`, `${inner}[static, crossfade in 2.5 s]`,
    `${indent}Fade out.`, `${inner}[static, dissolve out 3 s]`,
    `${indent}Red, blue, magenta cut around room.`, `${inner}[step rotate x3, fade up 6 s]`,
    `${indent}All on, colors freeze.`, `${inner}[static, cut]`,
    `${indent}Freeze fades out.`, `${inner}[static, dissolve out 6 s]`,
    `${indent}Drift rises, brightens.`, `${inner}[wash drift, dissolve in 12 s]`,
    `${indent}Hold at full.`, `${inner}[wash drift, 3 s]`,
    `${indent}Cut to black.`, `${inner}[cut]`,
  ]);
  // Each line with its bracket prints at the same instant.
  for (let k = 1; k < printed.length; k++) {
    if (printed[k].line.startsWith(`${inner}[`)) assert.equal(printed[k].t, printed[k - 1].t);
  }
  for (const line of text) assert.doesNotMatch(line, /phase/i, 'no "phase" in anything printed');
  assert.ok(starts.length === active.length);
});

test('wrapping: at spaces, never inside a word, each continuation under the text above', () => {
  assert.deepEqual(wrapText('A bright band travels around the room', 20, '     '),
    ['     A bright band', '     travels around', '     the room']);
  assert.deepEqual(wrapText('Finale: groups, freeze, drift (46 s)', 24, '7/7  ', '     '),
    ['7/7  Finale: groups,', '     freeze, drift (46', '     s)']);
  // Every line fits, and no word is cut.
  const text = 'Each light glides on its own through red, amber, green, blue and magenta, updated about 50 times a second.';
  for (const width of [20, 30, 44, 79]) {
    const lines = wrapText(text, width, '     ');
    for (const l of lines) assert.ok(l.length <= width, l);
    assert.equal(lines.map(l => l.trim()).join(' '), text);
  }
  // Only a word wider than a whole line is broken.
  assert.deepEqual(wrapText('a abcdefghij b', 8, '  '), ['  a', '  abcdef', '  ghij b']);
});

test('the printed lines fit a 45-wide window without breaking a word, and the titles fit on one line', async () => {
  const { printed } = await play({ width: 44 });
  for (const { line } of printed) assert.ok(line.length <= 44, `${line.length}: ${line}`);
  const titles = printed.map(p => p.line).filter(l => /^\d\/\d {2}/.test(l));
  assert.equal(titles.length, active.length);
  for (const t of titles) assert.match(t, /\(\d+ s\)$/, `one line: ${t}`);
  const words = new Set(printed.map(p => p.line).join(' ').split(/\s+/));
  for (const seg of active) for (const w of `${seg.name} ${seg.description}`.split(/\s+/)) assert.ok(words.has(w), `"${w}" whole`);
});

// The engine lines are made from the settings, so these tests work out what
// each should say from demo.json, then change the settings and check again.

// What the stack's brackets should say, worked out from a segment's layers:
// the top layer, how it meets the rest, then the rest, top down.
function expectedStackLine(seg) {
  const name = l => `${l.engine} ${l.patch}`;
  const top = seg.layers[seg.layers.length - 1];
  const rest = seg.layers.slice(0, -1).reverse().map(name).join(' over ');
  if (top.paint === 'reveal') return `stack: ${name(top)} revealing ${rest} beneath`;
  if (top.opacity != null && top.opacity < 1) return `stack: ${name(top)} at ${Math.round(top.opacity * 100)}% over ${rest}`;
  return `stack: ${name(top)} over ${rest}`;
}

test('the stack brackets name its engines and layering from the settings', () => {
  const stacks = settings.segments.filter(seg => seg.engine === 'stack' && !seg.finale);
  assert.equal(stacks.length, 1);
  assert.equal(describeStack(stacks[0], LIGHTS), expectedStackLine(stacks[0]));
  // The gliding sweep is named as the sweep it plays, not by the layers it is built from.
  assert.equal(describeStack(stacks[0], LIGHTS), 'stack: chase sweep revealing wash flow beneath');
  // A color layer at part opacity says so.
  const tinted = { ...stacks[0], layers: [stacks[0].layers[0],
    { engine: 'oscillate', patch: 'tide', colors: ['#ff8c00'], speed: 3, paint: 'color', opacity: 0.6 }] };
  assert.equal(describeStack(tinted, LIGHTS), expectedStackLine(tinted));
  assert.equal(describeStack(tinted, LIGHTS), 'stack: oscillate tide at 60% over wash flow');
  // Changed settings change the words.
  const changed = { ...stacks[0], layers: [
    { ...stacks[0].layers[0], patch: 'drift' },
    { engine: 'chase', patch: 'spark', colors: ['#ff0000'], speed: 1 },
    { engine: 'oscillate', patch: 'breathe', speed: 3, paint: 'reveal', maskSource: 'brightness' },
  ] };
  assert.equal(describeStack(changed, LIGHTS), expectedStackLine(changed));
  assert.equal(describeStack(changed, LIGHTS), 'stack: oscillate breathe revealing chase spark over wash drift beneath');
});

// Seconds as the brackets say them
const s = ms => `${Number((ms / 1000).toFixed(1))} s`;

// What each finale step's bracket should say, from the finale's settings.
// `before` is whether a look plays before it to crossfade from.
function expectedFinaleBrackets(f, before) {
  const b = f.bridge;
  const n = f.groups.length;
  const out = {
    white: `static, ${b.toWhiteMs > 0 ? `${before ? 'crossfade' : 'fade'} in ${s(b.toWhiteMs)}` : 'cut'}`,
    black: `static, ${b.toBlackMs > 0 ? `dissolve out ${s(b.toBlackMs)}` : 'cut out'}`,
    groups: `step rotate x${n}, ${b.groupsFadeUpMs > 0 ? `fade up ${s(b.groupsFadeUpMs)}` : 'cut'}`,
    freeze: 'static, cut',
    fade: `static, dissolve out ${s(f.freezeFadeMs)}`,
    drift: `wash ${f.drift.patch}, dissolve in ${s(f.driftFadeInMs)}`,
    hold: `wash ${f.drift.patch}, ${s(1000 * f.fullHold)}`,
  };
  if (f.rotate === false) delete out.groups;
  return out;
}

test('each finale bracket names the layer that changes at its step, and the time from the settings', () => {
  const check = (f, before) => {
    const expected = expectedFinaleBrackets(f, before);
    const parts = finaleParts(f, before);
    assert.deepEqual(parts.map(p => p.part), Object.keys(expected));
    for (const p of parts) assert.equal(p.engines, expected[p.part], p.part);
  };
  const showcase = active.find(seg => seg.showcase);
  check(F, showcase);
  // Changed settings change the words: no look before, the groups cut in, a
  // longer crossfade and hold, a different drift, uneven groups, no rotation.
  check({ ...F, bridge: { ...F.bridge, groupsFadeUpMs: 0, toWhiteMs: 4000 }, fullHold: 4.5,
    drift: { ...F.drift, patch: 'flow' } }, null);
  assert.equal(finaleParts({ ...F, fullHold: 4.5 }, showcase).find(p => p.part === 'hold').engines, 'wash drift, 4.5 s');
  assert.equal(finaleParts(F, null)[0].engines, 'static, fade in 2.5 s', 'from dark, nothing to crossfade from');
  check(fitFinale(F, 7), showcase);
  check(fitFinale(F, 2), showcase);
});

test('each finale bracket matches the layers running at its step: only the drift during the hold', () => {
  const layers = toScene(finaleSeg, LIGHTS, null).effectParameters.layers;
  // A layer runs from its enterAt (or the start) until its exitAt.
  const runningAt = ms => layers.filter(l => (l.enterAt || 0) <= ms && (l.exitAt == null || l.exitAt > ms));
  const name = l => `${l.scene.engine}${l.scene.effectParameters.patch ? ` ${l.scene.effectParameters.patch}` : ''}`;
  for (const p of finaleSteps(F, active.find(seg => seg.showcase))) {
    // Just after the step begins: what it names is running.
    const now = runningAt(p.at + 1);
    assert.ok(now.some(l => p.engines.startsWith(name(l))), `${p.part}: ${p.engines} is running`);
    if (p.part === 'hold') {
      assert.deepEqual(now.map(name), ['wash drift'], 'only the drift during the hold');
      assert.deepEqual(runningAt(T.end - 1).map(name), ['wash drift']);
    }
  }
  // And as the engines actually ran: the trace's weights in the hold name the drift alone.
});

test('brackets are short: engine and patch, then a few words of motion', () => {
  const texts = [
    ...settings.segments.filter(seg => seg.engine === 'stack' && !seg.finale).map(seg => describeStack(seg, LIGHTS)),
    ...finaleParts(F, active.find(seg => seg.showcase)).map(p => p.engines),
    ...finaleParts(fitFinale(F, 7), null).map(p => p.engines),
  ];
  for (const text of texts) {
    const motion = text.replace(/^stack: /, '')
      .replace(/\b(static|step rotate|wash \w+|oscillate \w+|chase \w+)\b/g, '').trim().split(/[\s,]+/).filter(Boolean);
    assert.ok(motion.length <= 6, `${motion.length} words: ${text}`);
  }
});

test('the engine words are plain text', () => {
  const texts = [
    ...settings.segments.filter(seg => seg.engine === 'stack' && !seg.finale).map(seg => describeStack(seg, LIGHTS)),
    ...finaleParts(F).map(p => p.engines),
  ];
  for (const text of texts) assert.match(text, /^[A-Za-z0-9 ,.:;'()%-]+$/, `plain: ${text}`);
});

// Plain names for the colors in demo.json, as the sentences say them. A color
// missing here fails the test below, so a new color gets a name before it
// can go unchecked. "warm white" is the score's warm white, at its color
// temperature.
const COLOR_NAMES = {
  '#ff0000': 'red', '#ff8c00': 'amber', '#00ff00': 'green', '#0000ff': 'blue',
  '#ff00c8': 'magenta', '#ff00ff': 'magenta',
};
const SCORE_KELVIN = FILE.segments.find(s => s.finale).finale.bridge.whiteKelvin;
const NAMES = [...new Set(Object.values(COLOR_NAMES)), 'warm white'];
const named = entry => {
  if (entry && typeof entry === 'object') {
    assert.equal(entry.kelvin, SCORE_KELVIN, `no plain name for ${JSON.stringify(entry)}`);
    return 'warm white';
  }
  const name = COLOR_NAMES[entry.toLowerCase()];
  assert.ok(name, `no plain name for ${entry}; add it to COLOR_NAMES`);
  return name;
};
// The color names a sentence mentions, in the order it mentions them
const mentioned = text => (text.toLowerCase().match(new RegExp(`\\b(${NAMES.join('|')})\\b`, 'g')) || []);

test('the groups line names the groups\' colors, in order, as set', () => {
  assert.deepEqual(mentioned(F.lines.groups), F.groups.map(w => named(w.color)));
  // A mismatch is caught: change a group's color and the line no longer fits.
  const changed = F.groups.map((w, i) => (i === 1 ? { ...w, color: '#00ff00' } : w));
  assert.notDeepEqual(mentioned(F.lines.groups), changed.map(w => named(w.color)));
});

// Each color once, in the order first named or set
const inOrder = names => names.filter((n, i) => names.indexOf(n) === i);

// The colors a look shows, in order. A stack's layers are read top first, as
// a sentence names what is in front first. A reveal layer paints no color of
// its own, except a gliding sweep's head; and a layer the sentence names by
// its engine ("the shifting wash") without listing its colors is named whole.
function shownColors(seg) {
  if (!seg.layers) return seg.colors;
  const byName = l => new RegExp(`\\b${l.engine}\\b`, 'i').test(seg.description)
    && !(l.colors || []).some(c => mentioned(seg.description).includes(named(c)));
  return [...seg.layers].reverse().flatMap(l => {
    if (l.paint === 'reveal') return l.glide ? l.colors.slice(0, 1) : [];
    return byName(l) ? [] : (l.colors || []);
  });
}

test('each look\'s description names the colors it uses, in their order', () => {
  const looks = [...settings.segments, ...activeSegments(SLOW)].filter(g => !g.finale);
  for (const seg of looks) {
    assert.deepEqual(inOrder(mentioned(seg.description)), inOrder(shownColors(seg).map(named)), seg.name);
  }
  // The order counts: the wash's line read backwards no longer fits.
  const wash = settings.segments.find(g => g.engine === 'wash' && !g.showcase);
  const reversed = [...wash.colors].reverse();
  assert.notDeepEqual(inOrder(mentioned(wash.description)), inOrder(reversed.map(named)));
  // A stack whose sentence doesn't name its wash must name the wash's colors.
  const stack = settings.segments.find(g => g.engine === 'stack' && !g.finale);
  const unnamed = { ...stack, description: 'An amber head sweeps out and back.' };
  assert.notDeepEqual(inOrder(mentioned(unnamed.description)), inOrder(shownColors(unnamed).map(named)));
});

// Other light counts. The finale is designed for nine; others are split into
// three groups as evenly as possible, and under three skip the rotation.

const lightIds = n => Array.from({ length: n }, (_, i) => `light-${i + 1}`);

test('light counts: nine as designed, seven split evenly, two skip the rotation', () => {
  assert.equal(lightCountNote(settings, 9), null);
  assert.deepEqual(fitFinale(F, 9), F);
  const seven = fitFinale(F, 7);
  assert.deepEqual(seven.groups.map(g => g.lights), [[1, 2, 3], [4, 5], [6, 7]]);
  assert.deepEqual(seven.groups.map(g => g.color), F.groups.map(g => g.color));
  assert.equal(lightCountNote(settings, 7),
    'This demo is designed for 9 lights. With 7, the finale splits them into groups of three, two and two.');
  const two = fitFinale(F, 2);
  assert.equal(two.rotate, false);
  assert.deepEqual(two.groups.map(g => g.lights), [[1], [2]]);
  assert.equal(lightCountNote(settings, 2),
    'This demo is designed for 9 lights. With 2, the finale skips its groups taking turns around the room.');
});

for (const n of [9, 7]) {
  test(`${n} lights: the whole demo plays, one group lit at a time, within the limits`, async () => {
    const lights = lightIds(n);
    const { frames, starts, closed, printed } = await play({ lights });
    assert.equal(starts.length, active.length);
    assert.equal(closed, 1);
    const f = fitFinale(F, n);
    const t = finaleTimes(f);
    const groups = f.groups.map(g => g.lights.map(k => lights[k - 1]));
    const finaleStart = starts[starts.length - 1].t;
    const rot = frames.filter(x => x.segment === active.length - 1
      && x.t - finaleStart > t.groupsStart && x.t - finaleStart < t.groupsEnd);
    assert.ok(rot.length > 0);
    for (const { frame } of rot) {
      const lit = groups.filter(ids => ids.every(id => frame[id].brightness > 0));
      const dark = groups.filter(ids => ids.every(id => frame[id].brightness === 0));
      assert.equal(lit.length, 1);
      assert.equal(dark.length, groups.length - 1);
    }
    assert.ok(maxChangesPerSecond(frames.filter(x => x.segment !== 'end')) <= 3);
    assert.ok(printed.some(p => p.line.trim() === '[step rotate x3, fade up 6 s]'));
  });
}

test('2 lights: the demo plays, the finale skips the rotation and still freezes and hands off', async () => {
  const lights = lightIds(2);
  const { frames, starts, closed, printed } = await play({ lights });
  assert.equal(starts.length, active.length);
  assert.equal(closed, 1);
  const f = fitFinale(F, 2);
  const t = finaleTimes(f);
  assert.equal(t.groupsEnd, t.groupsStart, 'no time spent on the rotation');
  const finaleStart = starts[starts.length - 1].t;
  const at = ms => frames.find(x => x.segment === active.length - 1 && x.t - finaleStart === ms).frame;
  for (const id of lights) assert.equal(at(t.groupsEnd)[id].brightness, 1, 'the freeze cuts in on both lights');
  const text = printed.map(p => p.line);
  const lines = text.slice(text.findIndex(l => l.startsWith('7/7'))).join('\n');
  assert.doesNotMatch(lines, /cut around room|step rotate/, 'no line for a rotation that is not running');
  assert.match(lines, /All on, colors freeze\./);
  assert.ok(maxChangesPerSecond(frames.filter(x => x.segment !== 'end')) <= 3);
});

// The start notice: the warning before anything changes, and a pause until
// Enter on a terminal.

const { startNotice, WARNING, PLAY_WARNING, PROMPT, SLOW_PROMPT, SLOW_RETRY, AGAIN_PROMPT } = require('../examples/notice');
const { EventEmitter } = require('node:events');

function fakeTerminal(isTTY = true) {
  const input = new EventEmitter();
  input.isTTY = isTTY;
  input.resume = () => {};
  input.pause = () => {};
  return input;
}

test('the notice waits for Enter on a terminal, and prints the warning first', async () => {
  const printed = [];
  const input = fakeTerminal();
  let settled = null;
  const p = startNotice({ print: l => printed.push(l), input, hint: 'hint' }).then(v => { settled = v; });
  await new Promise(r => setImmediate(r));
  assert.equal(settled, null, 'still waiting');
  assert.deepEqual(printed, [...WARNING, 'hint', PROMPT]);
  input.emit('data', 'x');
  await new Promise(r => setImmediate(r));
  assert.equal(settled, null, 'a key without Enter does nothing');
  input.emit('data', '\n');
  await p;
  assert.equal(settled, true);
});

test('the notice: --yes and input that is not a terminal skip the pause but still warn', async () => {
  for (const opts of [{ yes: true, input: fakeTerminal() }, { input: fakeTerminal(false) }, { input: null }]) {
    const printed = [];
    assert.equal(await startNotice({ print: l => printed.push(l), ...opts }), true);
    assert.deepEqual(printed, WARNING, 'warned, no prompt');
  }
  // Input ending while waiting (Ctrl+D) cancels.
  const input = fakeTerminal();
  const p = startNotice({ print: () => {}, input });
  input.emit('end');
  assert.equal(await p, false);
});

// Runs demo.js's main with a fake terminal and a fake output, on a fake clock.
async function runMain(argv, { tty = true, lights = LIGHTS, settings: look = settings } = {}) {
  const realNow = Date.now;
  const clock = fakeClock(realNow());
  Date.now = clock.now;
  const printed = [];
  const events = [];
  const output = {
    lights,
    open() { events.push('open'); },
    send() {},
    close() { events.push('close'); },
  };
  const stdin = fakeTerminal(tty);
  const done = main(argv, { print: l => printed.push(l), stdin, output, clock, settings: look });
  const finish = async () => {
    await clock.run(clock.now() + activeSegments(look, lights.length).reduce((s, g) => s + segmentMs(g), 0) + 5000);
    await done;
    Date.now = realNow;
  };
  return { printed, events, stdin, done, finish, clock, restore: () => { Date.now = realNow; } };
}

test('demo: nothing opens a stream until Enter is pressed', async () => {
  const r = await runMain(['--showcase', '--score']);
  await new Promise(res => setTimeout(res, 20));
  assert.deepEqual(r.events, [], 'no open while the notice waits');
  assert.ok(r.printed.includes(SLOW_PROMPT), 'the demo offers its slow version');
  assert.ok(r.printed.includes(HINT));
  r.stdin.emit('data', '\n');
  await r.finish();
  assert.deepEqual(r.events, ['open', 'close']);
  assert.ok(r.printed.indexOf(SLOW_PROMPT) < r.printed.findIndex(l => l.startsWith('1/7')));
});

test('demo: cancelling at the notice never opens a stream', async () => {
  const r = await runMain([]);
  r.stdin.emit('end');
  await r.done;
  r.restore();
  assert.deepEqual(r.events, []);
  assert.equal(r.printed[r.printed.length - 1], 'Cancelled; the lights were not touched.');
});

test('demo: --yes, or input that is not a terminal, starts without waiting', async () => {
  for (const [argv, tty] of [[['--yes'], true], [[], false]]) {
    const r = await runMain(argv, { tty });
    await r.finish();
    assert.deepEqual(r.events, ['open', 'close']);
    assert.ok(!r.printed.includes(PROMPT));
    for (const line of WARNING) assert.ok(r.printed.includes(line), 'still warns');
  }
});

test('demo: with seven lights the notice says how the groups are split', async () => {
  const r = await runMain(['--showcase', '--score', '--yes'], { lights: lightIds(7) });
  await r.finish();
  assert.ok(r.printed.includes(lightCountNote(settings, 7)));
  assert.ok(r.printed.indexOf(lightCountNote(settings, 7)) < r.printed.findIndex(l => l.startsWith('1/7')));
});

// play.js: the notice only for looks that flash or move near the limits.

const play_ = require('../examples/play');

async function runPlay(argv, { tty = true } = {}) {
  const printed = [];
  const events = [];
  const clock = fakeClock(Date.now());
  const output = { open() { events.push('open'); }, send() {}, close() { events.push('close'); } };
  const stdin = fakeTerminal(tty);
  let loop = null;
  const done = play_.main(argv, { print: l => printed.push(l), stdin, output, clock, onLoop: l => { loop = l; } });
  return { printed, events, stdin, done, stop: async () => { await new Promise(r => setImmediate(r)); loop.stop(); await done; } };
}

test('play: the gentle default starts with no notice', async () => {
  const r = await runPlay(['--lights', '3']);
  await r.stop();
  assert.ok(!r.printed.includes(PLAY_WARNING[0]));
  assert.deepEqual(r.events, ['open', 'close']);
});

test('play: a step look waits for Enter, and --yes skips the wait', async () => {
  const r = await runPlay(['--engine', 'step', '--lights', '3']);
  await new Promise(res => setTimeout(res, 20));
  assert.deepEqual(r.events, [], 'no open while the notice waits');
  assert.ok(r.printed.includes(PROMPT));
  r.stdin.emit('data', '\n');
  await r.stop();
  assert.deepEqual(r.events, ['open', 'close']);
  const y = await runPlay(['--engine', 'step', '--lights', '3', '--yes']);
  await y.stop();
  assert.ok(y.printed.includes(PLAY_WARNING[0]) && !y.printed.includes(PROMPT));
  // A single look, so its own wording, not the demo's
  assert.deepEqual(PLAY_WARNING, ['Warning: these effects can include flashing and fast changes that can trigger seizures.']);
  assert.ok(!y.printed.includes(WARNING[0]));
  // A chase at 0.5 s per step is near the limit, so it gets the notice too.
  assert.equal(play_.looksFast(play_.buildScene('chase', { speed: 0.5 }, ['a', 'b'])), true);
  assert.equal(play_.looksFast(play_.buildScene('chase', { speed: 0.8 }, ['a', 'b'])), false);
});

// The two trace views: --trace (live, updating in place) and --trace-log
// (plain lines that scroll, one per sample).

const { createTracer } = require('../src/trace');
const { createScreen } = require('./screen');
const compositor = require('../src/engines/compositor');

// A stream that collects what is written; isTTY says whether it can redraw.
function fakeStream(isTTY) {
  const chunks = [];
  return { isTTY, chunks, write(s) { chunks.push(s); return true; }, text() { return chunks.join(''); } };
}

// Plays `look` with a tracer in the given view, collecting its lines.
async function traced(look, { view = 'log', every, tty = false, seed } = {}) {
  const lines = [];
  const stream = fakeStream(tty);
  const realCompose = compositor.compose;
  const trace = createTracer({ view, every, stream, print: l => lines.push(l) });
  const r = await play({ settings: look, trace, seed });
  assert.equal(compositor.compose, realCompose, 'the compositor is left as it was');
  return { ...r, lines, stream, trace };
}

const stamp = line => Number(line.match(/^t (\d+\.\d+)s/)[1]) * 1000;
const NO_CODES = /\x1b|\r/;

test('--trace-log: one plain line per sample, one a second by default, with no cursor or color codes', async () => {
  const look = { ...settings, segments: [active.find(s => s.engine === 'chase')] };
  const { lines, stream } = await traced(look);
  assert.equal(stream.text(), '', 'nothing drawn in place');
  assert.equal(lines.length, 12, 'one line a second for 12 s');
  lines.forEach((l, k) => {
    assert.doesNotMatch(l, NO_CODES);
    assert.equal(stamp(l), 1000 * (k + 1), 'a line each second');
  });
  // A second of activity on one line: what played, the ticks folded together
  // (the first tick, then one each half second), the timing, then every light.
  assert.match(lines[0], /^t 1\.00s \| 1\/1 Chase: sweep, back and forth \| ticks: chase sweep x3 head at step 2 \| 50 frames\/s, 0 late \| light-1 /);
  for (const id of LIGHTS) assert.match(lines[0], new RegExp(`${id} \\d\\.\\d{4},\\d\\.\\d{4} \\d+\\.\\d%`));
  // --every changes the rate.
  const fast = await traced(look, { every: 250 });
  assert.equal(fast.lines.length, 48);
});

test('--trace-log: a stack folds its layers\' ticks, wraps and weights into the line', async () => {
  const look = { ...settings, segments: [active.find(s => s.engine === 'stack' && !s.finale)] };
  const { lines } = await traced(look);
  // On the way out: the reveal and the head step together, the head at its
  // own strength; and the wash changes color, every 4 s, on its own beat.
  const head = active.find(s => s.engine === 'stack' && !s.finale).layers[1].headOpacity.toFixed(4).replace('.', '\\.');
  const third = lines.find(l => l.startsWith('t 3.00s'));
  assert.match(third, /ticks: layer 2 chase sweep head at step 4; layer 4 chase spark head at step 4 \|/);
  assert.match(third, new RegExp(`layers: 1 wash flow 1\\.0000; 2 chase sweep reveal 1\\.0000; 4 chase spark ${head} \\|`));
  assert.ok(lines.some(l => /layer 1 wash flow color 2 of 3/.test(l)), 'the wash\'s color change');
  // On the way back, the cover and the returning head.
  assert.match(lines.find(l => l.startsWith('t 8.00s')), new RegExp(`layers: 1 wash flow 1\\.0000; 3 chase sweep 1\\.0000; 5 chase spark ${head} \\|`));
  // As the out-and-back starts again, the wraps.
  assert.match(lines.find(l => l.startsWith('t 12.00s')), /layer 2 chase sweep head at step 9 \(wraps\); layer 4 chase spark head at step 9 \(wraps\)/);
});

test('--trace-log: the finale handoff shows both fade weights, matching the timing', async () => {
  const look = { ...settings, segments: [finaleSeg] };
  const { lines } = await traced(look, { every: 500 });
  const during = lines.filter(l => /fades: /.test(l) && stamp(l) > T.driftStart && stamp(l) < T.fadeEnd);
  assert.ok(during.length >= 4);
  for (const l of during) {
    const t = stamp(l);
    const drift = Number(l.match(/\d wash drift in (\d\.\d+)/)[1]);
    const freeze = Number(l.match(/\d static out (\d\.\d+)/)[1]);
    assert.ok(Math.abs(drift - (t - T.driftStart) / F.driftFadeInMs) < 1e-3, l);
    assert.ok(Math.abs(freeze - (T.fadeEnd - t) / F.freezeFadeMs) < 1e-3, l);
  }
  // The groups fade up too, all three at the same weight.
  const rising = lines.find(l => stamp(l) === T.groupsStart + 3000);
  assert.match(rising, /fades: 2 step rotate in 0\.5000; 3 step rotate in 0\.5000; 4 step rotate in 0\.5000/);
});

// A terminal of the given size for the live view, drawn on a screen model
// (test/screen.js) so what is left on screen can be read back.
function fakeTerminalOut(wide, rows) {
  const screen = createScreen(wide, rows);
  const chunks = [];
  const out = new EventEmitter();
  Object.assign(out, { isTTY: true, wide, rows, chunks, screen,
    getWindowSize() { return [this.wide, this.rows]; },
    write(text) { chunks.push(text); screen.write(text); return true; } });
  return out;
}

// The blocks drawn, as lists of lines: each draw writes its lines after a
// carriage return and a line clear. Color codes are taken out unless `raw`.
const SGR = /\x1b\[[\d;]*m/g;
const blocksOf = (chunks, raw = false) => chunks.filter(c => c.includes('\x1b[2K'))
  .map(c => c.split('\r\x1b[2K').slice(1).map(l => l.replace(/\n(\x1b\[J)?$/, ''))
    .map(l => (raw ? l : l.replace(SGR, ''))));

// The live view at a given size, through a stack segment and the finale, as
// the demo runs it, with the descriptions printed above the block.
async function liveRun(wide, rows, segments) {
  const out = fakeTerminalOut(wide, rows);
  const said = [];
  const trace = createTracer({ view: 'live', stream: out, print: (l) => out.write(`${l}\n`) });
  const look = { ...settings, segments };
  const realNow = Date.now;
  const realRandom = Math.random;
  const clock = fakeClock(realNow());
  Date.now = clock.now;
  Math.random = seeded(1);
  try {
    const say = (line) => { said.push(line); trace.say(line); };
    const demo = runDemo({ settings: look, output: { send() {} }, lights: LIGHTS, clock, renderHz: HZ, trace,
      ...narrate(look, say, undefined, LIGHTS, { rule: () => '-'.repeat(wide - 1), width: () => wide - 1 }) });
    await clock.run(clock.now() + activeSegments(look).reduce((n, g) => n + segmentMs(g), 0) + 5000);
    await demo.done;
    say('Done; the lights are dark.');
  } finally { Date.now = realNow; Math.random = realRandom; }
  return { out, said, trace, blocks: blocksOf(out.chunks) };
}

const stackSeg = active.find(s => s.engine === 'stack' && !s.finale);
const HEADING = /^t +\d+\.\ds( {2}\d+ fps +\d+ late)?$/;
const LIGHT_LINE = id => new RegExp(`^${id} {2}x \\d\\.\\d{4} {2}y \\d\\.\\d{4} {2}[ \\d]{3}%$`);
const PICTURE = /^[.\-+*]+( [.\-+*]+)*$/;
// When a block was drawn, in ms, from its heading
const tOf = b => Number(b[0].match(/^t +(\d+\.\d)s/)[1]) * 1000;
const during = (blocks, from, to) => blocks.filter(b => tOf(b) >= from && tOf(b) < to);

test('--trace: on a terminal, a short block that updates in place: time, ticks, weights, picture, a line per light', async () => {
  const { blocks, trace } = await liveRun(55, 24, [stackSeg]);
  assert.equal(trace.view, 'live');
  // Four times a second for 12 s, and again beneath each of the lines
  // printed after it appeared (the ending's line and bracket, and "Done").
  assert.equal(blocks.length, 48 + 3);
  // The last block while the stack ran
  const last = during(blocks, 11000, 12000).filter(b => b.length === 4 + LIGHTS.length).pop();
  // The heading keeps the time and the timing only; the title above names the look.
  assert.match(last[0], /^t {2}11\.\ds {2}50 fps {2}0 late$/);
  // ASCII only: the layers are parted by " | "
  // On the way back, the wash and the cover; the lines keep the width they
  // had with three layers, cut to the window.
  assert.match(last[1], /^wash \d\/3( \(wraps\)| {8}) \| cover head +\d+ +…$/);
  assert.match(last[2], /^wash 1\.00 {2}cover 1\.00 *$/);
  assert.match(last[3], PICTURE);
  assert.equal(last[3].length, LIGHTS.length, 'a character per light');
  for (let k = 0; k < LIGHTS.length; k++) assert.match(last[4 + k], LIGHT_LINE(LIGHTS[k]));
  for (const b of blocks) for (const l of b) assert.match(l, /^[\x20-\x7e…]*$/, `ASCII: ${l}`);
  assert.match(blocks[blocks.length - 1][0], /^t {2}12\.\ds/);
});

test('--trace: a single engine shows its position, and no weights line', async () => {
  const { blocks } = await liveRun(55, 24, [active.find(s => s.engine === 'step')]);
  const last = during(blocks, 11000, 12000).pop();
  assert.equal(last.length, 3 + LIGHTS.length);
  assert.match(last[1], /^step \d\/\d( \(wraps\)| {8})$/);
  assert.match(last[2], PICTURE);
});

test('--trace: every line keeps its width from one draw to the next', async () => {
  const looks = active.filter(s => !s.finale);
  const { blocks } = await liveRun(55, 24, looks);
  const finale = await liveRun(55, 24, [finaleSeg]);
  // Within a look whose layers don't change, every line keeps exactly its
  // width. (A look's first draws, before its engines have ticked, can be
  // shorter, and the draw at its very end belongs to the next.)
  let start = 0;
  for (const seg of looks) {
    const all = during(blocks, start + 500, start + segmentMs(seg) - 250);
    const mine = all.filter(b => b.length === Math.max(...all.map(x => x.length)));
    assert.ok(mine.length > 40, seg.name);
    for (const b of mine) assert.deepEqual(b.map(l => l.length), mine[0].map(l => l.length), `${seg.name}: ${b[1]}`);
    start += segmentMs(seg);
  }
  const hold = during(finale.blocks, T.driftFull + 250, T.end);
  assert.ok(hold.length > 8);
  for (const b of hold) assert.deepEqual(b.map(l => l.length), hold[0].map(l => l.length));
  // Within a step of the finale, a line never narrows; it widens only when
  // a layer joins (the drift joining the fading freeze).
  const marks = [0, T.white, T.whiteFade, T.groupsStart, T.groupsEnd, T.fadeStart, T.driftStart, T.driftFull, T.end];
  for (let m = 0; m + 1 < marks.length; m++) {
    const run = during(finale.blocks, marks[m] + 250, marks[m + 1]);
    for (let k = 1; k < run.length; k++) {
      if (run[k].length !== run[k - 1].length) continue;
      run[k].forEach((line, i) => assert.ok(line.length >= run[k - 1][i].length, `${run[k - 1][i]} -> ${line}`));
    }
  }
});

test('--trace: the picture row has a character per light, tracking its brightness', () => {
  const { levelChar } = require('../src/trace');
  assert.deepEqual([0, 0.019, 0.02, 0.2, 0.339, 0.34, 0.5, 0.669, 0.67, 1].map(levelChar),
    ['.', '.', '-', '-', '-', '+', '+', '+', '*', '*']);
  const out = fakeTerminalOut(55, 24);
  const trace = createTracer({ view: 'live', stream: out, plain: true });
  const levels = [0, 0.1, 0.5, 1];
  const frame = {};
  levels.forEach((b, i) => { frame[`light-${i + 1}`] = { x: 0.5, y: 0.4, brightness: b }; });
  for (let t = 0; t <= 260; t += 20) trace.frame(frame, t);
  let block = blocksOf(out.chunks, true).pop();
  assert.equal(block[2], '.-+*');
  // The row follows the lights as they change.
  levels.reverse().forEach((b, i) => { frame[`light-${i + 1}`] = { x: 0.5, y: 0.4, brightness: b }; });
  for (let t = 280; t <= 520; t += 20) trace.frame({ ...frame }, t);
  block = blocksOf(out.chunks, true).pop();
  assert.equal(block[2], '*+-.');
});

test('--trace: in the finale the picture row puts a space between groups', async () => {
  const { blocks } = await liveRun(55, 24, [finaleSeg]);
  const groups = during(blocks, T.groupsStart + 250, T.groupsEnd).filter(b => b.length === 4 + LIGHTS.length);
  assert.ok(groups.length > 20);
  for (const b of groups) assert.match(b[3], /^[.\-+*]{3} [.\-+*]{3} [.\-+*]{3}$/);
  // At full, one group lit and the others dark
  for (const b of during(groups, T.groupsUp + 300, T.groupsEnd)) {
    assert.ok(['*** ... ...', '... *** ...', '... ... ***'].includes(b[3]), b[3]);
  }
  // Its width never changes in the finale.
  for (const b of blocks.filter(x => x.length >= 3 + LIGHTS.length)) {
    assert.equal(b.find(l => PICTURE.test(l) && l.includes(' ')).length, LIGHTS.length + 2);
  }
});

test('--trace: the picture row is drawn in each light\'s color: 24-bit, the nearest of 256, or plain', () => {
  const { colorDepth, nearest256 } = require('../src/trace');
  assert.equal(colorDepth({ COLORTERM: 'truecolor' }, false), '24bit');
  assert.equal(colorDepth({ COLORTERM: '24bit' }, false), '24bit');
  assert.equal(colorDepth({}, false), '256');
  assert.equal(colorDepth({ COLORTERM: 'truecolor', NO_COLOR: '1' }, false), 'none');
  assert.equal(colorDepth({ COLORTERM: 'truecolor', NO_COLOR: '' }, false), '24bit', 'an empty NO_COLOR counts as unset');
  assert.equal(colorDepth({ COLORTERM: 'truecolor' }, true), 'none', '--plain');
  assert.equal(nearest256(255, 0, 0), 196);
  assert.equal(nearest256(0, 0, 255), 21);
  assert.equal(nearest256(128, 128, 128), 244);
  const red = hexToXY('#ff0000');
  const draw = (env, plain) => {
    const out = fakeTerminalOut(55, 24);
    const trace = createTracer({ view: 'live', stream: out, env, plain });
    const frame = { a: { x: red.x, y: red.y, brightness: 0.5 }, b: { x: red.x, y: red.y, brightness: 0 } };
    for (let t = 0; t <= 260; t += 20) trace.frame(frame, t);
    return blocksOf(out.chunks, true).pop()[2];
  };
  // Red, taken at full brightness so a dim light still shows its hue; the
  // dark light's "." has no color.
  assert.equal(draw({ COLORTERM: 'truecolor' }), '\x1b[38;2;255;0;0m+\x1b[0m.');
  assert.equal(draw({}), '\x1b[38;5;196m+\x1b[0m.');
  assert.equal(draw({ NO_COLOR: '1', COLORTERM: 'truecolor' }), '+.');
  assert.equal(draw({ COLORTERM: 'truecolor' }, true), '+.');
});

test('--trace: the finale\'s weights: freeze and drift while one hands to the other, the drift alone in the hold', async () => {
  const { blocks } = await liveRun(55, 24, [finaleSeg]);
  const both = during(blocks, T.driftStart + 250, T.fadeEnd);
  assert.ok(both.length > 8);
  for (const b of both) {
    assert.match(b[1], /^drift \| freeze *$/);
    assert.match(b[2], /^drift \d\.\d\d {2}freeze \d\.\d\d *$/);
  }
  assert.ok(during(blocks, T.groupsStart + 250, T.groupsEnd).some(b => /^groups \d\/3/.test(b[1])),
    'three group layers on the same step read once');
  const hold = during(blocks, T.driftFull + 250, T.end);
  for (const b of hold) {
    assert.equal(b[1].trim(), 'drift');
    assert.equal(b[2].trim(), 'drift 1.00');
    assert.equal(b[3], '*** *** ***', 'every light at full');
  }
});

for (const [wide, rows] of [[45, 24], [55, 24], [40, 20], [80, 24]]) {
  test(`--trace at ${wide}x${rows}: no word split, no block line wraps, one rule per segment, no copy of the block left`, async () => {
    const { out, said, blocks } = await liveRun(wide, rows, [stackSeg, finaleSeg]);
    for (const b of blocks) {
      for (const line of b) assert.ok(line.length <= wide - 1, `${line.length}: ${line}`);
      assert.ok(b.length <= rows - 1, 'the block fits the window');
    }
    // Every printed line fits too, so nothing wraps at all.
    for (const l of said) assert.ok(l.length <= wide - 1, `${l.length}: ${l}`);
    assert.equal(out.screen.wraps, 0);
    // No word is split: every word of every text printed is whole on some line.
    const words = new Set(said.join(' ').split(/\s+/));
    const texts = [stackSeg, finaleSeg].flatMap(g => [g.name, g.description]).concat(finaleParts(F).map(p => p.line));
    for (const w of texts.join(' ').split(/\s+/)) assert.ok(words.has(w) || words.has(`${w}`), `"${w}" kept whole`);
    // Continuation lines line up under the text above.
    for (let k = 1; k < said.length; k++) {
      if (/^ {5}\S/.test(said[k - 1]) && /^ {5}\S/.test(said[k])) continue;
      assert.match(said[k], /^(-+|\d\/\d {2}\S.*| {5}\S.*| {8}\S.*|Done; the lights are dark\.)$/, said[k]);
    }
    // One rule per segment, right above its title; the block has none.
    const rule = '-'.repeat(wide - 1);
    const history = out.screen.history();
    assert.equal(history.filter(l => l === rule).length, 2);
    history.forEach((l, i) => { if (l === rule) assert.match(history[i + 1], /^\d\/\d {2}/); });
    assert.ok(!history.some((l, i) => l === '' && history[i + 1] === rule), 'no blank line above a rule');
    // Everything that ever reached the screen, scrolled off or not: one
    // heading, one picture row and one line per light, the block's final draw.
    assert.equal(history.filter(l => HEADING.test(l)).length, 1, 'one heading');
    assert.equal(history.filter(l => /^[.\-+*]{3}( [.\-+*]{3})+$/.test(l)).length, 1, 'one picture row');
    for (const id of LIGHTS) assert.equal(history.filter(l => l.startsWith(`${id}  x`)).length, 1, id);
    // The printed lines sit above the block, in order, none lost.
    const top = history.join('\n');
    let at = 0;
    for (const l of said) { const k = top.indexOf(l, at); assert.ok(k >= at, l); at = k; }
    assert.ok(at < top.indexOf(history.find(l => HEADING.test(l))), 'the block is beneath the last line printed');
  });
}

test('--trace: every line is cut to the window\'s width, ending in "…"', () => {
  const out = fakeTerminalOut(20, 40);
  const trace = createTracer({ view: 'live', stream: out, plain: true });
  const frame = {};
  for (let i = 1; i <= 30; i++) frame[`light-${i}`] = { x: 0.3127, y: 0.329, brightness: 1 };
  for (let t = 0; t <= 260; t += 20) trace.frame(frame, t);
  const [block] = blocksOf(out.chunks);
  assert.equal(block[0], 't   0.3s  50 fps  …');
  assert.equal(block[2], `${'*'.repeat(18)}…`);
  assert.equal(block[3], 'light-1   x 0.3127…');
  for (const l of block) assert.ok(l.length <= 19);
});

test('--trace: too tall for the window, the weights go, then the ticks, then the picture; then the log, said once', async () => {
  // Heading, ticks, weights, picture and nine lights: 13 lines, plus a row for the cursor
  for (const [rows, height] of [[14, 13], [13, 12], [12, 11], [11, 10]]) {
    const { blocks, out } = await liveRun(55, rows, [stackSeg]);
    const b = during(blocks, 11000, 12000).pop();
    assert.equal(b.length, height, `${rows} rows`);
    assert.equal(b.some(l => /^wash 1\.00/.test(l)), height >= 13, 'weights');
    assert.equal(b.some(l => /cover head/.test(l)), height >= 12, 'ticks');
    assert.equal(b.some(l => /^[.\-+*]{9}$/.test(l)), height >= 11, 'picture');
    assert.match(b[0], HEADING);
    for (let k = 0; k < LIGHTS.length; k++) assert.match(b[height - LIGHTS.length + k], LIGHT_LINE(LIGHTS[k]));
    assert.equal(out.screen.history().filter(l => HEADING.test(l)).length, 1);
  }
  const { out, trace } = await liveRun(55, 10, [stackSeg]);
  assert.equal(trace.view, 'log');
  const history = out.screen.history();
  assert.equal(history.filter(l => l.startsWith('The window is too short')).length, 1);
  assert.equal(out.chunks.filter(c => /^t \d+\.\d\ds \| /.test(c)).length, 12, 'the log\'s own rate, one a second');
  assert.ok(!out.chunks.some(c => c.includes('\x1b[2K')), 'nothing drawn in place');
  assert.ok(!out.chunks.some(c => c.includes('\x1b[38')), 'the log stays plain');
});

test('--trace: a resize redraws the block at once, fitted to the new size', () => {
  const out = fakeTerminalOut(80, 24);
  const trace = createTracer({ view: 'live', stream: out });
  trace.label('1/7 Chase: sweep');
  const frame = {};
  for (const id of LIGHTS) frame[id] = { x: 0.3127, y: 0.329, brightness: 1 };
  for (let t = 0; t <= 260; t += 20) trace.frame(frame, t);
  const old = blocksOf(out.chunks).pop();
  const before = out.chunks.length;
  out.wide = 20;
  out.emit('resize');
  assert.equal(out.chunks.length, before + 1, 'drawn again straight away');
  const block = blocksOf(out.chunks).pop();
  for (const l of block) assert.ok(l.length <= 19, l);
  // At 20 wide a terminal that rewraps splits each old line wider than
  // 20 over two rows, so the redraw moves up over all of them.
  const rowsThen = old.reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 20)), 0);
  assert.ok(rowsThen > old.length);
  assert.ok(out.chunks[before].startsWith(`\x1b[${rowsThen}A`));
});

test('--trace: other text prints above the live block, which is drawn again beneath it', () => {
  const out = fakeTerminalOut(55, 24);
  const trace = createTracer({ view: 'live', stream: out, plain: true, print: () => { throw new Error('not used when live'); } });
  const frame = { a: { x: 0.3, y: 0.3, brightness: 1 } };
  for (let t = 0; t <= 300; t += 20) trace.frame(frame, t);
  trace.say('1/7  Step: rotate (12 s)');
  const said = out.chunks[out.chunks.length - 2];
  assert.equal(said, '\x1b[4A\r\x1b[J1/7  Step: rotate (12 s)\n');
  assert.deepEqual(out.screen.screen().slice(0, 5), ['1/7  Step: rotate (12 s)', 't   0.3s  50 fps  0 late', '-', '*', 'a  x 0.3000  y 0.3000  100%']);
});

test('--trace falls back to the log when the output is not a terminal that can redraw', async () => {
  const look = { ...settings, segments: [active.find(s => s.engine === 'chase')] };
  const { lines, stream, trace } = await traced(look, { view: 'live', tty: false });
  assert.equal(trace.view, 'log');
  assert.equal(stream.text(), '', 'nothing drawn in place');
  assert.equal(lines[0], 'The output can\'t update in place, so the trace prints plain lines instead (as --trace-log).');
  const samples = lines.slice(1);
  assert.equal(samples.length, 12, 'the log\'s own rate, one a second');
  for (const l of samples) assert.doesNotMatch(l, NO_CODES);
});

test('demo: --trace with output that is not a terminal prints the plain log', async () => {
  const look = { ...settings, segments: [active.find(s => s.engine === 'chase')] };
  const realNow = Date.now;
  const clock = fakeClock(realNow());
  Date.now = clock.now;
  const printed = [];
  const stdout = fakeStream(false);
  const output = { lights: LIGHTS, send() {} };
  try {
    const done = main(['--trace', '--yes'], { print: l => printed.push(l), stdin: null, stdout, output, clock, settings: look });
    await clock.run(clock.now() + 20000);
    await done;
  } finally { Date.now = realNow; }
  assert.equal(stdout.text(), '');
  assert.ok(printed.includes('The output can\'t update in place, so the trace prints plain lines instead (as --trace-log).'));
  assert.ok(printed.filter(l => /^t \d+\.\d\ds \| /.test(l)).length >= 12);
  assert.ok(!printed.includes(HINT), 'no hint when a trace is already on');
});

// Runs main() on a fake clock with the given flags, printing to `printed`.
// `steps(api)` drives it: api.run(ms) moves the clock on.
async function mainOnClock(argv, { look, stdin = null, stdout = fakeStream(false), steps } = {}) {
  const realNow = Date.now;
  const clock = fakeClock(realNow());
  Date.now = clock.now;
  const printed = [];
  const demos = [];
  const frames = [];
  const t0 = clock.now();
  const output = { lights: LIGHTS, send(f) { frames.push({ t: clock.now() - t0, frame: f }); } };
  try {
    const done = main(argv, { print: l => printed.push(l), stdin, stdout, output, clock,
      settings: look || { ...settings, segments: [active.find(s => s.engine === 'chase')] }, onDemo: d => demos.push(d) });
    const run = ms => clock.run(clock.now() + ms);
    if (steps) await steps({ run, printed, demos });
    else await run(activeSegments(look || settings).reduce((n, g) => n + segmentMs(g), 0) + 5000);
    await done;
  } finally { Date.now = realNow; }
  return { printed, demos, frames };
}

test('separators: a dashed rule directly above each segment\'s title, none between the finale\'s steps', async () => {
  const { printed } = await mainOnClock(['--showcase', '--score', '--yes', '--console'], { look: settings });
  const segs = activeSegments(settings);
  // Not a terminal: the rule is 79 wide, as for an 80-wide window.
  const rule = '-'.repeat(79);
  const at = printed.map((l, i) => (l === rule ? i : -1)).filter(i => i >= 0);
  assert.equal(at.length, segs.length, 'one per segment, the finale included');
  at.forEach((i, k) => {
    assert.notEqual(printed[i - 1], '', 'no blank line above');
    assert.ok(printed[i + 1].startsWith(`${k + 1}/${segs.length}  ${segs[k].name}`), printed[i + 1]);
  });
  assert.ok(!printed.includes(''), 'no blank lines at all');
});

test('separators: as wide as the terminal, less one, so a rule never wraps', async () => {
  const stdout = { ...fakeStream(true), getWindowSize: () => [55, 24] };
  const { printed } = await mainOnClock(['--yes', '--console'], { stdout });
  assert.ok(printed.includes('-'.repeat(54)));
  assert.ok(!printed.some(l => /^-+$/.test(l) && l.length !== 54));
});

test('on a 45-wide terminal every printed line fits, the warning included, and no word is split', async () => {
  const stdout = { ...fakeStream(true), getWindowSize: () => [45, 24] };
  const { printed } = await mainOnClock(['--showcase', '--score', '--yes', '--console', '--plain'], { look: settings, stdout });
  const prose = printed.filter(l => !/^ +\d+\.\ds {2}light-/.test(l));   // the console's own value lines aside
  for (const l of prose) assert.ok(l.length <= 44, `${l.length}: ${l}`);
  const words = new Set(prose.join(' ').split(/\s+/));
  for (const w of [...WARNING, 'Done; the lights are dark.'].join(' ').split(/\s+/)) assert.ok(words.has(w), `"${w}" whole`);
  // Written to a file or a pipe there is no window: lines stay whole.
  const piped = await mainOnClock(['--showcase', '--score', '--yes', '--console'], { look: settings });
  assert.deepEqual(piped.printed.slice(0, WARNING.length), WARNING);
});

test('separators: --trace-log reads in sections, a rule before each segment among the log lines', async () => {
  const look = { ...settings, segments: [active.find(s => s.engine === 'step'), active.find(s => s.engine === 'chase')] };
  const { printed } = await mainOnClock(['--yes', '--trace-log'], { look });
  const rule = '-'.repeat(79);
  const i = printed.indexOf(rule);
  const j = printed.indexOf(rule, i + 1);
  assert.ok(i >= 0 && j > i, 'two rules');
  assert.ok(printed.slice(i, j).some(l => /^t \d+\.\d\ds \| 1\/2 /.test(l)), 'the first segment\'s log lines in its section');
  assert.ok(printed.slice(j).some(l => /^t \d+\.\d\ds \| 2\/2 /.test(l)), 'the second\'s after its rule');
  assert.match(printed[j + 1], /^2\/2 {2}Chase/);
});

test('--again: at the end, asks to run again on a terminal; Enter runs it again, and input ending quits', async () => {
  const stdin = fakeTerminal();
  const { printed, demos } = await mainOnClock(['--yes', '--again'], { stdin, steps: async ({ run, printed, demos }) => {
    await run(20000);
    assert.equal(demos.length, 1);
    assert.equal(printed[printed.length - 1], AGAIN_PROMPT);
    assert.equal(printed[printed.length - 2], 'Done; the lights are dark.');
    stdin.emit('data', '\n');
    await run(20000);
    assert.equal(demos.length, 2, 'ran again');
    stdin.emit('end');
  } });
  assert.equal(printed.filter(l => l === AGAIN_PROMPT).length, 2);
  assert.equal(demos.length, 2);
  assert.equal(AGAIN_PROMPT, 'Press Enter to run again, or Ctrl+C to quit.');
});

test('--again: never asked without the flag, or when input is not a terminal', async () => {
  for (const [argv, stdin] of [[['--yes'], fakeTerminal()], [['--yes', '--again'], fakeTerminal(false)], [['--yes', '--again'], null]]) {
    const { printed, demos } = await mainOnClock(argv, { stdin });
    assert.ok(!printed.includes(AGAIN_PROMPT), argv.join(' '));
    assert.equal(demos.length, 1);
    assert.equal(printed[printed.length - 1], 'Done; the lights are dark.');
  }
});

// Rehearsing part of the demo: --only <n> and --from <n>

const SEGS = activeSegments(settings);
const headings = printed => printed.filter(l => /^\d\/\d {2}/.test(l)).map(l => l.slice(0, 3));

test('rehearsal: --only and --from take a segment number; a bad one is a plain error listing the segments', () => {
  assert.equal(rehearsal([], settings), null);
  assert.deepEqual(rehearsal(['--only', '7'], settings), { first: 6, only: true });
  assert.deepEqual(rehearsal(['--from', '1'], settings), { first: 0, only: false });
  const list = SEGS.map((g, i) => `  ${i + 1}  ${g.name}`).join('\n');
  for (const [argv, start] of [
    [['--only', '9'], '--only needs a segment number from 1 to 7, not "9".'],
    [['--from', '0'], '--from needs a segment number from 1 to 7, not "0".'],
    [['--only', '2.5'], '--only needs a segment number from 1 to 7, not "2.5".'],
    [['--from'], '--from needs a segment number from 1 to 7.'],
    [['--only', '1', '--from', '2'], 'Use --only or --from, not both.'],
  ]) {
    assert.throws(() => rehearsal(argv, settings), (e) => {
      assert.equal(e.message, `${start} The segments:\n${list}`);
      assert.equal(e.constructor.name, 'UserError');
      return true;
    }, argv.join(' '));
  }
});

test('rehearsal: a bad value stops before the notice, with nothing sent', async () => {
  const printed = [];
  await assert.rejects(main(['--showcase', '--score', '--only', '9', '--yes'], { print: l => printed.push(l), stdin: null, settings,
    output: { lights: LIGHTS, open() { throw new Error('opened'); }, send() { throw new Error('sent'); } } }),
  /--only needs a segment number from 1 to 7, not "9"\. The segments:\n {2}1 {2}Step: rotate/);
  assert.deepEqual(printed, [], 'not even the notice');
});

test('rehearsal: --only 7 plays just the finale, after the notice, starting from the showcase\'s last frame as in the full run', async () => {
  const { printed, frames } = await mainOnClock(['--showcase', '--score', '--only', '7', '--yes', '--console'], { look: settings });
  assert.deepEqual(printed.slice(0, WARNING.length), WARNING, 'the notice still shows');
  assert.deepEqual(headings(printed), ['7/7']);
  assert.ok(!printed.some(l => l.startsWith('Starting from dark')));
  // The finale's warm white crossfades from the showcase, as named.
  assert.ok(printed.includes('        [static, crossfade in 2.5 s]'));
  // The full run on the same clock: the finale's frames are the same, from the first.
  const full = await mainOnClock(['--showcase', '--score', '--from', '6', '--yes', '--console'], { look: settings });
  const showMs = segmentMs(SEGS[5]);
  // The finale's first frame goes out the instant the showcase ends.
  const finaleFull = full.frames.filter(f => f.t >= showMs).map(f => ({ ...f, t: f.t - showMs }));
  const lastShow = full.frames.filter(f => f.t < showMs).pop().frame;
  const ahead = await lastLook(SEGS[5], LIGHTS);
  // The same to rounding: the two runs start at different clock times.
  for (const id of LIGHTS) for (const key of ['x', 'y', 'brightness']) {
    assert.ok(Math.abs(ahead[id][key] - lastShow[id][key]) < 1e-6, `worked out ahead: ${id} ${key}`);
  }
  assert.ok(frames.length > 100);
  for (let k = 0; k < 100; k++) {
    for (const id of LIGHTS) {
      for (const key of ['x', 'y', 'brightness']) {
        assert.equal(frames[k].t, finaleFull[k].t);
        assert.ok(Math.abs(frames[k].frame[id][key] - finaleFull[k].frame[id][key]) < 1e-6, `${id} ${key} at ${frames[k].t} ms`);
      }
    }
  }
  // Lit from the first frame: the warm white glides from the showcase, not up from dark.
  assert.ok(LIGHTS.every(id => frames[0].frame[id].brightness > 0.9));
});

test('rehearsal: --from 6 plays the showcase and the finale', async () => {
  const { printed, frames } = await mainOnClock(['--showcase', '--score', '--from', '6', '--yes', '--console'], { look: settings });
  assert.deepEqual(headings(printed), ['6/7', '7/7']);
  assert.equal(printed.filter(l => l === '-'.repeat(79)).length, 2, 'a rule before each');
  assert.ok(frames[frames.length - 1].t >= segmentMs(SEGS[5]) + T.end);
});

test('rehearsal: when the look before can\'t be worked out ahead, the segment starts from dark and says so in one line', async () => {
  // A drift look, made here: its random paths can't be worked out ahead.
  const driftSeg = { name: 'Wash: drift', description: 'Each light drifts on its own path through amber and red.',
    engine: 'wash', patch: 'drift', colors: ['#ff8c00', '#ff0000'], speed: 3, duration: 12 };
  const look = { ...settings, segments: [driftSeg, finaleSeg] };
  const { printed, frames } = await mainOnClock(['--showcase', '--score', '--only', '2', '--yes', '--console'], { look });
  const notes = printed.filter(l => l.startsWith('Starting from dark'));
  assert.deepEqual(notes, [`Starting from dark: the look before it (1/2 ${driftSeg.name}) can't be worked out ahead.`]);
  assert.ok(LIGHTS.every(id => frames[0].frame[id].brightness < 0.05), 'dark at the start');
  assert.ok(printed.includes('        [static, fade in 2.5 s]'), 'nothing to crossfade from: it fades in');
  assert.ok(!printed.some(l => l.includes('crossfade')));
  // Segments that don't follow the one before start as they always do, with no note.
  const plain = await mainOnClock(['--showcase', '--score', '--only', '1', '--yes', '--console'], { look });
  assert.ok(!plain.printed.some(l => l.startsWith('Starting from dark')));
});

test('rehearsal: works with --again and --trace', async () => {
  const stdin = fakeTerminal();
  const stdout = fakeTerminalOut(55, 24);
  const { demos, printed } = await mainOnClock(['--showcase', '--score', '--only', '7', '--yes', '--again', '--trace'], { look: settings, stdin, stdout, steps: async ({ run }) => {
    await run(T.end + 5000);
    stdin.emit('data', '\n');
    await run(T.end + 5000);
    stdin.emit('end');
  } });
  assert.equal(demos.length, 2, 'the finale twice');
  const blocks = blocksOf(stdout.chunks);
  assert.ok(blocks.length > 100);
  // The finale's heading each time, before the block appears or above it
  const shown = [...printed, ...stdout.screen.history()];
  assert.equal(shown.filter(l => /^7\/7 {2}Finale/.test(l)).length, 2);
  assert.ok(!shown.some(l => /^[1-6]\/7 {2}/.test(l)));
});

test('the hint names both views', () => {
  assert.equal(HINT, 'To watch the values: --trace (updating in place) or --trace-log (plain scrolling lines).');
});

test('either trace view changes nothing the lights get', async () => {
  const look = { ...settings, segments: [active.find(s => s.engine === 'stack' && !s.finale), finaleSeg] };
  const plain = await play({ settings: look, seed: 3 });
  // Times from each run's own start, since each fake clock starts at the real time
  const rel = r => r.frames.map(f => ({ ...f, t: f.t - r.t0 }));
  for (const opts of [{ view: 'log' }, { view: 'live', tty: true }]) {
    const withTrace = await traced(look, { ...opts, seed: 3 });
    assert.deepEqual(rel(withTrace), rel(plain), opts.view);
  }
});

test('trace: late frames are counted', () => {
  const lines = [];
  const trace = createTracer({ view: 'log', print: l => lines.push(l) });
  const frame = { a: { x: 0.3, y: 0.3, brightness: 1 } };
  // 50 Hz, with two gaps of 60 ms in the first second
  for (let t = 0; t <= 1000; t += 20) if (![300, 320, 600, 620].includes(t)) trace.frame(frame, t);
  assert.deepEqual(lines, ['t 1.00s | 46 frames/s, 2 late | a 0.3000,0.3000 100.0%']);
});

test('the groups run 30 switches: a 6 s fade-up, then 9 s at full', () => {
  assert.equal(F.switches, 30);
  assert.equal((T.groupsEnd - T.groupsUp) / 1000, 9, 'seconds at full level');
  assert.equal((T.groupsUp - T.groupsStart) / 1000, 6, 'seconds fading up');
});

test('finale hold: the drift holds at full for fullHold seconds, still moving, then the cut', async () => {
  assert.equal(F.fullHold, 3);
  assert.equal(T.end - T.driftFull, 3000);
  assert.equal(T.end, 45500);
  const { part, end, told, t0 } = await playFinale(2);
  const hold = part.filter(f => f.t >= T.driftFull);
  assert.ok(hold.length >= 3000 * HZ / 1000 - 1, 'frames all through the hold');
  // Every light at full on every frame of the hold
  for (const f of hold) for (const id of LIGHTS) assert.ok(near(f.frame[id].brightness, 1, 1e-9), `${id} at ${f.t} ms`);
  // Still below full just before the hold: the hold starts where the fade-in ends.
  const before = part.filter(f => f.t < T.driftFull && f.t > T.driftFull - 500);
  for (const f of before) assert.ok(level(f.frame) < 1);
  // The colors keep moving.
  const moved = LIGHTS.some(id => hold[0].frame[id].x !== hold[hold.length - 1].frame[id].x);
  assert.ok(moved, 'the drift keeps moving through its colors');
  // The cut comes right after: the first ending frame, at the end, is dark.
  assert.ok(hold[hold.length - 1].t >= T.end - 1000 / HZ, 'held to the end');
  assert.ok(end[0].t - t0 <= T.end + 1000 / HZ);
  for (const id of LIGHTS) assert.equal(end[0].frame[id].brightness, 0);
  const cut = told.find(x => x.kind === 'end');
  assert.equal(cut.t - t0, T.end, '"Cut to black." prints as the cut comes');
});

test('the finale prints as 46 s', async () => {
  const { printed } = await play();
  assert.ok(printed.some(p => p.line === '7/7  Finale: groups, freeze, drift (46 s)'));
});

test('play: the stack preset is a band over a wash, and glides', async () => {
  const scene = play_.buildScene('stack', {}, LIGHTS);
  const [under, top] = scene.effectParameters.layers;
  assert.equal(`${under.scene.engine} ${under.scene.effectParameters.patch}`, 'wash flow');
  assert.equal(`${top.scene.engine} ${top.scene.effectParameters.patch}`, 'oscillate tide');
  assert.equal(top.paint, 'reveal');
  assert.equal(top.maskSource, 'brightness');
  assert.equal(top.scene.effectParameters.stagger, 100);
  assert.ok(!scene.effectParameters.layers.some(l => l.scene.effectParameters.patch === 'comet'));
  assert.equal(play_.looksFast(scene), false, 'gentle: no notice');
  // Played for 12 s on a fake clock: no jumps, and never dark.
  const { getEngine } = require('../src/engines');
  const { createLoop } = require('../src/loop');
  const clock = fakeClock(Date.now());
  const frames = [];
  const realNow = Date.now;
  Date.now = clock.now;
  try {
    const loop = createLoop({ engine: getEngine('stack'), scene, lights: LIGHTS, clock,
      output: { send: f => frames.push({ t: clock.now(), frame: f }) } });
    await loop.start();
    await clock.run(clock.now() + 12000);
    await loop.stop();
  } finally { Date.now = realNow; }
  assert.equal(maxChangesPerSecond(frames), 0);
  for (const { frame } of frames) for (const id of LIGHTS) assert.ok(frame[id].brightness >= 0.19);
});

// The demo's options: --help, unknown options, --output console, --lights

test('demo --help lists every option it takes, and starts nothing', async () => {
  const { HELP } = require('../examples/demo');
  const printed = [];
  await main(['--help'], { print: l => printed.push(l), stdin: null, settings,
    output: { lights: LIGHTS, open() { throw new Error('opened'); }, send() {} } });
  assert.deepEqual(printed, [HELP]);
  for (const f of ['--console', '--output', '--lights', '--plain', '--every', '--trace', '--trace-log', '--slow', '--showcase', '--score', '--manual', '--no-off', '--only', '--from',
    '--yes', '--again', '--debug', '--help']) assert.match(HELP, new RegExp(`^ {2}${f}\\b`, 'm'), f);
});

test('demo: an unknown option is an error, before the notice', async () => {
  for (const [argv, re] of [[['--bogus'], /Unknown option "--bogus"/], [['--output', 'lamp'], /--output must be console or hue/],
    [['--lights', '0', '--console'], /--lights must be/], [['--lights', '6'], /--lights is for --console/]]) {
    const printed = [];
    await assert.rejects(main(argv, { print: l => printed.push(l), stdin: null, settings }), re, argv.join(' '));
    assert.deepEqual(printed, [], argv.join(' '));
  }
});

test('demo: --output console is the same as --console, and --lights sets how many lights it draws', async () => {
  const run = async (argv) => {
    const lines = [];
    const stdout = fakeStream(false);
    const clock = fakeClock(Date.now());
    const realNow = Date.now;
    Date.now = clock.now;
    try {
      const done = main([...argv, '--yes', '--only', '4', '--plain'], { print: l => lines.push(l), stdin: null, stdout, clock, settings });
      await clock.run(clock.now() + 15000);
      await done;
    } finally { Date.now = realNow; }
    return [...lines, stdout.text()].join('\n');
  };
  const a = await run(['--console']);
  const b = await run(['--output', 'console']);
  assert.equal(a.replace(/\d+\.\d+s/g, ''), b.replace(/\d+\.\d+s/g, ''));
  assert.ok(/light-9/.test(a));
  const six = await run(['--showcase', '--score', '--console', '--lights', '6']);
  assert.ok(six.includes(lightCountNote(settings, 6)), 'the light-count note');
  assert.ok(/light-6/.test(six) && !/light-7/.test(six));
});

// The slow version: no flashing and no cuts (demo.json's "slow" block)

const { slowVersion, SLOW_LINE } = require('../examples/demo');
const SLOW = slowVersion(settings);
const SLOW_SEGS = activeSegments(SLOW);

test('the warning reads as one line, for whoever is running or watching', () => {
  assert.deepEqual(WARNING, ['Warning: this demo includes flashing and fast effects that can trigger seizures.']);
  assert.equal(SLOW_PROMPT, 'Press Enter to start, type slow and press Enter for a slow version with no flashing, or Ctrl+C to cancel.');
});

test('the slow version leaves out step, plays chase as a gliding spark, slows the showcase, and fades at the end', () => {
  assert.deepEqual(SLOW_SEGS.map(g => g.engine), ['oscillate', 'wash', 'chase', 'stack', 'wash', 'stack']);
  assert.ok(SLOW_SEGS[4].showcase && SLOW_SEGS[4].speed > active.find(g => g.showcase).speed);
  assert.equal(SLOW.end, 'fade');
  assert.ok(SLOW.crossfadeMs >= 1000);
  // The chase: a spark whose curve is dark at both ends of every step
  const chase = SLOW_SEGS.find(g => g.engine === 'chase');
  assert.deepEqual([chase.name, chase.patch, chase.curve], ['Chase: spark', 'spark', 'bloom']);
  assert.ok(Math.PI / (chase.speed * HZ) <= 0.025, 'the steepest part of the curve is within the speed check');
  assert.equal(active.find(g => g.engine === 'chase').patch, 'sweep', 'the normal chase is as it was');
  const f = SLOW_SEGS[5].finale;
  assert.ok(f.crossfadeMs > 0 && f.freezeFadeInMs > 0);
  assert.ok(f.crossfadeMs <= f.switchEvery * 1000, 'each turn is fully up before the next begins');
  assert.ok(f.freezeFadeInMs <= f.holdMs, 'the freeze is fully up before it starts fading');
  // The normal version is untouched.
  assert.equal(settings.end, 'cut');
  assert.equal(active.length, 7);
  assert.throws(() => slowVersion({ ...settings, slow: { segments: { Nowhere: {} } } }), /names a segment "Nowhere"/);
});

// Every frame of a run, as one stream, checked against the thresholds above
// and against a gentler rate: no light's brightness moves faster than about
// its full range in a second, and no color faster than about a fifth of the
// way across the color range in a second.
function assertNoCuts(frames, what) {
  assert.equal(maxChangesPerSecond(frames), 0, `${what}: no jumps`);
  assert.equal(maxOnsPerSecond(frames.slice(1).filter((f, k) => {
    const a = frames[k].frame;
    return LIGHTS.some(id => a[id].brightness === 0 && f.frame[id].brightness > 0.08);
  })), 0, `${what}: nothing switches on`);
  for (let k = 1; k < frames.length; k++) {
    for (const id of LIGHTS) {
      const a = frames[k - 1].frame[id], b = frames[k].frame[id];
      assert.ok(Math.abs(a.brightness - b.brightness) <= 0.025, `${what}: ${id} brightness moves too fast at ${frames[k].t}`);
      if (a.brightness > 0 && b.brightness > 0) {
        assert.ok(Math.hypot(a.x - b.x, a.y - b.y) <= 0.02, `${what}: ${id} color moves too fast at ${frames[k].t}`);
      }
    }
  }
}

test('the slow version: no cuts and no light switching on or off, from dark at the start to dark at the end', async () => {
  for (const seed of [1, 2, 3]) {
    const { frames, starts, ending } = await play({ settings: SLOW, seed });
    assert.deepEqual(starts.map(x => x.name), SLOW_SEGS.map(g => g.name));
    assert.equal(ending, 'fade');
    // The segments' seams and the ending included: one stream, start to end.
    assertNoCuts(frames, `seed ${seed}`);
    for (const id of LIGHTS) {
      assert.equal(frames[0].frame[id].brightness, 0, 'rises from dark');
      assert.equal(frames[frames.length - 1].frame[id].brightness, 0, 'ends dark');
    }
  }
});

test('the slow version, rehearsed: --only and --from rise from dark and glide', async () => {
  for (const argv of [['--only', '1'], ['--only', '3'], ['--only', '6'], ['--from', '5']]) {
    const { frames, printed } = await mainOnClock(['--showcase', '--score', ...argv, '--slow', '--yes', '--console'], { look: settings });
    assert.ok(printed.includes(SLOW_LINE), argv.join(' '));
    assertNoCuts(frames, argv.join(' '));
    assert.ok(LIGHTS.every(id => frames[0].frame[id].brightness === 0), `${argv.join(' ')}: starts dark`);
    assert.ok(!printed.some(l => l.startsWith('Starting from dark')), 'no note: the slow version always rises from dark');
  }
});

test('the slow version is numbered by what plays, and the narration says it is the slow version', async () => {
  const { printed } = await mainOnClock(['--showcase', '--score', '--slow', '--yes', '--console'], { look: settings });
  assert.deepEqual(headings(printed), ['1/6', '2/6', '3/6', '4/6', '5/6', '6/6']);
  assert.ok(printed.indexOf(SLOW_LINE) < printed.indexOf('-'.repeat(79)), 'said first, before the first rule');
  assert.equal(printed.filter(l => l === SLOW_LINE).length, 1);
  // With --slow the slow line takes the warning's place.
  assert.equal(printed[0], SLOW_LINE);
  assert.ok(!printed.includes(WARNING[0]), 'no warning of flashing');
  // Brackets from the settings: each segment glides in, the first from dark.
  for (const line of ['        [oscillate swell, fade in 3 s]', '        [wash flow, crossfade in 3 s]', '        [chase spark, crossfade in 3 s]',
    '        [stack: chase spark revealing wash flow beneath, crossfade in 3 s]', '        [wash carousel, crossfade in 3 s]',
    '     Red, blue, magenta glide around room.', '        [static x3 in turn, crossfade 1.5 s]',
    '     All fade up, colors freeze.', '        [static, dissolve in 2 s]', '     Fade to black.', '        [fade 3 s]']) {
    assert.ok(printed.includes(line), line);
  }
  assert.ok(!printed.some(l => /\bcut\b/.test(l)), 'no cut named anywhere');
  // Changed settings, changed words.
  const tuned = { ...settings, slow: { ...settings.slow, crossfadeMs: 4000, fadeOutMs: 2000 } };
  const t = await mainOnClock(['--showcase', '--score', '--slow', '--yes', '--console'], { look: tuned });
  assert.ok(t.printed.includes('        [wash flow, crossfade in 4 s]'));
  assert.ok(t.printed.includes('        [fade 2 s]'));
  // A bad number is checked against what plays.
  await assert.rejects(main(['--showcase', '--score', '--slow', '--only', '7', '--yes'], { print: () => {}, stdin: null, settings, output: { lights: LIGHTS, send() {} } }),
    /from 1 to 6, not "7"\. The segments:\n {2}1 {2}Oscillate: swell\n {2}2 {2}Wash: flow\n {2}3 {2}Chase: spark/);
});

// main() with Math.random seeded, so wash drift's journeys match run to run
async function seededMain(argv, opts) {
  const realRandom = Math.random;
  Math.random = seeded(7);
  try { return await mainOnClock(argv, opts); } finally { Math.random = realRandom; }
}

test('typing slow at the prompt and --slow give the same run', async () => {
  const total = activeSegments(SLOW).reduce((n, g) => n + segmentMs(g), 0) + 8000;
  const stdin = fakeTerminal();
  const typed = await seededMain(['--showcase', '--score', '--console'], { look: settings, stdin, steps: async ({ run, printed }) => {
    assert.equal(printed[printed.length - 1], SLOW_PROMPT);
    stdin.emit('data', 'slow\n');
    await run(total);
  } });
  const flagged = await seededMain(['--showcase', '--score', '--slow', '--yes', '--console'], { look: settings, steps: ({ run }) => run(total) });
  assert.ok(typed.frames.length > 1000);
  assert.deepEqual(typed.frames, flagged.frames);
  const after = (p, from) => p.slice(p.indexOf(from) + 1);
  // Typed, the warning came first, so the run opens with the slow line; with
  // --slow it was the notice's first line. From there on, the same.
  assert.equal(typed.printed[0], WARNING[0]);
  assert.equal(after(typed.printed, SLOW_PROMPT)[0], SLOW_LINE);
  assert.equal(flagged.printed[0], SLOW_LINE);
  assert.ok(!flagged.printed.includes(WARNING[0]));
  assert.deepEqual(after(typed.printed, SLOW_LINE), after(flagged.printed, HINT));
  // With --slow the prompt is the plain one: there is nothing to choose.
  const r = await runMain(['--slow']);
  await new Promise(res => setTimeout(res, 20));
  assert.ok(r.printed.includes(PROMPT) && !r.printed.includes(SLOW_PROMPT));
  r.stdin.emit('data', '\n');
  await r.finish();
});

test('the slow prompt: Enter starts, "slow" picks the slow version, other text asks again', async () => {
  const input = fakeTerminal();
  const printed = [];
  let settled = null;
  const p = startNotice({ print: l => printed.push(l), input, offerSlow: true }).then(v => { settled = v; });
  input.emit('data', 'slw\n');
  await new Promise(r => setImmediate(r));
  assert.equal(settled, null, 'a typo never starts the fast version');
  assert.equal(printed[printed.length - 1], SLOW_RETRY);
  input.emit('data', ' SLOW ');
  input.emit('data', '\r');
  await p;
  assert.equal(settled, 'slow');
  const plain = fakeTerminal();
  const q = startNotice({ print: () => {}, input: plain, offerSlow: true });
  plain.emit('data', '\n');
  assert.equal(await q, true);
});

test('typing slow with --only counts the slow version\'s segments', async () => {
  const stdin = fakeTerminal();
  const { printed } = await mainOnClock(['--showcase', '--score', '--only', '4', '--console'], { look: settings, stdin, steps: async ({ run }) => {
    stdin.emit('data', 'slow\n');
    await run(20000);
  } });
  assert.deepEqual(headings(printed), ['4/6']);
  assert.ok(printed.some(l => l.startsWith('4/6  Stack: chase revealing wash')));
});

test('the slow version with --trace-log and --again: traced as sent, and slow again on the second run', async () => {
  const total = activeSegments(SLOW).reduce((n, g) => n + segmentMs(g), 0) + 8000;
  const stdin = fakeTerminal();
  const { printed, demos } = await mainOnClock(['--showcase', '--score', '--slow', '--yes', '--again', '--trace-log'], { look: settings, stdin, steps: async ({ run }) => {
    await run(total);
    stdin.emit('data', '\n');
    await run(total);
    stdin.emit('end');
  } });
  assert.equal(demos.length, 2);
  assert.equal(printed.filter(l => l === SLOW_LINE).length, 2, 'both runs slow');
  for (let k = 1; k <= 6; k++) assert.ok(printed.some(l => new RegExp(`^t \\d+\\.\\d\\ds \\| ${k}/6 `).test(l)), `log lines for ${k}/6`);
  // The trace shows what is sent: one second into the 3 s rise from dark,
  // The trace shows what is sent: one second in, every light is a third of
  // the way through the 3 s rise from dark, on a swell that has risen from
  // its 20% floor for 1 s of its 3.8 s rise: a third of 40.9%.
  const first = printed.find(l => /^t \d+\.\d\ds \| 1\/6 /.test(l));
  assert.equal(first.match(/ 13\.6%/g).length, 9, first);
});

// A closed pipe (`| head`): the output stream fails with EPIPE part way.

// A stream that records writes and can fail as a pipe does when its reader goes.
function pipeStream() {
  const s = Object.assign(new EventEmitter(), fakeStream(false));
  s.close = () => { s.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })); };
  return s;
}

test('demo: when the output pipe closes, it stops printing, fades the lights out, closes once, and returns quietly', async () => {
  const realNow = Date.now;
  const clock = fakeClock(realNow());
  Date.now = clock.now;
  const stdout = pipeStream();
  const printed = [];
  const frames = [];
  let closed = 0;
  const demos = [];
  const output = { lights: LIGHTS, send(f) { frames.push({ t: clock.now(), frame: f }); }, close() { closed++; } };
  try {
    const done = main(['--yes', '--again', '--trace-log'], { print: l => printed.push(l), stdin: fakeTerminal(), stdout, output, clock,
      settings, onDemo: d => demos.push(d) });
    await clock.run(clock.now() + 15000);         // into the second segment
    const atClose = { printed: printed.length, chunks: stdout.chunks.length, frames: frames.length, t: clock.now() };
    stdout.close();
    stdout.close();                                // later writes fail too; ignored
    await clock.run(clock.now() + 10000);
    await done;                                    // resolves: no error thrown
    assert.equal(printed.length, atClose.printed, 'nothing printed after the pipe closed');
    assert.equal(stdout.chunks.length, atClose.chunks, 'nothing written after the pipe closed');
    // The lights fade out, as for Ctrl+C: about a second of falling brightness, then dark.
    const after = frames.slice(atClose.frames);
    assert.ok(after.length >= HZ, `${after.length} frames after`);
    for (let k = 1; k < after.length; k++) {
      for (const id of LIGHTS) assert.ok(after[k].frame[id].brightness <= after[k - 1].frame[id].brightness + 1e-12);
    }
    assert.ok(LIGHTS.some(id => after[0].frame[id].brightness > 0.2), 'still lit when the pipe closed');
    for (const id of LIGHTS) assert.equal(after[after.length - 1].frame[id].brightness, 0);
    assert.ok(after[after.length - 1].t - atClose.t < 2000, 'faded within about a second, not played on');
    assert.equal(closed, 1, 'the stream to the lights closed once');
    assert.equal(demos.length, 1, 'no asking to run again');
  } finally { Date.now = realNow; }
});

test('demo: a pipe that closes while the notice waits leaves the lights untouched', async () => {
  const stdout = pipeStream();
  const stdin = fakeTerminal();
  const events = [];
  const done = main([], { print: () => {}, stdin, stdout, settings,
    output: { lights: LIGHTS, open() { events.push('open'); }, send() { events.push('send'); }, close() { events.push('close'); } } });
  await new Promise(r => setImmediate(r));
  stdout.close();
  stdin.emit('data', '\n');
  await done;
  assert.deepEqual(events, []);
});

test('play: when the output pipe closes, it stops printing and stops the loop, closing once', async () => {
  const stdout = pipeStream();
  const printed = [];
  const events = [];
  const clock = fakeClock(Date.now());
  const output = { open() { events.push('open'); }, send() { events.push('send'); }, close() { events.push('close'); } };
  const done = play_.main(['--lights', '3', '--trace-log'], { print: l => printed.push(l), stdin: null, stdout, output, clock });
  await clock.run(clock.now() + 3000);
  const atClose = { printed: printed.length, sends: events.filter(e => e === 'send').length };
  assert.ok(atClose.sends > 0 && atClose.printed > 0, 'it was running and printing');
  stdout.close();
  await done;   // the loop stopped by itself: no stop() from the test
  await clock.run(clock.now() + 3000);
  assert.equal(printed.length, atClose.printed, 'nothing printed after the pipe closed');
  assert.equal(events.filter(e => e === 'send').length, atClose.sends, 'nothing sent after');
  assert.deepEqual(events.filter(e => e !== 'send'), ['open', 'close']);
});

// The score (the finale) is left out unless --score is given.

const runMs = (look) => activeSegments(look).reduce((n, g) => n + segmentMs(g), 0)
  + (look.end === 'fade' ? look.fadeOutMs : 0);
const ENDING_MS = 5000;   // enough for any ending, after the segments

// Plays main() in full with the settings as they are in demo.json.
async function fullMain(argv, look, opts = {}) {
  return seededMain(argv, { look: FILE, ...opts, steps: ({ run }) => run(runMs(look) + ENDING_MS) });
}

test('the default run: five segments, then a 1 s fade to dark, with no showcase and no score', async () => {
  assert.deepEqual(DEFAULT_SEGS.map(g => g.engine), ['step', 'oscillate', 'wash', 'chase', 'stack']);
  assert.deepEqual(DEFAULT_SEGS.map(g => g.name), active.slice(0, 5).map(g => g.name));
  assert.ok(!DEFAULT_SEGS.some(g => g.finale || g.showcase));
  assert.equal(FILE.end, 'fade');
  assert.equal(FILE.fadeOutMs, 1000);
  const { printed, frames } = await fullMain(['--yes', '--trace-log'], DEFAULT);
  assert.deepEqual(headings(printed), ['1/5', '2/5', '3/5', '4/5', '5/5']);
  assert.deepEqual(printed.filter(l => !l.startsWith('t ')).slice(-3), ['     Fade to black.', '        [fade 1 s]', 'Done; the lights are dark.']);
  // After the stack, an even fall over a second.
  const end = DEFAULT_SEGS.reduce((n, g) => n + segmentMs(g), 0);
  const fade = frames.filter(f => f.t >= end);
  const lit = fade.filter(f => f.frame['light-1'].brightness > 0);
  assert.ok(Math.abs(lit.length - HZ) <= 2, `${lit.length} lit frames in the fade`);
  for (let k = 1; k < fade.length; k++) {
    for (const id of LIGHTS) assert.ok(fade[k].frame[id].brightness <= fade[k - 1].frame[id].brightness);
  }
  for (const id of LIGHTS) assert.equal(fade[fade.length - 1].frame[id].brightness, 0);
  // Nothing about the finale's groups is said when it doesn't play.
  const five = await runMain(['--yes'], { lights: lightIds(7), settings: FILE });
  await five.finish();
  assert.ok(!five.printed.some(l => l.startsWith('This demo is designed for')));
});

test('the default fade follows fadeOutMs in demo.json', async () => {
  const look = { ...FILE, fadeOutMs: 2000 };
  const { printed, frames } = await seededMain(['--yes', '--trace-log', '--only', '5'],
    { look, steps: ({ run }) => run(20000) });
  assert.ok(printed.includes('        [fade 2 s]'));
  const lit = frames.filter(f => f.t >= segmentMs(DEFAULT_SEGS[4]) && f.frame['light-1'].brightness > 0);
  assert.ok(Math.abs(lit.length - 2 * HZ) <= 2, `${lit.length}`);
});

test('--showcase: added after the stack as segment 6, as it played before, in every version', async () => {
  const segs = activeSegments(SHOWCASE);
  assert.deepEqual(segs.map(g => g.name), [...DEFAULT_SEGS.map(g => g.name), 'Showcase: every light on its own']);
  assert.equal(segs[5].description, 'Each light glides on its own through red, amber, green, blue and magenta, updated about 50 times a second.');
  assert.deepEqual([segs[5].patch, segs[5].speed], ['carousel', 0.4]);
  // With the score, before it.
  assert.deepEqual(active.slice(4).map(g => g.engine), ['stack', 'wash', 'stack']);
  assert.ok(active[5].showcase && active[6].finale);
  // In the slow version, with the slow showcase settings, after the slow stack.
  const slow = activeSegments(chosenRun(FILE, { slow: true, showcase: true }));
  assert.equal(slow.length, 5);
  assert.ok(slow[4].showcase);
  assert.equal(slow[4].speed, FILE.slow.segments['Showcase: every light on its own'].speed);
  assert.equal(slow[4].description, FILE.slow.segments['Showcase: every light on its own'].description);
  // Played: numbered and told as segment 6.
  const { printed } = await fullMain(['--showcase', '--yes', '--trace-log'], SHOWCASE);
  assert.deepEqual(headings(printed), ['1/6', '2/6', '3/6', '4/6', '5/6', '6/6']);
  assert.ok(printed.includes('6/6  Showcase: every light on its own (12 s)'));
  assert.ok(printed.includes('        [wash carousel]'));
  // --only and --from count it.
  const only = await mainOnClock(['--showcase', '--only', '6', '--yes', '--console'], { look: FILE });
  assert.deepEqual(headings(only.printed), ['6/6']);
  const from = await mainOnClock(['--showcase', '--from', '5', '--yes', '--console'], { look: FILE });
  assert.deepEqual(headings(from.printed), ['5/6', '6/6']);
  const slowOnly = await mainOnClock(['--showcase', '--slow', '--only', '5', '--yes', '--console'], { look: FILE });
  assert.deepEqual(headings(slowOnly.printed), ['5/5']);
  assert.ok(slowOnly.printed.includes('5/5  Showcase: every light on its own (12 s)'));
  assert.ok(slowOnly.printed.includes('        [wash carousel, fade in 3 s]'));
  assertNoCuts(slowOnly.frames, 'the slow showcase');
});

test('--score: six segments, the score crossfading from the stack, ending in a cut', async () => {
  const { printed, frames } = await fullMain(['--score', '--yes', '--trace-log'], SCORE);
  assert.deepEqual(headings(printed), ['1/6', '2/6', '3/6', '4/6', '5/6', '6/6']);
  const told = printed.filter(l => !l.startsWith('t '));
  const at = told.findIndex(l => l.startsWith('6/6'));
  assert.deepEqual(told.slice(at - 4, at + 4), [
    '5/6  Stack: chase revealing wash (12 s)',
    '     An amber head paints across the lights, leaving behind it a shifting wash of blue, magenta and red.',
    '        [stack: chase sweep revealing wash flow beneath]',
    '-'.repeat(79),
    '6/6  Finale: groups, freeze, drift (46 s)',
    '     A short score for a performer.',
    '     Warm white.', '        [static, crossfade in 2.5 s]']);
  assert.equal(told[told.length - 1], 'Done; the lights are dark.');
  assert.deepEqual(told.slice(-3, -1), ['     Cut to black.', '        [cut]']);
  // The five looks before it play as they do without it.
  const plain = await fullMain(['--yes', '--trace-log'], DEFAULT);
  const before = DEFAULT_SEGS.reduce((n, g) => n + segmentMs(g), 0);
  const first5 = (r) => r.frames.filter(f => f.t < before).map(f => [f.t, f.frame['light-1'].brightness]);
  assert.deepEqual(first5(plain), first5({ frames }));
  // No jump from the stack into the warm white.
  assert.equal(maxChangesPerSecond(frames.filter(f => f.t >= before - 1000 && f.t <= before + F.bridge.toWhiteMs)), 0);
});

test('--showcase --score: seven segments, the score timed and told as before, ending in a cut', async () => {
  const { printed, frames } = await fullMain(['--showcase', '--score', '--yes', '--trace-log'], settings);
  assert.deepEqual(headings(printed), ['1/7', '2/7', '3/7', '4/7', '5/7', '6/7', '7/7']);
  const told = printed.filter(l => !l.startsWith('t '));
  assert.deepEqual(told.slice(told.findIndex(l => l.startsWith('7/7'))), [
    '7/7  Finale: groups, freeze, drift (46 s)',
    '     A short score for a performer.',
    '     Warm white.', '        [static, crossfade in 2.5 s]',
    '     Fade out.', '        [static, dissolve out 3 s]',
    '     Red, blue, magenta cut around room.', '        [step rotate x3, fade up 6 s]',
    '     All on, colors freeze.', '        [static, cut]',
    '     Freeze fades out.', '        [static, dissolve out 6 s]',
    '     Drift rises, brightens.', '        [wash drift, dissolve in 12 s]',
    '     Hold at full.', '        [wash drift, 3 s]',
    '     Cut to black.', '        [cut]',
    'Done; the lights are dark.']);
  assert.deepEqual(T, { white: 2500, whiteFade: 7500, black: 10500, groupsStart: 10500, groupsUp: 16500, groupsEnd: 25500,
    fadeStart: 27500, fadeEnd: 33500, driftStart: 30500, driftFull: 42500, end: 45500 });
  // The cut: lit in one frame, dark in the next.
  const firstDark = frames.findIndex((f, k) => k > 0 && f.t >= runMs(settings) - 100 && LIGHTS.every(id => f.frame[id].brightness === 0));
  assert.ok(LIGHTS.every(id => frames[firstDark - 1].frame[id].brightness > 0.9));
  // The six looks before it play as they do without it.
  const plain = await fullMain(['--showcase', '--yes', '--trace-log'], SHOWCASE);
  const before = activeSegments(SHOWCASE).reduce((n, g) => n + segmentMs(g), 0);
  const first6 = (r) => r.frames.filter(f => f.t < before).map(f => [f.t, f.frame['light-1'].brightness]);
  assert.deepEqual(first6(plain), first6({ frames }));
});

test('--slow leaves the showcase and the score out, and --slow --score plays it with its slow settings', async () => {
  const slowDefault = chosenRun(FILE, { slow: true });
  assert.deepEqual(activeSegments(slowDefault).map(g => g.name), ['Oscillate: swell', 'Wash: flow', 'Chase: spark', 'Stack: chase revealing wash']);
  const without = await fullMain(['--slow', '--yes', '--trace-log'], slowDefault);
  assert.deepEqual(headings(without.printed), ['1/4', '2/4', '3/4', '4/4']);
  assert.equal(without.printed[without.printed.length - 1], 'Done; the lights are dark.');
  assert.ok(without.printed.includes('        [fade 3 s]'));
  assertNoCuts(without.frames, 'slow, no score');
  const slowScore = chosenRun(FILE, { slow: true, score: true });
  const scoreOnly = await fullMain(['--slow', '--score', '--yes', '--trace-log'], slowScore);
  assert.deepEqual(headings(scoreOnly.printed), ['1/5', '2/5', '3/5', '4/5', '5/5']);
  assert.ok(scoreOnly.printed.includes('        [static x3 in turn, crossfade 1.5 s]'));
  assertNoCuts(scoreOnly.frames, 'slow, with the score after the stack');
  const withScore = await fullMain(['--slow', '--showcase', '--score', '--yes', '--trace-log'], SLOW);
  assert.deepEqual(headings(withScore.printed), ['1/6', '2/6', '3/6', '4/6', '5/6', '6/6']);
  assert.ok(withScore.printed.includes('        [static x3 in turn, crossfade 1.5 s]'));
  assert.ok(withScore.printed.includes('        [fade 3 s]'), 'the slow ending, not the cut');
  assertNoCuts(withScore.frames, 'slow, with the showcase and the score');
});

test('typing slow keeps the choice of showcase and score', async () => {
  for (const [argv, look, last] of [[[], chosenRun(FILE, { slow: true }), '4/4'], [['--score'], chosenRun(FILE, { slow: true, score: true }), '5/5'],
    [['--showcase', '--score'], SLOW, '6/6']]) {
    const stdin = fakeTerminal();
    const { printed } = await mainOnClock([...argv, '--trace-log'], { look: FILE, stdin, steps: async ({ run }) => {
      stdin.emit('data', 'slow\n');
      await run(runMs(look) + ENDING_MS);
    } });
    assert.equal(headings(printed).pop(), last);
  }
});

test('--again keeps the choice of showcase and score', async () => {
  for (const [argv, look, last] of [[[], DEFAULT, '5/5'], [['--showcase'], SHOWCASE, '6/6'], [['--showcase', '--score'], settings, '7/7']]) {
    const stdin = fakeTerminal();
    const { printed, demos } = await mainOnClock([...argv, '--yes', '--again', '--trace-log'], { look: FILE, stdin, steps: async ({ run }) => {
      await run(runMs(look) + ENDING_MS);
      stdin.emit('data', '\n');
      await run(runMs(look) + ENDING_MS);
      stdin.emit('end');
    } });
    assert.equal(demos.length, 2);
    assert.equal(headings(printed).filter(h => h === last).length, 2);
  }
});

test('--only out of range: a plain error listing the segments, with hints for what was left out', async () => {
  const fails = (argv, message) => assert.rejects(main([...argv, '--yes'], { print: () => {}, stdin: null, settings: FILE,
    output: { lights: LIGHTS, open() { throw new Error('opened'); }, send() {} } }), (e) => {
    assert.equal(e.constructor.name, 'UserError');
    assert.equal(e.message, message);
    return true;
  });
  const list = segs => segs.map((g, i) => `  ${i + 1}  ${g.name}`).join('\n');
  await fails(['--only', '6'], `--only needs a segment number from 1 to 5, not "6". The segments:\n${list(DEFAULT_SEGS)}\n`
    + 'To include the showcase, as segment 6, add --showcase.\nTo include the score, as segment 6, add --score.');
  await fails(['--from', '5', '--slow'], `--from needs a segment number from 1 to 4, not "5". The segments:\n${list(SLOW_SEGS.slice(0, 4))}\n`
    + 'To include the showcase, as segment 5, add --showcase.\nTo include the score, as segment 5, add --score.');
  await fails(['--only', '7', '--showcase'], `--only needs a segment number from 1 to 6, not "7". The segments:\n${list(activeSegments(SHOWCASE))}\n`
    + 'To include the score, as segment 7, add --score.');
  await fails(['--only', '7', '--score'], `--only needs a segment number from 1 to 6, not "7". The segments:\n${list(activeSegments(SCORE))}\n`
    + 'To include the showcase, as segment 6, add --showcase.');
  // With both in, there is nothing to add.
  await fails(['--only', '8', '--showcase', '--score'], `--only needs a segment number from 1 to 7, not "8". The segments:\n${list(active)}`);
});

// Rehearsing the score alone starts from the last frame of the look before
// it, worked out ahead: the showcase, or without it the stack.
for (const [argv, look, n] of [[['--showcase', '--score'], () => settings, 7], [['--score'], () => SCORE, 6]]) {
  test(`--only ${n} ${argv.join(' ')} matches the full run's score, frame for frame up to the drift`, async () => {
    const full = await fullMain([...argv, '--yes', '--trace-log'], look());
    const alone = await fullMain(['--only', String(n), ...argv, '--yes', '--trace-log'], look());
    assert.ok(!alone.printed.some(l => l.startsWith('Starting from dark')));
    const start = activeSegments(look()).slice(0, -1).reduce((k, g) => k + segmentMs(g), 0);
    const inFull = full.frames.filter(f => f.t >= start).map(f => ({ ...f, t: f.t - start }));
    assert.equal(alone.frames.length, inFull.length, 'the same number of frames, the ending included');
    alone.frames.forEach((f, k) => {
      assert.equal(f.t, inFull[k].t);
      for (const id of LIGHTS) {
        // The drift wanders at random, so past its start only its level is compared.
        for (const key of (f.t < T.driftStart ? ['x', 'y', 'brightness'] : ['brightness'])) {
          assert.ok(Math.abs(f.frame[id][key] - inFull[k].frame[id][key]) < 1e-6, `${id} ${key} at ${f.t} ms`);
        }
      }
    });
    const heading = `${n}/${n}`;
    const told = r => { const p = r.printed.filter(l => !l.startsWith('t ')); return p.slice(p.findIndex(l => l.startsWith(heading))); };
    assert.deepEqual(told(alone), told(full));
  });
}

test('--help describes --showcase and --score, and DEMO.md\'s running times are the real ones', () => {
  const { HELP } = require('../examples/demo');
  const help = HELP.replace(/\s+/g, ' ');
  assert.ok(help.includes('--showcase add the streaming showcase after the stack: every light gliding on its own, updated about 50 times a second'));
  assert.ok(help.includes('--score add the short score at the end, for watching with a performer in the space'));
  const readme = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'DEMO.md'), 'utf8');
  const told = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; };
  for (const [command, opts] of [['npm run demo', {}], ['npm run demo -- --showcase', { showcase: true }],
    ['npm run demo -- --score', { score: true }], ['npm run demo -- --showcase --score', { showcase: true, score: true }],
    ['npm run demo -- --slow', { slow: true }], ['npm run demo -- --slow --showcase', { slow: true, showcase: true }],
    ['npm run demo -- --slow --score', { slow: true, score: true }],
    ['npm run demo -- --slow --showcase --score', { slow: true, showcase: true, score: true }]]) {
    const look = chosenRun(FILE, opts);
    const row = `| \`${command}\` | ${activeSegments(look).length} | ${told(runMs(look))} |`;
    assert.ok(readme.includes(row), row);
  }
  assert.ok(readme.includes('npm run demo -- --only 6 --score --again'));
});

test('the slow chase: each light rises and falls once per visit, dark at both ends, as its sentence says', async () => {
  const n = SLOW_SEGS.findIndex(g => g.engine === 'chase');
  const seg = SLOW_SEGS[n];
  // Rehearsed alone, so it rises from dark as the description reads.
  const { frames } = await mainOnClock(['--slow', '--only', String(n + 1), '--yes', '--trace-log'], { look: FILE });
  assertNoCuts(frames, 'slow chase');
  const step = seg.speed * 1000;
  for (const f of frames.filter(x => x.t < segmentMs(seg))) {
    const lit = LIGHTS.filter(id => f.frame[id].brightness > 0.01);
    assert.ok(lit.length <= seg.points, `${lit.length} lights at ${f.t}`);
    if (f.t % step === 0) assert.equal(lit.length, 0, `dark as the heads move on, at ${f.t}`);
  }
  // Every third light, moving on by one each step
  const at = t => LIGHTS.filter(id => frames.find(f => f.t === t).frame[id].brightness > 0.3);
  assert.deepEqual(at(step * 1.5), ['light-2', 'light-5', 'light-8']);
  assert.deepEqual(at(step * 2.5), ['light-3', 'light-6', 'light-9']);
  assert.equal(seg.description, 'Groups of three lights fade up in amber and blue, then fade as the next group rises.');
  // The normal chase's two colors. The spark gives each of its three points
  // one palette entry for the whole run, so two colors over three points are
  // written as three entries: amber, blue, amber along the room.
  assert.deepEqual(seg.colors, ['#ff8c00', '#0000ff', '#ff8c00']);
  assert.deepEqual([...new Set(seg.colors)], active.find(g => g.engine === 'chase').colors);
  // Each step lights two amber and one blue: the point three lights on from
  // the head is the blue one.
  const amber = hexToXY('#ff8c00'), blue = hexToXY('#0000ff');
  const is = (s, c) => Math.hypot(s.x - c.x, s.y - c.y) < 1e-6;
  for (let k = 0; k * step < segmentMs(seg); k++) {
    const mid = frames.find(f => f.t === step * (k + 0.5)).frame;
    const heads = [0, 3, 6].map(j => LIGHTS[(k + j) % LIGHTS.length]);
    assert.deepEqual(heads.map(id => (is(mid[id], amber) ? 'amber' : is(mid[id], blue) ? 'blue' : '?')),
      ['amber', 'blue', 'amber'], `step ${k}`);
  }
});

// --manual: each segment plays until Enter

// A terminal that can hand over keys as they are pressed
function keyTerminal() {
  const input = fakeTerminal();
  input.raw = [];
  input.setRawMode = (on) => { input.raw.push(on); };
  input.enter = () => input.emit('data', '\r');
  return input;
}
const prose = printed => printed.filter(l => !l.startsWith('t '));
const isPrompt = l => l.endsWith('Ctrl+C: quit.');
const prompts = printed => printed.filter(isPrompt);
const told = printed => prose(printed).filter(l => !isPrompt(l));   // the narration alone

test('--manual: a segment holds past its duration, still moving, until Enter; then the next starts as usual', async () => {
  const stdin = keyTerminal();
  const { printed, frames } = await mainOnClock(['--manual', '--yes', '--trace-log'], { look: FILE, stdin, steps: async ({ run, printed }) => {
    await run(40000);
    assert.deepEqual(headings(printed), ['1/5'], 'still the first, long past its 12 s');
    stdin.emit('data', 'x');
    await run(1000);
    assert.deepEqual(headings(printed), ['1/5'], 'another key does nothing');
    for (let k = 2; k <= 5; k++) {
      stdin.enter();
      await run(20000);
      assert.equal(headings(printed).length, k);
    }
    assert.ok(!printed.includes('Done; the lights are dark.'), 'the last segment waits too');
    stdin.enter();
    await run(3000);
  } });
  const step = frames.filter(f => f.t >= 30000 && f.t < 40000);
  assert.equal(new Set(step.map(f => f.frame['light-1'].x.toFixed(3))).size, 4, 'step still goes round its four colors');
  // Told as in a timed run, ending included.
  const timed = await fullMain(['--yes', '--trace-log'], DEFAULT);
  assert.deepEqual(told(printed), told(timed.printed));
  assert.deepEqual(stdin.raw, [true, false], 'the terminal is handed back as it was');
});

test('--manual: the score ignores Enter while it plays, then holds at full, still moving, until Enter cuts to black', async () => {
  const stdin = keyTerminal();
  const argv = ['--only', '7', '--showcase', '--score', '--yes', '--trace-log'];
  const timed = await fullMain(argv, settings);
  const HOLD = 30000;
  const manual = await seededMain([...argv, '--manual'], { look: FILE, stdin, steps: async ({ run, printed }) => {
    for (let t = 0; t < 45000; t += 5000) { stdin.enter(); await run(5000); }
    assert.deepEqual(prompts(printed), ['Ctrl+C: quit.'], 'Enter is not offered while it plays');
    await run(T.end - 45000 + HOLD);
    assert.equal(prose(printed).pop(), 'Enter: end. Ctrl+C: quit.', 'the last line while it holds');
    stdin.enter();
    await run(1000);
  } });
  assert.deepEqual(told(manual.printed), told(timed.printed), 'told the same');
  const score = r => r.frames.filter(f => f.t < T.end);
  assert.deepEqual(score(manual), score(timed), 'played the same');
  const held = manual.frames.filter(f => f.t >= T.end && f.t < T.end + HOLD);
  assert.ok(held.length > HOLD * HZ / 1000 - 10);
  assert.ok(held.every(f => LIGHTS.every(id => f.frame[id].brightness > 0.95)), 'at full');
  assert.ok(new Set(held.filter((f, k) => k % HZ === 0).map(f => f.frame['light-1'].x.toFixed(2))).size > 5, 'still moving');
  const dark = manual.frames.findIndex(f => f.t >= T.end && f.frame['light-1'].brightness === 0);
  assert.ok(manual.frames[dark - 1].frame['light-1'].brightness > 0.95, 'a cut');
});

test('--manual: plain lines say what the keys do, in every view, only when it changes', async () => {
  const NEXT = 'Enter: next effect. Ctrl+C: quit.';
  const SCORE = 'Enter: start score. Ctrl+C: quit.';
  const END = 'Enter: end. Ctrl+C: quit.';
  for (const [argv, presses, want] of [
    [[], 5, [NEXT, END]],
    [['--showcase'], 6, [NEXT, END]],
    [['--score'], 5, [NEXT, SCORE, 'Ctrl+C: quit.', END]],
    [['--showcase', '--score'], 6, [NEXT, SCORE, 'Ctrl+C: quit.', END]],
    [['--slow', '--showcase', '--score'], 5, [NEXT, SCORE, 'Ctrl+C: quit.', END]],
    [['--only', '2'], 1, [END]],
  ]) {
    for (const view of [[], ['--trace-log'], ['--trace']]) {
      const stdin = keyTerminal();
      const { printed } = await mainOnClock([...argv, ...view, '--console', '--manual', '--yes'], { look: FILE, stdin, steps: async ({ run }) => {
        for (let k = 0; k < presses; k++) { await run(2000); stdin.enter(); }
        await run(60000);
        stdin.enter();   // ends the score's hold
        await run(5000);
      } });
      assert.deepEqual(prompts(printed), want, [...argv, ...view].join(' '));
      // Just below the segment it belongs to
      const lines = prose(printed);
      const at = lines.indexOf(want[0]);
      assert.match(lines[at - 1], /^ {8}\[/, 'after the bracket');
      assert.ok(headings(lines.slice(0, at)).length === 1);
      for (const l of want) assert.ok(/^[\x20-\x7e]+$/.test(l) && l.length <= 44);
    }
  }
  // A timed run says nothing about keys, and a second manual run says it afresh.
  const timed = await mainOnClock(['--only', '2', '--yes', '--console'], { look: FILE });
  assert.deepEqual(prompts(timed.printed), []);
  const stdin = keyTerminal();
  const twice = await mainOnClock(['--only', '2', '--manual', '--again', '--yes', '--console'], { look: FILE, stdin, steps: async ({ run }) => {
    await run(2000); stdin.enter(); await run(3000);
    stdin.emit('data', '\n'); await run(2000); stdin.enter(); await run(3000);
    stdin.emit('end');
  } });
  assert.deepEqual(prompts(twice.printed), [END, END]);
});

test('--manual: the live block says what Enter does, within the window', async () => {
  for (const [wide, rows] of [[45, 24], [55, 24], [40, 20], [80, 24]]) {
    const stdin = keyTerminal();
    const stdout = fakeTerminalOut(wide, rows);
    const last = () => stdout.screen.screen().map(l => l.trimEnd()).filter(Boolean).pop();
    await mainOnClock(['--from', '5', '--showcase', '--score', '--manual', '--yes', '--trace'], { look: FILE, stdin, stdout, steps: async ({ run }) => {
      await run(14000);
      assert.equal(last(), 'Enter: next');
      stdin.enter(); await run(14000);
      assert.equal(last(), 'Enter: start score');
      stdin.enter(); await run(20000);
      assert.match(last(), /^light-9 /, 'nothing to press during the score');
      await run(T.end - 20000 + 1000);
      assert.equal(last(), 'Enter: end');
      stdin.enter(); await run(2000);
      assert.match(last(), /^light-9 /);
    } });
    assert.equal(stdout.screen.wraps, 0, `${wide}x${rows}`);
    const all = stdout.screen.history().filter(l => /^Enter:/.test(l) && !isPrompt(l.trimEnd()));
    assert.deepEqual(all, [], 'no leftover lines');
  }
});

test('--manual: the live block offers the end on the last segment', async () => {
  const stdin = keyTerminal();
  const stdout = fakeTerminalOut(45, 24);
  await mainOnClock(['--only', '5', '--manual', '--yes', '--trace'], { look: FILE, stdin, stdout, steps: async ({ run }) => {
    await run(14000);
    assert.equal(stdout.screen.screen().map(l => l.trimEnd()).filter(Boolean).pop(), 'Enter: end');
    stdin.enter();
    await run(3000);
  } });
  assert.equal(stdout.screen.wraps, 0);
});

test('the live block drops the hint last, rather than switching to plain lines', () => {
  const shown = (rows) => {
    const out = fakeTerminalOut(45, rows);
    const trace = createTracer({ view: 'live', stream: out, print: () => {}, every: 20 });
    trace.hint('Enter: next');
    for (let k = 0; k < 3; k++) trace.frame({ a: { x: 0.3, y: 0.3, brightness: 1 } }, k * 20);
    return { view: trace.view, lines: out.screen.screen().map(l => l.trimEnd()).filter(Boolean) };
  };
  assert.deepEqual(shown(4).lines.slice(1), ['a  x 0.3000  y 0.3000  100%', 'Enter: next']);
  assert.deepEqual(shown(3).lines.slice(1), ['a  x 0.3000  y 0.3000  100%']);
  assert.equal(shown(3).view, 'live');
});

test('--manual: Ctrl+C part way through a segment fades out and closes', async () => {
  const stdin = keyTerminal();
  const { printed, frames } = await mainOnClock(['--from', '5', '--manual', '--yes', '--again', '--trace-log'], { look: FILE, stdin, steps: async ({ run }) => {
    await run(20000);
    stdin.emit('data', '\x03');
    await run(3000);
  } });
  assert.deepEqual(prose(printed).slice(-2), ['\nFading out...', 'Done; the lights are dark.'], 'and no asking to run again');
  const fade = frames.filter(f => f.t > 20000);
  const lit = fade.filter(f => f.frame['light-1'].brightness > 0);
  assert.ok(Math.abs(lit.length - HZ) <= 2, 'over a second');
  for (let k = 1; k < fade.length; k++) assert.ok(fade[k].frame['light-1'].brightness <= fade[k - 1].frame['light-1'].brightness);
  for (const id of LIGHTS) assert.equal(fade[fade.length - 1].frame[id].brightness, 0);
  assert.deepEqual(stdin.raw, [true, false]);
});

test('--manual: Ctrl+C during the score fades out too, and so does input ending', async () => {
  for (const [argv, send] of [[['--only', '7', '--showcase', '--score'], i => i.emit('data', '\x03')], [['--only', '5'], i => i.emit('end')]]) {
    const stdin = keyTerminal();
    const { printed, frames } = await mainOnClock([...argv, '--manual', '--yes', '--trace-log'], { look: FILE, stdin, steps: async ({ run }) => {
      await run(5000);
      send(stdin);
      await run(3000);
    } });
    assert.equal(printed[printed.length - 1], 'Done; the lights are dark.');
    assert.ok(frames[frames.length - 1].t < 6500);
    assert.equal(frames.filter(f => f.t > 5000 && f.t < 5900 && f.frame['light-1'].brightness > 0).length > 40, true, 'a fade, not a cut');
  }
});

test('--manual: holding Enter down moves on once, not through every segment', async () => {
  const stdin = keyTerminal();
  await mainOnClock(['--manual', '--yes', '--trace-log'], { look: FILE, stdin, steps: async ({ run, printed }) => {
    await run(3000);
    stdin.enter();
    await run(400);
    for (let k = 0; k < 40; k++) { stdin.enter(); await run(50); }
    assert.deepEqual(headings(printed), ['1/5', '2/5']);
    await run(1000);
    stdin.enter();
    await run(100);
    assert.deepEqual(headings(printed), ['1/5', '2/5', '3/5'], 'a new press works again');
    stdin.emit('data', '\x03');
    await run(3000);
  } });
});

test('--manual with --slow: no cuts, whenever Enter is pressed; with --again the rerun is manual too', async () => {
  for (const holds of [[1500, 4300, 5100, 3700], [13500, 14200, 16100, 15300]]) {
    const stdin = keyTerminal();
    const { frames, demos } = await seededMain(['--slow', '--manual', '--yes', '--again', '--trace-log'], { look: FILE, stdin, steps: async ({ run, printed }) => {
      for (const ms of holds) { await run(ms); stdin.enter(); }
      await run(5000);
      assert.equal(printed[printed.length - 1], AGAIN_PROMPT);
      stdin.emit('data', '\n');
      await run(30000);
      assert.equal(headings(printed).length, 5, 'the second run waits in its first segment');
      stdin.emit('data', '\x03');
      await run(5000);
    } });
    assert.equal(demos.length, 2);
    assertNoCuts(frames, `slow, held ${holds}`);
  }
});

test('--manual needs a terminal: a plain error before anything starts', async () => {
  for (const stdin of [null, fakeTerminal(false)]) {
    const printed = [];
    await assert.rejects(main(['--manual', '--yes'], { print: l => printed.push(l), stdin, settings: FILE,
      output: { lights: LIGHTS, open() { throw new Error('opened'); }, send() {} } }), (e) => {
      assert.equal(e.constructor.name, 'UserError');
      assert.equal(e.message, '--manual needs a terminal: each segment plays until you press Enter.');
      return true;
    });
    assert.deepEqual(printed, []);
  }
});

test('the slow chase glides with any number of lights', async () => {
  for (const n of [1, 2, 3, 4, 5, 7, 12]) {
    const ids = lightIds(n);
    const look = { ...chosenRun(FILE, { slow: true }) };
    look.segments = activeSegments(look).slice(0, 1);
    const { frames } = await play({ settings: look, lights: ids });
    assert.equal(maxChangesPerSecond(frames), 0, `${n} lights`);
    for (let k = 1; k < frames.length; k++) {
      for (const id of ids) {
        assert.ok(Math.abs(frames[k].frame[id].brightness - frames[k - 1].frame[id].brightness) <= 0.025, `${n} lights, ${id}`);
      }
    }
  }
});

test('the last line says whether the lights were left dark', async () => {
  const last = async (leftDark) => {
    const realNow = Date.now;
    const clock = fakeClock(realNow());
    Date.now = clock.now;
    const printed = [];
    try {
      const done = main(['--only', '5', '--yes'], { print: l => printed.push(l), stdin: null, clock, settings: FILE,
        output: { lights: LIGHTS, send() {}, ...(leftDark === undefined ? {} : { leftDark }) } });
      await clock.run(clock.now() + 15000);
      await done;
    } finally { Date.now = realNow; }
    return printed.pop();
  };
  assert.equal(await last(undefined), 'Done; the lights are dark.', 'the console has no bridge to hand back to');
  assert.equal(await last(true), 'Done; the lights are dark.');
  assert.equal(await last(false), 'Done; the bridge has the lights again.');
});
