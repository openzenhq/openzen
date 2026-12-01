import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { APP_NAME, ENV_AGENT_DIR, ENV_CONFIG_DIR, ENV_SESSION_DIR, getConfigDir } from "../src/config.ts";
import { formatPiImportNotice, getPiImportNoticePath, takePiImportNotice } from "../src/core/pi-import-notice.ts";
import { shortenHomePath } from "../src/utils/paths.ts";

const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../src/experimental/source-resolver.ts")).href;
const noticeModuleUrl = pathToFileURL(resolve(__dirname, "../src/core/pi-import-notice.ts")).href;
const migrationsModuleUrl = pathToFileURL(resolve(__dirname, "../src/migrations.ts")).href;

const temporaryDirectories: string[] = [];
const originalConfigDir = process.env[ENV_CONFIG_DIR];

function createTemporaryDirectory(prefix: string): string {
	const directory = mkdtempSync(join(tmpdir(), prefix));
	temporaryDirectories.push(directory);
	return directory;
}

afterEach(() => {
	if (originalConfigDir === undefined) delete process.env[ENV_CONFIG_DIR];
	else process.env[ENV_CONFIG_DIR] = originalConfigDir;
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

function childEnvironment(configDir: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, [ENV_CONFIG_DIR]: configDir, ...extra };
	delete env[ENV_AGENT_DIR];
	delete env[ENV_SESSION_DIR];
	return env;
}

function runNoticeChild(configDir: string): { status: number | null; stdout: string; stderr: string } {
	const script = `import { takePiImportNotice } from ${JSON.stringify(noticeModuleUrl)};
process.stdout.write(JSON.stringify(takePiImportNotice() ?? null));`;
	const result = spawnSync(process.execPath, ["--import", sourceResolverUrl, "--input-type=module", "-e", script], {
		env: childEnvironment(configDir),
		encoding: "utf8",
	});
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("pi import notice", () => {
	it("describes the OpenZen identity, the configured location, and the planned migration command", () => {
		const configDir = createTemporaryDirectory("openzen-notice-message-");
		process.env[ENV_CONFIG_DIR] = configDir;

		const notice = formatPiImportNotice();

		// The notice reports where OpenZen actually reads configuration, not a hardcoded home path.
		expect(notice).toContain(shortenHomePath(getConfigDir()));
		expect(notice).not.toContain(".openzen");
		expect(notice).toContain("migrate-from-pi");
		expect(notice).toContain("~/.pi");
		expect(notice.startsWith(APP_NAME)).toBe(true);
	});

	it("shows once and records the notice under the OpenZen config root", () => {
		const configDir = createTemporaryDirectory("openzen-notice-");
		process.env[ENV_CONFIG_DIR] = configDir;

		expect(takePiImportNotice()).toBe(formatPiImportNotice());
		expect(existsSync(getPiImportNoticePath())).toBe(true);
		expect(getPiImportNoticePath().startsWith(configDir)).toBe(true);
		expect(takePiImportNotice()).toBeUndefined();
	});

	it("does not repeat after a restart", () => {
		const configDir = createTemporaryDirectory("openzen-notice-restart-");

		const first = runNoticeChild(configDir);
		expect(first.stderr).toBe("");
		expect(first.status).toBe(0);
		expect(JSON.parse(first.stdout)).toContain("migrate-from-pi");

		const second = runNoticeChild(configDir);
		expect(second.stderr).toBe("");
		expect(second.status).toBe(0);
		expect(JSON.parse(second.stdout)).toBeNull();
	});

	it("does not read the pi config directory at startup", () => {
		const fakeHome = createTemporaryDirectory("openzen-fake-home-");
		const fakePi = join(fakeHome, ".pi");
		mkdirSync(join(fakePi, "agent"), { recursive: true });
		writeFileSync(join(fakePi, "agent", "settings.json"), JSON.stringify({ theme: "dark" }));
		writeFileSync(join(fakePi, "agent", "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "x" } }));

		const configDir = createTemporaryDirectory("openzen-notice-config-");
		const workingDir = createTemporaryDirectory("openzen-notice-cwd-");
		const preloadPath = join(createTemporaryDirectory("openzen-fs-probe-"), "preload.cjs");
		writeFileSync(
			preloadPath,
			`const fs = require("node:fs");
const path = require("node:path");
const prefix = path.resolve(process.env.OPENZEN_FS_PROBE_PREFIX).replace(/\\\\/g, "/").toLowerCase();
const log = process.env.OPENZEN_FS_PROBE_LOG;
function record(name, value) {
	try {
		if (typeof value !== "string" && !Buffer.isBuffer(value) && !(value instanceof URL)) return;
		const resolved = path.resolve(String(value)).replace(/\\\\/g, "/").toLowerCase();
		if (resolved === prefix || resolved.startsWith(prefix + "/")) fs.appendFileSync(log, name + " " + resolved + "\\n");
	} catch {}
}
for (const name of ["existsSync", "statSync", "lstatSync", "readFileSync", "readdirSync", "openSync", "readlinkSync", "accessSync", "realpathSync", "createReadStream"]) {
	const original = fs[name];
	if (typeof original !== "function") continue;
	fs[name] = function patched(value, ...args) {
		record(name, value);
		return original.call(this, value, ...args);
	};
}
`,
		);
		const probeLog = join(createTemporaryDirectory("openzen-probe-log-"), "access.log");

		const script = `import { takePiImportNotice } from ${JSON.stringify(noticeModuleUrl)};
import { runMigrations } from ${JSON.stringify(migrationsModuleUrl)};
const notice = takePiImportNotice();
runMigrations(process.cwd());
process.stdout.write(JSON.stringify({ notice: notice !== undefined }));`;
		const result = spawnSync(
			process.execPath,
			["--require", preloadPath, "--import", sourceResolverUrl, "--input-type=module", "-e", script],
			{
				cwd: workingDir,
				env: childEnvironment(configDir, {
					HOME: fakeHome,
					USERPROFILE: fakeHome,
					OPENZEN_FS_PROBE_PREFIX: fakePi,
					OPENZEN_FS_PROBE_LOG: probeLog,
				}),
				encoding: "utf8",
			},
		);

		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
		expect(JSON.parse(result.stdout)).toEqual({ notice: true });
		expect(existsSync(probeLog) ? readFileSync(probeLog, "utf8") : "").toBe("");

		// Prove the probe would have recorded an access, so the empty log above is meaningful.
		const controlLog = join(createTemporaryDirectory("openzen-probe-control-"), "access.log");
		const control = spawnSync(
			process.execPath,
			[
				"--require",
				preloadPath,
				"--input-type=module",
				"-e",
				`import { existsSync } from "node:fs"; existsSync(${JSON.stringify(join(fakePi, "agent", "settings.json"))});`,
			],
			{
				env: childEnvironment(configDir, {
					HOME: fakeHome,
					USERPROFILE: fakeHome,
					OPENZEN_FS_PROBE_PREFIX: fakePi,
					OPENZEN_FS_PROBE_LOG: controlLog,
				}),
				encoding: "utf8",
			},
		);
		expect(control.status).toBe(0);
		expect(readFileSync(controlLog, "utf8")).toContain("existsSync");
	}, 60_000);
});
