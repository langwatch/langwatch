/**
 * The agent's wire under `/api/staff-access` (ADR-202): request, status, redeem and end with
 * a requester key; the `ops:read` allowlist with an ops token. Read by the `langwatch` CLI.
 */
import {
  accountSuspensionBatchResultSchema,
  accountSuspensionUserIdsSchema,
} from "@langwatch/account-suspension-contract";
import {
  namesOrganization,
  STAFF_ACCESS_BAN_DOMAIN_SCOPE,
  STAFF_ACCESS_COPY_SCOPES,
  STAFF_ACCESS_FEATURE_FLAG_RULE_SCOPE,
  STAFF_ACCESS_LEASE_SCOPE,
  STAFF_ACCESS_PLUS_DOMAIN_SCOPE,
  STAFF_ACCESS_SUSPEND_SCOPE,
} from "@langwatch/authz-contract";
import type { Named } from "@langwatch/module";
import {
  bannedEmailDomainListSchema,
  bannedEmailDomainSchema,
  plusAddressChangeSchema,
  plusAddressDomainListSchema,
  plusAddressDomainsChangedSchema,
} from "@langwatch/organization-contract";
import { z } from "zod";

import {
  STAFF_ACCESS_FUNCTION_LIMITS,
  staffAccessFunctionScopeSchema,
  staffAccessPageSchema,
} from "./staff-access-functions.ts";
import {
  STAFF_ACCESS_FEATURE_FLAG_RULE_LIMITS,
  STAFF_ACCESS_LEASE_LIMITS,
  STAFF_ACCESS_MACHINE_MAX_LENGTH,
  STAFF_ACCESS_REASON_MAX_LENGTH,
  staffAccessRequestStatusSchema,
  staffAccessScopeSchema,
} from "./staff-access.ts";

const base64UrlSchema = z.string().regex(/^[A-Za-z0-9_-]+$/, "base64url without padding");

/**
 * One feature flag rule an approved agent writes (ADR-222): the flag, on or off, and the 1 to 50
 * organizations it applies to, each named once by id.
 */
const staffAccessFeatureFlagRuleSchemaDefinition = z
  .object({
    flagKey: z.string().trim().min(1).max(200),
    enabled: z.boolean(),
    organizationIds: z
      .array(z.string().trim().min(1).max(200))
      .min(1)
      .max(STAFF_ACCESS_FEATURE_FLAG_RULE_LIMITS.organizationsPerRequest)
      .refine((ids) => new Set(ids).size === ids.length, { message: "Each organization once." }),
  })
  .strict();
export interface StaffAccessFeatureFlagRuleSchema extends Named<
  typeof staffAccessFeatureFlagRuleSchemaDefinition
> {}
export const staffAccessFeatureFlagRuleSchema: StaffAccessFeatureFlagRuleSchema =
  staffAccessFeatureFlagRuleSchemaDefinition;
export type StaffAccessFeatureFlagRule = z.infer<typeof staffAccessFeatureFlagRuleSchema>;

