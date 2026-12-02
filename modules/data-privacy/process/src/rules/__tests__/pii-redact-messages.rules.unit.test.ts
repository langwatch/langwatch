import { describe, expect, it } from "vitest";

import { batchesOf, hasLoneSurrogate, piecesOf } from "../pii-redact-batches.rules.ts";
import { messagesWithRedacted, slotsOfMessages } from "../pii-redact-messages.rules.ts";

const MESSAGES = [
  { role: "system", content: "Be brief" },
  {
    role: "user",
    content: [
      { type: "text", text: "I am Alice" },
      { type: "image_url", image_url: { url: "https://acme.test/a.png" } },
    ],
  },
  {
    role: "assistant",
    content: null,
    tool_calls: [
      { id: "call_1", type: "function", function: { name: "lookup", arguments: '{"n":"Alice"}' } },
    ],
  },
  { role: "tool", tool_call_id: "call_1", content: "found Alice" },
];

describe("slotsOfMessages", () => {
  it("reads message text, text parts and tool call arguments with their paths", () => {
    expect(slotsOfMessages(MESSAGES)).toEqual([
      { index: 0, path: "content", text: "Be brief" },
      { index: 1, path: "content.0.text", text: "I am Alice" },
      { index: 2, path: "tool_calls.0.function.arguments", text: '{"n":"Alice"}' },
      { index: 3, path: "content", text: "found Alice" },
    ]);
  });
});

describe("messagesWithRedacted", () => {
  /** @scenario "Chat messages keep their shape and only their strings change" */
  it("puts the redacted strings back and passes every other field through", () => {
    const redacted = ["Be brief", "I am [NAME_1]", '{"n":"[NAME_1]"}', "found [NAME_1]"];

    const result = messagesWithRedacted({ messages: MESSAGES, redacted });

    expect(result).toEqual([
      { role: "system", content: "Be brief" },
      {
        role: "user",
        content: [
          { type: "text", text: "I am [NAME_1]" },
          { type: "image_url", image_url: { url: "https://acme.test/a.png" } },
        ],
      },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "lookup", arguments: '{"n":"[NAME_1]"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: "found [NAME_1]" },
    ]);
    expect(MESSAGES[1]?.content).toEqual([
      { type: "text", text: "I am Alice" },
      { type: "image_url", image_url: { url: "https://acme.test/a.png" } },
    ]);
  });
});

describe("piecesOf", () => {
  /** @scenario "A long text is cut into pieces and its findings keep their place" */
  it("cuts a long text at whitespace and keeps each piece's offset", () => {
    const text = `${"word ".repeat(30)}Alice`;

    const pieces = piecesOf({ texts: [text], limit: 40 });

    expect(pieces.map((p) => text.slice(p.offset, p.offset + p.text.length))).toEqual(
      pieces.map((p) => p.text),
    );
    expect(pieces.every((p) => p.text.length <= 40)).toBe(true);
    expect(pieces.at(-1)?.text.endsWith("Alice")).toBe(true);
    expect(pieces.map((p) => p.text).join("")).toBe(text);
  });

  it("never cuts a surrogate pair in half", () => {
    const text = "😀".repeat(30);

    const pieces = piecesOf({ texts: [text], limit: 7 });

    expect(pieces.some((p) => hasLoneSurrogate(p.text))).toBe(false);
    expect(pieces.map((p) => p.text).join("")).toBe(text);
  });

  it("skips empty and whitespace-only strings", () => {
    expect(piecesOf({ texts: ["", "   ", "Bob"] })).toEqual([{ slot: 2, offset: 0, text: "Bob" }]);
  });

  /** @scenario "A long text is cut at the safest boundary near the limit" */
  it("prefers a line break over the space closest to the limit", () => {
    const text = "Call Alice Smith.\nThen Bob Jones";

    const pieces = piecesOf({ texts: [text], limit: 26 });

    expect(pieces.map((p) => p.text)).toEqual(["Call Alice Smith.\n", "Then Bob Jones"]);
  });

  it("prefers a sentence end over a space inside a name", () => {
    const text = "Hi there. Bob Jones";

    const pieces = piecesOf({ texts: [text], limit: 14 });

    expect(pieces.map((p) => p.text)).toEqual(["Hi there. ", "Bob Jones"]);
  });

  it("cuts compact JSON at its punctuation, keeping an email whole", () => {
    const text = '{"id":1,"to":"alice@acme.com"}';

    const pieces = piecesOf({ texts: [text], limit: 24 });

    expect(pieces.map((p) => p.text)).toEqual(['{"id":1,"to":"', 'alice@acme.com"}']);
  });
});

describe("batchesOf", () => {
  it("packs pieces in order into batches within the limit", () => {
    const pieces = ["aaaa", "bbb", "cc", "dddd"].map((text, slot) => ({ slot, offset: 0, text }));

    expect(batchesOf({ pieces, limit: 7 }).map((b) => b.map((p) => p.text))).toEqual([
      ["aaaa", "bbb"],
      ["cc", "dddd"],
    ]);
  });
});
