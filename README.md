# @mistgc/pi-tier-models

A [Pi](https://pi.dev) extension that adds a virtual provider `tier` with:

- Chat models `tier/automatus`, `tier/maximus`, `tier/medius`, and `tier/minimus`
- A decision-only classifier model `tier/arbiter`

Each chat tier routes every request to a physical model you configure. `tier/automatus` uses `tier/arbiter` to choose which configured chat tier and thinking level should handle each new user task, then routes to that tier's physical model with the chosen level. Automatus's thinking level is arbiter-controlled and not user-selectable. `tier/arbiter` is a `classifier` model (not a chat model) that forwards classification calls to a configured physical classifier model with your credentials. The mapping lives in `~/.pi/agent/tier-models.json` and can be changed at runtime with `/tier`, without restarting Pi.

## Why tiered models help multi-agent orchestration

Multi-agent workflows often give different roles different models: a strong model for planning and review, a balanced model for implementation, and a fast or cheap model for routine subtasks. Hard-coding those model ids everywhere couples prompts, scripts, and subagent definitions to specific providers.

With `tier/maximus`, `tier/medius`, and `tier/minimus`, agents select a role by capability tier while you control the actual providers and models in one place. Swap a model, change a thinking level, or move to a new provider across every agent at once. `tier/automatus` adds one stable selection that lets your configured arbiter decide which configured tier and supported thinking level should handle each task, and `tier/arbiter` gives extensions and `codemode` scripts one stable name for decision-model work while leaving you free to change which classifier provider backs it.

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

4. Select `tier/automatus`, `tier/maximus`, `tier/medius`, or `tier/minimus` in Pi's model picker (or with `pi --model tier/automatus`). To use `tier/automatus` with two or more usable chat tiers, configure `tier/arbiter` as in step 3; with only one usable chat tier, `tier/automatus` routes to it directly. `tier/automatus` chooses its own thinking level through the arbiter (or a safe configured/model default when no arbiter decision is needed) and does not expose a user-selectable thinking level. `tier/arbiter` is not a chat model; use it through `codemode` or `ctx.modelRegistry.classify()`.

On first load the extension writes an empty `{}` config to `~/.pi/agent/tier-models.json`. No model defaults are shipped or preconfigured, so nothing routes until you set up each tier yourself.

## `/tier` usage

- `/tier` — without arguments, shows the current mapping of the four configurable tiers plus a summary line for the automatic `tier/automatus` model. In interactive mode it opens a flow:
  - Choose a tier. The tier page lists `automatus`, `maximus`, `medius`, `minimus`, and `arbiter`. `Tier Automatus → automatic (via Tier Arbiter)` is informational: selecting it explains automatic routing and returns to the tier page without changing configuration.
  - For `maximus`/`medius`/`minimus`: pick a physical chat model from Pi's own model selector (virtual `tier` models are hidden), then choose a thinking level limited to what the selected model supports, or choose **follow selection level**.
  - For `arbiter`: pick a physical classifier model from the list of available classifier models, or choose **`(none — leave empty)`** to clear it. Classifiers have no thinking-level page.
  - Saving returns to the tier page. Esc backs up one page and exits from the tier page.
- `/tier automatus` — explain that `tier/automatus` uses `tier/arbiter` to choose among configured chat tiers and the chosen model's supported thinking level; `automatus` itself has nothing to configure.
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

Chat tier `provider` and `model` must identify a physical chat model available in Pi. If `thinkingLevel` is set, it is the default thinking level for that tier when you select max/med/min tier models or start a fresh session; otherwise those tier models follow the session's thinking level. For `tier/automatus`, a target tier's configured `thinkingLevel` is only a safe fallback when no arbiter thinking decision is needed; it never overrides an arbiter-selected level. Chat tiers reject classifier targets.

`arbiter.provider` and `arbiter.model` must identify a physical classifier model available in Pi (a Pi model of type `classifier`, not a chat or virtual model). It is validated when you set it with `/tier` and again when classification runs.

## `tier/automatus` automatic routing

`tier/automatus` is a virtual chat model that uses the configured `tier/arbiter` model to decide which chat tier and thinking level should handle each new task, then routes the request to that tier's configured physical model with the selected level. It has no entry in `tier-models.json` of its own, and its thinking level cannot be selected or modified from the session.

- **Candidates** are the configured `maximus`, `medius`, and `minimus` tiers whose target resolves to an available physical chat model whose provider has configured credentials. Misconfigured or unauthenticated tiers are excluded from the choice.
- **Tier choice on each new user request** (`reason: "user"`, including steering and follow-up user messages): `tier/automatus` sends `tier/arbiter` a `choice` question named `tier` whose options are only the candidate tiers. The classifier state contains `task` (the latest user message text, capped at 12,000 characters) and, when there is prior conversation, `context` (up to four earlier user/assistant text messages, capped at 4,000 characters). Each option describes the tier's role and names its configured `provider/model`.
- **Thinking-level choice** is resolved from Pi metadata for the selected tier's target model. If that model supports more than one level, `tier/automatus` sends `tier/arbiter` a second `choice` question named `thinkingLevel` whose criteria are built on the fly from exactly `getSupportedThinkingLevels()` for that model, with a clear description for each valid level (including two-level models, `xhigh`/`max`, provider-mapped effort names, and any model-specific names Pi reports). It never uses a static global list of Automatus levels. The returned choice is validated against the model's supported levels; an unsupported but valid level is clamped to the nearest supported level, and a missing or invalid answer falls back safely to the target tier's configured level or a supported default instead of passing the session thinking level through. If the model has only one supported level, that level is used without a thinking-level arbiter call.
- **Runtime thinking-level cache**: the validated thinking level is cached in memory for the runtime per resolved target model identity, keyed by both provider and model ID (`provider + "\0" + modelId`, independent of display name). Repeated Automatus requests that resolve to the same target model reuse the cached level and skip the thinking-level arbiter call and prompt construction entirely; tier selection still runs as above. A different target model or the same model ID under a different provider is a cache miss and asks the arbiter again. The cache is not persisted; it is cleared whenever tier models refresh (initial load, `/tier` saves/reset, and `session_start` reload/resume/new/fork) and when the normalized tier config changes, so changing a mapping away and back recomputes instead of reusing stale levels. A cached level is also revalidated against the target model's current supported levels; if capabilities changed and the cached level is no longer supported, it is discarded and the level is derived/classified again safely.
- The chosen tier and thinking level are stored together as router state on the session branch (written only when either changes). Tool follow-ups (`continuation`) and automatic retries (`retry`) stay on the selected tier and its arbiter-selected level, or on the failed physical model for a retry, without calling the arbiter again or reading the session thinking level. Legacy router state without a thinking level, or state whose level is no longer supported, falls back safely to the target's configured/default supported level.
- Requests outside the agent loop (`direct`, such as compaction summaries or extension calls) do not call the arbiter: they use the previous physical model when it is still a candidate, otherwise the first usable of `medius`, `maximus`, and `minimus`, with the target's configured/default clamped thinking level rather than the session thinking level.
- **One usable tier** needs no decision, so `tier/automatus` routes directly to it without calling `tier/arbiter` and works even when `arbiter` is unset, using the target tier's configured `thinkingLevel` (clamped to the target model) or a supported default such as clamped `medium`. With **two or more usable tiers**, `tier/arbiter` must be configured and valid; if it is missing, misconfigured, errors, is aborted, or returns a tier that was not offered, the request fails with a clear error instead of silently falling back. A thinking-level arbiter error or abort likewise fails clearly rather than passing a user-selected level through.
- With **no usable chat tier**, `tier/automatus` fails with an error telling you to configure one with `/tier <maximus|medius|minimus> <provider>/<model>`.

`tier/automatus` validates and forwards each arbiter call the same way `tier/arbiter` does, including the request's abort signal. The arbiter remains decision-only: it returns tier and level choices, and `tier/automatus` is what clamps and forwards the selected level to the physical model.

## `tier/arbiter` decision model

`tier/arbiter` is exposed in Pi's classifier catalog as provider `tier`, id `arbiter`, type `classifier`. It never chats: it is not a virtual chat model, does not appear in `/model`, `--list-models`, or model pickers, and `pi --model tier/arbiter` fails. In addition to general classification calls, `tier/automatus` uses it to choose the handling tier and that target model's supported thinking level.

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
- **`tier/automatus`** does not expose a selectable thinking level. It is registered with no selectable virtual thinking levels, so Pi treats it as a non-reasoning model (`reasoning: false`), hides the session thinking indicator in the footer, disables thinking cycling, and clamps session `/thinking` or RPC changes to `off`. The runtime always ignores `request.thinkingLevel` for Automatus: session thinking settings are never forwarded to the routed model and never override the arbiter-selected level. The actual level used is shown on the routed physical model in the footer and recorded on assistant messages.
- Automatus's level comes from the arbiter (cached per target model as described above), or from safe fallbacks that never read the session setting: the target tier's configured `thinkingLevel` if supported, otherwise a level clamped from `medium` to the target model's supported levels (or the target's first supported level). Invalid or missing arbiter thinking answers are clamped/fallen back only to levels the chosen target model actually supports.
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
- **Arbiter not configured (automatus)**: `tier/automatus` needs `tier/arbiter` to choose between two or more usable chat tiers. Run `/tier arbiter <provider>/<model>`.
- **Classification failed (automatus)**: `tier/arbiter` was misconfigured, errored, was aborted, or returned a tier that was not offered. The request fails with that error instead of falling back. A thinking-level classification error or abort likewise fails clearly; an invalid/missing thinking-level answer on an otherwise successful call falls back safely to a level the chosen target model supports.

