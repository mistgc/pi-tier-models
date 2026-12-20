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

const thinkingState = vi.hoisted(() => ({
	override: undefined as ((model: { provider: string; id: string }) => readonly string[] | undefined) | undefined,
}));

// Allow one test at a time to describe model-specific thinking level names that
// Pi's current canonical metadata types do not enumerate. By default the real
// getSupportedThinkingLevels runs unchanged.
vi.mock("@earendil-works/pi-ai", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@earendil-works/pi-ai")>();
	return {
		...actual,
		getSupportedThinkingLevels: (model: Parameters<typeof actual.getSupportedThinkingLevels>[0]) =>
			thinkingState.override?.(model) ?? actual.getSupportedThinkingLevels(model),
	};
});

// Replace the terminal UI component with a deterministic stand-in. Everything else in
// the extension (including getSupportedThinkingLevels from pi-ai) runs for real unless
// a test installs thinkingState.override.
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
	type?: "chat" | "classifier";
	reasoning?: boolean;
	thinkingLevelMap?: Record<string, string | null>;
	input?: ("text" | "image")[];
	contextWindow?: number;
}

interface VirtualModel {
	provider: string;
	id: string;
	name: string;
	thinkingLevels?: readonly string[];
	route: (
		request: { thinkingLevel: string; [key: string]: unknown },
		ctx: ExtensionCommandContext,
	) =>
		| { model: TestModel; thinkingLevel: string; state?: unknown }
		| Promise<{ model: TestModel; thinkingLevel: string; state?: unknown }>;
}

interface TierCommand {
	description: string;
	handler: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
}

