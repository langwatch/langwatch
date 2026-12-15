import { describe, expect, it } from "vitest";

import {
  askDecisionModel,
  evaluationDataOf,
  llmCategorySettingsOf,
  refuseProbabilityOf,
  verdictOf,
  type Evaluate,
} from "./decision.ts";
import { signUpDecisionTextOf, type SignUpDecisionPrompt } from "./question.ts";
import { parseRow } from "./rows.ts";

/** Placeholder words in the prompt's shape; the run reads the real ones from the platform. */
const words: SignUpDecisionPrompt = {
  instructions: "Placeholder instructions: decide whether the sign-up is a real person.",
  options: [
    { name: "allow", description: "Placeholder: a real person." },
    { name: "refuse", description: "Placeholder: not a real person." },
  ],
};

const row = parseRow({
  value: {
    rowId: "row-1",
    expect: "refuse",
    source: "source-1",
    door: "company",
    email: "person1@example.com",
    name: "Person One",
    companyName: "Company One",
  },
  where: "test",
});

describe("what each candidate is asked", () => {
  it("is the prompt's words: its instructions as the prompt, its options as categories", () => {
    expect(llmCategorySettingsOf({ model: "langwatch/instant-preview", prompt: words })).toEqual({
      model: "langwatch/instant-preview",
      prompt: "Placeholder instructions: decide whether the sign-up is a real person.",
      categories: [
        { name: "allow", description: "Placeholder: a real person." },
        { name: "refuse", description: "Placeholder: not a real person." },
      ],
    });
  });

  it("is about production's text for the row", () => {
    expect(evaluationDataOf({ row })).toEqual({
      input: signUpDecisionTextOf({
        door: "company",
        email: "person1@example.com",
        name: "Person One",
        companyName: "Company One",
      }),
    });
    expect(evaluationDataOf({ row }).input).toContain("Company One");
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
    expect(refuseProbabilityOf({ label: "refuse", details: "Reasoning one." })).toBeNull();
    expect(
      refuseProbabilityOf({ label: "allow", details: "Instant Evals: refuse, 90% confident" }),
    ).toBeNull();
  });
});

describe("verdictOf", () => {
  it("keeps the label and the refuse probability, for the bands to read", () => {
    const reply = {
      status: "processed",
      label: "refuse",
      details: "Instant Evals: refuse, 60% confident",
    } as const;
    expect(verdictOf({ reply })).toEqual({
      kind: "answered",
      label: "refuse",
      refuseProbability: 0.6,
    });
  });

  it("keeps the label alone when the judge gives no probability", () => {
    expect(verdictOf({ reply: { status: "processed", label: "allow", details: "fine" } })).toEqual({
      kind: "answered",
      label: "allow",
      refuseProbability: null,
    });
  });

  it("has no answer for a skip, an error, an unsure or any label outside the options", () => {
    expect(verdictOf({ reply: { status: "skipped", details: "nothing_to_judge" } })).toEqual({
      kind: "no_answer",
      reason: "skipped",
      details: "nothing_to_judge",
    });
    expect(verdictOf({ reply: { status: "error" } })).toMatchObject({
      kind: "no_answer",
      reason: "error",
    });
    for (const label of ["maybe", "unsure"]) {
      expect(verdictOf({ reply: { status: "processed", label } })).toMatchObject({
        kind: "no_answer",
        reason: "unknown_label",
      });
    }
  });
});

describe("askDecisionModel", () => {
  it("asks the llm_category judge with the candidate's model and the prompt's words", async () => {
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
      prompt: words,
    });

    expect(verdict).toEqual({ kind: "answered", label: "refuse", refuseProbability: 0.91 });
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toBe("langevals/llm_category");
    expect(calls[0]![1]).toEqual({
      data: evaluationDataOf({ row }),
      settings: llmCategorySettingsOf({ model: "typesafe/decisions:jev-1.14.0", prompt: words }),
      name: "sign_up_identity",
    });
    expect(calls[0]![1].settings.prompt).toBe(words.instructions);
  });

  it("turns a failed call into a no-answer instead of stopping the run", async () => {
    const evaluate: Evaluate = async () => {
      throw new Error("Evaluation API returned 503");
    };
    expect(await askDecisionModel({ evaluate, row, model: "m", prompt: words })).toEqual({
      kind: "no_answer",
      reason: "error",
      details: "Error: Evaluation API returned 503",
    });
  });
});
