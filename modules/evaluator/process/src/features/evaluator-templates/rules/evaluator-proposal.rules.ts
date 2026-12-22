/**
 * Turns the draft a model writes from a plain description into an evaluation the editor opens:
 * the model picks what to read and words the question, the statement and judge shape come from
 * here, as the shipped templates have them. ADR-265.
 * @see modules/evaluator/specs/evaluator-templates.feature
 */
import type { EvaluatorProposal, EvaluatorTemplate } from "@langwatch/evaluator-contract";
import { z } from "zod";

import { CONVERSATION_QUERY } from "./conversation-templates.rules.ts";
import { EVALUATOR_TEMPLATES } from "./evaluator-templates.rules.ts";
import { INPUT_OUTPUT_QUERY, TRACE_DIGEST_QUERY } from "./trace-templates.rules.ts";

const READS = {
  input_output: { level: "trace", query: INPUT_OUTPUT_QUERY, variables: ["input", "output"] },
  whole_trace: { level: "trace", query: TRACE_DIGEST_QUERY, variables: ["trace"] },
  conversation: { level: "conversation", query: CONVERSATION_QUERY, variables: ["conversation"] },
} as const;

/** What the model writes: a name, a question, what to read and the judge's prompt. */
export const evaluatorProposalDraftSchema = z.object({
  name: z.string().min(1).max(80),
  question: z.string().min(1).max(300),
  reads: z.enum(["input_output", "whole_trace", "conversation"]),
  prompt: z.string().min(1).max(4000),
  reasons: z.array(z.string().min(1).max(64)).max(8),
});
export type EvaluatorProposalDraft = z.infer<typeof evaluatorProposalDraftSchema>;

/** A reason as a code: lowercase words joined by underscores. */
function reasonCodeOf(reason: string): string {
  return reason
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
}

/** The draft as an evaluation: a yes or no question on the decision model, true failing. */
export function proposalOfDraft(draft: EvaluatorProposalDraft): EvaluatorProposal {
  const reads = READS[draft.reads];
  const named = reads.variables.some((variable) => draft.prompt.includes(`{{${variable}}}`));
  const lead = `Read ${reads.variables.map((variable) => `{{${variable}}}`).join(" and ")}.`;
  const reasons = [...new Set(draft.reasons.map(reasonCodeOf).filter((code) => code.length > 0))];
  return {
    name: draft.name.trim(),
    question: draft.question.trim(),
    level: reads.level,
    query: reads.query,
    judge: {
      engine: "decision",
      resultType: "pass_fail",
      prompt: named ? draft.prompt.trim() : `${lead}\n${draft.prompt.trim()}`,
      failOn: ["true"],
      ...(reasons.length > 0 ? { reasons } : {}),
    },
  };
}

/** The shipped yes or no decision templates, one JSON line each, as examples to copy. */
function examplesOf(templates: readonly EvaluatorTemplate[]): string[] {
  return templates.flatMap(({ name, question, judge }) =>
    judge.engine === "decision" && judge.resultType === "pass_fail"
      ? [JSON.stringify({ name, question, prompt: judge.prompt })]
      : [],
  );
}

/** The instructions the model reads, with the shipped yes or no templates as examples. */
export function proposalSystemPrompt(): string {
  const examples = examplesOf(EVALUATOR_TEMPLATES);
  return [
    "You are Langy, LangWatch's assistant. A user describes what good or bad looks like for their AI agent.",
    "Propose one online evaluation that checks it on every trace or conversation.",
    "reads: input_output reads {{input}} and {{output}} of one call; whole_trace reads {{trace}}, the",
    "whole trace with its tool calls; conversation reads {{conversation}}, every turn of a conversation.",
    "prompt: start with 'Read {{variable}}.', then 'Answer true if' the bad case, then 'Answer false if'.",
    "A true answer fails the evaluation. reasons: up to 5 short snake_case codes for why it failed.",
    "name: at most 5 words, sentence case. question: one plain question a reader understands.",
    "Write in British English, without dashes as punctuation. Examples:",
    ...examples,
  ].join("\n");
}
