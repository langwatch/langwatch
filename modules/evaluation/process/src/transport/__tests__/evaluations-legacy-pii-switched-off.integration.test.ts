/**
 * @vitest-environment node
 * A switched-off PII guardrail lets text through and never runs, called by its own slug or by its
 * evaluator's, over the real monitor and evaluator modules.
 * @see modules/evaluation/specs/pii-evaluator-on-model.feature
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
import { EvaluationSavedEvaluatorService } from "../../features/evaluators/services/evaluation-saved-evaluator.service.ts";
import { EvaluationMonitorLookupService } from "../../features/monitors/services/evaluation-monitor-lookup.service.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const PROJECT_ID = "project-1";
const PII_TYPE = "presidio/pii_detection";
const SWITCHED_OFF = { status: "skipped", passed: true };

async function piiGuardrail({
  failsClosed,
  evaluatorType = PII_TYPE,
}: {
  failsClosed: boolean;
  evaluatorType?: string;
}) {
  const evaluators = evaluatorOverMemory({});
  const evaluator = await evaluators.create({
    id: "evaluator_saved",
    projectId: PROJECT_ID,
    name: "Saved check",
    type: "evaluator",
    config: { evaluatorType, settings: {} },
    caller: { type: "user", id: "user-1" },
  });
  const monitors = monitorsOverMemory({ evaluators, seed: [], joined: [evaluator] });
  const guard = (input: {
    name: string;
    enabled: boolean;
    checkType?: string;
    executionMode?: "AS_GUARDRAIL" | "ON_MESSAGE";
  }) =>
    monitors.create({
      checkType: evaluatorType,
      executionMode: "AS_GUARDRAIL",
      ...input,
      projectId: PROJECT_ID,
      preconditions: [],
      parameters: {},
      mappings: {},
      sample: 1,
      evaluatorId: evaluator.id,
    });
  const lookup = EvaluationMonitorLookupService.create({
    monitors,
    settingsRecovery: { isDisabled: async () => false },
  });
  const savedEvaluators = EvaluationSavedEvaluatorService.create(evaluators);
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
        guardrailCallsFailClosed: async () => failsClosed,
        findMonitorBySlug: (input) => lookup.findMonitorBySlug(input),
        isPiiGuardrailSwitchedOff: (input) => lookup.isPiiGuardrailSwitchedOff(input),
        resolveSavedEvaluator: (input) => savedEvaluators.resolveForExecution(input),
        listCustomEvaluators: async () => [],
        findModelForFeature: async () => null,
        runEvaluator: async (input) => {
          ran.push(input.evaluatorType);
          return { status: "processed", passed: false, score: 1 };
        },
        reportEvaluation: async () => {},
      }),
    onError: (error, context) =>
      HandledError.isHandled(error)
        ? canonicalErrorResponse(error, context)
        : context.json({ error: String(error) }, 500),
  });
  const call = async (slug: string, input = "My name is Jane Doe") => {
    const response = await app.fetch(
      new Request(`http://api.test/api/guardrails/${encodeURIComponent(slug)}/evaluate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: { input } }),
      }),
    );
    return (await response.json()) as Record<string, unknown>;
  };

  const isSwitchedOff = () =>
    lookup.isPiiGuardrailSwitchedOff({ projectId: PROJECT_ID, evaluatorId: evaluator.id });

  return { call, guard, ran, isSwitchedOff, byEvaluator: `evaluators/${evaluator.id}` };
}

describe.each([
  { flag: "on", failsClosed: true },
  { flag: "off", failsClosed: false },
])("given a PII guardrail with the editor flag $flag", ({ failsClosed }) => {
  /** @scenario "A switched-off PII guardrail lets text through" */
  it("passes any text, empty included, and runs nothing once it is off", async () => {
    const { call, guard, ran, byEvaluator } = await piiGuardrail({ failsClosed });
    const guardrail = await guard({ name: "Personal data", enabled: false });
    await guard({ name: "Online evaluation", enabled: true, executionMode: "ON_MESSAGE" });

    for (const slug of [guardrail.slug, byEvaluator]) {
      expect(await call(slug)).toMatchObject(SWITCHED_OFF);
      expect(await call(slug, "")).toMatchObject(SWITCHED_OFF);
    }
    expect(ran).toEqual([]);
  });

  /** @scenario "A PII evaluator with a guardrail still on runs" */
  it("runs while one of its guardrails is on, or it has none", async () => {
    const { call, guard, ran, byEvaluator } = await piiGuardrail({ failsClosed });

    expect(await call(byEvaluator)).toMatchObject({ passed: false });
    await guard({ name: "Off", enabled: false });
    await guard({ name: "On", enabled: true });
    expect(await call(byEvaluator)).toMatchObject({ passed: false });

    expect(ran).toEqual([PII_TYPE, PII_TYPE]);
  });

  /** @scenario "Another evaluator called by its slug ignores its switched-off guardrails" */
  it("still runs an evaluator that is not PII detection", async () => {
    const evaluatorType = "langwatch/api_keys_and_secrets_detection";
    const { call, guard, ran, byEvaluator } = await piiGuardrail({ failsClosed, evaluatorType });
    await guard({ name: "Secrets", enabled: false });

    await call(byEvaluator);

    expect(ran).toEqual([evaluatorType]);
  });
});

describe("given a switched-off guardrail whose evaluator changed since", () => {
  /** @scenario "A switched-off guardrail is judged by the evaluator it runs now" */
  it.each([
    { now: "langevals/llm_boolean", stored: PII_TYPE, letsThrough: false },
    { now: PII_TYPE, stored: "langevals/llm_boolean", letsThrough: true },
  ])("answers $letsThrough for $now stored as $stored", async ({ now, stored, letsThrough }) => {
    const { guard, isSwitchedOff } = await piiGuardrail({ failsClosed: true, evaluatorType: now });
    await guard({ name: "Changed", enabled: false, checkType: stored });

    expect(await isSwitchedOff()).toBe(letsThrough);
  });
});
