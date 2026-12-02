// -----------------------------------------------------------------------------
// Device type: SiL LAUSANNE ELECTRICITY METER
//
// One device, read-only, fed from the SiL portal (see src/sil.js). The portal
// serves the meter's 15-minute readings a day (or more) late, so the meter is
// a supplier "whose readings arrive after the fact" for Gladys:
//
//   - energy-sensor / thirty-minutes-consumption   grid import (HP + HC), kWh
//     per 30-minute slot, published with publishEnergyConsumption (dated,
//     upserted). NO index: an index published late collapses a day into one
//     half-hour. The core derives the cost from the energy contract the user
//     attaches to this meter (Energy Monitoring), HP/HC slots included.
//   - grid-sensor / output-index                    cumulative feed-in
//     (refoulement), kWh, one state per day: history only, not priced.
//
// The integration computes no cost itself.
// -----------------------------------------------------------------------------

import {
  createLogger,
  DEVICE_FEATURE_CATEGORIES,
  DEVICE_FEATURE_TYPES,
  DEVICE_FEATURE_UNITS,
  DEVICE_POLL_FREQUENCIES,
} from '@gladysassistant/integration-sdk';
import { SilAuthError, SilCredentialsError } from '../sil.js';
import { hasCredentials, silSession } from '../auth.js';
import {
  accumulate,
  addDays,
  dailyFromQuarters,
  firstAvailableDay,
  toThirtyMinuteIntervals,
  zeroTotals,
} from '../energy.js';
import { loadState, saveState, emptyState } from '../state.js';

const DEVICE_TYPE = 'meter';
const logger = createLogger({ name: DEVICE_TYPE });

// Default backfill horizon when the user leaves "history start" empty: the
// portal keeps a limited history, 13 months covers a full year of billing.
const DEFAULT_BACKFILL_DAYS = 400;

// publishEnergyConsumption takes at most 2,000 intervals per call, but the
// core stores AND queues the cost recalculation within the request: one week
// (336 half-hours) per call keeps each request short.
const INTERVALS_PER_REQUEST = 336;
// publishStates: 100 states per request, 300 states per minute per integration.
const MAX_STATES_PER_REQUEST = 100;
const MAX_STATES_PER_MINUTE = 300;

// The import action answers within Gladys' action timeout (manifest: 120 s);
// a longer first import goes on in the background.
const IMPORT_WAIT_MS = 100_000;

// Feature keys are part of the external ids: never rename one (history).
export const FEATURE = {
  CONSUMPTION: 'consumption',
  OUTPUT_INDEX: 'output-index',
};

/** Today in UTC as YYYY-MM-DD (portal data is consolidated at D+1 or later). */
export function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Turn feed-in records into publishStates batches (<= 100 states each).
 * @param {object} ids gladys.externalIds(...) result
 * @param {Array} records accumulate() output
 * @returns {Array<Array>} batches of state objects
 */
export function recordsToBatches(ids, records) {
  const states = records.map((record) => ({
    device_feature_external_id: ids.feature(FEATURE.OUTPUT_INDEX),
    state: record.idxOutput,
    created_at: record.created_at,
  }));
  const batches = [];
  for (let start = 0; start < states.length; start += MAX_STATES_PER_REQUEST) {
    batches.push(states.slice(start, start + MAX_STATES_PER_REQUEST));
  }
  return batches;
}

/**
 * publishEnergyConsumption with one retry on a timeout: the core upserts by
 * instant, so re-sending a batch it may already have stored is harmless.
 */
async function publishConsumption(gladys, featureId, batch) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await gladys.publishEnergyConsumption(featureId, batch);
    } catch (err) {
      const timedOut = err?.name === 'TimeoutError' || /timeout/i.test(err?.message ?? '');
      if (!timedOut || attempt >= 2) {
        const label = `Gladys did not store the consumption from ${batch[0].starts_at}`;
        throw Object.assign(new Error(`${label}: ${err.message}`, { cause: err }), {
          status: err?.status,
        });
      }
      logger.warn(`Gladys timed out storing consumption from ${batch[0].starts_at}, retrying`);
    }
  }
}

/** Publish state batches without exceeding the host API rate limit. */
async function publishThrottled(gladys, batches, { pause = sleep } = {}) {
  let inWindow = 0;
  for (const batch of batches) {
    if (inWindow + batch.length > MAX_STATES_PER_MINUTE) {
      logger.info('Waiting a minute (Gladys accepts 300 states per minute)');
      await pause(61_000);
      inWindow = 0;
    }
    await gladys.publishStates(batch);
    inWindow += batch.length;
  }
}

/**
 * Core sync routine, shared by polling and the manual backfill.
 *
 * - The 30-minute consumption of every fetched slot is (re)published: the core
 *   upserts by instant, so the newest, partially published day is completed by
 *   the next sync, and an unchanged slot writes nothing.
 * - The feed-in index only accumulates COMPLETE days (every day before the
 *   newest one the portal returned), stopping at the first missing day.
 * - The next sync fetches from the day after the last complete day.
 *
 * @param {object} gladys SDK instance
 * @param {object} config normalized config
 * @param {{ fullBackfill?: boolean, pause?: Function }} [options]
 * @returns {Promise<{ portalDays: number, intervals: number, firstDay: string|null,
 *   newestDay: string|null, lastCompleteDay: string|null }>}
 */
