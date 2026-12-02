import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLoadUrl, parseDailyRows, parseQuarterRows } from '../src/sil.js';

test('buildLoadUrl encodes the Cube.js query with range, granularity and registers', () => {
  const url = buildLoadUrl(['1529542', '1529543'], '2026-11-07', '2026-11-14');
  assert.ok(url.startsWith('https://www.lausanne.ch/eb2sil-ui/diamond-smart-data/load?'));
  const query = JSON.parse(new URL(url).searchParams.get('query'));
  assert.equal(query.timeDimensions[0].granularity, 'day');
  assert.deepEqual(query.timeDimensions[0].dateRange, ['2026-11-07', '2026-11-14']);
  const registerFilter = query.filters.find(
    (f) => f.member === 'MeterReading.dvLogicalregisternumber',
  );
  assert.deepEqual(registerFilter.values, ['1529542', '1529543']);
  assert.equal(new URL(url).searchParams.get('queryType'), 'multi');
});

test('parseDailyRows buckets hp/hc into import and pr into production', () => {
  const rows = [
    {
      'MeterReading.typehour': 'hc',
      'MeterReading.mrReadingtimestamp.day': '2026-11-07T00:00:00.000',
      'MeterReading.mrReadingvalue': '41.92',
    },
    {
      'MeterReading.typehour': 'hp',
      'MeterReading.mrReadingtimestamp.day': '2026-11-07T00:00:00.000',
      'MeterReading.mrReadingvalue': '7.27',
    },
    {
      'MeterReading.typehour': 'pr',
      'MeterReading.mrReadingtimestamp.day': '2026-11-07T00:00:00.000',
      'MeterReading.mrReadingvalue': '0.998',
    },
    {
      'MeterReading.typehour': 'hc',
      'MeterReading.mrReadingtimestamp.day': '2026-11-08T00:00:00.000',
      'MeterReading.mrReadingvalue': '50.47',
    },
  ];
  const map = parseDailyRows(rows);
  assert.deepEqual(map.get('2026-11-07'), { hp: 7.27, hc: 41.92, prod: 0.998 });
  assert.deepEqual(map.get('2026-11-08'), { hp: 0, hc: 50.47, prod: 0 });
});

test('parseDailyRows ignores unknown tariff codes and malformed rows', () => {
  const rows = [
    {
      'MeterReading.typehour': 'mystery',
      'MeterReading.mrReadingtimestamp.day': '2026-11-07T00:00:00.000',
      'MeterReading.mrReadingvalue': '99',
    },
    {
      'MeterReading.typehour': 'hp',
      'MeterReading.mrReadingtimestamp.day': 'bad',
      'MeterReading.mrReadingvalue': '1',
    },
    {
      'MeterReading.typehour': 'hp',
      'MeterReading.mrReadingtimestamp.day': '2026-11-07T00:00:00.000',
      'MeterReading.mrReadingvalue': 'NaN',
    },
  ];
  const map = parseDailyRows(rows);
  assert.equal(map.size, 0);
});

test('parseDailyRows maps single-tariff (hs) into the HP bucket', () => {
  const rows = [
    {
      'MeterReading.typehour': 'hs',
      'MeterReading.mrReadingtimestamp.day': '2026-11-07T00:00:00.000',
      'MeterReading.mrReadingvalue': '10',
    },
  ];
  assert.deepEqual(parseDailyRows(rows).get('2026-11-07'), { hp: 10, hc: 0, prod: 0 });
});

test('buildLoadUrl asks the 15-minute readings in UTC', () => {
  const url = buildLoadUrl(['1'], '2026-08-18', '2026-08-18', 'minute');
  const query = JSON.parse(new URL(url).searchParams.get('query'));
  assert.equal(query.timeDimensions[0].granularity, 'minute');
  assert.equal(query.timezone, 'UTC');
});

test('parseQuarterRows keys the readings by UTC instant and bucket', () => {
  const rows = [
    {
      'MeterReading.typehour': 'hc',
      'MeterReading.mrReadingtimestamp.minute': '2026-08-18T00:15:00.000',
      'MeterReading.mrReadingvalue': '0.25',
    },
    {
      'MeterReading.typehour': 'pr',
      'MeterReading.mrReadingtimestamp.minute': '2026-08-18T00:15:00.000',
      'MeterReading.mrReadingvalue': '0.1',
    },
    {
      'MeterReading.typehour': 'hp',
      'MeterReading.mrReadingtimestamp.minute': 'garbage',
      'MeterReading.mrReadingvalue': '1',
    },
  ];
  const map = parseQuarterRows(rows);
  assert.equal(map.size, 1);
  assert.deepEqual(map.get('2026-08-18T00:15:00.000Z'), { hp: 0, hc: 0.25, prod: 0.1 });
});
