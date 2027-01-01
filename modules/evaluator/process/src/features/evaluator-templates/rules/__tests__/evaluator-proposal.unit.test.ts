/**
 * Building the evaluation Langy proposes from the draft a model writes.
 * @see modules/evaluator/specs/evaluator-templates.feature
 */
import { evaluatorProposalSchema } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { CONVERSATION_QUERY } from "../conversation-templates.rules.ts";
import {
  evaluatorProposalDraftSchema,
  proposalExamplesOf,
  proposalOfDraft,
  proposalSystemPrompt,
} from "../evaluator-proposal.rules.ts";
import { EVALUATOR_TEMPLATES } from "../evaluator-templates.rules.ts";
import { INPUT_OUTPUT_QUERY } from "../trace-templates.rules.ts";

describe("proposalOfDraft()", () => {
  /** @scenario "A description becomes a yes or no evaluation on what it reads" */
  it("builds a conversation evaluation that fails on true", () => {
    const proposal = proposalOfDraft({
      name: "Wrong opening hours",
      question: "Did the agent give opening hours the store does not have?",
      reads: "conversation",
      prompt: "Read {{conversation}}.\nAnswer true if the agent made up opening hours.",
    });

    expect(evaluatorProposalSchema.parse(proposal)).toEqual(proposal);
    expect(proposal.level).toBe("conversation");
    expect(proposal.query).toBe(CONVERSATION_QUERY);
    expect(proposal.judge).toEqual({
      engine: "decision",
      resultType: "pass_fail",
      prompt: "Read {{conversation}}.\nAnswer true if the agent made up opening hours.",
      failOn: ["true"],
    });
  });

  /** @scenario "A proposed prompt that names no variable is told what to read" */
  it("leads a prompt that names no variable with what it reads", () => {
    const proposal = proposalOfDraft({
      name: "Refund promised",
      question: "Did the agent promise a refund?",
      reads: "input_output",
      prompt: "Answer true if the agent promised a refund.",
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

describe("proposalOfDraft() given a prompt naming what its query does not select", () => {
  const promptOf = ({ prompt }: { prompt: string }) => {
    const { judge } = proposalOfDraft({
      name: "Refund promised",
      question: "Did the agent promise a refund?",
      reads: "conversation",
      prompt,
    });
    return "prompt" in judge ? judge.prompt : undefined;
  };

  /** @scenario "A proposed prompt names only what its query selects" */
  it("leads with what it reads and keeps the other name as a word", () => {
    expect(promptOf({ prompt: "Read {{input}}. Answer true if a refund was promised." })).toBe(
      "Read {{conversation}}.\nRead input. Answer true if a refund was promised.",
    );
  });

  it("adds no lead when the prompt names what it reads too, spaced or not", () => {
    expect(promptOf({ prompt: "Read {{ conversation }} and {{ output }}." })).toBe(
      "Read {{conversation}} and output.",
    );
  });
});

describe("proposalSystemPrompt()", () => {
  /** @scenario "The proposal instructions say which JSON fields to answer with" */
  it("asks for JSON and names every field and what can be read", () => {
    const prompt = proposalSystemPrompt();
    const { shape } = evaluatorProposalDraftSchema;

    expect(prompt).toContain(
      "JSON object with four text fields, all required: name, question, reads and prompt",
    );
    expect(Object.keys(shape).toSorted()).toEqual(["name", "prompt", "question", "reads"]);
    for (const reads of shape.reads.options) expect(prompt).toContain(`${reads} reads`);
  });

  /** @scenario "A question about what was said reads the words, not the whole trace" */
  it("keeps the whole trace for a question about tool calls or what they returned", () => {
    const prompt = proposalSystemPrompt().replaceAll("\n", " ");

    expect(prompt).toContain(
      "about what was said, pick input_output for one answer, or conversation when it takes several turns.",
    );
    expect(prompt).toContain(
      "Pick whole_trace only when the question asks about tool calls, or checks the agent against something it looked up, such as a policy or a document.",
    );
  });

  /** @scenario "Describing what a shipped template checks proposes that template's words" */
  it("asks for an example as it is when it already checks what is described", () => {
    const prompt = proposalSystemPrompt();

    expect(prompt).toContain(
      "When an example already checks what the user describes, answer with that example as it is.",
    );
    expect(proposalExamplesOf(EVALUATOR_TEMPLATES).map(({ name }) => name)).toContain(
      "Replies in the right language",
    );
  });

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

  /** @scenario "Every example is a whole answer" */
  it("shows every example as an answer the schema accepts, reading what its prompt names", () => {
    const examples = proposalExamplesOf(EVALUATOR_TEMPLATES);
    const prompt = proposalSystemPrompt();

    expect(new Set(examples.map(({ reads }) => reads))).toContain("conversation");
    for (const example of examples) {
      expect(evaluatorProposalDraftSchema.parse(example)).toEqual(example);
      expect(prompt).toContain(JSON.stringify(example));
      expect(example.reads === "conversation").toBe(example.prompt.includes("{{conversation}}"));
    }
  });
});
