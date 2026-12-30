# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-30

### Added

- Directory-based Host and Client structure with responsibility-focused modules.
- Zero-dependency Client bundle build and a build freshness test.
- Official Workspace registry deletion path for cold Sessions.
- Guarded attached-Session deletion fallback for the DSH `0.4.0-rc.1` write-lock
  behavior, including archive gating, quiescence timeout, persistence-provided
  log locations, non-local deletion reservations, descendants-first removal,
  post-delete persistence verification, Workspace detachment, pin restoration
  on refusal, projection-cache cleanup, and Client removal notices.
- Host, Client, build, and installer contract tests.

### Fixed

- Deleted Sessions remained in the Workspace conversation list or reappeared
  after a later deletion because Workspace accounting was never removed.
- Native confirmation fallback now reports network and request failures instead
  of leaving an unhandled promise rejection.
- The Client resolves the Host route against `document.baseURI`, so sub-path
  deployments keep working. It refreshes the Host-authoritative Session list
  after a platform deletion and avoids reloading the live summary after the
  attached fallback strategy.
- The installer resolves pnpm before editing the profile manifest, restores the
  previous manifest when pnpm fails, validates profile names, and writes
  UTF-8 without a BOM.
