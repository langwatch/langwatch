/**
 * Stand-in reads for the platform ops functions: upgrades, Langy's mirror, monitors, retention,
 * evaluator usage and version coverage, project names, PII redaction, bug report screening, the
 * TriggerSent prune and evaluation alert fires; `PlatformPeerState` lets a test move them.
 * @see modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type {
  AutomationApi,
  AutomationEvaluationAlertFire,
  AutomationEvaluationAlertFireQuery,
  AutomationTriggerSentRetention,
} from "@langwatch/automation-contract";
import type {
  DataPrivacyApi,
  PiiRedactionOutcomeCount,
  PiiRedactionUsageCount,
  ProjectContentDrop,
  StoredContentCount,
  StoredContentQuery,
} from "@langwatch/data-privacy-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { BillingApi, CreditPayerRead } from "@langwatch/enterprise-billing-contract";
import type {
  EvaluationApi,
  EvaluatorProjectUsage,
  EvaluatorProjectUsageQuery,
  EvaluatorTypeUsage,
  EvaluatorTypeUsageQuery,
  EvaluatorVersionCoverageCount,
} from "@langwatch/evaluation-contract";
import type { GatewayApi, GatewayPiiRedactionSpendDay } from "@langwatch/gateway-contract";
import { HandledError } from "@langwatch/handled-error";
import type { LangyApi } from "@langwatch/langy-contract";
import type { LogApi, StoredLogContent } from "@langwatch/log-contract";
import type { MetricApi } from "@langwatch/metric-contract";
import type { Monitor, MonitorApi } from "@langwatch/monitor-contract";
import type {
  BugReportScreeningSummary,
  OpsApi,
  OpsMigrationOverview,
  OpsServingProcess,
  OpsUpgradeStatus,
  OpsUpgradeStep,
  OpsUpgradeStepDetail,
  OpsUpgradeTenantPage,
  OrganizationModelShutdownMail,
} from "@langwatch/ops-contract";
import type { ProjectApi, ProjectIdentity } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";

import { ARCHIVED_PROJECT } from "./staff-access-model-peers.ts";

/** The upgrade reader's refusal of an unknown step, as ops passes it on. */
class StepNotFoundError extends HandledError {}

const STARTED = Date.parse("2026-11-01T08:00:00Z");
const SEEN = Date.parse("2026-11-02T09:59:00Z");

type UpgradeTenantRow = OpsUpgradeTenantPage["items"][number];

/** What the three stores answer for one project; a store left out holds nothing. */
type StoredContentAnswers = {
  logs?: StoredLogContent | "fails";
  metrics?: StoredContentCount | "fails";
  spans?: StoredContentCount | "fails";
};

const NOTHING_STORED: StoredContentCount = { records: 0, recordsSinceChange: 0, oldestAt: null };

