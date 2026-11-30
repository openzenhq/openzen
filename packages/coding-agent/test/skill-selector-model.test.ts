import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Skill } from "../src/core/skills.ts";
import { createSyntheticSourceInfo } from "../src/core/source-info.ts";
import {
	buildSkillItems,
	buildSkillRows,
	estimateSkillTokens,
	formatDisplayPath,
	formatPackageLabel,
	formatTokenCount,
	getGroupId,
	getScopeTag,
} from "../src/modes/interactive/components/skill-selector-model.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("formatTokenCount", () => {
	it("uses raw counts below 1000", () => expect(formatTokenCount(999)).toBe("999"));
	it("uses one decimal below 10000", () => {
		expect(formatTokenCount(1000)).toBe("1k");
		expect(formatTokenCount(1200)).toBe("1.2k");
		expect(formatTokenCount(9999)).toBe("10k"); // 9.999 rounds to 10.0, trimmed
	});
	it("rounds to whole k at 10000+", () => expect(formatTokenCount(12000)).toBe("12k"));
});

describe("getGroupId / getScopeTag", () => {
	it("maps project, user, and temporary scopes", () => {
		expect(getGroupId("project")).toBe("project");
		expect(getGroupId("user")).toBe("user");
		expect(getGroupId("temporary")).toBe("temporary");
	});
	it("maps scope badges", () => {
		expect(getScopeTag("project")).toBe("p");
		expect(getScopeTag("user")).toBe("u");
		expect(getScopeTag("temporary")).toBe("t");
	});
});

describe("formatPackageLabel", () => {
	it("returns undefined for top-level sources", () => {
		expect(
			formatPackageLabel(createSyntheticSourceInfo("/x/SKILL.md", { source: "local", scope: "project" })),
		).toBeUndefined();
	});
	it("strips the npm prefix", () => {
		const info = createSyntheticSourceInfo("/x/SKILL.md", {
			source: "npm:@acme/skills",
			scope: "project",
			origin: "package",
		});
		expect(formatPackageLabel(info)).toBe("@acme/skills");
	});
	it("keeps other package sources", () => {
		const info = createSyntheticSourceInfo("/x/SKILL.md", {
			source: "git:github.com/acme/skills",
			scope: "user",
			origin: "package",
		});
		expect(formatPackageLabel(info)).toBe("git:github.com/acme/skills");
	});
});

describe("formatDisplayPath", () => {
	const toPosix = (value: string) => value.split("\\").join("/");
	const root = join(tmpdir(), "skill-paths");
	const cwd = join(root, "work");
	const home = join(root, "home");

	it("shows paths under cwd relative with forward slashes", () => {
		expect(formatDisplayPath(join(cwd, ".openzen", "skills", "a", "SKILL.md"), cwd, home)).toBe(
			".openzen/skills/a/SKILL.md",
		);
	});
	it("shortens paths under home with ~", () => {
		expect(formatDisplayPath(join(home, ".openzen", "agent", "skills", "a", "SKILL.md"), cwd, home)).toBe(
			"~/.openzen/agent/skills/a/SKILL.md",
		);
	});
	it("keeps other absolute paths", () => {
		const shared = join(root, "shared", "a", "SKILL.md");
		expect(formatDisplayPath(shared, cwd, home)).toBe(toPosix(shared));
	});
});

describe("estimateSkillTokens", () => {
	it("estimates one token per four bytes, rounded up", () => {
		const dir = mkdtempSync(join(tmpdir(), "skill-tokens-"));
		dirs.push(dir);
		const file = join(dir, "SKILL.md");
		writeFileSync(file, "123456789");
		expect(estimateSkillTokens(file)).toBe(3);
	});
	it("returns undefined when the file is missing", () => {
		expect(estimateSkillTokens(join(tmpdir(), "definitely-missing-skill.md"))).toBeUndefined();
	});
});

function skill(
	name: string,
	scope: "project" | "user" | "temporary",
	origin: "top-level" | "package" = "top-level",
	extra: Partial<Skill> = {},
): Skill {
	return {
		name,
		description: `${name} description`,
		filePath: `/skills/${name}/SKILL.md`,
		baseDir: `/skills/${name}`,
		sourceInfo: createSyntheticSourceInfo(`/skills/${name}/SKILL.md`, {
			source: origin === "package" ? "npm:@acme/skills" : "local",
			scope,
			origin,
		}),
		disableModelInvocation: false,
		...extra,
	};
}

describe("buildSkillItems", () => {
	it("orders groups project, user, temporary", () => {
		const items = buildSkillItems([skill("temp", "temporary"), skill("user", "user"), skill("proj", "project")], {
			cwd: "/work",
			home: "/home/me",
		});
		expect(items.map((item) => item.group)).toEqual(["project", "user", "temporary"]);
	});

	it("sorts top-level before package inside a group, then by name", () => {
		const items = buildSkillItems(
			[
				skill("z-pkg", "project", "package"),
				skill("b", "project"),
				skill("a", "project"),
				skill("a-pkg", "project", "package"),
			],
			{ cwd: "/work", home: "/home/me" },
		);
		expect(items.map((item) => item.skill.name)).toEqual(["a", "b", "a-pkg", "z-pkg"]);
	});

	it("fills badges, manual flag, path, and search text", () => {
		const items = buildSkillItems([skill("front", "project", "package", { disableModelInvocation: true })], {
			cwd: "/work",
			home: "/home/me",
		});
		const item = items[0]!;
		expect(item.groupLabel).toBe("Project");
		expect(item.packageLabel).toBe("@acme/skills");
		expect(item.scopeTag).toBe("p");
		expect(item.manual).toBe(true);
		expect(item.displayPath).toBe("/skills/front/SKILL.md");
		expect(item.searchText).toBe("front front description");
	});
});

describe("buildSkillRows", () => {
	const items = buildSkillItems([skill("alpha", "project"), skill("beta", "project"), skill("gamma", "user")], {
		cwd: "/work",
		home: "/home/me",
	});

	it("emits headers with counts for an empty query", () => {
		const rows = buildSkillRows(items, "");
		expect(rows.map((row) => row.kind)).toEqual(["header", "item", "item", "header", "item"]);
		expect(rows[0]).toMatchObject({ kind: "header", label: "Project", count: 2 });
		expect(rows[3]).toMatchObject({ kind: "header", label: "User", count: 1 });
	});

	it("treats whitespace as an empty query", () => {
		expect(buildSkillRows(items, "   ").map((row) => row.kind)).toEqual(["header", "item", "item", "header", "item"]);
	});

	it("returns flat score-ordered items for a query", () => {
		const rows = buildSkillRows(items, "gamma");
		expect(rows.map((row) => row.kind)).toEqual(["item"]);
		expect(rows[0]).toMatchObject({ kind: "item", item: { skill: { name: "gamma" } } });
	});

	it("returns an empty array when nothing matches", () => {
		expect(buildSkillRows(items, "zzz")).toEqual([]);
	});
});
