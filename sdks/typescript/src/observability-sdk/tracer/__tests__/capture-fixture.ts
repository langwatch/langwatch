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
  TracerProvider,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace";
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
  let processor = new SimpleSpanProcessor({ exporter });
  let tracer: LangWatchTracer = getLangWatchTracerFromProvider(new TracerProvider(), "unused");

  const useGlobalDataCapture = (dataCapture: DataCaptureMode) =>
    initializeObservabilitySdkConfig({ logger: new NoOpLogger(), dataCapture });

  beforeEach(() => {
    exporter = new InMemorySpanExporter();
    processor = new SimpleSpanProcessor({ exporter });
    tracer = getLangWatchTracerFromProvider(
      new TracerProvider({ spanProcessors: [processor] }),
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

/** A span that records, but, like some vendor SDKs' spans, exposes no `attributes`. */
class OpaqueSpan implements Span {
  constructor(private readonly written: Map<string, AttributeValue>) {}
  spanContext() {
    return { traceId: "1".repeat(32), spanId: "1".repeat(16), traceFlags: 1 };
  }
  setAttribute(key: string, value: AttributeValue): this {
    this.written.set(key, value);
    return this;
  }
  setAttributes(attributes: Attributes): this {
    for (const [key, value] of Object.entries(attributes)) {
      if (value !== undefined) this.written.set(key, value);
    }
    return this;
  }
  addEvent(): this {
    return this;
  }
  addLink(): this {
    return this;
  }
  addLinks(): this {
    return this;
  }
  setStatus(): this {
    return this;
  }
  updateName(): this {
    return this;
  }
  end(): void {
    /* nothing to flush */
  }
  isRecording(): boolean {
    return true;
  }
  recordException(): void {
    /* not under test */
  }
}

export class OpaqueSpanTracerProvider implements OtelTracerProvider {
  readonly written = new Map<string, AttributeValue>();

  getTracer(): Tracer {
    const span = new OpaqueSpan(this.written);
    return {
      startSpan: () => span,
      startActiveSpan: (...args: unknown[]) => {
        const fn = args.at(-1) as (span: Span) => unknown;
        return fn(span);
      },
    } as Tracer;
  }
}
