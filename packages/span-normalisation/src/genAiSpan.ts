import { ATTR_KEYS } from "./attributeKeys.ts";
import { type ExtractorContext, takeAttribute } from "./canonicalAttributes.ts";
import {
  coerceStringNumberAttrs,
  extractInputMessages,
  extractModelToBoth,
  extractOutputMessages,
  extractUsageTokens,
  recordValueType,
  mapSpanTypeToGenAiOperationName,
  markInputAsFresh,
  restateInputAsFresh,
} from "./canonicalExtraction.ts";
import { asBoolean, asNumber, coerceToStringArray, isRecord } from "./canonicalGuard.ts";
import {
  extractSystemInstructionFromMessages,
  stripLiftedSystemMessage,
} from "./canonicalMessage.ts";
import { isMastraSpan } from "./mastraCanonicaliser.ts";

const GEN_AI_RULE_PREFIX = "genai";

/**
 * A GenAI-convention span read into the canonical shape. The OpenTelemetry GenAI semantic
 * conventions name the model, the messages and the token counts in their own way, and this is the
 * whole of that translation: one entry point, and the four steps below are how it is done.
 */
export class GenAiSpanService {
  private constructor() {}

  static create(): GenAiSpanService {
    return new GenAiSpanService();
  }

  private canonicaliseIdentity(ctx: ExtractorContext): void {
    const { attrs } = ctx.bag;

    if (!attrs.has(ATTR_KEYS.GEN_AI_OPERATION_NAME)) {
      const spanType = attrs.get(ATTR_KEYS.SPAN_TYPE) ?? attrs.get(ATTR_KEYS.TYPE);
      const operationName = mapSpanTypeToGenAiOperationName(spanType);
      if (operationName) {
        ctx.setAttr(ATTR_KEYS.GEN_AI_OPERATION_NAME, operationName);
        ctx.recordRule(`${GEN_AI_RULE_PREFIX}:operation.name`);
      }
    }

    const system = takeAttribute(attrs, ATTR_KEYS.GEN_AI_SYSTEM);
    if (system !== void 0 && typeof system === "string" && system.length > 0) {
      ctx.setAttr(ATTR_KEYS.GEN_AI_PROVIDER_NAME, system);
      ctx.recordRule(`${GEN_AI_RULE_PREFIX}:provider.name`);
    }

    const agentName =
      takeAttribute(attrs, ATTR_KEYS.GEN_AI_AGENT_NAME) ??
      takeAttribute(attrs, ATTR_KEYS.GEN_AI_AGENT) ??
      takeAttribute(attrs, ATTR_KEYS.AGENT_NAME);
    if (agentName !== void 0 && typeof agentName === "string" && agentName.length > 0) {
      ctx.setAttr(ATTR_KEYS.GEN_AI_AGENT_NAME, agentName);
      ctx.recordRule(`${GEN_AI_RULE_PREFIX}:agent.name`);
    }

    extractModelToBoth({
      ctx,
      sourceKey: ATTR_KEYS.LLM_MODEL_NAME,
      ruleId: `${GEN_AI_RULE_PREFIX}:model(llm.model_name)`,
      transform: (raw) => (typeof raw === "string" ? raw : null),
    });
  }

  private canonicaliseMessages(ctx: ExtractorContext): void {
    const inputExtracted = extractInputMessages(
      ctx,
      [{ type: "attr", keys: [ATTR_KEYS.GEN_AI_PROMPT, ATTR_KEYS.LLM_INPUT_MESSAGES] }],
      `${GEN_AI_RULE_PREFIX}:input.messages`,
    );

    if (inputExtracted) {
      recordValueType(ctx, ATTR_KEYS.GEN_AI_INPUT_MESSAGES, "chat_messages");
    }

    this.canonicaliseSystemInstructions(ctx);
    if (!inputExtracted && ctx.out[ATTR_KEYS.GEN_AI_SYSTEM_INSTRUCTIONS] === void 0) {
      this.liftSystemInstructionFromMessages(ctx);
    }

    const outputExtracted = extractOutputMessages(
      ctx,
      [{ type: "attr", keys: [ATTR_KEYS.GEN_AI_COMPLETION, ATTR_KEYS.LLM_OUTPUT_MESSAGES] }],
      `${GEN_AI_RULE_PREFIX}:output.messages`,
    );

    if (outputExtracted) {
      recordValueType(ctx, ATTR_KEYS.GEN_AI_OUTPUT_MESSAGES, "chat_messages");
    }
  }

