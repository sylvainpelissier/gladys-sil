// -----------------------------------------------------------------------------
// Integration configuration.
//
// Filled in by the user in Gladys, from the `config_schema` of the manifest.
// The SDK fetches it (`gladys.getConfig()`) and notifies changes through
// `gladys.onConfigUpdated()`. This module only provides defaults and normalizes
// the received object so the rest of the code never deals with `undefined`.
//
// `password` and `cookie` are secrets: they are NEVER logged nor written to
// disk (see src/auth.js and src/sil.js).
// -----------------------------------------------------------------------------

// Defaults MUST stay consistent with the `default` values of the manifest
// `config_schema` (checked by test/config.test.js).
export const DEFAULT_CONFIG = {
  email: '',
  password: '',
  contract_ref: '',
  cookie: '',
  meter_id: '',
  register_numbers: '',
  history_start: '',
  // Seconds between two polls. Gladys polls at most once a minute; slower
  // intervals are applied by skipping polls (see createPoller in devices).
  poll_frequency: 3600,
};

/**
 * Parse the comma-separated register list into an array of trimmed strings.
 * @param {string} raw e.g. "1529542, 1529543"
 * @returns {string[]}
 */
export function parseRegisters(raw) {
  return String(raw ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

/**
 * Merge the user config with the defaults and force the types (a form may send
 * numbers as strings).
 * @param {Record<string, unknown>} raw config returned by the SDK
 */
export function normalizeConfig(raw = {}) {
  return {
    ...DEFAULT_CONFIG,
    ...raw,
    email: String(raw.email ?? DEFAULT_CONFIG.email).trim(),
    // Not trimmed: leading/trailing spaces may be part of a password.
    password: String(raw.password ?? DEFAULT_CONFIG.password),
    contract_ref: String(raw.contract_ref ?? DEFAULT_CONFIG.contract_ref).trim(),
    cookie: String(raw.cookie ?? DEFAULT_CONFIG.cookie).trim(),
    meter_id: String(raw.meter_id ?? DEFAULT_CONFIG.meter_id).trim(),
    register_numbers: String(raw.register_numbers ?? DEFAULT_CONFIG.register_numbers).trim(),
    history_start: String(raw.history_start ?? DEFAULT_CONFIG.history_start).trim(),
    poll_frequency: Number(raw.poll_frequency ?? DEFAULT_CONFIG.poll_frequency),
  };
}
