// Copyright 2026 The Curiosity Paradox.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tests for src/outputs/hue.js opening a stream, against a stand-in bridge:
// the plain messages for an area that is busy, and for another area on the
// same bridge streaming, which otherwise shows up as a handshake timeout.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const hueStream = require('../src/hue-stream');
const { createHueOutput, UserError } = require('../src/outputs/hue');

const AREA = 'area-under-test';
const config = {
  bridgeIp: 'bridge.test',
  applicationKey: 'test-application-key',
  clientKey: '0f'.repeat(16),   // a stand-in: the stream is replaced, so it's never used
  entertainmentAreaId: AREA,
  lights: [{ id: 'light-1', channel: 0 }],
};

const area = (id, name, status) => ({ id, type: 'entertainment_configuration', status, metadata: { name } });

// Replaces the bridge: `areas()` is what a GET of every area returns, and
// `start()` stands for the stream's start (the request and the handshake).
// Records every request.
async function withBridge({ areas, start = async () => {}, off = () => [{ success: {} }] }, fn) {
  const realRequest = hueStream.bridgeV2Request;
  const realGetStream = hueStream.getStream;
  const calls = [];
  hueStream.bridgeV2Request = async (bridge, method, path, body) => {
    calls.push({ method, path, body });
    if (method === 'GET') return { errors: [], data: areas() };
    if (path.endsWith('/action')) return off(body);
    return { errors: [], data: [] };
  };
  hueStream.getStream = () => ({ start: async (name) => { calls.push({ method: 'START', path: name }); await start(); },
    stop: async () => { calls.push({ method: 'STOP' }); },
    sendFrame(channels) { calls.push({ method: 'FRAME', dark: channels.every(c => c.bri16 === 0) }); } });
  try {
    return await fn(calls);
  } finally {
    hueStream.bridgeV2Request = realRequest;
    hueStream.getStream = realGetStream;
  }
}

test('another area on the bridge streaming: named before anything starts', async () => {
  await withBridge({ areas: () => [area('a', 'Area A', 'inactive'), area('b', 'Area B', 'active'), area(AREA, 'Ours', 'inactive')] },
    async (calls) => {
      await assert.rejects(createHueOutput({ config }).open(), (e) => {
        assert.ok(e instanceof UserError);
        assert.equal(e.message, 'Another entertainment area on this bridge ("Area B") is streaming from another app, ' +
          'and a bridge streams one area at a time. Stop it there and try again.');
        assert.ok(!/clientKey/.test(e.message), 'no pointing at the key');
        return true;
      });
      assert.deepEqual(calls.map(c => c.method), ['GET'], 'never started: no start request, no handshake');
    });
});

test('two other areas streaming: both named', async () => {
  await withBridge({ areas: () => [area('b', 'Area B', 'active'), area('c', 'Area C', 'active'), area(AREA, 'Ours', 'inactive')] }, async () => {
    await assert.rejects(createHueOutput({ config }).open(), /Other entertainment areas on this bridge \("Area B", "Area C"\) are streaming/);
  });
});

test('the configured area itself streaming keeps its own message', async () => {
  await withBridge({ areas: () => [area('b', 'Area B', 'active'), area(AREA, 'Ours', 'active')] }, async () => {
    await assert.rejects(createHueOutput({ config }).open(), /That entertainment area is already streaming/);
  });
});

test('another area starting between the check and the handshake: the timeout names it', async () => {
  let busy = false;
  await withBridge({
    areas: () => [area('b', 'Area B', busy ? 'active' : 'inactive'), area(AREA, 'Ours', 'inactive')],
    start: async () => { busy = true; throw new Error('The DTLS handshake timed out'); },
  }, async (calls) => {
    await assert.rejects(createHueOutput({ config }).open(), (e) => {
      assert.match(e.message, /^Another entertainment area on this bridge \("Area B"\) is streaming/);
      return true;
    });
    // The area is stopped on the bridge either way, so it isn't left waiting.
    assert.ok(calls.some(c => c.method === 'PUT' && c.path.endsWith(`/${AREA}`) && c.body.action === 'stop'));
  });
});

