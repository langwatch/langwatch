/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  type EvaluatorApi,
  type EvaluatorEngine,
  readRetiredEvaluator,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { EvaluatorConfigError, type ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, onTestFinished } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import {
  openAiOff,
  ownAnthropic,
  ownAzure,
} from "../../../../__tests__/support/provider-rows.fixtures.ts";
import type { LangevalsEvaluateParams } from "../../../evaluators/services/langevals-evaluator.service.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../evaluation-llm-judge.service.ts";
import { EvaluationRetiredEvaluatorService } from "../evaluation-retired-evaluator.service.ts";

type RunInput = Parameters<EvaluationExecutionService["executeForData"]>[0];

const MODEL = "azure/gpt-5-mini";
const PROMPT = "Return false when the output is rude";
const DATA = { input: "Hello", output: "Go away", contexts: ["Be kind"] };
/** An Azure provider behind an API gateway, with a version and a header of its own. */
const GATEWAY = {
  env: {
    X_LITELLM_model: MODEL,
    X_LITELLM_api_base: "https://gateway.acme.test/azure",
    X_LITELLM_use_azure_gateway: "true",
    X_LITELLM_api_version: "2024-10-21",
    X_LITELLM_extra_headers: '{"x-team":"support"}',
  },
  headers: { "x-langwatch-private-endpoints": "signed" },
};
const PASS_FAIL: EvaluatorEngine = { kind: "llm_judge", resultType: "pass_fail" };

type Setup = {
  isEditorOn?: boolean;
  hasLangevals?: boolean;
  env?: Record<string, string>;
  /** What langevals answers. */
  answer?: () => Promise<SingleEvaluationResult>;
  /** What the judge in the app does with the project's address, before it fails. */
  callInApp?: () => Promise<unknown>;
  projectModel?: string;
  /** The project's provider rows. */
  providers?: Awaited<ReturnType<ModelProviderApi["getExecutionProviders"]>>;
  /** Whether the project's Azure provider is on. */
  isAzureOn?: boolean;
};

const PASSED: SingleEvaluationResult = { status: "processed", passed: true, details: "langevals" };

function setup({
  isEditorOn = false,
  hasLangevals = true,
  env = GATEWAY.env,
  answer = async () => PASSED,
  callInApp = async () => undefined,
  projectModel = MODEL,
  isAzureOn = true,
  providers = {},
}: Setup = {}) {
  const langevals: LangevalsEvaluateParams[] = [];
  const asked: (string | undefined)[] = [];
  const read: string[] = [];
  const compared: string[] = [];
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const evaluators = createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result });
  const models = createApiFixture<ModelProviderApi>({
    assertEvaluatorModelEnabled: async ({ model }) => {
      const isOff = providers[model.split("/")[0] ?? ""]?.enabled === false;
      if (!isOff && (isAzureOn || !model.startsWith("azure/"))) return;
      throw new EvaluatorConfigError("The model's provider is not enabled");
    },
    getExecutionProviders: async ({ projectId }) => {
      read.push(projectId);
      return providers;
    },
    judgeStructured: async ({ model }) => {
      asked.push(model);
      await callInApp();
      throw new Error("judged in the app");
    },
  });
  const llmJudge = EvaluationLlmJudgeService.create({
    models,
    flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => isEditorOn }),
    projects,
    evaluators,
    media: judgeFiles(),
    hasLangevals,
  });
  const modelEnvResolver = {
    resolveForEvaluator: async ({ settings }: { settings?: Record<string, unknown> | null }) => {
      const model = settings?.model;
      const names = "X_LITELLM_model" in env && typeof model === "string";
      return { ...GATEWAY, env: names ? { ...env, X_LITELLM_model: model } : env };
    },
  };
  const judgeModels = {
    decisionModels: createApiFixture<ModelProviderApi>({
      resolveDecisionModel: async () => ({ kind: "langwatch" }),
    }),
    projectModels: { findModelToCall: async () => projectModel },
    isSaas: true,
    modelEnvResolver,
    llmJudge,
    evaluators,
  };
  const service = EvaluationExecutionService.create({
    ...judgeModels,
    comparisons: {
      run: async ({ evaluatorType }) => {
        compared.push(evaluatorType);
        return { status: "processed", details: "compared in the app" };
      },
    },
    traces: createApiFixture(),
    runs: { findTraceEvaluations: async () => [] },
    authz: createApiFixture(),
    spanDigest: createApiFixture(),
    langevalsClient: {
      evaluate: async (params) => {
        langevals.push(params);
        return answer();
      },
    },
    evaluators,
    workflowExecutor: createApiFixture(),
    judges: createApiFixture(),
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
      isLangWatchJudgeOn: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects,
    privacy: createApiFixture<DataPrivacyApi>(),
    media: judgeFiles(),
  });
  const run = (input: Partial<RunInput> = {}) =>
    service.executeForData({
      projectId: "project-1",
      evaluatorType: "langevals/llm_boolean",
      data: { type: "default", data: DATA },
      settings: { model: MODEL, prompt: PROMPT },
      ...input,
    });
  return {
    run,
    langevals,
    asked,
    compared,
    read,
    retired: EvaluationRetiredEvaluatorService.create(judgeModels),
  };
}

