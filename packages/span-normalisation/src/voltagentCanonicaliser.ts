/** Maps VoltAgent's own span names (model, usage, messages, conversation) to canonical keys. */

import { ATTR_KEYS } from "./attributeKeys.ts";
import type { AttributeCanonicaliser, ExtractorContext } from "./canonicalAttributes.ts";
import { recordValueType } from "./canonicalExtraction.ts";
import { asNumber } from "./canonicalGuard.ts";
import { normalizeToMessages } from "./canonicalMessage.ts";

type VoltAgentSpan = "llm" | "tool" | "agent";

/**
 * What each VoltAgent span carries, read into canonical keys when the span has not named them.
 * The model span holds one step's usage; the agent span holds the whole run's, so it is read as
 * an `invoke_agent` report (modules/trace/specs/voltagent-spans.feature).
 */
const VOLTAGENT_KEYS: Record<VoltAgentSpan, readonly (readonly [string, string])[]> = {
  llm: [
    ["llm.model", ATTR_KEYS.GEN_AI_REQUEST_MODEL],
    ["llm.usage.prompt_tokens", ATTR_KEYS.GEN_AI_USAGE_INPUT_TOKENS],
    ["llm.usage.completion_tokens", ATTR_KEYS.GEN_AI_USAGE_OUTPUT_TOKENS],
  ],
  tool: [],
  agent: [
    ["ai.model.name", ATTR_KEYS.GEN_AI_REQUEST_MODEL],
    ["usage.prompt_tokens", ATTR_KEYS.GEN_AI_USAGE_INPUT_TOKENS],
    ["usage.completion_tokens", ATTR_KEYS.GEN_AI_USAGE_OUTPUT_TOKENS],
    ["usage.cached_tokens", ATTR_KEYS.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS],
    ["usage.reasoning_tokens", ATTR_KEYS.GEN_AI_USAGE_REASONING_TOKENS],
  ],
};

const TOKEN_KEYS: ReadonlySet<string> = new Set([
  ATTR_KEYS.GEN_AI_USAGE_INPUT_TOKENS,
  ATTR_KEYS.GEN_AI_USAGE_OUTPUT_TOKENS,
  ATTR_KEYS.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  ATTR_KEYS.GEN_AI_USAGE_REASONING_TOKENS,
]);

/** Whether the span came from VoltAgent's instrumentation. */
function isVoltAgentSpan(ctx: ExtractorContext): boolean {
  return (ctx.span.instrumentationScope?.name ?? "").startsWith("@voltagent/");
}

/** The kind of VoltAgent span: its `span.type`, or the agent run when it names only the entity. */
function voltAgentSpanOf(ctx: ExtractorContext): VoltAgentSpan | null {
  const type = ctx.bag.attrs.get("span.type");
  if (type === "llm" || type === "tool") return type;
  if (type === void 0 && ctx.bag.attrs.get("entity.type") === "agent") return "agent";
  return null;
}

export class VoltAgentCanonicaliserService implements AttributeCanonicaliser {
  static create(): VoltAgentCanonicaliserService {
    return new VoltAgentCanonicaliserService();
  }

  private constructor() {}

  readonly id = "voltagent";

  apply(ctx: ExtractorContext): void {
    if (!isVoltAgentSpan(ctx)) return;

    this.readConversation(ctx);
    const kind = voltAgentSpanOf(ctx);
    if (kind === null) return;

    if (!ctx.bag.attrs.has(ATTR_KEYS.SPAN_TYPE)) {
      ctx.setAttr(ATTR_KEYS.SPAN_TYPE, kind);
      ctx.recordRule(`${this.id}:span.type->langwatch.span.type`);
    }
    for (const [source, target] of VOLTAGENT_KEYS[kind]) {
      this.readKey({ ctx, source, target });
    }
    if (kind === "agent") {
      ctx.setAttrIfAbsent(ATTR_KEYS.GEN_AI_OPERATION_NAME, "invoke_agent");
      ctx.recordRule(`${this.id}:agent->gen_ai.operation.name`);
    }
    if (kind === "llm") this.readMessages(ctx);
  }

  /** Copies one VoltAgent value to its canonical key; token counts must be positive numbers. */
  private readKey({
    ctx,
    source,
    target,
  }: {
    ctx: ExtractorContext;
    source: string;
    target: string;
  }): void {
    const raw = ctx.bag.attrs.get(source);
    const value = TOKEN_KEYS.has(target) ? asNumber(raw) : raw;
    const usable = TOKEN_KEYS.has(target)
      ? typeof value === "number" && value > 0
      : typeof value === "string" && value.length > 0;
    if (!usable || ctx.bag.attrs.has(target) || ctx.out[target] !== void 0) return;

    ctx.setAttr(target, value);
    ctx.recordRule(`${this.id}:${source}->${target}`);
  }

  /** The model span's `llm.messages`, as the input messages of the call. */
  private readMessages(ctx: ExtractorContext): void {
    const alreadyNamed =
      ctx.bag.attrs.has(ATTR_KEYS.GEN_AI_INPUT_MESSAGES) ||
      ctx.out[ATTR_KEYS.GEN_AI_INPUT_MESSAGES] !== void 0;
    if (alreadyNamed) return;

    const messages = normalizeToMessages(ctx.bag.attrs.get("llm.messages"), "user");
    if (!messages || messages.length === 0) return;

    ctx.setAttr(ATTR_KEYS.GEN_AI_INPUT_MESSAGES, messages);
    recordValueType(ctx, ATTR_KEYS.GEN_AI_INPUT_MESSAGES, "chat_messages");
    ctx.recordRule(`${this.id}:llm.messages->gen_ai.input.messages`);
  }

  /** `conversation.id`, on every VoltAgent span, as the conversation LangWatch threads by. */
  private readConversation(ctx: ExtractorContext): void {
    const conversation = ctx.bag.attrs.get("conversation.id");
    if (typeof conversation !== "string" || conversation.length === 0) return;

    ctx.setAttrIfAbsent(ATTR_KEYS.GEN_AI_CONVERSATION_ID, conversation);
    ctx.recordRule(`${this.id}:conversation.id->gen_ai.conversation.id`);
  }
}
