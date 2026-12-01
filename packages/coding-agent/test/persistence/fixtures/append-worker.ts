// Child process fixture: open a session file and append `count` messages, then flush and exit.
// Run via `node --import source-resolver.ts append-worker.ts <file> <sessionDir> <count> <prefix>`.
import { SessionManager } from "../../../src/core/session-manager.ts";

const [file, sessionDir, countArg, prefix] = process.argv.slice(2);
if (!file || !sessionDir || !countArg || !prefix) {
	throw new Error("usage: append-worker.ts <file> <sessionDir> <count> <prefix>");
}
const count = Number(countArg);

const session = SessionManager.open(file, sessionDir);
for (let i = 0; i < count; i++) {
	session.appendMessage({ role: "user", content: `${prefix}-${i}`, timestamp: Date.now() });
}
session.flushSync();
session.dispose();
