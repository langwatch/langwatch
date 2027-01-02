/**
 * A caller's own tool call on an LLM leg's wire: the scenario judge's verdict or turn decision,
 * sent with its own messages and tools instead of the router's `evaluation` tool. One tool is
 * forced by name, or any of the offered ones must be called.
 * @see modules/instant-eval-judge/specs/instant-eval-scenario-judge.feature
 */

import {
  estimateJudgedTextTokens,
  INSTANT_EVAL_JUDGE_REASONING_MAX_OUTPUT_TOKENS,
  instantEvalTokenCountSchema,
  isInstantEvalJudgeReasoning,
  type InstantEvalJudgeReasoningEffort,
  type InstantEvalScenarioJudgeTool,
} from "@langwatch/instant-eval-judge-contract";
import { pickServedModelMetadata, servedModelIdOf } from "@langwatch/model-provider-contract";
import { z } from "zod";

import {
  instantEvalGeminiBodyOf,
  readInstantEvalGeminiAnswer,
} from "./instant-eval-gemini-wire.rules.ts";
import type { InstantEvalLlmJudgeWire } from "./instant-eval-llm-judge-wire.rules.ts";

const MAX_OUTPUT_TOKENS = 8_000;

/** Content an LLM leg keeps, as langevals' judge fit does; the long-context wire keeps more. */
const LLM_CONTENT_BUDGET_TOKENS = 128_000;
const GEMINI_CONTENT_BUDGET_TOKENS = 900_000;

/** The content one LLM call keeps on its wire; its channel and its worst case share it. */
export function instantEvalLlmContentBudgetTokensOf(wire: InstantEvalLlmJudgeWire): number {
  return wire === "gemini_generate_content"
    ? GEMINI_CONTENT_BUDGET_TOKENS
    : LLM_CONTENT_BUDGET_TOKENS;
}

/**
 * The output cap one LLM call is sent with: the most output tokens it can be billed for. The
 * backend's own cap where the table sets one, else the reasoning cap where an effort is set.
 */
export function instantEvalLlmJudgeMaxOutputTokensOf({
  wire,
  reasoningEffort,
  maxOutputTokens,
}: {
  wire: InstantEvalLlmJudgeWire;
  reasoningEffort?: InstantEvalJudgeReasoningEffort | undefined;
  maxOutputTokens?: number | undefined;
}): number {
  if (maxOutputTokens !== undefined) return maxOutputTokens;
  return wire === "openai_responses" && isInstantEvalJudgeReasoning(reasoningEffort)
    ? INSTANT_EVAL_JUDGE_REASONING_MAX_OUTPUT_TOKENS
    : MAX_OUTPUT_TOKENS;
}

export interface InstantEvalLlmToolCallPrompt {
  readonly system: string;
  readonly user: string;
  readonly tools: readonly InstantEvalScenarioJudgeTool[];
  /** The one tool the model must call; absent, it must call one of `tools`. */
  readonly forcedTool?: string;
}

/**
 * A reasoning effort goes on OpenAI Responses alone, only when the backend sets one. The output
 * cap is the backend's own, else a reasoning-sized one under an effort (`...MaxOutputTokensOf`).
 */
export function instantEvalLlmToolCallBodyOf({
  wire,
  model,
  prompt,
  reasoningEffort,
  maxOutputTokens,
}: {
  wire: InstantEvalLlmJudgeWire;
  model: string;
  prompt: InstantEvalLlmToolCallPrompt;
  reasoningEffort?: InstantEvalJudgeReasoningEffort;
  maxOutputTokens?: number;
}): Record<string, unknown> {
  const { system, user, tools, forcedTool } = prompt;
  const cap = instantEvalLlmJudgeMaxOutputTokensOf({ wire, reasoningEffort, maxOutputTokens });
  if (wire === "anthropic_messages") {
    return {
      model,
      max_tokens: cap,
      system,
      messages: [{ role: "user", content: user }],
      tools: tools.map(({ name, description, parameters }) => ({
        name,
        description,
        input_schema: parameters,
      })),
      tool_choice: forcedTool ? { type: "tool", name: forcedTool } : { type: "any" },
    };
  }
  if (wire === "gemini_generate_content") {
    return instantEvalGeminiBodyOf({
      system,
      user,
      tools,
      allowed: forcedTool ? [forcedTool] : tools.map((tool) => tool.name),
      maxOutputTokens: cap,
    });
  }
  return {
    model,
    input: [
      { role: "developer", content: system },
      { role: "user", content: user },
    ],
    max_output_tokens: cap,
    ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
    store: false,
    ...(hasPaidCacheWrites(model) ? { prompt_cache_options: { mode: "explicit" } } : {}),
    tools: tools.map((tool) => ({ type: "function", ...tool, strict: false })),
    tool_choice: forcedTool ? { type: "function", name: forcedTool } : "required",
  };
}

/**
 * Whether OpenAI charges this model more for a prompt it writes to its cache. Explicit mode keeps
 * it from writing a judged text, which is sent once. Older models refuse the setting.
 */
function hasPaidCacheWrites(model: string): boolean {
  const served = servedModelIdOf(model.includes("/") ? model : `openai/${model}`);
  if (!served.startsWith("openai/")) return false;
  return pickServedModelMetadata(served)?.pricing.inputCacheWritePerToken !== undefined;
}

const usageSchema = z
  .object({ input_tokens: instantEvalTokenCountSchema, output_tokens: instantEvalTokenCountSchema })
  .optional()
  .catch(undefined);

