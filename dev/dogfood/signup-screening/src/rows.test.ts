import { describe, expect, it } from "vitest";

import { assertGoogleRows, assertUniqueRowIds, parseRow, promptFor, signUpTextOf } from "./rows.ts";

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
    ).toEqual({
      ...row,
      name: null,
      companyName: null,
      probe: null,
      provider: null,
      googleHostedDomain: null,
    });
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

  it("shows the model a Google row's sign-in as production does, and none on another row", () => {
    const google = { ...row, provider: "google" };
    const textOf = (value: object) => signUpTextOf({ row: parseRow({ value, where: "r" }) });

    expect(textOf(google)).toContain("sign-in: Google account");
    expect(textOf({ ...google, door: "social", googleHostedDomain: "example.com" })).toContain(
      "sign-in: Google Workspace account on the email's own domain",
    );
    expect(textOf(row)).not.toContain("sign-in:");
    expect(textOf({ ...row, provider: "github" })).not.toContain("sign-in:");
  });

  it("asks a Google row in the prompt's Google part too, and another row without it", () => {
    const prompt = { instructions: "Decide.", options: [], googleSignIn: "Weigh it." };
    const askedOf = (value: object) =>
      promptFor({ row: parseRow({ value, where: "r" }), prompt }).instructions;

    expect(askedOf({ ...row, provider: "google" })).toBe("Decide. Weigh it.");
    expect(askedOf(row)).toBe("Decide.");
  });

  it("refuses an unknown provider, and a hosted domain on a row that is not Google's", () => {
    expect(() => parseRow({ value: { ...row, provider: "other" }, where: "r" })).toThrow(
      '"provider" must be one of google, github, sso',
    );
    expect(() =>
      parseRow({ value: { ...row, googleHostedDomain: "example.com" }, where: "r" }),
    ).toThrow('"googleHostedDomain" is only for rows whose "provider" is google');
    const company = { ...row, door: "company", provider: "google" };
    expect(() =>
      parseRow({ value: { ...company, googleHostedDomain: "example.com" }, where: "r" }),
    ).toThrow('"googleHostedDomain" is only for rows whose "door" is social');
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

describe("assertGoogleRows", () => {
  const plain = { instructions: "Decide.", options: [] };
  const withGoogle = { ...plain, googleSignIn: "Weigh it." };
  const other = parseRow({ value: row, where: "r" });
  const google = parseRow({ value: { ...row, provider: "google" }, where: "r" });

  it("stops a prompt with a Google part when no row would be asked it", () => {
    expect(() => assertGoogleRows({ rows: [other], prompt: withGoogle })).toThrow(
      'no row has "provider" google',
    );
  });

  it("passes with a Google row, and a prompt without the part needs none", () => {
    expect(() => assertGoogleRows({ rows: [other, google], prompt: withGoogle })).not.toThrow();
    expect(() => assertGoogleRows({ rows: [other], prompt: plain })).not.toThrow();
  });
});

describe("assertUniqueRowIds", () => {
  it("names an id used twice", () => {
    const one = parseRow({ value: row, where: "r" });
    expect(() => assertUniqueRowIds({ rows: [one, one] })).toThrow("row-1");
  });
});
