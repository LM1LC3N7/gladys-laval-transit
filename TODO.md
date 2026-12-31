# TODO

## Decisions

- **Outage** (2026-12-31, from gladys-edmonton-transit): 3 failed reads in a row
  and 170 s since the first; the approaches are forgotten after 5 min of
  failures. The pauses of `src/api/http.js` (1, 2, 4… min after a 429 or a 5xx)
  make a failure of 4 min last about 7 min here: some thresholds are still lost
  then.
- **"Departure approaching" (2026-12-31)**: `src/scenes/triggers.js` follows a
  passage: one run, its calls less than 10 minutes apart when the code covers
  several stops. The memory is lost at a restart. An event Gladys refuses is not
  sent again. Umo gives no rank: the times tell the calls of a loop apart. No
  loop on 43 lines and 79 patterns read at Transitous on 2026-12-31. A bus due,
  gone from the feed, then back more than 10 minutes later is taken for a second
  call.
- **Version 0.1.0** set by hand in package.json, the lock, the manifest and
  `docker_image` (first release; the Release workflow takes over after).
- **Base**: gladys-mississauga-transit (published, APPROVED at lot 30, r1
  fixes in), copied whole: `src/app.js` tested outside `index.js`,
  `src/devices/outage.js`, growing pause per source after 429/5xx
  (`Retry-After` kept), bounded bodies, monotonic clock, category
  `transport`. The Umo reading follows gladys-ttc (same feed), rewritten for
  the STL (`parseUmoPredictions` in `src/network.js`): the route title gives
  the destination (the STL direction titles are "0"/"1"), the stop tag the
  stop, the messages are kept, an `<Error>` is thrown (never an empty
  board), a body without `</body>` is unreadable.
