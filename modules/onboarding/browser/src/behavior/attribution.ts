/**
 * First-touch acquisition attribution, kept per tab in sessionStorage. The field list and
 * URL params are the contract's, so the sign-up schema and this capture never drift.
 */
import {
  ATTRIBUTION_FIELDS,
  type Attribution,
  type AttributionField,
  URL_PARAM_TO_FIELD,
} from "@langwatch/onboarding-contract";

export {
  ATTRIBUTION_FIELDS,
  ATTRIBUTION_FIELD_TO_PROPERTY,
  type Attribution,
  type AttributionField,
  type AttributionProperty,
  toAttributionProperties,
  URL_PARAM_TO_FIELD,
} from "@langwatch/onboarding-contract";

let storageErrorReported = false;

const STORAGE_PREFIX = "lw_attrib.";

function storageKey(field: AttributionField): string {
  return STORAGE_PREFIX + field;
}

function reportStorageError(_error: unknown): void {
  if (storageErrorReported) return;
  storageErrorReported = true;
}

function safeGet(field: AttributionField): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(storageKey(field));
  } catch (error) {
    reportStorageError(error);
    return null;
  }
}

/**
 * Writes the value only if the key is currently unset (first-touch
 * semantics). Empty strings are ignored. No-op on SSR or when storage is
 * unavailable (private browsing).
 */
export function setAttributionIfAbsent(field: AttributionField, value: string): void {
  if (typeof window === "undefined") return;
  if (value.length === 0) return;
  try {
    const key = storageKey(field);
    if (window.sessionStorage.getItem(key) !== null) return;
    window.sessionStorage.setItem(key, value);
  } catch (error) {
    reportStorageError(error);
  }
}

/** Reads every attribution field from sessionStorage. Unset fields → null. */
export function readAttribution(): Attribution {
  const result = {} as Attribution;
  for (const field of ATTRIBUTION_FIELDS) {
    result[field] = safeGet(field);
  }
  return result;
}

/**
 * Drops the query and fragment so a referrer's own parameters never travel
 * onward. Returns null when the referrer is not a URL.
 */
export function sanitizeReferrer(referrer: string): string | null {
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
