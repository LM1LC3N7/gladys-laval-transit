// -----------------------------------------------------------------------------
// The STL real time: the Umo predictions read stop by stop, their cache, the
// spacing of the requests (one every 10 s at most for the whole integration,
// the Umo terms), the errors the feed answers in a 200, the service messages.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeConfig } from '../src/config.js';
import {
  clearRealtimeCache,
  departuresFromFeed,
  fetchDepartures,
  getStopFeed,
  realtimeErrorFor,
  RealtimeApiError,
  redact,
  stopMessages,
} from '../src/api/realtime.js';
import {
  pausedFor,
  setHttpClock,
  setSpacingScale,
  SpacingStoppedError,
  spacingDelay,
  stopSpacing,
} from '../src/api/http.js';
import {
  cleanText,
  headsignOfTitle,
  MAX_MESSAGE_LENGTH,
  NETWORK,
  parseUmoPredictions,
  routeOfTag,
  stableId,
  UmoFeedError,
} from '../src/network.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import {
  CARTIER,
  SAINT_EUSEBE,
  SAINT_HUBERT,
  umoError,
  umoPredictions,
  umoRoute,
} from './helpers/fixtures.js';

const { name, version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const NOW_MS = 1_796_868_000_000;
const NOW = NOW_MS / 1000;

// Terminus Cartier with every route, Terminus Cartier for the 70 only, and
// Saint-Hubert / Saint-Eusèbe. No key: the feed is open.
const config = normalizeConfig({ stops: '47012, 47012@70, 46417' });

/** A monotonic clock that moves 1 ms at each reading, and by hand. */
function movingClock(start = 1_000_000) {
  const clock = { mono: start };
  setHttpClock({
    monotonic: () => {
      clock.mono += 1;
      return clock.mono;
    },
    now: () => NOW_MS,
  });
  return clock;
}

const cartierBoard = () =>
  umoPredictions(NOW_MS, [
    { route: '70', minutes: 10, trip: 'late' },
    { route: '58', minutes: 2, trip: 'soon' },
  ]);

beforeEach(() => clearRealtimeCache());
afterEach(() => {
  restoreFetch();
  setHttpClock();
});

// --- Reading the XML -----------------------------------------------------------

test('the Umo predictions become stop time updates, the route and the destination named', () => {
  const feed = parseUmoPredictions(cartierBoard());
  assert.deepEqual(
    feed.stopTimes.map((stopTime) => [
      stopTime.stopId,
      stopTime.routeId,
      stopTime.tripId,
      stopTime.headsign,
      stopTime.departure.time,
    ]),
    [
      ['CP47012', '70O', 'late', 'Métro Montmorency', NOW + 600],
      ['CP47012', '58E', 'soon', 'Saint-Vincent-De-Paul', NOW + 120],
    ],
  );
  assert.deepEqual(feed.messages, []);
});

test('a route without a coming vehicle is an empty board, not an error', () => {
  const feed = parseUmoPredictions(umoPredictions(NOW_MS, [], { emptyRoutes: ['70', '58'] }));
  assert.deepEqual(feed.stopTimes, []);
});

test('an <Error> is never an empty board: refused, the retry flag kept', () => {
  assert.throws(
    () => parseUmoPredictions(umoError('Agency parameter "a=stl" is not valid.')),
    (err) => err instanceof UmoFeedError && err.retry === false && /not valid/.test(err.message),
  );
  assert.throws(
    () => parseUmoPredictions(umoError('Server busy, try again later', true)),
    (err) => err instanceof UmoFeedError && err.retry === true,
  );
});

test('an answer without its body, or cut short, is unreadable, never empty', () => {
  for (const text of ['', '<html>Maintenance</html>', cartierBoard().slice(0, 300), 'null']) {
    assert.throws(() => parseUmoPredictions(text), UmoFeedError, JSON.stringify(text));
  }
});

// Review r1, I2: every form of <Error>, and every body without a board, is
// refused; none is ever read as "no departure".
const HEAD =
  '<?xml version="1.0" encoding="utf-8" ?> \n' +
  '<body copyright="All data copyright Societe de transport de Laval 2026.">\n';

test('an <Error> in any form is an error: self-closed, any case, long, unclosed, quoted either way', () => {
  const forms = [
    [`${HEAD}<Error shouldRetry="true"/>\n</body>\n`, true],
    [`${HEAD}<Error shouldRetry="false" />\n</body>\n`, false],
    [`${HEAD}<error shouldRetry="true">Server busy</error>\n</body>\n`, true],
    [`${HEAD}<error shouldRetry="false">Stop 99999 is not valid</error>\n</body>\n`, false],
    [
      `${HEAD}<Error shouldRetry="True">Server busy</Error>\n<predictions routeTag="70O" stopTag="CP47012"/>\n</body>\n`,
      true,
    ],
    [`${HEAD}<ERROR shouldRetry="TRUE">Server busy</ERROR>\n</body>\n`, true],
    [`${HEAD}<Error shouldRetry='true'>Server busy</Error>\n</body>\n`, true],
    [`${HEAD}<Error shouldRetry = "true">${'x'.repeat(2500)}</Error>\n</body>\n`, true],
    [`${HEAD}<Error shouldRetry="false">Stop 99999 is not valid\n</body>\n`, false],
    [`${HEAD}<Error>Agency parameter "a=stl" is not valid.</Error>\n</body>\n`, false],
  ];
  for (const [xml, retry] of forms) {
    assert.throws(
      () => parseUmoPredictions(xml, [CARTIER.tag]),
      (err) => err instanceof UmoFeedError && err.retry === retry && err.message.length <= 200,
      xml.slice(HEAD.length, HEAD.length + 60),
    );
  }
  // An <Error> beside a board still wins: the answer is not trusted.
  assert.throws(
    () => parseUmoPredictions(cartierBoard().replace('</body>', '<Error/></body>')),
    UmoFeedError,
  );
});

test('a body without any <predictions>, or an HTML page, is unreadable (try later), never empty', () => {
  const bodies = [
    `${HEAD}</body>\n`,
    `${HEAD}<foo/>\n</body>\n`,
    `${HEAD}<predictions/>\n</body>\n`,
    '<!DOCTYPE html><html><head><title>Umo</title></head><body>Maintenance</body>',
    `<html>${HEAD}<predictions routeTag="70O" stopTag="CP47012"></predictions></body>`,
  ];
  for (const xml of bodies) {
    assert.throws(
      () => parseUmoPredictions(xml, [CARTIER.tag]),
      (err) => err instanceof UmoFeedError && err.retry === true,
      xml,
    );
  }
});

test('predictions for other stop ids only (a new GTFS period) are refused, not "no departure"', () => {
  const other = umoPredictions(NOW_MS, [{ route: '70', minutes: 3 }], {
    stop: { tag: 'CP99999', name: 'Ailleurs' },
  });
  assert.throws(
    () => parseUmoPredictions(other, [CARTIER.tag]),
    (err) => err instanceof UmoFeedError && err.retry === false && err.otherStop === true,
  );
  // The stop asked for among others: read.
  assert.equal(parseUmoPredictions(cartierBoard(), [CARTIER.tag, 'CP99999']).stopTimes.length, 2);
  // A self-closed <predictions> of the stop is a route without a vehicle.
  const quiet = `${HEAD}<predictions routeTag="70O" routeTitle="70 Métro Montmorency" stopTag="CP47012" dirTitleBecauseNoPredictions="0"/>\n</body>\n`;
  assert.deepEqual(parseUmoPredictions(quiet, [CARTIER.tag]).stopTimes, []);
});

test('the messages kept for one stop are bounded in number', () => {
  const messages = Array.from({ length: 30 }, (_, index) => ({
    route: '70',
    text: `Détour numéro ${index}`,
  }));
  const feed = parseUmoPredictions(
    umoPredictions(NOW_MS, [{ route: '70', minutes: 3 }], { messages }),
  );
  assert.equal(feed.messages.length, 10);
});

test('the bidirectional controls and invisible marks of a feed text are removed', () => {
  assert.equal(cleanText('a\u202Ed'), 'ad');
  assert.equal(cleanText('\u2066Détour\u2069 \u200Fsur\u061C Cartier\uFEFF'), 'Détour sur Cartier');
  const xml = umoPredictions(NOW_MS, [{ route: '70', minutes: 3 }], {
    messages: [{ route: '70', text: 'Détour' }],
  }).replace('text="Détour"', 'text="D&#x202E;étour&#8295;"');
  assert.equal(parseUmoPredictions(xml).messages[0].text, 'Détour');
});

test('a time that is not a whole epoch in ms is not a departure', () => {
  const xml = cartierBoard()
    .replace(/epochTime="\d+"/, 'epochTime=""')
    .replace(/epochTime="\d+"/, 'epochTime="1796868600000.5"');
  assert.deepEqual(parseUmoPredictions(xml).stopTimes, []);
});

test('the messages: unescaped, one line, bounded, one per text with its routes', () => {
  const long = `Détour sur Saint-Martin ${'x'.repeat(600)}`;
  const xml = umoPredictions(NOW_MS, [{ route: '70', minutes: 3 }], {
    messages: [
      { route: '70', text: 'Détour - arrêt Ste-Rose/Arthur-Sauvé non desservi' },
      { route: '58', text: 'Détour - arrêt Ste-Rose/Arthur-Sauvé non desservi' },
      { route: '58', text: 'Travaux : l’arrêt d’Anjou\nest déplacé' },
      { route: '58', text: long },
      { route: '58', text: '   ' },
    ],
  }).replace('est déplacé', '&#10;est&#0; déplacé');
  const { messages } = parseUmoPredictions(xml);
  assert.deepEqual(
    messages.map((message) => [message.routes, message.text.slice(0, 50)]),
    [
      [['70', '58'], 'Détour - arrêt Ste-Rose/Arthur-Sauvé non desservi'],
      [['58'], 'Travaux : l’arrêt d’Anjou est déplacé'],
      [['58'], `Détour sur Saint-Martin ${'x'.repeat(26)}`],
    ],
  );
  assert.equal(messages[2].text.length, MAX_MESSAGE_LENGTH);
  assert.ok(messages[2].text.endsWith('…'));
  // eslint-disable-next-line no-control-regex -- looking for them
  for (const message of messages) assert.doesNotMatch(message.text, /[\u0000-\u001f]/);
});

test('an attribute named like a prototype key pollutes nothing', () => {
  const xml = cartierBoard().replace('routeTag="70O"', 'routeTag="70O" __proto__="x"');
  parseUmoPredictions(xml);
  assert.equal({}.x, undefined);
});

test('a huge answer is parsed in linear time', () => {
  const many = Array.from({ length: 2000 }, (_, index) => ({ route: '70', minutes: index % 90 }));
  const xml = umoPredictions(NOW_MS, many);
  const start = performance.now();
  const feed = parseUmoPredictions(xml);
  assert.ok(performance.now() - start < 1000);
  // Bounded: a stop never holds thousands of departures.
  assert.ok(feed.stopTimes.length <= 200);
});

test('the route of a Umo tag, the destination of a title, the stable GTFS id', () => {
  assert.equal(routeOfTag('12E'), '12');
  assert.equal(routeOfTag('17N'), '17');
  assert.equal(routeOfTag('2O'), '2');
  assert.equal(routeOfTag('144S'), '144');
  assert.equal(routeOfTag('T1'), 'T1');
  assert.equal(headsignOfTitle('70 Métro Montmorency'), 'Métro Montmorency');
  assert.equal(headsignOfTitle('Navette'), 'Navette');
  assert.equal(stableId('OCTO26CP47012'), 'CP47012');
  assert.equal(stableId('JANV2746417'), '46417');
  assert.equal(stableId('OCTO2612E'), '12E');
  assert.equal(stableId('CP47012'), 'CP47012');
  assert.equal(stableId('46417'), '46417');
  assert.equal(cleanText('a\u0007b c'), 'a b c');
});

// --- Departures ------------------------------------------------------------------

test('departures: route labels from the table, sorted, filtered on the route', async () => {
  movingClock();
  const calls = stubFetch({ publicXMLFeed: umoRoute({ 47012: cartierBoard() }) });
  const [stop, only70] = config.watched.stops;
  const board = await fetchDepartures(config, stop, { now: NOW_MS });
  assert.deepEqual(
    board.map((departure) => [departure.tripId, departure.route, departure.minutes]),
    [
      ['soon', '58', 2],
      ['late', '70', 10],
    ],
  );
  assert.equal(board[0].realtime, true);
  assert.equal(board[0].headsign, 'Saint-Vincent-De-Paul');
  const filtered = await fetchDepartures(config, only70, { now: NOW_MS });
  assert.deepEqual(
    filtered.map((departure) => departure.tripId),
    ['late'],
  );
  // One stop, one read: the filtered device shares it.
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    'https://retro.umoiq.com/service/publicXMLFeed?command=predictions&a=stl&stopId=47012',
  );
  assert.equal(
    calls[0].headers['User-Agent'],
    `${name}/${version} (+https://github.com/LM1LC3N7/${name})`,
  );
});

