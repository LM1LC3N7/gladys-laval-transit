// -----------------------------------------------------------------------------
// The operator's real-time feeds (GTFS-Realtime), read with the user's key —
// or without one when the operator publishes them in the open.
//
// Two consequences of how they are served shape this module:
//
//   - the predictions come as ONE TripUpdates feed covering the whole network:
//     it is read once per refresh interval, decoded for every watched stop at
//     once, and each stop takes its share from that cache. Watching ten stops
//     costs exactly what watching one does. An operator answering stop by
//     stop instead (the TTC's NextBus, `NETWORK.realtime.stopFeed`) is read
//     once per interval and stop, translated to the same stop time updates;
//   - a bad key, a quota and a rate limit come back as HTTP errors: they are
//     turned into a bilingual message the user can act on
//     (`RealtimeApiError`), rather than a bare "HTTP 403".
//
// The key may travel in the URL (TransLink): no URL is ever logged whole.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import {
  MAX_ERROR_BODY_BYTES,
  monotonicNow,
  readBody,
  readBodyJson,
  readBodyText,
  recordSourceAnswer,
  recordSourceFailure,
  request,
  setSourceSpacing,
  SourcePausedError,
  SpacingStoppedError,
} from './http.js';
import {
  GtfsRealtimeDecodeError,
  decodeTripUpdates,
  STOP_SCHEDULE_RELATIONSHIP,
  TRIP_SCHEDULE_RELATIONSHIP,
} from './gtfsRealtime.js';
import { stopPlatformId } from '../config.js';
import { NETWORK, UmoFeedError } from '../network.js';
import { normalizeRoute, routeLabel, stopByCode } from './stops.js';
import { knownStop, tidyHeadsign } from './transitous.js';

const logger = createLogger({ name: 'realtime' });

// A prediction this far in the past is a vehicle that has left: the feed keeps
// a stop time update for a short while after the vehicle served the stop.
const DEPARTED_GRACE_SECONDS = 30;

// A feed whose header is older than this is not real-time any more: the
// operator's side has stalled. It is still served (it is the best information
// there is), but the logs say so once.
export const STALE_FEED_SECONDS = 10 * 60;

// The floor between two reads of the TripUpdates feed. MiWay rebuilds it
// about every 15 s (Last-Modified 11:21:22 then 11:21:37 on 2026-12-09):
// 30 s stays well above the data, and is never read again sooner.
export const FEED_REBUILD_MS = 30_000;

// A network without a real-time feed (RTC Québec) never reads one: the label
// only has to exist.
const KEY = NETWORK.realtime?.keyLabel ?? { en: 'API key', fr: 'clé d’API' };

// A trip calling again at a stop this much later is a loop.
const LOOP_SECONDS = 10 * 60;

/** Error of the operator's API, with the explanation the user can act on. */
export class RealtimeApiError extends Error {
  /**
   * @param {string} message technical message, for the logs
   * @param {{ status?: number, userMessage?: { en: string, fr: string } }} [details]
   */
  constructor(message, { status, userMessage } = {}) {
    super(message);
    this.name = 'RealtimeApiError';
    this.status = status;
    this.userMessage = userMessage;
  }
}

export const MISSING_KEY_MESSAGE = {
  en: `No ${KEY.en}: create one on the ${NETWORK.operator} developer portal and paste it in the configuration.`,
  fr: `Aucune ${KEY.fr} : créez-en une sur le portail développeurs de ${NETWORK.operator} et collez-la dans la configuration.`,
};

/**
 * Turn a refused request into a RealtimeApiError carrying what to do about it.
 * The body is matched loosely and never echoed whole: it is the operator's,
 * not ours.
 *
 * @param {number} status
 * @param {string} body
 * @param {string} feed the feed name, for the logs
 * @returns {RealtimeApiError}
 */
