/**
 * One canonical path resolver for approval and search filtering.
 *
 * A lexical prefix check is not a boundary: symlinks, case aliases, Windows trailing dots/spaces
 * and 8.3 short names all reach the same file by different strings. This module resolves the
 * deepest existing ancestor with `realpath`, appends the missing tail, normalizes the platform
 * aliases, and compares inside a workspace root with the volume's case behavior.
 */

import { lstatSync, readlinkSync, realpathSync, type Stats, statSync } from "node:fs";
import { lstat as fsLstat, readlink as fsReadlink, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, parse, resolve, sep } from "node:path";
import { normalizePath } from "../utils/paths.ts";

/** Upper bound on ancestor/symlink resolution work for one path. */
const MAX_PATH_RESOLUTION_STEPS = 256;

/** The path cannot be resolved without following an alias the boundary cannot classify. */
export class PathResolutionError extends Error {
	readonly code = "path_resolution_failed";

	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "PathResolutionError";
	}
}

/** The final path component is a symlink and may not be opened by a path-checked tool. */
export class UnsafePathError extends Error {
	readonly code = "unsafe_path";

	constructor(message: string) {
		super(message);
		this.name = "UnsafePathError";
	}
}

/** Files and directories whose contents may not be read without an explicit prompt. */
const SENSITIVE_HOME_PATHS: readonly string[] = [
	".ssh",
	".aws",
	".azure",
	".kube",
	".gnupg",
	".docker/config.json",
	".config/gh",
	".config/gcloud",
	".config/aws",
	".config/op",
];

const SENSITIVE_BASENAMES: ReadonlySet<string> = new Set([
	".git-credentials",
	".npmrc",
	".netrc",
	".pgpass",
	"credentials",
	"id_rsa",
	"id_dsa",
	"id_ecdsa",
	"id_ed25519",
]);

function isMissingPathError(error: unknown): boolean {
	const code = error !== null && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
	return code === "ENOENT" || code === "ENOTDIR";
}

function stripWindowsTrailingDotsAndSpaces(segment: string): string {
	if (segment === "." || segment === ".." || segment.length === 0) return segment;
	return segment.replace(/[. ]+$/u, "");
}

/**
 * Normalize a user path before resolution. This uses the same tilde, Unicode-space, `@` and
 * Windows-shell normalization as the tools, so the gate and the tool resolve the same target.
 */
export function normalizePolicyInputPath(filePath: string, cwd: string, homeDir?: string): string {
	const normalizedInput = normalizePath(filePath, {
		normalizeUnicodeSpaces: true,
		stripAtPrefix: true,
		...(homeDir === undefined ? {} : { homeDir }),
	});
	let absolute = resolve(cwd, normalizedInput);
	if (process.platform === "win32") {
		absolute = absolute.replaceAll("/", "\\");
		if (absolute.startsWith("\\\\?\\UNC\\")) {
			absolute = `\\\\${absolute.slice("\\\\?\\UNC\\".length)}`;
		} else if (absolute.startsWith("\\\\?\\")) {
			absolute = absolute.slice("\\\\?\\".length);
		}
		const root = parse(absolute).root;
		const rest = absolute.slice(root.length).split("\\").map(stripWindowsTrailingDotsAndSpaces).join("\\");
		absolute = `${root}${rest}`;
	}
	if (process.platform === "darwin") absolute = absolute.normalize("NFC");
	return absolute;
}

function appendTail(realAncestor: string, tail: readonly string[]): string {
	return tail.length === 0 ? realAncestor : join(realAncestor, ...tail);
}

function nextAncestor(current: string, originalPath: string): string {
	const parent = dirname(current);
	if (parent === current) {
		throw new PathResolutionError(`cannot resolve path: ${originalPath}`);
	}
	return parent;
}

/**
 * Resolve the deepest existing ancestor and append the missing tail. Throws if resolution fails.
 *
 * A symlink whose `realpath` fails is never treated as an ordinary missing component: the link
 * target is read and the resolution fails closed, so a dangling link cannot be classified as
 * inside the workspace and then followed by the tool to create or read an outside target.
 */
