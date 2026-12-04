/**
 * Reading goose's history on a ClickHouse target whose client then fails to close.
 * @see specs/upgrade/upgrade-command.feature
 */
import { describe, expect, it } from "vitest";

import { type GooseHistoryConnect, readClickHouseTargets } from "../image-upgrade.ts";

/** A reader that answers no goose history, then fails to close. */
const closingBadly: GooseHistoryConnect = () => ({
  clickhouse: { queryRows: async () => [] },
  close: async () => {
    throw new Error("socket hang up");
  },
});

describe("reading goose's history on each ClickHouse target", () => {
  describe("when the client fails to close after the read", () => {
    /** @scenario "A goose history read whose client fails to close keeps its result" */
    it("answers the read's result instead of the close's failure", async () => {
      const environment = { CLICKHOUSE_URL: "http://clickhouse.invalid:8123/langwatch" };
      const states = await readClickHouseTargets({
        inputs: { environment },
        connect: closingBadly,
      });
      expect(states).toEqual([{ target: "shared", applied: new Set(), error: null }]);
    });
  });
});
