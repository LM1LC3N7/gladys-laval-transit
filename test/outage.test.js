// -----------------------------------------------------------------------------
// What the devices show when the feeds go wrong: an alerts feed that cannot be
// told from "no alert" (empty, no header, stale) is never "Normal", and a
// source that keeps failing leaves "Unknown" / 999 on screen, not the last
// values (review r1, I1 and I2).
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { SAINT_EUSEBE, umoError, umoPredictions, umoRoute } from './helpers/fixtures.js';
import { normalizeConfig } from '../src/config.js';
import { pollDevice } from '../src/devices/index.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { clearStateCache } from '../src/devices/stateCache.js';
import { clearReadings } from '../src/devices/readings.js';
import {
  clearOutages,
  OUTAGE_AFTER_FAILURES,
  OUTAGE_AFTER_MS,
  recordReadFailure,
  recordReadSuccess,
  setOutageListener,
} from '../src/devices/outage.js';
import { NO_DATA_SUMMARY, NO_DEPARTURE_MINUTES } from '../src/devices/stop.js';
import { clearSceneMemory } from '../src/scenes/triggers.js';
import { clearRealtimeCache } from '../src/api/realtime.js';
import { clearPauses } from '../src/api/http.js';
import { describeStatus } from '../src/status.js';

const FEED = 'publicXMLFeed';
const STOP_ID = 'transit-stop:47012';
const OTHER_ID = 'transit-stop:46417';

const config = normalizeConfig({ stops: '47012, 46417', language: 'fr', max_departures: 2 });

function createdGladys() {
  const gladys = createFakeGladys();
  gladys.devices = [
    {
      external_id: STOP_ID,
      name: 'Bus stop',
      params: [
        { name: 'stop_code', value: '47012' },
        { name: 'routes', value: '' },
      ],
    },
    {
      external_id: OTHER_ID,
      name: 'Other stop',
      params: [
        { name: 'stop_code', value: '46417' },
        { name: 'routes', value: '' },
      ],
    },
  ];
  return gladys;
}

const lastText = (gladys, feature) =>
  gladys.published.filter((entry) => entry.featureExternalId === feature).at(-1)?.text;
const lastState = (gladys, feature) =>
  gladys.published.filter((entry) => entry.featureExternalId === feature).at(-1)?.state;

/** Poll a device as if its interval had elapsed, its last read forgotten. */
async function poll(gladys, externalId) {
  clearPollSchedule();
  clearRealtimeCache();
  return pollDevice(gladys, { external_id: externalId }, config).then(
    () => 'ok',
    (err) => err,
  );
}

const boards = () =>
  umoRoute({
    47012: umoPredictions(Date.now(), [{ route: '70', minutes: 2.1, trip: 'T1' }], {
      messages: [{ route: '70', text: 'Détour sur des Laurentides' }],
    }),
    46417: umoPredictions(Date.now(), [{ route: '12', minutes: 6 }], { stop: SAINT_EUSEBE }),
  });

beforeEach(() => {
  clearPollSchedule();
  clearStateCache();
  clearReadings();
  clearSceneMemory();
  clearRealtimeCache();
  clearOutages();
  setOutageListener(null);
});
afterEach(() => {
  restoreFetch();
  setOutageListener(null);
});

// --- I2: a source that keeps failing -------------------------------------------

test('an outage starts at the third failure in a row, or 5 minutes after the first', () => {
  assert.equal(OUTAGE_AFTER_FAILURES, 3);
  assert.deepEqual(recordReadFailure('a', null, 0), { entered: false, inOutage: false });
  assert.deepEqual(recordReadFailure('a', null, 1), { entered: false, inOutage: false });
  assert.deepEqual(recordReadFailure('a', null, 2), { entered: true, inOutage: true });
  assert.deepEqual(recordReadFailure('a', null, 3), { entered: false, inOutage: true });

  recordReadFailure('b', null, 0);
  assert.equal(recordReadFailure('b', null, OUTAGE_AFTER_MS - 1).entered, false);
  recordReadSuccess('b');
  recordReadFailure('b', null, OUTAGE_AFTER_MS);
  // A success in between starts the count again.
  assert.equal(recordReadFailure('b', null, OUTAGE_AFTER_MS + 1).inOutage, false);

  recordReadFailure('c', null, 0);
  assert.equal(recordReadFailure('c', null, OUTAGE_AFTER_MS).entered, true);
});

