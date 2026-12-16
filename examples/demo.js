#!/usr/bin/env node
// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Plays each engine in turn on one stream, and ends with the lights dark.
// With --showcase, a streaming showcase follows the engines; with --score, a
// short score (the `finale` segment) comes last. The looks are in demo.json.

'use strict';

const path = require('path');
const fs = require('fs');
const { getEngine } = require('../src/engines');
const { createLoop } = require('../src/loop');
const { createConsoleOutput } = require('../src/outputs/console');
const { createHueOutput, UserError } = require('../src/outputs/hue');
const { createTracer } = require('../src/trace');
const color = require('../src/color');
const { startNotice, waitForEnter, listenForEnter, WARNING, AGAIN_PROMPT, TRACE_HINT } = require('./notice');
const { watchPipe } = require('./pipe');

const realClock = {
  now: () => Date.now(),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id),
};

// The score's warm white, in kelvin, when its settings name none.
const WARM_WHITE_K = 2400;
const whiteKelvin = (finale) => (finale && finale.bridge && finale.bridge.whiteKelvin) || WARM_WHITE_K;

// "warm white" in a look's colors is the score's warm white, so the two
// stay matched: the color temperature is read from the score's settings.
// It is filled in here, before the score is left out of a run without it.
function withWarmWhite(segments) {
  const finale = segments.find(s => s.finale);
  const warm = { kelvin: whiteKelvin(finale && finale.finale) };
  const fill = (colors) => colors.map(c => (c === 'warm white' ? warm : c));
  return segments.map(s => ({ ...s,
    ...(s.colors ? { colors: fill(s.colors) } : {}),
    ...(s.layers ? { layers: s.layers.map(l => (l.colors ? { ...l, colors: fill(l.colors) } : l)) } : {}) }));
}

// Fields of a segment that aren't engine settings.
const NOT_SETTINGS = new Set(['name', 'description', 'enabled', 'engine', 'duration', 'colors', 'layers', 'showcase', 'finale']);

// Streaming is UDP, so one packet can be lost. The dark ending is sent for
// this many frames before the stream closes, so the lights don't stay lit.
const DARK_FRAMES = 10;

// Fields of a stack layer that belong to the layer itself, not to its engine:
// how it is combined with the layers below (see compositor.js) and when it runs.
const LAYER_FIELDS = ['opacity', 'paint', 'maskSource', 'loop', 'scope',
  'enterAt', 'exitAt', 'edgeIn', 'edgeOut'];

// A segment from demo.json to a scene. Engines name their colors differently
// (see ENGINES.md), so `colors` is mapped here; every other setting is passed
// through as written.
// `from` is the last frame sent before this segment; the finale starts from it.
function toScene(seg, lights, from) {
  if (seg.finale) return finaleScene(seg.finale, lights, from);
  const fixtures = lights.map(id => ({ id }));
  const ep = {};
  for (const [k, v] of Object.entries(seg)) if (!NOT_SETTINGS.has(k)) ep[k] = v;
  const colors = seg.colors || [];
  if (seg.engine === 'step') ep.palette = colors;
  else if (seg.engine === 'oscillate') {
    // Oscillate takes a hex color or xy, so a color temperature goes as xy.
    ep.color = (colors[0] != null && typeof colors[0] === 'object') ? color.paletteEntryToXY(colors[0]) : colors[0];
    ep.period = ep.speed;
  }
  else if (seg.engine === 'stack') {
    ep.speed = ep.speed || 0.05;
    const gliding = (seg.layers || []).find(l => l.glide);
    ep.layers = (seg.layers || []).flatMap(l => (l.glide ? glidingSweep(l, lights).layers : [toLayer(l, lights)]));
    if (gliding) {
      // The stack starts each layer's step at its next check, so a check
      // every 50 ms could start a step 30 ms late, and the head's rise would
      // open with a jump. Checked every 20 ms, once a frame, each step starts
      // on time. The timeline loops once per out-and-back, so the layers
      // stay in step.
      ep.speed = 0.02;
      return { engine: 'stack', effectParameters: ep, fixtures, length: glidingSweep(gliding, lights).length };
    }
  } else ep.colors = colors;
  return { engine: seg.engine, effectParameters: ep, fixtures };
}

// A chase sweep, back and forth, as a reveal whose lights fade on and off
// instead of cutting (`"glide": true` on the layer). The sweep patch can't do
// this as a mask: its painted lights are solid, so a light is uncovered at
// once, and on the way back the head erases at once. So the stack is given
// timed layers that each do one part, with the same sweep timing, built
// from the chase engine as it is:
//   - out: a forward sweep, as a reveal, its head swelling from nothing to
//     full over one step (the swell curve), so each light fades on in turn;
//   - back: a reverse sweep painting dark over the lights, with the same
//     swell, so each fades off in turn. It runs one step behind the head:
//     a head fading out over a light that is fading out too would drop
//     faster than a glide;
//   - the head: a spark in the layer's first color, out and then back, that
//     rises and falls within each step (the bloom curve), at headOpacity.
//     Over a dark light its rise is the steepest change in the look, so the
//     opacity keeps it a glide.
// The names are what the live trace calls each layer.
// With n lights and a step of `speed` seconds, the head goes out in n steps
// and back in n, the last light fades off one step later, and the timeline
// loops after 2n + 1 steps.
function glidingSweep(l, lights) {
  if (l.engine !== 'chase' || l.patch !== 'sweep' || l.direction !== 'pingpong') {
    throw new UserError('demo.json: "glide" works only on a chase sweep going back and forth.');
  }
  const n = lights.length;
  const step = 1000 * l.speed;
  const head = (l.colors || [])[0];
  const chase = (fields, settings) => ({ ...fields,
    scene: toScene({ engine: 'chase', speed: l.speed, colors: [head], ...settings }, lights) });
  return {
    length: (2 * n + 1) * step,
    layers: [
      chase({ name: 'reveal', paint: 'reveal', enterAt: 0, exitAt: n * step },
        { patch: 'sweep', direction: 'forward', curve: 'swell' }),
      chase({ name: 'cover', enterAt: (n + 1) * step },
        { patch: 'sweep', direction: 'reverse', curve: 'swell', colors: [color.PALETTE_OFF] }),
      chase({ name: 'glow', opacity: l.headOpacity, enterAt: 0, exitAt: n * step },
        { patch: 'spark', direction: 'forward', curve: 'bloom' }),
      chase({ name: 'glow', opacity: l.headOpacity, enterAt: n * step, exitAt: 2 * n * step },
        { patch: 'spark', direction: 'reverse', curve: 'bloom' }),
    ],
  };
}

