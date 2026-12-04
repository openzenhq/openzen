import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SyntaxKind } from "typescript/unstable/ast";
import {
	isArrayLiteralExpression,
	isAsExpression,
	isComputedPropertyName,
	isIdentifier,
	isNewExpression,
	isObjectLiteralExpression,
	isParenthesizedExpression,
	isPropertyAssignment,
	isSatisfiesExpression,
	isStringLiteral,
	isVariableDeclaration,
} from "typescript/unstable/ast/is";
import { forEachNode, openSourceProgram } from "./lib/ts-scan.mjs";

const SOURCE_DIR = ["packages", "coding-agent", "src"];
const FEATURE_IDS_PATH = [...SOURCE_DIR, "extensions", "feature-ids.ts"];
const EXTENSIONS_INDEX_PATH = [...SOURCE_DIR, "extensions", "index.ts"];
const BUILTIN_TOOLS_PATH = [...SOURCE_DIR, "core", "tools", "builtin-tools.ts"];
const SETTINGS_REGISTRY_PATH = [...SOURCE_DIR, "core", "feature-settings-registry.ts"];
const SESSION_REGISTRY_PATH = [...SOURCE_DIR, "core", "feature-session-entries-registry.ts"];
const REFERENCES_PATH = ["scripts", "foundation", "references.json"];
const SETTINGS_BASELINE_PATH = ["scripts", "foundation", "settings-keys.json"];
const SESSION_BASELINE_PATH = ["scripts", "foundation", "feature-session-entries.json"];

const FEATURE_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const RESERVED_FEATURE_IDS = new Set([
	"bun",
	"cli",
	"core",
	"extensions",
	"experimental",
	"modes",
	"utils",
	"migrations",
	"main",
	"index",
	"package-manager-cli",
	"rpc-entry",
	"codemode",
	"tool-search",
	"mcp",
]);
const REPOSITORIES = new Set(["senpi", "oh-my-pi", "pi"]);
const DECISIONS = new Set(["reuse-reference", "adapt-design", "rewrite-from-design", "reject"]);
const APPROVAL_TIERS = new Set(["read", "write", "exec"]);
const TARGET_KINDS = new Set(["path", "command", "network", "session", "ui", "subagent", "none"]);
const TARGET_DERIVATIONS = new Set(["args", "hook"]);
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;

function problem(kind, detail) {
	return { kind, detail };
}

function relativePath(root, file) {
	return relative(root, file).replaceAll("\\", "/");
}

function isObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
	return typeof value === "string" && value.trim().length > 0;
}

function isStringArray(value, { nonEmpty = false } = {}) {
	return (
		Array.isArray(value) &&
		(nonEmpty ? value.length > 0 : true) &&
		value.every((entry) => isNonEmptyString(entry))
	);
}

function safeRelativePath(value) {
	if (!isNonEmptyString(value) || value.startsWith("/") || value.startsWith("\\")) return false;
	if (/^[A-Za-z]:[\\/]/.test(value)) return false;
	const segments = value.split(/[\\/]/);
	return segments.every((segment) => segment !== "" && segment !== ".." && segment !== ".");
}

function existsUnder(root, path) {
	if (!safeRelativePath(path)) return false;
	return existsSync(join(root, ...path.split(/[\\/]/)));
}

function readJsonFile(file, missingKind, invalidKind, label, problems) {
	if (!existsSync(file)) {
		problems.push(problem(missingKind, `${label} (${file}) is missing`));
		return undefined;
	}
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		problems.push(
			problem(invalidKind, `${label} (${file}): ${error instanceof Error ? error.message : String(error)}`),
		);
		return undefined;
	}
}

function findVariable(sourceFile, name) {
	let found;
	forEachNode(sourceFile, (node) => {
		if (found) return;
		if (isVariableDeclaration(node) && isIdentifier(node.name) && node.name.text === name) found = node;
	});
	return found;
}

/** Remove `as`, `satisfies`, and parentheses without evaluating anything. */
function unwrapExpression(node) {
	let current = node;
	while (
		current &&
		(isAsExpression(current) || isSatisfiesExpression(current) || isParenthesizedExpression(current))
	) {
		current = current.expression;
	}
	return current;
}

