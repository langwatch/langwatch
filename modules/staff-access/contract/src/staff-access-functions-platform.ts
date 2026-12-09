/**
 * The platform ops functions (ADR-202): releases, upgrade failures, evaluator use, PII redaction
 * fallbacks, public bug report screening, an org's retention and the banned sign-up domains.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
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

/**
 * The PII redaction model's confirmed ledger rows: one per batch it answered or held, every use.
 * Failed calls write none, so their Lambda time is missing from `estimatedCostUsd`.
 */
const piiLedgerFigures = z
  .object({
    batches: z.number().int(),
    /** How many strings the batches carried; never the strings themselves. */
    strings: z.number().int(),
    characters: z.number().int(),
    /** Characters recorded at price zero: the free list, a free-listed plan or self-hosted. */
    freeCharacters: z.number().int(),
    /** What the customer is priced: 0.00005 USD per 100 characters (PII Redaction 1). */
    priceUsd: z.number(),
    /** Our model cost: each call's Lambda duration at 7 GB plus the request fee, list prices. */
    estimatedCostUsd: z.number(),
  })
  .strict();

/** Batches routed to the model as data-privacy tallies them, of one use. */
const piiTalliedFigures = z
  .object({
    batches: z.number().int(),
    /** How many strings the batches carried; never the strings themselves. */
    strings: z.number().int(),
    characters: z.number().int(),
    /** Planned model calls: 1 per batch sent whole, one per piece call of a split one. */
    calls: z.number().int(),
    /** Strings answered from an earlier answer and not sent. */
    heldStrings: z.number().int(),
    /** Split piece calls answered from earlier answers and not sent. */
    heldCalls: z.number().int(),
    /** Batches whose texts held more than 8,000 characters together. */
    oversizedBatches: z.number().int(),
    /** Batches per outcome: ok, held, or the fallback or failure reason. */
    batchesByOutcome: countsByCode,
    /** Strict batches that went to Presidio instead; an evaluator check never does. */
    presidioBatches: z.number().int(),
    presidioCharacters: z.number().int(),
  })
  .strict();

