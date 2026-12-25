/**
 * What one call of a draft's engine costs, from the bytes it sends: an LLM judge at the model's
 * rate, a decision model at Instant's rate or its route's, PII detection per character, code and
 * query at nothing. @see dev/docs/adr/243-online-evaluation-cost-estimate.md
 */
import { PII_REDACTION_NANO_USD_PER_CHARACTER } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { OnlineEvaluationEstimateInput } from "@langwatch/evaluation-contract";
import {
  estimateInstantEvalRequestTokens,
  type InstantEvalQuestion,
  instantEvalCostUsd,
  instantEvalPriceUsd,
  instantEvalRoutedAverageCostUsd,
} from "@langwatch/instant-eval-judge-contract";
import { pickServedModelMetadata } from "@langwatch/model-provider-contract";

import {
  JUDGE_AUDIO_TOKENS_PER_SECOND,
  JUDGE_IMAGE_TOKENS,
  JUDGE_MEDIA_MAX_FILES,
} from "../../../rules/evaluation-judge-media.rules.ts";
import { llmJudgeTokenBudgetOf } from "../../../rules/evaluation-llm-judge-budget.rules.ts";
import type { EstimateMedia } from "./online-evaluation-estimate.rules.ts";

/** The judge's system framing and verdict tool, sent on every call beside the content. */
export const LLM_JUDGE_FRAMING_TOKENS = 250;
/** What a judge answers with: its reasoning and the verdict. */
export const LLM_JUDGE_ANSWER_TOKENS = 150;
/** The most text a decision call is sized from: past its 32k-token state budget, which cuts it. */
const DECISION_TEXT_BYTES_CAP = 256_000;
const BYTES_PER_TOKEN = 4;
/** What an audio clip is taken to last: its length is not on the trace. */
export const ESTIMATE_CLIP_SECONDS = 60;

type Engine = OnlineEvaluationEstimateInput["engine"];

/** Whether an engine's call is priced from what it sends, so a sample of matches is read. */
export function engineReadsContent(engine: Engine): boolean {
  return engine.kind === "llm_judge" || engine.kind === "decision" || engine.kind === "pii";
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

/** A call whose price is not known: its engine has no rate, or its size could not be read. */
export const UNPRICED_CALL: EstimateCallPrice = {
  costPerCallUsd: null,
  basis: "unpriced",
  tokensPerCall: null,
};

/** A model's price for one call; null when neither a project rule nor the catalogue names it. */
export type PriceModelCall = (input: {
  model: string;
  /** The text and image tokens, priced at the input rate. */
  promptTokens: number;
  /** The audio tokens, priced at the model's audio rate. */
  audioTokens: number;
  completionTokens: number;
}) => number | null;

/** One call's price for the draft's engine, from the bytes its variables carry. */
export function priceEstimateCall({
  engine,
  textBytes,
  media = { images: 0, clips: 0 },
  isRouted,
  isOwnModel = false,
  routedJudge,
  priceModelCall,
}: {
  engine: Engine;
  textBytes: number;
  /** The images and clips the matched traces hold beside that text. */
  media?: EstimateMedia;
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
      return priceJudgeCall({ engine, textBytes: textBytes + promptBytes, media, priceModelCall });
    case "pii":
      return piiCallPriceOf(textBytes);
    case "agent":
    case "specialised":
      return UNPRICED_CALL;
  }
}

const NANO_USD_PER_USD = 1_000_000_000;

/**
 * A PII check at the published per-character rate (ADR-213). The meter bills UTF-16 units and a
 * UTF-8 byte count is never fewer, so this is the most a call costs; 0 on the free list and
 * self-hosted, which the estimate does not know.
 */
function piiCallPriceOf(textBytes: number): EstimateCallPrice {
  const costPerCallUsd = (textBytes * PII_REDACTION_NANO_USD_PER_CHARACTER) / NANO_USD_PER_USD;
  return { costPerCallUsd, basis: "model_rate", tokensPerCall: null };
}

/**
 * The tokens a judge call's files are counted as, at most the files one call carries. A kind the
 * catalogue says the model does not read is never sent, so it costs nothing.
 */
function mediaTokensOf({ model, media }: { model: string | undefined; media: EstimateMedia }) {
  const reads = model === undefined ? null : pickServedModelMetadata(model);
  const images = reads && !reads.supportsImageInput ? 0 : media.images;
  const clips = reads && !reads.supportsAudioInput ? 0 : media.clips;
  const sent = Math.min(1, JUDGE_MEDIA_MAX_FILES / Math.max(1, images + clips));
  return {
    imageTokens: Math.ceil(images * sent * JUDGE_IMAGE_TOKENS),
    audioTokens: Math.ceil(clips * sent * ESTIMATE_CLIP_SECONDS * JUDGE_AUDIO_TOKENS_PER_SECOND),
  };
}

function priceJudgeCall({
  engine,
  textBytes,
  media,
  priceModelCall,
}: {
  engine: Engine;
  textBytes: number;
  media: EstimateMedia;
  priceModelCall: PriceModelCall;
}): EstimateCallPrice {
  const { imageTokens, audioTokens } = mediaTokensOf({ model: engine.model, media });
  const budget = llmJudgeTokenBudgetOf({
    maxTokens: undefined,
    model: engine.model,
    mediaTokens: imageTokens + audioTokens,
  });
  const textTokens = Math.min(Math.ceil(textBytes / BYTES_PER_TOKEN), budget);
  const promptTokens = textTokens + LLM_JUDGE_FRAMING_TOKENS + imageTokens;
  const tokensPerCall = promptTokens + audioTokens;
  if (engine.model === undefined) {
    return { costPerCallUsd: null, basis: "unpriced", tokensPerCall };
  }
  const model = engine.model;
  const priced = [model, model.slice(model.indexOf("/") + 1)]
    .map((name) =>
      priceModelCall({
        model: name,
        promptTokens,
        audioTokens,
        completionTokens: LLM_JUDGE_ANSWER_TOKENS,
      }),
    )
    .find((cost) => cost !== null);
  return priced === undefined || priced === null
    ? { costPerCallUsd: null, basis: "unpriced", tokensPerCall }
    : { costPerCallUsd: priced, basis: "model_rate", tokensPerCall };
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
