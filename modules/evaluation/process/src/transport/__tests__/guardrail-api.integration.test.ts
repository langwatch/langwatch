/**
 * @vitest-environment node
 * Guardrail calls while release_online_evaluations_editor is on (ADR-282), over the real router.
 * @see ../../../../specs/guardrail-api.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import {
  type EvaluationApi,
  type EvaluationMonitorSummary,
  EvaluatorExecutionError,
  type RunEvaluatorInput,
  type SavedEvaluatorResolution,
} from "@langwatch/evaluation-contract";
import {
  CODE_ENGINE_ERROR_TYPES,
  EvaluatorNotFoundError,
  piiEntitySwitchesOf,
  type SingleEvaluationResult,
  WORKFLOW_ERROR_TYPE,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization, restTestProjectDoor } from "@langwatch/test-harness/trpc-members";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lateEvaluateCallsOverMemory } from "../../__tests__/support/late-evaluate-calls.fixtures.ts";
import {
  executionOver,
  PII,
} from "../../features/execution/services/__tests__/evaluation-execution.pii-on-model.fixture.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const PROJECT_ID = "project-1";
const KEY = { type: "apiKey", id: "key-1" } as const;
const PASSED: SingleEvaluationResult = { status: "processed", score: 1, passed: true };

const JUDGE: SavedEvaluatorResolution = {
  checkType: "langevals/llm_boolean",
  settings: { model: "openai/gpt-6-luna", prompt: "Is {{order}} honoured?" },
  name: "Refund policy",
  evaluatorId: "evaluator_1",
  evaluatorVersion: 3,
};
const CODE: SavedEvaluatorResolution = {
  checkType: "code/evaluator_2",
  settings: {},
  name: "refund-within-policy",
  evaluatorId: "evaluator_2",
  evaluatorVersion: 1,
  requiredFields: ["reply", "order"],
};
const MONITOR: EvaluationMonitorSummary = {
  id: "monitor_1",
  name: "Refund policy",
  checkType: "langevals/llm_boolean",
  parameters: { model: "openai/gpt-6-luna", prompt: "Is it polite?" },
  enabled: true,
  level: "trace",
  evaluatorVersion: null,
};

type Overrides = Partial<EvaluationApi>;
type Body = Record<string, unknown>;

function door({
  permits,
  isOn = true,
  ...overrides
}: Overrides & { permits?: (permission: string) => boolean; isOn?: boolean } = {}) {
  const runEvaluator = vi.fn(
    overrides.runEvaluator ?? (async (_input: RunEvaluatorInput) => PASSED),
  );
  const reportEvaluation = vi.fn(overrides.reportEvaluation ?? (async () => undefined));
  const readGuardrailConversation = vi.fn(
    overrides.readGuardrailConversation ??
      (async () => ({
        kind: "read" as const,
        transcript: "user: can I return it?",
        turns: [{ input: "can I?" }],
      })),
  );
  const project = restTestProjectDoor({
    actor: { type: "user", id: "user-1" },
    projectId: PROJECT_ID,
    ...(permits ? { permits } : {}),
  });
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(permits ? { permits } : {}),
    identity: {
      ...project,
      authorize: ({ permission }) => ({ permitted: permits?.(permission) ?? true }) as never,
    },
  });
  const app = runtime.mount(evaluationsLegacyRest.router(), {
    app: () =>
      createApiFixture<EvaluationApi>({
        ...lateEvaluateCallsOverMemory(),
        findMonitorBySlug: async () => null,
        listCustomEvaluators: async () => [],
        findModelForFeature: async () => null,
        resolveSavedEvaluator: async () => JUDGE,
        guardrailCallsFailClosed: async () => isOn,
        getGuardrailEvaluatorType: async ({ evaluatorType }) => evaluatorType,
        ...overrides,
        runEvaluator,
        reportEvaluation,
        readGuardrailConversation,
      }),
    middlewareContext: [bindMiddlewareContext(guardrailCallCredential, () => ({ principal: KEY }))],
    onError: (error, context) =>
      HandledError.isHandled(error)
        ? canonicalErrorResponse(error, context)
        : context.json({ error: String(error) }, 500),
  });
  const post = async (path: string, body: Body, signal?: AbortSignal) => {
    const response = await app.fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      }),
    );
    return { status: response.status, body: (await response.json()) as Body };
  };

  return { post, runEvaluator, reportEvaluation, readGuardrailConversation };
}

const JUDGE_PATH = "/api/guardrails/evaluators/refund-policy/evaluate";
const CODE_PATH = "/api/guardrails/evaluators/refund-within-policy/evaluate";
const ORDER = { status: "delivered 40 days ago" };
/** What a workflow evaluator answers when the code of one of its nodes got no free slot. */
const WORKFLOW_BUSY = { error_type: WORKFLOW_ERROR_TYPE, reason: "evaluator_busy" };

