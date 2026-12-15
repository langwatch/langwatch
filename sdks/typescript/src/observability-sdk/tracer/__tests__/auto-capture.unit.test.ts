import { context, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { AlwaysOffSampler, TracerProvider } from "@opentelemetry/sdk-trace";
import { describe, expect, it, onTestFinished } from "vitest";

import { ATTR_LANGWATCH_INPUT, ATTR_LANGWATCH_OUTPUT } from "../../semconv/attributes";
import type { LangWatchSpan } from "../../span";
import { getLangWatchTracerFromProvider } from "../implementation";
import { failure, useCaptureTracer } from "./capture-fixture";

describe("withActiveSpan() automatic input and output capture", () => {
  const { tracer, processor, useGlobalDataCapture, finishedSpan, inputOf, outputOf } =
    useCaptureTracer();

  describe("when the callback takes no arguments", () => {
    /** @scenario A span records the returned value as its output */
    it("records the returned string as text output and no input", async () => {
      await tracer().withActiveSpan("GreetUser", async () => "Hello, Alice!");

      const span = await finishedSpan("GreetUser");
      expect(outputOf(span)).toEqual({ type: "text", value: "Hello, Alice!" });
      expect(span.attributes[ATTR_LANGWATCH_INPUT]).toBeUndefined();
    });

    it("records a returned object as json output", async () => {
      tracer().withActiveSpan("Lookup", () => ({ id: 7, found: true }));

      expect(outputOf(await finishedSpan("Lookup"))).toEqual({
        type: "json",
        value: { id: 7, found: true },
      });
    });

    it("records no output when the callback returns undefined", async () => {
      await tracer().withActiveSpan("Fire", async () => undefined);

      expect((await finishedSpan("Fire")).attributes[ATTR_LANGWATCH_OUTPUT]).toBeUndefined();
    });
  });

  describe("when arguments follow the callback", () => {
    /** @scenario Arguments passed after the callback are the span input */
    it("passes them to the callback and records a single object as json input", async () => {
      const result = await tracer().withActiveSpan(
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
      tracer().withActiveSpan("Add", (_span, a: number, b: string) => `${a}${b}`, 1, "x");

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

      tracer().withActiveSpan(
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
      tracer().withActiveSpan("WithOptions", {}, (_span, q: string) => q, "first");
      tracer().withActiveSpan(
        "WithContext",
        {},
        context.active(),
        (_span, q: string) => q,
        "second",
      );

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

      tracer().withActiveSpan("Echo", (_span, q: string) => q, "hi");

      const span = await finishedSpan("Echo");
      expect(span.attributes[ATTR_LANGWATCH_INPUT] !== undefined).toBe(hasInput);
      expect(span.attributes[ATTR_LANGWATCH_OUTPUT] !== undefined).toBe(hasOutput);
    });
  });

  describe("when the span sets its own dataCapture", () => {
    it("captures nothing with none, whatever the global setting", async () => {
      tracer().withActiveSpan("Secret", { dataCapture: "none" }, (_s, q: string) => q, "pin");

      const span = await finishedSpan("Secret");
      expect(span.attributes[ATTR_LANGWATCH_INPUT]).toBeUndefined();
      expect(span.attributes[ATTR_LANGWATCH_OUTPUT]).toBeUndefined();
    });

    /** @scenario A span's own dataCapture overrides the global setting */
    it("captures with all while the global setting is none", async () => {
      useGlobalDataCapture("none");

      tracer().withActiveSpan("Opted", { dataCapture: "all" }, (_s, q: string) => q, "in");

      const span = await finishedSpan("Opted");
      expect(inputOf(span)).toEqual({ type: "text", value: "in" });
      expect(outputOf(span)).toEqual({ type: "text", value: "in" });
    });

    it("honours the 3.1 docs form that put the options after the callback", async () => {
      // TypeScript rejects this form; a JavaScript caller copying the 3.1 docs still writes it
      const untyped = tracer() as unknown as { withActiveSpan: (...call: unknown[]) => unknown };
      await untyped.withActiveSpan("Legacy", async () => ({ status: "processed" }), {
        dataCapture: "none",
      });

      const span = await finishedSpan("Legacy");
      expect(span.attributes[ATTR_LANGWATCH_INPUT]).toBeUndefined();
      expect(span.attributes[ATTR_LANGWATCH_OUTPUT]).toBeUndefined();
    });

    it("does not leak dataCapture into the span attributes", async () => {
      tracer().withActiveSpan("Plain", { dataCapture: "output" }, () => "ok");

      expect(Object.keys((await finishedSpan("Plain")).attributes)).not.toContain("dataCapture");
    });
  });

  describe("when the callback sets input or output itself", () => {
    /** @scenario Input and output set by the callback are kept */
    it("keeps the explicit input and output", async () => {
      tracer().withActiveSpan(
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

    it("keeps an input and output given in the start attributes", async () => {
      tracer().withActiveSpan(
        "Given",
        {
          attributes: { [ATTR_LANGWATCH_INPUT]: "given in", [ATTR_LANGWATCH_OUTPUT]: "given out" },
        },
        (_span, query: string) => query,
        "argument",
      );

      const span = await finishedSpan("Given");
      expect(span.attributes[ATTR_LANGWATCH_INPUT]).toBe("given in");
      expect(span.attributes[ATTR_LANGWATCH_OUTPUT]).toBe("given out");
    });

    it("keeps an output written straight to the OpenTelemetry span", async () => {
      context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
      onTestFinished(() => {
        context.disable();
      });

      await tracer().withActiveSpan("RawOtel", async () => {
        trace.getActiveSpan()?.setAttribute(ATTR_LANGWATCH_OUTPUT, "set by hand");
        return "returned";
      });

      expect((await finishedSpan("RawOtel")).attributes[ATTR_LANGWATCH_OUTPUT]).toBe("set by hand");
    });

    it("keeps an explicit output set before an async return", async () => {
      await tracer().withActiveSpan("ExplicitAsync", async (span) => {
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
        tracer().withActiveSpan(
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
        tracer().withActiveSpan("RiskySync", () => {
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

  describe("when the span is not recording", () => {
    it("never serialises the arguments or the result", () => {
      const unsampled = getLangWatchTracerFromProvider(
        new TracerProvider({ sampler: new AlwaysOffSampler(), spanProcessors: [processor()] }),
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
      const explicit: Promise<number> = tracer().withActiveSpan<
        (span: LangWatchSpan) => Promise<number>
      >("Explicit", async () => 1);
      const wrap = <F extends (span: LangWatchSpan) => unknown>(fn: F): ReturnType<F> =>
        tracer().withActiveSpan("Wrapped", fn);
      const defaulted: number = tracer().withActiveSpan("Defaulted", (_span, k = 3) => k);

      expect([await explicit, wrap(() => "w"), defaulted]).toEqual([1, "w", 3]);
    });
  });

  describe("when startActiveSpan is used", () => {
    /** @scenario startActiveSpan does not capture the return value */
    it("does not capture the return value", async () => {
      tracer().startActiveSpan("Manual", (span) => {
        span.end();
        return "not captured";
      });

      expect((await finishedSpan("Manual")).attributes[ATTR_LANGWATCH_OUTPUT]).toBeUndefined();
    });
  });
});
