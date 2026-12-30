/**
 * What each candidate is asked, in the prompt's words, and what its answer says: the label and the
 * probability of refuse the bands read (metrics.ts). The classifier sees the text under an
 * `# Input` header (README.md, "What the classifier sees").
 */
import {
  SIGN_UP_DECISION_OPTION_NAMES,
  SIGN_UP_DECISION_QUESTION_ID,
  signUpDecisionTextOf,
  type SignUpDecisionOption,
  type SignUpDecisionPrompt,
} from "./question.ts";
import type { SignUpRow } from "./rows.ts";

export const LLM_CATEGORY_EVALUATOR = "langevals/llm_category";

/** The evaluation's name in the trace; the verdict is logged under the row's own metric. */
export const EVALUATION_NAME = SIGN_UP_DECISION_QUESTION_ID;

export type LlmCategorySettings = Readonly<{
  model: string;
  prompt: string;
  categories: readonly { name: string; description: string }[];
}>;

/** The judge's settings: the candidate's model, and the prompt's instructions and options. */
export function llmCategorySettingsOf({
  model,
  prompt,
}: {
  model: string;
  prompt: SignUpDecisionPrompt;
}): LlmCategorySettings {
  return {
    model,
    prompt: prompt.instructions,
    categories: prompt.options.map(({ name, description }) => ({ name, description })),
  };
}

/** The evaluator's data: the row as production writes it, mapped to the judge's input. */
export function evaluationDataOf({ row }: { row: SignUpRow }): { input: string } {
  const { door, email, name, companyName } = row;
  return { input: signUpDecisionTextOf({ door, email, name, companyName }) };
}

/** What the evaluate route answers; the SDK's `EvaluationResult` fits it. */
export type EvaluationReply = Readonly<{
  status: "processed" | "skipped" | "error";
  label?: string | null | undefined;
  details?: string | null | undefined;
}>;

export type Verdict =
  | Readonly<{
      kind: "answered";
      label: SignUpDecisionOption;
      /** Known to a whole percent from an Instant Evals answer; null from a plain LLM judge. */
      refuseProbability: number | null;
      /** The gateway's raw probability, read as production reads it: no rounding to allow for. */
      exact?: true;
    }>
  | Readonly<{
      kind: "no_answer";
      reason: "error" | "skipped" | "unknown_label";
      details: string;
    }>;

/** Instant Evals words a category answer as "Instant Evals: <label>, <n>% confident". */
const CONFIDENCE_LINE = /^Instant Evals: (\S+), (\d{1,3})% confident/;
/** A whole-percent confidence puts the raw probability production reads within this of it. */
export const CONFIDENCE_ROUNDING = 0.005;

/**
 * The probability of `refuse` from the answer's label and its confidence. With two options the
 * other side is one minus the label's, so an `allow` at 80% reads as refuse at 0.2.
 */
export function refuseProbabilityOf({
  label,
  details,
}: {
  label: string;
  details: string | null | undefined;
}): number | null {
  const match = CONFIDENCE_LINE.exec(details ?? "");
  if (!match || match[1] !== label) return null;
  const confidence = Number(match[2]) / 100;
  if (confidence > 1) return null;
  return label === "refuse" ? confidence : Math.round((1 - confidence) * 100) / 100;
}

/** The candidate's label and probability of refuse, or why there is none. */
export function verdictOf({ reply }: { reply: EvaluationReply }): Verdict {
  if (reply.status !== "processed") {
    return { kind: "no_answer", reason: reply.status, details: reply.details ?? "" };
  }
  const label = SIGN_UP_DECISION_OPTION_NAMES.find((name) => name === reply.label);
  if (!label) {
    return { kind: "no_answer", reason: "unknown_label", details: `label "${reply.label ?? ""}"` };
  }
  const refuseProbability = refuseProbabilityOf({ label, details: reply.details });
  return { kind: "answered", label, refuseProbability };
}

export type Evaluate = (
  slug: string,
  options: { data: Record<string, unknown>; settings: Record<string, unknown>; name: string },
) => Promise<EvaluationReply>;

/** Asks one candidate about one row. A thrown call is a no-answer, never a crash of the run. */
export async function askDecisionModel({
  evaluate,
  row,
  model,
  prompt,
}: {
  evaluate: Evaluate;
  row: SignUpRow;
  model: string;
  prompt: SignUpDecisionPrompt;
}): Promise<Verdict> {
  try {
    const reply = await evaluate(LLM_CATEGORY_EVALUATOR, {
      data: evaluationDataOf({ row }),
      settings: { ...llmCategorySettingsOf({ model, prompt }) },
      name: EVALUATION_NAME,
    });
    return verdictOf({ reply });
  } catch (error) {
    const details = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return { kind: "no_answer", reason: "error", details: details.slice(0, 300) };
  }
}
