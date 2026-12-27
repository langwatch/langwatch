/**
 * @vitest-environment node
 * The evaluate door hands the run the judge engine its saved evaluator or monitor resolved, so
 * the evaluator's failing answers decide `passed` there as they do online (ADR-238).
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import { bindMiddlewareContext, createRestRuntime } from "@langwatch/api/rest";
import type { EvaluationApi, RunEvaluatorInput } from "@langwatch/evaluation-contract";
import type { EvaluatorEngine } from "@langwatch/evaluator-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import { lateEvaluateCallsOverMemory } from "../../__tests__/support/late-evaluate-calls.fixtures.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const PROJECT_ID = "project-1";
const FAILS_ON_TRUE: EvaluatorEngine = {
  kind: "llm_judge",
  resultType: "pass_fail",
  failOn: ["true"],
};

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
  return (path: string, extra: Record<string, unknown> = {}) =>
    mounted.fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: { input: "hi", output: "go away" }, ...extra }),
      }),
    );
}

function appRecordingRuns(overrides: Partial<EvaluationApi>) {
  const runs: RunEvaluatorInput[] = [];
  const app = createApiFixture<EvaluationApi>({
    ...lateEvaluateCallsOverMemory(),
    guardrailCallsFailClosed: async () => false,
    findModelForFeature: async () => null,
    listCustomEvaluators: async () => [],
    reportEvaluation: async () => undefined,
    recordEvaluationCost: async () => ({ id: "cost-1" }),
    runEvaluator: async (input) => {
      runs.push(input);
      return { status: "processed", passed: false, score: 0, label: "true", details: "rude" };
    },
    ...overrides,
  } as Partial<EvaluationApi>);
  return { app, runs };
}

describe("Feature: An online evaluation's LLM judge runs in TypeScript", () => {
  describe("given a saved LLM judge evaluator whose failOn is true", () => {
    /** @scenario The evaluate API and guardrails read the judge's failing answers too */
    it("runs it with the evaluator's judge engine", async () => {
      const { app, runs } = appRecordingRuns({
        resolveSavedEvaluator: async () => ({
          checkType: "langevals/llm_boolean",
          settings: { prompt: "Return true when the output is rude" },
          name: "Rude",
          evaluatorId: "evaluator_rude",
          evaluatorVersion: 1,
          verdictEngine: FAILS_ON_TRUE,
        }),
      });

      const response = await doorOver(app)("/api/evaluations/evaluators/rude/evaluate");

      expect(response.status).toBe(200);
      expect(runs[0]?.verdictEngine).toEqual(FAILS_ON_TRUE);
      expect(await response.json()).toMatchObject({ passed: false });
    });
  });

  describe("given a saved workflow evaluator", () => {
    /** @scenario "The evaluate API and guardrails name the saved evaluator they run" */
    it("names the evaluator to the run", async () => {
      const { app, runs } = appRecordingRuns({
        listCustomEvaluators: async () =>
          [
            { id: "workflow_1", name: "Judge", versions: [{ dsl: { edges: [], nodes: [] } }] },
          ] as never,
        resolveSavedEvaluator: async () => ({
          checkType: "custom/workflow_1",
          settings: {},
          name: "Judge",
          evaluatorId: "evaluator_judge",
          evaluatorVersion: 1,
          verdictEngine: null,
        }),
      });

      const response = await doorOver(app)("/api/evaluations/evaluators/judge/evaluate");

      expect(response.status).toBe(200);
      expect(runs[0]).toMatchObject({ evaluatorId: "evaluator_judge", evaluatorVersion: 1 });
    });
  });

  describe("given a monitor on a saved workflow evaluator", () => {
    const monitor = {
      id: "monitor-1",
      name: "Judge",
      checkType: "custom/workflow_1",
      parameters: {},
      enabled: true,
      evaluatorId: "evaluator_judge",
      evaluatorVersion: 1,
    };
    const publishedAsksNothing = async () =>
      [{ id: "workflow_1", name: "Judge", versions: [{ dsl: { edges: [], nodes: [] } }] }] as never;

    /** @scenario "The evaluate API and guardrails name the saved evaluator they run" */
    it("names the monitor's evaluator to the run", async () => {
      const { app, runs } = appRecordingRuns({
        findMonitorBySlug: async () => monitor,
        listCustomEvaluators: publishedAsksNothing,
        resolveSavedEvaluator: async () => ({ requiredFields: ["input"] }) as never,
      });

      const response = await doorOver(app)("/api/evaluations/judge-monitor/evaluate");

      expect(response.status).toBe(200);
      expect(runs[0]).toMatchObject({ evaluatorId: "evaluator_judge", evaluatorVersion: 1 });
    });

    /** @scenario "The evaluate API checks a workflow monitor's input against the version it runs" */
    it("refuses a call missing a field the version it runs asks for", async () => {
      const addressed: string[] = [];
      const { app, runs } = appRecordingRuns({
        findMonitorBySlug: async () => monitor,
        listCustomEvaluators: publishedAsksNothing,
        resolveSavedEvaluator: async ({ idOrSlug }) => {
          addressed.push(idOrSlug);
          return { requiredFields: ["context"] } as never;
        },
      });

      const response = await doorOver(app)("/api/evaluations/judge-monitor/evaluate");

      expect(response.status).toBe(400);
      expect(JSON.stringify(await response.json())).toContain("context");
      expect(addressed).toEqual(["evaluator_judge:1"]);
      expect(runs).toEqual([]);
    });
  });

  describe("given a monitor on an LLM judge evaluator whose failOn is true", () => {
    /** @scenario The evaluate API and guardrails read the judge's failing answers too */
    it("runs it with the monitor's judge engine", async () => {
      const { app, runs } = appRecordingRuns({
        findMonitorBySlug: async () => ({
          id: "monitor-1",
          name: "Rude",
          checkType: "langevals/llm_boolean",
          parameters: { prompt: "Return true when the output is rude" },
          enabled: true,
          evaluatorVersion: 1,
          verdictEngine: FAILS_ON_TRUE,
        }),
      });

      const response = await doorOver(app)("/api/evaluations/rude-monitor/evaluate");

      expect(response.status).toBe(200);
      expect(runs[0]?.verdictEngine).toEqual(FAILS_ON_TRUE);
    });
  });
});