export function resolveDeepestExistingAncestorSync(
	filePath: string,
	options: { cwd?: string; homeDir?: string } = {},
): string {
	const originalPath = filePath;
	let current = normalizePolicyInputPath(filePath, options.cwd ?? process.cwd(), options.homeDir);
	const tail: string[] = [];
	for (let step = 0; step < MAX_PATH_RESOLUTION_STEPS; step++) {
		try {
			return appendTail(realpathSync.native(current), tail);
		} catch (error) {
			if (!isMissingPathError(error)) throw error;
			let stats: Stats;
			try {
				stats = lstatSync(current);
			} catch (lstatError) {
				if (!isMissingPathError(lstatError)) throw lstatError;
				const parent = nextAncestor(current, originalPath);
				tail.unshift(basename(current));
				current = parent;
				continue;
			}
			if (stats.isSymbolicLink()) {
				let target: string;
				try {
					target = readlinkSync(current);
				} catch (readError) {
					throw new PathResolutionError(`cannot read symlink: ${current}`, { cause: readError });
				}
				throw new PathResolutionError(
					`symlink cannot be resolved safely (refusing to treat it as a missing path): ${current} -> ${target}`,
				);
			}
			const parent = nextAncestor(current, originalPath);
			tail.unshift(basename(current));
			current = parent;
		}
	}
	throw new PathResolutionError(`path resolution exceeded ${MAX_PATH_RESOLUTION_STEPS} steps: ${originalPath}`);
}

/** Async variant used on the tool execution path; same rules and failure behavior. */
export async function resolveDeepestExistingAncestor(filePath: string, cwd: string, homeDir?: string): Promise<string> {
	const originalPath = filePath;
	let current = normalizePolicyInputPath(filePath, cwd, homeDir);
	const tail: string[] = [];
	for (let step = 0; step < MAX_PATH_RESOLUTION_STEPS; step++) {
		try {
			return appendTail(await realpath(current), tail);
		} catch (error) {
			if (!isMissingPathError(error)) throw error;
			let stats: Stats;
			try {
				stats = await fsLstat(current);
			} catch (lstatError) {
				if (!isMissingPathError(lstatError)) throw lstatError;
				const parent = nextAncestor(current, originalPath);
				tail.unshift(basename(current));
				current = parent;
				continue;
			}
			if (stats.isSymbolicLink()) {
				let target: string;
				try {
					target = await fsReadlink(current);
				} catch (readError) {
					throw new PathResolutionError(`cannot read symlink: ${current}`, { cause: readError });
				}
				throw new PathResolutionError(
					`symlink cannot be resolved safely (refusing to treat it as a missing path): ${current} -> ${target}`,
				);
			}
			const parent = nextAncestor(current, originalPath);
			tail.unshift(basename(current));
			current = parent;
		}
	}
	throw new PathResolutionError(`path resolution exceeded ${MAX_PATH_RESOLUTION_STEPS} steps: ${originalPath}`);
}

/**
 * Reject a final path component that is a symlink. Tools call this immediately before opening so a
 * link swapped in after approval is not followed. A missing component is allowed (a create).
 */
export function assertNotSymlinkSync(filePath: string, label: string): void {
	let stats: Stats;
	try {
		stats = lstatSync(filePath);
	} catch (error) {
		if (isMissingPathError(error)) return;
		throw error;
	}
	if (stats.isSymbolicLink()) {
		throw new UnsafePathError(`${label} path is a symlink: ${filePath}`);
	}
}

function toggleLastSegmentCase(path: string): string {
	const name = basename(path);
	let toggled = "";
	for (const char of name) {
		const lower = char.toLowerCase();
		const upper = char.toUpperCase();
		toggled += char === lower ? upper : lower;
	}
	return toggled === name ? `${name}x` : toggled;
}

/**
 * Detect case folding for the volume holding `existingPath`. Windows and Darwin volumes are
 * often case-insensitive, but not all of them; compare the same entry under a toggled-case name.
 */
