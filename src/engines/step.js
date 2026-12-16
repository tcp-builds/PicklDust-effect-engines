// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Step engine: colors jump from light to light, one hard change per tick.
// Patches: blink (all lights together), checker and rotate (each light starts
// at a different palette color), mosaic (a balanced random shuffle on every
// tick).

'use strict';

const color = require('../color');

// Each patch's settings. `behavior` picks how a tick moves the colors: all
// lights together (unison), shifted one light along (phase), or shuffled
// (mosaic). `cyclic` says whether the patch repeats a pattern; isCyclic
// reports it. Mosaic never repeats, but still counts each shuffle as a cycle.
const PATCHES = {
  blink:   { behavior: 'unison', cyclic: true  },
  checker: { behavior: 'phase',  cyclic: true  },
  rotate:  { behavior: 'phase',  cyclic: true  },
  mosaic:  { behavior: 'mosaic', cyclic: false },
};

// Deals palette indexes to lights like cards, so each color gets a near-equal
// share. When the lights don't divide evenly, the extra cards go to a rotating
// set of colors (`mosaicLuckyOffset`), so no color is always favored. Two
// repairs follow the shuffle, both best effort: a light tries not to keep its
// last color, and neighbors try not to match.
function mosaicAssignSlots(fixtureIds, paletteLen, engineState) {
  const n = fixtureIds.length;
  if (n === 0) return [];
  if (paletteLen <= 1) return new Array(n).fill(0);

  const k = paletteLen;
  const base = Math.floor(n / k);
  const extras = n % k;
  const quota = new Array(k).fill(base);
  if (extras > 0) {
    for (let i = 0; i < extras; i++) {
      quota[(engineState.mosaicLuckyOffset + i) % k]++;
    }
    engineState.mosaicLuckyOffset = (engineState.mosaicLuckyOffset + extras) % k;
  }

  const deck = [];
  for (let s = 0; s < k; s++) {
    for (let q = 0; q < quota[s]; q++) deck.push(s);
  }

  // Fisher-Yates shuffle
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
  }

  // Try to move each light off its color from the last tick.
  const lastSlot = engineState.fixtureLastSlot;
  for (let i = 0; i < n; i++) {
    const fid = fixtureIds[i];
    const prev = lastSlot[fid];
    if (prev == null || deck[i] !== prev) continue;
    for (let j = i + 1; j < n; j++) {
      const fidJ = fixtureIds[j];
      const prevJ = lastSlot[fidJ];
      if (deck[j] !== prev && (prevJ == null || prev !== prevJ)) {
        const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
        break;
      }
    }
  }

  // Neighbors in light order differ, where a swap allows it.
  if (k >= 2) {
    for (let i = 1; i < n; i++) {
      if (deck[i] !== deck[i - 1]) continue;
      const fid = fixtureIds[i];
      const prev = lastSlot[fid];
      const leftNeighborColor = deck[i - 1];
      for (let j = i + 1; j < n; j++) {
        const newAtI = deck[j];
        const newAtJ = deck[i];
        if (newAtI === leftNeighborColor) continue;
        if (i + 1 < n && i + 1 !== j && newAtI === deck[i + 1]) continue;
        if (prev != null && newAtI === prev) continue;
        const fidJ = fixtureIds[j];
        const prevJ = lastSlot[fidJ];
        if (prevJ != null && newAtJ === prevJ) continue;
        if (j - 1 >= 0 && j - 1 !== i && newAtJ === deck[j - 1]) continue;
        if (j + 1 < n && newAtJ === deck[j + 1]) continue;
        const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
        break;
      }
    }
  }

  for (let i = 0; i < n; i++) lastSlot[fixtureIds[i]] = deck[i];
  return deck;
}

// Scene: effectParameters { patch, palette, speed, direction },
// fixtures [{ id, phaseAssignment? }]. A light without a phase gets its
// position modulo the palette length.
function buildRuntimeState(scene, hueFixtures) {
  const ep = scene.effectParameters || {};
  const patchName = ep.patch || 'blink';
  const patch = PATCHES[patchName] || PATCHES.blink;
  const palette = Array.isArray(ep.palette) ? ep.palette.slice() : ['#f5c57a', null];

  // Only checker and rotate use direction; the others accept and ignore it.
  const direction = (ep.direction === 'reverse') ? 'reverse' : 'forward';

  const phaseByFixture = {};
  (scene.fixtures || []).forEach((f, idx) => {
    if (f && f.id) {
      phaseByFixture[f.id] = (f.phaseAssignment != null)
        ? f.phaseAssignment
        : idx % palette.length;
    }
  });

  return {
    patchName,
    patch,
    palette,
    direction,
    speed:           Number(ep.speed) > 0 ? Number(ep.speed) : 1.5,
    fixtureIds:      hueFixtures.map(f => f.id),
    phaseByFixture,

    // The counters start just outside 0..len-1, so the first tick's step isn't
    // mistaken for a wrap. Forward walks down from `len`; reverse walks up from
    // -1. A consequence the tests check: cycleBoundary fires on the tick after
    // the last color of a cycle is shown.
    unisonIdx:       -1,    // blink always walks 0..len-1, whatever the direction
    phaseOffset:     (direction === 'reverse') ? -1 : palette.length,

    mosaicLuckyOffset: 0,
    fixtureLastSlot:   {},  // light id → palette index it showed last tick
    mosaicTicks:       0,   // shuffles so far, for mosaic's cycle signal
  };
}

