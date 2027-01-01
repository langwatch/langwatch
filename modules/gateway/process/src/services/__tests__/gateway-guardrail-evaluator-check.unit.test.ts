/**
 * @vitest-environment node
 * Checking a call with a guardrail that names its evaluator and label itself.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import {
  type EvaluationApi,
  type GuardrailCheckInput,
  type GuardrailCheckOutcome,
} from "@langwatch/evaluation-contract";
import type { GatewayGuardrailResource } from "@langwatch/gateway-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  builtIn,
  codeEvaluator,
  decisionJudge,
  evaluatorsOf,
  guardrailEvaluatorsWith,
  judgeAsking,
  llmJudge,
  type SeededEvaluator,
} from "../../__tests__/support/guardrail-evaluators.fixture.ts";
import { MemoryGatewayGuardrailRepository } from "../../repositories/memory/memory.gateway-guardrail.repository.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import type { GuardrailCheckContent } from "../../rules/gateway-guardrail-variables.rules.ts";
import { GatewayGuardrailEvaluationService } from "../gateway-guardrail-evaluation.service.ts";

const PROJECT_ID = "project-1";
const REPLY = { messages: "what is my balance?", output: "It is 10." };
const PASSED: GuardrailCheckOutcome = {
  status: "evaluated",
  result: { status: "processed", passed: true },
};
const COULD_NOT_RUN: GuardrailCheckOutcome = {
  status: "evaluated",
  result: { status: "error", error_type: "EvaluatorError", details: "down", traceback: [] },
};
const WIRE_DIRECTION = { PRE: "request", POST: "response", STREAM_CHUNK: "stream_chunk" } as const;
const text = (identifier: string) => ({ identifier, type: "str" });

const PII: SeededEvaluator = { versions: [builtIn("presidio/pii_detection")] };
const GUARDRAIL: GatewayGuardrailResource = {
  id: "gr-1",
  projectId: PROJECT_ID,
  name: "Guardrail",
  description: null,
  evaluatorId: "ev-1",
  evaluatorLabel: null,
  variables: { input: "input" },
  usesMonitor: false,
  direction: "PRE",
  failureMode: "FAIL_CLOSED",
  createdById: null,
  updatedById: null,
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

/** One guardrail on `evaluator`, checked once; `ran` holds what evaluation was asked to run. */
function checkerOf({
  evaluator,
  guardrail = {},
  outcome = PASSED,
  hangs = false,
  checkType = "judge",
}: {
  evaluator: SeededEvaluator;
  guardrail?: Partial<GatewayGuardrailResource>;
  outcome?: GuardrailCheckOutcome;
  hangs?: boolean;
  /** What the monitor of a guardrail made on one runs. */
  checkType?: string;
}) {
  const ran: GuardrailCheckInput[] = [];
  const store = MemoryGatewayStore.create();
  const row: GatewayGuardrailResource = { ...GUARDRAIL, ...guardrail };
  store.guardrails.set(row.id, row);
  const service = GatewayGuardrailEvaluationService.create({
    repository: MemoryGatewayGuardrailRepository.create(store),
    guardrailEvaluators: guardrailEvaluatorsWith({
      evaluators: evaluatorsOf({ "ev-1": evaluator }),
    }),
    monitors: createApiFixture<MonitorApi>(
      row.usesMonitor
        ? {
            listEnabledGuardrailMonitors: async () => {
              if (evaluator.isUnreadable) throw new Error("the database is not there");
              return evaluator.isArchived
                ? []
                : [{ id: "mon-1", evaluatorId: "ev-1", checkType, parameters: {} }];
            },
          }
        : {},
    ),
    evaluations: createApiFixture<EvaluationApi>({
      isPiiGuardrailSwitchedOff: async () => false,
      checkGuardrail: async (input) => {
        ran.push(input);
        if (hangs) {
          await new Promise((resolve) =>
            input.signal?.addEventListener("abort", resolve, { once: true }),
          );
          return { status: "stopped", by: "cancelled" };
        }
        return outcome;
      },
    }),
  });
  const check = (content: GuardrailCheckContent = { messages: "hello" }) =>
    service.check({
      projectId: PROJECT_ID,
      guardrailIds: [row.id],
      direction: WIRE_DIRECTION[row.direction],
      content,
    });
  return { check, ran };
}

