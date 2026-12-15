/**
 * tier-models - a virtual provider `tier` exposing exactly three selectable models:
 *   tier/big, tier/middle, tier/small
 *
 * Each tier routes every request to a physical model configured in
 *   ~/.pi/agent/tier-models.json
 * The package ships with no model defaults; an empty config is written on first load.
 * View or edit the mapping at runtime with `/tier`; changes take effect on the next request.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ModelSelectorComponent, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";

const PROVIDER = "tier";
const TIERS = ["big", "middle", "small"] as const;
type Tier = (typeof TIERS)[number];

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type Level = (typeof LEVELS)[number];

interface TierTarget {
	provider: string;
	model: string;
	thinkingLevel?: Level;
}
type TierConfig = Partial<Record<Tier, TierTarget>>;

/** Written on first load; all tiers start unset. Edit the JSON or use `/tier` to change. */
const EMPTY_CONFIG: TierConfig = {};

const CONFIG_DIR = join(homedir(), ".pi", "agent");
const CONFIG_PATH = join(CONFIG_DIR, "tier-models.json");

let cache: { mtimeMs: number; config: TierConfig } | null = null;

function readConfig(): TierConfig {
	try {
		const { mtimeMs } = statSync(CONFIG_PATH);
		if (cache && cache.mtimeMs === mtimeMs) return cache.config;
		const parsed = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as TierConfig;
		cache = { mtimeMs, config: parsed };
		return parsed;
	} catch {
		return cache?.config ?? {};
	}
}

function writeConfig(config: TierConfig): void {
	mkdirSync(CONFIG_DIR, { recursive: true });
	writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + "\n", "utf8");
	cache = null;
}

function isTier(value: string): value is Tier {
	return (TIERS as readonly string[]).includes(value);
}

function isLevel(value: string): value is Level {
	return (LEVELS as readonly string[]).includes(value);
}

