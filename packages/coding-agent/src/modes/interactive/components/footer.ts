import { isAbsolute, relative, resolve, sep } from "node:path";
import { type Component, detectTerminalProfile, truncateToWidth, visibleWidth } from "@openzenhq/pi-tui";
import type { AgentSession } from "../../../core/agent-session.ts";
import type { ApprovalModeState } from "../../../core/approval-mode.ts";
import { areExperimentalFeaturesEnabled } from "../../../core/experimental.ts";
import type { ContextUsage } from "../../../core/extensions/types.ts";
import type { ReadonlyFooterDataProvider } from "../../../core/footer-data-provider.ts";
import { addUsageToTotals, createUsageTotals, type UsageTotals } from "../../../core/usage-totals.ts";
import { renderStatusBarRows, type StatusBarRow } from "../presentation/status/status-bar.ts";
import { type DesignTokens, resolveDesignTokens } from "../presentation/tokens.ts";
import { theme } from "../theme/theme.ts";

/**
 * Sanitize text for display in a single-line status.
 * Removes newlines, tabs, carriage returns, and other control characters.
 */
function sanitizeStatusText(text: string): string {
	// Replace newlines, tabs, carriage returns with space, then collapse multiple spaces
	return text
		.replace(/[\r\n\t]/g, " ")
		.replace(/ +/g, " ")
		.trim();
}

/**
 * Format token counts for compact footer display.
 */
export function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

export function formatCwdForFooter(cwd: string, home: string | undefined): string {
	if (!home) return cwd;

	const resolvedCwd = resolve(cwd);
	const resolvedHome = resolve(home);
	const relativeToHome = relative(resolvedHome, resolvedCwd);
	const isInsideHome =
		relativeToHome === "" ||
		(relativeToHome !== ".." && !relativeToHome.startsWith(`..${sep}`) && !isAbsolute(relativeToHome));

	if (!isInsideHome) return cwd;
	return relativeToHome === "" ? "~" : `~${sep}${relativeToHome}`;
}

interface SessionStats {
	session: AgentSession;
	sessionId: string;
	leafId: string | null;
	entryCount: number;
	limitsModel: unknown;
	usageTotals: UsageTotals;
	latestCacheHitRate: number | undefined;
	contextUsage: ContextUsage | undefined;
}

/** Footer data collected once per render for both the legacy and segment paths. */
interface FooterModel {
	pwd: string;
	statsParts: string[];
	rightSideWithoutProvider: string;
	providerAvailable: boolean;
	provider: string | undefined;
	extensionStatus: string | undefined;
}

/**
 * The stats line is one left segment and one right segment. The original layout truncates the
 * whole stats run as a unit, so segment-level priority is not used here without changing output.
 */
const STATS_SEGMENT_PRIORITY = 100;
const MODEL_SEGMENT_PRIORITY = 0;

/**
 * Legacy spacing between the stats run and the model label. The token spacing scales with density
 * and would change the current layout, so the footer keeps the literal and records it.
 */
const FOOTER_SIDE_GAP = 2;

/**
 * Legacy truncation marker. The token ellipsis is a single character, which would change the
 * current footer bytes; segment-level token markers are used only outside these legacy rows.
 */
const FOOTER_TRUNCATION_MARKER = "...";

export type StatusBarImplementation = "legacy" | "segments";

/** `legacy` is opt-in for one minor; every other value, including unset, uses the segment path. */
export function resolveStatusBarImplementation(env: NodeJS.ProcessEnv = process.env): StatusBarImplementation {
	return env.OPENZEN_UI_STATUSBAR === "legacy" ? "legacy" : "segments";
}

function chooseRightSide(model: FooterModel, statsLeftWidth: number, width: number): string {
	if (!model.providerAvailable || !model.provider) return model.rightSideWithoutProvider;
	const candidate = `(${model.provider}) ${model.rightSideWithoutProvider}`;
	if (statsLeftWidth + FOOTER_SIDE_GAP + visibleWidth(candidate) > width) return model.rightSideWithoutProvider;
	return candidate;
}

/**
 * Footer component that shows pwd, token stats, and context usage.
 * Computes token/context stats from session, gets git branch and extension statuses from provider.
 */
export class FooterComponent implements Component {
	private autoCompactEnabled = true;
	private approvalModeState: ApprovalModeState | undefined;
	private session: AgentSession;
	private footerData: ReadonlyFooterDataProvider;
	private sessionStats?: SessionStats;

