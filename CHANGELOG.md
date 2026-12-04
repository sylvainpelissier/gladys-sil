# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed

- Declared for Switzerland only (`countries: ["CH"]`): the Gladys catalog of an
  instance located elsewhere no longer lists it in its browse views (the search
  still finds it). Requires Gladys 5.3.0 or later.

## [0.1.0] - 2026-12-04

## [0.0.1] - 2026-12-03

### Added

- First version of the SiL Lausanne external integration: one "Compteur SiL
  Lausanne" device reading the smart meter from the "Ma consommation" portal.
- Grid consumption (HP + HC) per half-hour on an
  `energy-sensor / thirty-minutes-consumption` feature, from the portal's
  15-minute readings. Gladys prices it with the energy contract attached to
  the meter (HP/HC hours included). Requires Gladys >= 5.2.0.
- Feed-in index (`grid-sensor / output-index`), published for complete days
  only; the newest portal day, often partial, is re-published until complete.
- Email + password login, with a new login when the session expires and the
  portal's reason when it refuses the credentials; optional contract
  reference for accounts holding several SiL contracts; a pasted session
  cookie as a fallback.
- Meter id and logical register numbers read from the portal when left empty.
- "Test the SiL connection" (newest day over the last 30 days) and "Import the
  full history" actions; a long import goes on in the background.
- Bilingual (English/French) manifest and user documentation.

[Unreleased]: https://github.com/sylvainpelissier/gladys-sil/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/sylvainpelissier/gladys-sil/compare/v0.0.1...v0.1.0
[0.0.1]: https://github.com/sylvainpelissier/gladys-sil/releases/tag/v0.0.1