describe("given the variables of a guardrail call", () => {
  /** @scenario "The variables are the keys of the body" */
  it("hands a code evaluator the top-level keys it declares", async () => {
    const { post, runEvaluator } = door({ resolveSavedEvaluator: async () => CODE });

    const { status, body } = await post(CODE_PATH, {
      reply: "Refund issued",
      order: ORDER,
      name: "checkout",
    });

    expect(status).toBe(200);
    expect(body).toMatchObject({ status: "processed", passed: true });
    expect(runEvaluator.mock.calls[0]?.[0]).toMatchObject({
      evaluatorType: "code/evaluator_2",
      isGuardrail: true,
      data: { type: "custom", data: { reply: "Refund issued", order: ORDER } },
    });
  });

  /** @scenario "Variables under data keep working" */
  it("hands it the same data when the variables are under data", async () => {
    const { post, runEvaluator } = door({ resolveSavedEvaluator: async () => CODE });

    await post(CODE_PATH, { data: { reply: "Refund issued", order: ORDER } });

    expect(runEvaluator.mock.calls[0]?.[0].data).toEqual({
      type: "custom",
      data: { reply: "Refund issued", order: ORDER },
    });
  });

  /** @scenario "A judge reads a variable its prompt names" */
  it("hands an LLM judge the variables beside its own fields", async () => {
    const { post, runEvaluator } = door();

    await post(JUDGE_PATH, { output: "Refund issued", order: ORDER });

    expect(runEvaluator.mock.calls[0]?.[0].data).toMatchObject({
      type: "default",
      data: { output: "Refund issued" },
      placeholders: { order: ORDER },
    });
  });

  /** @scenario "A variable the evaluator reads and the call leaves out is refused by name" */
  it.each([
    ["a code evaluator", CODE, CODE_PATH, { reply: "Refund issued" }],
    ["an LLM judge", JUDGE, JUDGE_PATH, { output: "Refund issued" }],
  ])("refuses %s whose variable was not sent", async (_name, saved, path, sent) => {
    const { post, runEvaluator } = door({ resolveSavedEvaluator: async () => saved });

    const { status, body } = await post(path, sent);

    expect(status).toBe(200);
    expect(body).toMatchObject({
      status: "error",
      code: "evaluator_missing_field",
      meta: { field: "order" },
      passed: false,
    });
    expect(runEvaluator).not.toHaveBeenCalled();
  });

  /** @scenario "A judge or a PII check with nothing to read does not pass" */
  it.each([["langevals/llm_boolean"], ["presidio/pii_detection"]])(
    "refuses %s with no content",
    async (evaluator) => {
      const { post, runEvaluator } = door();

      const { body } = await post(`/api/guardrails/${evaluator}/evaluate`, {});

      expect(body).toMatchObject({ code: "evaluator_missing_field", passed: false });
      expect(runEvaluator).not.toHaveBeenCalled();
    },
  );
});

