import type {
  CioBatchCall,
  CioPersonTraits,
  NurturingSignalOf,
} from "@langwatch/enterprise-nurturing-contract";
import { toAttributionProperties } from "@langwatch/onboarding-contract";
import { nowInstant } from "@langwatch/time";

import type { PostHogAliasInput, PostHogEventInput } from "../channels/posthog.channel.ts";
import { unixSecondsOf } from "./nurturing-customer-io-timestamp.rules.ts";
import { type KnownTraces, knownTraceTraits } from "./nurturing-member-facts.rules.ts";

type SignUpData = NurturingSignalOf<"signed_up">["signUpData"];

/**
 * Drops null, undefined and empty-string values, so call sites list traits as data
 * instead of conditional spreads. Overloaded: a string-ish input gets a typed result,
 * with no assertion on either side.
 */
function pickDefined(obj: Record<string, string | null | undefined>): Record<string, string>;
function pickDefined(obj: Record<string, unknown>): Record<string, unknown>;
function pickDefined(obj: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined && value !== null && value !== "") {
      result[key] = value;
    }
  }

  return result;
}

/**
 * The first_name trait for a name that looks like a person's name: its first word, as typed.
 * Email-like, one-letter and username-like first words (digits, "_" or ".") are not usable
 * in a greeting, so they yield no trait.
 */
export function firstNameTraitOf(name: string | null | undefined): { first_name?: string } {
  const trimmed = name?.trim();
  if (!trimmed || trimmed.includes("@")) return {};

  const [first] = trimmed.split(/\s+/);
  return first && first.length > 1 && !/[\d_.]/.test(first) ? { first_name: first } : {};
}

/** A minted account's traits; its address and name are read fresh at delivery. */
export function createdPersonTraits({
  user,
  createdAt,
}: {
  user: Readonly<{ email: string | null; name: string | null }> | null;
  createdAt: number;
}): Partial<CioPersonTraits> {
  return {
    ...(user?.email ? { email: user.email } : {}),
    ...(user?.name ? { name: user.name } : {}),
    ...firstNameTraitOf(user?.name),
    createdAt: unixSecondsOf(createdAt),
  };
}

/**
 * Decides the identify, group and track calls that identify a new user in Customer.io
 * during onboarding.
 */
export function fireSignup({
  userId,
  email,
  name,
  organizationId,
  organizationName,
  signUpData,
  primaryIntent,
  traces,
}: {
  userId: string;
  email?: string | null;
  name?: string | null;
  organizationId: string;
  organizationName: string;
  signUpData?: SignUpData;
  /** ADR-038 org intent — explicit trait; deliberately NOT part of signupData. */
  primaryIntent?: string | null;
  /** A person already in an organization with traces keeps has_traces true. Null: read failed. */
  traces: KnownTraces | null;
}): CioBatchCall[] {
  const traits: Partial<CioPersonTraits> = {
    ...pickDefined({
      email,
      name,
      ...firstNameTraitOf(name),
      role: signUpData?.yourRole,
      seat: "admin",
      company_size: signUpData?.companySize,
      signup_usage: signUpData?.usage,
      signup_solution: signUpData?.solution,
      signup_feature_usage: signUpData?.featureUsage,
      utm_campaign: signUpData?.utmCampaign,
      how_heard: signUpData?.howDidYouHearAboutUs,
      lead_source: signUpData?.leadSource,
      utm_source: signUpData?.utmSource,
      utm_medium: signUpData?.utmMedium,
      utm_term: signUpData?.utmTerm,
      utm_content: signUpData?.utmContent,
      referrer: signUpData?.referrer,
      primary_intent: primaryIntent?.toLowerCase(),
    }),
    ...knownTraceTraits(traces),
    has_evaluations: false,
    has_prompts: false,
    has_simulations: false,
    has_subscription: false,
    createdAt: unixSecondsOf(nowInstant().epochMilliseconds),
  };

  return [
    { type: "identify", userId, traits },
    {
      type: "group",
      userId,
      groupId: organizationId,
      traits: {
        name: organizationName,
        ...pickDefined({ company_size: signUpData?.companySize }),
        plan: "free",
        relationshipAttributes: { seat: "admin" },
      },
    },
    {
      type: "track",
      userId,
      event: "signed_up",
      properties: pickDefined({
        ...signUpData,
        primary_intent: primaryIntent?.toLowerCase(),
      }),
      // The Accept's replay uses the same id, so Customer.io drops whichever lands second.
      messageId: `signed_up:${userId}:${organizationId}`,
    },
  ];
}

/** posthog-js mints UUIDs; its cookieless placeholder and anything else are not a visitor. */
const WEBSITE_DISTINCT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The alias that joins a sign-up to the person's earlier langwatch.ai visits, or none when
 * the site sent no usable PostHog id. The server tracks sign-ups by user id, which the
 * website's anonymous id never meets unless it is aliased here.
 */
export function websiteVisitAlias({
  userId,
  signUpData,
}: Pick<NurturingSignalOf<"signed_up">, "userId" | "signUpData">): PostHogAliasInput[] {
  const alias = signUpData?.websiteDistinctId?.trim();
  if (!alias || alias === userId || !WEBSITE_DISTINCT_ID.test(alias)) return [];
  return [{ userId, alias }];
}

/**
 * Decides the PostHog organization_created event of an organization's sign-up, the first
 * point the server knows the campaign. Attribution is also set once on the person as
 * `signup_*`, so events tracked without it can be filtered by sign-up campaign.
 */
export function fireOrganizationCreated({
  userId,
  organizationId,
  signUpData,
}: Pick<
  NurturingSignalOf<"signed_up">,
  "userId" | "organizationId" | "signUpData"
>): PostHogEventInput {
  const attribution = toAttributionProperties(signUpData ?? {});

  return {
    userId,
    event: "organization_created",
    properties: {
      ...attribution,
      organization_id: organizationId,
      $groups: { organization: organizationId },
      $set_once: Object.fromEntries(
        Object.entries(attribution).map(([name, value]) => [`signup_${name}`, value]),
      ),
    },
  };
}
