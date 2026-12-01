import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SyntaxKind } from "typescript/unstable/ast";
import {
	isBinaryExpression,
	isCallExpression,
	isElementAccessExpression,
	isIdentifier,
	isPropertyAccessExpression,
} from "typescript/unstable/ast/is";
import { compareBaseline, loadBaseline, updateBaseline, writeBaseline } from "./lib/baseline.mjs";
import { PUBLIC_CONTRACT_PAGES } from "./lib/public-pages.mjs";
import {
	collectEnvAccesses,
	collectPackageSourceFiles,
	collectStringLiterals,
	forEachNode,
	nodePosition,
	openSourceProgram,
} from "./lib/ts-scan.mjs";

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "coding-agent");

// Also used as an environment-variable prefix, so the shell name rules apply: a letter first,
// then letters, digits and '_'. A hyphen would produce an invalid variable name.
const APP_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;
const INVALID_DIRECTORY_CHARACTERS = /[<>:"/\\|?*\u0000-\u001F\u007F]/;

/**
 * Require a `piConfig` value that is used as a directory or environment-variable component.
 * Rejects missing, empty, `.`, `..`, any path form, control characters and Windows-reserved characters.
 */
function requirePiConfigValue(value, field) {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`piConfig.${field} is required in packages/coding-agent/package.json`);
	}
	if (value !== value.trim()) {
		throw new Error(`piConfig.${field} must not have leading or trailing whitespace`);
	}
	if (value === "." || value === "..") {
		throw new Error(`piConfig.${field} must not be '.' or '..'`);
	}
	if (value.includes("/") || value.includes("\\") || isAbsolute(value)) {
		throw new Error(`piConfig.${field} must be a plain name, not a path`);
	}
	if (INVALID_DIRECTORY_CHARACTERS.test(value)) {
		throw new Error(`piConfig.${field} contains a character that is not allowed in a directory name`);
	}
	if (value.endsWith(".")) {
		throw new Error(`piConfig.${field} must not end with a dot`);
	}
	return value;
}

/**
 * Read and validate the identity fields from a coding-agent package.json.
 *
 * `piConfig.name` and `piConfig.configDir` are required build inputs: a packaged build fails
 * instead of silently falling back to the upstream name or writing state outside the home directory.
 */
export function loadCodingAgentIdentity(codingAgentPackageDir) {
	const manifestPath = join(codingAgentPackageDir, "package.json");
	let manifest;
	try {
		manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
	} catch (error) {
		throw new Error(`cannot read ${manifestPath}: ${error instanceof Error ? error.message : error}`);
	}
	const appName = requirePiConfigValue(manifest.piConfig?.name, "name");
	const configDir = requirePiConfigValue(manifest.piConfig?.configDir, "configDir");
	if (!APP_NAME_PATTERN.test(appName)) {
		throw new Error(
			"piConfig.name must start with a letter and may contain only letters, digits and '_' so it forms a valid environment-variable prefix",
		);
	}
	return {
		packageName: manifest.name,
		appName,
		configDir,
		agentDirEnv: `${appName.toUpperCase()}_CODING_AGENT_DIR`,
	};
}

const identity = loadCodingAgentIdentity(packageDir);

/** The published CLI package name. */
export const CODING_AGENT_NAME = identity.packageName;
/** Directory name of the per-user config, from the package's `piConfig` (matches `CONFIG_DIR_NAME`). */
export const CONFIG_DIR_NAME = identity.configDir;
/** Environment variable that overrides the agent config directory (matches `ENV_AGENT_DIR`). */
export const AGENT_DIR_ENV = identity.agentDirEnv;

/** Pi env names that remain valid after the OpenZen rename. */
export const ALLOWED_PI_TOKENS = new Set(["PI_AI_VERSION", "PI_ATTRIBUTION"]);

const PI_TOKENS = /\bPI_[A-Z0-9_]*\b/g;

function relativePath(root, file) {
	return relative(root, file).replaceAll("\\", "/");
}

function messageFor(kind, token) {
	switch (kind) {
		case "env-read":
			return `${token} is read from the environment; use an OPENZEN_* name`;
		case "env-write":
			return `${token} is written to the environment; use an OPENZEN_* name`;
		case "dynamic-lookup":
			return `${token} is used in a dynamic environment lookup; use an OPENZEN_* name`;
		case "prefix-check":
			return "PI_ prefix checks must use OPENZEN_";
		case "bundler-define":
			return "PI_BUNDLED_NODE must be renamed to OPENZEN_BUNDLED_NODE";
		case "public-doc":
			return `${token} appears in a public contract page; use the OpenZen identity`;
		case "earendil-url":
			return "earendil-works URLs are not allowed outside attribution";
		default:
			return `${token} violates the OpenZen identity contract`;
	}
}

