/**
 * @vitest-environment node
 * A guardrail called by monitor slug, over the real monitor and evaluator modules, across an
 * update of that monitor.
 * @see modules/evaluation/specs/evaluation-service.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import { HandledError } from "@langwatch/handled-error";
import { monitorsOverMemory } from "@langwatch/monitor-process/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import { lateEvaluateCallsOverMemory } from "../../__tests__/support/late-evaluate-calls.fixtures.ts";
import { EvaluationMonitorLookupService } from "../../features/monitors/services/evaluation-monitor-lookup.service.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const PROJECT_ID = "project-1";

async function guardrailOverMonitors() {
  const evaluators = evaluatorOverMemory({});
  const evaluator = await evaluators.create({
    id: "evaluator_exact",
    projectId: PROJECT_ID,
    name: "Exact match",
    type: "evaluator",
    config: { evaluatorType: "langevals/exact_match", settings: {} },
    caller: { type: "user", id: "user-1" },
  });
  const monitors = monitorsOverMemory({ evaluators, seed: [] });
  const monitor = await monitors.create({
    projectId: PROJECT_ID,
    name: "Exact match",
    checkType: "langevals/exact_match",
    preconditions: [],
    parameters: {},
    mappings: {},
    sample: 1,
    executionMode: "AS_GUARDRAIL",
    evaluatorId: evaluator.id,
  });

  const lookup = EvaluationMonitorLookupService.create({
    monitors,
    settingsRecovery: { isDisabled: async () => false },
  });
  const ran: string[] = [];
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
        findMonitorBySlug: (input) => lookup.findMonitorBySlug(input),
        listCustomEvaluators: async () => [],
        findModelForFeature: async () => null,
        runEvaluator: async ({ evaluatorType }) => {
          ran.push(evaluatorType);
          return { status: "processed", passed: true, score: 1 };
        },
        reportEvaluation: async () => {},
      }),
    onError: (error, context) =>
      HandledError.isHandled(error)
        ? canonicalErrorResponse(error, context)
        : context.json({ error: String(error) }, 500),
  });
  const call = () =>
    app.fetch(
      new Request(`http://api.test/api/guardrails/${monitor.slug}/evaluate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: { output: "hi", expected_output: "hi" } }),
      }),
    );
  const setEnabled = (enabled: boolean) =>
    monitors.patch({ id: monitor.id, projectId: PROJECT_ID, changes: { enabled } });

  return { call, ran, setEnabled };
}

describe("given a guardrail called by the slug its monitor was created with", () => {
  describe("when the monitor is switched off and on again", () => {
    /** @scenario "A guardrail call by monitor slug still runs after the monitor is switched off and on" */
    it("still runs the monitor's evaluator", async () => {
      const { call, ran, setEnabled } = await guardrailOverMonitors();
      expect((await call()).status).toBe(200);

      await setEnabled(false);
      await setEnabled(true);
      const response = await call();

      expect(response.status).toBe(200);
      expect(ran).toEqual(["langevals/exact_match", "langevals/exact_match"]);
    });
  });
});
