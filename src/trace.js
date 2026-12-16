// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Trace: shows the numbers behind each frame while the lights play. Pass a
// tracer to createLoop as `trace`; it only reads, so what the lights get is
// the same with or without it. Two views:
//   live  a short block that updates in place: the time and the timing,
//         each engine's position, a stack's weights, a picture row
//         of the room (a character per light), one line per light. It is
//         cut to fit the window, so no line wraps.
//   log   plain lines that scroll, one per sample, everything on that line

'use strict';

const compositor = require('./engines/compositor');
const { xyBriToSrgb } = require('./color');

const pct = (v) => `${(Math.max(0, v) * 100).toFixed(1)}%`;
const xy4 = (v) => v.toFixed(4);
const secs = (ms) => `${(ms / 1000).toFixed(2)}s`;
const w4 = (v) => v.toFixed(4);
const pct0 = (v) => `${Math.round(Math.max(0, v) * 100)}%`;

// ANSI escapes for the live view: move the cursor up, clear the line, clear
// to the end of the screen.
const up = (n) => (n > 0 ? `\x1b[${n}A` : '');
const CLEAR_LINE = '\x1b[2K';
const CLEAR_BELOW = '\x1b[J';

// A line cut to `width` characters, ending in "…" when cut. A line exactly as
// wide as the window can wrap on some terminals, so callers pass one less.
function cut(line, width) {
  if (line.length <= width) return line;
  return width > 1 ? `${line.slice(0, width - 1)}…` : line.slice(0, Math.max(0, width));
}

// The picture row's character for a light, by brightness: dark below 2%,
// dim below 34%, medium below 67%, bright from there up. ASCII, so each is
// exactly one character cell wide.
const LEVELS = [[0.02, '.'], [0.34, '-'], [0.67, '+'], [Infinity, '*']];
function levelChar(brightness) {
  return LEVELS.find(([below]) => brightness < below)[1];
}

// How the picture row is colored: '24bit' when the terminal says it can
// (COLORTERM), '256' otherwise, 'none' with `plain` or NO_COLOR set (see
// no-color.org: set and not empty).
function colorDepth(env, plain) {
  if (plain || (env.NO_COLOR != null && env.NO_COLOR !== '')) return 'none';
  return /^(truecolor|24bit)$/i.test(env.COLORTERM || '') ? '24bit' : '256';
}

// The 240 of the 256 terminal colors that every terminal defines alike: a
// 6×6×6 cube and 24 grays. The first 16 are left out; each terminal sets
// its own.
const CUBE = [0, 95, 135, 175, 215, 255];
const PALETTE_256 = [];
for (let i = 0; i < 216; i++) PALETTE_256.push([16 + i, CUBE[Math.floor(i / 36)], CUBE[Math.floor(i / 6) % 6], CUBE[i % 6]]);
for (let i = 0; i < 24; i++) PALETTE_256.push([232 + i, 8 + 10 * i, 8 + 10 * i, 8 + 10 * i]);
function nearest256(r, g, b) {
  let best = null, bestD = Infinity;
  for (const [n, pr, pg, pb] of PALETTE_256) {
    const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
    if (d < bestD) { best = n; bestD = d; }
  }
  return best;
}

// A picture character in its light's color. The color is taken at full
// brightness, so a dim light still shows its hue; the character itself
// shows the level. A dark light has no color to show.
function paint(ch, slot, depth) {
  if (depth === 'none' || !slot || ch === '.') return ch;
  const c = xyBriToSrgb(slot.x, slot.y, 1);
  const [r, g, b] = [c.r, c.g, c.b].map(v => Math.round(v * 255));
  const fg = depth === '24bit' ? `38;2;${r};${g};${b}` : `38;5;${nearest256(r, g, b)}`;
  return `\x1b[${fg}m${ch}\x1b[0m`;
}

// Repeats side by side say the same thing once: three group layers on the
// same step read "groups 2/3", not three times over.
function once(items) {
  return items.filter((item, i) => i === 0 || item !== items[i - 1]);
}

