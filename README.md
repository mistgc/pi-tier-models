# @mistgc/pi-tier-models

A [Pi](https://pi.dev) extension that adds a virtual provider `tier` with:

- Chat models `tier/automatus`, `tier/maximus`, `tier/medius`, and `tier/minimus`
- A decision-only classifier model `tier/arbiter`

Each chat tier routes every request to a physical model you configure. `tier/automatus` uses `tier/arbiter` to choose which configured chat tier should handle each new user task, preferring the session's current sticky tier and switching only when the new task clearly needs a different tier, then routes to that tier's configured physical model with the thinking level saved for that tier in `/tier` configuration. Automatus's own thinking level is not user-selectable. `tier/arbiter` is a `classifier` model (not a chat model) that forwards classification calls to a configured physical classifier model with your credentials. The mapping lives in `~/.pi/agent/tier-models.json` and can be changed at runtime with `/tier`, without restarting Pi.

## Why tiered models help multi-agent orchestration

Multi-agent workflows often give different roles different models: a strong model for planning and review, a balanced model for implementation, and a fast or cheap model for routine subtasks. Hard-coding those model ids everywhere couples prompts, scripts, and subagent definitions to specific providers.

With `tier/maximus`, `tier/medius`, and `tier/minimus`, agents select a role by capability tier while you control the actual providers and models in one place. Swap a model, change a thinking level, or move to a new provider across every agent at once. `tier/automatus` adds one stable selection that lets your configured arbiter decide which configured tier should handle each task, keeping the current sticky tier by default and using that tier's configured thinking level. `tier/arbiter` gives extensions and `codemode` scripts one stable name for decision-model work while leaving you free to change which classifier provider backs it.

## Prompt cache and model switching

`tier/automatus` automatically selects a tier. Switching to a different physical model, provider, or thinking-level configuration means the new model cannot reuse the provider's prompt cache for the existing long-conversation prefix, which can increase first-token latency and input cost. Sticky routing keeps the current tier by default and switches only when the new task clearly needs a different tier, which reduces but cannot completely avoid those switches. For long conversations or cache-sensitive workloads, prefer selecting a concrete tier model such as `tier/medius` directly so routing stays on one model and thinking configuration.

## Install

From GitHub:

```bash
pi install git:github.com/mistgc/pi-tier-models
```

From a local checkout:

```bash
pi install ./pi-tier-models
```

Or try it for a single run without installing:

```bash
pi -e ./pi-tier-models
```

The package has no runtime dependencies beyond the Pi packages that Pi itself provides (`@earendil-works/pi-coding-agent` and `@earendil-works/pi-ai`, declared as peer dependencies).

## Quick start

1. Install the package.
2. Point the tiers at physical models you have credentials for:

   ```bash
   /tier maximus openai-codex/gpt-6.3-astra:high
   /tier medius opencode-go/glm-5.4
   /tier minimus opencode-go/deepseek-v4.1-flash:off
   ```

3. Optionally point the decision tier at a physical classifier model:

   ```bash
   /tier arbiter opencode-go/gemini-decision-1
   ```

4. Select `tier/automatus`, `tier/maximus`, `tier/medius`, or `tier/minimus` in Pi's model picker (or with `pi --model tier/automatus`). To use `tier/automatus` with two or more usable chat tiers, configure `tier/arbiter` as in step 3; with only one usable chat tier, `tier/automatus` routes to it directly. `tier/automatus` keeps its current sticky tier by default, routes with that tier's configured thinking level (validated against the target model), and does not expose a user-selectable thinking level. `tier/arbiter` is not a chat model; use it through `codemode` or `ctx.modelRegistry.classify()`.

On first load the extension writes an empty `{}` config to `~/.pi/agent/tier-models.json`. No model defaults are shipped or preconfigured, so nothing routes until you set up each tier yourself.

## `/tier` usage

- `/tier` — without arguments, shows the current mapping of the four configurable tiers plus a summary line for the automatic `tier/automatus` model. In interactive mode it opens a flow:
  - Choose a tier. The tier page lists `automatus`, `maximus`, `medius`, `minimus`, and `arbiter`. `Tier Automatus → automatic (via Tier Arbiter)` is informational: selecting it explains automatic routing and returns to the tier page without changing configuration.
  - For `maximus`/`medius`/`minimus`: pick a physical chat model from Pi's own model selector (virtual `tier` models are hidden), then choose a thinking level limited to what the selected model supports, or choose **follow selection level**.
  - For `arbiter`: pick a physical classifier model from the list of available classifier models, or choose **`(none — leave empty)`** to clear it. Classifiers have no thinking-level page.
  - Saving returns to the tier page. Esc backs up one page and exits from the tier page.
- `/tier automatus` — explain that `tier/automatus` uses `tier/arbiter` to choose among configured chat tiers, keeping its current sticky tier by default and switching only when clearly needed, and applies the selected tier's configured thinking level; `automatus` itself has nothing to configure.
- `/tier <tier> <provider>/<model>[:<thinkingLevel>]` — set a chat tier directly. `thinkingLevel` is optional and validated against the model's supported levels when the model is known. Classifier models are rejected for chat tiers.
- `/tier arbiter <provider>/<model>` — set `tier/arbiter` after validating that the target is a physical classifier model. `thinkingLevel` is not accepted for `arbiter`.
- `/tier arbiter clear` (or `/tier arbiter none`) — clear the arbiter entry. Other tiers are left unchanged.
- `/tier reset` — clear all four configurable tiers back to `{}` (`automatus` needs no entry).

Valid configurable tiers are `maximus`, `medius`, `minimus`, and `arbiter`; `automatus` is handled as the informational command above, and any other name (including the removed legacy names `big`, `middle`, and `small`) is rejected with an invalid-tier message. Valid thinking levels are `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`.

## Configuration

`~/.pi/agent/tier-models.json` is plain JSON:

```json
{
  "maximus": {
    "provider": "openai-codex",
    "model": "gpt-6.3-astra",
    "thinkingLevel": "high"
  },
  "medius": {
    "provider": "opencode-go",
    "model": "glm-5.4"
  },
  "minimus": {
    "provider": "opencode-go",
    "model": "deepseek-v4.1-flash",
    "thinkingLevel": "low"
  },
  "arbiter": {
    "provider": "opencode-go",
    "model": "gemini-decision-1"
  }
}
```

Only the canonical keys `maximus`, `medius`, `minimus`, and `arbiter` are read. Missing keys are treated as unconfigured, and keys using the removed legacy names `big`, `middle`, and `small` are ignored. `arbiter` is optional and has no `thinkingLevel`.

Chat tier `provider` and `model` must identify a physical chat model available in Pi. If `thinkingLevel` is set, it is the default thinking level for that tier when you select max/med/min tier models or start a fresh session; otherwise those tier models follow the session's thinking level. For `tier/automatus`, the selected tier's configured `thinkingLevel` is the routed thinking level, validated against the resolved physical model with a safe fallback when the configured level is missing, stale, or unsupported; session thinking settings are never forwarded. Chat tiers reject classifier targets.

`arbiter.provider` and `arbiter.model` must identify a physical classifier model available in Pi (a Pi model of type `classifier`, not a chat or virtual model). It is validated when you set it with `/tier` and again when classification runs.

## `tier/automatus` automatic routing

`tier/automatus` is a virtual chat model that uses the configured `tier/arbiter` model to decide which chat tier should handle each new task. Routing is sticky within a session: Automatus keeps the current sticky tier by default and switches only when a new task clearly needs a different tier, then routes to that tier's configured physical model with the thinking level saved for that tier. It has no entry in `tier-models.json` of its own, and its own thinking level cannot be selected or modified from the session.

- **Candidates** are the configured `maximus`, `medius`, and `minimus` tiers whose target resolves to an available physical chat model whose provider has configured credentials. Misconfigured or unauthenticated tiers are excluded from the choice.
- **Tier choice on each new user request** (`reason: "user"`, including steering and follow-up user messages): `tier/automatus` sends `tier/arbiter` at most one `choice` question named `tier` whose options are only the candidate tiers. The classifier state contains `task` (the latest user message text, capped at 12,000 characters) and, when there is prior conversation, `context` (up to four earlier user/assistant text messages, capped at 4,000 characters). Each option describes the tier's role and names its configured `provider/model`. On the first decision, or whenever there is no valid sticky tier, the arbiter chooses normally from Maximus, Medius, and Minimus, and the chosen tier becomes the current sticky tier. On later new user turns, the classifier state includes `currentTier` with the readable tier name (for example `Tier Medius`), the current tier option is marked in the criteria, and the instructions require keeping the current sticky tier by default and switching to another tier only when the new user task clearly requires an upgrade or downgrade; if the task is ambiguous or the arbiter is uncertain, it should keep the current tier. A switch updates the sticky tier. Each new user turn still makes at most one arbiter call, with no extra requests or second decision, and the arbiter is never asked for a thinking level.
- **Arbiter failure on later turns**: if a later new-user-turn arbiter call errors, is unavailable, or returns an invalid choice while the current sticky tier is still valid, `tier/automatus` keeps the current sticky tier and routes to its configured model and thinking level. Request aborts still fail clearly. On the first decision (no valid sticky tier), existing failures remain errors instead of silently falling back.
- **Thinking level** comes directly from the selected tier's `/tier` configuration and is validated against `getSupportedThinkingLevels()` for the resolved target model. A supported configured level is used unchanged. A stale or unsupported configured level is clamped to a level the target model supports; a missing or invalid configured level falls back to a supported default (a clamped `medium`, then the target's first supported level, or `off` for non-reasoning models). Automatus never forwards or reads the session/RPC thinking level (`request.thinkingLevel`), so a user-selected Automatus level can never override the configured tier level. There is no second arbiter classification, no dynamic thinking prompt/criteria, and no runtime thinking-level cache.
- **Sticky state and `/tier` refresh**: the current sticky tier is stored as virtual-model router state on the session branch (written only when it changes). Tool follow-ups (`continuation`) and automatic retries (`retry`) stay on the current turn's tier, its configured model, and thinking level, or on the failed physical model for a retry, without calling the arbiter again. Only the tier identity is stored and the config is reread on every request, so a still-valid sticky tier immediately uses the new target model and thinking level after `/tier` saves, resets, or refreshes without losing the sticky tier itself; stale targets are never reused. If the sticky tier's configuration is missing, invalid, or no longer usable, Automatus safely falls back or rehandles the decision using currently usable candidates. State follows Pi session branches across fork/branch/compaction, and a new session starts without sticky state. Legacy router state carrying a thinking level is ignored in favor of the current tier configuration.
- Requests outside the agent loop (`direct`, such as compaction summaries or extension calls) do not call the arbiter: they use the previous physical model when it is still a candidate, otherwise the first usable of `medius`, `maximus`, and `minimus`, with that tier's configured/validated thinking level rather than the session thinking level.
- **One usable tier** needs no decision, so `tier/automatus` routes directly to it without calling `tier/arbiter` and works even when `arbiter` is unset, using the target tier's configured `thinkingLevel` validated/clamped against the target model or a supported default such as clamped `medium`. A stale sticky tier pointing elsewhere is updated to the usable fallback tier. With **two or more usable tiers**, `tier/arbiter` must be configured and valid for a first decision; if it is missing, misconfigured, errors, is aborted, or returns a tier that was not offered on that first decision, the request fails with a clear error instead of silently falling back.
- With **no usable chat tier**, `tier/automatus` fails with an error telling you to configure one with `/tier <maximus|medius|minimus> <provider>/<model>`.

