/**
 * Prompt-cache benchmark for Tier Automatus routing strategies.
 *
 * Modes:
 * - dry-run (default): deterministic offline provider-cache simulation keyed by
 *   model (optionally model + thinking level) and longest matching prompt prefix,
 *   with a configurable TTL. No network or credentials are used.
 * - live: sends the same deterministic coding-agent style conversation fixture
 *   through the configured Pi model runtime with strict request/token/cost caps.
 *
 * The core metric follows Pi's normalized Usage fields:
 *   prompt cache hit rate = cacheRead / (input + cacheRead + cacheWrite)
 * where input is uncached input tokens, cacheRead is cached prompt tokens, and
 * cacheWrite is prompt tokens written to the provider cache.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Context, Message, Model, ModelThinkingLevel, ThinkingLevel, Tool, Usage } from "@earendil-works/pi-ai";

export const TIER_NAMES = ["maximus", "medius", "minimus"] as const;
export type TierName = (typeof TIER_NAMES)[number];
export type StrategyId = "fixed" | "sticky" | "aggressive";
export const STRATEGY_IDS: readonly StrategyId[] = ["fixed", "sticky", "aggressive"];
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type Level = (typeof THINKING_LEVELS)[number];

export interface BenchmarkTarget {
	provider: string;
	model: string;
	thinkingLevel?: Level;
}

export type TierTargets = Partial<Record<TierName, BenchmarkTarget>>;

export interface ResolvedTarget extends BenchmarkTarget {
	thinkingLevel: Level;
	modelKey: string;
	display: string;
}

export interface BenchmarkOptions {
	mode?: "dry-run" | "live";
	turns?: number;
	promptTokens?: number;
	ttlMs?: number;
	turnIntervalMs?: number;
	minCacheTokens?: number;
	includeThinkingInKey?: boolean;
	targets?: TierTargets;
	fixedTier?: TierName;
	stickyInitialTier?: TierName;
	stickySwitchTier?: TierName;
	stickySwitchTurn?: number;
	aggressiveTiers?: TierName[];
	switchEvery?: number;
	strategies?: StrategyId[];
	maxTokens?: number;
	maxRequests?: number;
	maxInputTokens?: number;
	maxCostUsd?: number;
	tierConfigPath?: string;
	runId?: string;
}

export interface ResolvedBenchmarkOptions {
	mode: "dry-run" | "live";
	turns: number;
	promptTokens: number;
	ttlMs: number;
	turnIntervalMs: number;
	minCacheTokens: number;
	includeThinkingInKey: boolean;
	fixedTier: TierName;
	stickyInitialTier: TierName;
	stickySwitchTier: TierName;
	stickySwitchTurn: number;
	aggressiveTiers: TierName[];
	switchEvery: number;
	strategies: StrategyId[];
	maxTokens: number;
	maxRequests: number;
	maxInputTokens: number;
	maxCostUsd: number;
}

export interface BenchmarkUsageInput {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	cost?: {
		input?: number;
		output?: number;
		cacheRead?: number;
		cacheWrite?: number;
		total?: number;
		totalFromProvider?: boolean;
	};
}

export interface NormalizedUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost?: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		total: number;
		totalFromProvider?: boolean;
	};
}

export interface UsageMetrics {
	requests: number;
	promptTokens: number;
	cacheReadTokens: number;
	uncachedInputTokens: number;
	cacheWriteTokens: number;
	outputTokens: number;
	totalTokens: number;
	cacheHitRate: number;
	cost?: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		total: number;
	};
}

export interface BaselineComparison {
	cacheHitRateDelta: number;
	cacheHitRateLossPercentagePoints: number;
	extraUncachedInputTokens: number;
	cacheReadTokenDelta: number;
	costDelta?: number;
}

export interface TurnResult {
	turn: number;
	tier: TierName;
	target: string;
	provider: string;
	model: string;
	thinkingLevel: Level;
	usage: NormalizedUsage;
	cacheHitRate: number;
}

export interface StrategySummary {
	id: StrategyId;
	label: string;
	turns: number;
	modelSwitches: number;
	thinkingLevelChanges: number;
	tierSequence: TierName[];
	targetSequence: string[];
	usage: UsageMetrics;
	cost?: UsageMetrics["cost"];
	baseline?: BaselineComparison;
	turnDetails: TurnResult[];
}

export interface BenchmarkReport {
	mode: "dry-run" | "live";
	conversation: {
		turns: number;
		targetPromptTokensPerTurn: number;
		estimatedFirstPromptTokens: number;
		estimatedFinalPromptTokens: number;
	};
	targets: Partial<Record<TierName, string>>;
	simulation?: {
		cacheKey: string;
		ttlMs: number;
		turnIntervalMs: number;
		minCacheTokens: number;
		includeThinkingInKey: boolean;
		cacheWriteTokens: "always-zero";
		syntheticCostPerMillionTokens: typeof SYNTHETIC_COST_PER_MILLION;
	};
	live?: {
		runId: string;
		plannedRequests: number;
		perStrategyRunNonce: boolean;
		maxRequests: number;
		maxInputTokens: number;
		maxCostUsd: number;
		warnings: string[];
	};
	strategies: StrategySummary[];
}

export interface ConversationFixture {
	turns: number;
	targetPromptTokens: number;
	runNonce?: string;
	systemPrompt: string;
	tools: Tool[];
	tasks: string[];
	contextForTurn(turn: number): Context;
	estimatedPromptTokens(turn: number): number;
}

export const SYNTHETIC_COST_PER_MILLION = {
	input: 3,
	output: 15,
	cacheRead: 0.3,
	cacheWrite: 3.75,
} as const;

export const DEFAULT_DRY_TARGETS: Required<Record<TierName, BenchmarkTarget>> = {
	maximus: { provider: "sim-provider", model: "sim-maximus", thinkingLevel: "high" },
	medius: { provider: "sim-provider", model: "sim-medius", thinkingLevel: "medium" },
	minimus: { provider: "sim-provider", model: "sim-minimus", thinkingLevel: "low" },
};

const DEFAULT_OPTIONS: ResolvedBenchmarkOptions = {
	mode: "dry-run",
	turns: 10,
	promptTokens: 5000,
	ttlMs: 300_000,
	turnIntervalMs: 1000,
	minCacheTokens: 128,
	includeThinkingInKey: false,
	fixedTier: "medius",
	stickyInitialTier: "minimus",
	stickySwitchTier: "maximus",
	stickySwitchTurn: -1,
	aggressiveTiers: ["maximus", "medius", "minimus"],
	switchEvery: 1,
	strategies: ["fixed", "sticky", "aggressive"],
	maxTokens: 16,
	maxRequests: 24,
	maxInputTokens: 200_000,
	maxCostUsd: 1,
};

const BASE_TIMESTAMP = 1_700_000_000_000;
const TASK_TEMPLATES = [
	"Fix a small typo in the README installation heading and keep the change minimal.",
	"Add validation for an empty configuration field, update its unit test, and note the behavior.",
	"Trace a failing edge case across two modules, explain the root cause, and patch it safely.",
	"Design and implement a reusable offline sync workflow with conflict handling across several files.",
	"Review the existing parser for subtle regressions and propose a focused test matrix.",
	"Refactor one helper to remove duplicated branching without changing public behavior.",
	"Investigate a cache invalidation bug in the session state and document the invariant.",
	"Implement a cross-cutting migration with rollback notes, compatibility checks, and tests.",
];

function isTierName(value: string): value is TierName {
	return (TIER_NAMES as readonly string[]).includes(value);
}

function isThinkingLevel(value: string): value is Level {
	return (THINKING_LEVELS as readonly string[]).includes(value);
}

function isStrategyId(value: string): value is StrategyId {
	return (STRATEGY_IDS as readonly string[]).includes(value);
}

function finiteNonNegative(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function positiveInteger(name: string, value: number | undefined, fallback: number, min = 1): number {
	const resolved = value ?? fallback;
	if (!Number.isInteger(resolved) || resolved < min) {
		throw new Error(`${name} must be an integer >= ${min} (got ${String(value)})`);
	}
	return resolved;
}

function nonNegativeNumber(name: string, value: number | undefined, fallback: number): number {
	const resolved = value ?? fallback;
	if (!Number.isFinite(resolved) || resolved < 0) {
		throw new Error(`${name} must be a finite number >= 0 (got ${String(value)})`);
	}
	return resolved;
}

export function normalizeBenchmarkOptions(options: BenchmarkOptions = {}): ResolvedBenchmarkOptions {
	const mode = options.mode ?? DEFAULT_OPTIONS.mode;
	if (mode !== "dry-run" && mode !== "live") throw new Error(`mode must be "dry-run" or "live" (got ${String(mode)})`);
	const turns = positiveInteger("turns", options.turns, DEFAULT_OPTIONS.turns);
	const promptTokens = positiveInteger("promptTokens", options.promptTokens, DEFAULT_OPTIONS.promptTokens, 64);
	const ttlMs = nonNegativeNumber("ttlMs", options.ttlMs, DEFAULT_OPTIONS.ttlMs);
	const turnIntervalMs = nonNegativeNumber("turnIntervalMs", options.turnIntervalMs, DEFAULT_OPTIONS.turnIntervalMs);
	const minCacheTokens = nonNegativeNumber("minCacheTokens", options.minCacheTokens, DEFAULT_OPTIONS.minCacheTokens);
	const fixedTier = options.fixedTier ?? DEFAULT_OPTIONS.fixedTier;
	const stickyInitialTier = options.stickyInitialTier ?? DEFAULT_OPTIONS.stickyInitialTier;
	const stickySwitchTier = options.stickySwitchTier ?? DEFAULT_OPTIONS.stickySwitchTier;
	if (!isTierName(fixedTier)) throw new Error(`Unknown fixed tier "${String(fixedTier)}"`);
	if (!isTierName(stickyInitialTier)) throw new Error(`Unknown sticky initial tier "${String(stickyInitialTier)}"`);
	if (!isTierName(stickySwitchTier)) throw new Error(`Unknown sticky switch tier "${String(stickySwitchTier)}"`);
	const stickySwitchTurn =
		options.stickySwitchTurn ?? (turns >= 2 ? Math.floor(turns / 2) : -1);
	if (!Number.isInteger(stickySwitchTurn) || stickySwitchTurn < -1) {
		throw new Error(`stickySwitchTurn must be an integer >= -1 (got ${String(options.stickySwitchTurn)})`);
	}
	const aggressiveTiers = options.aggressiveTiers ?? DEFAULT_OPTIONS.aggressiveTiers;
	if (aggressiveTiers.length === 0) throw new Error("aggressiveTiers must contain at least one tier");
	for (const tier of aggressiveTiers) {
		if (!isTierName(tier)) throw new Error(`Unknown aggressive tier "${String(tier)}"`);
	}
	const switchEvery = positiveInteger("switchEvery", options.switchEvery, DEFAULT_OPTIONS.switchEvery);
	const requestedStrategies = options.strategies ?? DEFAULT_OPTIONS.strategies;
	if (requestedStrategies.length === 0) throw new Error("strategies must contain at least one strategy");
	for (const strategy of requestedStrategies) {
		if (!isStrategyId(strategy)) throw new Error(`Unknown strategy "${String(strategy)}"`);
	}
	const strategies: StrategyId[] = ["fixed"];
	for (const strategy of requestedStrategies) {
		if (!strategies.includes(strategy)) strategies.push(strategy);
	}
	return {
		mode,
		turns,
		promptTokens,
		ttlMs,
		turnIntervalMs,
		minCacheTokens,
		includeThinkingInKey: options.includeThinkingInKey ?? DEFAULT_OPTIONS.includeThinkingInKey,
		fixedTier,
		stickyInitialTier,
		stickySwitchTier,
		stickySwitchTurn,
		aggressiveTiers: [...aggressiveTiers],
		switchEvery,
		strategies,
		maxTokens: positiveInteger("maxTokens", options.maxTokens, DEFAULT_OPTIONS.maxTokens),
		maxRequests: positiveInteger("maxRequests", options.maxRequests, DEFAULT_OPTIONS.maxRequests),
		maxInputTokens: positiveInteger("maxInputTokens", options.maxInputTokens, DEFAULT_OPTIONS.maxInputTokens),
		maxCostUsd: nonNegativeNumber("maxCostUsd", options.maxCostUsd, DEFAULT_OPTIONS.maxCostUsd),
	};
}

export function estimateTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

function contentToText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((block) => {
			if (!block || typeof block !== "object") return "";
			const record = block as Record<string, unknown>;
			if (record.type === "text" && typeof record.text === "string") return record.text;
			if (record.type === "thinking" && typeof record.thinking === "string") return record.thinking;
			if (record.type === "toolCall") return `${String(record.name)}(${JSON.stringify(record.arguments)})`;
			return "";
		})
		.filter((text) => text.length > 0)
		.join("\n");
}

export function renderContextText(context: Pick<Context, "systemPrompt" | "tools" | "messages">): string {
	const toolsText = context.tools
		? context.tools.map((tool) => `${tool.name}:${tool.description}:${JSON.stringify(tool.parameters)}`).join("|")
		: "";
	const messagesText = context.messages
		.map((message) => `${message.role}:${contentToText((message as { content?: unknown }).content)}`)
		.join("\n");
	return `${context.systemPrompt ?? ""}\n[TOOLS]\n${toolsText}\n[MESSAGES]\n${messagesText}`;
}

function stableHeader(runNonce?: string): string {
	return [
		"You are Pi, a careful coding agent working in a repository.",
		"Follow the user's request, preserve unrelated behavior, run focused checks, and report only verified results.",
		runNonce ? `Benchmark run isolation: ${runNonce}.` : "",
		"",
	].filter((line, index, all) => line.length > 0 || index === all.length - 1).join("\n");
}

function buildStableRepositoryContext(desiredChars: number, runNonce?: string): string {
	const header = stableHeader(runNonce);
	if (header.length >= desiredChars) return header.slice(0, desiredChars);
	let out = `${header}\nStable repository context (deterministic benchmark prefix):\n`;
	let index = 0;
	while (out.length < desiredChars) {
		const lines = [
			`--- src/bench/module-${String(index).padStart(4, "0")}.ts ---`,
			`export interface Record${index} { id: string; value: number; tags: string[] }`,
			`export function normalize${index}(record: Record${index}): Record${index} {`,
			`  return { ...record, tags: [...record.tags].sort(), value: Math.max(0, record.value) };`,
			`}`,
			`// Stable fixture line ${index}: deterministic repository background for prompt-cache measurements.`,
		].join("\n") + "\n";
		if (out.length + lines.length > desiredChars) {
			out += lines.slice(0, desiredChars - out.length);
			break;
		}
		out += lines;
		index++;
	}
	return out;
}

const STABLE_TOOLS: Tool[] = [
	{
		name: "read",
		description: "Read a file from the repository with line numbers.",
		parameters: { type: "object", properties: { path: { type: "string" }, offset: { type: "number" } }, required: ["path"] },
	},
	{
		name: "edit",
		description: "Replace an exact text region in a repository file.",
		parameters: { type: "object", properties: { path: { type: "string" }, oldText: { type: "string" }, newText: { type: "string" } }, required: ["path", "oldText", "newText"] },
	},
	{
		name: "bash",
		description: "Run a non-interactive shell command in the workspace.",
		parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
	},
	{
		name: "grep",
		description: "Search repository files for a regular expression.",
		parameters: { type: "object", properties: { pattern: { type: "string" }, path: { type: "string" } }, required: ["pattern"] },
	},
];

function emptyUsage(): Usage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function syntheticAssistantMessage(turnIndex: number): Message {
	return {
		role: "assistant",
		content: [{ type: "text", text: `Completed turn ${turnIndex + 1}: applied the requested deterministic change, verified the focused behavior, and noted the next step.` }],
		api: "openai-responses",
		provider: "synthetic-benchmark",
		model: "synthetic-history",
		usage: emptyUsage(),
		stopReason: "stop",
		timestamp: BASE_TIMESTAMP + turnIndex * 2000 + 1000,
	} as Message;
}

function buildTaskList(turns: number): string[] {
	return Array.from({ length: turns }, (_, index) => {
		const template = TASK_TEMPLATES[index % TASK_TEMPLATES.length]!;
		const cycle = Math.floor(index / TASK_TEMPLATES.length);
		const suffix = cycle > 0 ? ` (follow-up cycle ${cycle + 1})` : "";
		return `Turn ${index + 1}: ${template}${suffix}`;
	});
}

export function createConversationFixture(options: {
	turns: number;
	targetPromptTokens: number;
	runNonce?: string;
}): ConversationFixture {
	const turns = positiveInteger("turns", options.turns, DEFAULT_OPTIONS.turns);
	const targetPromptTokens = positiveInteger("targetPromptTokens", options.targetPromptTokens, DEFAULT_OPTIONS.promptTokens, 64);
	const tasks = buildTaskList(turns);
	const tools = STABLE_TOOLS.map((tool) => ({ ...tool, parameters: JSON.parse(JSON.stringify(tool.parameters)) as object }));
	const messagesForTurn = (turn: number): Message[] => {
		if (!Number.isInteger(turn) || turn < 0 || turn >= turns) throw new Error(`Turn index ${String(turn)} out of range 0..${turns - 1}`);
		const messages: Message[] = [];
		for (let index = 0; index < turn; index++) {
			messages.push({ role: "user", content: tasks[index]!, timestamp: BASE_TIMESTAMP + index * 2000 });
			messages.push(syntheticAssistantMessage(index));
		}
		messages.push({ role: "user", content: tasks[turn]!, timestamp: BASE_TIMESTAMP + turn * 2000 });
		return messages;
	};
	const overheadContext = { systemPrompt: "", tools, messages: messagesForTurn(0) };
	const overheadChars = renderContextText(overheadContext).length;
	const desiredSystemChars = Math.max(64, targetPromptTokens * 4 - overheadChars);
	const systemPrompt = buildStableRepositoryContext(desiredSystemChars, options.runNonce);
	return {
		turns,
		targetPromptTokens,
		runNonce: options.runNonce,
		systemPrompt,
		tools,
		tasks,
		contextForTurn(turn: number): Context {
			return { systemPrompt, tools, messages: messagesForTurn(turn) };
		},
		estimatedPromptTokens(turn: number): number {
			return estimateTokens(renderContextText(this.contextForTurn(turn)));
		},
	};
}

export interface SimulatedCacheOptions {
	ttlMs: number;
	minCacheTokens?: number;
}

export interface SimulatedCacheConsumeResult {
	totalPromptTokens: number;
	cacheReadTokens: number;
	inputTokens: number;
	cacheWriteTokens: number;
}

/**
 * Deterministic offline prompt-cache model. Each model/cache-key remembers its
 * latest prompt and expiry; a request reuses the longest common prefix with that
 * remembered prompt, subject to a minimum cacheable token count and TTL.
 */
