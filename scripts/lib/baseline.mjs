import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

function compareText(left, right) {
	if (left < right) return -1;
	if (left > right) return 1;
	return 0;
}

function assertValidEntries(entries) {
	const seen = new Set();
	for (const entry of entries) {
		if (typeof entry.key !== "string" || entry.key.length === 0) {
			throw new Error("baseline entry key must be a non-empty string");
		}
		if (!Number.isInteger(entry.count) || entry.count < 1) {
			throw new Error(`baseline count for ${entry.key} must be a positive integer`);
		}
		if (entry.reason !== undefined && typeof entry.reason !== "string") {
			throw new Error(`baseline reason for ${entry.key} must be a string`);
		}
		if (seen.has(entry.key)) throw new Error(`duplicate baseline key: ${entry.key}`);
		seen.add(entry.key);
	}
}

function countItems(items, keyOf) {
	const counts = new Map();
	const itemsByKey = new Map();
	for (const item of items) {
		const key = keyOf(item);
		counts.set(key, (counts.get(key) ?? 0) + 1);
		const group = itemsByKey.get(key);
		if (group) group.push(item);
		else itemsByKey.set(key, [item]);
	}
	return { counts, itemsByKey };
}

/** Report items beyond their baseline count, and baseline entries whose count fell. */
export function compareBaseline(items, entries, { keyOf }) {
	assertValidEntries(entries);
	const { counts, itemsByKey } = countItems(items, keyOf);
	const baselineCounts = new Map(entries.map((entry) => [entry.key, entry.count]));
	const fresh = [];
	for (const [key, count] of counts) {
		const baselineCount = baselineCounts.get(key) ?? 0;
		if (count > baselineCount) fresh.push(...itemsByKey.get(key).slice(baselineCount));
	}
	const stale = entries.filter((entry) => (counts.get(entry.key) ?? 0) < entry.count);
	return { fresh, stale };
}

/**
 * Shrink-only update. Stale entries are removed and counts are lowered, but a
 * new key or an increased count requires `acceptNew` and a non-empty reason.
 * The caller must not write the returned baseline when `blocked` is non-empty.
 */
export function updateBaseline(items, entries, { keyOf, acceptNew = false, reason = "" }) {
	assertValidEntries(entries);
	const { counts } = countItems(items, keyOf);
	const baselineByKey = new Map(entries.map((entry) => [entry.key, entry]));
	const accepted = acceptNew && reason.trim().length > 0;
	const acceptedReason = reason.trim();
	const baselineEntries = [];
	const blocked = [];

	for (const [key, count] of counts) {
		const existing = baselineByKey.get(key);
		if (!existing) {
			if (accepted) {
				baselineEntries.push({ key, count, reason: acceptedReason });
			} else {
				blocked.push({ key, count, baselineCount: 0 });
			}
			continue;
		}
		if (count > existing.count) {
			if (accepted) {
				baselineEntries.push({ key, count, reason: acceptedReason });
			} else {
				const kept = { key, count: existing.count };
				if (existing.reason !== undefined) kept.reason = existing.reason;
				baselineEntries.push(kept);
				blocked.push({ key, count, baselineCount: existing.count });
			}
			continue;
		}
		const entry = { key, count };
		if (existing.reason !== undefined) entry.reason = existing.reason;
		baselineEntries.push(entry);
	}

	baselineEntries.sort((left, right) => compareText(left.key, right.key));
	return { baseline: { version: 1, entries: baselineEntries }, blocked };
}

export function loadBaseline(path) {
	if (!existsSync(path)) return { version: 1, entries: [] };
	const parsed = JSON.parse(readFileSync(path, "utf8"));
	if (parsed === null || typeof parsed !== "object" || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
		throw new Error(`unsupported baseline file: ${path}`);
	}
	const entries = parsed.entries.map((entry) => {
		const normalized = { key: entry.key, count: entry.count };
		if (entry.reason !== undefined) normalized.reason = entry.reason;
		return normalized;
	});
	assertValidEntries(entries);
	return { version: 1, entries };
}

export function writeBaseline(path, baseline) {
	assertValidEntries(baseline.entries);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(baseline, null, 2)}\n`);
}
