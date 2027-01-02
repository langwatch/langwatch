/**
 * The evaluation answers a judge whose model is Instant Evals through the judge leaf, before
 * any provider lookup (ADR-174 decisions 1, 7, 9, 11, 16).
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  evaluatorResultErrorTextOf,
  type EvaluationCostRecord,
} from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  instantEvalSkipped,
  INSTANT_EVAL_JUDGE_MODEL_ID,
  INSTANT_EVAL_SCENARIO_JUDGE_SPEND_MODEL,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeCall,
} from "@langwatch/instant-eval-judge-contract";
import {
  LANGWATCH_EVALS_MODEL_ID,
  LANGWATCH_JUDGE_MODEL_ID,
  type DecisionModelResolution,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import { ROUTE_FLAG_WAIT_MS } from "../../../../services/evaluation-judge-route.service.ts";
import type { EvaluatorModelEnvService } from "../../../evaluators/services/evaluator-model-env.service.ts";
import type { LangevalsEvaluatorService } from "../../../evaluators/services/langevals-evaluator.service.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import { EvaluationGuardrailCheckService } from "../evaluation-guardrail-check.service.ts";
import type { EvaluationMonitorJudgmentsService } from "../evaluation-monitor-judgments.service.ts";

const PROJECT_ID = "proj-1";
const PRICE_USD = 0.00042;
const BOOLEAN_SETTINGS = { model: INSTANT_EVAL_JUDGE_MODEL_ID, prompt: "is the answer polite?" };

type Judge = InstantEvalJudgeApi["judge"];

const judgedTrue: Judge = async () => ({
  outcome: "judged",
  judgement: {
    verdicts: [{ questionId: "judge", probability: 0.9 }],
    inputTokens: 500,
    isTextTruncated: false,
  },
  priceUsd: PRICE_USD,
});

function buildTrace(): Trace {
  return {
    trace_id: "trace-1",
    project_id: PROJECT_ID,
    metadata: {},
    input: { value: "hello" },
    output: { value: "hi, how can I help?" },
    timestamps: { started_at: Date.now(), inserted_at: Date.now(), updated_at: Date.now() },
    spans: [],
  };
}

function buildService({
  judge = judgedTrue,
  decisionModel = { kind: "langwatch" },
  isRouted = false,
  isHostedOff = false,
  isLangWatchJudgeOn = false,
  isInstantRouted = false,
  isEveryCallRouted = false,
  searchCall = { outcome: "routed", ceilingNanoUsd: 1_000 },
  monitorJudgments = notKeptMonitorJudgments(),
  findOrganizationId = async () => "organization-1",
}: {
  judge?: Judge;
  decisionModel?: DecisionModelResolution;
  isRouted?: boolean;
  isHostedOff?: boolean;
  isLangWatchJudgeOn?: boolean;
  isInstantRouted?: boolean | Error;
  isEveryCallRouted?: boolean;
  searchCall?: Awaited<ReturnType<InstantEvalJudgeApi["routedSearchCall"]>>;
  monitorJudgments?: Pick<EvaluationMonitorJudgmentsService, "recall" | "keep">;
  findOrganizationId?: () => Promise<string | undefined>;
} = {}) {
  const calls: InstantEvalJudgeCall[] = [];
  const judgeSpy = vi.fn<Judge>(async (input) => {
    calls.push(input);
    return judge(input);
  });
  const resolveForEvaluator = vi
    .fn<EvaluatorModelEnvService["resolveForEvaluator"]>()
    .mockResolvedValue({ env: {}, headers: {} });
  const evaluate = vi
    .fn<LangevalsEvaluatorService["evaluate"]>()
    .mockResolvedValue({ status: "processed", passed: true, score: 1 });
  const resolveDecisionModel = vi
    .fn<ModelProviderApi["resolveDecisionModel"]>()
    .mockResolvedValue(decisionModel);
  type FlagTarget = { projectId: string; organizationId: string | undefined };
  const isRoutedSpy = vi.fn(async (_input: FlagTarget) => isRouted);
  const isHostedOffSpy = vi.fn(async (_input: FlagTarget) => isHostedOff);
  const isInstantRoutedSpy = vi.fn(async (input: FlagTarget & { isEveryCall?: true }) => {
    if (isInstantRouted instanceof Error) throw isInstantRouted;
    return input.isEveryCall ? isEveryCallRouted : isInstantRouted;
  });
  const routedSearchCall = vi.fn<InstantEvalJudgeApi["routedSearchCall"]>(async () => searchCall);

  const service = EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas: true,
    media: judgeFiles(),
    runs: { findTraceEvaluations: async () => [] },
    authz: {
      authorizeInternal: async () => {
        throw new Error("these cases read no earlier evaluations");
      },
    },
    traces: {
      readTracesWithSpans: vi.fn().mockResolvedValue([buildTrace()]),
      readThreadsTraces: vi.fn().mockResolvedValue([]),
    },
    spanDigest: {
      format: vi.fn().mockResolvedValue(""),
      formatThread: vi.fn().mockResolvedValue(""),
    },
    modelEnvResolver: { resolveForEvaluator },
    langevalsClient: { evaluate },
    evaluators: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
    workflowExecutor: {
      run: () => {
        throw new Error("a judge never runs an evaluation workflow");
      },
    },
    judges: { judge: judgeSpy, routedSearchCall },
    projectModels: { findModelToCall: async () => null },
    decisionModels: createApiFixture<ModelProviderApi>({
      resolveDecisionModel: resolveDecisionModel,
    }),
    judgeRouting: {
      isRouted: isRoutedSpy,
      isHostedOff: isHostedOffSpy,
      isLangWatchJudgeOn: async () => isLangWatchJudgeOn,
      isInstantRouted: isInstantRoutedSpy,
    },
    monitorJudgments,
    projects: createApiFixture<ProjectApi>({ findOrganizationId }),
    privacy: createApiFixture<DataPrivacyApi>(),
  });

  return {
    service,
    judge: judgeSpy,
    calls,
    resolveForEvaluator,
    evaluate,
    resolveDecisionModel,
    isRouted: isRoutedSpy,
    isHostedOff: isHostedOffSpy,
    isInstantRouted: isInstantRoutedSpy,
    routedSearchCall,
  };
}

function guardrailCheckWith(service: EvaluationExecutionService) {
  const costs: EvaluationCostRecord[] = [];
  const check = EvaluationGuardrailCheckService.create({
    runner: { runEvaluation: (input) => service.executeForData(input) },
    ledger: {
      recordCost: async (input) => {
        costs.push(input);
        return { id: input.id };
      },
    },
  });
  return { check, costs };
}

const guardrail = { id: "gr-1", name: "Polite", monitorId: "mon-1" };

describe("EvaluationExecutionService with a judge on Instant Evals", () => {
  describe("given a boolean judge whose model is Instant Evals", () => {
    /** @scenario "A boolean judge on Instant Evals is classified, not sent to the evaluator service" */
    it("is answered by Instant Evals once, with no provider lookup and no evaluator service", async () => {
      const { service, judge, resolveForEvaluator, evaluate } = buildService();

      const result = await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: BOOLEAN_SETTINGS,
        mappings: null,
      });

      expect(judge).toHaveBeenCalledTimes(1);
      expect(evaluate).not.toHaveBeenCalled();
      expect(resolveForEvaluator).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        status: "processed",
        passed: true,
        cost: { currency: "USD", amount: PRICE_USD },
      });
    });

    /** @scenario "A judge call's spend row names the online evaluation it was made for" */
    it("names the online evaluation on the judge's call", async () => {
      const onlineEvaluation = { id: "monitor-1", name: "Tone of voice" };
      const { service, calls } = buildService();

      await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: BOOLEAN_SETTINGS,
        mappings: null,
        onlineEvaluation,
      });

      expect(calls).toEqual([expect.objectContaining({ onlineEvaluation })]);
    });

    it("asks one boolean question over the trace's labelled text", async () => {
      const { service, calls } = buildService();

      await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: BOOLEAN_SETTINGS,
        mappings: null,
      });

      expect(calls[0]).toMatchObject({
        projectId: PROJECT_ID,
        questions: [{ id: "judge", kind: "boolean", instructions: BOOLEAN_SETTINGS.prompt }],
      });
      expect(calls[0]?.text).toContain("# Output");
    });

    /** @scenario "An evaluator call whose mapped text is cut before it reaches the judge says so" */
    it("reports the cut it made to the mapped text before the judge read it", async () => {
      const { service, calls } = buildService();
      const filler = "the weather report goes on. ".repeat(8_000);
      const longInput = `FIRST LINE ${filler}the refund was approved ${filler}LAST LINE`;

      const result = await service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: "langevals/llm_boolean",
        data: { type: "default", data: { input: longInput, output: "a short reply" } },
        settings: BOOLEAN_SETTINGS,
      });

      const sent = calls[0]?.text ?? "";
      expect(sent.length).toBeLessThan(longInput.length);
      expect(sent).toContain("FIRST LINE");
      expect(sent).toContain("LAST LINE");
      expect(sent).toContain("a short reply");
      expect(result).toMatchObject({
        status: "processed",
        passed: true,
        details: expect.stringContaining("The input was too long and was shortened from about"),
      });
      const fitted = (result as { raw_response?: { input_fitted?: Record<string, number> } })
        .raw_response?.input_fitted;
      expect(fitted?.original_tokens).toBeGreaterThan(fitted?.fitted_tokens ?? Infinity);
      expect(fitted?.fitted_tokens).toBeGreaterThan(0);
    });

    /** @scenario "An evaluator call whose mapped text is cut before it reaches the judge says so" */
    it("carries no notice when the mapped text fits whole", async () => {
      const { service } = buildService();

      const result = await service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: "langevals/llm_boolean",
        data: { type: "default", data: { input: "hello", output: "a short reply" } },
        settings: BOOLEAN_SETTINGS,
      });

      expect(result).toMatchObject({ status: "processed", passed: true });
      expect(result).not.toHaveProperty("raw_response");
      expect((result as { details?: string }).details ?? "").not.toContain("shortened");
    });
  });

  describe("given a boolean judge whose model is a provider model", () => {
    /** @scenario "A judge on any other model is unchanged" */
    it("is answered by the evaluator service as today and never by Instant Evals", async () => {
      const { service, judge, evaluate } = buildService();

      await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "openai/gpt-5-mini", prompt: "is the answer polite?" },
        mappings: null,
      });

      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(judge).not.toHaveBeenCalled();
    });
  });

  describe("given a judge on Instant Evals run from a queued evaluation command", () => {
    /** @scenario "A queued evaluation passes its retry key to the judge call" */
    it("carries the command's retry key on the judge call", async () => {
      const { service, calls } = buildService();

      await service.execute({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: BOOLEAN_SETTINGS,
        mappings: null,
        idempotencyKey: `${PROJECT_ID}:eval-1:execution`,
      });

      expect(calls.map((call) => call.requestKey)).toEqual([`${PROJECT_ID}:eval-1:execution`]);
    });
  });

  describe("given a refused judge call", () => {
    /** @scenario "A refused judge is an error with the reason" */
    it.each([
      {
        refusal: "an organization whose free budget is spent",
        code: "instant_eval_free_budget_exhausted",
      },
      {
        refusal: "a project the Instant Evals judge has not learned yet",
        code: "instant_eval_project_unknown",
      },
    ] as const)("returns an error naming $code for $refusal", async ({ code }) => {
      const { service } = buildService({
        judge: async () => ({ outcome: "refused", code, message: "refused for this test" }),
      });

      // Resolves, never rejects: a thrown refusal would reach the outcome handler as a skip.
      const result = await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: BOOLEAN_SETTINGS,
        mappings: null,
      });

      expect(result).toMatchObject({ status: "error", error: expect.stringContaining(code) });
    });
  });

  describe("given a guardrail check on the stream chunk direction", () => {
    /** @scenario "A guardrail check on the stream chunk direction is skipped" */
    it("is skipped with the reason in its details and never calls Instant Evals", async () => {
      const { service, judge } = buildService();

      const result = await service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: "langevals/llm_boolean",
        data: { type: "default", data: { output: "a chunk" } },
        settings: BOOLEAN_SETTINGS,
        guardrailDirection: "stream_chunk",
      });

      expect(result).toEqual({
        status: "skipped",
        details: expect.stringContaining("guardrail_stream_chunk"),
        reason: "guardrail_stream_chunk",
      });
      expect(judge).not.toHaveBeenCalled();
    });
  });

  describe("given a guardrail check on the request or response direction", () => {
    /** @scenario "A guardrail check on the request or response direction is judged" */
    it.each(["request", "response"] as const)(
      "on the %s direction, Instant Evals answers it once",
      async (direction) => {
        const { service, judge } = buildService();
        const { check } = guardrailCheckWith(service);

        const outcome = await check.check({
          projectId: PROJECT_ID,
          evaluatorType: "langevals/llm_boolean",
          settings: BOOLEAN_SETTINGS,
          data: { input: "hello", output: "hi" },
          direction,
          guardrail,
        });

        expect(judge).toHaveBeenCalledTimes(1);
        expect(outcome).toMatchObject({ status: "evaluated", result: { status: "processed" } });
      },
    );
  });

  describe("given a guardrail whose judge is on Instant Evals", () => {
    /** @scenario "A guardrail check carries no retry key" */
    it("calls the judge with no retry key", async () => {
      const { service, calls } = buildService();
      const { check } = guardrailCheckWith(service);

      await check.check({
        projectId: PROJECT_ID,
        evaluatorType: "langevals/llm_boolean",
        settings: BOOLEAN_SETTINGS,
        data: { input: "hello", output: "hi" },
        direction: "request",
        guardrail,
      });

      expect(calls).toHaveLength(1);
      expect(calls[0]?.requestKey).toBeUndefined();
    });

    /** @scenario "A guardrail check writes one cost row" */
    it("writes one guardrail cost row with the customer price", async () => {
      const { service } = buildService();
      const { check, costs } = guardrailCheckWith(service);

      await check.check({
        projectId: PROJECT_ID,
        evaluatorType: "langevals/llm_boolean",
        settings: BOOLEAN_SETTINGS,
        data: { input: "hello", output: "hi" },
        direction: "request",
        guardrail,
      });
      await vi.waitFor(() => expect(costs).toHaveLength(1));

      expect(costs[0]).toMatchObject({
        costType: "GUARDRAIL",
        amount: PRICE_USD,
        currency: "USD",
      });
    });
  });
});