test('a stop is read once per interval, on the monotonic clock', async () => {
  const clock = movingClock();
  const calls = stubFetch({ publicXMLFeed: umoRoute({ 47012: cartierBoard() }) });
  const [stop] = config.watched.stops;
  await fetchDepartures(config, stop, { now: NOW_MS });
  clock.mono += 20_000;
  await fetchDepartures(config, stop, { now: NOW_MS });
  assert.equal(calls.length, 1);
  // 90 % of the 30 s interval: read again.
  clock.mono += 10_000;
  await fetchDepartures(config, stop, { now: NOW_MS });
  assert.equal(calls.length, 2);
});

test('concurrent askers of one stop share one request', async () => {
  movingClock();
  const calls = stubFetch({ publicXMLFeed: umoRoute({ 47012: cartierBoard() }) });
  const [stop, only70] = config.watched.stops;
  const boards = await Promise.all([
    fetchDepartures(config, stop, { now: NOW_MS }),
    fetchDepartures(config, only70, { now: NOW_MS }),
    getStopFeed(config, stop),
  ]);
  assert.equal(boards[0].length, 2);
  assert.equal(calls.length, 1);
});

test('the feed saying "later" pauses it like a 429: nothing sent until the pause ends', async () => {
  movingClock();
  const calls = stubFetch({ publicXMLFeed: umoError('Too many requests', true) });
  const [stop] = config.watched.stops;
  await assert.rejects(fetchDepartures(config, stop, { now: NOW_MS }), (err) => {
    assert.ok(err instanceof RealtimeApiError);
    assert.match(err.userMessage.fr, /réessayer plus tard/);
    return true;
  });
  assert.ok(pausedFor(NETWORK.realtime.stopFeed.url('47012')) > 0);
  await assert.rejects(fetchDepartures(config, stop, { now: NOW_MS }), (err) =>
    /prochain essai dans 1 min/.test(err.userMessage.fr),
  );
  assert.equal(calls.length, 1);
});

