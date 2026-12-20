import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
	SimulatedPromptCache,
	buildStrategyTierSequence,
	computeUsageMetrics,
	createConversationFixture,
	estimateTokens,
	formatReport,
	loadTierTargetsFromFile,
	normalizeBenchmarkOptions,
	parseCliArgs,
	parseTargetOverride,
	renderContextText,
	runDryBenchmark,
	type BenchmarkTarget,
} from "../benchmarks/cache-benchmark.js";

describe("cache benchmark metrics and usage", () => {
	it("computes prompt cache hit rate using cacheRead / (input + cacheRead + cacheWrite) and aggregates fields", () => {
		const metrics = computeUsageMetrics([
			{
				input: 100,
				output: 20,
				cacheRead: 300,
				cacheWrite: 100,
				cost: { input: 0.001, output: 0.002, cacheRead: 0.0003, cacheWrite: 0.0004, total: 0.0037 },
			},
			{
				input: 50,
				output: 10,
				cacheRead: 150,
				cacheWrite: 0,
				cost: { input: 0.0005, output: 0.001, cacheRead: 0.00015, cacheWrite: 0, total: 0.00165 },
			},
		]);

		expect(metrics.requests).toBe(2);
		expect(metrics.promptTokens).toBe(700);
		expect(metrics.cacheReadTokens).toBe(450);
		expect(metrics.uncachedInputTokens).toBe(150);
		expect(metrics.cacheWriteTokens).toBe(100);
		expect(metrics.outputTokens).toBe(30);
		expect(metrics.totalTokens).toBe(730);
		expect(metrics.cacheHitRate).toBeCloseTo(450 / 700, 10);
		expect(metrics.cost?.total).toBeCloseTo(0.00535, 10);
		expect(metrics.cost?.cacheRead).toBeCloseTo(0.00045, 10);
	});

	it("handles zero prompt tokens and sanitizes invalid usage fields without NaN", () => {
		const empty = computeUsageMetrics([{}]);
		expect(empty.promptTokens).toBe(0);
		expect(empty.cacheHitRate).toBe(0);
		expect(empty.cost).toBeUndefined();
		const sanitized = computeUsageMetrics([{ input: -5, output: Number.NaN, cacheRead: 40, cacheWrite: -1 }]);
		expect(sanitized.promptTokens).toBe(40);
		expect(sanitized.cacheHitRate).toBe(1);
		expect(sanitized.outputTokens).toBe(0);
	});

	it("estimates tokens deterministically", () => {
		expect(estimateTokens("")).toBe(0);
		expect(estimateTokens("abcd")).toBe(1);
		expect(estimateTokens("abcde")).toBe(2);
	});
});

describe("cache benchmark strategies and fixture", () => {
	it("builds fixed, sticky, and aggressive tier sequences including switch interval control", () => {
		expect(buildStrategyTierSequence("fixed", { turns: 6, fixedTier: "minimus" })).toEqual([
			"minimus",
			"minimus",
			"minimus",
			"minimus",
			"minimus",
			"minimus",
		]);
		expect(
			buildStrategyTierSequence("sticky", {
				turns: 6,
				stickyInitialTier: "minimus",
				stickySwitchTier: "maximus",
				stickySwitchTurn: 3,
			}),
		).toEqual(["minimus", "minimus", "minimus", "maximus", "maximus", "maximus"]);
		expect(
			buildStrategyTierSequence("sticky", {
				turns: 4,
				stickyInitialTier: "minimus",
				stickySwitchTier: "maximus",
				stickySwitchTurn: -1,
			}),
		).toEqual(["minimus", "minimus", "minimus", "minimus"]);
		expect(buildStrategyTierSequence("aggressive", { turns: 6, switchEvery: 1 })).toEqual([
			"maximus",
			"medius",
			"minimus",
			"maximus",
			"medius",
			"minimus",
		]);
		expect(
			buildStrategyTierSequence("aggressive", {
				turns: 6,
				aggressiveTiers: ["maximus", "medius"],
				switchEvery: 2,
			}),
		).toEqual(["maximus", "maximus", "medius", "medius", "maximus", "maximus"]);
	});

	it("normalizes options, always includes fixed baseline first, and rejects invalid inputs", () => {
		const normalized = normalizeBenchmarkOptions({
			turns: 4,
			strategies: ["aggressive", "sticky", "aggressive"],
			stickySwitchTurn: undefined,
		});
		expect(normalized.turns).toBe(4);
		expect(normalized.strategies).toEqual(["fixed", "aggressive", "sticky"]);
		expect(normalized.stickySwitchTurn).toBe(2);
		expect(normalizeBenchmarkOptions({}).turns).toBe(10);
		expect(normalizeBenchmarkOptions({ turns: 1 }).stickySwitchTurn).toBe(-1);
		expect(() => normalizeBenchmarkOptions({ turns: 0 })).toThrow(/turns/);
		expect(() => normalizeBenchmarkOptions({ strategies: [] })).toThrow(/strategies/);
		expect(() => normalizeBenchmarkOptions({ aggressiveTiers: [] })).toThrow(/aggressiveTiers/);
	});

	it("creates a deterministic prefix-growing coding-agent conversation fixture with stable system/tools/history", () => {
		const fixture = createConversationFixture({ turns: 4, targetPromptTokens: 1200 });
		expect(fixture.estimatedPromptTokens(0)).toBe(1200);
		expect(fixture.tools.map((tool) => tool.name)).toEqual(["read", "edit", "bash", "grep"]);
		const prompts = [0, 1, 2, 3].map((turn) => renderContextText(fixture.contextForTurn(turn)));
		expect(prompts[1]!.startsWith(prompts[0]!)).toBe(true);
		expect(prompts[2]!.startsWith(prompts[1]!)).toBe(true);
		expect(prompts[3]!.startsWith(prompts[2]!)).toBe(true);
		expect(fixture.estimatedPromptTokens(3)).toBeGreaterThan(fixture.estimatedPromptTokens(0));
		expect(fixture.contextForTurn(0).messages[0]?.role).toBe("user");
		expect(fixture.contextForTurn(2).messages.map((message) => message.role)).toEqual([
			"user",
			"assistant",
			"user",
			"assistant",
			"user",
		]);

		const again = createConversationFixture({ turns: 4, targetPromptTokens: 1200 });
		expect(renderContextText(again.contextForTurn(3))).toBe(prompts[3]);
		expect(again.systemPrompt).toBe(fixture.systemPrompt);

		const isolated = createConversationFixture({ turns: 4, targetPromptTokens: 1200, runNonce: "live-sticky" });
		expect(isolated.systemPrompt).not.toBe(fixture.systemPrompt);
		expect(isolated.estimatedPromptTokens(0)).toBe(1200);
	});
});

