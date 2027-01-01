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
  name: z.string().trim().min(1).max(80),
  question: z.string().trim().min(1).max(300),
  reads: z.enum(["input_output", "whole_trace", "conversation"]),
  prompt: z.string().trim().min(1).max(4000),
});
export type EvaluatorProposalDraft = z.infer<typeof evaluatorProposalDraftSchema>;

const PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g;

/**
 * The draft's prompt, naming only what its query selects: the editor refuses to save any other
 * placeholder, so one the model made up becomes plain words. With none left, a lead names them.
 */
function promptReading({ prompt, variables }: { prompt: string; variables: readonly string[] }) {
  const worded = prompt.replace(PLACEHOLDER, (_placeholder, name: string) =>
    variables.includes(name) ? `{{${name}}}` : name,
  );
  if (variables.some((variable) => worded.includes(`{{${variable}}}`))) return worded;
  return `Read ${variables.map((variable) => `{{${variable}}}`).join(" and ")}.\n${worded}`;
}

/** The draft as an evaluation: a yes or no question on the decision model, true failing. */
export function proposalOfDraft(draft: EvaluatorProposalDraft): EvaluatorProposal {
  const reads = READS[draft.reads];
  return {
    name: draft.name,
    question: draft.question,
    level: reads.level,
    query: reads.query,
    judge: {
      engine: "decision",
      resultType: "pass_fail",
      prompt: promptReading({ prompt: draft.prompt, variables: reads.variables }),
      failOn: ["true"],
    },
  };
}

/** What a shipped template's prompt reads, in the words a draft uses. */
function readsOf(prompt: string): keyof typeof READS {
  if (prompt.includes("{{conversation}}")) return "conversation";
  return prompt.includes("{{trace}}") ? "whole_trace" : "input_output";
}

/** The shipped yes or no decision templates as whole answers, one JSON line each, to copy. */
export function proposalExamplesOf(
  templates: readonly EvaluatorTemplate[],
): EvaluatorProposalDraft[] {
  return templates.flatMap(({ name, question, judge }) =>
    judge.engine === "decision" && judge.resultType === "pass_fail"
      ? [{ name, question, reads: readsOf(judge.prompt), prompt: judge.prompt }]
      : [],
  );
}

/**
 * The instructions the model reads, with the shipped yes or no templates as examples. They name
 * the answer's fields, since OpenAI is asked for JSON and never sent the schema (ADR-236).
 */
export function proposalSystemPrompt(): string {
  const examples = proposalExamplesOf(EVALUATOR_TEMPLATES).map((example) =>
    JSON.stringify(example),
  );
  return [
    "You are Langy, LangWatch's assistant. A user describes what good or bad looks like for their AI agent.",
    "Propose one online evaluation that checks it on every trace or conversation.",
    "The proposal is a JSON object with four text fields, all required: name, question, reads and prompt.",
    "reads: input_output reads {{input}} and {{output}} of one call; whole_trace reads {{trace}}, the",
    "whole trace with its tool calls; conversation reads {{conversation}}, every turn of a conversation.",
    "When the question is about what was said, pick input_output for one answer, or conversation when",
    "it takes several turns. Pick whole_trace only when the question asks about tool calls, or checks",
    "the agent against something it looked up, such as a policy or a document.",
    "prompt: start with 'Read {{variable}}.', then 'Answer true if' the bad case, then 'Answer false if'.",
    "A true answer fails the evaluation.",
    "name: at most 5 words, sentence case. question: one plain question a reader understands.",
    "When an example already checks what the user describes, answer with that example as it is.",
    "Write in British English, without dashes as punctuation. Examples:",
    ...examples,
  ].join("\n");
}
