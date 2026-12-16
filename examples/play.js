#!/usr/bin/env node
// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Plays one effect on Hue lights or in the terminal. Run with --help.

'use strict';

const path = require('path');
const { parseArgs } = require('util');
const { getEngine, knownEngines } = require('../src/engines');
const { createLoop } = require('../src/loop');
const { createConsoleOutput } = require('../src/outputs/console');
const { createHueOutput, UserError } = require('../src/outputs/hue');
const { createTracer } = require('../src/trace');
const color = require('../src/color');
const { startNotice, PLAY_WARNING, TRACE_HINT } = require('./notice');
const { watchPipe } = require('./pipe');

const WARM = ['#f5c57a', '#e8694a', '#a78be8'];   // amber, coral, lavender

const HELP = `Usage: node examples/play.js [options]

  --engine <name>   wash (default), step, chase, oscillate, static, stack
  --patch <name>    the engine's patch; see the README for each engine's list
  --speed <s>       seconds per tick (for oscillate, seconds per wave;
                    for stack, the traveling band's)
  --direction <d>   chase only: forward (default), reverse, pingpong or random
  --colors <list>   comma-separated hex colors, e.g. "#f5c57a,#e8694a"
                    (oscillate uses only the first)
  --output <name>   console (default) or hue
  --config <path>   config file for --output hue (default: config.json)
  --lights <n>      number of lights for --output console (default 9)
  --cycles <n>      stop after n cycles (default: run until Ctrl+C); drift,
                    static and the example stack never finish a cycle
  --render-hz <n>   frames per second sent (default 50)
  --every <ms>      console: least time between lines (default 250); with a
                    trace, the time between samples
  --plain           console: text values instead of colored blocks; with
                    --trace, the picture row without color
  --trace           show the numbers behind each frame, updating in place:
                    ticks, each light's values, the stack's weights, frames
                    per second (redrawn every --every ms, default 250)
  --trace-log       the same as plain lines that scroll, one per sample
                    (default one a second)
  --yes             don't wait for Enter before a fast or flashing look
  --debug           show stack traces on errors
  --help

Without options it plays a slow wash in the terminal. Press Ctrl+C to stop.`;

// The gentle setting for each engine. --colors applies to all; --patch and
// --speed to those that have them (static has neither; stack's --speed sets
// its top layer); --direction to chase.
function buildScene(engineName, opts, lights) {
  const fixtures = lights.map(id => ({ id }));
  const colors = opts.colors || WARM;
  switch (engineName) {
    case 'wash':
      return { engine: 'wash', fixtures, effectParameters: {
        patch: opts.patch || 'drift', speed: opts.speed || 8, colors } };
    case 'step':
      return { engine: 'step', fixtures, effectParameters: {
        patch: opts.patch || 'rotate', speed: opts.speed || 2, palette: colors } };
    case 'chase':
      return { engine: 'chase', fixtures, effectParameters: {
        patch: opts.patch || 'sweep', speed: opts.speed || 0.8, colors,
        direction: opts.direction || 'forward', curve: 'snap', tailLength: 3, points: 1, spacing: 0 } };
    case 'oscillate': {
      // One tick is one wave, so speed and period are the same number.
      const period = opts.speed || 6;
      return { engine: 'oscillate', fixtures, effectParameters: {
        patch: opts.patch || 'breathe', speed: period, period, color: colors[0] } };
    }
    case 'static': {
      // Fade up from dark over 3 s, each light taking the next color.
      const target = {}, from = {};
      lights.forEach((id, i) => {
        const xy = color.hexToXY(colors[i % colors.length]);
        target[id] = { x: xy.x, y: xy.y, brightness: 1 };
        from[id] = { x: xy.x, y: xy.y, brightness: 0 };
      });
      return { engine: 'static', fixtures, effectParameters: {
        fadeMs: 3000, fromFrame: from, targetFrame: target } };
    }
    case 'stack':
      // A slow wash with a bright band traveling across it: a staggered
      // oscillate on top as a reveal layer, so the band uncovers the wash and
      // the wash stays dimly visible between bands. Every motion glides.
      return { engine: 'stack', fixtures, effectParameters: {
        speed: 0.05, floor: 'black',
        layers: [
          { scene: { engine: 'wash', fixtures, effectParameters: {
            patch: 'flow', speed: 3, curve: 'sine', colors } } },
          { scene: { engine: 'oscillate', fixtures, effectParameters: {
            patch: 'tide', speed: opts.speed || 3, period: opts.speed || 3, stagger: 100, min: 20 } },
          paint: 'reveal', maskSource: 'brightness' },
        ],
      } };
    default:
      throw new UserError(`Unknown engine "${engineName}". Choose one of: ${knownEngines().join(', ')}.`);
  }
}

// A rough check for settings that flash, or move near the speed limits in
// the README's Photosensitivity note. These get the start notice and its
// pause; gentle looks start straight away.
function looksFast(scene) {
  const ep = scene.effectParameters;
  switch (scene.engine) {
    case 'step':      return true;   // every step patch changes color in hard steps
    // At 0.5 s a chase changes a light twice a second: near the limit.
    case 'chase':     return ep.speed <= 0.5;
    case 'wash':      return ep.speed < 1;
    case 'oscillate': return ep.period < 2;
    case 'stack':     return ep.layers.some(l => looksFast(l.scene));
    default:          return false;
  }
}