describe("simulated prompt cache", () => {
	it("reuses the longest matching prefix per cache key and supports switching back", () => {
		const cache = new SimulatedPromptCache({ ttlMs: 100, minCacheTokens: 10 });
		const promptA = "a".repeat(400);
		const first = cache.consume("model-a", promptA, 0);
		expect(first.totalPromptTokens).toBe(100);
		expect(first.cacheReadTokens).toBe(0);
		expect(first.inputTokens).toBe(100);

		const continued = cache.consume("model-a", `${promptA}${"b".repeat(40)}`, 50);
		expect(continued.totalPromptTokens).toBe(110);
		expect(continued.cacheReadTokens).toBe(100);
		expect(continued.inputTokens).toBe(10);

		const otherModel = cache.consume("model-b", promptA, 60);
		expect(otherModel.cacheReadTokens).toBe(0);
		expect(otherModel.inputTokens).toBe(100);

		const back = cache.consume("model-a", `${promptA}${"b".repeat(80)}`, 70);
		expect(back.cacheReadTokens).toBe(110);
		expect(back.inputTokens).toBe(10);
	});

	it("expires entries after TTL and ignores prefixes below the minimum cacheable size", () => {
		const cache = new SimulatedPromptCache({ ttlMs: 100, minCacheTokens: 10 });
		const prompt = "z".repeat(400);
		cache.consume("model", prompt, 0);
		expect(cache.consume("model", `${prompt}x`, 99).cacheReadTokens).toBe(100);
		expect(cache.consume("model", `${prompt}xx`, 250).cacheReadTokens).toBe(0);

		const strict = new SimulatedPromptCache({ ttlMs: 1000, minCacheTokens: 100 });
		const small = "s".repeat(40);
		expect(strict.consume("m", small, 0).cacheReadTokens).toBe(0);
		expect(strict.consume("m", `${small}tiny`, 1).cacheReadTokens).toBe(0);
	});
});

