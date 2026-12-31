/**
 * The platform ops functions (ADR-202): releases, upgrade failures, evaluator use and versions,
 * evaluation alert lag, TriggerSent retention, PII redaction, bug report screening, an org's
 * retention and the banned sign-up domains. Spec: specs/staff-access-functions-platform.feature
 */
import { z } from "zod";

import {
  countsByCode,
  entry,
  isoTime,
  pageInput,
  rangeInput,
  SCAN_PAGES,
  STAFF_ACCESS_FUNCTION_LIMITS,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";

const contentCategory = z.enum(["input", "output", "system", "tools"]);

const storedContentCount = z
  .object({
    records: z.number().int(),
    /** Those dated after the last change to any of the project's drop rules. */
    recordsSinceChange: z.number().int(),
    oldestAt: isoTime.nullable(),
  })
  .strict();

/** What `privacy.drop_rules_with_logs` leaves out of its counts, in its description and answer. */
export const STORED_CONTENT_NOT_COUNTED: readonly string[] = [
  "anything a custom pattern drops (only the number of patterns is answered)",
  "text a coding agent put in a log's body itself",
  "part of a field that mostly holds another category, such as system turns or tool calls in " +
    "a conversation, or answers in a raw request",
  "text nested inside another attribute of a log or metric point",
  "a log record that only its second event name marks as content",
  "log records the drop already ran on, for a category dropped since",
  "content on spans under names other than Claude Code's own, and on span links",
  "attributes of the resource or the scope that sent a record, a metric's metadata and its exemplars",
  "records dated before the first of the project's current drop rules",
  "the older stored_log_records table",
  "copies in the event log",
];

const storedContentSums = z
  .object({
    codingAgentLogs: storedContentCount,
    otherAppLogs: storedContentCount,
    metricPoints: storedContentCount,
    claudeCodeSpans: storedContentCount,
  })
  .strict();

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

/** Batches routed to the model as data-privacy tallies them, of one use, refused ones by reason. */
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
    /** Strict batches that went to Presidio instead, never one stopped at the monthly cap. */
    presidioBatches: z.number().int(),
    presidioCharacters: z.number().int(),
  })
  .strict();

/** The tallied figures of each use; `api` is /v1/pii. Guardrails counted as evaluators before. */
const piiUses = {
  traceMasking: piiTalliedFigures,
  evaluator: piiTalliedFigures,
  guardrail: piiTalliedFigures,
  api: piiTalliedFigures,
};

/** The forms of Liquid's {% %} tags a judge's prompt and messages can hold. */
const promptTagCounts = z
  .object({
    /** {% if name %} closed by its {% endif %}. */
    closedConditions: z.number().int(),
    /** {% if name %} that nothing closes. */
    unclosedConditions: z.number().int(),
    /** Any other form; a whole block is one. */
    otherTags: z.number().int(),
  })
  .strict();

/** Runs of one evaluator type, or of all, split by whether they name the judging version. */
const versionCoverageFigures = {
  runs: z.number().int(),
  /** Runs whose latest revision carries the evaluator version. */
  versionedRuns: z.number().int(),
  unversionedRuns: z.number().int(),
  /** versionedRuns / runs, null when there were no runs. */
  versionedShare: z.number().nullable(),
};

/**
 * Sent evaluation alerts by how old their trace was when the alert was sent: the alert's
 * TriggerSent time minus the trace's start (its summary `OccurredAt`).
 */
const fireLagFigures = {
  fires: z.number().int(),
  under5Minutes: z.number().int(),
  from5To60Minutes: z.number().int(),
  /** Every fire whose trace started an hour or more before it: the two buckets below. */
  over1Hour: z.number().int(),
  from1To24Hours: z.number().int(),
  /** Past the evaluation alert freshness bound (a day): expected 0 since release 2026-12-08. */
  over24Hours: z.number().int(),
  /** Fires whose trace has no summary from 30 days before the range to its end. */
  traceNotFound: z.number().int(),
};

