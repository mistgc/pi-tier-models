# Changelog

All notable changes to this project are documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.8.0] - 2026-12-20

### Changed

- Added sticky tier routing to `tier/automatus`. The current tier is stored in virtual-model router state per session (branch-scoped and reset on new sessions); tool continuations and retries stay on the current turn target without re-deciding. On later new user turns `tier/arbiter` still makes at most one call, receives the current sticky tier by readable name plus instructions to keep it by default and switch only when the new task clearly requires an upgrade or downgrade, and an ambiguous task keeps the current tier. A switch updates the sticky tier.
- Preserved safe failure handling: if the arbiter errors, is unavailable, or returns an invalid choice on a later turn while the current sticky tier is still valid, Automatus keeps the current tier instead of failing. First decisions (with no valid sticky tier) keep existing clear errors, and request aborts still fail clearly.
- Kept `/tier` configuration authoritative without stale targets: the sticky tier stores only tier identity and every request rereads the current config, so saves/resets/refreshes immediately apply a still-valid sticky tier's new physical model and validated thinking level without losing the sticky tier itself. Missing, invalid, or unusable sticky tier configurations safely fall back or rehandle the decision; single-tier fallback updates a stale sticky tier. `tier/automatus` remains non-selectable for thinking (`thinkingLevels: []`) and ignores session/RPC thinking levels; regular max/med/min tier behavior is unchanged.

### Added

- Documented prompt-cache costs of switching physical models, providers, or thinking configurations, and the sticky default behavior reduction tradeoff.
- Added README guidance for using `tier/automatus` with native Pi `pi-subagents`: independent short tasks fit automatic tier selection, parallel subagents decide independently, and notes cover extension/arbiter requirements, non-selectable Automatus thinking, bounded arbiter context, concrete tier models for fork/history-heavy tasks, external adapter limitations, and one arbiter request per new user turn.
- Added regression tests for sticky default retention and arbiter context, explicit tier switches, sticky fallback on arbiter failures/unavailability, invalid sticky rehandling, single-tier stale state update, sticky configured thinking revalidation, `/tier` refresh behavior, session lifecycle/state isolation, continuation/retry behavior, and unchanged regular tiers.

## [0.7.1] - 2026-12-20

### Changed

- Simplified `tier/automatus` thinking-level routing to use each selected tier's configured thinking level. After `tier/arbiter` chooses a tier, Automatus routes directly to that tier's configured physical model with the `thinkingLevel` saved in that tier's `/tier` configuration. The configured level is validated against the resolved target model's supported levels: a supported level is used as-is, an unsupported stale level is clamped, and a missing or invalid level falls back safely to a supported default. Session or RPC thinking levels are still never forwarded or allowed to override Automatus.
- `tier/automatus` remains non-selectable for thinking (`thinkingLevels: []`); Pi still treats it as non-reasoning, hides the session thinking indicator, and clamps `/thinking` or RPC changes to `off`. Regular `tier/maximus`, `tier/medius`, and `tier/minimus` behavior, including session-only `/thinking` overrides, configured defaults, UI, and supported-level advertising, is unchanged.
- `tier/arbiter` is now invoked only once per new Automatus user request to choose the tier. The chosen tier remains in virtual-model router state (written only when it changes) so tool follow-ups and retries stay on the selected tier or failed physical model without reclassifying, and they read that tier's current configured model and thinking level, so `/tier` saves are reflected on subsequent routing without cache invalidation.

### Removed

- Removed the 0.7.0 Automatus thinking-level arbiter decision, dynamic thinking-level prompt/criteria machinery, and runtime per-target thinking-level cache. Missing/stale/unsupported configured levels never crash and always resolve to a level the chosen target supports.

## [0.7.0] - 2026-12-20

### Changed

- `tier/automatus` thinking level is now arbiter-controlled and not user-selectable. `tier/automatus` registers no selectable thinking levels (`thinkingLevels: []`), so Pi treats it as non-reasoning, hides the session thinking indicator, disables thinking cycling, and clamps session `/thinking` or RPC changes to `off`; the router always ignores `request.thinkingLevel`, so session thinking settings are never forwarded to or override the routed model. `tier/maximus`, `tier/medius`, and `tier/minimus` keep their existing session-only thinking behavior, configured defaults, UI, and level forwarding.
- `tier/automatus` now has `tier/arbiter` choose the thinking level together with the target tier after resolving the chosen physical model's actual supported levels from Pi metadata. The `thinkingLevel` choice question and criteria are built dynamically for that target model on every cache miss (including two-level models, `xhigh`/`max`, and provider-mapped or model-specific level names), never from a static global Automatus level list. Unsupported/invalid/missing level answers are clamped or fallen back safely to levels the target supports, and thinking-level classification errors/aborts fail clearly.
- Chosen tier and thinking level are stored together in `tier/automatus` virtual-model router state (written when either changes), so follow-ups and retries reuse the arbiter-selected level without reclassifying or reading the session level. Arbiter-free paths (single usable tier, `direct`, legacy state, or missing state) use the target tier's configured `thinkingLevel` clamped to the model or a supported default such as clamped `medium`, never the session setting.

