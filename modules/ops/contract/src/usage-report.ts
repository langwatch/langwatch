/**
 * Every field a self-hosted install reports, declared once, and the body the
 * receiver accepts (ADR-156, section 10). The sender owns this wire, so it
 * lives in ops' contract and the enterprise receiver imports it.
 */

import type { Named } from "@langwatch/module";
import { z } from "zod";

/** The event name the daily report travels under. */
export const USAGE_REPORT_EVENT = "daily_usage_stats";

/** The largest report the receiver reads; anything larger is not one. */
export const USAGE_REPORT_MAX_BODY_BYTES = 10 * 1024;

/** Who a field is for, and what a customer may switch off. */
export const USAGE_FIELD_CATEGORIES = [
  "standard",
  "operational",
  "subscription",
  "optional",
] as const;

export type UsageFieldCategory = (typeof USAGE_FIELD_CATEGORIES)[number];

/** The stretch of time a count covers. */
export const USAGE_WINDOWS = ["lifetime", "7d", "28d", "point_in_time"] as const;

export type UsageWindow = (typeof USAGE_WINDOWS)[number];

export interface UsageField {
  /** The name on the wire, and the name on the docs page. */
  readonly key: string;
  readonly category: UsageFieldCategory;
  readonly window: UsageWindow;
  /** Why it is collected, in one sentence a customer reads on the docs page. */
  readonly why: string;
  /** Where the value comes from, for whoever maintains the reader. */
  readonly source: string;
  /**
   * Set on a field that is switchable on its own rather than with its
   * category. Only `hostname` is, because it names the customer's network.
   */
  readonly ownSwitch?: true;
}

/** The version of this dictionary. */
export const USAGE_REPORT_SCHEMA_VERSION = 7;

