/**
 * Fitting the TypeScript LLM judge's content to its token budget, the rule langevals'
 * fit_judge_content applies (ADR-238): fields that fit their share stay whole, the rest are cut
 * keeping both ends, and a prompt that leaves no room skips the run.
 */
import { pickModelMetadata } from "@langwatch/model-provider-contract";
import {
  cutToEstimatedTokensKeepingEnds,
  estimateTokensFromBytes,
} from "@langwatch/trace-contract";

/** The budget when the setting is unset, and its ceiling, as langevals reads them. */
export const LLM_JUDGE_DEFAULT_MAX_TOKENS = 128_000;
const LLM_JUDGE_MAX_TOKENS_HARD_LIMIT = 1_048_576;
/** Left for the judge's answer inside the model's window (langevals ANSWER_RESERVE_TOKENS). */
export const LLM_JUDGE_ANSWER_RESERVE_TOKENS = 8_192;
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
  | { kind: "skip"; details: string; reason: "evaluator_input_too_large" };

type FieldKey = "input" | "output" | "contexts";
/** `tokens` counts every place the field is sent in: `uses` times its text. */
type Field = { key: FieldKey; tokens: number; uses: number };

/**
 * The judge's token budget: the evaluator's max tokens (the default when unset or 0), capped by
 * the hard limit and by the model's input window less room for the answer (judge_token_budget).
 */
export function llmJudgeTokenBudgetOf({
  maxTokens,
  model,
  mediaTokens = 0,
}: {
  maxTokens: number | undefined;
  model: string | undefined;
  /** What the call's images and audio take of the model's window, beside the text. */
  mediaTokens?: number | undefined;
}): number {
  const budget = Math.min(
    maxTokens || LLM_JUDGE_DEFAULT_MAX_TOKENS,
    LLM_JUDGE_MAX_TOKENS_HARD_LIMIT,
  );
  const window = model === undefined ? undefined : pickModelMetadata(model)?.contextLength;
  if (window === undefined || window <= LLM_JUDGE_ANSWER_RESERVE_TOKENS) return budget;
  return Math.min(budget, Math.max(0, window - LLM_JUDGE_ANSWER_RESERVE_TOKENS - mediaTokens));
}

function contextTokensOf(context: string): number {
  return estimateTokensFromBytes(context) + CONTEXT_OVERHEAD_TOKENS;
}

function contextsTokensOf(contexts: readonly string[]): number {
  return contexts.reduce((sum, context) => sum + contextTokensOf(context), 0);
}

function fieldsOf({
  content,
  usesOf,
}: {
  content: LlmJudgeContent;
  usesOf: (key: FieldKey) => number;
}): Field[] {
  const fields: Field[] = [];
  const add = ({ key, tokens }: { key: FieldKey; tokens: number }) => {
    const uses = Math.max(1, usesOf(key));
    fields.push({ key, uses, tokens: (tokens + FIELD_OVERHEAD_TOKENS) * uses });
  };
  for (const key of ["input", "output"] as const) {
    const text = content[key];
    if (text) add({ key, tokens: estimateTokensFromBytes(text) });
  }
  if (content.contexts.length > 0) {
    add({ key: "contexts", tokens: contextsTokensOf(content.contexts) });
  }
  return fields.toSorted((a, b) => a.tokens - b.tokens);
}

/** One text cut keeping both ends, and the tokens it left out. */
function cutKeepingEnds({ text, maxTokens }: { text: string; maxTokens: number }): {
  text: string;
  omitted: number;
} {
  const cut = cutToEstimatedTokensKeepingEnds({ text, maxTokens: Math.max(1, maxTokens) });
  if (cut === text) return { text, omitted: 0 };
  return { text: cut, omitted: Math.max(1, estimateTokensFromBytes(text) - maxTokens) };
}

/** The whole contexts that fit `room` from one end, in their own order. */
function wholeFromEnd({ contexts, room }: { contexts: readonly string[]; room: number }): string[] {
  const kept: string[] = [];
  let used = 0;
  for (const context of contexts) {
    const size = contextTokensOf(context);
    if (used + size > room) break;
    kept.push(context);
    used += size;
  }
  return kept;
}

/**
 * The contexts cut to `budget` as one list (langevals fit_contexts): whole contexts from the
 * start and from the end, one marker entry for those left out between, and a single context
 * larger than its half cut keeping its own ends.
 */