export function realtimeErrorFor(status, body, feed) {
  const text = String(body ?? '').toLowerCase();
  const message = `${NETWORK.operator} ${feed} feed answered HTTP ${status}`;
  // An open feed has no key to refuse nor quota to exhaust: a refusal there
  // is the operator's side failing, which the next refresh may not see.
  const keyed = !NETWORK.realtime?.keyless;
  if (keyed && text.includes('quota')) {
    return new RealtimeApiError(`${message} (quota)`, {
      status,
      userMessage: {
        en: `The quota of your ${KEY.en} is used up. Raise the refresh intervals.`,
        fr: `Le quota de votre ${KEY.fr} est épuisé. Augmentez les intervalles de rafraîchissement.`,
      },
    });
  }
  if (status === 404 || status === 410) {
    return new RealtimeApiError(`${message} (not found)`, {
      status,
      userMessage: {
        en: `The ${NETWORK.operator} real-time feed answers "not found" (HTTP ${status}): it may have been withdrawn. The integration keeps trying at the allowed pace.`,
        fr: `Le flux temps réel ${NETWORK.operator} répond « introuvable » (HTTP ${status}) : il a peut-être été retiré. L’intégration réessaie au rythme permis.`,
      },
    });
  }
  if (status === 429) {
    return new RealtimeApiError(`${message} (rate limited)`, {
      status,
      userMessage: {
        en: `${NETWORK.operator} is rate limiting requests right now: the next refresh will try again.`,
        fr: `${NETWORK.operator} limite les requêtes en ce moment : le prochain rafraîchissement réessaiera.`,
      },
    });
  }
  if (keyed && (status === 401 || status === 403 || text.includes('key'))) {
    return new RealtimeApiError(`${message} (key refused)`, {
      status,
      userMessage: {
        en: `${NETWORK.operator} refused the API key: check it on the developer portal (${NETWORK.realtime?.portal}).`,
        fr: `${NETWORK.operator} a refusé la clé d’API : vérifiez-la sur le portail développeurs (${NETWORK.realtime?.portal}).`,
      },
    });
  }
  return new RealtimeApiError(message, { status });
}

/**
 * GET one feed with the user's key (none for an open feed).
 *
 * @param {{ api_key: string }} config
 * @param {string} url
 * @param {string} feed the feed name, for the logs and the errors
 * @param {string} accept the media type asked for
 * @param {{ takesTurns?: boolean }} [options] see `request`
 * @returns {Promise<Response>} an OK response
 */
async function get(config, url, feed, accept, { takesTurns = false } = {}) {
  if (!config.api_key && !NETWORK.realtime.keyless) {
    throw new RealtimeApiError('No API key configured', { userMessage: MISSING_KEY_MESSAGE });
  }
  const authorized = NETWORK.realtime.authorize(url, config.api_key);
  let response;
  try {
    response = await request(authorized.url, {
      headers: { ...authorized.headers, Accept: accept },
      takesTurns,
    });
  } catch (err) {
    if (err instanceof SpacingStoppedError) throw err;
    if (err instanceof SourcePausedError) {
      const minutes = Math.max(1, Math.ceil(err.retryInMs / 60_000));
      throw new RealtimeApiError(`${NETWORK.operator} ${feed} feed: ${err.message}`, {
        userMessage: {
          en: `${NETWORK.operator} did not answer well lately: next try in ${minutes} min.`,
          fr: `${NETWORK.operator} a mal répondu ces derniers temps : prochain essai dans ${minutes} min.`,
        },
      });
    }
    // A network error message may quote the URL, and the URL may hold the key.
    throw new RealtimeApiError(
      `${NETWORK.operator} ${feed} feed unreachable: ${redact(err.message, config.api_key)}`,
    );
  }
  if (!response.ok) {
    const body = await readBodyText(response, MAX_ERROR_BODY_BYTES).catch(() => '');
    throw realtimeErrorFor(response.status, body, feed);
  }
  return response;
}

/**
 * GET one GTFS-Realtime feed, as bytes.
 *
 * @param {{ api_key: string }} config
 * @param {string} url
 * @param {string} feed the feed name, for the logs and the errors
 * @returns {Promise<Uint8Array>}
 */
export async function readFeed(config, url, feed) {
  // ETS answers 406 to a strict application/x-protobuf: its feeds are served
  // as application/protocol-buffer.
  const response = await get(
    config,
    url,
    feed,
    'application/x-protobuf, application/octet-stream;q=0.9, */*;q=0.8',
  );
  return readBody(response);
}

