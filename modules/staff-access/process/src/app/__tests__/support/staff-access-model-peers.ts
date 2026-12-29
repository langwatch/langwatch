import type {
  EvaluatorModelUse,
  EvaluatorPromptConditions,
  EvaluatorPromptConditionsQuery,
} from "@langwatch/evaluator-contract";
import type { GatewayAttachedGuardrail } from "@langwatch/gateway-contract";
import type {
  MonitorModelRun,
  MonitorModelRunQuery,
  MonitorPromptConditions,
  MonitorPromptConditionsQuery,
} from "@langwatch/monitor-contract";
import type { TraceApi } from "@langwatch/trace-contract";

/**
 * What is saved on GPT-5 (shut down 11 December 2026), GPT-5.4 nano (1 April 2027) and
 * GPT-5.4, which has no shutdown date, as the owning modules count it for models.shutdown_usage.
 */
const PROJECTS = { acme: "org_acme_project", globex: "org_globex_project" } as const;

const asked = <Row extends { model: string }>(rows: readonly Row[], models: readonly string[]) =>
  rows.filter((row) => models.includes(row.model));

/** Projects the owners still count rows for, though nothing in them runs. */
export const ARCHIVED_PROJECT = "org_archived_project";
const DELETED_PROJECT = "project_deleted";

/** The version an evaluator is pinned to; a later one is published on another model. */
const PINNED_VERSION = "workflow_version_pinned";

export const modelPeers = {
  pinnedVersions: async () => [PINNED_VERSION],
  evaluators: async ({ models }: { models: readonly string[] }) =>
    asked(
      [
        { model: "openai/gpt-5", projectId: PROJECTS.acme, evaluators: 2 },
        { model: "openai/gpt-5.4-nano", projectId: PROJECTS.acme, evaluators: 1 },
        { model: "openai/gpt-5.4-nano", projectId: PROJECTS.globex, evaluators: 3 },
        { model: "openai/gpt-5.4", projectId: PROJECTS.acme, evaluators: 9 },
        { model: "openai/gpt-5.4-nano", projectId: ARCHIVED_PROJECT, evaluators: 5 },
      ],
      models,
    ),
  monitors: async ({ models }: { models: readonly string[] }) =>
    asked([{ model: "openai/gpt-5.4-nano", projectId: PROJECTS.acme, monitors: 1 }], models),
  prompts: async ({ models }: { models: readonly string[] }) =>
    asked([{ model: "openai/gpt-5.4-nano", projectId: PROJECTS.globex, prompts: 4 }], models),
  workflows: async (input: { models: readonly string[]; pinnedVersionIds: readonly string[] }) =>
    asked(
      [
        { model: "openai/gpt-5", projectId: DELETED_PROJECT, workflows: 1 },
        { model: "openai/gpt-5", projectId: ARCHIVED_PROJECT, workflows: 1 },
        ...(input.pinnedVersionIds.includes(PINNED_VERSION)
          ? [{ model: "openai/gpt-5", projectId: PROJECTS.globex, workflows: 1 }]
          : []),
      ],
      input.models,
    ),
  defaults: async ({ models }: { models: readonly string[] }) =>
    asked([{ model: "openai/gpt-5.4-nano", organizationId: "org_initech", configs: 1 }], models),
};

export type ModelRunState = {
  /** Projects with no trace since November 2026 and no evaluation. */
  quiet: Set<string>;
  /** Whether the monitors are the two on one evaluator instead of the usual ones. */
  hasTwoGuardrailMonitors: boolean;
  /** Projects whose traces the store cannot read. */
  unreadable: Set<string>;
  traceAsks: string[][];
  monitorAsks: MonitorModelRunQuery[];
  workflowAsks: { publishedOnly?: boolean }[];
};

export function modelRunState(): ModelRunState {
  return {
    quiet: new Set(),
    hasTwoGuardrailMonitors: false,
    unreadable: new Set(),
    traceAsks: [],
    monitorAsks: [],
    workflowAsks: [],
  };
}