describe("EvaluationExecutionService with a judge on an own decision model", () => {
  const OWN = {
    kind: "own",
    model: "inception/decisions:mercury-decide",
    wire: "jev",
    providerModel: "mercury-decide",
    endpoint: "https://api.inceptionlabs.ai/v1/decisions",
    authHeader: "bearer",
    apiKey: "customer-key",
  } as const satisfies DecisionModelResolution;

  describe("given the project's own decision model resolves with its key", () => {
    it("passes the own model to the judge", async () => {
      const { service, calls } = buildService({ decisionModel: OWN });

      await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: BOOLEAN_SETTINGS,
        mappings: null,
      });

      expect(calls[0]?.decisionModel).toMatchObject({
        model: "inception/decisions:mercury-decide",
        apiKey: "customer-key",
      });
    });
  });

  describe("given the project's own decision model has no key", () => {
    /** @scenario "An LLM judge on an unavailable own decision model says how to fix it" */
    it("answers an error naming the key and the next step, without calling the judge", async () => {
      const { service, judge } = buildService({
        decisionModel: {
          kind: "own_unavailable",
          model: "inception/decisions:mercury-decide",
          reason: "key_missing",
        },
      });

      const result = await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: BOOLEAN_SETTINGS,
        mappings: null,
      });

      expect(judge).not.toHaveBeenCalled();
      expect(result.status).toBe("error");
      const error = result.status === "error" ? result.error : "";
      expect(error).toContain("classifier_key_invalid");
      expect(error).toContain("Settings > Model Providers");
      expect(error).toMatch(/^Inception/);
    });
  });

  describe("given a decision model that is rate limited", () => {
    const rateLimited: Judge = async (input) => {
      const answer = await judgedTrue(input);
      if (answer.outcome !== "judged") return answer;
      return { ...answer, judgement: instantEvalSkipped("classifier_rate_limited") };
    };

    /** @scenario "A decision model's failure names its provider" */
    it.each<{ name: string; decisionModel: DecisionModelResolution; starts: RegExp }>([
      { name: "an own model", decisionModel: OWN, starts: /^Inception: / },
      { name: "LangWatch's", decisionModel: { kind: "langwatch" }, starts: /^(?!.*Inception)/ },
    ])("starts with the provider of $name only when it is the project's", async (given) => {
      const { service } = buildService({
        judge: rateLimited,
        decisionModel: given.decisionModel,
      });

      const result = await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: BOOLEAN_SETTINGS,
        mappings: null,
      });

      expect(result.status).toBe("error");
      expect(result.status === "error" ? result.error : "").toMatch(given.starts);
    });
  });

  describe("given a judge that picked an own decision model of its own", () => {
    const OWN_SETTINGS = { model: OWN.model, prompt: "is the answer polite?" };

    /** @scenario "A judge on an own decision model runs on it" */
    it("resolves its pick as the override and judges on that model", async () => {
      const { service, calls, resolveDecisionModel } = buildService({ decisionModel: OWN });

      await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: OWN_SETTINGS,
        mappings: null,
      });

      expect(resolveDecisionModel).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        model: OWN.model,
      });
      expect(calls[0]?.decisionModel).toMatchObject({ model: OWN.model, apiKey: "customer-key" });
    });

    /** @scenario "A judge whose own decision model cannot run is an error, never moved onto the hosted model" */
    it("answers an error naming the key and never calls LangWatch's classifier", async () => {
      const { service, judge, resolveDecisionModel } = buildService({
        decisionModel: { kind: "own_unavailable", model: OWN.model, reason: "key_missing" },
      });

      const result = await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: OWN_SETTINGS,
        mappings: null,
      });

      expect(resolveDecisionModel).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        model: OWN.model,
      });
      expect(judge).not.toHaveBeenCalled();
      expect(result.status).toBe("error");
      expect(result.status === "error" ? result.error : "").toContain("classifier_key_invalid");
    });

    /** @scenario "A judge holding an own pick with the flag off is an error" */
    it("answers an error naming the classifier as not configured, never the hosted one", async () => {
      const { service, judge } = buildService({
        decisionModel: { kind: "own_unavailable", model: OWN.model, reason: "not_enabled" },
      });

      const result = await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: OWN_SETTINGS,
        mappings: null,
      });

      expect(judge).not.toHaveBeenCalled();
      expect(result.status).toBe("error");
      expect(result.status === "error" ? result.error : "").toContain("classifier_not_configured");
    });
  });

  describe("given a judge left on Instant Evals in a project whose column is an own model", () => {
    /** @scenario "A judge expressing no decision model runs on the project's column" */
    it("resolves with no override, so the column's own model answers it", async () => {
      const { service, calls, resolveDecisionModel } = buildService({ decisionModel: OWN });

      await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: BOOLEAN_SETTINGS,
        mappings: null,
      });

      expect(resolveDecisionModel).toHaveBeenCalledWith({ projectId: PROJECT_ID });
      expect(calls[0]?.decisionModel).toMatchObject({ model: OWN.model });
    });
  });
});