/** Every field, in the order the docs page lists them. */
export const USAGE_FIELDS: readonly UsageField[] = [
  // --- standard -----------------------------------------------------------
  {
    key: "instance_id",
    category: "standard",
    window: "point_in_time",
    why: "Tells one install apart from another, so two reports can be read as one install changing over time rather than two installs.",
    source: "InstanceIdentity.instanceId",
  },
  {
    key: "report_schema_version",
    category: "standard",
    window: "point_in_time",
    why: "Says which version of this dictionary produced the report, so a stored report is read back against the list that made it.",
    source: "USAGE_REPORT_SCHEMA_VERSION",
  },
  {
    key: "version",
    category: "standard",
    window: "point_in_time",
    why: "The release this install runs, so a bug report can be matched to a build and an upgrade notice can reach the installs that need it.",
    source: "SERVICE_VERSION",
  },
  {
    key: "install_method",
    category: "standard",
    window: "point_in_time",
    why: "How this install was deployed, so the installation instructions that are actually used get the attention.",
    source: "INSTALL_METHOD",
  },
  {
    key: "chart_version",
    category: "standard",
    window: "point_in_time",
    why: "The Helm chart release, which moves separately from the app and is the other half of a deployment problem.",
    source: "LANGWATCH_CHART_VERSION",
  },
  {
    key: "environment",
    category: "standard",
    window: "point_in_time",
    why: "Whether this is a production install or somebody trying it out, so the two are not counted together.",
    source: "NODE_ENV",
  },
  {
    key: "first_seen_at",
    category: "standard",
    window: "point_in_time",
    why: "When this install first minted its identity, which is how long it has been running.",
    source: "InstanceIdentity.createdAt",
  },
  {
    key: "timestamp",
    category: "standard",
    window: "point_in_time",
    why: "When the report was taken, so a late arrival is not read as current.",
    source: "the clock at collection",
  },

  // --- operational --------------------------------------------------------
  {
    key: "organizations",
    category: "operational",
    window: "point_in_time",
    why: "How many organizations share this install, which decides whether an install is one customer or a platform.",
    source: "Organization",
  },
  {
    key: "teams",
    category: "operational",
    window: "point_in_time",
    why: "How the install is divided up, which is what team-level features have to work against.",
    source: "Team",
  },
  {
    key: "projects",
    category: "operational",
    window: "point_in_time",
    why: "How many projects the install carries, which is the unit limits and screens are scoped to.",
    source: "Project",
  },
  {
    key: "users",
    category: "operational",
    window: "point_in_time",
    why: "How many people use the install, which is what support and seat questions start from.",
    source: "OrganizationUser",
  },
  {
    key: "auth_method",
    category: "operational",
    window: "point_in_time",
    why: "Which sign-in method is configured, so an authentication problem can be reproduced rather than guessed at.",
    source: "AUTH_PROVIDER, else the deprecated NEXTAUTH_PROVIDER",
  },
  {
    key: "sso_provider",
    category: "operational",
    window: "point_in_time",
    why: "The name of the identity provider in use, never its configuration or its secrets, so an SSO problem names the product it is about.",
    source: "Organization.ssoProvider",
  },
  {
    key: "connected",
    category: "operational",
    window: "point_in_time",
    why: "Whether this install's license names a hosted service, which decides what it may call and which host answers it.",
    source: "the signed license",
  },
  {
    key: "license_key_source",
    category: "operational",
    window: "point_in_time",
    why: "Whether licenses are verified against the key LangWatch builds into the release or one the operator named instead, so an install trusting its own signer is not mistaken for a licensed one.",
    source: "LANGWATCH_LICENSE_PUBLIC_KEY, set or not",
  },
  {
    key: "license_key_fingerprint",
    category: "operational",
    window: "point_in_time",
    why: "The first 16 hex characters of the SHA-256 of the verifying public key, which tells a development key from a self-made one. Never the key.",
    source: "the verifying public key",
  },
  {
    key: "license_id",
    category: "operational",
    window: "point_in_time",
    why: "The license this install runs on, so a report can be matched to the license it claims. Null on an install holding none.",
    source: "LANGWATCH_LICENSE_KEY, else the first organization's license",
  },
  {
    key: "license_verified",
    category: "operational",
    window: "point_in_time",
    why: "Whether that license's signature verified against the key, so a license that does not verify is told apart from one that does. Null on an install holding none.",
    source: "the signed license",
  },

  // --- optional: who ------------------------------------------------------
  {
    key: "user_email_domains",
    category: "optional",
    window: "point_in_time",
    why: "The company running the install, as domains with counts (acme.com: 14). Never an address, and never a name. It is how we know who to support and who to talk to, and it is the field to switch off first if you would rather we did not.",
    source: "User.email, the part after the @, counted",
  },
  {
    key: "hostname",
    category: "optional",
    window: "point_in_time",
    why: "The address this install answers on, which tells a support conversation apart from a test. It names your own network, so it has a switch of its own.",
    source: "BASE_HOST",
    ownSwitch: true,
  },

  // --- optional: the onboarding ladder ------------------------------------
  {
    key: "first_project_at",
    category: "optional",
    window: "point_in_time",
    why: "When the install got its first project, the first rung of getting started.",
    source: "min(Project.createdAt)",
  },
  {
    key: "first_member_at",
    category: "optional",
    window: "point_in_time",
    why: "When a second person joined, which is when an install stops being one person trying it out.",
    source: "the second OrganizationUser.createdAt",
  },
  {
    key: "first_dataset_at",
    category: "optional",
    window: "point_in_time",
    why: "When the install got its first dataset, which is the rung installs stall on more than any other.",
    source: "min(Dataset.createdAt)",
  },
  {
    key: "first_evaluation_at",
    category: "optional",
    window: "point_in_time",
    why: "When the install first ran an evaluation, which is what people come for.",
    source: "min(BatchEvaluation.createdAt)",
  },
  {
    key: "first_monitor_at",
    category: "optional",
    window: "point_in_time",
    why: "When the install first set up a monitor, which is when evaluation became continuous rather than a one-off.",
    source: "min(Monitor.createdAt)",
  },
  {
    key: "first_prompt_at",
    category: "optional",
    window: "point_in_time",
    why: "When the install first saved a prompt.",
    source: "min(LlmPromptConfig.createdAt)",
  },
  {
    key: "first_workflow_at",
    category: "optional",
    window: "point_in_time",
    why: "When the install first built a workflow in the optimization studio.",
    source: "min(Workflow.createdAt)",
  },
  {
    key: "first_model_provider_at",
    category: "optional",
    window: "point_in_time",
    why: "When a model provider was first configured, which every evaluation, studio run and Langy turn needs before it can call a model.",
    source: "min(ModelProvider.createdAt)",
  },
  {
    key: "first_annotation_at",
    category: "optional",
    window: "point_in_time",
    why: "When somebody first reviewed a trace by hand.",
    source: "min(Annotation.createdAt)",
  },
  {
    key: "first_trigger_at",
    category: "optional",
    window: "point_in_time",
    why: "When the install first set up an alert.",
    source: "min(Trigger.createdAt)",
  },
  {
    key: "first_experiment_at",
    category: "optional",
    window: "point_in_time",
    why: "When the install first ran an experiment.",
    source: "min(Experiment.createdAt)",
  },
  {
    key: "first_gateway_request_at",
    category: "optional",
    window: "point_in_time",
    why: "When the first model call went through the AI gateway, which is when model traffic started being routed rather than only observed.",
    source: "min(gateway_spend.OccurredAt)",
  },
  {
    key: "first_instant_eval_run_at",
    category: "optional",
    window: "point_in_time",
    why: "When the install first ran an Instant Eval over its own traces.",
    source: "min(instant_eval_runs.CreatedAt)",
  },
  {
    key: "first_langy_turn_at",
    category: "optional",
    window: "point_in_time",
    why: "When somebody first asked Langy a question.",
    source: "min(LangyConversationTurnProjection.createdAt)",
  },
  {
    key: "first_coding_agent_session_at",
    category: "optional",
    window: "point_in_time",
    why: "When the first coding agent session was recorded, which is when the install started watching agents rather than only applications.",
    source: "min(coding_agent_sessions.StartedAt)",
  },

  // --- optional: what they do, lifetime and windowed ----------------------
  ...lifetimeAndWindows({
    key: "traces",
    why: "How much the install ingests, which is the one number that says whether it is in production.",
    source: "trace_summaries, counted per organization and added up",
    lifetimeKey: "totalTraces",
  }),
  ...lifetimeAndWindows({
    key: "scenario_runs",
    why: "How much simulation testing the install does.",
    source: "simulation_runs, deduplicated by run",
    lifetimeKey: "totalScenarioEvents",
  }),
  ...lifetimeAndWindows({
    key: "annotations",
    why: "How much reviewing by hand happens, which is the signal that a team is reading its own traces.",
    source: "Annotation",
  }),
  ...lifetimeAndWindows({
    key: "batch_evaluations",
    why: "How many evaluation runs the install has done.",
    source: "BatchEvaluation",
    lifetimeKey: "batchEvaluations",
  }),
  ...lifetimeAndWindows({
    key: "datasets",
    why: "How many datasets the install holds.",
    source: "Dataset",
  }),
  ...lifetimeAndWindows({
    key: "dataset_records",
    why: "How big those datasets are, which is what dataset performance work is sized against.",
    source: "DatasetRecord",
    lifetimeKey: "datasetRecords",
  }),
  ...lifetimeAndWindows({
    key: "experiments",
    why: "How many experiments the install has run.",
    source: "Experiment",
  }),
  ...lifetimeAndWindows({
    key: "prompts",
    why: "How many prompts the install manages here rather than in its own code.",
    source: "LlmPromptConfig",
  }),
  ...lifetimeAndWindows({
    key: "monitors",
    why: "How many continuous evaluations are configured.",
    source: "Monitor",
  }),
  ...lifetimeAndWindows({
    key: "workflows",
    why: "How many optimization studio workflows exist.",
    source: "Workflow",
  }),
  ...lifetimeAndWindows({
    key: "triggers",
    why: "How many alerts are configured.",
    source: "Trigger",
  }),
  ...lifetimeAndWindows({
    key: "spans",
    why: "How much telemetry the install holds, in spans, which is what storage and query performance are sized against. Counted as written, so a span re-ingested before its parts merged counts twice.",
    source: "stored_spans, rows counted per organization and added up",
  }),
  ...lifetimeAndWindows({
    key: "gateway_requests",
    why: "How many model calls go through the AI gateway. Counted from the spend ledger, which keeps one row per request for thirteen months, so the lifetime figure covers the last thirteen months.",
    source: "gateway_spend, rows counted per organization and added up",
  }),
  ...lifetimeAndWindows({
    key: "gateway_spend_usd",
    why: "What those model calls cost, in USD, which is the number a budget conversation starts from. Same ledger, same thirteen months.",
    source: "gateway_spend, CostNanoUSD summed per organization and added up",
  }),
  ...lifetimeAndWindows({
    key: "instant_eval_runs",
    why: "How many Instant Evals the install has run over its own traces.",
    source: "instant_eval_runs, counted per organization and added up",
  }),
  ...lifetimeAndWindows({
    key: "instant_eval_judgments",
    why: "How many judgments those runs produced, which is how much of the install's traffic has been judged.",
    source: "instant_eval_judgments, counted per organization and added up",
  }),
  ...lifetimeAndWindows({
    key: "instant_eval_judged_results",
    why: "How many results Instant Evals judged, one per question per judged text (recalls add no row).",
    source: "eval_results rows with Status judged, counted per organization and added up",
  }),
  {
    key: "online_evaluation_runs_7d",
    category: "optional",
    window: "7d",
    why: "How many online evaluations the install's evaluators answered or failed. Skipped runs are counted apart.",
    source:
      "evaluation_runs recorded as online, or of an online evaluation the project still has, counted per project",
  },
  {
    key: "online_evaluation_errors_7d",
    category: "optional",
    window: "7d",
    why: "How many of those runs failed, so an install whose judges stopped answering can be helped before somebody notices missing results.",
    source: "evaluation_runs with Status error, counted per project",
  },
  {
    key: "online_evaluations_skipped_7d",
    category: "optional",
    window: "7d",
    why: "How many online evaluations were skipped rather than run, because a judge with no model to call can show as skipped and not as failed.",
    source: "evaluation_runs with Status skipped, counted per project",
  },
  {
    key: "online_evaluations_by_engine_7d",
    category: "optional",
    window: "7d",
    why: "The same three counts per kind of evaluator (LLM judge, decision model, code and so on), which says whether one kind is failing or all of them. Under our own names for the kinds, never the name of an evaluation or a model.",
    source: "evaluation_runs.Engine, or the kind the evaluator type runs on where none is recorded",
  },
  ...lifetimeAndWindows({
    key: "langy_turns",
    why: "How many questions Langy has answered, which says whether the assistant is used or only present.",
    source: "LangyConversationTurnProjection",
  }),
  ...lifetimeAndWindows({
    key: "langy_active_users",
    why: "How many different people talked to Langy, counted by user so one person with twenty conversations is one person.",
    source: "LangyConversationProjection.userId, distinct, by last activity",
    lifetimeKey: "langy_users",
  }),
  ...lifetimeAndWindows({
    key: "coding_agent_sessions",
    why: "How many coding agent sessions the install has recorded, counted by session so a session folded twice counts once.",
    source: "coding_agent_sessions, distinct SessionId per organization and added up",
  }),
  ...lifetimeAndWindows({
    key: "pull_requests",
    why: "How many pull requests were linked to coding agent sessions, which is the one number that says whether agent work shipped.",
    source: "GithubPullRequest, by the day the pull request was opened",
  }),
  {
    key: "annotationQueues",
    category: "optional",
    window: "lifetime",
    why: "How many review queues exist, which says whether reviewing is a workflow or an occasional thing.",
    source: "AnnotationQueue",
  },
  {
    key: "annotationQueueItems",
    category: "optional",
    window: "lifetime",
    why: "How much has gone through those queues.",
    source: "AnnotationQueueItem",
  },
  {
    key: "annotationScores",
    category: "optional",
    window: "lifetime",
    why: "How many scores reviewers recorded.",
    source: "AnnotationScore",
  },
  {
    key: "customGraphs",
    category: "optional",
    window: "lifetime",
    why: "How many charts were built, which says whether the analytics surface is used.",
    source: "CustomGraph, builder charts only",
  },
  {
    key: "active_users_28d",
    category: "optional",
    window: "28d",
    why: "How many people signed in over four weeks, which is the difference between an install that is running and one that is used.",
    source: "Session.expires, counted distinct by user",
  },
  {
    key: "active_projects_28d",
    category: "optional",
    window: "28d",
    why: "How many projects saw activity over four weeks, which separates a live project from a folder no one opened.",
    source: "Project.updatedAt",
  },

  // --- optional: how they run it ------------------------------------------
  {
    key: "model_providers",
    category: "optional",
    window: "point_in_time",
    why: "Which model providers are configured, by name only. Never a key, never an endpoint, never a deployment name.",
    source: "ModelProvider.provider, distinct",
  },
  {
    key: "storage_backend",
    category: "optional",
    window: "point_in_time",
    why: "Where stored objects go, so a storage problem names the backend it is about.",
    source: "the resolved storage configuration",
  },
  {
    key: "email_configured",
    category: "optional",
    window: "point_in_time",
    why: "Whether the install can send email, because an install that cannot send email cannot invite anyone and will look abandoned.",
    source: "EMAIL_PROVIDER",
  },
  {
    key: "gateway_configured",
    category: "optional",
    window: "point_in_time",
    why: "Whether the AI gateway is set up, which decides whether model traffic is routed or only observed.",
    source: "LW_GATEWAY_BASE_URL",
  },
  {
    key: "ops_health",
    category: "optional",
    window: "point_in_time",
    why: "Whether the install is struggling: waiting and dead jobs, blocked pipelines and parked migrations, counted under LangWatch's own names, so a problem is seen before its users report it.",
    source:
      "OpsHealthService over the ops dashboard snapshot, the process fleet and the migrations overview",
  },
];

