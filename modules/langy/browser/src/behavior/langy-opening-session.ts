/**
 * Whether this browser session (one tab, across its reloads) has already settled which
 * conversation Langy opens on. A new session lets the opening rule choose again (ADR-232 d10).
 */
const OPENING_SETTLED_KEY = "langwatch:langy:opening-settled";

/** True once something chose a conversation in this session; a refused store reads as false. */
export function isLangyOpeningSettledThisSession(): boolean {
  try {
    return globalThis.sessionStorage?.getItem(OPENING_SETTLED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Remembered for the session only: sign-out clears it with the rest of the tab's store. */
export function markLangyOpeningSettledThisSession(): void {
  try {
    globalThis.sessionStorage?.setItem(OPENING_SETTLED_KEY, "1");
  } catch {
    // A tab that will not remember lets the rule choose again on its next load; nothing breaks.
    return;
  }
}