test('"later" answers in a row pause the feed longer each time (1, 2, 4, 8, 16 min), a good read starts again', async () => {
  const clock = movingClock();
  let answer = umoError('Too many requests', true);
  const calls = stubFetch({ publicXMLFeed: () => answer });
  const [stop] = config.watched.stops;
  const url = NETWORK.realtime.stopFeed.url('47012');
  const minutes = [];
  for (let round = 0; round < 5; round += 1) {
    await assert.rejects(fetchDepartures(config, stop, { now: NOW_MS }), RealtimeApiError);
    const left = pausedFor(url);
    minutes.push(Math.round(left / 60_000));
    clock.mono += left + 1;
  }
  assert.deepEqual(minutes, [1, 2, 4, 8, 16]);
  answer = cartierBoard();
  await fetchDepartures(config, stop, { now: NOW_MS });
  clearRealtimeCache();
  answer = umoError('Too many requests', true);
  await assert.rejects(fetchDepartures(config, stop, { now: NOW_MS }), RealtimeApiError);
  assert.equal(Math.round(pausedFor(url) / 60_000), 1);
  assert.equal(calls.length, 7);
});

test('an unreadable 200 (no <predictions>) pauses the feed and is never "no departure"', async () => {
  movingClock();
  stubFetch({ publicXMLFeed: `${HEAD}</body>\n` });
  const [stop] = config.watched.stops;
  await assert.rejects(fetchDepartures(config, stop, { now: NOW_MS }), RealtimeApiError);
  assert.ok(pausedFor(NETWORK.realtime.stopFeed.url('47012')) > 0);
});

