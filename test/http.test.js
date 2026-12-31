// -----------------------------------------------------------------------------
// src/api/http.js: the pauses of a failing source (429, 5xx, no answer), their
// copy in /data, and the bounded body reads.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clearPauses,
  loadPauses,
  MAX_BODY_BYTES,
  PAUSE_MAX_MS,
  PAUSE_MIN_MS,
  pausedFor,
  pauseFor,
  readBody,
  readBodyText,
  request,
  resetPauseStore,
  ResponseTooLargeError,
  retryAfterMs,
  setDataDir,
  setHttpClock,
  setSourceSpacing,
  setSpacingScale,
  SourcePausedError,
  stopPauses,
} from '../src/api/http.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { getStopFeed, clearRealtimeCache, RealtimeApiError } from '../src/api/realtime.js';
import { normalizeConfig } from '../src/config.js';
import { NETWORK } from '../src/network.js';
import { clearTransitousCache, describeStop, TRANSITOUS_API_URL } from '../src/api/transitous.js';
import { umoPredictions } from './helpers/fixtures.js';

// Two paths of one server: the pauses are kept per path.
const TRIPS = 'https://feed.test/TripUpdates.pb';
const ALERTS = 'https://feed.test/Alerts.pb';
// The STL stop feed: Saint-Hubert / Saint-Eusèbe.
const STOP = { id: '46417', routes: [] };
const SPACING = NETWORK.realtime.stopFeed.minIntervalMs;

/** A clock that only moves when told: monotonic and wall apart. */
function manualClock({ mono = 1_000, wall = Date.UTC(2026, 11, 8, 12) } = {}) {
  const clock = {
    mono,
    wall,
    monotonic: () => clock.mono,
    now: () => clock.wall,
    advance(ms) {
      clock.mono += ms;
      clock.wall += ms;
    },
  };
  return clock;
}

let clock;
beforeEach(async () => {
  await resetPauseStore();
  clock = manualClock();
  setHttpClock(clock);
  clearRealtimeCache();
});
afterEach(async () => {
  restoreFetch();
  setHttpClock();
  setDataDir('/data');
  await resetPauseStore();
});

test('a 503 pauses its source for a minute, doubling, at most 6 hours', async () => {
  const calls = stubFetch({ '/TripUpdates': { status: 503, body: 'down' } });
  const response = await request(TRIPS);
  assert.equal(response.status, 503);
  assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
  // Paused: nothing is sent.
  await assert.rejects(request(TRIPS), SourcePausedError);
  assert.equal(calls.length, 1);
  clock.advance(PAUSE_MIN_MS);
  await request(TRIPS);
  assert.equal(calls.length, 2);
  assert.equal(pausedFor(TRIPS), 2 * PAUSE_MIN_MS);
  assert.equal(pauseFor(1, null), PAUSE_MIN_MS);
  assert.equal(pauseFor(3, null), 4 * PAUSE_MIN_MS);
  assert.equal(pauseFor(30, null), PAUSE_MAX_MS);
  assert.equal(pauseFor(1, 10 * PAUSE_MAX_MS), PAUSE_MAX_MS);
});

test('a pause stops only its own source: the alerts still answer', async () => {
  const calls = stubFetch({
    '/TripUpdates': { status: 429, body: '' },
    '/Alerts.pb': new Uint8Array([8, 1]),
  });
  await request(TRIPS);
  await assert.rejects(request(TRIPS), SourcePausedError);
  const alerts = await request(ALERTS);
  assert.equal(alerts.status, 200);
  assert.equal(pausedFor(ALERTS), 0);
  assert.equal(calls.length, 2);
});

test('Retry-After is kept: seconds, or a date read against the server Date', async () => {
  stubFetch({
    '/TripUpdates': { status: 429, body: '', headers: { 'Retry-After': '900' } },
  });
  await request(TRIPS);
  assert.equal(pausedFor(TRIPS), 900_000);

  assert.equal(retryAfterMs('120', null, 0), 120_000);
  // Our clock is 10 minutes late on the server's: its Date decides.
  const serverNow = Date.UTC(2026, 11, 8, 12, 10);
  assert.equal(
    retryAfterMs(
      new Date(serverNow + 300_000).toUTCString(),
      new Date(serverNow).toUTCString(),
      Date.UTC(2026, 11, 8, 12),
    ),
    300_000,
  );
  // Without a readable Date, against ours.
  assert.equal(
    retryAfterMs(
      new Date(Date.UTC(2026, 11, 8, 12, 5)).toUTCString(),
      'nope',
      Date.UTC(2026, 11, 8, 12),
    ),
    300_000,
  );
  assert.equal(retryAfterMs('soon', null, 0), null);
  assert.equal(retryAfterMs('', null, 0), null);
  assert.equal(retryAfterMs('-5', null, 0), null);
});

