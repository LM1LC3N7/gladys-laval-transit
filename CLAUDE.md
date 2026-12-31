# CLAUDE.md

Guidance for Claude Code (and any other contributor) working in this repository.

## What this project is

An **external Gladys Assistant integration** for the STL, the Société de
transport de Laval (Québec). It runs as a Docker container next to a Gladys
instance, talks to Gladys through the official SDK
(`@gladysassistant/integration-sdk`, v0.16), and publishes **read-only**
devices: one per watched stop (departures and the service messages of its
routes). The STL has no metro line of its own: no line status device
(`NETWORK.lines = []`).

Unofficial: not affiliated with nor endorsed by the STL or Umo. Data: the
STL static GTFS (shipped as a stop table in `gtfs/`, under the STL open data
terms), the STL predictions and service messages of the Umo public XML feed
(keyless, one request every 10 s at most, "All data copyright Societe de
transport de Laval" kept), and Transitous (directions, stop descriptions).
**No key anywhere. No STL logo** (the STL reserves its official marks to its
prior written consent; see TODO.md "Decisions").

**Inactive shared code.** The STL has no docked bike share (`NETWORK.bike` is
null) and no line status: `src/api/bikes.js`, `src/devices/bikeStation.js`,
`src/api/lines.js`, `src/devices/lineStatus.js`, the GTFS-Realtime decoder
and the `tripUpdatesUrl` path stay, unused, to keep the code identical to the
sister repositories, and so does the `scheduleOnly` timetable path.
`NETWORK.realtime.keyless` hides every key setting, button and message.

**Design goal: usable by somebody who is not technical.** Nothing to type to
start: the house location (`location: true`) gives the suggested stops, there
is no key, and the connection status line (`src/status.js`) says what to do
next. Keep it that way: every new setting needs a default that works, and
every failure a message that says what to do.

**Sister integrations.** `gladys-mississauga-transit` (the base of this one),
`gladys-ttc` (the same Umo feed, for Toronto), `gladys-translink`,
`gladys-octranspo`, `gladys-rtc-quebec`, `gladys-york-region-transit` and the
others share this code base, derived from `gladys-stm` (Montréal).
Everything that names the network lives in `src/network.js`, its data in
`gtfs/`, its texts in the manifest and the docs. Added here, for the sisters
too: the spacing of a source (`setSourceSpacing` in `src/api/http.js`), the
`stopFeed.maxBytes` / `minIntervalMs` / `messages` settings, the service
messages feature of the stop device, `NETWORK.gtfs.stableId` (ids without
their service period) and `NETWORK.attribution` in the status line.

## Commands

```bash
npm ci
npm test               # node --test --test-timeout=60000, no network access
npm run lint           # eslint
npm run format         # prettier --write .
npm run format:check   # what CI checks
npm run update-stops   # regenerate gtfs/ from the STL static GTFS (network)
node scripts/mutants.mjs   # mutants of scripts/mutants.json: each must fail the suite
npx github:GladysAssistant/integration-store .   # store admission checks
```

Run `npm test`, `npm run lint` and `npm run format:check` before every commit:
CI (`.github/workflows/ci.yml`) runs the three. The CI minutes are counted:
batch the pushes (one push a day at most, unless asked otherwise).

## Layout

```
index.js                      builds the SDK object, starts src/app.js
src/app.js                    SDK wiring: handlers, lifecycle, status (tested on a fake Gladys)
src/network.js                the network: operator, feeds, the Umo XML reader, lines, bike share
src/config.js                 defaults, type coercion, watch-list mini-syntax, request estimate
src/configLoader.js           getConfig() on `connected`, tried again until it answers
src/api/http.js               fetch with timeout, User-Agent, pause per source (/data), spacing, bounded bodies
src/api/stops.js              the stop table (gtfs/): code → stop_ids, search, nearby, route labels
src/api/gtfsRealtime.js       minimal GTFS-Realtime decoder (watched stops only; alerts)
src/api/realtime.js           operator feeds (key or open): departures, stop feed cache, messages, errors
src/api/lines.js              line status from the service alerts (GTFS-RT or translated JSON)
src/api/bikes.js              bike share GBFS client, per-cycle cache, station search
src/api/transitous.js         Transitous: departures of a stop code, descriptions
src/status.js                 the connection status line: what the user must do next
src/devices/index.js          device registry (typed + suggested + created) + manifest actions
src/devices/suggestions.js    the stops and bike stations closest to the house
src/devices/stop.js           one device per watched stop
src/devices/lineStatus.js     the line status device
src/devices/bikeStation.js    one device per watched bike station
src/devices/pollSchedule.js   drops the poll ticks inside the configured interval
src/devices/stateCache.js     drops the states that did not move since the last read
src/devices/publish.js        publishes only to the features the created device has
src/devices/readings.js       last reading per device, shared with the widgets
src/devices/refreshLoop.js    the container's own ticker over the created devices
src/devices/outage.js         3 failed reads and 3 min: unknown states, status line
src/scenes/triggers.js        scene events, computed between two polls of a device
src/scenes/actions.js         scene actions: a fresh read handed to the scene
src/widgets/index.js          dashboard widgets
scripts/update-stops.mjs      generates gtfs/ from the static GTFS (ZIP + CSV, no dependency)
gtfs/                         the stop table, shipped with the image
test/                         node:test suites; helpers: fake SDK, fetch stub, Umo XML and Transitous fixtures
docs/en.md, docs/fr.md        user documentation (re-hosted by Gladys)
gladys-assistant-integration.json   the store manifest
```

Keep the separation: `index.js` holds no transit logic, `src/api/` only reads
the sources, `src/devices/` only turns a reading into features, `src/scenes/`
and `src/widgets/` only turn a blueprint's `read` into events, outputs and
cards.

## Data sources: what is known and how

- **Static GTFS**: `stlaval.ca/datas/opendata/GTF_STL.zip` (5 MB), linked
  from `stlaval.ca/a-propos/diffusion/donnees-ouvertes` (terms: non-exclusive,
  limited, revocable rights to use, reproduce and redistribute the GTFS;
  official marks on prior written consent). Checked on the GTFS of
  2026-12-09 (valid 2026-10-31 to 2027-03-19): it holds two service periods,
  their ids prefixed `OCTO26` and `JANV27` ("OCTO26CP47012", "JANV2746417",
  routes "OCTO2612E"). The table keeps `ids` without the prefix
  (`NETWORK.gtfs.stableId`: "CP47012", "46417"; routes "12E" → "12"), which
  is what Umo speaks, and `query` with it (Transitous ids,
  `ca-qc-STL_OCTO26CP47012`): a description asks Transitous once per period.
  An id that answers 404 is left alone for 6 hours; the list may be incomplete only
  when the latest period of a pole is the one missing (`NETWORK.gtfs.servicePeriod`).
  2,792 stop codes (five digits, never padded), 161 route keys.
- **Real time**: `retro.umoiq.com/service/publicXMLFeed?command=predictions&a=stl&stopId=<code>`
  (2026-12-10: 200, `text/xml`, 1.7 KB for Terminus Cartier Quai: 10).
  One `<predictions>` per route at the stop (`routeTag` "70O", `routeTitle`
  "70 Métro Montmorency", `stopTag` "CP47012"), `dirTitleBecauseNoPredictions`
  when no vehicle comes, `<direction title="0|1">` (useless: the destination is
  in the route title), `<prediction epochTime=… tripTag=… isDeparture=…>`,
  and `<message text=… priority=…>` per route (detours, stops not served).
  An `<Error shouldRetry=…>` replaces the body on a bad stop or agency, or a
  server not ready. Terms (Umo "Public XML Feed" PDF, read 2026-12-10):
  non-exclusive licence, revocable, no support, polling at most once every
  10 s (access restricted otherwise), notices kept, no right in the marks;
  2 MB / 20 s per IP, 5 predictions per stop and route. The `messages`
  command (all routes) is 1.9 MB: not used, the stop messages come with the
  predictions. `routeConfig` and `predictionsForMultiStops` exist, unused.
- **GTFS-Realtime** of the STL: on request by e-mail only, not used.
- **The decoder** (`src/api/gtfsRealtime.js`) is the sisters' one,
  cross-checked against `gtfs-realtime-bindings` 2.2.0. Re-run such a check
  if you touch the wire-format code.
- **Transitous**: ids are `ca-qc-STL_<stop_id>` with the period
  (`ca-qc-STL_OCTO26CP47112`); `gtfsId` gives them back without it; a stop answers for the stops
  around it, filtered back to the code's own stop_ids. Usage policy: open-source non-commercial,
  User-Agent with a contact, stay light — keep the caches.
- **Politeness** (`src/api/http.js`): every request names the integration;
  a 429, a 5xx or no answer pauses that source (origin + path) for 1 minute
  doubling to 6 hours, never shorter than `Retry-After` (capped at 6 h);
  pauses run on the monotonic clock and are saved in `/data/pauses.json`
  dated on the wall clock; bodies are read up to 8 MB (errors 64 KB, a stop
  of the Umo feed 256 KB). A spaced source (`setSourceSpacing`: the Umo
  feed, 11 s) gives one slot at a time on the monotonic clock, checked
  again against the start of the last request sent; the first slot of a run
  comes one interval after the start; `stopSpacing` (shutdown) drops the
  requests waiting for a slot. An Umo `<Error shouldRetry="true">` pauses
  the feed like a 429 (`recordSourceFailure`).
- Requests in flight together that fail together are one failure
  (`failuresInARow`: only a request sent after the last failure adds to the
  count); a good answer already on its way keeps the pause and puts the count back
  to one. A stop of the Umo feed that failed lets the ones refused
  meanwhile go first (`takesTurns`, `mustYield`).
- "Departure approaching" fires once per passage (`passage` of a departure: its
  trip and its call at the stop) and threshold; the thresholds fired survive
  a long outage (5 min) and a configuration change (`forgetSceneReading`), not a
  restart.

## Conventions

- ES modules, Node >= 22, no runtime dependency besides the SDK. Do not add
  one without a strong reason (the 256 MB sandbox is why the GTFS-RT decoder is
  hand-written).
- Prettier decides formatting; ESLint decides the rest.
- Comments explain **why**, in full sentences, in English.
- Every user-visible string in the manifest, actions and widgets is bilingual
  (`{ en, fr }`); text features follow the `language` setting.
- **External ids, feature keys, manifest keys are forever**: Gladys keys the
  devices, their history, the scenes and the dashboards on them. The stop
  feature `messages` is one of them.
- **Features follow the core model.** Every feature has a numeric `min` and
  `max` (0/0 for text, `src/devices/featureRange.js`), `read_only` and
  `has_feedback`: Gladys answers HTTP 422 otherwise
  (`test/helpers/coreFeature.js` checks every device kind). Every device
  carries `poll_frequency` and `should_poll: true`: Gladys 5.3 polls them,
  and `src/devices/refreshLoop.js` covers the devices created before.
- **Created devices** are rebuilt from their params (`stop_code`, `routes`,
  `station_id`): never rename those params.
- **Versions belong to the Release workflow**: never edit `version` in
  `package.json` / the manifest, nor the `docker_image` tag, by hand.
- **Changelog**: every user-visible change adds a line under
  `## [Unreleased]` in `CHANGELOG.md`.
- **Never commit a personal stop**: use network landmarks in examples and
  tests (Terminus Cartier Quai: 10 = 47012 with the 70 and the 58, the house;
  Saint-Hubert / Saint-Eusèbe = 46417 and Saint-Hubert / Cartier = 41241 with
  the 12). Fixtures are synthetic (`test/helpers/fixtures.js`): never a real
  answer of the feed.
- Tests never touch the network: `test/helpers/stubFetch.js` routes `fetch`.
  They do read the real `gtfs/` table: a regeneration that drops a landmark
  shows there.

## Roadmap ideas

- Vehicle positions (Umo `vehicleLocations`), if a "where is my bus" feature
  is wanted: it would share the 10 s spacing.
- `predictionsForMultiStops` (one request for many stops) needs the route
  of each stop: it would lift the "one stop per 11 s" limit.
- Port the guards of `src/api/http.js` and `src/configLoader.js` to the
  sister repositories.
- Ask the Transitous team for an explicit OK before the integration gets many
  users (their policy asks to be contacted for heavy use).
- Screenshots in the user documentation.