export type PlatformPeerState = {
  mirrorProjectId: string | null;
  /** Why the monitor every project holds paused itself; null for a high error rate. */
  monitorPausedCause: string | null;
  parkedTenants: number;
  /** Steps the ledger holds beside the failed, the waiting and the done one. */
  upgradeSteps: OpsUpgradeStep[];
  /** Tenant rows beside the parked ones. */
  upgradeTenants: UpgradeTenantRow[];
  upgradeTargets: Record<string, OpsUpgradeStepDetail["targets"]>;
  usageAsks: { since: number; until: number }[];
  /** The project ids each Langy turn-outcome read asked for. */
  langyProjectAsks: string[][];
  /** Each project's runs of an evaluator type, keyed by the type, busiest first. */
  typeRuns: Record<string, EvaluatorProjectUsage[]>;
  typeRunAsks: EvaluatorProjectUsageQuery[];
  /** Each project's monitors, as the monitor module lists them. */
  typeMonitors: Record<string, Monitor[]>;
  /** The project ids each project names read asked for. */
  projectNameAsks: string[][];
  piiOutcomes: PiiRedactionOutcomeCount[];
  piiOutcomeAsks: { since: number; until: number }[];
  piiUsage: PiiRedactionUsageCount[];
  piiUsageAsks: { since: number; until: number }[];
  piiLedger: GatewayPiiRedactionSpendDay[];
  piiLedgerAsks: { fromMs: number; toMs: number }[];
  piiLedgerServersUnread: number;
  /** Who pays per organization, as billing answers; "fails" makes its read throw. */
  creditPayers: Record<string, CreditPayerRead | "fails">;
  creditPayerAsks: string[];
  bugReportScreening: BugReportScreeningSummary;
  bugReportScreeningAsks: { since: number; until: number }[];
  versionCoverage: EvaluatorVersionCoverageCount;
  versionCoverageAsks: EvaluatorTypeUsageQuery[];
  triggerSentRetention: AutomationTriggerSentRetention;
  /** Every evaluation alert fire, newest or not; the peer filters and orders them. */
  alertFires: AutomationEvaluationAlertFire[];
  alertFireAsks: AutomationEvaluationAlertFireQuery[];
  /** Each fired trace's start (epoch ms), by trace id. */
  traceStarts: Record<string, number>;
  traceStartAsks: { projectId: string; traceIds: string[]; from: number; to: number }[];
  /** Organizations holding a rule that drops content. */
  droppingOrganizations: string[];
  /** What each project drops; one missing here drops nothing. */
  contentDrops: ProjectContentDrop[];
  /** Each project's stored records that hold dropped content; "fails" makes that store throw. */
  storedContent: Record<string, StoredContentAnswers>;
  storedContentAsks: ({ store: keyof StoredContentAnswers } & StoredContentQuery)[];
  /** What the ops module answers about a model shutdown email, and the organizations asked for. */
  shutdownMails: OrganizationModelShutdownMail[];
  shutdownMailAsks: (readonly string[])[];
};

export const PII_TYPE = "presidio/pii_detection";
const DAY_MS = 24 * 60 * 60 * 1000;
const PII_DAY = Date.parse("2026-10-30T00:00:00Z");

/** ACME's project ran the PII type from a monitor and as a guardrail; Globex's from the API. */
function piiTypeRuns(): EvaluatorProjectUsage[] {
  return [
    {
      projectId: "org_acme_project",
      runs: 120,
      errors: 6,
      lastRunAt: Date.parse("2026-11-02T09:00:00Z"),
      evaluators: [
        { evaluatorId: "guardrail_acme", guardrail: true },
        { evaluatorId: "monitor_pii", guardrail: false },
      ],
    },
    {
      projectId: "org_globex_project",
      runs: 30,
      errors: 0,
      lastRunAt: Date.parse("2026-11-01T09:00:00Z"),
      evaluators: [{ evaluatorId: "evaluator_globex", guardrail: false }],
    },
  ];
}

/** ACME's Strict batches on two days: answered, held, and fallbacks with two reasons. */
function piiOutcomes(): PiiRedactionOutcomeCount[] {
  return [
    { day: PII_DAY, organizationId: "org_acme", outcome: "ok", batches: 90 },
    { day: PII_DAY, organizationId: "org_acme", outcome: "held", batches: 10 },
    { day: PII_DAY, organizationId: "org_acme", outcome: "timeout", batches: 4 },
    { day: PII_DAY + DAY_MS, organizationId: "org_acme", outcome: "ok", batches: 50 },
    { day: PII_DAY + DAY_MS, organizationId: "org_acme", outcome: "breaker_open", batches: 2 },
    { day: PII_DAY + DAY_MS, organizationId: "org_globex", outcome: "ok", batches: 7 },
  ];
}

/** One tallied usage row with no sizes but its batches; a test spreads in the sizes it needs. */
function usageRow(
  row: Pick<PiiRedactionUsageCount, "day" | "organizationId" | "use" | "outcome" | "batches"> &
    Partial<PiiRedactionUsageCount>,
): PiiRedactionUsageCount {
  return {
    texts: 0,
    characters: 0,
    calls: 0,
    heldTexts: 0,
    heldCalls: 0,
    oversizedBatches: 0,
    ...row,
  };
}

/**
 * ACME's tallied usage on the first PII day: Strict spans answered in split calls, one held,
 * one timeout to Presidio, one evaluator check, guardrails and refused API calls.
 */
