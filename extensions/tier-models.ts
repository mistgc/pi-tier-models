/**
 * tier-models - virtual provider `tier` exposing chat models tier/maximus,
 * tier/medius, tier/minimus and the decision-only classifier tier/arbiter.
 * Chat requests route to physical models from ~/.pi/agent/tier-models.json;
 * no defaults ship and an empty config is written on first load. Edit
 * mappings with `/tier`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ModelSelectorComponent, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	getSupportedThinkingLevels,
	lazyStream,
	type Api,
	type ClassifierApi,
	type ClassifierContext,
	type ClassifierModel,
	type ClassifierOptions,
	type ClassifierResult,
	type Model,
	type Provider,
} from "@earendil-works/pi-ai";

function classifierErrorResult(model: ClassifierModel<ClassifierApi>, error: unknown, aborted = false): ClassifierResult {
	return {
		api: model.api,
		provider: model.provider,
		model: model.id,
		answers: {},
		stopReason: aborted ? "aborted" : "error",
		errorMessage: error instanceof Error ? error.message : String(error),
		timestamp: Date.now(),
	};
}

const PROVIDER = "tier";
const CHAT_TIERS = ["maximus", "medius", "minimus"] as const;
const ARBITER = "arbiter" as const;
const TIERS = [...CHAT_TIERS, ARBITER] as const;
type ChatTier = (typeof CHAT_TIERS)[number];
type Tier = (typeof TIERS)[number];
const TIER_LABELS: Record<Tier, string> = {
	maximus: "Tier Maximus",
	medius: "Tier Medius",
	minimus: "Tier Minimus",
	arbiter: "Tier Arbiter",
};
const tierLabel = (tier: Tier): string => TIER_LABELS[tier];
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type Level = (typeof LEVELS)[number];

const ARBITER_API = "tier-classifier";
const TIER_API_KEY = "tier-virtual";
const TIER_BASE_URL = "https://tier.invalid";
const VIRTUAL_MODEL_API = "pi-virtual";
const ARBITER_NONE_LABEL = "(none — leave empty)";

type ChatTierTarget = { provider: string; model: string; thinkingLevel?: Level };
type ArbiterTarget = { provider: string; model: string };
type TierConfig = Partial<Record<ChatTier, ChatTierTarget>> & { arbiter?: ArbiterTarget };

const CONFIG_DIR = join(homedir(), ".pi", "agent");
const CONFIG_PATH = join(CONFIG_DIR, "tier-models.json");

function readConfig(): TierConfig {
	try {
		const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as Record<string, unknown>;
		const config: TierConfig = {};
		for (const tier of CHAT_TIERS) {
			const target = raw[tier] as ChatTierTarget | undefined;
			if (target) config[tier] = target;
		}
		const arbiter = raw[ARBITER] as Partial<ArbiterTarget> | undefined;
		if (arbiter && typeof arbiter.provider === "string" && typeof arbiter.model === "string") {
			config.arbiter = { provider: arbiter.provider, model: arbiter.model };
		}
		return config;
	} catch {
		return {};
	}
}

function writeConfig(config: TierConfig): void {
	mkdirSync(CONFIG_DIR, { recursive: true });
	writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + "\n", "utf8");
}

const isChatTier = (value: string): value is ChatTier => (CHAT_TIERS as readonly string[]).includes(value);
const isTier = (value: string): value is Tier => (TIERS as readonly string[]).includes(value);
const isLevel = (value: string): value is Level => (LEVELS as readonly string[]).includes(value);

function formatTarget(target: { provider: string; model: string; thinkingLevel?: Level } | undefined): string {
	if (!target) return "(not set)";
	return `${target.provider}/${target.model}${target.thinkingLevel ? `:${target.thinkingLevel}` : ""}`;
}

function nonClassifierReason(provider: string, model: string, registry?: ExtensionContext["modelRegistry"]): string {
	if (provider === PROVIDER) return "not a physical classifier model";
	const chat = registry?.find(provider, model);
	if (chat) return chat.api === VIRTUAL_MODEL_API ? "a virtual model, not a classifier model" : "a chat model, not a classifier model";
	return "not an available classifier model";
}

function supportedLevels(target: ChatTierTarget | undefined, registry: ExtensionContext["modelRegistry"] | undefined): readonly Level[] {
	if (!target || !registry) return LEVELS;
	const model = registry.find(target.provider, target.model);
	if (!model || model.api === VIRTUAL_MODEL_API) return LEVELS;
	return getSupportedThinkingLevels(model) as Level[];
}

function registerVirtualModels(pi: ExtensionAPI, registry?: ExtensionContext["modelRegistry"]): void {
	const config = readConfig();
	for (const tier of CHAT_TIERS) {
		pi.registerVirtualModel({
			provider: PROVIDER,
			id: tier,
			name: tierLabel(tier),
			thinkingLevels: supportedLevels(config[tier], registry),
			route(request, ctx) {
				const target = readConfig()[tier];
				if (!target) throw new Error(`tier/${tier} is not configured. Run: /tier ${tier} <provider>/<model>[:<thinkingLevel>]`);
				const model = ctx.modelRegistry.find(target.provider, target.model);
				if (!model || model.api === VIRTUAL_MODEL_API) {
					if (ctx.modelRegistry.findOfType?.("classifier", target.provider, target.model)) {
						throw new Error(`tier/${tier} points at ${target.provider}/${target.model}, which is a classifier model, not an available physical chat model. Run: /tier ${tier} <provider>/<model>`);
					}
					throw new Error(`tier/${tier} points at ${target.provider}/${target.model}, which is not an available physical model. Run: /tier ${tier} <provider>/<model>`);
				}
				if (!ctx.modelRegistry.hasConfiguredAuth(model)) throw new Error(`tier/${tier} points at ${model.provider}/${model.id}, but that provider has no credentials. Run /login, or: /tier ${tier} <provider>/<model>`);
				return { model, thinkingLevel: request.thinkingLevel };
			},
		});
	}
}

function arbiterModel(): ClassifierModel<ClassifierApi> {
	return {
		type: "classifier",
		id: ARBITER,
		name: tierLabel(ARBITER),
		api: ARBITER_API,
		provider: PROVIDER,
		baseUrl: TIER_BASE_URL,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
	};
}

let currentRegistry: ExtensionContext["modelRegistry"] | undefined;

async function classifyArbiter(
	model: ClassifierModel<ClassifierApi>,
	context: ClassifierContext,
	options?: ClassifierOptions,
): Promise<ClassifierResult> {
	const target = readConfig().arbiter;
	if (!target) {
		return classifierErrorResult(model, new Error("tier/arbiter is not configured. Run: /tier arbiter <provider>/<model>"));
	}
	const registry = currentRegistry;
	if (!registry) {
		return classifierErrorResult(model, new Error("tier/arbiter cannot classify yet because the model registry is not available."));
	}
	if (target.provider === PROVIDER) {
		return classifierErrorResult(model, new Error(`tier/arbiter points at ${target.provider}/${target.model}, which is ${nonClassifierReason(target.provider, target.model, registry)}. Run: /tier arbiter <provider>/<model>`));
	}
	const physical = registry.findOfType("classifier", target.provider, target.model);
	if (!physical || physical.api === VIRTUAL_MODEL_API) {
		return classifierErrorResult(model, new Error(`tier/arbiter points at ${target.provider}/${target.model}, which is ${nonClassifierReason(target.provider, target.model, registry)}. Run: /tier arbiter <provider>/<model>`));
	}
	if (!registry.hasConfiguredAuth(physical as unknown as Model<Api>)) {
		return classifierErrorResult(model, new Error(`tier/arbiter points at ${physical.provider}/${physical.id}, but that provider has no credentials. Run /login, or: /tier arbiter <provider>/<model>`));
	}
	const forwarded: ClassifierOptions = {
		...(options?.signal ? { signal: options.signal } : {}),
		...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
		...(options?.sessionId ? { sessionId: options.sessionId } : {}),
	};
	try {
		return await registry.classify(physical, context, forwarded);
	} catch (error) {
		return classifierErrorResult(model, error, options?.signal?.aborted);
	}
}

function chatUnavailableStream(model: Model<Api>, signal?: AbortSignal) {
	return lazyStream(
		model,
		async () => {
			throw new Error(`tier/${model.id} is not a physical chat model; use tier/maximus, tier/medius, or tier/minimus.`);
		},
		undefined,
		signal,
	);
}

/**
 * Custom provider under id `tier`. Pi composes this provider with the virtual
 * chat models: chat listings stay virtual-only, while the classifier catalog
 * exposes tier/arbiter. Availability follows whether arbiter is configured.
 */
