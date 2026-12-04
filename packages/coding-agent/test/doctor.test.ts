import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { collectDoctorReport, type DoctorOptions, doctorExitCode } from "../src/core/doctor.ts";
import { CURRENT_SETTINGS_VERSION } from "../src/core/settings-schema.ts";

const temporaryDirectories: string[] = [];

function createDirectories(): { agentDir: string; projectDir: string; settingsPath: string } {
	const root = mkdtempSync(join(tmpdir(), "openzen-doctor-"));
	temporaryDirectories.push(root);
	const agentDir = join(root, "agent");
	const projectDir = join(root, "project");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(projectDir, { recursive: true });
	return { agentDir, projectDir, settingsPath: join(agentDir, "settings.json") };
}

function baseOptions(agentDir: string, projectDir: string): DoctorOptions {
	return {
		cwd: projectDir,
		agentDir,
		platform: "linux",
		env: { PATH: "/usr/local/bin:/usr/bin" },
		executable: (name) => (name === "bash" ? "/usr/bin/bash" : undefined),
		canWrite: () => true,
		nodeVersion: "22.19.0",
	};
}

function check(report: ReturnType<typeof collectDoctorReport>, id: string) {
	const found = report.checks.find((entry) => entry.id === id);
	if (!found) throw new Error(`Missing doctor check ${id}`);
	return found;
}

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