function piiUsage(): PiiRedactionUsageCount[] {
  const acme = { day: PII_DAY, organizationId: "org_acme" };
  return [
    usageRow({
      ...acme,
      use: "trace_masking",
      outcome: "ok",
      batches: 3,
      texts: 9,
      characters: 30_000,
      calls: 8,
      heldCalls: 1,
      oversizedBatches: 2,
    }),
    usageRow({
      ...acme,
      use: "trace_masking",
      outcome: "held",
      batches: 1,
      texts: 2,
      characters: 500,
      heldTexts: 2,
    }),
    usageRow({
      ...acme,
      use: "trace_masking",
      outcome: "timeout",
      batches: 1,
      texts: 1,
      characters: 4_000,
      calls: 1,
    }),
    usageRow({
      ...acme,
      use: "evaluator",
      outcome: "ok",
      batches: 1,
      texts: 1,
      characters: 200,
      calls: 1,
    }),
    usageRow({
      ...acme,
      use: "guardrail",
      outcome: "ok",
      batches: 4,
      texts: 4,
      characters: 320,
      calls: 4,
    }),
    usageRow({
      ...acme,
      use: "gateway",
      outcome: "price_not_accepted",
      batches: 2,
      texts: 2,
      characters: 90,
    }),
  ];
}

/** The model's ledger: ACME billed on both PII days, Globex free-listed but costlier, one gone. */
function piiLedger(): GatewayPiiRedactionSpendDay[] {
  return [
    {
      day: PII_DAY,
      organizationId: "org_acme",
      batches: 5,
      texts: 12,
      characters: 30_700,
      freeCharacters: 0,
      priceNanoUsd: 15_350_000,
      costNanoUsd: 2_000_000,
    },
    {
      day: PII_DAY + DAY_MS,
      organizationId: "org_acme",
      batches: 1,
      texts: 1,
      characters: 100,
      freeCharacters: 0,
      priceNanoUsd: 50_000,
      costNanoUsd: 100_000,
    },
    {
      day: PII_DAY + DAY_MS,
      organizationId: "org_globex",
      batches: 40,
      texts: 40,
      characters: 400_000,
      freeCharacters: 400_000,
      priceNanoUsd: 0,
      costNanoUsd: 90_000_000,
    },
    {
      day: PII_DAY + DAY_MS,
      organizationId: "org_gone",
      batches: 1,
      texts: 1,
      characters: 10,
      freeCharacters: 0,
      priceNanoUsd: 5_000,
      costNanoUsd: 1_000,
    },
  ];
}

export function platformPeerState(): PlatformPeerState {
  return {
    mirrorProjectId: "project_langy_mirror",
    monitorPausedCause: null,
    parkedTenants: 3,
    upgradeSteps: [],
    upgradeTenants: [],
    upgradeTargets: {},
    usageAsks: [],
    langyProjectAsks: [],
    typeRuns: { [PII_TYPE]: piiTypeRuns() },
    typeRunAsks: [],
    typeMonitors: {
      org_acme_project: [
        monitor({ id: "monitor_pii", checkType: PII_TYPE, enabled: true }),
        monitor({ id: "monitor_pii_paused", checkType: PII_TYPE, executionMode: "AS_GUARDRAIL" }),
        monitor({ id: "monitor_tone", enabled: true }),
      ],
    },
    projectNameAsks: [],
    piiOutcomes: piiOutcomes(),
    piiOutcomeAsks: [],
    piiUsage: piiUsage(),
    piiUsageAsks: [],
    piiLedger: piiLedger(),
    piiLedgerAsks: [],
    piiLedgerServersUnread: 0,
    creditPayers: {
      org_acme: { payer: "credits", balanceNanoUsd: 4_000_000_000 },
      org_globex: { payer: "monthly_bill", balanceNanoUsd: 0 },
    },
    creditPayerAsks: [],
    bugReportScreening: bugReportScreening(),
    bugReportScreeningAsks: [],
    versionCoverage: versionCoverage(),
    versionCoverageAsks: [],
    triggerSentRetention: triggerSentRetention(),
    alertFires: alertFires(),
    alertFireAsks: [],
    traceStarts: traceStarts(),
    traceStartAsks: [],
    droppingOrganizations: [],
    contentDrops: [],
    storedContent: {},
    storedContentAsks: [],
    shutdownMails: [],
    shutdownMailAsks: [],
  };
}

