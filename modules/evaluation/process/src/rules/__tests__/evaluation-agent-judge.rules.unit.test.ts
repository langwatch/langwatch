/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-agent-judge.feature
 */
import type { Span } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  cutToEnds,
  searchedSpansOf,
  spanAnswerOf,
} from "../evaluation-agent-judge-answer.rules.ts";
import { judgePageOf } from "../evaluation-agent-judge-page.rules.ts";
import { linksOf } from "../evaluation-agent-judge.rules.ts";

const span = (overrides: Partial<Span>): Span =>
  ({
    span_id: "span-1",
    trace_id: "trace-1",
    parent_id: null,
    type: "tool",
    name: "lookup",
    timestamps: { started_at: 0, finished_at: 12 },
    ...overrides,
  }) as Span;

describe("linksOf", () => {
  it("finds each address in nested content, with and without the sentence's punctuation", () => {
    const content = {
      output: "Read (https://docs.example.com/a). Then https://docs.example.com/b?x=1, please.",
      messages: [{ content: "http://docs.example.com/c" }],
    };

    expect([...linksOf(content)]).toEqual(
      expect.arrayContaining([
        "https://docs.example.com/a",
        "https://docs.example.com/b?x=1",
        "http://docs.example.com/c",
      ]),
    );
  });

  it("holds no part of an address and no address of another scheme", () => {
    const links = linksOf("https://docs.example.com/a/b file:///etc/passwd ftp://example.com/x");

    expect([...links]).toEqual(["https://docs.example.com/a/b"]);
  });

  it("keeps a bracket the address itself opened", () => {
    const link = "https://docs.example.com/Function_(mathematics)";

    expect(linksOf(`Read [this](${link}).`).has(link)).toBe(true);
  });

  it("reads a long run of punctuation in one pass", () => {
    const link = "https://docs.example.com/a";

    expect(linksOf(`${link}${")".repeat(200_000)}`).has(link)).toBe(true);
  });
});

describe("cutToEnds", () => {
  /** @scenario "Long tool answers are cut" */
  it("keeps both ends and says how much it left out", () => {
    const text = `start${"x".repeat(100)}end`;

    expect(cutToEnds({ text, max: 10 })).toBe("start\n[... 98 characters left out ...]\nxxend");
    expect(cutToEnds({ text: "short", max: 10 })).toBe("short");
  });

  /** @scenario "Long tool answers are cut" */
  it("cuts a long input of a span and keeps its output whole", () => {
    const answer = spanAnswerOf({
      span: span({
        input: { type: "text", value: "q".repeat(20_000) },
        output: { type: "text", value: "not found" },
      }),
      protections: { canSeeCapturedInput: true, canSeeCapturedOutput: true },
    });

    expect(answer).toContain("[... 12000 characters left out ...]");
    expect(answer).toContain("not found");
  });
});

describe("spanAnswerOf", () => {
  it("says an input the project's rules took out is hidden, and shows the rest", () => {
    const answer = spanAnswerOf({
      span: span({ output: { type: "text", value: "found" } }),
      protections: { canSeeCapturedInput: false, canSeeCapturedOutput: true },
    });

    expect(answer).toMatch(/Input:\n.*hid/i);
    expect(answer).toContain("found");
  });
});

describe("searchedSpansOf", () => {
  const spans = [
    span({ span_id: "late", timestamps: { started_at: 9, finished_at: 10 } }),
    span({
      span_id: "failed",
      type: "llm",
      error: { has_error: true, message: "Rate limited", stacktrace: [] },
    }),
  ];
  const found = (search: Parameters<typeof searchedSpansOf>[0]["search"]) =>
    searchedSpansOf({ spans, search }).map(({ span_id: id }) => id);

  it("filters by text in any case, type and error, in the order they ran", () => {
    expect(found({})).toEqual(["failed", "late"]);
    expect(found({ text: "RATE" })).toEqual(["failed"]);
    expect(found({ type: "tool" })).toEqual(["late"]);
    expect(found({ only_errors: true })).toEqual(["failed"]);
  });
});

describe("judgePageOf", () => {
  const read = (text: string, mediaType: string) =>
    judgePageOf({ mediaType, bytes: new TextEncoder().encode(text) });

  it.each([
    [
      "<p>Returns</p><style>p{}</style><p>30 days</p>",
      "text/html; charset=utf-8",
      "Returns 30 days",
    ],
    ["<p>Open <script>never closed", "text/html", "Open"],
    ["plain  text", "text/plain", "plain  text"],
    ['{"days":30}', "application/json", '{"days":30}'],
  ])("reads %j as %s", (page, mediaType, text) => {
    expect(read(page, mediaType)).toEqual({ kind: "text", text });
  });

  it("reads no text in an image or a file", () => {
    expect(read("PNG", "image/png")).toEqual({ kind: "not_text" });
    expect(read("%PDF", "application/pdf")).toEqual({ kind: "not_text" });
  });
});
