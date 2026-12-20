# Tier Automatus prompt-cache benchmark

This benchmark estimates how much provider prompt-cache reuse Tier Automatus routing can lose when a session switches between physical models, providers, or thinking configurations.

It is intentionally small, deterministic, and reproducible. The default mode is offline and makes no network requests. Live provider measurement is opt-in and protected by request, token, and cost caps.

## Metric definition

Pi normalizes provider token usage into `input`, `cacheRead`, `cacheWrite`, and `output`, where `input` is uncached input. The benchmark reports:

```text
prompt cache hit rate = cacheRead / (input + cacheRead + cacheWrite)
```

For each strategy it also reports:

- total prompt tokens = `input + cacheRead + cacheWrite`
- `cacheRead`, uncached `input`, `cacheWrite`, and `output` tokens
- model switches (provider/model changes between consecutive turns)
- thinking-level changes (configured/effective thinking level changes between turns)
- cache-hit-rate delta versus the fixed single-tier baseline
- percentage-point loss versus the fixed single-tier baseline
- extra uncached input tokens versus the baseline
- estimated/reported cost totals and cost difference when usage includes `cost` fields

If a provider does not report cache fields, live mode will show zero cache totals and emit a warning instead of fabricating hits. Missing credentials, missing model catalog entries, missing token usage, and budget overruns stop with a clear error. API keys and auth values are never printed or written by the benchmark.

## Conversation fixture

Every run builds the same deterministic coding-agent style multi-turn conversation:

- a stable system prompt containing deterministic repository context
- stable tool definitions (`read`, `edit`, `bash`, `grep`)
- a growing history of user tasks and synthetic assistant completion notes
- each turn appends only new content, so prior turns remain an exact prefix of later prompts

`--prompt-tokens` sets the approximate prompt size per request (default `5000`, intended to be long enough to exercise provider caches; the docs examples use the 4k-8k range). The fixture is deterministic; no timestamps from the wall clock or random values affect prompt text.

## Strategies

`fixed` is always included as the baseline. The other strategies are selected with `--strategies`:

- `fixed`: always route to the same tier/model/thinking target (baseline)
- `sticky`: start on one tier and make at most one switch to another tier after a designated turn, simulating Automatus keeping its sticky tier unless a clearly different task requires a change
- `aggressive`: cycle through the configured tier targets every turn or every N turns (`--switch-every`), simulating repeated model switching

Default tier targets in offline mode are synthetic (`sim-provider/sim-{maximus,medius,minimus}`). For real configuration shapes, pass `--tier-config ~/.pi/agent/tier-models.json` or override individual targets with `--target <tier>=<provider>/<model>[:<thinkingLevel>]`.

## Offline dry-run mode (default)

```bash
npm run bench:cache
npm run bench:cache -- --turns 8 --prompt-tokens 5000 --per-turn
npm run --silent bench:cache -- --format json > cache-report.json
```

The offline simulator models a provider prefix cache per cache key:

- Each cache key remembers the latest prompt and an expiry time.
- A request reuses the longest common character prefix with that remembered prompt, converted at roughly 4 characters per token.
- Prefixes below `--min-cache-tokens` do not count as cache hits.
- Entries expire after `--ttl-ms` of simulated time; turns advance simulated time by `--turn-interval-ms`.
- By default the cache key is the physical model (`provider/model`). Passing `--thinking-in-cache-key` separates cache entries by thinking level as well.
- Simulated `cacheWrite` is always zero; live mode reports the provider's actual `cacheWrite` when available.
- Each strategy starts with a fresh cold simulator cache, so strategies do not warm each other.
- Simulated cost uses synthetic rates shown in the report (`$3/$0.30/$3.75/$15` per million input/cacheRead/cacheWrite/output tokens) solely to show relative cost impact; it is not a provider quote.

Dry-run results show the expected shape: fixed stays warm after the first turn, one sticky switch loses the new model's cold prefix, aggressive switching loses more (and may partially reuse an older model's cached prefix if it switches back before `--ttl-ms` expires). Increase the turn interval or lower TTL to simulate cache expiry; use `--thinking-in-cache-key` to model providers where changing thinking configuration invalidates cache reuse.

## Live provider mode

Live mode uses Pi's configured model runtime (`ModelRuntime`) and the credentials already configured for the current user. It does not change `/tier` config, auth files, models, or settings.

```bash
npm run bench:cache -- --mode live --turns 10 --prompt-tokens 5000
npm run bench:cache -- --mode live --tier-config ~/.pi/agent/tier-models.json \
  --strategies fixed,sticky,aggressive --turns 10 --max-tokens 16 --max-requests 30 --max-cost-usd 0.05
```

Live runs:

