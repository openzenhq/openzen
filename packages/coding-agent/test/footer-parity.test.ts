import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { resetCapabilitiesCache, setCapabilityOverrides } from "@openzenhq/pi-tui";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentSession } from "../src/core/agent-session.ts";
import type { ReadonlyFooterDataProvider } from "../src/core/footer-data-provider.ts";
import { FooterComponent, resolveStatusBarImplementation } from "../src/modes/interactive/components/footer.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

type AssistantUsage = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: { total: number };
};

interface SessionOptions {
	sessionName: string;
	modelId?: string;
	provider?: string;
	reasoning?: boolean;
	thinkingLevel?: string;
	usage?: AssistantUsage;
	contextPercent?: number;
	routedModel?: { model: { id: string }; thinkingLevel?: string };
}

function createSession(options: SessionOptions): AgentSession {
	const entries: Array<Record<string, unknown>> = [];
	if (options.usage) {
		entries.push({ type: "message", message: { role: "assistant", usage: options.usage } });
	}
	const session = {
		state: {
			model: {
				id: options.modelId ?? "deepseek-v4",
				provider: options.provider ?? "deepseek",
				contextWindow: 200_000,
				reasoning: options.reasoning ?? true,
			},
			thinkingLevel: options.thinkingLevel ?? "high",
		},
		sessionManager: {
			getEntries: () => entries,
			getEntryCount: () => entries.length,
			getSessionId: () => "parity-session",
			getLeafId: () => null,
			getSessionName: () => options.sessionName,
			getCwd: () => "/work/project",
		},
		getContextUsage: () => ({ contextWindow: 200_000, percent: options.contextPercent ?? 12.3 }),
		routedModel: options.routedModel,
		modelRuntime: { isUsingSubscription: () => false },
	};
	return session as unknown as AgentSession;
}

function footerData(providerCount: number, statuses: Map<string, string> = new Map()): ReadonlyFooterDataProvider {
	return {
		getGitBranch: () => "main",
		getExtensionStatuses: () => statuses,
		getAvailableProviderCount: () => providerCount,
		onBranchChange: () => () => {},
	} as unknown as ReadonlyFooterDataProvider;
}

const USAGE: AssistantUsage = {
	input: 12_480,
	output: 3_210,
	cacheRead: 8_100,
	cacheWrite: 0,
	cost: { total: 0.421 },
};

interface Scenario {
	id: string;
	footer: () => FooterComponent;
	experimental?: boolean;
}

const scenarios: Scenario[] = [
	{
		id: "baseline",
		footer: () => {
			const footer = new FooterComponent(createSession({ sessionName: "baseline", usage: USAGE }), footerData(1));
			footer.setApprovalMode({ mode: "write", source: "global" });
			return footer;
		},
	},
	{
		id: "approval-default",
		footer: () => {
			const footer = new FooterComponent(createSession({ sessionName: "", usage: USAGE }), footerData(1));
			footer.setApprovalMode({ mode: "always-ask", source: "default" });
			return footer;
		},
	},
	{
		id: "cjk-wide",
		footer: () => {
			const footer = new FooterComponent(
				createSession({
					sessionName: "한글".repeat(30),
					modelId: "模".repeat(30),
					provider: "공급자",
					usage: USAGE,
					contextPercent: 95.5,
				}),
				footerData(2),
			);
			footer.setApprovalMode({ mode: "always-ask", source: "default" });
			return footer;
		},
	},
	{
		id: "context-warning",
		footer: () => {
			const footer = new FooterComponent(
				createSession({ sessionName: "", usage: USAGE, contextPercent: 75.5 }),
				footerData(1),
			);
			footer.setApprovalMode({ mode: "write", source: "global" });
			return footer;
		},
	},
	{
		id: "extension-statuses",
		footer: () => {
			const footer = new FooterComponent(
				createSession({ sessionName: "", usage: USAGE }),
				footerData(
					1,
					new Map([
						["z-last", "last"],
						["a-first", "first\nline"],
						["m-mid", "mid"],
					]),
				),
			);
			footer.setApprovalMode({ mode: "write", source: "global" });
			return footer;
		},
	},
	{
		id: "provider-fallback",
		footer: () => {
			const footer = new FooterComponent(
				createSession({
					sessionName: "",
					modelId: "gpt-5.6-luna-very-long-name",
					provider: "provider-with-long-name",
					reasoning: false,
					usage: USAGE,
				}),
				footerData(2),
			);
			footer.setApprovalMode({ mode: "write", source: "global" });
			return footer;
		},
	},
	{
		id: "routed-model",
		footer: () => {
			const footer = new FooterComponent(
				createSession({
					sessionName: "",
					modelId: "auto",
					usage: USAGE,
					routedModel: { model: { id: "gpt-5.6-luna" }, thinkingLevel: "medium" },
				}),
				footerData(1),
			);
			footer.setApprovalMode({ mode: "write", source: "global" });
			return footer;
		},
	},
	{
		id: "no-usage",
		footer: () => {
			const footer = new FooterComponent(createSession({ sessionName: "" }), footerData(1));
			footer.setApprovalMode({ mode: "always-ask", source: "default" });
			return footer;
		},
	},
	{
		id: "long-pwd",
		footer: () => {
			const footer = new FooterComponent(
				createSession({
					sessionName: "a-very-long-session-name-that-pushes-the-pwd-line-over-the-width",
					usage: USAGE,
				}),
				footerData(1),
			);
			footer.setApprovalMode({ mode: "write", source: "global" });
			return footer;
		},
	},
	{
		id: "experimental-xp",
		experimental: true,
		footer: () => {
			const footer = new FooterComponent(createSession({ sessionName: "baseline", usage: USAGE }), footerData(1));
			footer.setApprovalMode({ mode: "write", source: "global" });
			return footer;
		},
	},
];

