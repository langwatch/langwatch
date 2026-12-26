/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 * @see modules/evaluation/specs/online-evaluation-dependent.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { evaluatorFailureOf } from "@langwatch/evaluation-contract";
import type { EvaluatorApi, EvaluatorEngine } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  AiCallFailedError,
  AiContentFilteredError,
  ModelNotConfiguredError,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import { MemoryMonitorErrorRateRepository } from "../../../../repositories/memory/memory.monitor-error-rate.repository.ts";
import { EvaluationLifecycleService } from "../../../../services/evaluation-lifecycle.service.ts";
import type { LangevalsEvaluatorService } from "../../../evaluators/services/langevals-evaluator.service.ts";
import { MonitorErrorRateService } from "../../../monitors/services/monitor-error-rate.service.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../evaluation-llm-judge.service.ts";
import { EvaluationVerdictRunService } from "../evaluation-verdict-run.service.ts";

const logged = vi.hoisted(() => [] as unknown[][]);
vi.mock("@langwatch/observability", async (importOriginal) => {
  const keep = (...args: unknown[]) => void logged.push(args);
  const logger = { debug: keep, info: keep, warn: keep, error: keep };
  return { ...(await importOriginal<object>()), createLogger: () => logger };
});

const MODEL = "openai/gpt-6-luna";
const PASS_FAIL: EvaluatorEngine = { kind: "llm_judge", resultType: "pass_fail" };

function buildTrace(overrides: Partial<Trace> = {}): Trace {
  return {
    trace_id: "trace-1",
    project_id: "proj-1",
    input: { value: "Where is my order?" },
    output: { value: "It ships tomorrow." },
    timestamps: { started_at: Date.now(), inserted_at: Date.now() },
    spans: [],
    ...overrides,
  } as Trace;
}

type JudgeStructured = ModelProviderApi["judgeStructured"];
type JudgeStructuredInput = Parameters<JudgeStructured>[0];

const USAGE = {
  inputTokens: 120,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
  outputTokens: 20,
  reasoningTokens: 0,
};

/**
 * A judgeStructured stand-in: the verdict `answer` gives is read by the caller's own schema, and
 * one it rejects is refused as ai_call_failed, as the model provider's own suite proves it does.
 */
function judgeStructuredAnswering(answer: () => Promise<unknown>) {
  const calls: JudgeStructuredInput[] = [];
  const judgeStructured: JudgeStructured = async (input) => {
    calls.push(input);
    const parsed = input.schema.safeParse(await answer());
    if (!parsed.success) {
      throw new AiCallFailedError({
        featureKey: input.featureKey,
        role: "DEFAULT",
        featureDisplayName: "New evaluator model",
        originalErrorMessage: "the verdict did not satisfy the schema",
        retryable: false,
      });
    }
    return { object: parsed.data, model: MODEL, usage: USAGE, costUsd: 0.0004 };
  };
  return { judgeStructured, calls };
}

const TRUE_VERDICT = async () => ({ reasoning: "The output answers the question.", result: true });

/** The real stable-block memory, over the in-process twin of the Redis store. */
function stableBlockMemory() {
  return MonitorErrorRateService.create({
    counts: MemoryMonitorErrorRateRepository.create(),
    lifecycle: EvaluationLifecycleService.create(),
  });
}

function buildService({
  flag = async () => true,
  answer = TRUE_VERDICT,
  trace = buildTrace(),
  augmentResult = ({ result }: { result: unknown }) => result,
  stableBlocks = stableBlockMemory(),
  nlpServiceUrl = "http://nlp:5561",
}: {
  flag?: () => Promise<boolean>;
  answer?: () => Promise<unknown>;
  trace?: Trace;
  augmentResult?: (input: { result: unknown }) => unknown;
  stableBlocks?: MonitorErrorRateService;
  /** An install without the NLP service passes null. */
  nlpServiceUrl?: string | null;
} = {}) {
  const { judgeStructured, calls } = judgeStructuredAnswering(answer);
  const evaluate = vi
    .fn<LangevalsEvaluatorService["evaluate"]>()
    .mockResolvedValue({ status: "processed", score: 1, passed: true, details: "langevals" });
  const isEnabled = vi.fn(flag);
  const augment = vi.fn(augmentResult);
  const evaluators = createApiFixture<EvaluatorApi>({
    augmentResult: (input) => augment(input) as ReturnType<EvaluatorApi["augmentResult"]>,
  });
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const service = EvaluationExecutionService.create({
    isSaas: true,
    media: judgeFiles(),
    traces: {
      readTracesWithSpans: vi.fn().mockResolvedValue([trace]),
      readThreadsTraces: vi.fn().mockResolvedValue([]),
    },
    runs: { findTraceEvaluations: async () => [] },
    authz: {
      authorizeInternal: async () => {
        throw new Error("these cases read no earlier evaluations");
      },
    },
    spanDigest: { format: vi.fn().mockResolvedValue(""), formatThread: vi.fn() },
    modelEnvResolver: { resolveForEvaluator: vi.fn().mockResolvedValue({ env: {}, headers: {} }) },
    langevalsClient: { evaluate },
    evaluators,
    workflowExecutor: {
      run: () => {
        throw new Error("no workflow runs here");
      },
    },
    judges: {
      judge: () => {
        throw new Error("no judge here is on Instant Evals");
      },
      routedSearchCall: async () => ({ outcome: "unrouted" }),
    },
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
        assertEvaluatorModelEnabled: async () => {},
      }),
      flags: createApiFixture<FeatureFlagApi>({ isEnabled }),
      projects,
      evaluators,
      stableBlocks,
      nlpServiceUrl: nlpServiceUrl ?? undefined,
    }),
  });
  return { service, evaluate, calls, isEnabled, augment };
}

