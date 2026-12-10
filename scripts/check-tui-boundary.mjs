import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SyntaxKind } from "typescript/unstable/ast";
import {
	isCallExpression,
	isExportDeclaration,
	isIdentifier,
	isImportDeclaration,
	isImportTypeNode,
	isLiteralTypeNode,
	isNoSubstitutionTemplateLiteral,
	isStringLiteral,
} from "typescript/unstable/ast/is";
import { collectPackageSourceFiles, forEachNode, nodePosition, openSourceProgram } from "./lib/ts-scan.mjs";

const ALLOWLIST_PATH = ["scripts", "foundation", "tui-boundary-allowlist.json"];
const TUI_SOURCE_PREFIX = "packages/tui/src/";
const PRESENTATION_PREFIX = "packages/coding-agent/src/modes/interactive/presentation/";
const DOMAIN_TOKENS = [
	"agent-session",
	"agentsession",
	"settings-manager",
	"settingsmanager",
	"session-manager",
	"sessionmanager",
];

function isStringLiteralLike(node) {
	return node !== undefined && (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node));
}

function importTypeSpecifier(node) {
	if (!isLiteralTypeNode(node.argument)) return undefined;
	if (!isStringLiteralLike(node.argument.literal)) return undefined;
	return node.argument.literal;
}

/** Import, re-export, dynamic-import, require, and type-position specifiers in source order. */
function collectImportSpecifiers(sourceFile) {
	const specifiers = [];
	forEachNode(sourceFile, (node) => {
		if (isImportDeclaration(node) || isExportDeclaration(node)) {
			if (isStringLiteralLike(node.moduleSpecifier)) specifiers.push(node.moduleSpecifier);
			return;
		}
		if (isImportTypeNode(node)) {
			const specifier = importTypeSpecifier(node);
			if (specifier) specifiers.push(specifier);
			return;
		}
		if (!isCallExpression(node)) return;
		if (node.expression.kind === SyntaxKind.ImportKeyword) {
			if (isStringLiteralLike(node.arguments[0])) specifiers.push(node.arguments[0]);
			return;
		}
		if (
			isIdentifier(node.expression) &&
			node.expression.text === "require" &&
			isStringLiteralLike(node.arguments[0])
		) {
			specifiers.push(node.arguments[0]);
		}
	});
	return specifiers;
}

function relativePath(root, file) {
	return relative(root, file).replaceAll("\\", "/");
}

function specifierSegments(specifier) {
	return specifier.split(/[\\/]+/);
}

function isOpenZenSpecifier(specifier) {
	return specifier === "openzen" || specifier.startsWith("openzen/");
}

function isCodingAgentSpecifier(specifier) {
	if (specifier === "@openzenhq/pi-coding-agent" || specifier.startsWith("@openzenhq/pi-coding-agent/")) {
		return true;
	}
	if (isOpenZenSpecifier(specifier)) return true;
	if (!specifier.startsWith(".")) return false;
	return specifierSegments(specifier).includes("coding-agent");
}

function hasDomainToken(specifier) {
	const lower = specifier.toLowerCase();
	return DOMAIN_TOKENS.some((token) => lower.includes(token));
}

function hasCoreSegment(specifier) {
	return specifierSegments(specifier.toLowerCase()).includes("core");
}

function isDomainSpecifierForApp(specifier) {
	return hasDomainToken(specifier) || isOpenZenSpecifier(specifier) || hasCoreSegment(specifier);
}

function violatesBoundary(file, specifier) {
	if (file.startsWith(TUI_SOURCE_PREFIX)) {
		if (isCodingAgentSpecifier(specifier)) return true;
		return isDomainSpecifierForApp(specifier);
	}
	if (file.startsWith(PRESENTATION_PREFIX)) return hasDomainToken(specifier) || hasCoreSegment(specifier);
	return false;
}

function compareViolations(left, right) {
	if (left.file !== right.file) return left.file < right.file ? -1 : 1;
	return left.line - right.line || left.column - right.column;
}

function isAllowlistable(violation) {
	return violation.file.startsWith(PRESENTATION_PREFIX);
}

function violationKey({ file, specifier }) {
	return `${file}\u0000${specifier}`;
}

function normalizeAllowlist(allowlist) {
	const entries = allowlist?.entries ?? [];
	if (!Array.isArray(entries)) throw new Error("tui boundary allowlist entries must be an array");
	return entries.map((entry, index) => {
		if (
			entry === null ||
			typeof entry !== "object" ||
			Array.isArray(entry) ||
			typeof entry.file !== "string" ||
			entry.file.length === 0 ||
			typeof entry.specifier !== "string" ||
			entry.specifier.length === 0
		) {
			throw new Error(`invalid tui boundary allowlist entry at index ${index}`);
		}
		if (entry.reason !== undefined && typeof entry.reason !== "string") {
			throw new Error(`tui boundary allowlist entry at index ${index} has a non-string reason`);
		}
		return entry;
	});
}

