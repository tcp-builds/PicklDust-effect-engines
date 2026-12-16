// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The notice shown before lights change: the photosensitivity warning, a
// hint, and on a terminal a pause until Enter, so no one is surprised by a
// flash. Used by demo.js and play.js.

'use strict';

// The README's Photosensitivity note, in one line: the demo's, and the
// example's, which plays a single look
const WARNING = [
  'Warning: this demo includes flashing and fast effects that can trigger seizures.',
];
const PLAY_WARNING = [
  'Warning: these effects can include flashing and fast changes that can trigger seizures.',
];

const PROMPT = 'Press Enter to start, or Ctrl+C to cancel.';

// The demo's prompt, which offers its slow version: no flashing, no cuts
const SLOW_PROMPT = 'Press Enter to start, type slow and press Enter for a slow version with no flashing, or Ctrl+C to cancel.';

// Asked again after other text, so a typo never starts the fast version
const SLOW_RETRY = 'Press Enter to start, or type slow and press Enter.';

// Asked at the end of the demo with --again
const AGAIN_PROMPT = 'Press Enter to run again, or Ctrl+C to quit.';

// The hint shown when no trace is on
const TRACE_HINT = 'To watch the values: --trace (updating in place) or --trace-log (plain scrolling lines).';

// Prints the warning, the hint and any other lines, then waits for Enter.
// Resolves true to start, false if input ends first (Ctrl+D). With
// `offerSlow`, typing slow before Enter resolves 'slow'. It doesn't wait when
// `yes` is set or input isn't a terminal (a script, a pipe, a test). Ctrl+C
// while waiting ends the process the usual way; nothing has opened a stream
// yet, so the lights are untouched.
async function startNotice({ print, input, yes = false, hint = null, lines = [], offerSlow = false, warning = WARNING }) {
  for (const line of warning) print(line);
  if (hint) print(hint);
  for (const line of lines) print(line);
  if (yes || !input || !input.isTTY) return true;
  print(offerSlow ? SLOW_PROMPT : PROMPT);
  for (;;) {
    const typed = await waitForLine(input);
    if (typed == null) return false;
    if (!offerSlow) return true;
    const word = typed.trim().toLowerCase();
    if (word === '') return true;
    if (word === 'slow') return 'slow';
    print(SLOW_RETRY);
  }
}

// Resolves true when Enter is pressed on `input`, false if input ends first.
function waitForEnter(input) {
  return waitForLine(input).then(line => line != null);
}

// Resolves with the text typed before Enter, or null if input ends first.
function waitForLine(input) {
  let typed = '';
  return new Promise((resolve) => {
    const onData = (chunk) => {
      typed += String(chunk);
      const end = typed.search(/[\r\n]/);
      if (end >= 0) finish(typed.slice(0, end));
    };
    const onEnd = () => finish(null);
    function finish(line) {
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      if (typeof input.pause === 'function') input.pause();
      resolve(line);
    }
    input.on('data', onData);
    input.on('end', onEnd);
    if (typeof input.resume === 'function') input.resume();
  });
}

// A held key repeats many times a second; presses this close together count
// as one, so holding Enter moves on once rather than through every segment.
const REPEAT_MS = 600;

// Calls `onEnter()` each time Enter is pressed during a run, until the
// function it returns is called. The terminal hands over each key as it is
// pressed and shows none of them: otherwise it would print a new line for
// every Enter, which would push the live trace out of place. In that mode
// Ctrl+C arrives as a key too, so it is passed to `onQuit()`. `onEnd()` is
// called if input ends, when Enter can no longer be pressed.
function listenForEnter(input, { onEnter, onQuit, onEnd, now = Date.now }) {
  const raw = typeof input.setRawMode === 'function';
  let lastAt = null;
  const onData = (chunk) => {
    const keys = String(chunk);
    if (keys.includes('\x03')) { onQuit(); return; }
    if (!/[\r\n]/.test(keys)) return;
    const at = now();
    const repeat = lastAt != null && at - lastAt < REPEAT_MS;
    lastAt = at;
    if (!repeat) onEnter();
  };
  if (raw) input.setRawMode(true);
  input.on('data', onData);
  input.on('end', onEnd);
  if (typeof input.resume === 'function') input.resume();
  return () => {
    input.removeListener('data', onData);
    input.removeListener('end', onEnd);
    if (raw) input.setRawMode(false);
    if (typeof input.pause === 'function') input.pause();
  };
}

module.exports = { startNotice, waitForEnter, waitForLine, listenForEnter, WARNING, PLAY_WARNING, PROMPT, SLOW_PROMPT, SLOW_RETRY, AGAIN_PROMPT, TRACE_HINT };