test('a short Retry-After never shortens the growing pause', async () => {
  stubFetch({ '/TripUpdates': { status: 503, body: '', headers: { 'Retry-After': '1' } } });
  await request(TRIPS);
  assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
});

test('no answer pauses too; an answer lifts the pause and its count', async () => {
  let fail = true;
  const real = globalThis.fetch;
  globalThis.fetch = async () => {
    if (fail) throw new TypeError('fetch failed');
    return new Response(new Uint8Array([1]), { status: 200 });
  };
  try {
    await assert.rejects(request(TRIPS), /fetch failed/);
    assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
    clock.advance(PAUSE_MIN_MS);
    fail = false;
    await request(TRIPS);
    assert.equal(pausedFor(TRIPS), 0);
    // The count starts again from one minute.
    fail = true;
    await assert.rejects(request(TRIPS));
    assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
  } finally {
    globalThis.fetch = real;
  }
});

test('a 404 does not pause: it is not the server struggling', async () => {
  stubFetch({ '/TripUpdates': { status: 404, body: '' } });
  await request(TRIPS);
  assert.equal(pausedFor(TRIPS), 0);
});

test('the wall clock jumping neither lifts nor stretches a pause', async () => {
  stubFetch({ '/TripUpdates': { status: 503, body: '' } });
  await request(TRIPS);
  clock.wall += 24 * 3600_000;
  assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
  clock.wall -= 48 * 3600_000;
  assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
});

test('a paused feed tells the user when the next try is, and sends nothing', async (t) => {
  // No spacing here: the pause is what is tested.
  NETWORK.realtime.stopFeed.minIntervalMs = 0;
  t.after(() => {
    NETWORK.realtime.stopFeed.minIntervalMs = SPACING;
  });
  const calls = stubFetch({ publicXMLFeed: { status: 503, body: '<html>busy</html>' } });
  const config = normalizeConfig({ stops: '46417' });
  await assert.rejects(getStopFeed(config, STOP), RealtimeApiError);
  await assert.rejects(getStopFeed(config, STOP), (err) => {
    assert.ok(err instanceof RealtimeApiError);
    assert.match(err.userMessage.en, /next try in 1 min/);
    assert.match(err.userMessage.fr, /prochain essai dans 1 min/);
    return true;
  });
  assert.equal(calls.length, 1);
});

test('a body bigger than the bound is refused, announced or streamed', async () => {
  const announced = new Response('x', {
    headers: { 'Content-Length': String(MAX_BODY_BYTES + 1) },
  });
  await assert.rejects(readBody(announced), ResponseTooLargeError);

  let pulled = 0;
  const stream = new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(1024));
      if (pulled > 10_000) controller.close();
    },
  });
  await assert.rejects(readBody(new Response(stream), 4096), ResponseTooLargeError);
  // Cut early: far from the 10,000 chunks offered.
  assert.ok(pulled < 20, `read ${pulled} chunks`);

  assert.equal(await readBodyText(new Response('héllo')), 'héllo');
  assert.equal((await readBody(new Response(null))).length, 0);
});

test('an oversized stop feed is refused, not parsed', async (t) => {
  NETWORK.realtime.stopFeed.minIntervalMs = 0;
  t.after(() => {
    NETWORK.realtime.stopFeed.minIntervalMs = SPACING;
  });
  stubFetch({ publicXMLFeed: 'x'.repeat(NETWORK.realtime.stopFeed.maxBytes + 10) });
  await assert.rejects(
    getStopFeed(normalizeConfig({ stops: '46417' }), STOP),
    ResponseTooLargeError,
  );
});

// --- /data ---------------------------------------------------------------------

async function dataDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'stl-pauses-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  setDataDir(dir);
  return dir;
}