interface TierProvider {
	id: string;
	getModels: () => TestModel[];
	getAllModels: () => TestModel[];
	filterAllModels?: (models: TestModel[], credential?: unknown) => TestModel[];
	classify: (model: TestModel, context: unknown, options?: Record<string, unknown>) => Promise<Record<string, unknown>>;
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
	thinkingState.override = undefined;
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

function makeClassifier(
	provider: string,
	id: string,
	options: { api?: string; input?: ("text" | "image")[] } = {},
): TestModel {
	return {
		provider,
		id,
		name: `${provider}/${id}`,
		api: options.api ?? "typesafe-system-one",
		type: "classifier",
		input: options.input ?? ["text"],
		contextWindow: 64000,
	};
}

function createRegistry(
	models: TestModel[],
	authedProviders: Iterable<string> = models.map((m) => m.provider),
	classifyImpl?: (model: TestModel, context: unknown, options?: Record<string, unknown>) => unknown,
) {
	const authed = new Set(authedProviders);
	const typeOf = (model: TestModel) => model.type ?? "chat";
	const modelsOfType = (type: string, provider?: string) =>
		models.filter((m) => typeOf(m) === type && (provider === undefined || m.provider === provider));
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
		getAvailable: () => [
			{ provider: "tier", id: "maximus", name: "Tier Maximus", api: "pi-virtual" },
			...models.filter((m) => typeOf(m) === "chat" && authed.has(m.provider)),
		],
		find: (provider: string, id: string) =>
			models.find((m) => typeOf(m) === "chat" && m.provider === provider && m.id === id),
		findOfType: (type: string, provider: string, id: string) =>
			models.find((m) => typeOf(m) === type && m.provider === provider && m.id === id),
		getModelsOfType: (type: string, provider?: string) => modelsOfType(type, provider),
		getAvailableOfType: async (type: string, provider?: string) =>
			modelsOfType(type, provider).filter((m) => authed.has(m.provider)),
		hasConfiguredAuth: (model: TestModel) => authed.has(model.provider),
		classify: vi.fn(async (model: TestModel, context: unknown, options?: Record<string, unknown>) => {
			if (classifyImpl) return classifyImpl(model, context, options);
			return {
				api: model.api,
				provider: model.provider,
				model: model.id,
				answers: { ok: { type: "bool", probability: 1 } },
				stopReason: "stop",
				timestamp: 1,
			};
		}),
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
	mode: ExtensionCommandContext["mode"] = "tui",
): ExtensionCommandContext {
	return { hasUI, mode, ui, modelRegistry: registry, ...(model ? { model } : {}) } as unknown as ExtensionCommandContext;
}

async function loadExtension(options: { withConfig?: unknown } = {}) {
	if (options.withConfig !== undefined) writeTierConfig(options.withConfig);
	const mod = await import("../extensions/tier-models.js");
	const virtualModels: VirtualModel[] = [];
	const tiers = new Map<string, VirtualModel>();
	const commands = new Map<string, TierCommand>();
	const handlers = new Map<string, ((event: Record<string, unknown>, ctx: ExtensionCommandContext) => unknown)[]>();
	const providers = new Map<string, TierProvider>();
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
		registerProvider: (providerOrName: string | TierProvider, config?: TierProvider) => {
			if (typeof providerOrName === "string") providers.set(providerOrName, config!);
			else providers.set(providerOrName.id, providerOrName);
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
	const provider = () => {
		const current = providers.get("tier");
		if (!current) throw new Error("tier provider was not registered");
		return current;
	};
	return { virtualModels, command, tiers, emit, setThinkingLevel, getThinkingLevel: () => thinkingLevel, providers, provider };
}

function routeRequest(thinkingLevel: string) {
	return { thinkingLevel } as Parameters<VirtualModel["route"]>[0];
}

function userMessage(text: string, timestamp = 1) {
	return { role: "user", content: text, timestamp };
}

function automatusRouteRequest(overrides: Record<string, unknown> = {}) {
	return {
		thinkingLevel: "medium",
		reason: "user",
		messages: [userMessage("Do the task")],
		...overrides,
	} as Parameters<VirtualModel["route"]>[0];
}

function classifierChoice(choice: string, confidence = 0.9) {
	return {
		api: "typesafe-system-one",
		provider: "typesafe",
		model: "jev-latest",
		answers: {
			tier: { type: "choice", choice, probabilities: { [choice]: confidence }, confidence },
		},
		stopReason: "stop",
		timestamp: 1,
	};
}

describe("tier-models registration", () => {
	it("registers exactly tier/automatus, tier/maximus, tier/medius, tier/minimus and starts with an empty config", async () => {
		const { virtualModels } = await loadExtension();

		expect(virtualModels.map((m) => `${m.provider}/${m.id}`)).toEqual([
			"tier/automatus",
			"tier/maximus",
			"tier/medius",
			"tier/minimus",
		]);
		expect(virtualModels.map((m) => [m.id, m.name])).toEqual([
			["automatus", "Tier Automatus"],
			["maximus", "Tier Maximus"],
			["medius", "Tier Medius"],
			["minimus", "Tier Minimus"],
		]);
		expect(virtualModels.find((m) => m.id === "automatus")?.thinkingLevels).toEqual([]);
		for (const model of virtualModels.filter((m) => m.id !== "automatus")) {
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
		expect(notifications[0]?.message).toContain("Tier Maximus → openai-codex/gpt-6.3-astra:high");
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
			["warning", 'Unknown tier "big". Use one of: maximus, medius, minimus, arbiter'],
			["warning", 'Unknown tier "middle". Use one of: maximus, medius, minimus, arbiter'],
			["warning", 'Unknown tier "small". Use one of: maximus, medius, minimus, arbiter'],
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
			'Unknown tier "huge". Use one of: maximus, medius, minimus, arbiter',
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

	it("resets all four tiers to an empty config", async () => {
		const registry = createRegistry([]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command, provider } = await loadExtension({
			withConfig: {
				maximus: { provider: "p", model: "m" },
				arbiter: { provider: "opencode-go", model: "jev-1.14" },
			},
		});

		await command.handler("reset", ctx);

		expect(readTierConfig()).toEqual({});
		expect(notifications[0]?.message).toMatch(/reset/i);
		expect(provider().filterAllModels!(provider().getAllModels())).toEqual([]);
	});

	it("lists tiers without UI", async () => {
		const registry = createRegistry([]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command } = await loadExtension({
			withConfig: { maximus: { provider: "p", model: "m", thinkingLevel: "high" } },
		});

		await command.handler("", ctx);

		expect(notifications[0]?.message).toContain("Tier Automatus: automatic (via Tier Arbiter)");
		expect(notifications[0]?.message).toContain("Tier Maximus: p/m:high");
		expect(notifications[0]?.message).toContain("Tier Medius: (not set)");
		expect(notifications[0]?.message).toContain("Tier Minimus: (not set)");
		expect(notifications[0]?.message).toContain("Tier Arbiter: (not set)");
	});

	it("explains that Tier Automatus is automatic when targeted by /tier", async () => {
		const registry = createRegistry([]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command } = await loadExtension({ withConfig: { maximus: { provider: "p", model: "m" } } });

		await command.handler("automatus", ctx);

		expect(notifications[0]?.level).toBe("info");
		expect(notifications[0]?.message).toContain("Tier Automatus is automatic");
		expect(notifications[0]?.message).toContain("Tier Arbiter");
		expect(readTierConfig()).toEqual({ maximus: { provider: "p", model: "m" } });
	});

	it("shows Tier Automatus as an informational row on the interactive tier page", async () => {
		const { ui, selects, notifications } = createUi(["Tier Automatus → automatic (via Tier Arbiter)", undefined]);
		const ctx = createContext(createRegistry([]), ui, true);
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(selects.map((select) => select.title)).toEqual([
			"Tier models — select a tier to change",
			"Tier models — select a tier to change",
		]);
		expect(selects[0]?.options[0]).toBe("Tier Automatus → automatic (via Tier Arbiter)");
		expect(notifications).toHaveLength(1);
		expect(notifications[0]?.level).toBe("info");
		expect(notifications[0]?.message).toContain("Tier Automatus is automatic");
		expect(readTierConfig()).toEqual({});
		expect(ui.custom).not.toHaveBeenCalled();
	});

	it("offers thinking-level options matching the chosen model's supported levels", async () => {
		const chosen = makeModel("openai-codex", "gpt-6.3-astra", {
			reasoning: true,
			thinkingLevelMap: { xhigh: null, max: "max" },
		});
		const registry = createRegistry([chosen]);
		const { ui, selects, notifications } = createUi(["Tier Maximus → (not set)", "medium"]);
		selectorState.next = { provider: chosen.provider, id: chosen.id };
		const ctx = createContext(registry, ui, true);
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(selects[0]?.options).toEqual([
			"Tier Automatus → automatic (via Tier Arbiter)",
			"Tier Maximus → (not set)",
			"Tier Medius → (not set)",
			"Tier Minimus → (not set)",
			"Tier Arbiter → (not set)",
		]);
		const expectedLevels = getSupportedThinkingLevels(chosen as unknown as Model<Api>);
		expect(expectedLevels).toEqual(["off", "minimal", "low", "medium", "high", "max"]);
		expect(selects[1]?.title).toBe(
			"Thinking level for Tier Maximus (openai-codex/gpt-6.3-astra)",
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
		expect(notifications[0]?.message).toContain("Tier Maximus → openai-codex/gpt-6.3-astra:medium");
	});

	it("limits interactive options to off for a non-reasoning model and supports follow selection level", async () => {
		const chosen = makeModel("opencode-go", "plain-model", { reasoning: false });
		const registry = createRegistry([chosen]);
		const { ui, selects } = createUi(["Tier Minimus → (not set)", "follow selection level ✓"]);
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
			"Tier Maximus → (not set)",
			"high",
			undefined,
		]);
		selectorState.next = { provider: chosen.provider, id: chosen.id };
		const ctx = createContext(registry, ui, true);
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(selects.map((select) => select.title)).toEqual([
			"Tier models — select a tier to change",
			"Thinking level for Tier Maximus (openai-codex/gpt-6.3-astra)",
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
			"Tier Maximus → (not set)",
			"high",
			"Tier Medius → (not set)",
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
			"Tier Automatus → automatic (via Tier Arbiter)",
			"Tier Maximus → openai-codex/gpt-6.3-astra:high",
			"Tier Medius → (not set)",
			"Tier Minimus → (not set)",
			"Tier Arbiter → (not set)",
		]);
		expect(selects[4]?.options).toEqual([
			"Tier Automatus → automatic (via Tier Arbiter)",
			"Tier Maximus → openai-codex/gpt-6.3-astra:high",
			"Tier Medius → openai-codex/gpt-6.3-astra:low",
			"Tier Minimus → (not set)",
			"Tier Arbiter → (not set)",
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
			"Tier Maximus → (not set)",
			"Tier Minimus → (not set)",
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
			"Thinking level for Tier Minimus (openai-codex/gpt-6.3-astra)",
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
			"Tier Maximus → (not set)",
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
			"Thinking level for Tier Maximus (openai-codex/gpt-6.3-astra)",
			"Thinking level for Tier Maximus (openai-codex/gpt-6.3-astra)",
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

	it("falls back to select dialogs in RPC/Orca chat mode so the flow reaches the thinking level page", async () => {
		const chosen = makeModel("openai-codex", "gpt-6.3-astra");
		const other = makeModel("opencode-go", "glm-5.4");
		const classifier = makeClassifier("typesafe", "jev-1.14");
		const registry = createRegistry([chosen, other, classifier]);
		const { ui, selects, notifications } = createUi([
			"Tier Maximus → (not set)",
			"openai-codex/gpt-6.3-astra",
			"high",
			undefined,
		]);
		const ctx = createContext(registry, ui, true, undefined, "rpc");
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(ui.custom).not.toHaveBeenCalled();
		expect(selects.map((select) => select.title)).toEqual([
			"Tier models — select a tier to change",
			"Model for Tier Maximus",
			"Thinking level for Tier Maximus (openai-codex/gpt-6.3-astra)",
			"Tier models — select a tier to change",
		]);
		expect(selects[1]?.options).toEqual([
			"openai-codex/gpt-6.3-astra",
			"opencode-go/glm-5.4",
		]);
		expect(readTierConfig()).toEqual({
			maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
		});
		expect(notifications[0]?.message).toContain("Tier Maximus → openai-codex/gpt-6.3-astra:high");
	});

	it("pages RPC model choices so every select stays within Orca's 64-option limit", async () => {
		const models = Array.from({ length: 70 }, (_, i) => makeModel("p", `m${String(i).padStart(2, "0")}`));
		const registry = createRegistry(models);
		const { ui, selects, notifications } = createUi([
			"Tier Maximus → (not set)",
			"Next page ›",
			"p/m65",
			"high",
			undefined,
		]);
		const ctx = createContext(registry, ui, true, undefined, "rpc");
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(ui.custom).not.toHaveBeenCalled();
		expect(selects.map((select) => select.title)).toEqual([
			"Tier models — select a tier to change",
			"Model for Tier Maximus (page 1/2, models 1–50 of 70)",
			"Model for Tier Maximus (page 2/2, models 51–70 of 70)",
			"Thinking level for Tier Maximus (p/m65)",
			"Tier models — select a tier to change",
		]);
		for (const select of selects) expect(select.options.length).toBeLessThanOrEqual(64);
		expect(selects[1]?.options).toHaveLength(51);
		expect(selects[1]?.options[0]).toBe("p/m00");
		expect(selects[1]?.options.at(-2)).toBe("p/m49");
		expect(selects[1]?.options.at(-1)).toBe("Next page ›");
		expect(selects[2]?.options).toHaveLength(21);
		expect(selects[2]?.options[0]).toBe("p/m50");
		expect(selects[2]?.options).toContain("p/m65");
		expect(selects[2]?.options.at(-1)).toBe("‹ Previous page");
		expect(readTierConfig()).toEqual({
			maximus: { provider: "p", model: "m65", thinkingLevel: "high" },
		});
		expect(notifications[0]?.message).toContain("Tier Maximus → p/m65:high");
	});

	it("returns to the tier page when the RPC model select is cancelled", async () => {
		const chosen = makeModel("openai-codex", "gpt-6.3-astra");
		const registry = createRegistry([chosen]);
		const { ui, selects, notifications } = createUi([
			"Tier Maximus → (not set)",
			undefined,
			undefined,
		]);
		const ctx = createContext(registry, ui, true, undefined, "rpc");
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(ui.custom).not.toHaveBeenCalled();
		expect(selects.map((select) => select.title)).toEqual([
			"Tier models — select a tier to change",
			"Model for Tier Maximus",
			"Tier models — select a tier to change",
		]);
		expect(readTierConfig()).toEqual({});
		expect(notifications).toHaveLength(0);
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
		releaseTier("Tier Maximus → (not set)");
		await Promise.all([first, duplicate]);

		expect(selects).toEqual([
			"Tier models — select a tier to change",
			"Thinking level for Tier Maximus (openai-codex/gpt-6.3-astra)",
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

	it("reflects physical model thinking-level support for chat tiers while automatus stays non-selectable", async () => {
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
		expect(virtualModels.find((model) => model.id === "automatus")?.thinkingLevels).toEqual([]);
		expect(virtualModels.find((model) => model.id === "maximus")?.thinkingLevels).toEqual([...LEVELS]);

		await emit("session_start", { type: "session_start", reason: "startup" }, ctx);

		const expectedLevels = getSupportedThinkingLevels(limited as unknown as Model<Api>);
		expect(expectedLevels).toEqual(["off", "minimal", "low", "medium", "high", "max"]);
		expect(tiers.get("maximus")!.thinkingLevels).toEqual(expectedLevels);
		expect(tiers.get("medius")!.thinkingLevels).toEqual([...LEVELS]);
		expect(tiers.get("minimus")!.thinkingLevels).toEqual([...LEVELS]);
		expect(tiers.get("automatus")!.thinkingLevels).toEqual([]);

		await command.handler("maximus opencode-go/plain-model", ctx);
		expect(tiers.get("maximus")!.thinkingLevels).toEqual(["off"]);
		expect(tiers.get("automatus")!.thinkingLevels).toEqual([]);
	});

	it("does not apply a session thinking level to tier/automatus while other tiers keep their defaults and UI meaning", async () => {
		const physical = makeModel("openai-codex", "gpt-6.3-astra");
		const automatus = makeModel("tier", "automatus", { api: "pi-virtual" });
		const maximusTier = makeModel("tier", "maximus", { api: "pi-virtual" });
		const registry = createRegistry([physical]);
		const ctx = createContext(registry, createUi().ui, true, automatus);
		const { emit, setThinkingLevel, tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
				medius: { provider: "openai-codex", model: "gpt-6.3-astra" },
			},
		});

		expect(tiers.get("automatus")!.thinkingLevels).toEqual([]);
		await emit("session_start", { type: "session_start", reason: "startup" }, ctx);
		await emit(
			"model_select",
			{ type: "model_select", model: automatus, previousModel: physical, source: "set" },
			ctx,
		);
		expect(setThinkingLevel).not.toHaveBeenCalled();

		await emit(
			"model_select",
			{ type: "model_select", model: maximusTier, previousModel: automatus, source: "set" },
			ctx,
		);
		expect(setThinkingLevel).toHaveBeenCalledWith("high");
		expect(tiers.get("medius")!.thinkingLevels).toEqual(getSupportedThinkingLevels(physical as unknown as Model<Api>));
	});
});

const arbiterContext = {
	state: { message: "The change works, thanks." },
	questions: {
		approved: {
			type: "bool" as const,
			instructions: "Does the user approve?",
			criteria: { true: "Approval", false: "No approval" },
		},
	},
};

describe("tier/automatus automatic routing", () => {
	const automatusConfig = {
		maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
		medius: { provider: "opencode-go", model: "glm-5.4", thinkingLevel: "low" },
		minimus: { provider: "opencode-go", model: "minimus-1", thinkingLevel: "minimal" },
		arbiter: { provider: "opencode-go", model: "jev-1.14" },
	};

	function automatusFixture(classifyImpl?: (model: unknown, context: unknown, options?: Record<string, unknown>) => unknown) {
		const maximus = makeModel("openai-codex", "gpt-6.3-astra");
		const medius = makeModel("opencode-go", "glm-5.4");
		const minimus = makeModel("opencode-go", "minimus-1");
		const arbiter = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([maximus, medius, minimus, arbiter], undefined, classifyImpl);
		const ctx = createContext(registry, createUi().ui, false);
		const classify = registry.classify as unknown as ReturnType<typeof vi.fn>;
		return { maximus, medius, minimus, arbiter, registry, ctx, classify };
	}

	it("routes a new user request to the tier chosen by the configured arbiter with that tier's saved thinking level in one classification", async () => {
		const maximus = makeModel("openai-codex", "gpt-6.3-astra");
		const medius = makeModel("opencode-go", "glm-5.4");
		const minimus = makeModel("opencode-go", "minimus-1");
		const arbiter = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([maximus, medius, minimus, arbiter], undefined, () => classifierChoice("minimus"));
		const ctx = createContext(registry, createUi().ui, false);
		const classify = registry.classify as unknown as ReturnType<typeof vi.fn>;
		const signal = new AbortController().signal;
		const { tiers } = await loadExtension({ withConfig: automatusConfig });
		const request = automatusRouteRequest({
			thinkingLevel: "max",
			signal,
			messages: [
				{ role: "system", content: "system prompt", timestamp: 1 },
				userMessage("Design a sync engine for offline edits", 2),
				{ role: "assistant", content: [{ type: "text", text: "A queue-based design fits." }], timestamp: 3 },
				userMessage("Now fix the small typo in README", 4),
			],
		});

		const outcome = await tiers.get("automatus")!.route(request, ctx);

		expect(outcome.model).toBe(minimus);
		expect(outcome.thinkingLevel).toBe("minimal");
		expect(outcome.state).toEqual({ tier: "minimus" });
		expect(tiers.get("automatus")!.thinkingLevels).toEqual([]);
		expect(classify).toHaveBeenCalledTimes(1);
		const [target, context, options] = classify.mock.calls[0]!;
		expect(target).toBe(arbiter);
		expect(options).toEqual({ signal });
		const classifierContext = context as {
			state: Record<string, unknown>;
			questions: Record<string, { type: string; criteria: Record<string, string>; instructions: string }>;
		};
		expect(classifierContext.state.task).toBe("Now fix the small typo in README");
		expect(classifierContext.state.context).toContain("Design a sync engine for offline edits");
		expect(classifierContext.state.context).toContain("A queue-based design fits.");
		expect(classifierContext.state.currentTier).toBeUndefined();
		// Arbiter is asked only to choose the tier; thinking levels come from /tier config.
		expect(Object.keys(classifierContext.questions)).toEqual(["tier"]);
		const question = classifierContext.questions.tier!;
		expect(question.type).toBe("choice");
		expect(question.instructions).not.toContain("sticky");
		expect(Object.keys(question.criteria)).toEqual(["maximus", "medius", "minimus"]);
		expect(question.criteria.maximus).toContain("openai-codex/gpt-6.3-astra");
		expect(question.criteria.medius).toContain("opencode-go/glm-5.4");
		expect(question.criteria.minimus).toContain("opencode-go/minimus-1");
		for (const criterion of Object.values(question.criteria)) {
			expect(criterion).not.toContain("current sticky tier");
		}
	});

	it("passes the current sticky tier to the arbiter and keeps it by default on later new user turns", async () => {
		const { medius, ctx, classify } = automatusFixture(() => classifierChoice("medius"));
		const { tiers } = await loadExtension({ withConfig: automatusConfig });
		const automatus = tiers.get("automatus")!;

		const first = await automatus.route(
			automatusRouteRequest({ thinkingLevel: "max", messages: [userMessage("First task")] }),
			ctx,
		);
		expect(first.model).toBe(medius);
		expect(first.thinkingLevel).toBe("low");
		expect(first.state).toEqual({ tier: "medius" });
		expect(classify).toHaveBeenCalledTimes(1);
		const firstContext = classify.mock.calls[0]![1] as {
			state: Record<string, unknown>;
			questions: { tier: { instructions: string; criteria: Record<string, string> } };
		};
		expect(firstContext.state.currentTier).toBeUndefined();
		expect(firstContext.questions.tier.instructions).not.toContain("sticky");
		for (const criterion of Object.values(firstContext.questions.tier.criteria)) {
			expect(criterion).not.toContain("current sticky tier");
		}

		const second = await automatus.route(
			automatusRouteRequest({
				state: first.state,
				thinkingLevel: "high",
				messages: [userMessage("Follow-up task")],
			}),
			ctx,
		);
		expect(second.model).toBe(medius);
		expect(second.thinkingLevel).toBe("low");
		expect(second.state).toBeUndefined();
		expect(classify).toHaveBeenCalledTimes(2);
		const secondContext = classify.mock.calls[1]![1] as {
			state: Record<string, unknown>;
			questions: Record<string, { instructions: string; criteria: Record<string, string> }>;
		};
		expect(secondContext.state.currentTier).toBe("Tier Medius");
		expect(secondContext.state.task).toBe("Follow-up task");
		expect(Object.keys(secondContext.questions)).toEqual(["tier"]);
		const question = secondContext.questions.tier!;
		expect(question.instructions).toContain("Tier Medius");
		expect(question.instructions).toContain("Keep the current sticky tier by default");
		expect(question.instructions).toContain("only when");
		expect(question.instructions).toContain("ambiguous or you are uncertain");
		expect(question.criteria.medius).toContain("opencode-go/glm-5.4");
		expect(question.criteria.medius).toContain("current sticky tier");
		expect(question.criteria.medius).toContain("Tier Medius");
		expect(question.criteria.maximus).not.toContain("current sticky tier");
		expect(question.criteria.minimus).not.toContain("current sticky tier");
	});

	it("updates the sticky tier when the arbiter explicitly switches tiers for a new user task", async () => {
		const { maximus, minimus, ctx, classify } = automatusFixture();
		const replies = ["maximus", "minimus", "minimus"];
		(classify as unknown as { mockImplementation(fn: () => Promise<unknown>): void }).mockImplementation(async () =>
			classifierChoice(replies.shift()!),
		);
		const { tiers } = await loadExtension({ withConfig: automatusConfig });
		const automatus = tiers.get("automatus")!;

		const first = await automatus.route(automatusRouteRequest({ messages: [userMessage("Simple task")] }), ctx);
		expect(first.model).toBe(maximus);
		expect(first.state).toEqual({ tier: "maximus" });

		const switched = await automatus.route(
			automatusRouteRequest({ state: first.state, messages: [userMessage("Hard architecture task")] }),
			ctx,
		);
		expect(switched.model).toBe(minimus);
		expect(switched.thinkingLevel).toBe("minimal");
		expect(switched.state).toEqual({ tier: "minimus" });
		const secondContext = classify.mock.calls[1]![1] as {
			state: Record<string, unknown>;
			questions: { tier: { instructions: string; criteria: Record<string, string> } };
		};
		expect(secondContext.state.currentTier).toBe("Tier Maximus");
		expect(secondContext.questions.tier.instructions).toContain("Tier Maximus");
		expect(secondContext.questions.tier.criteria.maximus).toContain("current sticky tier");

		const kept = await automatus.route(
			automatusRouteRequest({ state: switched.state, messages: [userMessage("Another simple task")] }),
			ctx,
		);
		expect(kept.model).toBe(minimus);
		expect(kept.thinkingLevel).toBe("minimal");
		expect(kept.state).toBeUndefined();
		const thirdContext = classify.mock.calls[2]![1] as {
			state: Record<string, unknown>;
			questions: { tier: { criteria: Record<string, string> } };
		};
		expect(thirdContext.state.currentTier).toBe("Tier Minimus");
		expect(thirdContext.questions.tier.criteria.minimus).toContain("current sticky tier");
		expect(classify).toHaveBeenCalledTimes(3);
	});

	it("keeps a valid sticky tier when later arbiter calls error, return unexpected answers, or are unavailable, while preserving first-turn and abort failures", async () => {
		const { medius, ctx, registry, classify } = automatusFixture();
		let response: Record<string, unknown> = {
			...classifierChoice("medius"),
			answers: {},
			stopReason: "error",
			errorMessage: "classifier unavailable",
		};
		(classify as unknown as { mockImplementation(fn: () => Promise<unknown>): void }).mockImplementation(async () => response);
		const { tiers } = await loadExtension({ withConfig: automatusConfig });
		const automatus = tiers.get("automatus")!;

		await expect(async () => automatus.route(automatusRouteRequest({ thinkingLevel: "max" }), ctx)).rejects.toThrow(
			/tier\/automatus could not choose a tier via tier\/arbiter: classifier unavailable/,
		);
		expect(classify).toHaveBeenCalledTimes(1);

		const fallback = await automatus.route(
			automatusRouteRequest({ state: { tier: "medius" }, thinkingLevel: "max" }),
			ctx,
		);
		expect(fallback.model).toBe(medius);
		expect(fallback.thinkingLevel).toBe("low");
		expect(fallback.state).toBeUndefined();
		expect(classify).toHaveBeenCalledTimes(2);

		response = {
			...classifierChoice("medius"),
			answers: { tier: { type: "choice", choice: "ultra", probabilities: { ultra: 1 }, confidence: 1 } },
		};
		const unexpected = await automatus.route(
			automatusRouteRequest({ state: { tier: "medius" }, thinkingLevel: "off" }),
			ctx,
		);
		expect(unexpected.model).toBe(medius);
		expect(unexpected.thinkingLevel).toBe("low");
		expect(unexpected.state).toBeUndefined();
		expect(classify).toHaveBeenCalledTimes(3);

		response = { ...classifierChoice("medius"), answers: {}, stopReason: "aborted" };
		const controller = new AbortController();
		controller.abort();
		await expect(async () =>
			automatus.route(automatusRouteRequest({ state: { tier: "medius" }, signal: controller.signal }), ctx),
		).rejects.toThrow(/tier\/automatus classification via tier\/arbiter was aborted/);
		expect(classify).toHaveBeenCalledTimes(4);

		writeTierConfig({
			maximus: automatusConfig.maximus,
			medius: automatusConfig.medius,
			minimus: automatusConfig.minimus,
		});
		const unavailable = await automatus.route(
			automatusRouteRequest({ state: { tier: "medius" }, thinkingLevel: "minimal" }),
			ctx,
		);
		expect(unavailable.model).toBe(medius);
		expect(unavailable.thinkingLevel).toBe("low");
		expect(unavailable.state).toBeUndefined();
		expect(classify).toHaveBeenCalledTimes(4);
	});

	it("uses each tier's own configured target model and thinking level when selected by the arbiter", async () => {
		const maximus = makeModel("openai-codex", "gpt-6.3-astra");
		const medius = makeModel("opencode-go", "glm-5.4");
		const minimus = makeModel("opencode-go", "minimus-1");
		const arbiter = makeClassifier("opencode-go", "jev-1.14");
		let selectedTier = "maximus";
		const registry = createRegistry([maximus, medius, minimus, arbiter], undefined, () => classifierChoice(selectedTier));
		const ctx = createContext(registry, createUi().ui, false);
		const classify = registry.classify as unknown as ReturnType<typeof vi.fn>;
		const { tiers } = await loadExtension({ withConfig: automatusConfig });
		const automatus = tiers.get("automatus")!;

		const cases = [
			["maximus", maximus, "high"],
			["medius", medius, "low"],
			["minimus", minimus, "minimal"],
		] as const;
		for (const [tier, model, level] of cases) {
			selectedTier = tier;
			const outcome = await automatus.route(automatusRouteRequest({ thinkingLevel: "max" }), ctx);
			expect(outcome.model).toBe(model);
			expect(outcome.thinkingLevel).toBe(level);
			expect(outcome.state).toEqual({ tier });
		}
		expect(classify).toHaveBeenCalledTimes(3);
		for (const call of classify.mock.calls) {
			expect(Object.keys((call[1] as { questions: Record<string, unknown> }).questions)).toEqual(["tier"]);
		}
	});

	it("routes two tiers sharing the same physical model with their own configured thinking levels", async () => {
		const shared = makeModel("openai-codex", "shared-model");
		const minimus = makeModel("opencode-go", "minimus-1");
		const arbiter = makeClassifier("opencode-go", "jev-1.14");
		let selectedTier = "maximus";
		const registry = createRegistry([shared, minimus, arbiter], undefined, () => classifierChoice(selectedTier));
		const ctx = createContext(registry, createUi().ui, false);
		const classify = registry.classify as unknown as ReturnType<typeof vi.fn>;
		const { tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "shared-model", thinkingLevel: "high" },
				medius: { provider: "openai-codex", model: "shared-model", thinkingLevel: "low" },
				minimus: { provider: "opencode-go", model: "minimus-1", thinkingLevel: "minimal" },
				arbiter: { provider: "opencode-go", model: "jev-1.14" },
			},
		});
		const automatus = tiers.get("automatus")!;

		const high = await automatus.route(automatusRouteRequest({ thinkingLevel: "minimal" }), ctx);
		expect(high.model).toBe(shared);
		expect(high.thinkingLevel).toBe("high");
		expect(high.state).toEqual({ tier: "maximus" });

		selectedTier = "medius";
		const low = await automatus.route(automatusRouteRequest({ thinkingLevel: "high" }), ctx);
		expect(low.model).toBe(shared);
		expect(low.thinkingLevel).toBe("low");
		expect(low.state).toEqual({ tier: "medius" });
		expect(classify).toHaveBeenCalledTimes(2);
	});

	it("only offers configured tiers with available credentials and sticks to the chosen tier and its configured level for follow-ups", async () => {
		const maximus = makeModel("openai-codex", "gpt-6.3-astra");
		const noAuth = makeModel("noauth", "other-model");
		const minimus = makeModel("opencode-go", "minimus-1");
		const arbiter = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry(
			[maximus, noAuth, minimus, arbiter],
			["openai-codex", "opencode-go"],
			() => classifierChoice("minimus"),
		);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
				medius: { provider: "noauth", model: "other-model", thinkingLevel: "low" },
				minimus: { provider: "opencode-go", model: "minimus-1", thinkingLevel: "minimal" },
				arbiter: { provider: "opencode-go", model: "jev-1.14" },
			},
		});
		const automatus = tiers.get("automatus")!;
		const classify = registry.classify as unknown as ReturnType<typeof vi.fn>;

		const outcome = await automatus.route(automatusRouteRequest(), ctx);
		expect(outcome.model).toBe(minimus);
		expect(outcome.thinkingLevel).toBe("minimal");
		expect(outcome.state).toEqual({ tier: "minimus" });
		const context = classify.mock.calls[0]![1] as { questions: { tier: { criteria: Record<string, string> } } };
		expect(Object.keys(context.questions.tier.criteria)).toEqual(["maximus", "minimus"]);

		const followUp = await automatus.route(
			automatusRouteRequest({
				reason: "continuation",
				state: { tier: "minimus" },
				thinkingLevel: "max",
				messages: [userMessage("Continue after tools")],
			}),
			ctx,
		);
		expect(followUp.model).toBe(minimus);
		expect(followUp.thinkingLevel).toBe("minimal");
		expect(followUp.state).toBeUndefined();
		expect(classify).toHaveBeenCalledTimes(1);
	});

	it("reclassifies the tier once on each new user request and only stores state when the tier changes", async () => {
		const { maximus, ctx, classify } = automatusFixture(() => classifierChoice("maximus"));
		const { tiers } = await loadExtension({ withConfig: automatusConfig });
		const automatus = tiers.get("automatus")!;

		const switched = await automatus.route(
			automatusRouteRequest({ state: { tier: "medius" }, thinkingLevel: "minimal" }),
			ctx,
		);
		expect(switched.model).toBe(maximus);
		expect(switched.thinkingLevel).toBe("high");
		expect(switched.state).toEqual({ tier: "maximus" });
		expect(classify).toHaveBeenCalledTimes(1);

		const same = await automatus.route(
			automatusRouteRequest({ state: { tier: "maximus" }, thinkingLevel: "max" }),
			ctx,
		);
		expect(same.model).toBe(maximus);
		expect(same.thinkingLevel).toBe("high");
		expect(same.state).toBeUndefined();
		expect(classify).toHaveBeenCalledTimes(2);
		for (const call of classify.mock.calls) {
			expect(Object.keys((call[1] as { questions: Record<string, unknown> }).questions)).toEqual(["tier"]);
		}
	});

	it("keeps follow-ups and retries on the selected or failed tier's model and configured level without reclassifying", async () => {
		const { maximus, medius, minimus, ctx, classify } = automatusFixture();
		const { tiers } = await loadExtension({ withConfig: automatusConfig });
		const automatus = tiers.get("automatus")!;

		const fromState = await automatus.route(
			automatusRouteRequest({ reason: "continuation", state: { tier: "medius" }, thinkingLevel: "max" }),
			ctx,
		);
		expect(fromState.model).toBe(medius);
		expect(fromState.thinkingLevel).toBe("low");

		const fromLegacyState = await automatus.route(
			automatusRouteRequest({
				reason: "continuation",
				state: { tier: "medius", thinkingLevel: "max" } as unknown as { tier: "medius" },
				thinkingLevel: "off",
			}),
			ctx,
		);
		expect(fromLegacyState.model).toBe(medius);
		expect(fromLegacyState.thinkingLevel).toBe("low");

		const fromPrevious = await automatus.route(
			automatusRouteRequest({
				reason: "continuation",
				thinkingLevel: "off",
				previous: { model: maximus, thinkingLevel: "low" },
				messages: [userMessage("Continue")],
			}),
			ctx,
		);
		expect(fromPrevious.model).toBe(maximus);
		expect(fromPrevious.thinkingLevel).toBe("high");

		const retryFailed = await automatus.route(
			automatusRouteRequest({
				reason: "retry",
				state: { tier: "medius" },
				thinkingLevel: "max",
				failed: { model: minimus, thinkingLevel: "high", message: { role: "assistant" } },
			}),
			ctx,
		);
		expect(retryFailed.model).toBe(minimus);
		expect(retryFailed.thinkingLevel).toBe("minimal");

		const retryWithoutFailedModel = await automatus.route(
			automatusRouteRequest({ reason: "retry", state: { tier: "medius" }, thinkingLevel: "off" }),
			ctx,
		);
		expect(retryWithoutFailedModel.model).toBe(medius);
		expect(retryWithoutFailedModel.thinkingLevel).toBe("low");
		expect(classify).not.toHaveBeenCalled();
	});

	it("routes direct requests to the previous or default configured tier with its configured level without classifying", async () => {
		const { medius, minimus, ctx, classify } = automatusFixture();
		const { tiers } = await loadExtension({ withConfig: automatusConfig });
		const automatus = tiers.get("automatus")!;

		const defaultDirect = await automatus.route(
			automatusRouteRequest({
				reason: "direct",
				thinkingLevel: "max",
				messages: [userMessage("Summarize the conversation")],
			}),
			ctx,
		);
		expect(defaultDirect.model).toBe(medius);
		expect(defaultDirect.thinkingLevel).toBe("low");

		const previousDirect = await automatus.route(
			automatusRouteRequest({
				reason: "direct",
				thinkingLevel: "max",
				previous: { model: minimus, thinkingLevel: "high" },
			}),
			ctx,
		);
		expect(previousDirect.model).toBe(minimus);
		expect(previousDirect.thinkingLevel).toBe("minimal");
		expect(classify).not.toHaveBeenCalled();
	});

	it("routes directly when only one chat tier is usable, using its configured level without needing the arbiter", async () => {
		const maximus = makeModel("openai-codex", "gpt-6.3-astra");
		const noAuth = makeModel("noauth", "glm-5.4");
		const registry = createRegistry([maximus, noAuth], ["openai-codex"]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
				medius: { provider: "noauth", model: "glm-5.4" },
			},
		});

		const outcome = await tiers.get("automatus")!.route(automatusRouteRequest({ thinkingLevel: "low" }), ctx);

		expect(outcome.model).toBe(maximus);
		expect(outcome.thinkingLevel).toBe("high");
		expect(outcome.state).toBeUndefined();
		expect((registry.classify as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
	});

	it("clamps a stale configured level to a single usable target's supported levels", async () => {
		const limited = makeModel("openai-codex", "two-level", {
			thinkingLevelMap: { minimal: null, low: null, medium: null, xhigh: null, max: null },
		});
		const noAuth = makeModel("noauth", "glm-5.4");
		const registry = createRegistry([limited, noAuth], ["openai-codex"]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "two-level", thinkingLevel: "low" },
				medius: { provider: "noauth", model: "glm-5.4" },
			},
		});

		const outcome = await tiers.get("automatus")!.route(automatusRouteRequest({ thinkingLevel: "max" }), ctx);

		expect(getSupportedThinkingLevels(limited as unknown as Model<Api>)).toEqual(["off", "high"]);
		expect(outcome.model).toBe(limited);
		expect(outcome.thinkingLevel).toBe("high");
	});

	it("validates configured levels against the chosen target and falls back safely when missing, stale, unsupported, or invalid", async () => {
		const limited = makeModel("openai-codex", "limited-levels", {
			thinkingLevelMap: { minimal: null, low: null, medium: null, xhigh: null, max: null },
		});
		const plain = makeModel("opencode-go", "plain-model", { reasoning: false });
		const arbiter = makeClassifier("opencode-go", "jev-1.14");
		let selectedTier = "maximus";
		const registry = createRegistry([limited, plain, arbiter], undefined, () => classifierChoice(selectedTier));
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "limited-levels" },
				minimus: { provider: "opencode-go", model: "plain-model", thinkingLevel: "high" },
				arbiter: { provider: "opencode-go", model: "jev-1.14" },
			},
		});
		const automatus = tiers.get("automatus")!;
		expect(getSupportedThinkingLevels(limited as unknown as Model<Api>)).toEqual(["off", "high"]);
		expect(getSupportedThinkingLevels(plain as unknown as Model<Api>)).toEqual(["off"]);