  /** System instructions as the emitter sent them: one string, or blocks joined into one. */
  private canonicaliseSystemInstructions(ctx: ExtractorContext): void {
    const raw = takeAttribute(ctx.bag.attrs, ATTR_KEYS.GEN_AI_SYSTEM_INSTRUCTIONS);
    if (typeof raw === "string") {
      ctx.setAttr(ATTR_KEYS.GEN_AI_SYSTEM_INSTRUCTIONS, raw);
      ctx.recordRule(`${GEN_AI_RULE_PREFIX}:system_instructions(string)`);

      return;
    }

    if (!Array.isArray(raw)) {
      return;
    }

    const textParts: string[] = [];
    for (const block of raw) {
      if (typeof block === "string") {
        textParts.push(block);
        continue;
      }

      const text = isRecord(block) ? (block.content ?? block.text) : void 0;
      if (typeof text === "string") {
        textParts.push(text);
      }
    }

    if (textParts.length > 0) {
      ctx.setAttr(ATTR_KEYS.GEN_AI_SYSTEM_INSTRUCTIONS, textParts.join("\n"));
      ctx.recordRule(`${GEN_AI_RULE_PREFIX}:system_instructions(array)`);
    }
  }

  /**
   * The system turn an emitter left inside the message list, lifted out so the two spellings of
   * the same instruction read alike. The remaining turns stay as the input messages.
   */
  private liftSystemInstructionFromMessages(ctx: ExtractorContext): void {
    const { attrs } = ctx.bag;
    const existing = attrs.get(ATTR_KEYS.GEN_AI_INPUT_MESSAGES);
    if (!Array.isArray(existing)) {
      return;
    }

    const sysInstruction = extractSystemInstructionFromMessages(existing);
    if (sysInstruction !== null) {
      ctx.setAttr(ATTR_KEYS.GEN_AI_SYSTEM_INSTRUCTIONS, sysInstruction);
      const stripped = stripLiftedSystemMessage(existing);
      takeAttribute(attrs, ATTR_KEYS.GEN_AI_INPUT_MESSAGES);
      if (stripped.length > 0) {
        ctx.setAttr(ATTR_KEYS.GEN_AI_INPUT_MESSAGES, stripped);
      }

      ctx.recordRule(`${GEN_AI_RULE_PREFIX}:system_instruction(existing)`);
    }

    if (
      ctx.out[ATTR_KEYS.GEN_AI_INPUT_MESSAGES] !== void 0 ||
      attrs.has(ATTR_KEYS.GEN_AI_INPUT_MESSAGES)
    ) {
      recordValueType(ctx, ATTR_KEYS.GEN_AI_INPUT_MESSAGES, "chat_messages");
    }
  }

