# Laval Transit for Gladys

External integration for [Gladys Assistant](https://gladysassistant.com) that
brings the STL, the Société de transport de Laval (Québec), into your smart
home:

- **next Laval bus departures in real time** for every stop;
- **service messages** of the routes of each stop (detours, stops not
  served), as the STL attaches them to its predictions.

All data copyright Societe de transport de Laval.

**Nothing to configure, no key, no account:** the integration reads the
location of the house from Gladys and offers the closest stops in the
Discover tab, named the way people know them ("Laval – Terminus Cartier Quai:
10 (70 → Métro Montmorency)").

**Unofficial**: not affiliated with, nor endorsed by, the STL or Umo. STL and
its logo are trademarks of the Société de transport de Laval; no STL logo is
used (the STL open data terms reserve its official marks to its prior
written consent). Stop list under the STL
[open data terms](https://stlaval.ca/a-propos/diffusion/donnees-ouvertes).

User documentation: [français](docs/fr.md) · [English](docs/en.md).

## What you get in Gladys

| Kind                  | Content                                                          |
| --------------------- | ---------------------------------------------------------------- |
| Devices               | one per stop (minutes to wait, route, summary, service messages) |
| Dashboard widgets     | departures board                                                 |
| Scene triggers        | departure approaching (1–15 min)                                 |
| Scene actions         | read the next departures of a stop                               |
| Configuration buttons | find a stop by name                                              |

Requires Gladys **5.3.0** or later.

## How it works

- **The stop table** (`gtfs/stops.json`, `gtfs/routes.json`) is generated
  from the STL static GTFS (`stlaval.ca/datas/opendata/GTF_STL.zip`) by
  `npm run update-stops` and ships with the image. It answers the stop search
  and the "near my home" suggestions without any request. The STL ids carry
  their service period ("OCTO26CP47012"); the table keeps them without it
  ("CP47012"), as the real-time feed speaks them.
- **Departures and service messages**: the Umo public XML feed of the STL
  (`retro.umoiq.com/service/publicXMLFeed?command=predictions&a=stl&stopId=…`,
  open, no key), which the STL open data page points developers to. Read
  stop by stop, every 30 s by default; **one request every 11 s at most for
  the whole integration**, counted between starts (the Umo terms ask for
  10 s: 1 s of margin for the network latency), the first one 11 s after
  the start, so a restart never follows the last request too closely.
  A request waiting for its slot is dropped at shutdown. An `<Error>` of the
  feed, in any form (any case, self-closed, unclosed), a body without any
  `<predictions>` or an HTML page is never read as an empty board: "try
  later" (`shouldRetry`) and an unreadable answer pause the feed like a 429
  (1, 2, 4… min in a row), any other error (stop unknown, agency withdrawn,
  HTTP 404/410) shows as an outage, and predictions under other stop ids
  than the table's ask for an update of the integration. The STL GTFS-Realtime feeds (on request by e-mail) are
  not used.
- **Directions and stop descriptions**: [Transitous](https://transitous.org/sources/).
- **Politeness**: a User-Agent naming the integration, bodies bounded
  (256 KB for a stop), and a pause per source after a 429, a 5xx or no
  answer (1 minute doubling up to 6 hours, `Retry-After` kept), saved in
  `/data/pauses.json`.

## Development

```bash
npm install
npm test               # node --test, no network access
npm run lint           # ESLint
npm run format:check   # Prettier, as the CI runs it
npm run update-stops   # regenerate gtfs/ from the STL static GTFS
node scripts/mutants.mjs   # the mutants of scripts/mutants.json, each must fail a test
npx github:GladysAssistant/integration-store .   # store admission checks
```

The project follows the official
[integration template](https://github.com/GladysAssistant/integration-template-js):
Node 22+, ES modules, the Gladys SDK as the only runtime dependency, a Docker
image published to GHCR by the Release workflow. It shares its code with
[gladys-mississauga-transit](https://github.com/LM1LC3N7/gladys-mississauga-transit),
[gladys-ttc](https://github.com/LM1LC3N7/gladys-ttc) (the same Umo feed) and
the other Canadian networks: the network lives in `src/network.js`. See
[CLAUDE.md](CLAUDE.md) for the architecture and the conventions.

### Publishing a version

1. In GitHub: **Actions → Release → Run workflow**. It bumps the version
   everywhere, rolls the changelog, tags, builds the multi-arch image
   (`linux/amd64`, `linux/arm64`) and creates the GitHub Release.
2. The first time only: make the GHCR package **public**
   (`github.com/LM1LC3N7/gladys-laval-transit/pkgs/container/gladys-laval-transit`
   → Package settings → Change visibility). The store refuses an image it
   cannot pull.
3. Add the topic `gladys-assistant-integration` to the repository: the store
   indexer picks the integration up within the hour.

## Data and licences

- Real time and service messages: the STL feed published by Umo, under the
  Umo "Public XML Feed" terms (free, non-exclusive, revocable at any time,
  one request every 10 seconds at most, copyright notices kept: All data
  copyright Societe de transport de Laval; no right in the Umo marks).
- Stop list: the STL static GTFS, under the STL
  [open data terms](https://stlaval.ca/a-propos/diffusion/donnees-ouvertes)
  (non-exclusive, limited and revocable rights to use, reproduce and
  redistribute; "as is"; may be changed or withdrawn at any time).
- Directions and stop descriptions: [Transitous](https://transitous.org/sources/)
  (free community service; the integration sends a User-Agent naming it and
  caches every description for a day).
- Code: Apache License 2.0. Parts of `src/devices/` are adapted from
  [prohand/gladys-transport-commun-lyonnais](https://github.com/prohand/gladys-transport-commun-lyonnais)
  (Apache-2.0), see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
