import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { SyntaxKind } from "typescript/unstable/ast";
import {
	isAssignmentOperator,
	isBinaryExpression,
	isBindingElement,
	isDeleteExpression,
	isElementAccessExpression,
	isIdentifier,
	isNoSubstitutionTemplateLiteral,
	isObjectBindingPattern,
	isPostfixUnaryExpression,
	isPrefixUnaryExpression,
	isPropertyAccessExpression,
	isStringLiteral,
	isTemplateExpression,
	isVariableDeclaration,
} from "typescript/unstable/ast/is";
import { API } from "typescript/unstable/sync";

const ignoredDirectories = new Set([".git", "coverage", "dist", "node_modules"]);

function collectTypescriptFiles(directory, files) {
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			if (!ignoredDirectories.has(entry.name)) {
				collectTypescriptFiles(join(directory, entry.name), files);
			}
			continue;
		}
		if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
			files.push(join(directory, entry.name));
		}
	}
}

/** Recursively collect `packages/<name>/src/**\/*.ts`, excluding declarations and build output. */
export function collectPackageSourceFiles(root) {
	const packagesDirectory = join(root, "packages");
	if (!existsSync(packagesDirectory)) return [];
	const files = [];
	for (const entry of readdirSync(packagesDirectory, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const sourceDirectory = join(packagesDirectory, entry.name, "src");
		if (existsSync(sourceDirectory)) collectTypescriptFiles(sourceDirectory, files);
	}
	return files.sort();
}

/**
 * Parse every file through one synthetic project. `noResolve` keeps the program
 * to exactly these files, so opening a source tree cannot pull in a dependency.
 */
export function openSourceProgram({ root, files }) {
	const configPath = resolve(root, "tsconfig.foundation-guards.json");
	const config = JSON.stringify({
		compilerOptions: { noResolve: true, noLib: true, types: [] },
		files: files.map((file) => resolve(file)),
	});
	const api = new API({
		cwd: root,
		fs: {
			fileExists: (fileName) => (resolve(fileName) === configPath ? true : undefined),
			readFile: (fileName) => (resolve(fileName) === configPath ? config : undefined),
		},
	});
	let program;
	try {
		program = api.updateSnapshot({ openProjects: [configPath] }).getProject(configPath).program;
	} catch (error) {
		api.close();
		throw error;
	}
	let closed = false;
	return {
		getSourceFile(file) {
			const sourceFile = program.getSourceFile(resolve(file));
			if (!sourceFile) throw new Error(`TypeScript source file not found in scanner program: ${file}`);
			return sourceFile;
		},
		close() {
			if (closed) return;
			closed = true;
			api.close();
		},
	};
}

/** Visit every node in pre-order; `parent` is undefined only for the SourceFile itself. */
export function forEachNode(sourceFile, visit) {
	function walk(node, parent) {
		visit(node, parent);
		node.forEachChild((child) => walk(child, node));
	}
	walk(sourceFile, undefined);
}

/** 1-based line and column of a node's first character. */
export function nodePosition(sourceFile, node) {
	const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
	return { line: line + 1, column: character + 1 };
}

function isNamedPropertyAccess(node, name) {
	return isPropertyAccessExpression(node) && isIdentifier(node.name) && node.name.text === name;
}

function isNamedIdentifier(node, name) {
	return isIdentifier(node) && node.text === name;
}

function isEnvObjectExpression(node) {
	if (!node) return false;
	if (isNamedIdentifier(node, "env")) return true;
	if (isPropertyAccessExpression(node)) {
		if (!isNamedIdentifier(node.name, "env")) return false;
		if (isNamedIdentifier(node.expression, "process")) return true;
		return isNamedPropertyAccess(node.expression, "process") && isNamedIdentifier(node.expression.expression, "globalThis");
	}
	if (isElementAccessExpression(node)) {
		if (!isStringLiteral(node.argumentExpression) || node.argumentExpression.text !== "env") return false;
		if (isNamedIdentifier(node.expression, "process")) return true;
		return isNamedPropertyAccess(node.expression, "process") && isNamedIdentifier(node.expression.expression, "globalThis");
	}
	return false;
}

function isWriteTarget(node, parent) {
	if (!parent) return false;
	if (isBinaryExpression(parent) && parent.left === node && isAssignmentOperator(parent.operatorToken.kind)) {
		return true;
	}
	if (isDeleteExpression(parent) && parent.expression === node) return true;
	if (
		isPrefixUnaryExpression(parent) &&
		parent.operand === node &&
		(parent.operator === SyntaxKind.PlusPlusToken || parent.operator === SyntaxKind.MinusMinusToken)
	) {
		return true;
	}
	return isPostfixUnaryExpression(parent) && parent.operand === node;
}

function addAccess(accesses, sourceFile, name, computed, node, parent) {
	const { line, column } = nodePosition(sourceFile, node);
	const remove = parent !== undefined && isDeleteExpression(parent) && parent.expression === node;
	accesses.push({ name, computed, write: !remove && isWriteTarget(node, parent), remove, line, column });
}

function bindingElementName(element) {
	if (isIdentifier(element.propertyName)) return element.propertyName.text;
	if (isIdentifier(element.name)) return element.name.text;
	return undefined;
}

/**
 * Collect reads and writes of `process.env`, `globalThis.process.env`,
 * `process["env"]`, and identifiers named `env`. Aliases such as
 * `const e = process.env; e.PI_X` are intentionally not recognized.
 */
export function collectEnvAccesses(sourceFile) {
	const accesses = [];
	forEachNode(sourceFile, (node, parent) => {
		if (isPropertyAccessExpression(node)) {
			if (!isEnvObjectExpression(node.expression)) return;
			if (isIdentifier(node.name)) addAccess(accesses, sourceFile, node.name.text, false, node, parent);
			return;
		}
		if (isElementAccessExpression(node)) {
			if (!isEnvObjectExpression(node.expression)) return;
			if (isStringLiteral(node.argumentExpression) || isNoSubstitutionTemplateLiteral(node.argumentExpression)) {
				addAccess(accesses, sourceFile, node.argumentExpression.text, false, node, parent);
			} else {
				addAccess(accesses, sourceFile, null, true, node, parent);
			}
			return;
		}
		if (isVariableDeclaration(node) && isObjectBindingPattern(node.name) && isEnvObjectExpression(node.initializer)) {
			for (const element of node.name.elements) {
				if (!isBindingElement(element) || element.dotDotDotToken) continue;
				const name = bindingElementName(element);
				if (name) addAccess(accesses, sourceFile, name, false, element, parent);
			}
		}
	});
	return accesses;
}

function addStringLiteral(literals, sourceFile, text, kind, node, parent) {
	const { line, column } = nodePosition(sourceFile, node);
	literals.push({ text, kind, line, column, node, parent });
}

/**
 * Collect string literals and every template span; `parent` is the node's direct
 * AST parent. Template middles and tails carry text that is easy to miss when
 * only the head is inspected.
 */
export function collectStringLiterals(sourceFile) {
	const literals = [];
	forEachNode(sourceFile, (node, parent) => {
		if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) {
			addStringLiteral(literals, sourceFile, node.text, "string", node, parent);
			return;
		}
		if (isTemplateExpression(node)) {
			addStringLiteral(literals, sourceFile, node.head.text, "template-head", node.head, node);
			for (const span of node.templateSpans) {
				addStringLiteral(literals, sourceFile, span.literal.text, "template-span", span.literal, node);
			}
		}
	});
	return literals;
}

/** Collect every identifier name in the source file. */
export function collectIdentifierNames(sourceFile) {
	const names = new Set();
	forEachNode(sourceFile, (node) => {
		if (isIdentifier(node)) names.add(node.text);
	});
	return names;
}
