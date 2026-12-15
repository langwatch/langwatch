import type { Attributes } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  type ReadableSpan,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace";
import { setupObservability } from "langwatch/observability/node";

type DataCapture = "none" | "input" | "output" | "all";

/** Sets up the SDK with no network: every finished span lands in memory. */
export function captureSpans({
  dataCapture = "all",
  extraProcessors = [],
}: { dataCapture?: DataCapture; extraProcessors?: SpanProcessor[] } = {}) {
  const exporter = new InMemorySpanExporter();
  const processor = new SimpleSpanProcessor({ exporter });
  const handle = setupObservability({
    langwatch: "disabled",
    dataCapture,
    spanProcessors: [processor, ...extraProcessors],
  });
  return {
    /** Exports finish on a later tick; flush before reading spans. */
    flush: () => processor.forceFlush(),
    span: (name: string): ReadableSpan | undefined =>
      exporter.getFinishedSpans().find((s) => s.name === name),
    shutdown: () => handle.shutdown(),
  };
}

export function ioOf(attributes: Attributes | undefined) {
  return {
    input: attributes?.["langwatch.input"],
    output: attributes?.["langwatch.output"],
  };
}

export function check(label: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? `  ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
}
