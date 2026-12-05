/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 */
import { describe, expect, it } from "vitest";

import { companySeriesKeyOf, looksRandom, renamedCompanyOf } from "../sign-up-screening.rules.ts";

describe("looksRandom", () => {
  /** @scenario "Names with common consonant clusters, and digits between letters, are not read as random" */
  it.each(["markschmidt", "kirchschlager", "mattschwartz", "arthur.mkrtchyan", "bcd123fgh"])(
    "does not read %s as random",
    (local) => {
      expect(looksRandom({ local })).toBe(false);
    },
  );

  /** @scenario "Names with common consonant clusters, and digits between letters, are not read as random" */
  it.each(["xkqzvbtw", "xkqzvbt4471", "a1b2c3d4"])("still reads %s as random", (local) => {
    expect(looksRandom({ local })).toBe(true);
  });
});

describe("companySeriesKeyOf", () => {
  /** @scenario "Company names are folded and stripped before they are compared" */
  it.each(["ACME-1001", "acme 1002", "ａｃｍｅ１００３", "\u0430cme.1005", "Acme_1006"])(
    "reads %s as acme and a number",
    (companyName) => {
      expect(companySeriesKeyOf({ companyName })).toEqual({ kind: "key", key: "acme#" });
    },
  );

  /** @scenario "Company names are folded and stripped before they are compared" */
  it("keeps the letters after the number, so only the number may differ", () => {
    const northwind = { kind: "key", key: "northwind#systems" };
    expect(companySeriesKeyOf({ companyName: "Northwind 7 Systems" })).toEqual(northwind);
    expect(companySeriesKeyOf({ companyName: "northwind-12-systems" })).toEqual(northwind);
    expect(companySeriesKeyOf({ companyName: "Acme_1004 Systems" })).toEqual({
      kind: "key",
      key: "acme#systems",
    });
  });

  /** @scenario "Company names that differ by more than their number are not a series" */
  it("reads names that share a tag but not their words as different", () => {
    const keys = ["B2B Leads", "B2B Growth", "B2C Shop", "Web3 Labs", "Web3 Capital"].map(
      (companyName) => JSON.stringify(companySeriesKeyOf({ companyName })),
    );

    expect(new Set(keys).size).toBe(keys.length);
  });

  /** @scenario "Company names are folded and stripped before they are compared" */
  it.each([
    ["Studio Labs", "no_number"],
    ["", "no_number"],
    ["X1", "too_few_letters"],
    ["7", "too_few_letters"],
  ] as const)("gives %j no series key: %s", (companyName, reason) => {
    expect(companySeriesKeyOf({ companyName })).toEqual({ kind: "none", reason });
  });

  /** @scenario "A two-letter tag with a number is still read as a series" */
  it("reads a two-letter tag and a number", () => {
    expect(companySeriesKeyOf({ companyName: "ab-1001" })).toEqual({ kind: "key", key: "ab#" });
    expect(companySeriesKeyOf({ companyName: "AB 1002" })).toEqual({ kind: "key", key: "ab#" });
  });
});

describe("renamedCompanyOf", () => {
  /** @scenario "Renaming a company runs the same check" */
  it("asks about a new name, and nothing when the name stays or none was submitted", () => {
    expect(renamedCompanyOf({ submitted: "acme1003", stored: "Northwind Traders" })).toEqual({
      kind: "renamed",
      companyName: "acme1003",
    });
    expect(
      renamedCompanyOf({ submitted: "Northwind Traders", stored: "Northwind Traders" }),
    ).toEqual({ kind: "unchanged" });
    expect(renamedCompanyOf({ submitted: undefined, stored: "Northwind Traders" })).toEqual({
      kind: "unchanged",
    });
  });

  /** @scenario "A rename is still screened when a later step of the settings update fails" */
  it("asks about the submitted name when the stored one could not be read", () => {
    expect(renamedCompanyOf({ submitted: "acme1003", stored: null })).toEqual({
      kind: "renamed",
      companyName: "acme1003",
    });
  });
});