// A short name for an engine in the live view: the patch where that is what
// tells it apart (an oscillate tide is "tide", a wash drift "drift").
function shortName(engineName, patch) {
  if (engineName === 'oscillate' && patch) return patch;
  if (engineName === 'wash' && patch === 'drift') return 'drift';
  return String(engineName);
}

// Numbers padded to a fixed width, so the live lines don't shift as they count
const pad = (n, width) => String(n).padStart(width);
const of = (k, len) => `${pad(k, String(len).length)}/${len}`;

// Where an engine is, in a few characters ("2/3"); empty when there's
// nothing to count. `waves` is an oscillate's wave count.
function shortPosition(engineName, state, waves) {
  if (!state) return '';
  if (engineName === 'step') {
    const len = (state.palette || []).length;
    if (!len) return '';
    if (state.patch && state.patch.behavior === 'unison') return of(state.unisonIdx + 1, len);
    if (state.patch && state.patch.behavior === 'mosaic') return `shuffle ${pad(state.mosaicTicks, 3)}`;
    const k = (state.direction === 'reverse') ? state.phaseOffset : (len - state.phaseOffset) % len;
    return of(k + 1, len);
  }
  if (engineName === 'chase') return `head ${pad(state.stepNum, 2)}`;
  if (engineName === 'wash') {
    const len = (state.palette || []).length;
    return (state.patchName !== 'drift' && len) ? of(state.colorStep + 1, len) : '';
  }
  if (engineName === 'oscillate') return `wave ${pad(waves, 3)}`;
  return '';
}

// "wash drift", or "static" for an engine with no patch
function sceneName(scene) {
  const ep = (scene && scene.effectParameters) || {};
  return ep.patch ? `${scene.engine} ${ep.patch}` : String(scene && scene.engine);
}

// Where an engine is after a tick, read from its own state. Words, not field
// names; empty when the engine keeps nothing to show.
function position(engineName, state) {
  if (!state) return '';
  if (engineName === 'step') {
    const len = (state.palette || []).length;
    if (!len) return '';
    if (state.patch && state.patch.behavior === 'unison') return `color ${state.unisonIdx + 1} of ${len}`;
    if (state.patch && state.patch.behavior === 'mosaic') return `shuffle ${state.mosaicTicks}`;
    // Forward counts its offset down from len, reverse up from -1.
    const k = (state.direction === 'reverse') ? state.phaseOffset : (len - state.phaseOffset) % len;
    return `step ${k + 1} of ${len}`;
  }
  if (engineName === 'chase') return `head at step ${state.stepNum}`;
  if (engineName === 'wash') {
    if (state.patchName === 'drift') return 'each light on its own journey';
    const len = (state.palette || []).length;
    return len ? `color ${state.colorStep + 1} of ${len}` : '';
  }
  if (engineName === 'static') return 'holding';
  return '';
}

// Whether a stack layer is dissolving in or out at `now`
function fadeKind(layer, now, epoch) {
  const ein = layer.edgeIn && layer.edgeIn.type === 'dissolve' && layer.edgeIn.ms > 0;
  const eout = layer.edgeOut && layer.edgeOut.type === 'dissolve' && layer.edgeOut.ms > 0;
  if (ein && now < epoch + (layer.enterAt || 0) + layer.edgeIn.ms) return 'in';
  if (eout && layer.exitAt != null && now > epoch + layer.exitAt - layer.edgeOut.ms) return 'out';
  return null;
}

// Whether `stream` can redraw lines in place
function canRedraw(stream) {
  return !!(stream && stream.isTTY && process.env.TERM !== 'dumb');
}