		const missing = await automatus.route(automatusRouteRequest({ thinkingLevel: "low" }), ctx);
		expect(missing.model).toBe(limited);
		expect(missing.thinkingLevel).toBe("high");

		writeTierConfig({
			maximus: { provider: "openai-codex", model: "limited-levels", thinkingLevel: "max" },
			minimus: { provider: "opencode-go", model: "plain-model", thinkingLevel: "high" },
			arbiter: { provider: "opencode-go", model: "jev-1.14" },
		});
		const stale = await automatus.route(automatusRouteRequest({ thinkingLevel: "off" }), ctx);
		expect(stale.thinkingLevel).toBe("high");

		writeTierConfig({
			maximus: { provider: "openai-codex", model: "limited-levels", thinkingLevel: "turbo" },
			minimus: { provider: "opencode-go", model: "plain-model", thinkingLevel: "high" },
			arbiter: { provider: "opencode-go", model: "jev-1.14" },
		});
		const invalid = await automatus.route(automatusRouteRequest({ thinkingLevel: "max" }), ctx);
		expect(invalid.thinkingLevel).toBe("high");

		selectedTier = "minimus";
		const plainResult = await automatus.route(automatusRouteRequest({ thinkingLevel: "max" }), ctx);
		expect(plainResult.model).toBe(plain);
		expect(plainResult.thinkingLevel).toBe("off");
	});

	it("validates configured levels against model-specific supported thinking levels", async () => {
		const custom = makeModel("openai-codex", "custom-levels");
		thinkingState.override = (model) => (model.id === "custom-levels" ? ["off", "fast", "deep"] : undefined);
		const arbiter = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([custom, arbiter], undefined, () => classifierChoice("maximus"));
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "custom-levels", thinkingLevel: "deep" },
				arbiter: { provider: "opencode-go", model: "jev-1.14" },
			},
		});
		const automatus = tiers.get("automatus")!;

		const configured = await automatus.route(automatusRouteRequest({ thinkingLevel: "max" }), ctx);
		expect(configured.model).toBe(custom);
		expect(configured.thinkingLevel).toBe("deep");

		writeTierConfig({
			maximus: { provider: "openai-codex", model: "custom-levels", thinkingLevel: "high" },
			arbiter: { provider: "opencode-go", model: "jev-1.14" },
		});
		const unsupported = await automatus.route(automatusRouteRequest({ thinkingLevel: "deep" }), ctx);
		expect(unsupported.thinkingLevel).toBe("off");

		writeTierConfig({
			maximus: { provider: "openai-codex", model: "custom-levels" },
			arbiter: { provider: "opencode-go", model: "jev-1.14" },
		});
		const missing = await automatus.route(automatusRouteRequest({ thinkingLevel: "deep" }), ctx);
		expect(missing.thinkingLevel).toBe("off");
	});

	it("reflects /tier mapping and thinking-level saves on subsequent Automatus routes without stale values", async () => {
		const modelA = makeModel("p1", "model-a");
		const modelB = makeModel("p1", "model-b");
		const medius = makeModel("p2", "medius");
		const arbiter = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([modelA, modelB, medius, arbiter], undefined, () => classifierChoice("maximus"));
		const { ui } = createUi();
		const ctx = createContext(registry, ui, false);
		const { tiers, command } = await loadExtension({
			withConfig: {
				maximus: { provider: "p1", model: "model-a", thinkingLevel: "low" },
				medius: { provider: "p2", model: "medius", thinkingLevel: "high" },
				arbiter: { provider: "opencode-go", model: "jev-1.14" },
			},
		});
		const classify = registry.classify as unknown as ReturnType<typeof vi.fn>;
		const automatus = tiers.get("automatus")!;

		const first = await automatus.route(automatusRouteRequest({ thinkingLevel: "max" }), ctx);
		expect(first.model).toBe(modelA);
		expect(first.thinkingLevel).toBe("low");
		expect(first.state).toEqual({ tier: "maximus" });
		expect(classify).toHaveBeenCalledTimes(1);

		await command.handler("maximus p1/model-a:high", ctx);
		const refreshedContinuation = await automatus.route(
			automatusRouteRequest({ reason: "continuation", state: { tier: "maximus" }, thinkingLevel: "low" }),
			ctx,
		);
		expect(refreshedContinuation.model).toBe(modelA);
		expect(refreshedContinuation.thinkingLevel).toBe("high");
		expect(classify).toHaveBeenCalledTimes(1);

		const refreshedUser = await automatus.route(automatusRouteRequest({ state: { tier: "maximus" }, thinkingLevel: "low" }), ctx);
		expect(refreshedUser.model).toBe(modelA);
		expect(refreshedUser.thinkingLevel).toBe("high");
		expect(classify).toHaveBeenCalledTimes(2);
		const refreshedUserContext = classify.mock.calls[1]![1] as {
			state: Record<string, unknown>;
			questions: { tier: { criteria: Record<string, string> } };
		};
		expect(refreshedUserContext.state.currentTier).toBe("Tier Maximus");
		expect(refreshedUserContext.questions.tier.criteria.maximus).toContain("p1/model-a");
		expect(refreshedUserContext.questions.tier.criteria.maximus).toContain("current sticky tier");

		await command.handler("maximus p1/model-b:low", ctx);
		const mapped = await automatus.route(automatusRouteRequest({ state: { tier: "maximus" }, thinkingLevel: "max" }), ctx);
		expect(mapped.model).toBe(modelB);
		expect(mapped.thinkingLevel).toBe("low");
		expect(classify).toHaveBeenCalledTimes(3);
		const mappedContext = classify.mock.calls[2]![1] as {
			questions: { tier: { criteria: Record<string, string> } };
		};
		expect(mappedContext.questions.tier.criteria.maximus).toContain("p1/model-b");
		expect(mappedContext.questions.tier.criteria.maximus).not.toContain("p1/model-a");

		await command.handler("maximus p1/model-a:high", ctx);
		const back = await automatus.route(automatusRouteRequest({ state: { tier: "maximus" }, thinkingLevel: "low" }), ctx);
		expect(back.model).toBe(modelA);
		expect(back.thinkingLevel).toBe("high");
		expect(classify).toHaveBeenCalledTimes(4);
		const backContext = classify.mock.calls[3]![1] as {
			questions: { tier: { criteria: Record<string, string> } };
		};
		expect(backContext.questions.tier.criteria.maximus).toContain("p1/model-a");
	});

	it("rehandles a missing or invalid sticky tier from currently usable candidates without reusing stale targets", async () => {
		const medius = makeModel("opencode-go", "glm-5.4");
		const minimus = makeModel("opencode-go", "minimus-1");
		const arbiter = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([medius, minimus, arbiter], undefined, () => classifierChoice("medius"));
		const ctx = createContext(registry, createUi().ui, false);
		const classify = registry.classify as unknown as ReturnType<typeof vi.fn>;
		const { tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "p1", model: "gone", thinkingLevel: "high" },
				medius: { provider: "opencode-go", model: "glm-5.4", thinkingLevel: "low" },
				minimus: { provider: "opencode-go", model: "minimus-1", thinkingLevel: "minimal" },
				arbiter: { provider: "opencode-go", model: "jev-1.14" },
			},
		});
		const automatus = tiers.get("automatus")!;

		const outcome = await automatus.route(
			automatusRouteRequest({ state: { tier: "maximus" }, thinkingLevel: "max" }),
			ctx,
		);
		expect(outcome.model).toBe(medius);
		expect(outcome.thinkingLevel).toBe("low");
		expect(outcome.state).toEqual({ tier: "medius" });
		expect(classify).toHaveBeenCalledTimes(1);
		const context = classify.mock.calls[0]![1] as {
			state: Record<string, unknown>;
			questions: { tier: { instructions: string; criteria: Record<string, string> } };
		};
		expect(Object.keys(context.questions.tier.criteria)).toEqual(["medius", "minimus"]);
		expect(context.state.currentTier).toBeUndefined();
		expect(context.questions.tier.instructions).not.toContain("sticky");
		expect(context.questions.tier.criteria.maximus).toBeUndefined();
	});

	it("updates stale sticky state when only one fallback tier remains usable", async () => {
		const medius = makeModel("opencode-go", "glm-5.4");
		const registry = createRegistry([medius]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "p1", model: "gone" },
				medius: { provider: "opencode-go", model: "glm-5.4", thinkingLevel: "low" },
			},
		});

		const outcome = await tiers.get("automatus")!.route(
			automatusRouteRequest({ state: { tier: "maximus" }, thinkingLevel: "max" }),
			ctx,
		);
		expect(outcome.model).toBe(medius);
		expect(outcome.thinkingLevel).toBe("low");
		expect(outcome.state).toEqual({ tier: "medius" });
		expect((registry.classify as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
	});

	it("revalidates a sticky tier's configured thinking level against the target model", async () => {
		const limited = makeModel("openai-codex", "limited-levels", {
			thinkingLevelMap: { minimal: null, low: null, medium: null, xhigh: null, max: null },
		});
		const minimus = makeModel("opencode-go", "minimus-1");
		const arbiter = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([limited, minimus, arbiter], undefined, () => classifierChoice("maximus"));
		const ctx = createContext(registry, createUi().ui, false);
		const classify = registry.classify as unknown as ReturnType<typeof vi.fn>;
		const { tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "limited-levels", thinkingLevel: "low" },
				minimus: { provider: "opencode-go", model: "minimus-1", thinkingLevel: "minimal" },
				arbiter: { provider: "opencode-go", model: "jev-1.14" },
			},
		});

		const outcome = await tiers.get("automatus")!.route(
			automatusRouteRequest({ state: { tier: "maximus" }, thinkingLevel: "max" }),
			ctx,
		);
		expect(getSupportedThinkingLevels(limited as unknown as Model<Api>)).toEqual(["off", "high"]);
		expect(outcome.model).toBe(limited);
		expect(outcome.thinkingLevel).toBe("high");
		expect(outcome.state).toBeUndefined();
		expect(classify).toHaveBeenCalledTimes(1);
		const context = classify.mock.calls[0]![1] as {
			state: Record<string, unknown>;
			questions: { tier: { criteria: Record<string, string> } };
		};
		expect(context.state.currentTier).toBe("Tier Maximus");
		expect(context.questions.tier.criteria.maximus).toContain("current sticky tier");
	});

	it("keeps sticky state scoped to the router state across session refresh events and starts fresh without state", async () => {
		const { maximus, minimus, ctx, classify } = automatusFixture();
		let selectedTier = "maximus";
		(classify as unknown as { mockImplementation(fn: () => Promise<unknown>): void }).mockImplementation(async () =>
			classifierChoice(selectedTier),
		);
		const { tiers, emit } = await loadExtension({ withConfig: automatusConfig });
		const automatus = tiers.get("automatus")!;

		const first = await automatus.route(automatusRouteRequest({ messages: [userMessage("Session one task")] }), ctx);
		expect(first.model).toBe(maximus);
		expect(first.state).toEqual({ tier: "maximus" });
		expect(classify).toHaveBeenCalledTimes(1);

		for (const reason of ["resume", "reload", "fork", "startup"]) {
			await emit("session_start", { type: "session_start", reason }, ctx);
		}
		const sameSession = await automatus.route(
			automatusRouteRequest({ state: first.state, messages: [userMessage("Still session one")] }),
			ctx,
		);
		expect(sameSession.model).toBe(maximus);
		expect(sameSession.state).toBeUndefined();
		expect(classify).toHaveBeenCalledTimes(2);
		const sameSessionContext = classify.mock.calls[1]![1] as {
			state: Record<string, unknown>;
			questions: { tier: { instructions: string; criteria: Record<string, string> } };
		};
		expect(sameSessionContext.state.currentTier).toBe("Tier Maximus");
		expect(sameSessionContext.questions.tier.criteria.maximus).toContain("current sticky tier");

		selectedTier = "minimus";
		await emit("session_start", { type: "session_start", reason: "new" }, ctx);
		const freshSession = await automatus.route(
			automatusRouteRequest({ messages: [userMessage("Session two task")] }),
			ctx,
		);
		expect(freshSession.model).toBe(minimus);
		expect(freshSession.state).toEqual({ tier: "minimus" });
		expect(classify).toHaveBeenCalledTimes(3);
		const freshContext = classify.mock.calls[2]![1] as {
			state: Record<string, unknown>;
			questions: { tier: { instructions: string; criteria: Record<string, string> } };
		};
		expect(freshContext.state.currentTier).toBeUndefined();
		expect(freshContext.questions.tier.instructions).not.toContain("sticky");
		for (const criterion of Object.values(freshContext.questions.tier.criteria)) {
			expect(criterion).not.toContain("current sticky tier");
		}
	});

	it("ignores session and RPC thinking-level requests and never forwards them through Automatus", async () => {
		const { maximus, ctx, classify } = automatusFixture(() => classifierChoice("maximus"));
		const { tiers } = await loadExtension({ withConfig: automatusConfig });
		const automatus = tiers.get("automatus")!;

		for (const thinkingLevel of LEVELS) {
			const outcome = await automatus.route(automatusRouteRequest({ thinkingLevel }), ctx);
			expect(outcome.model).toBe(maximus);
			expect(outcome.thinkingLevel).toBe("high");
		}
		for (const call of classify.mock.calls) {
			expect(Object.keys((call[1] as { questions: Record<string, unknown> }).questions)).toEqual(["tier"]);
		}
		expect(classify).toHaveBeenCalledTimes(LEVELS.length);
	});

	it("keeps regular tier session thinking forwarding unchanged while Automatus uses its tier config", async () => {
		const maximus = makeModel("openai-codex", "gpt-6.3-astra");
		const medius = makeModel("opencode-go", "glm-5.4");
		const arbiter = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([maximus, medius, arbiter], undefined, () => classifierChoice("maximus"));
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
				medius: { provider: "opencode-go", model: "glm-5.4", thinkingLevel: "low" },
				arbiter: { provider: "opencode-go", model: "jev-1.14" },
			},
		});

		const regular = await tiers.get("maximus")!.route(routeRequest("minimal"), ctx);
		expect(regular.model).toBe(maximus);
		expect(regular.thinkingLevel).toBe("minimal");
		const automatus = await tiers.get("automatus")!.route(
			automatusRouteRequest({ thinkingLevel: "minimal" }),
			ctx,
		);
		expect(automatus.model).toBe(maximus);
		expect(automatus.thinkingLevel).toBe("high");
	});

	it("throws a clear error when no chat tier is usable", async () => {
		const registry = createRegistry([]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension();

		await expect(async () => tiers.get("automatus")!.route(automatusRouteRequest(), ctx)).rejects.toThrow(
			/tier\/automatus has no usable chat tiers.*\/tier <maximus\|medius\|minimus>/,
		);
	});

	it("reports missing or invalid arbiter configuration clearly when a decision is needed", async () => {
		const maximus = makeModel("openai-codex", "gpt-6.3-astra");
		const medius = makeModel("opencode-go", "glm-5.4");
		const registry = createRegistry([maximus, medius]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "gpt-6.3-astra", thinkingLevel: "high" },
				medius: { provider: "opencode-go", model: "glm-5.4", thinkingLevel: "low" },
			},
		});
		const automatus = tiers.get("automatus")!;

		await expect(async () => automatus.route(automatusRouteRequest({ thinkingLevel: "max" }), ctx)).rejects.toThrow(
			/tier\/automatus could not choose a tier via tier\/arbiter: tier\/arbiter is not configured.*\/tier arbiter <provider>\/<model>/,
		);

		writeTierConfig({
			maximus: { provider: "openai-codex", model: "gpt-6.3-astra" },
			medius: { provider: "opencode-go", model: "glm-5.4" },
			arbiter: { provider: "opencode-go", model: "glm-5.4" },
		});
		await expect(async () => automatus.route(automatusRouteRequest(), ctx)).rejects.toThrow(
			/chat model, not a classifier model/,
		);
	});

	it("propagates arbiter errors, aborts, and rejects unexpected tier answers", async () => {
		const { registry, ctx } = automatusFixture();
		let response: Record<string, unknown> = {
			...classifierChoice("medius"),
			answers: {},
			stopReason: "error",
			errorMessage: "classifier unavailable",
		};
		(registry.classify as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => response);
		const { tiers } = await loadExtension({ withConfig: automatusConfig });
		const automatus = tiers.get("automatus")!;

		await expect(async () => automatus.route(automatusRouteRequest({ thinkingLevel: "max" }), ctx)).rejects.toThrow(
			/tier\/automatus could not choose a tier via tier\/arbiter: classifier unavailable/,
		);

		response = {
			...classifierChoice("medius"),
			answers: { tier: { type: "choice", choice: "ultra", probabilities: { ultra: 1 }, confidence: 1 } },
		};
		await expect(async () => automatus.route(automatusRouteRequest(), ctx)).rejects.toThrow(
			/tier\/automatus received an unexpected tier "ultra" from tier\/arbiter/,
		);

		response = { ...classifierChoice("medius"), answers: {}, stopReason: "aborted" };
		const controller = new AbortController();
		controller.abort();
		await expect(async () =>
			automatus.route(automatusRouteRequest({ signal: controller.signal }), ctx),
		).rejects.toThrow(/tier\/automatus classification via tier\/arbiter was aborted/);
	});

	it("keeps automatus thinking non-selectable while other chat tiers still advertise their supported levels", async () => {
		const plain = makeModel("opencode-go", "plain-model", { reasoning: false });
		const limited = makeModel("openai-codex", "limited-model", {
			reasoning: true,
			thinkingLevelMap: { minimal: null, low: null, medium: null, xhigh: null, max: null },
		});
		const registry = createRegistry([plain, limited]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers, emit, command } = await loadExtension({
			withConfig: {
				maximus: { provider: "openai-codex", model: "limited-model" },
				medius: { provider: "opencode-go", model: "plain-model" },
			},
		});

		expect(tiers.get("automatus")!.thinkingLevels).toEqual([]);
		await emit("session_start", { type: "session_start", reason: "startup" }, ctx);
		expect(getSupportedThinkingLevels(plain as unknown as Model<Api>)).toEqual(["off"]);
		expect(getSupportedThinkingLevels(limited as unknown as Model<Api>)).toEqual(["off", "high"]);
		expect(tiers.get("automatus")!.thinkingLevels).toEqual([]);
		expect(tiers.get("maximus")!.thinkingLevels).toEqual(["off", "high"]);
		expect(tiers.get("medius")!.thinkingLevels).toEqual(["off"]);
		expect(tiers.get("minimus")!.thinkingLevels).toEqual([...LEVELS]);

		await command.handler("maximus opencode-go/plain-model", ctx);
		expect(tiers.get("maximus")!.thinkingLevels).toEqual(["off"]);
		expect(tiers.get("automatus")!.thinkingLevels).toEqual([]);
	});
});