export class SimulatedPromptCache {
	private readonly entries = new Map<string, { prompt: string; expiresAt: number }>();
	private readonly ttlMs: number;
	private readonly minCacheTokens: number;

	constructor(options: SimulatedCacheOptions) {
		this.ttlMs = nonNegativeNumber("ttlMs", options.ttlMs, 0);
		this.minCacheTokens = nonNegativeNumber("minCacheTokens", options.minCacheTokens, 0);
	}

	reset(): void {
		this.entries.clear();
	}

	consume(cacheKey: string, prompt: string, nowMs: number): SimulatedCacheConsumeResult {
		const totalPromptTokens = estimateTokens(prompt);
		const previous = this.entries.get(cacheKey);
		let matchedChars = 0;
		if (previous) {
			if (previous.expiresAt <= nowMs) {
				this.entries.delete(cacheKey);
			} else {
				const max = Math.min(prompt.length, previous.prompt.length);
				while (matchedChars < max && prompt.charCodeAt(matchedChars) === previous.prompt.charCodeAt(matchedChars)) {
					matchedChars++;
				}
			}
		}
		let cacheReadTokens = Math.floor(matchedChars / 4);
		if (cacheReadTokens < this.minCacheTokens) cacheReadTokens = 0;
		cacheReadTokens = Math.min(cacheReadTokens, totalPromptTokens);
		const inputTokens = Math.max(0, totalPromptTokens - cacheReadTokens);
		this.entries.set(cacheKey, { prompt, expiresAt: nowMs + this.ttlMs });
		return { totalPromptTokens, cacheReadTokens, inputTokens, cacheWriteTokens: 0 };
	}
}

