/**
 * @vitest-environment node
 *
 * Precondition rules as the EXECUTION path applies them.
 */
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { EvaluationTraceSpan } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { EvaluationPreconditionService } from "../evaluation-precondition.service.ts";

const service = EvaluationPreconditionService.create();

function commandData(overrides: Partial<ExecuteEvaluationCommandData> = {}) {
  return {
    computedInput: "hello world",
    computedOutput: "goodbye",
    origin: "application",
    hasError: false,
    userId: "user_1",
    labels: ["alpha", "beta"],
    customMetadata: { tier: "gold" },
    ...overrides,
  } as ExecuteEvaluationCommandData;
}

function met(
  precondition: Record<string, unknown>,
  data = commandData(),
  spans: EvaluationTraceSpan[] = [],
) {
  return service.areMet({ data, preconditions: [precondition], spans, events: null });
}

describe("EvaluationPreconditionService.needSpans", () => {
  const onInput = [{ field: "input", rule: "contains", value: "hello" }];

  it.each([
    ["a judge without preconditions", "langevals/llm_boolean", null, false],
    ["a judge with a condition on the message", "langevals/llm_boolean", onInput, false],
    ["a list that does not parse, which no spans can meet", "langevals/llm_boolean", "x", false],
    [
      "a condition on a span",
      "langevals/llm_boolean",
      [...onInput, { field: "spans.model", rule: "is", value: "model-a" }],
      true,
    ],
    ["an evaluator that requires contexts", "ragas/faithfulness", null, true],
  ])("answers for %s", (_name, evaluatorType, preconditions, needed) => {
    expect(service.needSpans({ evaluatorType, preconditions })).toBe(needed);
  });
});

describe("EvaluationPreconditionService.areMet", () => {
  describe("given preconditions that do not parse", () => {
    it("skips the trace, as main refused to evaluate a malformed list", () => {
      expect(
        service.areMet({ data: commandData(), preconditions: "nonsense", spans: [], events: null }),
      ).toBe(false);
    });

    it("skips the trace when one junk entry sits beside a rule the trace meets", () => {
      expect(
        service.areMet({
          data: commandData(),
          preconditions: [{ field: "input", rule: "contains", value: "hello" }, { junk: true }],
          spans: [],
          events: null,
        }),
      ).toBe(false);
    });
  });

  describe("given no preconditions stored", () => {
    it("evaluates every trace", () => {
      expect(
        service.areMet({ data: commandData(), preconditions: null, spans: [], events: null }),
      ).toBe(true);
    });
  });

  describe("given a rule carrying a key main's parse would strip", () => {
    it("still applies the rule", () => {
      expect(met({ field: "input", rule: "contains", value: "hello", id: "row_1" })).toBe(true);
    });
  });

  describe("given a rule over a field this service knows", () => {
    it("matches `contains` case-insensitively", () => {
      expect(met({ field: "input", rule: "contains", value: "WORLD" })).toBe(true);
      expect(met({ field: "input", rule: "contains", value: "absent" })).toBe(false);
    });

    it("matches `is` on the whole value", () => {
      expect(met({ field: "output", rule: "is", value: "goodbye" })).toBe(true);
      expect(met({ field: "output", rule: "is", value: "good" })).toBe(false);
    });

    it("reads an array field member by member", () => {
      expect(met({ field: "metadata.labels", rule: "contains", value: "alph" })).toBe(true);
      expect(met({ field: "metadata.labels", rule: "is", value: "beta" })).toBe(true);
    });

    it("reads custom metadata through its encoded key", () => {
      expect(met({ field: "metadata.value", rule: "is", value: "gold", key: "tier" })).toBe(true);
      expect(
        met({ field: "metadata.value", rule: "is", value: "gold", key: "langwatch·metadata·tier" }),
      ).toBe(true);
    });

    it("renders the error flag as a string so `is` can name it", () => {
      expect(met({ field: "traces.error", rule: "is", value: "false" })).toBe(true);
      expect(
        met({ field: "traces.error", rule: "is", value: "true" }, commandData({ hasError: true })),
      ).toBe(true);
    });
  });

  describe("given `not_contains`", () => {
    it("holds when the field is absent, unlike every other rule", () => {
      expect(met({ field: "metadata.thread_id", rule: "not_contains", value: "x" })).toBe(true);
      expect(met({ field: "metadata.thread_id", rule: "contains", value: "x" })).toBe(false);
    });
  });

  describe("given a regex rule on an array field", () => {
    /** @scenario "A regex on a list field tests its JSON form, as stored monitors ran" */
    it("tests the list's JSON text, not each element", () => {
      expect(met({ field: "metadata.labels", rule: "matches_regex", value: "^beta$" })).toBe(false);
      expect(met({ field: "metadata.labels", rule: "matches_regex", value: "beta" })).toBe(true);
    });
  });

  describe("given a regex rule", () => {
    it("refuses a pattern that is not safe to run", () => {
      expect(met({ field: "input", rule: "matches_regex", value: "^hello" })).toBe(true);
      expect(met({ field: "input", rule: "matches_regex", value: "(a+)+$" })).toBe(false);
    });
  });

  describe("given a field the editor does not offer as a precondition", () => {
    /** Neither the preview nor the run can resolve it, so both read it as unmet. */
    it("treats it as unmet rather than as absent-but-fine", () => {
      expect(met({ field: "evaluations.passed", rule: "is", value: "true" })).toBe(false);
      expect(met({ field: "traces.name", rule: "contains", value: "anything" })).toBe(false);
    });
  });
});
