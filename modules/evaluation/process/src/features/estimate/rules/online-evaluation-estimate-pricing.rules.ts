/**
 * What one call of a draft's engine costs, from the bytes it sends: an LLM judge at the model's
 * rate, a decision model at Instant's rate or its route's, PII detection per character, code and
 * query at nothing. @see dev/docs/adr/243-online-evaluation-cost-estimate.md
 */
import { PII_REDACTION_NANO_USD_PER_CHARACTER } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type {
  OnlineEvaluationEstimate,
  OnlineEvaluationEstimateInput,
} from "@langwatch/evaluation-contract";
import {
  type DecisionQuestion,
  draftQuestionIdOf,
  settledPromptOf,
} from "@langwatch/evaluator-contract";
import {
  estimateInstantEvalRequestTokens,
  type InstantEvalQuestion,
  instantEvalCostUsd,
  instantEvalPriceUsd,
} from "@langwatch/instant-eval-judge-contract";
import { pickServedModelMetadata } from "@langwatch/model-provider-contract";

import { decisionExtraQuestionsOf } from "../../../rules/evaluation-decision-questions.rules.ts";
import {
  JUDGE_AUDIO_TOKENS_PER_SECOND,
  JUDGE_IMAGE_TOKENS,
  JUDGE_MEDIA_MAX_FILES,
} from "../../../rules/evaluation-judge-media.rules.ts";
import { llmJudgeTokenBudgetOf } from "../../../rules/evaluation-llm-judge-budget.rules.ts";
import { TRACE_SYSTEM_INSTRUCTIONS_VARIABLE } from "../../../rules/evaluation-prompt-cache.rules.ts";
import {
  INSTANT_EVAL_CONTENT_KEYS,
  INSTANT_EVAL_PROMPT_PLACEHOLDER,
  type InstantEvalJudge,
  instantEvalJudgeTextRoomBytes,
  instantEvalVerdictQuestionOf,
} from "../../../rules/instant-eval-judge-question.rules.ts";
import type { EstimateMedia } from "./online-evaluation-estimate.rules.ts";

/** The judge's system framing and verdict tool, sent on every call beside the content. */
export const LLM_JUDGE_FRAMING_TOKENS = 250;
/** What a judge answers with: its reasoning and the verdict. */
export const LLM_JUDGE_ANSWER_TOKENS = 150;
/** The bytes of judged text a token is taken to hold, for the judge models we price by size. */
export const JUDGE_BYTES_PER_TOKEN = 4;
/**
 * Claude splits text finer from 4.7 on: for the same judge checks Opus 5.6 reported 1.54 times
 * the tokens the other models count. @see dev/docs/adr/243-online-evaluation-cost-estimate.md
 */
const FINE_CLAUDE_TOKENS_PER_TOKEN = 1.54;
const FINE_CLAUDE_SINCE = 4.7;
/** The version in a Claude model id, never the date that follows one. */
const CLAUDE_VERSION = /claude-(?:[a-z]+-)?(\d{1,2})(?:[.-](\d))?(?!\d)/;
/** What an audio clip is taken to last: its length is not on the trace. */
export const ESTIMATE_CLIP_SECONDS = 60;

type Engine = OnlineEvaluationEstimateInput["engine"];
type Pricing = Extract<OnlineEvaluationEstimate, { valid: true }>["pricing"];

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

/**
 * The engine as most calls ask it, its prompt's conditions settled on the variables they carry.
 * A query that selects nothing leaves the judge its own fields, so every name counts as given.
 */
export function estimatedEngineOf({
  engine,
  given,
}: {
  engine: Engine;
  given: readonly string[] | undefined;
}): Engine {
  if (engine.prompt === undefined || given === undefined) return engine;
  const names = new Set([...given, TRACE_SYSTEM_INSTRUCTIONS_VARIABLE]);
  const prompt = settledPromptOf({ prompt: engine.prompt, hasValue: (name) => names.has(name) });
  return { ...engine, prompt };
}

/** What one call costs, how it was priced, and the input tokens it was priced at. */
export type EstimateCallPrice = Readonly<{
  costPerCallUsd: number | null;
  tokensPerCall: number | null;
}> &
  Readonly<Pick<Pricing, "basis" | "detail">>;

/** A call whose price is not known: its engine has no rate, or its size could not be read. */
export const UNPRICED_CALL: EstimateCallPrice = {
  costPerCallUsd: null,
  basis: "unpriced",
  tokensPerCall: null,
};

