/**
 * The ops functions (ADR-202, amendment 2026-11-25): named investigation reads a staff session
 * calls. Outputs carry ids, counts, states, codes and times only; every list is a page.
 * Spec: modules/staff-access/specs/staff-access-functions.feature
 */
import { z } from "zod";

import {
  countsByCode,
  entry,
  isoTime,
  pageInput,
  rangeInput,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";
import { STAFF_ACCESS_ACTIVITY_FUNCTIONS } from "./staff-access-functions-activity.ts";
import { STAFF_ACCESS_BILLING_FUNCTIONS } from "./staff-access-functions-billing.ts";
import { STAFF_ACCESS_DIGEST_FUNCTIONS } from "./staff-access-functions-digest.ts";
import {
  STAFF_ACCESS_EXPERIMENT_FUNCTIONS,
  STAFF_ACCESS_EXPERIMENT_WRITE_FUNCTIONS,
} from "./staff-access-functions-experiments.ts";
import { STAFF_ACCESS_LANGY_FUNCTIONS } from "./staff-access-functions-langy.ts";
import { STAFF_ACCESS_LOG_FUNCTIONS } from "./staff-access-functions-logs.ts";
import { STAFF_ACCESS_OBSERVABILITY_FUNCTIONS } from "./staff-access-functions-observability.ts";
import { STAFF_ACCESS_ONLINE_EVALUATION_MOVE_FUNCTIONS } from "./staff-access-functions-online-evaluations-move.ts";
import { STAFF_ACCESS_ONLINE_EVALUATION_FUNCTIONS } from "./staff-access-functions-online-evaluations.ts";
import { STAFF_ACCESS_PEOPLE_FUNCTIONS } from "./staff-access-functions-people.ts";
import { STAFF_ACCESS_PLATFORM_FUNCTIONS } from "./staff-access-functions-platform.ts";
import { STAFF_ACCESS_PROVIDER_FUNCTIONS } from "./staff-access-functions-providers.ts";
import {
  STAFF_ACCESS_STORED_ERROR_FUNCTIONS,
  STAFF_ACCESS_STORED_ERROR_LIMITS,
} from "./staff-access-functions-stored-errors.ts";
import {
  STAFF_ACCESS_STORED_RETENTION_FUNCTIONS,
  STAFF_ACCESS_STORED_RETENTION_LIMITS,
} from "./staff-access-functions-stored-retention.ts";
import { STAFF_ACCESS_TELEMETRY_FUNCTIONS } from "./staff-access-functions-telemetry.ts";
import {
  STAFF_ACCESS_ERASURE_FUNCTIONS,
  STAFF_ACCESS_TRACE_FUNCTIONS,
} from "./staff-access-functions-traces.ts";

export {
  STAFF_ACCESS_LOG_FUNCTIONS,
  STAFF_ACCESS_OBSERVABILITY_FUNCTIONS,
  STAFF_ACCESS_ONLINE_EVALUATION_FUNCTIONS,
  STAFF_ACCESS_TRACE_FUNCTIONS,
  STAFF_ACCESS_TELEMETRY_FUNCTIONS,
  STAFF_ACCESS_LANGY_FUNCTIONS,
  STAFF_ACCESS_PEOPLE_FUNCTIONS,
  STAFF_ACCESS_ACTIVITY_FUNCTIONS,
  STAFF_ACCESS_PLATFORM_FUNCTIONS,
  STAFF_ACCESS_BILLING_FUNCTIONS,
  STAFF_ACCESS_DIGEST_FUNCTIONS,
  STAFF_ACCESS_EXPERIMENT_FUNCTIONS,
  STAFF_ACCESS_EXPERIMENT_WRITE_FUNCTIONS,
  STAFF_ACCESS_ERASURE_FUNCTIONS,
  STAFF_ACCESS_PROVIDER_FUNCTIONS,
  STAFF_ACCESS_ONLINE_EVALUATION_MOVE_FUNCTIONS,
  STAFF_ACCESS_STORED_ERROR_FUNCTIONS,
  STAFF_ACCESS_STORED_ERROR_LIMITS,
  STAFF_ACCESS_STORED_RETENTION_FUNCTIONS,
  STAFF_ACCESS_STORED_RETENTION_LIMITS,
};
export { STORED_CONTENT_NOT_COUNTED } from "./staff-access-functions-platform.ts";
export { STAFF_ACCESS_EXPERIMENT_LIMITS } from "./staff-access-functions-experiments.ts";
export { STAFF_ACCESS_TRACE_LIMITS } from "./staff-access-functions-traces.ts";
export {
  STAFF_ACCESS_LOG_LIMITS,
  STAFF_ACCESS_PROJECT_LOG_MESSAGE_IDS,
  staffAccessLogFieldsOf,
  type StaffAccessLogField,
} from "./staff-access-functions-logs.ts";
export {
  STAFF_ACCESS_LOG_LEVELS,
  STAFF_ACCESS_LOG_MESSAGES,
  STAFF_ACCESS_LOG_SERVICES,
  STAFF_ACCESS_LOG_UNSET,
  staffAccessLogMessageOf,
  type StaffAccessLogMessageId,
  type StaffAccessLogService,
} from "./staff-access-log-messages.ts";
export { STAFF_ACCESS_ONLINE_EVALUATION_LIST_MAX } from "./staff-access-functions-online-evaluations.ts";
export {
  STAFF_ACCESS_METRIC_LABEL,
  STAFF_ACCESS_METRICS,
  STAFF_ACCESS_OBSERVABILITY_LIMITS,
  isStaffAccessCounter,
  type StaffAccessMetric,
  type StaffAccessMetricLabel,
  type StaffAccessMetricName,
  type StaffAccessMetricNameOf,
} from "./staff-access-functions-observability.ts";
export {
  STAFF_ACCESS_FUNCTION_LIMITS,
  staffAccessFunctionScopeSchema,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
  type StaffAccessFunctionScope,
  type StaffAccessPageSchema,
} from "./staff-access-function-shapes.ts";

const topicCount = z.number().int();
const topicLabelCounts = {
  /** Conversations whose label names a stored topic (and subtopic, when it has one). */
  resolved: topicCount,
  /** Conversations whose label names a topic or subtopic no longer stored. */
  dangling: topicCount,
  /** Conversations a repair could not place, marked with an empty label so runs skip them. */
  empty: topicCount,
  unlabelled: topicCount,
};

/** The topic ops function; ids and counts, never a topic name (ADR-202). */
export const STAFF_ACCESS_TOPIC_FUNCTIONS = {
  "org.topic_health": entry({
    title: "Stored topics and how recent conversations' topic labels resolve, per project",
    scope: "org",
    answers:
      "Whether topic clustering is healthy: how many topics each project stores, how many " +
      "conversations of the last 49 days carry a label that resolves, dangles or was marked " +
      "unassignable, and how the last clustering run ended.",
    input: z
      .object({
        /** Also answer the labels per UTC week, Monday first. */
        weekly: z.boolean().optional(),
        ...pageInput,
      })
      .strict(),
    output: staffAccessPageSchema(
      z
        .object({
          projectId: z.string(),
          topics: topicCount,
          subtopics: topicCount,
          /** The 49-day window the labels were counted over. */
          windowStart: isoTime,
          windowEnd: isoTime,
          ...topicLabelCounts,
          /** Null unless `weekly` was asked. */
          weeks: staffAccessPageSchema(
            z.object({ weekStart: isoTime, ...topicLabelCounts }).strict(),
          ).nullable(),
          lastRunAt: isoTime.nullable(),
          lastRunOutcome: z.string().nullable(),
          lastRunMode: z.string().nullable(),
          lastRunErrorCode: z.string().nullable(),
          runInProgress: z.boolean(),
        })
        .strict(),
    ),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;

// The privacy ops functions (ADR-202): which texts of each project reach the PII redaction
// model, and the write that sets it on one Strict rule (`org:support` only).
// Spec: modules/staff-access/specs/staff-access-functions-privacy.feature
// Data privacy's own words, spelled here so the router's type graph stays off its contract.
const contentCategorySchema = z.enum(["input", "output", "system", "tools"]);
const scopeTierSchema = z.enum(["ORGANIZATION", "DEPARTMENT", "TEAM", "PROJECT"]);
const piiLevelSchema = z.enum(["disabled", "essential", "strict", "custom"]);
const projectIdInput = z.string().min(1).max(200);
const namedPatternSchema = z.enum([
  "sign_off",
  "mail_header",
  "greeting",
  "contact_person",
  "initials",
  "full_name",
]);
/** Its patterns are checked by data privacy, which names the one it refuses. */
const readAroundSchema = z
  .object({
    mode: z.enum(["redact", "count"]),
    patterns: z
      .array(
        z.union([
          z.object({ named: namedPatternSchema }).strict(),
          z
            .object({
              label: z.string().max(40).optional(),
              pattern: z.string().min(1).max(1_000),
              ignoreCase: z.boolean().optional(),
              unit: z.enum(["characters", "lines"]),
              before: z.number().int().min(0),
              after: z.number().int().min(0),
            })
            .strict(),
        ]),
      )
      .min(1)
      .max(20),
  })
  .strict();
const nanoUsd = z.number().int().nonnegative();

const piiModelScopeRow = z
  .object({
    projectId: z.string(),
    level: piiLevelSchema,
    /** JSON keys whose values alone reach the model; empty sends every text whole. */
    fields: z.array(z.string()),
    skipCategories: z.array(contentCategorySchema),
    /** The patterns the model reads around; absent when it reads whole texts. */
    readAround: readAroundSchema.optional(),
    /** The tier whose rule sets the level; null when the platform default applies. */
    setAt: scopeTierSchema.nullable(),
    /** Whether that rule is the tier's personal-projects-only rule. */
    personalOnly: z.boolean(),
  })
  .strict();

export const STAFF_ACCESS_PRIVACY_FUNCTIONS = {
  "privacy.pii_model_scope": entry({
    title:
      "Each project's PII level, model fields, skipped categories and patterns, and their rule",
    scope: "org",
    answers:
      "Which texts of each project the PII redaction model reads under Strict, and whether the " +
      "project, its team or the organization holds the rule, before a scope is set on it.",
    input: z.object({ projectId: projectIdInput.optional(), ...pageInput }).strict(),
    output: staffAccessPageSchema(piiModelScopeRow),
  }),
  "privacy.set_pii_model_scope": entry({
    title:
      "Set the PII model fields, skipped categories and patterns on one rule (changes settings)",
    scope: "org",
    writes: true,
    answers:
      "Cuts what a project's Strict pass sends to the PII redaction model: writes the JSON keys " +
      "whose values alone reach it, and the content categories it never reads, on the project's " +
      "own rule, its team's or its organization's (pass personalOnly when the read named a " +
      "personal-only rule). The rule must already be at the Strict or " +
      "Custom level; its other settings are kept. Empty lists send every text whole again. " +
      "readAround makes the model read only the text around the patterns given (Strict only): " +
      "count measures and changes nothing, redact applies it and leaves the rule-based analysis. " +
      "Left out it stays as it is, null takes it away.",
    input: z
      .object({
        projectId: projectIdInput,
        /** The rule written, relative to the project. */
        scopeType: z.enum(["PROJECT", "TEAM", "ORGANIZATION"]),
        /** The tier's personal-projects-only rule, when the read named it; false by default. */
        personalOnly: z.boolean().optional(),
        fields: z.array(z.string().trim().min(1).max(128)).max(100),
        skipCategories: z.array(contentCategorySchema).max(4),
        readAround: readAroundSchema.nullable().optional(),
      })
      .strict(),
    output: piiModelScopeRow,
  }),
  "privacy.pii_read_around_estimates": entry({
    title: "What reading around a project's patterns would have read and cost, per UTC day",
    scope: "org",
    answers:
      "Whether a project's patterns are worth switching on: the characters around the matches of " +
      "each of the last days (30 at most), our expected cost and the customer's price, in " +
      "nano-USD. Counted while the rule is in count mode; a day without traces is left out.",
    input: z
      .object({ projectId: projectIdInput, days: z.number().int().min(1).max(30), ...pageInput })
      .strict(),
    output: staffAccessPageSchema(
      z
        .object({
          day: z.string(),
          wholeCharacters: z.number(),
          windows: z.number(),
          characters: z.number(),
          distinctCharacters: z.number(),
          unsearchedCharacters: z.number(),
          ourCostLowNanoUsd: nanoUsd,
          ourCostHighNanoUsd: nanoUsd,
          customerPriceNanoUsd: nanoUsd,
        })
        .strict(),
    ),
  }),
  "privacy.set_pii_model_kept_free": entry({
    title: "Keep the organization's PII model free whatever its admins change (changes settings)",
    scope: "org",
    writes: true,
    answers:
      "Marks the organization so LangWatch keeps paying its PII redaction model when an admin " +
      "changes PII settings: no question and no price. The monthly cap still applies. The mark " +
      "needs the free list, so the answer says whether the organization is on it. False takes " +
      "the mark away.",
    input: z.object({ keptFree: z.boolean() }).strict(),
    output: z.object({ keptFree: z.boolean(), onFreeList: z.boolean() }).strict(),
  }),
  "privacy.set_pii_check_terms": entry({
    title:
      "Set who pays for the organization's PII checks, and their monthly maximum " +
      "(can start billing it)",
    scope: "org",
    writes: true,
    answers:
      "Sets the monthly maximum of the organization's PII evaluators, guardrails and /v1/pii at " +
      "list price; at the maximum they all pause until the 1st (UTC) and guardrails pass texts " +
      "unchecked. kept_free: LangWatch pays up to the amount. charged: the organization pays " +
      "from now, set by LangWatch without an admin's yes and never for earlier checks; the " +
      "amount is optional (100 USD), and it is refused on the free plan or when neither the " +
      "bill nor credits can be charged. maximum: the amount alone, whoever pays. none: back to " +
      "100 USD, and a charge set here ends, which gives back the prepaid credits it used; one " +
      "an admin accepted stays. Each replaces the one before. Traces have no part in it, but free checks count towards the 30 USD a month " +
      "LangWatch pays for the PII model of an organization on the free list, traces included.",
    input: z
      .object({
        kind: z.enum(["kept_free", "charged", "maximum", "none"]),
        /** Named for kept_free and maximum, optional for charged, left out for none. */
        monthlyMaximumUsd: z.number().min(0.01).max(1_000_000).optional(),
      })
      .strict()
      .refine(
        ({ kind, monthlyMaximumUsd }) =>
          kind === "charged" || (kind === "none") === (monthlyMaximumUsd === undefined),
        {
          message:
            "monthlyMaximumUsd is needed for kept_free and maximum, optional for charged, " +
            "and left out for none",
        },
      ),
    output: z
      .object({
        terms: z.enum(["not_accepted", "charged", "kept_free", "licensed"]),
        /** Which came first, while charged: an admin's yes for checks or for all, or staff. */
        chargedBy: z.enum(["checks_price", "organization_price", "staff"]).nullable(),
        chargedSince: isoTime.nullable(),
        monthlyMaximumNanoUsd: nanoUsd.nullable(),
        usedNanoUsd: nanoUsd.nullable(),
        pausedUntil: isoTime.nullable(),
      })
      .strict(),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;

/** What staff set on one organization's Instant Evals budget. */
export const STAFF_ACCESS_INSTANT_EVAL_FUNCTIONS = {
  "instant_eval.set_monthly_maximum": entry({
    title: "Set what an organization without usage billing may use of Instant Evals in a month",
    scope: "org",
    writes: true,
    answers:
      "Replaces the 1 USD the organization has in total with a fixed maximum per UTC month, for " +
      "runs, judged queries, online evaluations and guardrails together. API calls to LangWatch " +
      "models count too, except calls paid from prepaid credits or a monthly bill. At the " +
      "maximum they are refused until the 1st. Nothing is billed for it. Leave the amount out to " +
      "bring the 1 USD in total back. An organization billed by usage stays without a maximum: " +
      "isApplied is then false.",
    input: z.object({ monthlyMaximumUsd: z.number().min(0.01).max(10_000).optional() }).strict(),
    output: z
      .object({
        monthlyMaximumUsd: z.number().nullable(),
        isApplied: z.boolean(),
        /** This UTC month's use under a maximum, all use so far without one. */
        usedNanoUsd: nanoUsd,
      })
      .strict(),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;

const STAFF_ACCESS_CORE_FUNCTIONS = {
  "orgs.find": entry({
    title: "Find organizations by name, slug or id",
    scope: "lookup",
    answers: "Which organization a name, slug or id points at, so a session can be asked for it.",
    input: z.object({ query: z.string().trim().min(1).max(200), ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z.object({ id: z.string(), slug: z.string(), name: z.string(), createdAt: isoTime }).strict(),
    ),
  }),
  "user.sign_in": entry({
    title: "One account's sign-in state, by exact email",
    scope: "lookup",
    personal: true,
    answers: "Whether a person who cannot sign in has an account, how they sign in, and if locked.",
    input: z.object({ email: z.email().max(320) }).strict(),
    output: z
      .object({
        exists: z.boolean(),
        userId: z.string().nullable(),
        createdAt: isoTime.nullable(),
        lastSignInAt: isoTime.nullable(),
        methods: z.array(z.string()),
        passkeys: z.number().int(),
        twoStepEnabled: z.boolean(),
        locked: z.boolean(),
        deactivated: z.boolean(),
      })
      .strict(),
  }),
  "org.snapshot": entry({
    title: "Plan, member and project counts, creation and flags",
    scope: "org",
    answers: "What the organization is set up with before reading anything further.",
    input: z.object({}).strict(),
    output: z
      .object({
        organizationId: z.string(),
        createdAt: isoTime,
        plan: z.string(),
        membersCount: z.number().int(),
        pendingInvitesCount: z.number().int(),
        teamsCount: z.number().int(),
        projectIds: z.array(z.string()),
        flagsOn: z.array(z.string()),
      })
      .strict(),
  }),
  "org.ingestion_health": entry({
    title: "Traces per project over a range, last trace time, plan-limit refusals",
    scope: "org",
    answers:
      "Whether traces are arriving, since when they stopped, and if the plan limit refused them.",
    input: z.object({ ...rangeInput, ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z
        .object({
          projectId: z.string(),
          traces: z.number().int(),
          lastTraceAt: isoTime.nullable(),
          planLimitRefusals: z.number().int(),
        })
        .strict(),
    ),
  }),
  "org.trace_presence": entry({
    title: "Whether one trace id is stored in one project",
    scope: "org",
    answers: "Whether a trace a customer cannot find was stored, and when it arrived.",
    input: z
      .object({ projectId: z.string().min(1).max(200), traceId: z.string().min(1).max(200) })
      .strict(),
    output: z
      .object({
        projectId: z.string(),
        traceId: z.string(),
        stored: z.boolean(),
        firstSeenAt: isoTime.nullable(),
        lastSeenAt: isoTime.nullable(),
        spanCount: z.number().int(),
      })
      .strict(),
  }),
  "org.evaluator_errors": entry({
    title: "Online evaluator runs and failures by error code, who created it, and if it paused",
    scope: "org",
    answers: "Which online evaluator fails, how often, with which codes, and whether it paused.",
    input: z.object({ ...rangeInput, ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z
        .object({
          projectId: z.string(),
          evaluatorId: z.string(),
          evaluatorType: z.string(),
          runs: z.number().int(),
          errors: z.number().int(),
          skipped: z.number().int(),
          errorsByCode: countsByCode,
          lastErrorAt: isoTime.nullable(),
          createdByUserId: z.string().nullable(),
          disabledAt: isoTime.nullable(),
          /**
           * `error_rate` when it paused itself over failed runs, `query_refused` when the privacy
           * settings hide what its query reads, `manual` when someone turned it off.
           */
          disabledReasonCode: z.enum(["error_rate", "query_refused", "manual"]).nullable(),
        })
        .strict(),
    ),
  }),
  "org.usage_limits": entry({
    title: "Plan limits beside what the organization used",
    scope: "org",
    answers: "Whether the organization hit a plan limit, and which one.",
    input: z.object({ ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z
        .object({
          plan: z.string(),
          limit: z.string(),
          cap: z.number().nullable(),
          used: z.number().nullable(),
        })
        .strict(),
    ),
  }),
  "org.api_keys": entry({
    title: "API keys by id, kind, scope and use times",
    scope: "org",
    answers: "Which keys exist and still call, when one expired or was revoked.",
    input: z.object({ ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z
        .object({
          id: z.string(),
          kind: z.string(),
          projectId: z.string().nullable(),
          createdAt: isoTime,
          lastUsedAt: isoTime.nullable(),
          expiresAt: isoTime.nullable(),
          revokedAt: isoTime.nullable(),
          permissions: z.array(z.string()),
        })
        .strict(),
    ),
  }),
  "queues.tenant": entry({
    title: "The organization's queue groups: pending, blocked, parked, dead-lettered",
    scope: "org",
    answers: "Whether the organization's jobs are stuck, and in which queue.",
    input: z.object({ ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z
        .object({
          queue: z.string(),
          pendingGroups: z.number().int(),
          blockedGroups: z.number().int(),
          activeGroups: z.number().int(),
          parkedGroups: z.number().int(),
          dlqGroups: z.number().int(),
          pendingJobs: z.number().int(),
          oldestPendingAt: isoTime.nullable(),
        })
        .strict(),
    ),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;

export const STAFF_ACCESS_FUNCTIONS = {
  ...STAFF_ACCESS_CORE_FUNCTIONS,
  ...STAFF_ACCESS_TELEMETRY_FUNCTIONS,
  ...STAFF_ACCESS_TRACE_FUNCTIONS,
  ...STAFF_ACCESS_LANGY_FUNCTIONS,
  ...STAFF_ACCESS_PEOPLE_FUNCTIONS,
  ...STAFF_ACCESS_ACTIVITY_FUNCTIONS,
  ...STAFF_ACCESS_PLATFORM_FUNCTIONS,
  ...STAFF_ACCESS_OBSERVABILITY_FUNCTIONS,
  ...STAFF_ACCESS_LOG_FUNCTIONS,
  ...STAFF_ACCESS_BILLING_FUNCTIONS,
  ...STAFF_ACCESS_EXPERIMENT_FUNCTIONS,
  ...STAFF_ACCESS_EXPERIMENT_WRITE_FUNCTIONS,
  ...STAFF_ACCESS_ERASURE_FUNCTIONS,
  ...STAFF_ACCESS_PROVIDER_FUNCTIONS,
  ...STAFF_ACCESS_TOPIC_FUNCTIONS,
  ...STAFF_ACCESS_ONLINE_EVALUATION_FUNCTIONS,
  ...STAFF_ACCESS_DIGEST_FUNCTIONS,
  ...STAFF_ACCESS_PRIVACY_FUNCTIONS,
  ...STAFF_ACCESS_INSTANT_EVAL_FUNCTIONS,
  ...STAFF_ACCESS_ONLINE_EVALUATION_MOVE_FUNCTIONS,
  ...STAFF_ACCESS_STORED_ERROR_FUNCTIONS,
  ...STAFF_ACCESS_STORED_RETENTION_FUNCTIONS,
} as const satisfies Record<string, StaffAccessFunctionEntry>;

export type StaffAccessFunctionName = keyof typeof STAFF_ACCESS_FUNCTIONS;
export type StaffAccessFunctionInput<Name extends StaffAccessFunctionName> = z.infer<
  (typeof STAFF_ACCESS_FUNCTIONS)[Name]["input"]
>;
export type StaffAccessFunctionOutput<Name extends StaffAccessFunctionName> = z.infer<
  (typeof STAFF_ACCESS_FUNCTIONS)[Name]["output"]
>;

export const STAFF_ACCESS_FUNCTION_NAMES = Object.keys(
  STAFF_ACCESS_FUNCTIONS,
).toSorted() as StaffAccessFunctionName[];

export function isStaffAccessFunctionName(name: string): name is StaffAccessFunctionName {
  return Object.hasOwn(STAFF_ACCESS_FUNCTIONS, name);
}
