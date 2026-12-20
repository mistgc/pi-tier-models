# Prompt-cache benchmark rerun for the updated `/tier` configuration (2026-12-20)

Local, uncommitted measurements. No extension routing code was modified. The existing benchmark CLI already supported explicit `--target` overrides, so only result files and this report were added.

## Actual `/tier` configuration read before the runs

Read from `~/.pi/agent/tier-models.json`:

| Tier | Provider/model | thinkingLevel |
|---|---|---|
| maximus | `opencode-go/deepseek-v4.1-flash` | `max` |
| medius | `opencode-go/deepseek-v4.1-flash` | `high` |
| minimus | `opencode-go/hy4-flash` | `high` |
| arbiter | `qwen-token-plan-individual-cn/decision-model` | n/a |

This differs from the previous configuration (`opencode-go/deepseek-v4.1-flash` at max/high/high): minimus is now a different physical model, `opencode-go/hy4-flash:high`. All benchmark targets were pinned explicitly to the captured mapping so an external `/tier` edit could not change a run midway.

## Scenarios and runs

- **Scenario A (current tier configuration):** maximus=`opencode-go/deepseek-v4.1-flash:max`, medius=`opencode-go/deepseek-v4.1-flash:high`, minimus=`opencode-go/hy4-flash:high`. Strategy defaults: fixed=medius; sticky=minimus then switches to maximus at turn 6 (10-turn) / turn 11 (20-turn); aggressive cycles maximus,medius,minimus every turn.
- **Scenario B (cross-model switching):** because the current configuration has two physical models, used `opencode-go/deepseek-v4.1-flash:high` and `opencode-go/hy4-flash:high` with thinking held at high to isolate physical-model switching. Targets: maximus=`opencode-go/hy4-flash:high`, medius=`opencode-go/deepseek-v4.1-flash:high`, minimus=`opencode-go/deepseek-v4.1-flash:high`; aggressive tiers alternate `maximus,medius` every turn. This mirrors the structure of the previous two-model comparison (which used glm-5.3-flash vs deepseek-v4.1-flash at high/high).
- Common settings: live mode, prompt target 5000 tokens/turn, `--max-tokens 16` (every successful response reported exactly 16 output tokens), fixed conversation prefix fixture, per-run unique `--run-id`, per-strategy nonce/session isolation, `--max-requests` 30 or 60, `--max-input-tokens 400000` (250000 for the recheck), `--max-cost-usd 0.05` per invocation. No credentials are included in reports.

## Results

### Scenario A — current `/tier` configuration, 10 turns

Run ID: `cache-bench-2026-12-20-10t-current-config-v3`

| Strategy | Hit rate | Loss vs fixed | Extra uncached | Model switches | Thinking changes | Prompt | Cache read | Uncached input | Output | Reported cost |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| fixed | 86.22% | 0.00 pp | 0 | 0 | 0 | 54,928 | 47,360 | 7,568 | 160 | $0.001373 |
| sticky | 78.00% | 8.23 pp | 4,132 | 1 | 1 | 53,172 | 41,472 | 11,700 | 160 | $0.001491 |
| aggressive | 68.23% | 17.99 pp | 9,536 | 6 | 6 | 53,840 | 36,736 | 17,104 | 160 | $0.002308 |

Per-turn hit rate (turns 1-10):
- fixed: 0.0, 96.1, 95.2, 94.4, 93.6, 97.5, 96.7, 95.9, 94.9, 94.0%
- sticky: 0.0, 97.6, 96.5, 95.5, 94.6, 0.0, 97.0, 98.4, 97.5, 98.8%
- aggressive: 0.0, 0.0, 0.0, 97.1, 96.3, 93.7, 97.0, 96.2, 95.6, 96.6%

### Scenario A — current `/tier` configuration, 20 turns

Run ID: `cache-bench-2026-12-20-20t-current-config-v1`

| Strategy | Hit rate | Loss vs fixed | Extra uncached | Model switches | Thinking changes | Prompt | Cache read | Uncached input | Output | Reported cost |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| fixed | 93.46% | 0.00 pp | 0 | 0 | 0 | 114,771 | 107,264 | 7,507 | 320 | $0.001640 |
| sticky | 86.03% | 7.43 pp | 8,122 | 1 | 1 | 111,877 | 96,248 | 15,629 | 320 | $0.002241 |
| aggressive | 81.58% | 11.88 pp | 13,365 | 12 | 13 | 113,288 | 92,416 | 20,872 | 320 | $0.003039 |

