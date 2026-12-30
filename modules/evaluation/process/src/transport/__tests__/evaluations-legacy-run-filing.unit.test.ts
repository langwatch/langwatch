/**
 * @vitest-environment node
 * Which id the evaluate door files a run under: a guardrail call on an online evaluation's slug
 * under the evaluation's id, an evaluate call under an id of its own, which the results never read.
 * @see modules/evaluation/specs/online-evaluation-results.feature
 */
import { bindMiddlewareContext, createRestRuntime } from "@langwatch/api/rest";
import type {
  EvaluationApi,
  ReportEvaluationCommandData,
  RunEvaluatorInput,
} from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import { lateEvaluateCallsOverMemory } from "../../__tests__/support/late-evaluate-calls.fixtures.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const PROJECT_ID = "project-1";

function doorOver(app: EvaluationApi) {
  const rest = createRestRuntime({
    authorization: restTestAuthorization(),
    identity: {
      authorize: () => ({ permitted: true }) as never,
      authenticate: () => ({
        actor: { type: "user", id: "user-1" },
        scope: { tier: "project", id: PROJECT_ID },
      }),
    },
  });
  const mounted = rest.mount(evaluationsLegacyRest.router(), {
    middlewareContext: [
      bindMiddlewareContext(guardrailCallCredential, () => ({ principal: null })),
    ],
    app: () => app,
    onError: (error, context) => context.json({ error: String(error) }, 500),
  });
  return (path: string, body: Record<string, unknown> = {}) =>
    mounted.fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: { input: "hi", output: "go away" }, ...body }),
      }),
    );
}

/** A project with one online evaluation, `rude-answers`, recording what each call reports. */
function appWithOnlineEvaluation() {
  const reported: Partial<ReportEvaluationCommandData>[] = [];
  const runs: RunEvaluatorInput[] = [];
  const app = createApiFixture<EvaluationApi>({
    ...lateEvaluateCallsOverMemory(),
    guardrailCallsFailClosed: async () => false,
    findModelForFeature: async () => null,
    listCustomEvaluators: async () => [],
    findMonitorBySlug: async () => ({
      id: "monitor_rude",
      name: "Rude answers",
      checkType: "langevals/llm_boolean",
      parameters: { prompt: "Return true when the output is rude" },
      enabled: true,
      evaluatorVersion: 1,
      verdictEngine: null,
    }),
    reportEvaluation: async (input) => {
      reported.push(input);
    },
    recordEvaluationCost: async () => ({ id: "cost-1" }),
    runEvaluator: async (input) => {
      runs.push(input);
      return { status: "processed", passed: true, score: 1, details: "fine" };
    },
  } as Partial<EvaluationApi>);
  return { app, reported, runs };
}

describe("the evaluate door on an online evaluation's slug", () => {
  describe("when it is called without as_guardrail", () => {
    /** @scenario "An evaluate call on an online evaluation's slug is not filed under its id" */
    it("files the run under an id derived from the evaluation's name, not its id", async () => {
      const { app, reported } = appWithOnlineEvaluation();

      const response = await doorOver(app)("/api/evaluations/rude-answers/evaluate");

      expect(response.status).toBe(200);
      expect(reported).toHaveLength(1);
      expect(reported[0]?.evaluatorId).toBe("customeval_rude_answers");
      expect(reported[0]?.isGuardrail).toBe(false);
    });

    /** @scenario "An evaluate call on an online evaluation's slug is not filed under its id" */
    it("files the run under the evaluator id the caller names", async () => {
      const { app, reported } = appWithOnlineEvaluation();

      await doorOver(app)("/api/evaluations/rude-answers/evaluate", {
        evaluator_id: "my-check",
      });

      expect(reported[0]?.evaluatorId).toBe("my-check");
    });
  });

  describe("when it is called as a guardrail", () => {
    /** @scenario "An evaluate call on an online evaluation's slug is not filed under its id" */
    it("still files the run under the evaluation's id", async () => {
      const { app, reported } = appWithOnlineEvaluation();

      const response = await doorOver(app)("/api/guardrails/rude-answers/evaluate");

      expect(response.status).toBe(200);
      expect(reported[0]?.evaluatorId).toBe("monitor_rude");
      expect(reported[0]?.isGuardrail).toBe(true);
    });
  });

  describe("when it is called as an evaluate call and as a guardrail call", () => {
    /** @scenario "A guardrail's call names the online evaluation it is made for" */
    it("charges only the guardrail call to the online evaluation", async () => {
      const { app, runs } = appWithOnlineEvaluation();
      const call = doorOver(app);

      await call("/api/guardrails/rude-answers/evaluate");
      await call("/api/evaluations/rude-answers/evaluate");

      expect(runs.map((run) => run.onlineEvaluation)).toEqual([
        { id: "monitor_rude", name: "Rude answers" },
        undefined,
      ]);
    });

    /** @scenario "The legacy evaluate route reports the evaluate origin on every call" */
    it("reports origin evaluate on each run", async () => {
      const { app, reported } = appWithOnlineEvaluation();
      const call = doorOver(app);

      await call("/api/evaluations/rude-answers/evaluate");
      await call("/api/evaluations/rude-answers/evaluate", { as_guardrail: true });
      await call("/api/guardrails/rude-answers/evaluate");

      expect(reported.map((run) => [run.isGuardrail, run.origin])).toEqual([
        [false, "evaluate"],
        [true, "evaluate"],
        [true, "evaluate"],
      ]);
    });
  });
});
