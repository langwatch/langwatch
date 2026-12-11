/**
 * The LinkedIn Insight Tag, loaded only when a sign-up is reported, never on page views. The ids
 * are LangWatch cloud's, as on the marketing site. Spec: linkedin-signup-conversion.feature.
 */

export const LINKEDIN_PARTNER_ID = "6946442";
export const LINKEDIN_SIGN_UP_CONVERSION_ID = 32519322;
export const LINKEDIN_INSIGHT_TAG_SRC = "https://snap.licdn.com/li.lms-analytics/insight.min.js";

/** A conversion the tag has not sent yet, kept for this tab until the tag loads. */
export const LINKEDIN_PENDING_SIGN_UP_KEY = "lw_linkedin.sign_up_pending";

/** How many page loads may try to send one conversion before a blocked tag is given up on. */
export const LINKEDIN_SIGN_UP_ATTEMPTS = 3;

type LinkedInTrack = ((command: string, options?: Readonly<Record<string, unknown>>) => void) & {
  q?: unknown[][];
};

declare global {
  interface Window {
    lintrk?: LinkedInTrack;
    _linkedin_partner_id?: string;
    _linkedin_data_partner_ids?: string[];
  }
  interface Navigator {
    globalPrivacyControl?: boolean;
  }
}

/** Whether the browser asks sites not to sell or share what the person does. */
export function asksNotToBeTracked({ win = window }: { win?: Window } = {}): boolean {
  return win.navigator.globalPrivacyControl === true;
}

/** One sign-up's send state; every try carries the same `eventId`, so LinkedIn counts it once. */
type PendingSignUp = { attempts: number; eventId: string };

function newEventId({ win }: { win: Window }): string {
  if (typeof win.crypto?.randomUUID === "function") return win.crypto.randomUUID();
  // randomUUID exists only in secure contexts; getRandomValues everywhere.
  const bytes = win.crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isAttemptCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function readPending({ win }: { win: Window }): PendingSignUp | undefined {
  try {
    const raw = win.sessionStorage.getItem(LINKEDIN_PENDING_SIGN_UP_KEY);
    const stored: unknown = raw === null ? null : JSON.parse(raw);
    // A bare count is what builds without the event id stored; it gets one now.
    if (isAttemptCount(stored)) return { attempts: stored, eventId: newEventId({ win }) };
    if (typeof stored !== "object" || stored === null) return void 0;
    const { attempts, eventId } = stored as Partial<PendingSignUp>;
    if (!isAttemptCount(attempts)) return void 0;
    if (typeof eventId !== "string" || eventId === "") return void 0;
    return { attempts, eventId };
  } catch {
    return void 0;
  }
}

function writePending({ win, pending }: { win: Window; pending: PendingSignUp | undefined }): void {
  try {
    if (pending) win.sessionStorage.setItem(LINKEDIN_PENDING_SIGN_UP_KEY, JSON.stringify(pending));
    else win.sessionStorage.removeItem(LINKEDIN_PENDING_SIGN_UP_KEY);
  } catch {
    // Storage unavailable: this page load is the only try.
  }
}

/** LinkedIn's own stub: it queues calls until insight.min.js loads and drains the queue. */
function insightTag({ win }: { win: Window }): LinkedInTrack {
  if (win.lintrk) return win.lintrk;
  win._linkedin_partner_id = LINKEDIN_PARTNER_ID;
  win._linkedin_data_partner_ids = [...(win._linkedin_data_partner_ids ?? []), LINKEDIN_PARTNER_ID];
  const queue: unknown[][] = [];
  const lintrk: LinkedInTrack = (...args) => {
    queue.push(args);
  };
  lintrk.q = queue;
  win.lintrk = lintrk;
  const script = win.document.createElement("script");
  script.async = true;
  script.src = LINKEDIN_INSIGHT_TAG_SRC;
  win.document.head.append(script);
  return lintrk;
}

/** The tag calls `commandCallback(true)` once LinkedIn has answered the conversion. */
function sendThroughTag({
  win,
  eventId,
  onSent,
}: {
  win: Window;
  eventId: string;
  onSent: () => void;
}): void {
  insightTag({ win })("track", {
    conversion_id: LINKEDIN_SIGN_UP_CONVERSION_ID,
    event_id: eventId,
    commandCallback: (isSent: unknown) => {
      if (isSent === true) onSent();
    },
  });
}

function forgetPending({ win }: { win: Window }): void {
  writePending({ win, pending: void 0 });
}

function attemptPendingSignUp({ win, pending }: { win: Window; pending: PendingSignUp }): void {
  if (pending.attempts > LINKEDIN_SIGN_UP_ATTEMPTS) return forgetPending({ win });
  // Marked before sending: a page change before LinkedIn answers leaves it for the next page.
  writePending({ win, pending });
  sendThroughTag({ win, eventId: pending.eventId, onSent: () => forgetPending({ win }) });
}

/** Reports the sign-up conversion, unless the browser asked not to be tracked. */
export function reportLinkedInSignUp({ win = window }: { win?: Window } = {}): void {
  if (asksNotToBeTracked({ win })) return;
  attemptPendingSignUp({ win, pending: { attempts: 1, eventId: newEventId({ win }) } });
}

/** Sends a conversion an earlier page in this tab left unsent, as when sign-up redirects. */
export function resumeLinkedInSignUp({ win = window }: { win?: Window } = {}): void {
  const pending = readPending({ win });
  if (!pending) return;
  if (asksNotToBeTracked({ win })) return forgetPending({ win });
  attemptPendingSignUp({ win, pending: { ...pending, attempts: pending.attempts + 1 } });
}
