# gladys-sil-lausanne

A [Gladys Assistant](https://gladysassistant.com) external integration for the
**SiL Lausanne** (Services Industriels de Lausanne) smart electricity meter.

It reads the 15-minute readings of your meter from the SiL "Ma consommation"
portal (Cube.js backend, published a day or more late) and publishes them into
Gladys as a supplier whose readings arrive after the fact:

- `energy-sensor / thirty-minutes-consumption` — grid import (HP + HC) per
  half-hour, via `publishEnergyConsumption`; Gladys prices it with the energy
  contract attached to the meter
- `grid-sensor / output-index` — cumulative feed-in / refoulement, kWh

Built from the official
[`integration-template-js`](https://github.com/GladysAssistant/integration-template-js).
See [`docs/en.md`](docs/en.md) / [`docs/fr.md`](docs/fr.md) for user setup and
[`CLAUDE.md`](CLAUDE.md) for the project rules.

## Development

```bash
npm install
npm test            # node --test
npm run lint
npm run format:check
```

## How it works

- `src/sil.js` — talks to the SiL Cube.js `load` endpoint (session-cookie auth),
  parses the daily per-tariff energies.
- `src/auth.js` — email/password login through the F5 APM + IAM flow, and the
  in-memory session that logs in again when the portal session expires.
- `src/energy.js` — pure shaping: 15-minute readings → 30-minute consumption
  intervals, and the daily feed-in → a monotonic index (stopping at the first
  missing day so no energy is skipped).
- `src/state.js` — persists the running totals and last processed day in
  `/data` (the only writable volume).
- `src/devices/meter.js` — the Gladys device, the daily sync and the
  test/backfill actions.
- `index.js` — SDK wiring only.

## Known limitations

- **Not real-time.** Portal data is consolidated at D+1.
- **Replayed login.** The email/password login replays the portal's browser
  flow (no public API): a change on the portal side can break it. A pasted
  session cookie remains available as a fallback.
- **Solar self-consumption is invisible** — the meter only measures grid import
  and grid export, by design.
