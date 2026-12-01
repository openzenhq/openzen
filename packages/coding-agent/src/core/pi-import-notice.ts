import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP_NAME, getConfigDir } from "../config.ts";
import { shortenHomePath } from "../utils/paths.ts";

const NOTICE_FILE_NAME = "pi-import-notice";

/** Marker under the OpenZen base config root recording that the one-time notice was shown. */
export function getPiImportNoticePath(): string {
	return join(getConfigDir(), NOTICE_FILE_NAME);
}

/**
 * Tell the user that pi state is not imported and that migration is not available yet.
 * The OpenZen location is read per call because `OPENZEN_CONFIG_DIR` can move the config root.
 */
export function formatPiImportNotice(): string {
	return `${APP_NAME} did not import pi configuration from ~/.pi. ${APP_NAME} uses ${shortenHomePath(getConfigDir())}. Migration is not automatic; a future release will add ${APP_NAME} migrate-from-pi.`;
}

/**
 * Return the one-time pi-import notice and record that it was shown.
 *
 * The marker lives under the OpenZen base config root, so the notice appears once per install.
 * This function never reads the pi config directory.
 */
export function takePiImportNotice(): string | undefined {
	const markerPath = getPiImportNoticePath();
	if (existsSync(markerPath)) return undefined;
	try {
		mkdirSync(getConfigDir(), { recursive: true });
		writeFileSync(markerPath, `${new Date().toISOString()}\n`, { mode: 0o600 });
	} catch {
		// A read-only config root cannot remember the notice; showing it again is harmless.
	}
	return formatPiImportNotice();
}