// A stack layer from demo.json: the layer's own fields go on the layer, the
// rest make its scene.
function toLayer(l, lights) {
  const layer = {};
  const rest = {};
  for (const [k, v] of Object.entries(l)) {
    if (LAYER_FIELDS.includes(k)) layer[k] = v;
    else rest[k] = v;
  }
  layer.scene = toScene(rest, lights);
  return layer;
}

// When each part of the finale begins, in ms from its start, from its settings.
function finaleTimes(f) {
  const b = f.bridge || {};
  const white = b.toWhiteMs || 0;                    // the look before has become warm white
  const whiteFade = white + (b.whiteHoldMs || 0);    // the warm white starts fading
  const black = whiteFade + (b.toBlackMs || 0);      // dark
  const groupsStart = black + (b.darkHoldMs || 0);   // the groups start fading up
  const switches = (f.rotate === false) ? 0 : f.switches;
  // Crossfading groups rise with their first crossfade, not a fade-up.
  const rise = f.crossfadeMs > 0 ? f.crossfadeMs : (b.groupsFadeUpMs || 0);
  const groupsUp = groupsStart + (switches ? rise : 0);
  const groupsEnd = groupsStart + switches * f.switchEvery * 1000;   // the freeze cuts in here
  const fadeStart = groupsEnd + f.holdMs;
  const fadeEnd = fadeStart + f.freezeFadeMs;
  const driftStart = fadeStart + f.driftStartsAt * f.freezeFadeMs;
  const driftFull = driftStart + f.driftFadeInMs;    // the drift is at full
  // The drift holds at full for fullHold seconds, still moving through its
  // colors, and the finale ends there.
  return { white, whiteFade, black, groupsStart, groupsUp, groupsEnd, fadeStart, fadeEnd, driftStart,
    driftFull, end: driftFull + 1000 * (f.fullHold || 0) };
}

// The finale is designed for as many lights as its groups name (nine). For
// another count it splits the lights into the same number of groups as
// evenly as possible, in order. With fewer lights than groups, each light is
// a group of its own and the rotation is skipped: two lights taking turns
// would each switch twice a second, over the limit.
function fitFinale(f, count) {
  const designed = Math.max(...f.groups.flatMap(g => g.lights));
  if (count === designed) return f;
  const k = f.groups.length;
  if (count < k) {
    const groups = f.groups.slice(0, count).map((g, i) => ({ ...g, lights: [i + 1] }));
    return { ...f, groups, rotate: false };
  }
  let next = 1;
  const groups = f.groups.map((g, i) => {
    const size = Math.floor(count / k) + (i < count % k ? 1 : 0);
    const lights = Array.from({ length: size }, () => next++);
    return { ...g, lights };
  });
  return { ...f, groups };
}