/** A mostly versioned LLM judge, a never versioned type, and two custom checks read as workflow. */
function versionCoverage(): EvaluatorVersionCoverageCount {
  const row = (evaluatorType: string, runs: number, versionedRuns: number, mixed = 0) => ({
    evaluatorType,
    runs,
    versionedRuns,
    unversionedRuns: runs - versionedRuns,
    evaluators: 2,
    versionedEvaluators: versionedRuns > 0 ? 2 : 0,
    mixedEvaluators: mixed,
  });
  return {
    types: [
      row("langevals/llm_boolean", 100, 90, 1),
      row("presidio/pii_detection", 40, 0),
      row("custom/ACME tone check (v2)", 6, 6),
      row("custom/ACME second check", 4, 0),
    ],
    unreadServers: 1,
  };
}

function triggerSentRetention(): AutomationTriggerSentRetention {
  return {
    retentionDays: 90,
    lastWakeAt: Date.parse("2026-11-02T03:00:00Z"),
    nextWakeAt: Date.parse("2026-11-03T03:00:00Z"),
    prunes: { dispatched: 6, pending: 1, retrying: 0, dead: 0 },
    lastFinishedPruneAt: Date.parse("2026-11-02T03:00:00Z"),
    rows: 5_000,
    expiredRows: 12,
    prunableRows: 0,
    oldestRowAt: Date.parse("2026-07-20T10:00:00Z"),
  };
}

const fire = (projectId: string, triggerId: string, traceId: string, firedAt: string) => ({
  projectId,
  triggerId,
  traceId,
  firedAt: Date.parse(firedAt),
});

/**
 * ACME's alerts on fresh traces (2 and 30 minutes old) and one 3 hours old; Globex's on a trace a
 * week old and on one with no summary. One fire falls before the range a test asks.
 */
function alertFires(): AutomationEvaluationAlertFire[] {
  return [
    fire("org_acme_project", "trigger_a", "trace_fresh", "2026-11-02T09:00:00Z"),
    fire("org_acme_project", "trigger_a", "trace_slow", "2026-11-02T09:00:00Z"),
    fire("org_acme_project", "trigger_b", "trace_hours", "2026-11-01T12:00:00Z"),
    fire("org_globex_project", "trigger_g", "trace_week", "2026-11-01T12:00:00Z"),
    fire("org_globex_project", "trigger_g", "trace_gone", "2026-11-01T13:00:00Z"),
    fire("org_globex_project", "trigger_g", "trace_before", "2026-10-20T13:00:00Z"),
  ];
}

function traceStarts(): Record<string, number> {
  return {
    trace_fresh: Date.parse("2026-11-02T08:58:00Z"),
    trace_slow: Date.parse("2026-11-02T08:30:00Z"),
    trace_hours: Date.parse("2026-11-01T09:00:00Z"),
    trace_week: Date.parse("2026-10-25T12:00:00Z"),
    trace_before: Date.parse("2026-10-20T12:00:00Z"),
  };
}

/** A flood from one caller repeating one title shape, beside two ordinary reports. */
function bugReportScreening(): BugReportScreeningSummary {
  return {
    reports: 14,
    truncated: false,
    byVerdict: { ok: 2, suspicious: 12 },
    byReason: { repeated_shape: 10, caller_daily_volume: 2, no_linked_project: 13 },
    linked: 1,
    unlinked: 13,
    callers: [
      { callerBucket: "aaaa000011112222", reports: 1, suspicious: 0 },
      { callerBucket: "ffff000011112222", reports: 12, suspicious: 12 },
      { callerBucket: "bbbb000011112222", reports: 1, suspicious: 0 },
    ],
    titleShapes: [
      { titleFingerprint: "1234abcd1234abcd", reports: 12, callers: 4 },
      { titleFingerprint: "9876fedc9876fedc", reports: 2, callers: 2 },
    ],
  };
}