## Note on Pi virtual models and custom providers

`tier/automatus`, `tier/maximus`, `tier/medius`, and `tier/minimus` are virtual catalog entries registered with `pi.registerVirtualModel()`. A virtual model never reaches a provider itself: Pi hands each request to the extension's `route()` callback, which selects the physical model and thinking level. For `tier/automatus`, that callback may call `tier/arbiter`'s classifier for the tier and (on a cache miss) for the chosen target's supported thinking level before selecting the configured chat tier's physical model; the chosen tier and level are kept in virtual-model router state on the session branch. `tier/automatus` registers `thinkingLevels: []` so Pi exposes no user-selectable levels for it, and its route ignores the virtual `request.thinkingLevel`. Pi then streams the physical model with the routed level and records the physical model and level on assistant messages, so retries, context accounting, and session history reflect the model that actually answered.

`pi.registerVirtualModel()` only supports chat models, so `tier/arbiter` is exposed by registering a custom provider under the same `tier` provider id (with a constant virtual API key) and a `classifier` model plus `classify()` implementation. Pi composes that provider with the virtual chat models: chat listings (`getModels()`) stay virtual-only, while the classifier catalog (`getAllModels()`) keeps `tier/arbiter`. The classifier's availability is filtered so it is listed only while `arbiter` is configured.

## Development

```bash
npm install --no-audit --no-fund
npm run typecheck
npm test
```

Tests isolate `HOME` and `USERPROFILE` in a temporary directory, so your real `~/.pi` configuration is not touched.

## License

MIT © 2026 mistgc
