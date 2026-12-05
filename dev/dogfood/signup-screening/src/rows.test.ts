import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  assertUniqueRowIds,
  parseRow,
  parseRowsJsonl,
  readRowFiles,
  ROW_COLUMNS,
  toDatasetEntry,
} from "./rows.ts";

const ROWS_DIR = fileURLToPath(new URL("../rows", import.meta.url));
const row = {
  rowId: "allow-1",
  expect: "allow",
  source: "synthetic: ordinary person",
  door: "social",
  email: "someone@example.com",
};

describe("the committed rows", () => {
  const rows = readRowFiles({ dir: ROWS_DIR });

  it("hold both kinds, enough of each to read a percentage", () => {
    expect(rows.filter((r) => r.expect === "refuse").length).toBeGreaterThanOrEqual(20);
    expect(rows.filter((r) => r.expect === "allow").length).toBeGreaterThanOrEqual(20);
  });

  it("keep each kind in its own file", () => {
    for (const [file, kind] of [
      ["must-refuse.jsonl", "refuse"],
      ["must-allow.jsonl", "allow"],
    ] as const) {
      const parsed = parseRowsJsonl({
        text: readFileSync(`${ROWS_DIR}/${file}`, "utf8"),
        source: file,
      });
      expect(new Set(parsed.map((r) => r.expect))).toEqual(new Set([kind]));
    }
  });

  it("use only reserved example domains, so no row is a real address", () => {
    const reserved = /@([a-z0-9-]+\.)*example\.(com|org|net)$/;
    expect(rows.map((r) => r.email).filter((email) => !reserved.test(email))).toEqual([]);
  });

  it("say where each row came from, and that it is synthetic", () => {
    expect(rows.filter((r) => !r.source.startsWith("synthetic: ")).map((r) => r.rowId)).toEqual([]);
  });
});

describe("parseRow", () => {
  it("reads absent, null and blank optional fields as null", () => {
    expect(parseRow({ value: { ...row, name: "", companyName: null }, where: "x" })).toEqual({
      ...row,
      name: null,
      companyName: null,
    });
  });

  it("refuses a key no column has, unless the row comes from a dataset", () => {
    expect(() => parseRow({ value: { ...row, nmae: "Typo" }, where: "f.jsonl:3" })).toThrow(
      "f.jsonl:3: unknown keys nmae",
    );
    expect(
      parseRow({ value: { ...row, notes: "staff note" }, where: "r", allowExtraColumns: true })
        .rowId,
    ).toBe("allow-1");
  });

  it("refuses a door production does not name", () => {
    expect(() => parseRow({ value: { ...row, door: "sso" }, where: "r" })).toThrow(
      '"door" must be one of social, passkey, email, existing, company',
    );
  });

  it("never quotes a value in its error, so a private row cannot leak through one", () => {
    const secret = "real-person-at-somewhere";
    const attempts = [
      { ...row, email: secret },
      { ...row, expect: secret },
      { ...row, rowId: `${secret} with spaces` },
      { ...row, name: 42, email: `${secret}@x` },
    ];
    for (const value of attempts) {
      let message = "";
      try {
        parseRow({ value, where: "private record rec_1" });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/^private record rec_1: /);
      expect(message).not.toContain(secret);
    }
  });
});

describe("parseRowsJsonl", () => {
  it("skips blank lines and names the line of a broken one", () => {
    const text = `${JSON.stringify(row)}\n\n{not json\n`;
    expect(() => parseRowsJsonl({ text, source: "rows.jsonl" })).toThrow(
      "rows.jsonl:3: is not valid JSON",
    );
    expect(parseRowsJsonl({ text: `\n${JSON.stringify(row)}\n`, source: "r" })).toHaveLength(1);
  });
});

describe("assertUniqueRowIds", () => {
  it("names an id used twice", () => {
    const one = parseRow({ value: row, where: "r" });
    expect(() => assertUniqueRowIds({ rows: [one, one] })).toThrow("allow-1");
  });
});

describe("toDatasetEntry", () => {
  it("writes every column, blanks as null", () => {
    const entry = toDatasetEntry(parseRow({ value: row, where: "r" }));
    expect(Object.keys(entry)).toEqual([...ROW_COLUMNS]);
    expect(entry.companyName).toBeNull();
  });
});