// Returns { frame, cycleBoundary, cycleProgress }, plus cycleComplete for
// mosaic only. Called once per tick, not per frame: the loop re-sends the
// last frame between ticks, since step has no motion inside a tick.
function tick(engineState) {
  const { patch, palette, fixtureIds, phaseByFixture, direction } = engineState;
  if (!palette.length || !fixtureIds.length) {
    return { frame: {}, cycleBoundary: false, cycleProgress: null };
  }

  const frame = {};
  let cycleBoundary = false;
  let cycleComplete;   // mosaic only; see the return below
  let cycleProgress = null;
  const len = palette.length;

  if (patch.behavior === 'unison') {
    const before = engineState.unisonIdx;
    engineState.unisonIdx = (before + 1) % len;
    cycleBoundary = (before === len - 1 && engineState.unisonIdx === 0);
    const slot = color.emitSlot(palette[engineState.unisonIdx]);
    for (const fid of fixtureIds) frame[fid] = slot;
    cycleProgress = (engineState.unisonIdx + 1) / len;
  }
  else if (patch.behavior === 'phase') {
    // Forward means a color travels from the first light toward the last.
    // That needs the offset to walk down: the color light 2 shows now is the
    // one light 1 showed a tick ago. Reverse walks up. Progress is mirrored
    // so it rises from 0 to 1 in both directions.
    const before = engineState.phaseOffset;
    if (direction === 'reverse') {
      engineState.phaseOffset = (before + 1) % len;
      cycleBoundary = (before === len - 1 && engineState.phaseOffset === 0);
      cycleProgress = (engineState.phaseOffset + 1) / len;
    } else {
      engineState.phaseOffset = ((before - 1) % len + len) % len;
      cycleBoundary = (before === 0 && engineState.phaseOffset === len - 1);
      cycleProgress = (len - engineState.phaseOffset) / len;
    }
    for (const fid of fixtureIds) {
      const assigned = phaseByFixture[fid] != null
        ? phaseByFixture[fid]
        : 0;
      const slot = (assigned + engineState.phaseOffset) % len;
      frame[fid] = color.emitSlot(palette[slot]);
    }
  }
  else if (patch.behavior === 'mosaic') {
    const slots = mosaicAssignSlots(fixtureIds, len, engineState);
    fixtureIds.forEach((fid, i) => {
      frame[fid] = color.emitSlot(palette[slots[i]]);
    });
    // Mosaic never wraps, so it counts one shuffle as one cycle. The cycle
    // is complete when the next shuffle arrives: every tick after the first.
    engineState.mosaicTicks += 1;
    cycleComplete = engineState.mosaicTicks > 1;
  }

  // The loop prefers cycleComplete whenever the key is present (`!= null`),
  // so only mosaic may include it. The other patches stop on cycleBoundary.
  return (cycleComplete === undefined)
    ? { frame, cycleBoundary, cycleProgress }
    : { frame, cycleBoundary, cycleComplete, cycleProgress };
}

// Length of one cycle in ms, from the scene alone, for callers that schedule
// by time. Uses the same defaults as buildRuntimeState. A mosaic cycle is one
// tick. Otherwise null for an empty palette, which never signals.
function naturalLengthMs(scene) {
  const ep = (scene && scene.effectParameters) || {};
  const patch = PATCHES[ep.patch] || PATCHES.blink;
  const palette = Array.isArray(ep.palette) ? ep.palette : ['#f5c57a', null];
  const speed = Number(ep.speed) > 0 ? Number(ep.speed) : 1.5;
  if (patch.behavior === 'mosaic') return speed * 1000;
  if (palette.length < 1) return null;
  return palette.length * speed * 1000;
}

module.exports = {
  name:            'step',
  defaultTickRate: 4,    // informational; the real rate comes from speed
  isCyclic:        (engineState) => engineState.patch.cyclic,
  buildRuntimeState,
  tick,
  naturalLengthMs,
  PATCHES,
};