### Added

- Runtime-only in-memory cache of the validated Automatus thinking level per resolved target model identity (key `provider + "\0" + modelId`, independent of display name). Repeated Automatus requests to the same target reuse the cached level and skip the thinking-level arbiter call and prompt construction entirely; different targets and the same model ID on another provider are cache misses. The cache is cleared on `/tier` saves/reset, tier model refresh, and `session_start` reload/resume/new/fork, and whenever the normalized config changes, so mappings changed away and back recompute. Cached levels are revalidated against current model capabilities and discarded/rederived when unsupported.
- Regression tests for arbiter tier+thinking selection, dynamically built level criteria (two-level, `xhigh`/`max`, provider-mapped and custom level names), clamping and safe invalid/missing answer fallback, Automatus ignoring session thinking settings, other tier models remaining unchanged, thinking-level cache hit/miss/invalidation and capability changes, and Pi metadata/UI behavior.

## [0.6.1] - 2026-12-20

### Changed

- Renamed the automatic routing model introduced in 0.6.0 to its final name `tier/automatus` (display name `Tier Automatus`) across model metadata, the `/tier automatus` informational command, `/tier` picker rows and listings, feedback and error messages, documentation, and tests. The former model identifier and `/tier` argument are no longer accepted, and there is no compatibility alias; existing sessions, scripts, and `--model` invocations must use `tier/automatus`, and routing behavior is unchanged.

## [0.6.0] - 2026-12-20

### Added

- Virtual chat model `tier/automatus` (display name `Tier Automatus`). On each new user request it asks `tier/arbiter` which usable configured chat tier (`maximus`, `medius`, `minimus`) should handle the task, then routes to that tier's physical model with the session's thinking level, which Pi clamps to the physical model. Only configured chat tiers whose target resolves to an available physical chat model with credentials are offered to the classifier.
- `tier/automatus` keeps the chosen tier in virtual-model router state so tool continuations and retries stay on the same tier (or the failed physical model on retry) without reclassifying. Direct requests skip classification and use the previous candidate or the first available of `medius`, `maximus`, and `minimus`; a single usable chat tier routes directly without requiring the arbiter.
- `tier/automatus` advertises the union of thinking levels supported by its configured chat tiers, refreshed on session start and `/tier` saves. Selecting it leaves the session thinking level unchanged.
- `/tier` lists a `Tier Automatus` informational row in interactive and non-interactive output, and `/tier automatus` explains automatic routing without changing configuration.
- Clear `tier/automatus` errors when no chat tier is usable, when two or more tiers are usable but `tier/arbiter` is missing or invalid, and when classification fails, is aborted, or returns an unexpected choice.

## [0.5.4] - 2026-12-17

### Fixed

- Capitalized the four tier display names to Tier Maximus, Tier Medius, Tier Minimus, and Tier Arbiter in model metadata and `/tier` human-facing labels (selection rows, model and thinking picker titles, non-interactive listing, and save/clear/availability feedback) for both TUI and RPC modes. Lowercase provider and model IDs (`tier/maximus`, etc.), config keys, CLI syntax, routing, and Arbiter's optional decision-only classifier behavior are unchanged.

## [0.5.3] - 2026-12-16

### Fixed

- `/tier` chat-tier model selection in Orca's RPC chat now pages the physical model catalog into chunks of 50 under Orca's 64-option `select` request limit. The previous single request could contain 144 options, which Orca's extension UI schema rejected as invalid and cancelled immediately, looping back to the tier page before maximus/medius/minimus could reach thinking-level selection. Added a regression test for pagination and option limits, and verified the real Pi RPC flow reaches the thinking-level page.

## [0.5.2] - 2026-12-16

### Fixed

