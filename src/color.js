// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Color math for the engines and the wire: xy, XYZ, OKLab and OKLCh, color
// blending, and the conversion to the 16-bit values sent to the lights.
//
// Engines and everything sent to the lights stay in xy plus brightness.
// The one conversion to RGB, xyBriToSrgb, is for drawing lights on a screen
// and is never sent to a light. Hex strings are read once, when a scene is
// built, never per frame.
//
// The spaces:
//   xy          CIE 1931 chromaticity: the color without its brightness. What
//               the lights take. { x, y }, each 0 to 1.
//   XYZ         CIE tristimulus values, white point D65. Every conversion
//               passes through it.
//   OKLab       a perceptual space (Ottosson 2020): equal steps look equal.
//               { L, a, b }.
//   OKLCh       OKLab in polar form, { L, C, h }: lightness, chroma, hue in
//               degrees. Engines blend here, so blends stay vivid through the
//               middle.
//   brightness  0 to 1, kept apart from color. A light dims by brightness,
//               never by darkening its color.
//
// A palette entry is { x, y } (a `hex` beside it is only for display), a hex
// string, a color temperature, null for absent (transparent), or PALETTE_OFF
// for dark. See paletteEntryToXY.

'use strict';

function _srgb8ToLinear(c) {
  // 8-bit sRGB channel to linear light, 0 to 1
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

// Linear sRGB to XYZ (sRGB primaries, D65 white; Bruce Lindbloom's figures).
const _MAT_SRGB_LINEAR_TO_XYZ = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.0721750],
  [0.0193339, 0.1191920, 0.9503041],
];

// XYZ to linear sRGB: the inverse of the matrix above, to seven digits.
const _MAT_XYZ_TO_SRGB_LINEAR = [
  [ 3.2404548, -1.5371389, -0.4985315],
  [-0.9692664,  1.8760109,  0.0415561],
  [ 0.0556434, -0.2040259,  1.0572252],
];

// '#RRGGBB' to { x, y, Y }, Y being the luminance the hex implies. Engines keep
// the xy and drop Y; brightness is separate.
function hexToXYY(hex) {
  if (hex == null) return null;
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const v = parseInt(m[1], 16);
  const r = _srgb8ToLinear((v >> 16) & 0xff);
  const g = _srgb8ToLinear((v >> 8) & 0xff);
  const b = _srgb8ToLinear(v & 0xff);
  const M = _MAT_SRGB_LINEAR_TO_XYZ;
  const X = M[0][0] * r + M[0][1] * g + M[0][2] * b;
  const Y = M[1][0] * r + M[1][1] * g + M[1][2] * b;
  const Z = M[2][0] * r + M[2][1] * g + M[2][2] * b;
  const sum = X + Y + Z;
  if (sum <= 0) return { x: 0.3127, y: 0.3290, Y: 0 };   // black: white xy at Y 0
  return { x: X / sum, y: Y / sum, Y };
}

// Hex to xy, dropping the hex's own luminance.
function hexToXY(hex) {
  const xyY = hexToXYY(hex);
  return xyY ? { x: xyY.x, y: xyY.y } : null;
}

// xy has no luminance, so going back to XYZ needs a Y. Color math uses a
// fixed Y of 1, so hue and chroma round-trip cleanly; how bright a light
// shines is set by brightness when the frame is sent, not by this Y.
function xyToXYZ(xy, Y) {
  const yRef = (Y != null) ? Y : 1.0;
  const x = xy.x, y = xy.y;
  if (y <= 1e-9) return { X: 0, Y: 0, Z: 0 };
  return {
    X: (x * yRef) / y,
    Y: yRef,
    Z: ((1 - x - y) * yRef) / y,
  };
}

function xyzToXY(XYZ) {
  const sum = XYZ.X + XYZ.Y + XYZ.Z;
  if (sum <= 1e-9) return { x: 0.3127, y: 0.3290 };   // white
  return { x: XYZ.X / sum, y: XYZ.Y / sum };
}

