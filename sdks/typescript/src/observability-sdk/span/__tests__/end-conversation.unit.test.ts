import { context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { endConversation as exportedFromRoot } from "../../../index";
import { endConversation as exportedFromObservability } from "../../index";
import { ATTR_LANGWATCH_CONVERSATION_ENDED } from "../../semconv/attributes";
import { createLangWatchSpan, endConversation } from "../implementation";

describe("endConversation", () => {
  let exporter: InMemorySpanExporter;
  let provider: TracerProvider;

  beforeEach(() => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    exporter = new InMemorySpanExporter();
    provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  });

  afterEach(() => {
    context.disable();
  });

  const finishedAttributes = () => {
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    return spans[0]!.attributes;
  };

  it("uses the reserved attribute name", () => {
    expect(ATTR_LANGWATCH_CONVERSATION_ENDED).toBe("langwatch.conversation.ended");
  });

  describe("when called on a LangWatch span", () => {
    /** @scenario "Ending the conversation on a span sets the reserved attribute" */
    it("sets langwatch.conversation.ended to true and returns the span", () => {
      const span = createLangWatchSpan(provider.getTracer("test").startSpan("turn"));

      expect(span.endConversation()).toBe(span);
      span.end();

      expect(finishedAttributes()[ATTR_LANGWATCH_CONVERSATION_ENDED]).toBe(true);
    });
  });

  describe("when called as a function inside an active span", () => {
    /** @scenario "Ending the conversation without a span reference marks the active span" */
    it("marks the active span", () => {
      provider.getTracer("test").startActiveSpan("turn", (span) => {
        endConversation();
        span.end();
      });

      expect(finishedAttributes()[ATTR_LANGWATCH_CONVERSATION_ENDED]).toBe(true);
    });
  });

  describe("when no span is active", () => {
    /** @scenario "Ending the conversation with no active span does nothing" */
    it("does nothing and does not throw", () => {
      expect(trace.getActiveSpan()).toBeUndefined();
      expect(() => endConversation()).not.toThrow();
      expect(exporter.getFinishedSpans()).toHaveLength(0);
    });
  });

  it("is exported from the package root and the observability entry point", () => {
    expect(exportedFromRoot).toBe(endConversation);
    expect(exportedFromObservability).toBe(endConversation);
  });
});
