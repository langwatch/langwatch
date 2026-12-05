import { describe, expect, it } from "vitest";

import {
  askDecisionModel,
  evaluationDataOf,
  llmCategorySettingsOf,
  refuseProbabilityOf,
  verdictOf,
  type Evaluate,
} from "./decision.ts";
import { SIGN_UP_DECISION_QUESTION, signUpDecisionTextOf } from "./question.ts";
import { parseRow } from "./rows.ts";

const row = parseRow({
  value: {
    rowId: "refuse-1",
    expect: "refuse",
    source: "synthetic: numbered company series",
    door: "company",
    email: "acme1001@example.com",
    name: "acme1001",
    companyName: "acme1001",
  },
  where: "test",
});

describe("what each candidate is asked", () => {
  it("is production's question: its instructions as the prompt, its options as categories", () => {
    const settings = llmCategorySettingsOf({ model: "langwatch/instant-preview" });
    expect(settings.model).toBe("langwatch/instant-preview");
    expect(settings.prompt).toBe(SIGN_UP_DECISION_QUESTION.instructions);
    expect(settings.categories).toEqual([
      { name: "allow", description: SIGN_UP_DECISION_QUESTION.options[0].description },
      { name: "refuse", description: SIGN_UP_DECISION_QUESTION.options[1].description },
    ]);
  });

  it("is about production's text for the row", () => {
    expect(evaluationDataOf({ row })).toEqual({
      input: signUpDecisionTextOf({
        door: "company",
        email: "acme1001@example.com",
        name: "acme1001",
        companyName: "acme1001",
      }),
    });
    expect(evaluationDataOf({ row }).input).toContain("company: acme1001");
  });
});

describe("refuseProbabilityOf", () => {
  it("reads a refuse answer's confidence as the refuse probability", () => {
    expect(
      refuseProbabilityOf({ label: "refuse", details: "Instant Evals: refuse, 87% confident" }),
    ).toBe(0.87);
  });

  it("reads an allow answer's confidence as one minus the refuse probability", () => {
    expect(
      refuseProbabilityOf({ label: "allow", details: "Instant Evals: allow, 80% confident" }),
    ).toBe(0.2);
  });

  it("reads a routed answer, which carries a trailing note", () => {
    expect(
      refuseProbabilityOf({
        label: "refuse",
        details: "Instant Evals: refuse, 64% confident. LangWatch Judge, 1 escalated",
      }),
    ).toBe(0.64);
  });

  it("has none for a plain LLM judge's reasoning, or a line naming another label", () => {
    expect(refuseProbabilityOf({ label: "refuse", details: "Looks automated." })).toBeNull();
    expect(
      refuseProbabilityOf({ label: "allow", details: "Instant Evals: refuse, 90% confident" }),
    ).toBeNull();
  });
});

describe("verdictOf", () => {
  const reply = {
    status: "processed",
    label: "refuse",
    details: "Instant Evals: refuse, 60% confident",
  } as const;

  it("answers the way production reads the probability at refuseAt", () => {
    expect(verdictOf({ reply, refuseAt: 0.5 })).toEqual({
      kind: "answered",
      answer: "refuse",
      label: "refuse",
      refuseProbability: 0.6,
    });
    expect(verdictOf({ reply, refuseAt: 0.7 })).toMatchObject({ answer: "allow", label: "refuse" });
  });

  it("takes the label when the judge gives no probability", () => {
    expect(
      verdictOf({ reply: { status: "processed", label: "allow", details: "fine" }, refuseAt: 0.5 }),
    ).toEqual({ kind: "answered", answer: "allow", label: "allow", refuseProbability: null });
  });

  it("has no answer for a skip, an error or a label outside the options", () => {
    expect(
      verdictOf({ reply: { status: "skipped", details: "nothing_to_judge" }, refuseAt: 0.5 }),
    ).toEqual({ kind: "no_answer", reason: "skipped", details: "nothing_to_judge" });
    expect(verdictOf({ reply: { status: "error" }, refuseAt: 0.5 })).toMatchObject({
      kind: "no_answer",
      reason: "error",
    });
    expect(
      verdictOf({ reply: { status: "processed", label: "maybe" }, refuseAt: 0.5 }),
    ).toMatchObject({ kind: "no_answer", reason: "unknown_label" });
  });
});

describe("askDecisionModel", () => {
  it("asks the llm_category judge with the candidate's model and reads its answer", async () => {
    const calls: Parameters<Evaluate>[] = [];
    const evaluate: Evaluate = async (...args) => {
      calls.push(args);
      return {
        status: "processed",
        label: "refuse",
        details: "Instant Evals: refuse, 91% confident",
      };
    };

    const verdict = await askDecisionModel({
      evaluate,
      row,
      model: "typesafe/decisions:jev-1.14.0",
      refuseAt: 0.5,
    });

    expect(verdict).toMatchObject({ kind: "answered", answer: "refuse", refuseProbability: 0.91 });
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toBe("langevals/llm_category");
    expect(calls[0]![1].settings.model).toBe("typesafe/decisions:jev-1.14.0");
    expect(calls[0]![1].data).toEqual(evaluationDataOf({ row }));
  });

  it("turns a failed call into a no-answer instead of stopping the run", async () => {
    const evaluate: Evaluate = async () => {
      throw new Error("Evaluation API returned 503");
    };
    expect(await askDecisionModel({ evaluate, row, model: "m", refuseAt: 0.5 })).toEqual({
      kind: "no_answer",
      reason: "error",
      details: "Error: Evaluation API returned 503",
    });
  });
});
