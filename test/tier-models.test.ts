import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

const selectorState = vi.hoisted(() => ({
	next: undefined as { provider: string; id: string } | undefined,
	queue: [] as ({ provider: string; id: string } | undefined)[],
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
			onSelect(selectorState.queue.length ? selectorState.queue.shift() : selectorState.next);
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
	selectorState.queue = [];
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
				{ provider: "tier", id: "maximus" },
				{ provider: "tier", id: "medius" },
				{ provider: "tier", id: "minimus" },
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
	model?: TestModel,
): ExtensionCommandContext {
	return { hasUI, ui, modelRegistry: registry, ...(model ? { model } : {}) } as unknown as ExtensionCommandContext;
}

async function loadExtension(options: { withConfig?: unknown } = {}) {
	if (options.withConfig !== undefined) writeTierConfig(options.withConfig);
	const mod = await import("../extensions/tier-models.js");
	const virtualModels: VirtualModel[] = [];
	const tiers = new Map<string, VirtualModel>();
	const commands = new Map<string, TierCommand>();
	const handlers = new Map<string, ((event: Record<string, unknown>, ctx: ExtensionCommandContext) => unknown)[]>();
	let thinkingLevel = "medium";
	const setThinkingLevel = vi.fn((level: string) => {
		thinkingLevel = level;
	});
	const pi = {
		registerVirtualModel: (definition: VirtualModel) => {
			const index = virtualModels.findIndex((m) => m.provider === definition.provider && m.id === definition.id);
			if (index >= 0) virtualModels[index] = definition;
			else virtualModels.push(definition);
			tiers.set(definition.id, definition);
		},
		registerCommand: (name: string, command: TierCommand) => commands.set(name, command),
		on: (event: string, handler: (event: Record<string, unknown>, ctx: ExtensionCommandContext) => unknown) => {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		},
		getThinkingLevel: () => thinkingLevel,
		setThinkingLevel,
	};
	mod.default(pi as unknown as ExtensionAPI);
	const command = commands.get("tier");
	if (!command) throw new Error("tier command was not registered");
	const emit = async (event: string, payload: Record<string, unknown>, ctx: ExtensionCommandContext) => {
		for (const handler of handlers.get(event) ?? []) await handler(payload, ctx);
	};
	return { virtualModels, command, tiers, emit, setThinkingLevel, getThinkingLevel: () => thinkingLevel };
}

function routeRequest(thinkingLevel: string) {
	return { thinkingLevel } as Parameters<VirtualModel["route"]>[0];
}

describe("tier-models registration", () => {
	it("registers exactly tier/maximus, tier/medius, tier/minimus and starts with an empty config", async () => {
		const { virtualModels } = await loadExtension();

		expect(virtualModels.map((m) => `${m.provider}/${m.id}`)).toEqual([
			"tier/maximus",
			"tier/medius",
			"tier/minimus",
		]);
		for (const model of virtualModels) {
			expect(model.name).toBe(`Tier ${model.id}`);
			expect(model.thinkingLevels).toEqual([...LEVELS]);
		}

		expect(existsSync(configPath())).toBe(true);
		expect(readTierConfig()).toEqual({});
	});

	it("keeps an existing config on load", async () => {
		const existing = { maximus: { provider: "p", model: "m" } };
		await loadExtension({ withConfig: existing });
		expect(readTierConfig()).toEqual(existing);
	});

	it("ignores legacy-keyed config entries", async () => {
		const legacy = { big: { provider: "p", model: "m" } };
		const registry = createRegistry([]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({ withConfig: legacy });

		expect(readTierConfig()).toEqual(legacy);
		await expect(async () => tiers.get("maximus")!.route(routeRequest("medium"), ctx)).rejects.toThrow(
			/tier\/maximus is not configured/,
		);
	});
});

describe("tier routing", () => {
	it("routes to the configured physical model using the request thinking level", async () => {
		const maximus = makeModel("openai-codex", "gpt-6.3-astra");
		const medius = makeModel("opencode-go", "glm-5.4");
		const registry = createRegistry([maximus, medius]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
				medius: { provider: "opencode-go", model: "glm-5.4" },
			},
		});

		const maximusRoute = await tiers.get("maximus")!.route(routeRequest("low"), ctx);
		expect(maximusRoute.model).toBe(maximus);
		expect(maximusRoute.thinkingLevel).toBe("low");

		const mediusRoute = await tiers.get("medius")!.route(routeRequest("xhigh"), ctx);
		expect(mediusRoute.model).toBe(medius);
		expect(mediusRoute.thinkingLevel).toBe("xhigh");
	});

	it("writes {} on a fresh HOME and routes no tier until configured", async () => {
		const registry = createRegistry([]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension();

		expect(readTierConfig()).toEqual({});
		for (const tier of ["maximus", "medius", "minimus"]) {
			await expect(async () => tiers.get(tier)!.route(routeRequest("medium"), ctx)).rejects.toThrow(
				new RegExp(`tier/${tier} is not configured.*/tier ${tier} <provider>/<model>`),
			);
		}
	});

	it("throws a friendly error for unknown or virtual targets", async () => {
		const virtualTarget = makeModel("tier", "maximus", { api: "pi-virtual" });
		const registry = createRegistry([virtualTarget]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "ghost", model: "missing" },
				medius: { provider: "tier", model: "maximus" },
			},
		});

		await expect(async () => tiers.get("maximus")!.route(routeRequest("medium"), ctx)).rejects.toThrow(
			/tier\/maximus points at ghost\/missing, which is not an available physical model/,
		);
		await expect(async () => tiers.get("medius")!.route(routeRequest("medium"), ctx)).rejects.toThrow(
			/tier\/medius points at tier\/maximus, which is not an available physical model/,
		);
	});

	it("throws a friendly error when the target provider has no credentials", async () => {
		const model = makeModel("openai-codex", "gpt-6.3-astra");
		const registry = createRegistry([model], []);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: { maximus: { provider: "openai-codex", model: "gpt-6.3-astra" } },
		});

		await expect(async () => tiers.get("maximus")!.route(routeRequest("medium"), ctx)).rejects.toThrow(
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

		await command.handler("maximus openai-codex/gpt-6.3-astra:high", ctx);

		expect(readTierConfig()).toEqual({
			maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
		});
		expect(notifications[0]?.message).toContain("tier/maximus → openai-codex/gpt-6.3-astra:high");
	});

	it("rejects legacy tier names with the invalid-tier message", async () => {
		const registry = createRegistry([]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command } = await loadExtension();

		for (const legacy of ["big", "middle", "small"]) {
			await command.handler(`${legacy} p/m`, ctx);
		}

		expect(notifications.map((n) => [n.level, n.message])).toEqual([
			["warning", 'Unknown tier "big". Use one of: maximus, medius, minimus'],
			["warning", 'Unknown tier "middle". Use one of: maximus, medius, minimus'],
			["warning", 'Unknown tier "small". Use one of: maximus, medius, minimus'],
		]);
		expect(readTierConfig()).toEqual({});
	});

	it("lists valid tier names for an unknown tier", async () => {
		const registry = createRegistry([]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command } = await loadExtension();

		await command.handler("huge p/m", ctx);

		expect(notifications[0]?.level).toBe("warning");
		expect(notifications[0]?.message).toBe(
			'Unknown tier "huge". Use one of: maximus, medius, minimus',
		);
	});

	it("rejects a direct thinking level the known model does not support", async () => {
		const model = makeModel("opencode-go", "glm-5.4", { reasoning: true });
		const registry = createRegistry([model]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command } = await loadExtension();

		await command.handler("medius opencode-go/glm-5.4:xhigh", ctx);

		expect(readTierConfig()).toEqual({});
		expect(notifications[0]?.level).toBe("warning");
		expect(notifications[0]?.message).toContain("supports thinking levels");
	});

	it("resets all tiers to an empty config", async () => {
		const registry = createRegistry([]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command } = await loadExtension({
			withConfig: { maximus: { provider: "p", model: "m" } },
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
			withConfig: { maximus: { provider: "p", model: "m", thinkingLevel: "high" } },
		});

		await command.handler("", ctx);

		expect(notifications[0]?.message).toContain("maximus: p/m:high");
		expect(notifications[0]?.message).toContain("medius: (not set)");
		expect(notifications[0]?.message).toContain("minimus: (not set)");
	});

	it("offers thinking-level options matching the chosen model's supported levels", async () => {
		const chosen = makeModel("openai-codex", "gpt-6.3-astra", {
			reasoning: true,
			thinkingLevelMap: { xhigh: null, max: "max" },
		});
		const registry = createRegistry([chosen]);
		const { ui, selects, notifications } = createUi(["maximus → (not set)", "medium"]);
		selectorState.next = { provider: chosen.provider, id: chosen.id };
		const ctx = createContext(registry, ui, true);
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(selects[0]?.options).toEqual([
			"maximus → (not set)",
			"medius → (not set)",
			"minimus → (not set)",
		]);
		const expectedLevels = getSupportedThinkingLevels(chosen as unknown as Model<Api>);
		expect(expectedLevels).toEqual(["off", "minimal", "low", "medium", "high", "max"]);
		expect(selects[1]?.title).toBe(
			"Thinking level for tier/maximus (openai-codex/gpt-6.3-astra)",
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
			maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "medium" },
		});
		expect(notifications[0]?.message).toContain("tier/maximus → openai-codex/gpt-6.3-astra:medium");
	});

	it("limits interactive options to off for a non-reasoning model and supports follow selection level", async () => {
		const chosen = makeModel("opencode-go", "plain-model", { reasoning: false });
		const registry = createRegistry([chosen]);
		const { ui, selects } = createUi(["minimus → (not set)", "follow selection level ✓"]);
		selectorState.next = { provider: chosen.provider, id: chosen.id };
		const ctx = createContext(registry, ui, true);
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(getSupportedThinkingLevels(chosen as unknown as Model<Api>)).toEqual(["off"]);
		expect(selects[1]?.options).toEqual(["follow selection level ✓", "off"]);
		expect(readTierConfig()).toEqual({
			minimus: { provider: "opencode-go", model: "plain-model" },
		});
	});

	it("saves once after choosing tier, model, and thinking level, then returns to the tier page", async () => {
		const chosen = makeModel("openai-codex", "gpt-6.3-astra");
		const registry = createRegistry([chosen]);
		const { ui, selects, notifications } = createUi([
			"maximus → (not set)",
			"high",
			undefined,
		]);
		selectorState.next = { provider: chosen.provider, id: chosen.id };
		const ctx = createContext(registry, ui, true);
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(selects.map((select) => select.title)).toEqual([
			"Tier models — select a tier to change",
			"Thinking level for tier/maximus (openai-codex/gpt-6.3-astra)",
			"Tier models — select a tier to change",
		]);
		expect(ui.custom).toHaveBeenCalledTimes(1);
		expect(notifications).toHaveLength(1);
		expect(readTierConfig()).toEqual({
			maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
		});
	});

	it("updates the tier page and preserves earlier edits when editing two tiers in one session", async () => {
		const chosen = makeModel("openai-codex", "gpt-6.3-astra");
		const registry = createRegistry([chosen]);
		const { ui, selects, notifications } = createUi([
			"maximus → (not set)",
			"high",
			"medius → (not set)",
			"low",
			undefined,
		]);
		selectorState.queue = [
			{ provider: chosen.provider, id: chosen.id },
			{ provider: chosen.provider, id: chosen.id },
		];
		const ctx = createContext(registry, ui, true);
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(selects[2]?.options).toEqual([
			"maximus → openai-codex/gpt-6.3-astra:high",
			"medius → (not set)",
			"minimus → (not set)",
		]);
		expect(selects[4]?.options).toEqual([
			"maximus → openai-codex/gpt-6.3-astra:high",
			"medius → openai-codex/gpt-6.3-astra:low",
			"minimus → (not set)",
		]);
		expect(ui.custom).toHaveBeenCalledTimes(2);
		expect(notifications).toHaveLength(2);
		expect(readTierConfig()).toEqual({
			maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
			medius: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "low" },
		});
	});

	it("re-opens the tier page when Esc is pressed on the model page", async () => {
		const chosen = makeModel("openai-codex", "gpt-6.3-astra");
		const registry = createRegistry([chosen]);
		const { ui, selects, notifications } = createUi([
			"maximus → (not set)",
			"minimus → (not set)",
			"high",
			undefined,
		]);
		selectorState.queue = [undefined, { provider: chosen.provider, id: chosen.id }];
		const ctx = createContext(registry, ui, true);
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(selects.map((select) => select.title)).toEqual([
			"Tier models — select a tier to change",
			"Tier models — select a tier to change",
			"Thinking level for tier/minimus (openai-codex/gpt-6.3-astra)",
			"Tier models — select a tier to change",
		]);
		expect(ui.custom).toHaveBeenCalledTimes(2);
		expect(notifications).toHaveLength(1);
		expect(readTierConfig()).toEqual({
			minimus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
		});
	});

	it("re-opens the model page when Esc is pressed on the thinking page", async () => {
		const chosen = makeModel("openai-codex", "gpt-6.3-astra");
		const registry = createRegistry([chosen]);
		const { ui, selects, notifications } = createUi([
			"maximus → (not set)",
			undefined,
			"high",
			undefined,
		]);
		selectorState.next = { provider: chosen.provider, id: chosen.id };
		const ctx = createContext(registry, ui, true);
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(selects.map((select) => select.title)).toEqual([
			"Tier models — select a tier to change",
			"Thinking level for tier/maximus (openai-codex/gpt-6.3-astra)",
			"Thinking level for tier/maximus (openai-codex/gpt-6.3-astra)",
			"Tier models — select a tier to change",
		]);
		expect(ui.custom).toHaveBeenCalledTimes(2);
		expect(notifications).toHaveLength(1);
		expect(readTierConfig()).toEqual({
			maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
		});
	});

	it("ends the flow without saving when Esc is pressed on the tier page", async () => {
		const registry = createRegistry([]);
		const { ui, selects, notifications } = createUi([undefined]);
		const ctx = createContext(registry, ui, true);
		const { command } = await loadExtension({
			withConfig: { medius: { provider: "p", model: "m" } },
		});

		await command.handler("", ctx);

		expect(selects).toHaveLength(1);
		expect(ui.custom).not.toHaveBeenCalled();
		expect(notifications).toHaveLength(0);
		expect(readTierConfig()).toEqual({ medius: { provider: "p", model: "m" } });
	});

	it("ignores a duplicate invocation while the interactive editor is open", async () => {
		const chosen = makeModel("openai-codex", "gpt-6.3-astra");
		const registry = createRegistry([chosen]);
		const selects: string[] = [];
		const answers = ["high"];
		let releaseTier: (value: string | undefined) => void = () => {};
		const tierSelection = new Promise<string | undefined>((resolve) => {
			releaseTier = resolve;
		});
		const ui = {
			select: vi.fn(async (title: string) => {
				selects.push(title);
				return selects.length === 1 ? tierSelection : answers.shift();
			}),
			custom: vi.fn(async (factory: (...args: unknown[]) => unknown) => {
				return await new Promise((resolve) => {
					const done = (value: unknown) => resolve(value);
					factory({}, undefined, undefined, done);
				});
			}),
			notify: vi.fn(),
		};
		selectorState.next = { provider: chosen.provider, id: chosen.id };
		const ctx = createContext(registry, ui, true);
		const { command } = await loadExtension();

		const first = command.handler("", ctx);
		const duplicate = command.handler("", ctx);
		releaseTier("maximus → (not set)");
		await Promise.all([first, duplicate]);

		expect(selects).toEqual([
			"Tier models — select a tier to change",
			"Thinking level for tier/maximus (openai-codex/gpt-6.3-astra)",
			"Tier models — select a tier to change",
		]);
		expect(ui.custom).toHaveBeenCalledTimes(1);
	});
});