/** A decision call no price of ours fits: on an own model, or one a run skips. */
export type UnpricedDecision = "own_model" | "own_unavailable" | "hosted_off";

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
  unpriced,
  routedJudge,
  priceModelCall,
}: {
  engine: Engine;
  textBytes: number;
  /** The images and clips the matched traces hold beside that text. */
  media?: EstimateMedia;
  /**
   * Why a decision call has no price of ours: its provider bills the organization's own model, or
   * a run is skipped. It is never priced at the hosted rate.
   */
  unpriced?: UnpricedDecision | undefined;
  /** The judge's own expected charge for a call it would route, null where it knows no price. */
  routedJudge?: Readonly<{ priceUsd: number | null; judgedTokens: number }> | undefined;
  priceModelCall: PriceModelCall;
}): EstimateCallPrice {
  const promptBytes = Buffer.byteLength(engine.prompt ?? "", "utf8");
  switch (engine.kind) {
    case "code":
    case "query":
      return { costPerCallUsd: 0, basis: "no_model_call", tokensPerCall: null };
    case "decision":
      if (unpriced) {
        return {
          costPerCallUsd: null,
          basis: "unpriced",
          detail: unpriced,
          tokensPerCall: estimateInstantEvalRequestTokens(
            estimatedDecisionCallOf({ engine, textBytes }),
          ),
        };
      }
      if (routedJudge) {
        const { priceUsd: costPerCallUsd, judgedTokens: tokensPerCall } = routedJudge;
        if (costPerCallUsd === null) return { costPerCallUsd, basis: "unpriced", tokensPerCall };
        return {
          costPerCallUsd,
          basis: "decision_rate",
          detail: "routed_judge_price",
          tokensPerCall,
        };
      }
      return priceDecisionCall({ engine, textBytes });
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

/** How many tokens the model counts for each one a four-byte count gives. */
function tokensPerTokenOf(model: string | undefined): number {
  const [, major, minor = "0"] = CLAUDE_VERSION.exec(model ?? "") ?? [];
  if (major === undefined) return 1;
  return Number(`${major}.${minor}`) >= FINE_CLAUDE_SINCE ? FINE_CLAUDE_TOKENS_PER_TOKEN : 1;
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
  const textTokens = Math.min(Math.ceil(textBytes / JUDGE_BYTES_PER_TOKEN), budget);
  const countedAs = tokensPerTokenOf(engine.model);
  const promptTokens = Math.ceil((textTokens + LLM_JUDGE_FRAMING_TOKENS) * countedAs) + imageTokens;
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
        completionTokens: Math.ceil(LLM_JUDGE_ANSWER_TOKENS * countedAs),
      }),
    )
    .find((cost) => cost !== null);
  return priced === undefined || priced === null
    ? { costPerCallUsd: null, basis: "unpriced", tokensPerCall }
    : { costPerCallUsd: priced, basis: "model_rate", tokensPerCall };
}

/**
 * The text and questions a decision call is priced from: the questions a run would send, since the
 * judge routes each kind on its own, and the text cut to the room they leave, as the judge cuts it.
 */
export function estimatedDecisionCallOf({
  engine,
  textBytes,
}: {
  engine: Engine;
  textBytes: number;
}): { text: string; questions: InstantEvalQuestion[] } {
  const questions = estimatedQuestionsOf(engine);
  const roomBytes = instantEvalJudgeTextRoomBytes({ questions });
  return { text: "x".repeat(Math.min(textBytes, roomBytes)), questions };
}

/** The verdict and what is asked beside it, worded by the rules a run words them by. */
function estimatedQuestionsOf(engine: Engine): InstantEvalQuestion[] {
  const { prompt = "", resultType = "pass_fail", extraQuestions = [], reasons, questions } = engine;
  const named = [...prompt.matchAll(INSTANT_EVAL_PROMPT_PLACEHOLDER)]
    .map(([, name = ""]) => ({ name, text: name }))
    .filter(({ name }) => !INSTANT_EVAL_CONTENT_KEYS.includes(name));
  const asked = [
    instantEvalVerdictQuestionOf({ judge: estimatedJudgeOf({ engine, prompt }), named }),
    ...decisionExtraQuestionsOf({
      engine: {
        kind: "decision",
        resultType,
        questions: extraQuestions.map(draftQuestionOf),
        ...(reasons ? { reasons: { options: reasons.map(answerOf), askWhen: "fail" } } : {}),
      },
      verdictInstructions: prompt,
    }),
  ];
  // Only counted, not named: each repeats the prompt, the one text this draft gives.
  const counted = Array.from({ length: Math.max(0, (questions ?? 1) - asked.length) }, (_, at) => ({
    id: `question_${at + 1}`,
    kind: "boolean" as const,
    instructions: prompt,
  }));
  return [...asked, ...counted];
}

function estimatedJudgeOf({
  engine: { resultType, range, categories = [] },
  prompt,
}: {
  engine: Engine;
  prompt: string;
}): InstantEvalJudge {
  switch (resultType) {
    case "score":
      return { evaluatorType: "langevals/llm_score", settings: { prompt, ...range } };
    case "category":
      return {
        evaluatorType: "langevals/llm_category",
        settings: { prompt, categories: categories.map(answerOf) },
      };
    default:
      return { evaluatorType: "langevals/llm_boolean", settings: { prompt } };
  }
}

type DraftQuestion = NonNullable<Engine["extraQuestions"]>[number];

function draftQuestionOf(question: DraftQuestion, at: number): DecisionQuestion {
  const id = draftQuestionIdOf({ id: question.id, at });
  return question.kind === "category"
    ? { ...question, id, options: question.options.map(answerOf) }
    : { ...question, id };
}

function answerOf({ name, description = "" }: { name: string; description?: string | undefined }) {
  return { name, description };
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
