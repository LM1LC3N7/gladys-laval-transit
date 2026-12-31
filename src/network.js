// -----------------------------------------------------------------------------
// The transit network this integration serves: the STL (Société de transport
// de Laval, Québec), its buses.
//
// Everything that names the operator, its feeds or its lines lives here, so
// the rest of the code reads "the network", "the stop feed", "the lines" —
// and the sister integrations (TTC, MiWay, OC Transpo, RTC Québec…) differ
// from this one by this file, their gtfs/ folder and their texts, not by
// their logic.
// -----------------------------------------------------------------------------

/**
 * The Umo (formerly NextBus) public XML feed, which the STL itself sends the
 * developers to ("utilisez le paramètre a=stl"). No key, no account. Its terms
 * (Umo "Public XML Feed" document, v1.24): free, non-exclusive, revocable at
 * any time, no support, **at most one request every 10 seconds** (access cut
 * otherwise), the copyright notices of the data kept.
 */
const UMO_FEED = 'https://retro.umoiq.com/service/publicXMLFeed';

/** The notice every answer of the feed carries, kept wherever the data shows. */
export const ATTRIBUTION = 'All data copyright Societe de transport de Laval';

/**
 * The STL GTFS ids carry the service period they were published for:
 * "OCTO26CP47012" is the stop "CP47012" of the October 2026 timetable,
 * "OCTO2612E" the route "12E". The Umo feed speaks the ids without it, and
 * they outlive the period: the table keeps them so.
 * @param {string} id
 */
export function stableId(id) {
  return String(id ?? '').replace(/^[A-Z]{4}\d{2}(?=\w)/, '');
}

/** The months as the ids write them: the first four letters. */
const MONTHS = 'JANV FEVR MARS AVRI MAI JUIN JUIL AOUT SEPT OCTO NOVE DECE'.split(' ');

/**
 * The service period of a GTFS id as a number that grows with time: "JANV27…"
 * comes after "OCTO26…".
 * @param {string} id
 */
export function servicePeriod(id) {
  const [, month, year] = /^([A-Z]{4})(\d{2})(?=\w)/.exec(id) ?? [];
  return month ? Number(year) * 12 + MONTHS.indexOf(month) : 0;
}

// --- The Umo XML ---------------------------------------------------------------

/** The biggest answer read for one stop: a terminus with 20 routes is ~10 KB. */
export const UMO_MAX_BYTES = 256 * 1024;
/** The most predictions kept for one stop (the feed gives 5 per direction). */
const MAX_PREDICTIONS = 200;
/** The most service messages kept for one stop, and their length. */
const MAX_MESSAGES = 10;
export const MAX_MESSAGE_LENGTH = 300;

/** An error the feed answered in place of the predictions (`<Error>`). */
export class UmoFeedError extends Error {
  /**
   * @param {string} message the feed's own words, bounded
   * @param {{ retry: boolean, otherStop?: boolean }} details `retry`:
   *   `shouldRetry` of the feed, a passing condition (too many requests,
   *   server busy) rather than a wrong request, or an unreadable answer;
   *   `otherStop`: predictions only for stop ids the table does not know (a
   *   new GTFS period changed them)
   */
  constructor(message, { retry, otherStop = false }) {
    super(message);
    this.name = 'UmoFeedError';
    this.retry = retry;
    this.otherStop = otherStop;
  }
}

/** The most characters of an <Error> text read (the message keeps 200). */
const MAX_ERROR_TEXT = 2000;

/**
 * The <Error> of an answer, in any form: any case, self-closed, its text
 * longer than read, its closing tag missing. Null without one.
 * @param {string} text
 * @returns {UmoFeedError | null}
 */
function feedError(text) {
  const open = /<error\b([^>]*)>/i.exec(text);
  if (!open) return null;
  const selfClosed = open[1].trimEnd().endsWith('/');
  const { shouldRetry } = attributes(open[1]);
  const after = selfClosed
    ? ''
    : text.slice(open.index + open[0].length, open.index + open[0].length + MAX_ERROR_TEXT);
  const words = after.split(/<\/error\s*>/i)[0].replace(/<[^>]*>?/g, ' ');
  return new UmoFeedError(cleanText(unescapeXml(words), 200) || 'Umo error', {
    retry:
      String(shouldRetry ?? '')
        .trim()
        .toLowerCase() === 'true',
  });
}

// The attributes of one XML element: `name="value"` or `name='value'` pairs,
// unescaped.
const attributes = (text) => {
  const found = Object.create(null);
  const pairs = text.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g);
  for (const [, key, double, single] of pairs) {
    found[key] = unescapeXml(double ?? single);
  }
  return found;
};