// OKLab, by Björn Ottosson: https://bottosson.github.io/posts/oklab/
// XYZ to LMS, a cube root, then to Lab. The matrices were fitted for
// perceptual uniformity; don't adjust them.
const _MAT_XYZ_TO_LMS = [
  [ 0.8189330101,  0.3618667424, -0.1288597137],
  [ 0.0329845436,  0.9293118715,  0.0361456387],
  [ 0.0482003018,  0.2643662691,  0.6338517070],
];
const _MAT_LMS_TO_LAB = [
  [ 0.2104542553,  0.7936177850, -0.0040720468],
  [ 1.9779984951, -2.4285922050,  0.4505937099],
  [ 0.0259040371,  0.7827717662, -0.8086757660],
];

// The inverses, checked to give the identity within 1e-7.
const _MAT_LAB_TO_LMS = [
  [ 1.0000000000,  0.3963377774,  0.2158037573],
  [ 1.0000000000, -0.1055613458, -0.0638541728],
  [ 1.0000000000, -0.0894841775, -1.2914855480],
];
const _MAT_LMS_TO_XYZ = [
  [ 1.2270138511, -0.5577999807,  0.2812561490],
  [-0.0405801784,  1.1122568696, -0.0716766787],
  [-0.0763812845, -0.4214819784,  1.5861632204],
];

function xyzToOklab(XYZ) {
  const M = _MAT_XYZ_TO_LMS;
  const l = M[0][0] * XYZ.X + M[0][1] * XYZ.Y + M[0][2] * XYZ.Z;
  const m = M[1][0] * XYZ.X + M[1][1] * XYZ.Y + M[1][2] * XYZ.Z;
  const s = M[2][0] * XYZ.X + M[2][1] * XYZ.Y + M[2][2] * XYZ.Z;
  // Math.cbrt keeps the sign, which matters for colors outside the gamut.
  const lp = Math.cbrt(l);
  const mp = Math.cbrt(m);
  const sp = Math.cbrt(s);
  const M2 = _MAT_LMS_TO_LAB;
  return {
    L: M2[0][0] * lp + M2[0][1] * mp + M2[0][2] * sp,
    a: M2[1][0] * lp + M2[1][1] * mp + M2[1][2] * sp,
    b: M2[2][0] * lp + M2[2][1] * mp + M2[2][2] * sp,
  };
}

function oklabToXYZ(lab) {
  const M2 = _MAT_LAB_TO_LMS;
  const lp = M2[0][0] * lab.L + M2[0][1] * lab.a + M2[0][2] * lab.b;
  const mp = M2[1][0] * lab.L + M2[1][1] * lab.a + M2[1][2] * lab.b;
  const sp = M2[2][0] * lab.L + M2[2][1] * lab.a + M2[2][2] * lab.b;
  const l = lp * lp * lp;
  const m = mp * mp * mp;
  const s = sp * sp * sp;
  const M = _MAT_LMS_TO_XYZ;
  return {
    X: M[0][0] * l + M[0][1] * m + M[0][2] * s,
    Y: M[1][0] * l + M[1][1] * m + M[1][2] * s,
    Z: M[2][0] * l + M[2][1] * m + M[2][2] * s,
  };
}

function oklabToOklch(lab) {
  const C = Math.sqrt(lab.a * lab.a + lab.b * lab.b);
  let h = Math.atan2(lab.b, lab.a) * 180 / Math.PI;
  if (h < 0) h += 360;
  return { L: lab.L, C, h };
}

function oklchToOklab(lch) {
  const hr = lch.h * Math.PI / 180;
  return {
    L: lch.L,
    a: lch.C * Math.cos(hr),
    b: lch.C * Math.sin(hr),
  };
}

function xyToOklch(xy) {
  return oklabToOklch(xyzToOklab(xyToXYZ(xy)));
}

function oklchToXY(lch) {
  return xyzToXY(oklabToXYZ(oklchToOklab(lch)));
}