describe("Feature: A guardrail run is marked for the judge", () => {
  const monitor = {
    id: "monitor-1",
    name: "Rude",
    checkType: "langevals/llm_boolean",
    parameters: { prompt: "Return true when the output is rude" },
    enabled: true,
    evaluatorVersion: 1,
  };

  describe("given a guardrail evaluate call", () => {
    /** @scenario "A guardrail sends the route of the same check run directly, marked as a guardrail" */
    it("hands the run the guardrail mark", async () => {
      const { app, runs } = appRecordingRuns({ findMonitorBySlug: async () => monitor });

      const response = await doorOver(app)("/api/guardrails/rude-monitor/evaluate");

      expect(response.status).toBe(200);
      expect(runs[0]?.isGuardrail).toBe(true);
    });

    /** @scenario "A guardrail sends the route of the same check run directly, marked as a guardrail" */
    it("hands the run the mark when as_guardrail is set on the evaluate path", async () => {
      const { app, runs } = appRecordingRuns({ findMonitorBySlug: async () => monitor });

      await doorOver(app)("/api/evaluations/rude-monitor/evaluate", { as_guardrail: true });

      expect(runs[0]?.isGuardrail).toBe(true);
    });
  });

  describe("given a plain evaluate call", () => {
    /** @scenario "A guardrail sends the route of the same check run directly, marked as a guardrail" */
    it("hands the run no guardrail mark", async () => {
      const { app, runs } = appRecordingRuns({ findMonitorBySlug: async () => monitor });

      await doorOver(app)("/api/evaluations/rude-monitor/evaluate");

      expect(runs[0]).not.toHaveProperty("isGuardrail");
    });
  });
});