export function normalizeUsage(raw: BenchmarkUsageInput | Usage | undefined): NormalizedUsage {
	const input = finiteNonNegative(raw?.input);
	const output = finiteNonNegative(raw?.output);
	const cacheRead = finiteNonNegative(raw?.cacheRead);
	const cacheWrite = finiteNonNegative(raw?.cacheWrite);
	const rawCost = raw?.cost;
	let cost: NormalizedUsage["cost"];
	if (rawCost && typeof rawCost === "object") {
		const hasCost = ["input", "output", "cacheRead", "cacheWrite", "total"].some(
			(key) => typeof (rawCost as Record<string, unknown>)[key] === "number",
		);
		if (hasCost) {
			const costInput = finiteNonNegative(rawCost.input);
			const costOutput = finiteNonNegative(rawCost.output);
			const costCacheRead = finiteNonNegative(rawCost.cacheRead);
			const costCacheWrite = finiteNonNegative(rawCost.cacheWrite);
			const total = typeof rawCost.total === "number" && Number.isFinite(rawCost.total) && rawCost.total >= 0
				? rawCost.total
				: costInput + costOutput + costCacheRead + costCacheWrite;
			cost = {
				input: costInput,
				output: costOutput,
				cacheRead: costCacheRead,
				cacheWrite: costCacheWrite,
				total,
				...(rawCost.totalFromProvider !== undefined ? { totalFromProvider: rawCost.totalFromProvider } : {}),
			};
		}
	}
	return { input, output, cacheRead, cacheWrite, ...(cost ? { cost } : {}) };
}

