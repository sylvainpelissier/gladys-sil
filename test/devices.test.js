import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import {
  DEVICE_BLUEPRINTS,
  buildDiscoveredDevices,
  findBlueprintByDevice,
} from '../src/devices/index.js';
import { FEATURE, recordsToBatches } from '../src/devices/meter.js';
import { normalizeConfig } from '../src/config.js';

const gladys = createFakeGladys();
const config = normalizeConfig({ cookie: 'x=y' });

test('every blueprint exposes the required shape', () => {
  for (const bp of DEVICE_BLUEPRINTS) {
    assert.equal(typeof bp.key, 'string');
    assert.equal(typeof bp.deviceExternalId, 'function');
    assert.equal(typeof bp.buildDevice, 'function');
  }
});

test('Gladys accepts the discovery payload (categories/types/units are valid)', async () => {
  // The SDK fake validates the payload exactly like the host API: it refuses an
  // unknown category/type/unit, so this test proves
  // energy-sensor/thirty-minutes-consumption and grid-sensor/output-index are
  // accepted as published.
  const fresh = createFakeGladys();
  await fresh.publishDiscoveredDevices(buildDiscoveredDevices(fresh, config));
  assert.equal(fresh.fake.discoveredDevices.length, DEVICE_BLUEPRINTS.length);
});

test('the meter exposes the expected features, and no energy index', () => {
  const [device] = buildDiscoveredDevices(gladys, config);
  const suffixes = device.features.map((f) => f.external_id.split(':').pop());
  for (const key of Object.values(FEATURE)) {
    assert.ok(suffixes.includes(key), `missing feature ${key}`);
  }
  // An energy-sensor index would make the core derive the consumption itself
  // and refuse publishEnergyConsumption; the cost is the core's too.
  assert.ok(!device.features.some((f) => f.category === 'energy-sensor' && f.type === 'index'));
  assert.ok(!device.features.some((f) => f.category === 'currency'));
});

test('every feature carries the columns Gladys needs to create it', () => {
  for (const device of buildDiscoveredDevices(gladys, config)) {
    for (const feature of device.features) {
      const where = `${device.name} / ${feature.name ?? feature.external_id}`;
      assert.ok(typeof feature.name === 'string' && feature.name.length > 0, `${where}: name`);
      assert.ok(Number.isFinite(feature.min), `${where}: min`);
      assert.ok(Number.isFinite(feature.max), `${where}: max`);
      assert.ok(feature.min <= feature.max, `${where}: min<=max`);
      assert.equal(typeof feature.read_only, 'boolean', `${where}: read_only`);
      assert.equal(typeof feature.has_feedback, 'boolean', `${where}: has_feedback`);
    }
  }
});

test('findBlueprintByDevice routes by external_id and the config meter id', () => {
  const [device] = buildDiscoveredDevices(gladys, config);
  const bp = findBlueprintByDevice(gladys, device, config);
  assert.ok(bp, 'the meter device must resolve to its blueprint');
  const other = normalizeConfig({ meter_id: '999' });
  assert.equal(findBlueprintByDevice(gladys, device, other), undefined);
});

test('recordsToBatches publishes one feed-in index state per day, 100 per request', () => {
  const ids = gladys.externalIds('meter', '1067459');
  const records = Array.from({ length: 125 }, (_, i) => ({
    created_at: new Date(Date.UTC(2026, 0, 1 + i, 12)).toISOString(),
    idxOutput: i,
  }));
  const batches = recordsToBatches(ids, records);
  assert.deepEqual(
    batches.map((b) => b.length),
    [100, 25],
  );
  assert.equal(batches[0][0].device_feature_external_id, ids.feature(FEATURE.OUTPUT_INDEX));
  assert.ok(batches[0][0].created_at, 'states carry created_at for backfill');
});