/** A count in all three stretches of time. */
function lifetimeAndWindows({
  key,
  why,
  source,
  lifetimeKey,
}: {
  key: string;
  why: string;
  source: string;
  /** Where the lifetime total already had a name on the wire. */
  lifetimeKey?: string;
}): UsageField[] {
  return [
    {
      key: lifetimeKey ?? key,
      category: "optional",
      window: "lifetime",
      why,
      source,
    },
    {
      key: `${key}_7d`,
      category: "optional",
      window: "7d",
      why: `${why} Over the last seven days.`,
      source,
    },
    {
      key: `${key}_28d`,
      category: "optional",
      window: "28d",
      why: `${why} Over the last twenty-eight days.`,
      source,
    },
  ];
}

/** Every field of one category, for the docs page and the checkup screen. */
export function usageFieldsOfCategory(category: UsageFieldCategory): UsageField[] {
  return USAGE_FIELDS.filter((field) => field.category === category);
}

/** The field with this wire name, for a reader checking one; a name the dictionary lacks throws. */
export function getUsageField(key: string): UsageField {
  const field = USAGE_FIELDS.find((candidate) => candidate.key === key);
  if (!field) throw new Error(`the usage report declares no field named ${key}`);
  return field;
}

/** What is never collected, stated rather than implied. */
export const USAGE_NEVER_COLLECTED: readonly string[] = [
  "Trace or span content, in any form",
  "Prompts, whether saved here or sent through the gateway",
  "Dataset contents",
  "Evaluation inputs and outputs",
  "Project names",
  "User names",
  "Email addresses (only the domain after the @, counted)",
  "IP addresses",
  "API keys, model provider keys, or any other credential",
];

