const assert = require('node:assert/strict');
const { randomInt } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { Client } = require('ntp-time');
const createPlugin = require('../index.js');

const NTP_DELTA = 2208988800;
const signalKTime = '2030-06-15T12:00:00.000Z';
const fractionalSignalKTime = '2030-06-15T12:00:00.500Z';
const gpsSource = 'gps.nmea0183';
const maxTimeDelta = 60;

async function startPlugin(t) {
  let receiveDatetime;
  const noop = () => {};
  const plugin = createPlugin({
    debug: noop,
    error: noop,
    setPluginError: noop,
    setPluginStatus: noop,
    streambundle: {
      getSelfBus(path) {
        assert.equal(path, 'navigation.datetime');
        return {
          forEach(callback) {
            receiveDatetime = callback;
            return noop;
          }
        };
      }
    }
  });

  t.after(() => plugin.stop());
  plugin.start({
    port: randomInt(49152, 65536),
    sourcePath: 'navigation.datetime',
    maxTimeDelta
  });
  const socket = plugin.server.socket;
  const bindError = once(socket, 'error').then(([err]) => { throw err; });
  try {
    socket.address();
  } catch {
    await Promise.race([once(socket, 'listening'), bindError]);
  }
  const { port } = plugin.server.address();
  return {
    plugin,
    receiveDatetime,
    query: () => new Client('127.0.0.1', port, { timeout: 2000 }).syncTime()
  };
}

function unixMs(ntpSeconds) {
  return (ntpSeconds - NTP_DELTA) * 1000;
}

function assertTimeNear(reply, expectedTime, toleranceMs = 3000) {
  assert.ok(Math.abs(reply.time.getTime() - expectedTime) <= toleranceMs,
    `Expected time near ${new Date(expectedTime).toISOString()}, got ${reply.time.toISOString()}`);
  assert.equal(reply.transmitTimestamp, reply.receiveTimestamp);
  assert.ok(reply.referenceTimestamp <= reply.transmitTimestamp,
    `referenceTimestamp ${reply.referenceTimestamp} is later than transmitTimestamp ${reply.transmitTimestamp}`);
}

function assertSignalKTime(reply, expectedTime, toleranceMs = 3000) {
  assertTimeNear(reply, expectedTime, toleranceMs);
  assert.ok(Math.abs(unixMs(reply.referenceTimestamp) - expectedTime) <= toleranceMs,
    `Expected reference time near ${new Date(expectedTime).toISOString()}, got ${new Date(unixMs(reply.referenceTimestamp)).toISOString()}`);
}

function assertLocalClock(reply, expectedTime = Date.now(), toleranceMs = 250) {
  assertTimeNear(reply, expectedTime, toleranceMs);
  assert.equal(reply.stratum, 2);
  assert.deepEqual(reply.referenceIdentifier, Buffer.alloc(4));
  assert.equal(reply.referenceTimestamp, reply.transmitTimestamp);
}

test('NTP reply carries the fresh SignalK GPS time and reference identifier', async t => {
  const { receiveDatetime, query } = await startPlugin(t);
  receiveDatetime({ value: signalKTime, timestamp: signalKTime, $source: gpsSource });

  const reply = await query();
  assertSignalKTime(reply, Date.parse(signalKTime));
  assert.equal(reply.stratum, 1);
  assert.equal(reply.referenceIdentifier.toString('ascii'), 'GPS\0');
  assert.equal(reply.leapIndicator, 0);
});

test('NTP reply preserves a fractional SignalK GPS timestamp', async t => {
  const { receiveDatetime, query } = await startPlugin(t);
  receiveDatetime({ value: fractionalSignalKTime, $source: gpsSource });

  const reply = await query();
  assertSignalKTime(reply, Date.parse(fractionalSignalKTime), 100);
  assert.equal(reply.stratum, 1);
  assert.equal(reply.referenceIdentifier.toString('ascii'), 'GPS\0');
});

test('NTP reply uses the local clock before receiving a SignalK sample', async t => {
  const { query } = await startPlugin(t);
  assertLocalClock(await query());
});

test('NTP reply keeps the fractional second of the local clock', async t => {
  const { query } = await startPlugin(t);
  const fixedNow = Date.parse('2030-06-15T12:00:00.500Z');
  t.mock.method(Date, 'now', () => fixedNow);

  const reply = await query();
  assertLocalClock(reply, fixedNow, 5);
});

test('NTP reply uses the local clock when the GPS sample is stale', async t => {
  const { plugin, receiveDatetime, query } = await startPlugin(t);
  receiveDatetime({ value: signalKTime, $source: gpsSource });
  plugin.datetime.timestamp = new Date(Date.now() - 2 * maxTimeDelta * 1000).toISOString();

  assertLocalClock(await query());
});

test('NTP reply uses the local clock when the host clock stepped backwards', async t => {
  const { plugin, receiveDatetime, query } = await startPlugin(t);
  receiveDatetime({ value: signalKTime, $source: gpsSource });
  plugin.datetime.timestamp = new Date(Date.now() + 60_000).toISOString();

  assertLocalClock(await query());
});

test('NTP reply uses the local clock when a fresh GPS sample has an invalid date', async t => {
  const { receiveDatetime, query } = await startPlugin(t);
  receiveDatetime({ value: 'not-a-date', $source: gpsSource });

  assertLocalClock(await query());
});

test('NTP reply carries fresh non-GPS SignalK time at stratum 2', async t => {
  const { receiveDatetime, query } = await startPlugin(t);
  receiveDatetime({ value: signalKTime, $source: 'clock.system' });

  const reply = await query();
  assertSignalKTime(reply, Date.parse(signalKTime));
  assert.equal(reply.stratum, 2);
  assert.deepEqual(reply.referenceIdentifier, Buffer.alloc(4));
});
