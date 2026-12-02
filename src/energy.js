// -----------------------------------------------------------------------------
// Energy shaping, PURE (no SDK, no network, no clock surprises):
//
//   - the 15-minute readings become 30-minute consumption intervals, the form
//     Gladys prices with the energy contract (HP/HC rules apply per slot);
//   - the daily feed-in becomes a cumulative index (accumulate).
//
// The cost is NOT computed here: the Gladys core derives it from the contract
// the user attaches to the meter.
// -----------------------------------------------------------------------------

const THIRTY_MINUTES_MS = 30 * 60 * 1000;
const round4 = (value) => Math.round(value * 10_000) / 10_000;

/**
 * Group the 15-minute readings into 30-minute grid IMPORT intervals (HP + HC;
 * the feed-in is not a consumption), in the shape publishEnergyConsumption
 * takes. A slot holding a single reading (day still being published) is kept:
 * the next sync re-publishes it complete and the core upserts it.
 * @param {Map<string, { hp: number, hc: number, prod: number }>} quarters
 *   keyed by the UTC ISO start of each reading
 * @returns {Array<{ starts_at: string, kwh: number }>} sorted by starts_at
 */
export function toThirtyMinuteIntervals(quarters) {
  const slots = new Map();
  for (const [at, { hp = 0, hc = 0 }] of quarters) {
    const start = Math.floor(Date.parse(at) / THIRTY_MINUTES_MS) * THIRTY_MINUTES_MS;
    slots.set(start, (slots.get(start) ?? 0) + hp + hc);
  }
  return [...slots]
    .sort(([a], [b]) => a - b)
    .map(([start, kwh]) => ({ starts_at: new Date(start).toISOString(), kwh: round4(kwh) }));
}

/**
 * Sum the 15-minute readings per UTC day.
 * @param {Map<string, { hp: number, hc: number, prod: number }>} quarters
 * @returns {Map<string, { hp: number, hc: number, prod: number }>} keyed by YYYY-MM-DD
 */
export function dailyFromQuarters(quarters) {
  const days = new Map();
  for (const [at, { hp = 0, hc = 0, prod = 0 }] of quarters) {
    const day = at.slice(0, 10);
    const entry = days.get(day) ?? { hp: 0, hc: 0, prod: 0 };
    entry.hp += hp;
    entry.hc += hc;
    entry.prod += prod;
    days.set(day, entry);
  }
  return days;
}

/** Zeroed cumulative totals, the starting point of a from-scratch backfill. */
export function zeroTotals() {
  return { idxImport: 0, idxOutput: 0, idxHp: 0, idxHc: 0, cost: 0 };
}

/**
 * Add days to a YYYY-MM-DD date (UTC math, no DST drift).
 * @param {string} day YYYY-MM-DD
 * @param {number} n
 * @returns {string} YYYY-MM-DD
 */
export function addDays(day, n) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

/**
 * The instant a daily cumulative value is stamped at. Noon UTC lands on the
 * right calendar day for the Europe/Zurich timezone, so day buckets are clean.
 * @param {string} day YYYY-MM-DD
 * @returns {string} ISO timestamp
 */
export function dayToTimestamp(day) {
  return `${day}T12:00:00.000Z`;
}

const round3 = (value) => Math.round(value * 1000) / 1000;
const round2 = (value) => Math.round(value * 100) / 100;

/**
 * Earliest day of the map on or after `fromDay`, or null when there is none.
 * A from-scratch import starts there: the portal keeps a limited history (and a
 * meter may be newer than the requested start), so the first requested days
 * are often missing without being a gap.
 * @param {Map<string, unknown>} dailyMap keyed by YYYY-MM-DD
 * @param {string} fromDay YYYY-MM-DD
 * @returns {string|null}
 */
export function firstAvailableDay(dailyMap, fromDay) {
  let first = null;
  for (const day of dailyMap.keys()) {
    if (day >= fromDay && (first === null || day < first)) {
      first = day;
    }
  }
  return first;
}

/**
 * Accumulate the per-day energies into dated cumulative records, starting at
 * `fromDay`. Processing stops at the first MISSING day (a gap): a day that is
 * not available yet must not be skipped, or its energy would be lost forever.
 *
 * @param {Map<string, { hp: number, hc: number, prod: number }>} dailyMap
 * @param {string} fromDay first day to process (YYYY-MM-DD)
 * @param {object} startTotals cumulative totals BEFORE fromDay (see zeroTotals)
 * @param {{ hp: number, hc: number, injection: number }} [prices] CHF/kWh;
 *   without it the cost stays 0 (the Gladys contract prices the consumption)
 * @returns {{ records: Array, lastDay: string|null, totals: object }}
 *   records: [{ day, created_at, idxImport, idxOutput, idxHp, idxHc, cost }]
 */
export function accumulate(
  dailyMap,
  fromDay,
  startTotals,
  prices = { hp: 0, hc: 0, injection: 0 },
) {
  const totals = { ...startTotals };
  const records = [];
  let lastDay = null;

  // Walk forward one calendar day at a time, stopping at the first gap.
  for (let day = fromDay; dailyMap.has(day); day = addDays(day, 1)) {
    const { hp = 0, hc = 0, prod = 0 } = dailyMap.get(day);

    totals.idxHp = round3(totals.idxHp + hp);
    totals.idxHc = round3(totals.idxHc + hc);
    totals.idxImport = round3(totals.idxImport + hp + hc);
    totals.idxOutput = round3(totals.idxOutput + prod);
    const dayCost = hp * prices.hp + hc * prices.hc - prod * prices.injection;
    totals.cost = round2(totals.cost + dayCost);

    records.push({
      day,
      created_at: dayToTimestamp(day),
      idxImport: totals.idxImport,
      idxOutput: totals.idxOutput,
      idxHp: totals.idxHp,
      idxHc: totals.idxHc,
      cost: totals.cost,
    });
    lastDay = day;
  }

  return { records, lastDay, totals };
}
