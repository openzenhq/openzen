/**
 * `createAgentShell`: the domain-free composition layer.
 *
 * The shell owns layout and the visual zones. It reads `ShellFacts`/`TranscriptSnapshot` from the
 * host, wires the Phase 1 components together, and exposes only mount/focus/slots/options/layout/
 * invalidate/dispose. Input routing, the focus stack, and overlays belong to the controller.
 */

import { type Component, Container, isViewportTUI, type TUI } from "../../tui.ts";
import { renderActivityLane } from "../activity/lane.ts";
import { BandComposer } from "../composer/band.ts";
import type { ActivityFacts, ShellFacts, TranscriptSnapshot, WelcomeFacts } from "../facts.ts";
import type { AgentShell, AgentShellHost, ShellMode, ShellOptions, ShellSlots, ShellZone } from "../host.ts";
import { StatusBand } from "../status/band.ts";
import type { ShellTheme } from "../theme/contract.ts";
import { DEFAULT_SHELL_THEME } from "../theme/default.ts";
import { DEFAULT_SHELL_METRICS } from "../theme/metrics.ts";
import { DEFAULT_SHELL_STRINGS, type ShellStrings } from "../theme/strings.ts";
import { WelcomeCard } from "../welcome/card.ts";
import { type ResolvedShellSlots, resolveShellSlots } from "./slots.ts";
import { createShellViewport, type ShellViewport, TranscriptDocument } from "./viewport.ts";
import { computeZones } from "./zones.ts";

/** The card needs a shape even when the host has no welcome facts yet. */
const EMPTY_WELCOME: WelcomeFacts = {
	version: "",
	name: "",
	mark: [],
	wordmark: [],
	hints: "",
};

/** One-shot welcome sweep length; the card itself owns no timer. */
const INTRO_DURATION_MS = 1200;
const INTRO_FRAME_MS = 16;

/**
 * The activity lane as a component. It keeps the facts, theme, strings, frame, and timestamp, and
 * the shell drives the spinner timer only while the lane is active.
 */
class ActivityView implements Component {
	private facts: ActivityFacts = { kind: "idle" };
	private theme: ShellTheme;
	private strings: ShellStrings;
	private frame = 0;
	private now = Date.now();

	constructor(theme: ShellTheme, strings: ShellStrings) {
		this.theme = theme;
		this.strings = strings;
	}

	setFacts(facts: ActivityFacts): void {
		this.facts = facts;
	}

	setTheme(theme: ShellTheme): void {
		this.theme = theme;
	}

	setStrings(strings: ShellStrings): void {
		this.strings = strings;
	}

	tick(): void {
		this.frame += 1;
		this.now = Date.now();
	}

	/** Whether the lane can render any row at the current facts. */
	hasActivity(): boolean {
		return (
			this.facts.kind !== "idle" ||
			(this.facts.queued ?? 0) > 0 ||
			(this.facts.notices?.some((notice) => notice.length > 0) ?? false)
		);
	}

	render(width: number): readonly string[] {
		return renderActivityLane(this.facts, this.theme, width, this.frame, this.now, this.strings);
	}

	invalidate(): void {
		// Rows are a pure function of the current facts/frame/now.
	}
}

function resolveOptions(tui: TUI, options: Partial<ShellOptions>): ShellOptions {
	const defaultMode: ShellMode = isViewportTUI(tui) ? "fullscreen" : "regular";
	return {
		mode: options.mode ?? defaultMode,
		theme: options.theme ?? DEFAULT_SHELL_THEME,
		strings: options.strings ?? DEFAULT_SHELL_STRINGS,
		metrics: options.metrics ?? DEFAULT_SHELL_METRICS,
		density: options.density ?? "comfortable",
		initialExpanded: options.initialExpanded ?? false,
		slots: { ...(options.slots ?? {}) },
		statusMode: options.statusMode ?? "band",
	};
}

class Shell implements AgentShell {
	private readonly tui: TUI;
	private readonly host: AgentShellHost;
	private options: ShellOptions;
	private facts: ShellFacts;
	private snapshot: TranscriptSnapshot;
	private activityFacts: ActivityFacts;

