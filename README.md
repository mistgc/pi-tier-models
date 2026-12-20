# @mistgc/pi-tier-models

A [Pi](https://pi.dev) extension that adds a virtual provider `tier` with:

- Chat models `tier/automatus`, `tier/maximus`, `tier/medius`, and `tier/minimus`
- A decision-only classifier model `tier/arbiter`

Each chat tier routes every request to a physical model you configure. `tier/automatus` uses `tier/arbiter` to choose which configured chat tier should handle each new user task, then routes to that tier's physical model. `tier/arbiter` is a `classifier` model (not a chat model) that forwards classification calls to a configured physical classifier model with your credentials. The mapping lives in `~/.pi/agent/tier-models.json` and can be changed at runtime with `/tier`, without restarting Pi.

## Why tiered models help multi-agent orchestration

Multi-agent workflows often give different roles different models: a strong model for planning and review, a balanced model for implementation, and a fast or cheap model for routine subtasks. Hard-coding those model ids everywhere couples prompts, scripts, and subagent definitions to specific providers.

With `tier/maximus`, `tier/medius`, and `tier/minimus`, agents select a role by capability tier while you control the actual providers and models in one place. Swap a model, change a thinking level, or move to a new provider across every agent at once. `tier/automatus` adds one stable selection that lets your configured arbiter decide which configured tier should handle each task, and `tier/arbiter` gives extensions and `codemode` scripts one stable name for decision-model work while leaving you free to change which classifier provider backs it.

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

4. Select `tier/automatus`, `tier/maximus`, `tier/medius`, or `tier/minimus` in Pi's model picker (or with `pi --model tier/automatus`). To use `tier/automatus` with two or more usable chat tiers, configure `tier/arbiter` as in step 3; with only one usable chat tier, `tier/automatus` routes to it directly. `tier/arbiter` is not a chat model; use it through `codemode` or `ctx.modelRegistry.classify()`.

On first load the extension writes an empty `{}` config to `~/.pi/agent/tier-models.json`. No model defaults are shipped or preconfigured, so nothing routes until you set up each tier yourself.

## `/tier` usage

- `/tier` — without arguments, shows the current mapping of the four configurable tiers plus a summary line for the automatic `tier/automatus` model. In interactive mode it opens a flow:
  - Choose a tier. The tier page lists `automatus`, `maximus`, `medius`, `minimus`, and `arbiter`. `Tier Automatus → automatic (via Tier Arbiter)` is informational: selecting it explains automatic routing and returns to the tier page without changing configuration.
  - For `maximus`/`medius`/`minimus`: pick a physical chat model from Pi's own model selector (virtual `tier` models are hidden), then choose a thinking level limited to what the selected model supports, or choose **follow selection level**.
  - For `arbiter`: pick a physical classifier model from the list of available classifier models, or choose **`(none — leave empty)`** to clear it. Classifiers have no thinking-level page.
  - Saving returns to the tier page. Esc backs up one page and exits from the tier page.
- `/tier automatus` — explain that `tier/automatus` uses `tier/arbiter` to choose among configured chat tiers; `automatus` itself has nothing to configure.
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

Chat tier `provider` and `model` must identify a physical chat model available in Pi. If `thinkingLevel` is set, it is the default thinking level for that tier when you select the tier model or start a fresh session; otherwise the tier follows the session's thinking level. Chat tiers reject classifier targets.

`arbiter.provider` and `arbiter.model` must identify a physical classifier model available in Pi (a Pi model of type `classifier`, not a chat or virtual model). It is validated when you set it with `/tier` and again when classification runs.

## `tier/automatus` automatic routing

`tier/automatus` is a virtual chat model that uses the configured `tier/arbiter` model to decide which chat tier should handle the current task, then routes the request to that tier's configured physical model. It has no entry in `tier-models.json` of its own.

- **Candidates** are the configured `maximus`, `medius`, and `minimus` tiers whose target resolves to an available physical chat model whose provider has configured credentials. Misconfigured or unauthenticated tiers are excluded from the choice.
- **On each new user request** (`reason: "user"`, including steering and follow-up user messages), `tier/automatus` sends `tier/arbiter` a `choice` question named `tier` whose options are only the candidate tiers. The classifier state contains `task` (the latest user message text, capped at 12,000 characters) and, when there is prior conversation, `context` (up to four earlier user/assistant text messages, capped at 4,000 characters). Each option describes the tier's role and names its configured `provider/model`.
- The chosen tier's physical model handles the request with the session's selected thinking level, which Pi clamps to that model's supported levels. The chosen tier is stored as router state on the session branch (written only when it changes), so tool follow-ups (`continuation`) and automatic retries (`retry`) stay on the chosen tier, or on the failed physical model for a retry, without calling the arbiter again.
- Requests outside the agent loop (`direct`, such as compaction summaries or extension calls) do not call the arbiter: they use the previous physical model when it is still a candidate, otherwise the first usable of `medius`, `maximus`, and `minimus`.
- **One usable tier** needs no decision, so `tier/automatus` routes directly to it without calling `tier/arbiter` and works even when `arbiter` is unset. With **two or more usable tiers**, `tier/arbiter` must be configured and valid; if it is missing, misconfigured, errors, is aborted, or returns a tier that was not offered, the request fails with a clear error instead of silently falling back.
- With **no usable chat tier**, `tier/automatus` fails with an error telling you to configure one with `/tier <maximus|medius|minimus> <provider>/<model>`.

`tier/automatus` validates and forwards the arbiter call the same way `tier/arbiter` does, including the request's abort signal.

## `tier/arbiter` decision model

`tier/arbiter` is exposed in Pi's classifier catalog as provider `tier`, id `arbiter`, type `classifier`. It never chats: it is not a virtual chat model, does not appear in `/model`, `--list-models`, or model pickers, and `pi --model tier/arbiter` fails.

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

- Tier models behave like normal models in the input UI. Use Pi's built-in `/thinking`, `Ctrl+S`, or `pi.setThinkingLevel()` to adjust the thinking level for the current session; this never modifies `tier-models.json`.
- Every chat request is routed with the session's selected thinking level (`request.thinkingLevel`), and Pi clamps it to what the physical model supports. A `thinkingLevel` in `tier-models.json` is a per-tier default, not a fixed override.
- Selecting a `tier/*` chat model applies its configured default thinking level when one is set; a tier without `thinkingLevel` leaves the session level unchanged. `tier/automatus` has no configured default, so selecting it leaves the session level unchanged. On a fresh session (`startup` or `new`) the default is also applied if the active model is a tier chat model. Resuming or forking a session keeps the thinking level recorded in that session, so per-session overrides survive.
- Each virtual chat tier advertises the thinking levels supported by its configured physical model (all levels when unconfigured or unavailable), refreshed on session start and whenever `/tier` saves a mapping, so `/thinking` only offers levels the real model supports.
- `tier/automatus` advertises the union of the thinking levels supported by its configured chat-tier physical models (all levels when none resolve), refreshed the same way. Because the chosen tier can vary per request, Pi clamps the session's thinking level to the physical model that `tier/automatus` routes to.
- When you configure a chat tier interactively, the offered levels come from `getSupportedThinkingLevels()` for the chosen physical model. Direct `/tier` configuration rejects a level that the known model does not support. Classifier `tier/arbiter` has no thinking levels.

## Errors you may see

- **Not configured (chat tier)**: the tier has no entry in `tier-models.json`. Run `/tier <tier> <provider>/<model>` or `/tier`.
- **Not configured (arbiter)**: `tier/arbiter` has no entry or was cleared. Run `/tier arbiter <provider>/<model>` or configure it from the `/tier` UI.
- **Not an available physical model**: the chat target does not exist in Pi's chat registry, or it points at another virtual (`pi-virtual`) model. A classifier target for a chat tier is rejected with a message saying it is not a chat model.
- **Not a classifier model (arbiter)**: the arbiter target is a chat, virtual, or missing model. Point it at a physical model of type `classifier`.
- **No credentials**: the provider for the target model has no configured auth. Run `/login`, or point the tier at another model.
- **No usable chat tiers (automatus)**: `tier/automatus` found no configured chat tier whose physical model is available with credentials. Configure at least one of `maximus`, `medius`, or `minimus` with `/tier`.
- **Arbiter not configured (automatus)**: `tier/automatus` needs `tier/arbiter` to choose between two or more usable chat tiers. Run `/tier arbiter <provider>/<model>`.
- **Classification failed (automatus)**: `tier/arbiter` was misconfigured, errored, was aborted, or returned a tier that was not offered. The request fails with that error instead of falling back.

## Note on Pi virtual models and custom providers

`tier/automatus`, `tier/maximus`, `tier/medius`, and `tier/minimus` are virtual catalog entries registered with `pi.registerVirtualModel()`. A virtual model never reaches a provider itself: Pi hands each request to the extension's `route()` callback, which selects the physical model and thinking level. For `tier/automatus`, that callback may call `tier/arbiter`'s classifier before selecting the configured chat tier's physical model, and the chosen tier is kept in virtual-model router state on the session branch. Pi then streams the physical model and records the physical model on assistant messages, so retries, context accounting, and session history reflect the model that actually answered.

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
