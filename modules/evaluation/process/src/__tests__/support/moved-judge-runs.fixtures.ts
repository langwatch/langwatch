/**
 * An older check and the judge the upgrade writes for it, run by the evaluators of the hosted
 * product, with what each model call was sent.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  type EvaluatorApi,
  type EvaluatorEngine,
  readRetiredEvaluator,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace, TraceApi } from "@langwatch/trace-contract";
import type { z } from "zod";

import { MemoryEvaluationInstantEvalResultsChannel } from "../../channels/memory/memory.evaluation-instant-eval-results.channel.ts";
import { EvaluationExecutionService } from "../../features/execution/services/evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../../features/execution/services/evaluation-llm-judge.service.ts";
import { EvaluationMonitorJudgmentsService } from "../../features/execution/services/evaluation-monitor-judgments.service.ts";
import { judgeFiles } from "./judge-files.fixtures.ts";

export const MODEL = "openai/gpt-6-luna";
export const FRENCH = { check_for: "output_matches_language", expected_language: "FR" };
export const TEXTS = {
  input: "Waar is mijn bestelling?",
  output: "Votre commande arrive demain.",
  contexts: ["Orders ship in two days."],
  expected_output: "Votre commande arrive demain.",
};

export const TRACE: Trace = {
  trace_id: "trace-1",
  project_id: "project-1",
  metadata: {
    thread_id: "thread-1",
    expected_output: TEXTS.expected_output,
    contexts: TEXTS.contexts,
    conversation: "Hoi. Bonjour.",
  },
  timestamps: { started_at: 1_000, inserted_at: 1_000, updated_at: 1_000 },
  input: { value: TEXTS.input },
  output: { value: TEXTS.output },
  spans: [
    {
      span_id: "span-1",
      trace_id: "trace-1",
      type: "llm",
      input: {
        type: "chat_messages",
        value: [
          { role: "system", content: "You are the agent of a shop. Reply in French." },
          { role: "user", content: TEXTS.input },
        ],
      },
      output: { type: "text", value: TEXTS.output },
      timestamps: { started_at: 1_000, finished_at: 2_000 },
    },
  ],
};

export const ALL_MAPPED = {
  mapping: {
    input: { source: "input" },
    output: { source: "output" },
    contexts: { source: "metadata", key: "contexts" },
    expected_output: { source: "metadata", key: "expected_output" },
    conversation: { source: "metadata", key: "conversation" },
  },
  expansions: [],
} as never;

function verdictFor({
  schema,
  isYes,
  categories,
}: {
  schema: z.ZodType;
  isYes: boolean;
  categories: string[];
}): unknown {
  return [
    { reasoning: "Read.", result: isYes },
    ...categories.map((label) => ({ reasoning: "Read.", label })),
  ].find((shape) => schema.validate(shape));
}

/** The evaluators as they run on the hosted product, and what each model call was sent. */
export function setup({
  writtenFor = [],
  isSaas = true,
  isEditorOn = true,
  trace = TRACE,
  isJudgeDown = false,
  judgeSaysYes = true,
  evaluators = createApiFixture<EvaluatorApi>({
    augmentResult: ({ result }) => result,
    findRetiredTypes: async () => writtenFor,
  }),
}: {
  /** The retired type whose question the saved evaluator still asks. */
  writtenFor?: string[];
  isSaas?: boolean;
  isEditorOn?: boolean | (() => boolean);
  trace?: Trace;
  isJudgeDown?: boolean;
  judgeSaysYes?: boolean;
  /** The evaluator module a peer's suite saves the check in, in place of one that reads none. */
  evaluators?: EvaluatorApi;
}) {
  const readsEditor = async () => (typeof isEditorOn === "function" ? isEditorOn() : isEditorOn);
  const sent: string[] = [];
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const models = createApiFixture<ModelProviderApi>({
    resolveDecisionModel: async () => ({ kind: "langwatch" }),
    listDecisionModelsForProject: async () => [],
    assertEvaluatorModelEnabled: async () => {},
    getExecutionProviders: async () => ({}),
    judgeStructured: async ({ schema, model = MODEL, messages, system }) => {
      sent.push(JSON.stringify({ model, system, messages }));
      if (switches.judgeError) throw switches.judgeError;
      if (isJudgeDown) throw new Error("the judge is down");
      const object = schema.parse(
        verdictFor({ schema, isYes: judgeSaysYes, categories: ["other", "neutral"] }),
      );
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
  /** A test sets these afterwards: the blocking flag (ADR-282), what each model call throws. */
  const switches: {
    isBlocking: boolean;
    judgeError?: Error | undefined;
    /** Whether the server names a langevals service, and what that service was asked. */
    hasLangevals: boolean;
    atLangevals: string[];
  } = { isBlocking: false, hasLangevals: true, atLangevals: [] };
  const service = EvaluationExecutionService.create({
    decisionModels: models,
    projectModels: { findModelToCall: async () => MODEL },
    isSaas,
    modelEnvResolver: {
      resolveForEvaluator: async ({ evaluator }) => ({
        env: Object.fromEntries((evaluator?.envVars ?? []).map((name) => [name, "set"])),
        headers: {},
      }),
    },
    llmJudge: EvaluationLlmJudgeService.create({
      models,
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: readsEditor }),
      projects,
      evaluators,
      media: judgeFiles(),
      get hasLangevals() {
        return switches.hasLangevals;
      },
    }),
    comparisons: createApiFixture(),
    traces: createApiFixture<TraceApi>({
      readTracesWithSpans: async () => [trace],
      readThreadsTraces: async () => [trace],
    }),
    runs: { findTraceEvaluations: async () => [] },
    authz: createApiFixture(),
    spanDigest: { format: async () => "THE WHOLE TRACE", formatThread: async () => "THE THREAD" },
    langevalsClient: {
      evaluate: async ({ evaluatorType }) => {
        switches.atLangevals.push(evaluatorType);
        return { status: "processed", passed: true };
      },
    },
    evaluators,
    workflowExecutor: createApiFixture(),
    judges: createApiFixture(),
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
    guardrailBlockFlag: { isOn: async () => switches.isBlocking },
    privacy: createApiFixture<DataPrivacyApi>(),
    media: judgeFiles(),
    editorFlag: { isOn: readsEditor },
  });
  return { service, sent, switches };
}

export type Saved = {
  evaluatorType: string;
  settings: Record<string, unknown>;
  /** Whose failing answers the caller applies to the result; an old id applies its own. */
  engine?: EvaluatorEngine | null;
};

/** The check by its old id, and the judge the upgrade writes for it. */
export function savedOf(
  retiredType: string,
  settings: Record<string, unknown>,
): { before: Saved; after: Saved } {
  const read = readRetiredEvaluator({ evaluatorType: retiredType, settings });
  if (read.kind !== "retired") throw new Error("expected a retired check");
  const judge = read.judgeOn({ model: MODEL, kind: "llm_judge" });
  return {
    before: { evaluatorType: retiredType, settings: { ...settings, model: MODEL } },
    after: {
      evaluatorType: judge.evaluatorType,
      settings: judge.settings,
      engine: judge.engine,
    },
  };
}
