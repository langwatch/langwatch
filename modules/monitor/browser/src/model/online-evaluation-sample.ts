/** When sample data can be made for an unsaved online evaluation, and why not. Pure. */

/** Why no sample data can be made now; undefined when it can. */
export function sampleBlockedReasonOf({
  isTopics,
  variables,
  blockedReason,
}: {
  /** Whether it groups a whole range into topics, which a few rows cannot show. */
  isTopics: boolean;
  variables: readonly string[];
  /** Why the draft cannot be run at all. */
  blockedReason: string | undefined;
}): string | undefined {
  if (isTopics) return "Topics are found over many traces, so a few sample rows cannot show them.";
  if (blockedReason !== undefined) return blockedReason;
  if (variables.length === 0) {
    return "The query gives no variables, so there is nothing to fill in.";
  }
  return undefined;
}
