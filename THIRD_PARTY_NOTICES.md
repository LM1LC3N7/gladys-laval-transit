# Third-party notices

Laval Transit for Gladys (gladys-laval-transit)
Copyright 2026 the gladys-laval-transit contributors, Apache License 2.0
(see LICENSE).

## Code

This product includes software adapted from:

- gladys-transport-commun-lyonnais
  (https://github.com/prohand/gladys-transport-commun-lyonnais), licensed
  under the Apache License 2.0: src/devices/pollSchedule.js, stateCache.js,
  readings.js, featureRange.js, publish.js, refreshLoop.js, and the
  structure of index.js, src/devices/index.js, src/scenes/ and src/widgets/.
- integration-template-js
  (https://github.com/GladysAssistant/integration-template-js), licensed
  under the Apache License 2.0: the GitHub workflows, the release script, the
  Dockerfile and the lint configuration.
- gladys-mississauga-transit
  (https://github.com/LM1LC3N7/gladys-mississauga-transit), gladys-ttc and
  their sister integrations, licensed under the Apache License 2.0: the rest
  of the code.

The only runtime dependency, @gladysassistant/integration-sdk, is licensed
under the Apache License 2.0.

## Data

All data copyright Societe de transport de Laval.

This product includes data derived from the STL static GTFS
(gtfs/stops.json, gtfs/routes.json), which the Société de transport de Laval
lets anyone use, reproduce and redistribute under its open data terms:
https://stlaval.ca/a-propos/diffusion/donnees-ouvertes

Non-exclusive, limited and revocable rights; the STL keeps every right, title
and interest in the information, its copyright included; the information is
provided "as is", without warranty, and the STL may change or withdraw it at
any time without notice. No official mark of the STL is used.

Data sources (not distributed with this software):

- STL static GTFS (https://stlaval.ca/datas/opendata/GTF_STL.zip);
- STL real-time predictions and service messages, read from the Umo public
  XML feed (https://retro.umoiq.com/service/publicXMLFeed, agency `stl`),
  under the Umo "Public XML Feed" terms: free, non-exclusive licence,
  revocable at any time, one request every 10 seconds at most, copyright
  notices kept, no right in the Umo marks and logos;
- Transitous (https://transitous.org/sources/), community routing service
  built on the STL timetables and OpenStreetMap (© OpenStreetMap
  contributors, ODbL).

## Trademarks

STL and its logo are trademarks of the Société de transport de Laval; Umo
is a trademark of its owner. This integration is unofficial, not affiliated
with nor endorsed by the STL or Umo.
