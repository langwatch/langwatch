/**
 * A global tracer provider that exports to memory, for one test file. Files that mock nothing share
 * a worker, and OpenTelemetry refuses a second global registration, so a file that left its own
 * registered would take the next file's spans.
 */

import { context, propagation, trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

function clearGlobals(): void {
  trace.disable();
  context.disable();
  propagation.disable();
}

/** Registers the provider; call `release` in `afterAll` to shut it down and unregister it. */
export function registerInMemoryTracing(): {
  exporter: InMemorySpanExporter;
  release: () => Promise<void>;
} {
  clearGlobals();
  const exporter = new InMemorySpanExporter();
  const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  provider.register();
  return {
    exporter,
    release: async () => {
      await provider.shutdown();
      clearGlobals();
    },
  };
}