test('a pause survives a restart, dated on the wall clock', async (t) => {
  const dir = await dataDir(t);
  await loadPauses();
  stubFetch({ '/TripUpdates': { status: 429, body: '', headers: { 'Retry-After': '600' } } });
  await request(TRIPS);
  await stopPauses();
  const saved = JSON.parse(await readFile(join(dir, 'pauses.json'), 'utf8'));
  const entry = Object.values(saved.pauses)[0];
  assert.equal(entry.until, clock.wall + 600_000);
  assert.equal(entry.failures, 1);

  // A restart 4 minutes later, on another monotonic origin.
  await resetPauseStore();
  clock.wall += 240_000;
  clock.mono = 5;
  await loadPauses();
  assert.equal(pausedFor(TRIPS), 360_000);
  // Not a secret, not a URL with a query: only the source path.
  assert.doesNotMatch(JSON.stringify(saved), /\?/);
});

test('a saved pause past its longest end, or malformed, is dropped', async (t) => {
  const dir = await dataDir(t);
  const key = new URL(TRIPS).origin + new URL(TRIPS).pathname;
  await writeFile(
    join(dir, 'pauses.json'),
    JSON.stringify({
      version: 1,
      pauses: {
        [key]: { until: clock.wall + PAUSE_MAX_MS + 60_000, failures: 2 },
        [`${key}x`]: { until: 'soon', failures: 1 },
        [`${key}y`]: { until: clock.wall + 60_000, failures: 0.5 },
        [`${key}z`]: { until: clock.wall - 1, failures: 1 },
      },
    }),
  );
  await loadPauses();
  assert.equal(pausedFor(TRIPS), 0);
  assert.equal(pausedFor(`${TRIPS}x`), 0);
});

test('/data unreadable, truncated, a folder or too big: no pause, no crash, read again later', async (t) => {
  const dir = await dataDir(t);
  // A truncated file is not ENOENT: a retry is scheduled, never a throw.
  await writeFile(join(dir, 'pauses.json'), '{"version":1,"pau');
  await loadPauses();
  assert.equal(pausedFor(TRIPS), 0);
  await stopPauses(10);
  await resetPauseStore();

  // A folder in its place (EISDIR).
  const other = await mkdtemp(join(tmpdir(), 'stl-pauses-dir-'));
  t.after(() => rm(other, { recursive: true, force: true }));
  await mkdir(join(other, 'pauses.json'));
  setDataDir(other);
  await loadPauses();
  assert.equal(pausedFor(TRIPS), 0);
  await stopPauses(10);
  await resetPauseStore();

  // More than 64 KB.
  await writeFile(join(dir, 'pauses.json'), `{"pauses":{},"pad":"${'x'.repeat(70_000)}"}`);
  setDataDir(dir);
  await loadPauses();
  assert.equal(pausedFor(TRIPS), 0);
  await stopPauses(10);
});

test('a save that cannot be written is only logged; stop never waits without end', async (t) => {
  const dir = await dataDir(t);
  // The file is a folder: the rename fails.
  await mkdir(join(dir, 'pauses.json'));
  await loadPauses();
  stubFetch({ '/TripUpdates': { status: 503, body: '' } });
  await request(TRIPS);
  const started = performance.now();
  await stopPauses(200);
  assert.ok(performance.now() - started < 2_000);
  // The pause still holds in memory.
  assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
});

test('the pauses are cleared between stubs (tests only)', () => {
  clearPauses();
  assert.equal(pausedFor(TRIPS), 0);
});

