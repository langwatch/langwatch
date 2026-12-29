/**
 * Tool calls sent as an OTLP list or object go by where they sit, as the same JSON text's do.
 * Spec: modules/data-privacy/specs/span-content-drop.feature
 */
import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type Disposition,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { OtlpAnyValue, OtlpKeyValue, OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it } from "vitest";

import { OtlpSpanContentDropService } from "../otlp-span-content-drop.service.ts";
import {
  ARGUMENTS_MARKER,
  OWN_DATA_MARKER,
  OWN_DATA_SPANS,
  RESULT_MARKER,
  TEXT_MARKER,
  TOOL_CALL_FORMATS,
  type ToolCallFormat,
  spanOf,
} from "./tool-call-formats.fixture.ts";

function toolsSetTo(disposition: Disposition): ResolvedDataPrivacy {
  const { categories } = PLATFORM_DEFAULT_DATA_PRIVACY;

  return {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    categories: { ...categories, tools: { ...categories.tools, disposition } },
  };
}

const service = OtlpSpanContentDropService.create({
  dataPrivacy: { getResolvedForProject: () => Promise.reject(new Error("not resolved here")) },
  nativePolicyEnforced: true,
});

/** A JSON value as the OTLP list or object a sender would put on the wire. */
function asOtlp(value: unknown): OtlpAnyValue {
  if (Array.isArray(value)) return { arrayValue: { values: value.map(asOtlp) } };
  if (value === null) return {};
  if (typeof value === "object") {
    const values = Object.entries(value).map(([key, entry]) => ({ key, value: asOtlp(entry) }));
    return { kvlistValue: { values } };
  }
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value !== "number") return {};
  return Number.isInteger(value) ? { intValue: value } : { doubleValue: value };
}

/** The value as JSON reads it, to compare a list with its text. */
function asJson(value: OtlpAnyValue | undefined): unknown {
  if (value === undefined) return undefined;
  if (typeof value.stringValue === "string") return value.stringValue;
  if (value.arrayValue) return value.arrayValue.values.map(asJson);
  if (value.kvlistValue) {
    return Object.fromEntries(
      value.kvlistValue.values.map(({ key, value: v }) => [key, asJson(v)]),
    );
  }
  return value.boolValue ?? value.intValue ?? value.doubleValue ?? null;
}