const staffAccessRequestBodySchemaDefinition = z
  .object({
    scopes: z.array(staffAccessScopeSchema).min(1).max(5),
    /** The organization's id or slug; required by, and only with, an organization scope. */
    organization: z.string().trim().min(1).max(200).optional(),
    /** A copy's other organization (id or slug): where a source copies into, or a target from. */
    counterpartOrganization: z.string().trim().min(1).max(200).optional(),
    reason: z.string().trim().min(1).max(STAFF_ACCESS_REASON_MAX_LENGTH),
    /** base64url(SHA-256(verifier)): 43 characters. */
    codeChallenge: base64UrlSchema.length(43),
    codeChallengeMethod: z.literal("S256"),
    machine: z.string().trim().min(1).max(STAFF_ACCESS_MACHINE_MAX_LENGTH),
    /** The ops functions the session may call; the passkey signs this list. */
    functions: z
      .array(z.string().trim().min(1).max(64))
      .max(STAFF_ACCESS_FUNCTION_LIMITS.maxPerRequest)
      .optional(),
    /** The 1 to 25 people an `account:suspend` request names, and only it (ADR-209). */
    subjectUserIds: accountSuspensionUserIdsSchema.optional(),
    /** The 1 to 25 domains a `signup:ban-domain` request names, and only it (ADR-218). */
    bannedDomains: bannedEmailDomainListSchema.optional(),
    /** The 1 to 25 domains a `signup:allow-plus-domain` request names, and only it (ADR-221). */
    plusAddressDomains: plusAddressDomainListSchema.optional(),
    /** Which way that request changes them, `allow` or `remove`; signed with them (ADR-221). */
    plusAddressChange: plusAddressChangeSchema.optional(),
    /** How long an `ops:lease` lasts from its redeem, 60 to 480; 60 when left out (ADR-219). */
    leaseMinutes: z
      .number()
      .int()
      .min(STAFF_ACCESS_LEASE_LIMITS.minMinutes)
      .max(STAFF_ACCESS_LEASE_LIMITS.maxMinutes)
      .optional(),
    /** The flag rule a `platform:feature-flag-rule` request writes, and only it (ADR-222). */
    featureFlagRule: staffAccessFeatureFlagRuleSchemaDefinition.optional(),
  })
  .strict()
  .superRefine((body, context) => {
    if (new Set(body.scopes).size !== body.scopes.length) {
      context.addIssue({ code: "custom", path: ["scopes"], message: "Each scope once." });
    }
    const functions = body.functions ?? [];
    if (new Set(functions).size !== functions.length) {
      context.addIssue({ code: "custom", path: ["functions"], message: "Each function once." });
    }
    const metadataOnly =
      body.scopes.includes("org:metadata") &&
      !body.scopes.includes("org:content") &&
      !body.scopes.includes("org:support");
    if (metadataOnly && functions.length === 0) {
      context.addIssue({
        code: "custom",
        path: ["functions"],
        message: "org:metadata reaches the organization only through the functions it names.",
      });
    }
    const organizationScoped = namesOrganization(body.scopes);
    if (organizationScoped && body.organization === undefined) {
      context.addIssue({
        code: "custom",
        path: ["organization"],
        message: "An organization scope needs the organization's id or slug.",
      });
    }
    if (!organizationScoped && body.organization !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["organization"],
        message: "Only an organization scope names an organization.",
      });
    }
    refineCopySide({ body, context });
    refineSuspend({ body, context });
    refineBanDomain({ body, context });
    refinePlusDomain({ body, context });
    refineLease({ body, context });
    refineFeatureFlagRule({ body, context });
  });
