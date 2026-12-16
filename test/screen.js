// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// A small model of a terminal screen, for checking what the live trace
// leaves on screen: text, the cursor moves and clears the trace uses, lines
// that wrap at the window's edge, and rows that scroll off the top. Color
// codes take no room and are dropped. Not a full terminal; it knows only
// what the trace writes.

'use strict';

function createScreen(wide, rows) {
  let screen = Array.from({ length: rows }, () => '');
  const scrolled = [];       // rows that went off the top, oldest first
  let row = 0, col = 0;
  let pending = false;       // the row's last place was written; the next character wraps
  let wraps = 0;             // lines that ran past the edge

  const put = (r, c, ch) => { screen[r] = screen[r].padEnd(c, ' ').slice(0, c) + ch + screen[r].slice(c + 1); };
  function down() {
    if (row < rows - 1) { row++; return; }
    scrolled.push(screen.shift());
    screen.push('');
  }

  function write(text) {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '\x1b' && text[i + 1] === '[') {
        const m = /^\x1b\[([\d;]*)([A-Za-z])/.exec(text.slice(i));
        if (!m) continue;
        i += m[0].length - 1;
        const n = m[1] === '' ? null : Number(m[1]);
        if (m[2] === 'm') continue;   // a color: no room, no move
        pending = false;
        if (m[2] === 'A') row = Math.max(0, row - (n || 1));
        else if (m[2] === 'K' && n === 2) screen[row] = '';
        else if (m[2] === 'K') screen[row] = screen[row].slice(0, col);
        else if (m[2] === 'J') { screen[row] = screen[row].slice(0, col); for (let r = row + 1; r < rows; r++) screen[r] = ''; }
        continue;
      }
      // A terminal turns each newline into carriage return and line feed.
      if (ch === '\r') { col = 0; pending = false; continue; }
      if (ch === '\n') { col = 0; pending = false; down(); continue; }
      if (pending) { wraps++; col = 0; pending = false; down(); }
      put(row, col, ch);
      if (col === wide - 1) pending = true;
      else col++;
    }
  }

  return {
    write,
    // Every row from the first that scrolled off to the bottom of the screen
    history: () => [...scrolled, ...screen].map(l => l.trimEnd()),
    screen: () => screen.map(l => l.trimEnd()),
    get wraps() { return wraps; },
  };
}

module.exports = { createScreen };
