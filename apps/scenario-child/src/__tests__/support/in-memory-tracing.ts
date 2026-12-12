/**
 * A global tracer provider that exports to memory, for one test file. Files that mock nothing share
 * a worker, and OpenTelemetry refuses a second global registration, so a file that left its own
 * registered would take the next file's spans.
 */

import { installTestTracing } from "@langwatch/observability/trace/testing";
import { context, propagation, trace } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";

/** Registers the provider; call `release` in `afterAll` to shut it down and unregister it. */
export function registerInMemoryTracing(): {
  exporter: InMemorySpanExporter;
  release: () => Promise<void>;
} {
  trace.disable();
  context.disable();
  propagation.disable();
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  const tracing = installTestTracing({ provider });
  return { exporter, release: () => tracing.uninstall() };
}
