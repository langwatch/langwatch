/**
 * First-touch attribution capture, the WRITE half of `./attribution`. Mounted at the
 * application's outermost provider position so it runs on every landing URL — the
 * unauthenticated ones included — before any navigation can drop the query string.
 */

import { useEffect } from "react";

import {
  type AttributionField,
  setAttributionIfAbsent,
  URL_PARAM_TO_FIELD,
} from "./attribution.ts";

/**
 * Drops the query and fragment so a referrer's own parameters never travel
 * onward. Returns null when the referrer is not a URL.
 */
function sanitizeReferrer(referrer: string): string | null {
  try {
    const url = new URL(referrer);
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

/** A PostHog distinct id as posthog-js mints it (a UUID); anything else is dropped. */
const DISTINCT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The value to store for a URL param, or null when it is not one we keep. */
function paramValue({ field, value }: { field: AttributionField; value: string }): string | null {
  if (field === "referrer") return sanitizeReferrer(value);
  if (field === "websiteDistinctId") return DISTINCT_ID.test(value) ? value : null;
  return value;
}

export function useAttributionCapture(): void {
  useEffect(() => {
    if (typeof window === "undefined") return;

    const params = new URLSearchParams(window.location.search);
    for (const [urlParam, field] of Object.entries(URL_PARAM_TO_FIELD) as [
      string,
      AttributionField,
    ][]) {
      const raw = params.get(urlParam);
      const value = raw ? paramValue({ field, value: raw }) : null;
      if (value) setAttributionIfAbsent(field, value);
    }

    const referrer = document.referrer ? sanitizeReferrer(document.referrer) : null;
    if (referrer) setAttributionIfAbsent("referrer", referrer);
  }, []);
}