function propertyName(name) {
	if (isIdentifier(name)) return name.text;
	if (isStringLiteral(name)) return name.text;
	if (isComputedPropertyName(name) && isStringLiteral(name.expression)) return name.expression.text;
	return undefined;
}

function findObjectProperty(objectNode, name) {
	for (const property of objectNode.properties) {
		if (!isPropertyAssignment(property)) continue;
		if (propertyName(property.name) === name) return unwrapExpression(property.initializer);
	}
	return undefined;
}

function readFeatureIds(sourceFile, problems) {
	const declaration = findVariable(sourceFile, "FEATURE_IDS");
	const initializer = unwrapExpression(declaration?.initializer);
	if (!initializer || !isNewExpression(initializer) || !isIdentifier(initializer.expression)) {
		problems.push(problem("feature-ids-invalid", "FEATURE_IDS must be `new Set([...])`"));
		return [];
	}
	if (initializer.expression.text !== "Set") {
		problems.push(problem("feature-ids-invalid", "FEATURE_IDS must be a Set"));
		return [];
	}
	const argument = initializer.arguments[0];
	if (argument === undefined) return [];
	if (!isArrayLiteralExpression(argument)) {
		problems.push(problem("feature-ids-invalid", "FEATURE_IDS Set argument must be an array literal"));
		return [];
	}
	const ids = [];
	for (const element of argument.elements) {
		if (!isStringLiteral(element)) {
			problems.push(problem("feature-ids-invalid", "FEATURE_IDS entries must be string literals"));
			return [];
		}
		ids.push(element.text);
	}
	return ids;
}

function booleanProperty(objectNode, name) {
	const initializer = findObjectProperty(objectNode, name);
	if (initializer === undefined) return false;
	if (initializer.kind === SyntaxKind.TrueKeyword) return true;
	if (initializer.kind === SyntaxKind.FalseKeyword) return false;
	return undefined;
}

function readFeatureModules(sourceFile, problems) {
	const declaration = findVariable(sourceFile, "featureModules");
	const initializer = unwrapExpression(declaration?.initializer);
	if (!initializer || !isArrayLiteralExpression(initializer)) {
		problems.push(problem("feature-modules-invalid", "featureModules must be an array literal"));
		return [];
	}
	const modules = [];
	let invalid = false;
	for (const element of initializer.elements) {
		if (!isObjectLiteralExpression(element)) {
			invalid = true;
			continue;
		}
		const idNode = findObjectProperty(element, "id");
		if (!idNode || !isStringLiteral(idNode)) {
			invalid = true;
			continue;
		}
		const replaceable = booleanProperty(element, "replaceable");
		const hidden = booleanProperty(element, "hidden");
		if (replaceable === undefined || hidden === undefined) {
			invalid = true;
			continue;
		}
		modules.push({ id: idNode.text, replaceable, hidden });
	}
	if (invalid) {
		problems.push(
			problem("feature-modules-invalid", "every featureModules entry needs a string id and boolean flags"),
		);
	}
	return modules;
}

function readObjectKeys(sourceFile, variableName, problems, problemKind) {
	const declaration = findVariable(sourceFile, variableName);
	const initializer = unwrapExpression(declaration?.initializer);
	if (!initializer || !isObjectLiteralExpression(initializer)) {
		problems.push(problem(problemKind, `${variableName} must be an object literal`));
		return undefined;
	}
	const keys = new Set();
	for (const property of initializer.properties) {
		if (!isPropertyAssignment(property)) continue;
		const name = propertyName(property.name);
		if (name !== undefined) keys.add(name);
	}
	return keys;
}

