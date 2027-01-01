/**
 * @vitest-environment node
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { evaluatorResultFailureOf } from "@langwatch/evaluation-contract";
import {
  LANGUAGE_DETECTION,
  readRetiredEvaluator,
  retiredEvaluatorTypes,
  RIGHT_LANGUAGE_PROMPT,
  SAME_MEANING_PROMPT,
  type EvaluatorApi,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  INSTANT_EVAL_JUDGE_MODEL_ID,
  instantEvalSkipped,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeCall,
} from "@langwatch/instant-eval-judge-contract";
import {
  type BuiltInModel,
  EvaluatorConfigError,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace, TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import {
  ownAnthropic,
  ownAzure,
  ownBedrock,
  openAiInEurope,
  openAiOff,
  ownProxy,
  ownProxyWithoutList,
  serverOpenAi,
} from "../../../../__tests__/support/provider-rows.fixtures.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../evaluation-llm-judge.service.ts";
import { EvaluationRetiredEvaluatorService } from "../evaluation-retired-evaluator.service.ts";

type Judge = InstantEvalJudgeApi["judge"];

const PRICE_USD = 0.0002;
const PROJECT_MODEL = "openai/gpt-6-luna";
const OWN_MODEL = "openai/decisions:gpt-6-luna";
const OWN_RESOLUTION = {
  kind: "own",
  model: OWN_MODEL,
  wire: "openai_decisions",
  providerModel: "gpt-6-luna",
  endpoint: "https://api.openai.com/v1/decisions",
  authHeader: "bearer",
  apiKey: "sk-test",
} as const;
const TEXTS = { input: "Waar is mijn bestelling?", output: "Your order ships tomorrow." };

const INSTRUCTIONS = "You are the ACME support agent. Never promise a refund.";
const TRACE: Trace = {
  trace_id: "trace-1",
  project_id: "project-1",
  metadata: { thread_id: "thread-1", expected_output: "It ships tomorrow." },
  input: { value: TEXTS.input },
  output: { value: TEXTS.output },
  timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
  spans: [
    {
      span_id: "span-1",
      trace_id: "trace-1",
      type: "llm",
      timestamps: { started_at: 1, finished_at: 2 },
      params: { "gen_ai.system_instructions": INSTRUCTIONS },
    },
  ],
};
type JudgeStructured = ModelProviderApi["judgeStructured"];

const labelled =
  (label: string): Judge =>
  async () => ({
    outcome: "judged",
    judgement: {
      verdicts: [{ questionId: "judge", label }],
      inputTokens: 80,
      isTextTruncated: false,
    },
    priceUsd: PRICE_USD,
  });

/** The probability that the reply is in the wrong language. */
const answering =
  (probability: number): Judge =>
  async () => ({
    outcome: "judged",
    judgement: {
      verdicts: [{ questionId: "judge", probability }],
      inputTokens: 80,
      isTextTruncated: false,
    },
    priceUsd: PRICE_USD,
  });

const notSetUp: Judge = async () => ({
  outcome: "judged",
  judgement: instantEvalSkipped("classifier_not_configured"),
  priceUsd: 0,
});

const allowanceUsed: Judge = async () => ({
  outcome: "refused",
  code: "instant_eval_free_budget_exhausted",
  message: "The free Instant Evals allowance is used.",
});

type OnlineRun = Parameters<EvaluationExecutionService["execute"]>[0];

