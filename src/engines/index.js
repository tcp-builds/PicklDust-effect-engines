// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The engines, looked up by the name in a scene's `engine` field.

'use strict';

const step = require('./step');
const staticEngine = require('./static');
const chase = require('./chase');
const wash = require('./wash');
const oscillate = require('./oscillate');
const stack = require('./stack');   // stack requires this file back, lazily

const engines = {
  static: staticEngine,
  step,
  chase,
  wash,
  oscillate,
  stack,
};

function getEngine(name) {
  return engines[name] || null;
}

function knownEngines() {
  return Object.keys(engines);
}

module.exports = { engines, getEngine, knownEngines };