function scanRegistry(root, problems) {
	for (const [path, label] of [
		[FEATURE_IDS_PATH, "feature-ids.ts"],
		[EXTENSIONS_INDEX_PATH, "extensions/index.ts"],
	]) {
		if (!existsSync(join(root, ...path))) problems.push(problem("feature-registry-missing", label));
	}
	if (!existsSync(join(root, ...BUILTIN_TOOLS_PATH))) {
		problems.push(problem("builtin-approvals-missing", "builtin-tools.ts"));
	}
	const files = [
		FEATURE_IDS_PATH,
		EXTENSIONS_INDEX_PATH,
		BUILTIN_TOOLS_PATH,
		SETTINGS_REGISTRY_PATH,
		SESSION_REGISTRY_PATH,
	]
		.map((path) => join(root, ...path))
		.filter((file) => existsSync(file));
	if (files.length === 0) {
		return {
			featureIds: [],
			featureModules: [],
			builtinTools: new Set(),
			settings: undefined,
			sessionEntries: undefined,
		};
	}
	let program;
	try {
		program = openSourceProgram({ root, files });
	} catch (error) {
		problems.push(problem("feature-scan-failed", error instanceof Error ? error.message : String(error)));
		return { featureIds: [], featureModules: [], builtinTools: new Set(), settings: undefined, sessionEntries: undefined };
	}
	try {
		const read = (path, member) => {
			const file = join(root, ...path);
			if (!existsSync(file)) return undefined;
			const sourceFile = program.getSourceFile(file);
			return member(sourceFile);
		};
		const featureIds = read(FEATURE_IDS_PATH, (sourceFile) => readFeatureIds(sourceFile, problems)) ?? [];
		const featureModules = read(EXTENSIONS_INDEX_PATH, (sourceFile) => readFeatureModules(sourceFile, problems)) ?? [];
		const builtinTools =
			read(BUILTIN_TOOLS_PATH, (sourceFile) =>
				readObjectKeys(sourceFile, "BUILTIN_TOOL_APPROVALS", problems, "builtin-approvals-invalid"),
			) ?? new Set();
		const settings = read(SETTINGS_REGISTRY_PATH, (sourceFile) =>
			readObjectKeys(sourceFile, "FEATURE_SETTINGS", problems, "settings-registry-unscannable"),
		);
		const sessionEntries = read(SESSION_REGISTRY_PATH, (sourceFile) =>
			readObjectKeys(sourceFile, "FEATURE_SESSION_ENTRIES", problems, "session-entries-registry-unscannable"),
		);
		return { featureIds, featureModules, builtinTools, settings, sessionEntries };
	} finally {
		program.close();
	}
}

function validateId(id, label, problems) {
	if (!FEATURE_ID_PATTERN.test(id)) {
		problems.push(problem("feature-id-invalid", `${label} ${id} is not kebab-case`));
	}
	if (RESERVED_FEATURE_IDS.has(id)) {
		problems.push(problem("feature-reserved-name", `${label} ${id} is reserved`));
	}
}

function collectManifests(root, problems) {
	const sourceDir = join(root, ...SOURCE_DIR);
	if (!existsSync(sourceDir)) {
		problems.push(problem("feature-source-missing", relativePath(root, sourceDir)));
		return { entries: [], presentDirs: new Set() };
	}
	const entries = [];
	const presentDirs = new Set();
	for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const file = join(sourceDir, entry.name, "provenance.json");
		if (!existsSync(file)) continue;
		presentDirs.add(entry.name);
		try {
			entries.push({ id: entry.name, manifest: JSON.parse(readFileSync(file, "utf8")), file });
		} catch (error) {
			problems.push(
				problem(
					"feature-manifest-json-invalid",
					`${relativePath(root, file)}: ${error instanceof Error ? error.message : String(error)}`,
				),
			);
		}
	}
	return { entries, presentDirs };
}

function loadReferences(root, problems) {
	const references = readJsonFile(
		join(root, ...REFERENCES_PATH),
		"references-missing",
		"references-invalid",
		"reference pins",
		problems,
	);
	if (references === undefined) return undefined;
	if (!isObject(references) || references.version !== 1 || !isObject(references.repositories)) {
		problems.push(problem("references-invalid", "references.json must be version 1 with repositories"));
		return undefined;
	}
	return references.repositories;
}