export const STAFF_ACCESS_PLATFORM_FUNCTIONS = {
  "releases.state": entry({
    title: "The release each service runs, the upgrade steps not finished and allowlisted settings",
    scope: "platform",
    answers:
      "Whether a change is live, which upgrade steps are not finished, which release each role serves, and a few non-secret ids.",
    input: z.object({ ...pageInput }).strict(),
    output: z
      .object({
        installedRelease: z.string().nullable(),
        imageRelease: z.string().nullable(),
        imageCommit: z.string().nullable(),
        upgradeState: z.string(),
        stepsByStatus: countsByCode,
        unfinishedSteps: staffAccessPageSchema(
          z
            .object({
              stepId: z.string(),
              mode: z.string(),
              state: z.string(),
              attempt: z.number().int(),
              /** Serving processes of an older image the step waits on. */
              waitingOnProcesses: z.number().int(),
              startedAt: isoTime.nullable(),
              updatedAt: isoTime.nullable(),
            })
            .strict(),
        ),
        failedTargets: z.number().int(),
        lastRunOutcome: z.string().nullable(),
        lastRunFinishedAt: isoTime.nullable(),
        services: staffAccessPageSchema(
          z
            .object({
              role: z.string(),
              release: z.string().nullable(),
              imageTag: z.string(),
              processes: z.number().int(),
              since: isoTime,
              lastSeenAt: isoTime,
            })
            .strict(),
        ),
        settings: staffAccessPageSchema(
          z.object({ key: z.string(), set: z.boolean(), value: z.string().nullable() }).strict(),
        ),
      })
      .strict(),
  }),
  "upgrade.step_failures": entry({
    title: "Failed upgrade steps and the tenants a step parked",
    scope: "platform",
    answers: "Which upgrade step keeps failing, with which error code, and on which tenants.",
    input: z
      .object({
        stepId: z
          .string()
          .min(1)
          .max(200)
          .regex(/^[A-Za-z0-9:_./-]+$/)
          .optional(),
        ...pageInput,
      })
      .strict(),
    output: staffAccessPageSchema(
      z
        .object({
          stepId: z.string(),
          mode: z.string(),
          state: z.string(),
          attempt: z.number().int(),
          errorCode: z.string().nullable(),
          failedTenants: z.number().int(),
          /** At most 20; `failedTenants` is the full count. */
          tenantIds: z.array(z.string()),
          lastAttemptAt: isoTime.nullable(),
          /** False when the scan stopped at 10,000 parked tenants: counts are floors. */
          tenantScanComplete: z.boolean(),
        })
        .strict(),
    ),
  }),
  "org.retention": entry({
    title: "Retention days and traces per month for each project",
    scope: "org",
    answers: "Whether traces a customer misses aged out under retention, or never arrived.",
    input: z.object({ ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z
        .object({
          projectId: z.string(),
          tracesRetentionDays: z.number().int(),
          scenariosRetentionDays: z.number().int(),
          experimentsRetentionDays: z.number().int(),
          /** Traces per UTC month (`YYYY-MM`) over the last 12 months, this one included. */
          tracesByMonth: countsByCode,
          oldestMonthWithTraces: z.string().nullable(),
          pendingRetentionRewrites: z.number().int(),
        })
        .strict(),
    ),
  }),
  "evaluators.platform_usage": entry({
    title: "Evaluator runs and failures per evaluator type across the platform",
    scope: "platform",
    answers: "Which evaluators customers run, and which types fail with which codes.",
    input: z.object({ ...rangeInput, ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z
        .object({
          evaluatorType: z.string(),
          projects: z.number().int(),
          runs: z.number().int(),
          errors: z.number().int(),
          skipped: z.number().int(),
          errorsByCode: countsByCode,
        })
        .strict(),
    ),
  }),
  "evaluators.projects_by_type": entry({
    title: "Each project that ran one evaluator type: kind, monitors, runs, plan, traces, members",
    scope: "platform",
    answers:
      "Who runs an evaluator type and whether they still use it: each project with runs in the " +
      "range, its organization, how it runs it, its plan, its traces and its members' sessions.",
    input: z
      .object({
        evaluatorType: z
          .string()
          .min(1)
          .max(100)
          .regex(/^[a-z0-9_.-]+(\/[a-z0-9_.-]+)*$/i),
        ...rangeInput,
        ...pageInput,
      })
      .strict(),
    output: staffAccessPageSchema(
      z
        .object({
          /** Null, with the organization's facts, when the project no longer exists. */
          organizationId: z.string().nullable(),
          projectId: z.string(),
          /** How the project ran it: from a monitor, a guardrail, an experiment, or the API. */
          kinds: z.array(z.enum(["monitor", "guardrail", "experiment", "api"])),
          /** False when 20 or more evaluators ran the type: `kinds` may then miss one. */
          kindsComplete: z.boolean(),
          /** The project's monitors of this type, and how many of them are on. */
          monitors: z.number().int(),
          enabledMonitors: z.number().int(),
          runs: z.number().int(),
          errors: z.number().int(),
          lastRunAt: isoTime,
          plan: z.string().nullable(),
          paid: z.boolean().nullable(),
          traces: z.number().int(),
          lastTraceAt: isoTime.nullable(),
          members: z.number().int().nullable(),
          /** Members with a browser session at or after `since`, `until` not applied. */
          membersActiveSince: z.number().int().nullable(),
        })
        .strict(),
    ),
  }),
  "pii.redaction_fallbacks": entry({
    title: "Strict PII redaction fallbacks to Presidio per day and reason, beside model batches",
    scope: "platform",
    answers:
      "How often batches routed to the PII redaction model fell back to Presidio, why, on " +
      "which days and for which organizations. Days are UTC; organizations page with the input.",
    input: z.object({ ...rangeInput, ...pageInput }).strict(),
    output: z
      .object({
        fallbacks: z.number().int(),
        modelBatches: z.number().int(),
        organizationsAffected: z.number().int(),
        days: staffAccessPageSchema(
          z
            .object({
              day: isoTime,
              /** Batches the model answered, or held from an earlier answer. */
              modelBatches: z.number().int(),
              fallbacks: z.number().int(),
              fallbacksByReason: countsByCode,
              /** Organizations with at least one fallback that day. */
              organizations: z.number().int(),
            })
            .strict(),
        ),
        organizations: staffAccessPageSchema(
          z
            .object({
              organizationId: z.string(),
              fallbacks: z.number().int(),
              fallbacksByReason: countsByCode,
              modelBatches: z.number().int(),
            })
            .strict(),
        ),
      })
      .strict(),
  }),
  "pii.usage_by_org": entry({
    title: "PII redaction model use and spend per organization and UTC day, beside Presidio",
    scope: "platform",
    answers:
      "Which organizations sent what to the PII redaction model and what it cost, per UTC day: " +
      "the model's billed batches with their price and our estimated model cost (ledger, every " +
      "release), and the tallied batches per use with characters, model calls, held repeats, " +
      "spans over 8,000 characters, outcomes and Strict fallbacks to Presidio (tallied from " +
      "release 2026-12-09 on). Organizations page most estimated cost first.",
    input: z.object({ ...rangeInput, ...pageInput }).strict(),
    output: z
      .object({
        /** ClickHouse servers whose ledger could not be read; their organizations are missing. */
        ledgerServersUnread: z.number().int(),
        ledger: piiLedgerFigures,
        traceMasking: piiTalliedFigures,
        evaluator: piiTalliedFigures,
        days: staffAccessPageSchema(
          z
            .object({
              day: isoTime,
              /** Organizations with any ledger row or tallied batch that day. */
              organizations: z.number().int(),
              ledger: piiLedgerFigures,
              traceMasking: piiTalliedFigures,
              evaluator: piiTalliedFigures,
            })
            .strict(),
        ),
        organizations: staffAccessPageSchema(
          z
            .object({
              organizationId: z.string(),
              /** Null when the organization no longer exists. */
              slug: z.string().nullable(),
              plan: z.string().nullable(),
              paid: z.boolean().nullable(),
              ledger: piiLedgerFigures,
              traceMasking: piiTalliedFigures,
              evaluator: piiTalliedFigures,
              /** At most one per UTC day of the range, so one page holds them all. */
              days: staffAccessPageSchema(
                z
                  .object({
                    day: isoTime,
                    ledger: piiLedgerFigures,
                    traceMasking: piiTalliedFigures,
                    evaluator: piiTalliedFigures,
                  })
                  .strict(),
              ),
            })
            .strict(),
        ),
      })
      .strict(),
  }),
  "platform.bug_reports": entry({
    title: "Public bug reports screened ok or suspicious, by reason, caller and repeated title",
    scope: "platform",
    answers:
      "Whether someone floods the public bug report intake: reports by screening verdict and " +
      "reason, linked against unlinked, the busiest callers as hashes and the most repeated " +
      "title shapes as fingerprints, most reports first. Never report text, contacts or " +
      "addresses. Callers page with the input; title shapes answer the top 50. Reads the " +
      "newest 50,000 reports in the range; past that it says truncated.",
    input: z.object({ ...rangeInput, ...pageInput }).strict(),
    output: z
      .object({
        reports: z.number().int(),
        /** The range held more reports than one read takes; counts cover the newest. */
        truncated: z.boolean(),
        /** ok, suspicious, or unscreened for reports filed before screening. */
        byVerdict: countsByCode,
        byReason: countsByCode,
        linked: z.number().int(),
        unlinked: z.number().int(),
        callers: staffAccessPageSchema(
          z
            .object({
              /** A hash of the caller's rate-limit bucket, never the address. */
              callerBucket: z.string(),
              reports: z.number().int(),
              suspicious: z.number().int(),
            })
            .strict(),
        ),
        titleShapes: staffAccessPageSchema(
          z
            .object({
              titleFingerprint: z.string(),
              reports: z.number().int(),
              /** Distinct callers that sent this shape. */
              callers: z.number().int(),
            })
            .strict(),
        ),
      })
      .strict(),
  }),
  "signup.banned_domains": entry({
    title: "The sign-up email domains operators banned, with who, when and how",
    scope: "platform",
    lease: true,
    answers: "Whether a domain is already banned before asking to ban it (ADR-218).",
    input: z.object({ ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z
        .object({
          domain: z.string(),
          reason: z.string().nullable(),
          bannedByUserId: z.string(),
          via: z.enum(["ops", "agent"]),
          bannedAt: isoTime,
        })
        .strict(),
    ),
  }),
  "signup.plus_address_domains": entry({
    title: "The domains whose plus addresses may share an inbox, with who, when and how",
    scope: "platform",
    answers: "Whether a domain is already listed before asking to change it (ADR-221).",
    input: z.object({ ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z
        .object({
          domain: z.string(),
          reason: z.string().nullable(),
          /** The operator, or who approved the agent; null for the migration's seed. */
          allowedByUserId: z.string().nullable(),
          via: z.enum(["ops", "agent", "seed"]),
          allowedAt: isoTime,
        })
        .strict(),
    ),
  }),
  "signups.recent": entry({
    title: "Accounts created in the last hours, with their organizations and what a lease may do",
    scope: "platform",
    lease: true,
    signupIdentity: true,
    answers:
      "Which new accounts a lease may suspend: each with its email, creation time, organizations " +
      "and the lease's refusal code, null when a lease may act on it (ADR-219). It reads the " +
      "newest 500; a last page that still says truncated was cut there, so narrow sinceHours.",
    input: z
      .object({
        /** How far back, 1 to 48 hours; 24 when left out. */
        sinceHours: z.number().int().min(1).max(48).optional(),
        limit: z.number().int().min(1).max(50).optional(),
        cursor: z.string().min(1).max(500).optional(),
      })
      .strict(),
    output: staffAccessPageSchema(
      z
        .object({
          userId: z.string(),
          email: z.string().nullable(),
          createdAt: isoTime,
          deactivated: z.boolean(),
          /** The first 10 organizations; total counts them all. */
          organizations: staffAccessPageSchema(
            z
              .object({
                organizationId: z.string(),
                name: z.string(),
                /** Other members, enabled or not; null when they could not be read. */
                otherMembers: z.number().int().nullable(),
              })
              .strict(),
          ),
          leaseRefusal: z.string().nullable(),
        })
        .strict(),
    ),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
