/**
 * @vitest-environment node
 * @see modules/scenario/specs/judge-preview.feature
 */

import { isJudgePreviewValueCut } from "@langwatch/scenario-contract";
import { type ReadableSpan, TracerProvider } from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";

import { fitSpansForJudge } from "../judge-trace-fit.rules.ts";

type Attributes = Record<string, string | string[] | number>;

function spansOf(list: readonly Attributes[]) {
  const spans: ReadableSpan[] = [];
  const processor = {
    onStart: () => undefined,
    onEnd: (span: ReadableSpan) => void spans.push(span),
    forceFlush: async () => undefined,
    shutdown: async () => undefined,
  };
  const tracer = new TracerProvider({ spanProcessors: [processor] }).getTracer("agent");
  for (const attributes of list) tracer.startSpan("tool", { attributes }).end();
  return spans;
}

const fitted = ({ list, max }: { list: readonly Attributes[]; max: number }) =>
  fitSpansForJudge({ spans: spansOf(list), maxCharacters: max }).map((span) => span.attributes);

describe("fitSpansForJudge", () => {
  describe("when the trace fits", () => {
    it("hands back the same spans", () => {
      const spans = spansOf([{ result: "a".repeat(900) }, { result: "b" }]);
      expect(fitSpansForJudge({ spans, maxCharacters: 1_000 })).toBe(spans);
    });
  });

  describe("when one value is past the limit", () => {
    /** @scenario "A huge tool result gives up its middle, and no other span" */
    it("keeps both its ends, says what is missing, and leaves the others whole", () => {
      const huge = `start${"x".repeat(1_000_000)}end`;
      const [first, second] = fitted({
        list: [{ result: huge }, { result: "label sent" }],
        max: 2_000,
      });

      const result = String(first?.result);
      expect(result.startsWith("start")).toBe(true);
      expect(result.endsWith("end")).toBe(true);
      expect(result).toContain("998018 characters left out");
      expect(isJudgePreviewValueCut(result)).toBe(true);
      expect(second).toEqual({ result: "label sent" });
    });

    it("shortens the texts of a list and leaves numbers alone", () => {
      const [only] = fitted({
        list: [{ parts: ["y".repeat(5_000), "short"], count: 3 }],
        max: 1_000,
      });
      const parts = only?.parts as string[];
      expect(isJudgePreviewValueCut(parts[0] ?? "")).toBe(true);
      expect(parts[1]).toBe("short");
      expect(only?.count).toBe(3);
    });

    it("never leaves half a character at a cut", () => {
      const [only] = fitted({ list: [{ result: "\u{1F600}".repeat(3_001) }], max: 1_001 });
      expect(isJudgePreviewValueCut(String(only?.result))).toBe(true);
      expect(String(only?.result)).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    });
  });

  describe("when a value repeats over spans", () => {
    it("counts it once, as the digest prints it once", () => {
      const same = { result: "z".repeat(600) };
      const spans = spansOf([same, same, same]);
      expect(fitSpansForJudge({ spans, maxCharacters: 1_000 })).toBe(spans);
    });
  });

  describe("when media data is what makes it long", () => {
    it("names the media and cuts no words", () => {
      const image = `data:image/png;base64,${"A".repeat(50_000)}`;
      const [only] = fitted({
        list: [{ input: JSON.stringify({ image, text: "my receipt" }) }],
        max: 1_000,
      });
      expect(only?.input).toBe('{"image":"[image/png, ~50000 bytes]","text":"my receipt"}');
    });
  });
});