function loadSettingsBaseline(root, problems) {
	const baseline = readJsonFile(
		join(root, ...SETTINGS_BASELINE_PATH),
		"settings-baseline-missing",
		"settings-baseline-missing",
		"settings baseline",
		problems,
	);
	if (!isObject(baseline) || !isObject(baseline.keys)) {
		if (baseline !== undefined) {
			problems.push(problem("settings-baseline-missing", "settings-keys.json must contain keys"));
		}
		return undefined;
	}
	return new Set(Object.keys(baseline.keys));
}

function loadSessionBaseline(root) {
	const file = join(root, ...SESSION_BASELINE_PATH);
	if (!existsSync(file)) return undefined;
	try {
		const baseline = JSON.parse(readFileSync(file, "utf8"));
		if (!isObject(baseline) || !isObject(baseline.entries)) return undefined;
		return new Set(Object.keys(baseline.entries));
	} catch {
		return undefined;
	}
}

function readPackedRef(gitDirectory, ref) {
	const packedRefs = join(gitDirectory, "packed-refs");
	if (!existsSync(packedRefs)) return undefined;
	for (const line of readFileSync(packedRefs, "utf8").split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed.length === 0 || trimmed.startsWith("#") || trimmed.startsWith("^")) continue;
		const space = trimmed.indexOf(" ");
		if (space === -1) continue;
		if (trimmed.slice(space + 1) === ref) return trimmed.slice(0, space);
	}
	return undefined;
}

function readGitHead(repositoryDirectory) {
	const dotGit = join(repositoryDirectory, ".git");
	if (!existsSync(dotGit)) return undefined;
	try {
		const revParse = spawnSync("git", ["-C", repositoryDirectory, "rev-parse", "--verify", "HEAD"], {
			encoding: "utf8",
		});
		const resolved = typeof revParse.stdout === "string" ? revParse.stdout.trim() : "";
		if (revParse.status === 0 && COMMIT_PATTERN.test(resolved)) return resolved;

		let gitDirectory = dotGit;
		if (statSync(dotGit).isFile()) {
			const text = readFileSync(dotGit, "utf8").trim();
			if (!text.startsWith("gitdir: ")) return undefined;
			gitDirectory = resolve(dirname(dotGit), text.slice("gitdir: ".length).trim());
		}
		const head = readFileSync(join(gitDirectory, "HEAD"), "utf8").trim();
		if (!head.startsWith("ref: ")) return COMMIT_PATTERN.test(head) ? head : undefined;
		const ref = head.slice("ref: ".length).trim();
		const refFile = join(gitDirectory, ref);
		if (existsSync(refFile)) return readFileSync(refFile, "utf8").trim();
		return readPackedRef(gitDirectory, ref);
	} catch {
		return undefined;
	}
}

