import { buildFragment } from "@langwatch/trace-contract";

/** The trace explorer's default lens, the one a shared link without a saved view opens. */
const ALL_TRACES_LENS = "all-traces";

/** The counter the one notice a day past the ceiling is claimed on, apart from the matches'. */
export function deriveCeilingNoticeSlotId(triggerId: string): string {
  return `${triggerId}:ceiling-notice`;
}

/**
 * Where a digest's unlisted matches can be looked at: the traces page searched by the trigger's
 * trace filter, which is written in the explorer's own search syntax. A trigger with no such
 * filter (structured filters or a LangWatchQL statement) opens the traces page unfiltered.
 */
export function buildUnlistedTracesUrl(input: {
  projectUrl: string;
  filterQuery: string | null | undefined;
}): string {
  const query = (input.filterQuery ?? "").trim();
  if (query === "") return `${input.projectUrl}/traces`;
  return `${input.projectUrl}/traces#${buildFragment(ALL_TRACES_LENS, { query })}`;
}
