import { Container, type SelectItem } from "@openzenhq/pi-tui";
import {
	APPROVAL_MODES,
	type ApprovalMode,
	type ApprovalModeState,
	formatApprovalModeState,
	isApprovalMode,
} from "../../../core/approval-mode.ts";
import { SelectSubmenu } from "./settings-submenu.ts";

const APPROVAL_MODE_DESCRIPTIONS: Record<ApprovalMode, string> = {
	"always-ask": "Ask before file writes and command execution",
	write: "Allow file writes; ask before commands",
	yolo: "Allow file writes and commands without approval prompts",
};

export interface ApprovalSelectorOptions {
	state: ApprovalModeState;
	projectSettingsPath?: string;
	/** Why the global settings layer cannot save, shown before the user selects. */
	saveBlockedReason?: string;
	onSelect: (mode: ApprovalMode) => void;
	onCancel: () => void;
}

/** `/approval` selector. Yolo requires a second, default-safe confirmation. */
export class ApprovalSelectorComponent extends Container {
	private readonly options: ApprovalSelectorOptions;
	private active: SelectSubmenu;

	constructor(options: ApprovalSelectorOptions) {
		super();
		this.options = options;
		this.active = this.buildModeList();
		this.addChild(this.active);
	}

	handleInput(data: string): void {
		this.active.handleInput(data);
	}

	private setActive(component: SelectSubmenu): void {
		this.clear();
		this.active = component;
		this.addChild(component);
	}

	private buildModeList(): SelectSubmenu {
		const { state, projectSettingsPath, saveBlockedReason } = this.options;
		const description = [`Current: ${formatApprovalModeState(state)}`];
		if (state.source === "cli") {
			description.push(
				"A --approval-mode CLI override controls this process. Saving a mode updates global settings but does not change this process.",
			);
		} else if (state.source === "project") {
			description.push(
				`Project settings${
					projectSettingsPath === undefined ? "" : ` (${projectSettingsPath})`
				} set the mode. Edit that file or use --approval-mode.`,
			);
		} else if (state.source === "session") {
			description.push(
				"This mode applies to this process only and is not saved. Select it again to retry saving, or use --approval-mode for a deliberate process-only run.",
			);
		}
		if (saveBlockedReason !== undefined) {
			description.push(`${saveBlockedReason}. A selection applies to this process only until the file is writable.`);
		}

		const items: SelectItem[] = APPROVAL_MODES.map((mode) => ({
			value: mode,
			label: `${mode === state.mode ? "✓ " : "  "}${mode}`,
			description: APPROVAL_MODE_DESCRIPTIONS[mode],
		}));
		items.push({
			value: "cancel",
			label: "  Cancel",
			description: "Leave the approval mode unchanged",
		});

		return new SelectSubmenu(
			"Approval mode",
			description.join("\n"),
			items,
			state.mode,
			(value) => {
				if (value === "yolo") {
					this.showYoloConfirmation();
				} else if (isApprovalMode(value)) {
					this.options.onSelect(value);
				} else {
					this.options.onCancel();
				}
			},
			() => this.options.onCancel(),
		);
	}

	private showYoloConfirmation(): void {
		const items: SelectItem[] = [
			{
				value: "enable",
				label: "Enable yolo mode",
				description: "Allow file writes and command execution without approval prompts",
			},
			{
				value: "cancel",
				label: "Cancel",
				description: "Return to approval mode selection",
			},
		];
		this.setActive(
			new SelectSubmenu(
				"Enable yolo mode?",
				"Yolo allows file writes and command execution without approval prompts. Only use it in a workspace you trust.",
				items,
				"cancel",
				(value) => {
					if (value === "enable") {
						this.options.onSelect("yolo");
					} else {
						this.setActive(this.buildModeList());
					}
				},
				() => this.setActive(this.buildModeList()),
			),
		);
	}
}
