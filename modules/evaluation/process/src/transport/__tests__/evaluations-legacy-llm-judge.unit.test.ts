/**
 * @vitest-environment node
 * The evaluate door over the real execution service: what an LLM judge is asked, and the body its
 * callers parse. Only the model call is stood in.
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
  API_KEYS_AND_SECRETS_DETECTION,
  AVAILABLE_EVALUATORS,
  type EvaluatorApi,
} from "@langwatch/evaluator-contract";
import {
  AiCallFailedError,
  EvaluatorConfigError,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization, restTestProjectDoor } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import { notKeptMonitorJudgments } from "../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../__tests__/support/judge-files.fixtures.ts";
import { lateEvaluateCallsOverMemory } from "../../__tests__/support/late-evaluate-calls.fixtures.ts";
import { EvaluationExecutionService } from "../../features/execution/services/evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../../features/execution/services/evaluation-llm-judge.service.ts";
import { EvaluationVerdictRunService } from "../../features/execution/services/evaluation-verdict-run.service.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const MODEL = "openai/gpt-6-luna";
const COST = { currency: "USD", amount: 0.0004 };
const REASONING = "The output answers the question.";

type JudgeStructured = ModelProviderApi["judgeStructured"];
type JudgeCall = Parameters<JudgeStructured>[0];

/** Each judge's settings, the verdict the model gives, and the body's fields for that verdict. */
const JUDGES = [
  {
    type: "langevals/llm_boolean",
    settings: { model: MODEL, prompt: "Return false when the output is rude" },
    verdict: { reasoning: REASONING, result: false },
    answered: { score: 0, passed: false, label: null },
    asGuardrail: [false, true],
  },
  {
    type: "langevals/llm_score",
    settings: { model: MODEL, prompt: "Score the answer", min: 0, max: 1 },
    verdict: { reasoning: REASONING, score: 0.5 },
    answered: { score: 0.5, passed: null, label: null },
    asGuardrail: [false, true],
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
    answered: { score: null, passed: null, label: "billing" },
    // A label alone is no verdict for a guardrail.
    asGuardrail: [false],
  },
] as const;

