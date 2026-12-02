import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_NAME, getAgentDir } from "../config.ts";
import { APPROVAL_MODES, type ApprovalMode, isApprovalMode } from "../core/approval-mode.ts";
import { parseSettingsFile, validateSettingsValues } from "../core/config-validation.ts";
import { collectDoctorReport, doctorExitCode, formatDoctorReport } from "../core/doctor.ts";
import { SETTINGS_DEFAULTS } from "../core/settings-defaults.ts";
import type { DefaultProjectTrust } from "../core/settings-schema.ts";
import { hasTrustRequiringProjectResources, readSavedProjectTrust } from "../core/trust-manager.ts";

const USAGE = `Usage: ${APP_NAME} doctor [--json] [--approval-mode <mode>]`;

function resolveProjectTrusted(cwd: string, agentDir: string): boolean {
	if (!hasTrustRequiringProjectResources(cwd)) return true;
	const saved = readSavedProjectTrust(cwd, agentDir);
	if (saved !== null) return saved;

	let defaultTrust: DefaultProjectTrust = SETTINGS_DEFAULTS.defaultProjectTrust;
	const settingsPath = join(agentDir, "settings.json");
	try {
		if (existsSync(settingsPath)) {
			const parsed = parseSettingsFile(readFileSync(settingsPath, "utf-8"));
			const validation = validateSettingsValues(parsed.settings);
			const value = validation.settings.defaultProjectTrust;
			if (value === "always" || value === "never") defaultTrust = value;
		}
	} catch {
		// Doctor stays usable on a damaged file; the settings check reports the parse failure.
	}
	return defaultTrust === "always";
}

/**
 * Run `openzen doctor`. It is intentionally synchronous and network-free so it works on a damaged
 * configuration before any settings manager, model runtime or migration runs.
 */
export function runDoctorCommand(args: string[]): number {
	if (args.includes("--help") || args.includes("-h")) {
		console.log(USAGE);
		return 0;
	}

	let json = false;
	let approvalModeOverride: ApprovalMode | undefined;
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === "--json") {
			json = true;
		} else if (arg === "--approval-mode" || arg.startsWith("--approval-mode=")) {
			const equalsIndex = arg.indexOf("=");
			const attached = equalsIndex !== -1;
			const value = attached ? arg.slice(equalsIndex + 1) : args[index + 1];
			if (value === undefined || value === "" || (!attached && value.startsWith("-")) || !isApprovalMode(value)) {
				console.error(
					value === undefined || value === "" || (!attached && value.startsWith("-"))
						? "--approval-mode requires always-ask, write, or yolo"
						: `Invalid approval mode "${value}". Valid values: ${APPROVAL_MODES.join(", ")}`,
				);
				console.error(USAGE);
				return 2;
			}
			if (!attached) index++;
			approvalModeOverride = value;
		} else {
			console.error(`Unknown option for doctor: ${arg}`);
			console.error(USAGE);
			return 2;
		}
	}

	const cwd = process.cwd();
	const agentDir = getAgentDir();
	const report = collectDoctorReport({
		cwd,
		approvalModeOverride,
		projectTrusted: resolveProjectTrusted(cwd, agentDir),
	});
	if (json) {
		process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
	} else {
		console.log(formatDoctorReport(report));
	}
	return doctorExitCode(report);
}
