/**
 * @vitest-environment node
 * What the evaluate doors answer when the evaluator could not run: a named kind, a setup hint,
 * and the evaluator's message with no key text in it.
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import {
  EvaluatorExecutionError,
  type EvaluationApi,
  WORKFLOW_CANNOT_RUN_TEXT,
} from "@langwatch/evaluation-contract";
import {
  EXACT_CHECK_ENGINE_UNAVAILABLE,
  EXACT_CHECK_UNAVAILABLE_TEXTS,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import type * as observabilityModule from "@langwatch/observability";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { lateEvaluateCallsOverMemory } from "../../__tests__/support/late-evaluate-calls.fixtures.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const loggerSpies = vi.hoisted(() => ({
  warn: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));
vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<typeof observabilityModule>()),
  createLogger: () => loggerSpies,
}));

const PROJECT_ID = "project-1";
const KEY_REJECTED =
  "Error code: 401 - Incorrect API key provided: sk-proj-abcd************wxyz. You can find your API key at https://platform.openai.com/account/api-keys.";
const KEY_FRAGMENT = /sk-|abcd\*|\*wxyz/;

function mountWith({
  runEvaluator,
  reportEvaluation = vi.fn(() => Promise.resolve()),
  recordEvaluationCost = () => Promise.resolve({ id: "cost-1" }),
  isFailingClosed = false,
  checkType = GUARDRAIL_MONITOR.checkType,
}: {
  runEvaluator: EvaluationApi["runEvaluator"];
  reportEvaluation?: EvaluationApi["reportEvaluation"];
  recordEvaluationCost?: EvaluationApi["recordEvaluationCost"];
  /** Whether the project has release_online_evaluations_editor on. */
  isFailingClosed?: boolean;
  /** What the guardrail runs. */
  checkType?: string;
}) {
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    identity: {
      authorize: () => ({ permitted: true }) as never,
      authenticate: () => ({
        actor: { type: "user", id: "user-1" },
        scope: { tier: "project", id: PROJECT_ID },
      }),
    },
  });
  const app = runtime.mount(evaluationsLegacyRest.router(), {
    middlewareContext: [
      bindMiddlewareContext(guardrailCallCredential, () => ({ principal: null })),
    ],
    app: () =>
      createApiFixture<EvaluationApi>({
        ...lateEvaluateCallsOverMemory(),
        guardrailCallsFailClosed: async () => isFailingClosed,
        findMonitorBySlug: ({ slug }) =>
          Promise.resolve(slug === GUARDRAIL_SLUG ? { ...GUARDRAIL_MONITOR, checkType } : null),
        listCustomEvaluators: () => Promise.resolve([]),
        findModelForFeature: () => Promise.resolve(null),
        runEvaluator,
        reportEvaluation,
        recordEvaluationCost,
      }),
    onError: (error, context) =>
      HandledError.isHandled(error)
        ? canonicalErrorResponse(error, context)
        : context.json({ error: String(error) }, 500),
  });

  return (path: string, body: unknown) =>
    app.fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
}

const GUARDRAIL_SLUG = "judge-guardrail";
const GUARDRAIL_MONITOR = {
  id: "monitor-1",
  name: "Judge guardrail",
  checkType: "langevals/valid_format",
  parameters: {},
  enabled: true,
  evaluatorVersion: null,
};
const EVALUATE_BODY = { data: { input: "hi", output: "hello" }, settings: {} };

beforeEach(() => {
  loggerSpies.error.mockClear();
  loggerSpies.warn.mockClear();
});