const NANO = "openai/gpt-5.4-nano";
const RUNS: EvaluatorModelUse[] = [
  {
    model: NANO,
    projectId: PROJECTS.acme,
    evaluatorId: "judge_labelled",
    isLatest: false,
    labels: ["production"],
    otherLabels: [],
  },
  {
    model: NANO,
    projectId: PROJECTS.acme,
    evaluatorId: "judge_latest",
    isLatest: true,
    labels: [],
    otherLabels: ["staging"],
  },
  {
    model: "openai/gpt-5",
    projectId: PROJECTS.globex,
    evaluatorId: "judge_gateway",
    isLatest: true,
    labels: [],
    otherLabels: [],
  },
  {
    model: "openai/gpt-5",
    projectId: ARCHIVED_PROJECT,
    evaluatorId: "judge_archived",
    isLatest: true,
    labels: [],
    otherLabels: [],
  },
];

const online = (evaluatorId: string, evaluatorLabel: string | null): MonitorModelRun => ({
  projectId: PROJECTS.acme,
  evaluatorId,
  evaluatorLabel,
  isGuardrail: false,
  isOnOwnSettings: false,
  ownModels: [],
});

const MONITORS: MonitorModelRun[] = [
  online("judge_labelled", "production"),
  online("judge_labelled", null),
  online("judge_latest", null),
  online("judge_latest", "staging"),
  {
    ...online("judge_own", null),
    isGuardrail: true,
    isOnOwnSettings: true,
    ownModels: [NANO],
  },
  // On its own settings, which run another model, whatever the saved evaluator's latest runs.
  { ...online("judge_latest", null), isOnOwnSettings: true },
  { ...online("judge_archived", null), projectId: ARCHIVED_PROJECT },
];

/** Two guardrail monitors on one evaluator, oldest first: the gateway runs the older one. */
const OLDER_GUARDRAIL = { ...online("judge_two_monitors", null), isGuardrail: true };
const NEWER_GUARDRAIL = { ...OLDER_GUARDRAIL, isOnOwnSettings: true, ownModels: [NANO] };

const attachedTo = (
  evaluatorId: string,
  fields: Partial<GatewayAttachedGuardrail> = {},
): GatewayAttachedGuardrail => ({
  projectId: PROJECTS.acme,
  evaluatorId,
  evaluatorLabel: null,
  direction: "PRE",
  usesMonitor: true,
  ...fields,
});
const GUARDRAILS: GatewayAttachedGuardrail[] = [
  // Attached directly to an LLM judge: the gateway runs it on the answer, not on the request.
  attachedTo("judge_gateway", { projectId: PROJECTS.globex, usesMonitor: false }),
  attachedTo("judge_gateway", {
    projectId: PROJECTS.globex,
    usesMonitor: false,
    direction: "POST",
  }),
  attachedTo("judge_gateway", {
    projectId: PROJECTS.globex,
    usesMonitor: false,
    direction: "STREAM_CHUNK",
  }),
  attachedTo("judge_gateway", { projectId: PROJECTS.globex }),
  attachedTo("judge_own"),
  attachedTo("judge_two_monitors"),
];

const DAY_MS = 86_400_000;
const LAST_QUIET_TRACE = Date.parse("2026-11-02T09:30:00Z");

/** Projects send a trace every day at 09:30 UTC; a quiet one stopped on 2 November 2026. */
function newestTraceBefore({ until, isQuiet }: { until: number; isQuiet: boolean }): number {
  const end = isQuiet ? Math.min(until, LAST_QUIET_TRACE + 1) : until;
  const time = LAST_QUIET_TRACE % DAY_MS;
  return Math.floor((end - 1 - time) / DAY_MS) * DAY_MS + time;
}

