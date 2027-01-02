/**
 * What a code or a workflow evaluator is handed by a run of an online evaluation: on its stored
 * mappings, after the move to a query, or with the same fields selected by a query of its own.
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { mappingStateSchema, type MappingState } from "@langwatch/dataset-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  classifyMonitorMove,
  deriveMonitorMatchPlan,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";

import { EvaluationExecutionService } from "../../features/execution/services/evaluation-execution.service.ts";
import { matchedVariablesOf } from "../../rules/evaluation-microbatch.rules.ts";
import { buildMonitor } from "./evaluation-execution.fixtures.ts";
import { matchHarness, prepare } from "./evaluation-query-match.fixtures.ts";
import { notKeptMonitorJudgments } from "./instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "./judge-files.fixtures.ts";

export const MOVED_TRACE_ID = "trace-evaluation-test";
const CONVERSATION_ID = "conversation-1";
const IDLE_SECONDS = 300;

export type MoveLevel = "trace" | "thread";
export const PASS_THROUGH_EVALUATORS = ["code/evaluator_1", "custom/workflow_1"] as const;
export type PassThroughEvaluator = (typeof PASS_THROUGH_EVALUATORS)[number];

/** One arriving run: the evaluator, the level it judges, and the traces it reads. */
export type MoveCase = Readonly<{
  evaluatorType: PassThroughEvaluator;
  level: MoveLevel;
  traces: readonly Trace[];
  mapping: MappingState["mapping"];
}>;

/** The execution over the given traces; `handed` holds what each evaluator was called with. */
function executionOver(traces: readonly Trace[]) {
  const handed: Record<string, unknown>[] = [];
  const unasked = async (): Promise<never> => {
    throw new Error("code and a workflow ask no model");
  };
  const service = EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas: true,
    media: judgeFiles(),
    runs: { findTraceEvaluations: async () => [] },
    authz: { authorizeInternal: async () => createApiFixture() },
    traces: {
      readTracesWithSpans: async () => traces.slice(0, 1),
      readThreadsTraces: async () => [...traces],
    },
    spanDigest: {
      format: async () => "# Trace\n\nthe whole trace",
      formatThread: async () => "# Conversation\n\nthe whole conversation",
    },
    modelEnvResolver: { resolveForEvaluator: unasked },
    langevalsClient: { evaluate: unasked },
    evaluators: createApiFixture<EvaluatorApi>({
      executeCode: async ({ data }) => {
        handed.push(data);
        return { status: "processed", passed: true };
      },
      resolveWorkflowVersion: async () => ({ kind: "published" }),
    }),
    workflowExecutor: {
      run: async ({ inputs }) => {
        handed.push(inputs);
        return { status: "success", result: { status: "processed", passed: true } };
      },
    },
    judges: { judge: unasked, routedSearchCall: async () => ({ outcome: "unrouted" }) },
    projectModels: { findModelToCall: async () => null },
    decisionModels: {
      resolveDecisionModel: async () => ({ kind: "langwatch" }),
      listDecisionModelsForProject: async () => [],
    },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    privacy: createApiFixture<DataPrivacyApi>(),
    editorFlag: { isOn: async () => true },
  });
  return { service, handed };
}

/** The data the evaluator got, through the real match decision and the real execution. */
async function handedBy({
  run,
  monitor,
  command,
}: {
  run: MoveCase;
  monitor: MonitorWithEvaluator;
  command: Partial<ExecuteEvaluationCommandData>;
}): Promise<Record<string, unknown>> {
  const harness = matchHarness({ withMicrobatch: true });
  const { deps, events } = await prepare({
    monitor,
    harness,
    attempt: 1,
    overrides: {
      evaluatorType: run.evaluatorType,
      ...(run.level === "thread"
        ? { threadId: CONVERSATION_ID, threadIdleTimeout: IDLE_SECONDS }
        : {}),
      ...command,
    },
  });
  const [input] = deps.evaluations.executeForTrace.mock.calls.map(([call]) => call);
  if (!input) throw new Error(`the run judged nothing: ${JSON.stringify(events)}`);
  const { service, handed } = executionOver(run.traces);
  const mappings = input.mappings === null ? null : mappingStateSchema.parse(input.mappings);
  await service.executeForTrace({ ...input, mappings });
  const [data] = handed;
  if (!data) throw new Error("the evaluator was not called");
  return data;
}

function storedColumnsOf({ evaluatorType, level, mapping }: MoveCase) {
  return {
    checkType: evaluatorType,
    executionMode: "ON_MESSAGE",
    level,
    threadIdleTimeout: level === "thread" ? IDLE_SECONDS : null,
    mappings: { mapping, expansions: [] },
  };
}

/** The end of a conversation as the micro-batch sends it; a trace is judged as it arrives. */
function matchedCommandOf({
  level,
  variables,
}: {
  level: MoveLevel;
  variables: NonNullable<ExecuteEvaluationCommandData["microbatch"]>;
}): Partial<ExecuteEvaluationCommandData> {
  return {
    microbatch: variables,
    ...(level === "thread" ? { conversation: { stage: "ended" } } : {}),
  };
}

/** Before the move: the stored mappings, with no query. */
export function handedBeforeMove(run: MoveCase): Promise<Record<string, unknown>> {
  return handedBy({ run, monitor: buildMonitor(storedColumnsOf(run)), command: {} });
}

/** After the move: the query, end rule and plan the upgrade writes, the mappings as they were. */
export function handedAfterMove(run: MoveCase): Promise<Record<string, unknown>> {
  const stored = storedColumnsOf(run);
  const decision = classifyMonitorMove({ ...stored, preconditions: [], sample: 1 });
  if (decision.outcome !== "mapped") throw new Error(`expected a move, got ${decision.reason}`);
  const plan = deriveMonitorMatchPlan({
    level: run.level === "thread" ? "conversation" : "trace",
    conditions: [],
    selections: [],
    endRule: decision.endRule,
    endConditions: [],
  });
  const monitor = buildMonitor({
    ...stored,
    query: decision.statement,
    endRule: decision.endRule,
    matchPlan: plan,
    preconditionsAfterQuery: true,
  });
  const ended = matchedCommandOf({
    level: run.level,
    variables: matchedVariablesOf({ row: { TraceId: MOVED_TRACE_ID }, plan }),
  });
  return handedBy({ run, monitor, command: run.level === "thread" ? ended : {} });
}

/** The same fields selected by a query, as the row the micro-batch reads gives them. */
export function handedBySelection({
  run,
  row,
}: {
  run: MoveCase;
  row: Readonly<Record<string, unknown>>;
}): Promise<Record<string, unknown>> {
  const isConversation = run.level === "thread";
  const endRule = isConversation
    ? { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: IDLE_SECONDS / 60 }
    : null;
  const plan = deriveMonitorMatchPlan({
    level: isConversation ? "conversation" : "trace",
    conditions: [],
    selections: Object.keys(row).map((alias) => ({
      text: "concat(TraceName, '')",
      alias,
      appFunction: null,
    })),
    endRule,
    endConditions: [],
  });
  const monitor = buildMonitor({
    ...storedColumnsOf(run),
    query: `SELECT TraceId, ConversationId FROM ${isConversation ? "conversations" : "traces"}`,
    endRule,
    matchPlan: plan,
    preconditionsAfterQuery: true,
  });
  const command = matchedCommandOf({
    level: run.level,
    variables: matchedVariablesOf({ row: { TraceId: MOVED_TRACE_ID, ...row }, plan }),
  });
  return handedBy({ run, monitor, command });
}
