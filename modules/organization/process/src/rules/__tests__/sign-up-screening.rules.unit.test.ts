/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 */
import { describe, expect, it } from "vitest";

import {
  companyNameSeriesOf,
  companyNameShapeOf,
  looksRandom,
} from "../sign-up-screening.rules.ts";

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

describe("companyNameShapeOf", () => {
  /** @scenario "Company names are folded and stripped before they are compared" */
  it.each(["ACME-1001", "acme 1002", "ａｃｍｅ１００３", "Acme_1004 Systems", "\u0430cme.1005"])(
    "reads %s as stem acme",
    (companyName) => {
      expect(companyNameShapeOf({ companyName }).stem).toBe("acme");
    },
  );

  /** @scenario "Company names are folded and stripped before they are compared" */
  it.each(["Studio Labs", "42 Labs", ""])("finds no stem in %j", (companyName) => {
    expect(companyNameShapeOf({ companyName }).stem).toBeNull();
  });
});

describe("companyNameSeriesOf", () => {
  describe("when enough recent company names share the stem and a number", () => {
    /** @scenario "A company name sharing its stem and a number with recent company names is a series" */
    it("is a series and names the look-alikes", () => {
      const series = companyNameSeriesOf({
        companyName: "ACME 1003",
        recentCompanyNames: ["acme1001", "Acme-1002", "Northwind Traders"],
        minMatches: 2,
      });

      expect(series).toEqual({ matches: true, lookAlikes: ["acme1001", "Acme-1002"] });
    });
  });

  describe("when fewer share it, or the name has no stem", () => {
    /** @scenario "One look-alike, or look-alikes outside the window, are not a series" */
    it("is not a series below the count", () => {
      expect(
        companyNameSeriesOf({
          companyName: "acme1002",
          recentCompanyNames: ["acme1001"],
          minMatches: 2,
        }).matches,
      ).toBe(false);
    });

    /** @scenario "A short numbered company name with no series behind it is not flagged" */
    it("does not flag a short numbered name alone, nor one with no stem", () => {
      const recentCompanyNames = ["Northwind Traders", "Studio Labs"];
      for (const companyName of ["AI21 Labs", "42 Labs"]) {
        expect(companyNameSeriesOf({ companyName, recentCompanyNames, minMatches: 2 })).toEqual({
          matches: false,
          lookAlikes: [],
        });
      }
    });

    it("shows at most five look-alikes", () => {
      const recentCompanyNames = Array.from({ length: 8 }, (_, index) => `acme${1000 + index}`);

      const series = companyNameSeriesOf({
        companyName: "acme2000",
        recentCompanyNames,
        minMatches: 2,
      });

      expect(series.lookAlikes).toHaveLength(5);
    });
  });
});
