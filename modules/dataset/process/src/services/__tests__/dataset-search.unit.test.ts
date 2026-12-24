import { describe, expect, it } from "vitest";

import {
  buildDatasetRowSearch,
  isDatasetRowSearchActive,
  matchesDatasetSearch,
  normalizeDatasetSearch,
  sortDatasetRecords,
} from "../../rules/dataset-search.rules.ts";

describe("normalizeDatasetSearch()", () => {
  it("treats a blank search as no search at all", () => {
    expect(normalizeDatasetSearch(undefined)).toBeUndefined();
    expect(normalizeDatasetSearch("")).toBeUndefined();
    expect(normalizeDatasetSearch("   ")).toBeUndefined();
  });

  it("trims the search so stray whitespace does not change the matches", () => {
    expect(normalizeDatasetSearch("  escalation  ")).toBe("escalation");
  });
});

describe("matchesDatasetSearch()", () => {
  const entry = {
    conversation_id: "conv_0390",
    input: "The customer asked for an Escalation to a manager",
    expected_output: "Escalate to tier 2",
    turns: 4,
    resolved: false,
    metadata: { channel: "email" },
    unanswered: null,
  };

  it("matches a cell value", () => {
    expect(matchesDatasetSearch({ entry: entry, search: { text: "manager" } })).toBe(true);
  });

  /** @scenario Search matches regardless of letter case */
  it("matches regardless of letter case", () => {
    expect(matchesDatasetSearch({ entry: entry, search: { text: "escalation" } })).toBe(true);
    expect(matchesDatasetSearch({ entry: entry, search: { text: "ESCALATION" } })).toBe(true);
  });

  /** @scenario A word that only appears in a column name matches nothing */
  it("does not match a word that only appears in a column name", () => {
    // Matching column names too would make "id" return every row of a dataset
    // with a `conversation_id` column — a result the user cannot explain from
    // what is on screen.
    expect(
      matchesDatasetSearch({
        entry: { escalation: "none" },
        search: { text: "escalation" },
      }),
    ).toBe(false);
  });

  it("matches inside non-string values rather than skipping them", () => {
    expect(matchesDatasetSearch({ entry: entry, search: { text: "4" } })).toBe(true);
    expect(matchesDatasetSearch({ entry: entry, search: { text: "false" } })).toBe(true);
    expect(matchesDatasetSearch({ entry: entry, search: { text: "email" } })).toBe(true);
  });

  it("does not match null or missing values", () => {
    expect(
      matchesDatasetSearch({
        entry: { a: null, b: undefined },
        search: { text: "null" },
      }),
    ).toBe(false);
  });

  it("reports no match when nothing contains the text", () => {
    expect(matchesDatasetSearch({ entry: entry, search: { text: "refund" } })).toBe(false);
  });

  it("survives an entry that is not an object", () => {
    // `adaptS3JsonlRecord` assigns `entry` straight from a JSONL line with no
    // shape check, so a line of `null` or a bare scalar reaches this
    // predicate. Ordinary paging tolerates such a row and renders it blank;
    // a search must not fail the WHOLE search over the one row it can't survive.
    expect(() =>
      matchesDatasetSearch({ entry: null as never, search: { text: "escalation" } }),
    ).not.toThrow();
    expect(matchesDatasetSearch({ entry: null as never, search: { text: "escalation" } })).toBe(
      false,
    );
    expect(
      matchesDatasetSearch({ entry: undefined as never, search: { text: "escalation" } }),
    ).toBe(false);
    expect(
      matchesDatasetSearch({
        entry: "escalation" as never,
        search: { text: "escalation" },
      }),
    ).toBe(false);
    expect(matchesDatasetSearch({ entry: 42 as never, search: { text: "4" } })).toBe(false);
  });
});

