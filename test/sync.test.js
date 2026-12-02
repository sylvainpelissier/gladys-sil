// End-to-end sync against the SDK fake Gladys: the portal is stubbed, the
// state file lives in a temp dir (set before the modules read it).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';

const dir = await mkdtemp(join(tmpdir(), 'sil-sync-'));
process.env.GLADYS_SIL_STATE_PATH = join(dir, 'state.json');
const { syncMeter, FEATURE, meter } = await import('../src/devices/meter.js');
const { silSession } = await import('../src/auth.js');
const { normalizeConfig } = await import('../src/config.js');
const { loadState } = await import('../src/state.js');

const config = normalizeConfig({
  cookie: 'x=y',
  meter_id: '1067459',
  register_numbers: '1',
  history_start: '2026-08-01',
});

// Two full days (08-09, 08-10) and a partial newest day (08-11, until 00:30).
function quarters() {
  const map = new Map();
  const add = (iso, entry) => map.set(new Date(iso).toISOString(), entry);
  for (const day of ['2026-08-09', '2026-08-10']) {
    for (let q = 0; q < 96; q++) {
      const at = Date.parse(`${day}T00:00:00Z`) + q * 15 * 60_000;
      add(at, { hp: q >= 24 ? 0.1 : 0, hc: q < 24 ? 0.2 : 0, prod: q === 48 ? 0.5 : 0 });
    }
  }
  add('2026-08-11T00:00:00Z', { hp: 0, hc: 0.3, prod: 0 });
  add('2026-08-11T00:15:00Z', { hp: 0, hc: 0.3, prod: 0 });
  return map;
}

let requested;
const originalFetch = silSession.fetchQuarterHours;
before(() => {
  silSession.fetchQuarterHours = async (_config, from, to) => {
    requested = [from, to];
    return quarters();
  };
});
after(async () => {
  silSession.fetchQuarterHours = originalFetch;
  await rm(dir, { recursive: true, force: true });
});

function createdGladys() {
  const gladys = createFakeGladys();
  const device = meter.buildDevice(gladys, config);
  gladys.fake.devices = [device]; // as if the user had added it
  return { gladys, ids: gladys.externalIds('meter', config.meter_id) };
}

test('a full import publishes 30-minute consumption and the feed-in index', async () => {
  const { gladys, ids } = createdGladys();
  const result = await syncMeter(gladys, config, { fullBackfill: true, pause: async () => {} });

  assert.equal(requested[0], '2026-08-01', 'starts at history_start');
  assert.equal(result.firstDay, '2026-08-09');
  assert.equal(result.newestDay, '2026-08-11');
  assert.equal(result.lastCompleteDay, '2026-08-10', 'the newest day may be partial');

  // 2 days x 48 slots + 1 slot of the partial day; HP + HC, never the feed-in.
  const consumption = gladys.fake.energyConsumption[ids.feature(FEATURE.CONSUMPTION)];
  assert.equal(consumption.length, 97);
  const total = consumption.reduce((sum, s) => sum + s.kwh, 0);
  assert.equal(Math.round(total * 1000) / 1000, 2 * (24 * 0.2 + 72 * 0.1) + 0.6);

  // Feed-in index: complete days only, cumulative.
  const states = gladys.fake.states.filter(
    (s) => s.device_feature_external_id === ids.feature(FEATURE.OUTPUT_INDEX),
  );
  assert.deepEqual(
    states.map((s) => s.state),
    [0.5, 1],
  );
  assert.equal((await loadState()).lastDay, '2026-08-10');
});

test('the next sync resumes from the partial day and completes it (upsert)', async () => {
  const { gladys } = createdGladys();
  await syncMeter(gladys, config, { pause: async () => {} });
  assert.equal(requested[0], '2026-08-11', 'resumes after the last complete day');
});

test('publishing before the user created the device is a 404', async () => {
  const gladys = createFakeGladys();
  await assert.rejects(
    syncMeter(gladys, config, { fullBackfill: true }),
    (err) => err.status === 404,
  );
});
