/**
 * The LinkedIn Insight Tag, loaded only when a sign-up is reported, never on page views. The ids
 * are LangWatch cloud's, as on the marketing site. Spec: linkedin-signup-conversion.feature.
 */

export const LINKEDIN_PARTNER_ID = "6946442";
export const LINKEDIN_SIGN_UP_CONVERSION_ID = 32519322;
export const LINKEDIN_INSIGHT_TAG_SRC = "https://snap.licdn.com/li.lms-analytics/insight.min.js";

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

/**
 * LinkedIn's own stub: it queues calls until insight.min.js loads and drains the queue. A script
 * that fails to load leaves the calls queued, which costs the page nothing.
 */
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

/** Reports the sign-up conversion, unless the browser asked not to be tracked. */
export function reportLinkedInSignUp({ win = window }: { win?: Window } = {}): void {
  if (asksNotToBeTracked({ win })) return;
  insightTag({ win })("track", { conversion_id: LINKEDIN_SIGN_UP_CONVERSION_ID });
}
