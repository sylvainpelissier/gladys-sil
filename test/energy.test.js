import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  accumulate,
  addDays,
  dailyFromQuarters,
  dayToTimestamp,
  firstAvailableDay,
  toThirtyMinuteIntervals,
  zeroTotals,
} from '../src/energy.js';

const prices = { hp: 0.3, hc: 0.2, injection: 0.1 };

test('addDays does UTC math across month boundaries', () => {
  assert.equal(addDays('2026-11-30', 1), '2026-12-01');
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
});

test('dayToTimestamp stamps at noon UTC', () => {
  assert.equal(dayToTimestamp('2026-11-07'), '2026-11-07T12:00:00.000Z');
});

test('accumulate builds monotonic cumulative indexes and cost', () => {
  const daily = new Map([
    ['2026-11-07', { hp: 2, hc: 4, prod: 1 }],
    ['2026-11-08', { hp: 3, hc: 5, prod: 2 }],
  ]);
  const { records, lastDay, totals } = accumulate(daily, '2026-11-07', zeroTotals(), prices);

  assert.equal(records.length, 2);
  assert.equal(lastDay, '2026-11-08');

  // Day 1: import 6, hp 2, hc 4, prod 1, cost = 2*0.3 + 4*0.2 - 1*0.1 = 1.3
  assert.equal(records[0].idxImport, 6);
  assert.equal(records[0].idxHp, 2);
  assert.equal(records[0].idxHc, 4);
  assert.equal(records[0].idxOutput, 1);
  assert.equal(records[0].cost, 1.3);

  // Day 2 cumulative: import 14, hp 5, hc 9, prod 3,
  // cost += 3*0.3 + 5*0.2 - 2*0.1 = 1.7 -> 3.0
  assert.equal(records[1].idxImport, 14);
  assert.equal(records[1].idxHp, 5);
  assert.equal(records[1].idxHc, 9);
  assert.equal(records[1].idxOutput, 3);
  assert.equal(records[1].cost, 3);

  assert.deepEqual(totals, { idxImport: 14, idxOutput: 3, idxHp: 5, idxHc: 9, cost: 3 });
});

test('accumulate continues from previous totals (incremental poll)', () => {
  const daily = new Map([['2026-11-09', { hp: 1, hc: 1, prod: 0 }]]);
  const start = { idxImport: 14, idxOutput: 3, idxHp: 5, idxHc: 9, cost: 3 };
  const { records, totals } = accumulate(daily, '2026-11-09', start, prices);
  assert.equal(records.length, 1);
  assert.equal(totals.idxImport, 16);
  assert.equal(totals.idxHp, 6);
  // cost += 1*0.3 + 1*0.2 = 0.5 -> 3.5
  assert.equal(totals.cost, 3.5);
});

test('accumulate stops at the first missing day (no gap skipping)', () => {
  const daily = new Map([
    ['2026-11-07', { hp: 1, hc: 1, prod: 0 }],
    // 2026-11-08 is missing (not available yet)
    ['2026-11-09', { hp: 9, hc: 9, prod: 0 }],
  ]);
  const { records, lastDay } = accumulate(daily, '2026-11-07', zeroTotals(), prices);
  assert.equal(records.length, 1, 'must not jump over the gap');
  assert.equal(lastDay, '2026-11-07');
});

test('accumulate from an empty range yields nothing', () => {
  const { records, lastDay } = accumulate(new Map(), '2026-11-07', zeroTotals(), prices);
  assert.equal(records.length, 0);
  assert.equal(lastDay, null);
});

test('firstAvailableDay finds where the portal history starts', () => {
  const daily = new Map([
    ['2026-11-09', { hp: 1, hc: 0, prod: 0 }],
    ['2026-11-08', { hp: 1, hc: 0, prod: 0 }],
    ['2026-10-01', { hp: 1, hc: 0, prod: 0 }],
  ]);
  assert.equal(firstAvailableDay(daily, '2025-11-01'), '2026-10-01');
  assert.equal(firstAvailableDay(daily, '2026-10-02'), '2026-11-08');
  assert.equal(firstAvailableDay(daily, '2026-12-01'), null);
  assert.equal(firstAvailableDay(new Map(), '2026-01-01'), null);
});

test('toThirtyMinuteIntervals pairs the quarters into slots and ignores the feed-in', () => {
  const quarters = new Map([
    ['2026-08-18T00:00:00.000Z', { hp: 0, hc: 0.25, prod: 0 }],
    ['2026-08-18T00:15:00.000Z', { hp: 0, hc: 0.5, prod: 0 }],
    ['2026-08-18T09:30:00.000Z', { hp: 0.1, hc: 0, prod: 2 }],
  ]);
  assert.deepEqual(toThirtyMinuteIntervals(quarters), [
    { starts_at: '2026-08-18T00:00:00.000Z', kwh: 0.75 },
    { starts_at: '2026-08-18T09:30:00.000Z', kwh: 0.1 },
  ]);
});

test('dailyFromQuarters sums the readings per UTC day', () => {
  const quarters = new Map([
    ['2026-08-18T00:00:00.000Z', { hp: 1, hc: 2, prod: 0 }],
    ['2026-08-18T23:45:00.000Z', { hp: 1, hc: 0, prod: 3 }],
    ['2026-08-19T00:00:00.000Z', { hp: 0, hc: 1, prod: 0 }],
  ]);
  const days = dailyFromQuarters(quarters);
  assert.deepEqual(days.get('2026-08-18'), { hp: 2, hc: 2, prod: 3 });
  assert.deepEqual(days.get('2026-08-19'), { hp: 0, hc: 1, prod: 0 });
});
