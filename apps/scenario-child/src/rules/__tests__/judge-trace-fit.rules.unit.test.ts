/**
 * @vitest-environment node
 * @see modules/scenario/specs/judge-preview.feature
 */

import { judgeSpanDigestFormatter } from "@langwatch/scenario";
import { isJudgePreviewValueCut } from "@langwatch/scenario-contract";
import { type ReadableSpan, TracerProvider } from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";

import { fitSpansForJudge, JUDGE_TRACE_MAX_BYTES } from "../judge-trace-fit.rules.ts";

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
  fitSpansForJudge({ spans: spansOf(list), maxBytes: max }).map((span) => span.attributes);

/** What the judge is shown of them, and its size as the judge counts it. */
function shownOf(spans: ReadableSpan[]) {
  const digest = judgeSpanDigestFormatter.format(fitSpansForJudge({ spans }));
  return { digest, bytes: Buffer.byteLength(digest) };
}

const wordsOf = ({ name, characters }: { name: string; characters: number }) =>
  Array.from({ length: Math.ceil(characters / 20) }, (_, at) => `${name} ${at}`.padEnd(20, "."))
    .join("")
    .slice(0, characters);

/** An agent that sends its whole chat as JSON with every model call, one tool result a turn. */
function chatRunOf({
  systemCharacters,
  results,
}: {
  systemCharacters: number;
  results: readonly string[];
}) {
  const chat = [
    { role: "system", content: wordsOf({ name: "policy", characters: systemCharacters }) },
  ];
  return spansOf(
    results.flatMap((result, turn): Attributes[] => {
      chat.push({ role: "user", content: `question ${turn}` });
      const input = JSON.stringify(chat);
      chat.push({ role: "tool", content: result });
      return [{ input }, { result }];
    }),
  );
}

