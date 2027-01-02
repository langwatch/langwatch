/**
 * The router's LLM legs, on LangWatch's keys: one question per call, of any kind. It never throws
 * for a provider failure: each one is a skip naming the platform's reason, never the provider's
 * text. @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type {
  InstantEvalJudgeJob,
  InstantEvalJudgeReasoningEffort,
  InstantEvalQuestion,
  InstantEvalScenarioJudgeTool,
  InstantEvalSkipReason,
  InstantEvalTextFitting,
} from "@langwatch/instant-eval-judge-contract";
import { Secret } from "@langwatch/secrets";

import type { InstantEvalLlmJudgeValue } from "../rules/instant-eval-judge-sureness.rules.ts";
import type { InstantEvalLlmJudgeWire } from "../rules/instant-eval-llm-judge-wire.rules.ts";

/** LangWatch's Anthropic key for the router; unset, `ANTHROPIC_API_KEY`. LangWatch Cloud only. */
export const llmJudgeAnthropicApiKey = Secret.load("INSTANT_EVAL_ANTHROPIC_API_KEY", {
  optional: true,
});

/** LangWatch's OpenAI key for the router; unset, `OPENAI_API_KEY`. LangWatch Cloud only. */
export const llmJudgeOpenAiApiKey = Secret.load("INSTANT_EVAL_OPENAI_API_KEY", { optional: true });

/** LangWatch's Gemini key for the router; unset, `GEMINI_API_KEY`. LangWatch Cloud only. */
export const llmJudgeGeminiApiKey = Secret.load("INSTANT_EVAL_GEMINI_API_KEY", { optional: true });

/**
 * One LangWatch gateway virtual key for every routed backend leg, used with
 * `INSTANT_EVAL_GATEWAY_BASE_URL`. When both are set it replaces the four provider keys.
 */
export const gatewayApiKey = Secret.load("INSTANT_EVAL_GATEWAY_API_KEY", { optional: true });

/**
 * A second gateway virtual key for the search bar's sentences alone, so its own budget limits them
 * without touching the checks' budget. Unset, they are sent on `INSTANT_EVAL_GATEWAY_API_KEY`.
 */
export const searchGatewayApiKey = Secret.load("INSTANT_EVAL_SEARCH_GATEWAY_API_KEY", {
  optional: true,
});

/**
 * Told the tokens of a send given up on, at its time limit or on the caller's stop. With it the
 * send is left to finish for a while, since the provider charges it either way.
 */
export type InstantEvalLlmLateUsage = (
  usage: Readonly<{ inputTokens: number; outputTokens: number }>,
) => void;

export interface InstantEvalLlmJudgeRequest {
  readonly wire: InstantEvalLlmJudgeWire;
  /** The provider's model id, from the route table; there is no default. */
  readonly model: string;
  readonly job: InstantEvalJudgeJob;
  readonly question: InstantEvalQuestion;
  readonly text: string;
  readonly timeoutMs: number;
  /** Asks the model how sure it is, in the same call; absent, the prompt says nothing of it. */
  readonly asksSureness?: boolean;
  /** From the route table's backend; absent, the request names no effort. */
  readonly reasoningEffort?: InstantEvalJudgeReasoningEffort;
  /** From the route table's backend; absent, the leg's default output cap. */
  readonly maxOutputTokens?: number;
  readonly onLateUsage?: InstantEvalLlmLateUsage;
  /** Told right before the request goes out, from when the provider may charge it. */
  readonly onSent?: (() => void) | undefined;
}

/**
 * The answer or a skip, each with the tokens it billed. `isUsageUnread`: the call went out and no
 * usage came back. `isTimedOut`: `timeoutMs` ran out. `isRetryable`: refused with a 429 or a 5xx.
 * `statedPercent`: how sure it said it is, for the router alone.
 */
export type InstantEvalLlmJudgeAnswer =
  | (Readonly<{
      outcome: "answered";
      inputTokens: number;
      outputTokens: number;
      statedPercent?: number;
      /** Present when the text was cut to the leg's budget. */
      textFitting?: InstantEvalTextFitting;
    }> &
      InstantEvalLlmJudgeValue)
  | Readonly<{
      outcome: "skipped";
      reason: InstantEvalSkipReason;
      inputTokens: number;
      outputTokens: number;
      isUsageUnread?: boolean;
      isTimedOut?: true;
      isRetryable?: true;
      /** The wait the refusal named. */
      retryAfterMs?: number;
    }>;

/** A caller's own tool call, sent whole: the scenario judge's verdict or its turn decision. */
export interface InstantEvalLlmToolCallRequest {
  readonly wire: InstantEvalLlmJudgeWire;
  /** The provider's model id, from the route table; there is no default. */
  readonly model: string;
  readonly system: string;
  readonly user: string;
  readonly tools: readonly InstantEvalScenarioJudgeTool[];
  /** The one tool the model must call; absent, it must call one of `tools`. */
  readonly forcedTool?: string;
  readonly timeoutMs: number;
  /** From the route table's backend; absent, the request names no effort. */
  readonly reasoningEffort?: InstantEvalJudgeReasoningEffort;
  /** From the route table's backend; absent, the wire's default output cap. */
  readonly maxOutputTokens?: number;
  readonly onLateUsage?: InstantEvalLlmLateUsage;
  /** Told right before the request goes out, from when the provider may charge it. */
  readonly onSent?: (() => void) | undefined;
}

/** The tool called with its arguments and the tokens billed, or a skip that may still bill. */
export type InstantEvalLlmToolCallAnswer =
  | Readonly<{
      outcome: "answered";
      tool: string;
      input: unknown;
      inputTokens: number;
      outputTokens: number;
      /** Present when the text was cut to the leg's budget. */
      textFitting?: InstantEvalTextFitting;
    }>
  | Readonly<{
      outcome: "skipped";
      reason: InstantEvalSkipReason;
      inputTokens: number;
      outputTokens: number;
      isUsageUnread?: boolean;
      isTimedOut?: true;
    }>;

export interface InstantEvalLlmJudgeChannel {
  /** Whether this install holds LangWatch's key for the wire. */
  isConfigured(wire: InstantEvalLlmJudgeWire): boolean;
  judge(
    request: InstantEvalLlmJudgeRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalLlmJudgeAnswer>;
  /** One send of the caller's own messages and tools; never a retry. */
  call(
    request: InstantEvalLlmToolCallRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalLlmToolCallAnswer>;
}