`tier/automatus` validates and forwards the arbiter call the same way `tier/arbiter` does, including the request's abort signal. The arbiter remains decision-only: it returns the tier choice, and `tier/automatus` validates and forwards the selected tier's configured thinking level to the physical model.

## Using `tier/automatus` with native Pi subagents

`tier/automatus` is a good fit for native Pi subagents (`pi-subagents`) that need automatic tier selection. Subagents usually start as independent, shorter new tasks rather than long multi-turn conversations, so choosing Maximus, Medius, or Minimus by task difficulty gives good cost and quality tradeoffs; parallel subagents can each make independent decisions, and they usually have no long conversation prefix prompt cache to break. Sticky routing mainly helps multi-turn sessions; every new user turn in a subagent still makes at most one arbiter decision request.

Limitations and notes:

- The child process must load `pi-tier-models` and have a usable `tier/arbiter` for automatic selection when more than one chat tier is usable, along with configured chat tiers.
- `tier/automatus` itself has no selectable thinking level: thinking suffixes, agent `thinking` settings, and inherited `/thinking` do not apply to Automatus. The routed request uses the thinking level configured for the selected tier in `/tier`; dedicated agents can set `thinking` to `false` or `off` if they do not want a session thinking setting.
- The Arbiter sees only the latest user task text plus a short bounded context window (task capped at 12,000 characters plus up to four earlier messages capped at 4,000 characters, about 16,000 characters total), not the full transcript. Short prompts after a fork or complex tasks that rely on large amounts of history should specify a concrete tier model directly instead of `tier/automatus`.
- External, non-native Pi subagent adapters cannot use virtual models such as `tier/automatus`; use it only through native Pi subagents that load this extension.

