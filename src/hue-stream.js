// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Streams frames to a Hue entertainment area over DTLS (encrypted UDP), using
// the HueStream v2 protocol.

'use strict';

// One BridgeStream per bridge. A bridge streams to one entertainment area at a
// time. The socket opens on start() and closes itself after 60 s with no
// frames.

const https = require('https');
const { dtls } = require('node-dtls-client');

const IDLE_TIMEOUT_MS = 60 * 1000;   // close socket after 60s with no sendFrame
const DTLS_PORT       = 2100;

// Builds one HueStream v2 frame. Do not alter buildFrame() without
// re-validating against a physical room: the protocol is unforgiving of
// off-by-one or misaligned offsets, and this layout is the one proven on real
// lights.
//
// Channels come in one of two shapes, never mixed in a frame:
//   { id, x16, y16, bri16 }  xy plus brightness (mode 0x01), each 0 to 65535.
//                            The engines use this one.
//   { id, r, g, b }          16-bit RGB (mode 0x00).
// Each channel is 7 bytes either way; the mode byte at offset 14 says how to
// read them.
function buildFrame(eaUuid, sequenceNumber, channels) {
  const header = Buffer.alloc(16 + 36);
  header.write('HueStream', 0, 'ascii');
  header.writeUInt8(0x02, 9);   // version major
  header.writeUInt8(0x00, 10);  // version minor
  header.writeUInt8(sequenceNumber & 0xFF, 11);
  header.writeUInt8(0x00, 12);  // reserved
  header.writeUInt8(0x00, 13);  // reserved

  // Color-space mode: detect shape from the first channel. Empty frame falls
  // back to RGB (mode 0) since there's no payload to interpret either way.
  const isXY = channels.length > 0 && channels[0].x16 != null;
  header.writeUInt8(isXY ? 0x01 : 0x00, 14);   // 0x00 = RGB, 0x01 = xy+brightness
  header.writeUInt8(0x00, 15);  // reserved
  header.write(eaUuid, 16, 'ascii');

  const payload = Buffer.alloc(7 * channels.length);
  channels.forEach((ch, i) => {
    const offset = i * 7;
    payload.writeUInt8(ch.id, offset);
    if (isXY) {
      payload.writeUInt16BE(ch.x16   & 0xFFFF, offset + 1);
      payload.writeUInt16BE(ch.y16   & 0xFFFF, offset + 3);
      payload.writeUInt16BE(ch.bri16 & 0xFFFF, offset + 5);
    } else {
      payload.writeUInt16BE(ch.r & 0xFFFF, offset + 1);
      payload.writeUInt16BE(ch.g & 0xFFFF, offset + 3);
      payload.writeUInt16BE(ch.b & 0xFFFF, offset + 5);
    }
  });

  return Buffer.concat([header, payload]);
}

