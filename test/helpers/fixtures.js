// -----------------------------------------------------------------------------
// Payloads shared by the suites, all synthetic: the Umo predictions are
// written here in the shape of the STL feed (retro.umoiq.com, `a=stl`), the
// Transitous ones follow api.transitous.org (trimmed to the fields the
// integration reads). No real answer is copied.
//
// Stops are landmarks of the stop table (gtfs/stops.json); the code is the
// number on the sign, the Umo stop tag the GTFS stop_id without its service
// period ("OCTO26CP47012" → "CP47012"):
//   47012   Terminus Cartier Quai: 10      tag CP47012   (routes 70, 58)
//   46417   Saint-Hubert / Saint-Eusèbe    tag 46417     (route 12)
//   41241   Saint-Hubert / Cartier         tag 41241     (route 12)
// The Umo route tags carry the direction ("70O", "12E"); the riders read the
// number ("70", "12").
// -----------------------------------------------------------------------------

import { NETWORK } from '../../src/network.js';

/** The landmarks: code, Umo stop tag, name. */
export const CARTIER = { code: '47012', tag: 'CP47012', name: 'Terminus Cartier Quai: 10' };
export const SAINT_EUSEBE = { code: '46417', tag: '46417', name: 'Saint-Hubert / Saint-Eusèbe' };
export const SAINT_HUBERT = { code: '41241', tag: '41241', name: 'Saint-Hubert / Cartier' };

/** The routes of the landmarks, as Umo names them. */
export const ROUTES = {
  70: { tag: '70O', title: '70 Métro Montmorency' },
  58: { tag: '58E', title: '58 Saint-Vincent-De-Paul' },
  12: { tag: '12E', title: '12 Pont-Viau' },
};

const escape = (text) =>
  String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/**
 * The Umo answer to `command=predictions&a=stl&stopId=…`: one <predictions>
 * per route, its predictions `minutes` from `now` (ms), its messages.
 *
 * @param {number} now ms
 * @param {{ minutes: number, route?: string, trip?: string, departure?: boolean }[]} entries
 * @param {{ stop?: { tag: string, name: string }, messages?: { route?: string, text: string }[],
 *   emptyRoutes?: string[] }} [options] `emptyRoutes`: routes at the stop without any
 *   coming vehicle
 */
export function umoPredictions(now, entries = [], options = {}) {
  const { stop = CARTIER, messages = [], emptyRoutes = [] } = options;
  const byRoute = new Map();
  for (const route of emptyRoutes) byRoute.set(route, []);
  for (const entry of entries) {
    const route = entry.route ?? '70';
    byRoute.set(route, [...(byRoute.get(route) ?? []), entry]);
  }
  for (const message of messages) {
    if (!byRoute.has(message.route ?? '70')) byRoute.set(message.route ?? '70', []);
  }
  const blocks = [...byRoute].map(([route, list]) => {
    const { tag, title } = ROUTES[route] ?? { tag: `${route}E`, title: `${route} Terminus` };
    const head =
      `<predictions agencyTitle="Societe de transport de Laval" routeTitle="${escape(title)}" ` +
      `routeTag="${tag}" stopTitle="${escape(stop.name)}" stopTag="${stop.tag}"` +
      (list.length === 0 ? ' dirTitleBecauseNoPredictions="0"' : '') +
      '>';
    const predictions = list
      .map(
        (entry, index) =>
          `  <prediction epochTime="${now + entry.minutes * 60_000}" seconds="${entry.minutes * 60}" ` +
          `minutes="${entry.minutes}" isDeparture="${entry.departure === false ? 'false' : 'true'}" ` +
          `dirTag="${tag}_0_var0" vehicle="1${index}" block="L1${index}" ` +
          `tripTag="${entry.trip ?? `${tag}T${index}`}" />`,
      )
      .join('\n');
    const notes = messages
      .filter((message) => (message.route ?? '70') === route)
      .map((message) => `<message text="${escape(message.text)}" priority="Normal"/>`)
      .join('\n');
    return [
      head,
      list.length > 0 ? `  <direction title="0">\n${predictions}\n  </direction>` : '',
      notes,
      '</predictions>',
    ]
      .filter(Boolean)
      .join('\n');
  });
  return (
    '<?xml version="1.0" encoding="utf-8" ?> \n' +
    '<body copyright="All data copyright Societe de transport de Laval 2026.">\n' +
    `${blocks.join('\n')}\n</body>\n`
  );
}

/** The Umo answer for an error (`shouldRetry`: a passing condition). */
export function umoError(text, shouldRetry = false) {
  return (
    '<?xml version="1.0" encoding="utf-8" ?> \n' +
    `<body copyright="All data copyright Societe de transport de Laval 2026.">\n` +
    `<Error shouldRetry="${shouldRetry}">\n  ${escape(text)}\n</Error>\n</body>\n`
  );
}

/**
 * The stub routes answering every stop of the Umo feed from a map of stop
 * code → XML (a function of the URL, for stubFetch).
 * @param {Record<string, string>} byCode
 */
export function umoRoute(byCode) {
  return (url) => {
    const code = new URL(url).searchParams.get('stopId');
    return byCode[code] ?? umoError(`Stop "${code}" is not valid`);
  };
}

// --- Transitous ---------------------------------------------------------------

/**
 * /v5/stoptimes for one stop: departures `minutes` from `now` (ms). The
 * default route is the 70, leaving from Terminus Cartier Quai: 10.
 */
export function stopTimesPayload(now, entries) {
  const iso = (ms) => new Date(ms).toISOString();
  const prefix = NETWORK.transitousPrefix;
  return {
    stopTimes: entries.map(
      (
        {
          minutes,
          routeId = 'OCTO2670O',
          shortName = '70',
          headsign = 'Métro Montmorency',
          stopId = 'OCTO26CP47012',
          delayMinutes = 0,
          cancelled = false,
          realTime = false,
          pickupType = 'NORMAL',
        },
        index,
      ) => ({
        place: {
          name: 'Terminus Cartier Quai: 10',
          stopId: `${prefix}${stopId}`,
          departure: iso(now + (minutes + delayMinutes) * 60_000),
          scheduledDeparture: iso(now + minutes * 60_000),
          pickupType,
        },
        realTime,
        headsign,
        tripId: `20261210_04:31_${prefix}T${index}`,
        routeId: `${prefix}${routeId}`,
        routeShortName: shortName,
        cancelled,
        tripCancelled: false,
      }),
    ),
  };
}
