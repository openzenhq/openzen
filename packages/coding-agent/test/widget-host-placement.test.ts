import { type Component, Container, Spacer } from "@openzenhq/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { WidgetHost } from "../src/modes/interactive/presentation/shell/widget-host.ts";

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

const setExtensionWidget = (InteractiveMode.prototype as unknown as { setExtensionWidget: SetExtensionWidget })
	.setExtensionWidget;
const renderWidgets = (InteractiveMode.prototype as unknown as { renderWidgets: RenderWidgets }).renderWidgets;

function integrationContext(): WidgetIntegrationContext {
	return Object.assign(Object.create(InteractiveMode.prototype), {
		widgetHost: new WidgetHost(),
		widgetContainerAbove: new Container(),
		widgetContainerBelow: new Container(),
		ui: { requestRender: vi.fn() },
	}) as WidgetIntegrationContext;
}

function component(label: string): Component {
	return { render: () => [label], invalidate: () => {} };
}

describe("extension widget placement mapping", () => {
	it("maps the extension API placements onto the widget host slots", () => {
		const context = integrationContext();
		setExtensionWidget.call(context, "above", ["above line"], { placement: "aboveEditor" });
		setExtensionWidget.call(context, "below", ["below line"], { placement: "belowEditor" });
		renderWidgets.call(context);

		expect(context.widgetContainerAbove.render(40).join("\n")).toContain("above line");
		expect(context.widgetContainerBelow.render(40).join("\n")).toContain("below line");
	});

	it("defaults an omitted placement to aboveEditor", () => {
		const context = integrationContext();
		setExtensionWidget.call(context, "default", ["default line"]);
		renderWidgets.call(context);

		expect(context.widgetContainerAbove.render(40).join("\n")).toContain("default line");
		expect(context.widgetContainerBelow.render(40).join("\n")).not.toContain("default line");
	});

	it("renders component factories in their mapped slot and disposes them on removal", () => {
		const context = integrationContext();
		const dispose = vi.fn();
		setExtensionWidget.call(context, "factory", () => Object.assign(component("factory line"), { dispose }), {
			placement: "belowEditor",
		});
		renderWidgets.call(context);

		expect(context.widgetContainerBelow.render(40).join("\n")).toContain("factory line");
		expect(context.widgetContainerAbove.render(40).join("\n")).not.toContain("factory line");

		setExtensionWidget.call(context, "factory", undefined);
		renderWidgets.call(context);
		expect(dispose).toHaveBeenCalledOnce();
		expect(context.widgetContainerBelow.children).toHaveLength(0);
	});

	it("keeps the above-composer leading spacer when no widget is placed there", () => {
		const context = integrationContext();
		setExtensionWidget.call(context, "below", ["below line"], { placement: "belowEditor" });
		renderWidgets.call(context);

		expect(context.widgetContainerAbove.children).toEqual([expect.any(Spacer)]);
	});
});
