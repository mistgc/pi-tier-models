# Changelog

All notable changes to this project are documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-15

### Added

- Virtual provider `tier` exposing `tier/big`, `tier/middle`, and `tier/small`.
- Per-tier routing to physical models configured in `~/.pi/agent/tier-models.json`.
- `/tier` interactive flow with Pi's model selector, per-model thinking-level choices, and a "follow selection level" option.
- Direct configuration with `/tier <tier> <provider>/<model>[:<thinkingLevel>]` and `/tier reset`.
- Friendly errors for unset tiers, unknown or virtual targets, and providers without credentials.
- Empty default configuration, so no personal model choices are shipped.
