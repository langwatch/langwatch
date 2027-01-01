/**
 * Provider ops functions (ADR-202): an organization's provider rows, a key's dispatch chain, which
 * organization owns a key id, who is over a budget, and how rows are connected. Never a key.
 * Specs: modules/staff-access/specs/staff-access-functions-{providers,connections}.feature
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

const connectedRow = {
  modelProviderId: z.string(),
  enabled: z.boolean(),
  /** False when the row's settings cannot be decrypted; what it saves is then null. */
  readable: z.boolean(),
};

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
  "orgs.model_provider_connections": entry({
    title: "How each organization's Azure OpenAI and Vertex AI provider rows are connected",
    scope: "platform",
    answers:
      "Which organizations connect Azure OpenAI directly, through a gateway of their own or with " +
      "both saved, whether an active virtual key uses that row, and which Google Cloud region " +
      "their Vertex AI rows save. Only what a row itself saves counts, never this deployment's " +
      "own settings. Also whether a gateway policy of the organization has a deny rule on " +
      "models, and whether an Azure row maps a model to a deployment with another name; give " +
      "modelDenyRuleSet or deploymentNameDiffers to list only the organizations that answer so. " +
      "Yes, no and region names only: never an address, key, header, project, service account, " +
      "rule or deployment name. An organization with neither provider is left out. " +
      SCAN_PAGES,
    input: z
      .object({
        /** Only organizations that answer this for the field of the same name. */
        modelDenyRuleSet: z.boolean().optional(),
        /** Only organizations where an Azure row answers true, or with false where none does. */
        deploymentNameDiffers: z.boolean().optional(),
        ...pageInput,
      })
      .strict(),
    output: staffAccessPageSchema(
      z
        .object({
          organizationId: z.string(),
          /** Null, as are plan and paid, when the organization no longer exists. */
          slug: z.string().nullable(),
          plan: z.string().nullable(),
          paid: z.boolean().nullable(),
          /** A gateway policy of the organization has a deny rule on models. */
          modelDenyRuleSet: z.boolean(),
          /** Every Azure row of the organization on one page, oldest first. */
          azure: staffAccessPageSchema(
            z
              .object({
                ...connectedRow,
                /** The address of an Azure OpenAI resource is saved. */
                directEndpointSet: z.boolean().nullable(),
                /** The address of a gateway of the customer's own is saved. */
                ownGatewaySet: z.boolean().nullable(),
                /** The row maps a model to a deployment with another name. */
                deploymentNameDiffers: z.boolean(),
                /** Null when no key checked uses it and not every key could be checked. */
                usedByActiveKey: z.boolean().nullable(),
              })
              .strict(),
          ),
          /** Every Vertex AI row of the organization on one page, oldest first. */
          vertex: staffAccessPageSchema(
            z
              .object({
                ...connectedRow,
                /** "invalid" when what is saved is no region name; null when nothing is saved. */
                region: z.string().nullable(),
              })
              .strict(),
          ),
        })
        .strict(),
    ),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