export function fitContexts({ contexts, budget }: { contexts: string[]; budget: number }): {
  contexts: string[];
  omitted: number;
} {
  if (contextsTokensOf(contexts) <= budget) return { contexts, omitted: 0 };
  const half = Math.floor(budget / 2);
  let head = wholeFromEnd({ contexts, room: half });
  let tail = wholeFromEnd({ contexts: contexts.slice(head.length).toReversed(), room: half });
  tail = tail.toReversed();
  let omitted = 0;
  if (head.length === 0 && tail.length === 0) {
    const first = cutKeepingEnds({ text: contexts[0] ?? "", maxTokens: half });
    head = [first.text];
    omitted += first.omitted;
  }
  if (tail.length === 0 && contexts.length > head.length) {
    const last = cutKeepingEnds({ text: contexts.at(-1) ?? "", maxTokens: half });
    tail = [last.text];
    omitted += last.omitted;
  }
  const middle = contexts.slice(head.length, contexts.length - tail.length);
  omitted += contextsTokensOf(middle);
  if (middle.length === 0) return { contexts: [...head, ...tail], omitted };
  const marker = `[... ${middle.length} contexts, ${omitted} tokens, omitted from the middle to fit the length limit ...]`;
  return { contexts: [...head, marker, ...tail], omitted };
}

/**
 * The content fitted next to the reserved prompt text inside the judge's token budget. A field the
 * template names in several places is sent in each, so its share is split between them.
 */
export function llmJudgeFittedContentOf({
  content,
  budget,
  reservedTexts,
  usesOf = () => 1,
}: {
  content: LlmJudgeContent;
  budget: number;
  reservedTexts: readonly string[];
  /** How many times the template names a field; one it does not name is sent once. */
  usesOf?: (key: FieldKey) => number;
}): LlmJudgeFittedContent {
  const reserved = reservedTexts.reduce((sum, text) => sum + estimateTokensFromBytes(text), 0);
  const fields = fieldsOf({ content, usesOf });
  const total = fields.reduce((sum, field) => sum + field.tokens, 0);
  if (reserved + total <= budget) return { kind: "fitted", content, omittedTokens: 0, budget };

  const room = Math.floor((budget - reserved) * (1 - TOKEN_COUNT_SLACK));
  if (room < MIN_CONTENT_TOKENS) {
    const details = `The evaluator prompt takes ${reserved} tokens, which leaves no room for the content within the maximum of ${budget} tokens.`;
    return { kind: "skip", details, reason: "evaluator_input_too_large" };
  }

  const fitted: LlmJudgeContent = { ...content };
  let remaining = room;
  let omittedTokens = 0;
  fields.forEach((field, position) => {
    const share = Math.floor(remaining / (fields.length - position));
    if (field.tokens <= share) {
      remaining -= field.tokens;
      return;
    }
    const maxTokens = Math.floor(share / field.uses) - FIELD_OVERHEAD_TOKENS;
    if (field.key === "contexts") {
      const cut = fitContexts({ contexts: content.contexts, budget: maxTokens });
      fitted.contexts = cut.contexts;
      omittedTokens += cut.omitted;
    } else {
      const cut = cutKeepingEnds({ text: content[field.key], maxTokens });
      fitted[field.key] = cut.text;
      omittedTokens += cut.omitted;
    }
    remaining -= share;
  });
  return { kind: "fitted", content: fitted, omittedTokens: Math.max(1, omittedTokens), budget };
}

/** A variable the prompt names beside the content, and how often it names it. */
export type LlmJudgeVariable = { name: string; text: string; uses: number };

/** The variables as sent, with the names the judge got cut or not at all. */
export type LlmJudgeFittedVariables = {
  sent: LlmJudgeVariable[];
  cut: string[];
  leftOut: string[];
};

/** Below this much room for one use of a variable, its name stays in the prompt instead. */
const MIN_VARIABLE_TOKENS = 64;

/** What a variable's name takes in the prompt, already counted with the reserved text. */
function placeholderBytesOf(name: string): number {
  return Buffer.byteLength(`{{${name}}}`);
}

/** What filling a variable adds to the prompt that holds its name; negative when it shrinks it. */
function addedTokensOf({ name, text, uses }: LlmJudgeVariable): number {
  return Math.ceil((uses * (Buffer.byteLength(text) - placeholderBytesOf(name))) / 4);
}

/** The variable cut keeping both ends to its share; none when no useful part of it fits. */
function findVariableCutTo({
  variable,
  share,
}: {
  variable: LlmJudgeVariable;
  share: number;
}): LlmJudgeVariable | undefined {
  const maxTokens =
    Math.floor(share / variable.uses) + Math.floor(placeholderBytesOf(variable.name) / 4);
  if (maxTokens < MIN_VARIABLE_TOKENS) return undefined;
  return { ...variable, text: cutKeepingEnds({ text: variable.text, maxTokens }).text };
}

/**
 * The prompt's variables fitted so they never take the content's room: it keeps what it needs, or
 * half. The smallest go first; one that does not fit is cut keeping both ends, and left out only
 * when no useful part of it fits.
 */
