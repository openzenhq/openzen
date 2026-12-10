/**
 * Shell layout, zone, and viewport tests.
 *
 * Zone math is a pure row/height contract: it never creates components. The viewport tests use the
 * real `VStack`/`ScrollView` tree with tiny fake leaf components, so ordering and scroll behavior
 * are exercised without stubbing layout.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createShellLayout } from "../../src/app/shell/layout.ts";
import { createShellViewport, TranscriptDocument } from "../../src/app/shell/viewport.ts";
import { computeZones } from "../../src/app/shell/zones.ts";
import type { Component } from "../../src/tui.ts";
import { visibleWidth } from "../../src/utils.ts";

class FakeComponent implements Component {
	readonly label: string;
	readonly rows: number;
	invalidations = 0;

	constructor(label: string, rows = 1) {
		this.label = label;
		this.rows = rows;
	}

	render(): string[] {
		return Array.from({ length: this.rows }, (_, index) =>
			this.rows === 1 ? this.label : `${this.label}${index + 1}`,
		);
	}

	invalidate(): void {
		this.invalidations += 1;
	}
}

test("empty fullscreen centers welcome in the usable area", () => {
	const layout = computeZones(80, 24, false, 0, 1, 9);
	assert.ok(layout.welcomeTop > 0);
	assert.ok(layout.welcomeTop + 9 <= layout.composerTop);
	const bottomGap = layout.composerTop - (layout.welcomeTop + 9);
	assert.ok(Math.abs(layout.welcomeTop - bottomGap) <= 1);
});

test("regular mode uses flow layout, not zones", () => {
	const layout = createShellLayout("regular");
	assert.equal(layout.kind, "flow");
	assert.equal(layout.welcomeTop, undefined);
});

test("fullscreen mode reports zones and leaves placement to computeZones", () => {
	const layout = createShellLayout("fullscreen");
	assert.equal(layout.kind, "zones");
	assert.equal(layout.welcomeTop, undefined);
});

test("small height hides welcome and activity before transcript", () => {
	const layout = computeZones(50, 6, false, 1, 1, 9);
	assert.equal(layout.welcomeVisible, false);
	assert.equal(layout.activityVisible, false);
	assert.ok(layout.transcriptHeight >= 1);
});

test("activity inserts one row above the status band when a transcript exists", () => {
	const layout = computeZones(80, 24, true, 1, 1, 9);
	assert.equal(layout.welcomeVisible, false);
	assert.equal(layout.activityVisible, true);
	assert.equal(layout.activityHeight, 1);
	assert.equal(layout.transcriptHeight, 21);
	assert.equal(layout.statusTop, 21);
	assert.equal(layout.activityTop, 22);
	assert.equal(layout.composerTop, 23);
	assert.equal(layout.composerHeight, 1);
});

test("multi-row activity and composer reduce the transcript area", () => {
	const layout = computeZones(80, 24, true, 2, 3, 9);
	assert.equal(layout.transcriptHeight, 18);
	assert.equal(layout.statusTop, 18);
	assert.equal(layout.activityTop, 19);
	assert.equal(layout.activityHeight, 2);
	assert.equal(layout.composerTop, 21);
	assert.equal(layout.composerHeight, 3);
	assert.equal(layout.footerTop, 24);
	assert.equal(layout.footerHeight, 0);
});

test("footer rows reduce the transcript area", () => {
	const layout = computeZones(80, 24, true, 1, 1, 9, 1, 2);
	assert.equal(layout.footerHeight, 2);
	assert.equal(layout.footerTop, 22);
	assert.equal(layout.composerTop, 21);
	assert.equal(layout.activityTop, 20);
	assert.equal(layout.statusTop, 19);
	assert.equal(layout.transcriptHeight, 19);
});

test("a transcript hides the welcome regardless of available height", () => {
	const layout = computeZones(80, 24, true, 0, 1, 9);
	assert.equal(layout.welcomeVisible, false);
	assert.equal(layout.welcomeTop, 0);
});

test("the welcome shows only when it fits entirely in the transcript area", () => {
	assert.equal(computeZones(80, 24, false, 0, 1, 9).welcomeVisible, true);
	assert.equal(computeZones(80, 11, false, 0, 1, 9).welcomeVisible, true); // base = 9
	assert.equal(computeZones(80, 10, false, 0, 1, 9).welcomeVisible, false); // base = 8
});

test("50x24 keeps the welcome and adds an activity row", () => {
	const layout = computeZones(50, 24, false, 1, 1, 9);
	assert.equal(layout.welcomeVisible, true);
	assert.equal(layout.activityVisible, true);
	assert.equal(layout.transcriptHeight, 21);
	// One row of the transcript area is given to the activity lane, so the welcome centers in 21 rows.
	assert.equal(layout.welcomeTop, 6);
	assert.ok(layout.welcomeTop + 9 <= layout.composerTop);
});

test("welcome centering keeps top and bottom gaps within one row at 80x24 and 50x24", () => {
	for (const [width, height] of [
		[80, 24],
		[50, 24],
	] as const) {
		const layout = computeZones(width, height, false, 0, 1, 9);
		assert.equal(layout.welcomeVisible, true);
		assert.ok(layout.welcomeTop > 0, `${width}x${height} top`);
		assert.ok(layout.welcomeTop + 9 <= layout.composerTop, `${width}x${height} fits`);
		const bottomGap = layout.composerTop - (layout.welcomeTop + 9);
		assert.ok(
			Math.abs(layout.welcomeTop - bottomGap) <= 1,
			`${width}x${height}: top=${layout.welcomeTop} bottom=${bottomGap}`,
		);
	}
});

test("zones normalize fractional and negative width and height", () => {
	assert.deepEqual(computeZones(80.9, 24.9, false, 0, 1, 9), computeZones(80, 24, false, 0, 1, 9));
	const degenerate = computeZones(-4, -2, false, 0, 1, 9);
	assert.equal(degenerate.width, 0);
	assert.equal(degenerate.height, 0);
});

test("TranscriptDocument renders items in order and invalidates each item", () => {
	const first = new FakeComponent("first");
	const second = new FakeComponent("second");
	const document = new TranscriptDocument();

	document.setSnapshot({
		items: [
			{ key: "a", index: 0, kind: "user", component: first },
			{ key: "b", index: 1, kind: "assistant", component: second },
		],
		total: 2,
		hydrated: { from: 0, to: 2 },
	});

	assert.deepEqual(document.render(20), ["first", "second"]);

	document.invalidate();
	assert.equal(first.invalidations, 1);
	assert.equal(second.invalidations, 1);
});

test("TranscriptDocument replaces the items on a new snapshot", () => {
	const document = new TranscriptDocument();
	document.setSnapshot({
		items: [{ key: "a", index: 0, kind: "user", component: new FakeComponent("one") }],
		total: 1,
		hydrated: { from: 0, to: 1 },
	});
	assert.deepEqual(document.render(10), ["one"]);

	document.setSnapshot({ items: [], total: 0, hydrated: { from: 0, to: 0 } });
	assert.deepEqual(document.render(10), []);
});

test("createShellViewport renders the document first, then the fixed dock in order", () => {
	const document = new FakeComponent("document");
	const status = new FakeComponent("status");
	const activity = new FakeComponent("activity");
	const composer = new FakeComponent("composer", 3);
	const footer = new FakeComponent("footer");
	const viewport = createShellViewport({ document, status, activity, composer, footer });

	assert.equal(viewport.document, document);

	const rows = viewport.root.render(40);
	assert.deepEqual(rows, ["document", "status", "activity", "composer1", "composer2", "composer3", "footer"]);
	for (const row of rows) assert.ok(visibleWidth(row) <= 40, JSON.stringify(row));
});

test("a one-row composer stays one row", () => {
	const viewport = createShellViewport({
		document: new FakeComponent("document"),
		status: new FakeComponent("status"),
		composer: new FakeComponent("composer"),
	});

	assert.deepEqual(viewport.root.render(40), ["document", "status", "composer"]);
});

test("createShellViewport omits optional activity and footer", () => {
	const document = new FakeComponent("document");
	const status = new FakeComponent("status");
	const composer = new FakeComponent("composer", 3);
	const viewport = createShellViewport({ document, status, composer });

	assert.deepEqual(viewport.root.render(40), ["document", "status", "composer1", "composer2", "composer3"]);
});

test("createShellViewport places widgets above and below the composer", () => {
	const document = new FakeComponent("document");
	const status = new FakeComponent("status");
	const composer = new FakeComponent("composer", 3);
	const above = new FakeComponent("above");
	const below = new FakeComponent("below");
	const footer = new FakeComponent("footer");
	const viewport = createShellViewport({
		document,
		status,
		composer,
		widgetsAbove: above,
		widgetsBelow: below,
		footer,
	});

	assert.deepEqual(viewport.root.render(40), [
		"document",
		"status",
		"above",
		"composer1",
		"composer2",
		"composer3",
		"below",
		"footer",
	]);
});

test("createShellViewport keeps every document row inside the scroll view", () => {
	const document = new FakeComponent("row", 3);
	const viewport = createShellViewport({
		document,
		status: new FakeComponent("status"),
		composer: new FakeComponent("composer", 3),
	});

	assert.deepEqual(viewport.transcript.render(40), ["row1", "row2", "row3"]);
});
