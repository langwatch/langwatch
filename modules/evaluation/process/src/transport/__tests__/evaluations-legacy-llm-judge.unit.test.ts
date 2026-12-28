/**
 * @vitest-environment node
 * The evaluate door over the real execution service: an LLM judge answers the same body from
 * langevals and from the judge in the app. Only the model call and langevals are stood in.
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
import { bindMiddlewareContext, createRestRuntime } from "@langwatch/api/rest";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  type EvaluationApi,
  type EvaluationMonitorSummary,
  evaluatorFailureHintOf,
} from "@langwatch/evaluation-contract";
import {
  AVAILABLE_EVALUATORS,
  type EvaluatorApi,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  AiCallFailedError,
  EvaluatorConfigError,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization, restTestProjectDoor } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it, vi } from "vitest";

import { notKeptMonitorJudgments } from "../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../__tests__/support/judge-files.fixtures.ts";
import { lateEvaluateCallsOverMemory } from "../../__tests__/support/late-evaluate-calls.fixtures.ts";
import type { LangevalsEvaluatorService } from "../../features/evaluators/services/langevals-evaluator.service.ts";
import { EvaluationExecutionService } from "../../features/execution/services/evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../../features/execution/services/evaluation-llm-judge.service.ts";
import { EvaluationVerdictRunService } from "../../features/execution/services/evaluation-verdict-run.service.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const MODEL = "openai/gpt-6-luna";
const COST = { currency: "USD", amount: 0.0004 };
const REASONING = "The output answers the question.";

type JudgeStructured = ModelProviderApi["judgeStructured"];
type JudgeCall = Parameters<JudgeStructured>[0];

/** Each judge's settings, the verdict the model gives, and langevals' body for that verdict. */
const JUDGES = [
  {
    type: "langevals/llm_boolean",
    settings: { model: MODEL, prompt: "Return false when the output is rude" },
    verdict: { reasoning: REASONING, result: false },
    langevals: { score: 0, passed: false, label: null },
    sameAs: [false, true],
  },
  {
    type: "langevals/llm_score",
    settings: { model: MODEL, prompt: "Score the answer", min: 0, max: 1 },
    verdict: { reasoning: REASONING, score: 0.5 },
    langevals: { score: 0.5, passed: null, label: null },
    sameAs: [false, true],
  },
  {
    type: "langevals/llm_category",
    settings: {
      model: MODEL,
      prompt: "Pick the topic",
      categories: [
        { name: "billing", description: "About money" },
        { name: "other", description: "Anything else" },
      ],
    },
    verdict: { reasoning: REASONING, label: "billing" },
    langevals: { score: null, passed: null, label: "billing" },
    // A label alone is no verdict for a guardrail while the flag is on.
    sameAs: [false],
  },
] as const;

