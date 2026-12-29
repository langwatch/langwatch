/**
 * A conversation sent as an OTLP list loses the turns the same conversation loses as JSON text.
 * Spec: modules/data-privacy/specs/span-content-drop.feature
 */
import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ContentCategory,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { OtlpAnyValue, OtlpKeyValue, OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it } from "vitest";

import type { DataPrivacyResolutionService } from "../data-privacy-resolution.service.ts";
import { OtlpSpanContentDropService } from "../otlp-span-content-drop.service.ts";

function dropping(...categories: ContentCategory[]): ResolvedDataPrivacy {
  const resolved: ResolvedDataPrivacy = {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    categories: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories },
  };
  for (const category of categories) {
    resolved.categories[category] = { ...resolved.categories[category], disposition: "drop" };
  }
  return resolved;
}

const unread: Pick<DataPrivacyResolutionService, "getResolvedForProject"> = {
  getResolvedForProject: () => Promise.reject(new Error("the strip must not resolve a policy")),
};
const drop = () =>
  OtlpSpanContentDropService.create({ dataPrivacy: unread, nativePolicyEnforced: true });

function spanWith(attributes: OtlpKeyValue[], eventAttributes?: OtlpKeyValue[]): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: "chat",
    kind: 1,
    startTimeUnixNano: "1",
    endTimeUnixNano: "2",
    attributes,
    events: eventAttributes
      ? [
          {
            name: "acme.event",
            timeUnixNano: "1",
            attributes: eventAttributes,
            droppedAttributesCount: 0,
          },
        ]
      : [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

/** A JSON value as the OTLP list or object a sender would put on the wire. */
function asOtlp(value: unknown): OtlpAnyValue {
  if (Array.isArray(value)) return { arrayValue: { values: value.map(asOtlp) } };
  if (value === null) return {};
  if (typeof value === "object") {
    return {
      kvlistValue: {
        values: Object.entries(value).map(([key, entry]) => ({ key, value: asOtlp(entry) })),
      },
    };
  }
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  return Number.isInteger(value) ? { intValue: value as number } : { doubleValue: value as number };
}

const KEY = "gen_ai.input.messages";
const valueOf = (span: OtlpSpan) => span.attributes.find((attr) => attr.key === KEY)?.value;

/** What the text form keeps, as JSON, or the sent conversation when it keeps everything. */
function keptAsText(conversation: unknown, policy: ResolvedDataPrivacy): unknown {
  const span = spanWith([{ key: KEY, value: { stringValue: JSON.stringify(conversation) } }]);
  drop().stripSpanContent({ span, policy });
  return JSON.parse(valueOf(span)?.stringValue ?? "null");
}

const CONVERSATIONS: Record<string, unknown> = {
  "role at the top": [
    { role: "system", content: "SYS" },
    { role: "user", content: "hi", temperature: 1.5 },
    { role: "assistant", content: "x", tool_calls: [{ id: "c1", function: { name: "f" } }] },
    { role: "tool", content: "TOOL" },
  ],
  "gen_ai parts": [
    { role: "system", parts: [{ type: "text", content: "SYS" }] },
    { role: "user", parts: [{ type: "text", content: "hi" }] },
    { role: "tool", parts: [{ type: "tool_call_response", response: "TOOL" }] },
  ],
  "a value wrapper": {
    type: "chat_messages",
    value: [
      { role: "system", content: "SYS" },
      { role: "user", content: "hi" },
    ],
  },
  "tool_calls set to null": [{ role: "assistant", content: "x", tool_calls: null }],
  "a legacy function_call": [{ role: "assistant", content: "x", function_call: { name: "f" } }],
  "role nested under message": [
    { message: { role: "system", content: "SYS" } },
    { message: { role: "user", content: "hi" } },
  ],
};

describe("given a policy dropping system and tool content", () => {
  const policy = dropping("system", "tools");

  /** @scenario "A conversation sent as a list loses the turns it loses as JSON text" */
  it.each(Object.entries(CONVERSATIONS))(
    "removes from a list with %s exactly what it removes from the same text",
    (_shape, conversation) => {
      const span = spanWith([{ key: KEY, value: asOtlp(conversation) }]);

      drop().stripSpanContent({ span, policy });

      expect(valueOf(span)).toEqual(asOtlp(keptAsText(conversation, policy)));
    },
  );

  /** @scenario "A conversation sent as a list loses the turns it loses as JSON text" */
  it("removes system and tool turns from a list and keeps the other turns' types as sent", () => {
    const user = asOtlp({ role: "user", content: "hi", n: 2, temperature: 1.5, stream: true });
    const span = spanWith([
      {
        key: KEY,
        value: {
          arrayValue: {
            values: [
              asOtlp({ role: "system", content: "SYS" }),
              user,
              asOtlp({ role: "tool", content: "TOOL" }),
            ],
          },
        },
      },
    ]);

    const result = drop().stripSpanContent({ span, policy });

    expect(valueOf(span)).toEqual({ arrayValue: { values: [user] } });
    expect(result.droppedCount).toBe(2);
  });

  /** @scenario "A conversation sent as a list loses the turns it loses as JSON text" */
  it("strips a list conversation on a span event too", () => {
    const span = spanWith(
      [],
      [
        {
          key: KEY,
          value: asOtlp([
            { role: "tool", content: "TOOL" },
            { role: "user", content: "hi" },
          ]),
        },
      ],
    );

    drop().stripSpanContent({ span, policy });

    expect(span.events[0]!.attributes[0]!.value).toEqual(asOtlp([{ role: "user", content: "hi" }]));
  });

  /** @scenario "A conversation sent as a list loses the turns it loses as JSON text" */
  it("strips a list sent beside a text field on the same value", () => {
    const span = spanWith([
      {
        key: KEY,
        value: {
          stringValue: "",
          ...asOtlp([
            { role: "system", content: "SYS" },
            { role: "user", content: "hi" },
          ]),
        },
      },
    ]);

    drop().stripSpanContent({ span, policy });

    expect(valueOf(span)?.arrayValue).toEqual(asOtlp([{ role: "user", content: "hi" }]).arrayValue);
  });

  /** @scenario "A conversation sent as a list loses the turns it loses as JSON text" */
  it("strips a wrapped conversation sent beside an empty outer list", () => {
    const wrapped = asOtlp({ type: "chat_messages", value: [{ role: "system", content: "SYS" }] });
    const span = spanWith([{ key: KEY, value: { arrayValue: { values: [] }, ...wrapped } }]);

    drop().stripSpanContent({ span, policy });

    expect(JSON.stringify(valueOf(span))).not.toContain("SYS");
  });

  /** @scenario "A conversation sent as a list loses the turns it loses as JSON text" */
  it("reads every entry of a name a message repeats", () => {
    const entry = (key: string, value: OtlpAnyValue): OtlpKeyValue => ({ key, value });
    const message = (...values: OtlpKeyValue[]): OtlpAnyValue => ({ kvlistValue: { values } });
    const user = message(
      entry("role", { stringValue: "user" }),
      entry("content", { stringValue: "hi" }),
    );
    const span = spanWith([
      {
        key: KEY,
        value: {
          kvlistValue: {
            values: [
              entry("value", { stringValue: "not a list" }),
              entry("value", {
                arrayValue: {
                  values: [
                    message(
                      entry("role", { stringValue: "user" }),
                      entry("role", { stringValue: "system" }),
                    ),
                    message(
                      entry("role", { stringValue: "assistant" }),
                      entry("tool_calls", {}),
                      entry("tool_calls", asOtlp([{ id: "c1" }])),
                    ),
                    user,
                  ],
                },
              }),
            ],
          },
        },
      },
    ]);

    const result = drop().stripSpanContent({ span, policy });

    expect(result.droppedCount).toBe(2);
    expect(JSON.stringify(valueOf(span))).not.toContain("system");
    expect(JSON.stringify(valueOf(span))).not.toContain("c1");
  });

  /** @scenario "A conversation sent as a list loses the turns it loses as JSON text" */
  it("leaves a list under a key that holds no conversation as sent", () => {
    const sent = asOtlp([{ role: "system", content: "not a conversation key" }]);
    const span = spanWith([{ key: "acme.notes", value: structuredClone(sent) }]);

    drop().stripSpanContent({ span, policy });

    expect(span.attributes.find((attr) => attr.key === "acme.notes")?.value).toEqual(sent);
  });
});
