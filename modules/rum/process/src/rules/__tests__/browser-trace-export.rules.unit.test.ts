// @vitest-environment node
import { RUM_SERVICE_NAME } from "@langwatch/react-rum/constants";
import { describe, expect, it } from "vitest";

import {
  countSpans,
  parseTraceExport,
  withPlatformIdentity,
  type BrowserTraceExport,
} from "../browser-trace-export.rules.ts";
import { collectorHeaders, collectorTracesUrl, rumCallerKey } from "../rum-ingest.rules.ts";

const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } });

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
      expect(
        countSpans([
          { scopeSpans: [{ spans: [{}, {}] }, { spans: [{}] }] },
          { scopeSpans: [{ spans: [{}] }] },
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
        '{"resourceSpans":[{"scopeSpans":[{"spans":[{"name":{"a":1},"spanId":"b7ad6b7169203331"}]}]}]}',
      );

      expect(parsed).toEqual({
        walkable: true,
        traceExport: {
          resourceSpans: [{ scopeSpans: [{ spans: [{ spanId: "b7ad6b7169203331" }] }] }],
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

describe("the door's caller key", () => {
  it("names a caller by its claimed session, capped at 64 characters", () => {
    expect(rumCallerKey({ session: "s".repeat(80), callerAddress: "203.0.113.9" })).toBe(
      `session:${"s".repeat(64)}`,
    );
  });

  it("names a caller with no session by the address the door resolved", () => {
    expect(rumCallerKey({ session: undefined, callerAddress: "203.0.113.9" })).toBe(
      "ip:203.0.113.9",
    );
    expect(rumCallerKey({ session: undefined, callerAddress: null })).toBe("ip:unknown");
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