- Read targets from `~/.pi/agent/tier-models.json` by default (or `--tier-config <path>`), then apply any `--target` overrides.
- Resolve each target to a physical catalog model with configured credentials; missing credentials/model entries fail before any request is sent with an actionable error.
- Use the model's supported thinking levels, clamping configured levels the same way Automatus does; `off` omits the reasoning parameter.
- Use a unique per-invocation `--run-id` (default random UUID) plus a per-strategy run nonce in the system prompt and a per-strategy `sessionId` (needed by session-routed providers such as opencode-go) so neither sequential strategies nor repeated benchmark invocations accidentally reuse stale provider cache; pass `--run-id` explicitly only when you intentionally want to reproduce the same cache namespace. The fixture structure and length remain identical.
- Send at most `--max-requests` requests (default 24), estimate total input tokens against `--max-input-tokens` (default 200000), and estimate worst-case cost against `--max-cost-usd` (default 1) before sending anything. Each completed request updates reported usage across the whole run; exceeding reported input tokens or cost stops further requests with an error.
- Use `maxRetries: 0` to keep request counts and spend bounded.

### Recommended small live validation

For a bounded measurement on cheap models with prompt caching, use 10 turns per strategy (the default for live validation):

```bash
npm run bench:cache -- --mode live --turns 10 --prompt-tokens 5000 --max-tokens 16 \
  --max-requests 30 --max-input-tokens 500000 --max-cost-usd 0.05 \
  --strategies fixed,sticky,aggressive --per-turn
```

This plans at most 30 requests (3 strategies x 10 turns), about 160k-170k prompt tokens per scenario, and tiny output budgets. Prefer 10 turns over 2-4 turns: the cold first turn and each switch turn add a roughly fixed uncached block (around 5k tokens in the tested fixtures), so short runs inflate percentage-point loss, while denominator growth over 10 turns gives a more stable comparison. Use `--target` overrides with tier names (`maximus`, `medius`, `minimus`) to choose specific low-cost models or two models with different providers, for example:

```bash
npm run bench:cache -- --mode live --turns 10 --max-tokens 16 \
  --max-requests 30 --max-input-tokens 500000 --max-cost-usd 0.05 \
  --fixed-tier medius --sticky-initial minimus --sticky-switch-tier maximus \
  --aggressive-tiers maximus,medius --switch-every 1 \
  --target maximus=provider-a/model-a:high \
  --target medius=provider-a/model-b:high \
  --target minimus=provider-a/model-b:high --per-turn
```

`--fixed-tier`, `--sticky-initial`, `--sticky-switch-tier`, and `--aggressive-tiers` choose which configured tier each strategy routes to on each turn.

## Interpreting results and limitations

- **Provider cache semantics differ.** OpenAI-compatible providers may report automatic cached-token counts, Anthropic can report explicit cache writes/reads, and some providers expose no cache usage or require minimum block sizes/TTLs. Dry-run is a transparent model, not a provider guarantee.
- **Live prompt text differs from the offline character estimate.** Providers tokenize differently, and server-side cache minimums/TTLs are provider-specific.
- **Output is intentionally tiny.** `--max-tokens 16` bounds cost; it measures prompt-cache behavior, not output quality or reasoning quality. Providers may truncate output or omit text when thinking uses the token budget.
- **Small sample.** A few turns and one prefix shape give directional insight only; variance across provider load, cache eviction, and session routing exists.
- **Switching back can reuse an older cache.** In simulation, if a model is revisited before its entry's TTL expires, the old prefix can still be reused. Real providers may evict sooner or isolate cache by session/account: 10-turn live runs showed alternating models often reusing each model's earlier cached prefix, while a revisited thinking configuration sometimes still missed. Cache reuse on switch-back is therefore possible but not guaranteed.
- **Turn count affects percentage-point loss.** In 10-turn live runs the cold first/switch turns stayed roughly constant in uncached tokens, so their percentage-point loss was lower than in 4-turn runs while the ordering of fixed, sticky, and aggressive strategies stayed informative. Very short runs such as 2 turns can exaggerate a single switch to nearly 50 percentage points.
- **Thinking configuration.** Whether a different thinking level invalidates provider prompt cache varies; dry-run defaults to model-only keys and offers `--thinking-in-cache-key` to explore the stricter model; live measurement shows the actual provider behavior.
- **No secrets.** Reports contain only provider/model identifiers, token/cost numbers, and fixture metadata; credentials are never included.

## Files and tests

- `benchmarks/cache-benchmark.ts`: fixture, simulated cache, metrics, strategy planner, dry-run/live runners, CLI, and table/JSON formatting.
- `test/cache-benchmark.test.ts`: unit tests for metrics, cache simulation/TTL, strategies, fixture determinism, configuration parsing, formatting, and CLI dry-run execution.
