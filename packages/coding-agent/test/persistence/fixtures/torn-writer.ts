// Child process fixture: append records through the production SessionStorage path in a loop so the
// parent can kill it at an arbitrary point. The file may end with a torn record if the kill lands
// inside an append. Run via
// `node --import source-resolver.ts torn-writer.ts <file> <markerPath>`.
import { writeFileSync } from "node:fs";
import { SessionStorage } from "../../../src/core/session-storage.ts";

const [file, markerPath] = process.argv.slice(2);
if (!file || !markerPath) {
	throw new Error("usage: torn-writer.ts <file> <markerPath>");
}

const storage = new SessionStorage(file);
writeFileSync(markerPath, "ready");

// A large record makes a kill more likely to land inside the write syscall.
const payload = "x".repeat(64 * 1024);
for (let i = 0; ; i++) {
	storage.append(
		`${JSON.stringify({
			type: "message",
			id: `w${i}`,
			parentId: null,
			timestamp: "2025-01-01T00:00:01Z",
			message: { role: "user", content: `w-${i}-${payload}`, timestamp: 1 },
		})}\n`,
	);
}
