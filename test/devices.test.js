// -----------------------------------------------------------------------------
// Devices: discovery payloads, polling, publication, manifest actions.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { SAINT_EUSEBE, stopTimesPayload, umoPredictions, umoRoute } from './helpers/fixtures.js';
import { GLADYS_POLL_FREQUENCIES_MS, normalizeConfig } from '../src/config.js';
import {
  ACTIONS,
  buildBlueprints,
  buildDiscoveredDevices,
  findSelectedBlueprint,
  DeviceSelectionError,
  pollDevice,
  refreshDeviceNow,
} from '../src/devices/index.js';
import { MAX_MESSAGES_TEXT, NO_DEPARTURE_MINUTES } from '../src/devices/stop.js';
import { createBikeStationBlueprint } from '../src/devices/bikeStation.js';
import { assertCoreDevice } from './helpers/coreFeature.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { clearStateCache } from '../src/devices/stateCache.js';
import { clearPublishReports } from '../src/devices/publish.js';
import { clearReadings } from '../src/devices/readings.js';
import { clearSceneMemory } from '../src/scenes/triggers.js';
import { clearRealtimeCache } from '../src/api/realtime.js';
import { clearTransitousCache } from '../src/api/transitous.js';
import { clearSuggestions } from '../src/devices/suggestions.js';

// No key: the Umo feed is open.
const config = normalizeConfig({
  stops: '47012, 46417@12:Bus to work',
  max_departures: 2,
  language: 'fr',
});

/** The Umo answers: the 70 in 3 min at Terminus Cartier, the 12 in 4 min at Saint-Eusèbe (6 s more: the read comes a few ms later). */
function boards(now = Date.now(), cartier = {}) {
  return {
    47012: umoPredictions(now, [{ route: '70', minutes: 3.1, trip: 'T1' }], cartier),
    46417: umoPredictions(now, [{ route: '12', minutes: 4.1, trip: 'V1' }], { stop: SAINT_EUSEBE }),
  };
}

function routes(extra = {}) {
  return {
    publicXMLFeed: umoRoute(boards()),
    '/v5/stoptimes': stopTimesPayload(Date.now(), [{ minutes: 5 }]),
    ...extra,
  };
}

beforeEach(() => {
  clearPollSchedule();
  clearStateCache();
  clearPublishReports();
  clearReadings();
  clearSceneMemory();
  clearRealtimeCache();
  clearTransitousCache();
  clearSuggestions();
});
afterEach(() => restoreFetch());

test('one device per watched stop, no line nor bike device at the STL', () => {
  const gladys = createFakeGladys();
  const devices = buildDiscoveredDevices(
    gladys,
    normalizeConfig({ ...config, bike_stations: '1' }),
  );
  assert.deepEqual(
    devices.map((device) => device.name),
    ['Laval – Terminus Cartier Quai: 10', 'Bus to work'],
  );
  assert.deepEqual(
    devices.map((device) => device.external_id),
    ['transit-stop:47012', 'transit-stop:46417@12'],
  );
});

test('every discovery payload is one the core accepts', () => {
  const gladys = createFakeGladys();
  for (const device of buildDiscoveredDevices(gladys, config)) {
    assert.ok(GLADYS_POLL_FREQUENCIES_MS.includes(device.poll_frequency), device.name);
    assert.equal(device.should_poll, true, `${device.name} must be scheduled by the core`);
    const ids = new Set();
    for (const feature of device.features) {
      // t_device_feature.min / max are NOT NULL in the core.
      assert.equal(typeof feature.min, 'number', `${feature.name} needs a min`);
      assert.equal(typeof feature.max, 'number', `${feature.name} needs a max`);
      assert.equal(feature.read_only, true);
      assert.ok(!ids.has(feature.external_id), `duplicate feature ${feature.external_id}`);
      ids.add(feature.external_id);
    }
  }
  // 2 departures x (minutes + route) + summary + service messages.
  assert.equal(buildDiscoveredDevices(gladys, config)[1].features.length, 6);
});

test('every feature of every device kind has a numeric min and max and the other core fields', () => {
  const gladys = createFakeGladys();
  let features = 0;
  for (const language of ['en', 'fr']) {
    for (let max = 1; max <= 5; max += 1) {
      const cfg = normalizeConfig({ ...config, max_departures: max, language });
      for (const device of buildDiscoveredDevices(gladys, cfg)) {
        features += assertCoreDevice(device, `${device.name} ${max} ${language}`);
      }
    }
    // The bike share is unused at the STL, its code is shared with the sister repositories.
    const bikes = createBikeStationBlueprint({ id: '7', name: 'Station' });
    features += assertCoreDevice(
      bikes.buildDevice(gladys, normalizeConfig({ ...config, language })),
      'bikes',
    );
  }
  // Per language: two stops of 2 x max + 2 features for max = 1..5, and the
  // bike station.
  const bikeFeatures = createBikeStationBlueprint({ id: '7', name: 'Station' }).buildDevice(
    gladys,
    config,
  ).features.length;
  assert.equal(features, 2 * (2 * (4 + 6 + 8 + 10 + 12) + bikeFeatures));
});

