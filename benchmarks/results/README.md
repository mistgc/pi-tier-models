# Saved prompt-cache benchmark results

These local, uncommitted JSON reports preserve the 10-turn and 20-turn live measurements discussed with the owner. They contain only provider/model identifiers, token/cost usage, and benchmark metadata; no credentials.

## Files

New rerun for the updated `/tier` configuration (`minimus=opencode-go/hy4-flash:high`) is summarized in `report-2026-12-20-current-config.md` with JSON reports `live-10t-current-config.json`, `live-20t-current-config.json`, `live-10t-cross-model.json`, `live-20t-cross-model.json`, and the diagnostic `live-20t-cross-model-fixed-recheck.json`.

- `live-10t-owner.json`: 10 turns x 3 strategies, existing `/tier` config (`opencode-go/deepseek-v4.1-flash` max/high/high).
- `live-10t-models.json`: 10 turns x 3 strategies, two-model switch (`opencode-go/deepseek-v4.1-flash:high` vs `opencode-go/glm-5.3-flash:high`).
- `live-20t-owner.json`: 20 turns x 3 strategies for the required owner-config scenario.
- `live-20t-models.json`: 20 turns x 3 strategies for the required two-model scenario.
- `live-20t-owner-actual-config-unintended.json`: raw unintended 20-turn run made when `/tier minimus` had externally changed to `opencode-go/hy4-flash:high`. Its fixed baseline (`opencode-go/deepseek-v4.1-flash:high`, 20 turns) was valid and reused for both 20-turn reports; its sticky/aggressive results were not used.

## Reproduction notes

The 10-turn reports were produced with the benchmark CLI and unique run IDs recorded inside each JSON report. The 20-turn fixed baseline was taken from run ID `cache-bench-2026-12-20-20t-owner-v1`; the missing sticky/aggressive strategies were measured through the same fixture, model resolution, usage normalization, and metrics code with run IDs `cache-bench-2026-12-20-20t-owner-v2` and `cache-bench-2026-12-20-20t-models-v2`, then merged with that identical fixed baseline. A full repeat from scratch can use the standard CLI with `--turns 20` and explicit `--target` overrides for all three tiers so external `/tier` edits cannot affect the scenario.

Actual successful usage across the unintended run plus the two 80-request corrective sets: 140 requests, 792,115 prompt tokens, 2,240 output tokens, and about $0.025685 reported cost (well below the 3M prompt-token and $0.10 report-cost caps, slightly above the approximate 120-request target because of the unintended run).

## 10-turn vs 20-turn summary

| Scenario | Strategy | 10-turn hit rate | 10-turn loss | 10-turn extra uncached | 20-turn hit rate | 20-turn loss | 20-turn extra uncached |
|---|---|---:|---:|---:|---:|---:|---:|
| existing config | fixed | 86.21% | 0.00 pp | 0 | 93.44% | 0.00 pp | 0 |
| existing config | sticky | 76.42% | 9.79 pp | 5,376 | 85.00% | 8.45 pp | 9,745 |
| existing config | aggressive | 68.71% | 17.49 pp | 9,558 | 81.41% | 12.03 pp | 13,868 |
| two models | fixed | 86.21% | 0.00 pp | 0 | 93.44% | 0.00 pp | 0 |
| two models | sticky | 73.90% | 12.31 pp | 6,212 | 83.09% | 10.35 pp | 11,225 |
| two models | aggressive | 74.04% | 12.17 pp | 6,158 | 77.71% | 15.73 pp | 17,208 |

The fixed baseline improves with more turns because the cold first request is amortized. Absolute percentage-point losses shrink for the existing-config sticky/aggressive cases and two-model sticky, while two-model aggressive increases as repeated switching prevents a stable cache. Full per-turn hit-rate sequences are in each JSON report's `strategies[].turnDetails`.

## Observed provider behavior

- Cached prefixes for `opencode-go/deepseek-v4.1-flash` grow in roughly 5.1k-5.4k token blocks; `opencode-go/glm-5.3-flash` cached around 4.48k tokens initially and sometimes later expanded after repeated requests.
- Switching back to an old model or thinking configuration can reuse an older cached prefix if it has not been evicted (seen in both 10-turn and 20-turn aggressive runs), but this is not guaranteed: some revisits still missed, and cache blocks can warm/evict differently across requests.
- These are small single-provider live samples with 16-token output caps; provider cache TTL/eviction and tokenization remain the dominant uncertainty.
