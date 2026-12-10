/**
 * Map a ShellTheme to the editor and autocomplete menu themes.
 *
 * Only ShellTheme roles are used; the composer does not depend on OpenZen theme keys.
 */

import type { EditorTheme } from "../../components/editor.ts";
import type { SelectListTheme } from "../../components/select-list.ts";
import type { ShellTheme } from "../theme/contract.ts";

export function createComposerSelectListTheme(theme: ShellTheme): SelectListTheme {
	return {
		selectedPrefix: (text) => theme.bg("selectedBg", theme.fg("accent", text)),
		selectedText: (text) => theme.bg("selectedBg", text),
		description: (text) => theme.fg("muted", text),
		scrollInfo: (text) => theme.fg("dim", text),
		noMatch: (text) => theme.fg("dim", text),
	};
}

export function createComposerEditorTheme(theme: ShellTheme): EditorTheme {
	return {
		borderColor: (text) => theme.fg("border", text),
		selectList: createComposerSelectListTheme(theme),
	};
}
