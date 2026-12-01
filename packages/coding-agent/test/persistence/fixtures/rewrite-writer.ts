// Child process fixture: capture a session file's state, wait for the parent's "go" barrier, then
// rewrite the whole file with divergent content through SessionStorage.
// Run via
// `node --import source-resolver.ts rewrite-writer.ts <sessionPath> <content> <id> <barrierDir>`.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readSessionFileState, SessionSizeMismatchError, SessionStorage } from "../../../src/core/session-storage.ts";

const [sessionPath, content, id, barrierDir] = process.argv.slice(2);
if (!sessionPath || !content || !id || !barrierDir) {
	throw new Error("usage: rewrite-writer.ts <sessionPath> <content> <id> <barrierDir>");
}

// Capture the state both writers will use as their rewrite precondition.
const state = readSessionFileState(sessionPath);
if (!state) throw new Error(`missing session file: ${sessionPath}`);
const expected = { ...state, hash: createHash("sha256").update(readFileSync(sessionPath)).digest("hex") };
writeFileSync(join(barrierDir, `ready-${id}`), "");

const go = join(barrierDir, "go");
const sleeper = new Int32Array(new SharedArrayBuffer(4));
while (!existsSync(go)) {
	Atomics.wait(sleeper, 0, 0, 5);
}

try {
	new SessionStorage(sessionPath).rewrite(content, expected);
	writeFileSync(join(barrierDir, `result-${id}`), "ok");
} catch (error) {
	if (!(error instanceof SessionSizeMismatchError)) throw error;
	writeFileSync(join(barrierDir, `result-${id}`), "conflict");
}
