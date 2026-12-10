// -----------------------------------------------------------------------------
// The stop table (gtfs/) and the script that generates it.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import {
  fold,
  normalizeRoute,
  routeLabel,
  searchStops,
  stopByCode,
  stopsNear,
} from '../src/api/stops.js';
import {
  buildRoutes,
  buildStops,
  parseCsv,
  routeLabel as gtfsRouteLabel,
  zipEntries,
} from '../scripts/update-stops.mjs';
import { NETWORK } from '../src/network.js';

/** Capitals read in mixed case: the shared helper of the sisters (unused by the STL). */
const tidyName = (text) =>
  String(text)
    .toLowerCase()
    .replace(/(^|[\s/(&-])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase());

test('a stop code gives its name, its position and its GTFS stop_ids', () => {
  const stop = stopByCode('47012');
  assert.equal(stop.name, 'Terminus Cartier Quai: 10');
  // The Umo stop tag: the GTFS stop_id without its service period.
  assert.deepEqual(stop.ids, ['CP47012']);
  // Transitous speaks the GTFS of the day: every period of the archive.
  assert.ok(stop.query.length >= 1);
  assert.ok(
    stop.query.every((id) => /^[A-Z]{4}\d{2}CP47012$/.test(id)),
    stop.query.join(),
  );
  assert.equal(stop.scheduleOnly, false);
  assert.deepEqual(stopByCode('46417').ids, ['46417']);
  assert.equal(stopByCode(' 46417 '), stopByCode('46417'));
  // Never padded: STL codes have five digits.
  assert.equal(stopByCode('6417'), null);
  assert.equal(stopByCode('CP47012'), null);
  assert.equal(stopByCode('00000'), null);
});

test('route ids become the labels riders use', () => {
  // The Umo route tags: the number and the direction.
  assert.equal(routeLabel('70O'), '70');
  assert.equal(routeLabel('12E'), '12');
  assert.equal(routeLabel('17N'), '17');
  assert.equal(routeLabel('151S'), '151');
  assert.equal(routeLabel('nope'), null);
  // No service period in the table.
  assert.equal(routeLabel('OCTO2612E'), null);
  assert.equal(normalizeRoute(' 070 '), '70');
  assert.equal(normalizeRoute('0'), '0');
  assert.equal(normalizeRoute('45a'), '45A');
});

test('the stops near a point come closest first, within the radius', () => {
  // Terminus Cartier, platform 10.
  const near = stopsNear({ lat: 45.559947, lon: -73.682404 }, 150);
  assert.ok(near.length > 1);
  assert.ok(near.every((stop) => stop.distance <= 150));
  assert.deepEqual(
    near.map((stop) => stop.distance),
    [...near.map((stop) => stop.distance)].sort((a, b) => a - b),
  );
  assert.equal(near[0].code, '47012');
});

test('the search matches every word of the query, or the code itself', () => {
  const codes = searchStops('saint hubert saint eusebe').map((stop) => stop.code);
  assert.ok(codes.includes('46417'), codes.join());
  assert.equal(searchStops('47012')[0].code, '47012');
  assert.ok(searchStops('terminus cartier').length > 1);
  assert.deepEqual(searchStops('   '), []);
  assert.equal(fold('Côte-des-Neiges'), 'cote des neiges');
});

test('the STL names are kept as written; the route label is the short name', () => {
  assert.equal(
    NETWORK.gtfs.stopName({ stop_name: ' Saint-Hubert / Saint-Eusèbe ' }),
    'Saint-Hubert / Saint-Eusèbe',
  );
  assert.equal(tidyName('HURONTARIO / EGLINTON'), 'Hurontario / Eglinton');
  assert.equal(
    gtfsRouteLabel({ route_id: 'OCTO2612E', route_short_name: '12', route_long_name: 'Pont-Viau' }),
    '12',
  );
});

test('the CSV parser handles quotes, commas in fields and a byte order mark', () => {
  const rows = parseCsv('﻿stop_id,stop_name\r\n1,"Main St, ""North"""\n2,Plain\n');
  assert.deepEqual(rows, [
    { stop_id: '1', stop_name: 'Main St, "North"' },
    { stop_id: '2', stop_name: 'Plain' },
  ]);
});

test('the stop table groups the platforms of a station under its code', () => {
  const rows = parseCsv(
    [
      'stop_id,stop_code,stop_name,stop_lat,stop_lon,location_type,parent_station',
      'S,3009,RIDEAU,45.4262,-75.6917,1,',
      'A,3009,RIDEAU A,45.4261,-75.6916,0,S',
      'B,3009,RIDEAU B,45.4263,-75.6918,0,S',
      'E,,RIDEAU ENTRANCE,45.4263,-75.6918,2,S',
      'X,0513,WOODROFFE / STRANDHERD,45.27,-75.75,0,',
      'Y,0513,STRANDHERD / WOODROFFE,45.27,-75.75,0,',
      'Z,,NO CODE,45,-75,0,',
    ].join('\n'),
  );
  const stops = buildStops(rows, (row) => row.stop_name);
  // The STL ids carry their service period: the real-time ids lose it.
  const stl = buildStops(
    parseCsv(
      [
        'stop_id,stop_code,stop_name,stop_lat,stop_lon,location_type',
        'OCTO26CP47012,47012,Terminus Cartier Quai: 10,45.5599,-73.6824,0',
        'JANV27CP47012,47012,Terminus Cartier Quai: 10,45.5599,-73.6824,0',
      ].join('\n'),
    ),
    (row) => row.stop_name,
    new Set(),
    NETWORK.gtfs.stableId,
  );
  assert.deepEqual(stl, [
    [
      '47012',
      'Terminus Cartier Quai: 10',
      45.5599,
      -73.6824,
      ['CP47012'],
      ['OCTO26CP47012', 'JANV27CP47012'],
    ],
  ]);
  assert.deepEqual(
    buildRoutes(
      [
        { route_id: 'OCTO2612E', route_short_name: '12' },
        { route_id: 'JANV2712E', route_short_name: '12' },
      ],
      NETWORK.gtfs.stableId,
    ),
    { 12: '12', '12E': '12' },
  );
  assert.deepEqual(stops, [
    ['0513', 'WOODROFFE / STRANDHERD', 45.27, -75.75, ['X', 'Y'], ['X', 'Y']],
    ['3009', 'RIDEAU', 45.4262, -75.6917, ['S', 'A', 'B'], ['S']],
  ]);
  assert.equal(gtfsRouteLabel({ route_id: '1', route_short_name: '099' }), '99');
  // A network versioning its route_ids (ETS): the short name maps too.
  assert.deepEqual(
    buildRoutes([
      { route_id: '201-20786', route_short_name: '201' },
      { route_id: '201-20801', route_short_name: '201' },
      { route_id: '7', route_short_name: '7' },
    ]),
    { 7: '7', 201: '201', '201-20786': '201', '201-20801': '201' },
  );
  assert.equal(
    gtfsRouteLabel({ route_id: '2', route_short_name: '', route_long_name: 'Expo Line' }),
    'Expo Line',
  );
});

test('the ZIP reader finds a deflated file in an archive', () => {
  const name = Buffer.from('stops.txt');
  const content = Buffer.from('stop_id\n1\n');
  const data = deflateRawSync(content);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0, 42);
  const centralOffset = local.length + name.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(centralOffset, 16);
  const zip = Buffer.concat([local, name, data, central, name, end]);
  const entries = zipEntries(zip);
  assert.equal(entries.get('stops.txt')().toString(), 'stop_id\n1\n');
  assert.throws(() => zipEntries(Buffer.alloc(40)), /Not a ZIP/);
});

test('the STL open data terms travel with the data and every text', async () => {
  const { readFileSync } = await import('node:fs');
  const url = NETWORK.gtfs.termsUrl;
  assert.equal(url, 'https://stlaval.ca/a-propos/diffusion/donnees-ouvertes');
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  for (const path of ['README.md', 'docs/en.md', 'docs/fr.md', 'THIRD_PARTY_NOTICES.md']) {
    assert.ok(read(path).includes(url), `${path} lacks the terms URL`);
    // The Umo terms: the copyright notice of the data kept.
    assert.ok(read(path).includes(NETWORK.attribution), `${path} lacks the notice`);
  }
  for (const path of ['gtfs/stops.json', 'gtfs/routes.json']) {
    assert.equal(JSON.parse(read(path)).terms, url, `${path} lacks the terms field`);
  }
  assert.ok(read('scripts/update-stops.mjs').includes('NETWORK.gtfs.termsUrl'));
});