test('a feed answering under other stop ids asks for an update of the integration, no pause', async () => {
  movingClock();
  stubFetch({
    publicXMLFeed: umoPredictions(NOW_MS, [{ route: '70', minutes: 3 }], {
      stop: { tag: 'CP99999', name: 'Ailleurs' },
    }),
  });
  await assert.rejects(fetchDepartures(config, config.watched.stops[0], { now: NOW_MS }), (err) => {
    assert.match(err.userMessage.en, /update the integration/);
    assert.match(err.userMessage.fr, /mettez l’intégration à jour/);
    return true;
  });
  assert.equal(pausedFor(NETWORK.realtime.stopFeed.url('47012')), 0);
});

test('a stop or a network the feed refuses is an error the user can read, not a pause', async () => {
  movingClock();
  stubFetch({ publicXMLFeed: umoError('Agency parameter "a=stl" is not valid.') });
  const [stop] = config.watched.stops;
  await assert.rejects(fetchDepartures(config, stop, { now: NOW_MS }), (err) => {
    assert.ok(err instanceof RealtimeApiError);
    assert.match(err.userMessage.fr, /pas de prévisions pour l’arrêt 47012/);
    assert.match(err.userMessage.en, /may have been withdrawn/);
    return true;
  });
  assert.equal(pausedFor(NETWORK.realtime.stopFeed.url('47012')), 0);
});