/** The judges evaluators.prompt_conditions finds, as evaluator answers them. */
export const PROMPT_CONDITIONS: EvaluatorPromptConditions[] = [
  {
    projectId: PROJECTS.globex,
    evaluatorId: "judge_older_only",
    isArchived: true,
    latest: { closedConditions: 0, unclosedConditions: 0, otherTags: 0 },
    olderVersions: { closedConditions: 1, unclosedConditions: 0, otherTags: 2 },
  },
  {
    projectId: PROJECTS.acme,
    evaluatorId: "judge_conditions",
    isArchived: false,
    latest: { closedConditions: 3, unclosedConditions: 1, otherTags: 0 },
    olderVersions: { closedConditions: 4, unclosedConditions: 0, otherTags: 0 },
  },
];

/** The judges after an evaluator, in id order, as the evaluator store pages them. */
export async function promptConditionsAfter({
  afterEvaluatorId = "",
  limit,
}: EvaluatorPromptConditionsQuery): Promise<EvaluatorPromptConditions[]> {
  return PROMPT_CONDITIONS.filter(({ evaluatorId }) => evaluatorId > afterEvaluatorId)
    .toSorted((a, b) => (a.evaluatorId < b.evaluatorId ? -1 : 1))
    .slice(0, limit);
}

/** The monitor evaluators.prompt_conditions finds on settings of its own. */
export const MONITOR_PROMPT_CONDITIONS: MonitorPromptConditions[] = [
  {
    projectId: PROJECTS.acme,
    monitorId: "monitor_conditions",
    enabled: false,
    tags: { closedConditions: 0, unclosedConditions: 2, otherTags: 1 },
  },
];

/** The monitors after one, as the monitor store pages them. */
export async function monitorPromptConditionsAfter({
  afterMonitorId = "",
  limit,
}: MonitorPromptConditionsQuery): Promise<MonitorPromptConditions[]> {
  return MONITOR_PROMPT_CONDITIONS.filter(({ monitorId }) => monitorId > afterMonitorId).slice(
    0,
    limit,
  );
}

/** What runs by itself on GPT-5 and GPT-5.4 nano, for models.shutdown_projects. */
export const modelRunPeers = {
  evaluators: async ({ models }: { models: readonly string[] }) => asked(RUNS, models),
  monitors: (state: ModelRunState) => async (input: MonitorModelRunQuery) => {
    state.monitorAsks.push(input);
    if (!state.hasTwoGuardrailMonitors) return MONITORS;
    const older = input.evaluatorIds.includes("judge_two_monitors") ? [OLDER_GUARDRAIL] : [];
    return [...older, NEWER_GUARDRAIL];
  },
  guardrails: async ({ evaluatorIds }: { evaluatorIds: readonly string[] }) =>
    GUARDRAILS.filter(({ evaluatorId }) => evaluatorIds.includes(evaluatorId)),
  ingestion:
    (state: ModelRunState): TraceApi["countIngestionByProject"] =>
    async ({ projectIds, since, until }) => {
      // The trace store refuses a read over projects of more than one organization.
      if (new Set(projectIds.map((id) => id.split("_project")[0])).size > 1) {
        throw new Error("a trace count spans organizations");
      }
      if (projectIds.some((id) => state.unreadable.has(id))) throw new Error("store is down");
      state.traceAsks.push([...projectIds]);
      return projectIds.map((projectId) => {
        const newest = newestTraceBefore({ until, isQuiet: state.quiet.has(projectId) });
        const isInRange = newest >= since;
        const lastTraceAt = isInRange ? newest : null;
        return { projectId, traces: isInRange ? 42 : 0, lastTraceAt, planLimitRefusals: 3 };
      });
    },
  lastEvaluations:
    (state: ModelRunState) =>
    async ({ projectIds, until }: { projectIds: readonly string[]; until: number }) =>
      projectIds
        .filter((projectId) => projectId === PROJECTS.acme && !state.quiet.has(projectId))
        .map((projectId) => ({ projectId, lastEvaluationAt: until - 3_600_000 })),
};
