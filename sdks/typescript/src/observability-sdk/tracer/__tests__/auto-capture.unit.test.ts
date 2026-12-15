import {
  context,
  SpanStatusCode,
  trace,
  type AttributeValue,
  type Attributes,
  type Span,
  type Tracer,
  type TracerProvider as OtelTracerProvider,
} from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  AlwaysOffSampler,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";

import { NoOpLogger } from "../../../logger";
import { initializeObservabilitySdkConfig, resetObservabilitySdkConfig } from "../../config";
import type { DataCaptureMode } from "../../features/data-capture/types";
import { ATTR_LANGWATCH_INPUT, ATTR_LANGWATCH_OUTPUT } from "../../semconv/attributes";
import type { LangWatchSpan } from "../../span";
import { getLangWatchTracerFromProvider } from "../implementation";
import type { LangWatchTracer } from "../types";

describe("withActiveSpan() automatic input and output capture", () => {
  let exporter: InMemorySpanExporter;
  let processor: SimpleSpanProcessor;
  let tracer: LangWatchTracer;

  const useGlobalDataCapture = (dataCapture: DataCaptureMode) =>
    initializeObservabilitySdkConfig({ logger: new NoOpLogger(), dataCapture });

  const finishedSpan = async (name: string): Promise<ReadableSpan> => {
    await processor.forceFlush();
    const span = exporter.getFinishedSpans().find((s) => s.name === name);
    if (!span) throw new Error(`span ${name} was not exported`);
    return span;
  };

  const inputOf = (span: ReadableSpan) => parsed(span.attributes[ATTR_LANGWATCH_INPUT]);
  const outputOf = (span: ReadableSpan) => parsed(span.attributes[ATTR_LANGWATCH_OUTPUT]);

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

  describe("when the callback takes no arguments", () => {
    /** @scenario A span records the returned value as its output */
    it("records the returned string as text output and no input", async () => {
      await tracer.withActiveSpan("GreetUser", async () => "Hello, Alice!");

      const span = await finishedSpan("GreetUser");
      expect(outputOf(span)).toEqual({ type: "text", value: "Hello, Alice!" });
      expect(span.attributes[ATTR_LANGWATCH_INPUT]).toBeUndefined();
    });

    it("records a returned object as json output", async () => {
      tracer.withActiveSpan("Lookup", () => ({ id: 7, found: true }));

      expect(outputOf(await finishedSpan("Lookup"))).toEqual({
        type: "json",
        value: { id: 7, found: true },
      });
    });

    it("records no output when the callback returns undefined", async () => {
      await tracer.withActiveSpan("Fire", async () => undefined);

      expect((await finishedSpan("Fire")).attributes[ATTR_LANGWATCH_OUTPUT]).toBeUndefined();
    });
  });

  describe("when arguments follow the callback", () => {
    /** @scenario Arguments passed after the callback are the span input */
    it("passes them to the callback and records a single object as json input", async () => {
      const result = await tracer.withActiveSpan(
        "GreetUser",
        async (_span, user: { name: string }) => `Hello, ${user.name}!`,
        { name: "Alice" },
      );

      const span = await finishedSpan("GreetUser");
      expect(result).toBe("Hello, Alice!");
      expect(inputOf(span)).toEqual({ type: "json", value: { name: "Alice" } });
      expect(outputOf(span)).toEqual({ type: "text", value: "Hello, Alice!" });
    });

    it("records several arguments as a list input", async () => {
      tracer.withActiveSpan("Add", (_span, a: number, b: string) => `${a}${b}`, 1, "x");

      expect(inputOf(await finishedSpan("Add"))).toEqual({
        type: "list",
        value: [
          { type: "text", value: "1" },
          { type: "text", value: "x" },
        ],
      });
    });

    it("records several chat-message-shaped arguments as a list, not as a conversation", async () => {
      const question = { role: "user", content: "hi" };
      const answer = { role: "assistant", content: "hello" };

      tracer.withActiveSpan(
        "Pair",
        (_span, _q: typeof question, _a: typeof answer) => "ok",
        question,
        answer,
      );

      const input = inputOf(await finishedSpan("Pair"));
      expect(input).toMatchObject({ type: "list" });
      expect(input).toHaveProperty("value.length", 2);
    });

    it("accepts the arguments after options and after a context", async () => {
      tracer.withActiveSpan("WithOptions", {}, (_span, q: string) => q, "first");
      tracer.withActiveSpan("WithContext", {}, context.active(), (_span, q: string) => q, "second");

      expect(inputOf(await finishedSpan("WithOptions"))).toEqual({ type: "text", value: "first" });
      expect(inputOf(await finishedSpan("WithContext"))).toEqual({ type: "text", value: "second" });
    });
  });

  describe("when the global dataCapture setting limits capture", () => {
    /** @scenario The global data capture setting limits what is recorded */
    it.each([
      ["none", false, false],
      ["input", true, false],
      ["output", false, true],
      ["all", true, true],
    ] as const)('with "%s" records input %s and output %s', async (mode, hasInput, hasOutput) => {
      useGlobalDataCapture(mode);

      tracer.withActiveSpan("Echo", (_span, q: string) => q, "hi");

      const span = await finishedSpan("Echo");
      expect(span.attributes[ATTR_LANGWATCH_INPUT] !== undefined).toBe(hasInput);
      expect(span.attributes[ATTR_LANGWATCH_OUTPUT] !== undefined).toBe(hasOutput);
    });
  });

  describe("when the span sets its own dataCapture", () => {
    it("captures nothing with none, whatever the global setting", async () => {
      tracer.withActiveSpan("Secret", { dataCapture: "none" }, (_s, q: string) => q, "pin");

      const span = await finishedSpan("Secret");
      expect(span.attributes[ATTR_LANGWATCH_INPUT]).toBeUndefined();
      expect(span.attributes[ATTR_LANGWATCH_OUTPUT]).toBeUndefined();
    });

    /** @scenario A span's own dataCapture overrides the global setting */
    it("captures with all while the global setting is none", async () => {
      useGlobalDataCapture("none");

      tracer.withActiveSpan("Opted", { dataCapture: "all" }, (_s, q: string) => q, "in");

      const span = await finishedSpan("Opted");
      expect(inputOf(span)).toEqual({ type: "text", value: "in" });
      expect(outputOf(span)).toEqual({ type: "text", value: "in" });
    });

    it("does not leak dataCapture into the span attributes", async () => {
      tracer.withActiveSpan("Plain", { dataCapture: "output" }, () => "ok");

      expect(Object.keys((await finishedSpan("Plain")).attributes)).not.toContain("dataCapture");
    });
  });

  describe("when the callback sets input or output itself", () => {
    /** @scenario Input and output set by the callback are kept */
    it("keeps the explicit input and output", async () => {
      tracer.withActiveSpan(
        "Explicit",
        (span, _raw: string) => {
          span.setInput("text", "redacted");
          span.setOutput("json", { intent: "book_flight" });
          return { full: "result" };
        },
        "secret raw input",
      );

      const span = await finishedSpan("Explicit");
      expect(inputOf(span)).toEqual({ type: "text", value: "redacted" });
      expect(outputOf(span)).toEqual({ type: "json", value: { intent: "book_flight" } });
    });

    it("keeps an explicit output on a span that does not expose its attributes", () => {
      const provider = new OpaqueSpanTracerProvider();
      const opaqueTracer = getLangWatchTracerFromProvider(provider, "opaque");

      opaqueTracer.withActiveSpan("Opaque", (span) => {
        span.setOutput("text", "redacted");
        return "full result";
      });

      expect(provider.written.get(ATTR_LANGWATCH_OUTPUT)).toBe(
        JSON.stringify({ type: "text", value: "redacted" }),
      );
    });

    it("still records the result after an ignored undefined output write", () => {
      const provider = new OpaqueSpanTracerProvider();

      getLangWatchTracerFromProvider(provider, "opaque").withActiveSpan("IgnoredWrite", (span) => {
        span.setAttributes({ [ATTR_LANGWATCH_OUTPUT]: undefined });
        return "ok";
      });

      expect(provider.written.get(ATTR_LANGWATCH_OUTPUT)).toBe(
        JSON.stringify({ type: "text", value: "ok" }),
      );
    });

    it("keeps an output written straight to the OpenTelemetry span", async () => {
      context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
      onTestFinished(() => {
        context.disable();
      });

      await tracer.withActiveSpan("RawOtel", async () => {
        trace.getActiveSpan()?.setAttribute(ATTR_LANGWATCH_OUTPUT, "set by hand");
        return "returned";
      });

      expect((await finishedSpan("RawOtel")).attributes[ATTR_LANGWATCH_OUTPUT]).toBe("set by hand");
    });

    it("keeps an explicit output set before an async return", async () => {
      await tracer.withActiveSpan("ExplicitAsync", async (span) => {
        span.setOutput("text", "summary");
        await Promise.resolve();
        return "full answer";
      });

      expect(outputOf(await finishedSpan("ExplicitAsync"))).toEqual({
        type: "text",
        value: "summary",
      });
    });
  });

  describe("when the callback throws", () => {
    /** @scenario A callback that throws records the error and no output */
    it("records the input and the error, and no output, for an async callback", async () => {
      await expect(
        tracer.withActiveSpan(
          "Risky",
          async (_span, job: string) => {
            throw failure({ code: "JOB_FAILED", message: `failed ${job}` });
          },
          "job-1",
        ),
      ).rejects.toMatchObject({ code: "JOB_FAILED" });

      const span = await finishedSpan("Risky");
      expect(inputOf(span)).toEqual({ type: "text", value: "job-1" });
      expect(span.attributes[ATTR_LANGWATCH_OUTPUT]).toBeUndefined();
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
    });

    it("records no output for a sync callback", async () => {
      let caught: unknown;
      try {
        tracer.withActiveSpan("RiskySync", () => {
          throw failure({ code: "SYNC_FAILED", message: "sync failure" });
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toMatchObject({ code: "SYNC_FAILED" });

      const span = await finishedSpan("RiskySync");
      expect(span.attributes[ATTR_LANGWATCH_OUTPUT]).toBeUndefined();
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
    });
  });

  describe("when a value cannot be serialised", () => {
    it("returns a circular result untouched and still records an output", async () => {
      const circular: Record<string, unknown> = { id: "loop" };
      circular.self = circular;

      const result = await tracer.withActiveSpan("Circular", async () => circular);

      const span = await finishedSpan("Circular");
      expect(result).toBe(circular);
      expect(span.status.code).toBe(SpanStatusCode.OK);
      expect(typeof span.attributes[ATTR_LANGWATCH_OUTPUT]).toBe("string");
    });

    it("marks a cycle inside an array as circular", async () => {
      const node: Record<string, unknown> = { id: "node" };
      node.self = node;

      tracer.withActiveSpan("CircularList", () => [node, 2]);

      const output = (await finishedSpan("CircularList")).attributes[ATTR_LANGWATCH_OUTPUT];
      expect(output).toContain("[Circular]");
    });

    it("returns at once for an array that holds itself more than once", async () => {
      const looped: unknown[] = [];
      looped.push(looped, looped);
      const startedAt = performance.now();

      const result = tracer.withActiveSpan("LoopedList", () => looped);

      expect(result).toBe(looped);
      expect(performance.now() - startedAt).toBeLessThan(1_000);
      expect(outputOf(await finishedSpan("LoopedList"))).toEqual({
        type: "list",
        value: [
          { type: "text", value: "[Circular]" },
          { type: "text", value: "[Circular]" },
        ],
      });
    });

    it("records a placeholder when the result's toJSON returns undefined", async () => {
      tracer.withActiveSpan("EmptyJson", () => ({ toJSON: () => undefined }));

      expect(outputOf(await finishedSpan("EmptyJson"))).toEqual({
        type: "text",
        value: "[Non-Serializable]",
      });
    });

    it("runs the callback when one of several arguments cannot even be turned into text", async () => {
      const unprintable = Object.assign(() => undefined, {
        toString: () => {
          throw new Error("no text for you");
        },
      });

      const result = tracer.withActiveSpan(
        "Unprintable",
        (_span, _fn: typeof unprintable, label: string) => label,
        unprintable,
        "second",
      );

      const span = await finishedSpan("Unprintable");
      expect(result).toBe("second");
      expect(span.status.code).toBe(SpanStatusCode.OK);
      expect(inputOf(span)).toMatchObject({ type: "list" });
    });

    /** @scenario A value that cannot be serialised never breaks the caller */
    it("never throws for a BigInt argument or a toJSON that throws", async () => {
      const hostile = {
        toJSON() {
          throw new Error("no serialising me");
        },
      };

      const result = await tracer.withActiveSpan(
        "Hostile",
        async (_span, _n: bigint, _h: typeof hostile) => "done",
        BigInt(10),
        hostile,
      );

      const span = await finishedSpan("Hostile");
      expect(result).toBe("done");
      expect(span.status.code).toBe(SpanStatusCode.OK);
      expect(typeof span.attributes[ATTR_LANGWATCH_INPUT]).toBe("string");
    });
  });

  describe("when the span is not recording", () => {
    it("never serialises the arguments or the result", () => {
      const unsampled = getLangWatchTracerFromProvider(
        new TracerProvider({ sampler: new AlwaysOffSampler(), spanProcessors: [processor] }),
        "unsampled",
      );
      let serialised = 0;
      const watched = {
        toJSON: () => {
          serialised++;
          return {};
        },
      };

      const result = unsampled.withActiveSpan(
        "Unsampled",
        (_span, arg: typeof watched) => arg,
        watched,
      );

      expect(result).toBe(watched);
      expect(serialised).toBe(0);
    });
  });

  describe("when an existing caller types the call the 3.1 way", () => {
    it("keeps explicit generics, generic wrappers and defaulted parameters compiling", async () => {
      const explicit: Promise<number> = tracer.withActiveSpan<
        (span: LangWatchSpan) => Promise<number>
      >("Explicit", async () => 1);
      const wrap = <F extends (span: LangWatchSpan) => unknown>(fn: F): ReturnType<F> =>
        tracer.withActiveSpan("Wrapped", fn);
      const defaulted: number = tracer.withActiveSpan("Defaulted", (_span, k = 3) => k);

      expect([await explicit, wrap(() => "w"), defaulted]).toEqual([1, "w", 3]);
    });
  });

  describe("when startActiveSpan is used", () => {
    /** @scenario startActiveSpan does not capture the return value */
    it("does not capture the return value", async () => {
      tracer.startActiveSpan("Manual", (span) => {
        span.end();
        return "not captured";
      });

      expect((await finishedSpan("Manual")).attributes[ATTR_LANGWATCH_OUTPUT]).toBeUndefined();
    });
  });
});

function parsed(attribute: unknown): unknown {
  if (typeof attribute !== "string") throw new Error(`expected a string, got ${typeof attribute}`);
  return JSON.parse(attribute);
}

function failure({ code, message }: { code: string; message: string }): Error & { code: string } {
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

class OpaqueSpanTracerProvider implements OtelTracerProvider {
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
