/**
 * One online evaluation run on the same trace as it was stored, and after the upgrade moved its
 * evaluator and gave it a query. Every engine records what it is handed and answers alike.
 * @see modules/evaluation/specs/online-evaluation-move-same-data.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { type EvaluatorApi, isRetiredEvaluatorType } from "@langwatch/evaluator-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { monitorsOverMemory } from "@langwatch/monitor-process/testing";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace, TraceApi } from "@langwatch/trace-contract";
import { z } from "zod";

import { MemoryEvaluationInstantEvalResultsChannel } from "../../channels/memory/memory.evaluation-instant-eval-results.channel.ts";
import { EvaluationExecutionIntentService } from "../../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationExecutionService } from "../../features/execution/services/evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../../features/execution/services/evaluation-llm-judge.service.ts";
import { EvaluationMonitorJudgmentsService } from "../../features/execution/services/evaluation-monitor-judgments.service.ts";
import { EvaluationRetiredEvaluatorService } from "../../features/execution/services/evaluation-retired-evaluator.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./evaluation-execution.fixtures.ts";
import { matchHarness } from "./evaluation-query-match.fixtures.ts";
import { judgeFiles } from "./judge-files.fixtures.ts";

export const PROJECT = "project-1";
const ORGANIZATION = "organization-1";
const MODEL = "openai/gpt-6-luna";
const CALLER = { type: "user", id: "user_ada" } as const;
const EDITOR_FLAG = "release_online_evaluations_editor";

/** An evaluator as a project saved it; a retired type is saved as an earlier release did. */
export type SavedEvaluator = Readonly<{
  id: string;
  type?: "evaluator" | "code" | "workflow";
  config: Record<string, unknown>;
  workflowId?: string;
  /** What its workflow reads. */
  fields?: readonly { identifier: string; type: string }[];
}>;
/** What one engine was handed. */
export type EngineCall = Readonly<{ engine: string; sent: unknown }>;
export type ArmRun = Readonly<{
  calls: readonly EngineCall[];
  /** The result without its ids and times; none where the run judged nothing. */
  result: Record<string, unknown> | null;
}>;

type AnswerField = { type?: string; enum?: unknown[]; minimum?: number };

/** The first answer a judge's schema takes: yes or no, the lowest score or the first category. */
function verdictOf({
  schema,
  isPassing,
}: {
  schema: z.ZodType;
  isPassing: boolean;
}): Record<string, unknown> {
  const { properties = {} } = z.toJSONSchema(schema) as {
    properties?: Record<string, AnswerField>;
  };
  return Object.fromEntries(
    Object.entries(properties).map(([name, field]) => {
      if (field.enum) return [name, field.enum[0]];
      if (field.type === "boolean") return [name, isPassing];
      return [name, field.type === "string" ? "Read." : Math.max(field.minimum ?? 1, 1)];
    }),
  );
}

/** The event a code evaluator is run by. */
type StudioRun = { type: string; payload: { inputs?: unknown } };

async function saveEvaluators({
  evaluators,
  saved,
}: {
  evaluators: EvaluatorApi;
  saved: readonly SavedEvaluator[];
}): Promise<void> {
  const current = {
    evaluatorType: "langevals/llm_boolean",
    settings: { model: MODEL, prompt: "Is it polite? {{output}}" },
  };
  for (const { id, type = "evaluator", config, workflowId } of saved) {
    const isRetired = isRetiredEvaluatorType(String(config["evaluatorType"]));
    await evaluators.create({
      id,
      projectId: PROJECT,
      name: id,
      type,
      config: isRetired ? current : config,
      ...(workflowId ? { workflowId } : {}),
      caller: CALLER,
    });
    // Only an earlier release could create one that names a retired id.
    if (isRetired) {
      await evaluators.update({ id, projectId: PROJECT, data: { config }, caller: CALLER });
    }
  }
}

