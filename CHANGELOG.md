# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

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

[Unreleased]: https://github.com/sylvainpelissier/gladys-sil/compare/v1.0.1...HEAD
[1.0.1]: https://github.com/sylvainpelissier/gladys-sil/releases/tag/v1.0.1