export async function syncMeter(gladys, config, { fullBackfill = false, pause } = {}) {
  const ids = gladys.externalIds(DEVICE_TYPE, config.meter_id);

  const state = fullBackfill ? emptyState() : await loadState();
  const fromScratch = fullBackfill || !state.lastDay;
  const requestFrom = fromScratch
    ? config.history_start || addDays(todayUtc(), -DEFAULT_BACKFILL_DAYS)
    : addDays(state.lastDay, 1);
  const endDay = addDays(todayUtc(), -1); // today is never available yet
  const nothing = {
    portalDays: 0,
    intervals: 0,
    firstDay: null,
    newestDay: null,
    lastCompleteDay: state.lastDay,
  };

  if (requestFrom > endDay) {
    return nothing;
  }

  let quarters;
  try {
    quarters = await silSession.fetchQuarterHours(config, requestFrom, endDay);
  } catch (err) {
    if (err?.name === 'TimeoutError') {
      throw new Error(`SiL portal did not answer in time (${requestFrom}..${endDay})`, {
        cause: err,
      });
    }
    throw err;
  }
  if (quarters.size === 0) {
    logger.info(`The portal returned no data between ${requestFrom} and ${endDay}`);
    return nothing;
  }

  // 1. Consumption, per 30-minute slot (HP + HC), priced by the Gladys contract.
  const intervals = toThirtyMinuteIntervals(quarters);
  const featureId = ids.feature(FEATURE.CONSUMPTION);
  for (let start = 0; start < intervals.length; start += INTERVALS_PER_REQUEST) {
    const batch = intervals.slice(start, start + INTERVALS_PER_REQUEST);
    await publishConsumption(gladys, featureId, batch);
  }

  // 2. Feed-in index, complete days only.
  const daily = dailyFromQuarters(quarters);
  const days = [...daily.keys()].sort();
  const firstDay = days[0];
  const newestDay = days[days.length - 1];
  const complete = new Map(days.filter((day) => day < newestDay).map((d) => [d, daily.get(d)]));
  const fromDay = fromScratch ? firstAvailableDay(complete, requestFrom) : requestFrom;
  let lastCompleteDay = state.lastDay;
  if (fromDay !== null) {
    const startTotals = fromScratch ? zeroTotals() : state.totals;
    const { records, lastDay, totals } = accumulate(complete, fromDay, startTotals);
    if (records.length > 0) {
      await publishThrottled(gladys, recordsToBatches(ids, records), { pause });
      await saveState({ lastDay, totals }, undefined);
      lastCompleteDay = lastDay;
    }
  }

  logger.info(
    `Published ${intervals.length} half-hour(s) of consumption, ${firstDay} to ${newestDay}` +
      ` (complete up to ${lastCompleteDay ?? 'n/a'})`,
  );
  return {
    portalDays: days.length,
    intervals: intervals.length,
    firstDay,
    newestDay,
    lastCompleteDay,
  };
}

// One sync at a time: a poll arriving during an import waits for it.
let running = null;
async function exclusive(task) {
  while (running) {
    await running.catch(() => {});
  }
  running = task();
  try {
    return await running;
  } finally {
    running = null;
  }
}

/** User-facing hint for a login / session error, depending on the auth mode. */
export function authErrorMessage(err, config) {
  if (err instanceof SilCredentialsError) {
    return {
      en: `Login failed: ${err.message}. Check the email and password.`,
      fr: `Connexion refusee : ${err.message}. Verifiez l'email et le mot de passe.`,
    };
  }
  if (hasCredentials(config)) {
    return {
      en: `Session invalid even after logging in again: ${err.message}.`,
      fr: `Session invalide meme apres reconnexion : ${err.message}.`,
    };
  }
  return {
    en: `Session invalid: ${err.message}. Paste a fresh cookie, or enter your email and password.`,
    fr: `Session invalide : ${err.message}. Collez un cookie frais, ou renseignez votre email et mot de passe.`,
  };
}

/** Message for a failed sync (shared by the actions). */
function failureMessage(err, config) {
  if (err instanceof SilAuthError) {
    return authErrorMessage(err, config);
  }
  if (err?.status === 404) {
    // publishEnergyConsumption on a feature the user has not created yet.
    return {
      en: 'The meter device (or its new consumption feature) is not created in Gladys yet: add or update it from the Discovery tab, then import again.',
      fr: "L'appareil compteur (ou sa nouvelle feature de consommation) n'est pas encore cree dans Gladys : ajoutez-le ou mettez-le a jour depuis l'onglet Decouverte, puis relancez l'import.",
    };
  }
  return { en: `Import failed: ${err.message}`, fr: `Echec de l'import : ${err.message}` };
}