/**
 * GET one text feed of the operator (the NextBus XML).
 *
 * @param {{ api_key: string }} config
 * @param {string} url
 * @param {string} feed the feed name, for the logs and the errors
 * @param {number} [maxBytes] the biggest body read
 * @returns {Promise<string>}
 */
export async function readText(config, url, feed, maxBytes = undefined) {
  // One stop per request: a stop always in error lets the others go first.
  const response = await get(config, url, feed, 'text/xml', { takesTurns: true });
  return readBodyText(response, maxBytes);
}

/**
 * GET one JSON feed of the operator (the TTC live alerts).
 *
 * @param {{ api_key: string }} config
 * @param {string} url
 * @param {string} feed the feed name, for the logs and the errors
 * @returns {Promise<any>}
 */
export async function readJson(config, url, feed) {
  const response = await get(config, url, feed, 'application/json');
  try {
    return await readBodyJson(response);
  } catch {
    throw new RealtimeApiError(
      `${NETWORK.operator} ${feed} feed answered something else than JSON`,
    );
  }
}

/**
 * A text with the key masked: what may reach the logs.
 * @param {string} text
 * @param {string} key
 */
export function redact(text, key) {
  const value = String(text ?? '');
  return key ? value.split(key).join('***') : value;
}

// --- Departures --------------------------------------------------------------

/**
 * The decoded feed, shared by every stop for one refresh interval.
 * @type {{ at: number, key: string, stopTimes: object[], timestamp?: number } | null}
 */
let feedCache = null;
/** @type {{ key: string, promise: Promise<object> } | null} */
let feedInFlight = null;
let staleFeedReported = false;
let missingRouteReported = false;

/**
 * Every stop the integration polls: the typed ones, but also the suggested
 * ones and the devices created from a suggestion, which the configuration
 * does not list. The decoder keeps the stop time updates of these stops only,
 * so the device registry hands them over (src/devices/index.js).
 * @type {{ id: string }[]}
 */
let polledStops = [];

/** @param {{ id: string }[]} stops every stop the devices poll */
export function setPolledStops(stops) {
  polledStops = stops;
}

/** Forget the cached feed (configuration change, tests). */
export function clearRealtimeCache() {
  stopFeeds.clear();
  feedCache = null;
  feedInFlight = null;
  staleFeedReported = false;
  missingRouteReported = false;
  polledStops = [];
}

/** The GTFS stop_ids of the watched stop codes: what the decoder keeps. */
function watchedStopIds(stops) {
  const ids = new Set();
  for (const stop of stops) {
    for (const id of stopByCode(stop.id)?.ids ?? []) ids.add(id);
  }
  return [...ids].sort();
}

/**
 * How long the last good read of the feed stands in for a feed served cut
 * short or empty. The Calgary open data portal publishes such a file for 30 s
 * to a minute or more, now and then (2026-10), while it rewrites it; the times
 * of the feed are absolute, so a reading of a few minutes still gives the
 * right waits.
 */
export const STALE_FEED_MAX_MS = 5 * 60_000;

/**
 * Read and decode the network feed for every watched stop.
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 * @param {{ id: string }[]} stops
 */
async function readTripUpdates(config, stops) {
  const stopIds = watchedStopIds(stops);
  const buffer = await readFeed(config, NETWORK.realtime.tripUpdatesUrl, 'TripUpdates');
  // An empty body decodes as a feed without any trip: every board would go
  // blank.
  if (buffer.length === 0) throw new GtfsRealtimeDecodeError('empty feed');
  const decoded = decodeTripUpdates(buffer, stopIds);
  logger.debug(
    `TripUpdates: ${buffer.length} bytes, ${decoded.stopTimes.length} stop time(s) ` +
      `for ${stopIds.length} watched stop id(s)`,
  );
  return decoded;
}

/**
 * The decoded feed, read at most once per refresh interval whatever the
 * number of stops asking, and once for concurrent askers.
 *
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 * @param {{ now?: number, fresh?: boolean, stops?: { id: string }[] }} [options]
 *   `fresh` skips the cache (the connection test must reach the API, not the
 *   last poll); `stops` the stops to decode (every polled one)
 */
