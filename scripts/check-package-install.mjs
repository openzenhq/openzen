#!/usr/bin/env node

// The consumer installs only from tarballs already produced by `npm pack` and prefers the npm cache
// populated by the repository install. A missing packument may still be fetched from the registry;
// the installed CLI itself runs with OPENZEN_OFFLINE=1 and a redirected home.
process.env.npm_config_prefer_offline = "true";
process.env.npm_config_audit = "false";
process.env.npm_config_fund = "false";
process.env.npm_config_update_notifier = "false";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installConsumer, packageConsumerDirectoryName, smokeTestNpmConsumer } from "./local-package-install.mjs";
import { produceArtifactSet } from "./package-artifacts.mjs";
import { codingAgentName, smokeTestCodingAgent } from "./coding-agent-smoke.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-package-install-"));
try {
	const artifactSet = produceArtifactSet({ build: false, outDir: join(root, "artifacts"), repoRoot: process.cwd() });
	for (const pkg of artifactSet.packages) {
		const directory = join(root, "consumers", packageConsumerDirectoryName(pkg.name));
		installConsumer({ artifactSet, directory, packageNames: [pkg.name] });
		smokeTestNpmConsumer({ artifactSet, directory, packageName: pkg.name });
		if (pkg.name === codingAgentName) smokeTestCodingAgent(directory);
	}
	console.log(`Verified ${artifactSet.packages.length} isolated package consumers.`);
} finally {
	rmSync(root, { force: true, recursive: true });
}
