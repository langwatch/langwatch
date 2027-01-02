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

import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import { INTERNAL_PROTECTIONS } from "../../../../rules/evaluation-read-protections.rules.ts";
import { EvaluationExecutionIntentService } from "../evaluation-execution-intent.service.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../evaluation-llm-judge.service.ts";

const AZURE = "azure/gpt-5-mini";
const OPENAI = "openai/gpt-6-luna";
const DECISION_MODEL = "langwatch/instant-preview";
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

/** The evaluators as they run, the new editor off unless named; langevals asks an Azure model. */
function setup({
  retiredTypes = [],
  trace = TRACE,
  projectModel = AZURE,
  isEditorOn = false,
  isEdited = false,
  findRetiredTypes = async ({ question }) =>
    isEdited && question !== undefined ? [] : retiredTypes,
}: {
  retiredTypes?: string[];
  /** A member changed the question the upgrade wrote. */
  isEdited?: boolean;
  trace?: Trace;
  projectModel?: string;
  isEditorOn?: boolean;
  findRetiredTypes?: EvaluatorApi["findRetiredTypes"];
}) {
  const langevals: Record<string, unknown>[] = [];
  const inApp: string[] = [];
  const exact: unknown[] = [];
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const evaluators = createApiFixture<EvaluatorApi>({
    augmentResult: ({ result }) => result,
    executeNative: async ({ data }) => {
      exact.push(data);
      return { status: "processed", passed: false, score: 0 };
    },
    findRetiredTypes,
  });
  const llmJudge = EvaluationLlmJudgeService.create({
    models: createApiFixture<ModelProviderApi>({
      assertEvaluatorModelEnabled: async () => {},
      getExecutionProviders: async () => ({}),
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
function movedOffTopic({ isEdited = false }: { isEdited?: boolean } = {}) {
  const { service, langevals } = setup({ retiredTypes: [OFF_TOPIC], isEdited });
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
  it("still guards without the field once a member changed its question", async () => {
    const { run, langevals } = movedOffTopic({ isEdited: true });

    expect(await run({ isGuardrail: true })).toMatchObject({ status: "processed", passed: true });
    expect(langevals).toHaveLength(1);
  });

  /** @scenario "With the new editor off a moved check ends a run that lacks a field as before" */
  it("is refused as a guardrail too, as its old id was", async () => {
    const { run, langevals } = movedOffTopic();

    await expect(run({ isGuardrail: true })).rejects.toMatchObject({ meta: { field: "input" } });
    expect(langevals).toEqual([]);
  });
});

describe("a query resolution on an Azure model whose turns hold no text, the new editor off", () => {
  const retiredType = "langevals/query_resolution";
  const read = readRetiredEvaluator({ evaluatorType: retiredType, settings: {} });
  if (read.kind !== "retired") throw new Error("expected a retired check");
  const moved = read.judgeOn({ model: AZURE, kind: "llm_judge" });

  /** @scenario "A moved check still skips a run it has nothing to read for" */
  it("is skipped after the move, and langevals is not asked", async () => {
    const { service, langevals } = setup({ retiredTypes: [retiredType] });
    const conversation = JSON.stringify([{ input: "  ", output: null }]);

    const ended = await service.executeForData({
      projectId: "project-1",
      evaluatorId: "evaluator-1",
      evaluatorVersion: 2,
      evaluatorType: moved.evaluatorType,
      settings: moved.settings,
      data: { type: "default", data: { conversation } },
    });

    expect(ended).toEqual({ status: "skipped", details: "Skipped: the conversation is empty." });
    expect(langevals).toEqual([]);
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
  it.each([
    ["an LLM judge", OPENAI],
    ["a decision model", DECISION_MODEL],
  ])("skips a trace where all three are empty on %s, and asks no model", async (_on, model) => {
    const { service, inApp } = setup({ trace: { ...noInput, output: { value: "" } } });

    expect(await service.executeForTrace(runOf(model))).toMatchObject({
      status: "skipped",
      details: "No content to evaluate",
    });
    expect(inApp).toEqual([]);
  });
});

const ANSWER_MATCH = "langevals/llm_answer_match";
const MAPPINGS = {
  mapping: {
    input: { source: "input" },
    output: { source: "output" },
    expected_output: { source: "metadata", key: "expected_output" },
    conversation: { source: "metadata", key: "conversation" },
  },
  expansions: [],
} as never;

/** The judge the upgrade writes for a retired check. */
function movedJudge(retiredType: string) {
  const read = readRetiredEvaluator({ evaluatorType: retiredType, settings: {} });
  if (read.kind !== "retired") throw new Error("expected a retired check");
  const { evaluatorType, settings } = read.judgeOn({ model: OPENAI, kind: "llm_judge" });
  return { evaluatorType, settings };
}

describe("an online evaluation of a moved check, run for a trace", () => {
  const settle = async (
    options: Pick<Parameters<typeof setup>[0], "isEditorOn" | "retiredTypes" | "isEdited">,
    {
      retiredType,
      trace,
      mappings = MAPPINGS,
    }: { retiredType: string; trace: Partial<Trace>; mappings?: typeof MAPPINGS },
  ) => {
    const { service, inApp } = setup({ ...options, trace: { ...TRACE, ...trace } });
    const { evaluatorType, settings } = movedJudge(retiredType);
    const evaluator = { id: "evaluator-1", version: 2, config: { evaluatorType, settings } };
    const deps = buildExecutionDeps({
      monitor: buildMonitor({ checkType: evaluatorType, mappings, evaluator }),
    });
    deps.evaluations.executeForTrace.mockImplementation((input) => service.execute(input));
    const events = await EvaluationExecutionIntentService.create(deps).handle(
      buildExecuteCommand({ evaluatorId: "monitor-test", evaluatorType }),
    );
    const reported = events.find(({ type }) => type === "lw.evaluation.reported");
    return { reported: reported?.data, inApp };
  };
  const EMPTY = { value: "" };
  const LANGUAGE = "lingua/language_detection";
  const EXPECTED = { expected_output: "It ships today." };
  const CASES = [
    ["answer match without an expected output", ANSWER_MATCH, {}],
    ["answer match without an output", ANSWER_MATCH, { output: EMPTY, metadata: EXPECTED }],
    ["BLEU score without an expected output", "ragas/bleu_score", {}],
    ["ROUGE score without an expected output", "ragas/rouge_score", {}],
    ["similarity without an output", "langevals/similarity", { output: EMPTY }],
    ["query resolution without a conversation", "langevals/query_resolution", {}],
    ["language detection without an input", LANGUAGE, { input: EMPTY }],
    ["language detection without an output", LANGUAGE, { output: EMPTY }],
  ] as const;

  /** @scenario "Every run of a saved moved check keeps its required fields" */
  it.each(CASES)("skips a moved %s", async (_lacks, retiredType, trace) => {
    const options = { isEditorOn: true, retiredTypes: [retiredType] };
    const { reported, inApp } = await settle(options, { retiredType, trace });

    expect(reported).toMatchObject({ evaluatorId: "monitor-test", status: "skipped" });
    expect(inApp).toEqual([]);
  });

  /** @scenario "A moved online check skipped with nothing to read says a field is missing" */
  it.each([
    ["similarity without an output", "langevals/similarity", { output: EMPTY }],
    ["query resolution without a conversation", "langevals/query_resolution", {}],
  ] as const)("records the missing field as the reason of a moved %s", async (...row) => {
    const [, retiredType, trace] = row;
    const options = { isEditorOn: true, retiredTypes: [retiredType] };
    const { reported } = await settle(options, { retiredType, trace });

    expect(reported).toMatchObject({ status: "skipped", reason: "evaluator_missing_field" });
  });

  /** @scenario "A moved check online whose required field nothing maps is a setup error" */
  it.each([
    ["expected_output", ANSWER_MATCH, { output: { source: "output" } }],
    ["output", ANSWER_MATCH, { expected_output: { source: "input" } }],
    ["expected_output", "ragas/bleu_score", { output: { source: "output" } }],
  ])("asks to map the %s of a moved %s", async (field, retiredType, mapping) => {
    const { reported, inApp } = await settle(
      { isEditorOn: true, retiredTypes: [retiredType] },
      { retiredType, trace: {}, mappings: { mapping, expansions: [] } as never },
    );

    expect(reported).toMatchObject({
      status: "error",
      error: expect.stringContaining(`The evaluator needs "${field}"`),
    });
    expect(inApp).toEqual([]);
  });

  /** @scenario "A judge's own prompt reads a mapped field that is empty on the trace" */
  it.each(CASES)("judges a person's own %s", async (_lacks, retiredType, trace) => {
    const { reported, inApp } = await settle({ isEditorOn: true }, { retiredType, trace });

    expect(reported).toMatchObject({ evaluatorId: "monitor-test", status: "processed" });
    expect(inApp).toHaveLength(1);
  });

  /** @scenario "A moved check online with the new editor off is judged as before" */
  it.each(CASES)("runs an edited %s with the editor off", async (_lacks, retiredType, trace) => {
    const options = { isEditorOn: false, retiredTypes: [retiredType], isEdited: true };
    const { reported, inApp } = await settle(options, { retiredType, trace });

    expect(reported).toMatchObject({ evaluatorId: "monitor-test", status: "processed" });
    expect(inApp).toHaveLength(1);
  });

  /** @scenario "With the new editor off a moved check ends a run that lacks a field as before" */
  it.each(CASES)("ends an unedited %s as its old id", async (_lacks, retiredType, trace) => {
    const options = { isEditorOn: false, retiredTypes: [retiredType] };
    const { reported, inApp } = await settle(options, { retiredType, trace });
    // Only an answer match gave a verdict on an empty text.
    const isJudged = retiredType === ANSWER_MATCH;
    const status = isJudged ? "processed" : "skipped";

    expect(reported).toMatchObject({ evaluatorId: "monitor-test", status });
    expect(inApp).toHaveLength(isJudged ? 1 : 0);
  });
});

describe("a BLEU or ROUGE online evaluation whose expected output is mapped to a list", () => {
  const runOf = (evaluatorType: string, source: object, metadata: Trace["metadata"]) => {
    const { service, ...asked } = setup({ trace: { ...TRACE, metadata }, projectModel: OPENAI });
    const run = service.executeForTrace({
      projectId: "project-1",
      traceId: "trace-1",
      evaluatorType,
      settings: { model: OPENAI },
      monitor: { id: "monitor-1", isGuardrail: false },
      mappings: {
        mapping: { output: { source: "output" }, expected_output: source },
        expansions: [],
      } as never,
    });
    return { run, ...asked };
  };
  const TYPES = ["ragas/bleu_score", "ragas/rouge_score"];

  /** @scenario "An expected output mapped to an empty list is no expected output" */
  it.each(TYPES)("skips a %s whose trace lacks the span", async (evaluatorType) => {
    const { run, langevals, inApp } = runOf(evaluatorType, { source: "contexts" }, {});

    await expect(run).rejects.toMatchObject({ meta: { field: "expected_output", onTrace: true } });
    expect([...langevals, ...inApp]).toEqual([]);
  });

  /** @scenario "An expected output mapped to an empty list is no expected output" */
  it.each(TYPES)("judges a %s whose expected output was written as []", async (evaluatorType) => {
    const written = { source: "metadata", key: "expected_output" };
    const { run, langevals, inApp } = runOf(evaluatorType, written, { expected_output: "[]" });

    expect(await run).toMatchObject({ status: "processed" });
    expect(langevals.length + inApp.length).toBe(1);
  });
});

describe("an online run of a saved judge whose question names an empty field", () => {
  /** The judge the upgrade writes for an answer match, on a trace without an expected output. */
  const runOn = (
    options: Pick<Parameters<typeof setup>[0], "isEditorOn" | "retiredTypes" | "findRetiredTypes">,
    trace: Partial<Trace> = {},
  ) => {
    const { service, inApp } = setup({ ...options, trace: { ...TRACE, ...trace } });
    const run = service.executeForTrace({
      projectId: "project-1",
      traceId: "trace-1",
      evaluatorId: "evaluator-1",
      evaluatorVersion: 2,
      ...movedJudge(ANSWER_MATCH),
      monitor: { id: "monitor-1", isGuardrail: false },
      mappings: MAPPINGS,
    });
    return { run, inApp };
  };

  /** @scenario "Every run of a saved moved check keeps its required fields" */
  it.each([
    ["expected_output", {}],
    ["output", { output: { value: "" }, metadata: { expected_output: "It ships today." } }],
  ])("skips a moved check without its %s, at the version that runs", async (field, trace) => {
    const asked: unknown[] = [];
    const findRetiredTypes: EvaluatorApi["findRetiredTypes"] = async (input) => {
      asked.push(input);
      return [ANSWER_MATCH];
    };
    const { run, inApp } = runOn({ isEditorOn: true, findRetiredTypes }, trace);

    await expect(run).rejects.toMatchObject({
      code: "evaluator_missing_field",
      meta: { field, onTrace: true },
    });
    const lineage = { projectId: "project-1", evaluatorId: "evaluator-1", version: 2 };
    expect(asked).toEqual([{ ...lineage, question: movedJudge(ANSWER_MATCH).settings.prompt }]);
    expect(inApp).toEqual([]);
  });

  /** @scenario "A moved check scored again is skipped as its online run is" */
  it.each([
    [true, "skipped", 0],
    [false, "processed", 1],
  ])("scores it again with the editor %s as %s", async (isEditorOn, status, calls) => {
    const { service, inApp } = setup({ isEditorOn, retiredTypes: [ANSWER_MATCH] });
    const input = {
      ...movedJudge(ANSWER_MATCH),
      projectId: "project-1",
      traceId: "trace-1",
      evaluatorId: "evaluator-1",
      evaluatorVersion: 2,
      mappings: MAPPINGS,
    };

    const rescored = await service.rescoreTrace({ input, protections: INTERNAL_PROTECTIONS });

    expect(rescored).toMatchObject({ status });
    expect(inApp).toHaveLength(calls);
  });

  /** @scenario "A judge's own prompt reads a mapped field that is empty on the trace" */
  it.each([true, false])("asks a judge a person wrote, with the editor %s", async (isEditorOn) => {
    const { run, inApp } = runOn({ isEditorOn });

    expect(await run).toMatchObject({ status: "processed" });
    expect(inApp).toHaveLength(1);
  });

  /** @scenario "A moved check online with the new editor off is judged as before" */
  it("asks the judge of a moved check with the editor off", async () => {
    const { run, inApp } = runOn({ isEditorOn: false, retiredTypes: [ANSWER_MATCH] });

    expect(await run).toMatchObject({ status: "processed" });
    expect(inApp).toHaveLength(1);
  });

  /** @scenario "A moved check whose versions cannot be read is tried again" */
  it("fails the attempt when the versions cannot be read, and skips nothing", async () => {
    const { run, inApp } = runOn({
      isEditorOn: true,
      findRetiredTypes: async () => {
        throw new Error("the database did not answer");
      },
    });

    await expect(run).rejects.toThrow("the database did not answer");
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
  const runOf = (evaluatorType: string, given: Record<string, unknown>, mapped?: string[]) => {
    const [definition] = findEvaluatorDefinitions(evaluatorType);
    if (!definition) throw new Error(`${evaluatorType} is not built in`);
    const fields = mapped ?? [...definition.requiredFields, ...definition.optionalFields];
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

  /** @scenario "An optional field nothing maps is no error" */
  it.each([
    ["langevals/llm_boolean", ["output"]],
    ["langevals/basic", ["output"]],
    ["ragas/faithfulness", ["output", "contexts"]],
    ["ragas/response_context_precision", ["input", "contexts"]],
  ])("runs %s, and no such run counts towards the pause", async (evaluatorType, mapped) => {
    const { run } = runOf(evaluatorType, { output: "It is on its way." }, mapped);

    const result = await run;
    expect(result).toMatchObject({ status: expect.stringMatching(/^(processed|skipped)$/) });
    expect(result.error).toBeUndefined();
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