/** A feature flag request is approved alone and names its rule, nothing else (ADR-222). */
function refineFeatureFlagRule({
  body,
  context,
}: {
  body: { scopes: string[]; featureFlagRule?: unknown; functions?: string[] };
  context: z.RefinementCtx;
}): void {
  const rule = body.scopes.includes(STAFF_ACCESS_FEATURE_FLAG_RULE_SCOPE);
  if (rule && body.scopes.length !== 1) {
    context.addIssue({
      code: "custom",
      path: ["scopes"],
      message: "A feature flag rule is approved alone.",
    });
  }
  if (rule !== (body.featureFlagRule !== undefined)) {
    context.addIssue({
      code: "custom",
      path: ["featureFlagRule"],
      message: "platform:feature-flag-rule names the rule to write, and only it names one.",
    });
  }
  if (rule && (body.functions ?? []).length > 0) {
    context.addIssue({
      code: "custom",
      path: ["functions"],
      message: "platform:feature-flag-rule calls no function.",
    });
  }
}
/** A lease is approved alone, names no target, and only it carries a length (ADR-219). */
function refineLease({
  body,
  context,
}: {
  body: {
    scopes: string[];
    leaseMinutes?: number;
    subjectUserIds?: string[];
    bannedDomains?: string[];
  };
  context: z.RefinementCtx;
}): void {
  const lease = body.scopes.includes(STAFF_ACCESS_LEASE_SCOPE);
  if (lease && body.scopes.length !== 1) {
    context.addIssue({ code: "custom", path: ["scopes"], message: "A lease is approved alone." });
  }
  if (!lease && body.leaseMinutes !== undefined) {
    context.addIssue({
      code: "custom",
      path: ["leaseMinutes"],
      message: "Only ops:lease carries a lease length.",
    });
  }
}
/** A ban-domain request is approved alone and names its domains, nothing else (ADR-218). */
function refineBanDomain({
  body,
  context,
}: {
  body: { scopes: string[]; bannedDomains?: string[]; functions?: string[] };
  context: z.RefinementCtx;
}): void {
  const ban = body.scopes.includes(STAFF_ACCESS_BAN_DOMAIN_SCOPE);
  if (ban && body.scopes.length !== 1) {
    context.addIssue({ code: "custom", path: ["scopes"], message: "A ban is approved alone." });
  }
  if (ban !== (body.bannedDomains !== undefined)) {
    context.addIssue({
      code: "custom",
      path: ["bannedDomains"],
      message: "signup:ban-domain names the domains to ban, and only it names any.",
    });
  }
  if (ban && (body.functions ?? []).length > 0) {
    context.addIssue({
      code: "custom",
      path: ["functions"],
      message: "signup:ban-domain calls no function.",
    });
  }
}
/** A plus-address request is approved alone and names its change and domains, nothing else. */
function refinePlusDomain({
  body,
  context,
}: {
  body: {
    scopes: string[];
    plusAddressDomains?: string[];
    plusAddressChange?: string;
    functions?: string[];
  };
  context: z.RefinementCtx;
}): void {
  const plus = body.scopes.includes(STAFF_ACCESS_PLUS_DOMAIN_SCOPE);
  if (plus && body.scopes.length !== 1) {
    context.addIssue({
      code: "custom",
      path: ["scopes"],
      message: "A plus-address change is approved alone.",
    });
  }
  for (const field of ["plusAddressDomains", "plusAddressChange"] as const) {
    if (plus !== (body[field] !== undefined)) {
      context.addIssue({
        code: "custom",
        path: [field],
        message: "signup:allow-plus-domain names its change and domains, and only it names any.",
      });
    }
  }
  if (plus && (body.functions ?? []).length > 0) {
    context.addIssue({
      code: "custom",
      path: ["functions"],
      message: "signup:allow-plus-domain calls no function.",
    });
  }
}
/** A suspend request is approved alone and names its people, no organization and no function. */
function refineSuspend({
  body,
  context,
}: {
  body: { scopes: string[]; subjectUserIds?: string[]; functions?: string[] };
  context: z.RefinementCtx;
}): void {
  const suspend = body.scopes.includes(STAFF_ACCESS_SUSPEND_SCOPE);
  if (suspend && body.scopes.length !== 1) {
    context.addIssue({ code: "custom", path: ["scopes"], message: "A suspend is approved alone." });
  }
  if (suspend !== (body.subjectUserIds !== undefined)) {
    context.addIssue({
      code: "custom",
      path: ["subjectUserIds"],
      message: "account:suspend names the people to suspend, and only it names any.",
    });
  }
  if (suspend && (body.functions ?? []).length > 0) {
    context.addIssue({
      code: "custom",
      path: ["functions"],
      message: "account:suspend calls no function.",
    });
  }
}
/** A copy side is approved alone, names its other organization, and only it names one. */
function refineCopySide({
  body,
  context,
}: {
  body: { scopes: string[]; organization?: string; counterpartOrganization?: string };
  context: z.RefinementCtx;
}): void {
  const copySide = body.scopes.some((scope) =>
    (STAFF_ACCESS_COPY_SCOPES as readonly string[]).includes(scope),
  );
  if (copySide && body.scopes.length !== 1) {
    context.addIssue({
      code: "custom",
      path: ["scopes"],
      message: "A copy side is approved alone.",
    });
  }
  if (copySide !== (body.counterpartOrganization !== undefined)) {
    context.addIssue({
      code: "custom",
      path: ["counterpartOrganization"],
      message: "A copy side, and only a copy side, names the other organization of the copy.",
    });
  }
  if (copySide && body.counterpartOrganization === body.organization) {
    context.addIssue({
      code: "custom",
      path: ["counterpartOrganization"],
      message: "A copy names two different organizations.",
    });
  }
}

export interface StaffAccessRequestBodySchema extends Named<
  typeof staffAccessRequestBodySchemaDefinition
> {}
export const staffAccessRequestBodySchema: StaffAccessRequestBodySchema =
  staffAccessRequestBodySchemaDefinition;
export type StaffAccessRequestBody = z.infer<typeof staffAccessRequestBodySchema>;

const staffAccessRequestCreatedSchemaDefinition = z.object({
  requestId: z.string(),
  approvalUrl: z.string(),
  expiresAt: z.string(),
});
export interface StaffAccessRequestCreatedSchema extends Named<
  typeof staffAccessRequestCreatedSchemaDefinition
