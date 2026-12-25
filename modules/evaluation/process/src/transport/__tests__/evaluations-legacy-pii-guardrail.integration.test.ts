/**
 * @vitest-environment node
 * A PII guardrail that could not check its text never answers passed (ADR-213 v4).
 * @see ../../../../specs/pii-evaluator-on-model.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import { PiiModelPlanRequiredError } from "@langwatch/data-privacy-contract";
import type { EvaluationApi, RunEvaluatorInput } from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import {
  piiEvaluationErrorOf,
  piiEvaluationSkippedOf,
} from "../../rules/pii-evaluation-on-model.rules.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const PROJECT_ID = "project-1";
const PII_GUARDRAIL_PATH = "/api/guardrails/presidio%2Fpii_detection/evaluate";
const EXACT_MATCH_GUARDRAIL_PATH = "/api/guardrails/langevals%2Fexact_match/evaluate";

type RunEvaluator = (input: RunEvaluatorInput) => Promise<SingleEvaluationResult>;

function guardrailDoor({
  runEvaluator,
  failsClosed = false,
}: {
  runEvaluator: RunEvaluator;
  failsClosed?: boolean;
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
        guardrailCallsFailClosed: async () => failsClosed,
        findMonitorBySlug: async () => null,
        listCustomEvaluators: async () => [],
        findModelForFeature: async () => null,
        runEvaluator,
        reportEvaluation: async () => undefined,
      }),
    onError: (error, context) =>
      HandledError.isHandled(error)
        ? canonicalErrorResponse(error, context)
        : context.json({ error: String(error) }, 500),
  });
  return ({ path, data }: { path: string; data: Record<string, unknown> }) =>
    app.fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data }),
      }),
    );
}

const PII_TEXT = { input: "My name is Jane Doe and my email is jane@example.com" };

describe("given a PII guardrail on a deployment without the PII model", () => {
  /** @scenario "A PII guardrail on a deployment without the model does not pass" */
  it("answers the error with passed false and says the model is not configured", async () => {
    const call = guardrailDoor({
      runEvaluator: async () => piiEvaluationErrorOf("not_configured"),
    });

    const response = await call({ path: PII_GUARDRAIL_PATH, data: PII_TEXT });

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ status: "error", passed: false });
    expect(String(body.details)).toContain("no PII model configured");
  });
});

describe("given a PII guardrail for an organization without the plan", () => {
  /** @scenario "A PII guardrail refused for its plan does not pass" */
  it("answers the error with passed false and names the licence", async () => {
    const call = guardrailDoor({
      runEvaluator: async () => {
        throw new PiiModelPlanRequiredError({ selfHosted: true });
      },
    });

    const response = await call({ path: PII_GUARDRAIL_PATH, data: PII_TEXT });

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ status: "error", passed: false });
    expect(String(body.details)).toContain("Enterprise licence");
  });
});

describe("given a PII guardrail for an organization whose PII checks have no payer", () => {
  /** @scenario "A PII guardrail with no payer is skipped and passes" */
  it("answers skipped with passed true and says where to accept the price", async () => {
    const call = guardrailDoor({
      runEvaluator: async () => piiEvaluationSkippedOf("price_not_accepted"),
    });

    const response = await call({ path: PII_GUARDRAIL_PATH, data: PII_TEXT });

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ status: "skipped", passed: true });
    expect(String(body.details)).toContain("Settings, Data privacy");
  });

  /** @scenario "A PII guardrail with no payer does not pass where guardrails pass only what they judged" */
  it("answers passed false with a code and the same reason under ADR-282", async () => {
    const call = guardrailDoor({
      runEvaluator: async () => piiEvaluationSkippedOf("price_not_accepted"),
      failsClosed: true,
    });

    const response = await call({ path: PII_GUARDRAIL_PATH, data: PII_TEXT });

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ status: "skipped", passed: false, code: expect.any(String) });
    expect(String(body.details)).toContain("Settings, Data privacy");
  });
});

describe("given another evaluator's guardrail that errors", () => {
  /** @scenario "Another evaluator's guardrail that errors still passes" */
  it("answers the error with passed true", async () => {
    const call = guardrailDoor({
      runEvaluator: async () =>
        ({
          status: "error",
          error_type: "EvaluatorError",
          details: "the judge failed",
          traceback: [],
        }) as SingleEvaluationResult,
    });

    const response = await call({
      path: EXACT_MATCH_GUARDRAIL_PATH,
      data: { output: "hi", expected_output: "hi" },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ status: "error", passed: true });
  });
});
