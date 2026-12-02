const assert = require('node:assert/strict');
const { randomInt } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { Client } = require('ntp-time');
const createPlugin = require('../index.js');

test('NTP reply carries the fresh SignalK GPS time and reference identifier', async t => {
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
    maxTimeDelta: 60
  });
  const socket = plugin.server.socket;
  const bindError = once(socket, 'error').then(([err]) => { throw err; });
  try {
    socket.address();
  } catch {
    await Promise.race([once(socket, 'listening'), bindError]);
  }
  const { port } = plugin.server.address();

  const gpsTime = '2030-06-15T12:00:00.000Z';
  receiveDatetime({ value: gpsTime, timestamp: gpsTime, $source: 'gps.nmea0183' });

  const reply = await new Client('127.0.0.1', port, { timeout: 2000 }).syncTime();
  assert.ok(Math.abs(reply.time.getTime() - Date.parse(gpsTime)) <= 3000,
    `Expected GPS time near ${gpsTime}, got ${reply.time.toISOString()}`);
  assert.equal(reply.transmitTimestamp, reply.receiveTimestamp);
  assert.equal(reply.stratum, 1);
  assert.equal(reply.referenceIdentifier.toString('ascii'), 'GPS\0');
  assert.equal(reply.leapIndicator, 0);
});
