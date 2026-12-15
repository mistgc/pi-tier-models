import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

const selectorState = vi.hoisted(() => ({
	next: undefined as { provider: string; id: string } | undefined,
	runtimes: [] as { getAvailableSnapshot: () => { provider: string }[] }[],
}));

// Replace the terminal UI component with a deterministic stand-in. Everything else in
// the extension (including getSupportedThinkingLevels from pi-ai) runs for real.
vi.mock("@earendil-works/pi-coding-agent", () => {
	class ModelSelectorComponent {
		constructor(
			_tui: unknown,
			_current: unknown,
			runtime: { getAvailableSnapshot: () => { provider: string }[] },
			_scoped: unknown,
			onSelect: (model: { provider: string; id: string } | undefined) => void,
			_onCancel: () => void,
		) {
			selectorState.runtimes.push(runtime);
			onSelect(selectorState.next);
		}
	}
	return { ModelSelectorComponent };
});

interface TestModel {
	provider: string;
	id: string;
	name: string;
	api: string;
	reasoning: boolean;
	thinkingLevelMap?: Record<string, string | null>;
}

interface VirtualModel {
	provider: string;
	id: string;
	name: string;
	thinkingLevels?: readonly string[];
	route: (
		request: { thinkingLevel: string },
		ctx: ExtensionCommandContext,
	) => { model: TestModel; thinkingLevel: string } | Promise<{ model: TestModel; thinkingLevel: string }>;
}

interface TierCommand {
	description: string;
	handler: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
}

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

let homeDir: string;
let originalHome: string | undefined;
let originalUserProfile: string | undefined;

beforeEach(() => {
	homeDir = mkdtempSync(join(tmpdir(), "pi-tier-models-"));
	originalHome = process.env.HOME;
	originalUserProfile = process.env.USERPROFILE;
	process.env.HOME = homeDir;
	process.env.USERPROFILE = homeDir;
	selectorState.next = undefined;
	selectorState.runtimes = [];
	vi.resetModules();
});

afterEach(() => {
	if (originalHome === undefined) delete process.env.HOME;
	else process.env.HOME = originalHome;
	if (originalUserProfile === undefined) delete process.env.USERPROFILE;
	else process.env.USERPROFILE = originalUserProfile;
	rmSync(homeDir, { recursive: true, force: true });
});

function configPath(): string {
	return join(homeDir, ".pi", "agent", "tier-models.json");
}

function writeTierConfig(config: unknown): void {
	mkdirSync(join(homeDir, ".pi", "agent"), { recursive: true });
	writeFileSync(configPath(), JSON.stringify(config, null, 2) + "\n", "utf8");
}

function readTierConfig(): unknown {
	return JSON.parse(readFileSync(configPath(), "utf8"));
}

function makeModel(
	provider: string,
	id: string,
	options: { reasoning?: boolean; api?: string; thinkingLevelMap?: Record<string, string | null> } = {},
): TestModel {
	return {
		provider,
		id,
		name: `${provider}/${id}`,
		api: options.api ?? "openai-responses",
		reasoning: options.reasoning ?? true,
		...(options.thinkingLevelMap ? { thinkingLevelMap: options.thinkingLevelMap } : {}),
	};
}

function createRegistry(
	models: TestModel[],
	authedProviders: Iterable<string> = models.map((m) => m.provider),
) {
	const authed = new Set(authedProviders);
	return {
		runtime: {
			marker: "fake-runtime",
			getAvailableSnapshot: () => [
				{ provider: "tier", id: "big" },
				{ provider: "tier", id: "middle" },
				{ provider: "tier", id: "small" },
				...models,
			],
		},
		find: (provider: string, id: string) => models.find((m) => m.provider === provider && m.id === id),
		hasConfiguredAuth: (model: TestModel) => authed.has(model.provider),
	};
}

function createUi(selectAnswers: (string | undefined)[] = []) {
	const selects: { title: string; options: string[] }[] = [];
	const notifications: { message: string; level?: string }[] = [];
	const answers = [...selectAnswers];
	const ui = {
		select: vi.fn(async (title: string, options: string[]) => {
			selects.push({ title, options });
			return answers.shift();
		}),
		custom: vi.fn(async (factory: (...args: unknown[]) => unknown) => {
			return await new Promise((resolve) => {
				const done = (value: unknown) => resolve(value);
				factory({}, undefined, undefined, done);
			});
		}),
		notify: vi.fn((message: string, level?: string) => {
			notifications.push({ message, level });
		}),
	};
	return { ui, selects, notifications };
}

