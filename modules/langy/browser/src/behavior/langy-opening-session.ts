/**
 * Which local day this browser session (one tab, across its reloads) last settled which
 * conversation Langy opens on in each project. A new session, project or day lets it choose again.
 * Spec: specs/langy/team-conversation.feature (Rule: Langy opens on a team conversation)
 */
import { nowEpochMs, toZonedDateTime } from "@langwatch/time";

import {
  isLangyOpeningFromEarlierDay,
  isLangyOpeningSettled,
} from "../features/langy/model/logic/langy-team-opening.ts";

const OPENING_SETTLED_KEY = "langwatch:langy:opening-settled";

interface InProject {
  /** The project the opening belongs to; none yet means nothing was settled. */
  projectId: string | null;
}

function keyOf(projectId: string): string {
  return `${OPENING_SETTLED_KEY}:${projectId}`;
}

/** The reader's local calendar day, as `YYYY-MM-DD`. */
function localToday(): string {
  return toZonedDateTime(nowEpochMs()).toPlainDate().toString();
}

/** The day the project's opening was settled in this session; a refused store reads as never. */
function settledOn({ projectId }: InProject): string | null {
  if (!projectId) return null;
  try {
    return globalThis.sessionStorage?.getItem(keyOf(projectId)) ?? null;
  } catch {
    return null;
  }
}

/** True once something chose a conversation in the project in this session today. */
export function isLangyOpeningSettledToday({ projectId }: InProject): boolean {
  return isLangyOpeningSettled({ settledOn: settledOn({ projectId }), today: localToday() });
}

/** True when this session settled the project's opening on an earlier day than today. */
export function isLangyOpeningSettledBeforeToday({ projectId }: InProject): boolean {
  return isLangyOpeningFromEarlierDay({
    settledOn: settledOn({ projectId }),
    today: localToday(),
  });
}

/** Remembered for the session and the day: sign-out clears it with the rest of the tab's store. */
export function markLangyOpeningSettledToday({ projectId }: InProject): void {
  if (!projectId) return;
  try {
    globalThis.sessionStorage?.setItem(keyOf(projectId), localToday());
  } catch {
    // A tab that will not remember lets the rule choose again on its next load; nothing breaks.
    return;
  }
}