describe("dry-run benchmark and reporting", () => {
	it("shows fixed baseline beating sticky and aggressive switching with expected deltas and costs", () => {
		const report = runDryBenchmark({ turns: 6, promptTokens: 2000, ttlMs: 300_000, turnIntervalMs: 1000 });
		expect(report.mode).toBe("dry-run");
		expect(report.simulation?.ttlMs).toBe(300_000);
		expect(report.simulation?.cacheKey).toBe("model");
		expect(report.simulation?.cacheWriteTokens).toBe("always-zero");
		expect(report.strategies.map((strategy) => strategy.id)).toEqual(["fixed", "sticky", "aggressive"]);
		const fixed = report.strategies.find((strategy) => strategy.id === "fixed")!;
		const sticky = report.strategies.find((strategy) => strategy.id === "sticky")!;
		const aggressive = report.strategies.find((strategy) => strategy.id === "aggressive")!;

		expect(fixed.modelSwitches).toBe(0);
		expect(sticky.modelSwitches).toBe(1);
		expect(aggressive.modelSwitches).toBe(5);
		expect(fixed.usage.requests).toBe(6);
		expect(fixed.usage.outputTokens).toBe(6 * 16);
		expect(fixed.baseline?.cacheHitRateDelta).toBe(0);
		expect(sticky.baseline?.cacheHitRateDelta).toBeLessThan(0);
		expect(sticky.baseline?.cacheHitRateLossPercentagePoints).toBeGreaterThan(0);
		expect(sticky.baseline?.extraUncachedInputTokens).toBeGreaterThan(0);
		expect(aggressive.baseline!.cacheHitRateLossPercentagePoints).toBeGreaterThan(
			sticky.baseline!.cacheHitRateLossPercentagePoints,
		);
		expect(aggressive.baseline!.extraUncachedInputTokens).toBeGreaterThan(
			sticky.baseline!.extraUncachedInputTokens,
		);
		expect(fixed.usage.cacheHitRate).toBeGreaterThan(sticky.usage.cacheHitRate);
		expect(sticky.usage.cacheHitRate).toBeGreaterThan(aggressive.usage.cacheHitRate);
		expect(fixed.cost?.total).toBeGreaterThan(0);
		expect(sticky.baseline?.costDelta).toBeGreaterThan(0);
		expect(aggressive.baseline!.costDelta!).toBeGreaterThan(sticky.baseline!.costDelta!);
	});

	it("models TTL expiration and thinking-level cache keys", () => {
		const warm = runDryBenchmark({
			turns: 4,
			promptTokens: 1000,
			ttlMs: 10_000,
			turnIntervalMs: 1000,
			strategies: ["sticky"],
		});
		const cold = runDryBenchmark({
			turns: 4,
			promptTokens: 1000,
			ttlMs: 10,
			turnIntervalMs: 1000,
			strategies: ["sticky"],
		});
		expect(warm.strategies.find((strategy) => strategy.id === "fixed")!.usage.cacheHitRate).toBeGreaterThan(0.5);
		expect(cold.strategies.find((strategy) => strategy.id === "fixed")!.usage.cacheHitRate).toBe(0);

		const sameModelTargets: Required<Record<"maximus" | "medius" | "minimus", BenchmarkTarget>> = {
			maximus: { provider: "p", model: "shared", thinkingLevel: "high" },
			medius: { provider: "p", model: "shared", thinkingLevel: "medium" },
			minimus: { provider: "p", model: "shared", thinkingLevel: "low" },
		};
		const modelOnly = runDryBenchmark({
			targets: sameModelTargets,
			turns: 6,
			promptTokens: 1500,
			includeThinkingInKey: false,
			strategies: ["sticky"],
		});
		const withThinking = runDryBenchmark({
			targets: sameModelTargets,
			turns: 6,
			promptTokens: 1500,
			includeThinkingInKey: true,
			strategies: ["sticky"],
		});
		const stickyModelOnly = modelOnly.strategies.find((strategy) => strategy.id === "sticky")!;
		const stickyWithThinking = withThinking.strategies.find((strategy) => strategy.id === "sticky")!;
		expect(stickyModelOnly.modelSwitches).toBe(0);
		expect(stickyWithThinking.modelSwitches).toBe(0);
		expect(stickyModelOnly.thinkingLevelChanges).toBeGreaterThan(0);
		expect(stickyWithThinking.thinkingLevelChanges).toBeGreaterThan(0);
		expect(stickyModelOnly.baseline?.cacheHitRateDelta).toBe(0);
		expect(stickyWithThinking.usage.cacheHitRate).toBeLessThan(stickyModelOnly.usage.cacheHitRate);
	});

	it("prints table and per-turn report details", () => {
		const report = runDryBenchmark({ turns: 3, promptTokens: 800 });
		const table = formatReport(report, { perTurn: true });
		expect(table).toContain("Tier Automatus prompt-cache benchmark (dry-run)");
		expect(table).toContain("Cache hit rate");
		expect(table).toContain("Loss vs baseline");
		expect(table).toContain("Extra uncached");
		expect(table).toContain("fixed (Fixed single tier (baseline))");
		expect(table).toContain("sticky (Sticky routing (one clear switch))");
		expect(table).toContain("aggressive (Aggressive switching)");
		expect(table).toContain("Per-turn details for fixed");
		expect(table).toContain("Per-turn details for aggressive");
	});
});

