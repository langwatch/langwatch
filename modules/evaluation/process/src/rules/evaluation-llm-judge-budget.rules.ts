/**
 * Fitting the TypeScript LLM judge's content to the evaluator's max tokens setting, the rule
 * langevals' fit_judge_content applies (ADR-238): fields that fit their share stay whole, the
 * rest are cut keeping both ends, and a prompt that leaves no room skips the run.
 */
import {
  cutToEstimatedTokensKeepingEnds,
  estimateTokensFromBytes,
} from "@langwatch/trace-contract";

/** The budget when the setting is unset, and its ceiling, as langevals reads them. */
export const LLM_JUDGE_DEFAULT_MAX_TOKENS = 128_000;
const LLM_JUDGE_MAX_TOKENS_HARD_LIMIT = 1_048_576;
/** A share of the room kept free: an estimate and a joined message are not exact sums. */
const TOKEN_COUNT_SLACK = 0.03;
/** For a field's heading, and for a context's number in the list. */
const FIELD_OVERHEAD_TOKENS = 8;
const CONTEXT_OVERHEAD_TOKENS = 4;
/** Below this much room for the content there is nothing worth judging. */
const MIN_CONTENT_TOKENS = 256;

/** The content a judge reads: the mapped input, output and contexts as text. */
export type LlmJudgeContent = { input: string; output: string; contexts: string[] };

/** The content cut to the budget with the tokens left out, or why nothing fits. */
export type LlmJudgeFittedContent =
  | { kind: "fitted"; content: LlmJudgeContent; omittedTokens: number; budget: number }
  | { kind: "skip"; details: string };

type Field = { key: "input" | "output" | "contexts"; tokens: number };

function contextsTokensOf(contexts: readonly string[]): number {
  return contexts.reduce(
    (sum, context) => sum + estimateTokensFromBytes(context) + CONTEXT_OVERHEAD_TOKENS,
    0,
  );
}

function fieldsOf(content: LlmJudgeContent): Field[] {
  const fields: Field[] = [];
  for (const key of ["input", "output"] as const) {
    const text = content[key];
    if (text) fields.push({ key, tokens: estimateTokensFromBytes(text) + FIELD_OVERHEAD_TOKENS });
  }
  if (content.contexts.length > 0) {
    const tokens = contextsTokensOf(content.contexts) + FIELD_OVERHEAD_TOKENS;
    fields.push({ key: "contexts", tokens });
  }
  return fields.toSorted((a, b) => a.tokens - b.tokens);
}

/** Each context cut to an even part of the share, keeping its own ends. */
function cutContexts({ contexts, share }: { contexts: string[]; share: number }): string[] {
  const each = Math.max(1, Math.floor(share / contexts.length) - CONTEXT_OVERHEAD_TOKENS);
  return contexts.map((text) => cutToEstimatedTokensKeepingEnds({ text, maxTokens: each }));
}

/** The content fitted next to the reserved prompt text inside the evaluator's max tokens. */
export function llmJudgeFittedContentOf({
  content,
  maxTokens,
  reservedTexts,
}: {
  content: LlmJudgeContent;
  maxTokens: number | undefined;
  reservedTexts: readonly string[];
}): LlmJudgeFittedContent {
  const budget = Math.min(
    maxTokens ?? LLM_JUDGE_DEFAULT_MAX_TOKENS,
    LLM_JUDGE_MAX_TOKENS_HARD_LIMIT,
  );
  const reserved = reservedTexts.reduce((sum, text) => sum + estimateTokensFromBytes(text), 0);
  const fields = fieldsOf(content);
  const total = fields.reduce((sum, field) => sum + field.tokens, 0);
  if (reserved + total <= budget) return { kind: "fitted", content, omittedTokens: 0, budget };

  const room = Math.floor((budget - reserved) * (1 - TOKEN_COUNT_SLACK));
  if (room < MIN_CONTENT_TOKENS) {
    const details = `The evaluator prompt takes ${reserved} tokens, which leaves no room for the content within the maximum of ${budget} tokens.`;
    return { kind: "skip", details };
  }

  const fitted: LlmJudgeContent = { ...content };
  let remaining = room;
  let kept = 0;
  fields.forEach((field, position) => {
    const share = Math.floor(remaining / (fields.length - position));
    if (field.tokens <= share) {
      kept += field.tokens;
      remaining -= field.tokens;
      return;
    }
    if (field.key === "contexts") {
      fitted.contexts = cutContexts({ contexts: content.contexts, share });
      kept += contextsTokensOf(fitted.contexts) + FIELD_OVERHEAD_TOKENS;
    } else {
      const maxFieldTokens = share - FIELD_OVERHEAD_TOKENS;
      fitted[field.key] = cutToEstimatedTokensKeepingEnds({
        text: content[field.key],
        maxTokens: maxFieldTokens,
      });
      kept += estimateTokensFromBytes(fitted[field.key]) + FIELD_OVERHEAD_TOKENS;
    }
    remaining -= share;
  });
  return { kind: "fitted", content: fitted, omittedTokens: Math.max(1, total - kept), budget };
}

/** What the judge did not see, for the result details. */
export function llmJudgeOmissionNoteOf({
  omittedTokens,
  budget,
}: {
  omittedTokens: number;
  budget: number;
}): string {
  return `${omittedTokens} tokens were omitted from the middle of the content to fit the maximum of ${budget} tokens.`;
}