function createContext(
	registry: ReturnType<typeof createRegistry>,
	ui: ReturnType<typeof createUi>["ui"],
	hasUI = true,
): ExtensionCommandContext {
	return { hasUI, ui, modelRegistry: registry } as unknown as ExtensionCommandContext;
}

async function loadExtension(options: { withConfig?: unknown } = {}) {
	if (options.withConfig !== undefined) writeTierConfig(options.withConfig);
	const mod = await import("../extensions/tier-models.js");
	const virtualModels: VirtualModel[] = [];
	const commands = new Map<string, TierCommand>();
	const pi = {
		registerVirtualModel: (definition: VirtualModel) => virtualModels.push(definition),
		registerCommand: (name: string, command: TierCommand) => commands.set(name, command),
	};
	mod.default(pi as unknown as ExtensionAPI);
	const command = commands.get("tier");
	if (!command) throw new Error("tier command was not registered");
	const tiers = new Map(virtualModels.map((model) => [model.id, model]));
	return { virtualModels, command, tiers };
}

function routeRequest(thinkingLevel: string) {
	return { thinkingLevel } as Parameters<VirtualModel["route"]>[0];
}

describe("tier-models registration", () => {
	it("registers exactly tier/big, tier/middle, tier/small and starts with an empty config", async () => {
		const { virtualModels } = await loadExtension();

		expect(virtualModels.map((m) => `${m.provider}/${m.id}`)).toEqual([
			"tier/big",
			"tier/middle",
			"tier/small",
		]);
		for (const model of virtualModels) {
			expect(model.name).toBe(`Tier ${model.id}`);
			expect(model.thinkingLevels).toEqual([...LEVELS]);
		}

		expect(existsSync(configPath())).toBe(true);
		expect(readTierConfig()).toEqual({});
	});

	it("keeps an existing config on load", async () => {
		const existing = { big: { provider: "p", model: "m" } };
		await loadExtension({ withConfig: existing });
		expect(readTierConfig()).toEqual(existing);
	});
});

describe("tier routing", () => {
	it("routes to the configured physical model and thinking level", async () => {
		const big = makeModel("openai-codex", "gpt-6.3-astra");
		const middle = makeModel("opencode-go", "glm-5.4");
		const registry = createRegistry([big, middle]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: {
				big: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
				middle: { provider: "opencode-go", model: "glm-5.4" },
			},
		});

		const bigRoute = await tiers.get("big")!.route(routeRequest("low"), ctx);
		expect(bigRoute.model).toBe(big);
		expect(bigRoute.thinkingLevel).toBe("high");

		const middleRoute = await tiers.get("middle")!.route(routeRequest("low"), ctx);
		expect(middleRoute.model).toBe(middle);
		expect(middleRoute.thinkingLevel).toBe("low");
	});

	it("throws a friendly error when the tier is not configured", async () => {
		const registry = createRegistry([]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension();

		await expect(async () => tiers.get("small")!.route(routeRequest("medium"), ctx)).rejects.toThrow(
			/tier\/small is not configured.*\/tier small <provider>\/<model>/,
		);
	});

	it("throws a friendly error for unknown or virtual targets", async () => {
		const virtualTarget = makeModel("tier", "big", { api: "pi-virtual" });
		const registry = createRegistry([virtualTarget]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: {
				big: { provider: "ghost", model: "missing" },
				middle: { provider: "tier", model: "big" },
			},
		});

		await expect(async () => tiers.get("big")!.route(routeRequest("medium"), ctx)).rejects.toThrow(
			/tier\/big points at ghost\/missing, which is not an available physical model/,
		);
		await expect(async () => tiers.get("middle")!.route(routeRequest("medium"), ctx)).rejects.toThrow(
			/tier\/middle points at tier\/big, which is not an available physical model/,
		);
	});

	it("throws a friendly error when the target provider has no credentials", async () => {
		const model = makeModel("openai-codex", "gpt-6.3-astra");
		const registry = createRegistry([model], []);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: { big: { provider: "openai-codex", model: "gpt-6.3-astra" } },
		});

		await expect(async () => tiers.get("big")!.route(routeRequest("medium"), ctx)).rejects.toThrow(
			/no credentials.*\/login/i,
		);
	});
});

