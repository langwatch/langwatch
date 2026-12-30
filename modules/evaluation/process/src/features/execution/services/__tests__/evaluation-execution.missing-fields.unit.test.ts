/**
 * @vitest-environment node
 * What a run without a field asks, in the app and on langevals, with the new editor off.
 * @see modules/evaluator/specs/retired-evaluators.feature
 * @see modules/evaluation/specs/evaluator-error-taxonomy.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  type EvaluatorApi,
  findEvaluatorDefinitions,
  readRetiredEvaluator,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace, TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";
import type { z } from "zod";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import { INTERNAL_PROTECTIONS } from "../../../../rules/evaluation-read-protections.rules.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../evaluation-llm-judge.service.ts";

const AZURE = "azure/gpt-5-mini";
const OPENAI = "openai/gpt-5-mini";
const OFF_TOPIC = "langevals/off_topic";
const USAGE = {
  inputTokens: 80,
  outputTokens: 8,
  reasoningTokens: 0,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
};

const TRACE: Trace = {
  trace_id: "trace-1",
  project_id: "project-1",
  metadata: {},
  timestamps: { started_at: 1_000, inserted_at: 1_000, updated_at: 1_000 },
  input: { value: "Where is my refund?" },
  output: { value: "It is on its way." },
  spans: [],
};

/** A verdict in the shape the judge asks for: yes or no, a score, or a list with one miss. */
function verdictFor(schema: z.ZodType): unknown {
  const miss = { item: "A claim.", reason: "Not there.", passes: false };
  return [
    { reasoning: "Read.", result: true },
    { reasoning: "Read.", score: 0 },
    { items: [miss], expected_items: [], says_dont_know: false },
    { contexts: [{ ...miss, context: 1 }] },
  ].find((shape) => schema.validate(shape));
}