describe("tier/arbiter classifier provider", () => {
	it("registers tier/arbiter as a classifier in the catalog but not as a chat model", async () => {
		const { virtualModels, provider } = await loadExtension();

		expect(virtualModels.map((m) => `${m.provider}/${m.id}`)).toEqual([
			"tier/automatus",
			"tier/maximus",
			"tier/medius",
			"tier/minimus",
		]);
		const tierProvider = provider();
		expect(tierProvider.id).toBe("tier");
		expect(tierProvider.getModels()).toEqual([]);
		expect(tierProvider.getAllModels().map((m) => `${m.provider}/${m.id}:${m.type}`)).toEqual([
			"tier/arbiter:classifier",
		]);
		expect(tierProvider.getAllModels().map((m) => [m.id, m.name])).toEqual([
			["arbiter", "Tier Arbiter"],
		]);
		expect(tierProvider.filterAllModels!(tierProvider.getAllModels())).toEqual([]);
	});

	it("makes tier/arbiter available only while arbiter is configured and refreshes on saves", async () => {
		const physical = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([physical]);
		const { ui } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command, provider } = await loadExtension({
			withConfig: { maximus: { provider: "p", model: "m" } },
		});
		const available = () => {
			const p = provider();
			return p.filterAllModels!(p.getAllModels()).map((m) => `${m.provider}/${m.id}`);
		};

		expect(available()).toEqual([]);

		await command.handler("arbiter opencode-go/jev-1.14", ctx);
		expect(available()).toEqual(["tier/arbiter"]);

		await command.handler("arbiter clear", ctx);
		expect(available()).toEqual([]);
		expect(readTierConfig()).toEqual({ maximus: { provider: "p", model: "m" } });

		await command.handler("arbiter opencode-go/jev-1.14", ctx);
		expect(available()).toEqual(["tier/arbiter"]);

		await command.handler("reset", ctx);
		expect(available()).toEqual([]);
	});

	it("forwards classify to the configured physical classifier model with credentials and returns its result", async () => {
		const physical = makeClassifier("opencode-go", "jev-1.14");
		const physicalResult = {
			api: physical.api,
			provider: physical.provider,
			model: physical.id,
			answers: { approved: { type: "bool", probability: 0.92 } },
			usage: {
				input: 100,
				output: 5,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 105,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001 },
			},
			stopReason: "stop",
			timestamp: 42,
		};
		const classifyImpl = vi.fn(() => physicalResult);
		const registry = createRegistry([physical], undefined, classifyImpl);
		const ctx = createContext(registry, createUi().ui, false);
		const { provider, emit } = await loadExtension({
			withConfig: { arbiter: { provider: "opencode-go", model: "jev-1.14" } },
		});
		await emit("session_start", { type: "session_start", reason: "resume" }, ctx);
		const tierProvider = provider();
		const arbiter = tierProvider.getAllModels()[0]!;
		const controller = new AbortController();
		const options = {
			signal: controller.signal,
			temperature: 0.7,
			sessionId: "session-1",
			apiKey: "tier-virtual",
			headers: { Authorization: "Bearer tier-virtual" },
			env: { SECRET: "dummy" },
		};

		const result = await tierProvider.classify(arbiter, arbiterContext, options);

		expect(result).toBe(physicalResult);
		expect(classifyImpl).toHaveBeenCalledTimes(1);
		expect(classifyImpl).toHaveBeenCalledWith(physical, arbiterContext, {
			signal: controller.signal,
			temperature: 0.7,
			sessionId: "session-1",
		});
		expect((registry as unknown as { classify: ReturnType<typeof vi.fn> }).classify).toHaveBeenCalledWith(
			physical,
			arbiterContext,
			{ signal: controller.signal, temperature: 0.7, sessionId: "session-1" },
		);
	});

	it("returns a clear classifier error when arbiter is unconfigured instead of throwing", async () => {
		const { provider } = await loadExtension();
		const tierProvider = provider();
		const arbiter = tierProvider.getAllModels()[0]!;

		const result = (await tierProvider.classify(arbiter, arbiterContext)) as {
			stopReason?: string;
			answers?: Record<string, unknown>;
			errorMessage?: string;
			provider?: string;
			model?: string;
		};

		expect(result.stopReason).toBe("error");
		expect(result.answers).toEqual({});
		expect(result.provider).toBe("tier");
		expect(result.model).toBe("arbiter");
		expect(result.errorMessage).toContain("tier/arbiter is not configured");
		expect(result.errorMessage).toContain("/tier arbiter <provider>/<model>");
	});

	it("rejects chat, missing, and self-referential arbiter targets at classify time", async () => {
		const chat = makeModel("openai-codex", "gpt-6.3-astra");
		const registry = createRegistry([chat]);
		const ctx = createContext(registry, createUi().ui, false);
		const { provider, emit } = await loadExtension({
			withConfig: { arbiter: { provider: "openai-codex", model: "gpt-6.3-astra" } },
		});
		await emit("session_start", { type: "session_start", reason: "resume" }, ctx);
		const arbiter = provider().getAllModels()[0]!;
		const classify = async () =>
			(await provider().classify(arbiter, arbiterContext)) as { stopReason?: string; errorMessage?: string };

		const chatResult = await classify();
		expect(chatResult.stopReason).toBe("error");
		expect(chatResult.errorMessage).toContain("chat model, not a classifier model");
		expect(chatResult.errorMessage).toContain("/tier arbiter <provider>/<model>");

		writeTierConfig({ arbiter: { provider: "ghost", model: "missing" } });
		const missingResult = await classify();
		expect(missingResult.stopReason).toBe("error");
		expect(missingResult.errorMessage).toContain("not an available classifier model");
		expect(missingResult.errorMessage).toContain("/tier arbiter <provider>/<model>");

		writeTierConfig({ arbiter: { provider: "tier", model: "arbiter" } });
		const selfResult = await classify();
		expect(selfResult.stopReason).toBe("error");
		expect(selfResult.errorMessage).toContain("not a physical classifier model");
	});

	it("returns a classifier error for a configured target without credentials", async () => {
		const physical = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([physical], []);
		const ctx = createContext(registry, createUi().ui, false);
		const { provider, emit } = await loadExtension({
			withConfig: { arbiter: { provider: "opencode-go", model: "jev-1.14" } },
		});
		await emit("session_start", { type: "session_start", reason: "resume" }, ctx);

		const result = (await provider().classify(provider().getAllModels()[0]!, arbiterContext)) as {
			stopReason?: string;
			errorMessage?: string;
		};

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("no credentials");
		expect(result.errorMessage).toMatch(/\/login/);
	});

	it("wraps unexpected classify forwarding errors in a classifier error result", async () => {
		const physical = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([physical], undefined, () => {
			throw new Error("classifier exploded");
		});
		const ctx = createContext(registry, createUi().ui, false);
		const { provider, emit } = await loadExtension({
			withConfig: { arbiter: { provider: "opencode-go", model: "jev-1.14" } },
		});
		await emit("session_start", { type: "session_start", reason: "resume" }, ctx);

		const result = (await provider().classify(provider().getAllModels()[0]!, arbiterContext)) as {
			stopReason?: string;
			errorMessage?: string;
			answers?: Record<string, unknown>;
		};

		expect(result.stopReason).toBe("error");
		expect(result.answers).toEqual({});
		expect(result.errorMessage).toBe("classifier exploded");
	});
});