function createTierProvider(): Provider {
	const arbiter = arbiterModel();
	return {
		id: PROVIDER,
		name: "Tier",
		baseUrl: TIER_BASE_URL,
		auth: {
			apiKey: {
				name: "Tier virtual provider",
				resolve: async () => ({ auth: { apiKey: TIER_API_KEY }, source: "virtual" }),
			},
		},
		getModels: () => [],
		getAllModels: () => [arbiter],
		filterAllModels: (models) => (readConfig().arbiter ? models : []),
		stream: (model, _context, options) => chatUnavailableStream(model, options?.signal),
		streamSimple: (model, _context, options) => chatUnavailableStream(model, options?.signal),
		classify: (model, context, options) => classifyArbiter(model, context, options),
	};
}

function refreshTierModels(pi: ExtensionAPI, registry?: ExtensionContext["modelRegistry"]): void {
	if (registry) currentRegistry = registry;
	registerVirtualModels(pi, registry);
	pi.registerProvider(createTierProvider());
}

function saveTier(pi: ExtensionAPI, ctx: ExtensionCommandContext, config: TierConfig, tier: ChatTier, target: ChatTierTarget, suffix = ""): void {
	config[tier] = target;
	writeConfig(config);
	refreshTierModels(pi, ctx.modelRegistry);
	const level = target.thinkingLevel ? `:${target.thinkingLevel}` : suffix;
	ctx.ui.notify(`${tierLabel(tier)} → ${target.provider}/${target.model}${level} (saved to ${CONFIG_PATH})`, "info");
}

