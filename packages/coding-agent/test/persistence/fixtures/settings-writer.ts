// Child process fixture: load settings, wait for the parent's "go" barrier, set one field, flush.
// Run via
// `node --import source-resolver.ts settings-writer.ts <projectDir> <agentDir> <field> <value> <barrierDir>`.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SettingsManager } from "../../../src/core/settings-manager.ts";

const [projectDir, agentDir, field, value, barrierDir] = process.argv.slice(2);
if (!projectDir || !agentDir || !field || !value || !barrierDir) {
	throw new Error("usage: settings-writer.ts <projectDir> <agentDir> <field> <value> <barrierDir>");
}

// Load before announcing readiness: both writers must see the missing file before either writes.
const manager = SettingsManager.create(projectDir, agentDir);
writeFileSync(join(barrierDir, `ready-${field}`), "");

const go = join(barrierDir, "go");
const sleeper = new Int32Array(new SharedArrayBuffer(4));
while (!existsSync(go)) {
	Atomics.wait(sleeper, 0, 0, 5);
}

if (field === "theme") {
	manager.setTheme(value);
} else if (field === "defaultModel") {
	manager.setDefaultModel(value);
} else {
	throw new Error(`unsupported field: ${field}`);
}
await manager.flush();
