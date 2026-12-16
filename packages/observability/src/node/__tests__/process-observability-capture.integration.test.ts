import { trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { afterEach, describe, expect, it } from "vitest";

import { createProcessObservability, type ProcessObservability } from "../process-observability.ts";

/** A real SDK behind the process composition, recording to memory. */
function composeRecordingProcess(dataCapture?: "output") {
  const exporter = new InMemorySpanExporter();
  const processor = new SimpleSpanProcessor(exporter);
  const observability = createProcessObservability({
    serviceName: "langwatch-capture-test",
    setup: {
      langwatch: "disabled",
      spanProcessors: [processor],
      ...(dataCapture && { dataCapture }),
    },
  });
  const recorded = async (name: string) => {
    await processor.forceFlush();
    const attributes = exporter.getFinishedSpans().find((span) => span.name === name)?.attributes;
    expect(attributes).toBeDefined();
    return { input: attributes?.["langwatch.input"], output: attributes?.["langwatch.output"] };
  };
  return { observability, recorded };
}

describe("given a process composed over the real SDK", () => {
  let observability: ProcessObservability | undefined;

  afterEach(async () => {
    await observability?.shutdown();
    trace.disable();
  });

  describe("when one of its spans returns a value", () => {
    /** @scenario "A process's spans record no input or output on their own" */
    it("records neither its input nor its output", async () => {
      const composed = composeRecordingProcess();
      observability = composed.observability;

      await observability.tracer.withActiveSpan(
        "Lookup",
        async (_span, customerId: string) => ({ customer: customerId }),
        "customer-1",
      );

      expect(await composed.recorded("Lookup")).toEqual({ input: undefined, output: undefined });
    });
  });

  describe("when the process configuration sets dataCapture to output", () => {
    /** @scenario "A process configuration can choose what its spans record" */
    it("records the returned value as the output and leaves out the input", async () => {
      const composed = composeRecordingProcess("output");
      observability = composed.observability;

      await observability.tracer.withActiveSpan(
        "Lookup",
        async (_span, customerId: string) => `found ${customerId}`,
        "customer-1",
      );

      expect(await composed.recorded("Lookup")).toEqual({
        input: undefined,
        output: '{"type":"text","value":"found customer-1"}',
      });
    });
  });
});
