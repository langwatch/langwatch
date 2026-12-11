/**
 * Which local day this browser session (one tab, across its reloads) last settled which
 * conversation Langy opens on in each project. A new session, project or day lets it choose again.
 * Spec: specs/langy/team-conversation.feature (Rule: Langy opens on a team conversation)
 */
import { nowEpochMs, toZonedDateTime } from "@langwatch/time";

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
function storedDay({ projectId }: InProject): string | null {
  if (!projectId) return null;
  try {
    return globalThis.sessionStorage?.getItem(keyOf(projectId)) ?? null;
  } catch {
    return null;
  }
}

/**
 * When this session settled the project's opening, read once: "today" counts only on the same
 * local day (a tab left open overnight chooses again), "earlier" on a past day, else "never".
 */
export function openingSettledOn({ projectId }: InProject): "today" | "earlier" | "never" {
  const day = storedDay({ projectId });
  if (day === null) return "never";
  return day === localToday() ? "today" : "earlier";
}

/** Only a date, kept per tab and wiped with session storage on sign-out; it holds no user data. */
export function markLangyOpeningSettledToday({ projectId }: InProject): void {
  if (!projectId) return;
  try {
    globalThis.sessionStorage?.setItem(keyOf(projectId), localToday());
  } catch {
    // A tab that will not remember lets the rule choose again on its next load; nothing breaks.
    return;
  }
}
