/**
 * What the card Langy shows before it switches online evaluations on says of them.
 * Spec: specs/langy/langy-spending-confirmation.feature
 */

/** The most template names one card lists before it counts the rest. */
const LISTED_NAMES = 3;

/** What one online evaluation can cost, by its daily cap. */
export function dailyLimitSentence(dailyCapUsd: number | null | undefined): string {
  return dailyCapUsd ? `It stops at USD ${dailyCapUsd} a day.` : "It has no daily limit.";
}

/** The templates by name, on one line. */
export function templatesTitle(names: readonly string[]): string {
  if (names.length <= LISTED_NAMES) return names.join(", ");
  const listed = names.slice(0, LISTED_NAMES - 1);
  return `${listed.join(", ")} and ${names.length - listed.length} more`;
}

/** What the templates can cost together: left out when none of them calls a paid judge. */
export function templatesCost(dailyCapUsd: number): Readonly<{ cost?: string }> {
  return dailyCapUsd > 0 ? { cost: `Together they stop at USD ${dailyCapUsd} a day.` } : {};
}