function setup({
  judge,
  own = [],
  isSaas = true,
  ownColumn = false,
  env = {},
  projectModel = null,
  isWrongLanguage = true,
  isEditorOn = isSaas,
  callable = [],
  providers = {},
  label = "other",
}: {
  /** The category a chat model answers. */
  label?: string;
  /** The project's provider rows; every model of one that is on is served. */
  providers?: Awaited<ReturnType<ModelProviderApi["getExecutionProviders"]>>;
  /** The project has the new online evaluations editor. */
  isEditorOn?: boolean | "unreadable";
  /** The models the project's providers serve, beside its normal model. */
  callable?: string[];
  /** The project's normal evaluator model, and what it answers the question. */
  projectModel?: string | null;
  isWrongLanguage?: boolean;
  /** The project's Instant Evals run on its own model. */
  ownColumn?: boolean;
  judge: Judge;
  own?: string[];
  isSaas?: boolean;
  /** The variables the check's old service was set up with. */
  env?: Record<string, string>;
}) {
  const calls: InstantEvalJudgeCall[] = [];
  const sent: Parameters<JudgeStructured>[0][] = [];
  const providerReads: string[] = [];
  const judgeStructured: JudgeStructured = async (input) => {
    sent.push(input);
    const usage = {
      inputTokens: 1,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 1,
      reasoningTokens: 0,
    };
    const object = input.schema.parse({
      reasoning: "Fine",
      result: isWrongLanguage,
      label,
    });
    return { object, model: PROJECT_MODEL, usage, costUsd: 0 };
  };
  const projects = createApiFixture<ProjectApi>({
    findOrganizationId: async () => "organization-1",
  });
  const evaluators = createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result });
  const service = EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas,
    runs: { findTraceEvaluations: async () => [] },
    authz: createApiFixture(),
    traces: createApiFixture<TraceApi>({
      readTracesWithSpans: async () => [TRACE],
      readThreadsTraces: async () => [TRACE],
    }),
    spanDigest: { format: async () => "", formatThread: async () => "" },
    modelEnvResolver: { resolveForEvaluator: async () => ({ env, headers: {} }) },
    langevalsClient: {
      evaluate: async () => {
        throw new Error("langevals is never asked");
      },
    },
    projectModels: {
      findModelToCall: async ({ featureKey }) =>
        featureKey === "evaluator.create_default" ? projectModel : null,
    },
    evaluators,
    workflowExecutor: createApiFixture(),
    judges: {
      judge: async (call) => {
        calls.push(call);
        // Only LangWatch's own model is unavailable in these cases.
        return call.decisionModel && judge === notSetUp ? answering(0.9)(call) : judge(call);
      },
      routedSearchCall: async () => ({ outcome: "unrouted" }),
    },
    decisionModels: createApiFixture<ModelProviderApi>({
      resolveDecisionModel: async ({ model }) =>
        model === undefined && !ownColumn ? { kind: "langwatch" } : OWN_RESOLUTION,
      listDecisionModelsForProject: async () =>
        own.map((value): BuiltInModel => ({ value, label: value })),
    }),
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
      isLangWatchJudgeOn: async () => false,
    },
    media: judgeFiles(),
    monitorJudgments: notKeptMonitorJudgments(),
    projects,
    privacy: createApiFixture<DataPrivacyApi>(),
    llmJudge: EvaluationLlmJudgeService.create({
      models: createApiFixture<ModelProviderApi>({
        assertEvaluatorModelEnabled: async ({ model, providers: passed }) => {
          // The model provider module reads them itself where the caller passes none.
          if (!passed) providerReads.push(`to check ${model}`);
          const provider = providers[model.split("/")[0] ?? ""];
          if (provider?.enabled || callable.includes(model)) return;
          if (model === projectModel && !provider) return;
          throw new EvaluatorConfigError(`Model ${model} is not enabled`);
        },
        getExecutionProviders: async () => {
          providerReads.push("to choose");
          return providers;
        },
        judgeStructured,
      }),
      flags: createApiFixture<FeatureFlagApi>({
        isEnabled: async () => {
          if (isEditorOn === "unreadable") throw new Error("flags are down");
          return isEditorOn;
        },
      }),
      projects,
      evaluators,
      media: judgeFiles(),
    }),
  });
  /** A run of an online evaluation on the trace, as its queued command reaches the engine. */
  const runOnline = (moved: Partial<OnlineRun> = {}) =>
    service.execute({
      projectId: "project-1",
      traceId: TRACE.trace_id,
      evaluatorType: LANGUAGE_DETECTION,
      settings: {},
      mappings: null,
      monitor: {
        id: "monitor-1",
        isGuardrail: false,
        engine: { kind: "llm_judge", resultType: "pass_fail", failOn: ["true"] },
      },
      ...moved,
    });
  const run = ({
    settings = {},
    data = TEXTS,
    evaluatorType = LANGUAGE_DETECTION,
  }: {
    settings?: Record<string, unknown>;
    data?: Record<string, unknown>;
    evaluatorType?: string;
  } = {}) =>
    service.executeForData({
      projectId: "project-1",
      evaluatorType,
      data: { type: "default", data },
      settings,
    });
  const instructions = () => calls.map((call) => call.questions[0]?.instructions);
  return { run, runOnline, calls, sent, instructions, providerReads };
}

