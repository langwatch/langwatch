/**
 * What one call of a draft's engine costs, from the bytes it sends: an LLM judge at the project's
 * cost rule for its model or else the catalogue rate, a decision model at the hosted Instant
 * Evals rate or a routed call's average, code and query at nothing.
 * @see dev/docs/adr/243-online-evaluation-cost-estimate.md
 */
import type { OnlineEvaluationEstimateInput } from "@langwatch/evaluation-contract";
import {
  estimateInstantEvalRequestTokens,
  type InstantEvalQuestion,
  instantEvalCostUsd,
  instantEvalPriceUsd,
  instantEvalRoutedAverageCostUsd,
} from "@langwatch/instant-eval-judge-contract";

import { llmJudgeTokenBudgetOf } from "../../../rules/evaluation-llm-judge-budget.rules.ts";

/** The judge's system framing and verdict tool, sent on every call beside the content. */
export const LLM_JUDGE_FRAMING_TOKENS = 250;
/** What a judge answers with: its reasoning and the verdict. */
export const LLM_JUDGE_ANSWER_TOKENS = 150;
/** The most text a decision call is sized from: past its 32k-token state budget, which cuts it. */
const DECISION_TEXT_BYTES_CAP = 256_000;
const BYTES_PER_TOKEN = 4;

type Engine = OnlineEvaluationEstimateInput["engine"];

/** Whether an engine's call is priced from what it sends, so a sample of matches is read. */
export function engineReadsContent(engine: Engine): boolean {
  return engine.kind === "llm_judge" || engine.kind === "decision";
}

/**
 * The model calls a day the matches make: one per sampled match, none for the query engine,
 * whose result is a column of the query itself (ADR-247).
 */
export function estimateCallsOf({
  engine,
  matched,
  sample,
}: {
  engine: Engine;
  matched: Readonly<{ perDay: number; isAtLeast: boolean }>;
  sample: number | undefined;
}): { perDay: number; isAtLeast: boolean } {
  if (engine.kind === "query") return { perDay: 0, isAtLeast: false };
  return { perDay: matched.perDay * (sample ?? 1), isAtLeast: matched.isAtLeast };
}

/** What one call costs, how it was priced, and the input tokens it was priced at. */
export type EstimateCallPrice = Readonly<{
  costPerCallUsd: number | null;
  basis:
    | "model_rate"
    | "decision_rate"
    | "routed_decision_average"
    | "routed_judge_price"
    | "no_model_call"
    | "own_model"
    | "unpriced";
  tokensPerCall: number | null;
}>;

/** A model's price for one call; null when neither a project rule nor the catalogue names it. */
/** A call whose price is not known: its engine has no rate, or its size could not be read. */
export const UNPRICED_CALL: EstimateCallPrice = {
  costPerCallUsd: null,
  basis: "unpriced",
  tokensPerCall: null,
};

export type PriceModelCall = (input: {
  model: string;
  promptTokens: number;
  completionTokens: number;
}) => number | null;

/** One call's price for the draft's engine, from the bytes its variables carry. */
export function priceEstimateCall({
  engine,
  textBytes,
  isRouted,
  isOwnModel = false,
  routedJudge,
  priceModelCall,
}: {
  engine: Engine;
  textBytes: number;
  /** The judge would route this decision call (ADR-190 decision 14). */
  isRouted: boolean;
  /**
   * The call runs on the organization's own decision model, which its provider bills, not us: it
   * is never priced at the hosted rate.
   */
  isOwnModel?: boolean;
  /** The judge's own expected charge for a call on the `llm_judge` route (ADR-190 decision 3). */
  routedJudge?: Readonly<{ priceUsd: number; judgedTokens: number }> | undefined;
  priceModelCall: PriceModelCall;
}): EstimateCallPrice {
  const promptBytes = Buffer.byteLength(engine.prompt ?? "", "utf8");
  switch (engine.kind) {
    case "code":
    case "query":
      return { costPerCallUsd: 0, basis: "no_model_call", tokensPerCall: null };
    case "decision":
      if (isOwnModel) {
        return {
          costPerCallUsd: null,
          basis: "own_model",
          tokensPerCall: estimateInstantEvalRequestTokens(
            estimatedDecisionCallOf({ engine, textBytes }),
          ),
        };
      }
      if (routedJudge) {
        return {
          costPerCallUsd: routedJudge.priceUsd,
          basis: "routed_judge_price",
          tokensPerCall: routedJudge.judgedTokens,
        };
      }
      return isRouted
        ? priceRoutedDecisionCall({ engine, textBytes })
        : priceDecisionCall({ engine, textBytes });
    case "llm_judge":
      return priceJudgeCall({ engine, textBytes: textBytes + promptBytes, priceModelCall });
    case "agent":
    case "specialised":
      return UNPRICED_CALL;
  }
}