describe("cache benchmark CLI and config", () => {
	it("parses CLI options, target overrides, and rejects unknown options", () => {
		const cli = parseCliArgs([
			"--mode",
			"live",
			"--turns",
			"4",
			"--prompt-tokens",
			"2500",
			"--ttl-ms",
			"5000",
			"--turn-interval-ms",
			"500",
			"--min-cache-tokens",
			"64",
			"--thinking-in-cache-key",
			"--fixed-tier",
			"medius",
			"--sticky-initial",
			"minimus",
			"--sticky-switch-tier",
			"maximus",
			"--sticky-switch-turn",
			"2",
			"--aggressive-tiers",
			"maximus,medius",
			"--switch-every",
			"2",
			"--strategies",
			"sticky,aggressive",
			"--target",
			"maximus=p/m:high",
			"--target",
			"medius=p2/m2",
			"--max-tokens",
			"16",
			"--max-requests",
			"12",
			"--max-input-tokens",
			"100000",
			"--max-cost-usd",
			"0.25",
			"--run-id",
			"test-run-1",
			"--format",
			"json",
			"--per-turn",
			"--tier-config",
			"custom-tier.json",
		]);
		expect(cli.mode).toBe("live");
		expect(cli.turns).toBe(4);
		expect(cli.promptTokens).toBe(2500);
		expect(cli.includeThinkingInKey).toBe(true);
		expect(cli.targets).toEqual({
			maximus: { provider: "p", model: "m", thinkingLevel: "high" },
			medius: { provider: "p2", model: "m2" },
		});
		expect(cli.aggressiveTiers).toEqual(["maximus", "medius"]);
		expect(cli.strategies).toEqual(["sticky", "aggressive"]);
		expect(cli.maxTokens).toBe(16);
		expect(cli.maxCostUsd).toBe(0.25);
		expect(cli.runId).toBe("test-run-1");
		expect(cli.format).toBe("json");
		expect(cli.perTurn).toBe(true);
		expect(cli.tierConfigPath).toBe("custom-tier.json");
		expect(cli.configPathExplicit).toBe(true);

		expect(() => parseCliArgs(["--unknown"])).toThrow(/Unknown option/);
		expect(() => parseCliArgs(["--mode", "network"])).toThrow(/--mode/);
		expect(() => parseCliArgs(["--target", "fixed=p/m"])).toThrow(/Unknown tier/);
		expect(() => parseCliArgs(["--strategies", "random"])).toThrow(/Unknown strategy/);
		expect(() => parseTargetOverride("maximus=p/m:turbo")).toThrow(/Invalid thinking level/);
		expect(parseTargetOverride("minimus=provider/model:off")).toEqual({
			tier: "minimus",
			target: { provider: "provider", model: "model", thinkingLevel: "off" },
		});
	});

	it("loads tier targets from a tier-models.json file and validates entries", () => {
		const dir = mkdtempSync(join(tmpdir(), "tier-cache-bench-"));
		try {
			const path = join(dir, "tier-models.json");
			writeFileSync(
				path,
				JSON.stringify({
					maximus: { provider: "p1", model: "m1", thinkingLevel: "high" },
					medius: { provider: "p2", model: "m2" },
					arbiter: { provider: "classifier-provider", model: "decision" },
					ignored: { provider: "x", model: "y" },
				}),
			);
			expect(loadTierTargetsFromFile(path)).toEqual({
				maximus: { provider: "p1", model: "m1", thinkingLevel: "high" },
				medius: { provider: "p2", model: "m2" },
			});
			expect(loadTierTargetsFromFile(join(dir, "missing.json"), { optional: true })).toEqual({});
			expect(() => loadTierTargetsFromFile(join(dir, "missing.json"))).toThrow(/not found/);

			const invalid = join(dir, "invalid.json");
			writeFileSync(invalid, JSON.stringify({ maximus: { provider: "p", model: "m", thinkingLevel: "turbo" } }));
			expect(() => loadTierTargetsFromFile(invalid)).toThrow(/invalid thinkingLevel/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("runs the dry-run CLI end to end and emits parseable JSON without network", () => {
		const script = join(process.cwd(), "benchmarks", "cache-benchmark.ts");
		const result = spawnSync(
			process.execPath,
			["--experimental-strip-types", script, "--turns", "2", "--prompt-tokens", "600", "--format", "json"],
			{ encoding: "utf8", timeout: 15_000 },
		);
		expect(result.status, result.stderr).toBe(0);
		const report = JSON.parse(result.stdout) as { mode: string; strategies: Array<{ id: string; usage: { cacheHitRate: number } }> };
		expect(report.mode).toBe("dry-run");
		expect(report.strategies.map((strategy) => strategy.id)).toEqual(["fixed", "sticky", "aggressive"]);
		expect(report.strategies[0]!.usage.cacheHitRate).toBeGreaterThanOrEqual(0);
	});
});
