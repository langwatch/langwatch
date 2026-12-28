import type { FiledWindow } from "@langwatch/trace-contract";

// How a project's marking compares with what filing counted there (#11118); the marking service
// reads again when short, and records failed with the difference once its retries are spent.

/** What filing counted in one project, and what marking found there. */
export type MarkingShortfall = {
  filed: number;
  marked: number;
  window?: FiledWindow | undefined;
  markedForPerson?: number | undefined;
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
  filed:
    | {
        traceCount: number;
        window?: FiledWindow | undefined;
        markedForPerson?: number | undefined;
      }
    | undefined;
  marked: number;
}): MarkingCheck {
  if (filed === undefined) return { outcome: "unrecorded" };
  if (marked >= filed.traceCount) return { outcome: "complete" };
  return {
    outcome: "short",
    shortfall: {
      filed: filed.traceCount,
      marked,
      window: filed.window,
      markedForPerson: filed.markedForPerson,
    },
  };
}

/**
 * Whether the missed traces left the store, judged without the user ID: no trace of anyone is left
 * in the window (retention), or the distinct traces marked for this person, this request included,
 * grew by every filed trace since filing. A trace stored without its user ID keeps both false.
 */
export function isShortfallGone({
  shortfall: { filed, window, markedForPerson = 0 },
  tracesInWindow,
  markedForPersonNow,
}: {
  shortfall: MarkingShortfall;
  tracesInWindow: number;
  markedForPersonNow: number;
}): boolean {
  if (window === undefined) return false;
  return tracesInWindow === 0 || markedForPersonNow - markedForPerson >= filed;
}

/** The failure a request records when marking stays short: how many it found of those filed. */
export function markingShortfallReason({ filed, marked }: MarkingShortfall): string {
  return `Marking found ${marked} of the ${filed} traces filed in this project`;
}

/** How many of the organisation's latest requests are searched for the same person's. */
export const SAME_PERSON_REQUEST_LIMIT = 500;

/** The requests for this person's user ID, this one included once it exists. */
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
