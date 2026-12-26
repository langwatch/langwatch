/**
 * Fits what a permission card carries to what the platform takes, so a long
 * line still gets its card. The terminal keeps every character.
 */

import type { CommandSegment } from "../../../agent/local-control-protocol";

/** The most the platform takes: a line or a segment, a pattern or a reason, and the segments. */
export const CARD_LIMITS = { text: 4_000, label: 500, segments: 50 } as const;

/** The text as it is, or cut to `limit` with a note of how much is not shown. */
export function fitForCard({ text, limit }: { text: string; limit: number }): string {
  if (text.length <= limit) return text;
  const note = (hidden: number) =>
    ` … (${hidden} more characters not shown; the terminal shows the whole line)`;
  let keep = limit - note(text.length).length;
  // A character outside the basic plane is two code units; never keep half of one.
  if (/[\uD800-\uDBFF]/.test(text.charAt(keep - 1))) keep -= 1;
  return `${text.slice(0, keep)}${note(text.length - keep)}`;
}

/** The segments a card lists, each fitted. */
export const segmentsForCard = (segments: readonly CommandSegment[]): CommandSegment[] =>
  segments.slice(0, CARD_LIMITS.segments).map((segment) => ({
    ...segment,
    command: fitForCard({ text: segment.command, limit: CARD_LIMITS.text }),
    pattern: fitForCard({ text: segment.pattern, limit: CARD_LIMITS.label }),
  }));

/** The patterns an answer names to the platform, each fitted. */
export const patternsForCard = (patterns: readonly string[]): string[] =>
  patterns
    .slice(0, CARD_LIMITS.segments)
    .map((pattern) => fitForCard({ text: pattern, limit: CARD_LIMITS.label }));
