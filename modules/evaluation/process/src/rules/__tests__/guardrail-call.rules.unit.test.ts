/** @see modules/evaluation/specs/guardrail-api.feature */
import { hasNoVerdict } from "@langwatch/evaluation-contract";
import { readRetiredEvaluator } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import {
  deriveStoredResultsEngine,
  findMissingGuardrailVariables,
  guardrailBodyOf,
  guardrailDataOf,
  readsStoredConversation,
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

  it("reads a null data as none sent", () => {
    expect(guardrailBodyOf({ data: null, thread_id: "th" })).toEqual({ thread_id: "th", data: {} });
  });
});

describe("deriveStoredResultsEngine", () => {
  it.each([
    [{ checkType: "langwatch/query" }, "deterministic"],
    [{ checkType: "langwatch/agent_judge" }, "agent"],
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

  /** @scenario "A variable named like a built-in property is still required" */
  it("does not take an inherited property for a variable that was sent", () => {
    const missing = (sent: Record<string, unknown>) =>
      findMissingGuardrailVariables({
        checkType: JUDGE,
        sent,
        requiredFields: ["toString"],
        settings: { prompt: "Check {{constructor}}" },
      });

    expect(missing({ input: "hi" })).toEqual(["toString", "constructor"]);
    expect(missing({ toString: "a", constructor: "ACME" })).toEqual([]);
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

describe("readsStoredConversation", () => {
  it.each([
    [{ checkType: JUDGE, sent: {}, requiredFields: [] }, true],
    [{ checkType: "code/evaluator_2", sent: {}, requiredFields: ["conversation"] }, true],
    [{ checkType: "code/evaluator_2", sent: {}, requiredFields: ["reply"] }, false],
    [{ checkType: "langevals/competitor_blocklist", sent: {}, requiredFields: [] }, false],
    [{ checkType: JUDGE, sent: { conversation: "hi" }, requiredFields: [] }, false],
  ])("answers for %j", (input, expected) => {
    expect(readsStoredConversation(input)).toBe(expected);
  });
});

describe("hasNoVerdict", () => {
  it.each([
    [{ passed: true }, false],
    [{ passed: false }, false],
    [{ passed: null, score: 0 }, false],
    [{ passed: null, score: null, label: "complaint" }, false],
    [{ passed: null, score: null, label: " " }, true],
    [{ passed: null, score: null, label: null }, true],
    [{}, true],
  ])("answers for %j", (verdict, expected) => {
    expect(hasNoVerdict({ status: "processed", ...verdict })).toBe(expected);
  });
});

describe("a check the upgrade moved to a judge", () => {
  const missingOf = (evaluatorType: string, sent: Record<string, unknown>) => {
    const read = readRetiredEvaluator({ evaluatorType, settings: {} });
    if (read.kind !== "retired") throw new Error(`${evaluatorType} is not in the table`);
    const judge = read.judgeOn({ model: "acme/decisions", kind: "decision" });
    return findMissingGuardrailVariables({
      checkType: judge.evaluatorType,
      sent,
      requiredFields: [],
      settings: judge.settings,
    });
  };

  /** @scenario "A moved check needs only the texts it needed before" */
  it.each([
    ["azure/content_safety", { input: "hi" }],
    ["azure/content_safety", { output: "hi" }],
    ["openai/moderation", { input: "hi", output: "" }],
    ["langevals/competitor_llm", { output: "hi" }],
    ["langevals/competitor_llm_function_call", { input: "hi" }],
    ["azure/prompt_injection", { input: "hi" }],
    ["azure/prompt_injection", { input: "hi", contexts: [] }],
  ])("runs %s on %j", (evaluatorType, sent) => {
    expect(missingOf(evaluatorType, sent)).toEqual([]);
  });

  /** @scenario "A moved check needs only the texts it needed before" */
  it.each([
    ["azure/content_safety", {}],
    ["openai/moderation", { input: " ", output: "" }],
    ["langevals/competitor_llm", { order: "a value its prompt does not name" }],
    ["azure/prompt_injection", { contexts: ["a document"] }],
  ])("refuses %s on %j", (evaluatorType, sent) => {
    expect(missingOf(evaluatorType, sent)).toEqual(["input"]);
  });
});

describe("a guardrail's conversation", () => {
  const settings = { prompt: "Judge {{conversation}}" };
  const missing = (sent: Record<string, unknown>, checkType = JUDGE, requiredFields = [""]) =>
    findMissingGuardrailVariables({
      checkType,
      sent,
      requiredFields: requiredFields.filter(Boolean),
      settings,
    });

  /** @scenario "An empty conversation on its own does not pass" */
  it.each([[""], [[]], [[{}]]])(
    "names %j as missing when it is all that was sent",
    (conversation) => {
      expect(missing({ conversation })).toEqual(["conversation"]);
      expect(
        findMissingGuardrailVariables({
          checkType: JUDGE,
          sent: { conversation },
          requiredFields: [],
          settings: { prompt: "Is the user happy?" },
        }),
      ).toEqual(["conversation"]);
    },
  );

  /** @scenario "The first message of a thread is judged" */
  it("tells the judge there are no earlier messages beside the newest one", () => {
    const sent = { input: "hi", conversation: "" };

    expect(missing(sent)).toEqual([]);
    expect(guardrailDataOf({ checkType: JUDGE, sent, settings })).toMatchObject({
      data: { input: "hi" },
      placeholders: { conversation: "(no earlier messages in this conversation)" },
    });
  });

  it("keeps messages in any shape for the judge to read", () => {
    const conversation = [{ role: "user", content: "hi" }];

    expect(guardrailDataOf({ checkType: JUDGE, sent: { conversation }, settings })).toMatchObject({
      placeholders: { conversation: JSON.stringify(conversation) },
    });
  });
});

describe("what a judge is handed on a guardrail call", () => {
  const settings = { model: "openai/gpt-6-luna", prompt: "Is {{output}} right for {{order}}?" };

  /** @scenario "A decision judges the variables sent beside its own fields" */
  it("gives a decision judge the variable beside its own fields", () => {
    const data = guardrailDataOf({
      checkType: JUDGE,
      sent: { output: "Refunded", order: "A-1", trace_id: "t" },
      settings: { ...settings, model: "langwatch/instant-evals" },
    });

    expect(data).toMatchObject({ data: { output: "Refunded", order: "A-1" } });
    expect(data.data).not.toHaveProperty("trace_id");
    expect(data).not.toHaveProperty("placeholders");
  });

  /** @scenario "A judge asked about an image still reads the named variables" */
  it("hands it the named variable beside the image, and the contexts as they were sent", () => {
    const image = "https://files.example.com/receipt.png";
    const handed = guardrailDataOf({
      checkType: JUDGE,
      sent: { output: image, contexts: ["the policy"], order: { id: 1 } },
      settings,
    });

    expect(handed).toMatchObject({
      data: { output: image, contexts: JSON.stringify(["the policy"]) },
      placeholders: { order: { id: 1 } },
    });
  });

  it("reads the names in a judge written as messages", () => {
    expect(
      findMissingGuardrailVariables({
        checkType: JUDGE,
        sent: { output: "Refunded" },
        requiredFields: [],
        settings: { prompt: "", messages: [{ role: "user", content: "Check {{order}}" }] },
      }),
    ).toEqual(["order"]);
  });
});
