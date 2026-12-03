/**
 * Widget host for the two composer-adjacent placements.
 *
 * This is the one registry behind the existing extension widgets. It owns insertion order,
 * disposal and the leading spacer above the composer. It deliberately has no activity placement:
 * that slot is added only when a real consumer exists.
 */

import { type Component, type Container, Spacer } from "@openzenhq/pi-tui";

export type WidgetPlacement = "aboveComposer" | "belowComposer";

export interface WidgetHostSlots {
	aboveComposer: Container;
	belowComposer: Container;
}

export type WidgetComponent = Component & { dispose?(): void };

export class WidgetHost {
	private readonly above = new Map<string, WidgetComponent>();
	private readonly below = new Map<string, WidgetComponent>();

	/**
	 * Add or replace a widget. A replacement keeps the old insertion-position behavior: the id is
	 * removed from both maps first, so it reappears at the end of its placement.
	 */
	set(id: string, placement: WidgetPlacement, component: WidgetComponent): void {
		this.remove(id);
		this.mapFor(placement).set(id, component);
	}

	/** Remove a widget from either placement and dispose it when it owns resources. */
	remove(id: string): void {
		for (const map of [this.above, this.below]) {
			const existing = map.get(id);
			if (!existing) continue;
			existing.dispose?.();
			map.delete(id);
		}
	}

	/** Remove and dispose every widget. */
	clear(): void {
		for (const map of [this.above, this.below]) {
			for (const widget of map.values()) widget.dispose?.();
			map.clear();
		}
	}

	/** Replace the container contents with the current widgets. */
	renderInto(slots: WidgetHostSlots): void {
		this.renderContainer(slots.aboveComposer, this.above, true, true);
		this.renderContainer(slots.belowComposer, this.below, false, false);
	}

	private mapFor(placement: WidgetPlacement): Map<string, WidgetComponent> {
		return placement === "belowComposer" ? this.below : this.above;
	}

	private renderContainer(
		container: Container,
		widgets: Map<string, WidgetComponent>,
		spacerWhenEmpty: boolean,
		leadingSpacer: boolean,
	): void {
		container.clear();
		if (widgets.size === 0) {
			if (spacerWhenEmpty) container.addChild(new Spacer(1));
			return;
		}
		if (leadingSpacer) container.addChild(new Spacer(1));
		for (const widget of widgets.values()) container.addChild(widget);
	}
}