## `tier/arbiter` decision model

`tier/arbiter` is exposed in Pi's classifier catalog as provider `tier`, id `arbiter`, type `classifier`. It never chats: it is not a virtual chat model, does not appear in `/model`, `--list-models`, or model pickers, and `pi --model tier/arbiter` fails. In addition to general classification calls, `tier/automatus` uses it to choose only the handling tier on each new user turn, preferring the current sticky tier.

When configured, it is listed by `models.getAvailableOfType("classifier")` and works with both extension and `codemode` calls:

```ts
// Extension code
const arbiter = ctx.modelRegistry.findOfType("classifier", "tier", "arbiter");
const result = await ctx.modelRegistry.classify(arbiter, {
  state: { message: "The change works, thanks." },
  questions: {
    approved: {
      type: "bool",
      instructions: "Does the user approve?",
      criteria: { true: "Approval", false: "No approval" },
    },
  },
});
```

```js
// codemode script
const arbiter = await models.getModelOfType("classifier", "tier", "arbiter");
const result = await models.classify(arbiter, {
  state: { message: "The change works, thanks." },
  questions: {
    approved: {
      type: "bool",
      instructions: "Does the user approve?",
      criteria: { true: "Approval", false: "No approval" },
    },
  },
});
```

The wrapper forwards the call's context, options such as signal/temperature/session id, result, usage, and errors to the configured physical classifier model using that model provider's credentials.

