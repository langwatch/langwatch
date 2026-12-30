/**
 * @vitest-environment node
 * The evaluator version a guardrail called by monitor slug records on its reported result.
 * @see modules/evaluation/specs/evaluator-version-on-run.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import type { EvaluationApi, ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import { HandledError } from "@langwatch/handled-error";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import { lateEvaluateCallsOverMemory } from "../../__tests__/support/late-evaluate-calls.fixtures.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const PROJECT_ID = "project-1";

function guardrailDoor({ evaluatorVersion }: { evaluatorVersion: number | null }) {
  const reported: ReportEvaluationCommandData[] = [];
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
        findMonitorBySlug: async () => ({
          id: "monitor-1",
          name: "Exact match",
          checkType: "langevals/exact_match",
          parameters: {},
          enabled: true,
          evaluatorVersion,
        }),
        resolveSavedEvaluator: async () => ({
          checkType: "langevals/exact_match",
          settings: {},
          name: "Saved judge",
          evaluatorId: "evaluator-1",
          evaluatorVersion: 2,
        }),
        listCustomEvaluators: async () => [],
        findModelForFeature: async () => null,
        runEvaluator: async () => ({ status: "processed", passed: true, score: 1 }),
        reportEvaluation: async (data) => {
          reported.push(data);
        },
      }),
    onError: (error, context) =>
      HandledError.isHandled(error)
        ? canonicalErrorResponse(error, context)
        : context.json({ error: String(error) }, 500),
  });
  const call = (path = "/api/guardrails/exact-match/evaluate", extra = {}) =>
    app.fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: { output: "hi", expected_output: "hi" }, ...extra }),
      }),
    );
  return { call, reported };
}

describe("given a guardrail called by the slug of a monitor at evaluator version 4", () => {
  describe("when the guardrail runs", () => {
    /** @scenario A guardrail called by monitor slug records the evaluator version it ran */
    it("reports the run with evaluator version 4", async () => {
      const { call, reported } = guardrailDoor({ evaluatorVersion: 4 });

      const response = await call();

      expect(response.status).toBe(200);
      expect(reported).toHaveLength(1);
      expect(reported[0]).toMatchObject({
        evaluatorId: "monitor-1",
        evaluatorType: "langevals/exact_match",
        isGuardrail: true,
        evaluatorVersion: 4,
      });
    });
  });
});

describe("given a guardrail called by the slug of a monitor with no evaluator version", () => {
  describe("when the guardrail runs", () => {
    it("reports the run with no evaluator version", async () => {
      const { call, reported } = guardrailDoor({ evaluatorVersion: null });

      await call();

      expect(reported[0]?.evaluatorVersion).toBeNull();
    });
  });
});

describe("given a saved evaluator whose address resolves to version 2", () => {
  describe("when the evaluate door runs it as a guardrail", () => {
    /** @scenario A saved evaluator called through the evaluate door records the version it ran */
    it("reports the run with evaluator version 2", async () => {
      const { call, reported } = guardrailDoor({ evaluatorVersion: null });

      const response = await call("/api/evaluations/evaluators/judge:production/evaluate", {
        as_guardrail: true,
      });

      expect(response.status).toBe(200);
      expect(reported[0]).toMatchObject({
        evaluatorId: "evaluator-1",
        isGuardrail: true,
        evaluatorVersion: 2,
      });
    });
  });
});