Per-turn trend (turns 1-20):
- fixed: only turn 1 missed; turns 2-20 were 96.9-98.9% hits.
- sticky: turn 1 cold; turns 2-10 on hy4-flash hit 94.4-98.6%; turn 11 switched to deepseek/max and was cold; turns 12-20 hit 92.6-96.0%.
- aggressive: turns 1-3 cold for the three distinct targets (deepseek/max, deepseek/high, hy4/high); turns 4-20 all hit 92.4-96.7%, including every revisit to an earlier model/thinking target.

### Scenario B — cross-model switching (deepseek-v4.1-flash:high vs hy4-flash:high), 10 turns

Run ID: `cache-bench-2026-12-20-10t-cross-model-v1`

| Strategy | Hit rate | Loss vs fixed | Extra uncached | Model switches | Thinking changes | Prompt | Cache read | Uncached input | Output | Reported cost |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| fixed | 86.21% | 0.00 pp | 0 | 0 | 0 | 54,938 | 47,360 | 7,578 | 160 | $0.001375 |
| sticky | 78.02% | 8.19 pp | 4,142 | 1 | 0 | 53,320 | 41,600 | 11,720 | 160 | $0.001470 |
| aggressive | 77.33% | 8.88 pp | 4,507 | 9 | 0 | 53,301 | 41,216 | 12,085 | 160 | $0.001547 |

Per-turn hit rate (turns 1-10):
- fixed: 0.0, 96.1, 95.2, 94.4, 93.6, 97.5, 96.7, 95.9, 94.9, 94.0%
- sticky: 0.0, 98.8, 97.9, 97.1, 98.6, 0.0, 97.6, 96.6, 95.5, 94.4%
- aggressive: 0.0, 0.0, 96.5, 94.4, 94.6, 97.6, 97.6, 95.9, 95.5, 94.0%

Sticky starts on deepseek/high, switches to hy4/high on turn 6. Aggressive alternates hy4/deepseek every turn: turns 1-2 are the cold first request per model; from turn 3 onward every switch-back to the other model reused its earlier cached prefix (9 model switches).

### Scenario B — cross-model switching, 20 turns

Run ID: `cache-bench-2026-12-20-20t-cross-model-v2`

| Strategy | Hit rate | Loss vs fixed | Extra uncached | Model switches | Thinking changes | Prompt | Cache read | Uncached input | Output | Reported cost |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| fixed | 81.84% | 0.00 pp | 0 | 0 | 0 | 115,111 | 94,208 | 20,903 | 320 | $0.003610 |
| sticky | 82.41% | -0.57 pp | -1,126 | 1 | 0 | 112,449 | 92,672 | 19,777 | 320 | $0.002819 |
| aggressive | 87.54% | -5.70 pp | -6,926 | 19 | 0 | 112,153 | 98,176 | 13,977 | 320 | $0.001955 |

Per-turn trend (turns 1-20):
- fixed: turn 1 cold; turns 2-7 hit 93.6-97.5%; turns 8-9 unexpectedly missed completely (0%) on the unchanged deepseek/high route; turns 10-20 recovered to 94.0-97.5%.
- sticky: turn 1 cold; turn 4 unexpectedly missed on unchanged deepseek/high; turn 11 cold after switching to hy4/high; all other turns hit.
- aggressive: only turns 1-2 cold (one per model); turns 3-20 all hit 93.4-98.2%, including every revisit to the previously used physical model after alternating (19 switches).

**Provider-variance note and diagnostic recheck.** Because fixed/sticky showed unexpected full-prefix misses on unchanged routes, a fixed-only 20-turn recheck was run with a fresh run ID (`cache-bench-2026-12-20-20t-cross-model-fixed-recheck-v1`, saved as `live-20t-cross-model-fixed-recheck.json`). It reported 86.29% hit rate (99,328 cache read, 15,783 uncached; one unexpected miss at turn 14) instead of 93.4% seen in the two prior 20-turn fixed runs. This confirms provider-side cache eviction/routing variance in this time window independent of tier switching. Relative to that recheck baseline, official sticky 82.41% is a 3.88 pp loss (+3,994 uncached) and aggressive 87.54% is a -1.25 pp delta (-1,806 uncached). The negative losses versus the official in-run fixed baseline are therefore caused by random fixed-run misses, not evidence that switching improves prompt caching; with stable caching fixed should remain highest.