function violation(file, line, column, kind, token) {
	return { file, line, column, kind, token, message: messageFor(kind, token) };
}

function collectEnvironmentViolations(sourceFile, file) {
	const violations = [];
	for (const access of collectEnvAccesses(sourceFile)) {
		if (!access.name || !access.name.startsWith("PI_") || ALLOWED_PI_TOKENS.has(access.name)) continue;
		// Deleting an inherited pi marker removes foreign state; it is the isolation action this
		// guard exists to allow. Reading or assigning the name stays a violation.
		if (access.remove) continue;
		violations.push(violation(file, access.line, access.column, access.write ? "env-write" : "env-read", access.name));
	}
	return violations;
}

function isLookupContext({ kind, node, parent, text }) {
	if (!parent) return undefined;
	// process.env["PI_X"] and env["PI_X"] are already reported by collectEnvAccesses.
	if (isElementAccessExpression(parent)) return undefined;
	if (kind === "template-head" || kind === "template-span") return "dynamic-lookup";
	if (
		isCallExpression(parent) &&
		isIdentifier(parent.expression) &&
		parent.expression.text === "getProviderEnvValue" &&
		parent.arguments[0] === node
	) {
		return "dynamic-lookup";
	}
	if (
		isCallExpression(parent) &&
		isPropertyAccessExpression(parent.expression) &&
		isIdentifier(parent.expression.name) &&
		parent.expression.name.text === "startsWith" &&
		parent.arguments[0] === node &&
		text.trim() === "PI_"
	) {
		return "prefix-check";
	}
	if (isBinaryExpression(parent) && parent.operatorToken.kind === SyntaxKind.InKeyword && parent.left === node) {
		return "dynamic-lookup";
	}
	if (
		isBinaryExpression(parent) &&
		parent.operatorToken.kind === SyntaxKind.PlusToken &&
		(parent.left === node || parent.right === node)
	) {
		return "dynamic-lookup";
	}
	return undefined;
}

