// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// When the output is piped into a program that stops reading early, such as
// `| head`, the next write fails with EPIPE. Unhandled, that ends the process
// with a stack trace while the lights are still lit. Used by demo.js and
// play.js to notice it, stop writing, and stop the run as Ctrl+C would.

'use strict';

// One listener per stream, kept for the life of the process: writes still on
// their way when the pipe closes fail after the run has ended, and each would
// end the process if nothing were listening. Runs come and go (a test calls
// the scripts many times on one process.stdout), so they only add and remove
// their own `onClose`.
const watched = new WeakMap();   // stream -> { closed, calls }

function watchState(stream) {
  let state = watched.get(stream);
  if (state) return state;
  state = { closed: false, calls: new Set() };
  watched.set(stream, state);
  stream.on('error', (e) => {
    if (state.closed) return;
    if (e && e.code === 'EPIPE') {
      state.closed = true;
      for (const call of state.calls) call();
      return;
    }
    // Any other failure is a real error, as it would be with no listener.
    throw e;
  });
  return state;
}

// Watches `stream` for a closed pipe and calls `onClose()` once when it
// happens. Returns { stream, closed(), unwatch() }: `stream` stands in for
// the real one and drops every write once the pipe has closed; `unwatch()`
// forgets `onClose` when the run is over.
function watchPipe(stream, onClose) {
  const state = (stream && typeof stream.on === 'function') ? watchState(stream) : { closed: false, calls: new Set() };
  state.calls.add(onClose);
  const gated = new Proxy(stream, {
    get(target, key) {
      if (key === 'write') return (...args) => (state.closed ? true : target.write(...args));
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { stream: gated, closed: () => state.closed, unwatch: () => state.calls.delete(onClose) };
}

module.exports = { watchPipe };
