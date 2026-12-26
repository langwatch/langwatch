/**
 * @vitest-environment node
 * A PII guardrail that failed never answers passed; one that is not paid for does (ADR-213).
 * @see ../../../../specs/pii-evaluator-on-model.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import {
  PII_CHECK_REFUSALS,
  PII_CHECK_REFUSAL_TEXTS,
  PiiModelPlanRequiredError,
} from "@langwatch/data-privacy-contract";
import type { EvaluationApi, RunEvaluatorInput } from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import {
  piiEvaluationErrorOf,
  piiNotPaidResultOf,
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

const NOT_PAID = [
  ...PII_CHECK_REFUSALS.map((reason) => ({
    unpaid: reason,
    message: PII_CHECK_REFUSAL_TEXTS[reason],
  })),
  { unpaid: "no licence", message: new PiiModelPlanRequiredError({ selfHosted: true }).message },
  { unpaid: "no paid plan", message: new PiiModelPlanRequiredError({ selfHosted: false }).message },
];

describe.each([
  { flag: "on", failsClosed: true },
  { flag: "off", failsClosed: false },
])("given a PII guardrail that is not paid for, with the editor flag $flag", ({ failsClosed }) => {
  /** @scenario "A PII guardrail that is not paid for lets text through" */
  it.each(NOT_PAID)("answers skipped with passed true, and the reason: $unpaid", async (given) => {
    const { message } = given;
    const call = guardrailDoor({
      failsClosed,
      runEvaluator: async () => piiNotPaidResultOf({ message }),
    });

    const response = await call({ path: PII_GUARDRAIL_PATH, data: PII_TEXT });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      status: "skipped",
      details: message,
      passed: true,
    });
  });

  /** @scenario "A PII guardrail on a deployment without the model does not pass" */
  it("still blocks when the check fails", async () => {
    const call = guardrailDoor({
      failsClosed,
      runEvaluator: async () => piiEvaluationErrorOf("error"),
    });

    const response = await call({ path: PII_GUARDRAIL_PATH, data: PII_TEXT });

    await expect(response.json()).resolves.toMatchObject({ status: "error", passed: false });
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
