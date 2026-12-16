// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Compositor: combines a stack of layer frames into one frame, light by light,
// using each slot's presence as its alpha (how much of the light it covers).

'use strict';

// A layer is { frame, opacity?, paint?, maskSource? }:
//   frame:      { lightId: { x, y, brightness, presence } }. A light missing
//               from the frame is not on this layer; that is how a layer is
//               limited to some of the lights.
//   opacity:    0 to 1, default 1. Multiplies the slot's presence: the engine
//               moves presence, the opacity sets its ceiling.
//   paint:      'color' (default) paints over what is below. 'reveal' paints
//               nothing; it is a mask, and its presence multiplies everything
//               below it, so a sweep used as a mask uncovers a wash rather
//               than covering it. Lights missing from a mask's frame are
//               outside it and pass through untouched.
//   maskSource: what drives a mask: 'presence' (default, where the engine is)
//               or 'brightness' (brightness times presence, what a viewer
//               sees), which lets a wash or oscillate act as a moving mask.
//
// Layers are ordered bottom first. Under them all is the floor:
//   'black': the stack owns every light; anything unpainted is dark.
//   'clear': unpainted lights stay absent (presence 0), so whatever is below
//            the stack shows through, for a caller that composes the result
//            further.
//
// Each layer covers the ones below in proportion to its presence. The math,
// per light, from the bottom up, is the Porter-Duff "over" operator, with
// brightness premultiplied by presence.
//   pe  = slot presence * layer opacity
//   bP' = pe * b + (1 - pe) * bP       (premultiplied brightness)
//   p'  = pe + (1 - pe) * p            (presence)
//   xy' = an OKLCh blend of the two colors, weighted by pe * b and
//         (1 - pe) * bP, so a blue-to-yellow crossfade passes through a
//         clear green, not gray.
// Two lights shining together really do mix along a straight line in xy, so
// this gives up physical accuracy for a better-looking crossfade, and it
// applies to every partly transparent layer, not only during fades. When only
// one side gives any light, its xy passes through untouched, with no
// conversion.
//
// Premultiplied "over" is associative: compose([A, B, C]) equals
// compose([compose([A, B]), C]). That would let a whole stack be one layer of
// another; the tests check it, though the stack engine doesn't nest. The result
// is un-premultiplied back to { x, y, brightness: bP / p, presence: p }, so
// multiplying brightness by presence gives back the value sent to the light,
// just as for one engine.

const color = require('../color');

const D65 = { x: 0.3127, y: 0.3290 };   // white

const FLOORS = {
  black: () => ({ x: D65.x, y: D65.y, bP: 0, p: 1 }),   // present and dark
  clear: () => ({ x: D65.x, y: D65.y, bP: 0, p: 0 }),   // absent; shows what is below
};

// One layer over the stack so far, for one light. `acc` is the premultiplied
// running result { x, y, bP, p }. Returns a new acc; never mutates its inputs.
function overSlot(acc, slot, opacity) {
  if (!slot) return acc;

  const rawP = (slot.presence == null) ? 1 : slot.presence;
  const pe = clamp01(rawP * opacity);
  if (pe === 0) return acc;

  const bSlot = clamp01(slot.brightness || 0);

  const wTop   = pe * bSlot;            // luminous weight of this layer
  const wBelow = (1 - pe) * acc.bP;     // luminous weight of everything below

  const bP = wTop + wBelow;
  const p  = pe + (1 - pe) * acc.p;

  let x, y;
  const wTotal = wTop + wBelow;
  if (wTotal > 0) {
    if (wBelow === 0) {
      // Only the top gives light: its xy passes through exactly.
      x = slot.x; y = slot.y;
    } else if (wTop === 0) {
      // Only the stack below gives light
      x = acc.x; y = acc.y;
    } else {
      const mixed = color.oklchToXY(color.lerpOklch(
        color.xyToOklch(slot), color.xyToOklch(acc), wBelow / wTotal));
      x = mixed.x; y = mixed.y;
    }
  } else {
    // Everything dark: keep the xy of the side that is present, so a dark
    // slot's white xy covers what is beneath it.
    x = (pe > 0) ? slot.x : acc.x;
    y = (pe > 0) ? slot.y : acc.y;
  }

  return { x, y, bP, p };
}

// A mask layer (Porter-Duff "in"): scales the brightness and presence of
// everything below by the mask's value. The color is untouched; a mask has
// none. Opacity is the mask's strength: pe = 1 - opacity * (1 - matte), so
// opacity 0 leaves everything below as it was. That keeps the rule
// "opacity 0 means the layer does nothing" true for masks too.
function inSlot(acc, slot, opacity, maskSource) {
  if (!slot) return acc;   // outside the mask: untouched
  const p = clamp01((slot.presence == null) ? 1 : slot.presence);
  const matte = (maskSource === 'brightness')
    ? clamp01((slot.brightness || 0) * p)
    : p;
  const pe = clamp01(1 - opacity * (1 - matte));
  if (pe === 1) return acc;
  return { x: acc.x, y: acc.y, bP: acc.bP * pe, p: acc.p * pe };
}

function clamp01(v) {
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

// compose(layers, { floor, fixtureIds }) returns one frame, which can itself
// be a layer in another compose() call. fixtureIds lists the lights to
// compose; by default, every light any layer mentions. Pass all of the
// stack's lights so a black floor still covers lights no layer happens to
// paint this frame.
function compose(layers, opts) {
  const options = opts || {};
  const floorName = options.floor || 'black';
  const makeFloor = FLOORS[floorName];
  if (!makeFloor) {
    throw new Error(`compositor: unknown floor '${floorName}' (want 'black' or 'clear')`);
  }

  const layerList = Array.isArray(layers) ? layers : [];

  let fixtureIds = options.fixtureIds;
  if (!fixtureIds) {
    const seen = new Set();
    for (const layer of layerList) {
      if (layer && layer.frame) {
        for (const fid in layer.frame) seen.add(fid);
      }
    }
    fixtureIds = [...seen];
  }

  const out = {};
  for (const fid of fixtureIds) {
    let acc = makeFloor();
    for (const layer of layerList) {
      if (!layer || !layer.frame) continue;
      const opacity = (layer.opacity == null) ? 1 : clamp01(layer.opacity);
      if (layer.paint === 'reveal') {
        // inSlot handles opacity 0 itself (the mask does nothing).
        acc = inSlot(acc, layer.frame[fid], opacity, layer.maskSource);
        continue;
      }
      if (opacity === 0) continue;
      acc = overSlot(acc, layer.frame[fid], opacity);
    }
    out[fid] = (acc.p > 0)
      ? { x: acc.x, y: acc.y, brightness: clamp01(acc.bP / acc.p), presence: acc.p }
      : { x: acc.x, y: acc.y, brightness: 0, presence: 0 };
  }
  return out;
}

module.exports = {
  compose,
};