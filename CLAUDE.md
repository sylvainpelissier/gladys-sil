# CLAUDE.md

Project rules for coding assistants and human contributors. This is a Gladys
Assistant **external integration** (Node 22+, ESM, no build step) built from the
official JavaScript template; its only runtime dependency is
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js).

## What it does

Reads the SiL Lausanne smart meter from the "Ma consommation" portal (Cube.js
`diamond-smart-data` backend, session-cookie auth obtained by an email/password
login or pasted by the user, data at D+1), turns the daily
15-minute readings into 30-minute consumption (priced by the Gladys energy
contract, not by us) plus a feed-in index, and publishes them to Gladys.

## Commands

```bash
npm install
npm test                 # node --test
npm run lint
npm run format:check     # as the CI runs it
npm run format           # fix in place
```

## Architecture

```
index.js                          SDK wiring only (handlers registered before connect())
src/config.js                     DEFAULT_CONFIG + normalization (mirrors the manifest)
src/sil.js                        SiL Cube.js driver: buildLoadUrl, fetchDaily, parseDailyRows
src/auth.js                       email/password login (F5 APM + IAM) + re-login session
src/energy.js                     pure shaping: quarters -> 30-min intervals, feed-in index
src/state.js                      persistent totals + last day under /data
src/devices/meter.js              the device, the daily sync and the actions
src/devices/index.js              registry + poll dispatcher
gladys-assistant-integration.json manifest
docs/en.md, docs/fr.md            user documentation (bilingual, mandatory)
test/                             node --test
```

## Rules

- **External ids are forever.** Build them with `gladys.externalIds(type,
platformId)`; here `platformId` is the configured `meter_id`. Changing a
  feature key orphans its history.
- **Every feature carries `name`, `min`, `max`, `read_only`, `has_feedback`**
  (Gladys stores them NOT NULL). `test/devices.test.js` checks it against the
  SDK fake Gladys, which also validates category/type/unit.
- **The rootfs is read-only.** Write only under `/data`. **Never log the
  password, the cookie, a login request body, or any secret**, and never write
  them to `/data` (see `src/auth.js`, `src/sil.js`).
- **Data model.** The portal publishes late, so the meter is a supplier
  "whose readings arrive after the fact": grid import (HP + HC) goes to ONE
  `energy-sensor/thirty-minutes-consumption` feature via
  `publishEnergyConsumption` (upserted, ≤ 2000 intervals per call). Never add
  an `energy-sensor/index` to this device (the core would refuse the
  consumption) and never compute a cost: the core prices the consumption with
  the user's energy contract. Feed-in goes to `grid-sensor/output-index`.
- **Backfill.** The consumption of every fetched slot is re-published (the
  newest portal day is often partial). The feed-in index uses `publishStates`
  with `created_at` (≤ 100 states/request, ≤ 300 states/minute), only for
  complete days, and stops at the first missing day so a not-yet-available day
  is never skipped. Actions answer within 120 s; a longer import continues in
  the background.
- **Bilingual** user-facing text (en + fr): manifest and docs kept in sync.
- **Versions** belong to the release workflow; `test/manifest.test.js` ties the
  manifest to the code and the package version.
