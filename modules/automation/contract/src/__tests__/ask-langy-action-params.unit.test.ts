import { describe, expect, it } from "vitest";

import { askLangyActionParamsSchema } from "../providers/ask-langy.ts";

function issuePaths(params: Record<string, unknown>): string[] {
  const parsed = askLangyActionParamsSchema.safeParse(params);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path.join("."));
}

describe("askLangyActionParamsSchema", () => {
  describe("given no settings", () => {
    /** @scenario "The action's settings default to 3 a day and a stop after 10 ignored findings" */
    it("defaults to 3 investigations a day and a stop after 10 findings with no reaction", () => {
      expect(askLangyActionParamsSchema.parse({})).toEqual({ maxPerDay: 3, stopAfterIgnored: 10 });
    });
  });

  describe("given a stopper threshold", () => {
    /** @scenario "The stopper threshold outside 1 to 50 is refused" */
    it("refuses 0 and 51 by name and accepts 1 and 50", () => {
      expect(issuePaths({ stopAfterIgnored: 0 })).toEqual(["stopAfterIgnored"]);
      expect(issuePaths({ stopAfterIgnored: 51 })).toEqual(["stopAfterIgnored"]);
      expect(issuePaths({ stopAfterIgnored: 1 })).toEqual([]);
      expect(issuePaths({ stopAfterIgnored: 50 })).toEqual([]);
    });
  });

  describe("given a daily limit", () => {
    /** @scenario "The daily limit outside 1 to 20 is refused" */
    it("refuses 0 and 21 by name and accepts 1 and 20", () => {
      expect(issuePaths({ maxPerDay: 0 })).toEqual(["maxPerDay"]);
      expect(issuePaths({ maxPerDay: 21 })).toEqual(["maxPerDay"]);
      expect(issuePaths({ maxPerDay: 1 })).toEqual([]);
      expect(issuePaths({ maxPerDay: 20 })).toEqual([]);
    });
  });
});