test('feature names follow the configured language', () => {
  const gladys = createFakeGladys();
  const [stop] = buildDiscoveredDevices(gladys, normalizeConfig({ ...config, language: 'en' }));
  assert.equal(stop.features[0].name, 'Next departure');
  assert.equal(stop.features.at(-1).name, 'Service messages');
  const [arret] = buildDiscoveredDevices(gladys, config);
  assert.equal(arret.features[0].name, 'Prochain passage');
  assert.equal(arret.features.at(-1).name, 'Messages de service');
});

test('polling a stop publishes the board, the sentinel for missing departures, the messages', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  await pollDevice(gladys, { external_id: 'transit-stop:47012' }, config);

  const byFeature = Object.fromEntries(
    gladys.published.map((state) => [state.featureExternalId, state.state ?? state.text]),
  );
  assert.equal(byFeature['transit-stop:47012:departure_1'], 3);
  assert.equal(byFeature['transit-stop:47012:departure_1_route'], '70');
  assert.equal(byFeature['transit-stop:47012:departure_2'], NO_DEPARTURE_MINUTES);
  assert.equal(byFeature['transit-stop:47012:departure_2_route'], '');
  assert.equal(byFeature['transit-stop:47012:departures'], '70 3 min');
  // A good read without any message: said so.
  assert.equal(byFeature['transit-stop:47012:messages'], 'Aucun message de service');
});

test('the service messages of a stop: its routes, one line, bounded', async () => {
  const many = Array.from({ length: 8 }, (_, index) => ({
    route: index % 2 ? '58' : '70',
    text: `Détour ${index} ${'sur la rue '.repeat(10)}`,
  }));
  stubFetch(
    routes({
      publicXMLFeed: umoRoute(
        boards(Date.now(), {
          messages: [{ route: '70', text: 'Arrêt Cartier/Laurentides non desservi' }],
        }),
      ),
    }),
  );
  const gladys = createFakeGladys();
  await pollDevice(gladys, { external_id: 'transit-stop:47012' }, config);
  const message = gladys.published.find((state) => state.featureExternalId.endsWith(':messages'));
  assert.equal(message.text, '70 : Arrêt Cartier/Laurentides non desservi');

  clearPollSchedule();
  clearRealtimeCache();
  stubFetch(routes({ publicXMLFeed: umoRoute(boards(Date.now(), { messages: many })) }));
  await pollDevice(
    gladys,
    { external_id: 'transit-stop:47012' },
    normalizeConfig({ ...config, language: 'en' }),
  );
  const long = gladys.published
    .filter((state) => state.featureExternalId.endsWith(':messages'))
    .at(-1);
  assert.ok(long.text.length <= MAX_MESSAGES_TEXT, String(long.text.length));
  assert.match(long.text, /^70: Détour 0/);
});

test('the ticks inside the refresh interval do not read the API again', async () => {
  const calls = stubFetch(routes());
  const gladys = createFakeGladys();
  await pollDevice(gladys, { external_id: 'transit-stop:47012' }, config);
  await pollDevice(gladys, { external_id: 'transit-stop:47012' }, config);
  assert.equal(calls.length, 1);

  // A device just created is read right away, whole.
  clearRealtimeCache();
  const before = gladys.published.length;
  await refreshDeviceNow(gladys, { external_id: 'transit-stop:47012' }, config);
  assert.equal(calls.length, 2);
  assert.equal(gladys.published.length - before, 6);
});

test('unchanged values are not published twice', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  await pollDevice(gladys, { external_id: 'transit-stop:46417@12' }, config);
  clearPollSchedule();
  clearRealtimeCache();
  const before = gladys.published.length;
  await pollDevice(gladys, { external_id: 'transit-stop:46417@12' }, config);
  assert.equal(gladys.published.length, before);
});

test('a device removed from the configuration is ignored', async () => {
  const calls = stubFetch({});
  await pollDevice(createFakeGladys(), { external_id: 'transit-stop:00000' }, config);
  assert.equal(calls.length, 0);
});