describe("EvaluationExecutionService with the judge router", () => {
  const runBooleanJudge = (
    service: EvaluationExecutionService,
    model: string = LANGWATCH_EVALS_MODEL_ID,
  ) =>
    service.executeForTrace({
      projectId: PROJECT_ID,
      traceId: "trace-1",
      evaluatorType: "langevals/llm_boolean",
      settings: { ...BOOLEAN_SETTINGS, model },
      mappings: null,
    });

  describe("given the router flag is on and the judge runs on LangWatch Evals (preview)", () => {
    /** @scenario "An LLM judge on LangWatch Evals (preview) is routed when the flag is on" */
    it("sends the llm_judge route with the judge call", async () => {
      const { service, calls, isRouted } = buildService({ isRouted: true });

      await runBooleanJudge(service);

      expect(isRouted).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        organizationId: "organization-1",
      });
      expect(calls[0]?.route).toEqual({ job: "llm_judge" });
      expect(calls[0]?.decisionModel).toBeUndefined();
    });
  });

  describe("given the judge runs on LangWatch Judge (preview)", () => {
    /** @scenario "An LLM judge on LangWatch Judge (preview) is answered and billed as that model" */
    it("asks for it by name, whatever the router flag and the project's own model say", async () => {
      const { service, calls, isRouted, resolveDecisionModel } = buildService({
        isLangWatchJudgeOn: true,
        isRouted: true,
      });

      const result = await runBooleanJudge(service, LANGWATCH_JUDGE_MODEL_ID);

      expect(result).toMatchObject({ status: "processed", passed: true });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        route: { job: "scenario_judge" },
        spendModel: INSTANT_EVAL_SCENARIO_JUDGE_SPEND_MODEL,
      });
      expect(calls[0]?.decisionModel).toBeUndefined();
      expect(resolveDecisionModel).not.toHaveBeenCalled();
      expect(isRouted).not.toHaveBeenCalled();
    });

    /** @scenario "An LLM judge on LangWatch Judge (preview) never runs on another model" */
    it("is an error that names it where the organization does not have it", async () => {
      const { service, judge, evaluate } = buildService({ isLangWatchJudgeOn: false });

      const result = await runBooleanJudge(service, LANGWATCH_JUDGE_MODEL_ID);

      expect(judge).not.toHaveBeenCalled();
      expect(evaluate).not.toHaveBeenCalled();
      expect(result.status).toBe("error");
      const error = result.status === "error" ? result.error : "";
      const shown = evaluatorResultErrorTextOf({ details: error });
      expect(shown).toContain("LangWatch Judge (preview) is not turned on for your organization");
      expect(shown).not.toContain("not set up");
    });

    const noRoute = {
      outcome: "refused",
      code: "classifier_not_configured",
      message: "LangWatch Judge (preview) is not set up on this installation yet.",
    } as const;
    const noSlot = {
      outcome: "judged",
      judgement: instantEvalSkipped("classifier_not_configured"),
      priceUsd: 0,
    } as const;
    const score = { evaluatorType: "langevals/llm_score", answers: { min: 1, max: 5 } } as const;
    const category = {
      evaluatorType: "langevals/llm_category",
      answers: { categories: [{ name: "billing", description: "" }] },
    } as const;

    /** @scenario "An LLM judge on LangWatch Judge (preview) never runs on another model" */
    it.each([
      { name: "no route for it", answer: noRoute, ...score },
      { name: "no slot for a score", answer: noSlot, ...score },
      { name: "no slot for a category", answer: noSlot, ...category },
    ])("reads as not set up, never as turned off, given $name", async (given) => {
      const { service } = buildService({
        isLangWatchJudgeOn: true,
        judge: async () => given.answer,
      });

      const result = await service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: given.evaluatorType,
        settings: { prompt: "judge it", ...given.answers, model: LANGWATCH_JUDGE_MODEL_ID },
        data: { type: "default", data: { input: "hello", output: "hi" } },
      });

      expect(result).toMatchObject({ status: "error", error_type: "langwatch_judge_not_set_up" });
      const shown = [
        evaluatorResultErrorTextOf(result),
        evaluatorResultErrorTextOf({ details: result.details }),
      ];
      for (const text of shown) {
        expect(text).toContain("LangWatch Judge (preview) is not set up to answer this yet.");
        expect(text).not.toContain("turned on");
      }
    });

    const judgeByCategories = (
      service: EvaluationExecutionService,
      categories: { name: string; description: string }[],
    ) =>
      service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: "langevals/llm_category",
        settings: { prompt: "which topic?", categories, model: LANGWATCH_JUDGE_MODEL_ID },
        data: { type: "default", data: { input: "hello", output: "hi" } },
      });
    const judgedCategory: Judge = async () => ({
      outcome: "judged",
      judgement: {
        verdicts: [{ questionId: "judge", label: "billing", probabilities: { billing: 1 } }],
        inputTokens: 500,
        isTextTruncated: false,
      },
      priceUsd: PRICE_USD,
    });

    /** @scenario "A category judge on LangWatch Judge asks each answer name once" */
    it("offers a repeated answer name once and answers", async () => {
      const { service, calls } = buildService({ isLangWatchJudgeOn: true, judge: judgedCategory });

      const result = await judgeByCategories(service, [
        { name: "billing", description: "first" },
        { name: "other", description: "the rest" },
        { name: "billing", description: "last" },
      ]);

      expect(calls[0]?.questions).toMatchObject([
        {
          options: [
            { name: "billing", description: "last" },
            { name: "other", description: "the rest" },
          ],
        },
      ]);
      expect(result).toMatchObject({ status: "processed", label: "billing" });
    });

    /** @scenario "A category judge on LangWatch Judge with no answers says so" */
    it("is an error that says it has no answers, given only blank names", async () => {
      const { service, judge } = buildService({ isLangWatchJudgeOn: true });

      const result = await judgeByCategories(service, [
        { name: "", description: "" },
        { name: " ", description: "blank" },
      ]);

      expect(judge).not.toHaveBeenCalled();
      expect(result).toMatchObject({ status: "error", error_type: "judge_without_answers" });
      expect(evaluatorResultErrorTextOf({ details: result.details })).toMatch(
        /^LangWatch Judge could not judge this trace: .*has no answers to choose from/,
      );
      expect(result.details).not.toContain("not set up");
    });

    /** @scenario "A category judge on LangWatch Judge with no answers says so" */
    it("answers with the catalogue's default answers, given an empty list", async () => {
      const { service, calls } = buildService({ isLangWatchJudgeOn: true, judge: judgedCategory });

      await judgeByCategories(service, []);

      expect(calls[0]?.questions).toMatchObject([
        { options: [{ name: "smalltalk" }, { name: "company" }] },
      ]);
    });

    /** @scenario "A judge that could not answer is named by its model" */
    it("says LangWatch Judge could not judge, not Instant Evals", async () => {
      const { service } = buildService({ isLangWatchJudgeOn: false });

      const result = await service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: "langevals/llm_boolean",
        settings: { ...BOOLEAN_SETTINGS, model: LANGWATCH_JUDGE_MODEL_ID },
        data: { type: "default", data: { input: "hello", output: "hi" } },
      });

      expect(result.details).toMatch(
        /^LangWatch Judge could not judge this trace: langwatch_judge_off\./,
      );
    });
  });

  describe("given the router flag is on and the judge runs on LangWatch Instant (preview)", () => {
    /** @scenario "An LLM judge on LangWatch Instant (preview) is never sent the llm_judge route" */
    it("sends no llm_judge route and never reads the judge router flag", async () => {
      const { service, calls, isRouted } = buildService({ isRouted: true });

      await runBooleanJudge(service, "langwatch/instant-preview");

      expect(isRouted).not.toHaveBeenCalled();
      expect(calls[0]).not.toHaveProperty("route");
    });
  });

  describe("given the router flag is on and the judge was saved as langwatch/instant-evals", () => {
    /** @scenario "A judge saved on langwatch/instant-evals, the id the picker writes, is routed" */
    it("sends the llm_judge route", async () => {
      const { service, calls } = buildService({ isRouted: true });

      await runBooleanJudge(service, "langwatch/instant-evals");

      expect(calls[0]?.route).toEqual({ job: "llm_judge" });
    });
  });

  describe("given LangWatch Instant's own id and its earlier one", () => {
    const judges = [
      ["langevals/llm_boolean", {}],
      ["langevals/llm_score", { min: 0, max: 10 }],
      ["langevals/llm_category", { categories: [{ name: "a", description: "A" }] }],
    ] as const;
    const cases = judges.flatMap(([evaluatorType, answers]) =>
      [true, false].flatMap((isGuardrail) =>
        [true, false].map((isRouted) => ({ evaluatorType, answers, isGuardrail, isRouted })),
      ),
    );

    /** @scenario "LangWatch Instant's own id and its earlier one each keep their route" */
    it.each(cases)(
      "routes only the earlier id, for $evaluatorType, guardrail $isGuardrail, flag $isRouted",
      async ({ evaluatorType, answers, isGuardrail, isRouted }) => {
        const { service, calls } = buildService({ isRouted });
        const routeOf = async (model: string) => {
          await service.executeForData({
            projectId: PROJECT_ID,
            evaluatorType,
            settings: { prompt: "is it polite?", ...answers, model },
            data: { type: "default", data: { input: "hello", output: "hi" } },
            ...(isGuardrail ? { isGuardrail } : {}),
          });
          return calls.at(-1)?.route;
        };

        expect(await routeOf("langwatch/instant-preview")).toBeUndefined();
        expect(await routeOf("langwatch/instant-evals")).toEqual(
          isRouted ? { job: "llm_judge", ...(isGuardrail ? { isGuardrail } : {}) } : undefined,
        );
        expect(calls).toHaveLength(2);
      },
    );
  });

  describe("given the router flag is off", () => {
    /** @scenario "With the router flag off an LLM judge keeps today's single classifier call" */
    it("sends no route", async () => {
      const { service, calls } = buildService({ isRouted: false });

      await runBooleanJudge(service);

      expect(calls[0]).not.toHaveProperty("route");
    });
  });

  describe("given the router flag is on and the project runs on its own decision model", () => {
    /** @scenario "An own decision model is never routed" */
    it("sends the own model, no route, and never reads the flag", async () => {
      const { service, calls, isRouted } = buildService({
        isRouted: true,
        decisionModel: {
          kind: "own",
          model: "openai/decisions:gpt-6-luna",
          wire: "openai_decisions",
          providerModel: "gpt-6-luna",
          endpoint: "https://api.openai.com/v1/decisions",
          authHeader: "bearer",
          apiKey: "customer-key",
        },
      });

      await runBooleanJudge(service);

      expect(isRouted).not.toHaveBeenCalled();
      expect(calls[0]).not.toHaveProperty("route");
      expect(calls[0]?.decisionModel).toMatchObject({ model: "openai/decisions:gpt-6-luna" });
    });
  });
});