/** Every JSON list or object text in the list, sent as that list or object instead. */
function asLists(attributes: OtlpKeyValue[]): OtlpKeyValue[] {
  return attributes.map((attribute) => {
    const text = attribute.value.stringValue;
    if (typeof text !== "string" || !/^\s*[[{]/.test(text)) return attribute;
    return { ...attribute, value: asOtlp(JSON.parse(text)) };
  });
}

function listSpanOf(format: ToolCallFormat): OtlpSpan {
  const span = spanOf(format);
  return {
    ...span,
    attributes: asLists(span.attributes),
    events: span.events.map((event) => ({ ...event, attributes: asLists(event.attributes) })),
  };
}

/** Each attribute and event attribute as JSON reads it, whichever form carried it. */
function readSpan(span: OtlpSpan): unknown {
  const read = (attributes: OtlpKeyValue[]) =>
    attributes.map(({ key, value }) => {
      const text = value.stringValue;
      const isJson = typeof text === "string" && /^\s*[[{]/.test(text);
      return [key, isJson ? JSON.parse(text) : asJson(value)];
    });
  return [read(span.attributes), span.events.map((event) => read(event.attributes))];
}

describe("OtlpSpanContentDropService tool calls sent as lists", () => {
  describe("given tool calls set to Dropped", () => {
    describe.each(TOOL_CALL_FORMATS.map((format) => [format.name, format] as const))(
      "when %s arrives as OTLP lists and objects",
      (_name, format) => {
        const span = listSpanOf(format);
        service.stripSpanContent({ span, policy: toolsSetTo("drop") });
        const stored = JSON.stringify(span);

        /** @scenario "A conversation sent as a list loses its tool calls where its text would" */
        it("removes the tool's arguments and result", () => {
          expect(stored).not.toContain(ARGUMENTS_MARKER);
          expect(stored).not.toContain(RESULT_MARKER);
        });

        /** @scenario "A conversation sent as a list loses its tool calls where its text would" */
        it("keeps what the same conversation keeps as JSON text", () => {
          const asText = spanOf(format);
          service.stripSpanContent({ span: asText, policy: toolsSetTo("drop") });

          expect(readSpan(span)).toEqual(readSpan(asText));
        });

        /** @scenario "A conversation sent as a list loses its tool calls where its text would" */
        it.runIf(format.hasText)("keeps the ordinary text beside them", () => {
          expect(stored).toContain(TEXT_MARKER);
        });
      },
    );

    describe.each(OWN_DATA_SPANS.map((format) => [format.name, format] as const))(
      "when a step carries %s as lists and objects",
      (_name, format) => {
        /** @scenario "A conversation sent as a list loses its tool calls where its text would" */
        it("stores the value exactly as it arrived", () => {
          const span = listSpanOf(format);
          const asText = spanOf(format);
          service.stripSpanContent({ span, policy: toolsSetTo("drop") });
          service.stripSpanContent({ span: asText, policy: toolsSetTo("drop") });

          expect(readSpan(span)).toEqual(readSpan(asText));
          expect(JSON.stringify(span)).toContain(OWN_DATA_MARKER);
        });
      },
    );

    const KEY = "gen_ai.input.messages";
    const spanWith = (value: OtlpAnyValue): OtlpSpan => ({
      ...spanOf({ name: "list", spanName: "chat", attributes: {}, hasText: true }),
      attributes: [{ key: KEY, value }],
    });

    /** @scenario "A conversation sent as a list loses its tool calls where its text would" */
    it("reads a message whose role entry repeats, as main's list rule does", () => {
      const tool: OtlpAnyValue = {
        kvlistValue: {
          values: [
            { key: "role", value: { stringValue: "user" } },
            { key: "role", value: { stringValue: "tool" } },
            { key: "content", value: { stringValue: RESULT_MARKER } },
          ],
        },
      };
      const span = spanWith({
        arrayValue: { values: [asOtlp({ role: "user", content: TEXT_MARKER }), tool] },
      });

      service.stripSpanContent({ span, policy: toolsSetTo("drop") });

      expect(JSON.stringify(span)).not.toContain(RESULT_MARKER);
      expect(JSON.stringify(span)).toContain(TEXT_MARKER);
    });

    /** @scenario "A conversation sent as a list loses its tool calls where its text would" */
    it("keeps a repeated entry with the entry it repeats, and its numbers as sent", () => {
      const assistant: OtlpAnyValue = {
        kvlistValue: {
          values: [
            { key: "role", value: { stringValue: "assistant" } },
            { key: "content", value: { stringValue: TEXT_MARKER } },
            { key: "tool_calls", value: asOtlp([{ id: "c1", arguments: ARGUMENTS_MARKER }]) },
            { key: "content", value: { stringValue: "second" } },
            { key: "tool_calls", value: asOtlp([{ id: "c2", arguments: ARGUMENTS_MARKER }]) },
            { key: "n", value: { doubleValue: 2 } },
          ],
        },
      };
      const span = spanWith({ arrayValue: { values: [assistant] } });

      service.stripSpanContent({ span, policy: toolsSetTo("drop") });

      expect(span.attributes[0]?.value).toEqual({
        arrayValue: {
          values: [
            {
              kvlistValue: {
                values: [
                  { key: "role", value: { stringValue: "assistant" } },
                  { key: "content", value: { stringValue: TEXT_MARKER } },
                  { key: "content", value: { stringValue: "second" } },
                  { key: "n", value: { doubleValue: 2 } },
                ],
              },
            },
          ],
        },
      });
    });

    const wrapper = (...lists: unknown[][]): OtlpAnyValue => ({
      kvlistValue: {
        values: [
          { key: "type", value: { stringValue: "chat_messages" } },
          ...lists.map((list) => ({ key: "value", value: asOtlp(list) })),
        ],
      },
    });
    const userTurn = { role: "user", content: TEXT_MARKER };
    const toolTurn = (result: string) => ({ role: "tool", tool_call_id: "c1", content: result });

    /** @scenario "A conversation sent as a list loses its tool calls where its text would" */
    it("removes the tool turns of a second value entry in a wrapper", () => {
      const span = spanWith(wrapper([userTurn], [userTurn, toolTurn(RESULT_MARKER)]));

      const result = service.stripSpanContent({ span, policy: toolsSetTo("drop") });

      expect(span.attributes[0]?.value).toEqual(wrapper([userTurn], [userTurn]));
      expect(result.droppedCount).toBe(1);
    });

    /** @scenario "A conversation sent as a list loses its tool calls where its text would" */
    it("removes the tool turns of every value entry when both lists hold one", () => {
      const span = spanWith(
        wrapper([userTurn, toolTurn("first-result")], [userTurn, toolTurn(RESULT_MARKER)]),
      );

      const result = service.stripSpanContent({ span, policy: toolsSetTo("drop") });

      expect(span.attributes[0]?.value).toEqual(wrapper([userTurn], [userTurn]));
      expect(result.droppedCount).toBe(2);
    });

    /** @scenario "A conversation sent as a list loses its tool calls where its text would" */
    it("strips a wrapper of 20,000 value entries that each hold a tool turn in one pass", () => {
      const lists = Array.from({ length: 20_000 }, (_, index) => [
        userTurn,
        toolTurn(`${RESULT_MARKER}${index}`),
      ]);
      const span = spanWith(wrapper(...lists));

      const started = performance.now();
      const result = service.stripSpanContent({ span, policy: toolsSetTo("drop") });
      const elapsed = performance.now() - started;

      expect(span.attributes[0]?.value).toEqual(wrapper(...lists.map(() => [userTurn])));
      expect(result.droppedCount).toBe(20_000);
      // Copying the wrapper once per entry took about 140 s here; one build takes well under 1 s.
      expect(elapsed).toBeLessThan(5_000);
    });

    /** @scenario "A conversation sent as a list loses its tool calls where its text would" */
    it("reads an object of 50,000 entries, half of them one repeated name, in one pass", () => {
      const values: OtlpKeyValue[] = [{ key: "role", value: { stringValue: "assistant" } }];
      for (let index = 0; index < 50_000; index++) {
        const key = index % 2 === 0 ? `field${index}` : "note";
        values.push({ key, value: { stringValue: `${TEXT_MARKER}${index}` } });
      }
      values.push({
        key: "tool_calls",
        value: asOtlp([{ id: "c1", arguments: ARGUMENTS_MARKER }]),
      });
      const span = spanWith({ arrayValue: { values: [{ kvlistValue: { values } }] } });

      const started = performance.now();
      service.stripSpanContent({ span, policy: toolsSetTo("drop") });
      const elapsed = performance.now() - started;

      const kept = span.attributes[0]?.value.arrayValue?.values[0]?.kvlistValue?.values ?? [];
      expect(kept).toHaveLength(50_001);
      expect(kept.some(({ key }) => key === "tool_calls")).toBe(false);
      // Reading names per entry took about 95 s here; one pass takes about 0.1 s.
      expect(elapsed).toBeLessThan(5_000);
    });

    /** @scenario "A conversation sent as a list loses its tool calls where its text would" */
    it("keeps a part nested past the depth limit as sent", () => {
      let deep: OtlpAnyValue = { stringValue: ARGUMENTS_MARKER };
      for (let level = 0; level < 80; level++) deep = { arrayValue: { values: [deep] } };
      const span = spanWith({
        arrayValue: { values: [asOtlp({ role: "user", content: TEXT_MARKER }), deep] },
      });
      const sent = structuredClone(span.attributes);

      service.stripSpanContent({ span, policy: toolsSetTo("drop") });

      expect(span.attributes[0]).toEqual(sent[0]);
    });
  });

  describe("given tool calls set to Captured", () => {
    describe.each(
      [...TOOL_CALL_FORMATS, ...OWN_DATA_SPANS].map((format) => [format.name, format] as const),
    )("when %s arrives as OTLP lists and objects", (_name, format) => {
      /** @scenario "A conversation sent as a list loses its tool calls where its text would" */
      it("leaves the span exactly as it arrived", () => {
        const span = listSpanOf(format);
        service.stripSpanContent({ span, policy: toolsSetTo("capture") });

        expect(span).toEqual(listSpanOf(format));
      });
    });
  });
});