describe("session thinking level", () => {
	it("routes with the request thinking level instead of a fixed config thinkingLevel", async () => {
		const model = makeModel("openai-codex", "gpt-6.3-astra");
		const registry = createRegistry([model]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
			},
		});

		const route = await tiers.get("maximus")!.route(routeRequest("minimal"), ctx);
		expect(route.thinkingLevel).toBe("minimal");
		expect(readTierConfig()).toEqual({
			maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
		});
	});

	it("applies a configured tier default when the tier model is selected", async () => {
		const physical = makeModel("openai-codex", "gpt-6.3-astra");
		const tierModel = makeModel("tier", "maximus", { api: "pi-virtual" });
		const registry = createRegistry([physical]);
		const ctx = createContext(registry, createUi().ui, true, tierModel);
		const { emit, setThinkingLevel } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
			},
		});

		await emit(
			"model_select",
			{ type: "model_select", model: tierModel, previousModel: physical, source: "set" },
			ctx,
		);

		expect(setThinkingLevel).toHaveBeenCalledTimes(1);
		expect(setThinkingLevel).toHaveBeenCalledWith("high");
	});

	it("leaves the session thinking level unchanged when the tier follows selection level", async () => {
		const physical = makeModel("openai-codex", "gpt-6.3-astra");
		const tierModel = makeModel("tier", "medius", { api: "pi-virtual" });
		const registry = createRegistry([physical]);
		const ctx = createContext(registry, createUi().ui, true, tierModel);
		const { emit, setThinkingLevel, getThinkingLevel } = await loadExtension({
			withConfig: { medius: { provider: "openai-codex", model: "gpt-6.3-astra" } },
		});

		await emit(
			"model_select",
			{ type: "model_select", model: tierModel, previousModel: physical, source: "set" },
			ctx,
		);

		expect(setThinkingLevel).not.toHaveBeenCalled();
		expect(getThinkingLevel()).toBe("medium");
	});

	it("keeps a /thinking change session-only without rewriting tier-models.json", async () => {
		const physical = makeModel("openai-codex", "gpt-6.3-astra");
		const tierModel = makeModel("tier", "maximus", { api: "pi-virtual" });
		const registry = createRegistry([physical]);
		const ctx = createContext(registry, createUi().ui, true, tierModel);
		const { emit, setThinkingLevel, tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
			},
		});
		await emit(
			"model_select",
			{ type: "model_select", model: tierModel, previousModel: undefined, source: "set" },
			ctx,
		);
		const before = readFileSync(configPath(), "utf8");

		// Built-in /thinking changes the session level only.
		setThinkingLevel("low");
		await emit(
			"thinking_level_select",
			{ type: "thinking_level_select", level: "low", previousLevel: "high" },
			ctx,
		);

		expect(readFileSync(configPath(), "utf8")).toBe(before);
		expect(readTierConfig()).toEqual({
			maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
		});
		const route = await tiers.get("maximus")!.route(routeRequest("low"), ctx);
		expect(route.thinkingLevel).toBe("low");
	});

	it("applies the configured level on startup/new but not on resume/fork/reload", async () => {
		const physical = makeModel("openai-codex", "gpt-6.3-astra");
		const tierModel = makeModel("tier", "maximus", { api: "pi-virtual" });
		const registry = createRegistry([physical]);
		const ctx = createContext(registry, createUi().ui, true, tierModel);
		const { emit, setThinkingLevel } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
			},
		});

		for (const reason of ["resume", "fork", "reload"]) {
			await emit("session_start", { type: "session_start", reason }, ctx);
		}
		expect(setThinkingLevel).not.toHaveBeenCalled();

		for (const reason of ["startup", "new"]) {
			await emit("session_start", { type: "session_start", reason }, ctx);
		}
		expect(setThinkingLevel).toHaveBeenCalledTimes(2);
		expect(setThinkingLevel).toHaveBeenNthCalledWith(1, "high");
		expect(setThinkingLevel).toHaveBeenNthCalledWith(2, "high");
	});

	it("reflects physical model thinking-level support on session_start and /tier saves", async () => {
		const limited = makeModel("openai-codex", "gpt-6.3-astra", {
			reasoning: true,
			thinkingLevelMap: { xhigh: null, max: "max" },
		});
		const plain = makeModel("opencode-go", "plain-model", { reasoning: false });
		const registry = createRegistry([limited, plain]);
		const { ui } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command, emit, tiers, virtualModels } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
				medius: { provider: "ghost", model: "missing" },
			},
		});
		expect(virtualModels.every((model) => model.thinkingLevels?.join(",") === [...LEVELS].join(","))).toBe(true);

		await emit("session_start", { type: "session_start", reason: "startup" }, ctx);

		const expectedLevels = getSupportedThinkingLevels(limited as unknown as Model<Api>);
		expect(expectedLevels).toEqual(["off", "minimal", "low", "medium", "high", "max"]);
		expect(tiers.get("maximus")!.thinkingLevels).toEqual(expectedLevels);
		expect(tiers.get("medius")!.thinkingLevels).toEqual([...LEVELS]);
		expect(tiers.get("minimus")!.thinkingLevels).toEqual([...LEVELS]);

		await command.handler("maximus opencode-go/plain-model", ctx);
		expect(tiers.get("maximus")!.thinkingLevels).toEqual(["off"]);
	});
});