/** Read apart from the answer: a paid call of an unreadable shape still bills what it reports. */
const usageEnvelopeSchema = z.object({ usage: usageSchema });

const anthropicResponseSchema = z.object({
  stop_reason: z.string().nullish(),
  content: z.array(
    z.object({ type: z.string(), name: z.string().optional(), input: z.unknown().optional() }),
  ),
  usage: usageSchema,
});

const openAiResponseSchema = z.object({
  status: z.string().optional(),
  incomplete_details: z.object({ reason: z.string().optional() }).nullish(),
  output: z.array(
    z.object({
      type: z.string(),
      name: z.string().optional(),
      arguments: z.string().optional(),
      content: z
        .array(z.object({ type: z.string() }))
        .optional()
        .catch(undefined),
    }),
  ),
  usage: usageSchema,
});

/**
 * The tool the model called with its arguments, or none, and the tokens billed either way. An
 * OpenAI answer the provider marked incomplete names why in `stoppedBy` (e.g. `max_output_tokens`).
 * `isRefused`: the model or its provider's content filter declined the text.
 */
export type InstantEvalLlmToolCallReading = Readonly<{
  inputTokens: number;
  outputTokens: number;
}> &
  (
    | Readonly<{ outcome: "called"; tool: string; input: unknown }>
    | Readonly<{ outcome: "none"; stoppedBy?: string; isRefused?: true }>
  );

function readAnthropicToolCall({
  body,
  tools,
}: {
  body: unknown;
  tools: readonly string[];
}): InstantEvalLlmToolCallReading {
  const usage = usageOf(body);
  const parsed = anthropicResponseSchema.safeParse(body);
  if (!parsed.success) return { outcome: "none", ...usage };
  const call = parsed.data.content.find(
    (part) => part.type === "tool_use" && part.name !== undefined && tools.includes(part.name),
  );
  if (call?.name) return { outcome: "called", tool: call.name, input: call.input, ...usage };
  const isRefused = parsed.data.stop_reason === "refusal";
  return { outcome: "none", ...(isRefused ? { isRefused } : {}), ...usage };
}

/** The first call of an offered tool; a call of any other name is no answer. */
export function readInstantEvalLlmToolCall({
  wire,
  body,
  tools,
}: {
  wire: InstantEvalLlmJudgeWire;
  body: unknown;
  tools: readonly string[];
}): InstantEvalLlmToolCallReading {
  if (wire === "anthropic_messages") return readAnthropicToolCall({ body, tools });
  if (wire === "gemini_generate_content") {
    const { calls, isRefused, ...usage } = readInstantEvalGeminiAnswer(body);
    const call = calls.find((one) => tools.includes(one.name));
    if (!call) return { outcome: "none", ...(isRefused ? { isRefused } : {}), ...usage };
    return { outcome: "called", tool: call.name, input: call.args, ...usage };
  }
  const usage = usageOf(body);
  const parsed = openAiResponseSchema.safeParse(body);
  if (!parsed.success) return { outcome: "none", ...usage };
  const { status, incomplete_details, output } = parsed.data;
  const isRefused =
    incomplete_details?.reason === "content_filter" ||
    output.some((item) => item.content?.some((part) => part.type === "refusal") === true);
  const none = {
    outcome: "none",
    ...(isRefused ? { isRefused } : {}),
    ...(status === "incomplete" ? { stoppedBy: incomplete_details?.reason ?? "incomplete" } : {}),
    ...usage,
  } as const;
  const call = output.find(
    (item) => item.type === "function_call" && item.name !== undefined && tools.includes(item.name),
  );
  if (!call?.name) return none;
  const input = argumentsOf(call.arguments);
  if (input === undefined) return none;
  return { outcome: "called", tool: call.name, input, ...usage };
}

/**
 * The tokens an answer reports. A provider charges every answer it gives, so one that reports none
 * is counted from the bytes sent and received, never as free.
 */
export function readInstantEvalLlmUsage({
  wire,
  sent,
  answer,
}: {
  wire: InstantEvalLlmJudgeWire;
  sent: unknown;
  answer: unknown;
}): Readonly<{ inputTokens: number; outputTokens: number; isEstimated: boolean }> {
  const { inputTokens, outputTokens } =
    wire === "gemini_generate_content" ? readInstantEvalGeminiAnswer(answer) : usageOf(answer);
  if (inputTokens > 0 || outputTokens > 0) return { inputTokens, outputTokens, isEstimated: false };
  return { ...instantEvalUsageFromSizeOf({ sent, answer }), isEstimated: true };
}

/** A call's tokens counted from its bytes; a `sent` string is the body as it went out. */
export function instantEvalUsageFromSizeOf({
  sent,
  answer,
}: {
  sent: unknown;
  answer: unknown;
}): Readonly<{ inputTokens: number; outputTokens: number }> {
  const body = typeof sent === "string" ? sent : JSON.stringify(sent);
  return {
    inputTokens: estimateJudgedTextTokens({ text: body }),
    outputTokens: estimateJudgedTextTokens({ text: JSON.stringify(answer) }),
  };
}

function argumentsOf(raw: string | undefined): unknown {
  if (raw === undefined || raw.trim() === "") return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function usageOf(body: unknown) {
  const usage = usageEnvelopeSchema.safeParse(body).data?.usage;
  return { inputTokens: usage?.input_tokens ?? 0, outputTokens: usage?.output_tokens ?? 0 };
}