function validateReferenceRow(options) {
	const { row, root, referenceRoot, pins, pinsLoaded, problems, warnings, manifestPath } = options;
	const label = `${manifestPath}: reference`;
	if (!isObject(row)) {
		problems.push(problem("reference-invalid", `${label} must be an object`));
		return;
	}
	if (!REPOSITORIES.has(row.repo)) {
		problems.push(problem("reference-invalid", `${label} has an unknown repo ${String(row.repo)}`));
	}
	const pathsValid = isStringArray(row.paths, { nonEmpty: true }) && row.paths.every(safeRelativePath);
	if (!pathsValid) {
		problems.push(problem("reference-path-invalid", `${label} needs at least one repo-relative path`));
	}
	if (typeof row.commit !== "string" || !COMMIT_PATTERN.test(row.commit)) {
		problems.push(problem("reference-commit-invalid", `${label} commit must be 40 lowercase hex characters`));
	}
	if (row.historical !== undefined && typeof row.historical !== "boolean") {
		problems.push(problem("reference-invalid", `${label} historical must be a boolean`));
	}
	if (!DECISIONS.has(row.decision)) {
		problems.push(problem("reference-invalid", `${label} has an unknown decision ${String(row.decision)}`));
	}
	if (row.license !== "MIT") {
		problems.push(problem("reference-invalid", `${label} license must be MIT`));
	}

	const reject = row.decision === "reject";
	if (!reject && !isStringArray(row.deviations, { nonEmpty: true })) {
		problems.push(problem("reference-deviations-missing", `${label} needs deviations`));
	}
	if (row.decision === "reuse-reference") {
		if (!isStringArray(row.adaptedPaths, { nonEmpty: true })) {
			problems.push(problem("reference-adapted-paths-missing", `${label} needs adaptedPaths`));
		} else {
			for (const path of row.adaptedPaths) {
				if (!existsUnder(root, path)) {
					problems.push(problem("reference-adapted-path-missing", `${label} ${path}`));
				}
			}
		}
		if (!isNonEmptyString(row.attribution)) {
			problems.push(problem("reference-attribution-missing", `${label} needs attribution`));
		}
	}
	if ((row.decision === "reject" || row.decision === "rewrite-from-design") && !isNonEmptyString(row.notes)) {
		problems.push(problem("reference-notes-missing", `${label} needs notes`));
	}

	if (!row.historical && pinsLoaded) {
		const pinned = isObject(pins) && isObject(pins[row.repo]) ? pins[row.repo].commit : undefined;
		if (typeof pinned !== "string") {
			problems.push(problem("reference-pin-missing", `${label} repo ${String(row.repo)} is not pinned`));
		} else if (row.commit !== pinned) {
			problems.push(
				problem("reference-commit-not-pinned", `${label} commit ${String(row.commit)} does not match ${pinned}`),
			);
		}
	}

	if (referenceRoot && !row.historical && row.repo && COMMIT_PATTERN.test(row.commit ?? "")) {
		const repositoryDirectory = join(referenceRoot, row.repo);
		const head = readGitHead(repositoryDirectory);
		if (head === undefined) {
			warnings.push(`${label}: no readable HEAD in ${repositoryDirectory}; skipping path check`);
		} else if (head !== row.commit) {
			warnings.push(`${label}: checkout HEAD ${head} differs from ${row.commit}; skipping path check`);
		} else if (isStringArray(row.paths)) {
			for (const path of row.paths) {
				if (!existsUnder(repositoryDirectory, path)) {
					problems.push(problem("reference-path-missing", `${label} ${row.repo}/${path}`));
				}
			}
		}
	}
}

