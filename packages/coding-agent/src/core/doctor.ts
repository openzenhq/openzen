/**
 * Local diagnostics for installation and configuration problems.
 *
 * Doctor is read-only: it never quarantines, migrates or rewrites a file, and it never reads
 * credentials out of auth.json. It runs without network access and without a model.
 */

import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { gte, valid } from "semver";
import { APP_NAME, CONFIG_DIR_NAME, detectInstallMethod, getAgentDir, getPackageJsonPath, VERSION } from "../config.ts";
import {
	APPROVAL_MODE_SOURCE_LABELS,
	type ApprovalMode,
	type ApprovalModeState,
	isApprovalMode,
} from "./approval-mode.ts";
import { formatSettingsIssue, parseSettingsFile, validateSettingsValues } from "./config-validation.ts";
import { readCrashLog } from "./crash-log.ts";
import { SETTINGS_DEFAULTS } from "./settings-defaults.ts";
import { CURRENT_SETTINGS_VERSION } from "./settings-schema.ts";

export type DoctorStatus = "ok" | "warning" | "error";

export interface DoctorCheck {
	id: string;
	status: DoctorStatus;
	message: string;
	details?: Record<string, string | number | boolean>;
}

export interface DoctorReport {
	version: 1;
	app: string;
	appVersion: string;
	checks: DoctorCheck[];
}

export interface DoctorOptions {
	cwd: string;
	agentDir?: string;
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	/** Resolve a command on PATH. Tests inject this instead of spawning a shell. */
	executable?: (name: string) => string | undefined;
	/** Probe whether a directory is writable. Tests inject this. */
	canWrite?: (path: string) => boolean;
	nodeVersion?: string;
	isTTY?: boolean;
	/** Process-level `--approval-mode` override. */
	approvalModeOverride?: ApprovalMode;
	/** Whether project settings are active. The CLI resolves saved/default trust before calling. */
	projectTrusted?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveExecutable(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
	const pathValue = env.PATH ?? env.Path ?? "";
	const extensions = platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean) : [""];
	for (const directory of pathValue.split(delimiter)) {
		if (!directory) continue;
		for (const extension of extensions) {
			const candidate = join(directory, `${name}${extension}`);
			if (existsSync(candidate)) return candidate;
		}
	}
	return undefined;
}

/** The engine floor from package.json, without duplicating the version in source. */
function minimumNodeVersion(): string | undefined {
	try {
		const manifest = JSON.parse(readFileSync(getPackageJsonPath(), "utf-8")) as {
			engines?: { node?: string };
		};
		return /(?:^|\s)>=\s*(\d+\.\d+\.\d+)/.exec(manifest.engines?.node ?? "")?.[1];
	} catch {
		return undefined;
	}
}

function checkNode(nodeVersion: string): DoctorCheck {
	const minimum = minimumNodeVersion();
	if (!valid(nodeVersion)) {
		return { id: "node", status: "warning", message: `Unrecognized Node version ${nodeVersion}.` };
	}
	if (!minimum) {
		return { id: "node", status: "ok", message: `Node ${nodeVersion}.` };
	}
	const status = gte(nodeVersion, minimum) ? "ok" : "error";
	return {
		id: "node",
		status,
		message:
			status === "ok"
				? `Node ${nodeVersion} satisfies >=${minimum}.`
				: `Node ${nodeVersion} is older than the required >=${minimum}.`,
		details: { required: minimum },
	};
}

function checkShell(platform: NodeJS.Platform, executable: (name: string) => string | undefined): DoctorCheck {
	if (platform !== "win32") {
		const bash = executable("bash");
		return bash
			? { id: "shell", status: "ok", message: "bash is available.", details: { bash } }
			: { id: "shell", status: "warning", message: "bash was not found on PATH." };
	}

	const bash = executable("bash");
	const powershell = executable("powershell") ?? executable("pwsh");
	const details = { ...(bash ? { bash } : {}), ...(powershell ? { powershell } : {}) };
	if (bash && powershell) {
		return { id: "shell", status: "ok", message: "Git Bash and PowerShell are available.", details };
	}
	if (!bash && !powershell) {
		return { id: "shell", status: "warning", message: "Neither Git Bash nor PowerShell was found on PATH." };
	}
	return {
		id: "shell",
		status: "warning",
		message: bash ? "PowerShell was not found on PATH." : "Git Bash was not found on PATH.",
		details,
	};
}

function checkPath(env: NodeJS.ProcessEnv): DoctorCheck {
	const pathValue = env.PATH ?? env.Path ?? "";
	if (!pathValue.trim()) {
		return { id: "path", status: "error", message: "PATH is empty; commands cannot be found." };
	}
	const entries = pathValue.split(delimiter);
	if (entries.some((entry) => entry.length === 0)) {
		return { id: "path", status: "warning", message: "PATH contains an empty entry." };
	}
	return { id: "path", status: "ok", message: "PATH is set.", details: { entries: entries.length } };
}