function projectWith({
  verdict = async () => JUDGES[0].verdict,
  modelCheck = async () => {},
  monitor = null,
  savedSettings,
}: {
  /** The online evaluation the slug names; none, and the slug is a bare check type. */
  monitor?: EvaluationMonitorSummary | null;
  /** The settings of the saved evaluator an `evaluators/<id>` slug names. */
  savedSettings?: Record<string, unknown> | undefined;
  verdict?: (input: JudgeCall) => Promise<unknown>;
  /** The one check of the project's models, asked before a call. */
  modelCheck?: (input?: { model: string }) => Promise<void>;
} = {}) {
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
  const evaluators = createApiFixture<EvaluatorApi>({
    executeNative: async () => ({ status: "processed", passed: true }),
    augmentResult: ({ result }) => result,
  });
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const unused = () => {
    throw new Error("no such call in these cases");
  };
  const execution = EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas: true,
    media: judgeFiles(),
    traces: { readTracesWithSpans: unused, readThreadsTraces: unused },
    runs: { findTraceEvaluations: async () => [] },
    authz: { authorizeInternal: unused },
    spanDigest: { format: unused, formatThread: unused },
    azureSafety: { resolveForTenant: async () => ({ kind: "unconfigured" }) },
    environment: { read: () => ({}) },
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
      evaluators,
    }),
  });
  const runner = EvaluationVerdictRunService.create({ execution });
  const app = createApiFixture<EvaluationApi>({
    ...lateEvaluateCallsOverMemory(),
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
  return { call: callerOf(app), judged, runner };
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

/** The provider refuses the judge's call. */
const rateLimited = async () => {
  throw new AiCallFailedError({
    featureKey: "evaluator.create_default",
    role: "DEFAULT",
    featureDisplayName: "New evaluator model",
    originalErrorMessage: "429 rate limit reached",
    retryable: true,
  });
};
/** The server has no NLP service, which every judge's call goes through. */
const noNlpService = async () => {
  throw new AiCallFailedError({
    featureKey: "evaluator.create_default",
    role: "DEFAULT",
    featureDisplayName: "New evaluator model",
    originalErrorMessage:
      "Cannot connect to API: getaddrinfo ENOTFOUND nlp-engine-not-configured.invalid",
    retryable: true,
  });
};
/** The judge is refused before its call, as this server has no NLP service. */
const judgeRefusedWithoutNlpService = async () => {
  throw new EvaluatorConfigError(evaluatorFailureHintOf("evaluator_cannot_run"));
};
const BOOLEAN = JUDGES[0];
/** The guardrail route and the evaluate route. */
const BOTH_DOORS = [
  `guardrails/${encodeURIComponent(BOOLEAN.type)}`,
  `evaluations/${BOOLEAN.type}`,
];
const IMAGE = "data:image/png;base64,AAAA";
const data = { input: "Where is my order?", output: "It ships tomorrow." };

describe("Feature: The evaluate API and guardrails run the same LLM judge as online evaluations", () => {
  /** @scenario "An evaluate call runs the LLM judge in the app" */
  it("asks each judge through judgeStructured with the evaluator's own model", async () => {
    for (const { type, settings, verdict } of JUDGES) {
      const { call, judged } = projectWith({ verdict: async () => verdict });

      const answered = await call(type, { data, settings });

      expect(answered.status).toBe(200);
      expect(judged).toEqual([
        expect.objectContaining({ projectId: "project-1", model: MODEL, deterministic: true }),
      ]);
    }
  });

  describe("given a project", () => {
    /** @scenario "A call of a check that is no LLM judge asks no judge" */
    it("answers a check that runs in this process without asking a judge", async () => {
      const { call, judged } = projectWith();

      const answered = await call(API_KEYS_AND_SECRETS_DETECTION, { data, settings: {} });

      expect(answered.body).toMatchObject({ status: "processed", passed: true });
      expect(judged).toEqual([]);
    });

    /** @scenario "An input, output or context that is one image is sent as an image" */
    it.each([{ input: IMAGE }, { output: ` ![a cat](${IMAGE}) ` }, { contexts: ["", IMAGE] }])(
      "judges a whole image in the app: %j",
      async (field) => {
        const { call, judged } = projectWith();

        await call(BOOLEAN.type, { data: { ...data, ...field }, settings: BOOLEAN.settings });

        const parts = judged.flatMap(({ messages }) =>
          messages.flatMap(({ content }) => [content].flat()),
        );
        expect(parts).toContainEqual({ type: "image", data: "AAAA", mediaType: "image/png" });
      },
    );

    /** @scenario "The variables a caller sends fill the judge's prompt" */
    it("fills a variable sent beside the output", async () => {
      const { call, judged } = projectWith();

      await call(BOOLEAN.type, {
        data: { ...data, policy: "Refunds take 5 days" },
        settings: { model: MODEL, prompt: "Return false when it breaks {{policy}}" },
      });

      expect(JSON.stringify(judged[0]?.messages)).toContain("breaks Refunds take 5 days");
    });

    /** @scenario "A field the caller did not send is read as empty in the judge's prompt" */
    it("sends an unsent field empty, a conversation included, and keeps a name that is no field", async () => {
      const { call, judged } = projectWith();
      const prompt = "Compare {{conversation}} with {{expected_output}} and {{policy}}";

      await call(BOOLEAN.type, { data, settings: { model: MODEL, prompt } });

      expect(JSON.stringify(judged[0]?.messages)).toContain("Compare  with  and {{policy}}");
    });

    /** @scenario "A caller's variable over the token budget is cut and the output is judged" */
    it("judges the whole output by the variable's two ends, as a guardrail and as an evaluation", async () => {
      const settings = { model: MODEL, prompt: "Check {{policy}}", max_tokens: 1_000 };
      const policy = `FIRST ${"Refunds take 5 days. ".repeat(1_000)}LAST`;
      for (const door of BOTH_DOORS) {
        const on = projectWith();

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
        const on = projectWith();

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
        const on = projectWith();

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
      const { call, judged } = projectWith();
      const generation = { temperature: 0.7, reasoning_effort: "low" };

      await call(BOOLEAN.type, { data, settings: { ...BOOLEAN.settings, ...generation } });
      await call(BOOLEAN.type, { data, settings: BOOLEAN.settings });

      expect(judged[0]).toMatchObject({ temperature: 0.7, reasoningEffort: "low" });
      expect(judged[1]).not.toHaveProperty("temperature");
      expect(judged[1]).not.toHaveProperty("reasoningEffort");
      expect(judged[1]).toMatchObject({ deterministic: true });
    });

    /** @scenario "A guardrail whose judge fails does not pass" */
    it.each(BOTH_DOORS)(
      "answers a failed judge as an error that does not pass on %s",
      async (door) => {
        const { call } = projectWith({
          verdict: rateLimited,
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

    /** @scenario "A guardrail whose judge has no NLP service blocks and says so" */
    it.each(BOTH_DOORS)("names the missing service and does not pass on %s", async (door) => {
      const { call } = projectWith({
        verdict: async () => {
          throw new EvaluatorConfigError("The NLP service is needed for LLM judges.", {
            meta: { reason: "nlp_service_not_configured", model: MODEL },
          });
        },
      });

      const request = { data, settings: BOOLEAN.settings, as_guardrail: true };
      const { body } = await call(BOOLEAN.type, request, door);

      expect(body).toMatchObject({
        status: "error",
        passed: false,
        details: expect.stringContaining("The NLP service is needed for LLM judges."),
      });
    });

    /** @scenario "A judge reads a variable its prompt names" */
    it("judges a guardrail that sends the named variables alone", async () => {
      const { call, judged } = projectWith();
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
    });

    /** @scenario "A judge whose prompt does not name the conversation still reads it" */
    it("hands a judge the conversation its prompt does not name", async () => {
      const { call, judged } = projectWith();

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

  describe("given a server with no NLP service", () => {
    /** @scenario "A judge guardrail on a server with no NLP service does not pass" */
    it.each(
      [noNlpService, judgeRefusedWithoutNlpService].flatMap((verdict) =>
        BOTH_DOORS.map((door) => ({ verdict, door })),
      ),
    )("blocks and names the NLP service on $door", async ({ verdict, door }) => {
      const { call } = projectWith({ verdict });
      const request = { data, settings: BOOLEAN.settings, as_guardrail: true };

      const { status, body } = await call(BOOLEAN.type, request, door);

      expect(status).toBe(200);
      expect(body).toMatchObject({
        status: "error",
        kind: "evaluator_error",
        hint: expect.stringMatching(/^The NLP service is needed for LLM judges, /),
        passed: false,
      });
    });
  });

  describe("given a verdict the judge's model gave", () => {
    /** @scenario "The response keeps the fields callers parse" */
    it("answers every field, as an evaluation and as a guardrail", async () => {
      for (const { type, settings, verdict, answered, asGuardrail } of JUDGES) {
        for (const as_guardrail of asGuardrail) {
          const { call } = projectWith({ verdict: async () => verdict });

          const { body } = await call(type, { data, settings, as_guardrail });

          expect(body).toStrictEqual({
            status: "processed",
            ...answered,
            passed: as_guardrail ? (answered.passed ?? true) : answered.passed,
            details: REASONING,
            cost: COST,
          });
        }
      }
    });

    it("does not pass a guardrail on a category judge's label alone", async () => {
      const { type, settings, verdict } = JUDGES[2];
      const { call } = projectWith({ verdict: async () => verdict });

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
        const { call, judged } = projectWith({ modelCheck });

        const { body } = await call(BOOLEAN.type, request);

        expect(body).toMatchObject({
          hint: evaluatorFailureHintOf("evaluator_model_disabled"),
          ...(as_guardrail ? { passed: false } : {}),
        });
        expect(judged).toEqual([]);
      }
    });

    /** @scenario "A judge call that names no model runs on the catalogue's model" */
    it("asks the catalogue's model, and only when the project enabled it", async () => {
      const checked: (string | undefined)[] = [];
      const on = projectWith({
        modelCheck: async (input) => void checked.push(input?.model),
      });
      const refused = projectWith({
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
      const named = { model: MODEL, prompt: "Return false when {{policy}} is unclear" };
      const calls = [
        { data: {}, settings: BOOLEAN.settings },
        { data: { input: "", contexts: [], policy: "Refunds take 5 days" }, settings: named },
      ];
      for (const sent of calls) {
        const { call, judged } = projectWith();

        expect((await call(BOOLEAN.type, sent)).body).toMatchObject({
          status: "skipped",
          details: "No content to evaluate",
        });
        expect(judged).toEqual([]);

        const guardrail = await call(BOOLEAN.type, { ...sent, as_guardrail: true });
        expect(guardrail.body).toMatchObject({ passed: false });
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
      const on = projectWith({ monitor: judgeMonitor({ messages: TURNS }) });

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
    const saved = projectWith({ savedSettings: { model: MODEL, messages: TURNS } });
    const sent = projectWith();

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
    const promptOnly = projectWith({ monitor: judgeMonitor({}) });
    const bare = projectWith();

    await promptOnly.call(BOOLEAN.type, { data }, SLUG_DOORS[0]);
    await bare.call(BOOLEAN.type, { data, settings: { model: MODEL, prompt: JOINED } });

    expect(promptOnly.judged).toHaveLength(1);
    expect(bare.judged).toHaveLength(1);
    expect(promptOnly.judged[0]?.system).toBe(bare.judged[0]?.system);
    expect(promptOnly.judged[0]?.messages).toEqual(bare.judged[0]?.messages);
  });

  /** @scenario "A caller's prompt replaces the saved messages, as it replaces the saved prompt" */
  it("judges by the prompt a call sends, not the saved messages", async () => {
    const on = projectWith({ monitor: judgeMonitor({ messages: TURNS }) });
    const prompt = "Return false when {{output}} is late";

    await on.call(BOOLEAN.type, { data, settings: { prompt } }, SLUG_DOORS[0]);

    const sent = JSON.stringify(on.judged[0]);
    expect(sent).toContain(`Return false when ${data.output} is late`);
    expect(sent).not.toContain("Read the manual.");
  });
});
