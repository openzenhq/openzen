// Child process fixture for the Windows session publish tests.
// Run via
// `node --import source-resolver.ts session-publish-worker.ts <role> <file> <sessionDir> <barrierDir>`.
// Roles:
// - a: append once, then wait for b-first before rewriting; report rewrite duration/result.
// - b: append once, append a conflicting record, then append during a's rewrite.
// - holder: hold an idle read descriptor on the session file until told to close.
// - a-foreign: append once, rewrite while `holder` holds the file, then retry after the holder closes.
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SessionManager } from "../../../src/core/session-manager.ts";
import { readSessionFileState, SessionStorage } from "../../../src/core/session-storage.ts";
import { replaceFileAtomicallySync } from "../../../src/utils/atomic-file.ts";

const [role, file, sessionDir, barrierDir] = process.argv.slice(2);
if (!role || !file || !sessionDir || !barrierDir) {
	throw new Error("usage: session-publish-worker.ts <role> <file> <sessionDir> <barrierDir>");
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));

function waitFor(name: string): void {
	const path = join(barrierDir, name);
	while (!existsSync(path)) Atomics.wait(sleeper, 0, 0, 10);
}

function signal(name: string): void {
	writeFileSync(join(barrierDir, name), "");
}

function message(content: string) {
	return { role: "user" as const, content, timestamp: Date.now() };
}

function attemptRewrite(session: SessionManager): { ok: boolean; ms: number; error?: string } {
	const started = performance.now();
	try {
		session.rewriteSessionFile();
		return { ok: true, ms: Math.round(performance.now() - started) };
	} catch (error) {
		return {
			ok: false,
			ms: Math.round(performance.now() - started),
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

if (role === "a") {
	const session = SessionManager.open(file, sessionDir);
	session.appendMessage(message("a-before"));
	signal("ready-a");
	waitFor("go");
	// The load baseline is fixed here; b-first must be appended after this point.
	waitFor("b-first-done");
	signal("a-rewriting");
	const result = attemptRewrite(session);
	writeFileSync(
		join(barrierDir, "a-result"),
		result.ok ? `ok ${result.ms}` : `error ${result.ms} ${result.error ?? ""}`,
	);
} else if (role === "b") {
	const session = SessionManager.open(file, sessionDir);
	session.appendMessage(message("b-before"));
	signal("ready-b");
	waitFor("go");
	session.appendMessage(message("b-first"));
	signal("b-first-done");
	waitFor("a-rewriting");
	// Give a's rewrite time to enter its critical section before appending.
	Atomics.wait(sleeper, 0, 0, 150);
	try {
		session.appendMessage(message("b-second"));
		writeFileSync(join(barrierDir, "b-result"), "ok");
	} catch (error) {
		writeFileSync(join(barrierDir, "b-result"), `error ${error instanceof Error ? error.message : String(error)}`);
	}
} else if (role === "holder") {
	const fd = openSync(file, "r");
	signal("holder-ready");
	waitFor("close-holder");
	closeSync(fd);
	signal("holder-closed");
} else if (role === "a-slow") {
	const session = new SessionStorage(file, {
		replace: (tempPath, targetPath) => {
			// Signal while the session lock is held, then keep the publish critical section open.
			signal("a-in-replace");
			Atomics.wait(sleeper, 0, 0, 500);
			replaceFileAtomicallySync(tempPath, targetPath);
		},
	});
	const content = readFileSync(file, "utf8");
	const state = readSessionFileState(file);
	if (!state) throw new Error(`missing session file: ${file}`);
	const expected = { ...state, hash: createHash("sha256").update(content).digest("hex") };
	signal("ready-slow");
	waitFor("go");
	const started = performance.now();
	try {
		session.rewrite(content, expected);
		writeFileSync(join(barrierDir, "slow-result"), `ok ${Math.round(performance.now() - started)}`);
	} catch (error) {
		writeFileSync(
			join(barrierDir, "slow-result"),
			`error ${Math.round(performance.now() - started)} ${error instanceof Error ? error.message : String(error)}`,
		);
	}
} else if (role === "b-slow") {
	const session = SessionManager.open(file, sessionDir);
	signal("ready-b");
	waitFor("go");
	waitFor("a-in-replace");
	Atomics.wait(sleeper, 0, 0, 100);
	try {
		session.appendMessage(message("b-during-slow"));
		writeFileSync(join(barrierDir, "b-result"), "ok");
	} catch (error) {
		writeFileSync(join(barrierDir, "b-result"), `error ${error instanceof Error ? error.message : String(error)}`);
	}
} else if (role === "a-foreign") {
	const session = SessionManager.open(file, sessionDir);
	session.appendMessage(message("a-before"));
	signal("ready-a");
	waitFor("go");
	const first = attemptRewrite(session);
	writeFileSync(join(barrierDir, "a-result"), first.ok ? `ok ${first.ms}` : `error ${first.ms} ${first.error ?? ""}`);
	waitFor("retry-go");
	const retry = attemptRewrite(session);
	writeFileSync(join(barrierDir, "a-retry"), retry.ok ? `ok ${retry.ms}` : `error ${retry.ms} ${retry.error ?? ""}`);
} else {
	throw new Error(`unsupported role: ${role}`);
}
