// Child process fixture: construct AuthStorage after a barrier, then write one provider.
// Run via `node --import source-resolver.ts auth-first-create-worker.ts <authPath> <provider> <key> <barrierDir>`.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AuthStorage, FileAuthStorageBackend } from "../../../src/core/auth-storage.ts";

const [authPath, provider, key, barrierDir] = process.argv.slice(2);
if (!authPath || !provider || !key || !barrierDir) {
	throw new Error("usage: auth-first-create-worker.ts <authPath> <provider> <key> <barrierDir>");
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));

function waitFor(name: string): void {
	const path = join(barrierDir, name);
	while (!existsSync(path)) Atomics.wait(sleeper, 0, 0, 10);
}

// Construct before the barrier so both processes can observe the missing file.
const storage = AuthStorage.fromStorage(new FileAuthStorageBackend(authPath));
writeFileSync(join(barrierDir, `ready-${provider}`), "");
waitFor("go");

try {
	await storage.modify(provider, async () => ({ type: "api_key", key }));
	writeFileSync(join(barrierDir, `result-${provider}`), "ok");
} catch (error) {
	writeFileSync(
		join(barrierDir, `result-${provider}`),
		`error ${error instanceof Error ? error.message : String(error)}`,
	);
}