test('a handshake timeout with nothing else streaming still points at clientKey', async () => {
  await withBridge({
    areas: () => [area('b', 'Area B', 'inactive'), area(AREA, 'Ours', 'inactive')],
    start: async () => { throw new Error('The DTLS handshake timed out'); },
  }, async () => {
    await assert.rejects(createHueOutput({ config }).open(), (e) => {
      assert.match(e.message, /^Couldn't open the stream: The DTLS handshake timed out\. If this repeats, check clientKey/);
      return true;
    });
  });
});

test('nothing else streaming: it starts', async () => {
  await withBridge({ areas: () => [area('b', 'Area B', 'inactive'), area(AREA, 'Ours', 'inactive')] }, async (calls) => {
    await createHueOutput({ config }).open();
    assert.deepEqual(calls.map(c => c.method), ['GET', 'START']);
  });
});

test('an area ID the bridge doesn\'t have is still named as such', async () => {
  await withBridge({ areas: () => [area('b', 'Area B', 'inactive')] }, async () => {
    await assert.rejects(createHueOutput({ config }).open(), /The bridge has no entertainment area with ID area-under-test/);
  });
});

// Ending on black: with `lightsOff`, the lights are turned off too.

const idle = () => [{ ...area(AREA, 'Ours', 'inactive'), id_v1: '/groups/200' }];
const lit = { 'light-1': { x: 0.5, y: 0.4, brightness: 1 } };
const black = { 'light-1': { x: 0.5, y: 0.4, brightness: 0 } };
const steps = calls => calls.map(c => (c.method === 'FRAME' ? (c.dark ? 'dark' : 'lit') : (c.path && c.path.endsWith('/action') ? 'off' : c.method)));

test('closing with lightsOff: off while the stream holds black, then closed, then off again', async () => {
  await withBridge({ areas: idle }, async (calls) => {
    const out = createHueOutput({ config, lightsOff: true });
    await out.open();
    out.send(lit);
    out.send(black);
    await out.close();
    assert.deepEqual(steps(calls), ['GET', 'START', 'lit', 'dark', 'off', 'STOP', 'off']);
    const off = calls.find(c => c.path && c.path.endsWith('/action'));
    assert.deepEqual([off.method, off.path, off.body], ['PUT', '/api/test-application-key/groups/200/action', { on: false }]);
    assert.equal(out.leftDark, true);
  });
});

test('closing part way through a lit look still goes to black before the stream closes', async () => {
  await withBridge({ areas: idle }, async (calls) => {
    const out = createHueOutput({ config, lightsOff: true });
    await out.open();
    out.send(lit);
    await out.close();
    assert.deepEqual(steps(calls), ['GET', 'START', 'lit', ...Array(10).fill('dark'), 'off', 'STOP', 'off']);
  });
});

test('without lightsOff, closing only ends the stream, and the output says the lights went back', async () => {
  await withBridge({ areas: idle }, async (calls) => {
    const out = createHueOutput({ config });
    await out.open();
    out.send(black);
    await out.close();
    assert.deepEqual(steps(calls), ['GET', 'START', 'dark', 'STOP']);
    assert.equal(out.leftDark, false);
  });
});

test('if turning off fails, the stream still closes and one plain line says so', async () => {
  const realWarn = console.warn;
  for (const [off, why] of [[() => [{ error: { description: 'not allowed' } }], 'not allowed'], [() => { throw new Error('no route'); }, 'no route']]) {
    const warned = [];
    console.warn = l => warned.push(l);
    try {
      await withBridge({ areas: idle, off }, async (calls) => {
        const out = createHueOutput({ config, lightsOff: true });
        await out.open();
        out.send(black);
        await out.close();
        assert.ok(steps(calls).includes('STOP'));
        assert.equal(out.leftDark, false);
      });
    } finally { console.warn = realWarn; }
    assert.deepEqual(warned, [`Couldn't turn the lights off (${why}), so they may be back as they were before.`]);
  }
});

test('one lost off command is enough to recover from: the second lands', async () => {
  let n = 0;
  await withBridge({ areas: idle, off: () => { if (n++ === 0) throw new Error('lost'); return [{ success: {} }]; } }, async () => {
    const out = createHueOutput({ config, lightsOff: true });
    await out.open();
    out.send(black);
    await out.close();
    assert.equal(out.leftDark, true);
  });
});