export async function getTripUpdates(
  config,
  {
    now = Date.now(),
    mono = performance.now(),
    fresh = false,
    stops = [...config.watched.stops, ...polledStops],
  } = {},
) {
  const key = `${config.api_key}\u0000${watchedStopIds(stops).join(',')}`;
  // A tenth of the interval of tolerance, like the poll schedule: the poll of
  // the last stop of a cycle must not trigger a second read of the feed. But
  // never under FEED_REBUILD_MS: at the 30 s minimum, the tolerance would
  // read every 27 s a feed the operator rebuilds every 30 s.
  const maxAgeMs = Math.max(config.departures_poll_frequency * 1000 * 0.9, FEED_REBUILD_MS);
  // The age of the cache is read on the monotonic clock (`mono`): a wall
  // clock set back must not keep an old feed "fresh" until it catches up.
  if (!fresh && feedCache && feedCache.key === key && mono - feedCache.mono < maxAgeMs) {
    return feedCache;
  }
  if (!fresh && feedInFlight && feedInFlight.key === key) {
    return feedInFlight.promise;
  }
  const promise = readTripUpdates(config, stops)
    .then((decoded) => {
      feedCache = { at: now, mono, key, ...decoded };
      return feedCache;
    })
    .catch((err) => {
      const lastGood = feedCache?.key === key ? feedCache : null;
      if (
        err instanceof GtfsRealtimeDecodeError &&
        lastGood &&
        mono - lastGood.mono < STALE_FEED_MAX_MS
      ) {
        // The cache keeps its age: the next poll reads the feed again.
        logger.debug(`TripUpdates: ${err.message}, the last good read stands in`);
        return lastGood;
      }
      throw err;
    })
    .finally(() => {
      if (feedInFlight?.promise === promise) {
        feedInFlight = null;
      }
    });
  feedInFlight = { key, promise };
  return promise;
}

/**
 * The upcoming departures of one watched stop, soonest first, route filter
 * applied.
 *
 * A departure is a stop time update of the feed for one of the stop's
 * stop_ids, from a trip that is not cancelled, which the vehicle does not
 * skip, and which carries a time. The route comes from the trip's route_id
 * (the stop table names it); a feed that omits it is completed from the trips
 * Transitous saw at the stop, which also give the direction when the feed
 * does not.
 *
 * @param {{ stopTimes: object[] }} feed
 * @param {{ id: string, routes: string[] }} stop
 * @param {number} nowSeconds POSIX time
 * @returns {{ route: string, headsign: string, tripId: string | undefined,
 *   passage: string | undefined,
 *   directionId: number | undefined, time: number, minutes: number,
 *   delaySeconds: number | undefined, realtime: boolean }[]}
 */
