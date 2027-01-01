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
const CORRECTED: EvaluatorEngine = {
  ...PASS_FAIL,
  examples: [
    {
      annotationId: "annotation-1",
      variables: { output: "Try looking harder." },
      expected: { passed: false },
      note: "It mocks the customer",
    },
  ],
};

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
  modelCheck = async () => {},
}: {
  flag?: () => Promise<boolean>;
  answer?: () => Promise<unknown>;
  trace?: Trace;
  augmentResult?: (input: { result: unknown }) => unknown;
  stableBlocks?: MonitorErrorRateService;
  modelCheck?: ModelProviderApi["assertEvaluatorModelEnabled"];
} = {}) {
  const { judgeStructured, calls } = judgeStructuredAnswering(answer);
  const decide = vi.fn(async () => ({
    outcome: "refused" as const,
    code: "instant_eval_hosted_disabled" as const,
    message: "refused for this test",
  }));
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
    comparisons: { run: async () => ({ status: "processed", details: "compared" }) },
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
      judge: decide,
      routedSearchCall: async () => ({ outcome: "unrouted" }),
    },
    projectModels: { findModelToCall: async () => null },
    decisionModels: {
      resolveDecisionModel: async () => ({ kind: "langwatch" }),
      listDecisionModelsForProject: async () => [],
    },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
      isLangWatchJudgeOn: async () => false,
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
      flags: createApiFixture<FeatureFlagApi>({ isEnabled }),
      projects,
      evaluators,
      stableBlocks,
    }),
  });
  return { service, evaluate, calls, augment, decide };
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

      /** @scenario An LLM judge engine runs in TypeScript */
      it("asks judgeStructured with the evaluator's model and never calls langevals", async () => {
        const { service, evaluate, calls } = buildService();

        const result = await service.execute(judgeRun);

        expect(evaluate).not.toHaveBeenCalled();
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

    describe("when the run's saved version names no engine", () => {
      /** @scenario A judge saved with no engine runs as the judge its settings name */
      it("asks judgeStructured with the model its settings name", async () => {
        const { service, evaluate, calls } = buildService();

        await service.execute({ ...judgeRun, monitor: monitorWith(null) });

        expect(calls).toMatchObject([{ model: judgeRun.settings.model }]);
        expect(evaluate).not.toHaveBeenCalled();
      });
    });

    describe("when a judge on a decision model runs", () => {
      /** @scenario A judge on a decision model and a specialised check do not run as an LLM judge */
      it("asks the decision model and never judgeStructured", async () => {
        const { service, evaluate, calls, decide } = buildService();

        await service.execute({
          ...judgeRun,
          settings: { ...judgeRun.settings, model: "langwatch/instant-preview" },
          monitor: monitorWith({ kind: "decision", resultType: "pass_fail" }),
        });

        expect(calls).toHaveLength(0);
        expect(decide).toHaveBeenCalledTimes(1);
        expect(evaluate).not.toHaveBeenCalled();
      });
    });

    describe("when a specialised check runs", () => {
      /** @scenario A judge on a decision model and a specialised check do not run as an LLM judge */
      it("never asks judgeStructured", async () => {
        const { service, evaluate, calls } = buildService();

        const result = await service.execute({
          ...judgeRun,
          evaluatorType: "langevals/select_best_compare",
          monitor: monitorWith({
            kind: "specialised",
            evaluatorType: "langevals/select_best_compare",
          }),
        });

        expect(result).toMatchObject({ details: "compared" });
        expect(calls).toHaveLength(0);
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
            providerStatus: 401,
          });
        };

        const result = await buildService({ answer }).service.execute(judgeRun);

        const line = logged.find(([, message]) => message === "The LLM judge's model call failed");
        const { cause, model, reference } = (line?.[0] ?? {}) as Record<string, string>;
        expect({ cause, model }).toEqual({ cause: "evaluator_credential_invalid", model: MODEL });
        expect(line?.[0]).toMatchObject({ providerStatus: 401 });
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

    describe("when the server has no NLP service", () => {
      const answer = async () => {
        throw new AiCallFailedError({
          featureKey: "evaluator.create_default",
          role: "DEFAULT",
          featureDisplayName: "New evaluator model",
          originalErrorMessage:
            "Failed after 3 attempts. Last error: Cannot connect to API: getaddrinfo ENOTFOUND acme-langwatch-nlp",
          retryable: true,
        });
      };

      /** @scenario "An LLM judge on a server with no NLP service says so" */
      it("records an error that names the service, not a model provider", async () => {
        const { service, evaluate } = buildService({ answer });

        const result = await service.execute(judgeRun);

        expect(result.error).toMatch(/^The NLP service is needed for LLM judges, /);
        expect(result.reason).toBe("evaluator_cannot_run");
        expect(evaluate).not.toHaveBeenCalled();
      });

      /** @scenario "An LLM judge on a server with no NLP service says so" */
      it("hands a queued run back with the same text", async () => {
        const { service } = buildService({ answer });
        const monitor = { ...monitorWith(PASS_FAIL), queued: true };

        await expect(service.execute({ ...judgeRun, monitor })).rejects.toMatchObject({
          retryable: true,
          message: expect.stringContaining("NLP service"),
        });
      });
    });

    describe("when the server does not allow the model provider's host", () => {
      /** @scenario "An LLM judge whose model host the server does not allow says who can allow it" */
      it("records an error that sends the member to the administrator", async () => {
        const answer = async () => {
          throw new AiCallFailedError({
            featureKey: "evaluator.create_default",
            role: "DEFAULT",
            featureDisplayName: "New evaluator model",
            originalErrorMessage:
              "This server does not allow the model provider's address. Ask the server's administrator to allow it.",
            retryable: false,
          });
        };
        const { service } = buildService({ answer });

        const result = await service.execute(judgeRun);

        expect(result.reason).toBe("evaluator_cannot_run");
        expect(result.error).toMatch(
          /^This LangWatch server does not allow the address .* administrator to allow it\./,
        );
        expect(result.error).not.toContain("ALLOWED_PROXY_HOSTS");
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

    describe("when the Azure address answers 404", () => {
      /** @scenario "A judge whose Azure address answers 404 says what to check" */
      it("names the endpoint, the deployment name and the API version", async () => {
        const answer = async () => {
          throw new AiCallFailedError({
            featureKey: "evaluator.create_default",
            role: "DEFAULT",
            featureDisplayName: "New evaluator model",
            model: "azure/gpt-6-luna",
            originalErrorMessage: "Resource not found",
          });
        };
        const { service } = buildService({ answer });

        const result = await service.execute({
          ...judgeRun,
          settings: { ...judgeRun.settings, model: "azure/gpt-6-luna" },
        });

        expect(result.error).toMatch(
          /^Azure OpenAI: Nothing was found at the address .+ endpoint, the deployment name and the API version/,
        );
        expect(result.error).not.toContain("://");
        expect(evaluatorFailureOf(result.error).cause).toBe("evaluator_address_not_found");
      });
    });

    describe("when the provider is saved with an address and no API key", () => {
      /** @scenario "A judge whose provider has no API key saved says to add one" */
      it("says the API key is missing, not that it was rejected", async () => {
        const answer = async () => {
          throw new AiCallFailedError({
            featureKey: "evaluator.create_default",
            role: "DEFAULT",
            featureDisplayName: "New evaluator model",
            model: "azure/gpt-6-luna",
            originalErrorMessage:
              "This model provider has no API key saved, so the request never reached the provider. Add the API key in your model provider settings.",
          });
        };
        const { service } = buildService({ answer });

        const result = await service.execute({
          ...judgeRun,
          settings: { ...judgeRun.settings, model: "azure/gpt-6-luna" },
        });

        expect(result.error).toMatch(
          /^Azure OpenAI: The evaluator's model provider has no API key saved\. Add the API key in Settings > Model Providers\./,
        );
        expect(evaluatorFailureOf(result.error).cause).toBe("evaluator_credential_invalid");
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

    describe("when the organization's own credits or budget stop a queued judge", () => {
      /** @scenario "A judge stopped by the organization's own credits or budget blames no provider" */
      it.each([
        [
          "This organization's prepaid credits are used up; buy more on Plan & billing to continue.",
          "evaluator_credits_used_up",
          "no prepaid credits left for LangWatch models",
        ],
        [
          "The project spending limit (per month) for this request has been reached. Contact your LangWatch admin to raise it.",
          "evaluator_gateway_budget_reached",
          "An AI Gateway budget",
        ],
      ])("records %j at once and names no provider", async (message, cause, words) => {
        const answer = async () => {
          throw new AiCallFailedError({
            featureKey: "evaluator.create_default",
            role: "DEFAULT",
            featureDisplayName: "New evaluator model",
            originalErrorMessage: message,
            retryable: true,
          });
        };
        const { service } = buildService({ answer });

        const result = await service.execute({
          ...judgeRun,
          monitor: { ...monitorWith(PASS_FAIL), queued: true },
        });

        expect(result).toMatchObject({ status: "error" });
        expect(evaluatorFailureOf(result.error).cause).toBe(cause);
        expect(result.error).toContain(words);
        expect(result.error).not.toMatch(/^[^:]{2,40}: /);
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

  describe("given a judge written as messages", () => {
    const mappings = {
      mapping: {
        output: { source: "output" },
        expected_output: { source: "metadata", key: "expected_output" },
      },
      expansions: [],
    } as never;
    const messages = [
      { role: "system", content: "Compare the two answers." },
      { role: "user", content: "{{output}} or {{expected_output}}?" },
    ];
    const settings = { model: MODEL, prompt: "Compare the two answers.", messages };

    /** @scenario A judge written as messages reads the fields its messages name */
    it("reads the mapped expected output its messages name, with the flag off", async () => {
      const { service, evaluate, calls } = buildService({
        flag: async () => false,
        trace: buildTrace({ metadata: { expected_output: "It left today." } }),
      });

      await service.execute({ ...judgeRun, settings, mappings });

      expect(evaluate).not.toHaveBeenCalled();
      expect(JSON.stringify(calls[0]?.messages)).toContain("It ships tomorrow. or It left today.?");
    });

    /** @scenario A judge written as messages reads the fields its messages name */
    it("asks about a trace without the expected output, sent empty", async () => {
      const { service, calls } = buildService({ trace: buildTrace({ metadata: {} }) });

      await service.execute({ ...judgeRun, settings, mappings });

      expect(JSON.stringify(calls[0]?.messages)).toContain("It ships tomorrow. or ?");
    });
  });

  describe("given a model the project did not enable", () => {
    /** @scenario A judge model the project did not enable is refused online too */
    it.each([true, false])(
      "refuses an online run with the flag %s and asks no model",
      async (flag) => {
        const checked: unknown[] = [];
        const { service, calls, evaluate } = buildService({
          flag: async () => flag,
          modelCheck: async (input) => {
            checked.push(input);
            throw new Error("model not enabled");
          },
        });
        const settings = { model: MODEL, prompt: "Return false when {{output}} is rude" };

        await expect(service.execute({ ...judgeRun, settings })).rejects.toThrow(
          "model not enabled",
        );
        expect(checked).toEqual([{ projectId: "proj-1", model: MODEL }]);
        expect(calls).toEqual([]);
        expect(evaluate).not.toHaveBeenCalled();
      },
    );
  });

  describe("given a project with release_online_evaluations_editor off, or an unreadable flag", () => {
    /** @scenario The editor flag does not decide where an LLM judge runs */
    it.each([
      ["off", async () => false],
      [
        "unreadable",
        async () => {
          throw new Error("flag store down");
        },
      ],
    ])("asks judgeStructured with the flag %s", async (_name, flag) => {
      const { service, evaluate, calls } = buildService({ flag });
      const corrected = { ...judgeRun, monitor: monitorWith(CORRECTED) };

      expect((await service.execute(corrected)).status).toBe("processed");
      expect(calls).toHaveLength(1);
      expect(JSON.stringify(calls[0]?.messages)).toContain("It mocks the customer");
      expect(evaluate).not.toHaveBeenCalled();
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