export function detectCaseInsensitiveVolumeSync(existingPath: string): boolean {
	if (process.platform !== "win32" && process.platform !== "darwin") return false;
	let ancestor: string;
	try {
		ancestor = realpathSync.native(existingPath);
	} catch {
		return process.platform === "win32" || process.platform === "darwin";
	}
	const toggled = join(dirname(ancestor), toggleLastSegmentCase(ancestor));
	if (toggled === ancestor) return true;
	try {
		const original = statSync(ancestor);
		const variant = statSync(toggled);
		return original.dev === variant.dev && original.ino === variant.ino;
	} catch {
		return false;
	}
}

export interface PathBoundaryOptions {
	/** Absolute workspace roots. */
	workspaceRoots: readonly string[];
	/** Home directory used for the built-in sensitive paths. Default: `os.homedir()`. */
	homeDir?: string;
}

/** Classification of one canonical path against the workspace and sensitive-path boundary. */
export interface PathClassification {
	canonicalPath: string;
	insideWorkspace: boolean;
	sensitive: boolean;
}

function comparisonKey(path: string, caseInsensitive: boolean): string {
	const normalized = path.endsWith(sep) && path.length > 1 ? path.slice(0, -1) : path;
	return caseInsensitive ? normalized.toLowerCase() : normalized;
}

function isWithinRoot(path: string, root: string, caseInsensitive: boolean): boolean {
	const pathKey = comparisonKey(path, caseInsensitive);
	const rootKey = comparisonKey(root, caseInsensitive);
	const prefix = rootKey.endsWith(sep) ? rootKey : `${rootKey}${sep}`;
	return pathKey === rootKey || pathKey.startsWith(prefix);
}

function isSensitiveBasename(name: string): boolean {
	const lower = name.toLowerCase();
	return (
		lower.startsWith(".env") || SENSITIVE_BASENAMES.has(lower) || lower === "cookies" || lower.startsWith("cookies.")
	);
}

/**
 * Whether a canonical path may expose data that is commonly used to impersonate the user or
 * reach cloud accounts. Matching uses the canonical path, so aliases resolve before the check.
 */
export function isSensitivePolicyPath(
	canonicalPath: string,
	canonicalHomeDir: string,
	caseInsensitive: boolean,
): boolean {
	if (isSensitiveBasename(basename(canonicalPath))) return true;
	for (const relative of SENSITIVE_HOME_PATHS) {
		const root = join(canonicalHomeDir, ...relative.split("/"));
		if (isWithinRoot(canonicalPath, root, caseInsensitive)) return true;
	}
	return false;
}

/** Path decisions for one session. Roots are canonicalized once; per-call paths are not cached. */
export class PathBoundary {
	private readonly workspaceRoots: readonly string[];
	private readonly homeDir: string;
	/** Case behavior per volume root; a workspace and home on different volumes need different folds. */
	private readonly volumeCaseInsensitive = new Map<string, boolean>();

	constructor(options: PathBoundaryOptions) {
		this.workspaceRoots = options.workspaceRoots.map((root) => resolveDeepestExistingAncestorSync(root));
		this.homeDir = resolveDeepestExistingAncestorSync(options.homeDir ?? homedir());
	}

	/** Detect once per volume; a different volume may be case-sensitive even on Windows or Darwin. */
	private caseInsensitiveFor(path: string): boolean {
		const volume = parse(path).root;
		const cached = this.volumeCaseInsensitive.get(volume);
		if (cached !== undefined) return cached;
		const detected = detectCaseInsensitiveVolumeSync(path);
		this.volumeCaseInsensitive.set(volume, detected);
		return detected;
	}

	get caseFolded(): boolean {
		const firstRoot = this.workspaceRoots[0];
		return firstRoot !== undefined ? this.caseInsensitiveFor(firstRoot) : false;
	}

	/** Canonicalize one user path against `cwd`. Throws on resolution failure (fail closed). */
	async canonicalize(filePath: string, cwd: string): Promise<string> {
		return await resolveDeepestExistingAncestor(filePath, cwd, this.homeDir);
	}

	canonicalizeSync(filePath: string, cwd: string): string {
		return resolveDeepestExistingAncestorSync(filePath, { cwd, homeDir: this.homeDir });
	}