export function computeUsageMetrics(usages: readonly (NormalizedUsage | BenchmarkUsageInput | Usage)[]): UsageMetrics {
	let input = 0;
	let output = 0;
	let cacheRead = 0;
	let cacheWrite = 0;
	let costInput = 0;
	let costOutput = 0;
	let costCacheRead = 0;
	let costCacheWrite = 0;
	let costTotal = 0;
	let hasCost = false;
	for (const raw of usages) {
		const usage = normalizeUsage(raw);
		input += usage.input;
		output += usage.output;
		cacheRead += usage.cacheRead;
		cacheWrite += usage.cacheWrite;
		if (usage.cost) {
			hasCost = true;
			costInput += usage.cost.input;
			costOutput += usage.cost.output;
			costCacheRead += usage.cost.cacheRead;
			costCacheWrite += usage.cost.cacheWrite;
			costTotal += usage.cost.total;
		}
	}
	const promptTokens = input + cacheRead + cacheWrite;
	return {
		requests: usages.length,
		promptTokens,
		cacheReadTokens: cacheRead,
		uncachedInputTokens: input,
		cacheWriteTokens: cacheWrite,
		outputTokens: output,
		totalTokens: promptTokens + output,
		cacheHitRate: promptTokens > 0 ? cacheRead / promptTokens : 0,
		...(hasCost
			? {
					cost: {
						input: costInput,
						output: costOutput,
						cacheRead: costCacheRead,
						cacheWrite: costCacheWrite,
						total: costTotal,
					},
				}
			: {}),
	};
}

export function buildStrategyTierSequence(strategy: StrategyId, options: BenchmarkOptions = {}): TierName[] {
	const resolved = normalizeBenchmarkOptions({ ...options, strategies: [strategy] });
	switch (strategy) {
		case "fixed":
			return Array.from({ length: resolved.turns }, () => resolved.fixedTier);
		case "sticky":
			return Array.from({ length: resolved.turns }, (_, turn) =>
				resolved.stickySwitchTurn >= 0 && turn >= resolved.stickySwitchTurn
					? resolved.stickySwitchTier
					: resolved.stickyInitialTier,
			);
		case "aggressive":
			return Array.from({ length: resolved.turns }, (_, turn) =>
				resolved.aggressiveTiers[Math.floor(turn / resolved.switchEvery) % resolved.aggressiveTiers.length]!,
			);
	}
}

function resolveTarget(target: BenchmarkTarget, tier: TierName): ResolvedTarget {
	if (typeof target.provider !== "string" || target.provider.trim().length === 0) {
		throw new Error(`Target for tier "${tier}" has an empty provider.`);
	}
	if (typeof target.model !== "string" || target.model.trim().length === 0) {
		throw new Error(`Target for tier "${tier}" has an empty model.`);
	}
	const thinkingLevel = target.thinkingLevel ?? "medium";
	if (!isThinkingLevel(thinkingLevel)) {
		throw new Error(`Target for tier "${tier}" has invalid thinkingLevel "${String(thinkingLevel)}". Use one of: ${THINKING_LEVELS.join(", ")}`);
	}
	return {
		provider: target.provider,
		model: target.model,
		thinkingLevel,
		modelKey: `${target.provider}/${target.model}`,
		display: `${target.provider}/${target.model}:${thinkingLevel}`,
	};
}

function requireTierTarget(targets: TierTargets, tier: TierName): ResolvedTarget {
	const target = targets[tier];
	if (!target) throw new Error(`No benchmark target is configured for tier "${tier}". Add it to /tier or pass --target ${tier}=<provider>/<model>[:<thinkingLevel>].`);
	return resolveTarget(target, tier);
}

function targetCacheKey(target: ResolvedTarget, includeThinkingInKey: boolean): string {
	return includeThinkingInKey ? `${target.modelKey}\0${target.thinkingLevel}` : target.modelKey;
}

function makeSyntheticUsage(result: SimulatedCacheConsumeResult, outputTokens: number): NormalizedUsage {
	const rates = SYNTHETIC_COST_PER_MILLION;
	const costInput = (result.inputTokens / 1_000_000) * rates.input;
	const costOutput = (outputTokens / 1_000_000) * rates.output;
	const costCacheRead = (result.cacheReadTokens / 1_000_000) * rates.cacheRead;
	const costCacheWrite = (result.cacheWriteTokens / 1_000_000) * rates.cacheWrite;
	return {
		input: result.inputTokens,
		output: outputTokens,
		cacheRead: result.cacheReadTokens,
		cacheWrite: result.cacheWriteTokens,
		cost: {
			input: costInput,
			output: costOutput,
			cacheRead: costCacheRead,
			cacheWrite: costCacheWrite,
			total: costInput + costOutput + costCacheRead + costCacheWrite,
		},
	};
}

function computeTransitions(routes: readonly ResolvedTarget[]): { modelSwitches: number; thinkingLevelChanges: number } {
	let modelSwitches = 0;
	let thinkingLevelChanges = 0;
	for (let index = 1; index < routes.length; index++) {
		const previous = routes[index - 1]!;
		const current = routes[index]!;
		if (current.modelKey !== previous.modelKey) modelSwitches++;
		if (current.thinkingLevel !== previous.thinkingLevel) thinkingLevelChanges++;
	}
	return { modelSwitches, thinkingLevelChanges };
}

function buildStrategySummary(
	id: StrategyId,
	tiers: readonly TierName[],
	routes: readonly ResolvedTarget[],
	usages: readonly NormalizedUsage[],
): StrategySummary {
	const metrics = computeUsageMetrics(usages);
	const transitions = computeTransitions(routes);
	const labels: Record<StrategyId, string> = {
		fixed: "Fixed single tier (baseline)",
		sticky: "Sticky routing (one clear switch)",
		aggressive: "Aggressive switching",
	};
	const turnDetails: TurnResult[] = usages.map((usage, turn) => {
		const route = routes[turn]!;
		const metricsForTurn = computeUsageMetrics([usage]);
		return {
			turn,
			tier: tiers[turn]!,
			target: route.display,
			provider: route.provider,
			model: route.model,
			thinkingLevel: route.thinkingLevel,
			usage,
			cacheHitRate: metricsForTurn.cacheHitRate,
		};
	});
	return {
		id,
		label: labels[id],
		turns: usages.length,
		modelSwitches: transitions.modelSwitches,
		thinkingLevelChanges: transitions.thinkingLevelChanges,
		tierSequence: [...tiers],
		targetSequence: routes.map((route) => route.display),
		usage: metrics,
		...(metrics.cost ? { cost: metrics.cost } : {}),
		turnDetails,
	};
}

