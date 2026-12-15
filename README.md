# @mistgc/pi-tier-models

A [Pi](https://pi.dev) extension that adds a virtual provider `tier` with exactly three selectable models:

- `tier/maximus`
- `tier/medius`
- `tier/minimus`

Each tier routes every request to a physical model you configure. The mapping lives in `~/.pi/agent/tier-models.json` and can be changed at runtime with `/tier`, without restarting Pi.

## Why tiered models help multi-agent orchestration

Multi-agent workflows often give different roles different models: a strong model for planning and review, a balanced model for implementation, and a fast or cheap model for routine subtasks. Hard-coding those model ids everywhere couples prompts, scripts, and subagent definitions to specific providers.

With `tier/maximus`, `tier/medius`, and `tier/minimus`, agents select a role by capability tier while you control the actual providers and models in one place. Swap a model, change a thinking level, or move to a new provider across every agent at once.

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

3. Select `tier/maximus`, `tier/medius`, or `tier/minimus` in Pi's model picker (or with `pi --model tier/maximus`).

On first load the extension writes an empty `{}` config to `~/.pi/agent/tier-models.json`. No model defaults are shipped or preconfigured, so nothing routes until you set up each tier yourself.

## `/tier` usage

- `/tier` — without arguments, shows the current mapping. In interactive mode it opens a flow:
  1. Choose a tier.
  2. Pick a physical model from Pi's own model selector (virtual `tier` models are hidden).
  3. Choose a thinking level limited to what the selected model supports, or choose **follow selection level**.
- `/tier <tier> <provider>/<model>[:<thinkingLevel>]` — set a tier directly. `thinkingLevel` is optional and validated against the model's supported levels when the model is known.
- `/tier reset` — clear all tiers back to `{}`.

Valid tiers are `maximus`, `medius`, and `minimus`; any other name (including the removed legacy names `big`, `middle`, and `small`) is rejected with an invalid-tier message. Valid thinking levels are `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`.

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
  }
}
```

Only the canonical keys `maximus`, `medius`, and `minimus` are read. Missing keys are treated as unconfigured, and keys using the removed legacy names `big`, `middle`, and `small` are ignored.

`provider` and `model` must identify a physical model available in Pi. If `thinkingLevel` is set, it is the default thinking level for that tier when you select the tier model or start a fresh session; otherwise the tier follows the session's thinking level.

## Thinking-level behavior

- Tier models behave like normal models in the input UI. Use Pi's built-in `/thinking`, `Ctrl+S`, or `pi.setThinkingLevel()` to adjust the thinking level for the current session; this never modifies `tier-models.json`.
- Every request is routed with the session's selected thinking level (`request.thinkingLevel`), and Pi clamps it to what the physical model supports. A `thinkingLevel` in `tier-models.json` is a per-tier default, not a fixed override.
- Selecting a `tier/*` model applies its configured default thinking level when one is set; a tier without `thinkingLevel` leaves the session level unchanged. On a fresh session (`startup` or `new`) the default is also applied if the active model is a tier model. Resuming or forking a session keeps the thinking level recorded in that session, so per-session overrides survive.
- Each virtual tier advertises the thinking levels supported by its configured physical model (all levels when unconfigured or unavailable), refreshed on session start and whenever `/tier` saves a mapping, so `/thinking` only offers levels the real model supports.
- When you configure a tier interactively, the offered levels come from `getSupportedThinkingLevels()` for the chosen physical model. Direct `/tier` configuration rejects a level that the known model does not support.

## Errors you may see

- **Not configured**: the tier has no entry in `tier-models.json`. Run `/tier <tier> <provider>/<model>` or `/tier`.
- **Not an available physical model**: the target does not exist in Pi's model registry, or it points at another virtual (`pi-virtual`) model.
- **No credentials**: the provider for the target model has no configured auth. Run `/login`, or point the tier at another model.

## Note on Pi virtual models

`tier/maximus`, `tier/medius`, and `tier/minimus` are virtual catalog entries registered with `pi.registerVirtualModel()`. A virtual model never reaches a provider itself: Pi hands each request to the extension's `route()` callback, which selects the physical model and thinking level. Pi then streams the physical model and records the physical model on assistant messages, so retries, context accounting, and session history reflect the model that actually answered.

## Development

```bash
npm install --no-audit --no-fund
npm run typecheck
npm test
```

Tests isolate `HOME` and `USERPROFILE` in a temporary directory, so your real `~/.pi` configuration is not touched.

## License

MIT © 2026 mistgc