function formatTarget(target: TierTarget | undefined): string {
	if (!target) return "(not set)";
	return `${target.provider}/${target.model}${target.thinkingLevel ? ":" + target.thinkingLevel : ""}`;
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
				if (!target) {
					throw new Error(
						`tier/${tier} is not configured. Run: /tier ${tier} <provider>/<model>[:<thinkingLevel>]`,
					);
				}
				const model = ctx.modelRegistry.find(target.provider, target.model);
				if (!model || model.api === "pi-virtual") {
					throw new Error(
						`tier/${tier} points at ${target.provider}/${target.model}, which is not an available physical model. Run: /tier ${tier} <provider>/<model>`,
					);
				}
				if (!ctx.modelRegistry.hasConfiguredAuth(model)) {
					throw new Error(
						`tier/${tier} points at ${model.provider}/${model.id}, but that provider has no credentials. Run /login, or: /tier ${tier} <provider>/<model>`,
					);
				}
				return {
					model,
					thinkingLevel: target.thinkingLevel ?? request.thinkingLevel,
				};
			},
		});
	}

	pi.registerCommand("tier", {
		description: "Show or set the physical model behind tier/big, tier/middle, tier/small",
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			const config = readConfig();
			const parts = args.trim().split(/\s+/).filter(Boolean);
			if (parts.length === 0) {
				const lines = TIERS.map((t) => `  ${t}: ${formatTarget(config[t])}`);
				if (!ctx.hasUI) {
					ctx.ui.notify(`Tier models (${CONFIG_PATH})\n${lines.join("\n")}`, "info");
					return;
				}
				const options = TIERS.map((t) => `${t} → ${formatTarget(config[t])}`);
				const picked = await ctx.ui.select("Tier models — select a tier to change", options);
				const tier = picked ? TIERS[options.indexOf(picked)] : undefined;
				if (!tier) return;

				const target = config[tier];
				const current = target ? ctx.modelRegistry.find(target.provider, target.model) : undefined;
				const baseRuntime = (ctx.modelRegistry as unknown as { runtime: Record<string, unknown> }).runtime;
				// pi's own model picker, minus the virtual tier models themselves.
				const realRuntime = new Proxy(baseRuntime, {
					get(obj, prop) {
						if (prop === "getAvailableSnapshot") {
							return () =>
								(obj.getAvailableSnapshot as () => { provider: string }[])()
									.filter((m) => m.provider !== PROVIDER);
						}
						const value = obj[prop as string];
						return typeof value === "function" ? value.bind(obj) : value;
					},
				});
				const chosen = await ctx.ui.custom<{ provider: string; id: string } | undefined>((tui, _theme, _kb, done) =>
					new ModelSelectorComponent(
						tui,
						current as never,
						realRuntime as never,
						[],
						(model) => done(model as { provider: string; id: string }),
						() => done(undefined),
					),
				);
				if (!chosen) return;
				const chosenModel = ctx.modelRegistry.find(chosen.provider, chosen.id);
				const supported: readonly Level[] = chosenModel
					? (getSupportedThinkingLevels(chosenModel) as Level[])
					: LEVELS;
				const levelChoices: { label: string; value?: Level }[] = [
					{ label: `follow selection level${target?.thinkingLevel ? "" : " ✓"}`, value: undefined },
					...supported.map((l) => ({ label: l + (target?.thinkingLevel === l ? " ✓" : ""), value: l })),
				];
				const levelPicked = await ctx.ui.select(
					`Thinking level for tier/${tier} (${chosen.provider}/${chosen.id})`,
					levelChoices.map((c) => c.label),
				);
				if (!levelPicked) return;
				const level = levelChoices.find((c) => c.label === levelPicked)?.value;
				writeConfig({
					...config,
					[tier]: {
						provider: chosen.provider,
						model: chosen.id,
						...(level ? { thinkingLevel: level } : {}),
					},
				});
				ctx.ui.notify(
					`tier/${tier} → ${chosen.provider}/${chosen.id}${level ? ":" + level : " (thinking follows selection)"} (saved to ${CONFIG_PATH})`,
					"info",
				);
				return;
			}
			if (parts[0] === "reset") {
				writeConfig(EMPTY_CONFIG);
				ctx.ui.notify("Tier models reset; all tiers are unset.", "info");
				return;
			}
			const tier = parts[0];
			if (!isTier(tier)) {
				ctx.ui.notify(`Unknown tier "${tier}". Use one of: ${TIERS.join(", ")}`, "warning");
				return;
			}
			const spec = parts[1];
			if (!spec) {
				ctx.ui.notify(`Usage: /tier ${tier} <provider>/<model>[:<thinkingLevel>]`, "info");
				return;
			}
			const match = /^([^/:]+)\/([^:]+)(?::([a-z]+))?$/.exec(spec);
			if (!match) {
				ctx.ui.notify(`Expected <provider>/<model>[:<thinkingLevel>], got "${spec}"`, "warning");
				return;
			}
			const [, provider, model, level] = match;
			if (level && !isLevel(level)) {
				ctx.ui.notify(`Invalid thinking level "${level}". Use one of: ${LEVELS.join(", ")}`, "warning");
				return;
			}
			const specModel = ctx.modelRegistry.find(provider, model);
			if (level && specModel) {
				const supported = getSupportedThinkingLevels(specModel) as Level[];
				if (!supported.includes(level as Level)) {
					ctx.ui.notify(
						`${provider}/${model} supports thinking levels: ${supported.join(", ")} (got "${level}")`,
						"warning",
					);
					return;
				}
			}
			writeConfig({ ...config, [tier]: { provider, model, ...(level ? { thinkingLevel: level } : {}) } });
			ctx.ui.notify(`tier/${tier} → ${provider}/${model}${level ? ":" + level : ""} (saved to ${CONFIG_PATH})`, "info");
		},
	});
}