  private canonicaliseUsage(ctx: ExtractorContext): void {
    const { attrs } = ctx.bag;
    extractUsageTokens(
      ctx,
      {
        input: [ATTR_KEYS.GEN_AI_USAGE_INPUT_TOKENS, ATTR_KEYS.GEN_AI_USAGE_PROMPT_TOKENS],
        output: [ATTR_KEYS.GEN_AI_USAGE_OUTPUT_TOKENS, ATTR_KEYS.GEN_AI_USAGE_COMPLETION_TOKENS],
      },
      `${GEN_AI_RULE_PREFIX}:usage`,
    );

    coerceStringNumberAttrs(ctx, GEN_AI_RULE_PREFIX, [
      ATTR_KEYS.GEN_AI_USAGE_REASONING_TOKENS,
      ATTR_KEYS.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
      ATTR_KEYS.GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS,
    ]);

    this.canonicaliseLegacyCacheKeys(ctx);
    this.canonicaliseCacheWrite(ctx);
    this.canonicaliseLangWatchCachedInput(ctx);

    const reasoningOutputTokens = asNumber(
      attrs.get(ATTR_KEYS.GEN_AI_USAGE_REASONING_OUTPUT_TOKENS),
    );
    if (reasoningOutputTokens !== null) {
      attrs.delete(ATTR_KEYS.GEN_AI_USAGE_REASONING_OUTPUT_TOKENS);
      ctx.setAttr(ATTR_KEYS.GEN_AI_USAGE_REASONING_TOKENS, reasoningOutputTokens);
      ctx.recordRule(`${GEN_AI_RULE_PREFIX}:usage.reasoning.output_tokens`);
    }

    const responseSeconds = asNumber(attrs.get(ATTR_KEYS.GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK));
    const clientSeconds = asNumber(
      attrs.get(ATTR_KEYS.GEN_AI_CLIENT_OPERATION_TIME_TO_FIRST_CHUNK),
    );
    // The first valid value wins: a negative response key must not shadow a good client key.
    const useResponseKey = responseSeconds !== null && responseSeconds >= 0;
    const timeToFirstChunkKey = useResponseKey
      ? ATTR_KEYS.GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK
      : ATTR_KEYS.GEN_AI_CLIENT_OPERATION_TIME_TO_FIRST_CHUNK;
    const timeToFirstChunkSeconds = useResponseKey ? responseSeconds : clientSeconds;
    const canFillTimeToFirstToken =
      timeToFirstChunkSeconds !== null &&
      timeToFirstChunkSeconds >= 0 &&
      ctx.out[ATTR_KEYS.GEN_AI_SERVER_TIME_TO_FIRST_TOKEN] === void 0 &&
      !attrs.has(ATTR_KEYS.GEN_AI_SERVER_TIME_TO_FIRST_TOKEN);
    if (canFillTimeToFirstToken) {
      attrs.delete(timeToFirstChunkKey);
      ctx.setAttr(ATTR_KEYS.GEN_AI_SERVER_TIME_TO_FIRST_TOKEN, timeToFirstChunkSeconds * 1000);
      const source = useResponseKey ? "response" : "client.operation";
      ctx.recordRule(`${GEN_AI_RULE_PREFIX}:${source}.time_to_first_chunk`);
    }
  }

  /** Older OpenLLMetry and Strands releases' cache counts, under the canonical keys. */
  private canonicaliseLegacyCacheKeys(ctx: ExtractorContext): void {
    const aliases: [string, string][] = [
      [
        ATTR_KEYS.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS_LEGACY,
        ATTR_KEYS.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
      ],
      [
        ATTR_KEYS.GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS_LEGACY,
        ATTR_KEYS.GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS,
      ],
      [
        ATTR_KEYS.GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS_LEGACY,
        ATTR_KEYS.GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS,
      ],
    ];
    for (const [legacy, canonical] of aliases) {
      const tokens = asNumber(ctx.bag.attrs.get(legacy));
      if (tokens === null) {
        continue;
      }

      ctx.bag.attrs.delete(legacy);
      if (tokens > 0) {
        ctx.setAttrIfAbsent(canonical, tokens);
        ctx.recordRule(`${GEN_AI_RULE_PREFIX}:${legacy}->${canonical}`);
      }
    }
  }

  /**
   * The LangWatch SDKs send the flat `cached_input_tokens` beside a fresh input count. Mastra's
   * older releases send the same key with the AI SDK's input count, so Mastra reads its own.
   */
  private canonicaliseLangWatchCachedInput(ctx: ExtractorContext): void {
    if (isMastraSpan(ctx)) {
      return;
    }

    const cachedInputTokens = asNumber(
      ctx.bag.attrs.get(ATTR_KEYS.GEN_AI_USAGE_CACHED_INPUT_TOKENS),
    );
    if (cachedInputTokens === null) {
      return;
    }

    ctx.bag.attrs.delete(ATTR_KEYS.GEN_AI_USAGE_CACHED_INPUT_TOKENS);

    ctx.setAttrIfAbsent(ATTR_KEYS.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS, cachedInputTokens);
    ctx.recordRule(`${GEN_AI_RULE_PREFIX}:cached_input_tokens->cache_read.input_tokens`);
    markInputAsFresh(ctx, { ruleId: `${GEN_AI_RULE_PREFIX}:usage.input_tokens(fresh as sent)` });
  }

  /**
   * `cache_write.input_tokens` marks the Claude SDK's usage shape, whose input count includes the
   * cache reads and writes. The raw key stays, so later passes see it was handled.
   */
  private canonicaliseCacheWrite(ctx: ExtractorContext): void {
    const cacheWrite = asNumber(ctx.bag.attrs.get(ATTR_KEYS.GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS));
    if (cacheWrite === null) {
      return;
    }

    if (cacheWrite > 0) {
      ctx.setAttrIfAbsent(ATTR_KEYS.GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS, cacheWrite);
      ctx.recordRule(`${GEN_AI_RULE_PREFIX}:usage.cache_write->cache_creation`);
    }
    restateInputAsFresh(ctx, {
      cacheWrite,
      ruleId: `${GEN_AI_RULE_PREFIX}:usage.input_tokens(fresh)`,
    });
  }

