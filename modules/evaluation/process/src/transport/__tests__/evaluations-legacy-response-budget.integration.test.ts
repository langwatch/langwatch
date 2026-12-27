/**
 * @vitest-environment node
 * How long a plain JSON evaluate call waits for its judge, and what happens to a judge that
 * finishes after the caller stopped waiting.
 * @see ../../../../specs/evaluate-door-failure-modes.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import type {
  EvaluationApi,
  EvaluationCostRecord,
  ReportEvaluationCommandData,
  RunEvaluatorInput,
} from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import type * as observabilityModule from "@langwatch/observability";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
const PROJECT_ID = "project-1";
const EVALUATE_PATH = "/api/evaluations/langevals/exact_match/evaluate";
const GUARDRAIL_PATH = "/api/guardrails/langevals%2Fexact_match/evaluate";
const PII_GUARDRAIL_PATH = "/api/guardrails/presidio/pii_detection/evaluate";
const PLAIN_JSON_WAIT_MS = 95_000;
const RESULT_PREFIX = "event: result\ndata: ";

const verdict = {
  status: "processed",
  passed: true,
  score: 1,
  cost: { amount: 0.02, currency: "USD" },
} as SingleEvaluationResult;

const timedOutResult = {
  status: "error",
  error_type: "EvaluatorError",
  details: "The judge timed out",
  traceback: [],
} as SingleEvaluationResult;

/** A door whose judge answers only when the test says so. */
function slowJudgeDoor({
  refusedReports = 0,
  holdFirstReport = false,
}: { refusedReports?: number; holdFirstReport?: boolean } = {}) {
  let refusalsLeft = refusedReports;
  let releaseFirstReport: ((error: Error) => void) | undefined;
  const reportAttempts: ReportEvaluationCommandData[] = [];
  const reported: ReportEvaluationCommandData[] = [];
  const costs: EvaluationCostRecord[] = [];
  const runs: RunEvaluatorInput[] = [];
  const pending: ((result: SingleEvaluationResult) => void)[] = [];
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
        guardrailCallsFailClosed: async () => false,
        findMonitorBySlug: async () => null,
        listCustomEvaluators: async () => [],
        findModelForFeature: async () => null,
        runEvaluator: (input) => {
          runs.push(input);
          return new Promise((resolve) => pending.push(resolve));
        },
        recordEvaluationCost: async (record) => {
          costs.push(record);
          return { id: record.id };
        },
        reportEvaluation: async (data) => {
          reportAttempts.push(data);
          if (holdFirstReport && reportAttempts.length === 1) {
            await new Promise<void>((_, reject) => {
              releaseFirstReport = reject;
            });
          }
          if (refusalsLeft > 0) {
            refusalsLeft -= 1;
            throw new Error("the event pipeline refused the verdict");
          }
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
    accept,
    extra = {},
  }: { path?: string; accept?: string; extra?: Record<string, unknown> } = {}) =>
    app.fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(accept ? { accept } : {}),
        },
        body: JSON.stringify({
          data: { output: "hi", expected_output: "hi" },
          trace_id: "trace-1",
          ...extra,
        }),
      }),
    );
  /** The judge call the door is waiting on answers. */
  const judgeAnswers = (result: SingleEvaluationResult) => {
    const resolve = pending.shift();
    if (!resolve) throw new Error("no judge call is waiting");
    resolve(result);
  };

  /** The held first publication fails now. */
  const failFirstReport = () => releaseFirstReport?.(new Error("the event pipeline refused it"));

  return { call, judgeAnswers, failFirstReport, reported, reportAttempts, costs, runs };
}

