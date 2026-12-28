import type { FiledWindow } from "@langwatch/trace-contract";

/**
 * How a project's marking compares with what filing counted there (#11118); the marking service
 * reads again when short, and records failed with the difference once its retries are spent.
 */
/** What filing counted in one project, and what marking found there. */
export type MarkingShortfall = {
  filed: number;
  marked: number;
  window?: FiledWindow | undefined;
};

/** How a project's marking compares with what filing counted there. */
export type MarkingCheck =
  | { outcome: "unrecorded" }
  | { outcome: "complete" }
  | { outcome: "short"; shortfall: MarkingShortfall };

export function checkMarking({
  filed,
  marked,
}: {
  filed: { traceCount: number; window?: FiledWindow | undefined } | undefined;
  marked: number;
}): MarkingCheck {
  if (filed === undefined) return { outcome: "unrecorded" };
  if (marked >= filed.traceCount) return { outcome: "complete" };
  return {
    outcome: "short",
    shortfall: { filed: filed.traceCount, marked, window: filed.window },
  };
}

/**
 * Whether the traces marking missed left the store: the window filing measured, counted over
 * everyone's traces (blind to the user ID) less those this request marked, lost every filed one.
 */
export function isShortfallGone({
  shortfall: { filed, window },
  tracesInWindow,
}: {
  shortfall: MarkingShortfall;
  tracesInWindow: number;
}): boolean {
  if (window === undefined) return false;
  return window.traceCount - tracesInWindow >= filed;
}

/** The failure a request records when marking stays short: how many it found of those filed. */
export function markingShortfallReason({ filed, marked }: MarkingShortfall): string {
  return `Marking found ${marked} of the ${filed} traces filed in this project`;
}

/** How many requests a window count looks back over for the same person's marks. */
export const SAME_PERSON_REQUEST_LIMIT = 500;

/** The requests for this person, whose marks a window count leaves out: theirs are explained. */
export function samePersonRequestIds({
  requests,
  userId,
  requestId,
}: {
  requests: readonly { requestId: string; subjectKind: string; subjectUserId: string | null }[];
  userId: string;
  requestId?: string | undefined;
}): string[] {
  const same = requests
    .filter((request) => request.subjectKind === "user_id" && request.subjectUserId === userId)
    .map((request) => request.requestId);
  return requestId === undefined || same.includes(requestId) ? same : [...same, requestId];
}
