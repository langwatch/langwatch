/** The code of a report that was sent without some of its figures, before the counts it lacked. */
export const USAGE_REPORT_MISSING_COUNTS = "usage_report_missing_counts";

/** How the install's identity keeps such a report: the code, then each count's name. */
export function missingCountsOutcome(counts: readonly string[]): string {
  return `${USAGE_REPORT_MISSING_COUNTS}:${counts.join(",")}`;
}

/** The counts a kept outcome names; empty for any other outcome. */
export function missingCountsOf(outcome: string | undefined): string[] {
  const [code, names] = outcome?.split(":") ?? [];
  if (code !== USAGE_REPORT_MISSING_COUNTS || !names) return [];
  return names.split(",");
}
