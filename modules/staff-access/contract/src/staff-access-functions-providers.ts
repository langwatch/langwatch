/**
 * Provider ops functions (ADR-202): an organization's provider rows, a key's dispatch chain, which
 * organization owns a key id, and who is over a budget. Ids, settings and times; never a key.
 * Spec: modules/staff-access/specs/staff-access-functions-providers.feature
 */
import { z } from "zod";

import {
  entry,
  isoTime,
  pageInput,
  SCAN_PAGES,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";

/** How many key ids one `gateway.virtual_keys_by_id` call may name; one page answers them all. */
export const STAFF_ACCESS_VIRTUAL_KEY_IDS_MAX = 100;

/** A provider in a key's chain; every list is a page, always whole, so never a next cursor. */
const chainPage = staffAccessPageSchema(
  z.object({ modelProviderId: z.string(), provider: z.string() }).strict(),
);

export const STAFF_ACCESS_PROVIDER_FUNCTIONS = {
  "org.model_providers": entry({
    title: "Model provider rows, one per scope, with a fingerprint of each stored key",
    scope: "org",
    answers:
      "Which provider rows the organization, its teams and its projects hold, which are on, and whether two rows store the same key or a key was rotated.",
    input: z.object({ ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z
        .object({
          id: z.string(),
          provider: z.string(),
          /** Null for a row attached to no scope, which no key reaches. */
          scopeType: z.enum(["ORGANIZATION", "TEAM", "PROJECT"]).nullable(),
          scopeId: z.string().nullable(),
          enabled: z.boolean(),
          /** Lower is tried first when a key has no routing policy. */
          fallbackPriority: z.number().int().nullable(),
          createdAt: isoTime,
          updatedAt: isoTime,
          hasStoredKey: z.boolean(),
          /** A keyed hash of the secret key fields, per organization; null when unreadable. */
          keyFingerprint: z.string().nullable(),
        })
        .strict(),
    ),
  }),
  "org.gateway_key_chain": entry({
    title: "A virtual key's allowlist, routing policy and provider chain in dispatch order",
    scope: "org",
    answers:
      "Which provider row a virtual key actually uses, in which order, and why a provider it reaches is left out. Name one key, or a project for each of its keys.",
    input: z
      .object({
        virtualKeyId: z.string().min(1).max(128).optional(),
        projectId: z.string().min(1).max(128).optional(),
        ...pageInput,
      })
      .strict(),
    output: staffAccessPageSchema(
      z
        .object({
          virtualKeyId: z.string(),
          traceProjectId: z.string().nullable(),
          status: z.string(),
          purpose: z.string(),
          routingMode: z.string(),
          routingPolicyId: z.string().nullable(),
          /** Null allows every provider the key reaches. */
          providersAllowed: z.array(z.string()).nullable(),
          /** In the order the gateway tries them. */
          chain: chainPage,
          /** Reached and allowed, but the routing policy leaves them out. */
          routingExcluded: chainPage,
          /** Reached, but the allowlist leaves them out. */
          accessExcluded: chainPage,
        })
        .strict(),
    ),
  }),
  "gateway.virtual_keys_by_id": entry({
    title: "The organization that owns each virtual key id, with the key's state and scopes",
    scope: "lookup",
    answers:
      "Which organization owns a gateway key seen only by its id, and whether the key is live, revoked or disabled.",
    input: z
      .object({
        ids: z.array(z.string().min(1).max(128)).min(1).max(STAFF_ACCESS_VIRTUAL_KEY_IDS_MAX),
      })
      .strict(),
    output: staffAccessPageSchema(
      z
        .object({
          virtualKeyId: z.string(),
          /** False when no key has this id; every other field is then null or empty. */
          found: z.boolean(),
          organizationId: z.string().nullable(),
          organizationSlug: z.string().nullable(),
          organizationName: z.string().nullable(),
          organizationCreatedAt: isoTime.nullable(),
          name: z.string().nullable(),
          status: z.string().nullable(),
          purpose: z.string().nullable(),
          createdAt: isoTime.nullable(),
          revokedAt: isoTime.nullable(),
          disabledAt: isoTime.nullable(),
          principalUserId: z.string().nullable(),
          traceProjectId: z.string().nullable(),
          /** Where the key is reachable from, as `TYPE:id`, such as `PROJECT:project_1`. */
          scopes: z.array(z.string()),
        })
        .strict(),
    ),
  }),
  "orgs.over_blocking_budget": entry({
    title: "Organizations with an organization, team or project budget that blocks and is spent",
    scope: "platform",
    answers:
      "Which organizations have online evaluations or keys a spent budget stops, as ids alone. " +
      SCAN_PAGES,
    input: z.object({ ...pageInput }).strict(),
    output: staffAccessPageSchema(z.object({ organizationId: z.string() }).strict()),
  }),
  "gateway.guardrail_direction_differences": entry({
    title: "Gateway keys whose saved guardrail direction differs from the guardrail's own",
    scope: "platform",
    answers:
      "How many active keys have a guardrail of their trace project, and how many of them save " +
      "one only under a direction that is not the guardrail's own. Counted apart: the same for " +
      "inactive keys, disabled or expired, which are off now but can be switched on again or " +
      "extended. Revoked keys never count. " +
      "The counts cover every organization on each page; the list names those with a key that " +
      "differs, most active ones first, then most inactive ones. Counts settings: never a key, " +
      "a guardrail or a name; orgs.find answers an id's organization.",
    input: z.object({ ...pageInput }).strict(),
    output: z
      .object({
        keysWithGuardrail: z.number().int(),
        keysThatDiffer: z.number().int(),
        inactiveKeysThatDiffer: z.number().int(),
        organizations: staffAccessPageSchema(
          z
            .object({
              organizationId: z.string(),
              /** Null when the organization no longer exists. */
              paid: z.boolean().nullable(),
              keysThatDiffer: z.number().int(),
              inactiveKeysThatDiffer: z.number().int(),
            })
            .strict(),
        ),
      })
      .strict(),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
