/**
 * First-touch attribution capture, the WRITE half of `./attribution`. Mounted at the
 * application's outermost provider position so it runs on every landing URL — the
 * unauthenticated ones included — before any navigation can drop the query string.
 */

import { useEffect } from "react";

import {
  type AttributionField,
  readUrlAttribution,
  sanitizeReferrer,
  setAttributionIfAbsent,
} from "./attribution.ts";

export function useAttributionCapture(): void {
  useEffect(() => {
    if (typeof window === "undefined") return;

    const fromUrl = readUrlAttribution(window.location.search);
    for (const [field, value] of Object.entries(fromUrl) as [AttributionField, string][]) {
      setAttributionIfAbsent(field, value);
    }

    const referrer = document.referrer ? sanitizeReferrer(document.referrer) : null;
    if (referrer) setAttributionIfAbsent("referrer", referrer);
  }, []);
}
