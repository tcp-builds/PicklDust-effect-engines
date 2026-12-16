// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Hue output: streams frames to a Hue entertainment area, with settings from
// config.json (see config.example.json and the README).

'use strict';

const fs = require('fs');
const color = require('../color');
const hueStream = require('../hue-stream');

// hue-stream keeps streams by bridge and area name; this output has one of each.
const BRIDGE_ID = 'bridge';
const AREA_ID = 'area';
const CHECK_TIMEOUT_MS = 5000;

// Errors whose message tells the person running this what to do (fix the
// config, check the network), so no stack trace is needed.
class UserError extends Error {}

function loadConfig(path) {
  let text;
  try {
    text = fs.readFileSync(path, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') {
      throw new UserError(`No config file at ${path}. Copy config.example.json to config.json ` +
        'and fill it in (see the README), or try --output console, which needs no lights.');
    }
    throw e;
  }
  let config;
  try {
    config = JSON.parse(text);
  } catch (e) {
    throw new UserError(`${path} is not valid JSON: ${e.message}`);
  }
  for (const key of ['bridgeIp', 'applicationKey', 'clientKey', 'entertainmentAreaId']) {
    if (typeof config[key] !== 'string' || !config[key] || config[key].startsWith('YOUR_')) {
      throw new UserError(`${path}: set "${key}" (see the README).`);
    }
  }
  if (!/^[0-9a-f]{32}$/i.test(config.clientKey)) {
    throw new UserError(`${path}: "clientKey" should be 32 hexadecimal characters.`);
  }
  const lights = config.lights;
  if (!Array.isArray(lights) || !lights.length
      || !lights.every(l => l && typeof l.id === 'string' && Number.isInteger(l.channel))) {
    throw new UserError(`${path}: "lights" should be a list of { "id": "light-1", "channel": 0 }.`);
  }
  return config;
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new UserError(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const UNREACHABLE = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'EHOSTDOWN']);

// An area's name as the Hue app shows it
const areaName = (area) => (area.metadata && area.metadata.name) || area.name || 'unnamed';

// A bridge streams to one entertainment area at a time. While another area
// streams, the bridge accepts the start request but never answers the
// handshake, so the stream fails with a timeout that looks like a wrong key.
// This names the other areas instead.
function otherStreamingError(areas, areaUuid) {
  const others = areas.filter(a => a.id !== areaUuid && a.status === 'active');
  if (!others.length) return null;
  const names = others.map(a => `"${areaName(a)}"`).join(', ');
  const which = others.length > 1 ? `Other entertainment areas on this bridge (${names}) are` : `Another entertainment area on this bridge (${names}) is`;
  return new UserError(`${which} streaming from another app, and a bridge streams one area at a time. ` +
    'Stop it there and try again.');
}

// Every entertainment area on the bridge, or null if the bridge can't be read
// (used after a failure, where the original error is the one to report).
async function readAreas(bridge) {
  try {
    const resp = await withTimeout(hueStream.bridgeV2Request(bridge, 'GET', '/clip/v2/resource/entertainment_configuration'),
      CHECK_TIMEOUT_MS, 'timeout');
    return resp && Array.isArray(resp.data) ? resp.data : null;
  } catch (e) {
    return null;
  }
}

// Reads every entertainment area once before streaming, to turn the likely
// failures into plain messages: bridge unreachable, key refused, wrong area
// ID, this area or another one on the bridge already streaming.
async function checkArea(bridge, areaUuid) {
  let resp;
  try {
    resp = await withTimeout(
      hueStream.bridgeV2Request(bridge, 'GET', '/clip/v2/resource/entertainment_configuration'),
      CHECK_TIMEOUT_MS,
      `The bridge at ${bridge.ip} did not answer within ${CHECK_TIMEOUT_MS / 1000} s. ` +
      'Check bridgeIp and that this computer is on the same network.');
  } catch (e) {
    if (e instanceof UserError) throw e;
    if (UNREACHABLE.has(e.code)) {
      throw new UserError(`Can't reach the bridge at ${bridge.ip} (${e.code}). ` +
        'Check bridgeIp and that this computer is on the same network.');
    }
    // The bridge may answer a bad key with an HTML error page, not JSON.
    if (/^Bad JSON from bridge/.test(e.message)) {
      throw new UserError('The bridge refused the request, most likely because the application key ' +
        'is wrong. Check applicationKey (see the README).');
    }
    throw new UserError(`Unexpected answer from the bridge at ${bridge.ip}: ${e.message}`);
  }
  const errors = (resp && resp.errors) || [];
  if (errors.some(err => /unauthorized/i.test(err.description || ''))) {
    throw new UserError('The bridge refused the application key. Check applicationKey (see the README).');
  }
  const areas = resp && Array.isArray(resp.data) ? resp.data : [];
  const area = areas.find(a => a.id === areaUuid) || null;
  if (!area) {
    const detail = errors.length ? ` (${errors.map(err => err.description).join('; ')})` : '';
    throw new UserError(`The bridge has no entertainment area with ID ${areaUuid}${detail}. ` +
      'Check entertainmentAreaId (see the README).');
  }
  if (area.status === 'active') {
    throw new UserError('That entertainment area is already streaming, probably from another app ' +
      '(the Hue app, a sync box, or another copy of this). Stop it there and try again.');
  }
  const other = otherStreamingError(areas, areaUuid);
  if (other) throw other;
  return area;
}