// createTracer({ view, every, stream, print, renderHz })
//   view      'live' (default) or 'log'. Live falls back to log, with a note,
//             when the stream can't redraw (a file, a pipe, a dumb terminal).
//   every     ms between samples (default: live 250, log 1000)
//   stream    where the live view draws (default process.stdout)
//   print     takes one line, for the log view and for other text
//             (default: written to the stream)
//   renderHz  the frame rate expected, to spot late frames (default 50)
//   plain     draw the live picture row without color (as NO_COLOR does)
//   env       where COLORTERM and NO_COLOR are read (default process.env)
// Returns { view, start, tick, frame, stop, label, say, groups }.
// `label(text)` names what is playing, in the log. `say(line)` prints a line
// of other text, above the live block so it isn't overwritten.
//
// The live block fits the window, measured at each draw and again when the
// window is resized: every line is cut to the width, and if the block is too
// tall the weights line goes, then the ticks line, then the picture row. If
// the heading and the lights still don't fit, the trace switches to the log
// and says so once. `groups(lists)` sets groups of light ids for the
// picture row, drawn with a space between groups; null for none. `hint(text)`
// sets a short last line for the live block; null for none.
function createTracer(options) {
  const opts = options || {};
  const stream = opts.stream || process.stdout;
  const print = opts.print || ((line) => stream.write(`${line}\n`));
  let view = (opts.view === 'log') ? 'log' : 'live';
  let fellBack = false;
  if (view === 'live' && !canRedraw(stream)) { view = 'log'; fellBack = true; }
  const everyGiven = Number(opts.every) > 0;
  let every = everyGiven ? Number(opts.every) : (view === 'live' ? 250 : 1000);
  let renderHz = Number(opts.renderHz) > 0 ? Number(opts.renderHz) : 50;
  const depth = colorDepth(opts.env || process.env, !!opts.plain);
  let groups = null;           // lists of light ids, for spaces in the picture row
  let hint = null;             // a short line under the live block, such as which key does what
  const widest = {};           // per line of the block, the widest drawn under this label

  let firstAt = null;          // the first loop's start, so times run on across loops
  let current = null;          // { name, engineName, state, isStack, seen }
  let label = '';
  let nextSampleAt = null;     // samples fall on a grid of `every` ms, so they keep their rate
  let lastSampleAt = null;
  let lastFrame = null, lastNow = null;
  let frames = 0, late = 0, lastFrameAt = null;
  let timing = '';             // the last sample's timing words, kept for redraws between samples
  let liveTiming = '';         // the same, short, for the live heading
  const ticks = new Map();     // name → { where, count, wrapped } since the last sample
  const latest = new Map();    // layer index (or 'scene') → its last tick, short, for the live view
  let inputs = null;           // the layers the stack last passed the compositor
  let realCompose = null;
  const waves = new WeakMap(); // oscillate state → waves counted, kept here, not in the state
  let drawn = [];              // the widths of the live block's lines now on screen

  // The window's size; a stream that isn't a terminal reports none.
  const size = () => (typeof stream.getWindowSize === 'function' && stream.getWindowSize()) || [];
  const across = () => (size()[0] > 0 ? size()[0] : 80);
  const rows = () => (size()[1] > 0 ? size()[1] : 24);

  // How many rows the block on screen takes. A terminal that rewraps its
  // text when the window narrows splits each long line over several rows.
  function rowsDrawn() {
    const w = across();
    return drawn.reduce((n, width) => n + Math.max(1, Math.ceil(width / w)), 0);
  }

  // Redraws at once when the window changes size, so the block refits.
  const onResize = () => { if (view === 'live' && drawn.length && lastFrame) draw(lastNow); };
  if (view === 'live' && typeof stream.on === 'function') stream.on('resize', onResize);

  const stamp = (now) => `t ${secs(now - firstAt)}`;

  // Watches the stack's calls to the compositor, to read each layer's weight.
  // The call itself passes straight through.
  function listen() {
    if (realCompose) return;
    realCompose = compositor.compose;
    compositor.compose = (layers, o) => { inputs = layers; return realCompose(layers, o); };
  }
  function unlisten() {
    if (!realCompose) return;
    compositor.compose = realCompose;
    realCompose = null;
  }

  function start({ scene, state, now, renderHz: hz }) {
    if (firstAt == null) firstAt = now;
    if (fellBack) {
      print('The output can\'t update in place, so the trace prints plain lines instead (as --trace-log).');
      fellBack = false;
    }
    if (Number(hz) > 0) renderHz = Number(hz);
    const isStack = scene.engine === 'stack';
    const ep = scene.effectParameters || {};
    current = {
      name: sceneName(scene),
      engineName: scene.engine,
      state,
      isStack,
      // A layer's `name`, when the scene gives one, is what the live view calls it.
      layerNames: isStack ? (ep.layers || []).map(l => (l && l.name) || null) : null,
      // Per stack layer: the last beat seen, to catch each layer's ticks
      seen: isStack ? state.layers.map(() => ({ beat: null })) : null,
    };
    latest.clear();
    if (isStack) listen();
  }

  function noteTick(name, engineName, state, wrapped, key, short) {
    let where = position(engineName, state);
    if (engineName === 'oscillate') {
      // One tick is one wave.
      waves.set(state, (waves.get(state) || 0) + 1);
      where = `wave ${waves.get(state)}`;
    }
    const pos = shortPosition(engineName, state, waves.get(state));
    // "(wraps)" or as many spaces, so the line keeps its width. An engine
    // with no position to show (a drift, a still look) shows just its name.
    latest.set(key, pos ? `${short} ${pos}${wrapped ? ' (wraps)' : '        '}` : short);
    const t = ticks.get(name) || { count: 0, wrapped: false };
    t.count++;
    t.where = where;
    t.wrapped = t.wrapped || !!wrapped;
    ticks.set(name, t);
  }

  // "layer 2 oscillate tide". Engines with patches keep the patch's name in
  // their state as patchName.
  function layerName(layer) {
    const patch = layer.engineState && layer.engineState.patchName;
    return `layer ${layer.index + 1} ${layer.engineName}${patch ? ` ${patch}` : ''}`;
  }

  // The live view's name for a layer
  function layerShort(layer) {
    const given = current.layerNames && current.layerNames[layer.index];
    return given || shortName(layer.engineName, layer.engineState && layer.engineState.patchName);
  }

  // The stack's layers playing at `now`: entered and not yet gone
  function running(now) {
    const state = current.state;
    const epoch = state.epochMs;
    return state.layers.filter(l => !l.exited
      && !(l.enterAt != null && epoch != null && now < epoch + l.enterAt));
  }

  function tick({ state, result }) {
    if (!current) return;
    if (!current.isStack) {
      const r = result || {};
      const patch = state && state.patchName;
      noteTick(current.name, current.engineName, state, (r.cycleComplete != null) ? r.cycleComplete : r.cycleBoundary,
        'scene', shortName(current.engineName, patch));
      return;
    }
    // A stack ticks often and advances each layer on its own beat; note the
    // layers that moved.
    state.layers.forEach((layer, i) => {
      const cs = layer.engineState;
      const seen = current.seen[i];
      if (!cs || cs._stepStartedAt == null || cs._stepStartedAt === seen.beat) return;
      const first = seen.beat == null;
      seen.beat = cs._stepStartedAt;
      // The stack re-stamps a layer's cycle start on the beat it wraps.
      noteTick(layerName(layer), layer.engineName, cs, !first && cs._cycleStartedAt === cs._stepStartedAt,
        layer.index, layerShort(layer));
    });
  }

  // The stack's layers composed this frame, with their weights: the opacity
  // the stack passed the compositor, and the fade weight (that opacity over
  // the layer's own) while a layer dissolves.
  function weights(now) {
    if (!current || !current.isStack || !inputs) return null;
    const epoch = current.state.epochMs;
    const playing = running(now);
    if (inputs.length !== playing.length) return null;
    const layers = [], fades = [], short = [];
    playing.forEach((layer, k) => {
      const opacity = inputs[k].opacity;
      const patch = layer.engineState && layer.engineState.patchName;
      const name = `${layer.index + 1} ${layer.engineName}${patch ? ` ${patch}` : ''}`;
      layers.push(`${name}${layer.paint === 'reveal' ? ' reveal' : ''} ${w4(opacity)}`);
      short.push(`${layerShort(layer)} ${opacity.toFixed(2)}`);
      const kind = fadeKind(layer, now, epoch);
      if (kind) fades.push(`${name} ${kind} ${w4(layer.opacity > 0 ? opacity / layer.opacity : 0)}`);
    });
    return { layers, fades, short };
  }

  function framesPerSecond(now) {
    const span = (lastSampleAt == null) ? 0 : now - lastSampleAt;
    return span > 0 ? Math.round(frames * 1000 / span) : frames;
  }

  // One plain line: when, what is playing, the ticks since the last sample,
  // the stack's weights, the timing, then every light.
  function logLine(now) {
    const parts = [stamp(now)];
    if (label) parts.push(label);
    if (ticks.size) {
      parts.push(`ticks: ${[...ticks].map(([name, t]) =>
        `${name}${t.count > 1 ? ` x${t.count}` : ''}${t.where ? ` ${t.where}` : ''}${t.wrapped ? ' (wraps)' : ''}`).join('; ')}`);
    }
    const w = weights(now);
    if (w) {
      parts.push(`layers: ${w.layers.join('; ')}`);
      if (w.fades.length) parts.push(`fades: ${w.fades.join('; ')}`);
    }
    parts.push(timing);
    parts.push(Object.keys(lastFrame).map(id =>
      `${id} ${xy4(lastFrame[id].x)},${xy4(lastFrame[id].y)} ${pct(lastFrame[id].brightness)}`).join(' '));
    return parts.join(' | ');
  }

  // The live block's parts; fit() decides which are shown. Fields have fixed
  // widths, so a line keeps its width from one draw to the next.
  function liveParts(now) {
    // The time and the timing only: the title printed above already says
    // what is playing.
    const secs = ((now - firstAt) / 1000).toFixed(1).padStart(5);
    const heading = `t ${secs}s${liveTiming ? `  ${liveTiming}` : ''}`;
    let ticksLine = null, weightsLine = null;
    if (current && current.isStack) {
      const keys = running(now).map(l => l.index).filter(i => latest.has(i));
      ticksLine = once(keys.map(i => latest.get(i))).join(' | ') || '-';
      const w = weights(now);
      if (w) weightsLine = once(w.short).join('  ');
    } else {
      ticksLine = latest.get('scene') || '-';
    }
    const ids = Object.keys(lastFrame || {});
    const width = Math.max(0, ...ids.map(id => id.length));
    const lights = ids.map((id) => {
      const s = lastFrame[id];
      return `${id.padEnd(width)}  x ${xy4(s.x)}  y ${xy4(s.y)}  ${pct0(s.brightness).padStart(4)}`;
    });
    return { heading, ticksLine, weightsLine, picture: pictureCells(ids), lights, hint };
  }

  // The picture row: a character per light, in light order, with a blank
  // between groups when groups are set. Lights in no group come last.
  function pictureCells(ids) {
    const cell = id => ({ ch: levelChar(Math.max(0, lastFrame[id].brightness)), slot: lastFrame[id] });
    if (!groups) return ids.map(cell);
    const inGroup = new Set(groups.flat());
    const lists = [...groups.map(g => g.filter(id => id in lastFrame)), ids.filter(id => !inGroup.has(id))]
      .filter(g => g.length);
    return lists.flatMap((g, i) => [...(i ? [null] : []), ...g.map(cell)]);
  }

  // The block for this window, as { text, width } per line: each cut to the
  // width, and lines left out until it fits the height: the weights first,
  // then the ticks, then the picture, then the hint. Null when even the heading and the
  // lights don't fit. One row is kept free beneath the block for the cursor.
  function fit(parts) {
    const room = rows() - 1;
    const max = across() - 1;
    const keep = { ticks: parts.ticksLine != null, weights: parts.weightsLine != null, picture: parts.picture.length > 0, hint: parts.hint != null };
    const height = () => 1 + keep.ticks + keep.weights + keep.picture + keep.hint + parts.lights.length;
    for (const drop of ['weights', 'ticks', 'picture', 'hint']) if (height() > room) keep[drop] = false;
    if (height() > room) return null;
    // A line never narrows while the label stays the same, so a shorter
    // reading doesn't pull the line in.
    const steady = (key, line) => {
      widest[key] = Math.max(widest[key] || 0, line.length);
      return line.padEnd(widest[key]);
    };
    const text = (key, line) => {
      const t = cut(steady(key, line), max);
      return { text: t, width: t.length };
    };
    let cells = parts.picture;
    if (cells.length > max) cells = [...cells.slice(0, max - 1), { ch: '…', slot: null }];
    const picture = { text: cells.map(c => (c ? paint(c.ch, c.slot, depth) : ' ')).join(''), width: cells.length };
    return [
      text('heading', parts.heading),
      keep.ticks && text('ticks', parts.ticksLine),
      keep.weights && text('weights', parts.weightsLine),
      keep.picture && picture,
      ...parts.lights.map(l => text('light', l)),
      keep.hint && { text: cut(parts.hint, max), width: Math.min(parts.hint.length, max) },
    ].filter(Boolean);
  }

  // Redraws the live block where it stands. Each line is cleared before it
  // is written, and anything below the block is cleared after, so nothing
  // from an earlier draw is left behind.
  function draw(now) {
    const lines = fit(liveParts(now));
    if (!lines) { toLog(); return; }
    let out = `${up(rowsDrawn())}`;
    for (const line of lines) out += `\r${CLEAR_LINE}${line.text}\n`;
    stream.write(`${out}${CLEAR_BELOW}`);
    drawn = lines.map(l => l.width);
  }

  // The window is too short for the block: clear it and go on as the log.
  function toLog() {
    if (drawn.length) stream.write(`${up(rowsDrawn())}\r${CLEAR_BELOW}`);
    drawn = [];
    view = 'log';
    if (!everyGiven) every = 1000;
    print('The window is too short for the live trace, so it prints plain lines instead (as --trace-log).');
  }

  function sample(now) {
    const fps = framesPerSecond(now);
    timing = `${fps} frames/s, ${late} late`;
    liveTiming = `${pad(fps, 2)} fps ${pad(late, 2)} late`;
    if (view === 'live') draw(now);
    if (view === 'log') print(logLine(now));
    ticks.clear();
    frames = 0;
    late = 0;
    lastSampleAt = now;
  }

  // Called with each frame sent, after presence is folded into brightness.
  function frame(f, now) {
    if (firstAt == null) firstAt = now;
    lastFrame = f;
    lastNow = now;
    // The first frame starts the count; each sample counts the frames after
    // the one before it, up to and including its own.
    if (nextSampleAt == null) { nextSampleAt = now + every; lastSampleAt = now; lastFrameAt = now; return; }
    // A frame more than half an interval late counts as late.
    if (now - lastFrameAt > 1.5 * (1000 / renderHz)) late++;
    lastFrameAt = now;
    frames++;
    if (now >= nextSampleAt) {
      sample(now);
      // The next is due a whole step later; a long gap skips ahead.
      nextSampleAt += every;
      if (nextSampleAt <= now) nextSampleAt = now + every;
    }
  }

  // A line of other text: in the live view, printed above the block, which
  // is then drawn again beneath it.
  function say(line) {
    if (view === 'log' || !drawn.length) { print(line); return; }
    stream.write(`${up(rowsDrawn())}\r${CLEAR_BELOW}${line}\n`);
    drawn = [];
    if (lastFrame) draw(lastNow);
  }

  function stop() {
    unlisten();
    current = null;
    inputs = null;
  }

  return {
    get view() { return view; },
    start, tick, frame, stop, say,
    label(text) {
      const changed = (text || '') !== label;
      label = text || '';
      if (!changed) return;
      for (const k of Object.keys(widest)) delete widest[k];
      // Between looks, the last look's positions no longer apply.
      if (!current) latest.clear();
    },
    groups(lists) { groups = lists || null; },
    hint(text) { hint = text || null; },
  };
}

module.exports = { createTracer, position, canRedraw, cut, levelChar, colorDepth, nearest256 };
