import { describe, expect, it } from "vitest";

import { describeNextFiring } from "../model/next-firing-presentation.ts";

describe("describeNextFiring", () => {
  describe("given a value alert checked every 5 minutes", () => {
    /** @scenario "The view of a value alert says how often its query is checked" */
    it("says how often its query is checked, never that it acts per trace", () => {
      const presentation = describeNextFiring({ kind: "value", checkIntervalMs: 5 * 60_000 });

      expect(presentation.summary).toBe("Checks its query every 5 minutes");
      expect(presentation.summary).not.toMatch(/matching trace/);
      expect(presentation.at).toBeUndefined();
    });
  });

  describe("given a batch alert", () => {
    /** @scenario "The view of a batch alert says it is checked when a batch settles" */
    it("says it is checked when a batch settles, never on a timer", () => {
      const presentation = describeNextFiring({ kind: "batch" });

      expect(presentation.summary).toBe("Checks each time a batch of this evaluation settles");
      expect(presentation.summary).not.toMatch(/every/);
      expect(presentation.at).toBeUndefined();
    });
  });
});