const monitorWith = (engine: EvaluatorEngine | null) => ({
  id: "monitor-1",
  isGuardrail: false,
  engine,
});

const judgeRun = {
  projectId: "proj-1",
  traceId: "trace-1",
  evaluatorType: "langevals/llm_boolean",
  settings: { model: MODEL, prompt: "Return false when the output is rude" },
  mappings: null,
  monitor: monitorWith(PASS_FAIL),
};

describe("Feature: An online evaluation's LLM judge runs in TypeScript", () => {
  describe("given a project with release_online_evaluations_editor on", () => {
    describe("when a pass/fail LLM judge evaluation runs for a trace", () => {
      /** @scenario "A judge call's spend row names the online evaluation it was made for" */
      it("names the online evaluation on the judge's call", async () => {
        const onlineEvaluation = { id: "monitor-1", name: "Tone of voice" };
        const { service, calls } = buildService();

        await service.execute({ ...judgeRun, onlineEvaluation });

        expect(calls).toEqual([expect.objectContaining({ onlineEvaluation })]);
      });

      /** @scenario An LLM judge engine runs in TypeScript while the flag is on */
      it("asks judgeStructured with the evaluator's model and never calls langevals", async () => {
        const { service, evaluate, calls, isEnabled } = buildService();

        const result = await service.execute(judgeRun);

        expect(evaluate).not.toHaveBeenCalled();
        expect(isEnabled).toHaveBeenCalledWith("release_online_evaluations_editor", {
          kind: "project",
          projectId: "proj-1",
          organizationId: "org-1",
        });
        const call = calls[0];
        expect(call).toMatchObject({ projectId: "proj-1", model: MODEL });
        expect(call?.system).toContain("Return false when the output is rude");
        expect(result).toMatchObject({
          status: "processed",
          passed: true,
          score: 1,
          details: "The output answers the question.",
          cost: { amount: 0.0004, currency: "USD" },
        });
      });
    });

    describe("when a dependent run's prompt reads the upstream result", () => {
      const upstreamPrompt = { model: MODEL, prompt: "The first check said {{upstream_result}}" };

      /** @scenario "A built-in LLM judge's prompt reads the upstream result" */
      it("fills it beside the mapped trace fields when the query selected nothing", async () => {
        const { service, calls } = buildService();

        await service.execute({
          ...judgeRun,
          settings: upstreamPrompt,
          upstream: { upstream_result: "unresolved", upstream_details: "" },
        });

        expect(JSON.stringify(calls[0]?.messages)).toContain("The first check said unresolved");
      });

      /** @scenario "A built-in LLM judge's prompt reads the upstream result" */
      it("fills it from the statement's variables when the query selected some", async () => {
        const { service, calls } = buildService();

        await service.execute({
          ...judgeRun,
          settings: upstreamPrompt,
          variables: {
            input: "Where is my order?",
            output: "It ships tomorrow.",
            upstream_result: "unresolved",
          },
        });

        expect(JSON.stringify(calls[0]?.messages)).toContain("The first check said unresolved");
      });
    });

    describe("when a decision model judge, a specialised check or a run with no engine runs", () => {
      /** @scenario Only the LLM judge engine moves; a decision model and other engines do not */
      it("runs each on langevals as before", async () => {
        const { service, evaluate, calls } = buildService();

        await service.execute({
          ...judgeRun,
          monitor: monitorWith({ kind: "decision", resultType: "pass_fail" }),
        });
        await service.execute({
          ...judgeRun,
          evaluatorType: "openai/moderation",
          monitor: monitorWith({ kind: "specialised", evaluatorType: "openai/moderation" }),
        });
        await service.execute({ ...judgeRun, monitor: monitorWith(null) });

        expect(calls).toHaveLength(0);
        expect(evaluate).toHaveBeenCalledTimes(3);
      });
    });

    describe("when the judge's output is nothing but an image", () => {
      /** @scenario A judge that reads an image stays on langevals */
      it.each([
        ["a data URI", "data:image/png;base64,iVBORw0KGgo="],
        ["an image URL", " https://cdn.example.com/chart.PNG?width=200 "],
        ["an image URL with path parameters", "https://cdn.example.com/chart.png;v=1"],
        ["a markdown image", "![a chart](https://cdn.example.com/chart.webp)"],
      ])("hands %s to langevals and asks no judge here", async (_name, value) => {
        const { service, evaluate, calls } = buildService({
          trace: buildTrace({ output: { value } }),
        });

        await service.execute(judgeRun);

        expect(evaluate).toHaveBeenCalledTimes(1);
        expect(calls).toHaveLength(0);
      });
    });

    describe("when text only mentions an image or the prompt names its own variable", () => {
      /** @scenario Text that only mentions an image is judged in TypeScript */
      it("judges text with an image link in it here", async () => {
        const { service, evaluate, calls } = buildService({
          trace: buildTrace({
            output: { value: "See https://cdn.example.com/chart.png for the totals." },
          }),
        });

        await service.execute(judgeRun);

        expect(calls).toHaveLength(1);
        expect(evaluate).not.toHaveBeenCalled();
      });

      /** @scenario Text that only mentions an image is judged in TypeScript */
      it("judges an image output here when the prompt reads another variable", async () => {
        const { service, evaluate, calls } = buildService();

        await service.execute({
          ...judgeRun,
          settings: { model: MODEL, prompt: "The first check said {{upstream_result}}" },
          variables: {
            output: "https://cdn.example.com/chart.png",
            upstream_result: "unresolved",
          },
        });

        expect(calls).toHaveLength(1);
        expect(evaluate).not.toHaveBeenCalled();
      });
    });

    describe("when the install has no NLP service configured", () => {
      const MISSING = {
        code: "evaluator_config_error",
        message: expect.stringContaining("NLP service (langwatch_nlp)"),
      };

      /** @scenario Without the NLP service an LLM judge stays on langevals */
      it.each<[string, string, EvaluatorEngine]>([
        ["pass/fail", "langevals/llm_boolean", PASS_FAIL],
        ["score", "langevals/llm_score", { kind: "llm_judge", resultType: "score" }],
        ["category", "langevals/llm_category", { kind: "llm_judge", resultType: "category" }],
      ])("hands a %s judge to langevals", async (_name, evaluatorType, engine) => {
        const { service, evaluate, calls } = buildService({ nlpServiceUrl: null });

        const result = await service.execute({
          ...judgeRun,
          evaluatorType,
          settings: { model: MODEL, prompt: "Judge {{output}}" },
          monitor: monitorWith(engine),
        });

        expect(evaluate).toHaveBeenCalledTimes(1);
        expect(calls).toHaveLength(0);
        expect(result).toMatchObject({ status: "processed", details: "langevals" });
      });

      /** @scenario Without the NLP service an LLM judge stays on langevals */
      it("hands over a trace that carries the agent's own system instructions", async () => {
        const span = {
          span_id: "agent",
          trace_id: "trace-1",
          type: "llm",
          timestamps: { started_at: 1, finished_at: 2 },
          params: { "gen_ai.system_instructions": "You are the support agent of ACME." },
        };
        const { service, evaluate } = buildService({
          nlpServiceUrl: null,
          trace: buildTrace({ spans: [span] as Trace["spans"] }),
        });

        await service.execute(judgeRun);

        expect(evaluate).toHaveBeenCalledTimes(1);
      });

      /** @scenario Without the NLP service a judge langevals cannot run fails naming the service */
      it("fails a judge whose prompt names a variable of its own", async () => {
        const { service, evaluate, calls } = buildService({ nlpServiceUrl: null });

        const run = service.execute({
          ...judgeRun,
          settings: { model: MODEL, prompt: "The first check said {{upstream_result}}" },
          variables: { output: "It ships tomorrow.", upstream_result: "unresolved" },
        });

        await expect(run).rejects.toMatchObject(MISSING);
        await expect(run).rejects.toThrow("{{upstream_result}}");
        expect(evaluate).not.toHaveBeenCalled();
        expect(calls).toHaveLength(0);
      });

      /** @scenario Without the NLP service a judge langevals cannot run fails naming the service */
      it("fails a judge whose query selects the agent's system prompt", async () => {
        const { service, evaluate } = buildService({ nlpServiceUrl: null });

        const run = service.execute({
          ...judgeRun,
          monitor: {
            ...monitorWith(PASS_FAIL),
            promptCache: { stableVariables: ["system_prompt"] },
          },
          variables: { output: "It ships tomorrow.", system_prompt: "You are the ACME agent." },
        });

        await expect(run).rejects.toThrow("{{system_prompt}}");
        expect(evaluate).not.toHaveBeenCalled();
      });
    });

    describe("when the trace's ingestion dropped a PII category", () => {
      /** @scenario The verdict goes through the shared result augmenter */
      it("records the result the augmenter returns for the dropped categories", async () => {
        const { service } = buildService({
          trace: buildTrace({
            privacy: { droppedCategories: ["EMAIL_ADDRESS"] },
          } as Partial<Trace>),
          augmentResult: (input) => {
            const { result, droppedCategories } = input as {
              result: Record<string, unknown>;
              droppedCategories: string[];
            };
            if (droppedCategories.length === 0) return result;
            return {
              ...result,
              passed: false,
              details: `Dropped: ${droppedCategories.join(", ")}`,
            };
          },
        });

        const result = await service.execute(judgeRun);

        expect(result).toMatchObject({
          status: "processed",
          passed: false,
          details: "Dropped: EMAIL_ADDRESS",
        });
      });
    });

    describe("when the trace has nothing to read", () => {
      /** @scenario A judge with nothing to read is skipped without a call */
      it("skips and calls no model", async () => {
        const { service, calls } = buildService({
          trace: buildTrace({ input: undefined, output: undefined }),
        });

        const result = await service.execute(judgeRun);

        expect(calls).toHaveLength(0);
        expect(result).toMatchObject({ status: "skipped", details: "No content to evaluate" });
      });
    });

    describe("when the judge call fails at the provider after its retries", () => {
      /** @scenario A provider failure records an error result, not an unknown failure */
      /** @scenario "The native judge's failed call names its cause, not only a reference" */
      it("records an error with a reference and keeps the provider's text out of it", async () => {
        const answer = async () => {
          throw new AiCallFailedError({
            featureKey: "evaluator.create_default",
            role: "DEFAULT",
            featureDisplayName: "New evaluator model",
            originalErrorMessage: "401 invalid key sk-live-1234",
          });
        };
        const { service } = buildService({ answer });

        const result = await service.execute(judgeRun);

        expect(result).toMatchObject({ status: "error" });
        expect(result.error).toMatch(
          /^OpenAI: The evaluator's model provider rejected its credentials\. .+ \(reference evaluation_\w+\)$/,
        );
        expect(evaluatorFailureOf(result.error).cause).toBe("evaluator_credential_invalid");
        expect(JSON.stringify(result)).not.toContain("sk-live-1234");
      });

      /** @scenario "A failed judge call is logged by its cause and its model" */
      it("logs the cause, the model and the reference, never the provider's sentence", async () => {
        logged.length = 0;
        const answer = async () => {
          throw new AiCallFailedError({
            featureKey: "evaluator.create_default",
            role: "DEFAULT",
            featureDisplayName: "New evaluator model",
            originalErrorMessage: "401 invalid key zq7marka",
          });
        };

        const result = await buildService({ answer }).service.execute(judgeRun);

        const line = logged.find(([, message]) => message === "The LLM judge's model call failed");
        const { cause, model, reference } = (line?.[0] ?? {}) as Record<string, string>;
        expect({ cause, model }).toEqual({ cause: "evaluator_credential_invalid", model: MODEL });
        expect(result.error).toContain(reference);
        expect(JSON.stringify(logged)).not.toContain("zq7marka");
      });

      it("keeps a generic line with its reference when the cause has no name", async () => {
        const answer = async () => {
          throw new AiCallFailedError({
            featureKey: "evaluator.create_default",
            role: "DEFAULT",
            featureDisplayName: "New evaluator model",
            originalErrorMessage: "something odd happened",
          });
        };
        const { service } = buildService({ answer });

        const result = await service.execute(judgeRun);

        expect(result.error).toMatch(
          /^OpenAI: The judge model call failed\. Run it again, or pick another model\. \(reference evaluation_\w+\)$/,
        );
      });
    });

    describe("when a judge with no model of its own fails", () => {
      /** @scenario "The native judge's failure names the provider and what to do" */
      it("names the provider of the model that ran", async () => {
        const failed = {
          featureKey: "evaluator.create_default",
          role: "DEFAULT",
          featureDisplayName: "New evaluator model",
          model: "anthropic/claude-haiku-5-5",
        } as const;
        const settings = { prompt: "Return false when the output is rude" };
        for (const refusal of [
          new AiCallFailedError({ ...failed, originalErrorMessage: "401 invalid key" }),
          new AiContentFilteredError(failed),
        ]) {
          const answer = async () => {
            throw refusal;
          };
          const { service } = buildService({ answer });

          const result = await service.execute({ ...judgeRun, settings });

          expect(result.error).toMatch(/^Anthropic: The evaluator's model provider /);
        }
      });
    });

    describe("when the provider's content filter refuses the judged content", () => {
      /** @scenario "The native judge's failure names the provider and what to do" */
      it("records an error naming the provider and the filter, on a queued run too", async () => {
        const answer = async () => {
          throw new AiContentFilteredError({
            featureKey: "evaluator.create_default",
            role: "DEFAULT",
            featureDisplayName: "New evaluator model",
          });
        };
        const { service } = buildService({ answer });

        const result = await service.execute({
          ...judgeRun,
          monitor: { ...monitorWith(PASS_FAIL), queued: true },
        });

        expect(result.error).toBe(
          "OpenAI: The evaluator's model provider refused the content with its content filter. Pick another model, or map a different field.",
        );
      });
    });

    describe("when the judge answers a label outside its categories", () => {
      /** @scenario A label outside the categories records which field the judge got wrong */
      it("records a no-verdict error naming the label field, not the judged content", async () => {
        const answer = async () => {
          throw new AiCallFailedError({
            featureKey: "evaluator.create_default",
            role: "DEFAULT",
            featureDisplayName: "New evaluator model",
            originalErrorMessage:
              'The judge model returned no verdict the tool schema accepts (label: Invalid option: expected one of "solved"|"unsolved")',
          });
        };
        const { service } = buildService({ answer });

        const result = await service.execute(judgeRun);

        expect(result).toMatchObject({ status: "error" });
        expect(evaluatorFailureOf(result.error).cause).toBe("evaluator_no_verdict");
        expect(result.error).toContain(
          'What the judge got wrong: label: Invalid option: expected one of "solved"|"unsolved".',
        );
        expect(result.error).toMatch(/\(reference evaluation_\w+\)$/);
      });
    });

    describe("when the judge answered at a cost and its verdict is not valid", () => {
      /** @scenario "A paid judge call without a valid verdict records its cost on the error" */
      it("records the cost of the call on the error, and none when nothing was paid", async () => {
        const failing = (costUsd?: number) => async () => {
          throw new AiCallFailedError({
            featureKey: "evaluator.create_default",
            role: "DEFAULT",
            featureDisplayName: "New evaluator model",
            originalErrorMessage: "The judge model answered without calling the verdict tool",
            retryable: false,
            ...(costUsd === undefined ? {} : { costUsd }),
          });
        };

        const paid = await buildService({ answer: failing(0.003) }).service.execute(judgeRun);
        const free = await buildService({ answer: failing(0) }).service.execute(judgeRun);
        const refused = await buildService({ answer: failing() }).service.execute(judgeRun);

        expect(paid).toMatchObject({ status: "error", cost: { currency: "USD", amount: 0.003 } });
        expect(free).toMatchObject({ status: "error", cost: { currency: "USD", amount: 0 } });
        expect(refused).toMatchObject({ status: "error" });
        expect(refused.cost).toBeUndefined();
      });
    });

    describe("when a queued run's judge account is out of credit", () => {
      /** @scenario "An out of credit judge is not retried" */
      it("records an out of credit error at once instead of handing it back to the queue", async () => {
        const answer = async () => {
          throw new AiCallFailedError({
            featureKey: "evaluator.create_default",
            role: "DEFAULT",
            featureDisplayName: "New evaluator model",
            originalErrorMessage:
              "You exceeded your current quota, please check your plan and billing details.",
            retryable: true,
          });
        };
        const { service } = buildService({ answer });
        const queuedRun = { ...judgeRun, monitor: { ...monitorWith(PASS_FAIL), queued: true } };

        const result = await service.execute(queuedRun);

        expect(result).toMatchObject({ status: "error" });
        expect(evaluatorFailureOf(result.error).cause).toBe("evaluator_out_of_credit");
      });
    });

    describe("when a queued run's judge provider cannot be reached", () => {
      const unreachable = (retryable: boolean) => async () => {
        throw new AiCallFailedError({
          featureKey: "evaluator.create_default",
          role: "DEFAULT",
          featureDisplayName: "New evaluator model",
          originalErrorMessage: "Cannot connect to API",
          retryable,
        });
      };
      const queuedRun = { ...judgeRun, monitor: { ...monitorWith(PASS_FAIL), queued: true } };

      /** @scenario A queued run hands a passing provider failure back to its queue */
      it("makes one call with no provider retries and throws a retryable evaluator error", async () => {
        const { service, calls } = buildService({ answer: unreachable(true) });

        await expect(service.execute(queuedRun)).rejects.toMatchObject({
          code: "evaluator_execution_error",
          retryable: true,
        });
        expect(calls).toHaveLength(1);
        expect(calls[0]?.maxRetries).toBe(0);
      });

      /** @scenario A queued run hands a passing provider failure back to its queue */
      it("still records an error for a refusal that answers the same every time", async () => {
        const { service } = buildService({ answer: unreachable(false) });

        const result = await service.execute(queuedRun);

        expect(result).toMatchObject({ status: "error" });
      });

      /** @scenario A queued run hands a passing provider failure back to its queue */
      it("leaves an unqueued run to the provider's own retries", async () => {
        const { service, calls } = buildService({ answer: unreachable(true) });

        const result = await service.execute(judgeRun);

        expect(result).toMatchObject({ status: "error" });
        expect(calls[0]?.maxRetries).toBeUndefined();
      });
    });

    describe("when no provider serves the evaluator's model", () => {
      /** @scenario A refusal the customer can fix is thrown to be reported as a skip */
      it("throws the model provider's refusal", async () => {
        const refusal = new ModelNotConfiguredError({
          featureKey: "evaluator.create_default",
          role: "DEFAULT",
          featureDisplayName: "New evaluator model",
          projectId: "proj-1",
        });
        const { service } = buildService({
          answer: async () => {
            throw refusal;
          },
        });

        await expect(service.execute(judgeRun)).rejects.toBe(refusal);
        expect(refusal.fault).toBe("customer");
        expect(refusal.retryable).toBe(false);
      });
    });
  });

  describe("given a project with release_online_evaluations_editor off", () => {
    /** @scenario The flag off keeps the LLM judge on langevals */
    it("answers on langevals and never calls judgeStructured", async () => {
      const { service, evaluate, calls } = buildService({ flag: async () => false });

      const result = await service.execute(judgeRun);

      expect(calls).toHaveLength(0);
      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ details: "langevals" });
    });
  });

  describe("given a project whose flag read fails", () => {
    /** @scenario A flag that cannot be read keeps the LLM judge on langevals */
    it("answers on langevals and the run is not held up", async () => {
      const { service, evaluate, calls } = buildService({
        flag: async () => {
          throw new Error("flag store down");
        },
      });

      const result = await service.execute(judgeRun);

      expect(calls).toHaveLength(0);
      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(result.status).toBe("processed");
    });
  });

  describe("given the request the judge hands the model provider", () => {
    const categoryRun = {
      ...judgeRun,
      evaluatorType: "langevals/llm_category",
      settings: {
        model: MODEL,
        prompt: "Did the agent solve it?",
        categories: [
          { name: "solved", description: "Solved" },
          { name: "unsolved", description: "Not solved" },
        ],
      },
      monitor: monitorWith({ kind: "llm_judge", resultType: "category" }),
    };
    const sentSchemaOf = (input: JudgeStructuredInput | undefined) => {
      const json = input ? (z.toJSONSchema(input.schema) as { properties?: unknown }) : {};
      return JSON.stringify(json.properties ?? null);
    };

    /** @scenario The judge's schema and deadline survive the model provider's call */
    it("names a boolean verdict and a deadline for a pass/fail judge", async () => {
      const { service, calls } = buildService();

      await service.execute(judgeRun);

      expect(sentSchemaOf(calls[0])).toMatch(/"result":\{[^}]*"type":"boolean"/);
      expect(calls[0]?.timeoutMs).toBeGreaterThan(0);
    });

    /** @scenario "The judge asks for a deterministic verdict" */
    it("asks every judge type for a deterministic verdict", async () => {
      const passFail = buildService();
      const score = buildService({ answer: async () => ({ reasoning: "Fine.", score: 0.5 }) });
      const category = buildService({
        answer: async () => ({ reasoning: "Done.", label: "solved" }),
      });

      await passFail.service.execute(judgeRun);
      await score.service.execute({
        ...judgeRun,
        evaluatorType: "langevals/llm_score",
        monitor: monitorWith({ kind: "llm_judge", resultType: "score" }),
      });
      await category.service.execute(categoryRun);

      for (const { calls } of [passFail, score, category]) {
        expect(calls[0]?.deterministic).toBe(true);
      }
    });

    it("names a number for a score judge", async () => {
      const { service, calls } = buildService({
        answer: async () => ({ reasoning: "Mostly right.", score: 0.8 }),
      });

      const result = await service.execute({
        ...judgeRun,
        evaluatorType: "langevals/llm_score",
        monitor: monitorWith({ kind: "llm_judge", resultType: "score" }),
      });

      expect(sentSchemaOf(calls[0])).toMatch(/"score":\{[^}]*"type":"number"/);
      expect(result).toMatchObject({ status: "processed", score: 0.8 });
    });

    /** @scenario "A score judge that answers its number as text still records the score" */
    it("records a score the model sent as numeric text", async () => {
      const { service, calls } = buildService({
        answer: async () => ({ reasoning: "Correct and direct.", score: "7" }),
      });

      const result = await service.execute({
        ...judgeRun,
        evaluatorType: "langevals/llm_score",
        monitor: monitorWith({ kind: "llm_judge", resultType: "score" }),
      });

      expect(sentSchemaOf(calls[0])).toMatch(/"score":\{[^}]*"type":"number"/);
      expect(result).toMatchObject({ status: "processed", score: 7 });
    });

    it("names the category labels as an enum, and records an error for a label outside it", async () => {
      const solved = buildService({
        answer: async () => ({ reasoning: "Done.", label: "solved" }),
      });
      const invented = buildService({
        answer: async () => ({ reasoning: "Unsure.", label: "maybe" }),
      });

      const answered = await solved.service.execute(categoryRun);
      const refused = await invented.service.execute(categoryRun);

      expect(sentSchemaOf(solved.calls[0])).toContain('"enum":["solved","unsolved"]');
      expect(answered).toMatchObject({ status: "processed", label: "solved" });
      expect(refused).toMatchObject({ status: "error" });
    });
  });
});

