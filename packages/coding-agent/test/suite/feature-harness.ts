import type { FauxModelDefinition } from "@openzenhq/pi-ai/compat";
import {
	type ApprovalChoice,
	type ApprovalPrompt,
	type ApprovalPromptRequest,
	type FeatureTrust,
	getApprovalDeclaration,
	resolveToolApprovalTier,
} from "../../src/core/approval.ts";
import type { ExtensionFormRequest, ExtensionFormResult } from "../../src/core/extensions/types.ts";
import {
	type FeatureSessionEntry,
	type FeatureSessionReadResult,
	setFeatureSessionEntryDefinitionsForTests,
} from "../../src/core/feature-session-entries.ts";
import { FEATURE_SESSION_ENTRIES } from "../../src/core/feature-session-entries-registry.ts";
import {
	type FeatureSettingsDefinitionLike,
	setFeatureSettingsDefinitionsForTests,
} from "../../src/core/feature-settings.ts";
import { FEATURE_SETTINGS } from "../../src/core/feature-settings-registry.ts";
import type { JobEvent } from "../../src/core/jobs/types.ts";
import type { SessionManager } from "../../src/core/session-manager.ts";
import type { ApprovalMode, Settings } from "../../src/core/settings-manager.ts";
import type { FeatureManifest } from "../../src/extensions/feature-manifest.ts";
import type { FeatureModule } from "../../src/extensions/index.ts";
import { createHarness, createTestUiContext, type Harness } from "./harness.ts";

class ScriptedApprovalPrompt implements ApprovalPrompt {
	readonly requests: ApprovalPromptRequest[] = [];
	private readonly choices: readonly ApprovalChoice[];
	private index = 0;

	constructor(choices: readonly ApprovalChoice[]) {
		this.choices = choices;
	}

	isAvailable(): boolean {
		return true;
	}

	async request(request: ApprovalPromptRequest): Promise<ApprovalChoice> {
		this.requests.push(request);
		if (this.choices.length === 0) return "deny";
		const choice = this.choices[Math.min(this.index, this.choices.length - 1)] ?? "deny";
		this.index++;
		return choice;
	}
}

export interface FeatureHarnessOptionsBase {
	feature: FeatureModule;
	manifest?: FeatureManifest;
	/** Defaults to `{ hasFeatureId: (id) => id === feature.id }`. */
	featureTrust?: FeatureTrust;
	models?: FauxModelDefinition[];
	settings?: Partial<Settings>;
	approvalMode?: ApprovalMode;
	/** Scripted answers, consumed in order; the last one repeats. Default: deny. */
	approvalChoices?: readonly ApprovalChoice[];
	sessionManager?: SessionManager;
	/**
	 * Test-only definitions seam for fixture feature settings. Production uses FEATURE_SETTINGS;
	 * the harness installs these for the lifetime of the harness and restores them on cleanup.
	 */
	settingsDefinitions?: readonly FeatureSettingsDefinitionLike[];
	/** Test-only entry definitions used by `assertManifest()`. */
	sessionEntryDefinitions?: readonly FeatureSessionEntry[];
}

export interface FeatureHarnessBase extends Harness {
	feature: FeatureModule;
	manifest?: FeatureManifest;
	approvalRequests: ApprovalPromptRequest[];
	jobEvents: JobEvent[];
	/** Asserts every manifest tool is registered and every settings/entry declaration resolves. */
	assertManifest(): void;
	/** Reads the feature's typed entries on the active branch. */
	readEntries<T>(definition: FeatureSessionEntry<T>): FeatureSessionReadResult<T>;
}

/** M3 adds scripted forms on top of the M2 base. */
export interface FeatureHarnessOptions extends FeatureHarnessOptionsBase {
	/** Scripted form results, consumed in order; the last one repeats. */
	formResults?: readonly ExtensionFormResult[];
}

export interface FeatureHarness extends FeatureHarnessBase {
	/** Every form request the feature made, in order. */
	formRequests: ExtensionFormRequest[];
}