test('a feed withdrawn (404, 410) is an error, never an empty board', async () => {
  for (const status of [404, 410]) {
    clearRealtimeCache();
    movingClock();
    stubFetch({ publicXMLFeed: { status, body: '<html>Not Found</html>' } });
    await assert.rejects(
      fetchDepartures(config, config.watched.stops[0], { now: NOW_MS }),
      (err) => {
        assert.ok(err instanceof RealtimeApiError);
        assert.match(err.userMessage.en, new RegExp(`HTTP ${status}.*may have been withdrawn`));
        assert.match(err.userMessage.fr, /a peut-être été retiré/);
        return true;
      },
    );
  }
});

// --- Messages ----------------------------------------------------------------------

test('the messages of a stop come from its last read, unknown before and once old', async () => {
  const clock = movingClock();
  const calls = stubFetch({
    publicXMLFeed: umoRoute({
      47012: umoPredictions(NOW_MS, [{ route: '70', minutes: 4 }], {
        messages: [{ route: '70', text: 'Détour sur des Laurentides' }],
      }),
      46417: umoPredictions(NOW_MS, [{ route: '12', minutes: 6 }], { stop: SAINT_EUSEBE }),
    }),
  });
  const [cartier, , eusebe] = config.watched.stops;
  assert.equal(stopMessages(config, cartier), null);
  await fetchDepartures(config, cartier, { now: NOW_MS });
  await fetchDepartures(config, eusebe, { now: NOW_MS });
  assert.deepEqual(stopMessages(config, cartier), [
    { routes: ['70'], text: 'Détour sur des Laurentides', priority: 'Normal' },
  ]);
  assert.deepEqual(stopMessages(config, eusebe), []);
  // No request of their own.
  assert.equal(calls.length, 2);
  // Two minutes without a good read: unknown again, never "no message".
  clock.mono += 121_000;
  assert.equal(stopMessages(config, cartier), null);
});