function checkWriteAccess(agentDir: string, canWrite: (path: string) => boolean): DoctorCheck {
	let existing = resolve(agentDir);
	while (!existsSync(existing)) {
		const parent = dirname(existing);
		if (parent === existing) break;
		existing = parent;
	}
	if (!existsSync(existing)) {
		return { id: "write-access", status: "error", message: `No existing ancestor for ${agentDir}.` };
	}
	try {
		if (!canWrite(existing)) {
			return {
				id: "write-access",
				status: "error",
				message: `${existing} is not writable; settings and sessions cannot be saved.`,
			};
		}
	} catch {
		return {
			id: "write-access",
			status: "error",
			message: `${existing} could not be checked for write access.`,
		};
	}
	return {
		id: "write-access",
		status: "ok",
		message: existsSync(agentDir) ? `${agentDir} is writable.` : `${agentDir} will be created under ${existing}.`,
	};
}

function checkConfigDir(agentDir: string): DoctorCheck {
	if (!existsSync(agentDir)) {
		return { id: "config-dir", status: "warning", message: `${agentDir} does not exist yet.` };
	}
	try {
		if (!statSync(agentDir).isDirectory()) {
			return { id: "config-dir", status: "error", message: `${agentDir} is not a directory.` };
		}
	} catch {
		return { id: "config-dir", status: "error", message: `${agentDir} could not be inspected.` };
	}
	return { id: "config-dir", status: "ok", message: `${agentDir} is a directory.` };
}

function checkAuth(agentDir: string): DoctorCheck {
	const authPath = join(agentDir, "auth.json");
	if (!existsSync(authPath)) {
		return { id: "auth", status: "warning", message: `No credentials file at ${authPath}.` };
	}
	try {
		const parsed: unknown = JSON.parse(readFileSync(authPath, "utf-8"));
		if (!isPlainObject(parsed)) {
			return { id: "auth", status: "error", message: `${authPath} does not contain a credential object.` };
		}
		const providers = Object.keys(parsed).length;
		if (providers === 0) {
			return { id: "auth", status: "warning", message: `${authPath} has no credentials.` };
		}
		return {
			id: "auth",
			status: "ok",
			message: `${providers} credential(s) configured in ${authPath}.`,
			details: { providers },
		};
	} catch {
		return { id: "auth", status: "error", message: `${authPath} is not valid JSON.` };
	}
}

function checkTerminal(env: NodeJS.ProcessEnv, isTTY: boolean): DoctorCheck {
	const terminal = env.TERM || env.TERM_PROGRAM || (env.WT_SESSION ? "Windows Terminal" : "unknown");
	return {
		id: "terminal",
		status: "ok",
		message: `Terminal: ${terminal}${isTTY ? " (TTY)" : " (not a TTY)"}.`,
		details: { tty: isTTY, term: terminal },
	};
}

function checkInstallMethod(): DoctorCheck {
	const method = detectInstallMethod();
	return { id: "install-method", status: "ok", message: `Install method: ${method}.`, details: { method } };
}

function checkLastCrash(agentDir: string): DoctorCheck {
	const records = readCrashLog(join(agentDir, "crashes.json"));
	const latest = records.reduce<(typeof records)[number] | undefined>((newest, record) => {
		if (!newest) return record;
		const newestTime = Date.parse(newest.timestamp);
		const recordTime = Date.parse(record.timestamp);
		return recordTime > newestTime ? record : newest;
	}, undefined);
	if (!latest) {
		return { id: "last-crash", status: "ok", message: "No recorded crash." };
	}
	return {
		id: "last-crash",
		status: "warning",
		message: `Last crash ${latest.timestamp} (${latest.kind}, version ${latest.version}).`,
		details: { timestamp: latest.timestamp, kind: latest.kind, version: latest.version },
	};
}

function checkSettings(cwd: string, agentDir: string): DoctorCheck {
	const files = [
		{ label: "global", path: join(agentDir, "settings.json") },
		{ label: "project", path: join(cwd, CONFIG_DIR_NAME, "settings.json") },
	].filter((file) => existsSync(file.path));
	if (files.length === 0) {
		return { id: "settings", status: "ok", message: "No settings files found; defaults apply." };
	}

	const messages: string[] = [];
	let status: DoctorStatus = "ok";
	for (const file of files) {
		try {
			const parsed = parseSettingsFile(readFileSync(file.path, "utf-8"));
			if (parsed.schemaVersion !== undefined && parsed.schemaVersion > CURRENT_SETTINGS_VERSION) {
				messages.push(
					`${file.path} has schemaVersion ${parsed.schemaVersion}, newer than ${CURRENT_SETTINGS_VERSION}; read-only.`,
				);
				status = "warning";
				continue;
			}
			// Validation mutates only this in-memory copy; doctor never writes the file.
			const validation = validateSettingsValues(parsed.settings);
			for (const issue of [...parsed.issues, ...validation.issues]) {
				messages.push(formatSettingsIssue(issue, file.path));
				status = "warning";
			}
		} catch (error) {
			messages.push(`${file.path}: ${error instanceof Error ? error.message : String(error)}`);
			status = "error";
		}
	}
	return {
		id: "settings",
		status,
		message: messages.length > 0 ? messages.join(" ") : "Settings files are valid.",
	};
}