describe("given an evaluator whose judge provider rejects its key", () => {
  const rejected: SingleEvaluationResult = {
    status: "error",
    error_type: "AuthenticationError",
    details: KEY_REJECTED,
    traceback: [],
  };

  describe("when it is called as a guardrail", () => {
    /** @scenario "A guardrail call whose judge key is rejected names the failure and echoes no key" */
    it("answers the named failure with a setup hint, no key text, and passed true", async () => {
      const reportEvaluation = vi.fn(() => Promise.resolve());
      const send = mountWith({ runEvaluator: () => Promise.resolve(rejected), reportEvaluation });

      const response = await send(`/api/guardrails/${GUARDRAIL_SLUG}/evaluate`, EVALUATE_BODY);

      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body).toMatchObject({
        status: "error",
        error_type: "EVALUATOR_ERROR",
        kind: "evaluator_credential_invalid",
        passed: true,
      });
      expect(String(body.hint)).toContain("Model Providers");
      expect(JSON.stringify(body)).not.toMatch(KEY_FRAGMENT);
      expect(JSON.stringify(reportEvaluation.mock.calls)).not.toMatch(KEY_FRAGMENT);
      expect(JSON.stringify(reportEvaluation.mock.calls)).toContain("Model Providers");
    });
  });

  describe("when the evaluator throws the provider's error instead of answering one", () => {
    /** @scenario "A guardrail call whose judge key is rejected names the failure and echoes no key" */
    it("answers the same named failure with no key text", async () => {
      const send = mountWith({ runEvaluator: () => Promise.reject(new Error(KEY_REJECTED)) });

      const response = await send(
        "/api/evaluations/langevals/valid_format/evaluate",
        EVALUATE_BODY,
      );

      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ status: "error", kind: "evaluator_credential_invalid" });
      expect(JSON.stringify(body)).not.toMatch(KEY_FRAGMENT);
      expect(loggerSpies.error).not.toHaveBeenCalled();
    });
  });

  describe("when LangWatch's own evaluator service answers a server error", () => {
    /** @scenario "A guardrail call whose judge key is rejected names the failure and echoes no key" */
    it("logs the failure at error, since it is ours to fix", async () => {
      const send = mountWith({
        runEvaluator: () =>
          Promise.reject(new EvaluatorExecutionError("500 Internal Server Error")),
      });

      const response = await send(
        "/api/evaluations/langevals/valid_format/evaluate",
        EVALUATE_BODY,
      );

      expect(response.status).toBe(200);
      expect(loggerSpies.error).toHaveBeenCalled();
      expect(loggerSpies.warn).not.toHaveBeenCalled();
    });

    /** @scenario "An evaluate API run whose evaluator fails logs the evaluator and the upstream status" */
    it("logs the evaluator, its engine, the upstream status and the error type", async () => {
      const send = mountWith({
        runEvaluator: () =>
          Promise.reject(
            new EvaluatorExecutionError("500 Internal Server Error", {
              meta: { evaluatorType: "langevals/valid_format", httpStatus: 500 },
            }),
          ),
      });

      await send("/api/evaluations/langevals/valid_format/evaluate", EVALUATE_BODY);

      const line = loggerSpies.error.mock.calls.find(
        (call) => call[1] === "error running evaluation",
      );
      expect(line?.[0]).toMatchObject({
        projectId: PROJECT_ID,
        evaluatorType: "langevals/valid_format",
        engine: "langevals",
        code: "evaluator_execution_error",
        errorType: "EvaluatorExecutionError",
        upstreamStatus: 500,
      });
    });
  });
});

describe("given a code evaluator that raises an error naming order 401", () => {
  /** @scenario "A customer's own error message never decides its cause" */
  it("answers and files the code's own message under evaluator_error", async () => {
    const reportEvaluation = vi.fn(() => Promise.resolve());
    const send = mountWith({
      runEvaluator: () =>
        Promise.resolve({
          status: "error",
          error_type: "CODE_EVALUATOR_ERROR",
          details: "ValueError: order 401 has no items",
          traceback: [],
        }),
      reportEvaluation,
    });

    const response = await send(`/api/guardrails/${GUARDRAIL_SLUG}/evaluate`, EVALUATE_BODY);

    expect(await response.json()).toMatchObject({
      kind: "evaluator_error",
      details: "ValueError: order 401 has no items",
    });
    expect(reportEvaluation).toHaveBeenCalledWith(
      expect.objectContaining({
        error: "ValueError: order 401 has no items",
        reason: "evaluator_error",
      }),
    );
  });
});

describe("given an exact check this server cannot run", () => {
  const texts = Object.values(EXACT_CHECK_UNAVAILABLE_TEXTS);

  /** @scenario "A guardrail call whose check cannot run on this server does not pass" */
  it.each(texts.flatMap((details) => [false, true].map((isOn) => [isOn, details] as const)))(
    "answers passed false, with the flag on: %s, and says: %s",
    async (isFailingClosed, details) => {
      const reportEvaluation = vi.fn(() => Promise.resolve());
      const runEvaluator = () =>
        Promise.resolve({
          status: "error" as const,
          error_type: EXACT_CHECK_ENGINE_UNAVAILABLE,
          details,
          traceback: [],
        });
      const send = mountWith({ runEvaluator, reportEvaluation, isFailingClosed });

      const response = await send(`/api/guardrails/${GUARDRAIL_SLUG}/evaluate`, EVALUATE_BODY);

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        status: "error",
        kind: "evaluator_error",
        hint: details,
        passed: false,
      });
      expect(reportEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({ error: details, reason: "evaluator_cannot_run" }),
      );
    },
  );
});

