/**
 * What the eval asks each candidate and how it reads the answer, from the file production reads,
 * so both ask the same thing. Through `langevals/llm_category` the classifier sees the text under
 * an `# Input` header (README.md, "What the classifier sees").
 */
import {
  SIGN_UP_DECISION_QUESTION,
  signUpDecisionAnswerOf,
  signUpDecisionTextOf,
  type SignUpDecisionOption,
} from "./question.ts";
import type { SignUpRow } from "./rows.ts";

export const LLM_CATEGORY_EVALUATOR = "langevals/llm_category";

/** The evaluation's name in the trace; the verdict is logged under the row's own metric. */
export const EVALUATION_NAME = SIGN_UP_DECISION_QUESTION.id;

export type LlmCategorySettings = Readonly<{
  model: string;
  prompt: string;
  categories: readonly { name: string; description: string }[];
}>;

/** The judge's settings: the candidate's model, and the question's instructions and options. */
export function llmCategorySettingsOf({ model }: { model: string }): LlmCategorySettings {
  return {
    model,
    prompt: SIGN_UP_DECISION_QUESTION.instructions,
    categories: SIGN_UP_DECISION_QUESTION.options.map(({ name, description }) => ({
      name,
      description,
    })),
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
      /** Read at the run's threshold; with a probability, read it through `answerAt` instead. */
      answer: SignUpDecisionOption;
      label: string;
      /** Known to a whole percent from an Instant Evals answer; null from a plain LLM judge. */
      refuseProbability: number | null;
    }>
  | Readonly<{
      kind: "no_answer";
      reason: "error" | "skipped" | "unknown_label";
      details: string;
    }>;

const OPTION_NAMES: readonly string[] = SIGN_UP_DECISION_QUESTION.options.map(({ name }) => name);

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

/** The candidate's answer at `refuseAt`, the way production reads it, or why there is none. */
export function verdictOf({
  reply,
  refuseAt,
}: {
  reply: EvaluationReply;
  refuseAt: number;
}): Verdict {
  if (reply.status !== "processed") {
    return { kind: "no_answer", reason: reply.status, details: reply.details ?? "" };
  }
  const label = reply.label ?? "";
  if (!OPTION_NAMES.includes(label)) {
    return { kind: "no_answer", reason: "unknown_label", details: `label "${label}"` };
  }
  const refuseProbability = refuseProbabilityOf({ label, details: reply.details });
  const answer =
    refuseProbability === null
      ? (label as SignUpDecisionOption)
      : signUpDecisionAnswerOf({ refuseProbability, refuseAt });
  return { kind: "answered", answer, label, refuseProbability };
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
  refuseAt,
}: {
  evaluate: Evaluate;
  row: SignUpRow;
  model: string;
  refuseAt: number;
}): Promise<Verdict> {
  try {
    const reply = await evaluate(LLM_CATEGORY_EVALUATOR, {
      data: evaluationDataOf({ row }),
      settings: { ...llmCategorySettingsOf({ model }) },
      name: EVALUATION_NAME,
    });
    return verdictOf({ reply, refuseAt });
  } catch (error) {
    const details = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return { kind: "no_answer", reason: "error", details: details.slice(0, 300) };
  }
}