describe("tier command", () => {
	it("writes config from the direct /tier <tier> <provider>/<model>[:<level>] form", async () => {
		const model = makeModel("openai-codex", "gpt-6.3-astra");
		const registry = createRegistry([model]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command } = await loadExtension();

		await command.handler("big openai-codex/gpt-6.3-astra:high", ctx);

		expect(readTierConfig()).toEqual({
			big: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
		});
		expect(notifications[0]?.message).toContain("tier/big → openai-codex/gpt-6.3-astra:high");
	});

	it("rejects a direct thinking level the known model does not support", async () => {
		const model = makeModel("opencode-go", "glm-5.4", { reasoning: true });
		const registry = createRegistry([model]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command } = await loadExtension();

		await command.handler("middle opencode-go/glm-5.4:xhigh", ctx);

		expect(readTierConfig()).toEqual({});
		expect(notifications[0]?.level).toBe("warning");
		expect(notifications[0]?.message).toContain("supports thinking levels");
	});

	it("resets all tiers to an empty config", async () => {
		const registry = createRegistry([]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command } = await loadExtension({
			withConfig: { big: { provider: "p", model: "m" } },
		});

		await command.handler("reset", ctx);

		expect(readTierConfig()).toEqual({});
		expect(notifications[0]?.message).toMatch(/reset/i);
	});

	it("lists tiers without UI", async () => {
		const registry = createRegistry([]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command } = await loadExtension({
			withConfig: { big: { provider: "p", model: "m", thinkingLevel: "high" } },
		});

		await command.handler("", ctx);

		expect(notifications[0]?.message).toContain("big: p/m:high");
		expect(notifications[0]?.message).toContain("middle: (not set)");
	});

	it("offers thinking-level options matching the chosen model's supported levels", async () => {
		const chosen = makeModel("openai-codex", "gpt-6.3-astra", {
			reasoning: true,
			thinkingLevelMap: { xhigh: null, max: "max" },
		});
		const registry = createRegistry([chosen]);
		const { ui, selects, notifications } = createUi(["big → (not set)", "medium"]);
		selectorState.next = { provider: chosen.provider, id: chosen.id };
		const ctx = createContext(registry, ui, true);
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(selects[0]?.options).toEqual([
			"big → (not set)",
			"middle → (not set)",
			"small → (not set)",
		]);
		const expectedLevels = getSupportedThinkingLevels(chosen as unknown as Model<Api>);
		expect(expectedLevels).toEqual(["off", "minimal", "low", "medium", "high", "max"]);
		expect(selects[1]?.title).toBe(
			"Thinking level for tier/big (openai-codex/gpt-6.3-astra)",
		);
		expect(selects[1]?.options).toEqual([
			"follow selection level ✓",
			...expectedLevels.map((level) => level),
		]);

		// The selector receives a runtime whose model snapshot excludes virtual tier models.
		const runtime = selectorState.runtimes[0]!;
		expect(runtime.getAvailableSnapshot().some((m) => m.provider === "tier")).toBe(false);
		expect(runtime.getAvailableSnapshot().some((m) => m.provider === "openai-codex")).toBe(true);

		expect(readTierConfig()).toEqual({
			big: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "medium" },
		});
		expect(notifications[0]?.message).toContain("tier/big → openai-codex/gpt-6.3-astra:medium");
	});

	it("limits interactive options to off for a non-reasoning model and supports follow selection level", async () => {
		const chosen = makeModel("opencode-go", "plain-model", { reasoning: false });
		const registry = createRegistry([chosen]);
		const { ui, selects } = createUi(["small → (not set)", "follow selection level ✓"]);
		selectorState.next = { provider: chosen.provider, id: chosen.id };
		const ctx = createContext(registry, ui, true);
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(getSupportedThinkingLevels(chosen as unknown as Model<Api>)).toEqual(["off"]);
		expect(selects[1]?.options).toEqual(["follow selection level ✓", "off"]);
		expect(readTierConfig()).toEqual({
			small: { provider: "opencode-go", model: "plain-model" },
		});
	});
});
