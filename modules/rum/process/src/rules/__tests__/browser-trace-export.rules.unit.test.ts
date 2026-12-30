// @vitest-environment node
import { RUM_SERVICE_NAME } from "@langwatch/react-rum/constants";
import { describe, expect, it } from "vitest";

import {
  countSpans,
  parseTraceExport,
  RUM_MAX_ATTRIBUTES,
  RUM_MAX_SPAN_NAME_LENGTH,
  withPlatformIdentity,
  type BrowserTraceExport,
} from "../browser-trace-export.rules.ts";
import { collectorHeaders, collectorTracesUrl, rumCallerKey } from "../rum-ingest.rules.ts";

const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } });

const TRACE_ID = "0af7651916cd43dd8448eb211c80319c";
const SPAN_ID = "b7ad6b7169203331";

/** One resource holding one span, the span's fields over valid ids. */
function exportOfSpan(span: Record<string, unknown>): string {
  return JSON.stringify({
    resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: TRACE_ID, spanId: SPAN_ID, ...span }] }] }],
  });
}

function spanOf(parsed: ReturnType<typeof parseTraceExport>) {
  if (!parsed.walkable) throw new Error("the export was refused");
  return parsed.traceExport.resourceSpans[0]?.scopeSpans?.[0]?.spans?.[0];
}

const FULL_ATTRIBUTES = [
  { key: "text", value: { stringValue: "a" } },
  { key: "flag", value: { boolValue: true } },
  { key: "whole", value: { intValue: "12" } },
  { key: "part", value: { doubleValue: 0.5 } },
  { key: "bytes", value: { bytesValue: "AQI=" } },
  { key: "list", value: { arrayValue: { values: [{ stringValue: "a" }, { intValue: 1 }] } } },
  { key: "map", value: { kvlistValue: { values: [{ key: "b", value: { intValue: 2 } }] } } },
  { key: "empty", value: {} },
];
const FULL_EXPORT = {
  resourceSpans: [
    {
      resource: { attributes: FULL_ATTRIBUTES, droppedAttributesCount: 0 },
      schemaUrl: "https://schema.test/resource",
      scopeSpans: [
        {
          scope: {
            name: "langwatch-rum",
            version: "1.0.0",
            attributes: FULL_ATTRIBUTES,
            droppedAttributesCount: 0,
          },
          schemaUrl: "https://schema.test/scope",
          spans: [
            {
              traceId: "0af7651916cd43dd8448eb211c80319c",
              spanId: "b7ad6b7169203331",
              traceState: "a=b",
              parentSpanId: "00f067aa0ba902b7",
              flags: 257,
              name: "documentLoad",
              kind: 1,
              startTimeUnixNano: "1764590000000000000",
              endTimeUnixNano: "1764590001000000000",
              attributes: FULL_ATTRIBUTES,
              droppedAttributesCount: 1,
              events: [
                {
                  timeUnixNano: "1764590000500000000",
                  name: "fetchStart",
                  attributes: FULL_ATTRIBUTES,
                  droppedAttributesCount: 0,
                },
              ],
              droppedEventsCount: 2,
              links: [
                {
                  traceId: "0af7651916cd43dd8448eb211c80319d",
                  spanId: "b7ad6b7169203332",
                  traceState: "c=d",
                  attributes: FULL_ATTRIBUTES,
                  droppedAttributesCount: 0,
                  flags: 1,
                },
              ],
              droppedLinksCount: 3,
              status: { code: 2, message: "failed" },
            },
          ],
        },
      ],
    },
  ],
};

type Path = readonly (string | number)[];

/** The path of every object inside a value. */
function objectPathsOf(value: unknown, path: Path = []): Path[] {
  if (typeof value !== "object" || value === null) return [];
  const own = Array.isArray(value) ? [] : [path];
  return [
    ...own,
    ...Object.entries(value).flatMap(([key, inner]) =>
      objectPathsOf(inner, [...path, Array.isArray(value) ? Number(key) : key]),
    ),
  ];
}

const KNOWN_NAMES = new Set(
  objectPathsOf(FULL_EXPORT).flatMap((path) => Object.keys(valueAt(FULL_EXPORT, path))),
);

function valueAt(value: unknown, path: Path): Record<string, unknown> {
  return path.reduce<any>((inner, key) => inner[key], value);
}