function allowlistEntryForWrite(entry) {
	const normalized = { file: entry.file, specifier: entry.specifier };
	if (entry.reason !== undefined) normalized.reason = entry.reason;
	return normalized;
}

/** Every boundary violation in the repository, before the allowlist is applied. */
function collectBoundaryViolations(root) {
	const absoluteRoot = resolve(root);
	const files = collectPackageSourceFiles(absoluteRoot).filter((file) => {
		const relativeFile = relativePath(absoluteRoot, file);
		return relativeFile.startsWith(TUI_SOURCE_PREFIX) || relativeFile.startsWith(PRESENTATION_PREFIX);
	});
	if (files.length === 0) return [];

	const violations = [];
	const program = openSourceProgram({ root: absoluteRoot, files });
	try {
		for (const file of files) {
			const sourceFile = program.getSourceFile(file);
			const relativeFile = relativePath(absoluteRoot, file);
			for (const node of collectImportSpecifiers(sourceFile)) {
				if (!violatesBoundary(relativeFile, node.text)) continue;
				const { line, column } = nodePosition(sourceFile, node);
				violations.push({ file: relativeFile, line, column, specifier: node.text });
			}
		}
	} finally {
		program.close();
	}
	return violations.sort(compareViolations);
}

/**
 * Check imports that cross the TUI boundary. Only presentation violations can be
 * allowlisted; tui/src and tui/src/app violations always fail.
 */
export function checkTuiBoundary(root, allowlist = { version: 1, entries: [] }) {
	const entries = normalizeAllowlist(allowlist);
	const allowed = new Set(entries.map(violationKey));
	const violations = collectBoundaryViolations(root).filter(
		(violation) => !(isAllowlistable(violation) && allowed.has(violationKey(violation))),
	);
	return { ok: violations.length === 0, violations };
}

/**
 * Shrink-only update: drop entries that no longer match a live presentation
 * violation. New violations are returned and the caller must not write.
 */
function updateAllowlist(root, allowlist) {
	const entries = normalizeAllowlist(allowlist);
	const violations = collectBoundaryViolations(root);
	const liveKeys = new Set(violations.filter(isAllowlistable).map(violationKey));
	const nextEntries = [];
	const removed = [];
	for (const entry of entries) {
		if (liveKeys.has(violationKey(entry))) nextEntries.push(allowlistEntryForWrite(entry));
		else removed.push(entry);
	}
	const allowed = new Set(entries.map(violationKey));
	const fresh = violations.filter(
		(violation) => !(isAllowlistable(violation) && allowed.has(violationKey(violation))),
	);
	return { violations: fresh, nextEntries, removed };
}

function loadAllowlist(root) {
	const path = join(root, ...ALLOWLIST_PATH);
	if (!existsSync(path)) return { version: 1, entries: [] };
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		throw new Error(`cannot read tui boundary allowlist (${path}): ${error.message}`);
	}
	if (
		parsed === null ||
		typeof parsed !== "object" ||
		Array.isArray(parsed) ||
		parsed.version !== 1 ||
		!Array.isArray(parsed.entries)
	) {
		throw new Error(`unsupported tui boundary allowlist: ${path}`);
	}
	normalizeAllowlist(parsed);
	return parsed;
}

function writeAllowlist(root, entries) {
	const path = join(root, ...ALLOWLIST_PATH);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`);
}

function printViolations(violations) {
	for (const violation of violations) {
		console.error(
			`${violation.file}:${violation.line}:${violation.column}: ${violation.specifier} crosses the TUI boundary`,
		);
	}
}

function runCli(args) {
	let values;
	try {
		values = parseArgs({
			args,
			options: {
				root: { type: "string" },
				update: { type: "boolean" },
				json: { type: "boolean" },
			},
			allowPositionals: false,
			strict: true,
		}).values;
	} catch (error) {
		console.error(error.message);
		return 2;
	}

	const root = resolve(values.root ?? process.cwd());
	let allowlist;
	try {
		allowlist = loadAllowlist(root);
	} catch (error) {
		console.error(error.message);
		return 1;
	}

	if (values.update) {
		const result = updateAllowlist(root, allowlist);
		if (values.json) {
			console.log(JSON.stringify({ violations: result.violations, removed: result.removed }, null, 2));
		} else {
			printViolations(result.violations);
		}
		if (result.violations.length > 0) return 1;
		writeAllowlist(root, result.nextEntries);
		return 0;
	}

	const result = checkTuiBoundary(root, allowlist);
	if (values.json) {
		console.log(JSON.stringify({ violations: result.violations }, null, 2));
	} else {
		printViolations(result.violations);
	}
	return result.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = runCli(process.argv.slice(2));
}