function saveArbiter(pi: ExtensionAPI, ctx: ExtensionCommandContext, config: TierConfig, target: ArbiterTarget | undefined): void {
	if (target) config.arbiter = target;
	else delete config.arbiter;
	writeConfig(config);
	refreshTierModels(pi, ctx.modelRegistry);
	const message = target ? `${tierLabel(ARBITER)} → ${target.provider}/${target.model}` : `${tierLabel(ARBITER)} cleared`;
	ctx.ui.notify(`${message} (saved to ${CONFIG_PATH})`, "info");
}

/** pi's own model picker runtime, with virtual tier models filtered out. */
function filteredRuntime(ctx: ExtensionCommandContext) {
	const base = (ctx.modelRegistry as unknown as { runtime: Record<string, unknown> }).runtime;
	return new Proxy(base, {
		get(obj, prop) {
			const value =
				prop === "getAvailableSnapshot"
					? () => (obj.getAvailableSnapshot as () => { provider: string }[])().filter((m) => m.provider !== PROVIDER)
					: obj[prop as string];
			return typeof value === "function" ? value.bind(obj) : value;
		},
	});
}

const RPC_MODEL_PAGE_SIZE = 50;

async function pickModel(ctx: ExtensionCommandContext, tier: ChatTier, current: ChatTierTarget | undefined): Promise<{ provider: string; id: string } | undefined> {
	if (ctx.mode !== "tui") {
		// RPC/chat hosts (e.g. Orca) have ctx.hasUI but no TUI: ctx.ui.custom()
		// returns undefined immediately. Orca also rejects select() requests with
		// more than 64 options, so page the catalog instead of sending it all at once.
		const models = ctx.modelRegistry
			.getAvailable()
			.filter((m) => m.provider !== PROVIDER)
			.sort((a, b) => {
				const aCurrent = current?.provider === a.provider && current.model === a.id;
				const bCurrent = current?.provider === b.provider && current.model === b.id;
				if (aCurrent !== bCurrent) return aCurrent ? -1 : 1;
				return a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id);
			});
		if (models.length === 0) {
			ctx.ui.notify(`No available physical chat models for ${tierLabel(tier)}. Use /login or: /tier ${tier} <provider>/<model>`, "warning");
			return undefined;
		}
		const pageCount = Math.ceil(models.length / RPC_MODEL_PAGE_SIZE);
		const prevLabel = "‹ Previous page";
		const nextLabel = "Next page ›";
		let page = 0;
		while (true) {
			const start = page * RPC_MODEL_PAGE_SIZE;
			const pageModels = models.slice(start, start + RPC_MODEL_PAGE_SIZE);
			const options = pageModels.map((m) => `${m.provider}/${m.id}`);
			if (page > 0) options.push(prevLabel);
			if (page < pageCount - 1) options.push(nextLabel);
			const title = pageCount > 1
				? `Model for ${tierLabel(tier)} (page ${page + 1}/${pageCount}, models ${start + 1}–${start + pageModels.length} of ${models.length})`
				: `Model for ${tierLabel(tier)}`;
			const picked = await ctx.ui.select(title, options);
			if (!picked) return undefined;
			if (picked === prevLabel) {
				page = Math.max(0, page - 1);
				continue;
			}
			if (picked === nextLabel) {
				page = Math.min(pageCount - 1, page + 1);
				continue;
			}
			const model = pageModels[options.indexOf(picked)];
			return model ? { provider: model.provider, id: model.id } : undefined;
		}
	}
	const currentModel = current && ctx.modelRegistry.find(current.provider, current.model);
	return ctx.ui.custom<{ provider: string; id: string } | undefined>((tui, _theme, _kb, done) =>
		new ModelSelectorComponent(
			tui, currentModel as never, filteredRuntime(ctx) as never, [],
			(model) => done(model as { provider: string; id: string }), () => done(undefined),
		),
	);
}

