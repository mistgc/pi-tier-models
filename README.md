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

On first load the extension writes an empty `{}` config to `~/.pi/agent/tier-models.json`. No personal model defaults are shipped, so nothing routes until you configure it.

## `/tier` usage

- `/tier` — without arguments, shows the current mapping. In interactive mode it opens a flow:
  1. Choose a tier.
  2. Pick a physical model from Pi's own model selector (virtual `tier` models are hidden).
  3. Choose a thinking level limited to what the selected model supports, or choose **follow selection level**.
- `/tier <tier> <provider>/<model>[:<thinkingLevel>]` — set a tier directly. `thinkingLevel` is optional and validated against the model's supported levels when the model is known.
- `/tier reset` — clear all tiers back to `{}`.

Valid tiers are `maximus`, `medius`, and `minimus`. The legacy names `big`, `middle`, and `small` are still accepted as aliases in `/tier` arguments and map to `maximus`, `medius`, and `minimus` respectively. Valid thinking levels are `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`.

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

Legacy config files using the old keys `big`, `middle`, and `small` are still read, mapping to `maximus`, `medius`, and `minimus`. Canonical keys take precedence when both are present, and saving through `/tier` rewrites the file with the canonical keys.

`provider` and `model` must identify a physical model available in Pi. If `thinkingLevel` is set, requests use it; otherwise the tier follows the thinking level selected for the session.

## Thinking-level behavior

- Each virtual tier advertises all Pi thinking levels, so it remains selectable while you change models.
- When you configure a tier interactively, the offered levels come from `getSupportedThinkingLevels()` for the chosen physical model. Direct `/tier` configuration rejects a level that the known model does not support.
- A tier with `thinkingLevel` sends that level on every request. A tier without it forwards the session's selected thinking level (`request.thinkingLevel`).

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