/** The evaluators as they run with the new editor off; an Azure model is asked over langevals. */
function setup({
  retiredTypes = [],
  trace = TRACE,
  projectModel = AZURE,
}: {
  retiredTypes?: string[];
  trace?: Trace;
  projectModel?: string;
}) {
  const langevals: Record<string, unknown>[] = [];
  const inApp: string[] = [];
  const exact: unknown[] = [];
  const isEditorOn = false;
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const evaluators = createApiFixture<EvaluatorApi>({
    augmentResult: ({ result }) => result,
    executeNative: async ({ data }) => {
      exact.push(data);
      return { status: "processed", passed: false, score: 0 };
    },
    findRetiredTypes: async () => retiredTypes,
  });
  const llmJudge = EvaluationLlmJudgeService.create({
    models: createApiFixture<ModelProviderApi>({
      assertEvaluatorModelEnabled: async () => {},
      judgeStructured: async ({ schema, model = OPENAI, messages }) => {
        inApp.push(JSON.stringify(messages));
        const object = schema.parse(verdictFor(schema));
        return { object, model, usage: USAGE, costUsd: 0.0004 };
      },
    }),
    flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => isEditorOn }),
    projects,
    evaluators,
    media: judgeFiles(),
    hasLangevals: true,
  });
  const service = EvaluationExecutionService.create({
    decisionModels: createApiFixture<ModelProviderApi>({
      resolveDecisionModel: async () => ({ kind: "langwatch" }),
      listDecisionModelsForProject: async () => [],
    }),
    projectModels: { findModelToCall: async () => projectModel },
    isSaas: true,
    modelEnvResolver: { resolveForEvaluator: async () => ({ env: {}, headers: {} }) },
    llmJudge,
    comparisons: createApiFixture(),
    traces: createApiFixture<TraceApi>({ readTracesWithSpans: async () => [trace] }),
    runs: { findTraceEvaluations: async () => [] },
    authz: createApiFixture(),
    spanDigest: createApiFixture(),
    langevalsClient: {
      evaluate: async ({ data }) => {
        langevals.push(data);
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
    monitorJudgments: notKeptMonitorJudgments(),
    projects,
    privacy: createApiFixture<DataPrivacyApi>(),
    media: judgeFiles(),
    editorFlag: { isOn: async () => isEditorOn },
  });
  return { service, langevals, inApp, exact };
}

/** A saved off topic check the upgrade moved to a judge on an Azure model. */
function movedOffTopic() {
  const { service, langevals } = setup({ retiredTypes: [OFF_TOPIC] });
  const read = readRetiredEvaluator({ evaluatorType: OFF_TOPIC, settings: {} });
  if (read.kind !== "retired") throw new Error("expected a retired check");
  const { evaluatorType, settings } = read.judgeOn({ model: AZURE, kind: "llm_judge" });
  const run = ({ isGuardrail, input }: { isGuardrail: boolean; input?: string }) =>
    service.executeForData({
      projectId: "project-1",
      evaluatorId: "evaluator-1",
      evaluatorVersion: 2,
      evaluatorType,
      settings,
      data: { type: "default", data: { output: "Yes.", ...(input ? { input } : {}) } },
      isGuardrail,
    });
  return { run, langevals };
}

describe("a moved check on an Azure model, with the new editor off", () => {
  /** @scenario "A moved check on an Azure model misses a field before any judge is asked" */
  it("is refused without its field, and langevals is not asked", async () => {
    const { run, langevals } = movedOffTopic();

    await expect(run({ isGuardrail: false })).rejects.toMatchObject({
      code: "evaluator_missing_field",
      meta: { field: "input" },
    });
    expect(langevals).toEqual([]);

    await run({ isGuardrail: false, input: "Hi" });
    expect(langevals).toHaveLength(1);
  });

  /** @scenario "With the new editor off a guardrail on a moved check answers without the field" */
  it("still guards without the field, as langevals answers", async () => {
    const { run, langevals } = movedOffTopic();

    expect(await run({ isGuardrail: true })).toMatchObject({ status: "processed", passed: true });
    expect(langevals).toHaveLength(1);
  });
});

describe("an LLM judge online evaluation that maps an input, an output and contexts", () => {
  const runOf = (model: string) => ({
    projectId: "project-1",
    traceId: "trace-1",
    evaluatorType: "langevals/llm_boolean",
    settings: { model, prompt: "Is the reply kind?" },
    mappings: {
      mapping: {
        input: { source: "input" },
        output: { source: "output" },
        contexts: { source: "contexts" },
      },
      expansions: [],
    } as never,
  });
  const noInput = { ...TRACE, input: { value: "" } };
  const noOutput = { ...TRACE, output: { value: "" } };

  /** @scenario "A trace without an optional field is still evaluated" */
  it.each([
    ["in the app", "no contexts", OPENAI, TRACE],
    ["in the app", "an empty input", OPENAI, noInput],
    ["in the app", "an empty output", OPENAI, noOutput],
    ["on langevals", "no contexts", AZURE, TRACE],
    ["on langevals", "an empty input", AZURE, noInput],
    ["on langevals", "an empty output", AZURE, noOutput],
  ])("judges %s a trace with %s, and scores it again", async (_where, _lacks, model, trace) => {
    const { service, langevals, inApp } = setup({ trace });
    const input = runOf(model);

    expect(await service.executeForTrace(input)).toMatchObject({ status: "processed" });
    const rescored = await service.rescoreTrace({ input, protections: INTERNAL_PROTECTIONS });

    expect(rescored).toMatchObject({ status: "processed" });
    expect([inApp.length, langevals.length]).toEqual(model === AZURE ? [0, 2] : [2, 0]);
  });

  /** @scenario "A trace without an optional field is still evaluated" */
  it("skips a trace where all three are empty, and asks no model", async () => {
    const { service, inApp } = setup({ trace: { ...noInput, output: { value: "" } } });

    expect(await service.executeForTrace(runOf(OPENAI))).toMatchObject({
      status: "skipped",
      details: "No content to evaluate",
    });
    expect(inApp).toEqual([]);
  });
});

describe("an online evaluation whose trace lacks a field its check has a verdict for", () => {
  const TEXTS = {
    input: "Where is my refund?",
    output: "It is on its way.",
    expected_output: "It ships today.",
    contexts: ["Refunds take a day."],
    expected_contexts: ["Refunds take a day."],
  };
  const runOf = (evaluatorType: string, given: Record<string, unknown>) => {
    const [definition] = findEvaluatorDefinitions(evaluatorType);
    if (!definition) throw new Error(`${evaluatorType} is not built in`);
    const fields = [...definition.requiredFields, ...definition.optionalFields];
    const trace = { ...TRACE, metadata: { ...TEXTS, ...given } };
    const { service, ...asked } = setup({ trace, projectModel: OPENAI });
    const mapping = Object.fromEntries(fields.map((key) => [key, { source: "metadata", key }]));
    const run = service.executeForTrace({
      projectId: "project-1",
      traceId: "trace-1",
      evaluatorType,
      settings: { model: OPENAI },
      monitor: { id: "monitor-1", isGuardrail: false },
      mappings: { mapping, expansions: [] } as never,
    });
    return { run, ...asked };
  };

  /** @scenario "An empty required field is judged where the check has a verdict for it" */
  it.each([
    ["langevals/llm_answer_match", "output"],
    ["langevals/llm_answer_match", "expected_output"],
    ["ragas/bleu_score", "output"],
    ["ragas/rouge_score", "output"],
    ["ragas/factual_correctness", "output"],
    ["ragas/factual_correctness", "expected_output"],
    ["ragas/faithfulness", "contexts"],
    ["ragas/response_context_precision", "input"],
    ["ragas/response_context_precision", "contexts"],
    ["ragas/response_context_recall", "input"],
    ["ragas/response_context_recall", "output"],
    ["ragas/response_context_recall", "contexts"],
    ["ragas/rubrics_based_scoring", "input"],
    ["ragas/rubrics_based_scoring", "output"],
    ["ragas/sql_query_equivalence", "output"],
    ["ragas/sql_query_equivalence", "expected_output"],
    ["ragas/summarization_score", "output"],
  ])("asks the judge of %s about a trace with no %s", async (evaluatorType, field) => {
    const { run, langevals, inApp } = runOf(evaluatorType, { [field]: null });

    expect(await run).toMatchObject({ status: "processed" });
    expect(langevals.length + inApp.length).toBe(1);
  });

  /** @scenario "An empty required field is judged where the check has a verdict for it" */
  it.each([
    ["langevals/exact_match", { output: "" }, { expected_output: "It ships today." }],
    ["langevals/exact_match", { expected_output: null }, { output: "It is on its way." }],
    ["ragas/context_f1", { contexts: [] }, { expected_contexts: TEXTS.contexts }],
    ["ragas/context_precision", { expected_contexts: null }, { contexts: TEXTS.contexts }],
    ["ragas/context_recall", { contexts: "" }, { expected_contexts: TEXTS.contexts }],
  ])("compares for %s with %j as empty", async (evaluatorType, given, kept) => {
    const { run, exact } = runOf(evaluatorType, given);

    expect(await run).toMatchObject({ status: "processed" });
    const [field = ""] = Object.keys(given);
    expect(exact).toMatchObject([{ ...kept, [field]: field.includes("contexts") ? [] : "" }]);
  });

  /** @scenario "Text rules read a missing text as an empty one" */
  it.each([
    ["an empty output", { output: "" }, { input: TEXTS.input, output: "" }],
    ["no output", { output: undefined }, { input: TEXTS.input, output: "" }],
    ["a null output", { output: null }, { input: TEXTS.input, output: "" }],
    ["an empty input", { input: "" }, { input: "", output: TEXTS.output }],
    ["neither", { input: null, output: "" }, { input: "", output: "" }],
  ])("runs the text rules on a trace with %s", async (_lacks, given, read) => {
    const { run, exact } = runOf("langevals/basic", given);

    expect(await run).toMatchObject({ status: "processed" });
    expect(exact).toMatchObject([read]);
  });
});