function attachBaselineComparisons(strategies: StrategySummary[]): void {
	const baseline = strategies.find((strategy) => strategy.id === "fixed") ?? strategies[0];
	if (!baseline) return;
	for (const strategy of strategies) {
		if (strategy === baseline) {
			strategy.baseline = {
				cacheHitRateDelta: 0,
				cacheHitRateLossPercentagePoints: 0,
				extraUncachedInputTokens: 0,
				cacheReadTokenDelta: 0,
				...(strategy.cost && baseline.cost ? { costDelta: 0 } : {}),
			};
			continue;
		}
		const delta = strategy.usage.cacheHitRate - baseline.usage.cacheHitRate;
		strategy.baseline = {
			cacheHitRateDelta: delta,
			cacheHitRateLossPercentagePoints: -delta * 100,
			extraUncachedInputTokens: strategy.usage.uncachedInputTokens - baseline.usage.uncachedInputTokens,
			cacheReadTokenDelta: strategy.usage.cacheReadTokens - baseline.usage.cacheReadTokens,
			...(strategy.cost && baseline.cost ? { costDelta: strategy.cost.total - baseline.cost.total } : {}),
		};
	}
}

function displayTargetsMap(targets: TierTargets): Partial<Record<TierName, string>> {
	const out: Partial<Record<TierName, string>> = {};
	for (const tier of TIER_NAMES) {
		const target = targets[tier];
		if (target) out[tier] = `${target.provider}/${target.model}:${target.thinkingLevel ?? "medium"}`;
	}
	return out;
}

export function runDryBenchmark(options: BenchmarkOptions = {}): BenchmarkReport {
	const resolved = normalizeBenchmarkOptions(options);
	const targets = options.targets ?? DEFAULT_DRY_TARGETS;
	const fixture = createConversationFixture({ turns: resolved.turns, targetPromptTokens: resolved.promptTokens });
	const strategies: StrategySummary[] = [];
	for (const strategyId of resolved.strategies) {
		const tiers = buildStrategyTierSequence(strategyId, resolved);
		const routes = tiers.map((tier) => requireTierTarget(targets, tier));
		const cache = new SimulatedPromptCache({ ttlMs: resolved.ttlMs, minCacheTokens: resolved.minCacheTokens });
		const usages: NormalizedUsage[] = [];
		for (let turn = 0; turn < resolved.turns; turn++) {
			const route = routes[turn]!;
			const prompt = renderContextText(fixture.contextForTurn(turn));
			const nowMs = turn * resolved.turnIntervalMs;
			const cached = cache.consume(targetCacheKey(route, resolved.includeThinkingInKey), prompt, nowMs);
			usages.push(makeSyntheticUsage(cached, resolved.maxTokens));
		}
		strategies.push(buildStrategySummary(strategyId, tiers, routes, usages));
	}
	attachBaselineComparisons(strategies);
	return {
		mode: "dry-run",
		conversation: {
			turns: resolved.turns,
			targetPromptTokensPerTurn: resolved.promptTokens,
			estimatedFirstPromptTokens: fixture.estimatedPromptTokens(0),
			estimatedFinalPromptTokens: fixture.estimatedPromptTokens(resolved.turns - 1),
		},
		targets: displayTargetsMap(targets),
		simulation: {
			cacheKey: resolved.includeThinkingInKey ? "model + thinkingLevel" : "model",
			ttlMs: resolved.ttlMs,
			turnIntervalMs: resolved.turnIntervalMs,
			minCacheTokens: resolved.minCacheTokens,
			includeThinkingInKey: resolved.includeThinkingInKey,
			cacheWriteTokens: "always-zero",
			syntheticCostPerMillionTokens: SYNTHETIC_COST_PER_MILLION,
		},
		strategies,
	};
}

interface LiveResolvedRoute {
	target: ResolvedTarget;
	model: Model<import("@earendil-works/pi-ai").Api>;
}