const DARK_FRAMES = 10;
const DARK_FRAME_MS = 20;

// Turns an area's lights off with a regular command, outside the stream.
// One command for the whole area needs the bridge's older API, which names
// the area by `id_v1` ("/groups/200"). Throws if the bridge doesn't accept it.
async function turnOff(bridge, area) {
  if (!area || !area.id_v1) throw new Error('the bridge gave no address for the area');
  const resp = await withTimeout(
    hueStream.bridgeV2Request(bridge, 'PUT', `/api/${bridge.apiKey}${area.id_v1}/action`, { on: false }),
    CHECK_TIMEOUT_MS, 'the bridge did not answer');
  const failed = Array.isArray(resp) && resp.find(r => r && r.error);
  if (failed) throw new Error(failed.error.description || 'the bridge refused');
}

// createHueOutput({ configPath } or { config }) returns an output with a
// `lights` list (the light ids from config, in order) for the loop. With
// `lightsOff`, closing turns the lights off. After close(), `leftDark` says
// whether they were turned off.
function createHueOutput(options) {
  const config = options.config || loadConfig(options.configPath || 'config.json');
  const bridges = {
    [BRIDGE_ID]: {
      id: config.bridgeIp,   // how hue-stream's messages name the bridge
      ip: config.bridgeIp,
      apiKey: config.applicationKey,
      clientKey: config.clientKey,
      entertainmentAreas: { [AREA_ID]: { uuid: config.entertainmentAreaId } },
    },
  };
  const channelById = new Map(config.lights.map(l => [l.id, l.channel]));
  const warned = new Set();
  let stream = null;
  let area = null;        // as the bridge described it before the stream
  let dark = false;       // whether the last frame sent was dark

  return {
    lights: config.lights.map(l => l.id),
    leftDark: false,

    async open() {
      area = await checkArea(bridges[BRIDGE_ID], config.entertainmentAreaId);
      stream = hueStream.getStream(BRIDGE_ID, bridges);
      try {
        await stream.start(AREA_ID);
      } catch (e) {
        // The area may have started before the socket failed; stop it, or
        // it stays in streaming mode with nothing sending.
        await hueStream.bridgeV2Request(bridges[BRIDGE_ID], 'PUT',
          `/clip/v2/resource/entertainment_configuration/${config.entertainmentAreaId}`,
          { action: 'stop' }).catch(() => {});
        // Another area may have started streaming since the check.
        const other = otherStreamingError((await readAreas(bridges[BRIDGE_ID])) || [], config.entertainmentAreaId);
        if (other) throw other;
        throw new UserError(`Couldn't open the stream: ${e && e.message ? e.message : e}. ` +
          'If this repeats, check clientKey (see the README).');
      }
    },

    send(frame) {
      if (!stream) return;
      const channels = [];
      for (const [id, channel] of channelById) {
        const slot = frame[id];
        if (!slot) continue;
        // A bad value would be clamped or sent as garbage, which can make the
        // bridge drop the stream; skip the light instead and say so once.
        const ok = Number.isFinite(slot.x) && Number.isFinite(slot.y) && Number.isFinite(slot.brightness)
          && slot.x >= 0 && slot.x <= 1 && slot.y >= 0 && slot.y <= 1
          && slot.brightness >= 0 && slot.brightness <= 1;
        if (!ok) {
          if (!warned.has(id)) {
            warned.add(id);
            console.warn(`Skipping ${id}: invalid value x=${slot.x} y=${slot.y} brightness=${slot.brightness}`);
          }
          continue;
        }
        channels.push(color.xyBriToWireChannel(channel, slot, slot.brightness));
      }
      if (!channels.length) return;
      stream.sendFrame(channels);
      dark = Object.values(frame).every(slot => !(slot.brightness > 0));
    },

    // Closes the socket and ends the area's streaming session.
    //
    // When a stream ends, the bridge goes back to its record of the lights
    // from before it, whatever the stream left them showing. Apps are told
    // the old look is on, and a bridge may bring it back. So with `lightsOff`
    // the lights are turned off while the stream still holds them dark, which
    // leaves no old look to go back to. The command goes out again after the
    // stream closes, in case the first was lost. A light turned off this way still
    // lights up when the next stream starts.
    async close() {
      if (!stream) return;
      if (!options.lightsOff) { await stream.stop(); return; }
      const bridge = bridges[BRIDGE_ID];
      // Usually dark already; not if the run failed part way.
      if (!dark) {
        const black = config.lights.map(l => color.xyBriToWireChannel(l.channel, { x: 0.3127, y: 0.3290 }, 0));
        for (let i = 0; i < DARK_FRAMES; i++) {
          stream.sendFrame(black);
          await new Promise(r => setTimeout(r, DARK_FRAME_MS));
        }
      }
      let problem = null;
      const tryOff = async () => {
        try { await turnOff(bridge, area); this.leftDark = true; } catch (e) { problem = e.message; }
      };
      await tryOff();
      await stream.stop();
      await tryOff();
      if (!this.leftDark) console.warn(`Couldn't turn the lights off (${problem}), so they may be back as they were before.`);
    },
  };
}

module.exports = { createHueOutput, loadConfig, UserError, otherStreamingError };
