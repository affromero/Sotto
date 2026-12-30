# TUI changelog

## [0.4.0] - 2026-12-30

Use the terminal with a Sotto 0.4.0 server to study material you have already saved.

### Course notes

- Press `o` on the course screen to turn **Course notes only** on or off. The screen shows the active scope. Start a refresher class from your notes without advancing the curriculum. ([#499](https://github.com/affromero/Sotto/pull/499), closes [#498](https://github.com/affromero/Sotto/issues/498))
- The same selection applies to skill practice and vocabulary. You can review vocabulary from your notes even when no regular reviews are due. ([#499](https://github.com/affromero/Sotto/pull/499))

Run `sotto --version` to confirm 0.4.0. Linux requires ALSA.

## [0.3.0] - 2026-12-09

First tagged binary release of the `sotto` terminal client (`sotto-tui`), aligned with Sotto `v0.3.0` and its current OpenAPI contract.

### Added

- Multi-account terminal login, profile switching, and typed progenitor OpenAPI client paired via `sotto login`. ([`e2be3e82`](https://github.com/affromero/Sotto/commit/e2be3e82), [`9f4925f8`](https://github.com/affromero/Sotto/commit/9f4925f8))
- Spaced-repetition vocabulary, grammar, reading, writing, and full practice flows with adaptive catch-up and focused selection practice. ([`f82212cf`](https://github.com/affromero/Sotto/commit/f82212cf), [`1d0b7cbd`](https://github.com/affromero/Sotto/commit/1d0b7cbd), [`af44bee0`](https://github.com/affromero/Sotto/commit/af44bee0), [`ffe92141`](https://github.com/affromero/Sotto/commit/ffe92141), [`1dfa9fd6`](https://github.com/affromero/Sotto/commit/1dfa9fd6))
- Native audio playback and WAV recording for adaptive listening (with contextual Q&A) and graded speaking practice. ([`87b29350`](https://github.com/affromero/Sotto/commit/87b29350), [`b02b5728`](https://github.com/affromero/Sotto/commit/b02b5728))
- Gated CEFR classes, teaching preludes, class history audio replay, beginner prerequisite recovery, and mock exams. ([`4cff6fc3`](https://github.com/affromero/Sotto/commit/4cff6fc3), [`3875e8c0`](https://github.com/affromero/Sotto/commit/3875e8c0), [#370](https://github.com/affromero/Sotto/pull/370))
- Learning maps with objective search, source-focused practice, and server-confirmed level advancement. ([#290](https://github.com/affromero/Sotto/pull/290), closes [#288](https://github.com/affromero/Sotto/issues/288))
- Placement tests with pasted course materials, manual level declaration, course deletion, and retained quiz session recovery. ([`a23f436b`](https://github.com/affromero/Sotto/commit/a23f436b), [`57983051`](https://github.com/affromero/Sotto/commit/57983051), [`4a071fb1`](https://github.com/affromero/Sotto/commit/4a071fb1), [#356](https://github.com/affromero/Sotto/pull/356))
- Memory graph, agent usage overview, settings screen, light and dark palettes with five accents, and keyboard help overlay. ([`cb89721e`](https://github.com/affromero/Sotto/commit/cb89721e), [`f1a4ba7a`](https://github.com/affromero/Sotto/commit/f1a4ba7a))

### Fixed

- Placement session recovery, class progress reconciliation across account switches, explicit web continuation handling for `ready_vocabulary`, and stale request generation fencing. ([#356](https://github.com/affromero/Sotto/pull/356), [#370](https://github.com/affromero/Sotto/pull/370), [#479](https://github.com/affromero/Sotto/pull/479))
- Patched vulnerable Rust dependencies (`rustls-webpki`, `aws-lc-rs`, and transitive crates) and vendored OpenAPI codegen sync with `@sotto/shared`. ([#470](https://github.com/affromero/Sotto/pull/470), closes [#469](https://github.com/affromero/Sotto/issues/469))

### Changed

- Adopted PolyForm Noncommercial 1.0.0 licensing with bundled `LICENSE` and `THIRD_PARTY_NOTICES.md` inside release archives. ([`d7c6de7b`](https://github.com/affromero/Sotto/commit/d7c6de7b), [`1ea31d58`](https://github.com/affromero/Sotto/commit/1ea31d58))
