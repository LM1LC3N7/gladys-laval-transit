// -----------------------------------------------------------------------------
// Configuration: defaults, type coercion, watch-list mini-syntax.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONFIG,
  departuresSource,
  linesEnabled,
  estimatedDailyRequests,
  gladysPollFrequency,
  hasApiKey,
  hasRealtime,
  normalizeConfig,
  parseSimpleEntry,
  parseStopEntry,
  stopPlatformId,
} from '../src/config.js';

test('an empty configuration gets the defaults and watches nothing', () => {
  const config = normalizeConfig();
  assert.equal(config.departures_poll_frequency, 30);
  assert.equal(config.departures_poll_frequency, DEFAULT_CONFIG.departures_poll_frequency);
  // Laval speaks French.
  assert.equal(config.language, 'fr');
  // The STL has no docked bike share, nor metro line of its own.
  assert.deepEqual(config.watched, { stops: [], bikeStations: [], lines: false });
  assert.equal(hasApiKey(config), false);
  // The Umo feed is open: real time without any key.
  assert.equal(hasRealtime(config), true);
  assert.equal(departuresSource(config), 'realtime');
  assert.equal(linesEnabled(config), false);
  assert.equal(config.nearby_stops, 3);
  assert.equal(config.nearby_bike_stations, 0);
});

test('the stop syntax: code, route filter, custom name', () => {
  assert.deepEqual(parseStopEntry('46417'), { id: '46417', routes: [], name: null });
  // Never padded: STL codes have five digits.
  assert.deepEqual(parseStopEntry('477@61'), { id: '477', routes: ['61'], name: null });
  // A code the table does not know is kept as typed (reported unknown later).
  assert.deepEqual(parseStopEntry('99999'), { id: '99999', routes: [], name: null });
  assert.deepEqual(parseStopEntry(' 47012 @ 070 | 58 : Bus to work '), {
    id: '47012',
    // "070" is the 70: leading zeros are dropped.
    routes: ['70', '58'],
    name: 'Bus to work',
  });
  // The name may hold an '@': the name is cut first.
  assert.deepEqual(parseStopEntry('47012:Me@home'), {
    id: '47012',
    routes: [],
    name: 'Me@home',
  });
  assert.equal(parseStopEntry('@24'), null);
  assert.deepEqual(parseSimpleEntry('42:Home'), { id: '42', name: 'Home' });
  assert.equal(parseSimpleEntry(' :x'), null);
});

test('lists accept commas, semicolons and new lines, and drop duplicates', () => {
  const config = normalizeConfig({
    stops: '47012;46417@12\n41241, 46417@12; 47012',
    bike_stations: '1, 2',
  });
  assert.deepEqual(config.watched.stops.map(stopPlatformId), ['47012', '46417@12', '41241']);
  // No docked bike share at the STL: the field is ignored.
  assert.deepEqual(config.watched.bikeStations, []);
});

test('numbers, booleans and the language are coerced and bounded', () => {
  const config = normalizeConfig({
    departures_poll_frequency: '5',
    bike_poll_frequency: 99999,
    max_departures: '9',
    watch_lines: 'false',
    language: 'de',
    api_key: '  key  ',
  });
  assert.equal(config.departures_poll_frequency, 30);

  assert.equal(config.bike_poll_frequency, 3600);
  assert.equal(config.max_departures, 5);
  assert.equal(config.watched.lines, false);
  assert.equal(config.language, 'fr');
  assert.equal(config.api_key, 'key');
});

test('poll frequencies map onto the values the Gladys scheduler accepts', () => {
  assert.equal(gladysPollFrequency(30), 30_000);
  assert.equal(gladysPollFrequency(60), 60_000);
  assert.equal(gladysPollFrequency(300), 60_000);
});

test('the daily request estimate counts only what a key pays for', () => {
  // The Umo feed is open: no key, no quota to count against.
  assert.equal(estimatedDailyRequests(normalizeConfig({ stops: '1, 2, 3' })), 0);
  assert.equal(estimatedDailyRequests(normalizeConfig({ api_key: 'k', stops: '1' })), 0);
});

test('the departures source: the open real-time feed, keyed or not', () => {
  assert.equal(departuresSource(normalizeConfig({ schedule_without_key: false })), 'realtime');
  assert.equal(linesEnabled(normalizeConfig({ watch_lines: false })), false);
});

test('the suggestion counts are bounded, 0 turning them off', () => {
  const config = normalizeConfig({ nearby_stops: '0', nearby_bike_stations: 99 });
  assert.equal(config.nearby_stops, 0);
  // No bike share: nothing to suggest, whatever the field says.
  assert.equal(config.nearby_bike_stations, 0);
  assert.equal(normalizeConfig({ nearby_stops: 'x' }).nearby_stops, 3);
});
