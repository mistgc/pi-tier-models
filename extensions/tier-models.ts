/**
 * tier-models - virtual provider `tier` exposing tier/maximus, tier/medius, tier/minimus.
 * Requests route to physical models from ~/.pi/agent/tier-models.json; no defaults
 * ship and an empty config is written on first load. Edit mappings with `/tier`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ModelSelectorComponent, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";

const PROVIDER = "tier";
const TIERS = ["maximus", "medius", "minimus"] as const;
type Tier = (typeof TIERS)[number];
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type Level = (typeof LEVELS)[number];

type TierTarget = { provider: string; model: string; thinkingLevel?: Level };
type TierConfig = Partial<Record<Tier, TierTarget>>;

const CONFIG_DIR = join(homedir(), ".pi", "agent");
const CONFIG_PATH = join(CONFIG_DIR, "tier-models.json");

function readConfig(): TierConfig {
	try {
		const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as TierConfig;
		return Object.fromEntries(
			TIERS.filter((tier) => raw[tier]).map((tier) => [tier, raw[tier]]),
		) as TierConfig;
	} catch {
		return {};
	}
}

function writeConfig(config: TierConfig): void {
	mkdirSync(CONFIG_DIR, { recursive: true });
	writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + "\n", "utf8");
}

const isTier = (value: string): value is Tier => (TIERS as readonly string[]).includes(value);
const isLevel = (value: string): value is Level => (LEVELS as readonly string[]).includes(value);

function formatTarget(target: TierTarget | undefined): string {
	if (!target) return "(not set)";
	return `${target.provider}/${target.model}${target.thinkingLevel ? `:${target.thinkingLevel}` : ""}`;
}

function supportedLevels(target: TierTarget | undefined, registry: ExtensionContext["modelRegistry"] | undefined): readonly Level[] {
	if (!target || !registry) return LEVELS;
	const model = registry.find(target.provider, target.model);
	if (!model || model.api === "pi-virtual") return LEVELS;
	return getSupportedThinkingLevels(model) as Level[];
}

function registerVirtualModels(pi: ExtensionAPI, registry?: ExtensionContext["modelRegistry"]): void {
	const config = readConfig();
	for (const tier of TIERS) {
		pi.registerVirtualModel({
			provider: PROVIDER,
			id: tier,
			name: `Tier ${tier}`,
			thinkingLevels: supportedLevels(config[tier], registry),
			route(request, ctx) {
				const target = readConfig()[tier];
				if (!target) throw new Error(`tier/${tier} is not configured. Run: /tier ${tier} <provider>/<model>[:<thinkingLevel>]`);
				const model = ctx.modelRegistry.find(target.provider, target.model);
				if (!model || model.api === "pi-virtual") throw new Error(`tier/${tier} points at ${target.provider}/${target.model}, which is not an available physical model. Run: /tier ${tier} <provider>/<model>`);
				if (!ctx.modelRegistry.hasConfiguredAuth(model)) throw new Error(`tier/${tier} points at ${model.provider}/${model.id}, but that provider has no credentials. Run /login, or: /tier ${tier} <provider>/<model>`);
				return { model, thinkingLevel: request.thinkingLevel };
			},
		});
	}
}

function saveTier(pi: ExtensionAPI, ctx: ExtensionCommandContext, config: TierConfig, tier: Tier, target: TierTarget, suffix = ""): void {
	config[tier] = target;
	writeConfig(config);
	registerVirtualModels(pi, ctx.modelRegistry);
	const level = target.thinkingLevel ? `:${target.thinkingLevel}` : suffix;
	ctx.ui.notify(`tier/${tier} → ${target.provider}/${target.model}${level} (saved to ${CONFIG_PATH})`, "info");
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

async function pickModel(ctx: ExtensionCommandContext, current: TierTarget | undefined): Promise<{ provider: string; id: string } | undefined> {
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
	tier: Tier,
	chosen: { provider: string; id: string },
	current: TierTarget | undefined,
): Promise<TierTarget | undefined> {
	const chosenModel = ctx.modelRegistry.find(chosen.provider, chosen.id);
	const supported = chosenModel ? (getSupportedThinkingLevels(chosenModel) as Level[]) : LEVELS;
	const options = [
		`follow selection level${current?.thinkingLevel ? "" : " ✓"}`,
		...supported.map((level) => level + (current?.thinkingLevel === level ? " ✓" : "")),
	];
	const picked = await ctx.ui.select(`Thinking level for tier/${tier} (${chosen.provider}/${chosen.id})`, options);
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
			const options = TIERS.map((tier) => `${tier} → ${formatTarget(config[tier])}`);
			const picked = await ctx.ui.select("Tier models — select a tier to change", options);
			const tier = picked ? TIERS[options.indexOf(picked)] : undefined;
			if (!tier) return;
			while (true) {
				const chosen = await pickModel(ctx, config[tier]);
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
	registerVirtualModels(pi);

	const tierLevel = (provider: string, id: string): Level | undefined =>
		provider === PROVIDER && isTier(id) ? readConfig()[id]?.thinkingLevel : undefined;

	pi.on("session_start", (event, ctx) => {
		registerVirtualModels(pi, ctx.modelRegistry);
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
		description: "Show or set the physical model behind tier/maximus, tier/medius, tier/minimus",
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			const config = readConfig();
			const [tierArg, spec] = args.trim().split(/\s+/).filter(Boolean);
			if (!tierArg) {
				const lines = TIERS.map((t) => `  ${t}: ${formatTarget(config[t])}`);
				if (!ctx.hasUI) return ctx.ui.notify(`Tier models (${CONFIG_PATH})\n${lines.join("\n")}`, "info");
				return editTier(pi, ctx, config);
			}
			if (tierArg === "reset") {
				writeConfig({});
				registerVirtualModels(pi, ctx.modelRegistry);
				return ctx.ui.notify("Tier models reset; all tiers are unset.", "info");
			}
			if (!isTier(tierArg)) return ctx.ui.notify(`Unknown tier "${tierArg}". Use one of: ${TIERS.join(", ")}`, "warning");
			if (!spec) return ctx.ui.notify(`Usage: /tier ${tierArg} <provider>/<model>[:<thinkingLevel>]`, "info");
			const match = /^([^/:]+)\/([^:]+)(?::([a-z]+))?$/.exec(spec);
			if (!match) return ctx.ui.notify(`Expected <provider>/<model>[:<thinkingLevel>], got "${spec}"`, "warning");
			const [, provider, model, level] = match;
			if (level && !isLevel(level)) return ctx.ui.notify(`Invalid thinking level "${level}". Use one of: ${LEVELS.join(", ")}`, "warning");
			const specModel = level && ctx.modelRegistry.find(provider, model);
			const supported = specModel ? (getSupportedThinkingLevels(specModel) as Level[]) : undefined;
			if (level && supported && !supported.includes(level as Level)) return ctx.ui.notify(`${provider}/${model} supports thinking levels: ${supported.join(", ")} (got "${level}")`, "warning");
			saveTier(pi, ctx, config, tierArg, { provider, model, ...(level ? { thinkingLevel: level as Level } : {}) });
		},
	});
}
