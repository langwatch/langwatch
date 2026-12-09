import type { ResolvedCategory } from "@langwatch/data-privacy-contract";

/**
 * The scenario targets whose run key may read its own run's restricted content (ADR-228). Only
 * these fetch their traces back for the judge, and only these keep the key inside LangWatch.
 */
const TARGETS_READING_OWN_RUN_CONTENT: ReadonlySet<string> = new Set(["http", "connected"]);

/** Whether a run against this target type may read its own run's restricted content. */
export function targetReadsOwnRunContent({ targetType }: { targetType: string }): boolean {
  return TARGETS_READING_OWN_RUN_CONTENT.has(targetType);
}

/** On its own run's trace a run key sees restricted content as Admins do, no further (ADR-228). */
export function isContentVisibleToOwnScenarioRun({
  restriction,
}: {
  restriction: ResolvedCategory;
}): boolean {
  if (restriction.disposition !== "restrict") return restriction.disposition === "capture";
  return restriction.audience.admins || restriction.audience.allMembers;
}
