// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Console output: prints frames as text lines, so an effect can be tried
// with no lights at all.

'use strict';

const { xyBriToSrgb } = require('../color');

// Each line starts with the seconds since the first frame. By default each
// light is a colored block followed by its brightness as a percentage. With
// `plain` (or when NO_COLOR is set, or the output isn't a terminal) each light
// is written as text, `id x,y brightness%`, which screen readers can follow.
// `every` is the least time between lines, in ms; frames in between are
// skipped.
function createConsoleOutput(options) {
  const opts = options || {};
  const stream = opts.stream || process.stdout;
  const every = (Number(opts.every) >= 0) ? Number(opts.every) : 250;
  const plain = !!opts.plain || !stream.isTTY || ('NO_COLOR' in process.env);
  let firstAt = null;
  let lastAt = -Infinity;

  function lightText(id, slot) {
    const pct = String(Math.round(slot.brightness * 100)).padStart(3);
    if (plain) {
      return `${id} ${slot.x.toFixed(3)},${slot.y.toFixed(3)} ${pct.trim()}%`;
    }
    const c = xyBriToSrgb(slot.x, slot.y, slot.brightness);
    const to8 = v => Math.round(v * 255);
    // ANSI escape: a 24-bit background color behind two spaces
    return `\x1b[48;2;${to8(c.r)};${to8(c.g)};${to8(c.b)}m  \x1b[0m${pct}`;
  }

  return {
    send(frame) {
      const now = Date.now();
      if (firstAt == null) firstAt = now;
      if (now - lastAt < every) return;
      lastAt = now;
      const t = ((now - firstAt) / 1000).toFixed(1).padStart(6);
      const parts = Object.keys(frame).map(id => lightText(id, frame[id]));
      stream.write(`${t}s  ${parts.join(plain ? '  |  ' : ' ')}\n`);
    },
  };
}

module.exports = { createConsoleOutput };
