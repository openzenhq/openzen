import type { AgentSessionRuntimeDiagnostic } from "./agent-session-services.ts";
import type { SettingsError, SettingsManager, SettingsWarning } from "./settings-manager.ts";

export function settingsErrorToDiagnostic({ scope, path, error }: SettingsError): AgentSessionRuntimeDiagnostic {
	return {
		type: "warning",
		message: path ? `Invalid settings file ${path}: ${error.message}` : `Invalid ${scope} settings: ${error.message}`,
	};
}

export function settingsWarningToDiagnostic({ message }: SettingsWarning): AgentSessionRuntimeDiagnostic {
	return { type: "warning", message };
}

export function collectSettingsDiagnostics(settingsManager: SettingsManager): AgentSessionRuntimeDiagnostic[] {
	return [
		...settingsManager.drainErrors().map(settingsErrorToDiagnostic),
		...settingsManager.drainWarnings().map(settingsWarningToDiagnostic),
	];
}

/**
 * Remove duplicate type/message diagnostics while preserving their first occurrence.
 * Startup and runtime settings managers can report the same file error.
 */
export function deduplicateDiagnostics(
	diagnostics: readonly AgentSessionRuntimeDiagnostic[],
): AgentSessionRuntimeDiagnostic[] {
	const seen = new Set<string>();
	return diagnostics.filter((diagnostic) => {
		const key = `${diagnostic.type}\0${diagnostic.message}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}