describe("given an older PII guardrail without a payer, over the evaluation itself", () => {
  const NAMES_ONLY: SavedEvaluatorResolution = {
    checkType: PII,
    settings: {
      entities: Object.fromEntries(
        Object.keys(piiEntitySwitchesOf(undefined)).map((name) => [name, name === "person"]),
      ),
    },
    name: "Names",
    evaluatorId: "evaluator-older",
    evaluatorVersion: 1,
  };

  async function guardrail({ isOn }: { isOn: boolean }) {
    const { service } = await executionOver({
      paid: false,
      detectedPiiBeforePayer: async () => true,
    });
    return door({
      isOn,
      isPiiGuardrailSwitchedOff: async () => false,
      recordEvaluationCost: async ({ id }) => ({ id }),
      resolveSavedEvaluator: async () => NAMES_ONLY,
      runEvaluator: (input) => service.executeForData(input),
    });
  }

  /** @scenario "A guardrail that could not look for anything ends in error" */
  it.each([{ isOn: true }, { isOn: false }])(
    "answers passed: false where it could look for nothing, with the editor on: $isOn",
    async ({ isOn }) => {
      const { post } = await guardrail({ isOn });

      const { status, body } = await post("/api/evaluations/evaluators/names/evaluate", {
        data: { input: "שלום דוד" },
        as_guardrail: true,
      });

      expect(status).toBe(200);
      expect(body).toMatchObject({
        status: "error",
        kind: "evaluator_error",
        details: expect.stringContaining("person names"),
        passed: false,
      });
    },
  );

  /** @scenario "What the simple check found counts, also when it could not look everywhere" */
  it("blocks a name it found beside letters it could not read", async () => {
    const { post } = await guardrail({ isOn: true });

    const { body } = await post("/api/evaluations/evaluators/names/evaluate", {
      data: { input: "My name is John Smith של" },
      as_guardrail: true,
    });

    expect(body).toMatchObject({ status: "processed", passed: false });
  });
});

describe("given a built-in evaluator that requires no field", () => {
  /** @scenario "An evaluator that requires no field does not pass with nothing to read" */
  it.each([
    ["no variables", {}],
    ["a misspelled one", { ouput: "Try ACME instead" }],
    ["blank text", { output: "  " }],
    ["only thread_id", { thread_id: "th_41c9" }],
  ])("does not run on %s", async (_name, sent) => {
    const { post, runEvaluator, readGuardrailConversation } = door();

    const { status, body } = await post(
      "/api/guardrails/langevals/competitor_blocklist/evaluate",
      sent,
    );

    expect(status).toBe(200);
    expect(body).toMatchObject({ code: "evaluator_missing_field", passed: false });
    expect(runEvaluator).not.toHaveBeenCalled();
    expect(readGuardrailConversation).not.toHaveBeenCalled();
  });

  it("judges any one of its fields", async () => {
    const { post } = door();

    const { body } = await post("/api/guardrails/langevals/competitor_blocklist/evaluate", {
      output: "Try ACME instead",
    });

    expect(body).toMatchObject({ status: "processed", passed: true });
  });
});