async function pickThinking(
	ctx: ExtensionCommandContext,
	tier: ChatTier,
	chosen: { provider: string; id: string },
	current: ChatTierTarget | undefined,
): Promise<ChatTierTarget | undefined> {
	const chosenModel = ctx.modelRegistry.find(chosen.provider, chosen.id);
	const supported = chosenModel ? (getSupportedThinkingLevels(chosenModel) as Level[]) : LEVELS;
	const options = [
		`follow selection level${current?.thinkingLevel ? "" : " ✓"}`,
		...supported.map((level) => level + (current?.thinkingLevel === level ? " ✓" : "")),
	];
	const picked = await ctx.ui.select(`Thinking level for ${tierLabel(tier)} (${chosen.provider}/${chosen.id})`, options);
	if (!picked) return undefined;
	const index = options.indexOf(picked);
	return { provider: chosen.provider, model: chosen.id, ...(index > 0 ? { thinkingLevel: supported[index - 1] } : {}) };
}

let editing = false;

/** Interactive flow: Esc backs up one page; saving returns to the tier page, where Esc exits. */
async function editTier(pi: ExtensionAPI, ctx: ExtensionCommandContext, config: TierConfig): Promise<void> {
	if (editing) return;
	editing = true;
	try {
		while (true) {
			const options = TIERS.map((tier) => `${tierLabel(tier)} → ${formatTarget(config[tier])}`);
			const picked = await ctx.ui.select("Tier models — select a tier to change", options);
			const tier = picked ? TIERS[options.indexOf(picked)] : undefined;
			if (!tier) return;
			if (tier === ARBITER) {
				const candidates = (await ctx.modelRegistry.getAvailableOfType("classifier")).filter((m) => m.provider !== PROVIDER);
				const arbiterOptions = [ARBITER_NONE_LABEL, ...candidates.map((m) => `${m.provider}/${m.id}`)];
				const choice = await ctx.ui.select(`Classifier model for ${tierLabel(ARBITER)}`, arbiterOptions);
				if (choice === undefined) continue;
				const index = arbiterOptions.indexOf(choice);
				if (index < 0) continue;
				if (index === 0) saveArbiter(pi, ctx, config, undefined);
				else {
					const chosen = candidates[index - 1]!;
					saveArbiter(pi, ctx, config, { provider: chosen.provider, model: chosen.id });
				}
				continue;
			}
			while (true) {
				const chosen = await pickModel(ctx, tier, config[tier]);
				if (!chosen) break;
				const target = await pickThinking(ctx, tier, chosen, config[tier]);
				if (!target) continue;
				saveTier(pi, ctx, config, tier, target, " (thinking follows selection)");
				break;
			}
		}
	} finally {
		editing = false;
	}
}

