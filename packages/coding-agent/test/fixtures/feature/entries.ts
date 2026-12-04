import { Type } from "typebox";
import { defineFeatureSessionEntry } from "../../../src/core/feature-session-entries.ts";

export const fixtureNoteEntry = defineFeatureSessionEntry({
	customType: "fixture.note",
	version: 1,
	schema: Type.Object({ text: Type.String() }),
	migrations: [],
});