function modelCostNumber(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

export async function runLiveBenchmark(options: BenchmarkOptions = {}): Promise<BenchmarkReport> {
	const resolved = normalizeBenchmarkOptions({ ...options, mode: "live" });
	const runId = options.runId?.trim() || randomUUID();
	const targets: TierTargets = options.targets ?? {};
	const plansByStrategy = resolved.strategies.map((strategyId) => ({
		strategyId,
		tiers: buildStrategyTierSequence(strategyId, resolved),
	}));
	const usedTiers = [...new Set(plansByStrategy.flatMap((plan) => plan.tiers))];
	if (usedTiers.length === 0) throw new Error("No tiers are used by the selected strategies.");

	const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
	const runtime = await ModelRuntime.create({ allowModelNetwork: false });
	const available = await runtime.getAvailable();
	const availableKeys = new Set(available.map((model) => `${model.provider}/${model.id}`));
	const { clampThinkingLevel, getSupportedThinkingLevels } = await import("@earendil-works/pi-ai");

	const resolvedByTier = new Map<TierName, LiveResolvedRoute>();
	for (const tier of usedTiers) {
		const configured = requireTierTarget(targets, tier);
		const model = runtime.getPhysicalModel(configured.provider, configured.model) ?? runtime.getModel(configured.provider, configured.model);
		if (!model) {
			throw new Error(`Live benchmark target ${configured.provider}/${configured.model} for tier "${tier}" was not found in the Pi model catalog. Check models.json or remove the --target override.`);
		}
		if (!availableKeys.has(`${model.provider}/${model.id}`)) {
			throw new Error(`Live benchmark target ${model.provider}/${model.id} for tier "${tier}" is not available (missing credentials or provider not configured). Run /login or configure credentials, or choose another --target. No request was sent.`);
		}
		const supported = (getSupportedThinkingLevels(model) as string[]).slice();
		let effectiveThinking: string;
		if (supported.length === 0) {
			effectiveThinking = "off";
		} else if (configured.thinkingLevel && supported.includes(configured.thinkingLevel)) {
			effectiveThinking = configured.thinkingLevel;
		} else if (configured.thinkingLevel) {
			const clamped = clampThinkingLevel(model, configured.thinkingLevel as ModelThinkingLevel);
			effectiveThinking = supported.includes(clamped) ? clamped : supported[0]!;
		} else {
			const clamped = clampThinkingLevel(model, "medium");
			effectiveThinking = supported.includes(clamped) ? clamped : supported[0]!;
		}
		const effectiveTarget: ResolvedTarget = {
			provider: model.provider,
			model: model.id,
			thinkingLevel: effectiveThinking as Level,
			modelKey: `${model.provider}/${model.id}`,
			display: `${model.provider}/${model.id}:${effectiveThinking}`,
		};
		resolvedByTier.set(tier, { target: effectiveTarget, model });
	}

	const plans = plansByStrategy.map((plan) => {
		const routes: LiveResolvedRoute[] = plan.tiers.map((tier) => resolvedByTier.get(tier)!);
		const fixture = createConversationFixture({
			turns: resolved.turns,
			targetPromptTokens: resolved.promptTokens,
			runNonce: `live-${runId}-${plan.strategyId}`,
		});
		return { ...plan, routes, fixture };
	});

	const plannedRequests = plans.reduce((sum, plan) => sum + resolved.turns, 0);
	if (plannedRequests > resolved.maxRequests) {
		throw new Error(`Live benchmark plans ${plannedRequests} requests, exceeding --max-requests ${resolved.maxRequests}. Reduce --turns/--strategies or raise the cap explicitly. No request was sent.`);
	}
	let estimatedInputTokens = 0;
	let estimatedWorstCost = 0;
	for (const plan of plans) {
		for (let turn = 0; turn < resolved.turns; turn++) {
			const route = plan.routes[turn]!;
			const promptTokens = plan.fixture.estimatedPromptTokens(turn);
			estimatedInputTokens += promptTokens;
			const maxTokens = Math.min(resolved.maxTokens, route.model.maxTokens > 0 ? route.model.maxTokens : resolved.maxTokens);
			estimatedWorstCost += (promptTokens / 1_000_000) * modelCostNumber(route.model.cost.input);
			estimatedWorstCost += (maxTokens / 1_000_000) * modelCostNumber(route.model.cost.output);
		}
	}
	if (estimatedInputTokens > resolved.maxInputTokens) {
		throw new Error(`Live benchmark estimates ${estimatedInputTokens} input tokens, exceeding --max-input-tokens ${resolved.maxInputTokens}. Reduce --turns/--prompt-tokens or raise the cap explicitly. No request was sent.`);
	}
	if (estimatedWorstCost > resolved.maxCostUsd) {
		throw new Error(`Live benchmark worst-case estimate is $${estimatedWorstCost.toFixed(6)}, exceeding --max-cost-usd ${resolved.maxCostUsd}. Reduce requests or raise the cap explicitly. No request was sent.`);
	}

	const warnings: string[] = [];
	const strategies: StrategySummary[] = [];
	const strategyTargets: TierTargets = {};
	let accumulatedCost = 0;
	let actualPromptTokens = 0;
	for (const plan of plans) {
		const usages: NormalizedUsage[] = [];
		for (let turn = 0; turn < resolved.turns; turn++) {
			const route = plan.routes[turn]!;
			const tier = plan.tiers[turn]!;
			const context = plan.fixture.contextForTurn(turn);
			const maxTokens = Math.min(resolved.maxTokens, route.model.maxTokens > 0 ? route.model.maxTokens : resolved.maxTokens);
			const reasoning = route.target.thinkingLevel === "off" ? undefined : (route.target.thinkingLevel as ThinkingLevel);
			let assistant;
			try {
				assistant = await runtime.completeSimple(route.model, context, {
					maxTokens,
					...(reasoning ? { reasoning } : {}),
					sessionId: `tier-cache-bench-${runId}-${plan.strategyId}`,
					maxRetries: 0,
				});
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				throw new Error(`Live benchmark request failed for tier "${tier}" on ${route.target.display}: ${message}`);
			}
			if (assistant.stopReason === "error" || assistant.stopReason === "aborted") {
				throw new Error(`Live benchmark request failed for tier "${tier}" on ${route.target.display}: ${assistant.errorMessage ?? assistant.stopReason}`);
			}
			const usage = normalizeUsage(assistant.usage);
			const turnPromptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
			if (turnPromptTokens <= 0 || usage.output <= 0) {
				throw new Error(`Provider/model ${route.target.display} did not report token usage for tier "${tier}" (input=${usage.input}, cacheRead=${usage.cacheRead}, cacheWrite=${usage.cacheWrite}, output=${usage.output}).`);
			}
			accumulatedCost += usage.cost?.total ?? 0;
			actualPromptTokens += turnPromptTokens;
			if (actualPromptTokens > resolved.maxInputTokens) {
				throw new Error(`Live benchmark exceeded --max-input-tokens ${resolved.maxInputTokens} after ${actualPromptTokens} reported prompt tokens. Stopped remaining requests.`);
			}
			if (accumulatedCost > resolved.maxCostUsd) {
				throw new Error(`Live benchmark exceeded --max-cost-usd ${resolved.maxCostUsd} after ${usages.length + 1} requests (accumulated reported cost $${accumulatedCost.toFixed(6)}). Stopped remaining requests.`);
			}
			usages.push(usage);
			strategyTargets[tier] = { provider: route.target.provider, model: route.target.model, thinkingLevel: route.target.thinkingLevel };
		}
		const routes = plan.routes.map((route) => route.target);
		const summary = buildStrategySummary(plan.strategyId, plan.tiers, routes, usages);
		strategies.push(summary);
	}
	if (strategies.length > 0) {
		const allZeroCache = strategies.every((strategy) =>
			strategy.usage.cacheReadTokens === 0 && strategy.usage.cacheWriteTokens === 0,
		);
		if (allZeroCache) {
			warnings.push("All live requests reported cacheRead=0 and cacheWrite=0. The provider/model may not report prompt-cache usage, or prefixes did not meet its minimum cacheable length/TTL.");
		}
	}
	attachBaselineComparisons(strategies);
	const firstFixture = plans[0]?.fixture;
	return {
		mode: "live",
		conversation: {
			turns: resolved.turns,
			targetPromptTokensPerTurn: resolved.promptTokens,
			estimatedFirstPromptTokens: firstFixture?.estimatedPromptTokens(0) ?? resolved.promptTokens,
			estimatedFinalPromptTokens: firstFixture?.estimatedPromptTokens(resolved.turns - 1) ?? resolved.promptTokens,
		},
		targets: displayTargetsMap(strategyTargets),
		live: {
			runId,
			plannedRequests,
			perStrategyRunNonce: true,
			maxRequests: resolved.maxRequests,
			maxInputTokens: resolved.maxInputTokens,
			maxCostUsd: resolved.maxCostUsd,
			warnings,
		},
		strategies,
	};
}

export function loadTierTargetsFromFile(path: string, options: { optional?: boolean } = {}): TierTargets {
	if (!existsSync(path)) {
		if (options.optional) return {};
		throw new Error(`Tier config file not found: ${path}`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		throw new Error(`Could not parse tier config ${path}: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error(`Tier config ${path} must be a JSON object.`);
	}
	const raw = parsed as Record<string, unknown>;
	const targets: TierTargets = {};
	for (const tier of TIER_NAMES) {
		const entry = raw[tier];
		if (entry === undefined) continue;
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			throw new Error(`Tier config entry "${tier}" in ${path} must be an object.`);
		}
		const record = entry as Record<string, unknown>;
		if (typeof record.provider !== "string" || record.provider.length === 0 || typeof record.model !== "string" || record.model.length === 0) {
			throw new Error(`Tier config entry "${tier}" in ${path} must include non-empty provider and model strings.`);
		}
		if (record.thinkingLevel !== undefined && (typeof record.thinkingLevel !== "string" || !isThinkingLevel(record.thinkingLevel))) {
			throw new Error(`Tier config entry "${tier}" in ${path} has invalid thinkingLevel ${JSON.stringify(record.thinkingLevel)}.`);
		}
		targets[tier] = {
			provider: record.provider,
			model: record.model,
			...(record.thinkingLevel !== undefined ? { thinkingLevel: record.thinkingLevel as Level } : {}),
		};
	}
	return targets;
}

export function parseTargetOverride(spec: string): { tier: TierName; target: BenchmarkTarget } {
	const equals = spec.indexOf("=");
	if (equals <= 0) throw new Error(`Expected --target <maximus|medius|minimus>=<provider>/<model>[:<thinkingLevel>], got "${spec}"`);
	const tier = spec.slice(0, equals).trim();
	const targetSpec = spec.slice(equals + 1).trim();
	if (!isTierName(tier)) throw new Error(`Unknown tier "${tier}" in --target. Use one of: ${TIER_NAMES.join(", ")}`);
	const colon = targetSpec.lastIndexOf(":");
	const slash = targetSpec.indexOf("/");
	const modelPart = colon > slash && colon >= 0 ? targetSpec.slice(0, colon) : targetSpec;
	const levelPart = colon > slash && colon >= 0 ? targetSpec.slice(colon + 1) : undefined;
	const provider = modelPart.slice(0, modelPart.indexOf("/"));
	const model = modelPart.slice(modelPart.indexOf("/") + 1);
	if (modelPart.indexOf("/") <= 0 || model.length === 0) {
		throw new Error(`Expected --target ${tier}=<provider>/<model>[:<thinkingLevel>], got "${spec}"`);
	}
	if (levelPart !== undefined && !isThinkingLevel(levelPart)) {
		throw new Error(`Invalid thinking level "${levelPart}" for --target ${tier}. Use one of: ${THINKING_LEVELS.join(", ")}`);
	}
	return { tier, target: { provider, model, ...(levelPart ? { thinkingLevel: levelPart as Level } : {}) } };
}

export interface CliOptions extends BenchmarkOptions {
	format: "table" | "json";
	perTurn: boolean;
	help: boolean;
	configPathExplicit: boolean;
}

export const CLI_HELP = `Tier Automatus prompt-cache benchmark

Usage:
  npm run bench:cache
  npm run bench:cache -- --mode dry-run [options]
  npm run bench:cache -- --mode live [options]

Options:
  --mode <dry-run|live>          Offline simulation (default) or real provider requests
  --turns <n>                    Conversation turns per strategy (default: 10)
  --prompt-tokens <n>            Approximate prompt tokens per request (default: 5000)
  --ttl-ms <n>                   Simulated cache TTL in ms (default: 300000)
  --turn-interval-ms <n>         Simulated time between turns in ms (default: 1000)
  --min-cache-tokens <n>         Minimum matched prefix tokens to count as cache read (default: 128)
  --thinking-in-cache-key        Include thinking level in simulated cache key (default: model only)
  --tier-config <path>           Read targets from a tier-models.json file (default live: ~/.pi/agent/tier-models.json)
  --target <tier=provider/model[:level]>  Override/add target tier (repeatable)
  --fixed-tier <tier>            Fixed baseline tier (default: medius)
  --sticky-initial <tier>        Sticky initial tier (default: minimus)
  --sticky-switch-tier <tier>    Sticky switched tier (default: maximus)
  --sticky-switch-turn <n>       0-based turn of one sticky switch; -1 disables (default: turns/2)
  --aggressive-tiers <a,b,c>     Aggressive cycle tiers (default: maximus,medius,minimus)
  --switch-every <n>             Aggressive switches every n turns (default: 1)
  --strategies <a,b>             Strategies to run; fixed is always included (default: fixed,sticky,aggressive)
  --max-tokens <n>               Output token cap per request (default: 16)
  --max-requests <n>             Live safety cap on request count (default: 24)
  --max-input-tokens <n>         Live safety cap on estimated prompt tokens (default: 200000)
  --max-cost-usd <n>             Live safety cap on estimated/reported cost USD (default: 1)
  --run-id <id>                  Live isolation nonce for prompt/session; default random per invocation
  --format <table|json>          Output format (default: table)
  --per-turn                     Print per-turn cache hit-rate details
  --help, -h                     Show this help
`;

export function parseCliArgs(argv: readonly string[]): CliOptions {
	const cli: CliOptions = { format: "table", perTurn: false, help: false, configPathExplicit: false };
	const targets: TierTargets = {};
	let targetsTouched = false;
	const setTarget = (tier: TierName, target: BenchmarkTarget) => {
		targets[tier] = target;
		targetsTouched = true;
	};
	const valueAfter = (index: number, flag: string): { value: string; next: number } => {
		const value = argv[index + 1];
		if (value === undefined) throw new Error(`Missing value for ${flag}`);
		return { value, next: index + 1 };
	};
	const parseInteger = (flag: string, value: string): number => {
		if (!/^-?\d+$/.test(value)) throw new Error(`${flag} expects an integer, got "${value}"`);
		return Number(value);
	};
	const parseNumber = (flag: string, value: string): number => {
		const parsed = Number(value);
		if (!Number.isFinite(parsed)) throw new Error(`${flag} expects a number, got "${value}"`);
		return parsed;
	};
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index]!;
		switch (arg) {
			case "--help":
			case "-h":
				cli.help = true;
				break;
			case "--mode": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				if (value !== "dry-run" && value !== "live") throw new Error(`--mode expects dry-run or live, got "${value}"`);
				cli.mode = value;
				break;
			}
			case "--turns": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				cli.turns = parseInteger(arg, value);
				break;
			}
			case "--prompt-tokens": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				cli.promptTokens = parseInteger(arg, value);
				break;
			}
			case "--ttl-ms": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				cli.ttlMs = parseNumber(arg, value);
				break;
			}
			case "--turn-interval-ms": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				cli.turnIntervalMs = parseNumber(arg, value);
				break;
			}
			case "--min-cache-tokens": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				cli.minCacheTokens = parseNumber(arg, value);
				break;
			}
			case "--thinking-in-cache-key":
				cli.includeThinkingInKey = true;
				break;
			case "--tier-config": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				cli.tierConfigPath = value;
				cli.configPathExplicit = true;
				break;
			}
			case "--target": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				const parsed = parseTargetOverride(value);
				setTarget(parsed.tier, parsed.target);
				break;
			}
			case "--fixed-tier": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				if (!isTierName(value)) throw new Error(`Unknown --fixed-tier "${value}"`);
				cli.fixedTier = value;
				break;
			}
			case "--sticky-initial": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				if (!isTierName(value)) throw new Error(`Unknown --sticky-initial "${value}"`);
				cli.stickyInitialTier = value;
				break;
			}
			case "--sticky-switch-tier": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				if (!isTierName(value)) throw new Error(`Unknown --sticky-switch-tier "${value}"`);
				cli.stickySwitchTier = value;
				break;
			}
			case "--sticky-switch-turn": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				cli.stickySwitchTurn = parseInteger(arg, value);
				break;
			}
			case "--aggressive-tiers": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				const tiers = value.split(",").filter(Boolean);
				if (tiers.length === 0) throw new Error("--aggressive-tiers requires at least one tier");
				for (const tier of tiers) if (!isTierName(tier)) throw new Error(`Unknown tier "${tier}" in --aggressive-tiers`);
				cli.aggressiveTiers = tiers as TierName[];
				break;
			}
			case "--switch-every": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				cli.switchEvery = parseInteger(arg, value);
				break;
			}
			case "--strategies": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				const strategies = value.split(",").filter(Boolean);
				if (strategies.length === 0) throw new Error("--strategies requires at least one strategy");
				for (const strategy of strategies) if (!isStrategyId(strategy)) throw new Error(`Unknown strategy "${strategy}". Use one of: ${STRATEGY_IDS.join(", ")}`);
				cli.strategies = strategies as StrategyId[];
				break;
			}
			case "--max-tokens": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				cli.maxTokens = parseInteger(arg, value);
				break;
			}
			case "--max-requests": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				cli.maxRequests = parseInteger(arg, value);
				break;
			}
			case "--max-input-tokens": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				cli.maxInputTokens = parseInteger(arg, value);
				break;
			}
			case "--max-cost-usd": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				cli.maxCostUsd = parseNumber(arg, value);
				break;
			}
			case "--run-id": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				if (value.trim().length === 0) throw new Error("--run-id requires a non-empty value");
				cli.runId = value.trim();
				break;
			}
			case "--format": {
				const { value, next } = valueAfter(index, arg);
				index = next;
				if (value !== "table" && value !== "json") throw new Error(`--format expects table or json, got "${value}"`);
				cli.format = value;
				break;
			}
			case "--per-turn":
				cli.perTurn = true;
				break;
			default:
				throw new Error(`Unknown option "${arg}". Use --help for usage.`);
		}
	}
	if (targetsTouched) cli.targets = targets;
	return cli;
}

function formatPercent(rate: number): string {
	return `${(rate * 100).toFixed(2)}%`;
}

function formatSigned(value: number, digits = 2, suffix = ""): string {
	const sign = value > 0 ? "+" : "";
	return `${sign}${value.toFixed(digits)}${suffix}`;
}

function formatUsd(value: number): string {
	return `$${value.toFixed(6)}`;
}

function formatTableRow(cells: readonly (string | number)[]): string {
	return `| ${cells.join(" | ")} |`;
}

export function formatReport(report: BenchmarkReport, options: { perTurn?: boolean } = {}): string {
	const lines: string[] = [];
	lines.push(`Tier Automatus prompt-cache benchmark (${report.mode})`);
	lines.push(`Conversation: ${report.conversation.turns} turns, ~${report.conversation.estimatedFirstPromptTokens}-${report.conversation.estimatedFinalPromptTokens} estimated prompt tokens/request (target ${report.conversation.targetPromptTokensPerTurn}).`);
	const targetEntries = Object.entries(report.targets);
	if (targetEntries.length > 0) {
		lines.push(`Targets: ${targetEntries.map(([tier, target]) => `${tier}=${target}`).join(", ")}`);
	}
	if (report.simulation) {
		lines.push(`Simulation: cache key=${report.simulation.cacheKey}, TTL=${report.simulation.ttlMs}ms, turn interval=${report.simulation.turnIntervalMs}ms, min cacheable=${report.simulation.minCacheTokens} tokens, cacheWrite=0, synthetic pricing $${report.simulation.syntheticCostPerMillionTokens.input}/$${report.simulation.syntheticCostPerMillionTokens.cacheRead}/$${report.simulation.syntheticCostPerMillionTokens.cacheWrite}/$${report.simulation.syntheticCostPerMillionTokens.output} per M input/cacheRead/cacheWrite/output.`);
	}
	if (report.live) {
		lines.push(`Live caps: ${report.live.plannedRequests}/${report.live.maxRequests} requests, ${report.live.maxInputTokens} max input tokens, $${report.live.maxCostUsd} max cost; per-strategy run nonce isolation=${report.live.perStrategyRunNonce}, run id=${report.live.runId}.`);
	}
	lines.push("");
	lines.push(formatTableRow([
		"Strategy",
		"Reqs",
		"Model switches",
		"Thinking changes",
		"Prompt tokens",
		"Cache read",
		"Uncached input",
		"Cache write",
		"Output",
		"Cache hit rate",
		"Hit-rate Δ baseline",
		"Loss vs baseline",
		"Extra uncached",
		"Cost",
		"Cost Δ baseline",
	]));
	lines.push(formatTableRow(Array.from({ length: 15 }, () => "---")));
	for (const strategy of report.strategies) {
		const baseline = strategy.baseline;
		const delta = baseline ? `${formatSigned(baseline.cacheHitRateDelta * 100, 2, " pp")}` : "n/a";
		const loss = baseline ? `${baseline.cacheHitRateLossPercentagePoints.toFixed(2)} pp` : "n/a";
		const extra = baseline ? formatSigned(baseline.extraUncachedInputTokens, 0) : "n/a";
		const cost = strategy.cost ? formatUsd(strategy.cost.total) : "n/a";
		const costDelta = baseline?.costDelta !== undefined ? formatSigned(baseline.costDelta, 6) : "n/a";
		lines.push(formatTableRow([
			`${strategy.id} (${strategy.label})`,
			strategy.usage.requests,
			strategy.modelSwitches,
			strategy.thinkingLevelChanges,
			strategy.usage.promptTokens,
			strategy.usage.cacheReadTokens,
			strategy.usage.uncachedInputTokens,
			strategy.usage.cacheWriteTokens,
			strategy.usage.outputTokens,
			formatPercent(strategy.usage.cacheHitRate),
			delta,
			loss,
			extra,
			cost,
			baseline?.costDelta !== undefined ? formatUsd(Math.abs(baseline.costDelta)) + (baseline.costDelta > 0 ? " more" : baseline.costDelta < 0 ? " less" : "") : costDelta,
		]));
	}
	if (report.live?.warnings.length) {
		lines.push("");
		for (const warning of report.live.warnings) lines.push(`Warning: ${warning}`);
	}
	if (options.perTurn) {
		for (const strategy of report.strategies) {
			lines.push("");
			lines.push(`Per-turn details for ${strategy.id} (${strategy.label}):`);
			lines.push(formatTableRow(["Turn", "Tier", "Target", "Prompt tokens", "Cache read", "Uncached input", "Cache write", "Output", "Cache hit rate"]));
			lines.push(formatTableRow(Array.from({ length: 9 }, () => "---")));
			for (const turn of strategy.turnDetails) {
				const promptTokens = turn.usage.input + turn.usage.cacheRead + turn.usage.cacheWrite;
				lines.push(formatTableRow([
					turn.turn + 1,
					turn.tier,
					turn.target,
					promptTokens,
					turn.usage.cacheRead,
					turn.usage.input,
					turn.usage.cacheWrite,
					turn.usage.output,
					formatPercent(turn.cacheHitRate),
				]));
			}
		}
	}
	return lines.join("\n");
}

function expandHome(path: string): string {
	return path.startsWith("~/") || path === "~" ? join(homedir(), path.slice(2)) : path;
}

async function main(): Promise<void> {
	const cli = parseCliArgs(process.argv.slice(2));
	if (cli.help) {
		process.stdout.write(CLI_HELP);
		return;
	}
	const mode = cli.mode ?? "dry-run";
	let targets = cli.targets;
	const defaultLiveConfig = join(homedir(), ".pi", "agent", "tier-models.json");
	if (cli.tierConfigPath || mode === "live") {
		const path = cli.tierConfigPath ? expandHome(cli.tierConfigPath) : defaultLiveConfig;
		const loaded = loadTierTargetsFromFile(path, { optional: !cli.tierConfigPath });
		targets = { ...loaded, ...(targets ?? {}) };
	} else if (!targets) {
		targets = DEFAULT_DRY_TARGETS;
	}
	const options: BenchmarkOptions = { ...cli, mode, targets };
	const report = mode === "live" ? await runLiveBenchmark(options) : runDryBenchmark(options);
	if (cli.format === "json") {
		process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
	} else {
		process.stdout.write(`${formatReport(report, { perTurn: cli.perTurn })}\n`);
	}
}

const isMainModule = (() => {
	const entry = process.argv[1];
	if (!entry) return false;
	try {
		return resolve(entry) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
	} catch {
		return pathToFileURL(resolve(entry)).href === import.meta.url;
	}
})();

if (isMainModule) {
	main().catch((error) => {
		process.stderr.write(`cache-benchmark: ${error instanceof Error ? error.message : String(error)}\n`);
		process.exitCode = 1;
	});
}
