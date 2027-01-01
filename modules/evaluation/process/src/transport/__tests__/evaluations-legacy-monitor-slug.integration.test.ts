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
import { monitorWithEvaluatorSchema } from "@langwatch/monitor-contract";
import { monitorsOverMemory } from "@langwatch/monitor-process/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import { lateEvaluateCallsOverMemory } from "../../__tests__/support/late-evaluate-calls.fixtures.ts";
import { EvaluationMonitorLookupService } from "../../features/monitors/services/evaluation-monitor-lookup.service.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const PROJECT_ID = "project-1";

type Ran = Parameters<EvaluationApi["runEvaluator"]>[0];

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

  const { callBySlug, ran } = guardrailCallsOver(monitors);
  const setEnabled = (enabled: boolean) =>
    monitors.patch({ id: monitor.id, projectId: PROJECT_ID, changes: { enabled } });

  return { call: () => callBySlug(monitor.slug), ran, setEnabled };
}

/** The guardrails API over these monitors, with what each call hands its run. */
function guardrailCallsOver(monitors: ReturnType<typeof monitorsOverMemory>) {
  const lookup = EvaluationMonitorLookupService.create({
    monitors,
    settingsRecovery: { isDisabled: async () => false },
  });
  const ran: Ran[] = [];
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
        runEvaluator: async (run) => {
          ran.push(run);
          return { status: "processed", passed: true, score: 1 };
        },
        reportEvaluation: async () => {},
      }),
    onError: (error, context) =>
      HandledError.isHandled(error)
        ? canonicalErrorResponse(error, context)
        : context.json({ error: String(error) }, 500),
  });
  const callBySlug = (slug: string) =>
    app.fetch(
      new Request(`http://api.test/api/guardrails/${slug}/evaluate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: { output: "hi", expected_output: "hi" } }),
      }),
    );

  return { callBySlug, ran };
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
      expect(ran.map(({ evaluatorType }) => evaluatorType)).toEqual([
        "langevals/exact_match",
        "langevals/exact_match",
      ]);
    });
  });
});

describe("given a PII guardrail with no saved evaluator, called by its slug", () => {
  /** @scenario "A guardrail called by its slug is dated by its online evaluation" */
  it("hands its run when it was made", async () => {
    const createdAt = new Date("2026-05-01T00:00:00.000Z");
    const guardrail = monitorWithEvaluatorSchema.parse({
      id: "monitor_pii",
      projectId: PROJECT_ID,
      experimentId: null,
      evaluatorId: null,
      checkType: "presidio/pii_detection",
      name: "Personal data",
      slug: "personal-data",
      evaluator: null,
      executionMode: "AS_GUARDRAIL",
      enabled: true,
      preconditions: [],
      parameters: {},
      mappings: { mapping: {}, expansions: [] },
      sample: 1,
      level: "trace",
      threadIdleTimeout: null,
      createdAt,
      updatedAt: createdAt,
    });
    const { callBySlug, ran } = guardrailCallsOver(
      monitorsOverMemory({ evaluators: evaluatorOverMemory({}), seed: [guardrail] }),
    );

    expect((await callBySlug("personal-data")).status).toBe(200);

    expect(ran).toEqual([
      expect.objectContaining({
        evaluatorType: "presidio/pii_detection",
        piiDatedAt: createdAt.getTime(),
      }),
    ]);
  });
});