test('a stop reads the real time, its filter on the route', async () => {
  const calls = stubFetch({
    publicXMLFeed: umoRoute({
      47012: umoPredictions(Date.now(), [
        { route: '70', minutes: 4 },
        { route: '58', minutes: 8 },
      ]),
    }),
  });
  const gladys = createFakeGladys();
  const platform = normalizeConfig({ stops: '47012@70' });
  const [blueprint] = buildBlueprints(gladys, platform);
  assert.equal(blueprint.pollIntervalMs(platform), 30_000);
  const { departures: board } = await blueprint.read(platform);
  // The 58 calls at the same platform: the filter keeps the 70 only.
  assert.deepEqual(
    board.map((departure) => [departure.route, departure.realtime]),
    [['70', true]],
  );
  assert.ok(calls.every((call) => !call.url.includes('/v5/stoptimes')));
});

test('a stop code missing from the stop table says so', async () => {
  const unknown = normalizeConfig({ stops: '99999' });
  const [blueprint] = buildBlueprints(createFakeGladys(), unknown);
  await assert.rejects(blueprint.read(unknown), (err) =>
    /n’est pas dans la liste des arrêts Laval/.test(err.userMessage.fr),
  );
});

test('a widget pointing at nothing gets an explanation', () => {
  const gladys = createFakeGladys();
  assert.throws(
    () => findSelectedBlueprint(gladys, '', config, 'transit-stop'),
    (err) => err instanceof DeviceSelectionError && /Choose a stop/.test(err.userMessage.en),
  );
});

test('an open feed has no key to test: no such button', () => {
  assert.equal(ACTIONS.test_api_key, undefined);
  assert.equal(ACTIONS.search_bike_stations, undefined);
  assert.equal(typeof ACTIONS.search_stops, 'function');
});

test('no line device, even when the lines are asked for', () => {
  const blueprints = buildBlueprints(
    createFakeGladys(),
    normalizeConfig({ watch_lines: true, stops: '47012' }),
  );
  assert.deepEqual(
    blueprints.map((blueprint) => blueprint.type),
    ['transit-stop'],
  );
});

test('a created device keeps refreshing once it is neither typed nor suggested', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  const empty = normalizeConfig({});
  gladys.devices = [
    {
      external_id: 'transit-stop:47012@70',
      name: 'Bus to work',
      params: [
        { name: 'stop_code', value: '47012' },
        { name: 'routes', value: '70' },
      ],
    },
  ];
  assert.deepEqual(
    buildDiscoveredDevices(gladys, empty).map((device) => device.external_id),
    ['transit-stop:47012@70'],
  );
  // Not in the configuration, yet read: its board is not empty.
  await pollDevice(gladys, { external_id: 'transit-stop:47012@70' }, empty);
  const first = gladys.published.find((state) => state.featureExternalId.endsWith(':departure_1'));
  assert.equal(first.state, 3);
});

test('the real time needs no key, is read every 30 s, and cannot be turned off', async () => {
  const calls = stubFetch(routes());
  const gladys = createFakeGladys();
  const off = normalizeConfig({ stops: '47012', schedule_without_key: false });
  const [stop] = buildDiscoveredDevices(gladys, off);
  assert.equal(stop.poll_frequency, 30_000);
  const [blueprint] = buildBlueprints(gladys, off);
  assert.equal(blueprint.pollIntervalMs(off), 30_000);
  const { departures: board } = await blueprint.read(off);
  assert.equal(board[0].route, '70');
  assert.equal(board[0].realtime, true);
  // Transitous is not asked for the board.
  assert.ok(calls.every((call) => !call.url.includes('/v5/stoptimes')));
});

test('search_stops lists the codes with the directions of their routes', async () => {
  stubFetch({ '/v5/stoptimes': stopTimesPayload(Date.now(), [{ minutes: 3 }]) });
  const message = await ACTIONS.search_stops(createFakeGladys(), {
    fields: { query: 'terminus cartier quai 10' },
    config,
  });
  assert.match(message.fr, /^Collez un code dans « Arrêts »/);
  assert.match(message.fr, /47012 — Terminus Cartier Quai: 10 \(70 → Métro Montmorency\)/);
});

test('search_stops still lists the stops when Transitous does not answer', async () => {
  stubFetch({ '/v5/stoptimes': { status: 503, body: '' } });
  const message = await ACTIONS.search_stops(createFakeGladys(), {
    fields: { query: '47012' },
    config,
  });
  assert.match(message.en, /^47012 — Terminus Cartier Quai: 10$/m);
  const none = await ACTIONS.search_stops(createFakeGladys(), {
    fields: { query: 'zzzz qqqq' },
    config,
  });
  assert.match(none.en, /No Laval stop matches/);
});