function validateManifest(options) {
	const {
		root,
		manifest,
		id,
		module,
		builtinTools,
		settingsBaseline,
		settingsRegistry,
		sessionBaseline,
		sessionRegistry,
		pins,
		pinsLoaded,
		referenceRoot,
		problems,
		warnings,
		claims,
	} = options;
	const file = join(root, ...SOURCE_DIR, id, "provenance.json");
	const manifestPath = relativePath(root, file);
	if (!isObject(manifest)) {
		problems.push(problem("manifest-invalid", `${manifestPath} must be an object`));
		return;
	}
	if (manifest.schemaVersion !== 1) {
		problems.push(problem("manifest-schema-version", `${manifestPath} schemaVersion must be 1`));
	}
	if (typeof manifest.feature !== "string") {
		problems.push(problem("manifest-invalid", `${manifestPath} feature must be a string`));
	} else if (manifest.feature !== id) {
		problems.push(
			problem("feature-directory-mismatch", `${manifestPath} feature ${manifest.feature} != directory ${id}`),
		);
	}
	if (!isNonEmptyString(manifest.title)) {
		problems.push(problem("manifest-invalid", `${manifestPath} title must be a non-empty string`));
	}
	if (manifest.status !== "active" && manifest.status !== "hidden") {
		problems.push(problem("manifest-status-invalid", `${manifestPath} status must be active or hidden`));
	}
	if (manifest.origin !== "reference" && manifest.origin !== "native") {
		problems.push(problem("manifest-origin-invalid", `${manifestPath} origin must be reference or native`));
	}

	const registration = isObject(manifest.registration) ? manifest.registration : undefined;
	if (
		!registration ||
		typeof registration.replaceable !== "boolean" ||
		typeof registration.hidden !== "boolean"
	) {
		problems.push(problem("manifest-registration-mismatch", `${manifestPath} registration needs boolean flags`));
	} else {
		if (module) {
			if (registration.replaceable !== module.replaceable) {
				problems.push(
					problem(
						"manifest-registration-mismatch",
						`${manifestPath} replaceable ${registration.replaceable} != registry ${module.replaceable}`,
					),
				);
			}
			if (registration.hidden !== module.hidden) {
				problems.push(
					problem(
						"manifest-registration-mismatch",
						`${manifestPath} hidden ${registration.hidden} != registry ${module.hidden}`,
					),
				);
			}
		}
		if (manifest.status === "hidden" || manifest.status === "active") {
			if ((manifest.status === "hidden") !== registration.hidden) {
				problems.push(
					problem("manifest-registration-mismatch", `${manifestPath} status must match registration.hidden`),
				);
			}
		}
	}

	if (!Array.isArray(manifest.references)) {
		problems.push(problem("manifest-invalid", `${manifestPath} references must be an array`));
	} else {
		if (manifest.origin === "reference" && manifest.references.length === 0) {
			problems.push(problem("manifest-reference-missing", `${manifestPath} reference origin needs references`));
		}
		for (const row of manifest.references) {
			validateReferenceRow({
				row,
				root,
				referenceRoot,
				pins,
				pinsLoaded,
				problems,
				warnings,
				manifestPath,
			});
		}
	}
	if (manifest.origin === "native" && !isNonEmptyString(manifest.nativeRationale)) {
		problems.push(
			problem("manifest-native-rationale-missing", `${manifestPath} native origin needs nativeRationale`),
		);
	}

	if (!isStringArray(manifest.tests, { nonEmpty: true })) {
		problems.push(problem("manifest-tests-missing", `${manifestPath} tests must be a non-empty string array`));
	} else {
		for (const path of manifest.tests) {
			if (!existsUnder(root, path)) {
				problems.push(problem("manifest-test-path-missing", `${manifestPath} ${path}`));
			}
		}
	}

	if (!Array.isArray(manifest.settings) || !manifest.settings.every((key) => isNonEmptyString(key))) {
		problems.push(problem("manifest-invalid", `${manifestPath} settings must be a string array`));
	} else {
		if (manifest.settings.length > 0 && settingsRegistry === undefined) {
			problems.push(
				problem("settings-registry-missing", `${manifestPath} declares settings without feature-settings-registry.ts`),
			);
		} else if (manifest.settings.length > 0 && settingsRegistry !== undefined && !settingsRegistry.has(id)) {
			problems.push(problem("settings-registry-missing", `${manifestPath} FEATURE_SETTINGS has no ${id}`));
		}
		for (const key of manifest.settings) {
			if (!key.startsWith(`features.${id}.`)) {
				problems.push(problem("setting-namespace-invalid", `${manifestPath} ${key} is not features.${id}.*`));
			}
			if (settingsBaseline && !settingsBaseline.has(key)) {
				problems.push(problem("setting-not-in-baseline", `${manifestPath} ${key}`));
			}
			const previous = claims.settings.get(key);
			if (previous !== undefined) {
				problems.push(problem("duplicate-setting", `${key} is declared by ${previous} and ${id}`));
			} else {
				claims.settings.set(key, id);
			}
		}
	}

	if (
		!Array.isArray(manifest.sessionEntries) ||
		!manifest.sessionEntries.every((entry) => isNonEmptyString(entry))
	) {
		problems.push(problem("manifest-invalid", `${manifestPath} sessionEntries must be a string array`));
	} else {
		if (manifest.sessionEntries.length > 0 && sessionRegistry === undefined) {
			problems.push(
				problem(
					"session-entries-registry-missing",
					`${manifestPath} declares session entries without feature-session-entries-registry.ts`,
				),
			);
		}
		for (const entry of manifest.sessionEntries) {
			if (!entry.startsWith(`${id}.`)) {
				problems.push(
					problem("session-entry-namespace-invalid", `${manifestPath} ${entry} is not ${id}.*`),
				);
			}
			if (!sessionBaseline || !sessionBaseline.has(entry)) {
				problems.push(problem("session-entry-not-in-baseline", `${manifestPath} ${entry}`));
			}
			const previous = claims.sessionEntries.get(entry);
			if (previous !== undefined) {
				problems.push(problem("duplicate-session-entry", `${entry} is declared by ${previous} and ${id}`));
			} else {
				claims.sessionEntries.set(entry, id);
			}
			if (sessionRegistry !== undefined && !sessionRegistry.has(entry)) {
				problems.push(
					problem("session-entries-registry-missing", `${manifestPath} FEATURE_SESSION_ENTRIES has no ${entry}`),
				);
			}
		}
	}

	if (!Array.isArray(manifest.tools)) {
		problems.push(problem("manifest-invalid", `${manifestPath} tools must be an array`));
	} else {
		for (const tool of manifest.tools) {
			if (!isObject(tool) || !isNonEmptyString(tool.name)) {
				problems.push(problem("tool-invalid", `${manifestPath} tool needs a name`));
				continue;
			}
			if (!APPROVAL_TIERS.has(tool.approval)) {
				problems.push(problem("tool-invalid", `${manifestPath} ${tool.name} has an invalid approval`));
			}
			if (!TARGET_KINDS.has(tool.target)) {
				problems.push(problem("tool-invalid", `${manifestPath} ${tool.name} has an invalid target`));
			}
			if ((tool.approval === "read" || tool.approval === "write") && tool.target === "none") {
				problems.push(problem("tool-target-not-derivable", `${manifestPath} ${tool.name}`));
			}
			if (tool.targetDerivation !== undefined && !TARGET_DERIVATIONS.has(tool.targetDerivation)) {
				problems.push(problem("tool-invalid", `${manifestPath} ${tool.name} has an invalid targetDerivation`));
			}
			if ((tool.target === "session" || tool.target === "ui") && tool.targetDerivation !== "hook") {
				problems.push(
					problem(
						"tool-target-derivation-required",
						`${manifestPath} ${tool.name} targets ${tool.target} without targetDerivation "hook"`,
					),
				);
			}
			if (builtinTools.has(tool.name)) {
				problems.push(problem("tool-name-reserved", `${manifestPath} ${tool.name} is a builtin tool`));
			}
			const previous = claims.tools.get(tool.name);
			if (previous !== undefined) {
				problems.push(problem("duplicate-tool", `${tool.name} is declared by ${previous} and ${id}`));
			} else {
				claims.tools.set(tool.name, id);
			}
		}
	}

	if (!Array.isArray(manifest.commands) || !manifest.commands.every((command) => isNonEmptyString(command))) {
		problems.push(problem("manifest-invalid", `${manifestPath} commands must be a string array`));
	} else {
		for (const command of manifest.commands) {
			if (command.startsWith("/")) {
				problems.push(
					problem("command-slash-prefix", `${manifestPath} command ${command} must not start with "/"`),
				);
			}
			const previous = claims.commands.get(command);
			if (previous !== undefined) {
				problems.push(problem("duplicate-command", `${command} is declared by ${previous} and ${id}`));
			} else {
				claims.commands.set(command, id);
			}
		}
	}

	if (!Array.isArray(manifest.jobs) || !manifest.jobs.every((job) => isNonEmptyString(job))) {
		problems.push(problem("manifest-invalid", `${manifestPath} jobs must be a string array`));
	} else {
		for (const job of manifest.jobs) {
			if (!job.startsWith(`${id}.`) && !job.startsWith("core.")) {
				problems.push(problem("job-kind-invalid", `${manifestPath} ${job}`));
			}
			const previous = claims.jobs.get(job);
			if (previous !== undefined) {
				problems.push(problem("duplicate-job", `${job} is declared by ${previous} and ${id}`));
			} else {
				claims.jobs.set(job, id);
			}
		}
	}
}

