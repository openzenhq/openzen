import { Box, Container, Markdown, type MarkdownTheme, MouseRegion, Spacer, Text } from "@openzenhq/pi-tui";
import type { ParsedSkillBlock } from "../../../core/agent-session.ts";
import type { MarkdownTransformer } from "../../../core/extensions/types.ts";
import { getMarkdownTheme, theme } from "../theme/theme.ts";
import { keyText } from "./keybinding-hints.ts";
import { createMarkdownTransform } from "./markdown-transform.ts";

/**
 * Component that renders the skill blocks of a user message.
 * It shares the user message background and has no vertical padding, so it reads as the first
 * line of the prompt instead of a separate message. Several skills collapse into one line and
 * expand to their bodies in order.
 */
export class SkillInvocationMessageComponent extends Box {
	private expanded = false;
	private readonly skillBlocks: readonly ParsedSkillBlock[];
	private markdownTheme: MarkdownTheme;
	private markdownTransformers: readonly MarkdownTransformer[];
	private messageId?: string;
	private timestamp?: string;

	constructor(
		skillBlocks: readonly ParsedSkillBlock[],
		markdownTheme: MarkdownTheme = getMarkdownTheme(),
		outputPad = 1,
		markdownTransformers: readonly MarkdownTransformer[] = [],
		messageId?: string,
		timestamp?: string,
	) {
		super(outputPad, 0, (t) => theme.bg("userMessageBg", t));
		this.skillBlocks = skillBlocks;
		this.markdownTheme = markdownTheme;
		this.markdownTransformers = markdownTransformers;
		this.messageId = messageId;
		this.timestamp = timestamp;
		this.updateDisplay();
	}

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.updateDisplay();
	}

	setOutputPad(outputPad: number): void {
		this.setPaddingX(outputPad);
	}

	override invalidate(): void {
		super.invalidate();
		this.updateDisplay();
	}

	private updateDisplay(): void {
		this.clear();
		const content = new Container();
		const label = theme.fg("customMessageLabel", `\x1b[1m[skill]\x1b[22m`);

		if (this.expanded) {
			content.addChild(new Text(label, 0, 0));
			for (const [index, skillBlock] of this.skillBlocks.entries()) {
				if (index > 0) content.addChild(new Spacer(1));
				content.addChild(
					new Markdown(
						skillBlock.content,
						0,
						0,
						this.markdownTheme,
						{ color: (text: string) => theme.fg("customMessageText", text) },
						// Transformers see only the skill content, not the generated header.
						{
							transform: (markdown, width) =>
								`**${skillBlock.name}**\n\n` +
								createMarkdownTransform(
									"custom",
									() => false,
									this.markdownTransformers,
									this.messageId,
									this.timestamp,
								)(markdown, width),
						},
					),
				);
			}
		} else {
			// Collapsed: one line listing every skill, plus the expand hint.
			const names = this.skillBlocks.map((skillBlock) => skillBlock.name).join(", ");
			content.addChild(
				new Text(
					`${label} ${theme.fg("customMessageText", names)}${theme.fg("dim", ` (${keyText("app.tools.expand")} to expand)`)}`,
					0,
					0,
				),
			);
		}

		this.addChild(
			new MouseRegion(content, (event) => {
				if (event.type !== "click" || event.button !== "left") return undefined;
				this.setExpanded(!this.expanded);
				return { handled: true };
			}),
		);
	}
}