// Blends two OKLCh colors at t (clamped to 0..1). Hue takes the shorter way
// round, as CSS gradients do. A gray end (chroma near 0) has no real hue, so
// it borrows the other end's; otherwise a blend out of gray would swing
// through unrelated hues.
function lerpOklch(a, b, t) {
  const u = Math.max(0, Math.min(1, t));
  const EPS = 1e-4;

  let hA = a.h, hB = b.h;
  if (a.C < EPS && b.C < EPS) { hA = 0; hB = 0; }
  else if (a.C < EPS)         { hA = b.h; }
  else if (b.C < EPS)         { hB = a.h; }

  let dh = hB - hA;
  if (dh > 180)       dh -= 360;
  else if (dh < -180) dh += 360;
  let h = hA + dh * u;
  if (h < 0)        h += 360;
  else if (h >= 360) h -= 360;

  return {
    L: a.L + (b.L - a.L) * u,
    C: a.C + (b.C - a.C) * u,
    h,
  };
}

// A palette entry to xy, or null when it has no color. In order:
//   null                  null
//   '#RRGGBB'             hexToXY
//   { x, y }              as given; any hex beside it is ignored
//   { kelvin } / { mirek } the color of a white light at that temperature
//   { hex }               hexToXY
//   anything else         null
// xy wins over hex because hex can't hold every color a light can show: a
// light's deepest red goes through hex as the screen's red, a different color.
// Temperature becomes xy because the wire carries only xy.
function paletteEntryToXY(entry) {
  if (entry == null) return null;

  if (typeof entry === 'string') return hexToXY(entry);

  if (typeof entry !== 'object') return null;

  // An off entry (PALETTE_OFF, defined below) has no color. emitSlot handles
  // it before calling here, but paletteEntryToOklch doesn't.
  if (entry.off === true) return null;

  if (entry.x != null && entry.y != null) {
    return { x: entry.x, y: entry.y };
  }

  // The warm end of cctToXY can fall outside the lights' gamut; clamp it.
  const kelvin = (entry.kelvin != null) ? Number(entry.kelvin)
               : (entry.mirek  != null && Number(entry.mirek) > 0)
                   ? 1e6 / Number(entry.mirek)
                   : null;
  if (kelvin != null && Number.isFinite(kelvin) && kelvin > 0) {
    return gamutCClamp(cctToXY(kelvin));
  }

  if (typeof entry.hex === 'string') return hexToXY(entry.hex);

  return null;
}

function paletteEntryToOklch(entry) {
  const xy = paletteEntryToXY(entry);
  if (!xy) return null;
  return xyToOklch(xy);
}

// A palette entry to a frame slot, { x, y, brightness, presence }.
//
// Presence (0 to 1) is how much of the light this engine covers right now;
// brightness is how bright the color it paints is. On its own over black the
// difference doesn't show (the loop sends brightness times presence), but in
// a stack it decides what shows through: presence 0 is transparent, while
// brightness 0 at presence 1 is dark paint that covers the layer below.
//   emitSlot(entry)          present, full brightness
//   emitSlot(entry, b)       present, brightness b
//   emitSlot(entry, b, p)    partly present (a chase head arriving, a fading tail)
//   emitSlot(null)           absent: transparent
//   emitSlot(PALETTE_OFF)    present and dark: covers what is below
// Off and absent slots use white xy at brightness 0, so the xy stays valid.

const PALETTE_OFF = Object.freeze({ off: true });   // a palette entry for dark

function emitSlot(entry, brightness, presence) {
  const bri = (brightness == null) ? 1 : Math.max(0, Math.min(1, brightness));
  const p   = (presence == null) ? 1 : Math.max(0, Math.min(1, presence));

  if (entry != null && typeof entry === 'object' && entry.off === true) {
    return { x: 0.3127, y: 0.3290, brightness: 0, presence: p };
  }

  const xy = paletteEntryToXY(entry);
  if (!xy) {
    // Absent. So step's null palette entries show the layer below in a stack.
    return { x: 0.3127, y: 0.3290, brightness: 0, presence: 0 };
  }
  return { x: xy.x, y: xy.y, brightness: bri, presence: p };
}