function validateRegistry(options) {
	const { registry, presentDirs, problems } = options;
	const { featureIds, featureModules } = registry;
	const idsFromSet = new Set(featureIds);
	const idsFromModules = new Set(featureModules.map((module) => module.id));

	if (idsFromSet.size !== featureIds.length) {
		problems.push(problem("feature-ids-mismatch", "FEATURE_IDS contains duplicate ids"));
	}
	if (idsFromModules.size !== featureModules.length) {
		problems.push(problem("feature-modules-invalid", "featureModules contains duplicate ids"));
	}
	for (const id of idsFromSet) {
		validateId(id, "FEATURE_IDS", problems);
		if (!idsFromModules.has(id)) {
			problems.push(problem("feature-ids-mismatch", `FEATURE_IDS has ${id} without a featureModules entry`));
		}
	}
	for (const id of idsFromModules) {
		validateId(id, "featureModules", problems);
		if (!idsFromSet.has(id)) {
			problems.push(problem("feature-ids-mismatch", `featureModules has ${id} without a FEATURE_IDS entry`));
		}
	}
	for (const id of new Set([...idsFromSet, ...idsFromModules])) {
		if (registry.builtinTools.has(id)) {
			problems.push(problem("feature-reserved-name", `${id} is a core builtin tool name`));
		}
	}
	for (const id of presentDirs) {
		validateId(id, "manifest directory", problems);
		if (!idsFromModules.has(id)) {
			problems.push(problem("feature-manifest-without-registry", id));
		}
	}
	for (const id of idsFromModules) {
		if (!presentDirs.has(id)) {
			problems.push(problem("feature-manifest-missing", id));
		}
	}
}

