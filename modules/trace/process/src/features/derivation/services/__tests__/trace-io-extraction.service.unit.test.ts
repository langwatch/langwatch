import type { NormalizedSpan } from "@langwatch/trace-contract";
import { NormalizedSpanKind, NormalizedStatusCode } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TraceCanonicalisationService } from "#features/derivation/services/trace-canonicalisation.service";

import {
  buildStructuredIoPreview,
  IO_PREVIEW_BYTES,
} from "../../../projection/rules/trace-projection-lean.rules.ts";
import { TraceIOExtractionService } from "../trace-io-extraction.service.ts";

const service = TraceIOExtractionService.create(TraceCanonicalisationService.create());

function createTestSpan(overrides: Partial<NormalizedSpan> = {}): NormalizedSpan {
  return {
    id: "span-1",
    traceId: "trace-1",
    spanId: "span-1",
    tenantId: "tenant-1",
    parentSpanId: null,
    parentTraceId: null,
    parentIsRemote: null,
    sampled: true,
    startTimeUnixMs: 1000,
    endTimeUnixMs: 2000,
    durationMs: 1000,
    name: "test-span",
    kind: NormalizedSpanKind.INTERNAL,
    resourceAttributes: {},
    spanAttributes: {},
    events: [],
    links: [],
    statusMessage: null,
    statusCode: NormalizedStatusCode.UNSET,
    instrumentationScope: { name: "test", version: null },
    droppedAttributesCount: 0 as const,
    droppedEventsCount: 0 as const,
    droppedLinksCount: 0 as const,
    cost: null,
    nonBilledCost: null,
    ...overrides,
  };
}