// Linear light (0 to 1) to an sRGB-encoded value (0 to 1).
function _linearToSrgb(c) {
  const v = Math.max(0, Math.min(1, c));
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

// Linear sRGB of chromaticity (x, y) at Y = 1. Negative channels mean the
// color is outside what sRGB can show.
function _xyToLinearSrgb(x, y) {
  const X = x / y, Z = (1 - x - y) / y;
  const M = _MAT_XYZ_TO_SRGB_LINEAR;
  return [
    M[0][0] * X + M[0][1] + M[0][2] * Z,
    M[1][0] * X + M[1][1] + M[1][2] * Z,
    M[2][0] * X + M[2][1] + M[2][2] * Z,
  ];
}

// For screens only: never send the result to a light.
//
// xy plus brightness to sRGB, { r, g, b }, each encoded and 0 to 1, for
// drawing a light on a display. Colors sRGB can show keep their exact
// chromaticity, with the brightest channel at full and then scaled by
// brightness. Brightness goes through the same curve as the wire
// (brightnessToWire), so the screen dims as the light does.
//
// Lights reach deeper reds and greens than a screen. For those colors,
// lightness and hue are held in OKLCh and chroma is reduced, by bisection,
// until the color fits (the CSS Color 4 approach). Hue stays as the eye sees
// it and only saturation gives. Clipping each channel at 0 would turn a deep
// red orange; mixing toward white along a straight line in xy would turn blue
// purple.
function xyBriToSrgb(x, y, brightness) {
  const bri = brightnessToWire(brightness);
  if (bri <= 0 || !(y > 0)) return { r: 0, g: 0, b: 0 };
  let rgb = _xyToLinearSrgb(x, y);
  if (Math.min(rgb[0], rgb[1], rgb[2]) < 0) {
    const lch = xyToOklch({ x, y });
    let lo = 0, hi = lch.C;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      const xy = oklchToXY({ L: lch.L, C: mid, h: lch.h });
      const c = _xyToLinearSrgb(xy.x, xy.y);
      if (Math.min(c[0], c[1], c[2]) >= 0) lo = mid; else hi = mid;
    }
    const xy = oklchToXY({ L: lch.L, C: lo, h: lch.h });
    rgb = _xyToLinearSrgb(xy.x, xy.y).map(c => Math.max(0, c));
  }
  const max = Math.max(rgb[0], rgb[1], rgb[2]);
  return {
    r: _linearToSrgb(rgb[0] / max * bri),
    g: _linearToSrgb(rgb[1] / max * bri),
    b: _linearToSrgb(rgb[2] / max * bri),
  };
}

// Brightness on the wire. Streamed brightness is shown linearly by the
// light, while brightness set through the bridge's ordinary interface goes
// through the bridge's own perceptual curve. The same number therefore looks
// different on the two paths, and when a stream ends and hands back, the
// lights visibly jump. So brightness is curved here, b ^ gamma, to match.
// The bridge's curve isn't published; 2.2 matches it by eye on real lights.
// To tune it: if lights jump brighter when a stream ends, lower it; if they
// jump darker, raise it.
const BRI_WIRE_GAMMA = 2.2;

// Brightness (0 to 1) to the curved level sent on the wire (0 to 1).
function brightnessToWire(b) {
  const s = Math.max(0, Math.min(1, b == null ? 0 : b));
  if (s <= 0) return 0;
  return Math.max(0, Math.min(1, Math.pow(s, BRI_WIRE_GAMMA)));
}

// One channel of a stream frame: { id, x16, y16, bri16 }, each value 0 to
// 65535, as buildFrame in hue-stream.js expects.
function xyBriToWireChannel(channelId, xy, brightness) {
  const x = Math.max(0, Math.min(1, xy.x));
  const y = Math.max(0, Math.min(1, xy.y));
  const b = Math.max(0, Math.min(1, brightness != null ? brightness : 0));
  return {
    id:    channelId & 0xff,
    x16:   Math.round(x * 65535),
    y16:   Math.round(y * 65535),
    bri16: Math.round(brightnessToWire(b) * 65535),
  };
}