/**
 * Validate feature manifests against the registry, reference pins, and reviewed baselines.
 * Reads TypeScript through the AST scanner; never imports a `.ts` module at runtime.
 */
export function validateFeatures(options = {}) {
	const root = resolve(options.root ?? process.cwd());
	const referenceRoot = options.referenceRoot ?? process.env.OPENZEN_REFERENCE_ROOT;
	const problems = [];
	const warnings = [];
	try {
		const registry = scanRegistry(root, problems);
		const references = loadReferences(root, problems);
		const settingsBaseline = loadSettingsBaseline(root, problems);
		const sessionBaseline = loadSessionBaseline(root);
		if (registry.featureModules.length > 0 && sessionBaseline === undefined) {
			problems.push(
				problem("session-baseline-missing", "feature-session-entries.json is missing or invalid"),
			);
		}
		const { entries, presentDirs } = collectManifests(root, problems);

		validateRegistry({ registry, presentDirs, problems });

		const pinsLoaded = references !== undefined;
		const moduleById = new Map(registry.featureModules.map((module) => [module.id, module]));
		const claims = {
			settings: new Map(),
			sessionEntries: new Map(),
			tools: new Map(),
			commands: new Map(),
			jobs: new Map(),
		};
		for (const entry of entries) {
			validateManifest({
				root,
				manifest: entry.manifest,
				id: entry.id,
				module: moduleById.get(entry.id),
				builtinTools: registry.builtinTools,
				settingsBaseline,
				settingsRegistry: registry.settings,
				sessionBaseline,
				sessionRegistry: registry.sessionEntries,
				pins: references,
				pinsLoaded,
				referenceRoot,
				problems,
				warnings,
				claims,
			});
		}
	} catch (error) {
		problems.push(problem("feature-validation-failed", error instanceof Error ? error.message : String(error)));
	}
	problems.sort((left, right) => {
		const a = `${left.kind}:${left.detail}`;
		const b = `${right.kind}:${right.detail}`;
		return a < b ? -1 : a > b ? 1 : 0;
	});
	return { problems, warnings };
}

function parseCliArgs(args) {
	return parseArgs({
		args,
		options: {
			root: { type: "string" },
			json: { type: "boolean" },
		},
		allowPositionals: false,
		strict: true,
	}).values;
}

function runCli(args) {
	let values;
	try {
		values = parseCliArgs(args);
	} catch (error) {
		console.error(error.message);
		return 2;
	}
	const result = validateFeatures({ root: values.root });
	if (values.json) {
		console.log(JSON.stringify(result, null, 2));
	} else {
		for (const warning of result.warnings) console.error(`warning: ${warning}`);
		for (const entry of result.problems) console.error(`${entry.kind}: ${entry.detail}`);
	}
	return result.problems.length > 0 ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = runCli(process.argv.slice(2));
}