describe("doctor report", () => {
	it("reports every required area and exits 0 for warnings only", () => {
		const { agentDir, projectDir } = createDirectories();

		const report = collectDoctorReport(baseOptions(agentDir, projectDir));

		expect(report.version).toBe(1);
		expect(report.checks.map((entry) => entry.id)).toEqual([
			"node",
			"shell",
			"path",
			"write-access",
			"config-dir",
			"auth",
			"terminal",
			"install-method",
			"last-crash",
			"settings",
			"approval-mode",
			"settings-quarantine",
		]);
		expect(check(report, "node").status).toBe("ok");
		expect(check(report, "shell").status).toBe("ok");
		expect(check(report, "path").status).toBe("ok");
		expect(check(report, "write-access").status).toBe("ok");
		expect(check(report, "config-dir").status).toBe("ok");
		expect(check(report, "auth").status).toBe("warning");
		expect(check(report, "last-crash").status).toBe("ok");
		expect(check(report, "settings").status).toBe("ok");
		expect(check(report, "approval-mode").status).toBe("ok");
		expect(check(report, "approval-mode").details).toEqual({ mode: "always-ask", source: "default" });
		expect(check(report, "settings-quarantine").status).toBe("ok");
		expect(doctorExitCode(report)).toBe(0);
	});

	it("reports global, project and CLI approval modes and their sources", () => {
		const { agentDir, projectDir, settingsPath } = createDirectories();
		writeFileSync(settingsPath, JSON.stringify({ approvalMode: "write" }));

		let report = collectDoctorReport(baseOptions(agentDir, projectDir));
		expect(check(report, "approval-mode")).toMatchObject({
			status: "ok",
			message: "Effective approval mode: write (global).",
			details: { mode: "write", source: "global" },
		});

		mkdirSync(join(projectDir, ".openzen"), { recursive: true });
		writeFileSync(join(projectDir, ".openzen", "settings.json"), JSON.stringify({ approvalMode: "yolo" }));
		report = collectDoctorReport({ ...baseOptions(agentDir, projectDir), projectTrusted: true });
		expect(check(report, "approval-mode")).toMatchObject({
			message: "Effective approval mode: yolo (project).",
			details: { mode: "yolo", source: "project" },
		});

		report = collectDoctorReport({
			...baseOptions(agentDir, projectDir),
			projectTrusted: true,
			approvalModeOverride: "always-ask",
		});
		expect(check(report, "approval-mode")).toMatchObject({
			message: "Effective approval mode: always-ask (CLI).",
			details: { mode: "always-ask", source: "cli" },
		});
	});

	it("does not apply an untrusted project approval mode", () => {
		const { agentDir, projectDir } = createDirectories();
		mkdirSync(join(projectDir, ".openzen"), { recursive: true });
		writeFileSync(join(projectDir, ".openzen", "settings.json"), JSON.stringify({ approvalMode: "yolo" }));

		const report = collectDoctorReport({ ...baseOptions(agentDir, projectDir), projectTrusted: false });

		expect(check(report, "approval-mode")).toMatchObject({
			message: "Effective approval mode: always-ask (default).",
			details: { mode: "always-ask", source: "default" },
		});
	});

	it("warns about a newer read-only settings file while reporting its approval mode", () => {
		const { agentDir, projectDir, settingsPath } = createDirectories();
		const content = JSON.stringify({
			schemaVersion: CURRENT_SETTINGS_VERSION + 1,
			approvalMode: "yolo",
		});
		writeFileSync(settingsPath, content);

		const report = collectDoctorReport(baseOptions(agentDir, projectDir));
		const approval = check(report, "approval-mode");

		expect(approval.status).toBe("warning");
		expect(approval.message).toContain("Effective approval mode: yolo (global).");
		expect(approval.message).toContain("read-only");
		expect(approval.details).toEqual({ mode: "yolo", source: "global", readOnly: true });
		expect(readFileSync(settingsPath, "utf-8")).toBe(content);
	});

	it("exits 1 when Node is older than the engine requirement", () => {
		const { agentDir, projectDir } = createDirectories();
		const report = collectDoctorReport({ ...baseOptions(agentDir, projectDir), nodeVersion: "20.10.0" });

		expect(check(report, "node").status).toBe("error");
		expect(doctorExitCode(report)).toBe(1);
	});

	it("reports damaged settings without quarantining them", () => {
		const { agentDir, projectDir, settingsPath } = createDirectories();
		writeFileSync(settingsPath, '{"theme":"dark"');

		const report = collectDoctorReport(baseOptions(agentDir, projectDir));

		expect(check(report, "settings").status).toBe("error");
		expect(check(report, "settings").message).toContain(settingsPath);
		expect(doctorExitCode(report)).toBe(1);
		expect(readFileSync(settingsPath, "utf-8")).toBe('{"theme":"dark"');
		expect(readdirSync(agentDir).filter((name) => name.includes(".broken-"))).toEqual([]);
	});

	it("reports quarantined settings files without changing them", () => {
		const { agentDir, projectDir } = createDirectories();
		const brokenPath = join(agentDir, "settings.json.broken-123");
		writeFileSync(brokenPath, '{"theme":"dark"');

		const report = collectDoctorReport(baseOptions(agentDir, projectDir));

		expect(check(report, "settings-quarantine").status).toBe("warning");
		expect(check(report, "settings-quarantine").message).toContain(brokenPath);
		expect(readFileSync(brokenPath, "utf-8")).toBe('{"theme":"dark"');
		expect(doctorExitCode(report)).toBe(0);
	});

	it("reports unknown keys and pruned leaves as warnings without values", () => {
		const { agentDir, projectDir, settingsPath } = createDirectories();
		writeFileSync(
			settingsPath,
			JSON.stringify({
				httpProxy: "http://user:super-secret@proxy.example",
				compaction: { reserveTokens: -1 },
				extensionSetting: { enabled: true },
			}),
		);

		const report = collectDoctorReport(baseOptions(agentDir, projectDir));
		const settings = check(report, "settings");

		expect(settings.status).toBe("warning");
		expect(settings.message).toContain("compaction.reserveTokens");
		expect(settings.message).toContain("extensionSetting");
		expect(settings.message).not.toContain("super-secret");
		expect(doctorExitCode(report)).toBe(0);
		// Doctor is read-only.
		expect(JSON.parse(readFileSync(settingsPath, "utf-8")).compaction).toEqual({ reserveTokens: -1 });
	});

	it("does not leak credentials from auth.json", () => {
		const { agentDir, projectDir } = createDirectories();
		writeFileSync(
			join(agentDir, "auth.json"),
			JSON.stringify({ anthropic: { type: "api_key", key: "sk-super-secret" } }),
		);

		const report = collectDoctorReport(baseOptions(agentDir, projectDir));
		const serialized = JSON.stringify(report);

		expect(check(report, "auth").status).toBe("ok");
		expect(serialized).not.toContain("sk-super-secret");
		expect(serialized).toContain("1 credential");
	});

	it("reports an unparseable auth file as an error without quoting it", () => {
		const { agentDir, projectDir } = createDirectories();
		writeFileSync(join(agentDir, "auth.json"), '{"anthropic":{"key":"sk-super-secret"');

		const report = collectDoctorReport(baseOptions(agentDir, projectDir));

		expect(check(report, "auth").status).toBe("error");
		expect(JSON.stringify(report)).not.toContain("sk-super-secret");
		expect(doctorExitCode(report)).toBe(1);
	});

	it("reports the last crash without its message or stack", () => {
		const { agentDir, projectDir } = createDirectories();
		writeFileSync(
			join(agentDir, "crashes.json"),
			JSON.stringify([
				{
					timestamp: "2026-01-01T00:00:00.000Z",
					version: "0.0.1",
					kind: "uncaught_exception",
					message: "secret crash detail",
					stack: "at secret",
					sessionFile: null,
					cwd: "/tmp",
				},
			]),
		);

		const report = collectDoctorReport(baseOptions(agentDir, projectDir));
		const crash = check(report, "last-crash");

		expect(crash.status).toBe("warning");
		expect(crash.message).toContain("2026-01-01T00:00:00.000Z");
		expect(JSON.stringify(report)).not.toContain("secret crash detail");
	});

	it("reports missing shells as a warning and empty PATH as an error", () => {
		const { agentDir, projectDir } = createDirectories();
		const report = collectDoctorReport({
			...baseOptions(agentDir, projectDir),
			executable: () => undefined,
			env: { PATH: "" },
		});

		expect(check(report, "shell").status).toBe("warning");
		expect(check(report, "path").status).toBe("error");
		expect(doctorExitCode(report)).toBe(1);
	});
});

