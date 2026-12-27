/**
 * What the card Langy shows before it switches online evaluations on says of them.
 * Spec: specs/langy/langy-spending-confirmation.feature
 */

/** The most template names one card lists before it counts the rest. */
const LISTED_NAMES = 3;

/** The longest title a card shows whole. */
const MAX_TITLE_LENGTH = 80;

/** What one online evaluation can cost, by the daily cap its runs are held to. */
export function dailyLimitSentence(dailyCapUsd: number | null): string {
  return dailyCapUsd ? `It stops at USD ${dailyCapUsd} a day.` : "It has no daily limit.";
}

/** The templates by name, on one line a card shows whole: the names that fit, then the count. */
export function templatesTitle(names: readonly string[]): string {
  const shown = names.slice(0, LISTED_NAMES);
  const titles = shown.map((_, index) => {
    const listed = names.slice(0, index + 1);
    return `${listed.join(", ")}${othersOf(names.length - listed.length)}`;
  });
  const fitting = titles.findLast((title) => title.length <= MAX_TITLE_LENGTH);
  if (fitting !== undefined) return fitting;

  const others = othersOf(names.length - 1);
  return `${cutAtWord({ text: names[0] ?? "", length: MAX_TITLE_LENGTH - others.length })}${others}`;
}

/** What the templates can cost together: left out when none of them has a daily cap. */
export function templatesCost({
  count,
  dailyCapUsd,
}: {
  count: number;
  dailyCapUsd: number;
}): Readonly<{ cost?: string }> {
  if (dailyCapUsd <= 0) return {};
  if (count === 1) return { cost: dailyLimitSentence(dailyCapUsd) };
  return { cost: `Together they stop at USD ${dailyCapUsd} a day.` };
}

function othersOf(count: number): string {
  return count > 0 ? ` and ${count} more` : "";
}

/** The text up to its last whole word that leaves room for the ellipsis. */
function cutAtWord({ text, length }: { text: string; length: number }): string {
  const room = text.slice(0, length);
  const lastSpace = room.lastIndexOf(" ");
  return `${lastSpace > 0 ? room.slice(0, lastSpace) : room.slice(0, length - 1)}…`;
}
