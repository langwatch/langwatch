import type { Named } from "@langwatch/module";
import { z } from "zod";

/**
 * First-touch acquisition attribution field names. The canonical list — the
 * browser half's capture/read behaviour and this contract's sign-up schema
 * both derive from it, so a new field is added once, here.
 */

export const ATTRIBUTION_FIELDS = [
  "leadSource",
  "utmSource",
  "utmMedium",
  "utmCampaign",
  "utmTerm",
  "utmContent",
  "referrer",
  "websiteDistinctId",
] as const;

export type AttributionField = (typeof ATTRIBUTION_FIELDS)[number];
export type Attribution = Record<AttributionField, string | null>;

/**
 * Maps URL search param -> internal Attribution field. langwatch.ai adds `lw_*` to its app
 * links: its first-touch referrer (wins over `document.referrer`, the site itself) and the
 * visitor's PostHog distinct id, so the server can join the sign-up to that visit.
 */
export const URL_PARAM_TO_FIELD = {
  ref: "leadSource",
  utm_source: "utmSource",
  utm_medium: "utmMedium",
  utm_campaign: "utmCampaign",
  utm_term: "utmTerm",
  utm_content: "utmContent",
  lw_referrer: "referrer",
  lw_did: "websiteDistinctId",
} as const satisfies Record<string, AttributionField>;

/**
 * Analytics property name for each attribution field. UTM fields keep their
 * URL param name, which is also the name PostHog and Customer.io use.
 */
export const ATTRIBUTION_FIELD_TO_PROPERTY = {
  leadSource: "lead_source",
  utmSource: "utm_source",
  utmMedium: "utm_medium",
  utmCampaign: "utm_campaign",
  utmTerm: "utm_term",
  utmContent: "utm_content",
  referrer: "referrer",
  websiteDistinctId: "website_distinct_id",
} as const satisfies Record<AttributionField, string>;

export type AttributionProperty = (typeof ATTRIBUTION_FIELD_TO_PROPERTY)[AttributionField];

/**
 * Converts attribution fields to analytics event properties. Unset and empty
 * fields are left out, so an event without attribution carries no such keys.
 */
export function toAttributionProperties(
  attribution: Partial<Record<AttributionField, string | null | undefined>>,
): Partial<Record<AttributionProperty, string>> {
  const properties: Partial<Record<AttributionProperty, string>> = {};
  for (const field of ATTRIBUTION_FIELDS) {
    const value = attribution[field];
    if (value) properties[ATTRIBUTION_FIELD_TO_PROPERTY[field]] = value;
  }

  return properties;
}

/** A PostHog distinct id as posthog-js mints it (a UUID); anything else is not a visitor id. */
export const POSTHOG_DISTINCT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Present on a link that carries the whole first touch: the page's referrer is not one. */
export const FIRST_TOUCH_LINK_MARKER = "lw_ft";

/** An http(s) address with a host: the only kind of referrer a first touch names. */
const WEB_ADDRESS = /^https?:\/\/[^\s/?#]+[^\s]*$/i;

const firstTouchValue = z.string().trim().min(1).max(512);

const firstTouchSchemaDefinition = z.object({
  leadSource: firstTouchValue.optional(),
  utmSource: firstTouchValue.optional(),
  utmMedium: firstTouchValue.optional(),
  utmCampaign: firstTouchValue.optional(),
  utmTerm: firstTouchValue.optional(),
  utmContent: firstTouchValue.optional(),
  referrer: firstTouchValue.regex(WEB_ADDRESS).optional(),
  websiteDistinctId: z.string().regex(POSTHOG_DISTINCT_ID).optional(),
});
/** The first touch a sign-up request hands the server to carry on its confirmation link. */
export interface FirstTouchSchema extends Named<typeof firstTouchSchemaDefinition> {}
export const firstTouchSchema: FirstTouchSchema = firstTouchSchemaDefinition;
export type FirstTouch = z.infer<typeof firstTouchSchema>;

const FIELD_TO_URL_PARAM = Object.fromEntries(
  Object.entries(URL_PARAM_TO_FIELD).map(([param, field]) => [field, param]),
) as Record<AttributionField, string>;

/**
 * The query params a confirmation link carries, so the tab it opens on any device records the
 * first touch the sign-up began with. Ends with the marker even for an empty first touch, so the
 * mail client that opened the link is never taken for the referrer.
 */
export function firstTouchLinkParams({
  firstTouch,
}: {
  firstTouch: FirstTouch | undefined;
}): readonly (readonly [string, string])[] {
  const params: (readonly [string, string])[] = [];
  for (const field of ATTRIBUTION_FIELDS) {
    const value = firstTouch?.[field];
    if (value) params.push([FIELD_TO_URL_PARAM[field], value]);
  }
  params.push([FIRST_TOUCH_LINK_MARKER, "1"]);
  return params;
}