	private readonly composer: BandComposer;
	private readonly statusBand: StatusBand;
	private readonly welcomeCard: WelcomeCard;
	private readonly transcriptDocument: TranscriptDocument;
	private readonly activityView: ActivityView;
	private readonly welcomeHost: Component;
	private readonly statusHost: Component;

	private root: Component | undefined;
	private rootIsViewport = false;
	private fullscreenViewport: ShellViewport | undefined;
	private fullscreenDocument: Container | undefined;
	private mounted = false;
	private spinnerTimer: NodeJS.Timeout | undefined;
	private introTimer: NodeJS.Timeout | undefined;
	private introStarted = false;

	constructor(tui: TUI, host: AgentShellHost, options: Partial<ShellOptions>) {
		this.tui = tui;
		this.host = host;
		this.options = resolveOptions(tui, options);
		this.facts = host.facts();
		this.snapshot = host.transcript();
		this.activityFacts = this.facts.activity ?? { kind: "idle" };

		const { theme, strings, metrics } = this.options;
		this.composer = new BandComposer(tui, theme, strings, metrics, { facts: this.facts.composer });
		this.statusBand = new StatusBand(this.facts.status, theme, metrics, host.actions);
		this.welcomeCard = new WelcomeCard(this.facts.welcome ?? EMPTY_WELCOME, theme);
		this.welcomeCard.setExpanded(this.options.initialExpanded === true);
		this.transcriptDocument = new TranscriptDocument();
		this.transcriptDocument.setSnapshot(this.snapshot);
		this.activityView = new ActivityView(theme, strings);
		this.activityView.setFacts(this.activityFacts);

		this.welcomeHost = {
			render: (width) => this.renderWelcome(width),
			invalidate: () => this.welcomeCard.invalidate(),
		};
		this.statusHost = {
			render: (width) => (this.resolveSlots().showStatusBand ? this.statusBand.render(width) : []),
			invalidate: () => this.statusBand.invalidate(),
		};
	}

	mount(): void {
		if (this.mounted) return;
		this.mounted = true;
		this.refresh();
		this.attach();
		this.syncSpinner();
		this.syncIntro();
		this.tui.requestRender();
	}

	dispose(): void {
		this.stopSpinner();
		this.stopIntro();
		this.detach();
		this.mounted = false;
	}

	focusTarget(): Component {
		return this.resolveSlots().editor ?? this.composer.editor;
	}

	setSlots(slots: Partial<ShellSlots>): void {
		this.options = { ...this.options, slots: { ...this.options.slots, ...slots } };
		if (!this.mounted) return;
		this.attach();
		this.tui.requestRender();
	}

	setOptions(next: Partial<ShellOptions>): void {
		const previous = this.options;
		const merged: ShellOptions = {
			mode: next.mode ?? previous.mode,
			theme: next.theme ?? previous.theme,
			strings: next.strings ?? previous.strings,
			metrics: next.metrics ?? previous.metrics,
			density: next.density ?? previous.density,
			initialExpanded: next.initialExpanded ?? previous.initialExpanded,
			slots: next.slots === undefined ? previous.slots : { ...next.slots },
			statusMode: next.statusMode ?? previous.statusMode,
		};
		this.options = merged;

		const { theme, strings, metrics } = merged;
		this.composer.setTheme(theme);
		this.composer.setStrings(strings);
		this.composer.setMetrics(metrics);
		this.statusBand.setTheme(theme);
		this.statusBand.setMetrics(metrics);
		this.statusBand.setActions(this.host.actions);
		this.welcomeCard.setTheme(theme);
		this.welcomeCard.setExpanded(merged.initialExpanded === true);
		this.activityView.setTheme(theme);
		this.activityView.setStrings(strings);

		if (previous.metrics !== metrics) {
			// Restart below so a new spinner interval takes effect; an unchanged interval just resumes.
			this.stopSpinner();
		}

		if (!this.mounted) return;
		if (
			previous.mode !== merged.mode ||
			previous.statusMode !== merged.statusMode ||
			previous.slots !== merged.slots
		) {
			this.attach();
		}
		this.syncSpinner();
		this.tui.requestRender();
	}

