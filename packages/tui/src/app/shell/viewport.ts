/**
 * Fullscreen transcript viewport and fixed input dock.
 *
 * This mirrors `chat-viewport.ts`: a primary, end-following `ScrollView` over a document, with
 * status/activity/widgets/composer/footer docked below. The activity lane replaces the old
 * pending-messages row, so there is no separate queue component here.
 *
 * `TranscriptDocument` is the Phase 1 document: it renders `TranscriptSnapshot.items` in order.
 * Keyed update, scroll hints, and anchors arrive with the Phase 4 `TranscriptView`.
 */

import { ScrollView, type ScrollViewScrollbar } from "../../components/scroll-view.ts";
import { VStack } from "../../components/v-stack.ts";
import type { Component } from "../../tui.ts";
import type { TranscriptItem, TranscriptSnapshot } from "../facts.ts";

export class TranscriptDocument implements Component {
	private items: readonly TranscriptItem[] = [];

	setSnapshot(snapshot: TranscriptSnapshot): void {
		this.items = snapshot.items;
	}

	render(width: number): string[] {
		const lines: string[] = [];
		for (const item of this.items) lines.push(...item.component.render(width));
		return lines;
	}

	invalidate(): void {
		for (const item of this.items) item.component.invalidate();
	}
}

export interface ShellViewportOptions {
	document: Component;
	status: Component;
	activity?: Component;
	composer: Component;
	widgetsAbove?: Component;
	widgetsBelow?: Component;
	footer?: Component;
	scrollbar?: ScrollViewScrollbar;
	scrollbarTrackStyle?: (text: string) => string;
	scrollbarThumbStyle?: (text: string) => string;
}

export interface ShellViewport {
	root: Component;
	transcript: ScrollView;
	document: Component;
	/** Mutable dock; the shell keeps the ScrollView and replaces dock children on slot changes. */
	dock: VStack;
}

export function createShellViewport(options: ShellViewportOptions): ShellViewport {
	const transcript = new ScrollView(options.document, {
		follow: "end",
		primary: true,
		overscroll: "chain",
		scrollbar: options.scrollbar ?? "auto",
		...(options.scrollbarTrackStyle === undefined ? {} : { scrollbarTrackStyle: options.scrollbarTrackStyle }),
		...(options.scrollbarThumbStyle === undefined ? {} : { scrollbarThumbStyle: options.scrollbarThumbStyle }),
	});
	const dock = new VStack([
		{ component: options.status, shrink: 1, minSize: 0 },
		...(options.activity === undefined ? [] : [{ component: options.activity, shrink: 1, minSize: 0 }]),
		...(options.widgetsAbove === undefined ? [] : [{ component: options.widgetsAbove, shrink: 1, minSize: 0 }]),
		{ component: options.composer, shrink: 1, minSize: 1 },
		...(options.widgetsBelow === undefined ? [] : [{ component: options.widgetsBelow, shrink: 1, minSize: 0 }]),
		...(options.footer === undefined ? [] : [{ component: options.footer, shrink: 1, minSize: 0 }]),
	]);
	return {
		transcript,
		root: new VStack([
			{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
			{ component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
		]),
		document: options.document,
		dock,
	};
}
