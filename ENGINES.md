# How Engines Run

These lighting engines power the moving changes in smart bulbs, pushing them past simple home vibes to fast, coordinated movement.

These engines do not keep their own time. A loop calls them on a schedule and hands what it returns to an output.

**Start here.** [`src/loop.js`](src/loop.js) is a complete, working loop, and [`examples/play.js`](examples/play.js) shows it in use.

## Words Used Here

Each word below has one meaning throughout the comments and documents. A few names in the code differ; see [Known Inconsistencies](#known-inconsistencies).

- **Light:** one lamp, with an id such as `light-1`. The code calls lights *fixtures* (as in `fixtureIds`), the stage-lighting word.
- **Scene:** what an engine is built from: `{ engine, effectParameters, fixtures }`. `effectParameters` holds the patch, colors, speed and so on. `fixtures` lists the lights, in order.
- **Patch:** a named variation of an engine, such as wash's `drift`.
- **Palette:** the list of colors a scene uses.
- **Tick:** one step of an engine's logic, such as a chase moving its head one light along.
- **Speed:** seconds per tick. For wash's drift, it's the average length of each wandering move. For a stack, it's how often the stack checks its layers (0.05 s works well).
- **Cycle:** one full run of a repeating pattern, such as a chase reaching the last light.
- **Phase:** where in a pattern a light starts. In patterns that move along the lights, like step's rotate and wash's carousel, each light starts one step further on. Light 2 shows now what light 1 showed a tick ago. A light's `phaseAssignment` sets its starting step; lights with the same one move together.
- **Frame:** the color of every light at one instant.
- **Slot:** one light's entry in a frame.
- **Layer:** one engine running inside a stack.
- **Presence:** how much of a light a layer covers, from 0 to 1. It decides what shows through in a stack. On its own, a light shows brightness × presence.
- **xy:** a color without its brightness, as two numbers on the CIE 1931 color chart. Hue lights take xy, and every engine works in it.
- **Brightness:** how bright a light is, from 0 to 1, kept apart from its color.
- **OKLCh:** a way of writing colors as lightness, chroma (how colorful) and hue, built so equal steps look equal. The engines blend in OKLCh, so blue to yellow passes through a clear green. OKLCh comes from OKLab, a color space made by Björn Ottosson; see [his introduction to OKLab](https://bottosson.github.io/posts/oklab/).
- **sRGB:** the color space of ordinary screens. It's used only to draw lights on a screen, never sent to them.
- **Gamut:** the range of colors a device can show. Hue lights reach deeper reds and greens than most screens.
- **Entertainment area:** a group of Hue lights set up in the Hue app for streaming. Each light in it has a channel number.
- **DTLS:** the encrypted form of UDP that the Hue bridge uses for streaming.

## What an Engine Exports

Every engine in [`src/engines/`](src/engines/) exports these:

- **`name`:** the engine's name, as used in a scene's `engine` field.
- **`buildRuntimeState(scene, lights)`:** called once. `lights` is a list of `{ id }`, in order. It returns the engine's state, a plain object the loop hands back on every call. The engine owns all of it except the clock fields the loop writes (see [How a Loop Runs an Engine](#how-a-loop-runs-an-engine)).
- **`tick(state, nowMs)`:** called once per tick. Returns `{ frame, cycleBoundary, cycleComplete?, cycleProgress }`. Only the stack reads `nowMs`. Static times its fade against `Date.now()`; the others use the clock fields.
- **`renderFrame(state, nowMs)`, optional:** called for every frame sent, and returns the frame for that instant. It's how wash, oscillate, static and stack move smoothly between ticks, and how chase shapes its head with a curve (spark and sweep, with any curve but `snap`). Returning `null` means "send the last tick's frame."
- **`isCyclic(state)`:** whether the pattern wraps around. It's for information only. The loop goes by what `tick` returns, and some patches that never wrap (step's mosaic, a random chase) still report cycles.
- **`PATCHES`:** the engine's patches, by name. Static and stack have none.
- **`defaultTickRate`:** for information only. The real rate comes from `speed`.

**Hooks for other loops.** Some engines also export hooks this repository's loop doesn't use, for loops with a pause or a preview:

- **`buildClearFrames(state)`:** frames that end the effect gracefully, like a fade or a chase walking off the end, sent one per tick.
- **`naturalLengthMs(scene)`:** the length of one cycle, worked out from the scene alone.
- **`onResume(state, pausedMs)`:** moves the engine's own clocks forward after a pause.
- **`computePreviewMode(state, thresholdMs)`:** `'frame'` if a preview that redraws every `thresholdMs` can show the effect faithfully, or `'concept'` if it changes too fast and a preview can only suggest it.

## How a Loop Runs an Engine

A loop that follows these nine steps can run any engine here.

1. **Build once.** Call `buildRuntimeState(scene, lights)`.
2. **Tick once at the start,** so there's a frame before anything is sent. Then tick every `effectParameters.speed` seconds (1.5 if missing).
   - **Always set `speed`.** Some engines assume their own default when it's missing (chase 0.5 s, wash 5 s, oscillate its patch's period), and their motion won't match the loop's ticks.
   - **Oscillate:** one tick is one whole wave, so set `speed` and `period` to the same value.