describe("fitSpansForJudge", () => {
  describe("when the trace fits", () => {
    it("hands back the same spans", () => {
      const spans = spansOf([{ result: "a".repeat(900) }, { result: "b" }]);
      expect(fitSpansForJudge({ spans, maxBytes: 1_200 })).toBe(spans);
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
      const omitted = Number(/\[\.\.\. (\d+) characters left out/.exec(result)?.[1]);
      expect(omitted).toBe(huge.length - (result.length - result.match(/\n\[.*\]\n/)![0].length));
      expect(isJudgePreviewValueCut(result)).toBe(true);
      expect(second).toEqual({ result: "label sent" });
    });

    it("keeps the whole trace within the limit, its marks included", () => {
      const list = Array.from({ length: 40 }, (_, at) => ({
        result: `${at} ${"v".repeat(2_000)}`,
      }));
      const results = fitted({ list, max: 20_000 }).map(({ result }) => String(result));
      expect(results.every(isJudgePreviewValueCut)).toBe(true);
      const bytes = Buffer.byteLength(results.join(""));
      expect(bytes).toBeLessThanOrEqual(20_000);
      expect(bytes).toBeGreaterThan(14_000);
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
      expect(fitSpansForJudge({ spans, maxBytes: 1_200 })).toBe(spans);
    });

    /** @scenario "A chat history sent again with every model call does not shorten a trace that fits" */
    it.each([
      { run: "a 60,000-character document", at: 2, systemCharacters: 2_000, document: 60_000 },
      { run: "a 30,000-character document", at: 0, systemCharacters: 2_000, document: 30_000 },
      { run: "a long system prompt", at: 0, systemCharacters: 18_000, document: 1_000 },
    ])("leaves a run with $run alone", ({ at, systemCharacters, document }) => {
      const results = Array.from({ length: 12 }, (_, turn) =>
        wordsOf({ name: `result ${turn}`, characters: turn === at ? document : 1_000 }),
      );
      const spans = chatRunOf({ systemCharacters, results });
      const sentTexts = spans.flatMap((span) => Object.values(span.attributes)).join("").length;
      expect(sentTexts).toBeGreaterThan(JUDGE_TRACE_MAX_BYTES);
      expect(fitSpansForJudge({ spans })).toBe(spans);
    });

    it("keeps the history JSON when the trace is too long, so its repeats still shrink", () => {
      const results = Array.from({ length: 10 }, (_, turn) =>
        wordsOf({ name: `result ${turn}`, characters: turn === 4 ? 400_000 : 3_000 }),
      );
      const spans = chatRunOf({ systemCharacters: 5_000, results });
      const { digest, bytes } = shownOf(spans);

      expect(bytes).toBeLessThanOrEqual(JUDGE_TRACE_MAX_BYTES);
      expect(bytes).toBeGreaterThan(JUDGE_TRACE_MAX_BYTES * 0.9);
      for (const [turn, result] of results.entries()) {
        expect(digest.includes(result)).toBe(turn !== 4);
      }
      const inputs = fitSpansForJudge({ spans }).flatMap(
        ({ attributes }) => attributes.input ?? [],
      );
      expect(inputs).toHaveLength(10);
      for (const input of inputs) {
        expect(typeof input === "string" && JSON.parse(input)).toBeInstanceOf(Array);
      }
    });
  });

  describe("when many small parts make a JSON value long", () => {
    it("cuts that value as one text and keeps the other spans whole", () => {
      const rows = Array.from({ length: 20_000 }, (_, id) => ({ id, name: `item ${id}` }));
      const letter = wordsOf({ name: "letter", characters: 8_000 });
      const { digest, bytes } = shownOf(
        spansOf([{ result: JSON.stringify(rows) }, { result: letter }]),
      );

      expect(bytes).toBeLessThanOrEqual(JUDGE_TRACE_MAX_BYTES);
      expect(bytes).toBeGreaterThan(JUDGE_TRACE_MAX_BYTES * 0.9);
      expect(digest).toContain(letter);
      expect(digest).toContain("item 19999");
      expect(isJudgePreviewValueCut(digest)).toBe(true);
    });
  });

  describe("when the text is not English", () => {
    /** @scenario "A trace is measured in bytes, as the judge measures it" */
    it("keeps Japanese tool results within the same size, every span shown", () => {
      const results = Array.from({ length: 200 }, (_, at) => ({
        result: `${at} ${"返品の受付".repeat(198)}`,
      }));
      const { digest, bytes } = shownOf(spansOf(results));

      expect(bytes).toBeLessThanOrEqual(JUDGE_TRACE_MAX_BYTES);
      for (const at of results.keys()) expect(digest).toContain(`result: ${at} 返品`);
    });
  });

  describe("when JSON is nested deeper than it can be walked", () => {
    it("cuts it as one text", () => {
      const nested = `${"[".repeat(5_000)}"${"x".repeat(300_000)}"${"]".repeat(5_000)}`;
      const { digest, bytes } = shownOf(spansOf([{ result: nested }, { result: "label sent" }]));
      expect(bytes).toBeLessThanOrEqual(JUDGE_TRACE_MAX_BYTES);
      expect(isJudgePreviewValueCut(digest)).toBe(true);
      expect(digest).toContain("label sent");
    });
  });

  describe("when media data is what makes it long", () => {
    it("names a picture or file kept as bare base64 in a message, and cuts no words", () => {
      const data = "A".repeat(300_000);
      const notes = wordsOf({ name: "note", characters: 190_000 });
      const input = JSON.stringify([
        { type: "image", image: data },
        { type: "file", mediaType: "application/pdf", data },
        { type: "text", text: notes },
        { type: "text", text: `my receipt: data:image/png;base64,${data}` },
      ]);
      const { digest } = shownOf(spansOf([{ input }]));
      expect(digest).toContain('"image":{"bytes":300000}');
      expect(digest).toContain('"application/pdf","data":{"bytes":300000}');
      expect(digest).toContain(notes);
      expect(isJudgePreviewValueCut(digest)).toBe(false);
    });

    it("names the media and cuts no words", () => {
      const image = `data:image/png;base64,${"A".repeat(50_000)}`;
      const [only] = fitted({
        list: [{ input: JSON.stringify({ text: `my receipt: ${image}, is it paid?` }) }],
        max: 1_000,
      });
      expect(only?.input).toBe('{"text":"my receipt: [image/png, ~50000 bytes], is it paid?"}');
    });
  });
});