export function departuresFromFeed(feed, stop, nowSeconds) {
  const ids = new Set(stopByCode(stop.id)?.ids ?? []);
  const known = knownStop(stop.id);
  const trips = known?.trips;
  // A trip Transitous has not listed (later than the departures it gave)
  // still has its direction when its route goes one way only at the stop.
  const onlyHeadsign = (route) => {
    const headsigns = known?.routes?.find((entry) => entry.route === route)?.headsigns ?? [];
    return headsigns.length === 1 ? headsigns[0] : '';
  };
  const departures = [];
  for (const stopTime of feed.stopTimes) {
    if (!ids.has(stopTime.stopId)) continue;
    if (stopTime.tripScheduleRelationship === TRIP_SCHEDULE_RELATIONSHIP.CANCELED) continue;
    if (stopTime.scheduleRelationship === STOP_SCHEDULE_RELATIONSHIP.SKIPPED) continue;
    const event = stopTime.departure?.time ? stopTime.departure : stopTime.arrival;
    if (!event?.time) continue;
    if (event.time < nowSeconds - DEPARTED_GRACE_SECONDS) continue;
    const seen = trips?.get(stopTime.tripId);
    const route = routeLabel(stopTime.routeId) ?? seen?.route ?? '';
    if (!route && !missingRouteReported) {
      missingRouteReported = true;
      logger.warn('The real-time feed names no route for some trips: they show without a route.');
    }
    if (stop.routes.length > 0 && !stop.routes.includes(normalizeRoute(route))) continue;
    // A trip on a detour may come twice (ETS): as itself, and as the trip
    // modified, without a route. One departure, the one naming its route.
    const twin = departures.find(
      (departure) => stopTime.tripId && departure.tripId === stopTime.tripId,
    );
    if (twin) {
      if (!twin.route && route) twin.route = route;
      // A loop, not a second quay nor a trip listed twice.
      if (Math.abs(event.time - twin.time) >= LOOP_SECONDS) twin.comesBack = true;
      continue;
    }
    departures.push({
      route,
      // A feed naming the direction (NextBus) is the freshest word on it.
      headsign: stopTime.headsign
        ? tidyHeadsign(stopTime.headsign, route)
        : seen?.headsign || onlyHeadsign(route),
      tripId: stopTime.tripId,
      // No `passage`: the feed gives no rank, its times tell the calls of a loop apart.
      run: stopTime.tripId,
      severalStops: ids.size > 1,
      // A stop feed (NextBus) only lists the next predictions: a later call may be missing.
      comesBack: NETWORK.realtime?.stopFeed ? undefined : false,
      directionId: stopTime.directionId,
      time: event.time,
      minutes: Math.max(0, Math.floor((event.time - nowSeconds) / 60)),
      delaySeconds: event.delay,
      realtime: true,
    });
  }
  return departures.sort((a, b) => a.time - b.time);
}

/**
 * The predictions of one stop, for an operator read stop by stop
 * (`NETWORK.realtime.stopFeed`, the STL's Umo): at most once per refresh
 * interval and stop, and once for concurrent askers (the poll, a widget, a
 * scene) — a stop waiting for its slot of the spaced source is asked once.
 * Aged on the monotonic clock.
 * @type {Map<string, { mono: number, feed?: object, promise?: Promise<object> }>}
 */
const stopFeeds = new Map();

/** What the user reads when the feed says "later" (Umo `shouldRetry`). */
const FEED_BUSY_MESSAGE = {
  en: `The ${NETWORK.operator} real-time feed asks to try again later: the next refresh will.`,
  fr: `Le flux temps réel ${NETWORK.operator} demande de réessayer plus tard : le prochain rafraîchissement le fera.`,
};

/**
 * What the user reads when the feed refuses the stop or the network (Umo
 * <Error> without retry): the stop is not in the feed, or the feed was
 * withdrawn. Its own words go to the logs only.
 * @param {string} code
 */
const FEED_REFUSED_MESSAGE = (code) => ({
  en: `The ${NETWORK.operator} real-time feed has no predictions for stop ${code}: check the number on the sign; if every stop says so, the feed may have been withdrawn.`,
  fr: `Le flux temps réel ${NETWORK.operator} n’a pas de prévisions pour l’arrêt ${code} : vérifiez le numéro sur le panneau ; si tous les arrêts le disent, le flux a peut-être été retiré.`,
});

/**
 * What the user reads when the feed answers for other stop ids than the
 * table's (a new GTFS period renamed them): the integration needs its table
 * regenerated.
 * @param {string} code
 */
const FEED_OTHER_STOP_MESSAGE = (code) => ({
  en: `The ${NETWORK.operator} real-time feed answers stop ${code} under ids the integration does not know: update the integration.`,
  fr: `Le flux temps réel ${NETWORK.operator} répond pour l’arrêt ${code} sous des identifiants que l’intégration ne connaît pas : mettez l’intégration à jour.`,
});

/**
 * Read and parse the predictions of one stop, in the next slot of the
 * source.
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 * @param {{ id: string }} stop
 */