	layout(mode: ShellMode): void {
		if (this.options.mode !== mode) {
			this.options = { ...this.options, mode };
			if (this.mounted) this.attach();
		}
		this.tui.requestRender();
	}

	invalidate(zone?: ShellZone): void {
		if (!this.mounted) return;
		switch (zone) {
			case undefined:
			case "all":
				this.refresh();
				this.syncSpinner();
				this.syncIntro();
				break;
			case "status":
				this.facts = this.host.facts();
				this.statusBand.setFacts(this.facts.status);
				this.statusBand.setActions(this.host.actions);
				break;
			case "activity":
				this.facts = this.host.facts();
				this.activityFacts = this.facts.activity ?? { kind: "idle" };
				this.activityView.setFacts(this.activityFacts);
				this.syncSpinner();
				break;
			case "composer":
				this.facts = this.host.facts();
				this.composer.setFacts(this.facts.composer);
				break;
			case "welcome":
				this.facts = this.host.facts();
				this.welcomeCard.setFacts(this.facts.welcome ?? EMPTY_WELCOME);
				this.syncIntro();
				break;
			case "transcript":
				this.snapshot = this.host.transcript();
				this.transcriptDocument.setSnapshot(this.snapshot);
				break;
		}
		this.tui.requestRender();
	}

	/** Pull host state into every component. Theme/strings/metrics are updated by setOptions. */
	private refresh(): void {
		this.facts = this.host.facts();
		this.snapshot = this.host.transcript();
		this.statusBand.setFacts(this.facts.status);
		this.statusBand.setActions(this.host.actions);
		this.welcomeCard.setFacts(this.facts.welcome ?? EMPTY_WELCOME);
		this.composer.setFacts(this.facts.composer);
		this.activityFacts = this.facts.activity ?? { kind: "idle" };
		this.activityView.setFacts(this.activityFacts);
		this.transcriptDocument.setSnapshot(this.snapshot);
	}

	private resolveSlots(): ResolvedShellSlots {
		return resolveShellSlots(this.options.slots ?? {}, this.options.statusMode);
	}

	private editorComponent(): Component {
		return this.resolveSlots().editor ?? this.composer;
	}

	private welcomeVisible(): boolean {
		return (
			this.resolveSlots().showWelcome &&
			this.facts.welcome !== undefined &&
			this.snapshot.items.length === 0 &&
			this.snapshot.total === 0
		);
	}

	private renderWelcome(width: number): readonly string[] {
		if (!this.welcomeVisible()) return [];
		const cardRows = this.welcomeCard.render(width);
		if (cardRows.length === 0) return [];
		if (this.options.mode === "fullscreen" && isViewportTUI(this.tui)) {
			const resolved = this.resolveSlots();
			const activityRows = this.activityView.render(width).length;
			const composerRows = this.editorComponent().render(width).length;
			const statusRows = resolved.showStatusBand ? this.statusBand.render(width).length : 0;
			const footerRows = resolved.footer === undefined ? 0 : resolved.footer.render(width).length;
			const zones = computeZones(
				width,
				this.tui.terminal.rows,
				false,
				activityRows,
				composerRows,
				cardRows.length,
				statusRows,
				footerRows,
			);
			if (!zones.welcomeVisible) return [];
			return [...Array.from({ length: zones.welcomeTop }, () => ""), ...cardRows];
		}
		// Regular mode uses terminal scrollback: two blank rows of top padding, no fake centering.
		return ["", "", ...cardRows];
	}

	private updateFullscreenDocument(resolved: ResolvedShellSlots): void {
		const document = this.fullscreenDocument;
		if (document === undefined) return;
		document.clear();
		if (resolved.header !== undefined) document.addChild(resolved.header);
		document.addChild(this.welcomeHost);
		document.addChild(this.transcriptDocument);
	}

