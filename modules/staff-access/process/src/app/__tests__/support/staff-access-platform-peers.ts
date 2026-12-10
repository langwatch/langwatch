/**
 * Stand-in reads for the platform ops functions: the upgrade ledger and serving roster, Langy's
 * mirror setting, monitors, retention, evaluator usage per type and project, project names,
 * PII redaction outcomes and bug report screening; `PlatformPeerState` lets a test move them.
 * @see modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type {
  DataPrivacyApi,
  PiiRedactionOutcomeCount,
  PiiRedactionUsageCount,
} from "@langwatch/data-privacy-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type {
  EvaluationApi,
  EvaluatorProjectUsage,
  EvaluatorProjectUsageQuery,
  EvaluatorTypeUsage,
} from "@langwatch/evaluation-contract";
import type { GatewayApi, GatewayPiiRedactionSpendDay } from "@langwatch/gateway-contract";
import type { LangyApi } from "@langwatch/langy-contract";
import type { Monitor, MonitorApi } from "@langwatch/monitor-contract";
import type {
  BugReportScreeningSummary,
  OpsApi,
  OpsServingProcess,
  OpsUpgradeStatus,
  OpsUpgradeStep,
} from "@langwatch/ops-contract";
import type { ProjectApi, ProjectIdentity } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

const STARTED = Date.parse("2026-11-01T08:00:00Z");
const SEEN = Date.parse("2026-11-02T09:59:00Z");

export type PlatformPeerState = {
  mirrorProjectId: string | null;
  parkedTenants: number;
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
  bugReportScreening: BugReportScreeningSummary;
  bugReportScreeningAsks: { since: number; until: number }[];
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
 * one timeout to Presidio, and one evaluator check. Globex has none tallied.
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
    parkedTenants: 3,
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
    bugReportScreening: bugReportScreening(),
    bugReportScreeningAsks: [],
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

function failedStep(): OpsUpgradeStep {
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
    lastError: "clickhouse_timeout: SELECT from stored_spans for ACME took 30s",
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

const tenantRow = (index: number) => ({
  migrationName: "dataset:move-records",
  tenantId: `project_parked_${String(index).padStart(2, "0")}`,
  status: "parked" as const,
  report: { error: "row too large for ACME" },
  updatedAt: new Date(Date.parse("2026-11-02T09:20:00Z") - index * 60_000),
});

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

export const platformPeers = {
  ops: (
    state: PlatformPeerState,
  ): Pick<
    OpsApi,
    | "getUpgradeStatus"
    | "findServingProcesses"
    | "listUpgradeSteps"
    | "listUpgradeTenants"
    | "summarizeBugReportScreening"
  > => ({
    summarizeBugReportScreening: async (input) => {
      state.bugReportScreeningAsks.push(input);
      return state.bugReportScreening;
    },
    getUpgradeStatus: async () => status(),
    findServingProcesses: async () => serving(),
    listUpgradeSteps: async ({ status: wanted }) => ({
      items: [failedStep(), waitingStep(), doneStep()].filter(
        (step) => wanted === undefined || step.status === wanted,
      ),
      cursor: null,
    }),
    listUpgradeTenants: async ({ step, state: wanted, cursor, limit = 50 }) => {
      const rows = Array.from({ length: state.parkedTenants }, (_, index) => tenantRow(index))
        .filter((row) => step === undefined || row.migrationName === step)
        .filter((row) => wanted === undefined || row.status === wanted);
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
  monitors: (): MonitorApi =>
    createApiFixture<MonitorApi>({
      getAllByIds: async ({ projectId, monitorIds }) =>
        [monitor({ projectId })].filter((found) => monitorIds.includes(found.id)),
    }),
  dataRetention: (): DataRetentionApi =>
    createApiFixture<DataRetentionApi>({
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
    listNamesByIds: async ({ projectIds }) => {
      state.projectNameAsks.push([...projectIds]);
      return projectIds.flatMap((projectId) => projectIdentity(projectId) ?? []);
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
  piiLedger: (state: PlatformPeerState): Pick<GatewayApi, "findPiiRedactionSpendDays"> => ({
    findPiiRedactionSpendDays: async (input) => {
      state.piiLedgerAsks.push(input);
      return {
        days: state.piiLedger.filter((row) => row.day >= input.fromMs && row.day < input.toMs),
        unreadServers: state.piiLedgerServersUnread,
      };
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
