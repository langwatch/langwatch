/**
 * First-touch acquisition attribution, kept on this device for 30 days, so a sign-up finished in
 * another tab (the confirmation mail's link) still carries it. The field list and URL params are
 * the contract's, so the sign-up schema and this capture never drift.
 */
import { BrowserUiStorage } from "@langwatch/browser-host/storage";
import {
  ATTRIBUTION_FIELDS,
  type Attribution,
  type AttributionField,
  URL_PARAM_TO_FIELD,
} from "@langwatch/onboarding-contract";
import { nowEpochMs } from "@langwatch/time";

export {
  ATTRIBUTION_FIELDS,
  ATTRIBUTION_FIELD_TO_PROPERTY,
  type Attribution,
  type AttributionField,
  type AttributionProperty,
  toAttributionProperties,
  URL_PARAM_TO_FIELD,
} from "@langwatch/onboarding-contract";

const STORAGE_PREFIX = "lw_attrib.";
const CAPTURED_AT_KEY = `${STORAGE_PREFIX}capturedAt`;

/** How long a first touch still names the campaign that brought the person. */
export const ATTRIBUTION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Device storage; every accessor swallows a refusal (private browsing) as "nothing kept". */
const device = new BrowserUiStorage();

function storageKey(field: AttributionField): string {
  return STORAGE_PREFIX + field;
}

/** An expired first touch is forgotten, so a later visit can become the first touch again. */
function forgetIfExpired(now: number): void {
  const capturedAt = Number(device.read(CAPTURED_AT_KEY));
  if (!Number.isFinite(capturedAt) || capturedAt <= 0) return;
  if (now - capturedAt <= ATTRIBUTION_MAX_AGE_MS) return;
  device.remove(CAPTURED_AT_KEY);
  for (const field of ATTRIBUTION_FIELDS) device.remove(storageKey(field));
}

/** Writes the value only if the field is unset (first touch). Empty values are ignored. */
export function setAttributionIfAbsent({
  field,
  value,
  now = nowEpochMs(),
}: {
  field: AttributionField;
  value: string;
  now?: number;
}): void {
  if (value.length === 0) return;
  forgetIfExpired(now);
  const key = storageKey(field);
  if (device.read(key) !== undefined) return;
  device.write(key, value);
  if (device.read(CAPTURED_AT_KEY) === undefined) device.write(CAPTURED_AT_KEY, String(now));
}

/** Reads every attribution field still within its 30 days. Unset fields → null. */
export function readAttribution({ now = nowEpochMs() }: { now?: number } = {}): Attribution {
  forgetIfExpired(now);
  const result = {} as Attribution;
  for (const field of ATTRIBUTION_FIELDS) {
    result[field] = device.read(storageKey(field)) ?? null;
  }
  return result;
}

/**
 * Drops the query and fragment so a referrer's own parameters never travel onward. Returns null
 * when the referrer is not a URL, or is a page of this app (a sign-in page, a bot check's reload).
 */
export function sanitizeReferrer(referrer: string): string | null {
  try {
    const url = new URL(referrer);
    if (typeof window !== "undefined" && url.origin === window.location.origin) return null;
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

/** A PostHog distinct id as posthog-js mints it (a UUID); anything else is dropped. */
const DISTINCT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function urlParamValue({
  field,
  value,
}: {
  field: AttributionField;
  value: string;
}): string | null {
  if (field === "referrer") return sanitizeReferrer(value);
  if (field === "websiteDistinctId") return DISTINCT_ID.test(value) ? value : null;
  return value;
}

/** The attribution a query string carries, normalised the same way for every reader. */
export function readUrlAttribution(search: string): Partial<Record<AttributionField, string>> {
  const params = new URLSearchParams(search);
  const result: Partial<Record<AttributionField, string>> = {};
  for (const [urlParam, field] of Object.entries(URL_PARAM_TO_FIELD) as [
    string,
    AttributionField,
  ][]) {
    const raw = params.get(urlParam);
    const value = raw ? urlParamValue({ field, value: raw }) : null;
    if (value) result[field] = value;
  }
  return result;
}

/**
 * Stores the first touch the current page load carries: the URL's attribution params first, then
 * the document's referrer when it is another site. Run before any navigation can drop the query.
 */
export function captureFirstTouch(): void {
  if (typeof window === "undefined") return;
  const fromUrl = readUrlAttribution(window.location.search);
  for (const [field, value] of Object.entries(fromUrl) as [AttributionField, string][]) {
    setAttributionIfAbsent({ field, value });
  }
  const referrer = document.referrer ? sanitizeReferrer(document.referrer) : null;
  if (referrer) setAttributionIfAbsent({ field: "referrer", value: referrer });
}