describe("EvaluationExecutionService with the routed Instant flag", () => {
  const run = (service: EvaluationExecutionService, model: string = INSTANT_PREVIEW) =>
    service.executeForTrace({
      projectId: PROJECT_ID,
      traceId: "trace-1",
      evaluatorType: "langevals/llm_boolean",
      settings: { ...BOOLEAN_SETTINGS, model },
      mappings: null,
    });
  const INSTANT_PREVIEW = "langwatch/instant-preview";

  describe("given the flag is on and the judge runs on LangWatch Instant (preview)", () => {
    /** @scenario "With the routed Instant flag a yes or no judge on LangWatch Instant sends the search route" */
    it("sends the search route and asks the table about this text and question", async () => {
      const { service, calls, isInstantRouted, routedSearchCall } = buildService({
        isInstantRouted: true,
      });

      await run(service);

      expect(calls[0]?.route).toEqual({ job: "search" });
      expect(isInstantRouted).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        organizationId: "organization-1",
      });
      expect(routedSearchCall).toHaveBeenCalledWith({
        text: calls[0]?.text,
        questions: calls[0]?.questions,
      });
    });

    /** @scenario "A judge with a reason or other non-yes/no question keeps the single call" */
    it.each([
      {
        name: "a score judge",
        evaluatorType: "langevals/llm_score",
        settings: { prompt: "rate it", min: 0, max: 10 },
      },
      {
        name: "a category judge",
        evaluatorType: "langevals/llm_category",
        settings: { prompt: "which?", categories: [{ name: "a", description: "A" }] },
      },
    ])("sends no route for $name, whatever the flag says", async ({ evaluatorType, settings }) => {
      const { service, calls, routedSearchCall } = buildService({ isInstantRouted: true });
      routedSearchCall.mockImplementation(async ({ questions }) =>
        questions.every((question) => question.kind === "boolean")
          ? { outcome: "routed", ceilingNanoUsd: 1_000 }
          : { outcome: "unrouted" },
      );

      await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType,
        settings: { model: INSTANT_PREVIEW, ...settings },
        mappings: null,
      });

      expect(routedSearchCall).toHaveBeenCalledTimes(1);
      expect(calls[0]).not.toHaveProperty("route");
    });

    /** @scenario "With the routed Instant flag off a judge on LangWatch Instant sends no route" */
    it("judges unrouted when the flag read throws", async () => {
      const { service, calls } = buildService({ isInstantRouted: new Error("flags down") });

      const result = await run(service);

      expect(result.status).toBe("processed");
      expect(calls[0]).not.toHaveProperty("route");
    });

    /** @scenario "With the routed Instant flag off a judge on LangWatch Instant sends no route" */
    it.each([false, true])(
      "makes one organization lookup for the call, the hosted-off check's, whatever the flag says (on: %s)",
      async (isInstantRouted) => {
        const findOrganizationId = vi.fn(async () => "organization-1");
        const { service } = buildService({ isInstantRouted, findOrganizationId });

        await run(service);

        expect(findOrganizationId).toHaveBeenCalledTimes(1);
      },
    );

    /** @scenario "With the routed Instant flag off a judge on LangWatch Instant sends no route" */
    it("judges unrouted when the table read throws", async () => {
      const { service, calls, routedSearchCall } = buildService({ isInstantRouted: true });
      routedSearchCall.mockRejectedValue(new Error("leaf down"));

      const result = await run(service);

      expect(result.status).toBe("processed");
      expect(calls[0]).not.toHaveProperty("route");
    });

    /** @scenario "With the routed Instant flag a yes or no judge on LangWatch Instant sends the search route" */
    it("sends it for either hosted id when the judge router flag is off", async () => {
      const { service, calls } = buildService({ isInstantRouted: true });

      await run(service, LANGWATCH_EVALS_MODEL_ID);

      expect(calls[0]?.route).toEqual({ job: "search" });
    });

    /** @scenario "A routed call answered unrouted is not kept as a routed answer" */
    it("keeps no answer under the search key when the call was answered unrouted", async () => {
      const keep = vi.fn(async () => undefined);
      const missed: Pick<EvaluationMonitorJudgmentsService, "recall" | "keep"> = {
        recall: async () => ({
          kind: "missed",
          judgment: {} as Extract<
            Awaited<ReturnType<EvaluationMonitorJudgmentsService["recall"]>>,
            { kind: "missed" }
          >["judgment"],
        }),
        keep,
      };
      const dropped = buildService({
        isInstantRouted: true,
        monitorJudgments: missed,
        judge: async (input) => ({ ...(await judgedTrue(input)), isRouteDropped: true }),
      });
      await run(dropped.service);
      expect(keep).not.toHaveBeenCalled();

      const routed = buildService({ isInstantRouted: true, monitorJudgments: missed });
      await run(routed.service);
      expect(keep).toHaveBeenCalledTimes(1);
    });

    /** @scenario "With the routed Instant flag a yes or no judge on LangWatch Instant sends the search route" */
    it("recalls under a different judge model for no route, llm_judge and search", async () => {
      const asked: string[] = [];
      const monitorJudgments: Pick<EvaluationMonitorJudgmentsService, "recall" | "keep"> = {
        recall: async ({ judgeModel }) => {
          asked.push(JSON.stringify(judgeModel));
          return { kind: "not_kept" };
        },
        keep: async () => undefined,
      };
      const judgeWith = async (flags: { isRouted: boolean; isInstantRouted: boolean }) => {
        const { service } = buildService({ ...flags, monitorJudgments });
        await service.executeForTrace({
          projectId: PROJECT_ID,
          traceId: "trace-1",
          evaluatorType: "langevals/llm_boolean",
          settings: { ...BOOLEAN_SETTINGS, model: LANGWATCH_EVALS_MODEL_ID },
          mappings: null,
        });
      };

      await judgeWith({ isRouted: false, isInstantRouted: false });
      await judgeWith({ isRouted: true, isInstantRouted: false });
      await judgeWith({ isRouted: false, isInstantRouted: true });

      expect(asked).toHaveLength(3);
      expect(new Set(asked).size).toBe(3);
    });

    /** @scenario "With the judge router flag on, LangWatch Evals keeps the llm_judge route" */
    it("keeps llm_judge for LangWatch Evals when the judge router flag is on too", async () => {
      const { service, calls, isInstantRouted } = buildService({
        isInstantRouted: true,
        isRouted: true,
      });

      await run(service, LANGWATCH_EVALS_MODEL_ID);

      expect(calls[0]?.route).toEqual({ job: "llm_judge" });
      expect(isInstantRouted).not.toHaveBeenCalled();
    });

    /** @scenario "A judge with no search table, or on an own model, sends no route" */
    it("sends no route when the table does not route the call", async () => {
      const { service, calls } = buildService({
        isInstantRouted: true,
        searchCall: { outcome: "unrouted" },
      });

      await run(service);

      expect(calls[0]).not.toHaveProperty("route");
    });

    /** @scenario "A judge with no search table, or on an own model, sends no route" */
    it("sends no route and reads nothing for an own decision model", async () => {
      const { service, calls, isInstantRouted, routedSearchCall } = buildService({
        isInstantRouted: true,
        decisionModel: {
          kind: "own",
          model: "openai/decisions:gpt-6-luna",
          wire: "openai_decisions",
          providerModel: "gpt-6-luna",
          endpoint: "https://api.openai.com/v1/decisions",
          authHeader: "bearer",
          apiKey: "customer-key",
        },
      });

      await run(service);

      expect(calls[0]).not.toHaveProperty("route");
      expect(isInstantRouted).not.toHaveBeenCalled();
      expect(routedSearchCall).not.toHaveBeenCalled();
    });
  });

  describe("given a guardrail on LangWatch Instant (preview) with the flag on", () => {
    /** @scenario "The routed Instant flag alone moves a guardrail as it moves the direct check" */
    it.each(["request", "response"] as const)(
      "sends the direct check's route on the %s direction",
      async (direction) => {
        const { service, calls } = buildService({ isInstantRouted: true });
        const { check } = guardrailCheckWith(service);

        await check.check({
          projectId: PROJECT_ID,
          evaluatorType: "langevals/llm_boolean",
          settings: { ...BOOLEAN_SETTINGS, model: INSTANT_PREVIEW },
          data: { input: "hello", output: "hi" },
          direction,
          guardrail,
        });

        expect(calls[0]?.route).toEqual({ job: "search", isGuardrail: true });
      },
    );
  });

  describe("given a guardrail where every Instant call routes", () => {
    const guardrailOn = (service: EvaluationExecutionService, model: string) =>
      service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: "langevals/llm_boolean",
        settings: { ...BOOLEAN_SETTINGS, model },
        data: { type: "default", data: { input: "hello", output: "hi" } },
        isGuardrail: true,
      });

    /** @scenario "A guardrail sends the route of the same check run directly, marked as a guardrail" */
    it.each([
      [INSTANT_PREVIEW, "search"],
      [LANGWATCH_EVALS_MODEL_ID, "llm_judge"],
    ])("sends the direct check's route on %s, marked", async (model, job) => {
      const { service, calls } = buildService({ isRouted: true, isEveryCallRouted: true });

      await guardrailOn(service, model);
      await run(service, model);

      expect(calls.map(({ route }) => route)).toEqual([{ job, isGuardrail: true }, { job }]);
    });

    /** @scenario "A guardrail sends the route of the same check run directly, marked as a guardrail" */
    it.each(
      [INSTANT_PREVIEW, LANGWATCH_EVALS_MODEL_ID].flatMap((model) =>
        [0, 1, 2, 3, 4, 5, 6, 7].map((bits) => ({
          model,
          isRouted: (bits & 1) > 0,
          isInstantRouted: (bits & 2) > 0,
          isEveryCallRouted: (bits & 4) > 0,
        })),
      ),
    )("sends the direct check's route for %o", async ({ model, ...flags }) => {
      const { service, calls } = buildService(flags);

      await guardrailOn(service, model);
      await run(service, model);

      const [guarded, direct] = calls.map(({ route }) => route);
      expect(guarded).toEqual(direct && { ...direct, isGuardrail: true });
    });

    /** @scenario "A guardrail sends the route of the same check run directly, marked as a guardrail" */
    it("sends it with every flag off where no hosted classifier can answer", async () => {
      const { service, calls } = buildService({
        searchCall: { outcome: "routed", ceilingNanoUsd: 1_000, isOnlyAnswer: true },
      });

      await guardrailOn(service, INSTANT_PREVIEW);

      expect(calls[0]?.route).toEqual({ job: "search", isGuardrail: true });
    });

    /** @scenario "A guardrail sends the route of the same check run directly, marked as a guardrail" */
    it("sends no route when the flag read or the table read fails", async () => {
      const tableDown = buildService({ isEveryCallRouted: true });
      tableDown.routedSearchCall.mockRejectedValue(new Error("leaf down"));
      const flagsDown = buildService({ isInstantRouted: new Error("flags down") });

      await guardrailOn(tableDown.service, INSTANT_PREVIEW);
      await guardrailOn(flagsDown.service, INSTANT_PREVIEW);

      expect(tableDown.calls[0]).not.toHaveProperty("route");
      expect(flagsDown.calls[0]).not.toHaveProperty("route");
    });

    /** @scenario "A routing flag that does not answer in time reads as off" */
    it.each([
      ["the judge router flag", LANGWATCH_EVALS_MODEL_ID, "isRouted"],
      ["the every-call flag", INSTANT_PREVIEW, "isInstantRouted"],
    ] as const)("judges unrouted when %s never answers", async (_, model, stalled) => {
      vi.useFakeTimers();
      try {
        const built = buildService();
        built[stalled].mockImplementation(() => new Promise<boolean>(() => undefined));

        const answering = guardrailOn(built.service, model);
        await vi.advanceTimersByTimeAsync(ROUTE_FLAG_WAIT_MS - 1);
        expect(built.calls).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        await answering;

        expect(built.calls).toHaveLength(1);
        expect(built.calls[0]).not.toHaveProperty("route");
      } finally {
        vi.useRealTimers();
      }
    });

    /** @scenario "A guardrail sends the route of the same check run directly, marked as a guardrail" */
    it("keeps the llm_judge route on LangWatch Evals with the every-call flag off", async () => {
      const { service, calls } = buildService({ isRouted: true });

      await guardrailOn(service, LANGWATCH_EVALS_MODEL_ID);

      expect(calls[0]?.route).toEqual({ job: "llm_judge", isGuardrail: true });
    });
  });

  describe("given the every-call flag alone and a judge that is not yes or no", () => {
    /** @scenario "With the every-call flag a score or category judge sends the search route" */
    it.each([
      ["langevals/llm_score", { prompt: "rate it", min: 0, max: 10 }],
      [
        "langevals/llm_category",
        { prompt: "which?", categories: [{ name: "a", description: "A" }] },
      ],
    ])("sends the search route for %s", async (evaluatorType, settings) => {
      const { service, calls, routedSearchCall } = buildService({ isEveryCallRouted: true });

      await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType,
        settings: { model: INSTANT_PREVIEW, ...settings },
        mappings: null,
      });

      expect(calls[0]?.route).toEqual({ job: "search" });
      expect(routedSearchCall).toHaveBeenCalledWith(
        expect.objectContaining({ coverage: "every_call" }),
      );
    });
  });

  describe("given a guardrail run over REST or the SDK with the flag on", () => {
    /** @scenario "The routed Instant flag alone moves a guardrail as it moves the direct check" */
    it("sends the route when the run is marked as a guardrail", async () => {
      const { service, calls } = buildService({ isInstantRouted: true });

      await service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: "langevals/llm_boolean",
        settings: { ...BOOLEAN_SETTINGS, model: INSTANT_PREVIEW },
        data: { type: "default", data: { input: "hello", output: "hi" } },
        isGuardrail: true,
      });

      expect(calls[0]?.route).toEqual({ job: "search", isGuardrail: true });
    });
  });

  describe("given the flag is off", () => {
    /** @scenario "With the routed Instant flag off a judge on LangWatch Instant sends no route" */
    it("sends no route", async () => {
      const { service, calls } = buildService({ isInstantRouted: false });

      await run(service);

      expect(calls[0]).not.toHaveProperty("route");
    });

    /** @scenario "With the routed Instant flag off a judge on LangWatch Instant sends no route" */
    it("sends the search route where no hosted classifier can answer", async () => {
      const { service, calls } = buildService({
        searchCall: { outcome: "routed", ceilingNanoUsd: 1_000, isOnlyAnswer: true },
      });

      await run(service);

      expect(calls[0]?.route).toEqual({ job: "search" });
    });

    /** @scenario "With the routed Instant flag off a judge on LangWatch Instant sends no route" */
    it("sends it there when the flags cannot be read, so no verdict is kept as unrouted", async () => {
      const { service, calls } = buildService({
        isInstantRouted: new Error("flags down"),
        searchCall: { outcome: "routed", ceilingNanoUsd: 1_000, isOnlyAnswer: true },
      });

      await run(service);

      expect(calls[0]?.route).toEqual({ job: "search" });
    });
  });
});