describe("column filters", () => {
  const entry = { label: "Spam", text: "Please refund me", score: 3, meta: { a: 1 }, empty: null };
  const filter = (column: string, operator: "contains" | "is", value: string) => ({
    columnFilters: [{ column, operator, value }],
  });

  /** @scenario A column filter keeps the rows whose cell contains the text */
  it("contains ignores case and reads only the named column", () => {
    expect(matchesDatasetSearch({ entry, search: filter("label", "contains", "spa") })).toBe(true);
    expect(matchesDatasetSearch({ entry, search: filter("label", "contains", "refund") })).toBe(
      false,
    );
  });

  /** @scenario A column filter can ask for an exact value */
  it("is is exact and case-sensitive, and finds empty cells", () => {
    expect(matchesDatasetSearch({ entry, search: filter("label", "is", "Spam") })).toBe(true);
    expect(matchesDatasetSearch({ entry, search: filter("label", "is", "spam") })).toBe(false);
    expect(matchesDatasetSearch({ entry, search: filter("empty", "is", "") })).toBe(true);
    expect(matchesDatasetSearch({ entry, search: filter("missing", "is", "") })).toBe(true);
    expect(matchesDatasetSearch({ entry, search: filter("label", "is", "") })).toBe(false);
  });

  it("reads numbers and JSON as the editor shows them", () => {
    expect(matchesDatasetSearch({ entry, search: filter("score", "is", "3") })).toBe(true);
    expect(matchesDatasetSearch({ entry, search: filter("meta", "contains", '"a":1') })).toBe(true);
  });

  it("also matches the indented JSON the grid shows", () => {
    const nested = { meta: { tier: "pro" } };
    expect(
      matchesDatasetSearch({ entry: nested, search: filter("meta", "contains", '"tier": "pro"') }),
    ).toBe(true);
    expect(
      matchesDatasetSearch({ entry: nested, search: filter("meta", "is", '"tier": "pro"') }),
    ).toBe(false);
  });

  it("also matches the indented form of JSON text held in a string cell", () => {
    const entry = { meta: '{"tier":"pro"}' };
    expect(
      matchesDatasetSearch({ entry, search: filter("meta", "contains", '"tier": "pro"') }),
    ).toBe(true);
  });

  /** @scenario A filter does not match digits that formatting would change */
  it("does not match digits a number lost when the grid's indentation was computed", () => {
    // 9007199254740993 is stored as text; re-serialising it would show 9007199254740992.
    const entry = { meta: '{"n":9007199254740993}' };
    expect(
      matchesDatasetSearch({ entry, search: filter("meta", "contains", "9007199254740992") }),
    ).toBe(false);
    expect(
      matchesDatasetSearch({ entry, search: filter("meta", "contains", "9007199254740993") }),
    ).toBe(true);
  });

  /** @scenario Column filters and search text narrow together */
  it("needs every filter and the text to hold", () => {
    const both = {
      text: "refund",
      columnFilters: [
        { column: "label", operator: "is" as const, value: "Spam" },
        { column: "score", operator: "contains" as const, value: "3" },
      ],
    };
    expect(matchesDatasetSearch({ entry, search: both })).toBe(true);
    expect(matchesDatasetSearch({ entry, search: { ...both, text: "nope" } })).toBe(false);
    expect(
      matchesDatasetSearch({
        entry: { ...entry, score: 4 },
        search: both,
      }),
    ).toBe(false);
  });

  it("skips an unreadable entry", () => {
    expect(matchesDatasetSearch({ entry: null as never, search: filter("a", "is", "") })).toBe(
      false,
    );
  });

  it("buildDatasetRowSearch drops blanks, keeps is-empty and reports an empty search inactive", () => {
    const blank = buildDatasetRowSearch({
      search: "  ",
      columnFilters: [{ column: "a", operator: "contains", value: "  " }],
    });
    expect(isDatasetRowSearchActive(blank)).toBe(false);
    const empty = buildDatasetRowSearch({
      columnFilters: [{ column: "a", operator: "is", value: "" }],
    });
    expect(empty.columnFilters).toEqual([{ column: "a", operator: "is", value: "" }]);
    expect(isDatasetRowSearchActive(empty)).toBe(true);
    expect(
      buildDatasetRowSearch({
        search: " x ",
        columnFilters: [{ column: "a", operator: "contains", value: " y " }],
      }),
    ).toEqual({ text: "x", columnFilters: [{ column: "a", operator: "contains", value: "y" }] });
  });
});

describe("sortDatasetRecords()", () => {
  /** @scenario A long run of digits that is not a number sorts as text at once */
  it("reads integers, decimals and exponents as numbers and a long digit run as text, fast", () => {
    const digitRun = `${"9".repeat(20_000)}x`;
    const records = ["b", digitRun, "1.5e3", "42", "-.5"].map((value) => ({ entry: { value } }));

    const started = performance.now();
    const sorted = sortDatasetRecords({ records, sort: { column: "value", direction: "asc" } });
    const elapsed = performance.now() - started;

    expect(sorted.map((r) => r.entry.value)).toEqual(["-.5", "42", "1.5e3", digitRun, "b"]);
    expect(elapsed).toBeLessThan(1_000);
  });
});