	constructor(session: AgentSession, footerData: ReadonlyFooterDataProvider) {
		this.session = session;
		this.footerData = footerData;
	}

	setSession(session: AgentSession): void {
		this.session = session;
	}

	setAutoCompactEnabled(enabled: boolean): void {
		this.autoCompactEnabled = enabled;
	}

	setApprovalMode(state: ApprovalModeState): void {
		this.approvalModeState = state;
	}

	/**
	 * No-op: git branch caching now handled by provider.
	 * Kept for compatibility with existing call sites in interactive-mode.
	 */
	invalidate(): void {
		// No-op: git branch is cached/invalidated by provider
	}

	/**
	 * Clean up resources.
	 * Git watcher cleanup now handled by provider.
	 */
	dispose(): void {
		// Git watcher cleanup handled by provider
	}

	/**
	 * Usage totals and context usage scan the whole session, and the footer renders on every frame.
	 * Entries are append-only and every append moves the leaf, so the results only change with the
	 * session, leaf, entry count, or the model whose context window applies.
	 */
	private getSessionStats(): SessionStats {
		const sessionManager = this.session.sessionManager;
		const entryCount = sessionManager.getEntryCount();
		const sessionId = sessionManager.getSessionId();
		const leafId = sessionManager.getLeafId();
		const limitsModel = this.session.routedModel?.model ?? this.session.model;
		const cached = this.sessionStats;
		if (
			cached &&
			cached.session === this.session &&
			cached.sessionId === sessionId &&
			cached.leafId === leafId &&
			cached.entryCount === entryCount &&
			cached.limitsModel === limitsModel
		) {
			return cached;
		}

		// Calculate cumulative usage from ALL session entries (not just post-compaction messages)
		const usageTotals = createUsageTotals();
		let latestCacheHitRate: number | undefined;

		for (const entry of sessionManager.getEntries()) {
			if (entry.type === "usage") {
				addUsageToTotals(usageTotals, entry.usage);
			} else if (entry.type === "message" && entry.message.role === "assistant") {
				addUsageToTotals(usageTotals, entry.message.usage);

				const latestPromptTokens =
					entry.message.usage.input + entry.message.usage.cacheRead + entry.message.usage.cacheWrite;
				latestCacheHitRate =
					latestPromptTokens > 0 ? (entry.message.usage.cacheRead / latestPromptTokens) * 100 : undefined;
			} else if (entry.type === "message" && entry.message.role === "toolResult" && entry.message.usage) {
				addUsageToTotals(usageTotals, entry.message.usage);
			} else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
				addUsageToTotals(usageTotals, entry.usage);
			}
		}

