/**
 * How a project's marking compares with what filing counted there (#11118); the marking service
 * reads again when short, and records failed with the difference once its retries are spent.
 */
/** What filing counted in one project, and what marking found there. */
export type MarkingShortfall = { filed: number; marked: number };

/** How a project's marking compares with what filing counted there. */
export type MarkingCheck =
  | { outcome: "unrecorded" }
  | { outcome: "complete" }
  | { outcome: "short"; shortfall: MarkingShortfall };

export function checkMarking({
  filed,
  marked,
}: {
  filed: { traceCount: number } | undefined;
  marked: number;
}): MarkingCheck {
  if (filed === undefined) return { outcome: "unrecorded" };
  if (marked >= filed.traceCount) return { outcome: "complete" };
  return {
    outcome: "short",
    shortfall: { filed: filed.traceCount, marked },
  };
}

/** The failure a request records when marking stays short: how many it found of those filed. */
export function markingShortfallReason({ filed, marked }: MarkingShortfall): string {
  return `Marking found ${marked} of the ${filed} traces filed in this project`;
}