3. **Stamp the clock before each tick.** Set `state._stepStartedAt` to the current time. If `state._cycleStartedAt` is unset, set it too. Engines time motion within a step from the first, and motion within a cycle from the second.
4. **Restamp after a wrap.** If `tick` returns `cycleBoundary: true`, set `state._cycleStartedAt` to that tick's time.
5. **Count cycles with the right signal.**
   - `cycleBoundary` means the pattern wrapped around.
   - `cycleComplete` means a cycle reached its natural end, such as a chase's head at the far light. That's the picture to stop on.
   - If `cycleComplete` is present (not `null` or `undefined`), use it, even when it's `false`. Otherwise use `cycleBoundary`. Step (apart from mosaic) and an untimed stack leave the key out on purpose.
6. **Send frames about 50 times a second.** Each time, call `renderFrame(state, now)` if the engine has one. Use the last tick's frame if it's missing, returns nothing, or throws.
   - **Why 50:** Hue lights update about 25 times a second, so sending twice as often means one lost packet doesn't cost an update.
   - **Schedule on deadlines** counted from the start (start + k × interval), for ticks and frames alike. Timers fire a little late, and a repeated fixed wait adds each delay to the next. In Node, a repeating 20 ms timer sent about 46 frames a second; on deadlines, 50.
7. **Fold presence before sending.** Send `brightness × presence`, then drop `presence`.
8. **Use `Date.now()` time.** Wash's drift, the static engine and the stack read `Date.now()` themselves, so the times you pass must be on the same clock. Time must never run backwards, because wash's drift changes its state inside `renderFrame`.
9. **After a pause** (this repository's loop has none): add the pause length to `_stepStartedAt` and `_cycleStartedAt`, then call `onResume(state, pausedMs)` if the engine has it.

## The Frame

**A frame maps each light's id to a slot:**

```js
{
  'light-1': { x: 0.4112, y: 0.4083, brightness: 0.75 },
  'light-2': { x: 0.5130, y: 0.3600, brightness: 0.75 },
}
```

**The values:** `x` and `y` each run from 0 to 1, and so does `brightness`. Engines may also include `presence`. The loop folds it in, so outputs only ever see `{ x, y, brightness }`.

**Every light, every frame.** Engines include every light in every frame, even a dark one, because a light left out of a Hue stream for long stops following it. The one exception is static, which draws only the lights in its look.

## Writing an Output

**An output is an object with up to three methods:**

```js
const myOutput = {
  async open() {},       // optional: connect, before the first frame
  send(frame) {},        // required: called about 50 times a second
  async close() {},      // optional: disconnect, when the loop stops
};
```

**Keep `send` fast.** It runs on every frame.

**Pass the output to `createLoop`:**

```js
const { createLoop } = require('./src/loop');
const { getEngine } = require('./src/engines');

const lights = ['light-1', 'light-2', 'light-3'];
const loop = createLoop({
  engine: getEngine('wash'),
  scene: { effectParameters: { patch: 'flow', speed: 4, colors: ['#f5c57a', '#a78be8'] } },
  lights,
  output: myOutput,
});
loop.start();   // returns a promise; later, loop.stop() ends the effect
```

**Examples to copy.** [`src/outputs/console.js`](src/outputs/console.js) is the smallest real output. [`src/outputs/hue.js`](src/outputs/hue.js) streams to a bridge.

**Drawing lights on a screen.** Convert each slot with `xyBriToSrgb(x, y, brightness)` from [`src/color.js`](src/color.js). It returns screen colors, which must never be sent to a light.

## Tracing

**Tracing is off by default.** The live view redraws in place, which is unusable and unpleasant with a screen reader, so it runs only when you ask for it. For screen readers, `log` prints plain lines that scroll, and the [README](README.md)'s `--plain` option writes each light as text.

**[`src/trace.js`](src/trace.js) shows what the loop and engines are doing in the terminal.** Make a tracer with `createTracer({ view, every })` and pass it to `createLoop` as `trace`. The loop then reports each tick (`trace.tick`) and each frame sent (`trace.frame`). Code that sends frames outside a loop, like the demo's ending, can call `trace.frame` itself.

**Two views:**

- **`live`:** a short block that redraws in place every `every` ms (default 250). It needs a terminal; sent to a file or a pipe, it falls back to `log` with a one-line note.
- **`log`:** plain lines that scroll, one per sample (default one a second), with no cursor or color codes. Each line holds everything since the last: the ticks, the stack's weights, and the frames sent.

**How the live block fits the window:**

- **Width:** it measures the window at each draw and redraws at once on a resize. Every line is cut to one less than the width, since a line exactly as wide as the window can wrap on some terminals.
- **Height:** when the block is too tall, it drops the weights line, then the engines line, then the picture row, then the hint. If the lights still don't fit, it switches to `log` with a note.
- **Steady lines:** fields have fixed widths, and a line never narrows while its label stays the same, so lines hold still between draws.
- **Rewrapping:** when the window narrows, a terminal may rewrap lines already on screen, so the move back up counts each line's rows at the new width.
- **The picture row's color** is `xyBriToSrgb` at full brightness, so a dim light still shows its hue while its character shows the level. `trace.groups(lists)` sets the groups it spaces apart. The log has no picture row and no color.

**Other calls:**

- **`trace.say(line)`** prints other text above the live block.
- **`trace.hint(text)`** sets a short last line for the live block. The demo's `--manual` uses it to say what Enter does.
- **`trace.label(text)`** names what's playing in the log. The live heading has only the time and timing, since the demo's title above it already says what's playing.
- **A stack layer's `name` field,** which the stack itself ignores, is what the live view calls that layer. The demo's score names its layers white, groups, drift and freeze.

**Where the numbers come from.** The tracer reads positions from each engine's own state after a tick (step's offset, chase's `stepNum`, wash's `colorStep`). Inside a stack, it notices each layer's beat from the `_stepStartedAt` stamp the stack sets. It reads each layer's weight by listening to the stack's calls to `compositor.compose`, which pass straight through, and puts `compose` back when the loop stops. A layer's fade weight is its opacity in that call divided by its own `opacity`.