function assertFeatureManifest(
	harness: Harness,
	options: FeatureHarnessOptionsBase,
	trust: FeatureTrust,
	settingsDefinitions: readonly FeatureSettingsDefinitionLike[],
	sessionEntryDefinitions: readonly FeatureSessionEntry[],
): void {
	const manifest = options.manifest;
	if (!manifest) throw new Error("Feature harness has no manifest to assert");
	if (manifest.feature !== options.feature.id) {
		throw new Error(`Manifest feature ${manifest.feature} does not match ${options.feature.id}`);
	}
	const expectedPath = `builtin:${options.feature.id}`;
	const tools = harness.session.getAllTools();
	for (const declared of manifest.tools) {
		const info = tools.find((candidate) => candidate.name === declared.name);
		if (!info) throw new Error(`Manifest tool ${declared.name} is not registered`);
		if (info.sourceInfo.path !== expectedPath || info.sourceInfo.source !== "builtin") {
			throw new Error(`Manifest tool ${declared.name} is not loaded as ${expectedPath} (${info.sourceInfo.path})`);
		}
		const definition = harness.session.getToolDefinition(declared.name);
		if (!definition) throw new Error(`Manifest tool ${declared.name} has no definition`);
		const tier = getApprovalDeclaration(definition)?.tier ?? "exec";
		if (tier !== declared.approval) {
			throw new Error(`Manifest tool ${declared.name} declares ${declared.approval}, registered ${tier}`);
		}
		const target = definition.target ?? "none";
		if (target !== declared.target) {
			throw new Error(`Manifest tool ${declared.name} declares target ${declared.target}, registered ${target}`);
		}
		if ((declared.target === "session" || declared.target === "ui") && declared.targetDerivation !== "hook") {
			throw new Error(`Manifest tool ${declared.name} targets ${declared.target} without targetDerivation "hook"`);
		}
		if (declared.targetDerivation === "hook" && typeof definition.approvalCacheTargets !== "function") {
			throw new Error(`Manifest tool ${declared.name} declares a hook target but has no approvalCacheTargets`);
		}
		const resolvedTier = resolveToolApprovalTier(definition, info.sourceInfo, trust);
		if (resolvedTier !== declared.approval) {
			throw new Error(
				`Manifest tool ${declared.name} resolves to ${resolvedTier}; the injected feature trust did not apply`,
			);
		}
	}

	for (const path of manifest.settings) {
		const [root, namespace, key] = path.split(".");
		if (root !== "features" || !namespace || !key) {
			throw new Error(`Manifest setting ${path} is not features.<namespace>.<key>`);
		}
		const definition = settingsDefinitions.find((candidate) => candidate.namespace === namespace);
		if (!definition) throw new Error(`Manifest setting ${path} has no registered or fixture definition`);
		if (!Object.hasOwn(definition.schema.properties, key)) {
			throw new Error(`Manifest setting ${path} is absent from the fixture schema`);
		}
	}

	for (const customType of manifest.sessionEntries) {
		if (!sessionEntryDefinitions.some((definition) => definition.customType === customType)) {
			throw new Error(`Manifest session entry ${customType} has no registered or fixture definition`);
		}
	}

	const registeredCommands = new Set(
		harness.session.extensionRunner.getRegisteredCommands().map((command) => command.name),
	);
	for (const command of manifest.commands) {
		if (!registeredCommands.has(command)) {
			throw new Error(`Manifest command ${command} is not registered`);
		}
	}

	for (const job of manifest.jobs) {
		if (!job.startsWith(`${options.feature.id}.`) && !job.startsWith("core.")) {
			throw new Error(`Manifest job ${job} is not owned by ${options.feature.id}`);
		}
	}
}

export async function createFeatureHarness(options: FeatureHarnessOptions): Promise<FeatureHarness> {
	const trust: FeatureTrust = options.featureTrust ?? {
		hasFeatureId: (id) => id === options.feature.id,
	};
	// The registry is empty until the first feature; the cast types the future definitions.
	const productionSettings = Object.values(FEATURE_SETTINGS) as readonly FeatureSettingsDefinitionLike[];
	const settingsDefinitions: readonly FeatureSettingsDefinitionLike[] = [
		...productionSettings,
		...(options.settingsDefinitions ?? []),
	];
	const sessionEntryDefinitions: readonly FeatureSessionEntry[] = [
		...Object.values(FEATURE_SESSION_ENTRIES),
		...(options.sessionEntryDefinitions ?? []),
	];
	// Install the production definitions plus the fixture's; production tests use the same map.
	const restoreDefinitions = setFeatureSettingsDefinitionsForTests(
		Object.fromEntries(settingsDefinitions.map((definition) => [definition.namespace, definition])),
	);
	const restoreEntryDefinitions = setFeatureSessionEntryDefinitionsForTests(
		Object.fromEntries(sessionEntryDefinitions.map((definition) => [definition.customType, definition])),
	);
	const prompt = new ScriptedApprovalPrompt(options.approvalChoices ?? ["deny"]);
	const formRequests: ExtensionFormRequest[] = [];
	const uiContext = createTestUiContext(
		{},
		{
			formResponses: options.formResults,
			formRequests,
			fallbackFormResult: { status: "unavailable", reason: "headless" },
		},
	);

	let harness: Harness;
	try {
		harness = await createHarness({
			models: options.models,
			settings: {
				...options.settings,
				...(options.approvalMode === undefined ? {} : { approvalMode: options.approvalMode }),
			},
			extensionFactories: [{ path: `builtin:${options.feature.id}`, factory: options.feature.factory }],
			featureTrust: trust,
			sessionManager: options.sessionManager,
		});
	} catch (error) {
		restoreEntryDefinitions();
		restoreDefinitions();
		throw error;
	}

	const jobEvents: JobEvent[] = [];
	const unsubscribeJobs = harness.session.jobRegistry.subscribe((event) => jobEvents.push(event));
	try {
		await harness.session.bindExtensions({ approvalPrompt: prompt, uiContext, mode: "tui" });
	} catch (error) {
		unsubscribeJobs();
		restoreEntryDefinitions();
		restoreDefinitions();
		harness.cleanup();
		throw error;
	}

	const cleanup = () => {
		unsubscribeJobs();
		try {
			harness.cleanup();
		} finally {
			restoreEntryDefinitions();
			restoreDefinitions();
		}
	};

	return {
		...harness,
		feature: options.feature,
		...(options.manifest === undefined ? {} : { manifest: options.manifest }),
		approvalRequests: prompt.requests,
		formRequests,
		jobEvents,
		assertManifest: () =>
			assertFeatureManifest(harness, options, trust, settingsDefinitions, sessionEntryDefinitions),
		readEntries<T>(definition: FeatureSessionEntry<T>): FeatureSessionReadResult<T> {
			return harness.session.extensionSession.entries(definition);
		},
		cleanup,
	};
}
