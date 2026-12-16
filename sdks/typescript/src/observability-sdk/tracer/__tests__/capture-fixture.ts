import {
  type AttributeValue,
  type Attributes,
  type Span,
  type Tracer,
  type TracerProvider as OtelTracerProvider,
} from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  BasicTracerProvider,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace-base";
import { afterEach, beforeEach } from "vitest";

import { NoOpLogger } from "../../../logger";
import { initializeObservabilitySdkConfig, resetObservabilitySdkConfig } from "../../config";
import type { DataCaptureMode } from "../../features/data-capture/types";
import { ATTR_LANGWATCH_INPUT, ATTR_LANGWATCH_OUTPUT } from "../../semconv/attributes";
import { getLangWatchTracerFromProvider } from "../implementation";
import type { LangWatchTracer } from "../types";

/** A tracer over an in-memory exporter, rebuilt before each test with global capture "all". */
export function useCaptureTracer() {
  let exporter = new InMemorySpanExporter();
  let processor = new SimpleSpanProcessor(exporter);
  let tracer: LangWatchTracer = getLangWatchTracerFromProvider(new BasicTracerProvider(), "unused");

  const useGlobalDataCapture = (dataCapture: DataCaptureMode) =>
    initializeObservabilitySdkConfig({ logger: new NoOpLogger(), dataCapture });

  beforeEach(() => {
    exporter = new InMemorySpanExporter();
    processor = new SimpleSpanProcessor(exporter);
    tracer = getLangWatchTracerFromProvider(
      new BasicTracerProvider({ spanProcessors: [processor] }),
      "auto-capture-test",
    );
    useGlobalDataCapture("all");
  });

  afterEach(() => {
    resetObservabilitySdkConfig();
  });

  return {
    tracer: () => tracer,
    processor: () => processor,
    useGlobalDataCapture,
    finishedSpan: async (name: string): Promise<ReadableSpan> => {
      await processor.forceFlush();
      const span = exporter.getFinishedSpans().find((s) => s.name === name);
      if (!span) throw new Error(`span ${name} was not exported`);
      return span;
    },
    inputOf: (span: ReadableSpan) => parsed(span.attributes[ATTR_LANGWATCH_INPUT]),
    outputOf: (span: ReadableSpan) => parsed(span.attributes[ATTR_LANGWATCH_OUTPUT]),
  };
}

/** withActiveSpan(name, fn, { dataCapture }): the 3.1 docs form a JavaScript caller writes. */
export function legacyCall(tracer: LangWatchTracer) {
  const untyped = tracer as unknown as { withActiveSpan: (...call: unknown[]) => unknown };
  return (name: string, fn: () => unknown, options: { dataCapture: DataCaptureMode }) =>
    untyped.withActiveSpan(name, fn, options);
}

export function parsed(attribute: unknown): unknown {
  if (typeof attribute !== "string") throw new Error(`expected a string, got ${typeof attribute}`);
  return JSON.parse(attribute);
}

export function failure({
  code,
  message,
}: {
  code: string;
  message: string;
}): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

/** A double that throws by name on any member the test did not configure. */
function failFast<T extends object>(name: string, members: Partial<T>): T {
  return new Proxy(members, {
    get(target, key, receiver) {
      if (typeof key === "symbol" || key in target) return Reflect.get(target, key, receiver);
      throw new Error(`${name}.${key} was called but not configured`);
    },
  }) as T;
}

/** A recording span that, like some vendor SDKs' spans, exposes no `attributes`. */
export function opaqueSpanTracerProvider(): {
  provider: OtelTracerProvider;
  written: Map<string, AttributeValue>;
} {
  const written = new Map<string, AttributeValue>();
  const span: Span = failFast<Span>("OpaqueSpan", {
    spanContext: () => ({ traceId: "1".repeat(32), spanId: "1".repeat(16), traceFlags: 1 }),
    isRecording: () => true,
    setAttribute: (key, value) => {
      written.set(key, value);
      return span;
    },
    setAttributes: (attributes: Attributes) => {
      for (const [key, value] of Object.entries(attributes)) {
        if (value !== undefined) written.set(key, value);
      }
      return span;
    },
    setStatus: () => span,
    end: () => undefined,
  });
  const tracer = failFast<Tracer>("OpaqueTracer", {
    startActiveSpan: ((...args: unknown[]) =>
      (args.at(-1) as (s: Span) => unknown)(span)) as Tracer["startActiveSpan"],
  });
  return {
    provider: failFast<OtelTracerProvider>("OpaqueProvider", { getTracer: () => tracer }),
    written,
  };
}