const EARENDIL_URL = /https?:\/\/[^\s"']*earendil-works/;
const ATTRIBUTION_FILE = "packages/ai/src/utils/identity.ts";

/**
 * A literal may contain more than one PI_ token, so every token is checked.
 * Names assembled through variables (`const name = "PI_" + suffix; env[name]`)
 * are not followed; the env guard covers direct accesses and this scan covers
 * literals used where a dynamic lookup is built.
 */
function collectLiteralViolations(sourceFile, file) {
	const violations = [];
	for (const literal of collectStringLiterals(sourceFile)) {
		for (const match of literal.text.matchAll(PI_TOKENS)) {
			const token = match[0];
			if (ALLOWED_PI_TOKENS.has(token)) continue;
			const kind = isLookupContext(literal);
			if (kind) violations.push(violation(file, literal.line, literal.column, kind, token));
		}
		if (file !== ATTRIBUTION_FILE && EARENDIL_URL.test(literal.text)) {
			violations.push(violation(file, literal.line, literal.column, "earendil-url", "earendil-works"));
		}
	}
	return violations;
}

function collectLineMatches(text, file, pattern, kind, token, startOf = (match) => match.index) {
	const violations = [];
	const lines = text.split(/\r?\n/);
	for (let index = 0; index < lines.length; index++) {
		const matcher = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
		let match;
		while ((match = matcher.exec(lines[index])) !== null) {
			violations.push(violation(file, index + 1, startOf(match) + 1, kind, token));
		}
	}
	return violations;
}

function collectPublicDocViolations(root) {
	const violations = [];
	const docsDirectory = join(root, "packages", "coding-agent", "docs");
	for (const page of PUBLIC_CONTRACT_PAGES) {
		const path = join(docsDirectory, page);
		if (!existsSync(path)) continue;
		const file = `packages/coding-agent/docs/${page}`;
		const text = readFileSync(path, "utf8");
		violations.push(
			...collectLineMatches(text, file, /pi\.dev/g, "public-doc", "pi.dev"),
			...collectLineMatches(text, file, /(^|[^A-Za-z0-9_])\.pi(?![A-Za-z0-9_-])/g, "public-doc", ".pi", (match) => {
				return match.index + match[0].indexOf(".pi");
			}),
			...collectLineMatches(text, file, /earendil-works\/pi/g, "public-doc", "earendil-works/pi"),
		);
	}
	return violations;
}

function collectIdentifierViolations(sourceFile, file) {
	const violations = [];
	forEachNode(sourceFile, (node) => {
		if (!isIdentifier(node) || node.text !== "PI_BUNDLED_NODE") return;
		const { line, column } = nodePosition(sourceFile, node);
		violations.push(violation(file, line, column, "bundler-define", node.text));
	});
	return violations;
}

function collectBundlerViolations(root) {
	const file = join(root, "scripts", "build-coding-agent-bundle.mjs");
	if (!existsSync(file)) return [];
	const lines = readFileSync(file, "utf8").split(/\r?\n/);
	const violations = [];
	for (let index = 0; index < lines.length; index++) {
		const pattern = /\bPI_BUNDLED_NODE\b/g;
		let match;
		while ((match = pattern.exec(lines[index])) !== null) {
			violations.push(
				violation("scripts/build-coding-agent-bundle.mjs", index + 1, match.index + 1, "bundler-define", "PI_BUNDLED_NODE"),
			);
		}
	}
	return violations;
}

function compareText(left, right) {
	if (left < right) return -1;
	if (left > right) return 1;
	return 0;
}

function sortViolations(violations) {
	return violations.sort(
		(left, right) =>
			compareText(left.file, right.file) ||
			left.line - right.line ||
			left.column - right.column ||
			compareText(left.kind, right.kind) ||
			compareText(left.token, right.token),
	);
}

/** Read-only scan of the OpenZen fork for Pi identity leaks. */
export function collectIdentityViolations({ root }) {
	const files = collectPackageSourceFiles(root);
	const violations = [];
	if (files.length > 0) {
		const program = openSourceProgram({ root, files });
		try {
			for (const file of files) {
				const sourceFile = program.getSourceFile(file);
				const relativeFile = relativePath(root, file);
				violations.push(
					...collectEnvironmentViolations(sourceFile, relativeFile),
					...collectLiteralViolations(sourceFile, relativeFile),
					...collectIdentifierViolations(sourceFile, relativeFile),
				);
			}
		} finally {
			program.close();
		}
	}
	violations.push(...collectPublicDocViolations(root));
	violations.push(...collectBundlerViolations(root));
	return sortViolations(violations);
}

function baselineKey(item) {
	return `${item.file}|${item.kind}|${item.token}`;
}

function printCheck(fresh, stale) {
	for (const item of fresh) {
		console.error(`${item.file}:${item.line}:${item.column}: ${item.kind} ${item.token}: ${item.message}`);
	}
	for (const entry of stale) {
		console.error(`stale baseline entry ${entry.key}: baseline count ${entry.count}, current count is lower`);
	}
}

function printBlocked(blocked) {
	for (const entry of blocked) {
		console.error(
			`new identity debt ${entry.key}: count ${entry.count}, baseline ${entry.baselineCount}; rerun with --accept-new --reason <text>`,
		);
	}
}

function parseCliArgs(args) {
	return parseArgs({
		args,
		options: {
			root: { type: "string" },
			update: { type: "boolean" },
			"accept-new": { type: "boolean" },
			reason: { type: "string" },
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

	const root = resolve(values.root ?? process.cwd());
	const baselinePath = join(root, "scripts", "foundation", "identity-baseline.json");
	const update = values.update === true;
	const acceptNew = values["accept-new"] === true;
	if (update && acceptNew) {
		console.error("--update and --accept-new are mutually exclusive");
		return 2;
	}
	if (values.reason !== undefined && !acceptNew) {
		console.error("--reason requires --accept-new");
		return 2;
	}
	if (acceptNew && (values.reason ?? "").trim().length === 0) {
		console.error("--accept-new requires a non-empty --reason");
		return 2;
	}

	const violations = collectIdentityViolations({ root });
	const baseline = loadBaseline(baselinePath);
	if (!update && !acceptNew) {
		const { fresh, stale } = compareBaseline(violations, baseline.entries, { keyOf: baselineKey });
		if (values.json) {
			console.log(JSON.stringify({ fresh, stale, blocked: [] }, null, 2));
		} else {
			printCheck(fresh, stale);
		}
		return fresh.length > 0 || stale.length > 0 ? 1 : 0;
	}

	const { baseline: nextBaseline, blocked } = updateBaseline(violations, baseline.entries, {
		keyOf: baselineKey,
		acceptNew,
		reason: values.reason ?? "",
	});
	if (values.json) {
		console.log(JSON.stringify({ fresh: [], stale: [], blocked }, null, 2));
	} else if (blocked.length > 0) {
		printBlocked(blocked);
	}
	if (blocked.length > 0) return 1;
	writeBaseline(baselinePath, nextBaseline);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = runCli(process.argv.slice(2));
}
