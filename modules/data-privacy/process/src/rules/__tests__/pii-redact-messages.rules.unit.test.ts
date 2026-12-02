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
      { index: 2, path: "tool_calls.0.function.arguments.n#key", text: "n" },
      { index: 2, path: "tool_calls.0.function.arguments.n", text: "Alice" },
      { index: 3, path: "content", text: "found Alice" },
    ]);
  });
});

describe("tool call arguments", () => {
  /** @scenario "JSON tool arguments are redacted value by value" */
  it("reads each key, string and number of JSON arguments with its key path", () => {
    const message = {
      role: "assistant",
      tool_calls: [
        {
          id: "call_1",
          function: { name: "book", arguments: '{ "who": ["Alice \\"Al\\" Smith"], "seats": 2 }' },
        },
      ],
    };

    expect(slotsOfMessages([message])).toEqual([
      { index: 0, path: "tool_calls.0.function.arguments.who#key", text: "who" },
      { index: 0, path: "tool_calls.0.function.arguments.who.0", text: 'Alice "Al" Smith' },
      { index: 0, path: "tool_calls.0.function.arguments.seats#key", text: "seats" },
      { index: 0, path: "tool_calls.0.function.arguments.seats", text: "2" },
    ]);
    const [rebuilt] = messagesWithRedacted({
      messages: [message],
      redacted: ["who", "[NAME_1]", "seats", "2"],
    });
    expect(rebuilt?.tool_calls).toEqual([
      {
        id: "call_1",
        function: { name: "book", arguments: '{ "who": ["[NAME_1]"], "seats": 2 }' },
      },
    ]);
  });

  it("reads a key and a number, and writes a redacted number back as a JSON string", () => {
    const message = {
      role: "assistant",
      tool_calls: [
        {
          id: "c",
          function: { name: "f", arguments: '{"cc":{"alice@acme.com":true},"phone":15551234567}' },
        },
      ],
    };

    expect(slotsOfMessages([message]).map(({ text }) => text)).toEqual([
      "cc",
      "alice@acme.com",
      "phone",
      "15551234567",
    ]);
    const [rebuilt] = messagesWithRedacted({
      messages: [message],
      redacted: ["cc", "[EMAIL_1]", "phone", "[PHONE_1]"],
    });
    expect((rebuilt?.tool_calls as unknown[] | undefined)?.[0]).toMatchObject({
      function: { arguments: '{"cc":{"[EMAIL_1]":true},"phone":"[PHONE_1]"}' },
    });
  });

  it("keeps every other byte as sent, big integers and earlier duplicate keys included", () => {
    const args = '{"id":12345678901234567890,"to":"x","to":"Alice"}';
    const message = {
      role: "assistant",
      tool_calls: [{ id: "c", function: { name: "f", arguments: args } }],
    };

    expect(slotsOfMessages([message]).map(({ text }) => text)).toEqual([
      "id",
      "12345678901234567890",
      "to",
      "x",
      "to",
      "Alice",
    ]);
    const [rebuilt] = messagesWithRedacted({
      messages: [message],
      redacted: ["id", "12345678901234567890", "to", "x", "to", "[NAME_1]"],
    });
    expect((rebuilt?.tool_calls as unknown[] | undefined)?.[0]).toMatchObject({
      function: { arguments: '{"id":12345678901234567890,"to":"x","to":"[NAME_1]"}' },
    });
  });

  it("keeps arguments that changed nothing exactly as sent", () => {
    const message = {
      role: "assistant",
      tool_calls: [{ id: "c", function: { name: "f", arguments: '{ "x": "hi" }' } }],
    };

    const [rebuilt] = messagesWithRedacted({ messages: [message], redacted: ["x", "hi"] });

    expect(rebuilt?.tool_calls).toEqual(message.tool_calls);
  });

  function callWith(args: string) {
    return {
      role: "assistant",
      tool_calls: [{ id: "c", function: { name: "f", arguments: args } }],
    };
  }

  function rebuiltArguments(args: string, redacted: string[]): string {
    const [rebuilt] = messagesWithRedacted({ messages: [callWith(args)], redacted });
    const call = (rebuilt?.tool_calls as { function: { arguments: string } }[] | undefined)?.[0];
    return call?.function.arguments ?? "";
  }

  it("reads decimal, negative and exponent numbers as written", () => {
    expect(slotsOfMessages([callWith('{"n":[-1.5e+3,0.25,-7]}')]).map(({ text }) => text)).toEqual([
      "n",
      "-1.5e+3",
      "0.25",
      "-7",
    ]);
  });

  it("decodes escapes in a key and marks its path as a key", () => {
    expect(slotsOfMessages([callWith('{"\\u0041\\"b":1}')])).toEqual([
      { index: 0, path: 'tool_calls.0.function.arguments.A"b#key', text: 'A"b' },
      { index: 0, path: 'tool_calls.0.function.arguments.A"b', text: "1" },
    ]);
  });

  it("names a key and its value apart when they hold the same text", () => {
    expect(slotsOfMessages([callWith('{"Bob":"Bob"}')]).map(({ path }) => path)).toEqual([
      "tool_calls.0.function.arguments.Bob#key",
      "tool_calls.0.function.arguments.Bob",
    ]);
  });

  it("paths a member of an object inside an array by its index", () => {
    expect(slotsOfMessages([callWith('[{"a":"Bob"},{"a":"Al"}]')]).map(({ path }) => path)).toEqual(
      [
        "tool_calls.0.function.arguments.0.a#key",
        "tool_calls.0.function.arguments.0.a",
        "tool_calls.0.function.arguments.1.a#key",
        "tool_calls.0.function.arguments.1.a",
      ],
    );
  });

  it("escapes a redacted value that keeps a quote or backslash, so the arguments still parse", () => {
    const args = rebuiltArguments('{"note":"Bob said \\"hi\\" \\\\ ok"}', [
      "note",
      '[NAME_1] said "hi" \\ ok',
    ]);

    expect(JSON.parse(args)).toEqual({ note: '[NAME_1] said "hi" \\ ok' });
  });

  it("reads JSON-like arguments that do not parse as one string", () => {
    expect(slotsOfMessages([callWith('{"a":')])).toEqual([
      { index: 0, path: "tool_calls.0.function.arguments", text: '{"a":' },
    ]);
  });

  it("reads arguments that are not a JSON object or array as one string", () => {
    const message = {
      role: "assistant",
      tool_calls: [{ id: "c", function: { name: "f", arguments: "call Alice" } }],
    };

    expect(slotsOfMessages([message])).toEqual([
      { index: 0, path: "tool_calls.0.function.arguments", text: "call Alice" },
    ]);
  });
});

describe("messagesWithRedacted", () => {
  /** @scenario "Chat messages keep their shape and only their strings change" */
  it("puts the redacted strings back and passes every other field through", () => {
    const redacted = ["Be brief", "I am [NAME_1]", "n", "[NAME_1]", "found [NAME_1]"];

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
    expect(piecesOf({ texts: ["", "   ", "\u001c\u0085", "Bob"] })).toEqual([
      { slot: 3, offset: 0, text: "Bob" },
    ]);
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