// One plain line when the light count isn't what the finale was designed
// for; null when it is.
function lightCountNote(settings, count) {
  const seg = settings.segments.find(s => s.finale && s.enabled !== false);
  if (!seg) return null;
  const designed = Math.max(...seg.finale.groups.flatMap(g => g.lights));
  if (count === designed) return null;
  const fitted = fitFinale(seg.finale, count);
  if (fitted.rotate === false) {
    return `This demo is designed for ${designed} lights. With ${count}, the finale skips its groups taking turns around the room.`;
  }
  const sizes = fitted.groups.map(g => g.lights.length);
  return `This demo is designed for ${designed} lights. With ${count}, the finale splits them into groups of ${listWords(sizes.map(numberWord))}.`;
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const numberWord = (n) => NUMBER_WORDS[n] || String(n);
const listWords = (words) => (words.length < 2 ? words.join('')
  : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

// The finale is one stack with timed layers, bottom first:
//   the bridge: a still look that glides from the last frame to warm white,
//     holds, then fades to dark;
//   one step layer per group, lit in turn, fading up together, cut off when
//     the freeze arrives; or, with crossfadeMs (the slow version), one still
//     layer per turn, each fading in as the one before fades out;
//   the drift, fading in from driftStart;
//   the freeze on top: every group in its color, cutting in (or fading in
//     over freezeFadeInMs), then fading out.
// The freeze covers the drift while it is bright, so as it fades the drift
// shows through it: a handoff with no dark gap.
function finaleScene(f, lights, from) {
  const t = finaleTimes(f);
  const b = f.bridge || {};
  const n = f.groups.length;
  // A group's lights by their position in config.json, counted from 1.
  const idsOf = g => g.lights.map(pos => lights[pos - 1]).filter(Boolean);
  // The bridge fades from the frame the look before it ended on, not from
  // that look still running: each light then follows one fixed path to white.
  // Blending white over colors still on the move would flip suddenly when a
  // color passed the hue opposite the white's (see ENGINES.md).
  const whiteXY = color.paletteEntryToXY({ kelvin: whiteKelvin(f) });
  const white = {};
  for (const id of lights) white[id] = { x: whiteXY.x, y: whiteXY.y, brightness: 1 };
  // Each layer's `name` is what the live trace calls it; the stack ignores it.
  const layers = [{
    name: 'white',
    exitAt: t.black,
    edgeOut: { type: 'dissolve', ms: b.toBlackMs || 0 },   // linear, dark at exitAt
    scene: { engine: 'static', effectParameters: { fadeMs: b.toWhiteMs || 0, fromFrame: from || {}, targetFrame: white },
      fixtures: lights.map(id => ({ id })) },
  }];
  // Each group is its own step layer: a single rotate can't give each group
  // a color of its own, because every light passes through every palette
  // entry in turn.
  const groupLayers = (f.rotate === false || f.crossfadeMs > 0) ? [] : f.groups;
  if (f.rotate !== false && f.crossfadeMs > 0) layers.push(...crossfadeTurns(f, t, idsOf));
  for (const [i, g] of groupLayers.entries()) {
    const ids = idsOf(g);
    layers.push({
      name: 'groups',
      scope: ids,
      enterAt: t.groupsStart,
      // Only the overall level fades: the groups still cut from one to the next.
      edgeIn: { type: 'dissolve', ms: b.groupsFadeUpMs || 0 },
      exitAt: t.groupsEnd,
      scene: {
        engine: 'step',
        // One color and n - 1 darks. A forward rotate counts its offset down
        // by one per tick, so the group whose phase is k shows the color on
        // tick k: phase i + 1 lights the groups in their listed order, the
        // first group on the first tick.
        effectParameters: { patch: 'rotate', direction: 'forward', speed: f.switchEvery,
          palette: [g.color, ...Array(n - 1).fill(color.PALETTE_OFF)] },
        fixtures: ids.map(id => ({ id, phaseAssignment: (i + 1) % n })),
      },
    });
  }
  layers.push({
    name: 'drift',
    enterAt: t.driftStart,
    edgeIn: { type: 'dissolve', ms: f.driftFadeInMs },
    scene: toScene({ engine: 'wash', ...f.drift }, lights),
  });
  // Lights in no group are held dark by the freeze.
  const target = {};
  for (const id of lights) target[id] = { x: 0.3127, y: 0.3290, brightness: 0 };
  for (const g of f.groups) {
    const xy = color.hexToXY(g.color);
    for (const id of idsOf(g)) target[id] = { x: xy.x, y: xy.y, brightness: 1 };
  }
  layers.push({
    name: 'freeze',
    enterAt: t.groupsEnd,             // without freezeFadeInMs, no edgeIn: a cut
    ...(f.freezeFadeInMs > 0 ? { edgeIn: { type: 'dissolve', ms: f.freezeFadeInMs } } : {}),
    exitAt: t.fadeEnd,
    edgeOut: { type: 'dissolve', ms: f.freezeFadeMs },   // linear, ending dark at exitAt
    scene: { engine: 'static', effectParameters: { fadeMs: 0, targetFrame: target },
      fixtures: lights.map(id => ({ id })) },
  });
  return { engine: 'stack', effectParameters: { speed: 0.05, layers },
    fixtures: lights.map(id => ({ id })) };
}

// The groups taking turns without a cut: one still layer per turn, in the
// groups' listed order. Each fades in over crossfadeMs as its turn begins and
// fades out over the same time as the next turn begins, so the two overlap.
// The last turn fades out as the freeze arrives.
function crossfadeTurns(f, t, idsOf) {
  const every = f.switchEvery * 1000;
  const ms = f.crossfadeMs;
  const turns = [];
  for (let k = 0; k < f.switches; k++) {
    const g = f.groups[k % f.groups.length];
    const ids = idsOf(g);
    const xy = color.hexToXY(g.color);
    const target = {};
    for (const id of ids) target[id] = { x: xy.x, y: xy.y, brightness: 1 };
    turns.push({
      name: 'groups',
      scope: ids,
      enterAt: t.groupsStart + k * every,
      edgeIn: { type: 'dissolve', ms },
      exitAt: t.groupsStart + (k + 1) * every + ms,
      edgeOut: { type: 'dissolve', ms },
      scene: { engine: 'static', effectParameters: { fadeMs: 0, targetFrame: target }, fixtures: ids.map(id => ({ id })) },
    });
  }
  return turns;
}

// Seconds, as the brackets say them: "2.5 s", "6 s"
const secs = (ms) => `${Number((ms / 1000).toFixed(1))} s`;

// "wash drift", or "static" for an engine with no patch
function sceneWords(scene) {
  const ep = scene.effectParameters || scene;
  return ep.patch ? `${scene.engine} ${ep.patch}` : scene.engine;
}
const layerName = (layer) => sceneWords(layer.scene);

// Every step of the finale, in order, with when it begins (ms from the
// finale's start), its line from demo.json (if any) and its bracket: the
// engine of the layer that changes then, and how, with the time it takes.
// The brackets are read from the layers as built (see finaleScene), so they
// stay true when demo.json changes. `before` is the segment played before
// the finale; with none, the warm white fades in from dark rather than
// crossfading.
function finaleSteps(f, before) {
  const t = finaleTimes(f);
  const lines = f.lines || {};
  // Stand-in lights, enough for every group; the words don't depend on them.
  const most = Math.max(1, ...f.groups.flatMap(g => g.lights));
  const lights = Array.from({ length: most }, (_, i) => `light-${i + 1}`);
  const layers = finaleScene(f, lights, null).effectParameters.layers;
  const named = (name) => layers.filter(l => l.name === name);
  const [white] = named('white');
  const groups = named('groups');
  const [drift] = named('drift');
  const [freeze] = named('freeze');
  const dissolves = (edge) => !!(edge && edge.type === 'dissolve' && edge.ms > 0);
  const edgeIn = (l, word) => (dissolves(l.edgeIn) ? `${word} ${secs(l.edgeIn.ms)}` : 'cut');
  const edgeOut = (l) => (dissolves(l.edgeOut) ? `dissolve out ${secs(l.edgeOut.ms)}` : 'cut out');
  const whiteMs = white.scene.effectParameters.fadeMs;
  const steps = [
    { part: 'white', at: t.white, layers: [white],
      engines: `${layerName(white)}, ${whiteMs > 0 ? `${before ? 'crossfade' : 'fade'} in ${secs(whiteMs)}` : 'cut'}` },
    { part: 'black', at: t.whiteFade, layers: [white], engines: `${layerName(white)}, ${edgeOut(white)}` },
    // With the rotation skipped there are no groups.
    ...(groups.length ? [{ part: 'groups', at: t.groupsStart, layers: groups, engines: groupsWords(f, groups, edgeIn) }] : []),
    { part: 'freeze', at: t.groupsEnd, layers: [freeze], engines: `${layerName(freeze)}, ${edgeIn(freeze, 'dissolve in')}` },
    { part: 'fade', at: t.fadeStart, layers: [freeze], engines: `${layerName(freeze)}, ${edgeOut(freeze)}` },
    { part: 'drift', at: t.driftStart, layers: [drift], engines: `${layerName(drift)}, ${edgeIn(drift, 'dissolve in')}` },
    { part: 'hold', at: t.driftFull, layers: [drift], engines: `${layerName(drift)}, ${secs(t.end - t.driftFull)}` },
  ];
  return steps.map(p => ({ ...p, line: lines[p.part] || null }));
}

// The groups' bracket: "step rotate x3, fade up 6 s", or for groups that
// crossfade, "static x3 in turn, crossfade 1.5 s".
function groupsWords(f, groups, edgeIn) {
  const n = Math.min(f.groups.length, groups.length);
  const times = n > 1 ? ` x${n}` : '';
  if (f.crossfadeMs > 0) return `${layerName(groups[0])}${times} in turn, crossfade ${secs(f.crossfadeMs)}`;
  return `${layerName(groups[0])}${times}, ${edgeIn(groups[0], 'fade up')}`;
}

// The finale's steps that have a line to print (see finaleSteps)
function finaleParts(f, before) {
  return finaleSteps(f, before).filter(p => p.line);
}

// The bracket for a segment other than the finale: its engine and patch, or
// for a stack, its layers and how they meet.
function segmentBracket(seg, lights) {
  return seg.engine === 'stack' ? describeStack(seg, lights) : sceneWords(seg);
}

// The words at the ending: "cut", or "fade 1 s"
function endBracket(settings, how) {
  return how === 'cut' ? 'cut' : `fade ${secs(settings.fadeOutMs || 1000)}`;
}

// The stack segment's engines, top layer first: "stack: oscillate tide
// revealing wash flow beneath".
function describeStack(seg, lights) {
  // The layers as written: a gliding sweep is named as the sweep it plays.
  const layers = (seg.layers || []).map(l => toLayer(l, lights));
  const top = layers[layers.length - 1];
  if (layers.length < 2) return `stack: ${layerName(top)}`;
  const rest = layers.slice(0, -1).reverse().map(layerName).join(' over ');
  if (top.paint === 'reveal') return `stack: ${layerName(top)} revealing ${rest} beneath`;
  if (top.opacity != null && top.opacity < 1) return `stack: ${layerName(top)} at ${Math.round(top.opacity * 100)}% over ${rest}`;
  return `stack: ${layerName(top)} over ${rest}`;
}

// Text broken into lines no wider than `width`, at spaces, never inside a
// word unless a word alone is wider than the line. The first line starts
// with `first`, the rest with `rest` (spaces, so they line up under the
// text above).
function wrapText(text, width, first = '', rest = first) {
  const lines = [];
  let line = first;
  let fresh = true;            // nothing but the prefix on this line yet
  const room = () => width - line.length;
  for (let word of String(text).split(/\s+/).filter(Boolean)) {
    if (!fresh && word.length + 1 > room()) { lines.push(line); line = rest; fresh = true; }
    // A word wider than a whole line is broken; nothing else is.
    while (word.length > room() && room() > 0) {
      lines.push(line + word.slice(0, room()));
      word = word.slice(room());
      line = rest;
    }
    line += (fresh ? '' : ' ') + word;
    fresh = false;
  }
  lines.push(line);
  return lines;
}

// Settings with the slow version's overrides from demo.json's "slow" block
// laid over them: top-level fields, and under `segments`, fields for each
// segment by name. Objects merge field by field; anything else is replaced.
function slowVersion(settings) {
  const slow = settings.slow;
  if (!slow) throw new UserError('demo.json has no "slow" block, so there is no slow version.');
  const { segments: bySegment = {}, ...top } = slow;
  for (const name of Object.keys(bySegment)) {
    if (!settings.segments.some(s => s.name === name)) {
      throw new UserError(`demo.json: the "slow" block names a segment "${name}" that isn't in the list.`);
    }
  }
  const { slow: _, ...rest } = settings;
  return { ...merged(rest, top), version: 'slow',
    segments: settings.segments.map(s => (bySegment[s.name] ? merged(s, bySegment[s.name]) : s)) };
}

// The run to play, from demo.json as written. The showcase (a segment marked
// `showcase`) is left out unless `showcase` is set, and the score (the
// segment with a `finale`) unless `score` is set; with the score, the
// "score" block is laid over the settings, for the ending it needs. The slow
// version's overrides go on last. `showcaseNumber` and `scoreNumber` are the
// numbers a left-out showcase or score would have, for the hints in
// rehearsal().
function chosenRun(written, { slow = false, score = false, showcase = false } = {}) {
  const { score: withScore = {}, ...rest } = written;
  const base = score ? merged(rest, withScore) : rest;
  const settings = slow ? slowVersion(base) : base;
  const keep = (s) => (showcase || !s.showcase) && (score || !s.finale);
  const numbers = {};
  // Numbered as they would be if added on their own.
  const showcaseAt = activeSegments({ segments: settings.segments.filter(s => !s.finale) }).findIndex(s => s.showcase);
  if (!showcase && showcaseAt >= 0) numbers.showcaseNumber = showcaseAt + 1;
  const scoreAt = activeSegments({ segments: settings.segments.filter(s => showcase || !s.showcase) }).findIndex(s => s.finale);
  if (!score && scoreAt >= 0) numbers.scoreNumber = scoreAt + 1;
  return { ...settings, segments: withWarmWhite(settings.segments).filter(keep), ...numbers };
}

const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
function merged(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = (isObject(v) && isObject(base[k])) ? merged(base[k], v) : v;
  return out;
}

// One light partway from `a` to `b`, `k` from 0 to 1, along a straight line
// in xy, which never passes through an unrelated hue. A dark end takes its
// color from the other end, so only the brightness moves.
function between(a, b, k) {
  if (!a) a = { x: b.x, y: b.y, brightness: 0 };
  const from = a.brightness > 0 ? a : b;
  const to = b.brightness > 0 ? b : a;
  return { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k,
    brightness: a.brightness + (b.brightness - a.brightness) * k };
}

// How long a segment plays, in ms. The finale's length follows from its settings.
function segmentMs(seg) {
  return seg.finale ? finaleTimes(seg.finale).end : 1000 * (seg.duration || 12);
}

// The segments that play: all but those marked "enabled": false. Given the
// number of lights, the finale is fitted to it (see fitFinale).
function activeSegments(settings, count) {
  return settings.segments.filter(s => s.enabled !== false)
    .map(s => ((s.finale && count) ? { ...s, finale: fitFinale(s.finale, count) } : s));
}

// Waits `ms` on `clock`; resolves early if `cancel()` is called.
function wait(clock, ms) {
  let id, done;
  const p = new Promise(resolve => {
    done = resolve;
    id = clock.setInterval(() => { clock.clearInterval(id); resolve(); }, ms);
  });
  p.cancel = () => { clock.clearInterval(id); done(); };
  return p;
}

// A clock that only moves when told to, for working out a segment's frames
// ahead without waiting for them. run(ms) fires every timer due in that
// time, in order.
function stepClock(start = 0) {
  let now = start;
  let timers = [];
  let seq = 0;
  return {
    now: () => now,
    setInterval(fn, ms) { const t = { fn, ms, next: now + ms, seq: seq++ }; timers.push(t); return t; },
    clearInterval(t) { timers = timers.filter(x => x !== t); },
    run(ms) {
      const until = now + ms;
      for (;;) {
        const due = timers.filter(t => t.next <= until).sort((a, b) => a.next - b.next || a.seq - b.seq)[0];
        if (!due) break;
        now = due.next;
        due.next += due.ms;
        due.fn();
      }
      now = until;
    },
  };
}

// Whether a segment's opening is drawn from the one before it: the finale's
// warm white crossfades in from the last frame the look before it sent.
const followsBefore = (seg) => !!seg.finale;

// Every light dark, in the finale's warm white, for its opening to rise from
function darkStart(seg, lights) {
  const xy = color.paletteEntryToXY({ kelvin: whiteKelvin(seg.finale) });
  const frame = {};
  for (const id of lights) frame[id] = { x: xy.x, y: xy.y, brightness: 0 };
  return frame;
}

// Whether a segment's frames can be worked out ahead from the time alone.
// A wash other than drift, oscillate, and a chase in a set direction take all
// their time from the clock the loop passes them, and so does a stack of only
// those: it reads the computer's clock once, as it starts, which lastLook's
// clock starts from. The others are left out: drift, step's random patches
// and a random chase make random choices, and static reads the computer's
// clock as it goes.
function canWorkOut(seg) {
  if (seg.engine === 'stack') return !seg.finale && (seg.layers || []).length > 0 && seg.layers.every(canWorkOut);
  if (seg.engine === 'wash') return seg.patch !== 'drift';
  if (seg.engine === 'chase') return seg.direction !== 'random';
  return seg.engine === 'oscillate';
}

// The last frame a segment sends when it plays in full, worked out ahead on
// a clock of its own, sending nothing; null when it can't be (see
// canWorkOut). A rehearsal starts the next segment from it, so the opening
// reads as it does in the full run.
async function lastLook(seg, lights, renderHz = 50) {
  if (!canWorkOut(seg)) return null;
  let frame = null;
  // Started at the present time, as a real run is: an engine reading a
  // start time of 0 would take it as unset.
  const clock = stepClock(Date.now());
  const loop = createLoop({ engine: getEngine(seg.engine), scene: toScene(seg, lights, null), lights, clock, renderHz,
    output: { send(f) { frame = f; } } });
  await loop.start();
  // The demo's own timer ends a segment at its last instant, ahead of a
  // frame due at that same instant, so stop just short of it.
  clock.run(segmentMs(seg) - 1);
  await loop.stop();
  return frame;
}

// Runs the demo. Returns { done, stop, next }: `done` resolves once the lights are
// dark and the output is closed; `stop()` cuts the current segment short and
// fades out. `onSegment(seg, index, { first, opening })` is called as each
// segment starts (`first` for the first to play, `opening` when it starts
// from dark rather than from another),
// `onPart({ part, at, line })` as each part of the finale begins, and
// `onEnd(how)` as the ending begins: 'fade', or 'cut' when settings.end is
// "cut". A stop always fades. `trace` is an optional tracer (src/trace.js).
// To rehearse part of it: `first` is the index of the segment to start at
// (default 0), `only` plays just that one, and `from` is the frame to start
// from (see lastLook); without it a segment that follows the one before
// starts from dark. With `manual`, each segment plays until `next()` is
// called instead of for its duration. The finale keeps its own timing, and
// next() does nothing until it has played through; then it holds its last
// look, still moving, until next() brings the ending. `onPrompt(text)`
// is called with what the keys do now, each time that changes.
function runDemo({ settings, output, lights, clock = realClock, renderHz = 50, onSegment, onPart, onEnd, trace,
  first = 0, only = false, from = null, manual = false, onPrompt }) {
  let advance = null;     // ends the wait for next(), while there is one
  let stopped = false;
  let current = null;     // the running loop
  let pause = null;       // the running wait
  let last = from;        // the last frame sent, to fade from
  // With crossfadeMs (the slow version), each segment glides in from the
  // last frame sent, or from dark, rather than cutting in.
  const crossMs = settings.crossfadeMs > 0 ? settings.crossfadeMs : 0;
  let fade = null;        // { from, at }: the crossfade under way

  // Each segment's loop sends through this, so opening and closing the real
  // output happens once, around the whole demo. While a crossfade is under
  // way, what is sent (and traced) is the blend, not the loop's own frame.
  const relay = {
    send(frame) {
      let out = frame;
      if (fade) {
        const k = (clock.now() - fade.at) / crossMs;
        if (k >= 1) fade = null;
        else {
          out = {};
          for (const id of Object.keys(frame)) out[id] = between(fade.from && fade.from[id], frame[id], k);
        }
      }
      last = out;
      output.send(out);
      if (crossMs && trace) trace.frame(out, clock.now());
    },
  };
  // With crossfades the relay traces what is sent, so the loop's tracer
  // leaves frames out.
  const loopTrace = (crossMs && trace) ? { ...trace, frame() {} } : trace;

  // The ending's frames are sent here, not by a loop, so they are traced here.
  function send(frame) {
    output.send(frame);
    if (trace) trace.frame(frame, clock.now());
  }

  function dark() {
    const frame = {};
    for (const id of Object.keys(last)) frame[id] = { x: last[id].x, y: last[id].y, brightness: 0 };
    return frame;
  }

  async function holdDark() {
    for (let i = 0; i < DARK_FRAMES; i++) {
      send(dark());
      if (i < DARK_FRAMES - 1) await wait(clock, 1000 / renderHz);
    }
  }

  async function fadeOut() {
    if (!last) return;
    // Named first, so the trace redrawn beneath the ending's line says so.
    if (trace && trace.label) trace.label('fading to dark');
    if (onEnd) onEnd('fade');
    const steps = Math.max(1, Math.round((settings.fadeOutMs || 1000) * renderHz / 1000));
    const from = last;
    for (let i = 1; i <= steps; i++) {
      const k = 1 - i / steps;
      const frame = {};
      for (const id of Object.keys(from)) {
        frame[id] = { x: from[id].x, y: from[id].y, brightness: from[id].brightness * k };
      }
      send(frame);
      if (i < steps) await (pause = wait(clock, 1000 / renderHz));
    }
    await holdDark();
  }

  async function cutToDark() {
    if (!last) return;
    if (trace && trace.label) trace.label('cut to dark');
    if (onEnd) onEnd('cut');
    await holdDark();
  }

  // Calls onPart for each part at its time, on the same clock as the lights,
  // and names the part in the trace. A part with no line (the hold) is only
  // named. Returns a function that cancels the parts still to come.
  function announce(parts, heading) {
    const timers = [];
    const tell = (p) => {
      if (p.line && onPart) onPart(p);
      if (trace && trace.label) trace.label(`${heading}, ${p.part}`);
    };
    for (const p of parts) {
      if (p.at <= 0) { tell(p); continue; }
      const id = clock.setInterval(() => { clock.clearInterval(id); tell(p); }, p.at);
      timers.push(id);
    }
    return () => { for (const id of timers) clock.clearInterval(id); };
  }

  // Waits for next(); cancel() ends it too, as for wait().
  function untilNext() {
    let end;
    const p = new Promise((resolve) => { end = () => { advance = null; resolve(); }; });
    advance = end;
    p.cancel = end;
    return p;
  }

  // What Enter does now, for the live trace's last line
  const hint = (text) => { if (manual && trace && trace.hint) trace.hint(text); };

  // The same as a line of its own, for every view. It is said once and not
  // redrawn, so a screen reader announces it.
  let prompted = null;
  const prompt = (text) => {
    if (!manual || !onPrompt || text === prompted) return;
    prompted = text;
    onPrompt(text);
  };

  const segments = activeSegments(settings, lights.length);
  const done = (async () => {
    if (typeof output.open === 'function') await output.open();
    try {
      const end = only ? first + 1 : segments.length;
      for (let i = first; i < end && !stopped; i++) {
        const seg = segments[i];
        const engine = getEngine(seg.engine);
        if (!engine) throw new UserError(`demo.json: unknown engine "${seg.engine}" in "${seg.name}".`);
        // Named before the segment's lines print, so the block redrawn
        // beneath them says what is starting.
        const count = `${i + 1}/${segments.length}`;
        if (trace && trace.label) trace.label(`${count} ${seg.name}`);
        const after = i + 1 < end ? segments[i + 1] : null;
        const enterDoes = !after ? 'Enter: end' : (after.finale ? 'Enter: start score' : 'Enter: next');
        hint(seg.finale ? null : enterDoes);
        if (onSegment) onSegment(seg, i, { first: i === first, opening: i === first && !from });
        const keysDo = `${enterDoes === 'Enter: next' ? 'Enter: next effect' : enterDoes}. Ctrl+C: quit.`;
        // Enter does nothing while the finale plays, so only Ctrl+C is named.
        prompt(seg.finale ? 'Ctrl+C: quit.' : keysDo);
        // The picture row spaces the finale's groups apart.
        if (trace && trace.groups) {
          trace.groups(seg.finale ? seg.finale.groups.map(g => g.lights.map(pos => lights[pos - 1]).filter(Boolean)) : null);
        }
        // A rehearsal starting at a segment that follows the one before,
        // with no frame to start from, starts from dark.
        const startDark = i === first && !last && followsBefore(seg);
        // The finale glides in by itself, from the frame before it.
        if (crossMs && !followsBefore(seg)) fade = { from: last, at: clock.now() };
        current = createLoop({ engine, scene: toScene(seg, lights, startDark ? darkStart(seg, lights) : last), lights,
          output: relay, clock, renderHz, trace: loopTrace });
        await current.start();
        const cancelParts = (seg.finale && (onPart || trace))
          // Starting from dark, there is nothing to crossfade from.
          ? announce(finaleSteps(seg.finale, (i === first && !from) ? null : segments[i - 1]), `${count} ${seg.name}`)
          : () => {};
        if (!stopped && !(manual && !seg.finale)) await (pause = wait(clock, segmentMs(seg)));
        if (!stopped && manual) {
          // New for the finale, which has now played through and is holding
          hint(enterDoes);
          prompt(keysDo);
          await (pause = untilNext());
        }
        cancelParts();
        await current.stop();
      }
      hint(null);
      if (settings.end === 'cut' && !stopped) await cutToDark();
      else await fadeOut();
    } finally {
      if (typeof output.close === 'function') await output.close();
    }
  })();

  return {
    done,
    stop() {
      if (stopped) return;
      stopped = true;
      if (pause) pause.cancel();
    },
    next() { if (advance) advance(); },
  };
}

// What the terminal says as the demo plays, for someone watching the lights:
// a dashed rule, then each segment's title, with its description indented
// beneath; each finale step's line as it begins; and the ending. The engines
// running go in square brackets on a line of their own below, indented
// three more. Lines wrap at spaces to `width()`, each continuation lined up
// under the text above. Plain text, so it reads well on camera and to a
// screen reader. `print` takes one line; `interrupted()` is true once
// Ctrl+C has been pressed, which prints its own line. `rule()`, if given,
// returns the dashed rule.
// `sayVersion` false leaves out the slow version's first line, when the
// notice has already printed it in place of the warning.
function narrate(settings, print, interrupted = () => false, lights = null, { rule = null, width = () => 79, sayVersion = true } = {}) {
  const crossMs = settings.crossfadeMs > 0 ? settings.crossfadeMs : 0;
  const count = activeSegments(settings).length;
  const indent = ' '.repeat(`${count}/${count}  `.length);   // under the segment's name
  const inner = `${indent}   `;                               // the brackets
  const ids = lights || Array.from({ length: 9 }, (_, i) => `light-${i + 1}`);
  const say = (text, first, rest = first) => { for (const line of wrapText(text, width(), first, rest)) print(line); };
  return {
    onSegment(seg, i, { first = i === 0, opening = first } = {}) {
      // The slow version says so once, before its first segment.
      if (first && sayVersion && settings.version === 'slow') say(SLOW_LINE, '');
      if (rule) print(rule());
      say(`${seg.name} (${Math.round(segmentMs(seg) / 1000)} s)`, `${i + 1}/${count}  `, indent);
      if (seg.description) say(seg.description, indent);
      // The finale's steps carry their own brackets.
      // In the slow version each segment glides in (see runDemo).
      const glide = crossMs ? `, ${opening ? 'fade' : 'crossfade'} in ${secs(crossMs)}` : '';
      if (!seg.finale) say(`[${segmentBracket(seg, ids)}${glide}]`, inner);
    },
    onPart(p) {
      say(p.line, indent);
      if (p.engines) say(`[${p.engines}]`, inner);
    },
    onPrompt(text) { say(text, ''); },
    onEnd(how) {
      const line = settings.endLines && settings.endLines[how];
      if (!line || interrupted()) return;
      say(line, indent);
      say(`[${endBracket(settings, how)}]`, inner);
    },
  };
}

const HINT = TRACE_HINT;

// The narration's first line in the slow version
const SLOW_LINE = 'Slow version: no flashing and no cuts; every change glides.';

// --only <n> or --from <n> from the command line, as { first, only } with
// first counted from 0; null when neither is given. A bad value is an error
// that lists the segments with their numbers, and says how to add the
// showcase or the score when the run leaves them out.
function rehearsal(argv, settings) {
  const segs = activeSegments(settings);
  const list = segs.map((s, i) => `  ${i + 1}  ${s.name}`).join('\n');
  const given = ['--only', '--from'].filter(f => argv.includes(f));
  if (!given.length) return null;
  if (given.length > 1) throw new UserError(`Use --only or --from, not both. The segments:\n${list}`);
  const name = given[0];
  const raw = argv[argv.indexOf(name) + 1];
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > segs.length) {
    throw new UserError(`${name} needs a segment number from 1 to ${segs.length}${raw == null ? '' : `, not "${raw}"`}. The segments:\n${list}`
      + (settings.showcaseNumber ? `\nTo include the showcase, as segment ${settings.showcaseNumber}, add --showcase.` : '')
      + (settings.scoreNumber ? `\nTo include the score, as segment ${settings.scoreNumber}, add --score.` : ''));
  }
  return { first: n - 1, only: name === '--only' };
}

const HELP = `Usage: npm run demo -- [options]

Plays five looks on the entertainment area in config.json, in about 1 minute,
or 1 minute 15 seconds with --showcase; --score adds about 45 seconds. The slow
version, with no flashing and no cuts, takes about 50 seconds, or 1 minute with
--showcase; --score adds about 50 seconds.

  --console         draw the lights in the terminal instead of sending them
  --output console  the same as --console (--output hue is the default)
  --lights <n>      number of lights for --console (default 9)
  --plain           text instead of colored blocks (also when NO_COLOR is set
                    or the output isn't a terminal)
  --every <ms>      how often --console or a trace prints (default: once a
                    second; --trace updates four times a second)
  --trace           the numbers behind each frame, updating in place
  --trace-log       the same numbers as plain lines that scroll
  --slow            the slow version, without asking
  --showcase        add the streaming showcase after the stack: every light
                    gliding on its own, updated about 50 times a second
  --score           add the short score at the end, for watching with a
                    performer in the space
  --manual          each segment plays until you press Enter, for presenting or
                    filming; the score plays through, then holds until Enter
                    (from a terminal only)
  --only <n>        play just segment n
  --from <n>        play from segment n to the end
  --yes             start without waiting for Enter
  --no-off          don't turn the lights off at the end; leave them to the
                    bridge, which may bring back how they were before
  --again           at the end, offer to run again (from a terminal only)
  --debug           show the full error for an unexpected failure
  --help            this list`;

const FLAGS = ['--console', '--plain', '--trace', '--trace-log', '--slow', '--showcase', '--score', '--manual', '--no-off', '--yes', '--again', '--debug', '--help'];
const VALUED = ['--output', '--lights', '--every', '--only', '--from'];

// Unknown options are an error, as in play.js, so a mistyped one is never
// silently ignored.
function checkOptions(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (VALUED.includes(argv[i])) { i++; continue; }
    if (!FLAGS.includes(argv[i])) throw new UserError(`Unknown option "${argv[i]}". Run with --help for the list.`);
  }
}

