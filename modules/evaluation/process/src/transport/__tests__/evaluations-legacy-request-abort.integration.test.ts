/**
 * @vitest-environment node
 * An evaluate door whose request is aborted mid-run: a shutdown cut or a caller that left (#10190).
 */
import { canonicalErrorResponse, createRestRuntime } from "@langwatch/api/rest";
import type {
  EvaluationApi,
  ReportEvaluationCommandData,
  RunEvaluatorInput,
} from "@langwatch/evaluation-contract";
import { HandledError } from "@langwatch/handled-error";
import type * as observabilityModule from "@langwatch/observability";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { evaluationsLegacyRest } from "../evaluations-legacy.rest.ts";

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

/** How the fake evaluator answers once the request's signal aborts. */
type OnAbort = "throws" | "answers_with_an_error";

function evaluateDoor({ onAbort }: { onAbort: OnAbort }) {
  const reported: ReportEvaluationCommandData[] = [];
  const runs: RunEvaluatorInput[] = [];
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    identity: {
      authenticate: () => ({
        actor: { type: "user", id: "user-1" },
        scope: { tier: "project", id: PROJECT_ID },
      }),
    },
  });
  const app = runtime.mount(evaluationsLegacyRest.router(), {
    app: () =>
      createApiFixture<EvaluationApi>({
        findMonitorBySlug: async () => null,
        listCustomEvaluators: async () => [],
        findModelForFeature: async () => null,
        runEvaluator: (input) => {
          runs.push(input);
          return new Promise((resolve, reject) => {
            input.signal?.addEventListener("abort", () => {
              if (onAbort === "throws") reject(new Error("The operation was aborted"));
              else
                resolve({
                  status: "error",
                  error_type: "AbortError",
                  details: "aborted",
                  traceback: [],
                });
            });
          });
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
  const call = (path: string, signal: AbortSignal) =>
    app.fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: { output: "hi", expected_output: "hi" } }),
        signal,
      }),
    );

  return { call, reported, runs };
}

/** Starts the call, waits until the evaluator is running, then aborts the request. */
async function abortMidRun({
  onAbort,
  path = "/api/evaluations/langevals/exact_match/evaluate",
}: {
  onAbort: OnAbort;
  path?: string;
}) {
  const door = evaluateDoor({ onAbort });
  const controller = new AbortController();
  const pending = door.call(path, controller.signal);
  await vi.waitFor(() => expect(door.runs).toHaveLength(1));
  controller.abort(new Error("shutdown cut the response"));
  const response = await pending;

  return { ...door, response };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("given an evaluate door whose evaluator is still running", () => {
  describe("when the request is aborted", () => {
    /** @scenario A request cut by shutdown stops its evaluation without a closed-API error */
    it("hands the request's signal to the evaluator, so the abort reaches it", async () => {
      const { runs } = await abortMidRun({ onAbort: "throws" });

      expect(runs[0]?.signal?.aborted).toBe(true);
    });

    it.each<OnAbort>(["throws", "answers_with_an_error"])(
      "when the evaluator %s, logs a stopped warning and no error",
      async (onAbort) => {
        await abortMidRun({ onAbort });

        expect(loggerSpies.error).not.toHaveBeenCalled();
        expect(loggerSpies.warn).toHaveBeenCalledWith(
          expect.objectContaining({ projectId: PROJECT_ID, checkType: "langevals/exact_match" }),
          "evaluation stopped: its request was aborted before it finished",
        );
      },
    );

    it.each<OnAbort>(["throws", "answers_with_an_error"])(
      "when the evaluator %s, reports no verdict and answers retryable",
      async (onAbort) => {
        const { reported, response } = await abortMidRun({ onAbort });

        expect(reported).toHaveLength(0);
        expect(response.status).toBe(499);
        await expect(response.json()).resolves.toMatchObject({ retryable: true });
      },
    );

    it("does the same on the guardrail door", async () => {
      const { reported } = await abortMidRun({
        onAbort: "throws",
        path: "/api/guardrails/langevals%2Fexact_match/evaluate",
      });

      expect(reported).toHaveLength(0);
      expect(loggerSpies.error).not.toHaveBeenCalled();
    });
  });
});