**Tracing only reads.** Nothing is drawn twice and no state is changed, so the frames sent are the same with either view or none. A test checks this.

## Known Issues

- **Comet's tail moves in visible steps.** Chase's `renderFrame` shapes only a spark or sweep head, so the comet updates once per tick, with no smoothing between ticks. It was built for slower lights. For a smooth traveling band, use a staggered oscillate such as tide, alone or as a `reveal` layer in a stack.
- **Blending nearly opposite colors can jump.** The compositor and wash blend hue the shorter way round. When one color crosses the point exactly opposite the other on the hue wheel, the blend flips to the other side in one frame. It shows when a layer fades over another whose colors pass that point. Choosing colors from one side of the wheel avoids it.
- **A pingpong comet's clear frames travel the wrong way.** `buildClearFrames` reads the last leg's direction from a field only sweep keeps. This repository's loop doesn't use clear frames, so the examples are unaffected.
- **Wash's drift fade-out starts from the wrong place.** Wash's `buildClearFrames` renders drift at the last tick's time, earlier than its own clock, so the fade starts from where each light's journey began. This repository's loop doesn't use clear frames either.

## Known Inconsistencies

None of these inconsistencies break the code, but I intend to address them in future releases.

These are left as they are for now:

- **Color names differ:** `palette` (step), `colors` (chase, wash), `color` (oscillate, a single color).
- **Light lists differ:** engines take lights as `{ id }` objects in a parameter named `hueFixtures` (static: `fixtures`), though they know nothing about Hue. `createLoop` takes plain id strings.
- **Starting offsets differ:** `phaseAssignment`, a number, in step; `phaseAssign`, a letter from `A` to `E`, in wash's carousel.
- **Oscillate uses percentages:** its `min`, `max` and a light's `peak` run from 0 to 100, while brightness everywhere else runs from 0 to 1.
- **`slot` in step.js:** some variables named `slot` hold a palette index, not a frame slot.

## Running in a Browser

**The engines can run in a browser.** The engines, `src/color.js` and `src/loop.js` use no Node-only features. They're written as CommonJS modules (`require` and `module.exports`), so put them through a bundler such as esbuild first.

**Hue needs Node.** The Hue output and `src/hue-stream.js` run in Node only.
