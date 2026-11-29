import { theme } from "../theme/theme.ts";

/**
 * Text wordmark for the startup header and first-time setup. OpenZen ships no pixel-art logo, so the
 * header renders this on every terminal instead of a multi-line mark.
 */
export function wordmark(): string {
	return theme.fg("accent", "OpenZen");
}
