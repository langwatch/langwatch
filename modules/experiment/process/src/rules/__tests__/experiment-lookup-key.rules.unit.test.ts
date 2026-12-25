/** The text that rows are looked up by. */
import { describe, expect, it } from "vitest";

import { asText } from "../experiment-lookup-key.rules.ts";

describe("given values to name by a text", () => {
  /** @scenario "A small save cannot hold up the server" */
  it("counts a long text in many nested lists once, not once for each list", () => {
    const DEPTH = 500;
    let nested: unknown = "n".repeat(10_000);
    for (let level = 0; level < DEPTH; level += 1) nested = [nested, 0];
    let counted = 0;

    const text = asText({
      value: nested,
      count: (values) => {
        counted += values;
      },
    });

    expect(text).toBe(JSON.stringify(nested));
    // Five parts for each list and 120 for the characters. The text in each list adds 50,000.
    expect(counted).toBeLessThan(6 * DEPTH);
  });

  /** @scenario "A small save cannot hold up the server" */
  it("gives one text for fields in any order, without the empty ones", () => {
    const text = asText({ value: { b: [1, null, {}], "1023": "One", a: null } });

    expect(text).toBe('{"1023":"One","b":[1,null,{}]}');
    expect(asText({ value: { "1023": "One", b: [1, null, { c: null }, null] } })).toBe(text);
  });
});
