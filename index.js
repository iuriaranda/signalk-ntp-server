const NTPServer = require('ntp-time').Server;

module.exports = function (app) {
  var plugin = {};

  plugin.id = 'signalk-ntp-server';
  plugin.name = 'NTP Server';
  plugin.description = 'Starts an NTP server that serves the current time based on the SignalK datetime value at the specified path. If the data in the specified SignalK path is considered stale, the current server time is provided instead.';

  plugin.schema = {
    title: 'SignalK NTP server',
    type: 'object',
    required: ["port", "sourcePath", "maxTimeDelta"],
    description: `You can configure the server port number, the SignalK path to source the current time from and the maximum amount of time to consider the SignalK data as fresh.`,
    properties: {
      port: {
        type: 'number',
        title: 'Port',
        default: 123
      },
      sourcePath: {
        type: 'string',
        title: 'Path to the SignalK datetime source',
        default: 'navigation.datetime'
      },
      maxTimeDelta: {
        type: 'number',
        title: 'Maximum amount of time to consider the SignalK data in `sourcePath` as fresh (in seconds)',
        default: 60 * 60
      }
    }
  };

  // Functions to call when the plugin stops
  plugin.onStop = [];

  plugin.start = function (options, restartPlugin) {
    app.debug('Plugin starting');

    plugin.server = new NTPServer();
    plugin.datetime = null;

    plugin.server.handle((message, response) => {
      const now = Date.now();
      const datetime = plugin.datetime;
      const lastUpdated = new Date(datetime?.timestamp).getTime();
      const delta = now - lastUpdated;
      const sourceTime = new Date(datetime?.value ?? NaN).getTime();

      if (Number.isFinite(sourceTime) && delta >= 0 && delta <= 1000 * options.maxTimeDelta) {
        const isGps = /gps/.test(datetime['$source']);
        message.transmitTimestamp = (sourceTime + delta) / 1000;
        message.referenceTimestamp = sourceTime / 1000;
        message.stratum = isGps ? 1 : 2;
        message.referenceIdentifier = isGps ? Buffer.from('GPS\0').readUInt32BE(0) : 0;
      } else {
        if (!datetime) {
          app.debug('No navigation.datetime value available for NTP server. Sending current time.');
        } else if (!Number.isFinite(sourceTime)) {
          app.debug('navigation.datetime is invalid. Sending current time.');
        } else if (delta < 0) {
          app.debug('Host clock stepped backwards relative to last update. Sending current time.');
        } else {
          app.debug('navigation.datetime is outdated. Sending current time.');
        }
        message.transmitTimestamp = now / 1000;
        message.referenceTimestamp = message.transmitTimestamp;
        message.stratum = 2;
        message.referenceIdentifier = 0;
      }
      message.receiveTimestamp = message.transmitTimestamp;

      // Disregard leap seconds
      message.leapIndicator = 0;

      app.debug("NTP reply", message);
      response(message);
    });

    plugin.server.listen(options.port, err => {
      if (err) {
        app.error(`Error starting NTP server: ${err}`);
        app.setPluginError(`Error starting NTP server: ${err}`);
        return;
      }

      app.setPluginStatus(`NTP server listening on port ${options.port}`);
    });

    plugin.onStop.push(() => {
      plugin.server.socket.close();
      plugin.server = null;
    });

    plugin.onStop.push(app.streambundle.getSelfBus(options.sourcePath).forEach(datetime => {
      plugin.datetime = datetime;
      // Take the current time as reference of the last update
      plugin.datetime.timestamp = new Date().toISOString();
    }));
  };

  plugin.stop = function () {
    plugin.onStop.forEach(f => f());
    plugin.onStop = [];

    app.debug('Plugin stopped');
  };

  return plugin;
};