  /** The OpenInference invocation parameters, each under its canonical numeric attribute. */
  private applyInvocationNumbers(
    ctx: ExtractorContext,
    invocationParams: Record<string, unknown>,
  ): void {
    const numbers: [string, unknown][] = [
      [ATTR_KEYS.GEN_AI_REQUEST_TEMPERATURE, invocationParams.temperature],
      [ATTR_KEYS.GEN_AI_REQUEST_MAX_TOKENS, invocationParams.max_tokens],
      [ATTR_KEYS.GEN_AI_REQUEST_TOP_P, invocationParams.top_p],
      [ATTR_KEYS.GEN_AI_REQUEST_FREQUENCY_PENALTY, invocationParams.frequency_penalty],
      [ATTR_KEYS.GEN_AI_REQUEST_PRESENCE_PENALTY, invocationParams.presence_penalty],
      [ATTR_KEYS.GEN_AI_REQUEST_SEED, invocationParams.seed],
    ];
    for (const [key, raw] of numbers) {
      const value = asNumber(raw);
      if (value !== null) {
        ctx.setAttr(key, value);
      }
    }
  }

  /** The non-numeric invocation parameters: the error type, stop sequences, and choice count. */
  private applyInvocationExtras(
    ctx: ExtractorContext,
    invocationParams: Record<string, unknown>,
  ): void {
    const errorType = invocationParams.error_type;
    if (typeof errorType === "string") {
      ctx.setAttr(ATTR_KEYS.ERROR_TYPE, errorType);
    }

    const stopSequences = coerceToStringArray(invocationParams.stop);
    if (stopSequences) {
      ctx.setAttr(ATTR_KEYS.GEN_AI_REQUEST_STOP_SEQUENCES, stopSequences);
    }

    const choiceCount = asNumber(invocationParams.n);
    if (choiceCount !== null && choiceCount !== 1) {
      ctx.setAttr(ATTR_KEYS.GEN_AI_REQUEST_CHOICE_COUNT, choiceCount);
    }
  }

  private canonicaliseRequest(ctx: ExtractorContext): void {
    const { attrs } = ctx.bag;
    const stream = asBoolean(attrs.get(ATTR_KEYS.GEN_AI_REQUEST_STREAM));
    if (stream !== null) {
      attrs.delete(ATTR_KEYS.GEN_AI_REQUEST_STREAM);
      ctx.setAttr(ATTR_KEYS.GEN_AI_REQUEST_STREAM, stream);
      ctx.recordRule(`${GEN_AI_RULE_PREFIX}:request.stream`);
    }

    coerceStringNumberAttrs(ctx, GEN_AI_RULE_PREFIX, [
      ATTR_KEYS.GEN_AI_REQUEST_TEMPERATURE,
      ATTR_KEYS.GEN_AI_REQUEST_MAX_TOKENS,
      ATTR_KEYS.GEN_AI_REQUEST_TOP_P,
      ATTR_KEYS.GEN_AI_REQUEST_FREQUENCY_PENALTY,
      ATTR_KEYS.GEN_AI_REQUEST_PRESENCE_PENALTY,
      ATTR_KEYS.GEN_AI_REQUEST_SEED,
    ]);

    const invocationParams = attrs.get(ATTR_KEYS.LLM_INVOCATION_PARAMETERS);
    if (!isRecord(invocationParams)) {
      return;
    }

    this.applyInvocationNumbers(ctx, invocationParams);
    this.applyInvocationExtras(ctx, invocationParams);

    ctx.recordRule(`${GEN_AI_RULE_PREFIX}:params`);
    attrs.delete(ATTR_KEYS.LLM_INVOCATION_PARAMETERS);
  }

  canonicalise(ctx: ExtractorContext): void {
    this.canonicaliseIdentity(ctx);
    this.canonicaliseMessages(ctx);
    this.canonicaliseUsage(ctx);
    this.canonicaliseRequest(ctx);
  }
}