/** Azure as it answers a v1 route put behind an address that already holds a path. */
async function fakeAzure() {
  const paths: string[] = [];
  const server = createServer((request, response) => {
    paths.push(request.url ?? "");
    const isUnknown = request.url?.endsWith("/openai/v1/chat/completions");
    const body = isUnknown ? { error: { code: "404", message: "Resource not found" } } : {};
    response.writeHead(isUnknown ? 404 : 200, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void server.close());
  return { paths, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const monitor = (engine: EvaluatorEngine | null) => ({
  id: "monitor-1",
  isGuardrail: false,
  isThreadLevel: false,
  engine,
});

describe("a check whose model is on Azure", () => {
  describe("given a project with release_online_evaluations_editor off", () => {
    /** @scenario "A check on an Azure model is still answered by langevals" */
    it.each([
      "langevals/llm_boolean",
      "langevals/llm_score",
      "langevals/llm_category",
      "langevals/select_best_compare",
      "langevals/pairwise_compare",
      "langevals/off_topic",
      "langevals/competitor_llm",
      "langevals/competitor_llm_function_call",
      "langevals/llm_answer_match",
      "langevals/query_resolution",
      "ragas/faithfulness",
      "ragas/response_context_precision",
      "ragas/response_context_recall",
      "ragas/factual_correctness",
      "ragas/rubrics_based_scoring",
      "ragas/sql_query_equivalence",
      "ragas/summarization_score",
    ])("asks langevals for %s with the provider's own settings", async (evaluatorType) => {
      const { run, langevals, asked, compared } = setup();
      const settings = { model: MODEL, prompt: PROMPT };

      const result = await run({ evaluatorType, settings });

      expect(langevals).toEqual([
        expect.objectContaining({ evaluatorType, data: DATA, settings, ...GATEWAY }),
      ]);
      expect(result).toEqual({ status: "processed", passed: true, details: "langevals" });
      expect([...asked, ...compared]).toEqual([]);
    });

    /** @scenario "Answer relevancy on an Azure model is judged in the app" */
    it.each([
      { saved: "none", embeddings: {} },
      { saved: "one on Azure", embeddings: { embeddings_model: "azure/text-embedding-3-small" } },
    ])("keeps answer relevancy with embeddings model $saved in the app", async ({ embeddings }) => {
      const evaluatorType = "ragas/response_relevancy";
      for (const model of [{ model: MODEL }, {}]) {
        const { run, langevals, asked } = setup();

        await run({ evaluatorType, settings: { ...model, ...embeddings } }).catch(() => undefined);

        expect(langevals).toEqual([]);
        expect(asked).toHaveLength(1);
      }
    });

    /** @scenario "A sentiment check never runs on langevals under its own type" */
    it("sends no sentiment check, whatever its embeddings model", async () => {
      const evaluatorType = "langevals/sentiment";
      const { run, langevals, retired } = setup();
      const embeddings = { embeddings_model: "azure/text-embedding-3-small" };

      for (const settings of [{ model: MODEL }, { model: MODEL, ...embeddings }]) {
        const [judge] = await retired.judgesOf({ projectId: "project-1", evaluatorType, settings });
        await run({ evaluatorType, settings });

        expect(judge?.evaluatorType).toBe("langevals/llm_category");
        expect(langevals.pop()).toMatchObject({
          evaluatorType: "langevals/llm_category",
          settings: judge?.settings,
        });
        expect(langevals).toEqual([]);
      }
    });

    /** @scenario "An Azure address that ends in the v1 route reaches langevals as its resource" */
    it.each([
      "https://acme.openai.azure.com",
      "https://acme.cognitiveservices.azure.com",
      "https://acme.services.ai.azure.com",
    ])("drops /openai and /openai/v1 from %s", async (resource) => {
      for (const ending of ["/openai", "/openai/", "/openai/v1", "/openai/v1/"]) {
        const base = `${resource}${ending}`;
        const { run, langevals } = setup({ env: { X_LITELLM_api_base: base } });

        await run();

        expect(langevals[0]?.env).toEqual({ X_LITELLM_api_base: resource });
      }
    });

    /** @scenario "An Azure address that ends in the v1 route reaches langevals as its resource" */
    it.each([
      { kept: "another host", base: "https://proxy.acme.test/openai/v1" },
      {
        kept: "a host that only starts alike",
        base: "https://a.openai.azure.com.acme.test/openai",
      },
      { kept: "a deployment", base: "https://acme.openai.azure.com/openai/deployments/judge" },
      {
        kept: "a deployment of that name",
        base: "https://acme.openai.azure.com/openai/deployments/openai",
      },
      {
        kept: "a gateway",
        base: "https://acme.openai.azure.com/openai/v1",
        gateway: { X_LITELLM_use_azure_gateway: "true" },
      },
    ])("keeps the address of $kept", async ({ base, gateway }) => {
      const env = { X_LITELLM_api_base: base, ...gateway };
      const { run, langevals } = setup({ env });

      await run();

      expect(langevals[0]?.env).toEqual(env);
    });

    /** @scenario "A check on an Azure model is still answered by langevals" */
    it.each([
      { address: "a plain resource", base: "https://acme.openai.azure.com" },
      {
        address: "a full deployment",
        base: "https://acme.openai.azure.com/openai/deployments/judge/chat/completions",
      },
      { address: "a regional host", base: "https://eastus.api.cognitive.microsoft.com" },
    ])("sends the address of $address as it is saved", async ({ base }) => {
      const env = {
        X_LITELLM_model: MODEL,
        X_LITELLM_api_base: base,
        X_LITELLM_api_version: "2024-10-21",
      };
      const { run, langevals, asked } = setup({ env });

      await run();

      expect(langevals).toEqual([expect.objectContaining({ env })]);
      expect(asked).toEqual([]);
    });

    /** @scenario "A saved Azure address with a path reaches langevals as it is saved" */
    it.each(["/openai/deployments/judge", "/openai/deployments/judge/chat/completions", "/v1"])(
      "keeps %s, which answers 404 to the route the app puts behind it",
      async (path) => {
        const azure = await fakeAzure();
        const base = `${azure.origin}${path}`;
        const statuses: number[] = [];
        const callInApp = async () => {
          const { status } = await fetch(`${base}/openai/v1/chat/completions`);
          statuses.push(status);
        };
        const env = { X_LITELLM_model: MODEL, X_LITELLM_api_base: base };
        const inApp = setup({ env, callInApp, hasLangevals: false });
        const { run, langevals, asked } = setup({ env, callInApp });

        await inApp.run().catch(() => undefined);
        expect(statuses).toEqual([404]);
        expect(azure.paths).toEqual([`${path}/openai/v1/chat/completions`]);

        await expect(run()).resolves.toEqual(PASSED);
        expect(langevals.map((sent) => sent.env.X_LITELLM_api_base)).toEqual([base]);
        expect(asked).toEqual([]);
        expect(azure.paths).toHaveLength(1);
      },
    );

    /** @scenario "A check whose Azure key is missing or refused fails and asks no other model" */
    it.each([
      { key: "a refused key", details: "AuthenticationError: 401 Access denied" },
      { key: "no key", details: "RequestEndpointWithoutKeyError" },
    ])("reports the failure of $key and asks nothing else", async ({ details }) => {
      const failed: SingleEvaluationResult = {
        status: "error",
        error_type: "EvaluatorError",
        details,
        traceback: [],
      };
      const { run, langevals, asked, compared } = setup({ answer: async () => failed });

      await expect(run()).resolves.toEqual(failed);

      expect(langevals).toHaveLength(1);
      expect([...asked, ...compared]).toEqual([]);
    });

    /** @scenario "A check saved without a model asks the project's own Azure model on langevals" */
    it.each([
      { evaluatorType: "langevals/llm_boolean", online: { monitor: monitor(PASS_FAIL) } },
      { evaluatorType: "langevals/llm_boolean", online: { monitor: monitor(null) } },
      { evaluatorType: "ragas/faithfulness", online: { monitor: monitor(null) } },
      { evaluatorType: "ragas/faithfulness", online: {} },
    ])("fills the project's model in for $evaluatorType", async ({ evaluatorType, online }) => {
      const { run, langevals, asked } = setup();

      await run({ evaluatorType, settings: { max_tokens: 8192 }, ...online });

      expect(langevals.map((sent) => sent.settings)).toEqual([{ max_tokens: 8192, model: MODEL }]);
      expect(langevals[0]).toMatchObject({ evaluatorType, env: GATEWAY.env });
      expect(asked).toEqual([]);
    });

    /** @scenario "A retired check whose Azure model is turned off runs on the project's own model" */
    it.each([
      { as: "an evaluation", isGuardrail: false },
      { as: "a guardrail", isGuardrail: true },
    ])("never sends it to langevals as $as", async ({ isGuardrail }) => {
      const projectModel = "openai/gpt-6-luna";
      const { run, langevals, asked, retired } = setup({ isAzureOn: false, projectModel });
      const check = { evaluatorType: "langevals/off_topic", settings: { model: MODEL } };

      await run({ ...check, isGuardrail }).catch(() => undefined);

      expect(langevals).toEqual([]);
      expect(asked).toEqual([projectModel]);
      const [judge] = await retired.judgesOf({ projectId: "project-1", ...check });
      expect(judge?.settings.model).toBe(projectModel);
    });

    /** @scenario "The project's providers are read once to choose a model" */
    it("reads the providers once to leave langevals and find a model that runs", async () => {
      const { run, langevals, asked, read } = setup({ isAzureOn: false, providers: ownAnthropic });
      const check = { evaluatorType: "langevals/off_topic", settings: { model: MODEL } };

      await run(check).catch(() => undefined);

      expect(langevals).toEqual([]);
      expect(asked).toEqual([expect.stringMatching(/^anthropic\//)]);
      expect(read).toEqual(["project-1"]);
    });

    /** @scenario "A check that ends on an Azure model goes where Azure models go" */
    it("sends the judge of a check on the only provider the project has on, Azure", async () => {
      const { run, langevals, asked } = setup({
        projectModel: "openai/gpt-6-luna",
        providers: { ...openAiOff, ...ownAzure },
      });

      await run({ evaluatorType: "langevals/sentiment", settings: {} });

      expect(langevals).toEqual([
        expect.objectContaining({
          evaluatorType: "langevals/llm_category",
          settings: expect.objectContaining({ model: "azure/gpt-6-luna" }),
          env: { ...GATEWAY.env, X_LITELLM_model: "azure/gpt-6-luna" },
        }),
      ]);
      expect(asked).toEqual([]);
    });

    /** @scenario "A saved judge sends langevals the same request after the upgrade moved it" */
    it.each([
      ["langevals/llm_boolean", PASS_FAIL],
      ["langevals/llm_score", { kind: "llm_judge", resultType: "score" }],
      ["langevals/llm_category", { kind: "llm_judge", resultType: "category" }],
    ] as const)("asks the same of %s with and without a stored engine", async (type, engine) => {
      const { run, langevals } = setup();
      const saved = { evaluatorType: type, settings: { model: MODEL, prompt: PROMPT } };

      await run({ ...saved, monitor: monitor(null) });
      await run({ ...saved, monitor: monitor(engine) });

      expect(langevals).toHaveLength(2);
      expect(langevals[1]).toEqual(langevals[0]);
    });

    /** @scenario "A saved judge sends langevals the same request after the upgrade moved it" */
    it.each([
      { evaluatorType: "lingua/language_detection", isSent: true },
      { evaluatorType: "langevals/off_topic", isSent: true },
      { evaluatorType: "langevals/competitor_llm", isSent: false },
      { evaluatorType: "langevals/query_resolution", isSent: false },
      { evaluatorType: "langevals/sentiment", isSent: true },
      { evaluatorType: "langevals/similarity", isSent: true },
      { evaluatorType: "langevals/llm_answer_match", isSent: false },
      { evaluatorType: "langevals/competitor_llm_function_call", isSent: false },
      { evaluatorType: "azure/content_safety", isSent: false },
      { evaluatorType: "azure/jailbreak", isSent: true },
      { evaluatorType: "azure/prompt_injection", isSent: false },
      { evaluatorType: "openai/moderation", isSent: false },
      { evaluatorType: "ragas/bleu_score", isSent: false },
      { evaluatorType: "ragas/rouge_score", isSent: false },
    ])("moved from $evaluatorType, goes to langevals: $isSent", async (moved) => {
      const reading = readRetiredEvaluator({ evaluatorType: moved.evaluatorType, settings: {} });
      if (reading.kind !== "retired") throw new Error("expected a retired check");
      const { engine, ...judge } = reading.judgeOn({ model: MODEL, kind: "llm_judge" });
      const { run, langevals, asked } = setup();

      await run({ ...judge, monitor: monitor(engine) }).catch(() => undefined);

      expect(langevals.map((sent) => sent.settings)).toEqual(moved.isSent ? [judge.settings] : []);
      expect(asked).toEqual(moved.isSent ? [] : [MODEL]);
    });

    it("sends a prompt that names another field as it is written", async () => {
      const { run, langevals } = setup();
      const settings = { model: MODEL, prompt: "Follow {{policy}}" };

      await run({ settings });

      expect(langevals[0]?.settings).toEqual(settings);
    });

    /** @scenario "A check on an Azure model is still answered by langevals" */
    it("sends a retired check's own settings, never those of the judge it became", async () => {
      const { run, langevals } = setup();
      const settings = { model: MODEL, max_tokens: 8192, allowed_topics: [{ topic: "travel" }] };

      await run({ evaluatorType: "langevals/off_topic", settings });

      expect(langevals).toHaveLength(1);
      expect(langevals[0]).toMatchObject({ evaluatorType: "langevals/off_topic", data: DATA });
      expect(langevals[0]?.settings).toEqual(settings);
    });

    /** @scenario "A retired check on the project's own Azure model reaches langevals when it can" */
    it("sends the judge language detection became, on the project's model", async () => {
      const { run, langevals, asked } = setup();

      await run({ evaluatorType: "lingua/language_detection", settings: {} });

      expect(langevals).toEqual([
        expect.objectContaining({
          evaluatorType: "langevals/llm_boolean",
          data: { input: DATA.input, output: DATA.output },
          settings: expect.objectContaining({ model: MODEL }),
        }),
      ]);
      expect(asked).toEqual([]);
    });

    /** @scenario "A retired check on the project's own Azure model reaches langevals when it can" */
    it("applies the failing answer of a similarity check to the answer of langevals", async () => {
      const { run, langevals } = setup();
      const settings = { field: "output", rule: "is_not_similar_to", value: "Go away" };

      const result = await run({ evaluatorType: "langevals/similarity", settings });

      expect(langevals).toHaveLength(1);
      expect(result).toMatchObject({ status: "processed", passed: false });
    });

    /** @scenario "A retired check on the project's own Azure model reaches langevals when it can" */
    it.each(
      ["ragas/bleu_score", "ragas/rouge_score"].flatMap((evaluatorType) =>
        [{}, { model: MODEL }].map((settings) => ({ evaluatorType, settings })),
      ),
    )(
      "judges $evaluatorType in the app with settings $settings, as langevals reads no expected output",
      async ({ evaluatorType, settings }) => {
        const { run, langevals, asked } = setup();
        const data = { ...DATA, expected_output: "Hi" };

        await run({
          evaluatorType,
          settings,
          data: { type: "default", data },
        }).catch(() => undefined);

        expect(asked).toEqual([MODEL]);
        expect(langevals).toEqual([]);
      },
    );

    it("sends the prompt alone when the judge saved it as its one message", async () => {
      const { run, langevals } = setup();
      const messages = [{ role: "system", content: PROMPT }];

      await run({ settings: { model: MODEL, prompt: PROMPT, messages } });

      expect(langevals[0]?.settings).toEqual({ model: MODEL, prompt: PROMPT });
    });

    it("leaves out a pairwise prompt the comparison cannot fill", async () => {
      const { run, langevals } = setup();
      const prompt = "{candidate_a_output} or {candidate_b_output}?";

      await run({
        evaluatorType: "langevals/select_best_compare",
        settings: { model: MODEL, prompt },
      });

      expect(langevals[0]?.settings).toEqual({ model: MODEL });
    });

    /** @scenario "A check on Azure runs the same for an online evaluation and a draft" */
    it.each([
      { from: "an online evaluation", engine: { ...PASS_FAIL }, id: "monitor-1" },
      { from: "a draft", engine: { ...PASS_FAIL }, id: undefined },
    ])("asks langevals for $from", async ({ engine, id }) => {
      const { run, langevals, asked } = setup();

      await run({ monitor: { ...monitor(engine), ...(id ? { id } : {}) } });

      expect(langevals).toHaveLength(1);
      expect(asked).toEqual([]);
    });

    /** @scenario "A check on Azure runs the same for an online evaluation and a draft" */
    it.each(["langevals/off_topic", "ragas/faithfulness"])(
      "names no judge in place of %s",
      async (evaluatorType) => {
        const { retired } = setup();
        const check = { projectId: "project-1", evaluatorType, settings: { model: MODEL } };

        await expect(retired.judgesOf(check)).resolves.toEqual([]);
      },
    );
  });

  describe("given a check langevals does not answer the same way", () => {
    const example = {
      annotationId: "annotation-1",
      variables: { output: "Go away" },
      expected: { passed: false },
      note: "",
    };

    type Own = { name: string; input: Partial<RunInput>; isEditorOn?: boolean };
    const own: Own[] = [
      { name: "Vertex", input: { settings: { model: "vertex_ai/gemini-3", prompt: PROMPT } } },
      ...["azure/decisions:gpt-6-luna", "azure/decisions:microsoft-decision-1"].map((model) => ({
        name: model,
        input: { settings: { model, prompt: PROMPT } },
      })),
      { name: "OpenAI", input: { settings: { model: "openai/gpt-6-luna", prompt: PROMPT } } },
      { name: "the editor on", input: {}, isEditorOn: true },
      ...["conversation", "expected_output"].map((field) => ({
        name: `{{${field}}} in its prompt`,
        input: { settings: { model: MODEL, prompt: `Read {{${field}}}` } },
      })),
      {
        name: "several messages",
        input: {
          settings: {
            model: MODEL,
            prompt: PROMPT,
            messages: [
              { role: "system", content: PROMPT },
              { role: "user", content: "Judge it" },
            ],
          },
        },
      },
      {
        name: "examples",
        input: { monitor: monitor({ ...PASS_FAIL, examples: [example] }) },
      },
      {
        name: "list scoring",
        input: {
          evaluatorType: "langevals/llm_score",
          settings: { model: MODEL, prompt: PROMPT, score_from_list: "share" },
        },
      },
      {
        name: "a prompt condition",
        input: {
          settings: { model: MODEL, prompt: "{% if input %}Read {{input}}{% endif %} Be fair" },
        },
      },
      ...[
        { named_fields_only: true },
        { over_max_tokens: "skip" },
        { skip_when_missing: ["output"] },
      ].map((option) => ({
        name: `the setting ${Object.keys(option).join()}`,
        input: { settings: { model: MODEL, prompt: PROMPT, ...option } },
      })),
      {
        name: "a file of the trace",
        input: {
          traceMedia: { input: { text: "Hello", files: [{} as never] } },
        },
      },
    ];

    /** @scenario "A check langevals cannot answer the same way is judged in the app" */
    it.each(own)(
      "never asks langevals for a judge with $name",
      async ({ input, isEditorOn = false }) => {
        const { run, langevals } = setup({ isEditorOn });

        await run(input).catch(() => undefined);

        expect(langevals).toEqual([]);
      },
    );

    /** @scenario "A check on Azure is judged in the app where no langevals is set up" */
    it.each([
      { as: "an evaluation", isGuardrail: false },
      { as: "a guardrail", isGuardrail: true },
    ])("asks the judge in the app for $as with no langevals", async ({ isGuardrail }) => {
      const { run, langevals, asked } = setup({ hasLangevals: false });

      await run({ isGuardrail }).catch(() => undefined);

      expect(asked).toEqual([MODEL]);
      expect(langevals).toEqual([]);
    });

    it("asks the judge in the app with the editor on", async () => {
      const { run, asked } = setup({ isEditorOn: true });

      await run().catch(() => undefined);

      expect(asked).toEqual([MODEL]);
    });
  });
});