describe("doctor CLI", () => {
	const cliPath = resolve(__dirname, "../src/cli.ts");
	const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../src/experimental/source-resolver.ts")).href;

	function runDoctor(
		agentDir: string,
		projectDir: string,
		extraArgs: string[] = [],
	): { code: number | null; stdout: string; stderr: string } {
		const result = spawnSync(
			process.execPath,
			["--import", sourceResolverUrl, cliPath, "doctor", "--json", ...extraArgs],
			{
				cwd: projectDir,
				env: { ...process.env, [ENV_AGENT_DIR]: agentDir, OPENZEN_OFFLINE: "1" },
				encoding: "utf8",
				timeout: 60_000,
			},
		);
		return { code: result.status, stdout: result.stdout, stderr: result.stderr };
	}

	it("prints parseable JSON and exits 0 for warning-only states", () => {
		const { agentDir, projectDir } = createDirectories();

		const result = runDoctor(agentDir, projectDir);

		expect(result.code).toBe(0);
		const report = JSON.parse(result.stdout) as ReturnType<typeof collectDoctorReport>;
		expect(report.version).toBe(1);
		expect(report.checks.some((entry) => entry.id === "node")).toBe(true);
	});

	it("reports a CLI approval-mode override in JSON", () => {
		const { agentDir, projectDir } = createDirectories();

		const result = runDoctor(agentDir, projectDir, ["--approval-mode", "yolo"]);

		expect(result.code).toBe(0);
		const report = JSON.parse(result.stdout) as ReturnType<typeof collectDoctorReport>;
		expect(check(report, "approval-mode")).toMatchObject({
			status: "ok",
			message: "Effective approval mode: yolo (CLI).",
			details: { mode: "yolo", source: "cli" },
		});
	});

	it("accepts the equals form for a CLI approval-mode override", () => {
		const { agentDir, projectDir } = createDirectories();

		const result = runDoctor(agentDir, projectDir, ["--approval-mode=yolo"]);

		expect(result.code).toBe(0);
		const report = JSON.parse(result.stdout) as ReturnType<typeof collectDoctorReport>;
		expect(check(report, "approval-mode")).toMatchObject({
			message: "Effective approval mode: yolo (CLI).",
			details: { mode: "yolo", source: "cli" },
		});
	});

	it("does not apply project approval settings without a trust decision", () => {
		const { agentDir, projectDir } = createDirectories();
		mkdirSync(join(projectDir, ".openzen"), { recursive: true });
		writeFileSync(join(projectDir, ".openzen", "settings.json"), JSON.stringify({ approvalMode: "yolo" }));

		const result = runDoctor(agentDir, projectDir);

		expect(result.code).toBe(0);
		const report = JSON.parse(result.stdout) as ReturnType<typeof collectDoctorReport>;
		expect(check(report, "approval-mode").details).toEqual({ mode: "always-ask", source: "default" });
	});

	it("exits 1 on damaged settings while still printing JSON", () => {
		const { agentDir, projectDir, settingsPath } = createDirectories();
		writeFileSync(settingsPath, '{"theme":"dark"');

		const result = runDoctor(agentDir, projectDir);

		expect(result.code).toBe(1);
		const report = JSON.parse(result.stdout) as ReturnType<typeof collectDoctorReport>;
		expect(report.checks.find((entry) => entry.id === "settings")?.status).toBe("error");
		expect(existsSync(settingsPath)).toBe(true);
	});

	it("leaves managed-install staging and Windows quarantine untouched", () => {
		const { agentDir, projectDir } = createDirectories();
		const managedRoot = mkdtempSync(join(tmpdir(), "openzen-doctor-managed-"));
		temporaryDirectories.push(managedRoot);
		const releaseDir = join(managedRoot, "releases", "1.0.0", "node_modules", "openzen");
		mkdirSync(releaseDir, { recursive: true });
		writeFileSync(
			join(managedRoot, "managed-install.json"),
			JSON.stringify({ kind: "pi-managed-install", schemaVersion: 1, layout: "releases-v1" }),
		);
		const staging = join(managedRoot, "staging", "update-test");
		mkdirSync(staging, { recursive: true });
		writeFileSync(join(staging, "marker"), "staging");
		const quarantine = join(managedRoot, "releases", "1.0.0", "node_modules", ".pi-native-quarantine");
		mkdirSync(quarantine, { recursive: true });
		writeFileSync(join(quarantine, "marker"), "quarantine");

		const result = spawnSync(process.execPath, ["--import", sourceResolverUrl, cliPath, "doctor", "--json"], {
			cwd: projectDir,
			env: {
				...process.env,
				[ENV_AGENT_DIR]: agentDir,
				OPENZEN_OFFLINE: "1",
				OPENZEN_MANAGED_INSTALL_ROOT: managedRoot,
				OPENZEN_PACKAGE_DIR: releaseDir,
			},
			encoding: "utf8",
			timeout: 60_000,
		});

		expect(result.status).toBe(0);
		expect(existsSync(join(staging, "marker"))).toBe(true);
		if (process.platform === "win32") expect(existsSync(join(quarantine, "marker"))).toBe(true);
	});
});
