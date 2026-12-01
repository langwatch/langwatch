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

function readAttempts({ win }: { win: Window }): number {
  try {
    const stored = Number(win.sessionStorage.getItem(LINKEDIN_PENDING_SIGN_UP_KEY));
    return Number.isInteger(stored) && stored > 0 ? stored : 0;
  } catch {
    return 0;
  }
}

function writeAttempts({ win, attempts }: { win: Window; attempts: number }): void {
  try {
    if (attempts > 0) win.sessionStorage.setItem(LINKEDIN_PENDING_SIGN_UP_KEY, String(attempts));
    else win.sessionStorage.removeItem(LINKEDIN_PENDING_SIGN_UP_KEY);
  } catch {
    // Storage unavailable: this page load is the only try.
  }
}

/** Windows whose tag this module is still loading; a tag it never loaded is taken as sent. */
const loading = new WeakSet<Window>();

/**
 * LinkedIn's own stub: it queues calls until insight.min.js loads and drains the queue, sending
 * with keepalive requests that outlive the page. `onSent` runs once that has happened.
 */
function sendThroughTag({ win, onSent }: { win: Window; onSent: () => void }): void {
  const call = ["track", { conversion_id: LINKEDIN_SIGN_UP_CONVERSION_ID }] as const;
  if (win.lintrk && !loading.has(win)) {
    win.lintrk(...call);
    onSent();
    return;
  }
  if (!win.lintrk) {
    win._linkedin_partner_id = LINKEDIN_PARTNER_ID;
    win._linkedin_data_partner_ids = [
      ...(win._linkedin_data_partner_ids ?? []),
      LINKEDIN_PARTNER_ID,
    ];
    const queue: unknown[][] = [];
    const lintrk: LinkedInTrack = (...args) => {
      queue.push(args);
    };
    lintrk.q = queue;
    win.lintrk = lintrk;
    loading.add(win);
    const script = win.document.createElement("script");
    script.async = true;
    script.src = LINKEDIN_INSIGHT_TAG_SRC;
    script.addEventListener("load", () => loading.delete(win), { once: true });
    win.document.head.append(script);
  }
  win.document
    .querySelector<HTMLScriptElement>(`script[src="${LINKEDIN_INSIGHT_TAG_SRC}"]`)
    ?.addEventListener("load", onSent, { once: true });
  win.lintrk(...call);
}

function attemptPendingSignUp({ win, attempts }: { win: Window; attempts: number }): void {
  if (attempts > LINKEDIN_SIGN_UP_ATTEMPTS) return writeAttempts({ win, attempts: 0 });
  // Marked before sending: a page change that cancels the tag's load leaves it for the next page.
  writeAttempts({ win, attempts });
  sendThroughTag({ win, onSent: () => writeAttempts({ win, attempts: 0 }) });
}

/** Reports the sign-up conversion, unless the browser asked not to be tracked. */
export function reportLinkedInSignUp({ win = window }: { win?: Window } = {}): void {
  if (asksNotToBeTracked({ win })) return;
  attemptPendingSignUp({ win, attempts: 1 });
}

/** Sends a conversion an earlier page in this tab left unsent, as when sign-up redirects. */
export function resumeLinkedInSignUp({ win = window }: { win?: Window } = {}): void {
  const attempts = readAttempts({ win });
  if (attempts === 0) return;
  if (asksNotToBeTracked({ win })) return writeAttempts({ win, attempts: 0 });
  attemptPendingSignUp({ win, attempts: attempts + 1 });
}