- **Access re-checked 2026-12-10**: `retro.umoiq.com/service/publicXMLFeed`
  answers 200 for `routeList`, `routeConfig`, `predictions&stopId=`,
  `predictionsForMultiStops` and `messages` with `a=stl`, no key. The STL
  open data page (read 2026-12-10) sends developers to it ("utilisez le
  paramètre a=stl") and keeps its GTFS-Realtime on request by e-mail: not
  asked. Umo terms (PDF "Public XML Feed", read 2026-12-10): non-exclusive
  licence to its customers, revocable at any time, no support, **polling at
  most once every 10 s** (access restricted otherwise), notices kept, no
  right in the Umo marks; 2 MB / 20 s per IP.
- **Spacing**: one request every **11 s** at most for the whole
  integration (`NETWORK.realtime.stopFeed.minIntervalMs`, a 1 s margin
  between starts: review r1 m4, the network latency may bring two requests
  closer on Umo's side; 10.5 s measured 10.49 s at arrival on loopback),
  on the monotonic clock, measured again from the start of the last request
  sent (a late timer never shortens the gap). The first request of a run
  waits 11 s: a restart (container restart, crash) never follows the last
  request of the previous run too closely, without a write to /data before
  each request. With N stops, each is read every max(interval, N × 11 s);
  the queue holds one entry per stop at most (one read in flight per stop,
  shared by the poll, the widget and the scene action). The widget keeps its
  own deadline ("loading" card) when its stop waits for a slot.
- **Default interval 30 s** (the brief), minimum 30 s.
- **Umo `<Error>`**: `shouldRetry="true"` (server not ready, "later") pauses
  the source like a 429 (1 min doubling over the "later" answers in a row, `recordSourceFailure`: review r1 m1);
  `false` (bad stop, agency withdrawn) is an error the user reads ("the feed
  may have been withdrawn"), without a pause, so the device goes to outage
  after about 3 minutes (999, "No data", messages unknown) and comes back by itself
  when the feed does. A 404/410 behaves the same, its own message ("not
  found … may have been withdrawn", review r1 m2). Never the old values.
- **Service messages**: on the stop device (feature key `messages`, forever,
  `keep_history: true`), one line "70, 58 : text · 12 : text", 300
  characters per message, 10 messages, 500 characters in all; control
  characters and numeric references cleaned. "No service message" only after
  a good read of the stop; outage: "Service messages unknown right now";
  `stopMessages` returns null (nothing published) when the last good read
  is older than twice the interval (60 s at least). The `messages` command
  (1.9 MB for the network) is not used.
- **No line status device**: the STL has no metro of its own, and the only
  network-wide source (`messages`) is far over the 256 KB bound. Manifest:
  no `watch_lines`, `lines_poll_frequency`, `line_status` widget,
  `get_line_status` action nor `line_status_changed` trigger (the shared code
  already skips them when `NETWORK.lines` is empty).
- **Stop table**: `gtfs/` from the STL static GTFS
  (`stlaval.ca/datas/opendata/GTF_STL.zip`), whose terms allow
  redistribution (non-exclusive, limited, revocable). The GTFS holds two
  service periods (`OCTO26…`, `JANV27…`); `NETWORK.gtfs.stableId` drops the
  prefix for `ids` and the route keys (what Umo speaks), `query` keeps the
  full ids for Transitous (one request per period, cached a day). Regenerate
  the table at each STL period change (`npm run update-stops`): a new
  period without a new table still works for the real time (same stable
  ids), Transitous descriptions may miss the new period.
- **No logo, cover without logo**: the STL open data terms reserve "toute
  marque officielle de la STL" to its prior written consent, and the Umo
  terms grant no right in the Umo marks. Generated cover in colours of its
  own. Trademark notice ("STL and its logo are trademarks of the Société de
  transport de Laval; unofficial, not affiliated nor endorsed") in README,
  docs/en.md, docs/fr.md and THIRD_PARTY_NOTICES.md.
- **Attribution**: "All data copyright Societe de transport de Laval" (the
  feed's own notice, without the year) in the README, both docs, the
  notices, the manifest intro, and the "Connected" status line
  (`NETWORK.attribution`); locked by `test/stops.test.js`.
- **Name** "Laval Transit" in the store (13 characters); device prefix
  "Laval – ", widget "Laval departures" / "Passages Laval", and every text
  names the network "Laval" (`NETWORK.operator`) — review r1, I1: the STL
  reserves its marks (the acronym included) to its prior written consent,
  so "STL" names nothing the user reads; `test/manifest.test.js` forbids
  `\bSTL\b` in the manifest and in the code outside comments. Kept: the
  repository name, the trademark notice, "All data copyright Societe de
  transport de Laval", and "STL" where the docs name the data source.
- **Umo answers that are not a board** (review r1, I2): any `<error`
  (any case, self-closed, unclosed, `'` or `"`) is an error; a body
  without any `<predictions>` or an HTML page is unreadable (pause, like a
  cut body); predictions only for stop ids outside the table are an error
  asking for an update. Never "no departure".
- **Parsing cost** (review r1, m7): pathological answers (thousands of
  unclosed `<prediction`) cost up to ~0.8 s of event loop, bounded by the
  256 KB body cap; the source is Umo. Not changed.
- **Language**: French by default (`NETWORK.defaultLanguage`), Laval being
  French-speaking; the STL messages are in French whatever the setting.
- **Tests**: no real response is committed; the Umo answers are written by
  `test/helpers/fixtures.js`. The spacing tests run in the real clock with
  the spacing scaled down (`setSpacingScale`, tests only); the other suites
  run without spacing (`stubFetch`).
- **Workflows**: the template's `.github/` is kept; nothing changed by hand.
- **Dockerfile**: copies `gtfs/`, `LICENSE` and `THIRD_PARTY_NOTICES.md`.
- **No `keywords`** in the manifest; `countries: ["CA"]` with
  `gladys_version: ">=5.3.0"`.

## Next

- `predictionsForMultiStops` would read every stop in one request (it needs
  the route tags of each stop: `routeConfig`, or the table): worth it if
  users watch many stops.
- Regenerate `gtfs/` when the STL publishes its next period (the archive of
  2026-12-09 ends on 2027-03-19).
- Port `setSourceSpacing` to gladys-ttc (same Umo feed, no spacing there).

## Next patch

Next patch (review r2 minors): test the counter reset after <Error shouldRetry="false">; keep shouldRetry when an <Error> attribute contains '>'; bound open-tag floods earlier.

Next patch: a description read on an incomplete list is kept one day without saying so (describeStop); redo the stop table at each period

Next patch: say in the docs (EN, FR) that after an outage a threshold may start late, and advise {{minutes}} in the message