// --- Spacing (the Umo terms) ----------------------------------------------------------

test('the requests of the whole integration are spaced, in the real clock', async (t) => {
  const calls = stubFetch({
    publicXMLFeed: umoRoute({
      47012: cartierBoard(),
      46417: umoPredictions(NOW_MS, [{ route: '12', minutes: 6 }], { stop: SAINT_EUSEBE }),
      41241: umoPredictions(NOW_MS, [], { stop: SAINT_HUBERT, emptyRoutes: ['12'] }),
    }),
  });
  // 11 s scaled to 220 ms.
  setSpacingScale(0.02);
  const starts = [];
  const fetchStub = globalThis.fetch;
  globalThis.fetch = (url, options) => {
    starts.push(performance.now());
    return fetchStub(url, options);
  };
  t.after(() => restoreFetch());
  const three = normalizeConfig({ stops: '47012, 46417, 41241' });
  await Promise.all(
    three.watched.stops.map((stop) => fetchDepartures(three, stop, { now: NOW_MS })),
  );
  assert.equal(calls.length, 3);
  for (let index = 1; index < starts.length; index += 1) {
    assert.ok(
      starts[index] - starts[index - 1] >= 215,
      `requests ${index - 1} and ${index} ${Math.round(starts[index] - starts[index - 1])} ms apart`,
    );
  }
  // The next slot is still one interval after the last request.
  assert.ok(spacingDelay(NETWORK.realtime.stopFeed.url('47012')) > 100);
});

test('the first request of a run waits one interval: a restart never follows too closely', async (t) => {
  stubFetch({ publicXMLFeed: umoRoute({ 47012: cartierBoard() }) });
  setSpacingScale(0.02);
  t.after(() => restoreFetch());
  const start = performance.now();
  await fetchDepartures(config, config.watched.stops[0], { now: NOW_MS });
  assert.ok(performance.now() - start >= 200, `${performance.now() - start} ms`);
});

test('a request waiting for its slot is dropped by the shutdown, nothing sent', async (t) => {
  const calls = stubFetch({ publicXMLFeed: umoRoute({ 47012: cartierBoard() }) });
  setSpacingScale(0.5);
  t.after(() => restoreFetch());
  const pending = fetchDepartures(config, config.watched.stops[0], { now: NOW_MS });
  const settled = assert.rejects(pending, SpacingStoppedError);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const stoppedAt = performance.now();
  stopSpacing();
  await settled;
  // Cut at once, not when the slot comes (5 s later).
  assert.ok(performance.now() - stoppedAt < 1000, `${performance.now() - stoppedAt} ms`);
  assert.equal(calls.length, 0);
});

// --- Shared helpers -------------------------------------------------------------------

test('a departure just past its time stays on the board for a few seconds', () => {
  const board = departuresFromFeed(
    {
      stopTimes: [
        {
          stopId: 'CP47012',
          routeId: '70O',
          tripScheduleRelationship: 0,
          scheduleRelationship: 0,
          departure: { time: NOW - 20 },
        },
        {
          stopId: 'CP47012',
          routeId: '70O',
          tripScheduleRelationship: 0,
          scheduleRelationship: 0,
          departure: { time: NOW - 120 },
        },
      ],
    },
    { id: CARTIER.code, routes: [] },
    NOW,
  );
  assert.deepEqual(
    board.map((departure) => [departure.route, departure.minutes]),
    [['70', 0]],
  );
});

test('an open feed failing is not about a key', () => {
  const err = realtimeErrorFor(403, 'invalid key', 'Predictions');
  assert.equal(err.userMessage, undefined);
  assert.match(realtimeErrorFor(429, '', 'Predictions').userMessage.fr, /limite les requêtes/);
  assert.equal(redact('a secret b', 'secret'), 'a *** b');
  assert.equal(redact('nothing', ''), 'nothing');
});
