import {
  trace,
  type Span,
  type SpanContext,
  type SpanStatus,
  type Attributes,
  type AttributeValue,
  type Link,
  type Exception,
} from "@opentelemetry/api";

import { type Prompt } from "@/client-sdk/services/prompts";

import { type ChatMessage, type SpanInputOutput } from "../../internal/generated/types/tracer";
import { emitEvaluationEvent, type AddEvaluationParams } from "../evaluation";
import type { SemConvAttributeKey, SemConvAttributes } from "../semconv";
import * as intSemconv from "../semconv/attributes";
import * as otelSemconv from "../semconv/otel";
import { serialiseSpanInputOutput } from "./input-output";
import {
  type SimpleChatMessage,
  type LangWatchSpan,
  type LangWatchSpanMetrics,
  type LangWatchSpanRAGContext,
  type SpanType,
} from "./types";

/** Spans whose output was set through a LangWatch span, readable on any span implementation. */
const spansWithLangWatchOutput = new WeakSet<Span>();

/** Whether this span's output was set through a LangWatch span, e.g. `setOutput()`. */
export function hasLangWatchOutput(span: Span): boolean {
  return spansWithLangWatchOutput.has(span);
}

class LangWatchSpanInternal implements LangWatchSpan {
  constructor(private span: Span) {}
  setAttributes(attributes: SemConvAttributes): this {
    const output = intSemconv.ATTR_LANGWATCH_OUTPUT;
    if (
      Object.prototype.propertyIsEnumerable.call(attributes, output) &&
      attributes[output] !== undefined
    ) {
      spansWithLangWatchOutput.add(this.span);
    }
    this.span.setAttributes(attributes);
    return this;
  }

  setAttribute(key: SemConvAttributeKey, value: AttributeValue): this {
    if (key === intSemconv.ATTR_LANGWATCH_OUTPUT && value !== undefined) {
      spansWithLangWatchOutput.add(this.span);
    }
    this.span.setAttribute(key, value);
    return this;
  }

  addEvent(name: string, attributes?: Attributes): this {
    this.span.addEvent(name, attributes);
    return this;
  }

  recordException(exception: Exception): this {
    this.span.recordException(exception);
    return this;
  }

  setStatus(status: SpanStatus): this {
    this.span.setStatus(status);
    return this;
  }

  updateName(name: string): this {
    this.span.updateName(name);
    return this;
  }

  end(endTime?: number): void {
    this.span.end(endTime);
  }

  isRecording(): boolean {
    return this.span.isRecording();
  }

  spanContext(): SpanContext {
    return this.span.spanContext();
  }

  addLink(link: Link): this {
    this.span.addLink(link);
    return this;
  }

  addLinks(links: Link[]): this {
    this.span.addLinks(links);
    return this;
  }

  /**
   * Records a manual evaluation on this span by emitting the `gen_ai.evaluation.result` span
   * event. See {@link AddEvaluationParams} for available parameters.
   */
  addEvaluation(params: AddEvaluationParams): this {
    emitEvaluationEvent(this.span, params);
    return this;
  }

  /**
   * @deprecated Use {@link addEvaluation} instead. Thin back-compat alias kept for
   * the earlier documented name.
   */
  recordEvaluation(params: AddEvaluationParams): this {
    return this.addEvaluation(params);
  }

  endConversation(): this {
    return this.setAttribute(intSemconv.ATTR_LANGWATCH_CONVERSATION_ENDED, true);
  }

  setType(type: SpanType): this {
    return this.setAttribute(intSemconv.ATTR_LANGWATCH_SPAN_TYPE, type);
  }

  setSelectedPrompt(prompt: Prompt): this {
    return this.setAttributes({
      [intSemconv.ATTR_LANGWATCH_PROMPT_SELECTED_ID]: prompt.id,
      [intSemconv.ATTR_LANGWATCH_PROMPT_ID]: prompt.id,
      [intSemconv.ATTR_LANGWATCH_PROMPT_VERSION_ID]: prompt.versionId,
      [intSemconv.ATTR_LANGWATCH_PROMPT_VERSION_NUMBER]: prompt.version,
    });
  }

  setRequestModel(model: string): this {
    return this.setAttribute(otelSemconv.ATTR_GEN_AI_REQUEST_MODEL, model);
  }

  setResponseModel(model: string): this {
    return this.setAttribute(otelSemconv.ATTR_GEN_AI_RESPONSE_MODEL, model);
  }

  setRAGContexts(ragContexts: LangWatchSpanRAGContext[]): this {
    return this.setAttribute(intSemconv.ATTR_LANGWATCH_RAG_CONTEXTS, JSON.stringify(ragContexts));
  }

  setRAGContext(ragContext: LangWatchSpanRAGContext): this {
    return this.setRAGContexts([ragContext]);
  }

  setMetrics(metrics: LangWatchSpanMetrics): this {
    return this.setAttribute(
      intSemconv.ATTR_LANGWATCH_METRICS,
      JSON.stringify({
        type: "json",
        value: metrics,
      }),
    );
  }

  setInput(type: "text", input: string): this;
  setInput(type: "raw", input: unknown): this;
  setInput(type: "chat_messages", input: ChatMessage[] | SimpleChatMessage[]): this;
  setInput(type: "list", input: SpanInputOutput[]): this;
  setInput(type: "json", input: unknown): this;
  setInput(input: unknown): this;
  setInput(typeOrInput: unknown, input?: unknown): this {
    return this.setAttribute(
      intSemconv.ATTR_LANGWATCH_INPUT,
      serialiseSpanInputOutput(typeOrInput, input),
    );
  }

  setOutput(type: "text", output: string): this;
  setOutput(type: "raw", output: unknown): this;
  setOutput(type: "chat_messages", output: ChatMessage[] | SimpleChatMessage[]): this;
  setOutput(type: "list", output: SpanInputOutput[]): this;
  setOutput(type: "json", output: unknown): this;
  setOutput(output: unknown): this;
  setOutput(typeOrOutput: unknown, output?: unknown): this {
    return this.setAttribute(
      intSemconv.ATTR_LANGWATCH_OUTPUT,
      serialiseSpanInputOutput(typeOrOutput, output),
    );
  }
}

/**
 * Creates a LangWatchSpan, which adds additional methods to an OpenTelemetry Span.
 *
 * @param span - The OpenTelemetry Span to add LangWatch methods to
 * @returns A LangWatchSpan with additional methods for LLM/GenAI observability
 */
export function createLangWatchSpan(span: Span): LangWatchSpan {
  return new LangWatchSpanInternal(span);
}

/**
 * Marks the conversation of the active span as ended, so a conversation-level online
 * evaluation judges the conversation when this trace arrives instead of waiting for the
 * quiet minutes. Does nothing when no span is active.
 */
export function endConversation(): void {
  const span = trace.getActiveSpan();
  if (span === undefined) return;
  createLangWatchSpan(span).endConversation();
}
