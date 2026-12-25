import type { Context } from "@opentelemetry/api";
import type { ReadableSpan, Span, SpanProcessor } from "@opentelemetry/sdk-trace";

import { framesBelow, holdsForeignText, withheld } from "../ai-sdk-error.ts";

/**
 * Takes the message of an exception whose text is not ours off a span before it is exported.
 * An error that wrapped it can be recorded beside it, so every message on that span goes;
 * types and call sites stay. Registered before the exporting processor.
 * @see specs/observability/ai-error-content.feature
 */
export class AiErrorSpanProcessor implements SpanProcessor {
  private readonly recordedForeignText = new WeakSet<object>();

  /** What an error wraps is only known while it is recorded: a span keeps its message alone. */
  onStart(span: Span, _parentContext: Context): void {
    const record = span.recordException.bind(span);
    span.recordException = (exception, time) => {
      if (holdsForeignText(exception)) this.recordedForeignText.add(span);
      record(exception, time);
    };
  }

  onEnd(span: ReadableSpan): void {
    if (!this.recordedForeignText.has(span) && !recordedAiError(span)) return;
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