- `/tier` chat-tier setup now falls back to a selectable model list when running without a terminal UI (such as Orca's RPC chat), where `ctx.ui.custom()` returns immediately without showing the model selector; selecting maximus, medius, or minimus now proceeds to the thinking-level page instead of looping back to the tier page. Added regression tests for RPC model selection and cancellation.

## [0.5.1] - 2026-12-15

### Fixed

- Use extension-safe imports: replaced the unsupported `@earendil-works/pi-ai/utils/model-operations` subpath with a local classifier error helper, so the extension loads when installed without its own `node_modules`.

## [0.5.0] - 2026-12-15

### Added

- Decision-only classifier model `tier/arbiter` (provider `tier`, type `"classifier"`) exposed alongside the virtual chat models through a custom `tier` provider. It is reachable from `codemode` (`models.getAvailableOfType("classifier")`, `models.getModelOfType("classifier", "tier", "arbiter")`, `models.classify()`) and from extensions (`ctx.modelRegistry.classify()`), and forwards context, options, results, usage, and errors to the configured physical classifier model with the user's credentials.
- `tier/arbiter` is never a chat model: it does not appear in `/model`, model pickers, or `pi --list-models`, and `pi --model tier/arbiter` fails.
- Optional `arbiter: { provider, model }` config entry with no `thinkingLevel`. When unconfigured or cleared, `tier/arbiter` is not listed as available and classify calls return a clear `classifierErrorResult` telling the user to run `/tier arbiter <provider>/<model>`. Chat, virtual, or missing targets are rejected in `/tier` and at classify time.
- `/tier` UI and CLI support for `arbiter`: an available-classifier picker with a `(none — leave empty)` clear option (no thinking page), `/tier arbiter <provider>/<model>`, `/tier arbiter clear` (or `none`), and `/tier reset` clearing all four tiers.
- Chat tiers reject classifier targets both in `/tier` and when routing.

### Changed

- The `/tier` tier page, non-interactive listing, and unknown-tier help now include `arbiter`; saved mappings refresh the classifier provider so availability updates immediately.

## [0.4.0] - 2026-12-15

### Changed

- Tier models now behave like normal models in the input UI: the session's thinking level (built-in `/thinking`, `Ctrl+S`, or `pi.setThinkingLevel()`) is forwarded on every request and clamped by Pi to the physical model, without rewriting `tier-models.json`.
- A configured `thinkingLevel` is now a per-tier default applied when selecting a `tier/*` model or starting a fresh session (`startup`/`new`). Resumed and forked sessions keep their recorded thinking level.
- Virtual tier models advertise the configured physical model's supported thinking levels (falling back to all levels when unconfigured or unavailable) and refresh when `/tier` saves a mapping.

## [0.3.3] - 2026-12-15

### Fixed

- Saving in `/tier`'s interactive flow updates the in-memory config, so the returned tier page shows the new mapping and editing another tier in the same session preserves earlier saves.

## [0.3.2] - 2026-12-15

### Fixed

- `/tier` interactive navigation now steps back on cancel: Esc on the model page returns to the tier page, Esc on the thinking page returns to the model page, and saving returns to the tier page. Esc on the tier page closes the flow. Added regression tests for the full flow and each cancel path.

## [0.3.1] - 2026-12-15

## [0.3.0] - 2026-12-15

### Changed

- **Breaking:** removed all compatibility with the legacy `big`, `middle`, and `small` names. Config keys, `/tier` arguments, picker entries, and error messages accept only `maximus`, `medius`, and `minimus`; legacy config keys are ignored and legacy `/tier` arguments fail with the normal invalid-tier message.
- Simplified the extension by removing the legacy compatibility layer. Fresh installs still write an empty `{}` config with no shipped or prefilled default models, so each tier remains unconfigured until the user sets it with `/tier`.

## [0.2.0] - 2026-12-15

### Changed

- **Breaking:** renamed the virtual tier models from `tier/big`, `tier/middle`, `tier/small` to `tier/maximus`, `tier/medius`, `tier/minimus`.
- Canonical config keys are now `maximus`, `medius`, and `minimus`; `/tier` writes canonical keys and migrates legacy files.
- `/tier` still accepts `big`, `middle`, and `small` as aliases, while the interactive picker and mapping output show the new names.

### Compatibility

- Existing configs using legacy `big`, `middle`, and `small` keys are still read, with canonical keys taking precedence when both are present.

## [0.1.0] - 2026-12-15

### Added

- Virtual provider `tier` exposing `tier/big`, `tier/middle`, and `tier/small`.
- Per-tier routing to physical models configured in `~/.pi/agent/tier-models.json`.
- `/tier` interactive flow with Pi's model selector, per-model thinking-level choices, and a "follow selection level" option.
- Direct configuration with `/tier <tier> <provider>/<model>[:<thinkingLevel>]` and `/tier reset`.
- Friendly errors for unset tiers, unknown or virtual targets, and providers without credentials.
- Empty default configuration, so no personal model choices are shipped.