interface ApprovalModeLayer {
	mode?: ApprovalMode;
	readOnly: boolean;
}

/** Read one settings layer without migrating, pruning the file, or writing anything. */
function readApprovalModeLayer(path: string): ApprovalModeLayer | undefined {
	if (!existsSync(path)) return undefined;
	try {
		const parsed = parseSettingsFile(readFileSync(path, "utf-8"));
		const validation = validateSettingsValues(parsed.settings);
		const mode = validation.settings.approvalMode;
		return {
			...(isApprovalMode(mode) ? { mode } : {}),
			readOnly: parsed.schemaVersion !== undefined && parsed.schemaVersion > CURRENT_SETTINGS_VERSION,
		};
	} catch {
		return undefined;
	}
}

/** Effective approval mode for diagnostics, including the layer that wins. */
function checkApprovalMode(
	cwd: string,
	agentDir: string,
	approvalModeOverride: ApprovalMode | undefined,
	projectTrusted: boolean,
): DoctorCheck {
	const globalLayer = readApprovalModeLayer(join(agentDir, "settings.json"));
	const projectLayer = projectTrusted ? readApprovalModeLayer(join(cwd, CONFIG_DIR_NAME, "settings.json")) : undefined;

	let state: ApprovalModeState;
	if (approvalModeOverride !== undefined) {
		state = { mode: approvalModeOverride, source: "cli" };
	} else if (projectLayer?.mode !== undefined) {
		state = { mode: projectLayer.mode, source: "project" };
	} else if (globalLayer?.mode !== undefined) {
		state = { mode: globalLayer.mode, source: "global" };
	} else {
		state = { mode: SETTINGS_DEFAULTS.approvalMode, source: "default" };
	}

	const messages = [`Effective approval mode: ${state.mode} (${APPROVAL_MODE_SOURCE_LABELS[state.source]}).`];
	let status: DoctorStatus = "ok";
	const readOnlyLayers: string[] = [];
	if (globalLayer?.readOnly) readOnlyLayers.push("global");
	if (projectLayer?.readOnly) readOnlyLayers.push("project");
	if (readOnlyLayers.length > 0) {
		status = "warning";
		messages.push(
			`${readOnlyLayers.join(" and ")} settings are read-only because their schemaVersion is newer; mode changes will not persist.`,
		);
	}
	return {
		id: "approval-mode",
		status,
		message: messages.join(" "),
		details: {
			mode: state.mode,
			source: state.source,
			...(readOnlyLayers.length > 0 ? { readOnly: true } : {}),
		},
	};
}

/** Report settings files a previous load quarantined, with their recovery path. */
function checkSettingsQuarantine(cwd: string, agentDir: string): DoctorCheck {
	const files: string[] = [];
	for (const directory of [agentDir, join(cwd, CONFIG_DIR_NAME)]) {
		try {
			for (const name of readdirSync(directory)) {
				if (name.startsWith("settings.json.broken-")) files.push(join(directory, name));
			}
		} catch {
			// The directory may not exist yet.
		}
	}
	if (files.length === 0) {
		return { id: "settings-quarantine", status: "ok", message: "No quarantined settings files." };
	}
	return {
		id: "settings-quarantine",
		status: "warning",
		message: `Quarantined settings file(s): ${files.join(", ")}. Review the file and restore it to settings.json when ready.`,
		details: { count: files.length },
	};
}

/** Collect the report without changing anything on disk. */
export function collectDoctorReport(options: DoctorOptions): DoctorReport {
	const env = options.env ?? process.env;
	const platform = options.platform ?? process.platform;
	const agentDir = options.agentDir ?? getAgentDir();
	const executable = options.executable ?? ((name: string) => resolveExecutable(name, env, platform));
	const canWrite =
		options.canWrite ??
		((path: string) => {
			accessSync(path, constants.W_OK);
			return true;
		});
	const nodeVersion = options.nodeVersion ?? process.versions.node;

	return {
		version: 1,
		app: APP_NAME,
		appVersion: VERSION,
		checks: [
			checkNode(nodeVersion),
			checkShell(platform, executable),
			checkPath(env),
			checkWriteAccess(agentDir, canWrite),
			checkConfigDir(agentDir),
			checkAuth(agentDir),
			checkTerminal(env, options.isTTY ?? Boolean(process.stdout.isTTY)),
			checkInstallMethod(),
			checkLastCrash(agentDir),
			checkSettings(options.cwd, agentDir),
			checkApprovalMode(options.cwd, agentDir, options.approvalModeOverride, options.projectTrusted ?? true),
			checkSettingsQuarantine(options.cwd, agentDir),
		],
	};
}

/** Bad configuration or an unusable installation exits 1; warnings alone exit 0. */
export function doctorExitCode(report: DoctorReport): 0 | 1 {
	return report.checks.some((check) => check.status === "error") ? 1 : 0;
}

/** Human-readable summary; no color so it is safe to paste into a bug report. */
export function formatDoctorReport(report: DoctorReport): string {
	return report.checks.map((check) => `[${check.status}] ${check.id}: ${check.message}`).join("\n");
}