When `arbiter` is absent or cleared, `tier/arbiter` is not listed as available (`models.getAvailableOfType("classifier")` omits it) and classification returns a `classifierErrorResult` whose message tells you to configure it with `/tier arbiter <provider>/<model>`. Misconfigured targets (chat, virtual, or missing) likewise return clear classifier error results instead of throwing.

## Thinking-level behavior

- **`tier/maximus`, `tier/medius`, `tier/minimus`** behave like normal customizable chat models in the input UI and RPC. Use Pi's built-in `/thinking`, `Ctrl+S`, or `pi.setThinkingLevel()` to adjust the thinking level for the current session; this never modifies `tier-models.json`. Every request forwards the session's selected level (`request.thinkingLevel`), and Pi clamps it to what the physical model supports. A `thinkingLevel` in `tier-models.json` is a per-tier default, not a fixed override. Selecting one of these tier models applies its configured default thinking level when one is set; a tier without `thinkingLevel` leaves the session level unchanged. On a fresh session (`startup` or `new`) the default is also applied if the active model is one of these tier models. Resuming or forking a session keeps the thinking level recorded in that session, so per-session overrides survive.
- **`tier/automatus`** does not expose a selectable thinking level. It is registered with no selectable virtual thinking levels, so Pi treats it as a non-reasoning model (`reasoning: false`), hides the session thinking indicator in the footer, disables thinking cycling, and clamps session `/thinking` or RPC changes to `off`. The runtime always ignores `request.thinkingLevel` for Automatus: session thinking settings are never forwarded to the routed model and never override the selected tier's configured level. The actual level used is shown on the routed physical model in the footer and recorded on assistant messages.
- Automatus's level comes from the selected sticky tier's configured `thinkingLevel`, validated against the resolved target model's supported levels; if that configuration is missing, stale, unsupported, or invalid, Automatus clamps or falls back to a supported default and never reads the session setting. Sticky tier switching or `/tier` updates only change which configured tier level is used.
- Each max/med/min virtual chat tier advertises the thinking levels supported by its configured physical model (all levels when unconfigured or unavailable), refreshed on session start and whenever `/tier` saves a mapping, so `/thinking` only offers levels the real model supports. Automatus always advertises an empty selectable list and is refreshed the same way without gaining user-selectable levels.
- When you configure a chat tier interactively, the offered levels come from `getSupportedThinkingLevels()` for the chosen physical model. Direct `/tier` configuration rejects a level that the known model does not support. Classifier `tier/arbiter` has no thinking levels.

