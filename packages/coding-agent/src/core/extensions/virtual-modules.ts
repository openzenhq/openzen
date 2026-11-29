import * as bundledPiAgentCore from "@siderahq/pi-agent-core";
import * as bundledPiAiModels from "@siderahq/pi-ai/models";
import * as bundledPiAiOauth from "@siderahq/pi-ai/oauth";
import * as bundledPiAiProviders from "@siderahq/pi-ai/providers/all";
import * as bundledPiTui from "@siderahq/pi-tui";
import * as bundledTypebox from "typebox";
import * as bundledTypeboxCompile from "typebox/compile";
import * as bundledTypeboxValue from "typebox/value";
// This import is safe because loader.ts exports are not re-exported from index.ts.
// Extensions can therefore import from sidera.
import * as bundledPiCodingAgent from "../../index.ts";
import * as bundledPiAiExtensionView from "./pi-ai-extension-view.ts";

/** Modules available to extensions in source and compiled binary runtimes. */
export const VIRTUAL_MODULES: Record<string, unknown> = {
	typebox: bundledTypebox,
	"typebox/compile": bundledTypeboxCompile,
	"typebox/value": bundledTypeboxValue,
	"@sinclair/typebox": bundledTypebox,
	"@sinclair/typebox/compile": bundledTypeboxCompile,
	"@sinclair/typebox/value": bundledTypeboxValue,
	"@siderahq/pi-agent-core": bundledPiAgentCore,
	"@siderahq/pi-tui": bundledPiTui,
	// Extensions resolve the pi-ai root to the compat entrypoint (a strict
	// superset of the core entrypoint) plus TypeBox's Type, Static and TSchema:
	// existing extensions using the old global API and pi-ai's former TypeBox
	// re-exports keep working.
	"@siderahq/pi-ai": bundledPiAiExtensionView,
	"@siderahq/pi-ai/compat": bundledPiAiExtensionView,
	"@siderahq/pi-ai/models": bundledPiAiModels,
	"@siderahq/pi-ai/oauth": bundledPiAiOauth,
	"@siderahq/pi-ai/providers/all": bundledPiAiProviders,
	sidera: bundledPiCodingAgent,
	// Upstream scopes: extensions written for pi keep importing these names, so they resolve to this
	// build's modules instead of an installed pi package.
	"@earendil-works/pi-agent-core": bundledPiAgentCore,
	"@earendil-works/pi-tui": bundledPiTui,
	"@earendil-works/pi-ai": bundledPiAiExtensionView,
	"@earendil-works/pi-ai/compat": bundledPiAiExtensionView,
	"@earendil-works/pi-ai/models": bundledPiAiModels,
	"@earendil-works/pi-ai/oauth": bundledPiAiOauth,
	"@earendil-works/pi-ai/providers/all": bundledPiAiProviders,
	"@earendil-works/pi-coding-agent": bundledPiCodingAgent,
	"@mariozechner/pi-agent-core": bundledPiAgentCore,
	"@mariozechner/pi-tui": bundledPiTui,
	"@mariozechner/pi-ai": bundledPiAiExtensionView,
	"@mariozechner/pi-ai/compat": bundledPiAiExtensionView,
	"@mariozechner/pi-ai/models": bundledPiAiModels,
	"@mariozechner/pi-ai/oauth": bundledPiAiOauth,
	"@mariozechner/pi-ai/providers/all": bundledPiAiProviders,
	"@mariozechner/pi-coding-agent": bundledPiCodingAgent,
};
