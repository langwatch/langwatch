/**
 * A score judge that answers with a list: the model gives each item a verdict and a reason, and
 * the score is computed here from the verdicts, so no model does the arithmetic.
 * @see modules/evaluator/specs/ragas-judges.feature
 */
import { convertTo } from "@langwatch/dataset-contract";
import {
  LIST_SCORE_FORMULAS,
  type ListScoreFormula,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { z } from "zod";

import {
  averagePrecisionOf,
  claimsScoreOf,
  coverageAndBrevityOf,
  shareOf,
} from "./evaluation-list-score.rules.ts";
import { toLangevalsContexts } from "./langevals-contexts.rules.ts";

/** What a judge's settings say of its list; a judge that names no formula answers a number. */
export type LlmJudgeListSettings = {
  scoreFromList?: ListScoreFormula | undefined;
  /** Skip an output that says it does not know, when almost nothing in it passes. */
  skipDontKnow?: true | undefined;
};

const listItemSchema = z.object({
  item: z.string().describe("The item, word for word as you judged it."),
  reason: z.string().describe("Why it passes or fails, in one sentence, written before passes."),
  passes: z.boolean().describe("Whether the item passes, as the instructions define it."),
});
const contextItemSchema = z.object({
  context: z.number().int().describe("The number of the context."),
  reason: z.string().describe("Why it passes or fails, in one sentence, written before passes."),
  passes: z.boolean().describe("Whether the context passes, as the instructions define it."),
});
type ListItem = z.infer<typeof listItemSchema>;
type ContextItem = z.infer<typeof contextItemSchema>;

export type LlmJudgeListVerdict =
  | { items: ListItem[]; expected_items?: ListItem[]; says_dont_know?: boolean }
  | { contexts: ContextItem[] };

export function llmJudgeListSettingsOf(
  settings: Record<string, unknown> | undefined,
): LlmJudgeListSettings {
  const formula = LIST_SCORE_FORMULAS.find((name) => name === settings?.score_from_list);
  if (!formula) return {};
  return {
    scoreFromList: formula,
    ...(settings?.skip_dont_know === true ? { skipDontKnow: true as const } : {}),
  };
}

/** The verdict tool's arguments for a list judge. */
export function llmJudgeListSchemaOf({
  scoreFromList,
  skipDontKnow,
}: Readonly<{
  scoreFromList: ListScoreFormula;
  skipDontKnow?: true | undefined;
}>): z.ZodType<LlmJudgeListVerdict> {
  if (scoreFromList === "average_precision") {
    return z.object({
      contexts: z.array(contextItemSchema).describe("One entry per context, in order."),
    });
  }
  const items = z.array(listItemSchema);
  if (scoreFromList === "recall" || scoreFromList === "f1") {
    return z.object({
      items: items.describe("The claims of the answer, each with its verdict."),
      expected_items: items.describe("The claims of the expected answer, each with its verdict."),
    });
  }
  const list = { items: items.describe("Every item, each with its verdict.") };
  if (!skipDontKnow) return z.object(list);
  return z.object({
    ...list,
    says_dont_know: z
      .boolean()
      .describe("Whether the output only says it does not know, found nothing or cannot help."),
  });
}

/** Below this score an output that says it does not know is skipped, not failed. */
const DONT_KNOW_BELOW = 0.1;

function linesOf(items: readonly ListItem[]): string {
  return items
    .map(({ item, reason, passes }) => `${passes ? "Pass" : "Fail"}: "${item}"\n${reason}`)
    .join("\n\n");
}

const verdictsOf = (items: readonly { passes: boolean }[]) => items.map(({ passes }) => passes);

const skipped = (details: string): SingleEvaluationResult => ({ status: "skipped", details });

const scored = ({ score, details }: { score: number; details: string }) => ({
  status: "processed" as const,
  score,
  details,
});

/**
 * The precision over the contexts, which needs a verdict on every one: a judge that left one out
 * is an error, since a guess for the missing rank would move the score.
 */
function contextsResultOf({
  items,
  count,
}: {
  items: readonly ContextItem[];
  count: number;
}): SingleEvaluationResult {
  const byNumber = new Map(items.map((item) => [item.context, item]));
  const ranked = Array.from({ length: count }, (_, index) => byNumber.get(index + 1)).filter(
    (item) => item !== undefined,
  );
  if (ranked.length !== count) {
    return {
      status: "error",
      error_type: "JudgeAnswerIncomplete",
      details: `The judge gave a verdict on ${ranked.length} of ${count} contexts. Run it again, or pick another model.`,
      traceback: [],
    };
  }
  const details = ranked
    .map(
      ({ context, reason, passes }) => `${passes ? "Pass" : "Fail"}: context ${context}\n${reason}`,
    )
    .join("\n\n");
  return scored({ score: averagePrecisionOf(verdictsOf(ranked)), details });
}

/** A field's text as the prompt was filled with it: a list or an object is its JSON. */
function textOf(value: unknown): string {
  const text = convertTo(value, "string");
  return typeof text === "string" ? text : "";
}

/** The result of a list verdict, before its cost: the score, with each item in the details. */
export function llmJudgeListResultOf({
  scoreFromList,
  verdict,
  data,
}: {
  scoreFromList: ListScoreFormula;
  verdict: LlmJudgeListVerdict;
  /** The run's own fields: how many contexts there were, and the texts a length is read from. */
  data: Record<string, unknown>;
}): SingleEvaluationResult {
  const contexts = toLangevalsContexts(data.contexts) ?? [];
  if ("contexts" in verdict) {
    return contextsResultOf({ items: verdict.contexts, count: contexts.length });
  }
  const { items, expected_items: expectedItems = [], says_dont_know: saysDontKnow } = verdict;
  if (scoreFromList === "precision" || scoreFromList === "recall" || scoreFromList === "f1") {
    const score = claimsScoreOf({
      formula: scoreFromList,
      output: verdictsOf(items),
      expected: verdictsOf(expectedItems),
    });
    const sides = [
      `# Claims in the output\n${linesOf(items)}`,
      ...(scoreFromList === "precision"
        ? []
        : [`# Claims in the expected output\n${linesOf(expectedItems)}`]),
    ];
    return scored({ score, details: sides.join("\n\n") });
  }
  if (items.length === 0) return skipped("The judge found nothing in the content to score");
  if (scoreFromList === "coverage_and_brevity") {
    const { score, coverage, brevity } = coverageAndBrevityOf({
      verdicts: verdictsOf(items),
      summary: textOf(data.output),
      source: contexts.join("\n"),
    });
    const parts = `Questions answered: ${coverage.toFixed(2)}\nShorter than the source by: ${brevity.toFixed(2)}`;
    return scored({ score, details: `${parts}\n\n${linesOf(items)}` });
  }
  const score = shareOf(verdictsOf(items));
  if (saysDontKnow && score < DONT_KNOW_BELOW) {
    return skipped("The output says it does not know, so it is not scored");
  }
  return scored({ score, details: linesOf(items) });
}
