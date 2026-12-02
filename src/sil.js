// -----------------------------------------------------------------------------
// Driver for the SiL Lausanne "Ma consommation" portal.
//
// The portal renders its chart from a Cube.js backend:
//   GET https://www.lausanne.ch/eb2sil-ui/diamond-smart-data/load?query=...&queryType=multi
// authenticated by the SESSION COOKIE (F5 APM + app session), obtained by an
// email/password login (src/auth.js) or pasted from a browser. There is
// no public API and no local meter access: the smart meter sends its readings
// to SiL, exposed only here, consolidated at D+1.
//
// The daily measure `MeterReading.mrReadingvalue` is the ENERGY of that day
// (kWh), per tariff bucket (`MeterReading.typehour`) — NOT a cumulative meter
// index. The caller accumulates it into indexes (see src/energy.js).
//
// Node 22+ provides `fetch` natively: no runtime dependency here.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { parseRegisters } from './config.js';

const logger = createLogger({ name: 'sil' });

export const SIL_BASE = 'https://www.lausanne.ch';
const SIL_LOAD_URL = `${SIL_BASE}/eb2sil-ui/diamond-smart-data/load`;
const SIL_REFERER =
  'https://www.lausanne.ch/vie-pratique/energies-et-eau/services-industriels/particuliers/mon-compte/Ma-consommation/-my-ma-consommation.html';
export const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36';

// Every tariff bucket the portal may return, requested in one query. The meter
// only returns the ones it has (a dual-tariff meter: hp, hc, pr).
const ALL_TYPEHOURS = ['hs', 'hspro', 'hp', 'hc', 'hppro', 'hcpro', 'pr', 'prca', 're'];

// Map a `typehour` code to the logical bucket the rest of the code uses.
//   hp  = import, peak hours           hc  = import, off-peak hours
//   hs  = import, single tariff        pr/prca/re = export (refoulement / injection)
// HP and HC are both grid import: the consumption feature sums them, and the
// Gladys contract prices each 30-minute slot. `*pro` variants are the
// production-contract peaks.
const TYPEHOUR_BUCKET = {
  hp: 'hp',
  hppro: 'hp',
  hs: 'hp',
  hspro: 'hp',
  hc: 'hc',
  hcpro: 'hc',
  pr: 'prod',
  prca: 'prod',
  re: 'prod',
};

/**
 * Error thrown when the portal answers but the session is not valid anymore
 * (expired cookie): the caller surfaces it as a connection status instead of a
 * crash; with an email/password, the session logs in again (src/auth.js).
 */
export class SilAuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SilAuthError';
  }
}

/**
 * The portal rejected the email/password itself: retrying would only risk
 * locking the account, so it is not retried until the credentials change.
 */
export class SilCredentialsError extends SilAuthError {
  constructor(message) {
    super(message);
    this.name = 'SilCredentialsError';
  }
}

/**
 * Build the Cube.js `load` URL for a day range (inclusive, YYYY-MM-DD).
 *
 * The timestamps are asked in UTC (Cube.js' default, made explicit): the
 * meter's 15-minute readings then map to exact instants, with no daylight-
 * saving ambiguity, and the day buckets are UTC days.
 * @param {string[]} registers logical register numbers
 * @param {string} startDate YYYY-MM-DD
 * @param {string} endDate YYYY-MM-DD
 * @param {'day'|'minute'} [granularity] `minute` returns the 15-minute readings
 */
export function buildLoadUrl(registers, startDate, endDate, granularity = 'day') {
  const query = {
    measures: ['MeterReading.mrReadingvalue'],
    segments: ['MeterReading.standardGroup'],
    timeDimensions: [
      {
        dimension: 'MeterReading.mrReadingtimestamp',
        granularity,
        dateRange: [startDate, endDate],
      },
    ],
    timezone: 'UTC',
    order: [],
    limit: 50000,
    dimensions: ['MeterReading.typehour'],
    filters: [
      {
        member: 'MeterReading.dvLogicalregisternumber',
        operator: 'equals',
        values: registers,
      },
      {
        member: 'MeterReading.typehour',
        operator: 'equals',
        values: ALL_TYPEHOURS,
      },
    ],
  };
  const params = new URLSearchParams({ query: JSON.stringify(query), queryType: 'multi' });
  return `${SIL_LOAD_URL}?${params.toString()}`;
}

/**
 * Reduce the raw Cube.js rows into a per-day map of bucket energies (kWh).
 * @param {Array<Record<string, string>>} rows
 * @returns {Map<string, { hp: number, hc: number, prod: number }>} keyed by YYYY-MM-DD
 */
export function parseDailyRows(rows) {
  const byDay = new Map();
  for (const row of rows) {
    const code = row['MeterReading.typehour'];
    const bucket = TYPEHOUR_BUCKET[code];
    if (!bucket) {
      continue; // unknown tariff code: ignore rather than mis-bill it
    }
    // "2026-11-07T00:00:00.000" -> "2026-11-07"
    const day = String(row['MeterReading.mrReadingtimestamp.day'] ?? '').slice(0, 10);
    if (day.length !== 10) {
      continue;
    }
    const value = Number(row['MeterReading.mrReadingvalue']);
    if (!Number.isFinite(value)) {
      continue;
    }
    const entry = byDay.get(day) ?? { hp: 0, hc: 0, prod: 0 };
    entry[bucket] += value;
    byDay.set(day, entry);
  }
  return byDay;
}