> {}
export const staffAccessRequestCreatedSchema: StaffAccessRequestCreatedSchema =
  staffAccessRequestCreatedSchemaDefinition;
export type StaffAccessRequestCreated = z.infer<typeof staffAccessRequestCreatedSchema>;

const staffAccessRequestParamsSchemaDefinition = z.object({ requestId: z.string().min(1) });
export interface StaffAccessRequestParamsSchema extends Named<
  typeof staffAccessRequestParamsSchemaDefinition
> {}
export const staffAccessRequestParamsSchema: StaffAccessRequestParamsSchema =
  staffAccessRequestParamsSchemaDefinition;

const staffAccessRequestStatusAnswerSchemaDefinition = z.object({
  requestId: z.string(),
  status: staffAccessRequestStatusSchema,
  expiresAt: z.string(),
  accessExpiresAt: z.string().nullable(),
});
export interface StaffAccessRequestStatusAnswerSchema extends Named<
  typeof staffAccessRequestStatusAnswerSchemaDefinition
> {}
export const staffAccessRequestStatusAnswerSchema: StaffAccessRequestStatusAnswerSchema =
  staffAccessRequestStatusAnswerSchemaDefinition;
export type StaffAccessRequestStatusAnswer = z.infer<typeof staffAccessRequestStatusAnswerSchema>;

const staffAccessRedeemBodySchemaDefinition = z
  .object({ codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/) })
  .strict();
export interface StaffAccessRedeemBodySchema extends Named<
  typeof staffAccessRedeemBodySchemaDefinition
> {}
export const staffAccessRedeemBodySchema: StaffAccessRedeemBodySchema =
  staffAccessRedeemBodySchemaDefinition;

const staffAccessProjectSchemaDefinition = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
});

const staffAccessRedeemedSchemaDefinition = z.object({
  /** An organization key, when an organization scope was approved. */
  apiKey: z.string().optional(),
  /** An `lwsa_` token for the `ops:read` routes and the approved functions. */
  opsToken: z.string().optional(),
  organizationId: z.string().optional(),
  projects: z.array(staffAccessProjectSchemaDefinition),
  scopes: z.array(staffAccessScopeSchema),
  /** The ops functions the ops token may call. */
  functions: z.array(z.string()),
  expiresAt: z.string(),
});
export interface StaffAccessRedeemedSchema extends Named<
  typeof staffAccessRedeemedSchemaDefinition
> {}
export const staffAccessRedeemedSchema: StaffAccessRedeemedSchema =
  staffAccessRedeemedSchemaDefinition;
export type StaffAccessRedeemed = z.infer<typeof staffAccessRedeemedSchema>;

const staffAccessNoBodySchemaDefinition = z.object({}).strict();
export interface StaffAccessNoBodySchema extends Named<typeof staffAccessNoBodySchemaDefinition> {}
export const staffAccessNoBodySchema: StaffAccessNoBodySchema = staffAccessNoBodySchemaDefinition;
const staffAccessEndedSchemaDefinition = z.object({ ended: z.literal(true) });
export interface StaffAccessEndedSchema extends Named<typeof staffAccessEndedSchemaDefinition> {}
export const staffAccessEndedSchema: StaffAccessEndedSchema = staffAccessEndedSchemaDefinition;

const staffAccessOrganizationsQuerySchemaDefinition = z.object({
  query: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(STAFF_ACCESS_FUNCTION_LIMITS.maxPageSize).optional(),
  cursor: z.string().min(1).max(500).optional(),
});
export interface StaffAccessOrganizationsQuerySchema extends Named<
  typeof staffAccessOrganizationsQuerySchemaDefinition
> {}
export const staffAccessOrganizationsQuerySchema: StaffAccessOrganizationsQuerySchema =
  staffAccessOrganizationsQuerySchemaDefinition;

const staffAccessOrganizationListSchemaDefinition = staffAccessPageSchema(
  z.object({ id: z.string(), slug: z.string(), name: z.string() }).strict(),
);
export interface StaffAccessOrganizationListSchema extends Named<
  typeof staffAccessOrganizationListSchemaDefinition
> {}
export const staffAccessOrganizationListSchema: StaffAccessOrganizationListSchema =
  staffAccessOrganizationListSchemaDefinition;
export type StaffAccessOrganizationList = z.infer<typeof staffAccessOrganizationListSchema>;