function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      engine: { type: 'string', default: 'wash' },
      patch: { type: 'string' },
      speed: { type: 'string' },
      colors: { type: 'string' },
      direction: { type: 'string' },
      output: { type: 'string', default: 'console' },
      config: { type: 'string', default: 'config.json' },
      lights: { type: 'string', default: '9' },
      cycles: { type: 'string' },
      'render-hz': { type: 'string', default: '50' },
      // No default here: the console and each trace view have their own.
      every: { type: 'string' },
      plain: { type: 'boolean', default: false },
      trace: { type: 'boolean', default: false },
      'trace-log': { type: 'boolean', default: false },
      yes: { type: 'boolean', default: false },
      debug: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  const positive = (name, v) => {
    if (v == null) return undefined;
    const n = Number(v);
    if (!(n > 0)) throw new UserError(`--${name} must be a positive number.`);
    return n;
  };
  const opts = {
    engine: values.engine,
    patch: values.patch,
    direction: values.direction,
    speed: positive('speed', values.speed),
    output: values.output,
    config: values.config,
    lights: positive('lights', values.lights),
    cycles: positive('cycles', values.cycles),
    renderHz: positive('render-hz', values['render-hz']),
    every: (values.every === '0') ? 0 : positive('every', values.every),
    plain: values.plain,
    trace: values['trace-log'] ? 'log' : (values.trace ? 'live' : null),
    yes: values.yes,
    debug: values.debug,
    help: values.help,
  };
  if (values.colors) {
    opts.colors = values.colors.split(',').map(c => c.trim());
    const bad = opts.colors.find(c => !color.hexToXY(c));
    if (bad) throw new UserError(`"${bad}" is not a hex color like #f5c57a.`);
  }
  if (opts.direction && !['forward', 'reverse', 'pingpong', 'random'].includes(opts.direction)) {
    throw new UserError('--direction must be forward, reverse, pingpong or random.');
  }
  if (!['console', 'hue'].includes(opts.output)) {
    throw new UserError('--output must be console or hue.');
  }
  return opts;
}

// `io` replaces the terminal and the output, for tests.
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
  const printLine = io.print || ((line) => console.log(line));
  const print0 = (line) => { if (!pipe.closed()) printLine(line); };
  const opts = parseOptions(argv);
  if (opts.help) { print0(HELP); return; }
  const trace = opts.trace ? createTracer({ view: opts.trace, stream: pipe.stream, print: print0,
    every: opts.every, renderHz: opts.renderHz, plain: opts.plain }) : null;
  // Other text goes through the tracer, so the live view draws beneath it.
  const print = trace ? (line) => trace.say(line) : print0;

  const engine = getEngine(opts.engine);
  if (!engine) {
    throw new UserError(`Unknown engine "${opts.engine}". Choose one of: ${knownEngines().join(', ')}.`);
  }
  if (opts.patch) {
    if (!engine.PATCHES) throw new UserError(`The ${opts.engine} engine has no patches.`);
    if (!engine.PATCHES[opts.patch]) {
      throw new UserError(`The ${opts.engine} engine has no patch "${opts.patch}". ` +
        `Choose one of: ${Object.keys(engine.PATCHES).join(', ')}.`);
    }
  }

  // Made now but not opened: nothing reaches the lights before Enter.
  const output = io.output || ((opts.output === 'hue')
    ? createHueOutput({ configPath: path.resolve(opts.config) })
    // With a trace on, the trace shows each light's values, so the console's
    // own lines are left out rather than shown twice.
    : (trace ? { send() {} } : createConsoleOutput({ every: (opts.every != null) ? opts.every : 250, plain: opts.plain,
      stream: pipe.stream })));
  const lights = output.lights
    || Array.from({ length: opts.lights }, (_, i) => `light-${i + 1}`);

  const scene = buildScene(opts.engine, opts, lights);
  if (looksFast(scene)) {
    const go = await startNotice({ print, input, yes: opts.yes, hint: opts.trace ? null : TRACE_HINT, warning: PLAY_WARNING });
    // Closed while the notice waited: nothing has started, so nothing to stop.
    if (pipe.closed()) return;
    if (!go) { print('Cancelled; the lights were not touched.'); return; }
  }

  const loop = createLoop({ engine, scene, lights, output,
    renderHz: opts.renderHz, cycles: opts.cycles, clock: io.clock, trace });
  if (io.onLoop) io.onLoop(loop);

  let interrupted = false;
  const onSignal = () => {
    if (interrupted) process.exit(130);   // a second Ctrl+C: leave now
    interrupted = true;
    print('\nStopping...');
    loop.stop();
  };
  if (!io.output) {
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
  }
  hooks.onPipeClosed = () => { interrupted = true; loop.stop(); };

  const where = (opts.output === 'hue') ? 'on the lights' : 'in the terminal';
  const patch = scene.effectParameters.patch ? ` ${scene.effectParameters.patch}` : '';
  print(`Starting ${opts.engine}${patch} ${where}. Press Ctrl+C to stop.`);
  await loop.start();
  await loop.done;
  if (opts.output === 'hue') print('Stopped; the entertainment area has been released.');
}

if (require.main === module) main().catch((e) => {
  const debug = process.argv.includes('--debug');
  if (e instanceof UserError || (e && String(e.code).startsWith('ERR_PARSE_ARGS'))) {
    console.error(`Error: ${e.message}`);
  } else {
    console.error(`Error: ${e && e.message ? e.message : e}`);
    if (debug && e && e.stack) console.error(e.stack);
    else console.error('(Run with --debug for details.)');
  }
  process.exit(1);
});

module.exports = { main, buildScene, looksFast };
