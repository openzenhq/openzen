// Child process fixture: append a torn (unterminated) record, signal readiness, then hold until
// killed. Run via `node --import source-resolver.ts torn-writer.ts <file> <markerPath>`.
import { appendFileSync, writeFileSync } from "node:fs";

const [file, markerPath] = process.argv.slice(2);
if (!file || !markerPath) {
	throw new Error("usage: torn-writer.ts <file> <markerPath>");
}

// A partial JSON record without a trailing newline, simulating a crash mid-append.
appendFileSync(file, '{"type":"message","id":"torn","parentId":');
writeFileSync(markerPath, "ready");
setInterval(() => {}, 1000);