/** The modules of one project over memory, with its evaluators and online evaluations saved. */
export async function moveArms({
  evaluators: saved,
  monitors: rows,
  isSaas = true,
  isAzureSet = false,
}: {
  evaluators: readonly SavedEvaluator[];
  /** Each online evaluation as it was stored, by what differs from a trace-level one. */
  monitors: readonly (Partial<MonitorWithEvaluator> & { id: string })[];
  isSaas?: boolean;
  /** The project's Azure Content Safety keys, and a server with langevals. */
  isAzureSet?: boolean;
}) {
  let calls: EngineCall[] = [];
  let isEditorOn = false;
  let trace: Trace | undefined;
  let isPassing = true;
  const record = (engine: string, sent: unknown): void => {
    calls.push({ engine, sent: JSON.parse(JSON.stringify(sent)) as unknown });
  };
  const enabledFlags: string[] = [];
  const evaluators = evaluatorOverMemory({
    isSaas,
    azureSafety: isAzureSet,
    enabledFlags,
    workflows: {
      enrichStudioEvent: async ({ event }: { event: unknown }) => event,
      executeStudioEventSync: async ({ event }: { event: StudioRun }) => {
        const inputs = event.type === "execute_flow" ? event.payload.inputs : undefined;
        record("code", inputs);
        return { status: "success", result: { passed: isPassing, score: Number(isPassing) } };
      },
      findPublishedVersion: async () => null,
      getFields: async ({ workflowId }: { workflowId: string }) => ({
        workflowId,
        workflowName: "Judge",
        fields: saved.find((it) => it.workflowId === workflowId)?.fields ?? [],
        outputFields: [],
        published: null,
      }),
    } as never,
  });
  await saveEvaluators({ evaluators, saved });
  const monitors = monitorsOverMemory({
    evaluators,
    isEditorOn: true,
    seed: rows.map((row) =>
      buildMonitor({
        projectId: PROJECT,
        slug: row.id,
        name: row.id,
        executionMode: "ON_MESSAGE",
        ...row,
      }),
    ),
  }) as MonitorApi & {
    moveTenantToQueries(input: { tenantId: string }): Promise<unknown>;
    moveTenantRetiredEvaluators(input: { tenantId: string }): Promise<unknown>;
  };

  const flags = createApiFixture<FeatureFlagApi>({ isEnabled: async () => isEditorOn });
  const editorFlag = { isOn: async () => isEditorOn };
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => ORGANIZATION });
  const models = createApiFixture<ModelProviderApi>({
    resolveDecisionModel: async () => ({ kind: "langwatch" }),
    listDecisionModelsForProject: async () => [],
    assertEvaluatorModelEnabled: async () => {},
    getExecutionProviders: async () => ({}),
    judgeStructured: async ({ schema, model = MODEL, messages, system }) => {
      record("llm_judge", { model, system, messages });
      const object = schema.parse(verdictOf({ schema, isPassing }));
      const usage = {
        inputTokens: 80,
        outputTokens: 8,
        reasoningTokens: 0,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
      };
      return { object, model, usage, costUsd: 0 };
    },
  });
  const modelEnvResolver = {
    resolveForEvaluator: async ({ evaluator }: { evaluator?: { envVars?: string[] } }) => ({
      env: Object.fromEntries(
        (isAzureSet ? (evaluator?.envVars ?? []) : []).map((name) => [name, "set"]),
      ),
      headers: {},
    }),
  } as never;
  const llmJudge = EvaluationLlmJudgeService.create({
    models,
    flags,
    projects,
    evaluators,
    media: judgeFiles(),
    hasLangevals: isAzureSet,
  });
  const shared = {
    evaluators,
    projectModels: { findModelToCall: async () => MODEL },
    decisionModels: models,
    llmJudge,
    modelEnvResolver,
    isSaas,
  };
  const judges = createApiFixture<InstantEvalJudgeApi>({
    routedSearchCall: async () => ({ outcome: "unrouted" }) as never,
    judge: async ({ questions, ...call }) => {
      const { projectId: _project, requestKey: _key, ...sent } = call as Record<string, unknown>;
      record("decision", { questions, ...sent });
      return {
        outcome: "judged",
        judgement: {
          verdicts: questions.map((question) => ({
            questionId: question.id,
            probability: Number(isPassing),
            score: 1,
            ...(question.kind === "category" ? { label: question.options[0]?.name } : {}),
          })),
          inputTokens: 1,
          isTextTruncated: false,
        },
        priceUsd: 0,
      } as never;
    },
  });
  const privacy = createApiFixture<DataPrivacyApi>({
    evaluatePiiOnModel: async ({ text, entities, minThreshold }) => {
      record("pii", { text, entities, minThreshold });
      return { kind: "checked", entities: [] } as never;
    },
  });
  const service = EvaluationExecutionService.create({
    ...shared,
    comparisons: {
      run: async ({ evaluatorType, data, settings }: Record<string, unknown>) => {
        record("comparison", { evaluatorType, data, settings });
        return { status: "processed", score: 1 };
      },
    } as never,
    traces: createApiFixture<TraceApi>({
      readTracesWithSpans: async () => (trace ? [trace] : []),
      readThreadsTraces: async () => (trace ? [trace] : []),
    }),
    runs: { findTraceEvaluations: async () => [] },
    authz: createApiFixture(),
    spanDigest: { format: async () => "THE WHOLE TRACE", formatThread: async () => "THE THREAD" },
    langevalsClient: {
      evaluate: async ({ evaluatorType, data, settings }) => {
        record("langevals", { evaluatorType, data, settings });
        return { status: "processed", passed: isPassing };
      },
    },
    workflowExecutor: {
      run: async ({ workflowId, inputs }) => {
        record("workflow", { workflowId, inputs });
        return { status: "success", result: { status: "processed", passed: isPassing } };
      },
    },
    judges,
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
    },
    monitorJudgments: EvaluationMonitorJudgmentsService.create({
      results: MemoryEvaluationInstantEvalResultsChannel.create(),
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
    }),
    projects,
    privacy,
    media: judgeFiles(),
    editorFlag,
  });

  const monitorOf = async (id: string): Promise<MonitorWithEvaluator> => {
    const monitor = await monitors.getById({ id, projectId: PROJECT });
    if (!monitor.evaluatorId) return monitor;
    const evaluator = await evaluators.findById({ id: monitor.evaluatorId, projectId: PROJECT });
    return { ...monitor, evaluator: evaluator ?? null };
  };

  /** One run of the worker, from the command to the result it reports. */
  const run = async ({
    monitorId,
    trace: judged,
    command = {},
  }: {
    monitorId: string;
    trace: Trace;
    command?: Partial<ExecuteEvaluationCommandData>;
  }): Promise<ArmRun> => {
    calls = [];
    trace = judged;
    const monitor = await monitorOf(monitorId);
    const deps = buildExecutionDeps({
      monitor,
      ...(isAzureSet ? { azureCredentials: { AZURE_CONTENT_SAFETY_KEY: "key" } } : {}),
    });
    deps.evaluations.executeForTrace.mockImplementation((input) =>
      service.execute(input as Parameters<typeof service.execute>[0]),
    );
    const events = await EvaluationExecutionIntentService.create({
      ...deps,
      evaluators,
      retiredJudges: EvaluationRetiredEvaluatorService.create(shared),
      queryMatch: matchHarness({ flag: isEditorOn, withMicrobatch: true }).queryMatch,
    }).handle(
      buildExecuteCommand({
        tenantId: PROJECT,
        traceId: judged.trace_id,
        evaluatorId: monitorId,
        evaluatorType: monitor.checkType,
        ...command,
      }),
    );
    const [reported] = events.filter(({ type }) => type === "lw.evaluation.reported");
    return { calls, result: reported ? outcomeOf(reported.data) : null };
  };

  const setEditor = (isOn: boolean): void => {
    isEditorOn = isOn;
    enabledFlags.splice(0, enabledFlags.length, ...(isOn ? [EDITOR_FLAG] : []));
  };
  /** The four steps of the upgrade, in its order, and the editor on. */
  const move = async (): Promise<void> => {
    setEditor(true);
    const tenant = { tenantId: ORGANIZATION };
    const steps = evaluators as EvaluatorApi & {
      moveOrganizationToEngines(input: { tenantId: string }): Promise<unknown>;
    };
    await steps.moveOrganizationToEngines(tenant);
    await monitors.moveTenantToQueries(tenant);
    await monitors.moveTenantRetiredEvaluators(tenant);
    await monitors.moveTenantRetiredEvaluators(tenant);
  };
  const setPassing = (isYes: boolean): void => {
    isPassing = isYes;
  };
  /** What the engines were handed since this was last read. */
  const readCalls = (): EngineCall[] => calls.splice(0);
  return {
    run,
    move,
    setEditor,
    setPassing,
    readCalls,
    monitorOf,
    service,
    evaluators,
    monitors,
    peers: { models, judges, privacy },
  };
}

const IDS_AND_TIMES = new Set([
  "evaluationId",
  "traceId",
  "evaluatorId",
  "evaluatorVersion",
  "evaluatorType",
  "occurredAt",
  "costId",
  "tenantId",
]);

function outcomeOf(data: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).filter(([key, value]) => value !== undefined && !IDS_AND_TIMES.has(key)),
  );
}
