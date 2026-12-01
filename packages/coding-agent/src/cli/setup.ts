import { APP_NAME } from "../config.ts";
import { configureHttpDispatcher } from "../core/http-dispatcher.ts";

/**
 * Apply the process-level setup shared by the CLI and RPC entry points.
 *
 * The process title differs per entry point, so it is the only parameter. An inherited
 * `PI_CODING_AGENT` from a parent pi process is removed: OpenZen never presents itself as pi,
 * and extensions or child processes that inspect the marker must see only OpenZen's.
 */
export function setupCli(title: string = APP_NAME): void {
	process.title = title;
	delete process.env.PI_CODING_AGENT;
	process.env.OPENZEN_CODING_AGENT = "true";
	process.env.AI_AGENT = APP_NAME;
	process.emitWarning = (() => {}) as typeof process.emitWarning;

	// Configure undici before provider SDKs issue requests. Settings are applied
	// once SettingsManager has loaded global/project configuration.
	configureHttpDispatcher();
}
