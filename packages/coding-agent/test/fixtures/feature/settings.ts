import { Type } from "typebox";
import { defineFeatureSettings } from "../../../src/core/feature-settings.ts";

/** Named so check-foundation can collect it from migrate.name. */
export function migrateFixtureSettingsV1ToV2(raw: Record<string, unknown>): void {
	if (typeof raw.limit === "string") raw.limit = Number(raw.limit);
	if (!Array.isArray(raw.labels)) raw.labels = [];
}

export const fixtureSettings = defineFeatureSettings({
	namespace: "fixture",
	version: 2,
	schema: Type.Object({
		enabled: Type.Optional(Type.Boolean()),
		limit: Type.Optional(Type.Integer({ minimum: 0 })),
		labels: Type.Optional(Type.Array(Type.String())),
		nested: Type.Optional(
			Type.Object({
				a: Type.Optional(Type.Number()),
				b: Type.Optional(Type.Number()),
			}),
		),
	}),
	defaults: {
		enabled: true,
		limit: 3,
		labels: [],
		nested: { a: 1, b: 2 },
	},
	validate: (value) => (value.limit !== undefined && value.limit > 100 ? ["limit must be at most 100"] : []),
	migrations: [{ from: 1, to: 2, migrate: migrateFixtureSettingsV1ToV2 }],
});