## Switch-back cache reuse

Yes, switch-back reuse was observed in both 10-turn and 20-turn runs. In Scenario A aggressive, turns 1-3 cold-filled deepseek/max, deepseek/high, and hy4/high; turns 4-20 all hit on revisit, including returning to the older deepseek/max and hy4/high targets after visiting another target/thinking level. In Scenario B aggressive, alternating hy4/high and deepseek/high every turn only paid two cold first requests (turns 1-2 in both 10-turn and 20-turn runs); every later switch-back reused that model's existing cached prefix. However, the unexpected misses on unchanged fixed/sticky routes in Scenario B show this reuse is best-effort and provider cache state remains uncertain.

## Comparison with the previous configuration results

Scenario A: previous config was deepseek-v4.1-flash at max/high/high; new config uses hy4-flash:high for minimus.

| Turns | Strategy | Old hit rate | New hit rate | New - old | Old loss | New loss | Old extra uncached | New extra uncached | Old model switches | New model switches |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 10 | fixed | 86.21% | 86.22% | +0.02 pp | 0.00 | 0.00 | 0 | 0 | 0 | 0 |
| 10 | sticky | 76.42% | 78.00% | +1.58 pp | 9.79 | 8.23 | 5,376 | 4,132 | 0 | 1 |
| 10 | aggressive | 68.71% | 68.23% | -0.48 pp | 17.49 | 17.99 | 9,558 | 9,536 | 0 | 6 |
| 20 | fixed | 93.44% | 93.46% | +0.02 pp | 0.00 | 0.00 | 0 | 0 | 0 | 0 |
| 20 | sticky | 85.00% | 86.03% | +1.03 pp | 8.45 | 7.43 | 9,745 | 8,122 | 0 | 1 |
| 20 | aggressive | 81.41% | 81.58% | +0.17 pp | 12.03 | 11.88 | 13,868 | 13,365 | 0 | 12 |

Scenario B: previous two-model comparison used deepseek-v4.1-flash:high and glm-5.3-flash:high; new comparison uses deepseek-v4.1-flash:high and hy4-flash:high.

| Turns | Strategy | Old hit rate | New hit rate | New - old | Old loss | New loss | Old extra uncached | New extra uncached | Old switches | New switches |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 10 | fixed | 86.21% | 86.21% | 0.00 pp | 0.00 | 0.00 | 0 | 0 | 0 | 0 |
| 10 | sticky | 73.90% | 78.02% | +4.12 pp | 12.31 | 8.19 | 6,212 | 4,142 | 1 | 1 |
| 10 | aggressive | 74.04% | 77.33% | +3.29 pp | 12.17 | 8.88 | 6,158 | 4,507 | 9 | 9 |
| 20 | fixed | 93.44% | 81.84% | -11.60 pp | 0.00 | 0.00 | 0 | 0 | 0 | 0 |
| 20 | sticky | 83.09% | 82.41% | -0.68 pp | 10.35 | -0.57 | 11,225 | -1,126 | 1 | 1 |
| 20 | aggressive | 77.71% | 87.54% | +9.83 pp | 15.73 | -5.70 | 17,208 | -6,926 | 19 | 19 |

## Request/token/cost totals and caps

- Four main runs (A 10+20 turns, B 10+20 turns): 180 successful requests, 1,003,148 prompt tokens (836,728 cache read, 166,420 uncached input, 0 cache write), 2,880 output tokens, reported cost $0.024867.
- Including the 20-request fixed recheck: 200 successful requests, 1,118,259 prompt tokens (936,056 cache read, 182,203 uncached input, 0 cache write), 3,200 output tokens, reported cost $0.027725.
- All within the requested limits: <=~200 successful requests, <=2,000,000 prompt tokens, <=$0.10 reported cost. Every successful response reported 16 output tokens and zero cache-write tokens; no cache-stat warnings were emitted.
- Three earlier launch attempts hit transient connect timeouts before any request completed (two before the A 10-turn run and one before the B 20-turn run); they produced no usage/cost and were rerun with new run IDs.

## Verification

No benchmark script or formal extension code was changed. `npm test` passed (2 files, 88 tests) and `npm run typecheck` passed. All repository changes remain local and uncommitted.

## Files

- `live-10t-current-config.json`
- `live-20t-current-config.json`
- `live-10t-cross-model.json`
- `live-20t-cross-model.json`
- `live-20t-cross-model-fixed-recheck.json`