describe("arbiter command and UI", () => {
	it("sets arbiter from the CLI after classifier validation", async () => {
		const physical = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([physical]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command } = await loadExtension();

		await command.handler("arbiter opencode-go/jev-1.14", ctx);

		expect(readTierConfig()).toEqual({ arbiter: { provider: "opencode-go", model: "jev-1.14" } });
		expect(notifications[0]?.level).toBe("info");
		expect(notifications[0]?.message).toContain("Tier Arbiter → opencode-go/jev-1.14");
	});

	it("rejects chat, virtual, missing, and thinking-level arbiter targets", async () => {
		const chat = makeModel("openai-codex", "gpt-6.3-astra");
		const physical = makeClassifier("opencode-go", "jev-1.14");
		const self = makeClassifier("tier", "arbiter");
		const registry = createRegistry([chat, physical, self]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command } = await loadExtension();

		await command.handler("arbiter openai-codex/gpt-6.3-astra", ctx);
		await command.handler("arbiter ghost/missing", ctx);
		await command.handler("arbiter tier/arbiter", ctx);
		await command.handler("arbiter opencode-go/jev-1.14:high", ctx);
		await command.handler("arbiter", ctx);

		expect(readTierConfig()).toEqual({});
		expect(notifications.map((n) => n.level)).toEqual(["warning", "warning", "warning", "warning", "info"]);
		expect(notifications[0]?.message).toContain("chat model, not a classifier model");
		expect(notifications[1]?.message).toContain("not an available classifier model");
		expect(notifications[2]?.message).toContain("only accepts a physical classifier model");
		expect(notifications[3]?.message).toContain("takes no thinking level");
		expect(notifications[4]?.message).toContain("Usage: /tier arbiter <provider>/<model>");
	});

	it("rejects a classifier model for chat tiers from the CLI", async () => {
		const chat = makeModel("openai-codex", "gpt-6.3-astra");
		const physical = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([chat, physical]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command } = await loadExtension();

		await command.handler("medius opencode-go/jev-1.14", ctx);
		await command.handler("medius opencode-go/jev-1.14:high", ctx);

		expect(readTierConfig()).toEqual({});
		expect(notifications.map((n) => n.level)).toEqual(["warning", "warning"]);
		expect(notifications[0]?.message).toContain("classifier model, not a chat model");
		expect(notifications[1]?.message).toContain("classifier model, not a chat model");
	});

	it("rejects a manually configured classifier target for a chat tier at route time", async () => {
		const physical = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([physical]);
		const ctx = createContext(registry, createUi().ui, false);
		const { tiers } = await loadExtension({
			withConfig: { maximus: { provider: "opencode-go", model: "jev-1.14" } },
		});

		await expect(async () => tiers.get("maximus")!.route(routeRequest("medium"), ctx)).rejects.toThrow(
			/classifier model, not an available physical chat model/,
		);
	});

	it("clears arbiter with clear and none while preserving chat tiers", async () => {
		const registry = createRegistry([]);
		for (const clearWord of ["clear", "none"]) {
			const { ui, notifications } = createUi();
			const ctx = createContext(registry, ui, false);
			const { command, provider } = await loadExtension({
				withConfig: {
					maximus: { provider: "p", model: "m" },
					arbiter: { provider: "opencode-go", model: "jev-1.14" },
				},
			});
			await command.handler(`arbiter ${clearWord}`, ctx);

			expect(readTierConfig()).toEqual({ maximus: { provider: "p", model: "m" } });
			expect(notifications[0]?.level).toBe("info");
			expect(notifications[0]?.message).toContain("Tier Arbiter cleared");
			expect(provider().filterAllModels!(provider().getAllModels())).toEqual([]);
		}
	});

	it("lists configured arbiter in the non-interactive tier output", async () => {
		const registry = createRegistry([]);
		const { ui, notifications } = createUi();
		const ctx = createContext(registry, ui, false);
		const { command } = await loadExtension({
			withConfig: {
				maximus: { provider: "p", model: "m", thinkingLevel: "high" },
				arbiter: { provider: "opencode-go", model: "jev-1.14" },
			},
		});

		await command.handler("", ctx);

		expect(notifications[0]?.message).toContain("Tier Maximus: p/m:high");
		expect(notifications[0]?.message).toContain("Tier Arbiter: opencode-go/jev-1.14");
	});

	it("opens a classifier picker for arbiter, saves without a thinking page, and returns to the tier page", async () => {
		const physical = makeClassifier("opencode-go", "jev-1.14");
		const other = makeClassifier("typesafe", "jev-latest", { input: ["text", "image"] });
		const self = makeClassifier("tier", "arbiter");
		const registry = createRegistry([physical, other, self]);
		const { ui, selects, notifications } = createUi([
			"Tier Arbiter → (not set)",
			"opencode-go/jev-1.14",
			undefined,
		]);
		const ctx = createContext(registry, ui, true);
		const { command, provider } = await loadExtension();

		await command.handler("", ctx);

		expect(selects.map((select) => select.title)).toEqual([
			"Tier models — select a tier to change",
			"Classifier model for Tier Arbiter",
			"Tier models — select a tier to change",
		]);
		expect(selects[0]?.options).toEqual([
			"Tier Automatus → automatic (via Tier Arbiter)",
			"Tier Maximus → (not set)",
			"Tier Medius → (not set)",
			"Tier Minimus → (not set)",
			"Tier Arbiter → (not set)",
		]);
		expect(selects[1]?.options).toEqual([
			"(none — leave empty)",
			"opencode-go/jev-1.14",
			"typesafe/jev-latest",
		]);
		expect(selects[2]?.options[4]).toBe("Tier Arbiter → opencode-go/jev-1.14");
		expect(ui.custom).not.toHaveBeenCalled();
		expect(notifications).toHaveLength(1);
		expect(notifications[0]?.message).toContain("Tier Arbiter → opencode-go/jev-1.14");
		expect(readTierConfig()).toEqual({ arbiter: { provider: "opencode-go", model: "jev-1.14" } });
		expect(provider().filterAllModels!(provider().getAllModels())).toHaveLength(1);
	});

	it("clears arbiter from the picker with the none option", async () => {
		const physical = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([physical]);
		const { ui, selects, notifications } = createUi([
			"Tier Arbiter → opencode-go/jev-1.14",
			"(none — leave empty)",
			undefined,
		]);
		const ctx = createContext(registry, ui, true);
		const { command, provider } = await loadExtension({
			withConfig: {
				maximus: { provider: "p", model: "m" },
				arbiter: { provider: "opencode-go", model: "jev-1.14" },
			},
		});

		await command.handler("", ctx);

		expect(selects[0]?.options[4]).toBe("Tier Arbiter → opencode-go/jev-1.14");
		expect(selects[1]?.options).toEqual(["(none — leave empty)", "opencode-go/jev-1.14"]);
		expect(selects[2]?.options[4]).toBe("Tier Arbiter → (not set)");
		expect(notifications[0]?.message).toContain("Tier Arbiter cleared");
		expect(readTierConfig()).toEqual({ maximus: { provider: "p", model: "m" } });
		expect(provider().filterAllModels!(provider().getAllModels())).toEqual([]);
	});

	it("returns to the tier page when Esc is pressed on the arbiter classifier picker", async () => {
		const physical = makeClassifier("opencode-go", "jev-1.14");
		const registry = createRegistry([physical]);
		const { ui, selects, notifications } = createUi([
			"Tier Arbiter → (not set)",
			undefined,
			undefined,
		]);
		const ctx = createContext(registry, ui, true);
		const { command } = await loadExtension();

		await command.handler("", ctx);

		expect(selects.map((select) => select.title)).toEqual([
			"Tier models — select a tier to change",
			"Classifier model for Tier Arbiter",
			"Tier models — select a tier to change",
		]);
		expect(ui.custom).not.toHaveBeenCalled();
		expect(notifications).toHaveLength(0);
		expect(readTierConfig()).toEqual({});
	});
});