describe("EvaluationExecutionService for an organization LangWatch switched its hosted model off for", () => {
  describe("given a judge on Instant Evals in a project whose column is LangWatch Instant (preview)", () => {
    /** @scenario "An LLM judge on LangWatch Instant (preview) is an error for an organization with hosted switched off" */
    it("is an error saying hosted models are switched off, and the judge is never called", async () => {
      const { service, judge, isRouted, isHostedOff } = buildService({
        isHostedOff: true,
        isRouted: true,
      });

      const result = await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: BOOLEAN_SETTINGS,
        mappings: null,
      });

      expect(judge).not.toHaveBeenCalled();
      expect(isRouted).not.toHaveBeenCalled();
      expect(isHostedOff).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        organizationId: "organization-1",
      });
      expect(result.status).toBe("error");
      const error = result.status === "error" ? result.error : "";
      expect(error).toContain("instant_eval_hosted_disabled");
      const shown = evaluatorResultErrorTextOf({ details: error });
      expect(shown).toContain("contact LangWatch");
      expect(shown).not.toContain("Model Providers");
    });
  });

  describe("given a judge on either of LangWatch Instant's ids", () => {
    const runOn = (service: EvaluationExecutionService, model: string) =>
      service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: { ...BOOLEAN_SETTINGS, model },
        mappings: null,
      });

    /** @scenario "Either id of LangWatch Instant is stopped and charged alike" */
    it.each(["langwatch/instant-evals", "langwatch/instant-preview"])(
      "never calls the judge for %s while hosted models are switched off",
      async (model) => {
        const { service, judge } = buildService({ isHostedOff: true, isRouted: true });

        const result = await runOn(service, model);

        expect(judge).not.toHaveBeenCalled();
        expect(result).toMatchObject({
          status: "error",
          error: expect.stringContaining("instant_eval_hosted_disabled"),
        });
      },
    );

    /** @scenario "Either id of LangWatch Instant is stopped and charged alike" */
    it.each(["langwatch/instant-evals", "langwatch/instant-preview"])(
      "says the free budget is spent for %s",
      async (model) => {
        const code = "instant_eval_free_budget_exhausted";
        const { service } = buildService({
          judge: async () => ({ outcome: "refused", code, message: "refused for this test" }),
        });

        const result = await runOn(service, model);

        expect(result).toMatchObject({ status: "error", error: expect.stringContaining(code) });
      },
    );
  });

  describe("given a judge whose prompt holds a condition", () => {
    /** @scenario "Content that only the side left out names is not sent" */
    it("does not send content only the side left out names", async () => {
      const prompt = "{% if reference %}Grade {{output}}{% else %}Grade {{input}}{% endif %}";
      const { service, calls } = buildService();
      const judged = (data: Record<string, unknown>) =>
        service.executeForData({
          projectId: PROJECT_ID,
          evaluatorType: "langevals/llm_boolean",
          data: { type: "default", data: { input: "QUESTION", output: "SECRET", ...data } },
          settings: { ...BOOLEAN_SETTINGS, prompt },
        });

      await judged({});
      await judged({ reference: "yes" });

      expect(calls[0]?.text).toContain("QUESTION");
      expect(calls[0]?.text).not.toContain("SECRET");
      expect(calls[1]?.text).toContain("SECRET");
    });

    /** @scenario "A decision model is asked the settled question" */
    it("asks the side the run takes, without a tag", async () => {
      const prompt = "Is it {% if tone %}{{tone}}{% else %}polite{% endif %}?";
      const { service, calls } = buildService();
      const judged = (data: Record<string, unknown>) =>
        service.executeForData({
          projectId: PROJECT_ID,
          evaluatorType: "langevals/llm_boolean",
          data: { type: "default", data: { output: "hi", ...data } },
          settings: { ...BOOLEAN_SETTINGS, prompt },
        });

      await judged({});
      await judged({ tone: "cheerful" });

      expect(calls.map(({ questions }) => questions[0]?.instructions)).toEqual([
        "Is it polite?",
        "Is it the tone below?",
      ]);
    });
  });

  describe("given a judge on Instant Evals in a project whose column is its own decision model", () => {
    it("runs on the own model and never reads the hosted switch", async () => {
      const { service, calls, isHostedOff } = buildService({
        isHostedOff: true,
        decisionModel: {
          kind: "own",
          model: "inception/decisions:mercury-decide",
          wire: "jev",
          providerModel: "mercury-decide",
          endpoint: "https://api.inceptionlabs.ai/v1/decisions",
          authHeader: "bearer",
          apiKey: "customer-key",
        },
      });

      await service.executeForTrace({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: BOOLEAN_SETTINGS,
        mappings: null,
      });

      expect(calls[0]?.decisionModel?.model).toBe("inception/decisions:mercury-decide");
      expect(isHostedOff).not.toHaveBeenCalled();
    });
  });
});