test('two failures five minutes apart are an outage on their own (review r1, m6)', () => {
  assert.equal(OUTAGE_AFTER_MS, 5 * 60_000);
  recordReadFailure('d', null, 1_000);
  assert.equal(recordReadFailure('d', null, 1_000 + 4 * 60_000).inOutage, false);
  recordReadSuccess('d');
  recordReadFailure('e', null, 1_000);
  assert.deepEqual(recordReadFailure('e', null, 1_000 + 5 * 60_000), {
    entered: true,
    inOutage: true,
  });
});

test('a stop whose feed keeps failing shows 999, no route, "no data", messages unknown, then recovers', async () => {
  const gladys = createdGladys();
  let reports = 0;
  setOutageListener(() => {
    reports += 1;
  });
  stubFetch({ [FEED]: boards() });
  assert.equal(await poll(gladys, STOP_ID), 'ok');
  assert.equal(await poll(gladys, OTHER_ID), 'ok');
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), 2);
  assert.equal(lastText(gladys, `${STOP_ID}:departure_1_route`), '70');
  assert.equal(lastText(gladys, `${STOP_ID}:messages`), '70 : Détour sur des Laurentides');

  restoreFetch();
  const calls = stubFetch({ [FEED]: { status: 503, body: 'down' } });
  // Two failures: the last values stand (one timeout must not blank a board).
  await poll(gladys, STOP_ID);
  await poll(gladys, STOP_ID);
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), 2);
  assert.equal(reports, 0);
  // The third: unknown everywhere, and the status line told.
  const err = await poll(gladys, STOP_ID);
  assert.ok(err instanceof Error);
  assert.equal(calls.length, 1, 'the paused source is not asked again');
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), NO_DEPARTURE_MINUTES);
  assert.equal(lastState(gladys, `${STOP_ID}:departure_2`), NO_DEPARTURE_MINUTES);
  assert.equal(lastText(gladys, `${STOP_ID}:departure_1_route`), '');
  assert.equal(lastText(gladys, `${STOP_ID}:departures`), NO_DATA_SUMMARY.fr);
  // Never "no message": unknown.
  assert.equal(
    lastText(gladys, `${STOP_ID}:messages`),
    'Messages de service inconnus pour l’instant',
  );
  assert.equal(reports, 1);
  const published = gladys.published.length;
  await poll(gladys, STOP_ID);
  assert.equal(gladys.published.length, published, 'the unknown states are published once');

  // The status line names it; one created device still reads: "connected".
  const status = describeStatus(gladys, config);
  assert.equal(status.connected, true, 'the other stop still reads');
  assert.match(status.message.fr, /prochain essai/);
  assert.match(status.message.fr, /1 appareil/);

  // Back: real values again, and the status line told.
  restoreFetch();
  stubFetch({ [FEED]: boards() });
  clearPauses();
  assert.equal(await poll(gladys, STOP_ID), 'ok');
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), 2);
  assert.equal(lastText(gladys, `${STOP_ID}:messages`), '70 : Détour sur des Laurentides');
  assert.equal(reports, 2);
  assert.doesNotMatch(describeStatus(gladys, config).message.fr, /prochain essai/);
});

test('every created device in outage: the integration is not "connected"', async () => {
  const gladys = createdGladys();
  stubFetch({ [FEED]: { status: 503, body: 'down' } });
  for (let i = 0; i < OUTAGE_AFTER_FAILURES; i += 1) {
    await poll(gladys, STOP_ID);
    await poll(gladys, OTHER_ID);
  }
  const status = describeStatus(gladys, config);
  assert.equal(status.connected, false);
  assert.match(status.message.en, /Every device shows/);
  assert.doesNotMatch(`${status.message.en} ${status.message.fr}`, /\bSTL\b/);
});

test('the feed withdrawn (an <Error> for the agency) is an outage, never old values', async () => {
  const gladys = createdGladys();
  stubFetch({ [FEED]: boards() });
  await poll(gladys, STOP_ID);
  restoreFetch();
  const calls = stubFetch({ [FEED]: umoError('Agency parameter "a=stl" is not valid.') });
  for (let i = 0; i < OUTAGE_AFTER_FAILURES; i += 1) await poll(gladys, STOP_ID);
  // Not a pause: every refresh asks again, to see the feed come back.
  assert.equal(calls.length, OUTAGE_AFTER_FAILURES);
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), NO_DEPARTURE_MINUTES);
  assert.equal(lastText(gladys, `${STOP_ID}:departures`), NO_DATA_SUMMARY.fr);
  const status = describeStatus(gladys, config);
  assert.match(status.message.fr, /retiré/);
  assert.doesNotMatch(`${status.message.en} ${status.message.fr}`, /\bSTL\b/);
});