describe("given a guardrail call that names its thread", () => {
  const READS_THREAD = { ...JUDGE, settings: { prompt: "Judge {{conversation}}" } };
  const WITHOUT_TRACES = (permission: string) => permission !== "traces:view";

  /** @scenario "thread_id fills the conversation from stored traces" */
  it("hands the judge the stored conversation the key may read", async () => {
    const { post, runEvaluator, readGuardrailConversation } = door({
      resolveSavedEvaluator: async () => READS_THREAD,
    });

    const { body } = await post(JUDGE_PATH, { output: "No", thread_id: "th_41c9" });

    expect(body.passed).toBe(true);
    expect(readGuardrailConversation).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: PROJECT_ID, threadId: "th_41c9", principal: KEY }),
    );
    expect(runEvaluator.mock.calls[0]?.[0].data).toMatchObject({
      placeholders: { conversation: "user: can I return it?" },
    });
  });

  it("hands an evaluator that takes turns the turns", async () => {
    const { post, runEvaluator } = door();

    await post("/api/guardrails/langevals/query_resolution/evaluate", { thread_id: "th_41c9" });

    expect(runEvaluator.mock.calls[0]?.[0].data.data.conversation).toBe('[{"input":"can I?"}]');
  });

  /** @scenario "A conversation the caller sends wins over the stored one" */
  it("reads no stored trace when the call sends the conversation", async () => {
    const { post, runEvaluator, readGuardrailConversation } = door({
      resolveSavedEvaluator: async () => READS_THREAD,
    });

    await post(JUDGE_PATH, { conversation: "user: hello", thread_id: "th_41c9" });

    expect(readGuardrailConversation).not.toHaveBeenCalled();
    expect(runEvaluator.mock.calls[0]?.[0].data).toMatchObject({
      placeholders: { conversation: "user: hello" },
    });
  });

  /** @scenario "Reading a stored conversation asks for traces:view" */
  it("does not pass, read or judge for a key without traces:view", async () => {
    const { post, runEvaluator, readGuardrailConversation } = door({ permits: WITHOUT_TRACES });

    const { status, body } = await post(JUDGE_PATH, {
      output: "No",
      order: ORDER,
      thread_id: "th_41c9",
    });

    expect(status).toBe(200);
    expect(body).toMatchObject({ code: "permission_denied", passed: false });
    expect(readGuardrailConversation).not.toHaveBeenCalled();
    expect(runEvaluator).not.toHaveBeenCalled();
  });

  /** @scenario "A thread_id that is not read asks for no permission" */
  it.each([
    ["the flag is off", JUDGE_PATH, { isOn: false }, { data: { order: ORDER } }],
    ["the call sends the conversation", JUDGE_PATH, {}, { order: ORDER, conversation: "hi" }],
    [
      "the evaluator reads none",
      "/api/guardrails/langevals/competitor_blocklist/evaluate",
      {},
      { output: "No" },
    ],
  ])("runs for a key without traces:view while %s", async (_name, path, flag, sent) => {
    const { post, runEvaluator, readGuardrailConversation } = door({
      permits: WITHOUT_TRACES,
      ...flag,
    });

    const { status, body } = await post(path, { ...sent, thread_id: "th_41c9" });

    expect(status).toBe(200);
    expect(body.passed).toBe(true);
    expect(runEvaluator).toHaveBeenCalledOnce();
    expect(readGuardrailConversation).not.toHaveBeenCalled();
  });

  /** @scenario "A guardrail does not judge a conversation its key cannot read in full" */
  it("does not pass a conversation with hidden content", async () => {
    const { post, runEvaluator } = door({
      resolveSavedEvaluator: async () => READS_THREAD,
      readGuardrailConversation: async () => ({ kind: "hidden" }),
    });

    const { status, body } = await post(JUDGE_PATH, { input: "hi", thread_id: "th_41c9" });

    expect(status).toBe(200);
    expect(body).toMatchObject({
      code: "evaluator_skipped",
      details: expect.stringContaining("may not see"),
      passed: false,
    });
    expect(runEvaluator).not.toHaveBeenCalled();
  });

  /** @scenario "A thread_id that is not a conversation id does not pass" */
  it.each([[5], ["  "]])("does not pass for thread_id %j", async (thread_id) => {
    const { post, runEvaluator } = door({ resolveSavedEvaluator: async () => READS_THREAD });

    const { status, body } = await post(JUDGE_PATH, { input: "hi", thread_id });

    expect(status).toBe(200);
    expect(body).toMatchObject({ code: "validation_error", passed: false });
    expect(runEvaluator).not.toHaveBeenCalled();
  });
});