describe("given a code evaluator or a workflow as a guardrail, on a flag that is off", () => {
  const answerTo = async (error: { error_type: string; details: string; reason?: string }) => {
    const send = mountWith({
      runEvaluator: () => Promise.resolve({ status: "error", traceback: [], ...error }),
    });
    const response = await send(`/api/guardrails/${GUARDRAIL_SLUG}/evaluate`, EVALUATE_BODY);
    return response.json();
  };
  const noEngine = EXACT_CHECK_UNAVAILABLE_TEXTS.engine_not_configured;

  /** @scenario "A guardrail on a code evaluator or a workflow that cannot run blocks" */
  it.each([
    { error_type: EXACT_CHECK_ENGINE_UNAVAILABLE, details: noEngine },
    {
      error_type: "WORKFLOW_ERROR",
      details: WORKFLOW_CANNOT_RUN_TEXT,
      reason: "evaluator_cannot_run",
    },
  ])("answers passed false where the server cannot run it: $error_type", async (error) => {
    expect(await answerTo(error)).toMatchObject({
      kind: "evaluator_error",
      passed: false,
      hint: error.details,
    });
  });

  /** @scenario "A guardrail whose model address the server refuses blocks" */
  it("answers passed false where the server refuses the judge's model address", async () => {
    const refusedAddress =
      "This server does not allow the model provider's address. Ask the server's administrator to allow it.";

    const runEvaluator = vi.fn<EvaluationApi["runEvaluator"]>(() =>
      Promise.resolve({
        status: "error",
        error_type: "EvaluatorError",
        details: refusedAddress,
        traceback: [],
      }),
    );
    const send = mountWith({ runEvaluator, checkType: "langevals/llm_boolean" });

    const response = await send(`/api/guardrails/${GUARDRAIL_SLUG}/evaluate`, EVALUATE_BODY);

    expect(runEvaluator).toHaveBeenCalledWith(
      expect.objectContaining({ evaluatorType: "langevals/llm_boolean" }),
    );
    expect(await response.json()).toMatchObject({
      status: "error",
      kind: "evaluator_error",
      passed: false,
      hint: expect.stringMatching(/does not allow the address .* Check the address first/),
    });
  });

  /** @scenario "A guardrail on a code evaluator or a workflow that cannot run blocks" */
  it.each([
    { error_type: "CODE_EVALUATOR_ERROR", details: "ValueError: order has no items" },
    { error_type: "WORKFLOW_ERROR", details: "Workflow execution failed" },
  ])("keeps passed true where it ran and failed: $error_type", async (error) => {
    expect(await answerTo(error)).toMatchObject({ status: "error", passed: true });
  });
});

describe("given a comparison whose second check failed after the first was paid", () => {
  /** @scenario "A comparison over the API that failed halfway still records what it paid" */
  it("answers the error and records the cost of the first", async () => {
    const recordEvaluationCost = vi.fn(() => Promise.resolve({ id: "cost-1" }));
    const error = new EvaluatorExecutionError("The judge model could not be reached");
    error.spentUsd = 0.002;
    const send = mountWith({ runEvaluator: () => Promise.reject(error), recordEvaluationCost });

    const response = await send("/api/evaluations/langevals/valid_format/evaluate", EVALUATE_BODY);

    const body = await response.json();
    expect(body).toMatchObject({ status: "error" });
    expect(body).not.toHaveProperty("cost");
    expect(recordEvaluationCost).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ amount: 0.002, currency: "USD" }),
    );
  });
});

describe("given an evaluation whose cost cannot be recorded", () => {
  /** @scenario "A cost that cannot be recorded is the platform's failure, not the provider's" */
  it("answers a generic error with no provider hint and logs the cause at error", async () => {
    const send = mountWith({
      runEvaluator: () =>
        Promise.resolve({
          status: "processed",
          score: 1,
          passed: true,
          cost: { currency: "USD", amount: 0.01 },
        } as SingleEvaluationResult),
      recordEvaluationCost: () => Promise.reject(new Error("permission denied for table cost")),
    });

    const response = await send("/api/evaluations/langevals/valid_format/evaluate", EVALUATE_BODY);

    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ status: "error", kind: "evaluator_error" });
    expect(loggerSpies.error).toHaveBeenCalled();
  });
});

describe("given an evaluator that answers an error with no details", () => {
  /** @scenario "An evaluator error with no details still answers its error result" */
  it("answers 200 with the error result after one run", async () => {
    const runEvaluator = vi.fn(() =>
      Promise.resolve({ status: "error", error_type: "ValueError" } as SingleEvaluationResult),
    );
    const send = mountWith({ runEvaluator });

    const response = await send("/api/evaluations/langevals/valid_format/evaluate", EVALUATE_BODY);

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ status: "error", kind: "evaluator_error" });
    expect(typeof body.details).toBe("string");
    expect(runEvaluator).toHaveBeenCalledTimes(1);
  });
});

describe("given an evaluator that throws something other than an Error", () => {
  /** @scenario "An evaluator that throws a plain object answers its message, not Internal error" */
  it("answers the thrown object's message", async () => {
    const send = mountWith({
      runEvaluator: () =>
        Promise.reject({ message: "Vertex AI credentials not found for this project" }),
    });

    const response = await send("/api/evaluations/langevals/valid_format/evaluate", EVALUATE_BODY);

    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ status: "error", kind: "evaluator_credential_invalid" });
    expect(body.details).toContain("Vertex AI credentials not found");
  });
});

describe("given an evaluate call whose settings the evaluator refuses", () => {
  /** @scenario "Settings the evaluator refuses answer 400 and log a warning, not an error" */
  it("answers 400 naming the settings and logs at warn", async () => {
    const runEvaluator = vi.fn();
    const send = mountWith({ runEvaluator });

    const response = await send("/api/evaluations/langevals/valid_format/evaluate", {
      data: { input: "hi", output: "hello" },
      settings: { format: 42 },
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as { error?: string };
    expect(body.error).toContain("Invalid settings");
    expect(loggerSpies.warn).toHaveBeenCalled();
    expect(loggerSpies.error).not.toHaveBeenCalled();
    expect(runEvaluator).not.toHaveBeenCalled();
  });
});
