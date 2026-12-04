/**
 * Type-only shape mirrored by scripts/check-features.mjs. Each feature's
 * `src/<feature>/provenance.json` is the authoritative record; this file exists so feature code
 * and tests can name the shape without importing the validator.
 */
export interface FeatureManifest {
	schemaVersion: 1;
	/** Must equal the directory name and the FeatureModule.id. */
	feature: string;
	title: string;
	status: "active" | "hidden";
	/** "reference" features must list every evaluated reference; "native" features explain why none applies. */
	origin: "reference" | "native";
	/** Required when origin is "native". */
	nativeRationale?: string;
	registration: {
		replaceable: boolean;
		hidden: boolean;
	};
	references: FeatureReference[];
	/** Repo-relative test paths; every path must exist. */
	tests: string[];
	/** Dotted settings paths owned by the feature, e.g. "features.task.maxConcurrent". */
	settings: string[];
	/** Custom entry types owned by the feature, e.g. "task.run". */
	sessionEntries: string[];
	/** Every tool the feature registers. */
	tools: FeatureToolDeclaration[];
	/** Slash commands the feature registers. */
	commands: string[];
	/** Job kinds the feature starts, e.g. "task.subagent". */
	jobs: string[];
}

export interface FeatureReference {
	repo: "senpi" | "oh-my-pi" | "pi";
	/** Full 40-hex commit. Must equal scripts/foundation/references.json, or set historical: true. */
	commit: string;
	/** Repo-relative paths read at that commit. */
	paths: string[];
	/**
	 * `reuse-openzen` is a contract-plan category for changing an existing OpenZen
	 * implementation; it does not appear in a feature manifest, which cites external repos.
	 */
	decision: "reuse-reference" | "adapt-design" | "rewrite-from-design" | "reject";
	license: "MIT";
	/** What OpenZen changed or will change relative to the reference. Required for every non-reject row. */
	deviations: string[];
	/** For reuse-reference: the OpenZen file(s) that contain the adapted code. */
	adaptedPaths?: string[];
	/** For reuse-reference: the attribution line added to THIRD-PARTY-NOTICES.txt. */
	attribution?: string;
	/** Why this decision; required for reject and rewrite rows. */
	notes: string;
	/** A reference read at a commit that is no longer the pinned scan commit. */
	historical?: boolean;
}

export interface FeatureToolDeclaration {
	name: string;
	approval: "read" | "write" | "exec";
	target: "path" | "command" | "network" | "session" | "ui" | "subagent" | "none";
	/**
	 * How the target is derived. `"args"` is the default: the target comes from the tool arguments.
	 * `"hook"` means the tool supplies `approvalCacheTargets`; required for session and ui targets
	 * at every approval tier, because neither kind has a default args derivation.
	 */
	targetDerivation?: "args" | "hook";
}