describe("given the evaluator a guardrail call names", () => {
  /** @scenario "A saved evaluator and its label are addressed in the path" */
  it("resolves the label on the two-segment path", async () => {
    const resolveSavedEvaluator = vi.fn(async () => JUDGE);
    const { post, runEvaluator } = door({ resolveSavedEvaluator });

    await post("/api/guardrails/evaluators/refund-policy:production/evaluate", { order: ORDER });

    expect(resolveSavedEvaluator).toHaveBeenCalledWith({
      idOrSlug: "refund-policy:production",
      projectId: PROJECT_ID,
    });
    expect(runEvaluator.mock.calls[0]?.[0]).toMatchObject({ evaluatorVersion: 3 });
  });

  /** @scenario "A Deterministic evaluation is refused as a guardrail" */
  it("refuses a Deterministic evaluation by name", async () => {
    const { post, runEvaluator } = door({
      resolveSavedEvaluator: async () => ({ ...JUDGE, checkType: "langwatch/query" }),
    });

    const { status, body } = await post(JUDGE_PATH, { output: "No" });

    expect(status).toBe(200);
    expect(body).toMatchObject({
      code: "engine_not_realtime",
      details: expect.stringContaining(
        "Use an LLM judge, a decision, code or a specialised evaluator as the guardrail",
      ),
      passed: false,
    });
    expect(runEvaluator).not.toHaveBeenCalled();
  });

  /** @scenario "A batch evaluation is refused as a guardrail" */
  it("refuses an evaluation that judges a window of traces", async () => {
    const { post } = door({ findMonitorBySlug: async () => ({ ...MONITOR, level: "batch" }) });

    const { body } = await post("/api/guardrails/weekly-review/evaluate", { output: "No" });

    expect(body).toMatchObject({
      code: "engine_not_realtime",
      meta: { engine: "batch" },
      passed: false,
    });
  });

  /** @scenario "A Deterministic evaluation is refused by name on the evaluate door too" */
  it("answers a named 422 on the evaluate door", async () => {
    const { post } = door({
      resolveSavedEvaluator: async () => ({ ...JUDGE, checkType: "langwatch/query" }),
    });

    const { status, body } = await post("/api/evaluations/evaluators/repeats/evaluate", {
      data: { output: "No" },
    });

    expect(status).toBe(422);
    expect(body).toMatchObject({ code: "engine_not_realtime" });
  });

  it("answers a batch evaluation with the same 422 on the evaluate door", async () => {
    const batch = { findMonitorBySlug: async () => ({ ...MONITOR, level: "batch" }) };
    const call = { data: { output: "No" } };

    const on = await door(batch).post("/api/evaluations/weekly-review/evaluate", call);
    const off = await door({ ...batch, isOn: false }).post(
      "/api/evaluations/weekly-review/evaluate",
      call,
    );

    expect(on).toMatchObject({ status: 422, body: { code: "engine_not_realtime" } });
    expect(off).toMatchObject({ status: 200, body: { status: "processed" } });
  });

  /** @scenario "A guardrail that names no evaluator does not pass" */
  it("does not pass for an evaluator that does not exist", async () => {
    const { post } = door({
      resolveSavedEvaluator: async () => {
        throw new EvaluatorNotFoundError("gone");
      },
    });

    const { status, body } = await post(JUDGE_PATH, { output: "No" });

    expect(status).toBe(200);
    expect(body).toMatchObject({ code: "evaluator_not_found", passed: false });
  });

  /** @scenario "A guardrail that is switched off lets requests through" */
  it.each(["trace", "batch"])("skips and passes while a %s evaluation is off", async (level) => {
    const { post } = door({
      findMonitorBySlug: async () => ({ ...MONITOR, level, enabled: false }),
    });

    const { body } = await post("/api/guardrails/refund/evaluate", { output: "No" });

    expect(body).toMatchObject({ status: "skipped", passed: true });
  });
});