	classify(canonicalPath: string): PathClassification {
		return {
			canonicalPath,
			insideWorkspace: this.workspaceRoots.some((root) =>
				isWithinRoot(canonicalPath, root, this.caseInsensitiveFor(root)),
			),
			sensitive: isSensitivePolicyPath(canonicalPath, this.homeDir, this.caseInsensitiveFor(this.homeDir)),
		};
	}

	/** Whether two canonical paths name the same target under their volume's case behavior. */
	samePath(left: string, right: string): boolean {
		const caseInsensitive = this.caseInsensitiveFor(left);
		const leftRoot = comparisonKey(parse(left).root, caseInsensitive);
		const rightRoot = comparisonKey(parse(right).root, caseInsensitive);
		if (leftRoot !== rightRoot) return false;
		return comparisonKey(left, caseInsensitive) === comparisonKey(right, caseInsensitive);
	}

	/** Whether `candidate` is inside any workspace root. */
	isInsideWorkspace(canonicalPath: string): boolean {
		return this.workspaceRoots.some((root) => isWithinRoot(canonicalPath, root, this.caseInsensitiveFor(root)));
	}

	/** Whether a canonical path is `parent` or below it. */
	isWithin(parent: string, canonicalPath: string): boolean {
		const caseInsensitive = this.caseInsensitiveFor(parent);
		const parentRoot = comparisonKey(parse(parent).root, caseInsensitive);
		const pathRoot = comparisonKey(parse(canonicalPath).root, caseInsensitive);
		if (parentRoot !== pathRoot) return false;
		return isWithinRoot(canonicalPath, parent, caseInsensitive);
	}

	/** Whether a canonical path is exactly one level below `parent`, under the volume's case rules. */
	isDirectChild(parent: string, canonicalPath: string): boolean {
		const caseInsensitive = this.caseInsensitiveFor(parent);
		const parentRoot = comparisonKey(parse(parent).root, caseInsensitive);
		const pathRoot = comparisonKey(parse(canonicalPath).root, caseInsensitive);
		if (parentRoot !== pathRoot) return false;
		const parentKey = comparisonKey(parent, caseInsensitive);
		const pathKey = comparisonKey(canonicalPath, caseInsensitive);
		const prefix = parentKey.endsWith(sep) ? parentKey : `${parentKey}${sep}`;
		if (!pathKey.startsWith(prefix)) return false;
		const rest = pathKey.slice(prefix.length);
		return rest.length > 0 && !rest.includes(sep);
	}
}

/**
 * Per-call filter for `grep`, `find` and `ls`: every returned entry must stay inside the workspace
 * when the search itself is workspace-rooted, and a sensitive entry is always dropped.
 */
export interface SearchResultFilter {
	allows(candidatePath: string): boolean;
}

export function createSearchResultFilterSync(
	searchRoot: string,
	cwd: string,
	boundary: PathBoundary,
): SearchResultFilter {
	const canonicalRoot = boundary.canonicalizeSync(searchRoot, cwd);
	const rootInsideWorkspace = boundary.isInsideWorkspace(canonicalRoot);
	const cache = new Map<string, boolean>();
	const maxCacheEntries = 2048;
	return {
		allows(candidatePath: string): boolean {
			const cached = cache.get(candidatePath);
			if (cached !== undefined) return cached;
			let allowed: boolean;
			try {
				const canonical = boundary.canonicalizeSync(candidatePath, cwd);
				const classification = boundary.classify(canonical);
				allowed = !classification.sensitive && !(rootInsideWorkspace && !classification.insideWorkspace);
			} catch {
				// A path that cannot be resolved cannot be proven safe.
				allowed = false;
			}
			if (cache.size >= maxCacheEntries) cache.clear();
			cache.set(candidatePath, allowed);
			return allowed;
		},
	};
}

/** Whether a path exists as a directory, for callers that need to distinguish file and tree roots. */
export function isExistingDirectorySync(filePath: string): boolean {
	try {
		return lstatSync(filePath).isDirectory();
	} catch {
		return false;
	}
}
