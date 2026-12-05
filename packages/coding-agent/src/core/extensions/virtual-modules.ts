import * as bundledPiAgentCore from "@openzenhq/pi-agent-core";
import * as bundledPiAiModels from "@openzenhq/pi-ai/models";
import * as bundledPiAiOauth from "@openzenhq/pi-ai/oauth";
import * as bundledPiAiProviders from "@openzenhq/pi-ai/providers/all";
import * as bundledPiTui from "@openzenhq/pi-tui";
import * as bundledTypebox from "typebox";
import * as bundledTypeboxCompile from "typebox/compile";
import * as bundledTypeboxValue from "typebox/value";
// This import is safe because loader.ts exports are not re-exported from index.ts.
// Extensions can therefore import from openzen.
import * as bundledPiCodingAgent from "../../index.ts";
import { EXTENSION_MODULE_ALIASES, type ExtensionModuleKey } from "./extension-modules.ts";
import * as bundledPiAiExtensionView from "./pi-ai-extension-view.ts";

// Extensions resolve the pi-ai root to the compat entrypoint (a strict superset of the core
// entrypoint) plus TypeBox's Type, Static and TSchema: existing extensions using the old global API
// and pi-ai's former TypeBox re-exports keep working.
const moduleValues: Record<ExtensionModuleKey, unknown> = {
	"coding-agent": bundledPiCodingAgent,
	"agent-core": bundledPiAgentCore,
	tui: bundledPiTui,
	ai: bundledPiAiExtensionView,
	"ai/compat": bundledPiAiExtensionView,
	"ai/models": bundledPiAiModels,
	"ai/oauth": bundledPiAiOauth,
	"ai/providers/all": bundledPiAiProviders,
	typebox: bundledTypebox,
	"typebox/compile": bundledTypeboxCompile,
	"typebox/value": bundledTypeboxValue,
};

/** Modules available to extensions in source and compiled binary runtimes. */
export const VIRTUAL_MODULES: Record<string, unknown> = Object.fromEntries(
	EXTENSION_MODULE_ALIASES.flatMap((alias) =>
		alias.specifiers.map((specifier) => [specifier, moduleValues[alias.key]] as const),
	),
);
