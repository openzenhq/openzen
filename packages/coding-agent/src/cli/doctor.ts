import { APP_NAME } from "../config.ts";
import { collectDoctorReport, doctorExitCode, formatDoctorReport } from "../core/doctor.ts";

const USAGE = `Usage: ${APP_NAME} doctor [--json]`;

/**
 * Run `openzen doctor`. It is intentionally synchronous and network-free so it works on a damaged
 * configuration before any settings manager, model runtime or migration runs.
 */
export function runDoctorCommand(args: string[]): number {
	if (args.includes("--help") || args.includes("-h")) {
		console.log(USAGE);
		return 0;
	}
	const unknown = args.filter((arg) => arg !== "--json");
	if (unknown.length > 0) {
		console.error(`Unknown option for doctor: ${unknown[0]}`);
		console.error(USAGE);
		return 2;
	}

	const report = collectDoctorReport({ cwd: process.cwd() });
	if (args.includes("--json")) {
		process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
	} else {
		console.log(formatDoctorReport(report));
	}
	return doctorExitCode(report);
}