describe("Feature: An online evaluation's LLM judge reuses a cached prompt prefix", () => {
  describe("given a monitor whose output is stable and whose last hour earns an hour-long cache", () => {
    /** @scenario The judge call asks for prompt caching under the online evaluation's own key */
    it("asks under the project and monitor key for an hour, the stable block first and marked", async () => {
      const { service, calls } = buildService();
      const monitor = {
        ...monitorWith(PASS_FAIL),
        promptCache: { stableVariables: ["output"], ttl: "1h" as const },
      };

      await service.execute({ ...judgeRun, monitor });
      await service.execute({ ...judgeRun, monitor });

      const call = calls[1];
      expect(calls[0]?.promptCache).toEqual({ key: "proj-1:monitor-1" });
      expect(call?.promptCache).toEqual({ key: "proj-1:monitor-1", ttl: "1h" });
      const [turn] = call?.messages ?? [];
      const parts = turn?.role === "user" ? turn.content : [];
      expect(parts[0]).toMatchObject({ type: "text", cacheBreakpoint: true });
      expect(parts[0]?.type === "text" && parts[0].text).toContain("It ships tomorrow.");
      expect(parts[1]?.type === "text" && parts[1].text).not.toContain("It ships tomorrow.");
    });
  });

  describe("given a built-in judge whose statement selects the agent's system prompt", () => {
    /** @scenario A stable variable a built-in judge does not declare still reaches the stable block */
    it("sends the selected system prompt as the marked stable block", async () => {
      const { service, calls } = buildService();
      const monitor = {
        ...monitorWith(PASS_FAIL),
        promptCache: { stableVariables: ["system_prompt"], ttl: "5m" as const },
      };
      const variables = {
        input: "Where is my order?",
        output: "It ships tomorrow.",
        system_prompt: "You are the support agent of ACME.",
      };

      await service.execute({ ...judgeRun, monitor, variables });

      const [turn] = calls[0]?.messages ?? [];
      const parts = turn?.role === "user" ? turn.content : [];
      expect(parts[0]).toMatchObject({ type: "text", cacheBreakpoint: true });
      expect(parts[0]?.type === "text" && parts[0].text).toContain(
        "You are the support agent of ACME.",
      );
      expect(parts[1]?.type === "text" && parts[1].text).toContain("It ships tomorrow.");
    });
  });

  describe("given a trace whose agent span carries its system instructions", () => {
    const INSTRUCTIONS = "You are the support agent of ACME. Never promise refunds.";
    const agentSpan = {
      span_id: "span-1",
      trace_id: "trace-1",
      type: "llm",
      timestamps: { started_at: 1, finished_at: 2 },
      params: { "gen_ai.system_instructions": INSTRUCTIONS },
    };

    /** @scenario The trace's own system instructions join the stable context with no query change */
    it("sends them as the marked stable block though the query selects only input and output", async () => {
      const { service, calls } = buildService({
        trace: buildTrace({ spans: [agentSpan] as Trace["spans"] }),
      });
      const monitor = {
        ...monitorWith(PASS_FAIL),
        promptCache: { stableVariables: [], ttl: "1h" as const },
      };

      await service.execute({ ...judgeRun, monitor });
      await service.execute({ ...judgeRun, monitor });

      const [turn] = calls[1]?.messages ?? [];
      const parts = turn?.role === "user" ? turn.content : [];
      expect(parts[0]).toMatchObject({ type: "text", cacheBreakpoint: true });
      expect(parts[0]?.type === "text" && parts[0].text).toContain(
        `## system_instructions\n${INSTRUCTIONS}`,
      );
      expect(parts[1]?.type === "text" && parts[1].text).not.toContain(INSTRUCTIONS);
      expect(calls[1]?.promptCache).toEqual({ key: "proj-1:monitor-1", ttl: "1h" });
    });

    /** @scenario "A draft without variables gives the LLM judge the trace's system instructions" */
    it("sends Test it's judge the request an online run sends", async () => {
      const { service, calls } = buildService({
        trace: buildTrace({ spans: [agentSpan] as Trace["spans"] }),
      });
      const { monitor: _monitor, ...run } = judgeRun;

      await service.execute(judgeRun);
      const inputs = await service.readInputs(run);
      if (inputs.kind !== "built") throw new Error(inputs.details);
      const { kind: _kind, ...read } = inputs;
      await EvaluationVerdictRunService.create({ execution: service }).runDraft({
        projectId: run.projectId,
        evaluatorType: run.evaluatorType,
        settings: run.settings,
        engine: PASS_FAIL,
        ...read,
      });

      const [online, tested] = calls;
      expect(JSON.stringify(online?.messages)).toContain("Never promise refunds.");
      expect(tested?.messages).toEqual(online?.messages);
      expect(tested?.system).toEqual(online?.system);
    });

    /** @scenario "A re-score reads the trace's system instructions as an online run does" */
    it("judges a re-score here with the request an online run sends", async () => {
      const { service, calls, evaluate } = buildService({
        trace: buildTrace({ spans: [agentSpan] as Trace["spans"] }),
      });
      const { monitor: _monitor, ...run } = judgeRun;

      await service.execute(judgeRun);
      const rescored = await service.rescoreTrace({
        input: run,
        protections: { canSeeCosts: true, canSeeCapturedInput: true, canSeeCapturedOutput: true },
      });

      const [online, again] = calls;
      expect(JSON.stringify(again?.messages)).toContain("Never promise refunds.");
      expect(again?.messages).toEqual(online?.messages);
      expect(rescored).toMatchObject({ status: "processed", passed: true });
      expect(evaluate).not.toHaveBeenCalled();
    });

    /** @scenario A trace with only system instructions has nothing to evaluate */
    it("skips a trace with no input or output and calls no model", async () => {
      const { service, calls } = buildService({
        trace: buildTrace({
          input: undefined,
          output: undefined,
          spans: [agentSpan] as Trace["spans"],
        }),
      });
      const monitor = {
        ...monitorWith(PASS_FAIL),
        promptCache: { stableVariables: [], ttl: "1h" as const },
      };

      const result = await service.execute({ ...judgeRun, monitor });

      expect(calls).toHaveLength(0);
      expect(result).toMatchObject({ status: "skipped", details: "No content to evaluate" });
    });
  });

  describe("given a first call the provider refuses", () => {
    /** @scenario Trace system instructions that change on every trace get no cache marker */
    it("records nothing, so the next call with the same block still sends no marker", async () => {
      const stableBlocks = stableBlockMemory();
      const monitor = {
        ...monitorWith(PASS_FAIL),
        promptCache: { stableVariables: ["output"], ttl: "1h" as const },
      };
      const failing = buildService({
        stableBlocks,
        answer: async () => {
          throw new Error("unreachable");
        },
      });
      const { service, calls } = buildService({ stableBlocks });

      await failing.service.execute({ ...judgeRun, monitor }).catch(() => undefined);
      await service.execute({ ...judgeRun, monitor });
      await service.execute({ ...judgeRun, monitor });

      expect(calls.map((call) => call.promptCache)).toEqual([
        { key: "proj-1:monitor-1" },
        { key: "proj-1:monitor-1", ttl: "1h" },
      ]);
    });
  });

  describe("given traces whose system instructions change on every trace", () => {
    const spanWith = (instructions: string) => ({
      span_id: "span-1",
      trace_id: "trace-1",
      type: "llm",
      timestamps: { started_at: 1, finished_at: 2 },
      params: { "gen_ai.system_instructions": instructions },
    });

    /** @scenario Trace system instructions that change on every trace get no cache marker */
    it("sends them first but never asks for a cache lifetime", async () => {
      const stableBlocks = stableBlockMemory();
      const monitor = {
        ...monitorWith(PASS_FAIL),
        promptCache: { stableVariables: [], ttl: "5m" as const },
      };
      const runFor = async (instructions: string) => {
        const trace = buildTrace({ spans: [spanWith(instructions)] as Trace["spans"] });
        const { service, calls } = buildService({ trace, stableBlocks });
        await service.execute({ ...judgeRun, monitor });
        return calls[0]?.promptCache;
      };

      const caches = [
        await runFor("You help Ana. Today is Monday."),
        await runFor("You help Bo. Today is Tuesday."),
        await runFor("You help Cy. Today is Friday."),
      ];

      expect(caches).toEqual([
        { key: "proj-1:monitor-1" },
        { key: "proj-1:monitor-1" },
        { key: "proj-1:monitor-1" },
      ]);
    });
  });

  describe("given a monitor with nothing stable and too few runs for a cache marker", () => {
    /** @scenario The judge call asks for prompt caching under the online evaluation's own key */
    it("still sends its key, with no lifetime and one unmarked user part", async () => {
      const { service, calls } = buildService();

      await service.execute(judgeRun);

      expect(calls[0]?.promptCache).toEqual({ key: "proj-1:monitor-1" });
      const [turn] = calls[0]?.messages ?? [];
      const parts = turn?.role === "user" ? turn.content : [];
      expect(parts).toHaveLength(1);
      expect(parts[0]).not.toHaveProperty("cacheBreakpoint");
    });
  });
});
