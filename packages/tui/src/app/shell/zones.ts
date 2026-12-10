/**
 * Row/height math for the fullscreen shell. This module only returns numbers; it never creates
 * components, so the shell can build the same zones with the existing `VStack`/`Spacer` tree.
 *
 * Height degradation order (05-contracts §6): hide the welcome first, then the activity lane,
 * keep the transcript at least one row, and never hide the status band or composer.
 */

export interface FullscreenZoneLayout {
	kind: "zones";
	width: number;
	height: number;
	welcomeVisible: boolean;
	welcomeTop: number;
	welcomeHeight: number;
	transcriptTop: number;
	transcriptHeight: number;
	statusTop: number;
	statusHeight: number;
	activityVisible: boolean;
	activityTop: number;
	activityHeight: number;
	composerTop: number;
	composerHeight: number;
	footerTop: number;
	footerHeight: number;
}

export function computeZones(
	width: number,
	height: number,
	hasTranscript: boolean,
	activityRows: number,
	composerRows: number,
	welcomeHeight: number,
	statusRows = 1,
	footerRows = 0,
): FullscreenZoneLayout {
	const normalizedWidth = Math.max(0, Math.floor(width));
	const normalizedHeight = Math.max(0, Math.floor(height));
	const statusHeight = Math.max(0, Math.floor(statusRows));
	const composerHeight = Math.max(1, Math.floor(composerRows));
	const footerHeight = Math.max(0, Math.floor(footerRows));
	const requestedActivity = Math.max(0, Math.floor(activityRows));
	const base = normalizedHeight - statusHeight - composerHeight - footerHeight;

	let welcomeVisible: boolean;
	let activityVisible: boolean;
	let activityHeight: number;
	if (hasTranscript) {
		// A populated transcript always wins over the welcome; the activity lane appears only
		// after the transcript keeps its one-row minimum.
		welcomeVisible = false;
		activityVisible = requestedActivity > 0 && base - requestedActivity >= 1;
		activityHeight = activityVisible ? requestedActivity : 0;
	} else {
		// With no transcript, the welcome must fit entirely. Activity is only considered when it
		// fits alongside the welcome, so hiding the welcome also hides the activity lane.
		const fitsWithActivity = requestedActivity > 0 && welcomeHeight <= base - requestedActivity;
		const fitsAlone = welcomeHeight <= base;
		welcomeVisible = fitsWithActivity || fitsAlone;
		activityVisible = fitsWithActivity;
		activityHeight = activityVisible ? requestedActivity : 0;
	}

	// Derived bottoms are clamped so tiny or degenerate terminals never produce negative offsets.
	const footerTop = Math.max(0, normalizedHeight - footerHeight);
	const composerTop = Math.max(0, footerTop - composerHeight);
	const activityTop = Math.max(0, composerTop - activityHeight);
	const statusTop = Math.max(0, activityTop - statusHeight);
	const transcriptTop = 0;
	// The transcript fills every row above the fixed dock; hidden zones contribute zero height,
	// so this stays consistent with the visibility decision above.
	const transcriptHeight = Math.max(0, statusTop);
	const welcomeTop = welcomeVisible ? Math.ceil((transcriptHeight - welcomeHeight) / 2) : 0;

	return {
		kind: "zones",
		width: normalizedWidth,
		height: normalizedHeight,
		welcomeVisible,
		welcomeTop,
		welcomeHeight,
		transcriptTop,
		transcriptHeight,
		statusTop,
		statusHeight,
		activityVisible,
		activityTop,
		activityHeight,
		composerTop,
		composerHeight,
		footerTop,
		footerHeight,
	};
}
