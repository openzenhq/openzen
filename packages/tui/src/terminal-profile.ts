/**
 * Terminal capabilities that are decided from the environment alone.
 *
 * This is a pure detection layer: it reads no terminal reports and starts no processes, so it is
 * safe to call from tests and from components that cannot wait for capability probing.
 */

export type ColorDepth = "none" | "256" | "truecolor";
export type TerminalHost = "windows-terminal" | "conhost" | "wsl" | "unix" | "unknown";

export interface TerminalProfile {
	colorDepth: ColorDepth;
	/** False when the UI should prefer ASCII symbols. Only UI symbols are affected, never content. */
	unicode: boolean;
	host: TerminalHost;
	tmux: boolean;
}

/** `NO_COLOR` is set and non-empty. The standard says an empty value does not disable color. */
function noColorRequested(env: NodeJS.ProcessEnv): boolean {
	return env.NO_COLOR !== undefined && env.NO_COLOR !== "";
}

function trueColorOverride(env: NodeJS.ProcessEnv): ColorDepth | undefined {
	if (env.OPENZEN_TRUE_COLOR === "1") return "truecolor";
	if (env.OPENZEN_TRUE_COLOR === "0") return "256";
	return undefined;
}

function detectHost(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): TerminalHost {
	if (env.WT_SESSION) return "windows-terminal";
	if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) return "wsl";
	if (platform === "win32") return "conhost";
	return "unix";
}

/**
 * Detect the terminal profile.
 *
 * Color precedence: `NO_COLOR`/`TERM=dumb` win over everything; then `OPENZEN_TRUE_COLOR=1|0`;
 * then `COLORTERM=truecolor|24bit` or a direct-color `TERM`; otherwise 256 colors.
 * Unicode stays enabled by default and is disabled by `TERM=dumb` or `OPENZEN_ASCII=1`.
 */
export function detectTerminalProfile(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): TerminalProfile {
	const term = env.TERM?.toLowerCase() ?? "";
	const dumb = term === "dumb";
	let colorDepth: ColorDepth;
	if (noColorRequested(env) || dumb) {
		colorDepth = "none";
	} else {
		const override = trueColorOverride(env);
		if (override !== undefined) {
			colorDepth = override;
		} else {
			const colorTerm = env.COLORTERM?.toLowerCase() ?? "";
			const hasTrueColorHint = colorTerm === "truecolor" || colorTerm === "24bit" || term.endsWith("-direct");
			colorDepth = hasTrueColorHint ? "truecolor" : "256";
		}
	}

	return {
		colorDepth,
		unicode: !dumb && env.OPENZEN_ASCII !== "1",
		host: detectHost(env, platform),
		tmux: Boolean(env.TMUX),
	};
}
