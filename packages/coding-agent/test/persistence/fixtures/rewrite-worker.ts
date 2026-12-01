// Child process fixture: repeatedly rewrite the session file with different complete content so a
// kill can distinguish the old file from the new one. Run via
// `node --import source-resolver.ts rewrite-worker.ts <file> <markerPath>`.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { readSessionFileState, SessionStorage } from "../../../src/core/session-storage.ts";

const [file, markerPath] = process.argv.slice(2);
if (!file || !markerPath) {
	throw new Error("usage: rewrite-worker.ts <file> <markerPath>");
}

const storage = new SessionStorage(file);
const header = `${JSON.stringify({
	type: "session",
	version: 3,
	id: "loop",
	timestamp: "2025-01-01T00:00:00Z",
	cwd: "/tmp",
})}\n`;

function content(iteration: number): string {
	const lines = [header];
	for (let index = 0; index < 20; index++) {
		lines.push(
			`${JSON.stringify({
				type: "message",
				id: `loop-${iteration}-${index}`,
				parentId: null,
				timestamp: "2025-01-01T00:00:01Z",
				message: { role: "user", content: `loop-${iteration}-${index}`, timestamp: 1 },
			})}\n`,
		);
	}
	return lines.join("");
}

writeFileSync(markerPath, "ready");

for (let iteration = 0; ; iteration++) {
	const body = content(iteration);
	const state = readSessionFileState(file);
	if (!state) throw new Error(`missing session file: ${file}`);
	const expected = {
		...state,
		hash: createHash("sha256").update(readFileSync(file)).digest("hex"),
	};
	storage.rewrite(body, expected);
}