	private attach(): void {
		this.detach();
		const resolved = this.resolveSlots();
		const tui = this.tui;

		if (this.options.mode === "fullscreen" && isViewportTUI(tui)) {
			let viewport = this.fullscreenViewport;
			if (viewport === undefined) {
				this.fullscreenDocument = new Container();
				this.updateFullscreenDocument(resolved);
				viewport = createShellViewport({
					document: this.fullscreenDocument,
					status: this.statusHost,
					activity: this.activityView,
					composer: this.editorComponent(),
					...(resolved.footer === undefined ? {} : { footer: resolved.footer }),
				});
				this.fullscreenViewport = viewport;
			} else {
				this.updateFullscreenDocument(resolved);
				viewport.dock.clear();
				viewport.dock.addChild(this.statusHost, { shrink: 1, minSize: 0 });
				viewport.dock.addChild(this.activityView, { shrink: 1, minSize: 0 });
				viewport.dock.addChild(this.editorComponent(), { shrink: 1, minSize: 1 });
				if (resolved.footer !== undefined) viewport.dock.addChild(resolved.footer, { shrink: 1, minSize: 0 });
			}
			this.root = viewport.root;
			this.rootIsViewport = true;
			tui.setLayoutRoot(this.root);
			return;
		}

		const root = new Container();
		if (resolved.header !== undefined) root.addChild(resolved.header);
		root.addChild(this.welcomeHost);
		root.addChild(this.transcriptDocument);
		root.addChild(this.statusHost);
		root.addChild(this.activityView);
		root.addChild(this.editorComponent());
		if (resolved.footer !== undefined) root.addChild(resolved.footer);
		this.root = root;
		this.rootIsViewport = false;
		tui.addChild(root);
	}

	private detach(): void {
		const root = this.root;
		if (root === undefined) return;
		if (this.rootIsViewport && isViewportTUI(this.tui)) {
			this.tui.setLayoutRoot(undefined);
		} else {
			this.tui.removeChild(root);
		}
		this.root = undefined;
		this.rootIsViewport = false;
	}

	private syncSpinner(): void {
		const kind = this.activityFacts.kind;
		const active = kind === "working" || kind === "compacting" || kind === "retrying";
		if (!this.mounted || !active) {
			this.stopSpinner();
			return;
		}
		if (this.spinnerTimer !== undefined) return;
		const interval = Math.max(1, Math.floor(this.options.metrics.spinnerIntervalMs));
		const timer = setInterval(() => {
			this.activityView.tick();
			this.tui.requestRender();
		}, interval);
		timer.unref();
		this.spinnerTimer = timer;
	}

	private stopSpinner(): void {
		if (this.spinnerTimer === undefined) return;
		clearInterval(this.spinnerTimer);
		this.spinnerTimer = undefined;
	}

	private syncIntro(): void {
		const intro = this.facts.welcome?.intro === true;
		if (!intro) {
			this.stopIntro();
			return;
		}
		if (this.introStarted) return;
		// Clear any stale timer before starting a replay so a false->true transition cannot
		// leave two timers writing intro progress.
		this.stopIntro();
		this.introStarted = true;
		this.welcomeCard.setIntroProgress(0);
		const startedAt = Date.now();
		const timer = setInterval(() => {
			const progress = Math.min(1, (Date.now() - startedAt) / INTRO_DURATION_MS);
			this.welcomeCard.setIntroProgress(progress);
			this.tui.requestRender();
			if (progress >= 1) {
				clearInterval(timer);
				if (this.introTimer === timer) this.introTimer = undefined;
			}
		}, INTRO_FRAME_MS);
		timer.unref();
		this.introTimer = timer;
	}

	private stopIntro(): void {
		if (this.introTimer !== undefined) {
			clearInterval(this.introTimer);
			this.introTimer = undefined;
		}
		this.introStarted = false;
	}
}

export function createAgentShell(tui: TUI, host: AgentShellHost, options: Partial<ShellOptions> = {}): AgentShell {
	return new Shell(tui, host, options);
}