### Pi UI limitation for Automatus

Pi's public virtual-model API only lets an extension declare which thinking levels are offered; it cannot remove the thinking-level control entirely. With `thinkingLevels: []`, Pi's `getSupportedThinkingLevels()` returns `["off"]` for any non-reasoning model, so `/thinking` still opens a selector containing only `off`, RPC `get_available_thinking_levels` reports `["off"]`, and `set_thinking_level` accepts the command but clamps it to `off`; `cycle_thinking_level` returns `null`. The extension therefore enforces non-selectability through model metadata plus runtime ignoring of the session level, without patching Pi core.

## Errors you may see

- **Not configured (chat tier)**: the tier has no entry in `tier-models.json`. Run `/tier <tier> <provider>/<model>` or `/tier`.
- **Not configured (arbiter)**: `tier/arbiter` has no entry or was cleared. Run `/tier arbiter <provider>/<model>` or configure it from the `/tier` UI.
- **Not an available physical model**: the chat target does not exist in Pi's chat registry, or it points at another virtual (`pi-virtual`) model. A classifier target for a chat tier is rejected with a message saying it is not a chat model.
- **Not a classifier model (arbiter)**: the arbiter target is a chat, virtual, or missing model. Point it at a physical model of type `classifier`.
- **No credentials**: the provider for the target model has no configured auth. Run `/login`, or point the tier at another model.
- **No usable chat tiers (automatus)**: `tier/automatus` found no configured chat tier whose physical model is available with credentials. Configure at least one of `maximus`, `medius`, or `minimus` with `/tier`.
- **Arbiter not configured (automatus)**: `tier/automatus` needs `tier/arbiter` for a first decision between two or more usable chat tiers. Run `/tier arbiter <provider>/<model>`. If a valid sticky tier already exists, later turns keep using it when the arbiter is unavailable.
- **Classification failed (automatus)**: on a first decision (no valid sticky tier), `tier/arbiter` was misconfigured, errored, was aborted, or returned a tier that was not offered; the request fails with that error instead of falling back. On a later turn with a valid sticky tier, arbiter errors/unavailability keep the sticky tier instead, while request aborts still fail clearly. Configured thinking levels that are missing, stale, or unsupported never fail routing; they clamp or fall back safely to a level the chosen target model supports.

## Note on Pi virtual models and custom providers