// The five entities XML escapes, and the numeric ones ("&#10;" in a message).
const unescapeXml = (text) =>
  text
    .replace(/&#(\d{1,7});/g, (_, code) => safeChar(Number(code)))
    .replace(/&#x([\da-f]{1,6});/gi, (_, code) => safeChar(parseInt(code, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

// A character reference that names a control character or nothing: a space.
const safeChar = (code) =>
  code >= 0x20 &&
  code <= 0x10ffff &&
  !(code >= 0x7f && code <= 0x9f) &&
  !(code >= 0xd800 && code <= 0xdfff)
    ? String.fromCodePoint(code)
    : ' ';

/** A text of the feed made fit for a screen: one line, no control character, bounded. */
export function cleanText(value, max = MAX_MESSAGE_LENGTH) {
  const text = String(value ?? '')
    // eslint-disable-next-line no-control-regex -- the control characters are what is removed
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    // The bidirectional controls (U+202E reverses what follows) and the
    // invisible marks: a feed text shown on a device is never reordered.
    .replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * The route riders read in a Umo route tag: "12E" → "12", "17N" → "17",
 * "2O" → "2" (the STL suffixes the direction: E, O, N, S). A tag of another
 * shape is kept.
 * @param {string} tag
 */
export function routeOfTag(tag) {
  const match = /^(\d{1,4}[A-Z]?)([EONS])$/.exec(String(tag ?? ''));
  return match ? match[1] : String(tag ?? '');
}

/**
 * The destination in a Umo route title: "12 Pont-Viau" → "Pont-Viau",
 * "70 Métro Montmorency" → "Métro Montmorency". The STL direction titles are
 * "0" and "1": the route title is the one naming where the bus goes.
 * @param {string} title
 */
export function headsignOfTitle(title) {
  return cleanText(String(title ?? '').replace(/^\s*\d{1,4}[A-Z]?\s+/, ''), 80);
}

/**
 * The Umo predictions of one stop (`command=predictions&stopId=…`), in the
 * shape of decoded GTFS-Realtime stop time updates, which src/api/realtime.js
 * reads, plus the service messages the feed attaches to the stop's routes.
 *
 * The answer lists, per route (`routeTag`, `routeTitle`) at the stop
 * (`stopTag`, the GTFS stop_id without its period), per direction, the coming
 * vehicles: `epochTime` in milliseconds, `tripTag`. A route without coming
 * vehicles answers `dirTitleBecauseNoPredictions` and no <prediction>: a
 * valid empty board. An <Error> in any form (any case, self-closed, without
 * its closing tag) is not a board: it is thrown (`UmoFeedError`), so an
 * agency or a stop withdrawn from the feed shows as an outage, never as "no
 * departure". An answer without its <body> root, an HTML page, or a body
 * without any <predictions> is unreadable, never empty; predictions only for
 * stop ids other than `stopIds` (the table's ids of the stop) are refused.
 *
 * No dependency for a flat document of four element types: the elements are
 * read with regular expressions, each match bounded by the body size
 * (UMO_MAX_BYTES), so the reading stays linear.
 *
 * @param {string} xml
 * @param {string[]} [stopIds] the Umo stop tags of the stop asked for
 * @returns {{ timestamp: undefined, stopTimes: object[],
 *   messages: { route: string, text: string, priority: string }[] }}
 */
export function parseUmoPredictions(xml, stopIds = []) {
  const text = String(xml ?? '');
  const error = feedError(text);
  if (error) throw error;
  if (/<html\b/i.test(text) || !/<body\b[^>]*>/.test(text) || !/<\/body>\s*$/.test(text)) {
    throw new UmoFeedError('Umo answer without its <body>: unreadable or cut short', {
      retry: true,
    });
  }
  // A stop answers one <predictions> per route calling there, even without a
  // coming vehicle: a body without any is unreadable, never "no departure".
  const blocks = [
    ...text.matchAll(/<predictions\b([^>]*?)(?:\/>|>([\s\S]*?)<\/predictions>)/g),
  ].map((block) => ({ ...attributes(block[1]), inner: block[2] ?? '' }));
  if (!blocks.some((block) => block.routeTag && block.stopTag)) {
    throw new UmoFeedError('Umo answer without any <predictions>: unreadable', { retry: true });
  }
  const wanted = new Set(stopIds);
  if (wanted.size > 0 && !blocks.some((block) => wanted.has(block.stopTag))) {
    const tags = [...new Set(blocks.map((block) => block.stopTag))].join(', ');
    throw new UmoFeedError(
      `Umo predictions for other stop ids (${cleanText(tags, 80)}): the stop table may be out of date`,
      { retry: false, otherStop: true },
    );
  }
  const stopTimes = [];
  const messages = [];
  for (const block of blocks) {
    const { routeTag, routeTitle, stopTag, inner } = block;
    if (!routeTag || !stopTag) continue;
    const route = routeOfTag(routeTag);
    const headsign = headsignOfTitle(routeTitle);
    for (const prediction of inner.matchAll(/<prediction\b([^>]*)\/>/g)) {
      if (stopTimes.length >= MAX_PREDICTIONS) break;
      const { epochTime, tripTag, isDeparture } = attributes(prediction[1]);
      // Strict: an empty or decimal epoch is not a time.
      if (!/^\d{12,14}$/.test(epochTime ?? '')) continue;
      const event = { time: Math.floor(Number(epochTime) / 1000) };
      stopTimes.push({
        stopId: stopTag,
        routeId: routeTag,
        route,
        tripId: tripTag || undefined,
        headsign,
        tripScheduleRelationship: 0,
        scheduleRelationship: 0,
        ...(isDeparture === 'true' ? { departure: event } : { arrival: event }),
      });
    }
    for (const message of inner.matchAll(/<message\b([^>]*?)\/?>/g)) {
      const { text: words, priority } = attributes(message[1]);
      const clean = cleanText(words);
      if (!clean || messages.length >= MAX_MESSAGES) continue;
      const same = messages.find((entry) => entry.text === clean);
      if (same) {
        if (!same.routes.includes(route)) same.routes.push(route);
        continue;
      }
      messages.push({ routes: [route], text: clean, priority: priority ?? 'Normal' });
    }
  }
  return { timestamp: undefined, stopTimes, messages };
}

export const NETWORK = {
  /** The operator, as riders call it. */
  /**
   * The network, as the texts name it: the city, never the operator's marks
   * (the STL reserves them to its prior written consent; TODO.md "Decisions").
   */
  operator: 'Laval',
  /** The device names start with it: "Laval – Terminus Cartier Quai: 10". */
  stopPrefix: 'Laval – ',
  /** The language of the texts when the user did not choose one: Laval speaks French. */
  defaultLanguage: 'fr',
  /** STL stop codes are five digits ("46417"), never padded. */
  stopCodeDigits: null,

  /** The notice of the data, shown with it (status, documentation). */
  attribution: ATTRIBUTION,

  /**
   * The static GTFS the stop table (gtfs/stops.json, gtfs/routes.json) is
   * generated from, by `npm run update-stops`: the STL's own archive, under
   * the STL open data terms (non-exclusive, limited and revocable rights to
   * use, reproduce and redistribute the schedules and routes in GTFS format).
   */
  gtfs: {
    url: 'https://stlaval.ca/datas/opendata/GTF_STL.zip',
    termsUrl: 'https://stlaval.ca/a-propos/diffusion/donnees-ouvertes',
    // The names are already in mixed case ("Saint-Hubert / Saint-Eusèbe").
    stopName: (row) => String(row.stop_name ?? '').trim(),
    keepStop: () => true,
    scheduleOnlyRoutes: [],
    routeLabel: () => null,
    // The ids the real-time feed speaks: without the service period.
    stableId,
    servicePeriod,
  },

  /** The STL headsigns come from the Umo route titles, already tidied. */
  tidyHeadsign: (value) => value,

  /**
   * Transitous ids are the full GTFS ids behind this prefix:
   * `ca-qc-STL_OCTO26CP47112` (the period included: `query` keeps it).
   */
  transitousPrefix: 'ca-qc-STL_',

  /**
   * The STL real time, open: no key, no account. Read stop by stop from Umo
   * (`stopFeed`), never faster than one request every `minIntervalMs` for
   * the whole integration (src/api/http.js, `setSourceSpacing`). The STL
   * GTFS-Realtime feeds are on request by e-mail: not used.
   */
  realtime: {
    keyless: true,
    keyLabel: null,
    portal: 'https://stlaval.ca/a-propos/diffusion/donnees-ouvertes',
    tripUpdatesUrl: null,
    alertsUrl: null,
    stopFeed: {
      url: (code) => `${UMO_FEED}?command=predictions&a=stl&stopId=${encodeURIComponent(code)}`,
      parse: parseUmoPredictions,
      maxBytes: UMO_MAX_BYTES,
      /**
       * The Umo terms: one request every 10 s at most. 1 s of margin between
       * two starts: the network latency may bring two requests closer on
       * Umo's side than they left here.
       */
      minIntervalMs: 11_000,
      /** The service messages of the stop's routes come with the predictions. */
      messages: true,
    },
    /**
     * The request of one feed: nothing to add.
     * @param {string} url
     */
    authorize: (url) => ({ url, headers: {} }),
  },

  /** No metro nor tram line of its own: no line status device. */
  lines: [],
  linesName: { en: 'Lines', fr: 'Lignes' },

  /** No docked bike share of its own. */
  bike: null,

  /** The search example of the "Find a stop" answers: a network landmark. */
  examples: { search: 'Terminus Cartier' },
};