describe("a run that names a retired evaluator", () => {
  describe("given language detection with no expected language", () => {
    /** @scenario "A call by the old id runs the judge the upgrade writes" */
    it.each([
      { probability: 0.97, passed: false, score: 0, label: "true" },
      { probability: 0.02, passed: true, score: 1, label: "false" },
    ])("answers passed $passed at $probability", async ({ probability, ...verdict }) => {
      const { run, calls, instructions } = setup({
        judge: answering(probability),
        ownColumn: true,
      });

      const result = await run({ settings: { check_for: "input_matches_output" } });

      expect(instructions()).toEqual([RIGHT_LANGUAGE_PROMPT]);
      expect(calls[0]?.decisionModel?.model).toBe(OWN_MODEL);
      expect(calls[0]?.text).toContain(TEXTS.input);
      expect(calls[0]?.text).toContain(TEXTS.output);
      expect(result).toMatchObject({
        status: "processed",
        ...verdict,
        details: expect.stringContaining(`Ran as langevals/llm_boolean on ${OWN_MODEL}.`),
        cost: { currency: "USD", amount: PRICE_USD },
      });
    });
  });

  describe("given a self-hosted install", () => {
    /** @scenario "A self-hosted install asks its own decision model" */
    it("asks the project's first own decision model", async () => {
      const { run, calls, instructions } = setup({
        isSaas: false,
        judge: notSetUp,
        own: ["langwatch/instant-evals", OWN_MODEL, "fireworks/decisions:rune"],
        projectModel: PROJECT_MODEL,
      });

      const result = await run();

      expect(result).toMatchObject({
        status: "processed",
        passed: false,
        details: expect.stringContaining(`on ${OWN_MODEL}.`),
      });
      expect(calls.map((call) => call.decisionModel?.model)).toEqual([OWN_MODEL]);
      expect(instructions()).toEqual([RIGHT_LANGUAGE_PROMPT]);
    });

    /** @scenario "With no decision model the project's normal model judges" */
    it.each([
      { isWrongLanguage: true, passed: false, score: 0, label: "true" },
      { isWrongLanguage: false, passed: true, score: 1, label: "false" },
    ])(
      "asks the project's normal model, and answers passed $passed",
      async ({ isWrongLanguage, ...verdict }) => {
        const { run, calls, sent } = setup({
          isSaas: false,
          judge: notSetUp,
          own: ["langwatch/instant-evals"],
          projectModel: PROJECT_MODEL,
          isWrongLanguage,
        });

        const result = await run({ settings: { min_words: 7 } });

        // The first line names the texts, which the system turn holds as words.
        const question = RIGHT_LANGUAGE_PROMPT.slice(RIGHT_LANGUAGE_PROMPT.indexOf("\n") + 1);
        expect(sent).toMatchObject([
          { model: PROJECT_MODEL, system: expect.stringContaining(question) },
        ]);
        const messages = JSON.stringify(sent[0]?.messages);
        expect(messages).toContain(TEXTS.input);
        expect(messages).toContain(TEXTS.output);
        expect(calls).toEqual([]);
        expect(result).toMatchObject({
          status: "processed",
          ...verdict,
          details: `Ran as langevals/llm_boolean on ${PROJECT_MODEL}. Fine`,
        });
      },
    );

    /** @scenario "An online run sends only what the question names" */
    it("sends an online run's texts without the agent's system instructions", async () => {
      const { runOnline, sent } = setup({
        isSaas: false,
        judge: notSetUp,
        projectModel: PROJECT_MODEL,
        isEditorOn: true,
      });

      const result = await runOnline();

      const request = JSON.stringify(sent);
      expect(sent).toHaveLength(1);
      expect(request).toContain(TEXTS.input);
      expect(request).toContain(TEXTS.output);
      expect(request).not.toContain(INSTRUCTIONS);
      expect(result).toMatchObject({ status: "processed", passed: false });
    });

    const CONVERSATION = [{ input: "Where is my order?", output: "It ships tomorrow." }];
    const RESOLUTION = { evaluatorType: "langevals/query_resolution", settings: {} };
    const moved = readRetiredEvaluator(RESOLUTION);
    if (moved.kind === "current") throw new Error("query resolution is not retired");
    const RESOLUTION_JUDGE = moved.judgeOn({ model: PROJECT_MODEL, kind: "llm_judge" });

    /** @scenario "A conversation alone is enough for a check that reads one" */
    it.each(
      [RESOLUTION, RESOLUTION_JUDGE].flatMap((check) =>
        [true, false].map((isEditorOn) => ({ ...check, isEditorOn })),
      ),
    )(
      "asks the project's normal model about a conversation as $evaluatorType with the editor flag $isEditorOn",
      async ({ isEditorOn, ...check }) => {
        const { run, sent } = setup({
          isSaas: false,
          judge: notSetUp,
          projectModel: PROJECT_MODEL,
          isEditorOn,
        });

        const judged = await run({ ...check, data: { conversation: CONVERSATION } });
        const empty = await run({ ...check, data: { conversation: "[]" } });

        expect(judged).toMatchObject({ status: "processed" });
        expect(sent).toHaveLength(1);
        expect(JSON.stringify(sent)).toContain("Where is my order?");
        expect(empty).toMatchObject({ status: "skipped" });
      },
    );

    /** @scenario "With no model at all the result says what to set up" */
    it("answers an error that says what to set up when there is no model", async () => {
      const { run, calls } = setup({ isSaas: false, judge: notSetUp });

      const result = await run();

      expect(result).toMatchObject({
        status: "error",
        error_type: "model_not_configured",
        details: expect.stringContaining("Settings > Model Providers"),
      });
      expect(evaluatorResultFailureOf(result)).toMatchObject({ cause: "evaluator_model_disabled" });
      expect(result).not.toHaveProperty("passed");
      expect(calls).toEqual([]);
    });
  });

  describe("given no decision model, on either product", () => {
    const products = [
      { product: "Cloud with the editor off", isSaas: true, isEditorOn: false },
      { product: "Cloud with the editor on", isSaas: true, isEditorOn: true },
      { product: "self-hosted", isSaas: false },
    ];
    const answered = [
      { only: "Azure OpenAI", own: ownAzure, model: "azure/gpt-6-luna" },
      { only: "Anthropic", own: ownAnthropic, model: "anthropic/claude-haiku-5-5" },
      { only: "Bedrock", own: ownBedrock, model: "bedrock/eu.anthropic.claude-sonnet-5-5-v1:0" },
    ];
    const defaults = [
      { normal: "an OpenAI one with OpenAI off", projectModel: PROJECT_MODEL, openai: openAiOff },
      { normal: "none", projectModel: null, openai: serverOpenAi },
    ];
    const cases = products.flatMap((install) =>
      defaults.flatMap((settings) =>
        answered.map((provider) => ({ ...install, ...settings, ...provider })),
      ),
    );

    /** @scenario "A project whose default model cannot be called uses a provider it switched on" */
    it.each(cases)(
      "asks $only on $product when the normal model is $normal",
      async ({ isSaas, isEditorOn, projectModel, openai, own, model }) => {
        const install = { isSaas, isEditorOn, projectModel, providers: { ...openai, ...own } };
        for (const evaluatorType of [LANGUAGE_DETECTION, "langevals/similarity"]) {
          const { run, calls, sent } = setup({ judge: notSetUp, ...install });

          const result = await run({ evaluatorType });

          expect(sent.map((call) => call.model)).toEqual([model]);
          expect(calls).toEqual([]);
          expect(result).toMatchObject({
            status: "processed",
            details: expect.stringContaining(`on ${model}.`),
          });
        }
      },
    );

    /** @scenario "With no model at all the result says what to set up" */
    it.each(products)("asks no model on the server's key, on $product", async (install) => {
      const { run, calls, sent } = setup({
        judge: notSetUp,
        ...install,
        providers: serverOpenAi,
      });

      const result = await run();

      expect(result).toMatchObject({ status: "error", error_type: "model_not_configured" });
      expect([...calls, ...sent]).toEqual([]);
    });

    /** @scenario "A self-hosted check runs on its saved model" */
    it.each(["langevals/competitor_llm", "ragas/rouge_score", "langevals/similarity"])(
      "asks the model %s was saved with on a self-hosted install",
      async (evaluatorType) => {
        const { run, sent } = setup({
          isSaas: false,
          judge: notSetUp,
          projectModel: PROJECT_MODEL,
          providers: ownAnthropic,
        });
        const model = "anthropic/claude-opus-5-5";

        await run({
          evaluatorType,
          settings: { model },
          data: { ...TEXTS, expected_output: "Tomorrow." },
        });

        expect(sent.map((call) => call.model)).toEqual([model]);
      },
    );

    /** @scenario "A default model behind the project's own address keeps its own dates" */
    it.each([
      { listed: "lists it", providers: ownProxy },
      { listed: "lists none", providers: ownProxyWithoutList },
    ])(
      "asks a normal model named as a shut-down one where the project's address $listed",
      async ({ providers }) => {
        const projectModel = "openai/gpt-5-mini";
        const { run, sent } = setup({ isSaas: false, judge: notSetUp, projectModel, providers });

        await run();

        expect(sent.map((call) => call.model)).toEqual([projectModel]);
      },
    );

    /** @scenario "A vendor's own address, regional or not, keeps the vendor's dates" */
    it("asks the normal model for one OpenAI shut down, on OpenAI's address in Europe", async () => {
      const install = { isSaas: false, judge: notSetUp, projectModel: PROJECT_MODEL };
      const { run, sent } = setup({ ...install, providers: openAiInEurope });

      await run({ settings: { model: "openai/gpt-5-mini" } });

      expect(sent.map((call) => call.model)).toEqual([PROJECT_MODEL]);
    });

    /** @scenario "The project's providers are read once to choose a model" */
    it.each([
      { chosen: "the saved one", saved: "anthropic/claude-opus-5-5", projectModel: PROJECT_MODEL },
      {
        chosen: "the normal one",
        saved: "openai/gpt-4",
        projectModel: "anthropic/claude-opus-5-5",
      },
      { chosen: "one of its own provider", saved: "openai/gpt-6-sol", projectModel: PROJECT_MODEL },
    ])("reads the providers once when it asks $chosen", async ({ saved, projectModel }) => {
      const { run, sent, providerReads } = setup({
        isSaas: false,
        judge: notSetUp,
        projectModel,
        providers: { ...openAiOff, ...ownAnthropic },
      });

      await run({ settings: { model: saved } });

      expect(sent.map((call) => call.model?.split("/")[0])).toEqual(["anthropic"]);
      expect(providerReads).toEqual(["to choose"]);
    });
  });

  describe("given a Cloud project with the new editor on", () => {
    const saved = "anthropic/claude-sonnet-5-5";
    const everyField = { ...TEXTS, expected_output: "Tomorrow.", conversation: "user: hi" };
    const env = { AZURE_CONTENT_SAFETY_ENDPOINT: "https://acme", AZURE_CONTENT_SAFETY_KEY: "k" };
    // OpenAI's moderation API never had a key on Cloud, so that check is skipped there.
    const judged = retiredEvaluatorTypes().filter((type) => type !== "openai/moderation");

    /** @scenario "With the new editor on an older check keeps the model that answered it" */
    it.each(judged)("asks %s's saved model, else the normal one, else none", async (type) => {
      const check = { evaluatorType: type, data: everyField };
      const label = type === "langevals/sentiment" ? "neutral" : "other";
      const install = { judge: answering(0.9), env, label };
      const own = setup({ ...install, callable: [saved], projectModel: PROJECT_MODEL });
      const none = setup(install);

      await own.run({ ...check, settings: { model: saved } });
      await own.run(check);
      const unanswered = await none.run(check);

      expect(own.sent.map(({ model }) => model)).toEqual([saved, PROJECT_MODEL]);
      expect(unanswered).toMatchObject({ status: "error", error_type: "model_not_configured" });
      expect([...own.calls, ...none.calls, ...none.sent]).toEqual([]);
    });

    /** @scenario "A moved check goes on asking the project's default model" */
    it("sends an online run of a moved check without a model to the project's", async () => {
      const { runOnline, calls, sent } = setup({ judge: answering(0.9) });

      await runOnline({
        evaluatorType: "langevals/llm_boolean",
        settings: { prompt: RIGHT_LANGUAGE_PROMPT },
      });

      expect(sent).toMatchObject([{ featureKey: "evaluator.create_default" }]);
      expect(sent[0]).not.toHaveProperty("model");
      expect(calls).toEqual([]);
    });
  });

  describe("given a Cloud project with the new editor off", () => {
    const SAVED_MODEL = "anthropic/claude-sonnet-5-5";
    const COMPETITOR = {
      evaluatorType: "langevals/competitor_llm",
      settings: { model: SAVED_MODEL, max_tokens: 4096 },
    };
    const editorOff = {
      judge: answering(0.9),
      isEditorOn: false,
      projectModel: PROJECT_MODEL,
      callable: [SAVED_MODEL, "openai/gpt-5", "langwatch/instant-evals"],
    };

    /** @scenario "With the new editor off an older check runs on its saved model" */
    it.each([
      { evaluatorType: "langevals/off_topic" },
      { evaluatorType: "langevals/competitor_llm" },
      { evaluatorType: "langevals/competitor_llm_function_call" },
      { evaluatorType: "langevals/llm_answer_match" },
      { evaluatorType: "langevals/query_resolution" },
    ])("asks the model $evaluatorType was saved with", async ({ evaluatorType }) => {
      const { run, calls, sent } = setup(editorOff);

      await run({
        ...COMPETITOR,
        evaluatorType,
        data: { ...TEXTS, expected_output: "Tomorrow.", conversation: "user: hi" },
      });

      expect(sent.map(({ model }) => model)).toEqual([SAVED_MODEL]);
      expect(calls).toEqual([]);
    });

    /** @scenario "With the new editor off an older check runs on its saved model" */
    it("names the saved model for an online run, and when the flag cannot be read", async () => {
      const { runOnline, calls, sent } = setup({ ...editorOff, isEditorOn: "unreadable" });

      const result = await runOnline(COMPETITOR);

      expect(sent.map(({ model }) => model)).toEqual([SAVED_MODEL]);
      expect(calls).toEqual([]);
      expect(result).toMatchObject({
        status: "processed",
        passed: false,
        details: expect.stringContaining(`on ${SAVED_MODEL}.`),
      });
    });

    /** @scenario "With the new editor off an older check falls back to the normal model" */
    it.each([
      { why: "it names none", evaluatorType: LANGUAGE_DETECTION, settings: {} },
      { why: "its model is not served", settings: { model: "groq/llama" } },
      { why: "its model was shut down", settings: { model: "openai/gpt-5" } },
      { why: "it names a hosted one", settings: { model: "langwatch/instant-evals" } },
    ])("asks the project's normal model when $why", async ({ why: _why, ...check }) => {
      const { run, calls, sent } = setup(editorOff);

      const result = await run({ ...COMPETITOR, ...check });

      expect(sent.map(({ model }) => model)).toEqual([PROJECT_MODEL]);
      expect(calls).toEqual([]);
      expect(result).toMatchObject({ status: "processed" });
    });

    /** @scenario "With the new editor off the project's own decision model still comes first" */
    it("asks the project's own ready decision model first", async () => {
      const { run, calls, sent } = setup({ ...editorOff, ownColumn: true });

      await run(COMPETITOR);

      expect(calls.map((call) => call.decisionModel?.model)).toEqual([OWN_MODEL]);
      expect(sent).toEqual([]);
    });

    /** @scenario "With the new editor off a project with no model is told what to set up" */
    it("answers an error when the project has no model at all", async () => {
      const { run, calls, sent } = setup({ ...editorOff, projectModel: null, callable: [] });

      const result = await run(COMPETITOR);

      expect(result).toMatchObject({ status: "error", error_type: "model_not_configured" });
      expect([...calls, ...sent]).toEqual([]);
    });
  });

  describe("given the project's decision model refuses", () => {
    /** @scenario "A decision model that refuses is an error, not another model's answer" */
    it("answers an error and asks no other model", async () => {
      const { run, calls, sent } = setup({
        judge: allowanceUsed,
        ownColumn: true,
        projectModel: PROJECT_MODEL,
      });

      const result = await run();

      expect(result).toMatchObject({
        status: "error",
        details: expect.stringContaining("allowance is used"),
      });
      expect(calls).toHaveLength(1);
      expect(sent).toEqual([]);
    });
  });

  describe("given Instant Evals that run on the project's own model", () => {
    /** @scenario "The details name the model that answered" */
    it("asks that model and names it", async () => {
      const { run, calls } = setup({ judge: notSetUp, ownColumn: true });

      const result = await run();

      expect(calls.map((call) => call.decisionModel?.model)).toEqual([OWN_MODEL]);
      expect(result).toMatchObject({ details: expect.stringContaining(`on ${OWN_MODEL}.`) });
    });
  });

  describe("given an expected language for the output", () => {
    /** @scenario "The judge gets only the fields its question names" */
    it("sends the output and not the input", async () => {
      const { run, calls } = setup({ judge: answering(0.02), ownColumn: true });

      await run({
        settings: { check_for: "output_matches_language", expected_language: "NL" },
      });

      expect(calls[0]?.text).toContain(TEXTS.output);
      expect(calls[0]?.text).not.toContain(TEXTS.input);
    });

    it("asks about the output alone when there is no input", async () => {
      const { run, calls } = setup({ judge: answering(0.02), ownColumn: true });

      const result = await run({
        settings: { check_for: "output_matches_language", expected_language: "NL" },
        data: { output: TEXTS.output },
      });

      expect(result).toMatchObject({ status: "processed", passed: true });
      expect(calls).toHaveLength(1);
    });
  });

  describe("given no expected language", () => {
    /** @scenario "With no input and no expected language the check is skipped" */
    it.each([{ output: TEXTS.output }, { ...TEXTS, input: "  " }, { ...TEXTS, input: null }])(
      "skips %j and asks no model",
      async (data) => {
        const { run, calls } = setup({ judge: answering(0.97) });

        const result = await run({ data });

        expect(result).toMatchObject({
          status: "skipped",
          details: expect.stringContaining("no input to compare the output with"),
        });
        expect(calls).toEqual([]);
      },
    );
  });

  describe("given a check that answers with a topic", () => {
    const run = { evaluatorType: "langevals/off_topic", data: { input: TEXTS.input } };
    const settings = {
      allowed_topics: [
        { topic: "orders", description: "Where an order is" },
        { topic: "returns", description: "Sending something back" },
      ],
    };

    /** @scenario "A category check answers with one of its labels" */
    it.each([
      { label: "orders", passed: true },
      { label: "other", passed: false },
    ])("answers passed $passed for $label", async ({ label, passed }) => {
      const { run: evaluate, calls } = setup({ judge: labelled(label), ownColumn: true });

      const result = await evaluate({ ...run, settings });

      expect(result).toMatchObject({ status: "processed", label, passed });
      expect(JSON.stringify(calls[0]?.questions[0])).toMatch(/orders.*returns.*other/);
    });
  });

  describe("given a check that needed a service of its own", () => {
    const AZURE = { AZURE_CONTENT_SAFETY_ENDPOINT: "https://acme", AZURE_CONTENT_SAFETY_KEY: "k" };
    const OPENAI = { OPENAI_API_KEY: "sk-test" };

    /** @scenario "A check whose service was never set up still judges nothing" */
    it.each([
      { evaluatorType: "azure/content_safety", says: "Azure Safety provider not configured" },
      { evaluatorType: "azure/jailbreak", says: "Azure Safety provider not configured" },
      { evaluatorType: "azure/prompt_injection", says: "Azure Safety provider not configured" },
      { evaluatorType: "openai/moderation", env: OPENAI, says: "never set up here" },
      { evaluatorType: "openai/moderation", isSaas: false, says: "never set up here" },
    ])("skips $evaluatorType and asks no model", async ({ evaluatorType, says, ...install }) => {
      const { run, calls } = setup({ judge: answering(0.9), ...install });

      const result = await run({ evaluatorType });

      expect(result).toMatchObject({ status: "skipped", details: expect.stringContaining(says) });
      expect(calls).toEqual([]);
    });

    /** @scenario "A check whose service was never set up still judges nothing" */
    it.each([
      { evaluatorType: "azure/content_safety", env: AZURE, ownColumn: true },
      { evaluatorType: "openai/moderation", env: OPENAI, isSaas: false, own: [OWN_MODEL] },
    ])("asks its judge for $evaluatorType where it was", async ({ evaluatorType, ...install }) => {
      const { run, calls } = setup({ judge: answering(0.9), ...install });

      const result = await run({ evaluatorType });

      expect(result).toMatchObject({ status: "processed", passed: false, score: 0 });
      expect(calls).toHaveLength(1);
    });

    /** @scenario "A moved check needs only the texts it needed before" */
    it.each([
      { evaluatorType: "azure/content_safety", env: AZURE },
      { evaluatorType: "azure/prompt_injection", env: AZURE },
      { evaluatorType: "langevals/competitor_llm" },
    ])("asks $evaluatorType about the input alone", async ({ evaluatorType, ...install }) => {
      const { run, calls } = setup({ judge: answering(0.1), ownColumn: true, ...install });

      const result = await run({ evaluatorType, data: { input: TEXTS.input } });

      expect(result).toMatchObject({ status: "processed", passed: true });
      const asked = JSON.stringify(calls);
      expect(asked).toContain("Read the person's message");
      expect(asked).not.toMatch(/\{%|agent's reply|documents the agent was given/);
    });

    /** @scenario "A moved check needs only the texts it needed before" */
    it.each([{ ownColumn: true }, { isSaas: false, own: [OWN_MODEL] }])(
      "does not judge a run with neither text, on %j",
      async (install) => {
        const { run, calls } = setup({ judge: answering(0.1), ...install });

        const result = await run({
          evaluatorType: "langevals/competitor_llm",
          data: { input: "", output: " " },
        });

        expect(result.status).toBe("skipped");
        expect(calls).toEqual([]);
      },
    );
  });

  describe("given an online evaluation on a check the upgrade moved", () => {
    const movedTo = (evaluatorType: string, kind: "decision" | "llm_judge") => {
      const read = readRetiredEvaluator({ evaluatorType, settings: {} });
      if (read.kind !== "retired") throw new Error(`${evaluatorType} is not in the table`);
      const model = kind === "decision" ? INSTANT_EVAL_JUDGE_MODEL_ID : PROJECT_MODEL;
      const { engine, settings, ...judge } = read.judgeOn({ model, kind });
      const monitor = { id: "monitor-1", isGuardrail: false, engine };
      return { evaluatorType: judge.evaluatorType, settings, monitor };
    };
    const answerMatch = {
      evaluatorType: "langevals/llm_answer_match",
      mapping: {
        output: { source: "output" },
        expected_output: { source: "metadata", key: "expected_output" },
      },
      reads: "It ships tomorrow.",
    };
    const queryResolution = {
      evaluatorType: "langevals/query_resolution",
      mapping: {
        conversation: { type: "thread", source: "traces", selectedFields: ["input", "output"] },
      },
      reads: TEXTS.input,
    };

    /** @scenario "A moved online check still reads the fields it was given" */
    it.each([
      { ...answerMatch, kind: "decision" as const },
      { ...queryResolution, kind: "decision" as const },
      { ...answerMatch, kind: "llm_judge" as const },
      { ...queryResolution, kind: "llm_judge" as const },
    ])("sends the $kind of $evaluatorType what its mapping reads", async (check) => {
      const isSaas = check.kind === "decision";
      const { runOnline, calls, sent } = setup({
        judge: answering(0.9),
        isSaas,
        projectModel: PROJECT_MODEL,
        isEditorOn: true,
      });
      const mappings = { mapping: check.mapping, expansions: [] } as never;

      const result = await runOnline({ ...movedTo(check.evaluatorType, check.kind), mappings });

      expect(result).toMatchObject({ status: "processed" });
      expect(calls).toHaveLength(isSaas ? 1 : 0);
      expect(sent).toHaveLength(isSaas ? 0 : 1);
      expect(JSON.stringify([calls, sent])).toContain(check.reads);
    });
  });

  describe("given an online answer match saved without a model", () => {
    /** @scenario "An online answer match without a model runs on the project's normal model" */
    it("asks the project's Azure model as a judge", async () => {
      const model = "azure/gpt-5-mini";
      const { runOnline, calls, sent } = setup({
        judge: notSetUp,
        isEditorOn: false,
        projectModel: model,
      });
      const mapping = {
        output: { source: "output" },
        expected_output: { source: "metadata", key: "expected_output" },
      };

      const result = await runOnline({
        evaluatorType: "langevals/llm_answer_match",
        settings: {},
        mappings: { mapping, expansions: [] } as never,
      });

      expect(sent.map((request) => request.model)).toEqual([model]);
      expect(calls).toEqual([]);
      expect(result).toMatchObject({ status: "processed" });
    });
  });

  describe("given a word-overlap score", () => {
    const data = { output: "It ships tomorrow.", expected_output: "It leaves in a day." };

    /** @scenario "The BLEU and ROUGE scores ask whether the two texts say the same" */
    it.each([
      { evaluatorType: "ragas/bleu_score", probability: 0.96, passed: true, score: 1 },
      { evaluatorType: "ragas/rouge_score", probability: 0.03, passed: false, score: 0 },
    ])("answers $evaluatorType with $score", async ({ evaluatorType, probability, ...verdict }) => {
      const { run, calls, instructions } = setup({
        judge: answering(probability),
        ownColumn: true,
      });

      const result = await run({ evaluatorType, data, settings: { rouge_type: "rougeL" } });

      expect(instructions()).toEqual([
        SAME_MEANING_PROMPT.replace("{{expected_output}}", "the expected output below"),
      ]);
      expect(calls[0]?.text).toContain(data.expected_output);
      expect(result).toMatchObject({ status: "processed", ...verdict });
    });

    /** @scenario "BLEU and ROUGE ask the project's normal model whatever the editor flag says" */
    it.each([
      { evaluatorType: "ragas/bleu_score", settings: {} },
      { evaluatorType: "ragas/rouge_score", settings: {} },
      // As the upgrade saves it.
      {
        evaluatorType: "langevals/llm_boolean",
        settings: { model: PROJECT_MODEL, prompt: SAME_MEANING_PROMPT },
      },
    ])("sends the expected output for $evaluatorType with the editor off", async (check) => {
      const { run, sent } = setup({
        isSaas: false,
        judge: notSetUp,
        projectModel: PROJECT_MODEL,
      });

      const result = await run({ ...check, data });

      expect(sent.map(({ model }) => model)).toEqual([PROJECT_MODEL]);
      expect(JSON.stringify(sent)).toContain(data.expected_output);
      expect(result).toMatchObject({ status: "processed", passed: true });
    });

    /** @scenario "With no expected output there is nothing to compare" */
    it("skips a call with no expected output and asks no model", async () => {
      const { run, calls } = setup({ judge: answering(0.9) });

      const result = await run({
        evaluatorType: "ragas/bleu_score",
        data: { output: data.output },
      });

      expect(result).toMatchObject({
        status: "skipped",
        details: expect.stringContaining("no expected output"),
      });
      expect(calls).toEqual([]);
    });
  });
});

describe("the retired checks of a project", () => {
  const AZURE = { AZURE_CONTENT_SAFETY_ENDPOINT: "https://acme", AZURE_CONTENT_SAFETY_KEY: "k" };
  const OPENAI = { OPENAI_API_KEY: "sk-test" };
  const AZURE_CHECKS = ["azure/content_safety", "azure/jailbreak", "azure/prompt_injection"];

  /** @scenario "A check whose service was never set up is not offered for a new evaluation" */
  it.each([
    { given: "no keys", env: {}, isSaas: true, notSetUp: [...AZURE_CHECKS, "openai/moderation"] },
    { given: "Azure keys", env: AZURE, isSaas: true, notSetUp: ["openai/moderation"] },
    { given: "an OpenAI key, self-hosted", env: OPENAI, isSaas: false, notSetUp: AZURE_CHECKS },
    { given: "every key", env: { ...AZURE, ...OPENAI }, isSaas: false, notSetUp: [] },
  ])("names those not set up with $given", async ({ env, isSaas, notSetUp }) => {
    const retired = EvaluationRetiredEvaluatorService.create({
      evaluators: createApiFixture<EvaluatorApi>(),
      decisionModels: createApiFixture<ModelProviderApi>(),
      projectModels: { findModelToCall: async () => null },
      modelEnvResolver: { resolveForEvaluator: async () => ({ env, headers: {} }) },
      isSaas,
    });

    const types = await retired.findTypesNotSetUp({ projectId: "project-1" });

    expect(types.toSorted()).toEqual(notSetUp);
  });
});