// Color temperature in kelvin to xy, on the Planckian locus (the colors of
// white light). Kim et al.'s piecewise fit, within a couple of mireds from
// 1667 K to 25000 K. Very warm results can fall just outside the lights'
// gamut, so clamp with gamutCClamp before sending.
function cctToXY(kelvin) {
  const T = Math.max(1000, Math.min(25000, kelvin));
  const T2 = T * T, T3 = T2 * T;
  let x;
  if (T <= 4000) {
    x = -0.2661239e9 / T3 - 0.2343589e6 / T2 + 0.8776956e3 / T + 0.179910;
  } else {
    x = -3.0258469e9 / T3 + 2.1070379e6 / T2 + 0.2226347e3 / T + 0.240390;
  }
  const x2 = x * x, x3 = x2 * x;
  let y;
  if (T <= 2222) {
    y = -1.1063814 * x3 - 1.34811020 * x2 + 2.18555832 * x - 0.20219683;
  } else if (T <= 4000) {
    y = -0.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - 0.16748867;
  } else {
    y = 3.0817580 * x3 - 5.87338670 * x2 + 3.75112997 * x - 0.37001483;
  }
  return { x, y };
}

// Gamut C: the triangle of colors current Hue color lights can show, from
// their red, green and blue primaries. A color outside it is clipped by the
// bridge, not gracefully, so gamutCClamp moves it to the nearest point on the
// triangle's edge, the most saturated color the light has in that direction.
const GAMUT_C = {
  r: [0.6915, 0.3083],
  g: [0.1700, 0.7000],
  b: [0.1532, 0.0475],
};

function _segClosest(p, a, b) {
  const abx = b[0] - a[0], aby = b[1] - a[1];
  const apx = p[0] - a[0], apy = p[1] - a[1];
  const len2 = abx * abx + aby * aby;
  let t = len2 <= 1e-12 ? 0 : (apx * abx + apy * aby) / len2;
  t = Math.max(0, Math.min(1, t));
  return [a[0] + abx * t, a[1] + aby * t];
}

function _triSign(p1, p2, p3) {
  return (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1]);
}

function _inTriangle(p, a, b, c) {
  const d1 = _triSign(p, a, b);
  const d2 = _triSign(p, b, c);
  const d3 = _triSign(p, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function gamutCClamp(xy) {
  const p = [xy.x, xy.y];
  const A = GAMUT_C.r, B = GAMUT_C.g, C = GAMUT_C.b;
  if (_inTriangle(p, A, B, C)) return { x: p[0], y: p[1] };
  const cAB = _segClosest(p, A, B);
  const cBC = _segClosest(p, B, C);
  const cCA = _segClosest(p, C, A);
  const d = (q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
  let best = cAB, bd = d(cAB);
  const dBC = d(cBC); if (dBC < bd) { best = cBC; bd = dBC; }
  const dCA = d(cCA); if (dCA < bd) { best = cCA; bd = dCA; }
  return { x: best[0], y: best[1] };
}

module.exports = {
  // hex in (when a scene is built)
  hexToXY,
  hexToXYY,

  // temperature + gamut
  cctToXY,
  gamutCClamp,

  // pure conversions
  xyToXYZ,
  xyzToXY,
  xyzToOklab,
  oklabToXYZ,
  oklabToOklch,
  oklchToOklab,
  xyToOklch,
  oklchToXY,

  // engine blend
  lerpOklch,

  // screens only
  xyBriToSrgb,

  // palette entries
  paletteEntryToXY,
  paletteEntryToOklch,
  emitSlot,
  PALETTE_OFF,

  // wire
  xyBriToWireChannel,
  brightnessToWire,
};
