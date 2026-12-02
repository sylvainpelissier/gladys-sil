# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [1.0.2] - 2026-12-02

### Changed

- The meter now publishes its grid consumption per half-hour on an
  `energy-sensor / thirty-minutes-consumption` feature, through
  `publishEnergyConsumption`, from the portal's 15-minute readings. Gladys
  prices it with the energy contract attached to the meter (HP/HC hours
  included) and the energy widgets show it. Requires Gladys >= 5.2.0.
- The newest portal day, often partial, is re-published until complete.
- The feed-in index is published for complete days only, within the Gladys
  rate limit (300 states per minute).
- A long history import goes on in the background after the action answers.
- "Test the SiL connection" looks for the newest day over the last 30 days.

### Removed

- The integration's own cost (`currency / decimal`), the grid input index and
  the HP/HC indexes, and the three price settings: the cost now comes from
  the Gladys energy contract.

### Fixed

- "Import the full history" failing with "Too Many Requests" (Gladys rate
  limit).
- "Import the full history" failing with a timeout: the consumption is sent
  one week per request (retried once on a timeout), Gladys requests may take
  60 s, the portal is read in 14-day chunks, and the error says which side
  timed out.

## [1.0.1] - 2026-12-02

### Added

- First version of the SiL Lausanne external integration.
- One "Compteur SiL Lausanne" device exposing grid consumption and feed-in
  indexes, per-tariff HP/HC indexes, and a cumulative cost in CHF.
- Daily polling of the SiL "Ma consommation" Cube.js backend, with gap-safe
  cumulative accumulation and persistent state under `/data`.
- "Test the SiL connection" and "Import the full history (backfill)" actions.
- Bilingual (English/French) manifest and user documentation.
- Email + password login: the integration logs in to the portal by itself and
  logs in again when the session expires; optional contract reference for
  accounts holding several SiL contracts. The pasted session cookie remains as
  an optional fallback.

### Fixed

- A from-scratch import (backfill or first poll) now starts at the first day
  the portal returns, instead of importing nothing when the portal history is
  shorter than the requested start; an empty portal answer is reported as such.

[Unreleased]: https://github.com/sylvainpelissier/gladys-sil/compare/v1.0.2...HEAD
[1.0.2]: https://github.com/sylvainpelissier/gladys-sil/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/sylvainpelissier/gladys-sil/releases/tag/v1.0.1
