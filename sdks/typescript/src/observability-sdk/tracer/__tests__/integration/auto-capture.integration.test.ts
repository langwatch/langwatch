import { trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getLangWatchTracer } from "../..";
import { ATTR_LANGWATCH_INPUT, ATTR_LANGWATCH_OUTPUT } from "../../../semconv/attributes";
import type { setupObservability } from "../../../setup/node";
import { createIntegrationObservability } from "../../../setup/node/__tests__/createIntegrationObservability";

describe("withActiveSpan automatic capture through setupObservability", () => {
  let exporter: InMemorySpanExporter;
  let processor: SimpleSpanProcessor;
  let handle: Awaited<ReturnType<typeof setupObservability>>;

  const exportedSpan = async (name: string) => {
    await processor.forceFlush();
    const span = exporter.getFinishedSpans().find((s) => s.name === name);
    if (!span) throw new Error(`span ${name} was not exported`);
    return span;
  };

  afterEach(async () => {
    await handle.shutdown();
    trace.disable();
  });

  describe('when dataCapture is "all"', () => {
    beforeEach(() => {
      exporter = new InMemorySpanExporter();
      processor = new SimpleSpanProcessor({ exporter });
      handle = createIntegrationObservability({
        serviceName: "auto-capture-integration",
        dataCapture: "all",
        spanProcessors: [processor],
      });
    });

    /** @scenario setupObservability's dataCapture reaches withActiveSpan spans */
    it("exports the argument as input and the return value as output", async () => {
      await getLangWatchTracer("demo").withActiveSpan(
        "GreetUser",
        async (_span, user: { name: string }) => `Hello, ${user.name}!`,
        { name: "Alice" },
      );

      const span = await exportedSpan("GreetUser");
      expect(span.attributes[ATTR_LANGWATCH_INPUT]).toBe(
        '{"type":"json","value":{"name":"Alice"}}',
      );
      expect(span.attributes[ATTR_LANGWATCH_OUTPUT]).toBe(
        '{"type":"text","value":"Hello, Alice!"}',
      );
    });
  });

  describe('when dataCapture is "output"', () => {
    beforeEach(() => {
      exporter = new InMemorySpanExporter();
      processor = new SimpleSpanProcessor({ exporter });
      handle = createIntegrationObservability({
        serviceName: "auto-capture-integration",
        dataCapture: "output",
        spanProcessors: [processor],
      });
    });

    it("exports the output and leaves the input out", async () => {
      await getLangWatchTracer("demo").withActiveSpan(
        "GreetUser",
        async (_span, name: string) => `Hello, ${name}!`,
        "Alice",
      );

      const span = await exportedSpan("GreetUser");
      expect(span.attributes[ATTR_LANGWATCH_INPUT]).toBeUndefined();
      expect(span.attributes[ATTR_LANGWATCH_OUTPUT]).toBe(
        '{"type":"text","value":"Hello, Alice!"}',
      );
    });
  });
});
