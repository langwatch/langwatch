/**
 * First-touch attribution, held in memory for one page load and never written to the device. It
 * travels between loads in URLs: the landing URL, a sign-in's `callbackUrl`, the paths
 * `carryFirstTouch` marks and the sign-up confirmation link (posthog-campaign-conversion.feature).
 */
import {
  ATTRIBUTION_FIELDS,
  type Attribution,
  type AttributionField,
  FIRST_TOUCH_LINK_MARKER,
  type FirstTouch,
  firstTouchLinkParams,
  firstTouchSchema,
  POSTHOG_DISTINCT_ID,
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

let held: Partial<Record<AttributionField, string>> = {};

/** Keeps the value only if the field is unset (first touch). Empty values are ignored. */
function hold({ field, value }: { field: AttributionField; value: string }): void {
  if (value.length === 0 || held[field] !== undefined) return;
  held[field] = value;
}

/** Forgets the held first touch, as a new page load does. */
export function forgetFirstTouch(): void {
  held = {};
}

/** The lead source a screen stamps itself with when the reader arrived with none (the CLI). */
export function rememberLeadSource({ source }: { source: string }): void {
  hold({ field: "leadSource", value: source });
}

/** Every attribution field this page load holds. Unset fields → null. */
export function readAttribution(): Attribution {
  const result = {} as Attribution;
  for (const field of ATTRIBUTION_FIELDS) {
    result[field] = held[field] ?? null;
  }
  return result;
}

/**
 * The held first touch as a sign-up request carries it to the server for its confirmation link;
 * fields the contract would refuse are left out rather than failing the sign-up.
 */
export function readFirstTouch(): FirstTouch {
  const firstTouch: FirstTouch = {};
  for (const field of ATTRIBUTION_FIELDS) {
    const value = held[field];
    if (!value) continue;
    const parsed = firstTouchSchema.shape[field].safeParse(value);
    if (parsed.success && parsed.data) firstTouch[field] = parsed.data;
  }
  return firstTouch;
}

/** A path on this site, the only kind of address the first touch is ever added to. */
function isSitePath(address: string): boolean {
  return address.startsWith("/") && !address.startsWith("//") && !address.startsWith("/\\");
}

const CAMPAIGN_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
]);

/**
 * The address with the held first touch added to its query, so the page load it leads to holds it
 * again. Params already on the address win, and an address naming a campaign keeps its campaign
 * whole. Anything but a path on this site, before and after normalising, is left untouched.
 */
export function carryFirstTouch({ path }: { path: string }): string {
  const firstTouch = readFirstTouch();
  if (!isSitePath(path) || Object.keys(firstTouch).length === 0) return path;
  const url = new URL(path, "https://site.invalid");
  const namesCampaign = [...url.searchParams.keys()].some((param) => CAMPAIGN_PARAMS.has(param));
  for (const [param, value] of firstTouchLinkParams({ firstTouch })) {
    if (namesCampaign && CAMPAIGN_PARAMS.has(param)) continue;
    if (!url.searchParams.has(param)) url.searchParams.set(param, value);
  }
  const carried = `${url.pathname}${url.search}${url.hash}`;
  return isSitePath(carried) ? carried : path;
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

function urlParamValue({
  field,
  value,
}: {
  field: AttributionField;
  value: string;
}): string | null {
  if (field === "referrer") return sanitizeReferrer(value);
  if (field === "websiteDistinctId") return POSTHOG_DISTINCT_ID.test(value) ? value : null;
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

/** The query of the `callbackUrl` a sign-in page carries: where the visitor first landed. */
function callbackSearch(search: string): string {
  const callbackUrl = new URLSearchParams(search).get("callbackUrl");
  if (!callbackUrl || !isSitePath(callbackUrl)) return "";
  return new URL(callbackUrl, "https://site.invalid").search;
}

/**
 * Holds the first touch the current page load carries: the URL's attribution params, then those
 * of its `callbackUrl`, then the document's referrer when it is another site and no URL marked
 * itself as carrying the whole first touch (a confirmation mail's link). Run before any navigation.
 */
export function captureFirstTouch(): void {
  if (typeof window === "undefined") return;
  const searches = [window.location.search, callbackSearch(window.location.search)];
  for (const search of searches) {
    const fromUrl = readUrlAttribution(search);
    for (const [field, value] of Object.entries(fromUrl) as [AttributionField, string][]) {
      hold({ field, value });
    }
  }
  if (searches.some((search) => new URLSearchParams(search).has(FIRST_TOUCH_LINK_MARKER))) return;
  const referrer = document.referrer ? sanitizeReferrer(document.referrer) : null;
  if (referrer) hold({ field: "referrer", value: referrer });
}
