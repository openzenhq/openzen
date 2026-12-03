import { type Component, Container, Spacer } from "@openzenhq/pi-tui";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { WidgetHost, type WidgetHostSlots } from "../src/modes/interactive/presentation/shell/widget-host.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

type TestWidget = Component & { dispose(): void; disposed: ReturnType<typeof vi.fn> };

function component(label: string): TestWidget {
	const disposed = vi.fn();
	return {
		render: () => [label],
		invalidate: () => {},
		dispose: () => disposed(),
		disposed,
	};
}

function slots(): WidgetHostSlots {
	return { aboveComposer: new Container(), belowComposer: new Container() };
}

beforeAll(() => {
	initTheme("dark");
});

describe("WidgetHost", () => {
	it("adds the above-composer leading spacer only while it has widgets", () => {
		const host = new WidgetHost();
		const target = slots();
		host.renderInto(target);
		expect(target.aboveComposer.children).toHaveLength(1);
		expect(target.aboveComposer.children[0]).toBeInstanceOf(Spacer);
		expect(target.belowComposer.children).toHaveLength(0);

		const widget = component("above");
		host.set("one", "aboveComposer", widget);
		host.renderInto(target);
		expect(target.aboveComposer.children).toEqual([expect.any(Spacer), widget]);
		expect(target.belowComposer.children).toHaveLength(0);
	});

	it("keeps below-composer widgets in insertion order without a leading spacer", () => {
		const host = new WidgetHost();
		const target = slots();
		const first = component("first");
		const second = component("second");
		host.set("first", "belowComposer", first);
		host.set("second", "belowComposer", second);
		host.renderInto(target);

		expect(target.belowComposer.children).toEqual([first, second]);
		expect(target.aboveComposer.children).toHaveLength(1);
	});

	it("moves a replaced widget to the end, matching the extension widget map behavior", () => {
		const host = new WidgetHost();
		const target = slots();
		const original = component("original");
		const middle = component("middle");
		const replacement = component("replacement");
		host.set("a", "aboveComposer", original);
		host.set("b", "aboveComposer", middle);
		host.set("a", "aboveComposer", replacement);
		host.renderInto(target);

		expect(original.disposed).toHaveBeenCalledOnce();
		expect(target.aboveComposer.children).toEqual([expect.any(Spacer), middle, replacement]);
	});

	it("disposes and removes a widget on remove", () => {
		const host = new WidgetHost();
		const target = slots();
		const widget = component("widget");
		host.set("key", "belowComposer", widget);
		host.remove("key");
		host.renderInto(target);

		expect(widget.disposed).toHaveBeenCalledOnce();
		expect(target.belowComposer.children).toHaveLength(0);
	});

	it("disposes every widget and restores the empty above-composer spacer on clear", () => {
		const host = new WidgetHost();
		const target = slots();
		const above = component("above");
		const below = component("below");
		host.set("above", "aboveComposer", above);
		host.set("below", "belowComposer", below);
		host.clear();
		host.renderInto(target);

		expect(above.disposed).toHaveBeenCalledOnce();
		expect(below.disposed).toHaveBeenCalledOnce();
		expect(target.aboveComposer.children).toEqual([expect.any(Spacer)]);
		expect(target.belowComposer.children).toHaveLength(0);
	});

	it("removes an old placement when an id moves to the other side", () => {
		const host = new WidgetHost();
		const target = slots();
		const first = component("first");
		const second = component("second");
		host.set("key", "aboveComposer", first);
		host.set("key", "belowComposer", second);
		host.renderInto(target);

		expect(first.disposed).toHaveBeenCalledOnce();
		expect(target.aboveComposer.children).toEqual([expect.any(Spacer)]);
		expect(target.belowComposer.children).toEqual([second]);
	});
});

type WidgetContent = string[] | ((tui: unknown, theme: unknown) => Component & { dispose?(): void }) | undefined;
type ExtensionOptions = { placement?: "aboveEditor" | "belowEditor" };

interface WidgetIntegrationContext {
	widgetHost: WidgetHost;
	widgetContainerAbove: Container;
	widgetContainerBelow: Container;
	ui: { requestRender: () => void };
}

type SetExtensionWidget = (
	this: WidgetIntegrationContext,
	key: string,
	content: WidgetContent,
	options?: ExtensionOptions,
) => void;

type RenderWidgets = (this: WidgetIntegrationContext) => void;

function integrationContext(): WidgetIntegrationContext {
	return Object.assign(Object.create(InteractiveMode.prototype), {
		widgetHost: new WidgetHost(),
		widgetContainerAbove: new Container(),
		widgetContainerBelow: new Container(),
		ui: { requestRender: vi.fn() },
	}) as WidgetIntegrationContext;
}

const setExtensionWidget = (InteractiveMode.prototype as unknown as { setExtensionWidget: SetExtensionWidget })
	.setExtensionWidget;
const renderWidgets = (InteractiveMode.prototype as unknown as { renderWidgets: RenderWidgets }).renderWidgets;

describe("InteractiveMode extension widget mapping", () => {
	it("maps aboveEditor and belowEditor onto the composer placements", () => {
		const context = integrationContext();
		setExtensionWidget.call(context, "above", ["above line"], { placement: "aboveEditor" });
		setExtensionWidget.call(context, "below", () => component("below line"), { placement: "belowEditor" });
		renderWidgets.call(context);

		expect(context.widgetContainerAbove.children.length).toBe(2);
		expect(context.widgetContainerBelow.children.length).toBe(1);
		expect(context.widgetContainerAbove.render(40).join("\n")).toContain("above line");
		expect(context.widgetContainerBelow.render(40).join("\n")).toContain("below line");
	});

	it("keeps the 10-line cap for string widgets", () => {
		const context = integrationContext();
		const lines = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
		setExtensionWidget.call(context, "capped", lines);
		renderWidgets.call(context);

		const content = context.widgetContainerAbove.children[1];
		if (!content) throw new Error("missing widget container");
		const rendered = content.render(40).join("\n");
		expect(rendered).toContain("line 10");
		expect(rendered).not.toContain("line 11");
		expect(rendered).toContain("(widget truncated)");
	});

	it("removes a widget when setWidget receives undefined", () => {
		const context = integrationContext();
		setExtensionWidget.call(context, "key", ["content"]);
		renderWidgets.call(context);
		expect(context.widgetContainerAbove.render(40).join("\n")).toContain("content");

		setExtensionWidget.call(context, "key", undefined);
		renderWidgets.call(context);
		expect(context.widgetContainerAbove.render(40).join("\n")).not.toContain("content");
		expect(context.widgetContainerAbove.children).toHaveLength(1);
	});
});