describe("given a guardrail whose evaluator did not judge", () => {
  const FAILED: SingleEvaluationResult = {
    status: "error",
    error_type: "EvaluatorError",
    details: "the judge failed",
    traceback: [],
  };

  /** @scenario "A guardrail whose evaluator failed does not pass" */
  it.each([
    ["errors", async () => FAILED],
    [
      "skips",
      async (): Promise<SingleEvaluationResult> => ({ status: "skipped", details: "none" }),
    ],
    [
      "throws",
      async (): Promise<SingleEvaluationResult> => {
        throw new Error("provider down");
      },
    ],
  ])("does not pass when it %s", async (_name, runEvaluator) => {
    const { post } = door({ runEvaluator });

    const { status, body } = await post(JUDGE_PATH, { order: ORDER });

    expect(status).toBe(200);
    expect(body.passed).toBe(false);
    expect(body.code).toBeTruthy();
    expect(body.details).toBeTruthy();
  });

  /** @scenario "A guardrail call whose check found no room in the sandbox does not pass" */
  it("does not pass an exact check the sandbox had no room for", async () => {
    const { post, runEvaluator } = door({
      runEvaluator: async () => {
        throw new EvaluatorExecutionError("Evaluator cannot be reached", {
          httpStatus: 503,
          retryable: true,
        });
      },
    });

    const { status, body } = await post("/api/guardrails/langevals/basic/evaluate", {
      output: "Refund issued",
    });

    expect(runEvaluator).toHaveBeenCalledOnce();
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: "error", passed: false });
    expect(body.code).toBeTruthy();
  });

  /** @scenario "A guardrail call does not start a timed-out check again" */
  it("runs an exact check once when the sandbox stopped it", async () => {
    const { post, runEvaluator } = door({
      runEvaluator: async () => ({
        status: "error",
        error_type: CODE_ENGINE_ERROR_TYPES.timeout,
        details: "The code timed out and was stopped.",
        traceback: [],
      }),
    });

    const { body } = await post("/api/guardrails/langevals/basic/evaluate", {
      output: "Refund issued",
    });

    expect(runEvaluator).toHaveBeenCalledOnce();
    expect(body).toMatchObject({ code: "evaluator_timeout", passed: false });
  });

  describe("when it answered no pass or fail", () => {
    const EMPTY: SingleEvaluationResult = {
      status: "processed",
      passed: null,
      score: null,
      label: null,
    };
    const LABELLED: SingleEvaluationResult = { ...EMPTY, label: "complaint" };

    /** @scenario "A guardrail on a category evaluator without failing categories passes" */
    it("passes a category alone, and records it", async () => {
      const { post, reportEvaluation } = door({ runEvaluator: async () => LABELLED });

      const { status, body } = await post(JUDGE_PATH, { order: ORDER });

      expect(status).toBe(200);
      expect(body).toMatchObject({ status: "processed", label: "complaint", passed: true });
      expect(reportEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({ status: "processed", label: "complaint" }),
      );
    });

    /** @scenario "A guardrail whose evaluator gave no verdict does not pass" */
    it("does not pass an empty answer, and records it", async () => {
      const { post, reportEvaluation } = door({ runEvaluator: async () => EMPTY });

      const { status, body } = await post(JUDGE_PATH, { order: ORDER });

      expect(status).toBe(200);
      expect(body).toMatchObject({ code: "evaluator_no_verdict", passed: false });
      expect(body.details).toBeTruthy();
      expect(reportEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({ status: "processed" }),
      );
    });

    /** @scenario "A guardrail whose evaluator gave no verdict does not pass" */
    it("passes an empty answer while the flag is off", async () => {
      const { post } = door({ isOn: false, runEvaluator: async () => EMPTY });

      const { body } = await post(JUDGE_PATH, { data: { order: ORDER } });

      expect(body).toMatchObject({ status: "processed", passed: true });
    });

    /** @scenario "A guardrail whose evaluator answered only a score passes" */
    it("passes a score alone, zero included", async () => {
      const { post } = door({
        runEvaluator: async () => ({ status: "processed", passed: null, score: 0 }),
      });

      const { body } = await post(JUDGE_PATH, { order: ORDER });

      expect(body).toMatchObject({ status: "processed", score: 0, passed: true });
    });
  });

  it("does not pass for an evaluate call that asks for a guardrail", async () => {
    const { post } = door({ runEvaluator: async () => FAILED });

    const { body } = await post("/api/evaluations/evaluators/refund-policy/evaluate", {
      data: { order: ORDER },
      as_guardrail: true,
    });

    expect(body).toMatchObject({ status: "error", passed: false });
  });

  it("does not pass, and says nothing internal, when a lookup breaks", async () => {
    const { post } = door({
      resolveSavedEvaluator: async () => {
        throw new Error("connect ECONNREFUSED 10.0.0.1");
      },
    });

    const { status, body } = await post(JUDGE_PATH, { order: ORDER });

    expect(status).toBe(200);
    expect(body).toMatchObject({ code: "evaluator_execution_error", passed: false });
    expect(JSON.stringify(body)).not.toContain("10.0.0.1");
  });

  /** @scenario "A guardrail cut by a deploy can be sent again and does not pass" */
  it("answers a retryable 499 that does not pass", async () => {
    const cut = new AbortController();
    const { post, reportEvaluation } = door({
      runEvaluator: async () => {
        cut.abort();
        throw new Error("aborted");
      },
    });

    const { status, body } = await post(JUDGE_PATH, { order: ORDER }, cut.signal);

    expect(status).toBe(499);
    expect(body).toMatchObject({ retryable: true, passed: false });
    expect(reportEvaluation).not.toHaveBeenCalled();
  });

  /** @scenario "With the flag off a failed guardrail passes as before" */
  it("passes an errored evaluator while the flag is off", async () => {
    const { post } = door({ isOn: false, runEvaluator: async () => FAILED });

    const { body } = await post(JUDGE_PATH, { data: { order: ORDER } });

    expect(body).toMatchObject({ status: "error", passed: true });
    expect(body).not.toHaveProperty("code");
  });

  /** @scenario "A code or workflow evaluator guardrail that got no free slot does not pass" */
  it.each([
    { kind: "code", isOn: true, busy: { error_type: CODE_ENGINE_ERROR_TYPES.busy } },
    { kind: "code", isOn: false, busy: { error_type: CODE_ENGINE_ERROR_TYPES.busy } },
    { kind: "workflow", isOn: true, busy: WORKFLOW_BUSY },
    { kind: "workflow", isOn: false, busy: WORKFLOW_BUSY },
  ])("does not pass a busy $kind evaluator with the flag on: $isOn", async ({ isOn, busy }) => {
    const { post } = door({
      isOn,
      resolveSavedEvaluator: async () => CODE,
      runEvaluator: async () => ({
        status: "error",
        ...busy,
        details: "no turn came free",
        traceback: [],
      }),
    });

    const { status, body } = await post(CODE_PATH, { data: { reply: "Done", order: ORDER } });

    expect(status).toBe(200);
    expect(body).toMatchObject({
      status: "error",
      passed: false,
      hint: "Too many code evaluators are running at once. Try again in a moment.",
    });
  });
});