export function failedStep(): OpsUpgradeStep {
  return {
    id: "trace:backfill-costs",
    kind: "data",
    release: "3.24.0",
    mode: "blocking",
    status: "failed",
    statusLabel: "Failed",
    owner: "trace",
    description: "Backfills the cost column on ACME's spans",
    finishBy: null,
    recorded: true,
    inferred: false,
    attempt: 2,
    lastError: "query_timeout: SELECT from stored_spans for ACME took 30s",
    report: { done: 4 },
    progress: null,
    waitingOn: [],
    runId: "run_1",
    startedAt: "2026-11-02T09:00:00.000Z",
    finishedAt: "2026-11-02T09:10:00.000Z",
    updatedAt: "2026-11-02T09:10:00.000Z",
  };
}

function waitingStep(): OpsUpgradeStep {
  return {
    ...failedStep(),
    id: "api-key:release-old-grants",
    mode: "background",
    status: "pending",
    statusLabel: "Waiting",
    owner: "api-key",
    attempt: 0,
    lastError: null,
    report: { cursor: "key_of_ACME" },
    waitingOn: [
      {
        role: "worker",
        image: "ghcr.io/langwatch/langwatch:3.23.0",
        release: "3.23.0",
        lastSeenAt: "2026-11-02T09:59:00.000Z",
      },
    ],
    runId: null,
    startedAt: null,
    finishedAt: null,
  };
}

function doneStep(): OpsUpgradeStep {
  return { ...failedStep(), id: "trace:add-cost-column", status: "done", lastError: null };
}

function status(): OpsUpgradeStatus {
  return {
    state: "failed",
    label: "Upgrade failed",
    tone: "red",
    reason: "trace:backfill-costs failed on host ip-10-0-0-1",
    summary: "One step failed",
    installed: "3.23.0",
    origin: "image",
    image: "ghcr.io/langwatch/langwatch:3.24.0",
    lease: null,
    lastRun: {
      id: "run_1",
      kind: "upgrade",
      release: "3.24.0",
      startedAt: "2026-11-02T09:00:00.000Z",
      finishedAt: "2026-11-02T09:10:00.000Z",
      outcome: "failed",
    },
    counts: { done: 12, failed: 1, "Waiting On Writers": 2 },
    failedStepIds: ["trace:backfill-costs"],
    failedTargets: 1,
    deprecations: [],
    version: { kind: "development", containsRelease: "3.24.0", commit: "abc1234def" },
    latestRelease: null,
    notices: [],
  };
}

function serving(): OpsServingProcess[] {
  return [
    {
      role: "api",
      image: "ghcr.io/langwatch/langwatch:3.24.0@sha256:feed",
      release: "3.24.0",
      startedAt: STARTED + 60_000,
      lastSeenAt: SEEN,
    },
    {
      role: "api",
      image: "ghcr.io/langwatch/langwatch:3.24.0",
      release: "3.24.0",
      startedAt: STARTED,
      lastSeenAt: SEEN - 30_000,
    },
    {
      role: "worker",
      image: "ghcr.io/langwatch/langwatch:3.24.0",
      release: "3.24.0",
      startedAt: STARTED,
      lastSeenAt: SEEN,
    },
  ];
}

const upgradeStepsOf = (state: PlatformPeerState): OpsUpgradeStep[] => [
  failedStep(),
  waitingStep(),
  doneStep(),
  ...state.upgradeSteps,
];

const tenantRow = (index: number): UpgradeTenantRow => ({
  migrationName: "dataset:move-records",
  tenantId: `project_parked_${String(index).padStart(2, "0")}`,
  status: "parked" as const,
  report: { error: "row too large for ACME" },
  updatedAt: new Date(Date.parse("2026-11-02T09:20:00Z") - index * 60_000),
});

let parkedRows: UpgradeTenantRow[] = [];

/** Each tenant step's own counts over the rows the state holds, as ops' overview rolls them up. */
function overviewsOf(state: PlatformPeerState): OpsMigrationOverview[] {
  const rows = [...parkedRowsOf(state.parkedTenants), ...state.upgradeTenants];
  return [...new Set(rows.map((row) => row.migrationName))].map((name) => {
    const own = rows.filter((row) => row.migrationName === name);
    const count = (status: UpgradeTenantRow["status"]) =>
      own.filter((row) => row.status === status).length;
    return {
      name,
      title: "Moves ACME's records",
      description: "Moves ACME's records",
      requiresOperatorConfirmation: false,
      availableOnThisInstallation: true,
      enrolledAutomatically: true,
      tenant: "organization",
      migratedIsSteady: true,
      counts: {
        migrated: count("migrated"),
        finalized: count("finalized"),
        parked: count("parked"),
        rolled_back: count("rolled_back"),
      },
      waitingOnPerson: 0,
      enrollment: null,
      attention: own.filter((row) => row.heldReason !== undefined).slice(0, 20),
    };
  });
}