/**
 * Reduce the raw 15-minute Cube.js rows into a per-instant map of bucket
 * energies (kWh), keyed by the UTC ISO start of each reading.
 * @param {Array<Record<string, string>>} rows
 * @returns {Map<string, { hp: number, hc: number, prod: number }>}
 */
export function parseQuarterRows(rows) {
  const byInstant = new Map();
  for (const row of rows) {
    const bucket = TYPEHOUR_BUCKET[row['MeterReading.typehour']];
    if (!bucket) {
      continue;
    }
    // "2026-11-14T00:15:00.000" (UTC, see buildLoadUrl) -> a real instant.
    const raw = String(row['MeterReading.mrReadingtimestamp.minute'] ?? '');
    const when = Date.parse(raw.endsWith('Z') ? raw : `${raw}Z`);
    const value = Number(row['MeterReading.mrReadingvalue']);
    if (!Number.isFinite(when) || !Number.isFinite(value)) {
      continue;
    }
    const at = new Date(when).toISOString();
    const entry = byInstant.get(at) ?? { hp: 0, hc: 0, prod: 0 };
    entry[bucket] += value;
    byInstant.set(at, entry);
  }
  return byInstant;
}

/**
 * Run one Cube.js query and return its raw rows.
 * @throws {SilAuthError} when the session cookie is missing or expired
 */
async function loadRows(config, startDate, endDate, granularity) {
  if (!config.cookie) {
    throw new SilAuthError('No email/password or session cookie configured');
  }
  const registers = parseRegisters(config.register_numbers);
  if (registers.length === 0) {
    throw new Error('No logical register number configured');
  }

  const url = buildLoadUrl(registers, startDate, endDate, granularity);
  // Never log the URL with the cookie; log only the range.
  logger.debug(
    `SiL request ${startDate}..${endDate} by ${granularity} (${registers.length} registers)`,
  );

  let response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: '*/*',
        authorization: 'prod',
        Referer: SIL_REFERER,
        'User-Agent': USER_AGENT,
        Cookie: config.cookie,
      },
      // The portal redirects an expired session to a login page: do not follow
      // it, treat the redirect itself as the "expired" signal.
      redirect: 'manual',
      signal: AbortSignal.timeout(60_000),
    });
  } catch (err) {
    throw new Error(`SiL request failed: ${err.message}`, { cause: err });
  }

  // 3xx (redirect to login) or 401/403 => session expired.
  if (response.status >= 300 && response.status < 400) {
    throw new SilAuthError('Session expired (redirected to login)');
  }
  if (response.status === 401 || response.status === 403) {
    throw new SilAuthError(`Session rejected (HTTP ${response.status})`);
  }
  if (!response.ok) {
    throw new Error(`SiL HTTP ${response.status}`);
  }

  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    // A valid session returns JSON; HTML here means the login page was served.
    throw new SilAuthError('Session expired (non-JSON response)');
  }

  const rows = body?.results?.[0]?.data;
  if (!Array.isArray(rows)) {
    throw new Error('Unexpected SiL response shape (no results[0].data)');
  }
  return rows;
}

/**
 * Fetch the daily energies for a date range (UTC days).
 * @param {object} config normalized config (needs cookie + register_numbers)
 * @param {string} startDate YYYY-MM-DD (inclusive)
 * @param {string} endDate YYYY-MM-DD (inclusive)
 * @returns {Promise<Map<string, { hp: number, hc: number, prod: number }>>}
 * @throws {SilAuthError} when the session cookie is missing or expired
 */
export async function fetchDaily(config, startDate, endDate) {
  return parseDailyRows(await loadRows(config, startDate, endDate, 'day'));
}

// 14 days x 96 readings x 3 tariff codes: far below the 50,000 row limit, and
// a short request for the portal.
const QUARTER_CHUNK_DAYS = 14;

/**
 * Fetch the 15-minute readings for a date range, in chunks of 14 days.
 * @param {object} config normalized config (needs cookie + register_numbers)
 * @param {string} startDate YYYY-MM-DD (inclusive, UTC day)
 * @param {string} endDate YYYY-MM-DD (inclusive, UTC day)
 * @returns {Promise<Map<string, { hp: number, hc: number, prod: number }>>}
 *   keyed by the UTC ISO start of each reading
 * @throws {SilAuthError} when the session cookie is missing or expired
 */
export async function fetchQuarterHours(config, startDate, endDate) {
  const all = new Map();
  for (let from = startDate; from <= endDate; from = shiftDay(from, QUARTER_CHUNK_DAYS)) {
    const last = shiftDay(from, QUARTER_CHUNK_DAYS - 1);
    const to = last < endDate ? last : endDate;
    for (const [at, entry] of parseQuarterRows(await loadRows(config, from, to, 'minute'))) {
      all.set(at, entry);
    }
  }
  return all;
}

/** YYYY-MM-DD plus n days (UTC). */
function shiftDay(day, n) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}
