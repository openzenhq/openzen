import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "coding-agent");
const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
const appName = manifest.piConfig?.name ?? manifest.name;

/** The published CLI package name. */
export const CODING_AGENT_NAME = manifest.name;
/** Directory name of the per-user config, from the package's `piConfig` (matches `CONFIG_DIR_NAME`). */
export const CONFIG_DIR_NAME = manifest.piConfig?.configDir ?? ".openzen";
/** Environment variable that overrides the agent config directory (matches `ENV_AGENT_DIR`). */
export const AGENT_DIR_ENV = `${appName.toUpperCase()}_CODING_AGENT_DIR`;