		// Calculate context usage from session (handles compaction correctly).
		// After compaction, tokens are unknown until the next LLM response.
		const contextUsage = this.session.getContextUsage();
		this.sessionStats = {
			session: this.session,
			sessionId,
			leafId,
			entryCount,
			limitsModel,
			usageTotals,
			latestCacheHitRate,
			contextUsage,
		};
		return this.sessionStats;
	}

	private collectFooterModel(width: number, tokens: DesignTokens): FooterModel {
		const state = this.session.state;
		const { usageTotals, latestCacheHitRate, contextUsage } = this.getSessionStats();
		const contextWindow = contextUsage?.contextWindow ?? state.model?.contextWindow ?? 0;
		const contextPercentValue = contextUsage?.percent ?? 0;
		const contextPercent = contextUsage?.percent !== null ? contextPercentValue.toFixed(1) : "?";

		// Replace home directory with ~
		let pwd = formatCwdForFooter(this.session.sessionManager.getCwd(), process.env.HOME || process.env.USERPROFILE);

		// Add git branch if available
		const branch = this.footerData.getGitBranch();
		if (branch) {
			pwd = `${pwd} (${branch})`;
		}

		// Add session name if set
		const sessionName = this.session.sessionManager.getSessionName();
		if (sessionName) {
			pwd = `${pwd} ${tokens.symbols.bullet} ${sessionName}`;
		}

		// Build stats line. The default mode stays hidden on narrow terminals so it does not crowd
		// out the fixed input dock; a non-default mode is always visible.
		const statsParts: string[] = [];
		if (this.approvalModeState && (this.approvalModeState.source !== "default" || width >= 100)) {
			statsParts.push(`approval: ${this.approvalModeState.mode}`);
		}
		if (usageTotals.input) statsParts.push(`${tokens.symbols.input}${formatTokens(usageTotals.input)}`);
		if (usageTotals.output) statsParts.push(`${tokens.symbols.output}${formatTokens(usageTotals.output)}`);
		if (usageTotals.cacheRead) statsParts.push(`R${formatTokens(usageTotals.cacheRead)}`);
		if (usageTotals.cacheWrite) statsParts.push(`W${formatTokens(usageTotals.cacheWrite)}`);
		if ((usageTotals.cacheRead > 0 || usageTotals.cacheWrite > 0) && latestCacheHitRate !== undefined) {
			statsParts.push(`CH${latestCacheHitRate.toFixed(1)}%`);
		}

		// Kimi Coding is subscription-backed despite using API-key authentication.
		const usingSubscription = state.model
			? state.model.provider === "kimi-coding" || this.session.modelRuntime.isUsingSubscription(state.model.provider)
			: false;
		if (usageTotals.cost || usingSubscription) {
			const costStr = `$${usageTotals.cost.toFixed(3)}${usingSubscription ? " (sub)" : ""}`;
			statsParts.push(costStr);
		}

		// Colorize context percentage based on usage
		const autoIndicator = this.autoCompactEnabled ? " (auto)" : "";
		const contextPercentDisplay =
			contextPercent === "?"
				? `?/${formatTokens(contextWindow)}${autoIndicator}`
				: `${contextPercent}%/${formatTokens(contextWindow)}${autoIndicator}`;
		let contextPercentStr: string;
		if (contextPercentValue > 90) {
			contextPercentStr = theme.fg(tokens.color.error, contextPercentDisplay);
		} else if (contextPercentValue > 70) {
			contextPercentStr = theme.fg(tokens.color.warning, contextPercentDisplay);
		} else {
			contextPercentStr = contextPercentDisplay;
		}
		statsParts.push(contextPercentStr);
		if (areExperimentalFeaturesEnabled()) {
			statsParts.push(
				`${theme.fg(tokens.color.dim, tokens.symbols.bullet)} ${theme.bold(theme.fg(tokens.color.warning, "xp"))}`,
			);
		}

		// Add model name on the right side, plus thinking level if model supports it
		const modelName = state.model?.id || "no-model";
		let rightSideWithoutProvider = modelName;
		if (state.model?.reasoning) {
			const thinkingLevel = state.thinkingLevel || "off";
			rightSideWithoutProvider =
				thinkingLevel === "off"
					? `${modelName} ${tokens.symbols.bullet} thinking off`
					: `${modelName} ${tokens.symbols.bullet} ${thinkingLevel}`;
		}
		// A virtual model routes each request; show where the latest response went.
		const routed = this.session.routedModel;
		if (routed) {
			const level = routed.thinkingLevel ? ` ${tokens.symbols.bullet} ${routed.thinkingLevel}` : "";
			rightSideWithoutProvider += ` ${tokens.symbols.arrow} ${routed.model.id}${level}`;
		}

		// Add extension statuses on a single line, sorted by key alphabetically
		const extensionStatuses = this.footerData.getExtensionStatuses();
		let extensionStatus: string | undefined;
		if (extensionStatuses.size > 0) {
			extensionStatus = Array.from(extensionStatuses.entries())
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([, text]) => sanitizeStatusText(text))
				.join(" ");
		}

		return {
			pwd,
			statsParts,
			rightSideWithoutProvider,
			providerAvailable: this.footerData.getAvailableProviderCount() > 1 && !!state.model,
			provider: state.model?.provider,
			extensionStatus,
		};
	}

	/** Previous ad-hoc layout. Kept for one minor behind `OPENZEN_UI_STATUSBAR=legacy`. */
	private renderLegacy(width: number, model: FooterModel, tokens: DesignTokens): string[] {
		let statsLeft = model.statsParts.join(" ");
		let statsLeftWidth = visibleWidth(statsLeft);

		// If statsLeft is too wide, truncate it
		if (statsLeftWidth > width) {
			statsLeft = truncateToWidth(statsLeft, width, FOOTER_TRUNCATION_MARKER);
			statsLeftWidth = visibleWidth(statsLeft);
		}

		const rightSide = chooseRightSide(model, statsLeftWidth, width);
		const rightSideWidth = visibleWidth(rightSide);
		const totalNeeded = statsLeftWidth + FOOTER_SIDE_GAP + rightSideWidth;

		let statsLine: string;
		if (totalNeeded <= width) {
			// Both fit - add padding to right-align model
			const padding = " ".repeat(width - statsLeftWidth - rightSideWidth);
			statsLine = statsLeft + padding + rightSide;
		} else {
			// Need to truncate right side
			const availableForRight = width - statsLeftWidth - FOOTER_SIDE_GAP;
			if (availableForRight > 0) {
				const truncatedRight = truncateToWidth(rightSide, availableForRight, "");
				const truncatedRightWidth = visibleWidth(truncatedRight);
				const padding = " ".repeat(Math.max(0, width - statsLeftWidth - truncatedRightWidth));
				statsLine = statsLeft + padding + truncatedRight;
			} else {
				// Not enough space for right side at all
				statsLine = statsLeft;
			}
		}

		// Apply dim to each part separately. statsLeft may contain color codes (for context %)
		// that end with a reset, which would clear an outer dim wrapper. So we dim the parts
		// before and after the colored section independently.
		const dimStatsLeft = theme.fg(tokens.color.dim, statsLeft);
		const remainder = statsLine.slice(statsLeft.length); // padding + rightSide
		const dimRemainder = theme.fg(tokens.color.dim, remainder);

		const pwdLine = truncateToWidth(
			theme.fg(tokens.color.dim, model.pwd),
			width,
			theme.fg(tokens.color.dim, FOOTER_TRUNCATION_MARKER),
		);
		const lines = [pwdLine, dimStatsLeft + dimRemainder];

		if (model.extensionStatus !== undefined) {
			// Truncate to terminal width with dim ellipsis for consistency with footer style
			lines.push(
				truncateToWidth(model.extensionStatus, width, theme.fg(tokens.color.dim, FOOTER_TRUNCATION_MARKER)),
			);
		}

		return lines;
	}

	/**
	 * Segment rows. The stats run stays one left segment so its truncation output matches the
	 * legacy layout; the model label is the only droppable/elastic segment on that row.
	 */
	private buildFooterRows(width: number, model: FooterModel, tokens: DesignTokens): StatusBarRow[] {
		const rows: StatusBarRow[] = [];
		rows.push({
			segments: [
				{
					id: "pwd",
					side: "left",
					priority: 0,
					text: model.pwd,
					tone: tokens.color.dim,
				},
			],
			ellipsis: FOOTER_TRUNCATION_MARKER,
		});

		const statsLeft = model.statsParts.join(" ");
		const statsLeftWidth = visibleWidth(statsLeft);
		const effectiveLeftWidth = statsLeftWidth > width ? width : statsLeftWidth;
		const rightSide = chooseRightSide(model, effectiveLeftWidth, width);
		rows.push({
			segments: [
				{
					id: "stats",
					side: "left",
					priority: STATS_SEGMENT_PRIORITY,
					text: statsLeft,
				},
				{
					id: "model",
					side: "right",
					priority: MODEL_SEGMENT_PRIORITY,
					text: rightSide,
					elastic: true,
					minWidth: 0,
					shrink: "tail",
					// The legacy right label is truncated without a marker.
					ellipsis: "",
				},
			],
			tone: tokens.color.dim,
			ellipsis: FOOTER_TRUNCATION_MARKER,
			minGap: FOOTER_SIDE_GAP,
		});

		if (model.extensionStatus !== undefined) {
			rows.push({
				segments: [
					{
						id: "extension-status",
						side: "left",
						priority: 0,
						text: model.extensionStatus,
					},
				],
				ellipsis: theme.fg(tokens.color.dim, FOOTER_TRUNCATION_MARKER),
			});
		}

		return rows;
	}

	render(width: number): string[] {
		const tokens = resolveDesignTokens({
			width,
			profile: detectTerminalProfile(),
			theme,
		});
		const model = this.collectFooterModel(width, tokens);
		if (resolveStatusBarImplementation() === "legacy") {
			return this.renderLegacy(width, model, tokens);
		}
		return renderStatusBarRows(this.buildFooterRows(width, model, tokens), width, tokens);
	}
}