test('a body that breaks off pauses its source, growing, although its headers came', async () => {
  const realFetch = globalThis.fetch;
  let sent = 0;
  globalThis.fetch = async () => {
    sent += 1;
    // The headers come, then the body is cut (a reset, or the timeout).
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.error(new DOMException('The operation was aborted', 'TimeoutError'));
      },
    });
    return new Response(body, { status: 200 });
  };
  try {
    await assert.rejects(readBody(await request(TRIPS)), /aborted/);
    assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
    await assert.rejects(request(TRIPS), SourcePausedError);
    assert.equal(sent, 1);
    clock.advance(PAUSE_MIN_MS);
    await assert.rejects(readBody(await request(TRIPS)), /aborted/);
    assert.equal(pausedFor(TRIPS), 2 * PAUSE_MIN_MS, 'a second body cut in a row doubles');
    assert.equal(pausedFor(ALERTS), 0, 'the other path is not touched');
  } finally {
    globalThis.fetch = realFetch;
  }
  // A body read whole forgets the count.
  clock.advance(2 * PAUSE_MIN_MS);
  stubFetch({ '/TripUpdates': 'ok' });
  await readBody(await request(TRIPS));
  restoreFetch();
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error('reset'));
        },
      }),
    );
  try {
    await assert.rejects(readBody(await request(TRIPS)), /reset/);
    assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('an oversized body is not a failure of the source: no pause', async () => {
  stubFetch({ '/TripUpdates': new Uint8Array(32) });
  await assert.rejects(readBody(await request(TRIPS), 8), ResponseTooLargeError);
  assert.equal(pausedFor(TRIPS), 0);
});

// --- Spacing (the STL Umo feed: one request every 10 s at most) -----------------------

const SPACED = 'https://spaced.test/feed';

test('a paused spaced source refuses at once, without waiting for a slot', async (t) => {
  stubFetch({ 'spaced.test': { status: 503, body: 'down' } });
  t.after(() => restoreFetch());
  setSpacingScale(0);
  setSourceSpacing(SPACED, 100);
  await request(SPACED);
  assert.ok(pausedFor(SPACED) > 0);
  // The real spacing: the next slot is 10 s away.
  setSpacingScale(100);
  const started = performance.now();
  await assert.rejects(request(SPACED), SourcePausedError);
  assert.ok(performance.now() - started < 500, `${performance.now() - started} ms`);
});

test('a pause that begins while a request waits for its slot holds it', async (t) => {
  // The real clock: the slots are waited for in real time.
  setHttpClock();
  const calls = stubFetch({ 'spaced.test': { status: 503, body: 'down' } });
  t.after(() => restoreFetch());
  setSpacingScale(1);
  setSourceSpacing(SPACED, 60);
  const first = request(SPACED);
  const second = request(SPACED);
  await first;
  await assert.rejects(second, SourcePausedError);
  assert.equal(calls.length, 1);
});

test('a slot that fires late never shortens the gap to the next request', async (t) => {
  // The real clock: the slots are waited for in real time.
  setHttpClock();
  const starts = [];
  stubFetch({
    'spaced.test': (url) => {
      starts.push(performance.now());
      return { status: 200, body: url };
    },
  });
  t.after(() => restoreFetch());
  setSpacingScale(1);
  setSourceSpacing(SPACED, 150);
  // The event loop busy when the first slot comes: it starts late, the
  // second slot (reserved 150 ms after the first) would come too soon.
  setTimeout(() => {
    const until = performance.now() + 120;
    while (performance.now() < until);
  }, 140);
  await Promise.all([request(SPACED), request(SPACED)]);
  assert.equal(starts.length, 2);
  assert.ok(starts[1] - starts[0] >= 145, `${Math.round(starts[1] - starts[0])} ms apart`);
});

// --- Requests in flight together ------------------------------------------------

/** A `fetch` that answers when told: `waiting[i](answer)`, an Error rejects. */
function heldFetch() {
  const waiting = [];
  globalThis.fetch = () =>
    new Promise((resolve, reject) => {
      waiting.push((answer) => (answer instanceof Error ? reject(answer) : resolve(answer)));
    });
  return waiting;
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const refused = (status, retryAfter) => () =>
  new Response('', { status, headers: retryAfter ? { 'Retry-After': retryAfter } : {} });
const cutBody = () =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.error(new Error('reset'));
      },
    }),
  );

/** Send `count` requests at once, answer them one after the other, read the bodies. */
async function salvo(count, answer) {
  const waiting = heldFetch();
  const reads = Promise.allSettled(
    Array.from({ length: count }, () => request(TRIPS).then(readBody)),
  );
  await nextTurn();
  for (const settle of waiting) {
    settle(answer());
    // Each answer is dealt with before the next one comes.
    await nextTurn();
  }
  await reads;
  return waiting.length;
}

test('requests in flight together that fail together are one failure, and the pause still grows', async () => {
  const failures = {
    'a 503': refused(503),
    'a 429': refused(429),
    'no answer': () => new TypeError('fetch failed'),
    'a body cut': cutBody,
  };
  for (const [what, answer] of Object.entries(failures)) {
    for (const count of [1, 5, 10]) {
      clearPauses();
      // A source really down: every round of requests doubles the pause, once.
      for (const minutes of [1, 2, 4, 8]) {
        assert.equal(await salvo(count, answer), count);
        assert.equal(pausedFor(TRIPS), minutes * 60_000, `${what}, ${count} at once`);
        clock.advance(pausedFor(TRIPS));
      }
    }
  }
});