const FAILURE_MODES = [
  ["FAIL_CLOSED", "block"],
  ["FAIL_OPEN", "allow"],
] as const;

describe("GatewayGuardrailEvaluationService on a guardrail that names its evaluator", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario "A gateway guardrail lets the call through at the maximum, and says so" */
  it.each([
    { failureMode: "FAIL_CLOSED", usesMonitor: false },
    { failureMode: "FAIL_CLOSED", usesMonitor: true },
    { failureMode: "FAIL_OPEN", usesMonitor: false },
    { failureMode: "FAIL_OPEN", usesMonitor: true },
  ] as const)(
    "lets the call through with the reason at the PII maximum, $failureMode, on a monitor: $usesMonitor",
    async (guardrail) => {
      const details = "The text was not checked: this month's maximum for PII checks is reached.";
      const { check } = checkerOf({
        evaluator: PII,
        checkType: "presidio/pii_detection",
        guardrail,
        outcome: {
          status: "evaluated",
          result: { status: "skipped", details },
        },
      });

      await expect(check()).resolves.toMatchObject({
        verdict: {
          decision: "allow",
          reason: details,
          policies_triggered: [],
          failed_open: [{ id: "gr-1", reason: details }],
        },
      });
    },
  );

  /** @scenario "A guardrail older than the price stays older on another PII evaluator" */
  it.each([
    { keepsPiiAge: true, usesMonitor: false, piiDatedAt: 0 },
    { keepsPiiAge: true, usesMonitor: true, piiDatedAt: 0 },
    { keepsPiiAge: false, usesMonitor: false, piiDatedAt: undefined },
  ])(
    "dates the check before every price when the guardrail keeps its age: $keepsPiiAge",
    async ({ piiDatedAt, ...guardrail }) => {
      const { check, ran } = checkerOf({
        evaluator: PII,
        checkType: "presidio/pii_detection",
        guardrail,
      });

      await check();

      expect(ran.map((input) => input.piiDatedAt)).toEqual([piiDatedAt]);
    },
  );

  /** @scenario "The check runs the evaluator version at the label" */
  it("runs the version at the label with its settings and number", async () => {
    const { check, ran } = checkerOf({
      evaluator: { versions: [decisionJudge, llmJudge], labels: { production: 1 } },
      guardrail: { evaluatorLabel: "production" },
    });

    await expect(check()).resolves.toMatchObject({ verdict: { decision: "allow" } });

    expect(ran).toMatchObject([
      {
        evaluatorId: "ev-1",
        evaluatorType: "langevals/llm_boolean",
        evaluatorVersion: 1,
        settings: { prompt: "is it polite?" },
        data: { input: "hello", output: "" },
      },
    ]);
  });

  /** @scenario "A gateway guardrail runs a check the upgrade has not moved" */
  it("runs a retired evaluator by its old id", async () => {
    const { check, ran } = checkerOf({
      evaluator: { versions: [builtIn("lingua/language_detection")] },
      guardrail: { direction: "POST", variables: { output: "output" } },
    });

    await expect(check(REPLY)).resolves.toMatchObject({ verdict: { decision: "allow" } });
    expect(ran).toMatchObject([
      { evaluatorId: "ev-1", evaluatorType: "lingua/language_detection" },
    ]);
  });

  /** @scenario "A label moved to a slow engine stops the guardrail by its failure mode" */
  it.each(FAILURE_MODES)(
    "does not run a label that moved to an LLM judge, %s",
    async (failureMode, decision) => {
      const { check, ran } = checkerOf({
        evaluator: { versions: [decisionJudge, llmJudge], labels: { production: 2 } },
        guardrail: { evaluatorLabel: "production", failureMode },
      });

      await expect(check()).resolves.toMatchObject({
        verdict: { decision, reason: expect.stringContaining("set a decision model") },
      });
      expect(ran).toEqual([]);
    },
  );

  /** @scenario "An archived evaluator stops the guardrail by its failure mode" */
  it.each(FAILURE_MODES)(
    "does not run an archived evaluator, %s",
    async (failureMode, decision) => {
      const { check, ran } = checkerOf({
        evaluator: { versions: [decisionJudge], isArchived: true },
        guardrail: { failureMode },
      });

      await expect(check()).resolves.toMatchObject({ verdict: { decision } });
      expect(ran).toEqual([]);
    },
  );

  /** @scenario "A label moved to a version with other required variables stops the guardrail" */
  it.each(FAILURE_MODES)(
    "does not run a version that requires a variable the guardrail does not map, %s",
    async (failureMode, decision) => {
      const { check, ran } = checkerOf({
        evaluator: {
          versions: [
            { ...codeEvaluator, fields: [text("question")] },
            { ...codeEvaluator, fields: [text("question"), text("answer")] },
          ],
          labels: { production: 2 },
        },
        guardrail: {
          evaluatorLabel: "production",
          variables: { question: "input" },
          failureMode,
        },
      });

      await expect(check()).resolves.toMatchObject({ verdict: { decision } });
      expect(ran).toEqual([]);
    },
  );

  /** @scenario "The names in a decision judge's prompt are its variables" */
  it("gives a decision judge the parts of the call its prompt names", async () => {
    const { check, ran } = checkerOf({
      evaluator: { versions: [judgeAsking("Does {{output}} break {{policy}}?")] },
      guardrail: { direction: "POST", variables: { output: "output", policy: "input" } },
    });

    await check(REPLY);

    expect(ran).toMatchObject([
      { data: { input: "", output: REPLY.output, policy: REPLY.messages } },
    ]);
  });

  /** @scenario "The names in a decision judge's prompt are its variables" */
  it("does not run a decision judge whose prompt names a variable nothing fills", async () => {
    const { check, ran } = checkerOf({
      evaluator: { versions: [judgeAsking("Does {{output}} break {{policy}}?")] },
      guardrail: { direction: "POST", variables: { output: "output" } },
    });

    await expect(check(REPLY)).resolves.toMatchObject({
      verdict: { decision: "block", reason: expect.stringContaining("policy") },
    });
    expect(ran).toEqual([]);
  });

  /** @scenario "An evaluator that skips the call has not judged it" */
  it.each([
    ["FAIL_CLOSED", false, { decision: "block", policies_triggered: ["gr-1"] }],
    ["FAIL_OPEN", false, { decision: "allow", failed_open: [{ id: "gr-1" }] }],
    ["FAIL_CLOSED", true, { decision: "allow", failed_open: [] }],
  ] as const)(
    "follows the failure mode when the evaluator skips, %s, on a monitor: %s",
    async (failureMode, usesMonitor, verdict) => {
      const { check } = checkerOf({
        evaluator: { versions: [decisionJudge] },
        guardrail: { failureMode, usesMonitor },
        outcome: { status: "evaluated", result: { status: "skipped", details: "too long" } },
      });

      await expect(check()).resolves.toMatchObject({ verdict });
    },
  );

  /** @scenario "PII detection that is not paid for lets the call through whatever the failure mode" */
  it.each([
    ["FAIL_CLOSED", false],
    ["FAIL_CLOSED", true],
    ["FAIL_OPEN", false],
    ["FAIL_OPEN", true],
  ] as const)(
    "allows the call with the reason when PII detection is not paid for, %s, on a monitor: %s",
    async (failureMode, usesMonitor) => {
      const reason = "PII detection needs a paid plan.";
      const { check, ran } = checkerOf({
        evaluator: PII,
        checkType: "presidio/pii_detection",
        guardrail: { failureMode, usesMonitor },
        outcome: { status: "evaluated", result: { status: "skipped", details: reason } },
      });

      await expect(check()).resolves.toEqual({
        status: "evaluated",
        verdict: {
          decision: "allow",
          reason,
          modified_content: null,
          policies_triggered: [],
          failed_open: [{ id: "gr-1", reason }],
        },
      });
      expect(ran).toMatchObject([{ evaluatorType: "presidio/pii_detection" }]);
    },
  );

  /** @scenario "PII detection that is not paid for lets the call through whatever the failure mode" */
  it("still blocks on a fail-closed guardrail when PII detection could not run", async () => {
    const { check } = checkerOf({ evaluator: PII, outcome: COULD_NOT_RUN });

    await expect(check()).resolves.toMatchObject({
      verdict: { decision: "block", policies_triggered: ["gr-1"], failed_open: [] },
    });
  });

  /** @scenario "PII detection that is not paid for lets the call through whatever the failure mode" */
  it.each([
    { failureMode: "FAIL_CLOSED", usesMonitor: false, decision: "block", open: [] },
    { failureMode: "FAIL_CLOSED", usesMonitor: true, decision: "block", open: [] },
    { failureMode: "FAIL_OPEN", usesMonitor: false, decision: "allow", open: [{ id: "gr-1" }] },
    { failureMode: "FAIL_OPEN", usesMonitor: true, decision: "allow", open: [{ id: "gr-1" }] },
  ] as const)(
    "$decision by $failureMode where the simple check could look for nothing, on a monitor: $usesMonitor",
    async ({ decision, open, ...guardrail }) => {
      const { check } = checkerOf({
        evaluator: PII,
        checkType: "presidio/pii_detection",
        guardrail,
        outcome: {
          status: "evaluated",
          result: {
            status: "error",
            error_type: "pii_simple_check_cannot_look",
            details: "PII not checked: the simple check cannot look for person names in this text.",
            traceback: [],
          },
        },
      });

      await expect(check()).resolves.toMatchObject({
        status: "evaluated",
        verdict: {
          decision,
          reason: expect.stringContaining(
            "could not run (evaluator_error). PII not checked: the simple check cannot look for person names",
          ),
          failed_open: open,
        },
      });
    },
  );

  /** @scenario "An evaluator that answers only a category lets the call through" */
  it.each(FAILURE_MODES.flatMap(([mode]) => [false, true].map((on) => [mode, on] as const)))(
    "allows a call the evaluator only gave a category, %s, on a monitor: %s",
    async (failureMode, usesMonitor) => {
      const { check } = checkerOf({
        evaluator: { versions: [codeEvaluator] },
        guardrail: { failureMode, usesMonitor },
        outcome: { status: "evaluated", result: { status: "processed", label: "complaint" } },
      });

      await expect(check()).resolves.toMatchObject({
        verdict: { decision: "allow", failed_open: [] },
      });
    },
  );

  /** @scenario "An evaluator that answers nothing has not judged the call" */
  it.each([
    ["FAIL_CLOSED", false, { decision: "block", policies_triggered: ["gr-1"] }],
    ["FAIL_CLOSED", true, { decision: "block", policies_triggered: ["gr-1"] }],
    ["FAIL_OPEN", false, { decision: "allow", failed_open: [{ id: "gr-1" }] }],
    ["FAIL_OPEN", true, { decision: "allow", failed_open: [{ id: "gr-1" }] }],
  ] as const)(
    "follows the failure mode when the evaluator answers nothing, %s, on a monitor: %s",
    async (failureMode, usesMonitor, verdict) => {
      const { check } = checkerOf({
        evaluator: { versions: [codeEvaluator] },
        guardrail: { failureMode, usesMonitor },
        outcome: { status: "evaluated", result: { status: "processed", label: null } },
      });

      await expect(check()).resolves.toMatchObject({ verdict });
    },
  );

  /** @scenario "An evaluator that answers nothing has not judged the call" */
  it("allows a call the evaluator only scored", async () => {
    const { check } = checkerOf({
      evaluator: { versions: [codeEvaluator] },
      outcome: { status: "evaluated", result: { status: "processed", score: 0.4 } },
    });

    await expect(check()).resolves.toMatchObject({
      verdict: { decision: "allow", failed_open: [] },
    });
  });

  /** @scenario "A reply check that reads the request does not run without it" */
  it.each(FAILURE_MODES)(
    "does not judge an empty request when the gateway sent none, %s",
    async (failureMode, decision) => {
      const { check, ran } = checkerOf({
        evaluator: { versions: [decisionJudge] },
        guardrail: {
          direction: "POST",
          variables: { input: "input", output: "output" },
          failureMode,
        },
      });

      await expect(check({ output: REPLY.output })).resolves.toMatchObject({
        verdict: { decision },
      });
      expect(ran).toEqual([]);
    },
  );

  /** @scenario "A fail-open guardrail with no verdict is named in the answer" */
  it.each([
    ["an archived evaluator", { evaluator: { versions: [decisionJudge], isArchived: true } }],
    [
      "an evaluator that could not run",
      { evaluator: { versions: [decisionJudge] }, outcome: COULD_NOT_RUN },
    ],
  ] satisfies [string, Partial<Parameters<typeof checkerOf>[0]>][])(
    "names a fail-open guardrail on %s",
    async (_name, { evaluator, ...rest }) => {
      const { check } = checkerOf({ evaluator, ...rest, guardrail: { failureMode: "FAIL_OPEN" } });

      await expect(check()).resolves.toMatchObject({
        verdict: { decision: "allow", failed_open: [{ id: "gr-1", reason: expect.any(String) }] },
      });
    },
  );

  /** @scenario "A stream chunk goes through when the guardrail has no verdict" */
  it.each([
    ["an archived evaluator", { evaluator: { versions: [codeEvaluator], isArchived: true } }],
    [
      "an evaluator that could not run",
      { evaluator: { versions: [codeEvaluator] }, outcome: COULD_NOT_RUN },
    ],
    ["a decision model", { evaluator: { versions: [decisionJudge] } }],
    [
      "an evaluator that could not be read",
      { evaluator: { versions: [codeEvaluator], isUnreadable: true } },
    ],
    [
      "a monitor that is gone",
      {
        evaluator: { versions: [codeEvaluator], isArchived: true },
        guardrail: { usesMonitor: true },
      },
    ],
    [
      "a monitor whose evaluator could not run",
      {
        evaluator: { versions: [codeEvaluator] },
        guardrail: { usesMonitor: true },
        outcome: COULD_NOT_RUN,
      },
    ],
  ] satisfies [string, Parameters<typeof checkerOf>[0]][])(
    "lets a chunk through a fail-closed guardrail on %s",
    async (_name, { evaluator, guardrail, ...rest }: Parameters<typeof checkerOf>[0]) => {
      const { check } = checkerOf({
        evaluator,
        ...rest,
        guardrail: {
          ...guardrail,
          direction: "STREAM_CHUNK",
          variables: { output: "output" },
          failureMode: "FAIL_CLOSED",
        },
      });

      await expect(check({ chunk: "you are" })).resolves.toMatchObject({
        verdict: { decision: "allow", failed_open: [{ id: "gr-1" }] },
      });
    },
  );

  /** @scenario "A code evaluator reads the variables the guardrail maps" */
  it("gives a code evaluator the call and the variables mapped onto it", async () => {
    const { check, ran } = checkerOf({
      evaluator: { versions: [codeEvaluator], fields: [text("question")] },
      guardrail: { variables: { question: "input" } },
    });

    await check();

    expect(ran).toMatchObject([
      {
        data: { input: "hello" },
        mappings: { mapping: { question: { source: "input" } } },
      },
    ]);
  });

  /** @scenario "A code evaluator does not receive the part of the call it does not map" */
  it("keeps the request from a code evaluator that maps only the reply", async () => {
    const { check, ran } = checkerOf({
      evaluator: { versions: [codeEvaluator], fields: [text("answer")] },
      guardrail: { direction: "POST", variables: { answer: "output" } },
    });

    await check(REPLY);

    expect(ran).toMatchObject([{ data: { input: "", output: REPLY.output } }]);
  });

  /** @scenario "A judge after the model call reads the request only when its input is mapped" */
  it.each([
    [
      { input: "input", output: "output" },
      { input: REPLY.messages, output: REPLY.output },
    ],
    [{ output: "output" }, { input: "", output: REPLY.output }],
  ] as const)("reads what %j maps after the model call", async (variables, data) => {
    const { check, ran } = checkerOf({
      evaluator: { versions: [decisionJudge] },
      guardrail: { direction: "POST", variables },
    });

    await check(REPLY);

    expect(ran).toMatchObject([{ data }]);
  });

  /** @scenario "A guardrail on a monitor reads only the reply after the model call" */
  it("leaves the input empty for a guardrail on a monitor", async () => {
    const { check, ran } = checkerOf({
      evaluator: { versions: [decisionJudge] },
      guardrail: { direction: "POST", variables: null, usesMonitor: true },
    });

    await check(REPLY);

    expect(ran).toMatchObject([{ data: { input: "", output: REPLY.output } }]);
  });

  /** @scenario "A guardrail whose check got no answer follows its failure mode" */
  it.each([
    ["FAIL_CLOSED", { status: "deadline_exceeded" }],
    [
      "FAIL_OPEN",
      { status: "evaluated", verdict: { decision: "allow", failed_open: [{ id: "gr-1" }] } },
    ],
  ] as const)(
    "has no verdict from a check that got no answer, %s",
    async (failureMode, expected) => {
      const { check, ran } = checkerOf({
        evaluator: { versions: [builtIn("langevals/basic")] },
        guardrail: { failureMode },
        outcome: { status: "stopped", by: "deadline" },
      });

      await expect(check()).resolves.toMatchObject(expected);
      expect(ran).toMatchObject([{ evaluatorType: "langevals/basic" }]);
    },
  );

  /** @scenario "A slow evaluator follows the guardrail's failure mode" */
  it.each([
    ["FAIL_CLOSED", { status: "deadline_exceeded" }],
    [
      "FAIL_OPEN",
      { status: "evaluated", verdict: { decision: "allow", failed_open: [{ id: "gr-1" }] } },
    ],
  ] as const)("stops at the limit by the failure mode, %s", async (failureMode, expected) => {
    vi.useFakeTimers();
    const { check } = checkerOf({
      evaluator: { versions: [decisionJudge] },
      guardrail: { failureMode },
      hangs: true,
    });

    const answer = check();
    await vi.advanceTimersByTimeAsync(12_000);

    await expect(answer).resolves.toMatchObject(expected);
  });

  /** @scenario "A guardrail that could not be read is retried, not reported as a block" */
  it.each([
    ["FAIL_CLOSED", false, { status: "deadline_exceeded" }],
    ["FAIL_CLOSED", true, { status: "deadline_exceeded" }],
    ["FAIL_OPEN", false, { verdict: { decision: "allow", failed_open: [{ id: "gr-1" }] } }],
    ["FAIL_OPEN", true, { verdict: { decision: "allow", failed_open: [{ id: "gr-1" }] } }],
  ] as const)(
    "has no verdict when the read fails, %s, on a monitor: %s",
    async (failureMode, usesMonitor, expected) => {
      const { check, ran } = checkerOf({
        evaluator: { versions: [decisionJudge], isUnreadable: true },
        guardrail: { failureMode, usesMonitor },
      });

      await expect(check()).resolves.toMatchObject(expected);
      expect(ran).toEqual([]);
    },
  );

  /** @scenario "A guardrail whose evaluator is slow to read does not stop the others" */
  it("still runs the other guardrails when one evaluator cannot be read in time", async () => {
    vi.useFakeTimers();
    const store = MemoryGatewayStore.create();
    const evaluators: Record<string, SeededEvaluator> = {
      stuck: { versions: [decisionJudge], isStuck: true },
      pii: PII,
    };
    for (const id of ["stuck", "pii"]) {
      store.guardrails.set(id, {
        ...GUARDRAIL,
        id,
        evaluatorId: id,
        failureMode: id === "stuck" ? "FAIL_OPEN" : "FAIL_CLOSED",
      });
    }
    const service = GatewayGuardrailEvaluationService.create({
      repository: MemoryGatewayGuardrailRepository.create(store),
      guardrailEvaluators: guardrailEvaluatorsWith({ evaluators: evaluatorsOf(evaluators) }),
      monitors: createApiFixture<MonitorApi>({}),
      evaluations: createApiFixture<EvaluationApi>({
        checkGuardrail: async () => ({
          status: "evaluated",
          result: { status: "processed", passed: false, details: "PII detected" },
        }),
      }),
    });

    const answer = service.check({
      projectId: PROJECT_ID,
      guardrailIds: ["stuck", "pii"],
      direction: "request",
      content: { messages: "hello" },
    });
    await vi.advanceTimersByTimeAsync(12_000);

    await expect(answer).resolves.toMatchObject({
      verdict: { decision: "block", policies_triggered: ["pii"] },
    });
  });
});
