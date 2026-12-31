# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Fixed

- The requests looking up the lines of a stop, sent together, count as one
  failure when they fail together: each one doubled the pause of the timetable
  source, up to 6 hours. A good answer already on its way does not lift a pause
  any more; it puts the count of failures back to one.
- Stops always in error no longer hold back the others: after a pause, the
  stops that failed less often are read first (two minutes at most).
- "Departure approaching" trigger: it fires once per departure and threshold. It could start a scene several
  times for one bus when the estimate went back and forth around the threshold (6, 5, 6, 5 minutes).
  An outage or a changed configuration does not announce the same bus again.
- The same trigger: a bus missing from one refresh, just when it crosses the threshold, now fires at
  the next one.
- The same trigger: a bus calling at two quays of a station that share one stop code, less than 10
  minutes apart, is announced once. A loop back at the stop later is announced again.
- The same trigger: when a trip calls twice at the stop, both passages are announced.
- The same trigger: a bus missing from the board, then back on it just after its departure, is not
  announced any more.

### Security

- `ws` 8.23.4 in the lock (GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525);
  the development tools updated there too (`npm audit`: 0).

## [0.1.2] - 2026-12-10

### Fixed

- Line status widget: the title showed "[object Object]".

## [0.1.1] - 2026-12-10

### Added

- First version, derived from gladys-mississauga-transit (the code base shared
  with gladys-ttc, gladys-stm and the other Canadian networks).
- Next departures of every Laval stop, in real time, without any key or
  account: the Umo public XML feed of the STL, read stop by stop, one request
  every 11 s at most for the whole integration (the feed's terms ask for 10 s).
- A "Service messages" feature on each stop: the detours and stops not served
  the STL attaches to the routes of the stop, read with the predictions.
- Stops near the house suggested in the Discover tab; stop search by name or
  number; departures widget; "departure approaching" scene trigger and "read
  the next departures" scene action.
- "All data copyright Societe de transport de Laval" in the status line, the
  manifest and the documentation.

[Unreleased]: https://github.com/LM1LC3N7/gladys-laval-transit/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/LM1LC3N7/gladys-laval-transit/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-laval-transit/releases/tag/v0.1.1