/** The organization's id or slug. */
const staffAccessOrganizationParamsSchemaDefinition = z.object({
  organization: z.string().min(1).max(200),
});
export interface StaffAccessOrganizationParamsSchema extends Named<
  typeof staffAccessOrganizationParamsSchemaDefinition
> {}
export const staffAccessOrganizationParamsSchema: StaffAccessOrganizationParamsSchema =
  staffAccessOrganizationParamsSchemaDefinition;

const staffAccessUsageSchemaDefinition = z.object({
  organization: z.object({ id: z.string(), slug: z.string(), name: z.string() }),
  at: z.string(),
  codingAgentSessions: z.object({
    last7Days: z.number().int(),
    last30Days: z.number().int(),
    lastSessionAt: z.string().nullable(),
  }),
  gateway: z.object({ requests30Days: z.number().int(), spendUsd30Days: z.number() }),
  traces30Days: z.number().int(),
  apiKeys: z.array(
    z.object({ id: z.string(), kind: z.string(), lastUsedAt: z.string().nullable() }),
  ),
  /** Members holding a live browser session now: use through the UI. */
  membersSignedIn: z.number().int(),
  /** How UI and API use are told apart in the figures above. */
  classification: z.string(),
});
export interface StaffAccessUsageSchema extends Named<typeof staffAccessUsageSchemaDefinition> {}
export const staffAccessUsageSchema: StaffAccessUsageSchema = staffAccessUsageSchemaDefinition;
export type StaffAccessUsage = z.infer<typeof staffAccessUsageSchema>;

const staffAccessQueueSummarySchemaDefinition = z.object({
  queues: z.array(
    z.object({
      name: z.string(),
      displayName: z.string(),
      pendingGroupCount: z.number(),
      blockedGroupCount: z.number(),
      activeGroupCount: z.number(),
      parkedGroupCount: z.number(),
      totalPendingJobs: z.number(),
      dlqCount: z.number(),
    }),
  ),
});
export interface StaffAccessQueueSummarySchema extends Named<
  typeof staffAccessQueueSummarySchemaDefinition
> {}
export const staffAccessQueueSummarySchema: StaffAccessQueueSummarySchema =
  staffAccessQueueSummarySchemaDefinition;
export type StaffAccessQueueSummary = z.infer<typeof staffAccessQueueSummarySchema>;

/** One function as the registry listing shows it, with its input as JSON Schema. */
const staffAccessFunctionViewSchemaDefinition = z.object({
  name: z.string(),
  title: z.string(),
  scope: staffAccessFunctionScopeSchema,
  answers: z.string(),
  personal: z.boolean(),
  inputSchema: z.record(z.string(), z.unknown()),
});
export interface StaffAccessFunctionViewSchema extends Named<
  typeof staffAccessFunctionViewSchemaDefinition
> {}
export const staffAccessFunctionViewSchema: StaffAccessFunctionViewSchema =
  staffAccessFunctionViewSchemaDefinition;
export type StaffAccessFunctionView = z.infer<typeof staffAccessFunctionViewSchema>;

const staffAccessFunctionListSchemaDefinition = staffAccessPageSchema(
  staffAccessFunctionViewSchemaDefinition,
);
export interface StaffAccessFunctionListSchema extends Named<
  typeof staffAccessFunctionListSchemaDefinition
> {}
export const staffAccessFunctionListSchema: StaffAccessFunctionListSchema =
  staffAccessFunctionListSchemaDefinition;
export type StaffAccessFunctionList = z.infer<typeof staffAccessFunctionListSchema>;

const staffAccessFunctionParamsSchemaDefinition = z.object({
  functionName: z.string().min(1).max(64),
});
export interface StaffAccessFunctionParamsSchema extends Named<
  typeof staffAccessFunctionParamsSchemaDefinition
> {}
export const staffAccessFunctionParamsSchema: StaffAccessFunctionParamsSchema =
  staffAccessFunctionParamsSchemaDefinition;

/** The call's body: the input the function's own schema parses. */
const staffAccessFunctionCallBodySchemaDefinition = z
  .object({ input: z.unknown().optional() })
  .strict();
export interface StaffAccessFunctionCallBodySchema extends Named<
  typeof staffAccessFunctionCallBodySchemaDefinition
