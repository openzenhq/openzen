// Child process fixture: repeatedly rewrite the session file (atomic staged temp + rename) so a
// SIGKILL can land mid-rewrite. The target is always a complete file either way.
// Run via `node --import source-resolver.ts rewrite-worker.ts <file> <sessionDir>`.
import { SessionManager } from "../../../src/core/session-manager.ts";

const [file, sessionDir] = process.argv.slice(2);
if (!file || !sessionDir) {
	throw new Error("usage: rewrite-worker.ts <file> <sessionDir>");
}

const session = SessionManager.open(file, sessionDir);
for (let i = 0; i < 1_000_000; i++) {
	session.rewriteSessionFile();
}