export function llmJudgeFittedVariablesOf({
  variables,
  content,
  budget,
  reservedTexts,
  usesOf = () => 1,
}: {
  variables: readonly LlmJudgeVariable[];
  content: LlmJudgeContent;
  budget: number;
  /** What the call sends whatever the variables hold, their names in the prompt included. */
  reservedTexts: readonly string[];
  /** How many times the template names a content field; one it does not name is sent once. */
  usesOf?: (key: FieldKey) => number;
}): LlmJudgeFittedVariables {
  const reserved = reservedTexts.reduce((sum, text) => sum + estimateTokensFromBytes(text), 0);
  const contentTokens = fieldsOf({ content, usesOf }).reduce((sum, field) => sum + field.tokens, 0);
  const total = variables.reduce((sum, variable) => sum + addedTokensOf(variable), 0);
  if (reserved + contentTokens + total <= budget) {
    return { sent: [...variables], cut: [], leftOut: [] };
  }
  // A text no longer than its name is always sent, and gives back the room the name took.
  const freed = variables.reduce((sum, variable) => sum + Math.min(0, addedTokensOf(variable)), 0);
  const room = Math.floor((budget - reserved - freed) * (1 - TOKEN_COUNT_SLACK));
  const contentFloor =
    contentTokens > 0 ? Math.ceil(MIN_CONTENT_TOKENS / (1 - TOKEN_COUNT_SLACK)) : 0;
  let remaining = Math.max(room - contentTokens, Math.min(room / 2, room - contentFloor));

  const fitted: LlmJudgeFittedVariables = { sent: [], cut: [], leftOut: [] };
  const smallestFirst = variables.toSorted((a, b) => addedTokensOf(a) - addedTokensOf(b));
  for (const [position, variable] of smallestFirst.entries()) {
    const tokens = Math.max(0, addedTokensOf(variable));
    const share = remaining / (variables.length - position);
    // Beside an output a variable stays whole while the larger ones keep a useful part; with no
    // output any of them may hold the judged text, so none takes more than its share.
    const later = smallestFirst.slice(position + 1);
    const usefulPart = later.reduce((sum, { uses }) => sum + uses * MIN_VARIABLE_TOKENS, 0);
    const whole = content.output ? Math.max(share, remaining - usefulPart) : share;
    if (tokens === 0 || tokens <= whole) {
      fitted.sent.push(variable);
      remaining -= tokens;
      continue;
    }
    const cut = findVariableCutTo({ variable, share });
    if (!cut) {
      fitted.leftOut.push(variable.name);
      continue;
    }
    fitted.sent.push(cut);
    fitted.cut.push(variable.name);
    remaining -= share;
  }
  return fitted;
}

/** Which variables the judge got cut or not at all, for the result details; empty when none. */
export function llmJudgeVariablesNoteOf({
  cut,
  leftOut,
  budget,
}: Pick<LlmJudgeFittedVariables, "cut" | "leftOut"> & { budget: number }): string {
  const fit = `to fit the maximum of ${budget} tokens`;
  const notes: string[] = [];
  if (leftOut.length > 0) {
    notes.push(`Variables left out of the evaluator prompt ${fit}: ${leftOut.join(", ")}.`);
  }
  if (cut.length > 0) notes.push(`Variables cut in the middle ${fit}: ${cut.join(", ")}.`);
  return notes.join(" ");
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

/** For the stable heading, the section headings and the task's pointers to them. */
const STABLE_OVERHEAD_TOKENS = 64;
/** Below this much room per stable value, the stable block is left out. */
const MIN_STABLE_SECTION_TOKENS = 64;

/**
 * The stable values cut, keeping both ends, to half of the room the text every run sends leaves
 * (the system turn, the task as written), so the cut is the same on every trace (ADR-249).
 */
export function llmJudgeFittedStableOf<Section extends { text: string }>({
  sections,
  budget,
  reservedTexts,
  perTraceContent = true,
}: {
  sections: readonly Section[];
  budget: number;
  reservedTexts: readonly string[];
  /** False when the run has no per-trace content: a block too large to keep may take the room. */
  perTraceContent?: boolean;
}): Section[] {
  if (sections.length === 0) return [];
  const reserved = reservedTexts.reduce((sum, text) => sum + estimateTokensFromBytes(text), 0);
  const room = (budget - reserved - STABLE_OVERHEAD_TOKENS) * (1 - TOKEN_COUNT_SLACK);
  // The per-trace content keeps half the room, and never less than its minimum.
  const contentFloor = Math.ceil(MIN_CONTENT_TOKENS / (1 - TOKEN_COUNT_SLACK));
  const shareOf = (stableRoom: number) =>
    Math.floor(stableRoom / sections.length) - FIELD_OVERHEAD_TOKENS;
  const traceIndependent = shareOf(Math.min(room / 2, room - contentFloor));
  // Only a stable-only run that would otherwise lose the block takes the whole room.
  const share =
    traceIndependent < MIN_STABLE_SECTION_TOKENS && !perTraceContent
      ? shareOf(room)
      : traceIndependent;
  // Too little room for a useful stable block: the run judges as if nothing were stable.
  if (share < MIN_STABLE_SECTION_TOKENS) return [];
  return sections.map((section) =>
    estimateTokensFromBytes(section.text) <= share
      ? section
      : { ...section, text: cutKeepingEnds({ text: section.text, maxTokens: share }).text },
  );
}