beforeEach(() => {
  logged.lines.length = 0;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("given a plain JSON evaluate call whose judge is still working", () => {
  describe.each([EVALUATE_PATH, GUARDRAIL_PATH])("when 95 seconds pass on %s", (path) => {
    /** @scenario "A plain JSON call whose judge outlasts the wait answers a named timeout" */
    it("answers 504 evaluation_response_timeout with how to get the grade", async () => {
      const door = slowJudgeDoor();
      const answered = door.call({ path });
      await vi.waitFor(() => expect(door.runs).toHaveLength(1));

      await vi.advanceTimersByTimeAsync(PLAIN_JSON_WAIT_MS);
      const response = await answered;
      const body = (await response.json()) as { code?: string; retryable?: boolean };

      expect(response.status).toBe(504);
      expect(body).toMatchObject({
        code: "evaluation_response_timeout",
        retryable: false,
        message: expect.any(String),
      });
      expect(door.reported).toHaveLength(0);
    });
  });

  describe.each([
    ["the guardrail door", { path: GUARDRAIL_PATH }],
    ["the evaluate door with as_guardrail", { extra: { as_guardrail: true } }],
    ["the PII guardrail door", { path: PII_GUARDRAIL_PATH }],
  ])("when 95 seconds pass on %s", (_door, request) => {
    /** @scenario "A guardrail call whose judge outlasts the plain JSON wait still answers passed" */
    it("answers the 504 with passed false, as any guardrail that ran out of time", async () => {
      const door = slowJudgeDoor();
      const answered = door.call(request);
      await vi.waitFor(() => expect(door.runs).toHaveLength(1));

      await vi.advanceTimersByTimeAsync(PLAIN_JSON_WAIT_MS);
      const response = await answered;

      expect(response.status).toBe(504);
      await expect(response.json()).resolves.toMatchObject({
        code: "evaluation_response_timeout",
        retryable: false,
        passed: false,
      });
    });
  });

  describe("when 95 seconds pass on a plain evaluate call", () => {
    /** @scenario "A plain evaluate call whose judge outlasts the wait carries no passed" */
    it("answers the 504 without passed", async () => {
      const door = slowJudgeDoor();
      const answered = door.call();
      await vi.waitFor(() => expect(door.runs).toHaveLength(1));

      await vi.advanceTimersByTimeAsync(PLAIN_JSON_WAIT_MS);
      const body = (await (await answered).json()) as Record<string, unknown>;

      expect(body.code).toBe("evaluation_response_timeout");
      expect(body).not.toHaveProperty("passed");
    });
  });

  describe("when a guardrail call and a plain call both run out of the wait", () => {
    /** @scenario "A guardrail call whose judge outlasts the plain JSON wait still answers passed" */
    it("answers the guardrail the same body as the plain call, plus passed", async () => {
      const bodyAfterTheWait = async (request: { path?: string }) => {
        const door = slowJudgeDoor();
        const answered = door.call(request);
        await vi.waitFor(() => expect(door.runs).toHaveLength(1));
        await vi.advanceTimersByTimeAsync(PLAIN_JSON_WAIT_MS);
        return (await (await answered).json()) as Record<string, unknown>;
      };

      const { passed, ...guardrail } = await bodyAfterTheWait({ path: GUARDRAIL_PATH });
      const plain = await bodyAfterTheWait({});

      expect(passed).toBe(false);
      expect(guardrail).toEqual(plain);
    });
  });

  describe("when the judge answers just before 95 seconds", () => {
    it("answers the verdict as before", async () => {
      const door = slowJudgeDoor();
      const answered = door.call();
      await vi.waitFor(() => expect(door.runs).toHaveLength(1));

      await vi.advanceTimersByTimeAsync(PLAIN_JSON_WAIT_MS - 1_000);
      door.judgeAnswers(verdict);
      const response = await answered;

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({ status: "processed", passed: true });
      expect(door.reported).toHaveLength(1);
    });
  });
});

describe("given a plain JSON evaluate call that answered 504 because its judge was slow", () => {
  async function afterTheWait({ refusedReports = 0 }: { refusedReports?: number } = {}) {
    const door = slowJudgeDoor({ refusedReports });
    const answered = door.call();
    await vi.waitFor(() => expect(door.runs).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(PLAIN_JSON_WAIT_MS);
    expect((await answered).status).toBe(504);

    return door;
  }

  describe("when the judge finishes later with a verdict and a cost", () => {
    /** @scenario "A judge that finishes after its plain JSON caller stopped waiting is recorded once" */
    it("records the verdict and its cost once, on the judge call the caller paid for", async () => {
      const door = await afterTheWait();

      door.judgeAnswers(verdict);
      await vi.waitFor(() => expect(door.reported).toHaveLength(1));

      expect(door.runs).toHaveLength(1);
      expect(door.runs[0]?.signal?.aborted).toBe(false);
      expect(door.costs).toHaveLength(1);
      expect(door.reported[0]).toMatchObject({
        status: "processed",
        passed: true,
        traceId: "trace-1",
        costId: door.costs[0]?.id,
      });
      expect(logged.lines.filter((line) => line.level >= ERROR_LEVEL)).toEqual([]);
    });
  });

  describe("when the pipeline refuses the late verdict at first", () => {
    /** @scenario "A judge that finishes after its plain JSON caller stopped waiting is recorded once" */
    it("publishes the same verdict again without calling the judge again", async () => {
      const door = await afterTheWait({ refusedReports: 2 });

      door.judgeAnswers(verdict);
      await vi.waitFor(() => expect(door.reportAttempts).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.waitFor(() => expect(door.reported).toHaveLength(1));

      expect(door.runs).toHaveLength(1);
      expect(door.costs).toHaveLength(1);
      expect(door.reportAttempts).toHaveLength(3);
      expect(new Set(door.reportAttempts.map((attempt) => attempt.evaluationId)).size).toBe(1);
    });
  });

  describe("when a publication started before the 504 fails after it", () => {
    /** @scenario "A judge that finishes after its plain JSON caller stopped waiting is recorded once" */
    it("publishes the same verdict again without calling the judge again", async () => {
      const door = slowJudgeDoor({ holdFirstReport: true });
      const answered = door.call();
      await vi.waitFor(() => expect(door.runs).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(PLAIN_JSON_WAIT_MS - 1_000);
      door.judgeAnswers(verdict);
      await vi.waitFor(() => expect(door.reportAttempts).toHaveLength(1));

      await vi.advanceTimersByTimeAsync(1_000);
      expect((await answered).status).toBe(504);
      door.failFirstReport();
      await vi.waitFor(() => expect(door.reportAttempts).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(door.reported).toHaveLength(1));

      expect(door.runs).toHaveLength(1);
      expect(door.reportAttempts).toHaveLength(2);
    });
  });

  describe("when the judge's late answer is a timeout", () => {
    /** @scenario "A judge that finishes after its plain JSON caller stopped waiting is recorded once" */
    it("records it without calling the judge again", async () => {
      const door = await afterTheWait();

      door.judgeAnswers(timedOutResult);
      await vi.waitFor(() => expect(door.reported).toHaveLength(1));

      expect(door.runs).toHaveLength(1);
      expect(door.reported[0]).toMatchObject({ status: "error" });
    });
  });
});

describe("given an evaluate call that sends Accept text/event-stream", () => {
  describe("when the judge answers after more than 95 seconds", () => {
    /** @scenario "An event stream caller still waits for a judge slower than the plain JSON limit" */
    it("carries the verdict in the one result event", async () => {
      const door = slowJudgeDoor();
      const response = await door.call({ accept: "text/event-stream" });
      await vi.waitFor(() => expect(door.runs).toHaveLength(1));

      await vi.advanceTimersByTimeAsync(PLAIN_JSON_WAIT_MS + 10_000);
      door.judgeAnswers(verdict);
      const text = await response.text();
      const event = text.slice(text.indexOf(RESULT_PREFIX) + RESULT_PREFIX.length).trim();

      expect(response.status).toBe(200);
      expect(JSON.parse(event)).toMatchObject({
        status: 200,
        body: { status: "processed", passed: true },
      });
      expect(door.reported).toHaveLength(1);
    });
  });
});
