import { relative, resolve } from "node:path";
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

/**
 * Upstream scopes an extension may still import. The extension module registry maps them to the
 * bundled modules; no other source file may import them.
 */
export const UPSTREAM_MODULE_SCOPES = ["@earendil-works/", "@mariozechner/"];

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

function isUpstreamSpecifier(specifier, scopes) {
	return scopes.some((scope) => specifier.startsWith(scope));
}

function compareViolations(left, right) {
	if (left.file < right.file) return -1;
	if (left.file > right.file) return 1;
	return left.line - right.line || left.column - right.column;
}

/** Report upstream-scope imports in any package source file. */
export function checkExtensionAliases({ root, upstreamScopes = UPSTREAM_MODULE_SCOPES }) {
	const absoluteRoot = resolve(root);
	const files = collectPackageSourceFiles(absoluteRoot);
	const violations = [];
	const program = openSourceProgram({ root: absoluteRoot, files });
	try {
		for (const file of files) {
			const sourceFile = program.getSourceFile(file);
			for (const node of collectImportSpecifiers(sourceFile)) {
				if (!isUpstreamSpecifier(node.text, upstreamScopes)) continue;
				const { line, column } = nodePosition(sourceFile, node);
				violations.push({
					file: relative(absoluteRoot, file).replaceAll("\\", "/"),
					line,
					column,
					specifier: node.text,
				});
			}
		}
	} finally {
		program.close();
	}
	return violations.sort(compareViolations);
}

function runCli(args) {
	let values;
	try {
		values = parseArgs({
			args,
			options: {
				root: { type: "string" },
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
	let violations;
	try {
		violations = checkExtensionAliases({ root });
	} catch (error) {
		console.error(error.message);
		return 1;
	}
	if (values.json) {
		console.log(JSON.stringify({ violations }, null, 2));
	} else {
		for (const violation of violations) {
			console.error(
				`${violation.file}:${violation.line}:${violation.column}: ${violation.specifier} is an upstream extension alias; import the @openzenhq/ module instead`,
			);
		}
	}
	return violations.length === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = runCli(process.argv.slice(2));
}