/** Message for a finished import. */
function importMessage(result) {
  if (result.portalDays === 0) {
    return {
      en: 'The portal returned no data for this period. Check the register numbers and, with several contracts, the contract reference.',
      fr: "Le portail n'a renvoye aucune donnee pour cette periode. Verifiez les numeros de registres et, avec plusieurs contrats, la reference du contrat.",
    };
  }
  return {
    en: `History imported: ${result.portalDays} day(s), ${result.firstDay} to ${result.newestDay} (${result.intervals} half-hours of consumption).`,
    fr: `Historique importe : ${result.portalDays} jour(s), du ${result.firstDay} au ${result.newestDay} (${result.intervals} demi-heures de consommation).`,
  };
}

export const meter = {
  key: DEVICE_TYPE,

  deviceExternalId(gladys, config) {
    return gladys.externalIds(DEVICE_TYPE, config.meter_id).device;
  },

  buildDevice(gladys, config) {
    const ids = gladys.externalIds(DEVICE_TYPE, config.meter_id);
    return {
      name: 'Compteur SiL Lausanne',
      external_id: ids.device,
      should_poll: true,
      poll_frequency: DEVICE_POLL_FREQUENCIES.EVERY_MINUTES,
      features: [
        {
          name: 'Consommation reseau (30 min)',
          external_id: ids.feature(FEATURE.CONSUMPTION),
          category: DEVICE_FEATURE_CATEGORIES.ENERGY_SENSOR,
          type: DEVICE_FEATURE_TYPES.ENERGY_SENSOR.THIRTY_MINUTES_CONSUMPTION,
          unit: DEVICE_FEATURE_UNITS.KILOWATT_HOUR,
          min: 0,
          max: 1_000, // kWh in half an hour: far above any home
          read_only: true,
          has_feedback: false,
          keep_history: true,
        },
        {
          name: 'Injection reseau (index)',
          external_id: ids.feature(FEATURE.OUTPUT_INDEX),
          category: DEVICE_FEATURE_CATEGORIES.GRID_SENSOR,
          type: DEVICE_FEATURE_TYPES.GRID_SENSOR.OUTPUT_INDEX,
          unit: DEVICE_FEATURE_UNITS.KILOWATT_HOUR,
          min: 0,
          max: 100_000_000, // a lifetime meter index never approaches this
          read_only: true,
          has_feedback: false,
          keep_history: true,
        },
      ],
    };
  },

  async onPoll(gladys, config) {
    await exclusive(() => syncMeter(gladys, config));
  },

  // Manifest action handlers (buttons in the Configuration screen).
  actions: {
    async test_connection(gladys, { config }) {
      // The portal publishes with a delay of days or weeks: look a month back.
      const endDay = addDays(todayUtc(), -1);
      const fromDay = addDays(endDay, -30);
      try {
        // force: the user asked explicitly, retry even rejected credentials.
        const dailyMap = await silSession.fetchDaily(config, fromDay, endDay, { force: true });
        const days = [...dailyMap.keys()].sort();
        const last = days[days.length - 1];
        if (!last) {
          return {
            en: 'Connection OK, but no data in the last 30 days. Check the register numbers and the contract reference.',
            fr: 'Connexion OK, mais aucune donnee sur les 30 derniers jours. Verifiez les numeros de registres et la reference du contrat.',
          };
        }
        const d = dailyMap.get(last);
        return {
          en: `Connection OK. Newest day ${last}: ${d.hp.toFixed(2)} kWh HP, ${d.hc.toFixed(2)} kWh HC, ${d.prod.toFixed(2)} kWh fed in.`,
          fr: `Connexion OK. Dernier jour ${last} : ${d.hp.toFixed(2)} kWh HP, ${d.hc.toFixed(2)} kWh HC, ${d.prod.toFixed(2)} kWh injectes.`,
        };
      } catch (err) {
        if (err instanceof SilAuthError) {
          return authErrorMessage(err, config);
        }
        return {
          en: `Connection failed: ${err.message}`,
          fr: `Echec de connexion : ${err.message}`,
        };
      }
    },

    async import_history(gladys, { config }) {
      const job = exclusive(() => syncMeter(gladys, config, { fullBackfill: true }));
      // Report a late failure through the connection status (the action has
      // already answered by then).
      job.catch((err) => {
        logger.error(`History import failed: ${err.message}`);
        const message = failureMessage(err, config);
        gladys.setConnectionStatus(false, message).catch(() => {});
      });
      const timeout = Symbol('timeout');
      let timer;
      try {
        const result = await Promise.race([
          job,
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(timeout), IMPORT_WAIT_MS);
          }),
        ]);
        if (result === timeout) {
          return {
            en: 'The import is still running in the background; it ends within a few minutes (see the integration logs).',
            fr: "L'import continue en arriere-plan ; il se termine d'ici quelques minutes (voir les logs de l'integration).",
          };
        }
        return importMessage(result);
      } catch (err) {
        return failureMessage(err, config);
      } finally {
        clearTimeout(timer);
      }
    },
  },
};