function projectWith({
  flag,
  verdict = async () => JUDGES[0].verdict,
  langevals = {
    status: "processed",
    score: 1,
    passed: true,
    label: null,
    details: "langevals",
    cost: null,
  },
  modelCheck = async () => {},
  monitor = null,
  savedSettings,
}: {
  flag: () => Promise<boolean>;
  /** The online evaluation the slug names; none, and the slug is a bare check type. */
  monitor?: EvaluationMonitorSummary | null;
  /** The settings of the saved evaluator an `evaluators/<id>` slug names. */
  savedSettings?: Record<string, unknown> | undefined;
  verdict?: (input: JudgeCall) => Promise<unknown>;
  langevals?: SingleEvaluationResult;
  /** The one check of the project's models both paths ask before a call. */
  modelCheck?: (input?: { model: string }) => Promise<void>;
}) {
  const judged: JudgeCall[] = [];
  const judgeStructured: JudgeStructured = async (input) => {
    judged.push(input);
    const object = input.schema.parse(await verdict(input));
    const usage = {
      inputTokens: 120,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 20,
      reasoningTokens: 0,
    };
    return { object, model: MODEL, usage, costUsd: COST.amount } as never;
  };
  const evaluate = vi.fn<LangevalsEvaluatorService["evaluate"]>().mockResolvedValue(langevals);
  const evaluators = createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result });
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const unused = () => {
    throw new Error("no such call in these cases");
  };
  const execution = EvaluationExecutionService.create({
    isSaas: true,
    media: judgeFiles(),
    traces: { readTracesWithSpans: unused, readThreadsTraces: unused },
    runs: { findTraceEvaluations: async () => [] },
    authz: { authorizeInternal: unused },
    spanDigest: { format: unused, formatThread: unused },
    modelEnvResolver: {
      resolveForEvaluator: async () => {
        await modelCheck();
        return { env: {}, headers: {} };
      },
    },
    langevalsClient: { evaluate },
    evaluators,
    workflowExecutor: { run: unused },
    judges: { judge: unused, routedSearchCall: async () => ({ outcome: "unrouted" }) },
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
    projects,
    privacy: createApiFixture<DataPrivacyApi>(),
    llmJudge: EvaluationLlmJudgeService.create({
      media: judgeFiles(),
      models: createApiFixture<ModelProviderApi>({
        judgeStructured,
        assertEvaluatorModelEnabled: modelCheck,
      }),
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: flag }),
      projects,
      evaluators,
    }),
  });
  const runner = EvaluationVerdictRunService.create({ execution });
  const app = createApiFixture<EvaluationApi>({
    ...lateEvaluateCallsOverMemory(),
    guardrailCallsFailClosed: () => flag().catch(() => false),
    findModelForFeature: async () => null,
    findMonitorBySlug: async () => monitor,
    resolveSavedEvaluator: async ({ idOrSlug }) => ({
      checkType: BOOLEAN.type,
      settings: savedSettings ?? {},
      name: "Polite answers",
      evaluatorId: idOrSlug,
      evaluatorVersion: null,
    }),
    listCustomEvaluators: async () => [],
    reportEvaluation: async () => undefined,
    recordEvaluationCost: async () => ({ id: "cost-1" }),
    runEvaluator: (input) => runner.runEvaluation(input),
  } as Partial<EvaluationApi>);
  return { call: callerOf(app), judged, evaluate, runner };
}