describe("given a guardrail whose flag read took part of a millisecond", () => {
  /** @scenario "A guardrail names its own time limit to the engine" */
  it("hands the evaluator a time a real timer takes", async () => {
    const { post, runEvaluator } = door({
      guardrailCallsFailClosed: async () => {
        const startedAt = performance.now();
        while (performance.now() - startedAt < 0.3);
        return true;
      },
      resolveSavedEvaluator: async () => CODE,
      runEvaluator: async ({ answerWithinMs }) => {
        AbortSignal.timeout(answerWithinMs ?? 0);
        return PASSED;
      },
    });

    const { body } = await post(CODE_PATH, { reply: "Done", order: ORDER });

    expect(body).toMatchObject({ status: "processed", passed: true });
    expect(runEvaluator.mock.calls[0]?.[0].answerWithinMs).toSatisfy(Number.isInteger);
  });
});

describe("given a guardrail that must answer in time", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** @scenario "A guardrail names its own time limit to the engine" */
  it("tells the evaluator what is left of the 28 seconds", async () => {
    const { post, runEvaluator } = door({
      guardrailCallsFailClosed: () =>
        new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 1_500)),
      resolveSavedEvaluator: async () => CODE,
    });
    const answered = post(CODE_PATH, { reply: "Done", order: ORDER });

    await vi.advanceTimersByTimeAsync(1_500);
    await answered;

    expect(runEvaluator.mock.calls[0]?.[0].answerWithinMs).toBe(26_500);
  });

  /** @scenario "A guardrail answers by its deadline" */
  it("answers and records a timeout at 28 seconds, running the evaluator once", async () => {
    const { post, runEvaluator, reportEvaluation } = door({
      runEvaluator: () => new Promise<SingleEvaluationResult>(() => undefined),
    });
    const answered = post(JUDGE_PATH, { order: ORDER });

    await vi.advanceTimersByTimeAsync(28_000);

    const { status, body } = await answered;
    expect(status).toBe(200);
    expect(body).toMatchObject({
      kind: "evaluator_timeout",
      code: "evaluator_timeout",
      passed: false,
    });
    expect(runEvaluator).toHaveBeenCalledOnce();
    expect(runEvaluator.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    expect(reportEvaluation).toHaveBeenCalledWith(expect.objectContaining({ status: "error" }));
  });

  /** @scenario "A guardrail stuck before its evaluator answers by its deadline" */
  it("answers at 30 seconds when the evaluator never resolves", async () => {
    const { post, runEvaluator } = door({
      resolveSavedEvaluator: () => new Promise<SavedEvaluatorResolution>(() => undefined),
    });
    const answered = post(JUDGE_PATH, { order: ORDER });

    await vi.advanceTimersByTimeAsync(30_000);

    expect((await answered).body).toMatchObject({ code: "evaluator_timeout", passed: false });
    expect(runEvaluator).not.toHaveBeenCalled();
  });

  /** @scenario "A flag read that stalls reads as off" */
  it("runs as with the flag off once the flag took 2 seconds", async () => {
    const { post } = door({
      guardrailCallsFailClosed: () => new Promise<boolean>(() => undefined),
      runEvaluator: async () => ({ status: "skipped", details: "none" }),
    });
    const answered = post(JUDGE_PATH, { data: { order: ORDER } });

    await vi.advanceTimersByTimeAsync(2_000);

    expect((await answered).body).toMatchObject({ status: "skipped", passed: true });
  });

  it("counts the time the flag took in the deadline", async () => {
    const { post } = door({
      guardrailCallsFailClosed: () =>
        new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 1_500)),
      resolveSavedEvaluator: () => new Promise<SavedEvaluatorResolution>(() => undefined),
    });
    let isAnswered = false;
    const answered = post(JUDGE_PATH, { order: ORDER }).finally(() => (isAnswered = true));

    await vi.advanceTimersByTimeAsync(29_900);
    expect(isAnswered).toBe(false);
    await vi.advanceTimersByTimeAsync(100);

    expect((await answered).body).toMatchObject({ code: "evaluator_timeout", passed: false });
  });

  /** @scenario "A verdict that cannot be recorded is still answered" */
  it("answers the verdict and records it behind the answer", async () => {
    let refusals = 1;
    const { post, runEvaluator, reportEvaluation } = door({
      reportEvaluation: async () => {
        if (refusals-- > 0) throw new Error("draining");
      },
    });
    const answered = post(JUDGE_PATH, { order: ORDER });

    await vi.advanceTimersByTimeAsync(1_000);

    expect((await answered).body).toMatchObject({ status: "processed", passed: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reportEvaluation).toHaveBeenCalledTimes(2);
    expect(runEvaluator).toHaveBeenCalledOnce();
  });

  describe("when the evaluator's cost cannot be written in time", () => {
    const COSTED: SingleEvaluationResult = { ...PASSED, cost: { currency: "USD", amount: 0.01 } };

    /** @scenario "A cost that cannot be written does not change the verdict" */
    it("keeps the verdict and records it without a cost when the write is refused", async () => {
      const { post, reportEvaluation } = door({
        runEvaluator: async () => COSTED,
        recordEvaluationCost: async () => {
          throw new Error("refused");
        },
      });

      const { body } = await post(JUDGE_PATH, { order: ORDER });

      expect(body).toMatchObject({ status: "processed", passed: true });
      expect(reportEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({ status: "processed", passed: true, costId: null }),
      );
    });

    /** @scenario "A cost that cannot be written does not change the verdict" */
    it("answers after a second and records the verdict with its cost once it is written", async () => {
      const { post, reportEvaluation } = door({
        runEvaluator: async () => COSTED,
        recordEvaluationCost: ({ id }) =>
          new Promise((resolve) => setTimeout(() => resolve({ id }), 9_000)),
      });
      const answered = post(JUDGE_PATH, { order: ORDER });

      await vi.advanceTimersByTimeAsync(1_000);

      expect((await answered).body).toMatchObject({ status: "processed", passed: true });
      expect(reportEvaluation).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(8_000);
      expect(reportEvaluation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ passed: true, costId: expect.any(String) }),
      );
    });

    /** @scenario "A cost that is never written does not lose the verdict" */
    it("records the verdict without a cost when the write never settles", async () => {
      const { post, reportEvaluation } = door({
        runEvaluator: async () => COSTED,
        recordEvaluationCost: () => new Promise(() => undefined),
      });
      const answered = post(JUDGE_PATH, { order: ORDER });

      await vi.advanceTimersByTimeAsync(10_000);

      expect((await answered).body).toMatchObject({ status: "processed", passed: true });
      expect(reportEvaluation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ passed: true, costId: null }),
      );
    });
  });
});