// A request to the bridge's CLIP v2 REST interface, used to start, stop and
// check an entertainment area. Hue bridges use self-signed certificates, so
// the certificate can't be verified against a public authority; hence
// rejectUnauthorized: false. Run this only on a network you trust.
function bridgeV2Request(bridge, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request({
      hostname: bridge.ip,
      port:     443,
      path:     urlPath,
      method,
      headers: {
        'hue-application-key': bridge.apiKey,
        'Content-Type': 'application/json',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {})
      },
      rejectUnauthorized: false,
    }, (res) => {
      let chunks = '';
      res.on('data', c => chunks += c);
      res.on('end', () => {
        try { resolve(JSON.parse(chunks)); }
        catch (e) { reject(new Error(`Bad JSON from bridge: ${chunks}`)); }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// start(areaId) tells the bridge to start the area and opens the socket;
// sendFrame(channels) sends a frame; stop() closes the socket and tells the
// bridge to stop the area. Starting a second area on a busy stream throws.
class BridgeStream {
  constructor(bridge) {
    this.bridge      = bridge;
    this.socket      = null;
    this.activeEaId  = null;
    this.sequenceNum = 0;
    this.idleTimer   = null;
    this.connecting  = null;   // the start handshake, while it runs
    this._warnedNotStarted = false;   // warn once per start about frames not sent
    this._dropped    = false;  // the socket closed after a successful start
  }

  isActive() {
    return this.socket !== null;
  }

  // Safe to call again for the area already running.
  async start(eaId) {
    if (this.activeEaId === eaId && this.socket) return;
    if (this.connecting) return this.connecting;
    if (this.activeEaId && this.activeEaId !== eaId) {
      throw new Error(`Bridge ${this.bridge.id} is already streaming to area ${this.activeEaId}; stop it before starting ${eaId}`);
    }

    const ea = this.bridge.entertainmentAreas[eaId];
    if (!ea) throw new Error(`No entertainment area with key ${eaId} for bridge ${this.bridge.id}`);

    this.connecting = (async () => {
      const startResp = await bridgeV2Request(
        this.bridge,
        'PUT',
        `/clip/v2/resource/entertainment_configuration/${ea.uuid}`,
        { action: 'start' }
      );
      if (startResp.errors && startResp.errors.length) {
        throw new Error(`The bridge refused to start the entertainment area: ${JSON.stringify(startResp.errors)}`);
      }

      // Pre-shared key: identity = application key, secret = client key.
      const socket = dtls.createSocket({
        type:    'udp4',
        address: this.bridge.ip,
        port:    DTLS_PORT,
        psk:     { [this.bridge.apiKey]: Buffer.from(this.bridge.clientKey, 'hex') },
        timeout: 10000,
        ciphers: ['TLS_PSK_WITH_AES_128_GCM_SHA256'],
      });
      await new Promise((resolve, reject) => {
        socket.on('connected', resolve);
        socket.on('error', reject);
      });

      this.socket     = socket;
      this.activeEaId = eaId;
      this.sequenceNum = 0;
      this._warnedNotStarted = false;
      this._dropped = false;

      // The bridge takes one stream at a time. If another client (the Hue
      // app, another process, a network blip) takes over, the bridge drops
      // this session without telling us. Clearing this.socket on close or
      // error turns what would be an error on every frame into one warning.
      const onSocketGone = (reason) => {
        if (this.socket !== socket) return;   // already replaced by a newer start()
        console.warn(`Stream to bridge ${this.bridge.id}: connection ${reason} unexpectedly; no longer sending.`);
        this.socket = null;
        this._dropped = true;
        // Keep activeEaId, so stop() can still tell the bridge to stop the
        // area. The caller sees isActive() go false and can start again.
      };
      socket.on('error', (e) => onSocketGone(`error (${e?.message || 'unknown'})`));
      socket.on('close', () => onSocketGone('closed'));
    })();

    try {
      await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  // Sends one frame of channels (see buildFrame) and resets the idle timer.
  sendFrame(channels) {
    if (!this.socket || !this.activeEaId) {
      // Warn once, not on every frame: a frame timer can outlive the socket
      // briefly. start() re-arms the warning.
      if (!this._warnedNotStarted) {
        console.warn(this._dropped
          ? `Stream to bridge ${this.bridge.id} was lost; frames are not being sent. Stop and start again.`
          : `Stream to bridge ${this.bridge.id}: sendFrame() called before start(); frames are not being sent.`);
        this._warnedNotStarted = true;
      }
      return;
    }
    const ea = this.bridge.entertainmentAreas[this.activeEaId];
    const frame = buildFrame(ea.uuid, this.sequenceNum, channels);
    this.sequenceNum = (this.sequenceNum + 1) & 0xFF;
    try {
      this.socket.send(frame);
    } catch (e) {
      // A closed socket would fail on every frame until the idle timer fires;
      // drop it now so later calls return early.
      const msg = (e && e.message) || String(e);
      const isClosed = /closed|destroyed|not.*open|aborted/i.test(msg);
      if (isClosed && this.socket) {
        console.warn(`Stream to bridge ${this.bridge.id}: send failed (${msg}); no longer sending.`);
        try { this.socket.close(); } catch (_) {}
        this.socket = null;
        this._dropped = true;
        if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
      } else {
        console.error(`Stream to bridge ${this.bridge.id}: send failed:`, msg);
      }
      return;
    }
    this._resetIdleTimer();
  }

  _resetIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      console.log(`Stream to bridge ${this.bridge.id}: no frames for ${IDLE_TIMEOUT_MS / 1000} s, closing.`);
      this.stop().catch(e => console.warn(`Stream to bridge ${this.bridge.id}: closing after idle failed:`, e.message));
    }, IDLE_TIMEOUT_MS);
  }

  // Closes the socket and tells the bridge to stop the area.
  async stop() {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    const eaId = this.activeEaId;
    const socket = this.socket;
    this.socket     = null;
    this.activeEaId = null;

    if (socket) {
      try { socket.close(); } catch (_) {}
    }

    if (eaId) {
      const ea = this.bridge.entertainmentAreas[eaId];
      try {
        await bridgeV2Request(
          this.bridge,
          'PUT',
          `/clip/v2/resource/entertainment_configuration/${ea.uuid}`,
          { action: 'stop' }
        );
      } catch (e) {
        console.warn(`Stream to bridge ${this.bridge.id}: couldn't stop the entertainment area:`, e.message);
      }
    }
  }
}

// One BridgeStream per bridge id, shared by everyone sending to that bridge.
// With several engines on one bridge, merge their channels into one frame
// rather than sending one frame each.
const streams = new Map();

function getStream(bridgeId, bridges) {
  if (!streams.has(bridgeId)) {
    const bridge = bridges[bridgeId];
    if (!bridge) throw new Error(`Unknown bridge: ${bridgeId}`);
    streams.set(bridgeId, new BridgeStream(bridge));
  }
  return streams.get(bridgeId);
}

module.exports = {
  BridgeStream,
  getStream,
  buildFrame,
  bridgeV2Request,
};