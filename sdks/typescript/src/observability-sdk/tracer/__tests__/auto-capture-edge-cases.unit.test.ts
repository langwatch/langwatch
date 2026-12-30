import { SpanStatusCode } from "@opentelemetry/api";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { resetObservabilitySdkConfig } from "../../config";
import { ATTR_LANGWATCH_INPUT, ATTR_LANGWATCH_OUTPUT } from "../../semconv/attributes";
import { getLangWatchTracerFromProvider } from "../implementation";
import { legacyCall, opaqueSpanTracerProvider, useCaptureTracer } from "./capture-fixture";

describe("withActiveSpan() automatic capture at the edges", () => {
  const { tracer, finishedSpan, inputOf, outputOf } = useCaptureTracer();

  describe("when the span does not expose its attributes", () => {
    it("keeps an output set with setAttributes", () => {
      const { provider, written } = opaqueSpanTracerProvider();

      getLangWatchTracerFromProvider(provider, "opaque").withActiveSpan("ViaAttributes", (span) => {
        span.setAttributes({ [ATTR_LANGWATCH_OUTPUT]: "manual" });
        return "ok";
      });

      expect(written.get(ATTR_LANGWATCH_OUTPUT)).toBe("manual");
    });

    it("still records the result when the output key is not an own enumerable property", () => {
      const { provider, written } = opaqueSpanTracerProvider();
      const hidden = Object.defineProperty({}, ATTR_LANGWATCH_OUTPUT, { value: "manual" });

      getLangWatchTracerFromProvider(provider, "opaque").withActiveSpan("Hidden", (span) => {
        span.setAttributes(hidden);
        return "ok";
      });

      expect(written.get(ATTR_LANGWATCH_OUTPUT)).toBe(
        JSON.stringify({ type: "text", value: "ok" }),
      );
    });

    it("keeps an explicit output on a span that does not expose its attributes", () => {
      const { provider, written } = opaqueSpanTracerProvider();
      const opaqueTracer = getLangWatchTracerFromProvider(provider, "opaque");

      opaqueTracer.withActiveSpan("Opaque", (span) => {
        span.setOutput("text", "redacted");
        return "full result";
      });

      expect(written.get(ATTR_LANGWATCH_OUTPUT)).toBe(
        JSON.stringify({ type: "text", value: "redacted" }),
      );
    });

    it("still records the result after an ignored undefined output write", () => {
      const { provider, written } = opaqueSpanTracerProvider();

      getLangWatchTracerFromProvider(provider, "opaque").withActiveSpan("IgnoredWrite", (span) => {
        span.setAttributes({ [ATTR_LANGWATCH_OUTPUT]: undefined });
        return "ok";
      });

      expect(written.get(ATTR_LANGWATCH_OUTPUT)).toBe(
        JSON.stringify({ type: "text", value: "ok" }),
      );
    });
  });

  describe("when a value cannot be serialised", () => {
    it("returns a circular result untouched and still records an output", async () => {
      const circular: Record<string, unknown> = { id: "loop" };
      circular.self = circular;

      const result = await tracer().withActiveSpan("Circular", async () => circular);

      const span = await finishedSpan("Circular");
      expect(result).toBe(circular);
      expect(span.status.code).toBe(SpanStatusCode.OK);
      expect(typeof span.attributes[ATTR_LANGWATCH_OUTPUT]).toBe("string");
    });

    it("writes a nested BigInt in the result and the argument as a string", async () => {
      tracer().withActiveSpan(
        "Counted",
        (_span, arg: { total: bigint }) => ({ count: arg.total }),
        {
          total: BigInt(10),
        },
      );

      const span = await finishedSpan("Counted");
      expect(inputOf(span)).toEqual({ type: "json", value: { total: "10" } });
      expect(outputOf(span)).toEqual({ type: "json", value: { count: "10" } });
    });

    it("marks a cycle inside an array as circular", async () => {
      const node: Record<string, unknown> = { id: "node" };
      node.self = node;

      tracer().withActiveSpan("CircularList", () => [node, 2]);

      const output = (await finishedSpan("CircularList")).attributes[ATTR_LANGWATCH_OUTPUT];
      expect(output).toContain("[Circular]");
    });

    it("returns at once for an array that holds itself more than once", async () => {
      const looped: unknown[] = [];
      looped.push(looped, looped);
      const startedAt = performance.now();

      const result = tracer().withActiveSpan("LoopedList", () => looped);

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
      tracer().withActiveSpan("EmptyJson", () => ({ toJSON: () => undefined }));

      expect(outputOf(await finishedSpan("EmptyJson"))).toEqual({
        type: "text",
        value: "[Non-Serializable]",
      });
    });

    it("records a placeholder for a list entry whose toJSON returns undefined, and keeps the rest", async () => {
      tracer().withActiveSpan("EmptyJsonEntry", () => [{ toJSON: () => undefined }, "kept"]);

      expect(outputOf(await finishedSpan("EmptyJsonEntry"))).toEqual({
        type: "list",
        value: [
          { type: "text", value: "[Non-Serializable]" },
          { type: "text", value: "kept" },
        ],
      });
    });

    it("records a placeholder for an argument whose toJSON returns undefined", async () => {
      tracer().withActiveSpan(
        "EmptyJsonArgument",
        (_span, _empty: object, label: string) => label,
        { toJSON: () => undefined },
        "second",
      );

      expect(inputOf(await finishedSpan("EmptyJsonArgument"))).toEqual({
        type: "list",
        value: [
          { type: "text", value: "[Non-Serializable]" },
          { type: "text", value: "second" },
        ],
      });
    });

    /** @scenario A result whose values come later records no output */
    it("records no output for a result that is an iterator or a stream", async () => {
      function* numbers() {
        yield 1;
      }
      async function* moreNumbers() {
        yield 1;
      }
      tracer().withActiveSpan("Generator", () => numbers());
      tracer().withActiveSpan("AsyncGenerator", () => moreNumbers());
      tracer().withActiveSpan("Stream", () => new ReadableStream());
      tracer().withActiveSpan("Response", () => new Response("body"));

      for (const name of ["Generator", "AsyncGenerator", "Stream", "Response"]) {
        expect((await finishedSpan(name)).attributes[ATTR_LANGWATCH_OUTPUT], name).toBeUndefined();
      }
    });

    it("still records an array, a string and an object without callable iterator methods", async () => {
      tracer().withActiveSpan("Array", () => [1, 2]);
      tracer().withActiveSpan("Text", () => "plain");
      tracer().withActiveSpan("NotIterable", () => ({
        answer: 42,
        next: undefined,
        [Symbol.iterator]: undefined,
        [Symbol.asyncIterator]: undefined,
      }));

      expect(outputOf(await finishedSpan("Array"))).toMatchObject({ type: "list" });
      expect(outputOf(await finishedSpan("Text"))).toEqual({ type: "text", value: "plain" });
      expect(JSON.stringify(outputOf(await finishedSpan("NotIterable")))).toContain("answer");
    });

    it("returns a revoked proxy result to the caller", async () => {
      const { proxy, revoke } = Proxy.revocable({}, {});
      revoke();

      const result = tracer().withActiveSpan("Revoked", () => proxy);

      expect(result).toBe(proxy);
      expect((await finishedSpan("Revoked")).status.code).toBe(SpanStatusCode.OK);
    });

    it("runs the callback when one of several arguments cannot even be turned into text", async () => {
      const unprintable = Object.assign(() => undefined, {
        toString: () => {
          throw new Error("no text for you");
        },
      });

      const result = tracer().withActiveSpan(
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

      const result = await tracer().withActiveSpan(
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

  describe("when the only trailing argument could be the 3.1 options", () => {
    it("passes a value whose shape cannot be read to the callback", () => {
      const hostile = new Proxy(
        {},
        {
          getPrototypeOf() {
            throw new Error("no peeking");
          },
        },
      );

      const result = tracer().withActiveSpan("Proxied", (_span, value: object) => value, hostile);

      expect(result).toBe(hostile);
    });

    it("runs the callback in development before setupObservability", async () => {
      vi.stubEnv("NODE_ENV", "development");
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      resetObservabilitySdkConfig();

      const result = await legacyCall(tracer())("EarlyLegacy", async () => "ran", {
        dataCapture: "none",
      });

      expect(result).toBe("ran");
      expect((await finishedSpan("EarlyLegacy")).attributes[ATTR_LANGWATCH_OUTPUT]).toBeUndefined();
    });
  });
});