/** The first `count` parked rows, built once: a read walks them a page at a time. */
function parkedRowsOf(count: number): UpgradeTenantRow[] {
  if (parkedRows.length !== count) {
    parkedRows = Array.from({ length: count }, (_, index) => tenantRow(index));
  }
  return parkedRows;
}

function monitor(overrides: Partial<Monitor>): Monitor {
  return {
    id: "monitor_1",
    projectId: "org_acme_project",
    experimentId: null,
    evaluatorId: null,
    checkType: "langevals/llm_boolean",
    name: "ACME tone check",
    slug: "acme-tone-check",
    executionMode: "ON_MESSAGE",
    enabled: false,
    preconditions: [],
    parameters: {},
    mappings: null,
    sample: 1,
    level: "trace",
    threadIdleTimeout: null,
    createdAt: new Date("2026-10-01T00:00:00Z"),
    updatedAt: new Date("2026-11-02T07:00:00Z"),
    autoPausedAt: new Date("2026-11-02T07:00:00Z"),
    autoPausedReason: "Most evaluations errored",
    createdById: "user_creator",
    ...overrides,
  } as Monitor;
}

/** A project of one of the world's organizations, `<organization id>_project`. */
function projectIdentity(projectId: string): ProjectIdentity | undefined {
  const organizationId = projectId.endsWith("_project") ? projectId.slice(0, -8) : undefined;
  if (organizationId === undefined || !organizationId.startsWith("org_")) return undefined;
  return {
    id: projectId,
    name: "Support agent",
    slug: `${organizationId.slice(4)}-support`,
    teamId: `${organizationId}_team`,
    organizationId,
    isPersonal: false,
    ownerUserId: null,
    kind: "application",
  };
}

function storedAnswerOf<Store extends keyof StoredContentAnswers>({
  state,
  input,
  store,
  nothing,
}: {
  state: PlatformPeerState;
  input: StoredContentQuery;
  store: Store;
  nothing: Exclude<Required<StoredContentAnswers>[Store], "fails">;
}): Exclude<Required<StoredContentAnswers>[Store], "fails"> {
  state.storedContentAsks.push({ store, ...input });
  const answer: StoredContentAnswers[Store] = state.storedContent[input.projectId]?.[store];
  if (answer === "fails") throw new Error(`${store} store unavailable`);
  return (answer as typeof nothing | undefined) ?? nothing;
}