function callerOf(app: EvaluationApi) {
  const rest = createRestRuntime({
    authorization: restTestAuthorization(),
    identity: {
      ...restTestProjectDoor({ actor: { type: "user", id: "user-1" }, projectId: "project-1" }),
      authorize: () => ({ permitted: true }) as never,
    },
  });
  const mounted = rest.mount(evaluationsLegacyRest.router(), {
    app: () => app,
    middlewareContext: [
      bindMiddlewareContext(guardrailCallCredential, () => ({ principal: null })),
    ],
    onError: (error, context) => context.json({ error: String(error) }, 500),
  });
  return async (type: string, body: Record<string, unknown>, door = `evaluations/${type}`) => {
    const response = await mounted.fetch(
      new Request(`http://api.test/api/${door}/evaluate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return { status: response.status, body: await response.json() };
  };
}

const ON = async () => true;
const OFF = async () => false;
const UNREADABLE = async () => {
  throw new Error("flag store down");
};
const BOOLEAN = JUDGES[0];
/** The guardrail route and the evaluate route. */
const BOTH_DOORS = [
  `guardrails/${encodeURIComponent(BOOLEAN.type)}`,
  `evaluations/${BOOLEAN.type}`,
];
const data = { input: "Where is my order?", output: "It ships tomorrow." };

describe("Feature: The evaluate API and guardrails run the same LLM judge as online evaluations", () => {
  describe("given a project with release_online_evaluations_editor on", () => {
    /** @scenario "An evaluate call runs the LLM judge in the app while the flag is on" */
    it("asks each judge through judgeStructured with the evaluator's own model", async () => {
      for (const { type, settings, verdict } of JUDGES) {
        const { call, judged, evaluate } = projectWith({ flag: ON, verdict: async () => verdict });

        const answered = await call(type, { data, settings });

        expect(answered.status).toBe(200);
        expect(judged).toEqual([
          expect.objectContaining({ projectId: "project-1", model: MODEL, deterministic: true }),
        ]);
        expect(evaluate).not.toHaveBeenCalled();
      }
    });

    /** @scenario "Only an LLM judge call moves" */
    it("leaves every other evaluator on langevals", async () => {
      const { call, judged, evaluate } = projectWith({ flag: ON });

      const candidates = [
        { id: "one", output: "It ships tomorrow." },
        { id: "two", output: "It ships today." },
      ];
      await call("langevals/select_best_compare", { data: { ...data, candidates }, settings: {} });

      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(judged).toEqual([]);
    });

    /** @scenario "An input, output or context that is one image is sent as an image" */
    it("judges a whole image in the app and never asks langevals", async () => {
      const image = "data:image/png;base64,AAAA";
      const fields = [
        { input: image },
        { output: ` ![a cat](${image}) ` },
        { contexts: ["", image] },
      ];
      for (const field of fields) {
        const { call, judged, evaluate } = projectWith({ flag: ON });

        await call(BOOLEAN.type, { data: { ...data, ...field }, settings: BOOLEAN.settings });

        expect(evaluate).not.toHaveBeenCalled();
        const parts = judged.flatMap(({ messages }) =>
          messages.flatMap(({ content }) => [content].flat()),
        );
        expect(parts).toContainEqual({ type: "image", data: "AAAA", mediaType: "image/png" });
      }
    });

    /** @scenario "The variables a caller sends fill the judge's prompt" */
    it("fills a variable sent beside the output", async () => {
      const { call, judged } = projectWith({ flag: ON });

      await call(BOOLEAN.type, {
        data: { ...data, policy: "Refunds take 5 days" },
        settings: { model: MODEL, prompt: "Return false when it breaks {{policy}}" },
      });

      expect(JSON.stringify(judged[0]?.messages)).toContain("breaks Refunds take 5 days");
    });

    /** @scenario "A field the caller did not send is read as empty in the judge's prompt" */
    it("sends an unsent field empty, a conversation included, and keeps a name that is no field", async () => {
      const { call, judged } = projectWith({ flag: ON });
      const prompt = "Compare {{conversation}} with {{expected_output}} and {{policy}}";

      await call(BOOLEAN.type, { data, settings: { model: MODEL, prompt } });

      expect(JSON.stringify(judged[0]?.messages)).toContain("Compare  with  and {{policy}}");
    });

    /** @scenario "A judge that names the expected output or the conversation is not sent to langevals" */
    it.each([
      { prompt: "Read {{conversation}}" },
      { prompt: "Be fair.", messages: [{ role: "user", content: "Read {{conversation}}" }] },
      { prompt: "Match {{expected_output}}", expected_output: "Read Where is it?" },
    ])("runs a judge asking %j here with the flag off", async ({ expected_output, ...asks }) => {
      const { call, judged, evaluate } = projectWith({ flag: OFF });
      const fields = expected_output
        ? { ...data, expected_output }
        : { conversation: [{ input: "Where is it?", output: "On its way." }] };

      const { body } = await call(BOOLEAN.type, {
        data: fields,
        settings: { model: MODEL, ...asks },
      });

      expect(evaluate).not.toHaveBeenCalled();
      expect(JSON.stringify(judged[0]?.messages)).toContain("Where is it?");
      expect(body).toMatchObject({ status: "processed" });
    });

    /** @scenario "A caller's variable over the token budget is cut and the output is judged" */
    it("judges the whole output by the variable's two ends, as a guardrail and as an evaluation", async () => {
      const settings = { model: MODEL, prompt: "Check {{policy}}", max_tokens: 1_000 };
      const policy = `FIRST ${"Refunds take 5 days. ".repeat(1_000)}LAST`;
      for (const door of BOTH_DOORS) {
        const on = projectWith({ flag: ON });

        const { body } = await on.call(
          BOOLEAN.type,
          {
            data: { ...data, policy },
            settings,
          },
          door,
        );

        const sent = JSON.stringify(on.judged[0]?.messages);
        expect(sent).toContain(`# Output\\n${data.output}`);
        expect(sent).toContain("Check FIRST Refunds take 5 days.");
        expect(sent).toContain("Refunds take 5 days. LAST");
        expect(body).toMatchObject({
          status: "processed",
          passed: false,
          details: `${REASONING}\n\nVariables cut in the middle to fit the maximum of 1000 tokens: policy.`,
        });
      }
    });

    /** @scenario "Variables only too large together cut the largest and keep the rest" */
    it("keeps the smallest variables and the whole output", async () => {
      const prompt = "Check {{tone}}, {{policy}} and {{plan}}";
      // Each fits the 1000 tokens alone; the three with the output do not.
      const variables = {
        tone: "Be kind. ".repeat(20),
        policy: "Refund. ".repeat(180),
        plan: `PLAN OPENING ${"Premium. ".repeat(190)}PLAN ENDING`,
      };
      const output = `OPENING ${"Your order ships soon. ".repeat(60)}ENDING`;
      for (const door of BOTH_DOORS) {
        const on = projectWith({ flag: ON });

        const { body } = await on.call(
          BOOLEAN.type,
          {
            data: { output, ...variables },
            settings: { model: MODEL, prompt, max_tokens: 1_000 },
          },
          door,
        );

        const sent = JSON.stringify(on.judged[0]?.messages);
        expect(sent).toContain(output);
        expect(sent).toContain(`Check ${variables.tone}, ${variables.policy} and PLAN OPENING`);
        expect(sent).toContain("PLAN ENDING");
        expect(body).toMatchObject({
          status: "processed",
          passed: false,
          details: expect.stringContaining(
            "Variables cut in the middle to fit the maximum of 1000 tokens: plan.",
          ),
        });
      }
    });

    /** @scenario "A long variable is cut when the call has no output" */
    it("cuts the variable keeping both ends when only an input is sent", async () => {
      const answer = `OPENING ${"filler ".repeat(4_000)}ENDING`;
      for (const door of BOTH_DOORS) {
        const on = projectWith({ flag: ON });

        const { body } = await on.call(
          BOOLEAN.type,
          {
            data: { input: data.input, answer },
            settings: { model: MODEL, prompt: "Is {{answer}} rude?", max_tokens: 1_000 },
          },
          door,
        );

        const sent = JSON.stringify(on.judged[0]?.messages);
        expect(sent).toContain("Is OPENING");
        expect(sent).toContain("ENDING rude?");
        expect(sent).toContain(data.input);
        expect(body).toMatchObject({
          status: "processed",
          passed: false,
          details: expect.stringContaining(
            "Variables cut in the middle to fit the maximum of 1000 tokens: answer.",
          ),
        });
      }
    });

    /** @scenario "A judge keeps the temperature and reasoning effort its evaluator names" */
    it("hands both to the judge call, and neither when the evaluator names none", async () => {
      const { call, judged } = projectWith({ flag: ON });
      const generation = { temperature: 0.7, reasoning_effort: "low" };

      await call(BOOLEAN.type, { data, settings: { ...BOOLEAN.settings, ...generation } });
      await call(BOOLEAN.type, { data, settings: BOOLEAN.settings });

      expect(judged[0]).toMatchObject({ temperature: 0.7, reasoningEffort: "low" });
      expect(judged[1]).not.toHaveProperty("temperature");
      expect(judged[1]).not.toHaveProperty("reasoningEffort");
      expect(judged[1]).toMatchObject({ deterministic: true });
    });

    /** @scenario "A guardrail whose judge fails does not pass while the flag is on" */
    it.each(BOTH_DOORS)(
      "answers a failed judge as an error that does not pass on %s",
      async (door) => {
        const { call } = projectWith({
          flag: ON,
          verdict: async () => {
            throw new AiCallFailedError({
              featureKey: "evaluator.create_default",
              role: "DEFAULT",
              featureDisplayName: "New evaluator model",
              originalErrorMessage: "429 rate limit reached",
              retryable: true,
            });
          },
        });

        const request = { data, settings: BOOLEAN.settings, as_guardrail: true };
        const { status, body } = await call(BOOLEAN.type, request, door);

        expect(status).toBe(200);
        expect(body).toEqual({
          status: "error",
          error_type: "EVALUATOR_ERROR",
          kind: "evaluator_rate_limited",
          code: "evaluator_rate_limited",
          hint: expect.any(String),
          details: expect.any(String),
          passed: false,
        });
      },
    );

    /** @scenario "A judge reads a variable its prompt names" */
    it("judges a guardrail that sends the named variables alone", async () => {
      const { call, judged, evaluate } = projectWith({ flag: ON });
      const settings = { model: MODEL, prompt: "Is {{order}} late in {{conversation}}?" };

      const { body } = await call(
        BOOLEAN.type,
        { order: { days: 40 }, conversation: "user: where is it?", settings },
        BOTH_DOORS[0],
      );

      expect(body).toMatchObject({ status: "processed", passed: false, details: REASONING });
      const sent = JSON.stringify(judged[0]?.messages);
      expect(sent).toContain("user: where is it?");
      expect(sent).toContain("40");
      expect(evaluate).not.toHaveBeenCalled();
    });

    /** @scenario "A judge whose prompt does not name the conversation still reads it" */
    it("hands a judge the conversation its prompt does not name", async () => {
      const { call, judged } = projectWith({ flag: ON });

      const { body } = await call(
        BOOLEAN.type,
        { conversation: "user: this is useless", settings: BOOLEAN.settings },
        BOTH_DOORS[0],
      );

      expect(body).toMatchObject({ status: "processed" });
      expect(JSON.stringify(judged[0]?.messages)).toContain("user: this is useless");
    });

    /** @scenario "A guardrail's deadline stops its judge" */
    it("stops the judge call when the caller stops waiting", async () => {
      const deadline = new AbortController();
      const { runner, judged } = projectWith({
        flag: ON,
        verdict: ({ signal }) =>
          new Promise((_, reject) => {
            signal?.addEventListener("abort", () => reject(new Error("stopped")));
            deadline.abort();
          }),
      });

      const run = runner.runEvaluation({
        projectId: "project-1",
        evaluatorType: BOOLEAN.type,
        settings: BOOLEAN.settings,
        data: { type: "default", data },
        isGuardrail: true,
        signal: deadline.signal,
      });

      await expect(run).rejects.toThrow("stopped");
      expect(judged).toHaveLength(1);
    });
  });

  describe("given the flag off, or one that cannot be read", () => {
    /** @scenario "A guardrail whose judge fails lets the request through as before while the flag is off" */
    it.each([
      [OFF, BOTH_DOORS[0]],
      [OFF, BOTH_DOORS[1]],
      [UNREADABLE, BOTH_DOORS[0]],
      [UNREADABLE, BOTH_DOORS[1]],
    ] as const)("answers a failed langevals judge as a pass, with no code", async (flag, door) => {
      const langevals: SingleEvaluationResult = {
        status: "error",
        error_type: "EvaluatorException",
        details: "429 rate limit reached",
        traceback: [],
      };
      const { call, judged } = projectWith({ flag, langevals });
      const request = { data, settings: BOOLEAN.settings, as_guardrail: true };

      const { status, body } = await call(BOOLEAN.type, request, door);

      expect(status).toBe(200);
      expect(body).toEqual({
        status: "error",
        error_type: "EVALUATOR_ERROR",
        kind: "evaluator_rate_limited",
        hint: expect.any(String),
        details: expect.any(String),
        passed: true,
      });
      expect(judged).toEqual([]);
    });

    /** @scenario "With the flag off a judge outside the app is handed what it always was" */
    it.each(BOTH_DOORS)("sends langevals only the judge's own fields on %s", async (door) => {
      const { call, evaluate } = projectWith({ flag: OFF });
      const settings = { model: MODEL, prompt: "Return false when it breaks {{policy}}" };

      await call(BOOLEAN.type, { data: { ...data, policy: "5 days" }, settings }, door);

      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(evaluate.mock.calls)).not.toContain("5 days");
    });

    /** @scenario "The flag off or unreadable keeps an evaluate call on langevals" */
    it("sends the call to langevals", async () => {
      const unreadable = async () => {
        throw new Error("flag store down");
      };
      for (const flag of [OFF, unreadable]) {
        const { call, judged, evaluate } = projectWith({ flag });
        const { body } = await call(BOOLEAN.type, { data, settings: BOOLEAN.settings });
        expect(body).toMatchObject({ details: "langevals" });
        expect(evaluate).toHaveBeenCalledTimes(1);
        expect(judged).toEqual([]);
      }
    });
  });

  describe("given the same verdict from langevals and from the judge in the app", () => {
    /** @scenario "The response keeps the fields langevals answers with" */
    it("answers one body, as an evaluation and as a guardrail", async () => {
      for (const { type, settings, verdict, langevals, sameAs } of JUDGES) {
        const result = { status: "processed", ...langevals, details: REASONING, cost: COST };
        const answers = { verdict: async () => verdict, langevals: result as never };
        for (const as_guardrail of sameAs) {
          const request = { data, settings, as_guardrail };
          const before = await projectWith({ flag: OFF, ...answers }).call(type, request);
          const after = await projectWith({ flag: ON, ...answers }).call(type, request);

          expect(before.body).toMatchObject({ status: "processed", details: REASONING });
          expect(after).toStrictEqual(before);
          expect(JSON.stringify(after.body)).toBe(JSON.stringify(before.body));
        }
      }
    });

    it("does not pass a guardrail on a category judge's label alone", async () => {
      const { type, settings, verdict } = JUDGES[2];
      const { call } = projectWith({ flag: ON, verdict: async () => verdict });

      const { body } = await call(type, { data, settings, as_guardrail: true });

      expect(body).toMatchObject({ code: "evaluator_no_verdict", passed: false });
    });

    /** @scenario "A judge model the project did not enable is refused as before" */
    it("refuses a model outside the project's list before any judge call", async () => {
      const modelCheck = async () => {
        throw new EvaluatorConfigError("Model gpt-6-luna is not in the models list for openai", {
          meta: { reason: "model_not_enabled" },
        });
      };
      for (const as_guardrail of [false, true]) {
        const request = { data, settings: BOOLEAN.settings, as_guardrail };
        const before = await projectWith({ flag: OFF, modelCheck }).call(BOOLEAN.type, request);
        const on = projectWith({ flag: ON, modelCheck });
        const after = await on.call(BOOLEAN.type, request);

        expect(before.body).toMatchObject({
          hint: evaluatorFailureHintOf("evaluator_model_disabled"),
        });
        const verdict = as_guardrail ? { passed: false, code: "evaluator_error" } : {};
        expect(after).toStrictEqual({
          ...before,
          body: { ...(before.body as Record<string, unknown>), ...verdict },
        });
        expect(on.judged).toEqual([]);
        expect(on.evaluate).not.toHaveBeenCalled();
      }
    });

    /** @scenario "A judge call that names no model runs on the catalogue's model" */
    it("asks the catalogue's model, and only when the project enabled it", async () => {
      const checked: (string | undefined)[] = [];
      const on = projectWith({
        flag: ON,
        modelCheck: async (input) => void checked.push(input?.model),
      });
      const refused = projectWith({
        flag: ON,
        modelCheck: async () => {
          throw new EvaluatorConfigError("Model gpt-6-luna is not in the models list for openai", {
            meta: { reason: "model_not_enabled" },
          });
        },
      });

      // The dataset evaluation door hands over no settings when no monitor names them.
      const run = {
        projectId: "project-1",
        evaluatorType: BOOLEAN.type,
        data: { type: "default" as const, data },
      };

      await on.runner.runEvaluation({ ...run, settings: {} });
      await on.runner.runEvaluation({ ...run, settings: { model: "openai/gpt-6" } });

      const catalogue = AVAILABLE_EVALUATORS[BOOLEAN.type]?.settings.model?.default;
      expect(catalogue).toMatch(/^openai\//);
      expect(on.judged.map(({ model }) => model)).toEqual([catalogue, "openai/gpt-6"]);
      expect(checked).toEqual([catalogue, "openai/gpt-6"]);
      await expect(refused.runner.runEvaluation({ ...run, settings: {} })).rejects.toMatchObject({
        meta: { reason: "model_not_enabled" },
      });
      expect(refused.judged).toEqual([]);
    });

    /** @scenario "A judge call with nothing to judge is skipped as before" */
    it("skips a call with no content, even when its prompt names another field sent", async () => {
      const langevals: SingleEvaluationResult = {
        status: "skipped",
        details: "No content to evaluate",
      };
      const named = { model: MODEL, prompt: "Return false when {{policy}} is unclear" };
      const calls = [
        { data: {}, settings: BOOLEAN.settings },
        { data: { input: "", contexts: [], policy: "Refunds take 5 days" }, settings: named },
      ];
      for (const sent of calls) {
        const before = await projectWith({ flag: OFF, langevals }).call(BOOLEAN.type, sent);
        const on = projectWith({ flag: ON, langevals });

        expect(before.body).toMatchObject({ status: "skipped" });
        expect(await on.call(BOOLEAN.type, sent)).toStrictEqual(before);
        expect(on.judged).toEqual([]);

        const off = projectWith({ flag: OFF, langevals });
        const guardrail = await off.call(BOOLEAN.type, { ...sent, as_guardrail: true });
        expect(guardrail.body).toMatchObject({ status: "skipped", passed: true });
      }
    });
  });
});