> {}
export const staffAccessFunctionCallBodySchema: StaffAccessFunctionCallBodySchema =
  staffAccessFunctionCallBodySchemaDefinition;

/** The function's output, parsed by its declared schema, and how many rows it answered. */
const staffAccessFunctionAnswerSchemaDefinition = z.object({
  name: z.string(),
  rows: z.number().int(),
  output: z.unknown(),
});
export interface StaffAccessFunctionAnswerSchema extends Named<
  typeof staffAccessFunctionAnswerSchemaDefinition
> {}
export const staffAccessFunctionAnswerSchema: StaffAccessFunctionAnswerSchema =
  staffAccessFunctionAnswerSchemaDefinition;
export type StaffAccessFunctionAnswer = z.infer<typeof staffAccessFunctionAnswerSchema>;

const staffAccessWithdrawnSchemaDefinition = z.object({ withdrawn: z.literal(true) });
export interface StaffAccessWithdrawnSchema extends Named<
  typeof staffAccessWithdrawnSchemaDefinition
> {}
export const staffAccessWithdrawnSchema: StaffAccessWithdrawnSchema =
  staffAccessWithdrawnSchemaDefinition;
/** What an organization copy copies, in the order it runs: later kinds point at earlier ones. */
export const STAFF_ACCESS_COPY_KINDS = [
  "project",
  "evaluator",
  "monitor",
  "prompt",
  "dataset",
] as const;
export const staffAccessCopyKindSchema = z.enum(STAFF_ACCESS_COPY_KINDS);
export type StaffAccessCopyKind = z.infer<typeof staffAccessCopyKindSchema>;

/**
 * An organization copy (ADR-202, module ADR-002). The bearer is the target session's ops token;
 * the source session proves itself with its own ops token here, never by id alone.
 */
const staffAccessCopyBodySchemaDefinition = z
  .object({
    sourceOpsToken: z.string().min(1).max(300),
    /** Source project ids or slugs; every live project when left out. */
    projects: z.array(z.string().trim().min(1).max(200)).min(1).max(100).optional(),
    dryRun: z.boolean().optional(),
  })
  .strict();
export interface StaffAccessCopyBodySchema extends Named<
  typeof staffAccessCopyBodySchemaDefinition
> {}
export const staffAccessCopyBodySchema: StaffAccessCopyBodySchema =
  staffAccessCopyBodySchemaDefinition;
export type StaffAccessCopyBody = z.infer<typeof staffAccessCopyBodySchema>;

export const staffAccessCopyOutcomeSchema = z.enum([
  "planned",
  "copied",
  "already_copied",
  "skipped",
  "failed",
  "stopped",
]);
export type StaffAccessCopyOutcome = z.infer<typeof staffAccessCopyOutcomeSchema>;

const staffAccessCopyItemSchemaDefinition = z.object({
  kind: staffAccessCopyKindSchema,
  name: z.string(),
  sourceId: z.string(),
  sourceProjectId: z.string(),
  outcome: staffAccessCopyOutcomeSchema,
  targetId: z.string().nullable(),
  targetProjectId: z.string().nullable(),
  /** Why an item was skipped or failed: an error code or a short plain reason. */
  reason: z.string().nullable(),
});
export type StaffAccessCopyItem = z.infer<typeof staffAccessCopyItemSchemaDefinition>;

const staffAccessCopyOrganizationSchemaDefinition = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
});

const staffAccessCopyReportSchemaDefinition = z.object({
  source: staffAccessCopyOrganizationSchemaDefinition,
  target: staffAccessCopyOrganizationSchemaDefinition,
  dryRun: z.boolean(),
  /**
   * Why the copy stopped before its last item (an approval ended, access went off, the operator
   * lost the grant); null otherwise.
   */
  stoppedBecause: z.string().nullable(),
  items: z.array(staffAccessCopyItemSchemaDefinition),
  totals: z.record(staffAccessCopyOutcomeSchema, z.number().int()),
});
export interface StaffAccessCopyReportSchema extends Named<
  typeof staffAccessCopyReportSchemaDefinition
> {}
export const staffAccessCopyReportSchema: StaffAccessCopyReportSchema =
  staffAccessCopyReportSchemaDefinition;
export type StaffAccessCopyReport = z.infer<typeof staffAccessCopyReportSchema>;