async function readStopFeed(config, stop) {
  const { stopFeed } = NETWORK.realtime;
  const url = stopFeed.url(stop.id);
  if (stopFeed.minIntervalMs) setSourceSpacing(url, stopFeed.minIntervalMs);
  const text = await readText(config, url, 'Predictions', stopFeed.maxBytes);
  try {
    const feed = stopFeed.parse(text, stopByCode(stop.id)?.ids ?? []);
    recordSourceAnswer(url);
    return feed;
  } catch (err) {
    if (!(err instanceof UmoFeedError)) throw err;
    if (err.retry) {
      // "Later" in a 200, or an unreadable answer: the source is left alone
      // like after a 429, longer at each one in a row.
      recordSourceFailure(url);
      throw new RealtimeApiError(`${NETWORK.operator} Predictions feed: ${err.message}`, {
        userMessage: FEED_BUSY_MESSAGE,
      });
    }
    recordSourceAnswer(url);
    throw new RealtimeApiError(`${NETWORK.operator} Predictions feed: ${err.message}`, {
      userMessage: err.otherStop ? FEED_OTHER_STOP_MESSAGE(stop.id) : FEED_REFUSED_MESSAGE(stop.id),
    });
  }
}

/**
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 * @param {{ id: string }} stop
 * @param {{ mono?: number }} [options] `mono`: the monotonic time of the
 *   decision, read once by the caller
 * @returns {Promise<{ stopTimes: object[], messages?: object[] }>}
 */
export async function getStopFeed(config, stop, { mono = monotonicNow() } = {}) {
  const maxAgeMs = config.departures_poll_frequency * 1000 * 0.9;
  const cached = stopFeeds.get(stop.id);
  if (cached?.feed && mono - cached.mono >= 0 && mono - cached.mono < maxAgeMs) {
    return cached.feed;
  }
  if (cached?.promise) return cached.promise;
  const promise = readStopFeed(config, stop)
    .then((feed) => {
      // Dated when the answer came, not when the slot was asked for.
      stopFeeds.set(stop.id, { mono: monotonicNow(), feed });
      return feed;
    })
    .catch((err) => {
      if (stopFeeds.get(stop.id)?.promise === promise) stopFeeds.delete(stop.id);
      throw err;
    });
  stopFeeds.set(stop.id, { mono, promise });
  return promise;
}

/**
 * The service messages of one stop, from its last read (no request): the
 * routes they concern and their text, or null when the stop was not read
 * successfully in the last refresh interval (unknown, never "no message").
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 * @param {{ id: string }} stop
 * @param {{ mono?: number }} [options]
 * @returns {{ routes: string[], text: string, priority: string }[] | null}
 */
export function stopMessages(config, stop, { mono = monotonicNow() } = {}) {
  const cached = stopFeeds.get(stop.id);
  const maxAgeMs = Math.max(config.departures_poll_frequency * 1000, 60_000) * 2;
  if (!cached?.feed || !Array.isArray(cached.feed.messages)) return null;
  if (mono - cached.mono < 0 || mono - cached.mono > maxAgeMs) return null;
  return cached.feed.messages;
}

/**
 * The upcoming departures of one watched stop (see `departuresFromFeed`).
 *
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 * @param {{ id: string, routes: string[] }} stop
 * @param {{ now?: number, mono?: number, stops?: { id: string }[] }} [options]
 *   `now` dates the countdowns (wall clock), `mono` ages the cache
 */
export async function fetchDepartures(
  config,
  stop,
  { now = Date.now(), mono = monotonicNow(), stops } = {},
) {
  const feed = NETWORK.realtime.stopFeed
    ? await getStopFeed(config, stop, { mono })
    : await getTripUpdates(config, {
        now,
        mono,
        stops: stops ?? [...config.watched.stops, ...polledStops, stop],
      });
  const nowSeconds = Math.floor(now / 1000);
  if (feed.timestamp && nowSeconds - feed.timestamp > STALE_FEED_SECONDS && !staleFeedReported) {
    staleFeedReported = true;
    logger.warn(
      `The ${NETWORK.operator} feed is ${Math.round((nowSeconds - feed.timestamp) / 60)} minutes ` +
        'old: the predictions may be out of date.',
    );
  }
  const departures = departuresFromFeed(feed, stop, nowSeconds);
  logger.debug(`Stop ${stopPlatformId(stop)}: ${departures.length} departure(s)`);
  return departures;
}