test('a pause asked for is neither lifted nor shortened by the requests already on their way', async () => {
  for (const late of [
    () => new Response('ok'),
    refused(503),
    refused(429, '10'),
    () => new TypeError('fetch failed'),
    cutBody,
  ]) {
    clearPauses();
    const waiting = heldFetch();
    const first = request(TRIPS);
    const second = Promise.allSettled([request(TRIPS).then(readBody)]);
    await nextTurn();
    waiting[0](refused(429, '3600')());
    await first;
    clock.advance(1_000);
    waiting[1](late());
    await second;
    assert.equal(pausedFor(TRIPS), 3_599_000);
    // An answer to a request sent after the pause lifts it.
    clock.advance(3_599_000);
    stubAnswer(() => new Response('ok'));
    await request(TRIPS).then(readBody);
    assert.equal(pausedFor(TRIPS), 0);
    stubAnswer(refused(503));
    await request(TRIPS);
    assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS, 'counted again from one');
  }
});

/** A `fetch` giving one kind of answer (the pauses are kept, unlike `stubFetch`). */
function stubAnswer(answer) {
  globalThis.fetch = async () => answer();
}

test('a good answer already on its way puts the count back to one, not the pause', async () => {
  stubAnswer(refused(503));
  for (const minutes of [1, 2]) {
    await request(TRIPS);
    assert.equal(pausedFor(TRIPS), minutes * 60_000);
    clock.advance(minutes * 60_000);
  }
  const waiting = heldFetch();
  const both = [request(TRIPS), request(TRIPS)];
  await nextTurn();
  waiting[0](refused(503)());
  await both[0];
  assert.equal(pausedFor(TRIPS), 4 * 60_000, 'the third failure in a row');
  waiting[1](new Response('ok'));
  await both[1];
  assert.equal(pausedFor(TRIPS), 4 * 60_000);
  clock.advance(4 * 60_000);
  stubAnswer(refused(503));
  await request(TRIPS);
  assert.equal(pausedFor(TRIPS), 2 * 60_000, 'the second, not the fourth');
});

test('a pause of the previous run is lifted by an answer, its count goes on after a failure', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pauses-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  setDataDir(dir);
  const saved = { [TRIPS]: { until: clock.wall + 60_000, failures: 2 } };
  for (const [answer, left] of [
    [() => new Response('ok'), 0],
    [refused(503), 4 * 60_000],
  ]) {
    await resetPauseStore();
    await writeFile(join(dir, 'pauses.json'), JSON.stringify({ version: 1, pauses: saved }));
    await loadPauses();
    assert.equal(pausedFor(TRIPS), 60_000);
    clock.advance(60_000);
    stubAnswer(answer);
    await request(TRIPS);
    assert.equal(pausedFor(TRIPS), left);
    saved[TRIPS].until = clock.wall + 60_000;
  }
});

test('a stop known under two service periods: its requests failing together are one failure', async () => {
  clearTransitousCache();
  const waiting = heldFetch();
  const read = describeStop('40002');
  await nextTurn();
  assert.equal(waiting.length, 2);
  for (const settle of waiting) settle(refused(503)());
  assert.equal(await read, null);
  assert.equal(pausedFor(`${TRANSITOUS_API_URL}/v5/stoptimes`), PAUSE_MIN_MS);
});

// --- One stop per request ---------------------------------------------------------

const [BAD, ...OTHERS] = ['41127', '41128', '41129'].map((id) => ({ id, routes: [] }));

/** Read the stops one after the other, the first one always first. */
async function readStops(answer) {
  const sent = [];
  globalThis.fetch = async (url) => {
    const stop = [BAD, ...OTHERS].find(({ id }) => String(url).includes(id));
    sent.push(stop.id);
    return answer(stop);
  };
  const served = [];
  for (const stop of [BAD, ...OTHERS]) {
    await getStopFeed(CONFIG, stop).then(
      () => served.push(stop.id),
      () => {},
    );
  }
  return { sent, served };
}
const CONFIG = normalizeConfig({});
const STOP_URL = NETWORK.realtime.stopFeed.url(BAD.id);
const goodAnswer = ({ id }) =>
  new Response(
    umoPredictions(Date.now(), [], { emptyRoutes: ['70'], stop: { tag: id, name: id } }),
  );

test('a stop always in error lets the others go first: they are served, the pause does not grow', async () => {
  setSpacingScale(0);
  const others = OTHERS.map(({ id }) => id);
  const answer = (stop) => (stop === BAD ? refused(500)() : goodAnswer(stop));
  for (let round = 0; round < 4; round += 1) {
    assert.deepEqual(await readStops(answer), { sent: [BAD.id], served: [] });
    assert.equal(pausedFor(STOP_URL), PAUSE_MIN_MS, `round ${round}`);
    clock.advance(PAUSE_MIN_MS);
    assert.deepEqual(await readStops(answer), { sent: others, served: others });
    clock.advance(PAUSE_MIN_MS);
  }
});