function priceJudgeCall({
  engine,
  textBytes,
  priceModelCall,
}: {
  engine: Engine;
  textBytes: number;
  priceModelCall: PriceModelCall;
}): EstimateCallPrice {
  const budget = llmJudgeTokenBudgetOf({ maxTokens: undefined, model: engine.model });
  const promptTokens =
    Math.min(Math.ceil(textBytes / BYTES_PER_TOKEN), budget) + LLM_JUDGE_FRAMING_TOKENS;
  if (engine.model === undefined) {
    return { costPerCallUsd: null, basis: "unpriced", tokensPerCall: promptTokens };
  }
  const model = engine.model;
  const priced = [model, model.slice(model.indexOf("/") + 1)]
    .map((name) =>
      priceModelCall({ model: name, promptTokens, completionTokens: LLM_JUDGE_ANSWER_TOKENS }),
    )
    .find((cost) => cost !== null);
  return priced === undefined || priced === null
    ? { costPerCallUsd: null, basis: "unpriced", tokensPerCall: promptTokens }
    : { costPerCallUsd: priced, basis: "model_rate", tokensPerCall: promptTokens };
}

/** The text and questions a decision call is priced from, as large as the real ones. */
export function estimatedDecisionCallOf({
  engine,
  textBytes,
}: {
  engine: Engine;
  textBytes: number;
}): { text: string; questions: InstantEvalQuestion[] } {
  const instructions = engine.prompt ?? "";
  return {
    text: "x".repeat(Math.min(textBytes, DECISION_TEXT_BYTES_CAP)),
    questions: Array.from({ length: engine.questions ?? 1 }, (_, index) => ({
      id: `q${index}`,
      kind: "boolean",
      instructions,
    })),
  };
}

/**
 * The same stand-ins with the kinds the check asks, for the judge's route plan: a kind the table
 * does not route is charged as the single call, and a routed kind takes its own slot.
 */
export function estimatedJudgeCallOf(call: { engine: Engine; textBytes: number }): {
  text: string;
  questions: InstantEvalQuestion[];
} {
  const { text, questions } = estimatedDecisionCallOf(call);
  const kinds = call.engine.questionKinds ?? [];
  return {
    text,
    questions: questions.map((question, at): InstantEvalQuestion => {
      const { id, instructions } = question;
      switch (kinds[at]) {
        case "score":
          return { id, kind: "score", instructions, range: { min: 1, max: 5 } };
        case "category":
          return {
            id,
            kind: "category",
            instructions,
            options: [
              { name: "a", description: "a" },
              { name: "b", description: "b" },
            ],
          };
        default:
          return question;
      }
    }),
  };
}

function priceDecisionCall(call: { engine: Engine; textBytes: number }): EstimateCallPrice {
  const inputTokens = estimateInstantEvalRequestTokens(estimatedDecisionCallOf(call));
  const costUsd = instantEvalCostUsd({ inputTokens });
  return {
    costPerCallUsd: instantEvalPriceUsd({ costUsd }),
    basis: "decision_rate",
    tokensPerCall: inputTokens,
  };
}

/** The routed average over the text once per question, as a routed run's estimate counts it. */
function priceRoutedDecisionCall(call: { engine: Engine; textBytes: number }): EstimateCallPrice {
  const { text, questions } = estimatedDecisionCallOf(call);
  const judgedTokens = questions.reduce(
    (sum, question) => sum + estimateInstantEvalRequestTokens({ text, questions: [question] }),
    0,
  );
  const costUsd = instantEvalRoutedAverageCostUsd({ judgedTokens });
  return {
    costPerCallUsd: instantEvalPriceUsd({ costUsd }),
    basis: "routed_decision_average",
    tokensPerCall: judgedTokens,
  };
}
