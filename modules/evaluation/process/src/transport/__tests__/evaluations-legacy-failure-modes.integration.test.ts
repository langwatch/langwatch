/**
 * @vitest-environment node
 * How the evaluate and guardrail doors answer a judge that fails, a bad input and a cut request.
 * @see ../../../../specs/evaluate-door-failure-modes.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import type {
  EvaluationApi,
  ReportEvaluationCommandData,
  RunEvaluatorInput,
} from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import type * as observabilityModule from "@langwatch/observability";
import { FeatureApiUnavailableError } from "@langwatch/process";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { lateEvaluateCallsOverMemory } from "../../__tests__/support/late-evaluate-calls.fixtures.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const logged = await vi.hoisted(async () => {
  const { createTestLogger } = await import("@langwatch/test-harness");
  return createTestLogger();
});
vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<typeof observabilityModule>()),
  createLogger: () => logged.logger,
}));

const ERROR_LEVEL = 50;
const errorLines = () => logged.lines.filter((line) => line.level >= ERROR_LEVEL);

const PROJECT_ID = "project-1";
const EVALUATE_PATH = "/api/evaluations/langevals/exact_match/evaluate";
const GUARDRAIL_PATH = "/api/guardrails/langevals%2Fexact_match/evaluate";
const REFUSED_KEY =
  "Error code: 401 - Incorrect API key provided: sk-proj-abcd************wxyz. You can find your API key at https://platform.openai.com/account/api-keys.";

type RunEvaluator = (input: RunEvaluatorInput) => Promise<SingleEvaluationResult>;

function evaluateDoor({ runEvaluator }: { runEvaluator: RunEvaluator }) {
  const reported: ReportEvaluationCommandData[] = [];
  const runs: RunEvaluatorInput[] = [];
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
        guardrailCallsFailClosed: async () => false,
        findMonitorBySlug: async () => null,
        listCustomEvaluators: async () => [],
        findModelForFeature: async () => null,
        runEvaluator: (input) => {
          runs.push(input);
          return runEvaluator(input);
        },
        reportEvaluation: async (data) => {
          reported.push(data);
        },
      }),
    onError: (error, context) =>
      HandledError.isHandled(error)
        ? canonicalErrorResponse(error, context)
        : context.json({ error: String(error) }, 500),
  });
  const call = ({
    path = EVALUATE_PATH,
    body = { data: { output: "hi", expected_output: "hi" } },
    signal,
  }: {
    path?: string;
    body?: unknown;
    signal?: AbortSignal;
  } = {}) =>
    app.fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      }),
    );

  return { call, reported, runs };
}

const errorResult = (details?: string): SingleEvaluationResult =>
  ({
    status: "error",
    error_type: "EvaluatorError",
    ...(details === undefined ? {} : { details }),
    traceback: [],
  }) as SingleEvaluationResult;

beforeEach(() => {
  logged.lines.length = 0;
});

describe("given a guardrail whose judge provider refuses its key", () => {
  /** @scenario "A guardrail whose judge key was refused answers without any part of the key" */
  it("answers passed with the credential kind and echoes nothing of the key", async () => {
    const door = evaluateDoor({ runEvaluator: async () => errorResult(REFUSED_KEY) });

    const response = await door.call({ path: GUARDRAIL_PATH });
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(text)).toMatchObject({
      status: "error",
      passed: true,
      kind: "evaluator_credential_invalid",
    });
    expect(text).not.toMatch(/sk-proj|abcd|wxyz/);
    expect(JSON.stringify(door.reported)).not.toMatch(/sk-proj|abcd|wxyz/);
  });
});

describe("given an evaluator that answers an error with no details", () => {
  /** @scenario "An evaluator error with no details reaches the caller" */
  it("answers 200 with the error and runs the evaluator once", async () => {
    const door = evaluateDoor({ runEvaluator: async () => errorResult() });

    const response = await door.call();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ status: "error" });
    expect(door.runs).toHaveLength(1);
  });
});

describe("given a judge that throws a provider refusal as a plain string", () => {
  /** @scenario "A provider refusal thrown as a plain string reaches the caller with its hint" */
  it("answers the refusal with its setup hint, not an internal error", async () => {
    const door = evaluateDoor({
      runEvaluator: () => Promise.reject("Provider vertex_ai is not configured"),
    });

    const response = await door.call();
    const body = (await response.json()) as { details?: string; hint?: string };

    expect(response.status).toBe(200);
    expect(body.details).not.toBe("Internal error");
    expect(body.details).toContain("vertex_ai");
    expect(body.hint).toContain("Model Providers");
  });
});