export const platformPeers = {
  ops: (
    state: PlatformPeerState,
  ): Pick<
    OpsApi,
    | "getUpgradeStatus"
    | "findServingProcesses"
    | "listUpgradeSteps"
    | "getUpgradeStep"
    | "listUpgradeTenants"
    | "listSystemMigrations"
    | "summarizeBugReportScreening"
    | "findModelShutdownOrganizations"
    | "findModelShutdownMailRecipients"
  > => ({
    findModelShutdownOrganizations: async ({ shutdownDate }) => ({
      models: shutdownDate === "2027-04-01" ? ["openai/gpt-5.4-nano"] : [],
      organizationIds:
        shutdownDate === "2027-04-01"
          ? state.shutdownMails.map(({ organizationId }) => organizationId)
          : [],
    }),
    findModelShutdownMailRecipients: async ({ organizationIds }) => {
      state.shutdownMailAsks.push(organizationIds);
      return {
        organizations: state.shutdownMails.filter(({ organizationId }) =>
          organizationIds.includes(organizationId),
        ),
        unread: [],
      };
    },
    summarizeBugReportScreening: async (input) => {
      state.bugReportScreeningAsks.push(input);
      return state.bugReportScreening;
    },
    getUpgradeStatus: async () => status(),
    findServingProcesses: async () => serving(),
    listUpgradeSteps: async ({ status: wanted }) => ({
      items: upgradeStepsOf(state).filter((step) => wanted === undefined || step.status === wanted),
      cursor: null,
    }),
    getUpgradeStep: async ({ id }) => {
      const step = upgradeStepsOf(state).find((each) => each.id === id);
      if (!step)
        throw new StepNotFoundError("upgrade_not_found", "No such step", { httpStatus: 404 });
      return { ...step, logTail: [], targets: state.upgradeTargets[id] ?? [] };
    },
    listSystemMigrations: async () => overviewsOf(state),
    listUpgradeTenants: async ({ step, state: wanted, heldOnly, cursor, limit = 50 }) => {
      const rows = [...parkedRowsOf(state.parkedTenants), ...state.upgradeTenants]
        .filter((row) => step === undefined || row.migrationName === step)
        .filter((row) => wanted === undefined || row.status === wanted)
        .filter((row) => !heldOnly || row.heldReason !== undefined);
      const offset = cursor ? Number(cursor) : 0;
      const next = offset + limit;
      return {
        items: rows.slice(offset, next),
        cursor: next < rows.length ? String(next) : null,
      };
    },
  }),
  mirror: (state: PlatformPeerState): Pick<LangyApi, "getMirrorSettings"> => ({
    getMirrorSettings: () => ({ projectId: state.mirrorProjectId }),
  }),
  monitors: (state: PlatformPeerState): MonitorApi =>
    createApiFixture<MonitorApi>({
      getAllByIds: async ({ projectId, monitorIds }) =>
        [monitor({ projectId, autoPausedCause: state.monitorPausedCause })].filter((found) =>
          monitorIds.includes(found.id),
        ),
    }),
  dataRetention: (
    storedRetention: Partial<Pick<DataRetentionApi, "countStoredRetention">> = {},
  ): DataRetentionApi =>
    createApiFixture<DataRetentionApi>({
      ...storedRetention,
      getResolvedForProject: async () => ({ traces: 30, scenarios: 90, experiments: 180 }),
      getRetroactiveMutationProgress: async () => [
        {
          mutationId: "mutation_1",
          table: "stored_spans",
          isDone: false,
          partsToDo: 4,
          createTime: "2026-11-02T08:00:00Z",
          category: "traces",
        },
        {
          mutationId: "mutation_0",
          table: "stored_spans",
          isDone: true,
          partsToDo: 0,
          createTime: "2026-10-02T08:00:00Z",
          category: "traces",
        },
      ],
    }),
  typeRuns: (state: PlatformPeerState): Pick<EvaluationApi, "countEvaluatorRunsByProject"> => ({
    countEvaluatorRunsByProject: async (input) => {
      state.typeRunAsks.push(input);
      return { projects: state.typeRuns[input.evaluatorType] ?? [], truncated: false };
    },
  }),
  projectNames: (state: PlatformPeerState): Pick<ProjectApi, "listNamesByIds"> => ({
    listNamesByIds: async ({ projectIds, liveOnly }) => {
      state.projectNameAsks.push([...projectIds]);
      return projectIds
        .filter((projectId) => !liveOnly || projectId !== ARCHIVED_PROJECT)
        .flatMap((projectId) => projectIdentity(projectId) ?? []);
    },
  }),
  piiOutcomes: (
    state: PlatformPeerState,
  ): Pick<DataPrivacyApi, "countPiiRedactionOutcomes" | "findPiiRedactionUsage"> => ({
    countPiiRedactionOutcomes: async (input) => {
      state.piiOutcomeAsks.push(input);
      return state.piiOutcomes.filter(
        (row) => row.day >= input.since - (input.since % DAY_MS) && row.day < input.until,
      );
    },
    findPiiRedactionUsage: async (input) => {
      state.piiUsageAsks.push(input);
      return state.piiUsage.filter(
        (row) => row.day >= input.since - (input.since % DAY_MS) && row.day < input.until,
      );
    },
  }),
  contentDrops: (
    state: PlatformPeerState,
  ): Pick<DataPrivacyApi, "findOrganizationsDroppingContent" | "findProjectContentDrops"> => ({
    findOrganizationsDroppingContent: async ({ organizationIds }) =>
      organizationIds.filter((id) => state.droppingOrganizations.includes(id)),
    findProjectContentDrops: async ({ projectIds }) =>
      state.contentDrops.filter((drop) => projectIds.includes(drop.projectId)),
  }),
  storedLogs: (state: PlatformPeerState): Pick<LogApi, "countStoredLogContent"> => ({
    countStoredLogContent: async (input) =>
      storedAnswerOf({
        state,
        input,
        store: "logs",
        nothing: { codingAgents: NOTHING_STORED, otherApps: NOTHING_STORED },
      }),
  }),
  storedMetrics: (state: PlatformPeerState): Pick<MetricApi, "countStoredMetricContent"> => ({
    countStoredMetricContent: async (input) =>
      storedAnswerOf({ state, input, store: "metrics", nothing: NOTHING_STORED }),
  }),
  storedSpans: (state: PlatformPeerState): Pick<TraceApi, "countStoredSpanContent"> => ({
    countStoredSpanContent: async (input) =>
      storedAnswerOf({ state, input, store: "spans", nothing: NOTHING_STORED }),
  }),
  creditPayers: (state: PlatformPeerState): Pick<BillingApi, "getCreditPayer"> => ({
    getCreditPayer: async ({ organizationId }) => {
      state.creditPayerAsks.push(organizationId);
      const answer = state.creditPayers[organizationId] ?? { payer: "none", balanceNanoUsd: 0 };
      if (answer === "fails") throw new Error("billing unavailable");
      return answer;
    },
  }),
  piiLedger: (state: PlatformPeerState): Pick<GatewayApi, "findPiiRedactionSpendDays"> => ({
    findPiiRedactionSpendDays: async (input) => {
      state.piiLedgerAsks.push(input);
      return {
        days: state.piiLedger.filter((row) => row.day >= input.fromMs && row.day < input.toMs),
        unreadServers: state.piiLedgerServersUnread,
      };
    },
  }),
  versionCoverage: (
    state: PlatformPeerState,
  ): Pick<EvaluationApi, "countEvaluatorVersionCoverage"> => ({
    countEvaluatorVersionCoverage: async (input) => {
      state.versionCoverageAsks.push(input);
      return state.versionCoverage;
    },
  }),
  automations: (
    state: PlatformPeerState,
  ): Pick<AutomationApi, "getTriggerSentRetention" | "findEvaluationAlertFires"> => ({
    getTriggerSentRetention: async () => state.triggerSentRetention,
    findEvaluationAlertFires: async (input) => {
      state.alertFireAsks.push(input);
      return state.alertFires
        .filter((row) => row.firedAt >= input.since && row.firedAt < input.until)
        .toSorted((a, b) => b.firedAt - a.firedAt)
        .slice(0, input.limit);
    },
  }),
  traceStarts: (state: PlatformPeerState): Pick<TraceApi, "findTraceStartTimes"> => ({
    findTraceStartTimes: async ({ projectId, traceIds, occurredAt }) => {
      state.traceStartAsks.push({ projectId, traceIds: [...traceIds], ...occurredAt });
      return traceIds.flatMap((traceId) => {
        const startedAt = state.traceStarts[traceId];
        if (startedAt === undefined) return [];
        if (startedAt < occurredAt.from || startedAt > occurredAt.to) return [];
        return [{ traceId, startedAt }];
      });
    },
  }),
  evaluatorUsage: (state: PlatformPeerState): Pick<EvaluationApi, "countEvaluatorUsageByType"> => ({
    countEvaluatorUsageByType: async (input): Promise<EvaluatorTypeUsage[]> => {
      state.usageAsks.push(input);
      return [
        {
          evaluatorType: "langevals/llm_boolean",
          projects: 12,
          runs: 900,
          errors: 40,
          skipped: 5,
          errorsByCode: [{ code: "provider_rate_limited", count: 40 }],
        },
        {
          evaluatorType: "custom/ACME tone check (v2)",
          projects: 1,
          runs: 3,
          errors: 0,
          skipped: 0,
          errorsByCode: [],
        },
      ];
    },
  }),
};