`tier/automatus`, `tier/maximus`, `tier/medius`, and `tier/minimus` are virtual catalog entries registered with `pi.registerVirtualModel()`. A virtual model never reaches a provider itself: Pi hands each request to the extension's `route()` callback, which selects the physical model and thinking level. For `tier/automatus`, that callback calls `tier/arbiter`'s classifier at most once per new user turn for the tier only (passing the current sticky tier when valid), then routes directly to that tier's configured physical model with the tier's validated configured thinking level; the sticky tier is kept in virtual-model router state on the session branch. `tier/automatus` registers `thinkingLevels: []` so Pi exposes no user-selectable levels for it, and its route ignores the virtual `request.thinkingLevel`. Pi then streams the physical model with the routed level and records the physical model and level on assistant messages, so retries, context accounting, and session history reflect the model that actually answered.

`pi.registerVirtualModel()` only supports chat models, so `tier/arbiter` is exposed by registering a custom provider under the same `tier` provider id (with a constant virtual API key) and a `classifier` model plus `classify()` implementation. Pi composes that provider with the virtual chat models: chat listings (`getModels()`) stay virtual-only, while the classifier catalog (`getAllModels()`) keeps `tier/arbiter`. The classifier's availability is filtered so it is listed only while `arbiter` is configured.

## Benchmark

The prompt-cache benchmark estimates how much provider prompt-cache reuse Tier Automatus routing can lose when a session switches physical models, providers, or thinking configurations. It runs the same deterministic multi-turn coding-agent fixture through three strategies:

- **`fixed`** — always routes to one tier/model/thinking target; the baseline.
- **`sticky`** — starts on one tier and makes at most one switch after a designated turn, approximating Automatus keeping its current sticky tier unless a new task clearly needs another.
- **`aggressive`** — cycles through configured tier targets every turn (or every `--switch-every` turns), approximating repeated switching.

The reported prompt cache hit rate is `cacheRead / (input + cacheRead + cacheWrite)`. Results also include cache reads, uncached input, cache writes, output tokens, model and thinking-level switches, hit-rate loss and extra uncached tokens versus `fixed`, and cost differences when usage includes cost.

### Running

Offline dry-run (default; no network or credentials needed):

```bash
npm run bench:cache
npm run bench:cache -- --turns 8 --prompt-tokens 5000 --per-turn
```

Bounded live mode uses Pi's configured model runtime and credentials without modifying `/tier`, auth files, models, or settings. Pin targets with `--target <tier>=<provider>/<model>[:<thinkingLevel>]` so external `/tier` edits cannot change a scenario, and keep the default random per-invocation `--run-id` so runs do not accidentally share provider cache:

```bash
npm run bench:cache -- --mode live --turns 10 --prompt-tokens 5000 --max-tokens 16 \
  --max-requests 30 --max-input-tokens 500000 --max-cost-usd 0.05 \
  --strategies fixed,sticky,aggressive --per-turn
```

Live runs check estimated worst-case requests, input tokens, and cost against `--max-requests`, `--max-input-tokens`, and `--max-cost-usd` before sending anything, enforce the token and cost caps from reported usage during the run, use `maxRetries: 0`, and emit a warning with zero cache totals instead of inventing hits if a provider omits cache fields. Credentials and auth values are never printed or written. See [`benchmarks/README.md`](benchmarks/README.md) for metric definitions, fixture and cache-simulation details, strategy options, and limitations.

### Latest live results (2026-12-20)

Measured with the current `/tier` mapping: `maximus=opencode-go/deepseek-v4.1-flash:max`, `medius=opencode-go/deepseek-v4.1-flash:high`, `minimus=opencode-go/hy4-flash:high`. Targets were pinned explicitly with 5,000-token prompt targets, `--max-tokens 16` (every successful response reported 16 output tokens and zero cache-write tokens), `--max-requests` 30 or 60, `--max-input-tokens` 400,000/250,000, and `--max-cost-usd 0.05` per invocation. Across the four main runs plus the fixed recheck: 200 successful requests, 1,118,259 prompt tokens, 3,200 output tokens, and $0.027725 reported cost, all within the caps. Raw JSON and the full write-up are in [`benchmarks/results/report-2026-12-20-current-config.md`](benchmarks/results/report-2026-12-20-current-config.md).