/** `POST /api/staff-access/ops/suspensions`: exactly the people the approval's passkey signed. */
const staffAccessSuspendBodySchemaDefinition = z
  .object({ userIds: accountSuspensionUserIdsSchema })
  .strict();
export interface StaffAccessSuspendBodySchema extends Named<
  typeof staffAccessSuspendBodySchemaDefinition
> {}
export const staffAccessSuspendBodySchema: StaffAccessSuspendBodySchema =
  staffAccessSuspendBodySchemaDefinition;
/** The suspension's answer on this module's wire: one outcome per person (ADR-209). */
export const staffAccessSuspendAnswerSchema = accountSuspensionBatchResultSchema;

export type StaffAccessSuspendBody = z.infer<typeof staffAccessSuspendBodySchema>;

/** `POST /api/staff-access/ops/banned-email-domains`: exactly the domains the passkey signed. */
const staffAccessBanDomainBodySchemaDefinition = z
  .object({ domains: bannedEmailDomainListSchema })
  .strict();
export interface StaffAccessBanDomainBodySchema extends Named<
  typeof staffAccessBanDomainBodySchemaDefinition
> {}
export const staffAccessBanDomainBodySchema: StaffAccessBanDomainBodySchema =
  staffAccessBanDomainBodySchemaDefinition;
export type StaffAccessBanDomainBody = z.infer<typeof staffAccessBanDomainBodySchema>;

/** The ban's answer: each domain it wrote, and each signed one already banned (ADR-218). */
const staffAccessBanDomainAnswerSchemaDefinition = z.object({
  banned: z.array(bannedEmailDomainSchema),
  /** Signed domains someone banned before this ban wrote; left as they were. */
  alreadyBanned: z.array(z.string()),
  /** Domains a lease left alone, each with why (ADR-219); always empty for a one-write ban. */
  refused: z.array(z.object({ domain: z.string(), code: z.string(), message: z.string() })),
});
export interface StaffAccessBanDomainAnswerSchema extends Named<
  typeof staffAccessBanDomainAnswerSchemaDefinition
> {}
export const staffAccessBanDomainAnswerSchema: StaffAccessBanDomainAnswerSchema =
  staffAccessBanDomainAnswerSchemaDefinition;
export type StaffAccessBanDomainAnswer = z.infer<typeof staffAccessBanDomainAnswerSchema>;

/** `POST /api/staff-access/ops/feature-flag-rules`: exactly the rule the passkey signed. */
export const staffAccessFeatureFlagRuleBodySchema: StaffAccessFeatureFlagRuleSchema =
  staffAccessFeatureFlagRuleSchemaDefinition;
export type StaffAccessFeatureFlagRuleBody = StaffAccessFeatureFlagRule;

/** The write's answer: the rule it wrote and the flag's rule count before and after (ADR-222). */
const staffAccessFeatureFlagRuleAnswerSchemaDefinition = z.object({
  flagKey: z.string(),
  enabled: z.boolean(),
  organizationIds: z.array(z.string()),
  rulesBefore: z.number().int(),
  rulesAfter: z.number().int(),
});
export interface StaffAccessFeatureFlagRuleAnswerSchema extends Named<
  typeof staffAccessFeatureFlagRuleAnswerSchemaDefinition
> {}
export const staffAccessFeatureFlagRuleAnswerSchema: StaffAccessFeatureFlagRuleAnswerSchema =
  staffAccessFeatureFlagRuleAnswerSchemaDefinition;
export type StaffAccessFeatureFlagRuleAnswer = z.infer<
  typeof staffAccessFeatureFlagRuleAnswerSchema
>;

/** `POST` or `DELETE /api/staff-access/ops/plus-address-domains`: exactly the signed domains. */
const staffAccessPlusDomainBodySchemaDefinition = z
  .object({ domains: plusAddressDomainListSchema })
  .strict();
export interface StaffAccessPlusDomainBodySchema extends Named<
  typeof staffAccessPlusDomainBodySchemaDefinition
> {}
export const staffAccessPlusDomainBodySchema: StaffAccessPlusDomainBodySchema =
  staffAccessPlusDomainBodySchemaDefinition;
export type StaffAccessPlusDomainBody = z.infer<typeof staffAccessPlusDomainBodySchema>;
/** The change's answer on this module's wire: the domains it changed and those already so. */
export const staffAccessPlusDomainAnswerSchema = plusAddressDomainsChangedSchema;
