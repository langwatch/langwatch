/**
 * First-touch attribution, published for the shell: it mounts the capture at
 * its outermost provider position and reads the properties for the events it
 * sends about the signed-in reader.
 */
import type { FirstTouchAttribution } from "@langwatch/onboarding-client";
import { toAttributionProperties } from "@langwatch/onboarding-contract";

import {
  type AttributionField,
  carryFirstTouch,
  readAttribution,
  readFirstTouch,
  readUrlAttribution,
  rememberLeadSource,
} from "./attribution.ts";
import { useAttributionCapture } from "./use-attribution-capture.ts";

/** The fields that name a campaign; the site's referrer and visitor id are not one. */
const CAMPAIGN_FIELDS: readonly AttributionField[] = [
  "leadSource",
  "utmSource",
  "utmMedium",
  "utmCampaign",
  "utmTerm",
  "utmContent",
];

/**
 * Attribution from one source as a whole, so two campaigns are never mixed:
 * the campaign params of the current URL when it has any, otherwise the held
 * first-touch fields. The site's referrer and visitor id on the URL apply either way.
 */
function attributionEventProperties(): Readonly<Record<string, string>> {
  if (typeof window === "undefined") return {};

  const fromUrl = readUrlAttribution(window.location.search);
  const urlNamesCampaign = CAMPAIGN_FIELDS.some((field) => fromUrl[field]);
  const base = urlNamesCampaign ? {} : readAttribution();
  return toAttributionProperties({ ...base, ...fromUrl });
}

export const onboardingFirstTouchAttribution: FirstTouchAttribution = {
  useCapture: useAttributionCapture,
  eventProperties: attributionEventProperties,
  firstTouch: readFirstTouch,
  carry: carryFirstTouch,
  rememberLeadSource,
};
