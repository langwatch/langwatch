import type { Context } from "@opentelemetry/api";
import type { ReadableSpan, Span, SpanProcessor } from "@opentelemetry/sdk-trace";

import { framesBelow, WITHHELD_MESSAGE } from "../ai-sdk-error.ts";

/**
 * Takes the message of an AI SDK exception off a span before it is exported: it can quote the
 * request. The type and the call sites stay. Registered before the exporting processor.
 * @see specs/observability/ai-error-content.feature
 */
export class AiErrorSpanProcessor implements SpanProcessor {
  onStart(_span: Span, _parentContext: Context): void {}

  onEnd(span: ReadableSpan): void {
    for (const { attributes } of span.events) {
      if (!attributes || !String(attributes["exception.type"]).startsWith("AI_")) continue;
      const message = attributes["exception.message"];
      attributes["exception.message"] = WITHHELD_MESSAGE;
      const stack = attributes["exception.stacktrace"];
      if (typeof stack === "string") {
        attributes["exception.stacktrace"] = framesBelow({ stack, message: String(message) }) ?? "";
      }
      if (span.status.message === message) span.status.message = WITHHELD_MESSAGE;
    }
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