export default function (pi: ExtensionAPI) {
	if (!existsSync(CONFIG_PATH)) writeConfig({});
	refreshTierModels(pi);

	const tierLevel = (provider: string, id: string): Level | undefined =>
		provider === PROVIDER && isChatTier(id) ? readConfig()[id]?.thinkingLevel : undefined;

	pi.on("session_start", (event, ctx) => {
		refreshTierModels(pi, ctx.modelRegistry);
		if (event.reason !== "startup" && event.reason !== "new") return;
		if (!ctx.model) return;
		const level = tierLevel(ctx.model.provider, ctx.model.id);
		if (level) pi.setThinkingLevel(level);
	});

	pi.on("model_select", (event) => {
		if (event.source === "restore") return;
		const level = tierLevel(event.model.provider, event.model.id);
		if (level) pi.setThinkingLevel(level);
	});

	pi.registerCommand("tier", {
		description: "Show or set the physical models behind tier/maximus, tier/medius, tier/minimus, and tier/arbiter",
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			currentRegistry = ctx.modelRegistry;
			const config = readConfig();
			const [tierArg, spec] = args.trim().split(/\s+/).filter(Boolean);
			if (!tierArg) {
				const lines = TIERS.map((t) => `  ${tierLabel(t)}: ${formatTarget(config[t])}`);
				if (!ctx.hasUI) return ctx.ui.notify(`Tier models (${CONFIG_PATH})\n${lines.join("\n")}`, "info");
				return editTier(pi, ctx, config);
			}
			if (tierArg === "reset") {
				writeConfig({});
				refreshTierModels(pi, ctx.modelRegistry);
				return ctx.ui.notify("Tier models reset; all tiers are unset.", "info");
			}
			if (!isTier(tierArg)) return ctx.ui.notify(`Unknown tier "${tierArg}". Use one of: ${TIERS.join(", ")}`, "warning");
			if (tierArg === ARBITER) {
				if (!spec) return ctx.ui.notify(`Usage: /tier arbiter <provider>/<model> | clear`, "info");
				const normalized = spec.toLowerCase();
				if (normalized === "clear" || normalized === "none") return saveArbiter(pi, ctx, config, undefined);
				const match = /^([^/:]+)\/([^:]+)$/.exec(spec);
				if (!match) {
					if (/^[^/:]+\/[^:]+:.+$/.test(spec)) {
						return ctx.ui.notify(`tier/arbiter is a classifier and takes no thinking level. Usage: /tier arbiter <provider>/<model> | clear`, "warning");
					}
					return ctx.ui.notify(`Expected <provider>/<model>, got "${spec}"`, "warning");
				}
				const [, provider, model] = match;
				if (provider === PROVIDER) {
					return ctx.ui.notify(`tier/arbiter only accepts a physical classifier model; ${provider}/${model} is not one.`, "warning");
				}
				const classifier = ctx.modelRegistry.findOfType("classifier", provider, model);
				if (!classifier || classifier.api === VIRTUAL_MODEL_API) {
					return ctx.ui.notify(`${provider}/${model} is ${nonClassifierReason(provider, model, ctx.modelRegistry)}. /tier arbiter only accepts classifier models.`, "warning");
				}
				return saveArbiter(pi, ctx, config, { provider, model });
			}
			if (!spec) return ctx.ui.notify(`Usage: /tier ${tierArg} <provider>/<model>[:<thinkingLevel>]`, "info");
			const match = /^([^/:]+)\/([^:]+)(?::([a-z]+))?$/.exec(spec);
			if (!match) return ctx.ui.notify(`Expected <provider>/<model>[:<thinkingLevel>], got "${spec}"`, "warning");
			const [, provider, model, level] = match;
			if (level && !isLevel(level)) return ctx.ui.notify(`Invalid thinking level "${level}". Use one of: ${LEVELS.join(", ")}`, "warning");
			const specModel = ctx.modelRegistry.find(provider, model);
			const classifier = ctx.modelRegistry.findOfType("classifier", provider, model);
			if (!specModel && classifier) {
				return ctx.ui.notify(`${provider}/${model} is a classifier model, not a chat model. /tier ${tierArg} only accepts chat models.`, "warning");
			}
			const supported = specModel ? (getSupportedThinkingLevels(specModel) as Level[]) : undefined;
			if (level && supported && !supported.includes(level as Level)) return ctx.ui.notify(`${provider}/${model} supports thinking levels: ${supported.join(", ")} (got "${level}")`, "warning");
			saveTier(pi, ctx, config, tierArg, { provider, model, ...(level ? { thinkingLevel: level as Level } : {}) });
		},
	});
}
