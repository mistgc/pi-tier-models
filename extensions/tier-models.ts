/**
 * tier-models - virtual provider `tier` exposing tier/maximus, tier/medius, tier/minimus.
 * Requests route to physical models from ~/.pi/agent/tier-models.json; no defaults
 * ship and an empty config is written on first load. Edit mappings with `/tier`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ModelSelectorComponent, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";

const PROVIDER = "tier";
const TIERS = ["maximus", "medius", "minimus"] as const;
type Tier = (typeof TIERS)[number];
const LEGACY: Record<string, Tier> = { big: "maximus", middle: "medius", small: "minimus" };
const LEGACY_KEYS: Record<Tier, string> = { maximus: "big", medius: "middle", minimus: "small" };
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type Level = (typeof LEVELS)[number];

type TierTarget = { provider: string; model: string; thinkingLevel?: Level };
type TierConfig = Partial<Record<Tier, TierTarget>>;

const CONFIG_DIR = join(homedir(), ".pi", "agent");
const CONFIG_PATH = join(CONFIG_DIR, "tier-models.json");
/** Written on first load; all tiers start unset. */
const EMPTY_CONFIG: TierConfig = {};

function readConfig(): TierConfig {
	try {
		const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as Record<string, TierTarget | undefined>;
		const config: TierConfig = {};
		for (const tier of TIERS) {
			const target = raw[tier] ?? raw[LEGACY_KEYS[tier]];
			if (target) config[tier] = target;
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

const isTier = (value: string): value is Tier => (TIERS as readonly string[]).includes(value);
const resolveTier = (value: string): Tier | undefined => (isTier(value) ? value : LEGACY[value]);
const isLevel = (value: string): value is Level => (LEVELS as readonly string[]).includes(value);

function formatTarget(target: TierTarget | undefined): string {
	if (!target) return "(not set)";
	return `${target.provider}/${target.model}${target.thinkingLevel ? ":" + target.thinkingLevel : ""}`;
}

function saveTier(ctx: ExtensionCommandContext, config: TierConfig, tier: Tier, target: TierTarget, noLevelSuffix = ""): void {
	writeConfig({ ...config, [tier]: target });
	const suffix = target.thinkingLevel ? ":" + target.thinkingLevel : noLevelSuffix;
	ctx.ui.notify(`tier/${tier} → ${target.provider}/${target.model}${suffix} (saved to ${CONFIG_PATH})`, "info");
}

/** pi's own model picker runtime, with virtual tier models filtered out. */
function filteredRuntime(ctx: ExtensionCommandContext) {
	const base = (ctx.modelRegistry as unknown as { runtime: Record<string, unknown> }).runtime;
	return new Proxy(base, {
		get(obj, prop) {
			if (prop === "getAvailableSnapshot") {
				const snapshot = obj.getAvailableSnapshot as () => { provider: string }[];
				return () => snapshot().filter((m) => m.provider !== PROVIDER);
			}
			const value = obj[prop as string];
			return typeof value === "function" ? value.bind(obj) : value;
		},
	});
}

async function pickTarget(ctx: ExtensionCommandContext, tier: Tier, current: TierTarget | undefined): Promise<TierTarget | undefined> {
	const currentModel = current && ctx.modelRegistry.find(current.provider, current.model);
	const chosen = await ctx.ui.custom<{ provider: string; id: string } | undefined>((tui, _theme, _kb, done) =>
		new ModelSelectorComponent(
			tui, currentModel as never, filteredRuntime(ctx) as never, [],
			(model) => done(model as { provider: string; id: string }), () => done(undefined),
		),
	);
	if (!chosen) return undefined;
	const chosenModel = ctx.modelRegistry.find(chosen.provider, chosen.id);
	const supported = chosenModel ? (getSupportedThinkingLevels(chosenModel) as Level[]) : LEVELS;
	const options = [
		`follow selection level${current?.thinkingLevel ? "" : " ✓"}`,
		...supported.map((level) => level + (current?.thinkingLevel === level ? " ✓" : "")),
	];
	const picked = await ctx.ui.select(`Thinking level for tier/${tier} (${chosen.provider}/${chosen.id})`, options);
	if (!picked) return undefined;
	const index = options.indexOf(picked);
	const level = index > 0 ? supported[index - 1] : undefined;
	return { provider: chosen.provider, model: chosen.id, ...(level ? { thinkingLevel: level } : {}) };
}

export default function (pi: ExtensionAPI) {
	if (!existsSync(CONFIG_PATH)) writeConfig(EMPTY_CONFIG);

	for (const tier of TIERS) {
		pi.registerVirtualModel({
			provider: PROVIDER,
			id: tier,
			name: `Tier ${tier}`,
			thinkingLevels: LEVELS,
			route(request, ctx) {
				const target = readConfig()[tier];
				if (!target) throw new Error(`tier/${tier} is not configured. Run: /tier ${tier} <provider>/<model>[:<thinkingLevel>]`);
				const model = ctx.modelRegistry.find(target.provider, target.model);
				if (!model || model.api === "pi-virtual") {
					throw new Error(`tier/${tier} points at ${target.provider}/${target.model}, which is not an available physical model. Run: /tier ${tier} <provider>/<model>`);
				}
				if (!ctx.modelRegistry.hasConfiguredAuth(model)) {
					throw new Error(`tier/${tier} points at ${model.provider}/${model.id}, but that provider has no credentials. Run /login, or: /tier ${tier} <provider>/<model>`);
				}
				return { model, thinkingLevel: target.thinkingLevel ?? request.thinkingLevel };
			},
		});
	}

	pi.registerCommand("tier", {
		description: "Show or set the physical model behind tier/maximus, tier/medius, tier/minimus",
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			const config = readConfig();
			const [tierArg, spec] = args.trim().split(/\s+/).filter(Boolean);
			if (!tierArg) {
				const lines = TIERS.map((t) => `  ${t}: ${formatTarget(config[t])}`);
				if (!ctx.hasUI) return ctx.ui.notify(`Tier models (${CONFIG_PATH})\n${lines.join("\n")}`, "info");
				const options = TIERS.map((t) => `${t} → ${formatTarget(config[t])}`);
				const picked = await ctx.ui.select("Tier models — select a tier to change", options);
				const tier = picked ? TIERS[options.indexOf(picked)] : undefined;
				if (!tier) return;
				const target = await pickTarget(ctx, tier, config[tier]);
				if (target) saveTier(ctx, config, tier, target, " (thinking follows selection)");
				return;
			}
			if (tierArg === "reset") {
				writeConfig(EMPTY_CONFIG);
				return ctx.ui.notify("Tier models reset; all tiers are unset.", "info");
			}
			const tier = resolveTier(tierArg);
			if (!tier) return ctx.ui.notify(`Unknown tier "${tierArg}". Use one of: ${TIERS.join(", ")}`, "warning");
			if (!spec) return ctx.ui.notify(`Usage: /tier ${tierArg} <provider>/<model>[:<thinkingLevel>]`, "info");
			const match = /^([^/:]+)\/([^:]+)(?::([a-z]+))?$/.exec(spec);
			if (!match) return ctx.ui.notify(`Expected <provider>/<model>[:<thinkingLevel>], got "${spec}"`, "warning");
			const [, provider, model, level] = match;
			if (level && !isLevel(level)) return ctx.ui.notify(`Invalid thinking level "${level}". Use one of: ${LEVELS.join(", ")}`, "warning");
			if (level) {
				const specModel = ctx.modelRegistry.find(provider, model);
				const supported = specModel ? (getSupportedThinkingLevels(specModel) as Level[]) : undefined;
				if (supported && !supported.includes(level as Level)) {
					return ctx.ui.notify(`${provider}/${model} supports thinking levels: ${supported.join(", ")} (got "${level}")`, "warning");
				}
			}
			saveTier(ctx, config, tier, { provider, model, ...(level ? { thinkingLevel: level as Level } : {}) });
		},
	});
}