test('two stops always in error do not hold the others back', async () => {
  setSpacingScale(0);
  const [second, third] = OTHERS;
  const answer = (stop) => (stop === third ? goodAnswer(stop) : refused(500)());
  const turns = [];
  for (let round = 0; round < 9; round += 1) {
    const { sent, served } = await readStops(answer);
    turns.push(...sent);
    if (sent.includes(third.id)) assert.deepEqual(served, [third.id]);
    // An answer in between: the pause never grows past its second step.
    assert.ok(pausedFor(STOP_URL) <= 2 * PAUSE_MIN_MS, `round ${round}`);
    clock.advance(Math.max(PAUSE_MIN_MS, pausedFor(STOP_URL)));
  }
  // The healthy stop is read again and again, the two others still tried.
  assert.ok(turns.filter((id) => id === third.id).length >= 3, turns.join());
  assert.ok(turns.includes(BAD.id) && turns.includes(second.id));
});

test('stops all in error take turns, whatever their number of failures', async () => {
  setSpacingScale(0);
  const order = [];
  for (let round = 0; round < 6; round += 1) {
    order.push(...(await readStops(refused(503))).sent);
    clock.advance(pausedFor(STOP_URL));
  }
  const ids = [BAD.id, ...OTHERS.map(({ id }) => id)];
  assert.deepEqual(order, [...ids, ...ids]);
});

test('a stop that answers again is no longer one in error', async () => {
  setSpacingScale(0);
  const answers = { [BAD.id]: 1 };
  const answer = (stop) => (answers[stop.id]-- > 0 ? refused(500)() : goodAnswer(stop));
  await readStops(answer);
  clock.advance(PAUSE_MIN_MS);
  await readStops(answer);
  clock.advance(PAUSE_MIN_MS);
  assert.equal((await readStops(answer)).sent[0], BAD.id);
  // Another stop fails: the first one, answering since, goes before it.
  clock.advance(PAUSE_MIN_MS);
  answers[OTHERS[0].id] = 1;
  await readStops(answer);
  clock.advance(PAUSE_MIN_MS);
  assert.deepEqual((await readStops(answer)).sent, [BAD.id, OTHERS[1].id]);
});

test('every stop in error: the pause still grows', async () => {
  setSpacingScale(0);
  for (const minutes of [1, 2, 4, 8, 16]) {
    const { sent } = await readStops(refused(503));
    assert.equal(sent.length, 1);
    assert.equal(pausedFor(STOP_URL), minutes * 60_000);
    clock.advance(minutes * 60_000);
  }
});

test('a stop in error lets the others go first for two minutes at most', async () => {
  setSpacingScale(0);
  for (const [wait, sent] of [
    [2 * 60_000 - 1, 0],
    [2 * 60_000, 1],
  ]) {
    clearPauses();
    await readStops(refused(503));
    clock.advance(PAUSE_MIN_MS + wait);
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return goodAnswer(BAD);
    };
    await getStopFeed(CONFIG, BAD).catch(() => {});
    assert.equal(calls, sent);
  }
});

test('a stop alone is not held back once its pause is over', async () => {
  setSpacingScale(0);
  globalThis.fetch = async () => refused(503)();
  await assert.rejects(getStopFeed(CONFIG, BAD));
  clock.advance(PAUSE_MIN_MS);
  globalThis.fetch = async () => goodAnswer(BAD);
  await getStopFeed(CONFIG, BAD);
});

test('a stop refused during a pause goes first even after another stop failed', async () => {
  setSpacingScale(0);
  const [first, second] = OTHERS;
  await readStops(refused(503));
  clock.advance(PAUSE_MIN_MS);
  const sent = [];
  globalThis.fetch = async (url) => {
    sent.push([BAD, ...OTHERS].find(({ id }) => String(url).includes(id)).id);
    return refused(503)();
  };
  await assert.rejects(getStopFeed(CONFIG, first));
  clock.advance(2 * PAUSE_MIN_MS);
  // `second` is still waiting: `first`, which failed last, lets it go first.
  await assert.rejects(getStopFeed(CONFIG, first));
  assert.deepEqual(sent, [first.id]);
  await assert.rejects(getStopFeed(CONFIG, second));
  assert.deepEqual(sent, [first.id, second.id]);
});
