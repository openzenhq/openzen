import { describe, expect, it } from "vitest";
import { AuthStorage } from "../../src/core/auth-storage.ts";
import { createExtensionRuntime } from "../../src/core/extensions/loader.ts";
import { ExtensionRunner } from "../../src/core/extensions/runner.ts";
import type {
	ExtensionActions,
	ExtensionContextActions,
	ExtensionSessionContext,
} from "../../src/core/extensions/types.ts";
import { noOpJobRegistry } from "../../src/core/jobs/registry.ts";
import type { JobRegistry } from "../../src/core/jobs/types.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import type { Settings } from "../../src/core/settings-manager.ts";
import { createInMemoryModelRegistry } from "../model-runtime-test-utils.ts";

function extensionActions(): ExtensionActions {
	return {
		sendMessage: () => {},
		sendUserMessage: () => {},
		appendEntry: () => {},
		setSessionName: () => {},
		getSessionName: () => undefined,
		setLabel: () => {},
		getActiveTools: () => [],
		getAllTools: () => [],
		getSettings: () => ({}),
		getFeatureSettings: () => ({}) as never,
		setFeatureSettings: async () => ({ kind: "saved" }) as const,
		setActiveTools: () => {},
		refreshTools: () => {},
		getCommands: () => [],
		setModel: async () => false,
		getThinkingLevel: () => "off",
		setThinkingLevel: () => {},
	};
}

function contextActions(overrides: Partial<ExtensionContextActions> = {}): ExtensionContextActions {
	return {
		getModel: () => undefined,
		getScopedModels: () => [],
		getAgentDir: () => "C:/agent",
		getSettings: () => ({}),
		getSession: () => ({}) as ExtensionSessionContext,
		getJobRegistry: () => noOpJobRegistry,
		isIdle: () => true,
		isProjectTrusted: () => true,
		getSignal: () => undefined,
		abort: () => {},
		hasPendingMessages: () => false,
		shutdown: () => {},
		getContextUsage: () => undefined,
		compact: () => {},
		getSystemPrompt: () => "",
		...overrides,
	};
}

async function createRunner(cwd = "C:/workspace") {
	const sessionManager = SessionManager.inMemory(cwd);
	const modelRegistry = await createInMemoryModelRegistry(AuthStorage.inMemory());
	const runner = new ExtensionRunner([], createExtensionRuntime(), cwd, sessionManager, modelRegistry);
	return { runner, sessionManager, modelRegistry };
}

describe("extension context capabilities", () => {
	it("keeps hand-built runners valid with safe defaults", async () => {
		const { runner } = await createRunner();
		const ctx = runner.createContext();

		expect(ctx.agentDir).toBe("C:/workspace");
		expect(ctx.settings).toEqual({});
		expect(Object.isFrozen(ctx.settings)).toBe(true);
		expect(ctx.jobs).toBe(noOpJobRegistry);
		expect(ctx.jobs.getLiveness()).toEqual({ running: 0, queued: 0, byKind: {} });
		let ran = false;
		const handle = ctx.jobs.start({
			kind: "core.test",
			label: "x",
			run: () => {
				ran = true;
				return { content: [] };
			},
		});
		expect(handle.status()).toBe("cancelled");
		expect(handle.outcome()).toEqual({
			status: "cancelled",
			reason: "No job registry is bound to this extension context",
		});
		expect(await handle.wait()).toEqual({
			status: "cancelled",
			reason: "No job registry is bound to this extension context",
		});
		expect(ran).toBe(false);
		expect(() => ctx.session.id).toThrow(/not bound/);
		expect(() => ctx.session.getName()).toThrow(/not bound/);
		expect(() => ctx.session.append({} as never, {} as never)).toThrow(/not bound/);
	});

	it("eagerly snapshots agentDir and settings for each context", async () => {
		const { runner } = await createRunner();
		const settings: Settings = { theme: "dark" };
		const session = { id: "session-1" } as ExtensionSessionContext;
		const jobs = { ...noOpJobRegistry, getLiveness: () => ({ running: 3, queued: 0, byKind: {} }) };
		runner.bindCore(
			extensionActions(),
			contextActions({
				getAgentDir: () => "C:/resolved-agent",
				getSettings: () => structuredClone(settings),
				getSession: () => session,
				getJobRegistry: () => jobs,
			}),
		);

		const ctx = runner.createContext();
		settings.theme = "light";

		expect(ctx.agentDir).toBe("C:/resolved-agent");
		expect(ctx.settings).toEqual({ theme: "dark" });
		expect(ctx.session).toBe(session);
		expect(ctx.jobs).toBe(jobs);
		expect(ctx.jobs.getLiveness().running).toBe(3);

		const next = runner.createContext();
		expect(next.settings).toEqual({ theme: "light" });
	});

	it("guards session and jobs after invalidation but keeps eager values", async () => {
		const { runner } = await createRunner();
		runner.bindCore(
			extensionActions(),
			contextActions({
				getAgentDir: () => "C:/agent",
				getSettings: () => ({ theme: "dark" }),
			}),
		);
		const ctx = runner.createContext();
		expect(ctx.agentDir).toBe("C:/agent");

		runner.invalidate("stale context");

		expect(ctx.agentDir).toBe("C:/agent");
		expect(ctx.settings).toEqual({ theme: "dark" });
		expect(() => ctx.session).toThrow(/stale context/);
		expect(() => ctx.jobs).toThrow(/stale context/);
		expect(() => ctx.ui).toThrow(/stale context/);
	});

	it("inherits the four capabilities in tool contexts", async () => {
		const { runner } = await createRunner();
		const jobs: JobRegistry = noOpJobRegistry;
		const session = { id: "tool-session" } as ExtensionSessionContext;
		runner.bindCore(
			extensionActions(),
			contextActions({
				getAgentDir: () => "C:/tool-agent",
				getSettings: () => ({ theme: "dark" }),
				getSession: () => session,
				getJobRegistry: () => jobs,
			}),
		);

		const ctx = runner.createToolContext("call-1", undefined);

		expect(ctx.agentDir).toBe("C:/tool-agent");
		expect(ctx.settings).toEqual({ theme: "dark" });
		expect(ctx.session).toBe(session);
		expect(ctx.jobs).toBe(jobs);
		expect(ctx.tools).toEqual([]);
		expect(await ctx.executeTool("missing", {})).toMatchObject({ isError: true });
	});

	it("uses the bound session facade through command contexts", async () => {
		const { runner } = await createRunner();
		runner.bindCore(
			extensionActions(),
			contextActions({
				getSession: () => ({ id: "command-session" }) as ExtensionSessionContext,
			}),
		);
		runner.bindCommandContext();

		const ctx = runner.createCommandContext();
		expect(ctx.session.id).toBe("command-session");
	});
});