const WIDTHS = [40, 60, 80, 93, 100, 120] as const;
const FIXTURE_PATH = fileURLToPath(new URL("./fixtures/footer-parity.json", import.meta.url));
const UPDATE = process.env.OPENZEN_UPDATE_FOOTER_FIXTURES === "1";

type FooterMode = "legacy" | "segments";

function renderWith(footer: FooterComponent, width: number, mode: FooterMode, experimental: boolean): string[] {
	const savedMode = process.env.OPENZEN_UI_STATUSBAR;
	const savedExperimental = process.env.OPENZEN_EXPERIMENTAL;
	process.env.OPENZEN_UI_STATUSBAR = mode;
	if (experimental) process.env.OPENZEN_EXPERIMENTAL = "1";
	else delete process.env.OPENZEN_EXPERIMENTAL;
	try {
		return footer.render(width);
	} finally {
		if (savedMode === undefined) delete process.env.OPENZEN_UI_STATUSBAR;
		else process.env.OPENZEN_UI_STATUSBAR = savedMode;
		if (savedExperimental === undefined) delete process.env.OPENZEN_EXPERIMENTAL;
		else process.env.OPENZEN_EXPERIMENTAL = savedExperimental;
	}
}

let fixtures: Record<string, string[]> = {};
let savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
	savedEnv = {
		TERM: process.env.TERM,
		OPENZEN_TRUE_COLOR: process.env.OPENZEN_TRUE_COLOR,
		NO_COLOR: process.env.NO_COLOR,
		OPENZEN_ASCII: process.env.OPENZEN_ASCII,
		OPENZEN_EXPERIMENTAL: process.env.OPENZEN_EXPERIMENTAL,
	};
	process.env.TERM = "xterm-256color";
	process.env.OPENZEN_TRUE_COLOR = "1";
	delete process.env.NO_COLOR;
	delete process.env.OPENZEN_ASCII;
	setCapabilityOverrides({});
	resetCapabilitiesCache();
	initTheme("dark", false);
	if (existsSync(FIXTURE_PATH)) {
		fixtures = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as Record<string, string[]>;
	}
});

afterAll(() => {
	for (const [key, value] of Object.entries(savedEnv)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	setCapabilityOverrides({});
	resetCapabilitiesCache();
	initTheme("dark", false);
	if (UPDATE) {
		mkdirSync(dirname(FIXTURE_PATH), { recursive: true });
		writeFileSync(FIXTURE_PATH, `${JSON.stringify(fixtures, null, "\t")}\n`);
	}
});

describe("footer status bar implementation", () => {
	it("defaults to segments and keeps legacy opt-in", () => {
		expect(resolveStatusBarImplementation({})).toBe("segments");
		expect(resolveStatusBarImplementation({ OPENZEN_UI_STATUSBAR: "segments" })).toBe("segments");
		expect(resolveStatusBarImplementation({ OPENZEN_UI_STATUSBAR: "legacy" })).toBe("legacy");
		expect(resolveStatusBarImplementation({ OPENZEN_UI_STATUSBAR: "unexpected" })).toBe("segments");
	});
});

describe("footer legacy/segment parity", () => {
	for (const scenario of scenarios) {
		for (const width of WIDTHS) {
			it(`${scenario.id} at ${width} columns`, () => {
				const legacy = renderWith(scenario.footer(), width, "legacy", scenario.experimental ?? false);
				const segments = renderWith(scenario.footer(), width, "segments", scenario.experimental ?? false);
				const key = `${scenario.id}/${width}`;

				expect(segments).toEqual(legacy);

				if (UPDATE) {
					fixtures[key] = legacy;
				} else {
					expect(fixtures[key]).toBeDefined();
					expect(legacy).toEqual(fixtures[key]);
				}
			});
		}
	}

	it("matches legacy at every width from 0 through 130", () => {
		for (const scenario of scenarios) {
			for (let width = 0; width <= 130; width++) {
				const legacy = renderWith(scenario.footer(), width, "legacy", scenario.experimental ?? false);
				const segments = renderWith(scenario.footer(), width, "segments", scenario.experimental ?? false);
				expect(segments, `${scenario.id} at ${width} columns`).toEqual(legacy);
			}
		}
	});
});
