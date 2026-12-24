/** @see modules/evaluation/specs/guardrail-api.feature */
import { describe, expect, it } from "vitest";

import {
  deriveStoredResultsEngine,
  findMissingGuardrailVariables,
  guardrailBodyOf,
  guardrailDataOf,
  guardrailJudgeDataOf,
  langevalsGuardrailDataOf,
} from "../guardrail-call.rules.ts";

const JUDGE = "langevals/llm_boolean";

describe("guardrailBodyOf", () => {
  it("moves every key that is not the call's own under data", () => {
    expect(guardrailBodyOf({ reply: "hi", order: { id: 1 }, thread_id: "th", name: "n" })).toEqual({
      thread_id: "th",
      name: "n",
      data: { reply: "hi", order: { id: 1 } },
    });
  });

  it("leaves a body that sends data as it is", () => {
    const body = { data: { input: "hi" }, reply: "kept" };
    expect(guardrailBodyOf(body)).toBe(body);
  });
});

describe("deriveStoredResultsEngine", () => {
  it.each([
    [{ checkType: "langwatch/query" }, "deterministic"],
    [{ checkType: "langwatch/topic_clustering", level: "batch" }, "topic_clustering"],
    [{ checkType: JUDGE, level: "batch" }, "batch"],
    [{ checkType: JUDGE, level: "trace" }, null],
    [{ checkType: "langwatch/code" }, null],
  ])("answers for %j", (input, expected) => {
    expect(deriveStoredResultsEngine(input)).toBe(expected);
  });
});

describe("findMissingGuardrailVariables", () => {
  const settings = { prompt: "Is {{output}} right for {{order}}?" };

  it("names every variable the prompt reads and the call left out", () => {
    expect(
      findMissingGuardrailVariables({
        checkType: JUDGE,
        sent: { order: null },
        requiredFields: [],
        settings,
      }),
    ).toEqual(["output", "order"]);
  });

  it("does not take the ids the SDK adds for content", () => {
    expect(
      findMissingGuardrailVariables({
        checkType: JUDGE,
        sent: { trace_id: "t", span_id: "s" },
        requiredFields: [],
        settings: { prompt: "Is it rude?" },
      }),
    ).toEqual(["input"]);
  });
});

describe("what a judge is handed on a guardrail call", () => {
  /** @scenario "A decision judges the variables sent beside its own fields" */
  it("gives a decision judge the variable beside its own fields", () => {
    const data = guardrailDataOf({ checkType: JUDGE, sent: { output: "Refunded", order: "A-1" } });
    if (data.type !== "default") throw new Error("a judge reads default data");

    expect(guardrailJudgeDataOf(data)).toMatchObject({ output: "Refunded", order: "A-1" });
  });

  it("adds a named variable to a langevals judge's input and leaves others out", () => {
    const judged = langevalsGuardrailDataOf({
      evaluatorType: JUDGE,
      settings: { prompt: "Is {{output}} right for {{order}}?" },
      data: { input: "refund me", output: "Refunded" },
      placeholders: { order: { id: 1 }, note: "unused" },
    });

    expect(judged).toEqual({ input: 'refund me\n\n## order\n{"id":1}', output: "Refunded" });
  });
});