const upgradeStepId = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9:_./-]+$/);

/** An upgrade failure explained without its row contents, statements or values. */
const upgradeError = z
  .object({
    /** The error's own leading code, or "other". */
    code: z.string(),
    /** The codes the text names, as `clickhouse_241`, `prisma_P2028` or `postgres_40001`. */
    databaseCodes: z.array(z.string()),
    /** The error's wording; each word outside a closed list reads as an ellipsis. */
    message: z.string(),
    withheldWords: z.number().int(),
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
        stepId: upgradeStepId.optional(),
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
  "upgrade.steps": entry({
    title: "Every upgrade step with its error explained, its checkpoint counts and its tenants",
    scope: "platform",
    answers:
      "Why an upgrade step fails or waits: its cleaned error message and database code, what its checkpoint counted, and which tenants it held, parked or skipped. Name a step to read 200 of its tenants a call.",
    cleanedErrors: true,
    input: z
      .object({
        stepId: upgradeStepId.optional(),
        /** The step's state, as this function answers it: "failed", "running", "done" and so on. */
        state: z
          .string()
          .regex(/^[a-z][a-z0-9_-]{0,39}$/)
          .optional(),
        /** Reads on in one step's tenants, or its failed targets; needs that step's id. */
        tenantCursor: pageInput.cursor,
        targetCursor: pageInput.cursor,
        ...pageInput,
      })
      .strict(),
    output: staffAccessPageSchema(
      z
        .object({
          stepId: z.string(),
          kind: z.string(),
          mode: z.string(),
          release: z.string().nullable(),
          state: z.string(),
          attempt: z.number().int(),
          startedAt: isoTime.nullable(),
          finishedAt: isoTime.nullable(),
          updatedAt: isoTime.nullable(),
          progress: z.object({ done: z.number().int(), total: z.number().int() }).nullable(),
          /** The checkpoint report's own numbers, and the length of each list it holds. */
          checkpointCounts: countsByCode,
          waitingOnProcesses: z.number().int(),
          error: upgradeError.nullable(),
          failedTargets: staffAccessPageSchema(
            z.object({ target: z.string(), error: upgradeError.nullable() }).strict(),
          ),
          tenants: z
            .object({
              held: z.number().int(),
              parked: z.number().int(),
              items: z.array(
                z
                  .object({
                    tenantId: z.string(),
                    /** Null when the tenant is an organization, a user, or a gone project. */
                    organizationId: z.string().nullable(),
                    /**
                     * "check-owed": rows written whose erasure check has not run yet. "kept": rows
                     * a sweep left as they were, such as rows past their retention.
                     */
                    state: z.enum(["held", "parked", "skipped", "current", "check-owed", "kept"]),
                    heldFor: z.enum(["proof", "pending", "person"]).nullable(),
                    updatedAt: isoTime.nullable(),
                    counts: countsByCode,
                    error: upgradeError.nullable(),
                  })
                  .strict(),
              ),
              /** Entries on every page: a tenant has one for each state it is in. */
              total: z.number().int(),
              truncated: z.boolean(),
              nextCursor: z.string().nullable(),
              /**
               * False when a scan stopped at 10,000 tenant rows: counts are floors. When true, a
               * tenant that moved while an upgrade ran may still be missed.
               */
              scanComplete: z.boolean(),
            })
            .strict(),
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
  "evaluators.prompt_conditions": entry({
    title: "Saved judges whose prompt or messages hold {% %} tags, by form",
    scope: "platform",
    answers:
      "How many saved LLM judges hold a {% if name %} closed by its {% endif %}, one that nothing " +
      "closes, or any other {% %} form, in their latest version and in older ones, how many " +
      "monitors do in a judge prompt of their own, and which evaluators and monitors they are. " +
      "Ids and counts only, never prompt text. The totals come with the first page only, and " +
      "judges.total counts its page.",
    input: z.object({ ...pageInput }).strict(),
    output: z
      .object({
        /** On the first page only; null on a page read from a cursor. */
        totals: z
          .object({
            evaluators: z.number().int(),
            monitors: z.number().int(),
            /** Saved evaluators whose latest version holds each form; two forms count in both. */
            evaluatorsByLatest: promptTagCounts,
            /** Saved evaluators with an older version that holds each form. */
            evaluatorsByOlderVersions: promptTagCounts,
            /** Monitors that run a judge on their own settings, by the forms those hold. */
            monitorsOnOwnSettings: promptTagCounts,
          })
          .strict()
          .nullable(),
        judges: staffAccessPageSchema(
          z.discriminatedUnion("kind", [
            z
              .object({
                kind: z.literal("evaluator"),
                projectId: z.string(),
                evaluatorId: z.string(),
                isArchived: z.boolean(),
                /** Tags in the latest version's prompt and messages. */
                latest: promptTagCounts,
                /** Older versions that hold each form. */
                olderVersions: promptTagCounts,
              })
              .strict(),
            z
              .object({
                kind: z.literal("monitor"),
                projectId: z.string(),
                monitorId: z.string(),
                enabled: z.boolean(),
                /** Tags in the prompt and messages of the monitor's own settings. */
                tags: promptTagCounts,
              })
              .strict(),
          ]),
        ),
      })
      .strict(),
  }),
  "evaluators.version_coverage": entry({
    title: "Evaluation runs with and without the evaluator version, per evaluator type",
    scope: "platform",
    answers:
      "Whether evaluation runs record the evaluator version that judged them: per evaluator " +
      "type, runs in the range with and without a version at their latest revision, and how " +
      "many evaluators ran only unversioned, only versioned or both. Types page busiest first.",
    input: z.object({ ...rangeInput, ...pageInput }).strict(),
    output: z
      .object({
        /** ClickHouse servers whose runs could not be read; their runs are missing. */
        serversUnread: z.number().int(),
        ...versionCoverageFigures,
        types: staffAccessPageSchema(
          z
            .object({
              evaluatorType: z.string(),
              ...versionCoverageFigures,
              evaluators: z.number().int(),
              /** Evaluators with at least one versioned run in the range. */
              versionedEvaluators: z.number().int(),
              /** Evaluators with both versioned and unversioned runs in the range. */
              mixedEvaluators: z.number().int(),
            })
            .strict(),
        ),
      })
      .strict(),
  }),
  "automation.trigger_sent_retention": entry({
    title: "The TriggerSent prune's last runs and the sent-alert rows past 90 days still kept",
    scope: "platform",
    answers:
      "Whether the daily TriggerSent prune runs: its last wake and next one, its runs still in " +
      "the outbox by delivery state (delivered runs are swept after 24 hours), and every sent-alert row with those past retention, split " +
      "into what the prune would delete now and what its rules keep (open or latest incidents).",
    input: z.object({}).strict(),
    output: z
      .object({
        retentionDays: z.number().int(),
        lastWakeAt: isoTime.nullable(),
        nextWakeAt: isoTime.nullable(),
        /** Prune runs still in the outbox (it keeps a week of them), by delivery state. */
        prunes: z
          .object({
            dispatched: z.number().int(),
            pending: z.number().int(),
            /** Pending runs that already failed at least once. */
            retrying: z.number().int(),
            dead: z.number().int(),
          })
          .strict(),
        /** The newest finished run's scheduled time; null when none is kept. */
        lastFinishedPruneAt: isoTime.nullable(),
        rows: z.number().int(),
        /** Rows created more than `retentionDays` ago. */
        expiredRows: z.number().int(),
        /** Expired rows the prune would delete now; a run deletes at most 200,000. */
        prunableRows: z.number().int(),
        oldestRowAt: isoTime.nullable(),
      })
      .strict(),
  }),
  "automation.alert_fire_lag": entry({
    title: "Evaluation alerts sent in a range, by how old their trace was when sent",
    scope: "platform",
    answers:
      "Whether evaluation alerts still fire on old traces: alerts of triggers that read " +
      "evaluations, sent in the range, bucketed by the trace's age at send time (alert time " +
      "minus the trace's start), per UTC day and per project, projects most over 1 hour first. " +
      "Reads the newest 20,000 alerts in the range; past that it says truncated.",
    input: z.object({ ...rangeInput, ...pageInput }).strict(),
    output: z
      .object({
        /** The range held more alerts than one read takes; figures cover the newest. */
        truncated: z.boolean(),
        ...fireLagFigures,
        days: staffAccessPageSchema(z.object({ day: isoTime, ...fireLagFigures }).strict()),
        projects: staffAccessPageSchema(
          z
            .object({
              projectId: z.string(),
              /** Triggers of the project with a fire in the range. */
              triggers: z.number().int(),
              ...fireLagFigures,
            })
            .strict(),
        ),
      })
      .strict(),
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
  "models.shutdown_usage": entry({
    title: "What is saved on a model its provider has shut down or is about to",
    scope: "platform",
    answers:
      "How many evaluators, online evaluations, prompts, workflows and default model configs of " +
      "live projects name a model already shut down or shut down within `withinDays` (30 by " +
      "default), per model with its date, projects and organizations. Models nothing is saved " +
      "on are left out.",
    input: z
      .object({ withinDays: z.number().int().min(0).max(365).optional(), ...pageInput })
      .strict(),
    output: staffAccessPageSchema(
      z
        .object({
          model: z.string(),
          /** The provider's shutdown day, UTC, as YYYY-MM-DD. */
          shutdownDate: z.string(),
          isShutDown: z.boolean(),
          evaluators: z.number().int(),
          /** Online evaluations that run on settings of their own, not a saved evaluator's. */
          monitorsOnOwnSettings: z.number().int(),
          /** Prompts whose latest or a tagged version names the model. */
          llmConfigs: z.number().int(),
          /** Workflows whose latest, current, published or an evaluator's pinned version does. */
          workflows: z.number().int(),
          defaultConfigs: z.number().int(),
          /** Projects with any of these but default configs, which an organization owns. */
          projects: z.number().int(),
          organizations: z.number().int(),
        })
        .strict(),
    ),
  }),
  "models.shutdown_projects": entry({
    title: "Active projects with something running on a model shut down or about to be",
    scope: "platform",
    answers:
      "Which projects to write to before a model shuts down: each project with a trace or an " +
      "evaluation in the last `activeWithinDays` (30 by default) and, per model already shut " +
      "down or shut down within `withinDays` (30 by default), what runs on it without a person: " +
      "online evaluations, guardrails, published workflows and topic clusterings. Projects not " +
      "active are left out. The limit counts projects before that, so a page can be short, empty " +
      "or, with several models per project, longer; read on while nextCursor is set, and total " +
      "counts this page.",
    input: z
      .object({
        withinDays: z.number().int().min(0).max(365).optional(),
        activeWithinDays: z
          .number()
          .int()
          .min(1)
          .max(STAFF_ACCESS_FUNCTION_LIMITS.maxRangeDays)
          .optional(),
        ...pageInput,
      })
      .strict(),
    output: z
      .object({
        /** Organizations on this page whose traces, evaluations or plan could not be read. */
        organizationsUnread: z.array(z.string()),
        projects: staffAccessPageSchema(
          z
            .object({
              organizationId: z.string(),
              projectId: z.string(),
              plan: z.string(),
              paid: z.boolean(),
              model: z.string(),
              /** The provider's shutdown day, UTC, as YYYY-MM-DD. */
              shutdownDate: z.string(),
              isShutDown: z.boolean(),
              /** The newest within `activeWithinDays`, null when there was none. */
              lastTraceAt: isoTime.nullable(),
              lastEvaluationAt: isoTime.nullable(),
              /** Switched on, whether the model is their own or their saved evaluator's. */
              onlineEvaluations: z.number().int(),
              /** Switched on and run when the project's own code, or a gateway guardrail, asks. */
              guardrailMonitors: z.number().int(),
              /** Attached to a gateway key that works. */
              gatewayGuardrails: z.number().int(),
              /** Workflows whose published version, or an evaluator's pinned version, runs it. */
              publishedWorkflows: z.number().int(),
              /** The daily clustering that ran lately, and topic clustering online evaluations. */
              topicClusterings: z.number().int(),
            })
            .strict(),
        ),
      })
      .strict(),
  }),
  "models.shutdown_mail_recipients": entry({
    title: "Which organizations the email about a model shutdown day would go to",
    scope: "platform",
    answers:
      "Who the daily email about `shutdownDate` would reach if it went out now, by the same rules " +
      "and whatever the release flag says; nothing is sent or recorded. Per organization: whether " +
      "the flag is on, the emails about that day already recorded, its admins with an address and " +
      "those who would get one, and how many projects and items it would name. The limit counts " +
      "organizations with something saved on the models, so a page can be shorter; read on while " +
      "nextCursor is set, and total counts this page. No address and no name of an item.",
    input: z.object({ shutdownDate: z.iso.date(), ...pageInput }).strict(),
    output: z
      .object({
        /** The models whose announced shutdown day it is; empty when there are none. */
        models: z.array(z.string()),
        /** Organizations on this page whose use or plan could not be read. */
        organizationsUnread: z.array(z.string()),
        organizations: staffAccessPageSchema(
          z
            .object({
              organizationId: z.string(),
              plan: z.string(),
              paid: z.boolean(),
              isFlagOn: z.boolean(),
              /** The emails about that day already recorded, one that failed to send included. */
              sentStages: z.array(z.enum(["first", "reminder"])),
              /** Active admins with an address. */
              admins: z.number().int(),
              /** Admins the email has something to name for: a personal project is its owner's. */
              recipients: z.number().int(),
              projects: z.number().int(),
              /** Default models that topic clustering or an evaluator runs on, per project. */
              defaultModels: z.number().int(),
              onlineEvaluations: z.number().int(),
              publishedWorkflows: z.number().int(),
              /** Prompts; like the evaluators below, those used in the last 30 days. */
              llmConfigs: z.number().int(),
              evaluators: z.number().int(),
            })
            .strict(),
        ),
      })
      .strict(),
  }),
  "pii.redaction_fallbacks": entry({
    title: "Strict PII batches the model did not answer per day and reason, beside model batches",
    scope: "platform",
    answers:
      "How often the PII redaction model did not answer a batch routed to it, why, on which " +
      "days and for which organizations. Presidio reads these batches instead, except under " +
      "financing_capped, daily_limit and daily_spend_unread. Days are UTC; organizations page " +
      "with the input.",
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
      "release), and the tallied batches of trace masking, evaluators, guardrails and /v1/pii " +
      "apart, with characters, model calls, held repeats, " +
      "spans over 8,000 characters, outcomes and Strict fallbacks to Presidio (tallied from " +
      "release 2026-12-09 on). Organizations page most estimated cost first, each with who " +
      "pays for its Strict checks: credits, the monthly bill, none, or unknown.",
    input: z.object({ ...rangeInput, ...pageInput }).strict(),
    output: z
      .object({
        /** ClickHouse servers whose ledger could not be read; their organizations are missing. */
        ledgerServersUnread: z.number().int(),
        ledger: piiLedgerFigures,
        ...piiUses,
        days: staffAccessPageSchema(
          z
            .object({
              day: isoTime,
              /** Organizations with any ledger row or tallied batch that day. */
              organizations: z.number().int(),
              ledger: piiLedgerFigures,
              ...piiUses,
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
              /** Who pays for Strict checks now (ADR-250); "unknown" when billing could not say. */
              payer: z.enum(["credits", "monthly_bill", "none", "unknown"]),
              ledger: piiLedgerFigures,
              ...piiUses,
              /** At most one per UTC day of the range, so one page holds them all. */
              days: staffAccessPageSchema(
                z
                  .object({
                    day: isoTime,
                    ledger: piiLedgerFigures,
                    ...piiUses,
                  })
                  .strict(),
              ),
            })
            .strict(),
        ),
      })
      .strict(),
  }),
  "privacy.drop_rules_with_logs": entry({
    title: "Projects whose privacy rules drop content, and stored records that still hold it",
    scope: "platform",
    answers:
      "Which projects drop which content categories, by which rules and since when, and how many " +
      "stored records still hold a field of a dropped category: coding agent log records, log " +
      "records of other apps, metric points, and Claude Code spans under Claude Code's own field " +
      "names. Each kind has its count and oldest date, per project, per organization and in " +
      "totals; totals cover this page, so add pages up. Records are found by the names of their " +
      "fields and no text is read. Counted are those dated from the first of the project's drop rules on; a rule's " +
      "dates say when it was first written and last changed, for any setting it holds. So 0 does " +
      `not mean nothing is stored. Not counted yet: ${STORED_CONTENT_NOT_COUNTED.join("; ")}. ` +
      "Codex records can count too high when a rule drops only some categories, as they are " +
      "stored without a name that says which content they hold. An organization's list of " +
      "projects stops at 200, though its counts cover them all. Name that organization to page all its projects, ordered " +
      "by id: each of those pages repeats the counts over all of them, so don't add those up. " +
      SCAN_PAGES,
    input: z
      .object({
        /** Only this organization; limit and cursor then page its projects. */
        organizationId: z.string().min(1).max(200).optional(),
        ...pageInput,
      })
      .strict(),
    output: z
      .object({
        ...staffAccessPageSchema(
          z
            .object({
              organizationId: z.string(),
              projectsDropping: z.number().int(),
              /** Of those, how many hold at least one counted record. */
              projectsWithRecords: z.number().int(),
              /** Projects with at least one kind that could not be read. */
              projectsUnread: z.number().int(),
              stored: storedContentSums,
              projects: staffAccessPageSchema(
                z
                  .object({
                    projectId: z.string(),
                    /** What the nearest scopes drop together. */
                    categories: z.array(contentCategory),
                    customDropPatterns: z.number().int(),
                    /** Nearest scope first; a nearer rule can keep what a farther one drops. */
                    rules: staffAccessPageSchema(
                      z
                        .object({
                          level: z.enum(["organization", "team", "department", "project"]),
                          personalProjectsOnly: z.boolean(),
                          categories: z.array(contentCategory),
                          customDropPatterns: z.number().int(),
                          createdAt: isoTime,
                          updatedAt: isoTime,
                        })
                        .strict(),
                    ),
                    /** Null for a kind not counted: unread, or only custom patterns are dropped. */
                    stored: z
                      .object({
                        codingAgentLogs: storedContentCount.nullable(),
                        otherAppLogs: storedContentCount.nullable(),
                        metricPoints: storedContentCount.nullable(),
                        claudeCodeSpans: storedContentCount.nullable(),
                      })
                      .strict(),
                  })
                  .strict(),
              ),
            })
            .strict(),
        ).shape,
        /** Over the organizations this page answers. */
        totals: z
          .object({
            organizations: z.number().int(),
            projectsDropping: z.number().int(),
            projectsWithRecords: z.number().int(),
            projectsUnread: z.number().int(),
            stored: storedContentSums,
          })
          .strict(),
        /** What no figure here covers, so a 0 is never read as nothing stored. */
        notCounted: z.array(z.string()),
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