const count = z.number().int().nonnegative();

/** Named by our own queue, pipeline and migration names; never a tenant, an id or a message. */
const byOwnName = <T extends z.ZodType>(entry: T) =>
  z.record(z.string().max(200), entry).nullable();

/** The upgrade ledger's summary: our own release names and counts, never a step id or tenant. */
const usageReportUpgradeSchemaDefinition = z.object({
  state: z.string().max(50).describe("The installation state the upgrade reader names."),
  release: z.string().max(100).nullable().describe("The release the ledger records as installed."),
  failed_steps: count.describe("Upgrade steps that failed."),
  failed_targets: count.describe("Targets a failed step failed on."),
  held_tenants: count
    .nullable()
    .describe("Organizations held on an error by an in-place migration. Null where unread."),
});
export interface UsageReportUpgradeSchema extends Named<
  typeof usageReportUpgradeSchemaDefinition
> {}
export const usageReportUpgradeSchema: UsageReportUpgradeSchema =
  usageReportUpgradeSchemaDefinition;
export type UsageReportUpgrade = z.infer<typeof usageReportUpgradeSchema>;

/**
 * The install's ops health: counts the ops dashboard, the process explorer and the
 * migrations page already read. Optional category; a null section is "could not read".
 */
const usageReportOpsHealthSchemaDefinition = z.object({
  snapshot_at: z
    .string()
    .max(40)
    .nullable()
    .describe(
      "When the ops dashboard last measured the queues, so a stale reading is not read as a fresh one. Null where no reading exists yet.",
    ),
  failed_jobs_total: count
    .nullable()
    .describe(
      "Jobs that failed since the install's queue counters began. Two reports apart, the difference is the failures in between.",
    ),
  queues: byOwnName(z.object({ pending_jobs: count, dead_letters: count })).describe(
    "Per queue with anything waiting or dead: jobs waiting, and jobs moved to its dead-letter queue.",
  ),
  pipelines: byOwnName(
    z.object({
      pending_jobs: count,
      blocked_groups: count,
      pending_messages: count,
      dead_letters: count,
      stalled: count,
    }),
  ).describe(
    "Per pipeline with anything waiting, failing or stuck: jobs waiting, groups blocked on a failing projection or subscriber, process messages waiting and dead, and processes whose wake is overdue or whose lease lapsed.",
  ),
  migrations: byOwnName(z.object({ parked: count, rolled_back: count })).describe(
    "Per in-place data migration with a problem: organizations parked on an error, and organizations rolled back.",
  ),
  // A sender older than the summary leaves it out: modules/ops/specs/usage-report-upgrade.feature
  upgrade: usageReportUpgradeSchema
    .nullable()
    .optional()
    .describe(
      "Where the install's release upgrade stands, for the one fleet page. Null where the upgrade ledger could not be read.",
    ),
});
export interface UsageReportOpsHealthSchema extends Named<
  typeof usageReportOpsHealthSchemaDefinition
