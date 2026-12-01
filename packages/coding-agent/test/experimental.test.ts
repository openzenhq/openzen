import { afterEach, describe, expect, it } from "vitest";
import { areExperimentalFeaturesEnabled } from "../src/core/experimental.ts";

describe("areExperimentalFeaturesEnabled", () => {
	const originalPiExperimental = process.env.OPENZEN_EXPERIMENTAL;

	afterEach(() => {
		if (originalPiExperimental === undefined) {
			delete process.env.OPENZEN_EXPERIMENTAL;
		} else {
			process.env.OPENZEN_EXPERIMENTAL = originalPiExperimental;
		}
	});

	it("returns false when OPENZEN_EXPERIMENTAL is unset", () => {
		delete process.env.OPENZEN_EXPERIMENTAL;

		expect(areExperimentalFeaturesEnabled()).toBe(false);
	});

	it("returns false when OPENZEN_EXPERIMENTAL is empty", () => {
		process.env.OPENZEN_EXPERIMENTAL = "";

		expect(areExperimentalFeaturesEnabled()).toBe(false);
	});

	it("returns true when OPENZEN_EXPERIMENTAL is set to 1", () => {
		process.env.OPENZEN_EXPERIMENTAL = "1";

		expect(areExperimentalFeaturesEnabled()).toBe(true);
	});

	it("returns false when OPENZEN_EXPERIMENTAL is set to 0", () => {
		process.env.OPENZEN_EXPERIMENTAL = "0";

		expect(areExperimentalFeaturesEnabled()).toBe(false);
	});

	it("returns false when OPENZEN_EXPERIMENTAL is set to a non-1 value", () => {
		process.env.OPENZEN_EXPERIMENTAL = "true";

		expect(areExperimentalFeaturesEnabled()).toBe(false);
	});
});
