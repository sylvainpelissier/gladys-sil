// -----------------------------------------------------------------------------
// Entry point of the SiL Lausanne external integration.
//
// Wires the SDK to the device catalog (src/devices/). No business logic here:
// the sync work lives in src/devices/meter.js and its helpers.
//
// Environment variables provided by the Gladys supervisor to the container:
//   - GLADYS_HOST_API_URL         (host API URL)
//   - GLADYS_INTEGRATION_TOKEN    (integration-scoped JWT)
//   - GLADYS_INTEGRATION_SELECTOR (integration identifier)
// The SDK reads them automatically (only the request timeout is set below).
// -----------------------------------------------------------------------------

import { GladysIntegration, logger } from '@gladysassistant/integration-sdk';
import { normalizeConfig } from './src/config.js';
import { hasCredentials } from './src/auth.js';
import { DEVICE_BLUEPRINTS, buildDiscoveredDevices, createPoller } from './src/devices/index.js';

// 60 s per host API request (SDK default 15 s): a consumption batch makes the
// core store the slots and queue their cost recalculation.
const gladys = new GladysIntegration({ requestTimeout: 60_000 });

// Current configuration (hot-reloaded via onConfigUpdated).
let config = normalizeConfig();

// --- Discovery: Gladys asks for the list of devices --------------------------
gladys.onScanRequest(async () => {
  logger.info('onScanRequest -> publishing discovered devices');
  await gladys.publishDiscoveredDevices(buildDiscoveredDevices(gladys, config));
});

// --- Polling: Gladys asks to refresh a device --------------------------------
const pollDevice = createPoller();
gladys.onPoll(async (device) => {
  try {
    if (!(await pollDevice(gladys, device, config))) {
      logger.debug(`onPoll skipped (not due) for ${device.external_id}`);
      return;
    }
    await gladys.setConnectionStatus(true);
  } catch (err) {
    // A failed read (rejected login, expired cookie, portal down) must not crash the poller:
    // surface it as an application status and retry at the next poll.
    logger.error(`Poll failed for ${device.external_id}: ${err.message}`);
    await gladys
      .setConnectionStatus(false, {
        en: `Sync failed: ${err.message}`,
        fr: `Echec de synchronisation : ${err.message}`,
      })
      .catch(() => {});
  }
});

// --- Manifest actions: buttons in the Configuration screen -------------------
for (const blueprint of DEVICE_BLUEPRINTS) {
  for (const [actionKey, handler] of Object.entries(blueprint.actions ?? {})) {
    gladys.onAction(actionKey, (fields) => handler(gladys, { fields, config }));
  }
}

// --- Configuration updated by the user ---------------------------------------
gladys.onConfigUpdated(async (newConfig) => {
  logger.info('onConfigUpdated -> new configuration received');
  config = normalizeConfig(newConfig);
  // Re-publish the devices: the device id (external_id) can change with the
  // config. publishDiscoveredDevices is idempotent (upsert by external_id).
  await gladys.publishDiscoveredDevices(buildDiscoveredDevices(gladys, config));
});

// --- Connection lifecycle ----------------------------------------------------
gladys.on('connected', async () => {
  try {
    config = normalizeConfig(await gladys.getConfig());
    await gladys.publishDiscoveredDevices(buildDiscoveredDevices(gladys, config));
    // Report the application status. Missing credentials are the one thing we
    // can tell right away; a real sync success/failure is reported by the poller.
    if (hasCredentials(config) || config.cookie) {
      await gladys.setConnectionStatus(true);
    } else {
      await gladys.setConnectionStatus(false, {
        en: 'No email/password configured yet.',
        fr: 'Aucun email / mot de passe configure pour le moment.',
      });
    }
  } catch (err) {
    logger.error('Post-connection initialization failed', err);
    await gladys
      .setConnectionStatus(false, {
        en: 'Initialization failed, check the integration logs.',
        fr: "L'initialisation a echoue, consultez les logs de l'integration.",
      })
      .catch(() => {});
  }
});

// --- Graceful shutdown -------------------------------------------------------
gladys.handleShutdown((signal) => {
  logger.info(`Received ${signal} -> graceful shutdown`);
});

// --- Startup -----------------------------------------------------------------
logger.info('Starting the SiL Lausanne integration...');
gladys.connect().catch((err) => {
  logger.error('Initial connection failed', err);
  process.exit(1);
});
