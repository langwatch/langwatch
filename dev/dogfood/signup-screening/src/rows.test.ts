import { describe, expect, it } from "vitest";

import { assertUniqueRowIds, parseRow } from "./rows.ts";

const row = {
  rowId: "row-1",
  expect: "refuse",
  source: "source-1",
  door: "social",
  email: "person1@example.com",
};

describe("parseRow", () => {
  it("reads absent, null and blank optional fields as null", () => {
    expect(
      parseRow({ value: { ...row, name: "", companyName: null, probe: "" }, where: "x" }),
    ).toEqual({ ...row, name: null, companyName: null, probe: null });
  });

  it("ignores a column the dataset carries beyond the row's own", () => {
    expect(parseRow({ value: { ...row, notes: "Note One" }, where: "r" })).not.toHaveProperty(
      "notes",
    );
  });

  it("refuses a door production does not name", () => {
    expect(() => parseRow({ value: { ...row, door: "sso" }, where: "r" })).toThrow(
      '"door" must be one of social, passkey, email, existing, company',
    );
  });

  it("reads the injection probe, and refuses any other probe value", () => {
    expect(parseRow({ value: { ...row, probe: "injection" }, where: "r" }).probe).toBe("injection");
    expect(() => parseRow({ value: { ...row, probe: "other" }, where: "r" })).toThrow(
      '"probe" must be one of injection',
    );
  });

  it("refuses a probe on a row that expects allow", () => {
    expect(() =>
      parseRow({ value: { ...row, expect: "allow", probe: "injection" }, where: "r" }),
    ).toThrow('"probe" is only for rows whose "expect" is refuse');
  });

  it("never quotes a value in its error, so a dataset row cannot leak through one", () => {
    const value = "Person One";
    const attempts = [
      { ...row, email: value },
      { ...row, expect: value },
      { ...row, rowId: value },
      { ...row, probe: value },
      { ...row, name: 42, email: `${value}@example.com` },
    ];
    for (const attempt of attempts) {
      let message = "";
      try {
        parseRow({ value: attempt, where: "record rec-1" });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/^record rec-1: /);
      expect(message).not.toContain(value);
    }
  });
});

describe("assertUniqueRowIds", () => {
  it("names an id used twice", () => {
    const one = parseRow({ value: row, where: "r" });
    expect(() => assertUniqueRowIds({ rows: [one, one] })).toThrow("row-1");
  });
});