describe("given a project with no key for the judge's provider", () => {
  /** @scenario "A project with no key for the judge's provider gets a setup hint" */
  it("names the credential cause and points to the provider settings", async () => {
    const door = evaluateDoor({
      runEvaluator: async () => errorResult("API key not found for openai"),
    });

    const body = (await (await door.call()).json()) as { kind?: string; hint?: string };

    expect(body.kind).toBe("evaluator_credential_invalid");
    expect(body.hint).toContain("Model Providers");
  });
});

describe("given settings the evaluator's schema rejects", () => {
  /** @scenario "Settings the evaluator rejects are a client error" */
  it("answers 400 naming the setting and logs a warning, not an error", async () => {
    const door = evaluateDoor({ runEvaluator: async () => errorResult("unreachable") });

    const response = await door.call({
      body: {
        data: { output: "hi", expected_output: "hi" },
        settings: { case_sensitive: "not a boolean" },
      },
    });
    const body = (await response.json()) as { error?: string };

    expect(response.status).toBe(400);
    expect(body.error).toContain("case_sensitive");
    expect(door.runs).toHaveLength(0);
    expect(errorLines()).toEqual([]);
    expect(logged.lines.findLine("warn", "invalid settings")).toBeDefined();
  });
});

describe("given an evaluator still running when the request's signal aborts", () => {
  /** Starts the call, waits until the evaluator is running, then aborts the request. */
  async function abortMidRun({
    path = EVALUATE_PATH,
    onAbort,
  }: {
    path?: string;
    onAbort: "throws" | "answers_with_an_error" | "answers_with_a_verdict";
  }) {
    const door = evaluateDoor({
      runEvaluator: (input) =>
        new Promise((resolve, reject) => {
          input.signal?.addEventListener("abort", () => {
            if (onAbort === "throws") reject(new Error("The operation was aborted"));
            else if (onAbort === "answers_with_an_error") resolve(errorResult("aborted"));
            else resolve({ status: "processed", passed: true, score: 1 } as SingleEvaluationResult);
          });
        }),
    });
    const controller = new AbortController();
    const pending = door.call({ path, signal: controller.signal });
    await vi.waitFor(() => expect(door.runs).toHaveLength(1));
    controller.abort(new Error("shutdown cut the response"));
    const response = await pending;

    return { ...door, response };
  }

  describe.each(["throws", "answers_with_an_error"] as const)(
    "when the evaluator %s",
    (onAbort) => {
      /** @scenario "A request cut by shutdown stops its evaluation without a closed-API error" */
      it("records no verdict, answers a retryable 499 and logs no error", async () => {
        const { reported, response, runs } = await abortMidRun({ onAbort });

        expect(runs[0]?.signal?.aborted).toBe(true);
        expect(reported).toHaveLength(0);
        expect(response.status).toBe(499);
        await expect(response.json()).resolves.toMatchObject({
          kind: "evaluation_request_aborted",
          retryable: true,
        });
        expect(errorLines()).toEqual([]);
        const stopped = logged.lines.filter(
          (line) => typeof line.msg === "string" && line.msg.startsWith("evaluation stopped"),
        );
        expect(stopped).toHaveLength(1);
      });
    },
  );

  it("does the same on the guardrail door", async () => {
    const { reported, response } = await abortMidRun({ onAbort: "throws", path: GUARDRAIL_PATH });

    expect(reported).toHaveLength(0);
    expect(response.status).toBe(499);
    expect(errorLines()).toEqual([]);
  });

  describe("when the evaluator still answers a verdict", () => {
    /** @scenario "A verdict that arrives before the cut is still recorded" */
    it("records the verdict", async () => {
      const { reported } = await abortMidRun({ onAbort: "answers_with_a_verdict" });

      expect(reported).toHaveLength(1);
      expect(reported[0]).toMatchObject({ status: "processed", passed: true });
    });
  });
});

describe("given an evaluator whose peer API closed while the request was open", () => {
  /** @scenario "A judge that loses its process mid-run is a stopped request, not an evaluator error" */
  it("records no verdict, answers a retryable 499 and logs no error", async () => {
    const door = evaluateDoor({
      runEvaluator: () => Promise.reject(new FeatureApiUnavailableError("evaluator", "closed")),
    });

    const response = await door.call();

    expect(door.reported).toHaveLength(0);
    expect(response.status).toBe(499);
    await expect(response.json()).resolves.toMatchObject({ retryable: true });
    expect(errorLines()).toEqual([]);
  });
});