**Scenario A — current configuration** (`fixed=medius`; `sticky` starts on `minimus` and switches to `maximus` at turn 6 for 10 turns / turn 11 for 20 turns; `aggressive` cycles `maximus,medius,minimus` every turn):

| Turns | Strategy | Hit rate | Loss vs fixed | Extra uncached tokens |
|---:|---|---:|---:|---:|
| 10 | fixed | 86.22% | 0.00 pp | 0 |
| 10 | sticky | 78.00% | 8.23 pp | 4,132 |
| 10 | aggressive | 68.23% | 17.99 pp | 9,536 |
| 20 | fixed | 93.46% | 0.00 pp | 0 |
| 20 | sticky | 86.03% | 7.43 pp | 8,122 |
| 20 | aggressive | 81.58% | 11.88 pp | 13,365 |

**Scenario B — cross-model switching** (`opencode-go/deepseek-v4.1-flash:high` versus `opencode-go/hy4-flash:high`, thinking held at `high`; `fixed=deepseek/high`; `sticky` starts on `deepseek/high` and switches to `hy4/high` at the same turn; `aggressive` alternates the two models every turn):

| Turns | Strategy | Hit rate | Loss vs fixed | Extra uncached tokens |
|---:|---|---:|---:|---:|
| 10 | fixed | 86.21% | 0.00 pp | 0 |
| 10 | sticky | 78.02% | 8.19 pp | 4,142 |
| 10 | aggressive | 77.33% | 8.88 pp | 4,507 |
| 20 | fixed (original run) | 81.84% | 0.00 pp | 0 |
| 20 | sticky | 82.41% | -0.57 pp | -1,126 |
| 20 | aggressive | 87.54% | -5.70 pp | -6,926 |
| 20 | fixed (independent recheck) | 86.29% | 0.00 pp | 0 |

In the 20-turn Scenario B run, the original `fixed` baseline (81.84%) was depressed by two abnormal full-prefix misses on the unchanged route (turns 8-9), and the independent fixed-only recheck also saw one unexpected miss (turn 14), landing at 86.29%. Relative to that recheck, sticky's 82.41% is a 3.88 pp loss and aggressive's 87.54% is 1.25 pp higher; the apparent negative losses against the original in-run baseline reflect provider-side cache eviction/routing variance, not a benefit from switching. Switch-back cache reuse was observed—aggressive in Scenario B paid cold misses only on turns 1-2 despite 9 model switches in 10 turns and 19 in 20 turns—but it remains best-effort and cannot be relied on.

Compared with the previous configuration (`deepseek-v4.1-flash` at max/high/high, and a two-model comparison using `deepseek-v4.1-flash:high` versus `glm-5.3-flash:high`): Scenario A fixed and aggressive were nearly unchanged (-0.48 to +0.17 pp), while sticky was +1.58 pp (10 turns) and +1.03 pp (20 turns); Scenario B 10-turn sticky and aggressive were +4.12 pp and +3.29 pp higher with fixed unchanged. Scenario B 20-turn raw deltas are dominated by the fixed-run misses above, so they should not be read as routing improvements. Exact old/new per-strategy numbers are in the detailed report.

**Limitations.** These are small live samples (10 and 20 turns, one fixture shape, one provider), not a quality or cost ranking. `--max-tokens 16` bounds spend and measures prompt-cache behavior only, not output or reasoning quality. Provider cache semantics, block sizes, TTLs, routing, load, and eviction vary and can fluctuate between runs; offline dry-run results are a transparent simulation, not a provider guarantee. Shorter runs and cold first/switch turns can exaggerate percentage-point losses. Treat these numbers as directional.

## Development

```bash
npm install --no-audit --no-fund
npm run typecheck
npm test
```

Tests isolate `HOME` and `USERPROFILE` in a temporary directory, so your real `~/.pi` configuration is not touched.

## License

MIT © 2026 mistgc