describe("TraceIOExtractionService", () => {
  describe("when gen_ai.output.messages contains a structured JSON result", () => {
    it("keeps assistant content as readable JSON text", () => {
      const output = { greeting: "Hallo" };
      const messages = [{ role: "assistant", content: JSON.stringify(output) }];
      const span = createTestSpan({
        spanAttributes: {
          "gen_ai.output.messages": messages,
        },
      });

      const result = service.extractRichIOFromSpan(span, "output");

      expect(result).toEqual({
        raw: messages,
        text: JSON.stringify(output),
        source: "gen_ai",
      });
    });
  });

  describe("when an AI SDK 7 structured output arrives as a GenAI text part", () => {
    /** @scenario "AI SDK 7 structured output in a GenAI text part is surfaced as the primary output" */
    it("keeps the JSON answer as the output text", () => {
      const answer = JSON.stringify({ answer: "The conversation went on for the" });
      const span = createTestSpan({
        name: "chat gpt-6-luna",
        spanAttributes: {
          "gen_ai.output.messages": JSON.stringify([
            {
              role: "assistant",
              parts: [{ type: "text", content: answer }],
              finish_reason: "stop",
            },
          ]),
        },
      });

      const result = service.extractRichIOFromSpan(span, "output");

      expect(result?.text).toBe(answer);
    });
  });

  describe("extractRichIOFromSpan()", () => {
    describe("when langwatch.input is a JSON object with 'input' key", () => {
      it("extracts the text from the input key", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": { input: "🐥" },
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        expect(result!.text).toBe("🐥");
        expect(result!.source).toBe("langwatch");
      });
    });

    describe("when langwatch.input is a JSON object with 'question' key", () => {
      it("extracts the text from the question key", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": { question: "What is 2+2?" },
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        expect(result!.text).toBe("What is 2+2?");
      });
    });

    describe("when langwatch.input is a JSON object with 'query' key", () => {
      it("extracts the text from the query key", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": { query: "search term" },
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        expect(result!.text).toBe("search term");
      });
    });

    describe("when langwatch.output is a JSON object with 'output' key", () => {
      it("extracts the text from the output key", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.output": { output: "The answer is 4" },
          },
        });

        const result = service.extractRichIOFromSpan(span, "output");

        expect(result).not.toBeNull();
        expect(result!.text).toBe("The answer is 4");
      });
    });

    describe("when langwatch.input is a JSON object with 'answer' key", () => {
      it("extracts the text from the answer key", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": { answer: "42" },
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        expect(result!.text).toBe("42");
      });
    });

    describe("when langwatch.input is a plain string", () => {
      it("returns the string directly", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": "hello world",
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        expect(result!.text).toBe("hello world");
      });
    });

    describe("when langwatch.input is a JSON object with nested inputs", () => {
      it("extracts text from LangChain-style inputs wrapper", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": { inputs: { input: "nested hello" } },
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        expect(result!.text).toBe("nested hello");
      });
    });

    describe("when langwatch.input is a JSON object with no recognized keys", () => {
      it("returns null from the semantic path — fallback happens in callers", () => {
        // This is the key invariant: `extractRichIOFromSpan` must NOT return a
        // non-null result for pure-fallback cases. Otherwise ranking logic
        // (`extractLastOutput`, `accumulateIO`) would treat a random
        // `{foo:"bar"}` span as equivalent to a span with a real `content`
        // match and let the former shadow the latter.
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": { foo: "bar", baz: 123 },
          },
        });

        expect(service.extractRichIOFromSpan(span, "input")).toBeNull();
      });

      it("extractFallbackIOFromSpan returns a stringified representation", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": { foo: "bar", baz: 123 },
          },
        });

        const fb = service.extractFallbackIOFromSpan(span, "input");

        expect(fb).not.toBeNull();
        expect(fb!.source).toBe("langwatch");
        expect(fb!.raw).toEqual({ foo: "bar", baz: 123 });
        expect(JSON.parse(fb!.text)).toEqual({ foo: "bar", baz: 123 });
      });

      it("extractFirstInput falls back to stringified payload when no semantic match exists", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": { foo: "bar", baz: 123 },
          },
        });

        const result = service.extractFirstInput([span]);

        expect(result).not.toBeNull();
        expect(JSON.parse(result!.text)).toEqual({ foo: "bar", baz: 123 });
      });
    });

    describe("given a span with a fallback-only shape alongside one with a semantic match", () => {
      it("extractLastOutput prefers the span with a semantic content match even when another span is fallback-only", () => {
        // Span A has real content. Span B has an unrecognized shape. Without
        // the semantic/fallback split, B could shadow A by finishing later.
        const spanA = createTestSpan({
          spanId: "a",
          startTimeUnixMs: 100,
          endTimeUnixMs: 200,
          spanAttributes: {
            "langwatch.output": { content: "the real answer" },
          },
        });
        const spanB = createTestSpan({
          spanId: "b",
          startTimeUnixMs: 150,
          endTimeUnixMs: 300,
          spanAttributes: {
            "langwatch.output": { totally: "unknown", shape: true },
          },
        });

        const result = service.extractLastOutput([spanA, spanB]);

        expect(result).not.toBeNull();
        expect(result!.text).toBe("the real answer");
      });
    });

    describe("when langwatch.output wraps the real payload in a single unknown key", () => {
      it("recurses through the wrapper and extracts the inner content", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.output": {
              data: { content: "COMPANY_ANALYSIS", formatName: "standard" },
            },
          },
        });

        const result = service.extractRichIOFromSpan(span, "output");

        expect(result).not.toBeNull();
        expect(result!.text).toBe("COMPANY_ANALYSIS");
      });
    });

    describe("when langwatch.input has message-like structure", () => {
      it("prefers message extraction over plain JSON extraction", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": { content: "message content", input: "other" },
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        expect(result!.text).toBe("message content");
      });
    });

    describe("when langwatch.input has 'prompt' key (Haystack)", () => {
      it("extracts the text from the prompt key", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": { prompt: "Tell me about AI" },
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        expect(result!.text).toBe("Tell me about AI");
      });
    });

    describe("when langwatch.input is a JSON-encoded string with 'message' and 'history'", () => {
      it("parses the JSON and extracts the message field", () => {
        const payload = {
          message: "I think you should have some options for me to easily select, like 1, 2, 3",
          history: [
            { role: "user", content: "decide my dinner tonight" },
            { role: "assistant", content: "some long suggestion" },
          ],
          thread_id: "c9d826f2-d1d1-4807-a3f8-77a016883b14",
        };
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": JSON.stringify(payload),
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        expect(result!.text).toBe(
          "I think you should have some options for me to easily select, like 1, 2, 3",
        );
        expect(result!.source).toBe("langwatch");
      });
    });

    describe("when langwatch.input is a non-JSON string that contains braces", () => {
      it("returns the raw string without erroring", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": "{not really json",
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        expect(result!.text).toBe("{not really json");
      });
    });

    describe("when langwatch.output is a JSON-encoded string with 'output' key", () => {
      it("parses the JSON and extracts the output field", () => {
        const encoded = JSON.stringify({
          output: "The answer is 42",
          trace_id: "abc",
        });
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.output": encoded,
          },
        });

        const result = service.extractRichIOFromSpan(span, "output");

        expect(result).not.toBeNull();
        expect(result!.text).toBe("The answer is 42");
      });
    });

    describe("when langwatch.output is deeply nested under multiple wrapper keys", () => {
      it("recurses through every single-key wrapper to find the content", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.output": {
              outer: { middle: { inner: { content: "found at depth 4" } } },
            },
          },
        });

        const result = service.extractRichIOFromSpan(span, "output");

        expect(result).not.toBeNull();
        expect(result!.text).toBe("found at depth 4");
      });
    });

    describe("when langwatch.output is a wrapper whose value is a non-empty primitive", () => {
      it("semantic path returns null; extractLastOutput falls back to stringified", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.output": { customWrapper: "the actual answer" },
          },
        });

        // Heuristic can't extract — we don't know which key holds the answer.
        expect(service.extractRichIOFromSpan(span, "output")).toBeNull();

        // But the caller still gets a stringified fallback rather than null.
        const lastOutput = service.extractLastOutput([span]);
        expect(lastOutput).not.toBeNull();
        expect(lastOutput!.text).toBe('{"customWrapper":"the actual answer"}');
      });
    });

    describe("when langwatch.output is an object with a circular reference", () => {
      it("does not crash — returns null since stringification is not possible", () => {
        const obj: Record<string, unknown> = { name: "loop" };
        obj.self = obj;
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.output": obj,
          },
        });

        // Should not throw — the try/catch around JSON.stringify handles it.
        expect(service.extractRichIOFromSpan(span, "output")).toBeNull();
        expect(service.extractFallbackIOFromSpan(span, "output")).toBeNull();
      });
    });

    describe("when langwatch.output is an empty object or empty array", () => {
      it("returns null for an empty object — nothing meaningful to render", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.output": {},
          },
        });

        expect(service.extractRichIOFromSpan(span, "output")).toBeNull();
        expect(service.extractFallbackIOFromSpan(span, "output")).toBeNull();
      });

      it("returns null for an empty array", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.output": [],
          },
        });

        expect(service.extractRichIOFromSpan(span, "output")).toBeNull();
        expect(service.extractFallbackIOFromSpan(span, "output")).toBeNull();
      });
    });

    describe("when langwatch.output is a wrapper with only empty leaves", () => {
      it("returns null for { data: {} } — fallback must not surface useless payloads", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.output": { data: {} },
          },
        });

        expect(service.extractFallbackIOFromSpan(span, "output")).toBeNull();
      });

      it("returns null for { result: [] }", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.output": { result: [] },
          },
        });

        expect(service.extractFallbackIOFromSpan(span, "output")).toBeNull();
      });

      it("returns null for deeply nested empty leaves like { a: { b: '' } }", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.output": { a: { b: "" } },
          },
        });

        expect(service.extractFallbackIOFromSpan(span, "output")).toBeNull();
      });

      it("still surfaces a wrapper that has at least one meaningful leaf", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.output": { data: { nested: "real" } },
          },
        });

        const fb = service.extractFallbackIOFromSpan(span, "output");
        expect(fb).not.toBeNull();
        expect(fb!.text).toBe('{"data":{"nested":"real"}}');
      });
    });
  });

  // Anthropic/Claude Code double-wrap normalization: some agent runtimes
  // wrap every typed content block (thinking/tool_use/tool_result) inside
  // a generic {type:"text", text:"<JSON of the real block>"} envelope. The
  // extractor unwraps that shape at ingest time; these tests pin both the
  // unwrap behavior AND the conservative rules protecting legitimate text.
  describe("given a double-wrapped typed block", () => {
    describe("when assistant content wraps a thinking block in a text envelope", () => {
      it("unwraps the thinking block on the raw output", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": [
              {
                role: "assistant",
                content: [
                  {
                    type: "text",
                    text: '{"type":"thinking","thinking":"Let me think about this carefully."}',
                  },
                ],
              },
            ],
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        const messages = result!.raw as {
          role: string;
          content: Record<string, unknown>[];
        }[];
        expect(messages[0]!.content[0]).toEqual({
          type: "thinking",
          thinking: "Let me think about this carefully.",
        });
      });
    });

    describe("when assistant content wraps a tool_use block in a text envelope", () => {
      it("unwraps the tool_use block on the raw output", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": [
              {
                role: "assistant",
                content: [
                  {
                    type: "text",
                    text: '{"type":"tool_use","id":"toolu_01","name":"Read","input":{"file_path":"/tmp/x"}}',
                  },
                ],
              },
            ],
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        const messages = result!.raw as {
          role: string;
          content: Record<string, unknown>[];
        }[];
        expect(messages[0]!.content[0]).toEqual({
          type: "tool_use",
          id: "toolu_01",
          name: "Read",
          input: { file_path: "/tmp/x" },
        });
      });
    });

    describe("when user content wraps a tool_result block in a text envelope", () => {
      it("unwraps the tool_result block on the raw output", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: '{"tool_use_id":"toolu_01","type":"tool_result","content":"file contents here","is_error":false}',
                  },
                ],
              },
            ],
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        const messages = result!.raw as {
          role: string;
          content: Record<string, unknown>[];
        }[];
        expect(messages[0]!.content[0]).toEqual({
          tool_use_id: "toolu_01",
          type: "tool_result",
          content: "file contents here",
          is_error: false,
        });
      });
    });

    describe("when text envelope wraps a JSON-encoded string of a typed block (langwatch.input as string)", () => {
      it("parses the string and unwraps the inner block", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": JSON.stringify([
              {
                role: "assistant",
                content: [
                  {
                    type: "text",
                    text: '{"type":"thinking","thinking":"hmm"}',
                  },
                ],
              },
            ]),
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        const messages = result!.raw as {
          role: string;
          content: Record<string, unknown>[];
        }[];
        expect(messages[0]!.content[0]).toEqual({
          type: "thinking",
          thinking: "hmm",
        });
      });
    });

    describe("when a regular text block is plain prose", () => {
      it("leaves the text block untouched", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: "what is the weather like today?",
                  },
                ],
              },
            ],
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        const messages = result!.raw as {
          role: string;
          content: Record<string, unknown>[];
        }[];
        expect(messages[0]!.content[0]).toEqual({
          type: "text",
          text: "what is the weather like today?",
        });
      });
    });

    describe("when a text block's text field is JSON-shaped but not a typed block", () => {
      it("leaves the text block untouched (no `type` field on parsed object)", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    // Looks like JSON but isn't a typed-block envelope —
                    // could be data the user pasted into chat. Don't unwrap.
                    text: '{"order_id":"1234","amount":99.99}',
                  },
                ],
              },
            ],
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        const messages = result!.raw as {
          role: string;
          content: Record<string, unknown>[];
        }[];
        expect(messages[0]!.content[0]).toEqual({
          type: "text",
          // Original text preserved verbatim.
          text: '{"order_id":"1234","amount":99.99}',
        });
      });
    });

    describe("when a text block's text field is a JSON-shaped typed block of `type:text`", () => {
      it("does NOT unwrap (would just produce another text block)", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: '{"type":"text","text":"nested but same kind"}',
                  },
                ],
              },
            ],
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        const messages = result!.raw as {
          role: string;
          content: Record<string, unknown>[];
        }[];
        // We only unwrap when the inner type differs from "text" — preserves
        // user-pasted JSON content that happens to look chat-shaped.
        expect(messages[0]!.content[0]).toEqual({
          type: "text",
          text: '{"type":"text","text":"nested but same kind"}',
        });
      });
    });

    describe("when a text block's text field is broken JSON", () => {
      it("leaves the text block as plain text (no exception thrown)", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": [
              {
                role: "assistant",
                content: [
                  {
                    type: "text",
                    text: '{"type":"thinking","thinking":"unterminated…',
                  },
                ],
              },
            ],
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        const messages = result!.raw as {
          role: string;
          content: Record<string, unknown>[];
        }[];
        expect(messages[0]!.content[0]).toEqual({
          type: "text",
          text: '{"type":"thinking","thinking":"unterminated…',
        });
      });
    });

    describe("when content is a proper Anthropic mixed-block array (no envelope)", () => {
      it("preserves every block exactly as authored", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": [
              {
                role: "assistant",
                content: [
                  { type: "thinking", thinking: "should I…" },
                  { type: "text", text: "Sure, I can help." },
                  {
                    type: "tool_use",
                    id: "toolu_02",
                    name: "Bash",
                    input: { command: "ls" },
                  },
                ],
              },
            ],
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        const messages = result!.raw as {
          role: string;
          content: Record<string, unknown>[];
        }[];
        expect(messages[0]!.content).toEqual([
          { type: "thinking", thinking: "should I…" },
          { type: "text", text: "Sure, I can help." },
          {
            type: "tool_use",
            id: "toolu_02",
            name: "Bash",
            input: { command: "ls" },
          },
        ]);
      });
    });

    describe("when content is a plain string (no chat-array shape)", () => {
      it("returns the plain string raw value untouched", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": "hey, can you help me with my order?",
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        expect(result!.raw).toBe("hey, can you help me with my order?");
      });
    });

    describe("when langwatch.input is a JSON object using a wrapper key", () => {
      it("preserves the wrapper-key shape (still extracts text via existing path)", () => {
        const span = createTestSpan({
          spanAttributes: {
            "langwatch.input": { question: "What is 2+2?" },
          },
        });

        const result = service.extractRichIOFromSpan(span, "input");

        expect(result).not.toBeNull();
        // Wrapper-key extraction still works.
        expect(result!.text).toBe("What is 2+2?");
        // Raw is preserved (no normalization edge-case touches it because
        // there's no `type:"text"` envelope to unwrap).
        expect(result!.raw).toEqual({ question: "What is 2+2?" });
      });
    });
  });

  // A Langy turn as it really lands: an empty-IO langy.turn root plus a
  // doStream-style LLM child whose chat payload starts with a huge
  // developer-role message and ends with the user's short text — over the
  // ingest preview budget, so the child's attribute is the LEANED preview.
  // The trace headline must still be the user's text and reply, never the raw truncated prompt.
  describe("given a langy.turn root with empty IO and a doStream child carrying a developer-first chat payload", () => {
    const fullInput = JSON.stringify([
      {
        role: "developer",
        content: "You are OpenCode. " + "x".repeat(80 * 1024),
      },
      { role: "assistant", content: "Earlier reply for context." },
      { role: "user", content: [{ type: "input_text", text: "hi" }] },
    ]);
    // Exactly what ingest stores inline after leanForProjection (ADR-022).
    const leanedInput = buildStructuredIoPreview(fullInput, IO_PREVIEW_BYTES)!;

    const makeTurnSpans = () => [
      createTestSpan({
        spanId: "turn-root",
        name: "langy.turn",
        spanAttributes: {},
      }),
      createTestSpan({
        spanId: "do-stream",
        parentSpanId: "turn-root",
        name: "ai.streamText.doStream",
        startTimeUnixMs: 1100,
        endTimeUnixMs: 1900,
        spanAttributes: {
          "gen_ai.input.messages": leanedInput,
          "gen_ai.output.messages": JSON.stringify([
            { role: "assistant", content: "Langy, the LangWatch agent. Hi!" },
          ]),
        },
      }),
    ];

    describe("when extracting the trace input", () => {
      it("extracts the latest user message text, not the raw JSON", () => {
        const input = service.extractFirstInput(makeTurnSpans());

        expect(input).not.toBeNull();
        expect(input!.text).toBe("hi");
      });

      it("keeps parsed messages (developer role intact) as the raw value for the message views", () => {
        const input = service.extractFirstInput(makeTurnSpans());

        const messages = input!.raw as { role: string }[];
        expect(Array.isArray(messages)).toBe(true);
        expect(messages[0]!.role).toBe("developer");
        expect(messages[messages.length - 1]!.role).toBe("user");
      });
    });

    describe("when extracting the trace output", () => {
      it("extracts the assistant reply text", () => {
        const output = service.extractLastOutput(makeTurnSpans());

        expect(output).not.toBeNull();
        expect(output!.text).toBe("Langy, the LangWatch agent. Hi!");
      });
    });
  });

  describe("when a span carries serialised LangChain messages", () => {
    const dumpd = (className: string, kwargs: Record<string, unknown>) => ({
      lc: 1,
      type: "constructor",
      id: ["langchain", "schema", "messages", className],
      kwargs,
    });

    /** @scenario "A span input of LangChain messages gives the trace the last user message as input" */
    it("reads the last user message as the input text", () => {
      const span = createTestSpan({
        spanAttributes: {
          "langwatch.input": {
            messages: [
              [
                dumpd("SystemMessage", {
                  content: "You are a helpful travel agent.",
                  type: "system",
                }),
                dumpd("HumanMessage", {
                  content: [{ type: "text", text: "What is the weather in Paris?" }],
                  type: "human",
                }),
              ],
            ],
          },
        },
      });

      expect(service.extractRichIOFromSpan(span, "input")?.text).toBe(
        "What is the weather in Paris?",
      );
    });

    /** @scenario "A span input of LangChain messages gives the trace the last user message as input" */
    it("does not take a system prompt as the input text when no user message has text", () => {
      const span = createTestSpan({
        spanAttributes: {
          "langwatch.input": {
            messages: [
              [dumpd("SystemMessage", { content: "You are a helpful agent.", type: "system" })],
            ],
          },
        },
      });

      expect(service.extractRichIOFromSpan(span, "input")).toBeNull();
    });

    /** @scenario "A span output of LangChain messages gives the trace the last assistant reply as output" */
    it("reads the last assistant message with text as the output text", () => {
      const span = createTestSpan({
        spanAttributes: {
          "langwatch.output": {
            messages: [
              dumpd("HumanMessage", { content: "What is the weather in Paris?", type: "human" }),
              dumpd("AIMessage", {
                content: "",
                type: "ai",
                tool_calls: [{ name: "get_weather", args: { city: "Paris" }, id: "call_1" }],
              }),
              dumpd("ToolMessage", { content: "Sunny, 22C", type: "tool", tool_call_id: "call_1" }),
              dumpd("AIMessage", { content: "It is sunny and 22C in Paris.", type: "ai" }),
            ],
          },
        },
      });

      expect(service.extractRichIOFromSpan(span, "output")?.text).toBe(
        "It is sunny and 22C in Paris.",
      );
    });
  });
});
