/**
 * Which local day this browser session (one tab, across its reloads) last settled which
 * conversation Langy opens on. A new session, or a new day, lets the opening rule choose again.
 * Spec: specs/langy/team-conversation.feature (Rule: Langy opens on a team conversation)
 */
import { nowEpochMs, toZonedDateTime } from "@langwatch/time";

import {
  isLangyOpeningFromEarlierDay,
  isLangyOpeningSettled,
} from "../features/langy/model/logic/langy-team-opening.ts";

const OPENING_SETTLED_KEY = "langwatch:langy:opening-settled";

/** The reader's local calendar day, as `YYYY-MM-DD`. */
function localToday(): string {
  return toZonedDateTime(nowEpochMs()).toPlainDate().toString();
}

/** The day the opening was settled in this session; a refused store reads as never. */
function settledOn(): string | null {
  try {
    return globalThis.sessionStorage?.getItem(OPENING_SETTLED_KEY) ?? null;
  } catch {
    return null;
  }
}

/** True once something chose a conversation in this session today. */
export function isLangyOpeningSettledToday(): boolean {
  return isLangyOpeningSettled({ settledOn: settledOn(), today: localToday() });
}

/** True when this session settled the opening on an earlier day than today. */
export function isLangyOpeningSettledBeforeToday(): boolean {
  return isLangyOpeningFromEarlierDay({ settledOn: settledOn(), today: localToday() });
}

/** Remembered for the session and the day: sign-out clears it with the rest of the tab's store. */
export function markLangyOpeningSettledToday(): void {
  try {
    globalThis.sessionStorage?.setItem(OPENING_SETTLED_KEY, localToday());
  } catch {
    // A tab that will not remember lets the rule choose again on its next load; nothing breaks.
    return;
  }
}
