import type { Context } from "@opentelemetry/api";
import type { ReadableSpan, Span, SpanProcessor } from "@opentelemetry/sdk-trace";

import { framesBelow, withheld } from "../ai-sdk-error.ts";

/**
 * Takes the message of an AI SDK exception off a span before it is exported: it can quote the
 * request. An error that wrapped it was recorded beside it, so every message on that span goes;
 * types and call sites stay. Registered before the exporting processor.
 * @see specs/observability/ai-error-content.feature
 */
export class AiErrorSpanProcessor implements SpanProcessor {
  onStart(_span: Span, _parentContext: Context): void {}

  onEnd(span: ReadableSpan): void {
    if (!recordedAiError(span)) return;
    for (const { attributes } of span.events) {
      const message = attributes?.["exception.message"];
      if (!attributes || typeof message !== "string") continue;
      const stack = attributes["exception.stacktrace"];
      attributes["exception.message"] = withheld(message);
      if (typeof stack === "string") {
        attributes["exception.stacktrace"] = framesBelow({ stack, message }) ?? "";
      }
    }
    if (span.status.message) span.status.message = withheld(span.status.message);
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

function recordedAiError({ events, status }: ReadableSpan): boolean {
  return (
    /AI_\w*Error/.test(status.message ?? "") ||
    events.some(({ attributes }) => String(attributes?.["exception.type"]).startsWith("AI_"))
  );
}