function withFieldAt({ path, key, value }: { path: Path; key: string; value: unknown }): unknown {
  const copy = structuredClone(FULL_EXPORT);
  Object.defineProperty(valueAt(copy, path), key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return copy;
}

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

function attributesOf(traceExport: BrowserTraceExport, key: string) {
  return (traceExport.resourceSpans[0]?.resource?.attributes ?? []).filter(
    (candidate) => candidate.key === key,
  );
}

describe("a browser trace export", () => {
  describe("when it claims to be another service", () => {
    /** @scenario "A report claiming to be another service reaches the collector as the browser app" */
    it("carries exactly one service.name, the browser app's", () => {
      const stamped = withPlatformIdentity({
        resourceSpans: [
          {
            resource: {
              attributes: [
                attribute("service.name", RUM_SERVICE_NAME),
                attribute("service.name", "langwatch-app"),
              ],
            },
          },
        ],
      });

      const names = attributesOf(stamped, "service.name");
      expect(names).toEqual([attribute("service.name", RUM_SERVICE_NAME)]);
    });
  });

  describe("when it sets its own origin marker", () => {
    /** @scenario "A report cannot set its own origin marker" */
    it("replaces the marker with platform_internal", () => {
      const stamped = withPlatformIdentity({
        resourceSpans: [
          { resource: { attributes: [attribute("langwatch.origin", "customer_data")] } },
        ],
      });

      expect(attributesOf(stamped, "langwatch.origin")).toEqual([
        attribute("langwatch.origin", "platform_internal"),
      ]);
    });

    it("keeps every attribute it does not own", () => {
      const stamped = withPlatformIdentity({
        resourceSpans: [{ resource: { attributes: [attribute("session.id", "abc")] } }],
      });

      expect(attributesOf(stamped, "session.id")).toEqual([attribute("session.id", "abc")]);
    });
  });

  describe("when it is spread across resources and scopes", () => {
    it("counts every span in it", () => {
      const span = { traceId: TRACE_ID, spanId: SPAN_ID };
      expect(
        countSpans([
          { scopeSpans: [{ spans: [span, span] }, { spans: [span] }] },
          { scopeSpans: [{ spans: [span] }] },
          { scopeSpans: [{}] },
        ]),
      ).toBe(4);
    });
  });

  describe("when a field the door walks has the wrong shape", () => {
    it.each([
      ["not json at all", "<html>"],
      ["a body of bare null", "null"],
      ["json with no resourceSpans", "{}"],
      ["an empty resourceSpans list", '{"resourceSpans":[]}'],
      ["a resource span that is not an object", '{"resourceSpans":[null]}'],
      [
        "attributes that are not a list",
        '{"resourceSpans":[{"resource":{"attributes":"service.name"},"scopeSpans":[{"spans":[{}]}]}]}',
      ],
      [
        "an attribute that is not an object",
        '{"resourceSpans":[{"resource":{"attributes":[null]},"scopeSpans":[{"spans":[{}]}]}]}',
      ],
      ["scopeSpans that are not a list", '{"resourceSpans":[{"scopeSpans":{"spans":[{}]}}]}'],
      ["spans that are not a list", '{"resourceSpans":[{"scopeSpans":[{"spans":7}]}]}'],
    ])("reads %s as unwalkable", (_case, body) => {
      expect(parseTraceExport(body).walkable).toBe(false);
    });
  });

  describe("when it carries every field an exporter writes", () => {
    /** @scenario "A report reaches the collector with every field the browser exporter writes" */
    it("keeps each of them", () => {
      expect(parseTraceExport(JSON.stringify(FULL_EXPORT))).toEqual({
        walkable: true,
        traceExport: FULL_EXPORT,
      });
    });
  });

  describe("when it carries fields the door does not know", () => {
    /** @scenario "A report reaches the collector with only the fields the door knows" */
    it.each(objectPathsOf(FULL_EXPORT))("drops an unknown field at %j", (...path) => {
      const body = JSON.stringify(withFieldAt({ path, key: "zebraStripes", value: ["striped"] }));

      expect(parseTraceExport(body)).toEqual({ walkable: true, traceExport: FULL_EXPORT });
    });

    /** @scenario "A report reaches the collector with only the fields the door knows" */
    it("drops arbitrary unknown fields wherever they are", () => {
      const random = seeded(20_261_201);
      const paths = objectPathsOf(FULL_EXPORT);
      for (let round = 0; round < 500; round += 1) {
        const path = paths[Math.floor(random() * paths.length)] ?? [];
        const key = Array.from({ length: 1 + Math.floor(random() * 12) }, () =>
          String.fromCodePoint(0x21 + Math.floor(random() * 0x24f)),
        ).join("");
        const value: unknown = [[{ key: "a" }], { b: [1] }, "c", 1, null][Math.floor(random() * 5)];
        // A name the door knows anywhere would be a known field, not an unknown one.
        if (KNOWN_NAMES.has(key)) continue;
        const body = JSON.stringify(withFieldAt({ path, key, value }));

        expect(parseTraceExport(body), body).toEqual({ walkable: true, traceExport: FULL_EXPORT });
      }
    });

    it("drops a leaf that is not the kind of value the field takes", () => {
      const parsed = parseTraceExport(
        '{"resourceSpans":[{"scopeSpans":[{"spans":[{"name":{"a":1},"traceId":"0af7651916cd43dd8448eb211c80319c","spanId":"b7ad6b7169203331"}]}]}]}',
      );

      expect(parsed).toEqual({
        walkable: true,
        traceExport: {
          resourceSpans: [
            {
              scopeSpans: [
                {
                  spans: [
                    { traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331" },
                  ],
                },
              ],
            },
          ],
        },
      });
    });

    it("drops an attribute value nested deeper than a list of scalars", () => {
      const deep = `${'{"arrayValue":{"values":['.repeat(15_000)}{}${"]}}".repeat(15_000)}`;
      const parsed = parseTraceExport(
        `{"resourceSpans":[{"resource":{"attributes":[{"key":"a","value":${deep}}]}}]}`,
      );

      expect(parsed).toEqual({
        walkable: true,
        traceExport: {
          resourceSpans: [
            { resource: { attributes: [{ key: "a", value: { arrayValue: { values: [{}] } } }] } },
          ],
        },
      });
    });
  });
});

describe("a span's ids", () => {
  /** @scenario "A report with a malformed trace or span id is refused as malformed" */
  it.each([
    ["a missing trace id", { traceId: undefined }],
    ["an empty trace id", { traceId: "" }],
    ["a short trace id", { traceId: "0af7651916cd43dd8448eb211c8031" }],
    ["a long trace id", { traceId: `${TRACE_ID}00` }],
    ["a trace id that is not hex", { traceId: "0af7651916cd43dd8448eb211c80319z" }],
    ["an all-zero trace id", { traceId: "0".repeat(32) }],
    ["a trace id that is not a string", { traceId: 12 }],
    ["a missing span id", { spanId: undefined }],
    ["a short span id", { spanId: "b7ad6b716920333" }],
    ["a span id that is not hex", { spanId: "b7ad6b716920333g" }],
    ["an all-zero span id", { spanId: "0".repeat(16) }],
    ["a parent span id that is not a span id", { parentSpanId: "parent" }],
    ["an all-zero parent span id", { parentSpanId: "0".repeat(16) }],
  ])("refuses %s", (_case, span) => {
    expect(parseTraceExport(exportOfSpan(span)).walkable).toBe(false);
  });

  /** @scenario "A report with a malformed span link id is refused as malformed" */
  it.each([
    ["a link with no trace id", { spanId: "b7ad6b7169203332" }],
    ["a link with an all-zero trace id", { traceId: "0".repeat(32), spanId: "b7ad6b7169203332" }],
    ["a link with a short span id", { traceId: TRACE_ID, spanId: "b7ad" }],
    ["a link with an all-zero span id", { traceId: TRACE_ID, spanId: "0".repeat(16) }],
  ])("refuses %s", (_case, link) => {
    expect(parseTraceExport(exportOfSpan({ links: [link] })).walkable).toBe(false);
  });

  /** @scenario "The exporter's own ids are accepted" */
  it("accepts a root span without a parent, an empty parent and a child, ids unchanged", () => {
    for (const parent of [{}, { parentSpanId: "" }, { parentSpanId: "00F067AA0BA902B7" }]) {
      const parsed = parseTraceExport(exportOfSpan(parent));

      expect(spanOf(parsed)).toEqual({ traceId: TRACE_ID, spanId: SPAN_ID, ...parent });
    }
  });
});

describe("a span's size", () => {
  /** @scenario "A long span name and a long attribute list are cut to the door's caps" */
  it("cuts a span name to the cap", () => {
    const span = spanOf(parseTraceExport(exportOfSpan({ name: "n".repeat(5_000) })));

    expect(span?.name).toBe("n".repeat(1_024));
    expect(RUM_MAX_SPAN_NAME_LENGTH).toBe(1_024);
  });

  /** @scenario "A long span name and a long attribute list are cut to the door's caps" */
  it("keeps the first entries of every attribute list up to the cap", () => {
    const many = Array.from({ length: 300 }, (_, i) => attribute(`k${i}`, "v"));
    const parsed = parseTraceExport(
      JSON.stringify({
        resourceSpans: [
          {
            resource: { attributes: many },
            scopeSpans: [
              {
                scope: { name: "s", attributes: many },
                spans: [
                  {
                    traceId: TRACE_ID,
                    spanId: SPAN_ID,
                    attributes: many,
                    events: [{ name: "e", attributes: many }],
                    links: [{ traceId: TRACE_ID, spanId: SPAN_ID, attributes: many }],
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    if (!parsed.walkable) throw new Error("the export was refused");
    const resourceSpan = parsed.traceExport.resourceSpans[0];
    const scopeSpan = resourceSpan?.scopeSpans?.[0];
    const span = scopeSpan?.spans?.[0];
    const kept = many.slice(0, 128);

    expect(resourceSpan?.resource?.attributes).toEqual(kept);
    expect(scopeSpan?.scope?.attributes).toEqual(kept);
    expect(span?.attributes).toEqual(kept);
    expect(span?.events?.[0]?.attributes).toEqual(kept);
    expect(span?.links?.[0]?.attributes).toEqual(kept);
    expect(RUM_MAX_ATTRIBUTES).toBe(128);
  });

  /** @scenario "A long span name and a long attribute list are cut to the door's caps" */
  it("forwards at most 128 resource attributes once the platform's own are stamped", () => {
    const many = Array.from({ length: 300 }, (_, index) => attribute(`k${index}`, "v"));
    const parsed = parseTraceExport(
      JSON.stringify({ resourceSpans: [{ resource: { attributes: many } }] }),
    );
    if (!parsed.walkable) throw new Error("the export was refused");

    const forwarded = withPlatformIdentity(parsed.traceExport).resourceSpans[0]?.resource;

    expect(forwarded?.attributes).toHaveLength(128);
    expect(forwarded?.attributes?.slice(-2)).toEqual([
      attribute("service.name", RUM_SERVICE_NAME),
      attribute("langwatch.origin", "platform_internal"),
    ]);
  });
});

describe("the door's caller key", () => {
  /** @scenario "A caller is named by its resolved address, not by its headers" */
  it("names a caller by the address the door resolved", () => {
    expect(rumCallerKey("203.0.113.9")).toBe("ip:203.0.113.9");
    expect(rumCallerKey(null)).toBe("ip:unknown");
  });

  /** @scenario "The addresses of one IPv6 /64 share one budget" */
  it("names every address of one IPv6 /64 by that /64", () => {
    expect(rumCallerKey("2001:db8:1:2::1")).toBe(rumCallerKey("2001:db8:1:2:abcd::9"));
    expect(rumCallerKey("2001:db8:1:2::1")).not.toBe(rumCallerKey("2001:db8:1:3::1"));
    expect(rumCallerKey("::ffff:203.0.113.9")).toBe("ip:203.0.113.9");
  });
});

describe("the collector's address and headers", () => {
  it("appends the traces path to the endpoint without doubling a slash", () => {
    expect(collectorTracesUrl("http://collector.test:4318/")).toBe(
      "http://collector.test:4318/v1/traces",
    );
  });

  it("reads the OTLP header encoding, lower-casing names over a JSON content type", () => {
    expect(collectorHeaders("Authorization=Bearer abc123,x-scope=team,broken,=x")).toEqual({
      "content-type": "application/json",
      authorization: "Bearer abc123",
      "x-scope": "team",
    });
  });
});
