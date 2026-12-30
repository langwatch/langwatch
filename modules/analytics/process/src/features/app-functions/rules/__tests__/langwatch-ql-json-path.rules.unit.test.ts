/**
 * The JSON path grammar span_output reads: bracket keys with escapes, indexes, and what a step
 * that does not fit the value it lands on reads as.
 * @see specs/lwql/online-evaluation-functions.feature
 */
import { describe, expect, it } from "vitest";

import {
  parseLangWatchQLJsonPath,
  readLangWatchQLJsonPath,
} from "../langwatch-ql-json-path.rules.ts";

function read({ value, path }: { value: unknown; path: string }): unknown {
  const segments = parseLangWatchQLJsonPath(path);
  if (!segments) throw new Error(`not a path: ${path}`);
  return readLangWatchQLJsonPath({ value, segments });
}

describe("given a path with bracket keys", () => {
  /** @scenario "Bracket keys, escaped quotes and indexes read the field they name" */
  it("reads a quoted key holding a space and an escaped quote", () => {
    const value = { "order id": { "it's": "A1" } };

    expect(parseLangWatchQLJsonPath("$['order id']['it\\'s']")).toEqual([
      { kind: "key", key: "order id" },
      { kind: "key", key: "it's" },
    ]);
    expect(read({ value, path: "$['order id']['it\\'s']" })).toBe("A1");
  });

  /** @scenario "Bracket keys, escaped quotes and indexes read the field they name" */
  it("reads an index after a key", () => {
    expect(read({ value: { items: ["a", "b"] }, path: "$.items[1]" })).toBe("b");
  });
});

describe("given a step that does not fit the value it lands on", () => {
  /** @scenario "Bracket keys, escaped quotes and indexes read the field they name" */
  it("reads nothing for an index on an object or a key on an array", () => {
    expect(read({ value: { 0: "zero" }, path: "$[0]" })).toBeUndefined();
    expect(read({ value: ["a"], path: "$.length" })).toBeUndefined();
    expect(read({ value: "text", path: "$.status" })).toBeUndefined();
  });

  /** @scenario "Bracket keys, escaped quotes and indexes read the field they name" */
  it("reads __proto__ only when the JSON holds it as its own key", () => {
    expect(read({ value: {}, path: "$.__proto__" })).toBeUndefined();
    expect(read({ value: JSON.parse('{"__proto__": "own"}'), path: "$.__proto__" })).toBe("own");
  });
});
