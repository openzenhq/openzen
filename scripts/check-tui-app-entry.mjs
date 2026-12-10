import { createAgentShell } from "@openzenhq/pi-tui/app";

if (typeof createAgentShell !== "function") {
	throw new Error("@openzenhq/pi-tui/app does not export createAgentShell");
}
console.log("TUI app entry smoke passed.");
