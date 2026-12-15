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
  const outputOf = async (name: string) => {
    await processor.forceFlush();
    return exporter.getFinishedSpans().find((span) => span.name === name)?.attributes[
      "langwatch.output"
    ];
  };
  return { observability, outputOf };
}

describe("given a process composed over the real SDK", () => {
  let observability: ProcessObservability | undefined;

  afterEach(async () => {
    await observability?.shutdown();
    trace.disable();
  });

  describe("when one of its spans returns a value", () => {
    /** @scenario "A process's spans record no input or output on their own" */
    it("records no output for it", async () => {
      const composed = composeRecordingProcess();
      observability = composed.observability;

      await observability.tracer.withActiveSpan("Lookup", async () => ({ customer: "row" }));

      expect(await composed.outputOf("Lookup")).toBeUndefined();
    });
  });

  describe("when the process configuration sets dataCapture to output", () => {
    /** @scenario "A process configuration can choose what its spans record" */
    it("records the returned value as the output", async () => {
      const composed = composeRecordingProcess("output");
      observability = composed.observability;

      await observability.tracer.withActiveSpan("Lookup", async () => "found");

      expect(await composed.outputOf("Lookup")).toBe('{"type":"text","value":"found"}');
    });
  });
});