// The command line: see HELP. `io` replaces the terminal, the output and the
// clock, for tests.
async function main(argv = process.argv.slice(2), io = {}) {
  // Piped into a program that stops reading early (`| head`): stop
  // printing, and stop the run as Ctrl+C does (see watchPipe).
  const hooks = { onPipeClosed: () => {} };
  const pipe = watchPipe(io.stdout || process.stdout, () => hooks.onPipeClosed());
  try {
    return await run(argv, io, pipe, hooks);
  } finally {
    pipe.unwatch();
  }
}

async function run(argv, io, pipe, hooks) {
  const input = ('stdin' in io) ? io.stdin : process.stdin;
  const stdout = pipe.stream;
  const printLine = io.print || ((line) => console.log(line));
  const print = (line) => { if (!pipe.closed()) printLine(line); };
  const flag = (name) => argv.includes(name);
  const valueOf = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  checkOptions(argv);
  if (flag('--help')) { print(HELP); return; }
  const outputName = valueOf('--output');
  if (outputName !== undefined && !['console', 'hue'].includes(outputName)) {
    throw new UserError(`--output must be console or hue, not "${outputName}".`);
  }
  const toConsole = flag('--console') || outputName === 'console';
  const lightsRaw = valueOf('--lights');
  const count = lightsRaw === undefined ? 9 : Number(lightsRaw);
  if (!Number.isInteger(count) || count < 1) throw new UserError('--lights must be a whole number of lights, 1 or more.');
  if (lightsRaw !== undefined && !toConsole) {
    throw new UserError('--lights is for --console; with lights, config.json says which lights there are.');
  }
  const manual = flag('--manual');
  if (manual && !(input && input.isTTY)) {
    throw new UserError('--manual needs a terminal: each segment plays until you press Enter.');
  }
  const everyAt = argv.indexOf('--every');
  const every = everyAt >= 0 ? Number(argv[everyAt + 1]) : null;
  if (everyAt >= 0 && !(every > 0)) throw new UserError('--every must be a positive number of ms.');

  const written = io.settings || JSON.parse(fs.readFileSync(path.join(__dirname, 'demo.json'), 'utf8'));
  // --slow picks the slow version now; otherwise it can be typed at the prompt.
  const choice = { score: flag('--score'), showcase: flag('--showcase') };
  let settings = chosenRun(written, { ...choice, slow: flag('--slow') });
  // Checked before the notice, so a bad number never waits for Enter.
  let part = rehearsal(argv, settings);
  const view = flag('--trace-log') ? 'log' : (flag('--trace') ? 'live' : null);
  // A dashed rule one less than the window's width, so it never wraps
  const size = (typeof stdout.getWindowSize === 'function' && stdout.isTTY) ? () => stdout.getWindowSize() : () => [];
  // Text wraps to the window on a terminal; written to a file or a pipe,
  // where there is no window, lines stay whole and rules are 79 wide.
  const across = () => (size()[0] > 0 ? size()[0] : null);
  const width = () => (across() ? Math.max(1, across() - 1) : Infinity);
  const rule = () => '-'.repeat(across() ? width() : 79);
  // Made now but not opened: nothing reaches the lights before Enter.
  // With a trace on, the trace shows each light's values, so the console's
  // own lines are left out rather than shown twice. A run again gets a new
  // output and trace.
  const makeOutput = (tracing) => io.output || (toConsole
    ? (tracing ? { send() {} } : createConsoleOutput({ every: every || 1000, plain: flag('--plain'), stream: stdout }))
    : createHueOutput({ configPath: path.resolve('config.json'), lightsOff: !flag('--no-off') }));
  const makeTrace = () => (view ? createTracer({ view, every: every || undefined, stream: stdout, print, plain: flag('--plain') }) : null);
  let trace = makeTrace();
  let output = makeOutput(!!trace);
  const lights = output.lights || Array.from({ length: count }, (_, i) => `light-${i + 1}`);

  const note = lightCountNote(settings, lights.length);
  // Other text wraps at spaces to the window too, like the narration.
  const prose = (out) => (line) => { for (const l of wrapText(line, width())) out(l); };
  const go = await startNotice({ print: prose(print), input, yes: flag('--yes'),
    hint: view ? null : HINT, lines: note ? [note] : [], offerSlow: !flag('--slow') && !!written.slow,
    // With --slow there is no flashing to warn of: the slow line says what plays.
    // Typed at the prompt, slow comes after the warning, and the run opens with it.
    warning: flag('--slow') ? [SLOW_LINE] : WARNING });
  // Closed while the notice waited: nothing has started, so nothing to stop.
  if (pipe.closed()) return;
  if (!go) {
    prose(print)('Cancelled; the lights were not touched.');
    return;
  }
  if (go === 'slow') {
    settings = chosenRun(written, { ...choice, slow: true });
    // Segment numbers follow what plays, so --only and --from count again.
    part = rehearsal(argv, settings);
  }

  // A rehearsal starting at a segment that follows the one before starts
  // from that one's last frame, worked out ahead, or else from dark. The
  // slow version always rises from dark: the lights aren't showing that
  // frame, so starting from it would switch them on at once.
  let from = null;
  const segs = activeSegments(settings, lights.length);
  if (part && part.first > 0 && followsBefore(segs[part.first]) && settings.version !== 'slow') {
    from = await lastLook(segs[part.first - 1], lights);
    if (!from) {
      prose(print)(`Starting from dark: the look before it (${part.first}/${segs.length} ${segs[part.first - 1].name}) can't be worked out ahead.`);
    }
  }

  // --again asks to run again at the end, only where someone can answer.
  const again = flag('--again') && !!input && !!input.isTTY;
  for (let run = 0; ; run++) {
    if (run > 0) { trace = makeTrace(); output = makeOutput(!!trace); }
    const t = trace;
    // Other text goes through the tracer, so the live view draws beneath it.
    const say = t ? (line) => t.say(line) : print;
    let interrupted = false;
    const demo = runDemo({
      settings, output, lights, trace: t, clock: io.clock, manual,
      ...(part ? { first: part.first, only: part.only, from } : {}),
      ...narrate(settings, say, () => interrupted, lights, { rule, width, sayVersion: !(run === 0 && flag('--slow')) }),
    });
    if (io.onDemo) io.onDemo(demo);
    // Fades out and closes the stream, quietly: there is no one to read it.
    hooks.onPipeClosed = () => { interrupted = true; demo.stop(); };
    const onSignal = () => {
      if (interrupted) process.exit(130);   // a second Ctrl+C: leave now
      interrupted = true;
      say('\nFading out...');
      demo.stop();
    };
    if (!io.output) {
      process.on('SIGINT', onSignal);
      process.on('SIGTERM', onSignal);
    }
    const unlisten = manual ? listenForEnter(input, { onEnter: demo.next, onQuit: onSignal, onEnd: demo.stop,
      now: io.clock ? io.clock.now : Date.now }) : () => {};
    try {
      await demo.done;
    } finally {
      unlisten();   // hands the terminal back as it was
    }
    // An output that hands its lights back to a bridge says if they stayed dark.
    prose(say)(output.leftDark === false ? 'Done; the bridge has the lights again.' : 'Done; the lights are dark.');
    // Ctrl+C at the prompt quits at once: the lights are dark and the
    // stream is closed, so there is nothing left to fade.
    if (!io.output) {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
    }
    if (!again || interrupted || pipe.closed()) return;
    prose(say)(AGAIN_PROMPT);
    if (!(await waitForEnter(input))) return;
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(`Error: ${e && e.message ? e.message : e}`);
    if (!(e instanceof UserError) && process.argv.includes('--debug') && e && e.stack) console.error(e.stack);
    process.exit(1);
  });
}

module.exports = { main, runDemo, narrate, slowVersion, chosenRun, SLOW_LINE, lastLook, canWorkOut, rehearsal, toScene, activeSegments, fitFinale, lightCountNote,
  finaleTimes, finaleParts, finaleSteps, segmentMs, describeStack, wrapText, whiteKelvin, HINT, HELP };