/** Each turn of a judge call as its role and its text parts joined. */
function turnsOf(call: JudgeCall | undefined): { role: string; text: string }[] {
  return (call?.messages ?? []).map(({ role, content }) => ({
    role,
    text:
      typeof content === "string"
        ? content
        : content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
  }));
}

describe("Feature: The evaluate API and guardrails send a judge written as messages its turns", () => {
  const TURNS = [
    { role: "system", content: "You grade support answers." },
    { role: "user", content: "Is 'Read the manual.' polite?" },
    { role: "assistant", content: "false" },
    { role: "user", content: "Is {{output}} polite?" },
  ];
  /** The saved prompt is every turn joined, as the editor writes it. */
  const JOINED = TURNS.map(({ content }) => content).join("\n\n");
  const judgeMonitor = (parameters: Record<string, unknown>): EvaluationMonitorSummary => ({
    id: "monitor_1",
    name: "Polite answers",
    checkType: BOOLEAN.type,
    parameters: { model: MODEL, prompt: JOINED, ...parameters },
    enabled: true,
    level: "trace",
    evaluatorVersion: null,
  });
  const SLUG_DOORS = ["evaluations/polite-answers", "guardrails/polite-answers"];

  /** @scenario "A judge written as messages sends its turns over the evaluate API and as a guardrail" */
  it("sends the system message and each turn in order, as an evaluation and as a guardrail", async () => {
    for (const door of SLUG_DOORS) {
      const on = projectWith({ flag: ON, monitor: judgeMonitor({ messages: TURNS }) });

      const answered = await on.call(BOOLEAN.type, { data }, door);

      expect(answered.status).toBe(200);
      const [sent] = on.judged;
      expect(sent?.system).toContain("You grade support answers.");
      expect(sent?.system).not.toContain("Read the manual.");
      const turns = turnsOf(sent);
      expect(turns.map(({ role }) => role)).toEqual(["user", "assistant", "user"]);
      expect(turns[0]?.text).toContain("Is 'Read the manual.' polite?");
      expect(turns[1]?.text).toBe("false");
      expect(turns[2]?.text).toContain(`Is ${data.output} polite?`);
    }
  });

  /** @scenario "A judge written as messages sends its turns over the evaluate API and as a guardrail" */
  it("sends the turns of a saved evaluator and of messages a call sends", async () => {
    const saved = projectWith({ flag: ON, savedSettings: { model: MODEL, messages: TURNS } });
    const sent = projectWith({ flag: ON });

    await saved.call(BOOLEAN.type, { data }, "evaluations/evaluators/evaluator_1");
    await sent.call(BOOLEAN.type, { data, settings: { model: MODEL, messages: TURNS } });

    for (const { judged } of [saved, sent]) {
      expect(judged[0]?.system).toContain("You grade support answers.");
      expect(turnsOf(judged[0]).map(({ role }) => role)).toEqual(["user", "assistant", "user"]);
    }
  });

  /** @scenario "A judge written as messages keeps only the role and text of each message" */
  it("drops what a message carries beside its role and text, and a message with neither", async () => {
    const on = projectWith({
      flag: ON,
      monitor: judgeMonitor({
        messages: [
          { role: "system", content: "You grade support answers.", name: "grader" },
          { role: "tool", content: "not a judge turn" },
          "Is {{output}} polite?",
          { role: "user", content: "Is 'Read the manual.' polite?" },
          { role: "assistant", content: "false", tool_calls: [{ id: "call_1" }] },
          { role: "user", content: "Is {{output}} polite?" },
        ],
      }),
    });

    await on.call(BOOLEAN.type, { data }, SLUG_DOORS[0]);

    const sent = JSON.stringify(on.judged[0]);
    expect(sent).not.toContain("grader");
    expect(sent).not.toContain("call_1");
    expect(sent).not.toContain("not a judge turn");
    const roles = on.judged[0]?.messages.map(({ role }) => role);
    expect(roles).toEqual(["user", "assistant", "user"]);
  });

  /** @scenario "A judge with only a prompt is judged as before" */
  it("asks a saved prompt-only judge exactly as a call that sends its prompt", async () => {
    const promptOnly = projectWith({ flag: ON, monitor: judgeMonitor({}) });
    const bare = projectWith({ flag: ON });

    await promptOnly.call(BOOLEAN.type, { data }, SLUG_DOORS[0]);
    await bare.call(BOOLEAN.type, { data, settings: { model: MODEL, prompt: JOINED } });

    expect(promptOnly.judged).toHaveLength(1);
    expect(bare.judged).toHaveLength(1);
    expect(promptOnly.judged[0]?.system).toBe(bare.judged[0]?.system);
    expect(promptOnly.judged[0]?.messages).toEqual(bare.judged[0]?.messages);
  });

  /** @scenario "A caller's prompt replaces the saved messages, as it replaces the saved prompt" */
  it("judges by the prompt a call sends, not the saved messages", async () => {
    const on = projectWith({ flag: ON, monitor: judgeMonitor({ messages: TURNS }) });
    const prompt = "Return false when {{output}} is late";

    await on.call(BOOLEAN.type, { data, settings: { prompt } }, SLUG_DOORS[0]);

    const sent = JSON.stringify(on.judged[0]);
    expect(sent).toContain(`Return false when ${data.output} is late`);
    expect(sent).not.toContain("Read the manual.");
  });

  /** @scenario "A call that stays on langevals sends the joined prompt and no messages" */
  it("hands langevals the joined prompt and never the messages", async () => {
    for (const door of SLUG_DOORS) {
      const off = projectWith({ flag: OFF, monitor: judgeMonitor({ messages: TURNS }) });

      await off.call(BOOLEAN.type, { data }, door);

      expect(off.judged).toEqual([]);
      const [langevals] = off.evaluate.mock.calls.map(([call]) => call.settings);
      expect(langevals).toMatchObject({ prompt: JOINED });
      expect(langevals).not.toHaveProperty("messages");
    }
  });

  /** @scenario "A call that stays on langevals sends the joined prompt and no messages" */
  it("hands langevals no messages from an online run's saved settings either", async () => {
    const off = projectWith({ flag: OFF });

    await off.runner.runEvaluation({
      projectId: "project-1",
      evaluatorType: BOOLEAN.type,
      data: { type: "default" as const, data },
      settings: { model: MODEL, prompt: JOINED, messages: TURNS },
    });

    const [langevals] = off.evaluate.mock.calls.map(([call]) => call.settings);
    expect(langevals).toEqual({ model: MODEL, prompt: JOINED });
  });
});