> {}
export const usageReportOpsHealthSchema: UsageReportOpsHealthSchema =
  usageReportOpsHealthSchemaDefinition;
export type UsageReportOpsHealth = z.infer<typeof usageReportOpsHealthSchema>;

/** A rung of the onboarding ladder: the day first reached, or null on one never reached. */
const ladderDate = z.string().max(40).nullable().optional();

/** One value's own text checked; the values inside it pushed onto `pending` for the caller. */
function ownTextIsWellFormed(value: unknown, pending: unknown[]): boolean {
  if (typeof value === "string") return value.isWellFormed();
  if (Array.isArray(value)) pending.push(...value);
  else if (typeof value === "object" && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      if (!key.isWellFormed()) return false;
      pending.push(entry);
    }
  }
  return true;
}

/** Whether every string in a value, record keys included, is well-formed UTF-16, at any depth. */
function isWellFormedText(value: unknown): boolean {
  // A work list, not recursion: an unknown field nested thousands deep must not overflow the stack.
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    if (!ownTextIsWellFormed(pending.pop(), pending)) return false;
  }
  return true;
}

// Every stat field is optional and an unknown one is stripped, not refused: a
// sender at any version, older or newer than this receiver, has to land.
const usageReportBodySchemaDefinition = z.object({
  event: z.literal(USAGE_REPORT_EVENT),
  // The one field that stays required. Without it there is no install to
  // attribute the report to, and recording it against nothing is worse than
  // refusing it.
  instance_id: z.string().min(1).max(200),
  // The standard block, which every report carries.
  report_schema_version: z.number().optional(),
  version: z.string().max(100).optional(),
  install_method: z.string().max(100).optional(),
  chart_version: z.string().max(100).nullable().optional(),
  hostname: z.string().max(255).nullable().optional(),
  environment: z.string().max(50).optional(),
  first_seen_at: z.string().max(40).nullable().optional(),
  timestamp: z.string().max(40).optional(),

  // The operational block: what it takes to run the service for a customer.
  organizations: z.number().optional(),
  teams: z.number().optional(),
  projects: z.number().optional(),
  users: z.number().optional(),
  auth_method: z.string().max(50).optional(),
  sso_provider: z.string().max(50).nullable().optional(),
  connected: z.boolean().optional(),
  license_key_source: z.enum(["embedded", "override"]).optional(),
  license_key_fingerprint: z.string().max(64).optional(),
  license_id: z.string().max(200).nullable().optional(),
  license_verified: z.boolean().nullable().optional(),

  // Who runs it. Domains with counts, never an address.
  user_email_domains: z.record(z.string().max(255), z.number()).optional(),

  // The onboarding ladder. Null on a rung this install never reached, which
  // is the half of the answer worth having.
  first_project_at: ladderDate,
  first_member_at: ladderDate,
  first_dataset_at: ladderDate,
  first_evaluation_at: ladderDate,
  first_monitor_at: ladderDate,
  first_prompt_at: ladderDate,
  first_workflow_at: ladderDate,
  first_model_provider_at: ladderDate,
  first_annotation_at: ladderDate,
  first_trigger_at: ladderDate,
  first_experiment_at: ladderDate,
  first_gateway_request_at: ladderDate,
  first_instant_eval_run_at: ladderDate,
  first_langy_turn_at: ladderDate,
  first_coding_agent_session_at: ladderDate,

  // What they do. Lifetime, and over the two windows that make a lifetime
  // total mean something.
  totalTraces: z.number().optional(),
  traces_7d: z.number().optional(),
  traces_28d: z.number().optional(),
  totalScenarioEvents: z.number().optional(),
  scenario_runs_7d: z.number().optional(),
  scenario_runs_28d: z.number().optional(),
  annotations: z.number().optional(),
  annotations_7d: z.number().optional(),
  annotations_28d: z.number().optional(),
  annotationQueues: z.number().optional(),
  annotationQueueItems: z.number().optional(),
  annotationScores: z.number().optional(),
  batchEvaluations: z.number().optional(),
  batch_evaluations_7d: z.number().optional(),
  batch_evaluations_28d: z.number().optional(),
  customGraphs: z.number().optional(),
  datasets: z.number().optional(),
  datasets_7d: z.number().optional(),
  datasets_28d: z.number().optional(),
  datasetRecords: z.number().optional(),
  dataset_records_7d: z.number().optional(),
  dataset_records_28d: z.number().optional(),
  experiments: z.number().optional(),
  experiments_7d: z.number().optional(),
  experiments_28d: z.number().optional(),
  prompts: z.number().optional(),
  prompts_7d: z.number().optional(),
  prompts_28d: z.number().optional(),
  monitors: z.number().optional(),
  monitors_7d: z.number().optional(),
  monitors_28d: z.number().optional(),
  triggers: z.number().optional(),
  triggers_7d: z.number().optional(),
  triggers_28d: z.number().optional(),
  workflows: z.number().optional(),
  workflows_7d: z.number().optional(),
  workflows_28d: z.number().optional(),
  spans: z.number().optional(),
  spans_7d: z.number().optional(),
  spans_28d: z.number().optional(),
  gateway_requests: z.number().optional(),
  gateway_requests_7d: z.number().optional(),
  gateway_requests_28d: z.number().optional(),
  gateway_spend_usd: z.number().optional(),
  gateway_spend_usd_7d: z.number().optional(),
  gateway_spend_usd_28d: z.number().optional(),
  instant_eval_runs: z.number().optional(),
  instant_eval_runs_7d: z.number().optional(),
  instant_eval_runs_28d: z.number().optional(),
  instant_eval_judgments: z.number().optional(),
  instant_eval_judgments_7d: z.number().optional(),
  instant_eval_judgments_28d: z.number().optional(),
  instant_eval_judged_results: z.number().optional(),
  instant_eval_judged_results_7d: z.number().optional(),
  instant_eval_judged_results_28d: z.number().optional(),
  online_evaluation_runs_7d: z.number().optional(),
  online_evaluation_errors_7d: z.number().optional(),
  online_evaluations_skipped_7d: z.number().optional(),
  // Any engine name lands, so an install newer than this receiver is not refused.
  online_evaluations_by_engine_7d: byOwnName(
    z.object({ runs: count, errors: count, skipped: count }),
  ).optional(),
  langy_turns: z.number().optional(),
  langy_turns_7d: z.number().optional(),
  langy_turns_28d: z.number().optional(),
  langy_users: z.number().optional(),
  langy_active_users_7d: z.number().optional(),
  langy_active_users_28d: z.number().optional(),
  coding_agent_sessions: z.number().optional(),
  coding_agent_sessions_7d: z.number().optional(),
  coding_agent_sessions_28d: z.number().optional(),
  pull_requests: z.number().optional(),
  pull_requests_7d: z.number().optional(),
  pull_requests_28d: z.number().optional(),
  active_users_28d: z.number().optional(),
  active_projects_28d: z.number().optional(),

  // How they run it. Names only, never a key and never an endpoint.
  model_providers: z.array(z.string().max(50)).max(50).optional(),
  storage_backend: z.string().max(50).optional(),
  email_configured: z.boolean().optional(),
  gateway_configured: z.boolean().optional(),

  // How the install's own machinery is doing: counts under our own names.
  ops_health: usageReportOpsHealthSchema.optional(),
});
export interface UsageReportBodySchema extends Named<typeof usageReportBodySchemaDefinition> {}
// The report becomes an event: a lone surrogate anywhere in it would fail every write of it.
export const usageReportBodySchema: UsageReportBodySchema = usageReportBodySchemaDefinition.refine(
  isWellFormedText,
  { message: "The report carries text that is not well-formed: half of a surrogate pair." },
);

export type UsageReportBody = z.infer<typeof usageReportBodySchema>;

/** How many fields a report carried that this release has no name for. Counted, never forwarded. */
export function countUnknownUsageFields(body: unknown): number {
  if (typeof body !== "object" || body === null) return 0;
  const known = new Set(Object.keys(usageReportBodySchema.shape));
  return Object.keys(body).filter((key) => !known.has(key)).length;
}

/** The wire names a customer switches off with the optional category. */
export function optionalUsageReportKeys(): string[] {
  return usageFieldsOfCategory("optional").map((field) => field.key);
}
