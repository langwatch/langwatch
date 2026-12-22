/**
 * Building the evaluation Langy proposes from the draft a model writes.
 * @see modules/evaluator/specs/evaluator-templates.feature
 */
import { evaluatorProposalSchema } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { CONVERSATION_QUERY } from "../conversation-templates.rules.ts";
import { proposalOfDraft, proposalSystemPrompt } from "../evaluator-proposal.rules.ts";
import { EVALUATOR_TEMPLATES } from "../evaluator-templates.rules.ts";
import { INPUT_OUTPUT_QUERY } from "../trace-templates.rules.ts";

describe("proposalOfDraft()", () => {
  /** @scenario "A description becomes a yes or no evaluation on what it reads" */
  it("builds a conversation evaluation that fails on true, with code reasons", () => {
    const proposal = proposalOfDraft({
      name: "Wrong opening hours",
      question: "Did the agent give opening hours the store does not have?",
      reads: "conversation",
      prompt: "Read {{conversation}}.\nAnswer true if the agent made up opening hours.",
      reasons: ["Made up hours", "made up hours", "Wrong day!"],
    });

    expect(evaluatorProposalSchema.parse(proposal)).toEqual(proposal);
    expect(proposal.level).toBe("conversation");
    expect(proposal.query).toBe(CONVERSATION_QUERY);
    expect(proposal.judge).toEqual({
      engine: "decision",
      resultType: "pass_fail",
      prompt: "Read {{conversation}}.\nAnswer true if the agent made up opening hours.",
      failOn: ["true"],
      reasons: ["made_up_hours", "wrong_day"],
    });
  });

  /** @scenario "A proposed prompt that names no variable is told what to read" */
  it("leads a prompt that names no variable with what it reads", () => {
    const proposal = proposalOfDraft({
      name: "Refund promised",
      question: "Did the agent promise a refund?",
      reads: "input_output",
      prompt: "Answer true if the agent promised a refund.",
      reasons: [],
    });

    expect(proposal.level).toBe("trace");
    expect(proposal.query).toBe(INPUT_OUTPUT_QUERY);
    expect(proposal.judge).toEqual({
      engine: "decision",
      resultType: "pass_fail",
      prompt: "Read {{input}} and {{output}}.\nAnswer true if the agent promised a refund.",
      failOn: ["true"],
    });
  });
});

describe("proposalSystemPrompt()", () => {
  /** @scenario "The proposal instructions copy the shipped templates" */
  it("carries every shipped yes or no decision template as an example", () => {
    const prompt = proposalSystemPrompt();
    const examples = EVALUATOR_TEMPLATES.filter(
      (template) =>
        template.judge.engine === "decision" && template.judge.resultType === "pass_fail",
    );

    expect(examples.length).toBeGreaterThan(0);
    for (const template of examples) expect(prompt).toContain(JSON.stringify(template.name));
  });
});
