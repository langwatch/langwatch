/**
 * @vitest-environment node
 * The move marking editor rows saved with their own query before writes stored the query-only mark.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import { MONITOR_MOVED_QUERY, QUERY_ONLY_PRECONDITION } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { JUDGE, monitorRow, harness, itemOf } from "./monitor-move.fixture.ts";

const EDITOR_QUERY = "SELECT TraceId\nFROM traces\nWHERE Model = 'gpt-6-luna'";
const REAL_PRECONDITIONS = [{ field: "traces.origin", rule: "is", value: "application" }];

function rows() {
  return [
    monitorRow({ id: "monitor-editor", evaluatorId: "judge", query: EDITOR_QUERY }),
    monitorRow({ id: "monitor-moved", evaluatorId: "judge", query: MONITOR_MOVED_QUERY }),
    monitorRow({
      id: "monitor-real",
      evaluatorId: "judge",
      query: EDITOR_QUERY,
      preconditions: REAL_PRECONDITIONS,
    }),
  ];
}

describe("MonitorMoveService", () => {
  describe("given an editor row saved with its own query before the query-only mark", () => {
    /** @scenario "The move marks an editor-saved query that predates the query-only precondition" */
    it("stores the query-only precondition alone, keeps updatedAt and reports the mark", async () => {
      const before = rows()[0]!;
      const { stored, move } = await harness({ seed: rows(), evaluators: { judge: JUDGE } });

      const report = await move();

      const after = await stored("monitor-editor");
      expect(after?.preconditions).toEqual([QUERY_ONLY_PRECONDITION]);
      expect(after).toMatchObject({
        query: EDITOR_QUERY,
        updatedAt: before.updatedAt,
        enabled: before.enabled,
        mappings: before.mappings,
      });
      expect(after?.preconditionsAfterQuery ?? false).toBe(false);
      expect(itemOf(report.items, "monitor-editor")?.query).toEqual({
        outcome: "already_has_query",
        reason: null,
        statement: null,
        notes: ["query_only_marked"],
      });
    });

    /** @scenario "The move marks an editor-saved query that predates the query-only precondition" */
    it("leaves a moved row and a row with its own preconditions as they are", async () => {
      const seed = rows();
      const { stored, move } = await harness({ seed, evaluators: { judge: JUDGE } });

      const report = await move();

      expect((await stored("monitor-moved"))?.preconditions).toEqual([]);
      expect((await stored("monitor-real"))?.preconditions).toEqual(REAL_PRECONDITIONS);
      expect(itemOf(report.items, "monitor-moved")?.query.notes).toEqual([]);
      expect(itemOf(report.items, "monitor-real")?.query.notes).toEqual([]);
    });

    /** @scenario "The move marks an editor-saved query that predates the query-only precondition" */
    it("changes nothing on a second pass", async () => {
      const { stored, move } = await harness({ seed: rows(), evaluators: { judge: JUDGE } });
      await move();
      const first = await stored("monitor-editor");

      const second = await move();

      expect(await stored("monitor-editor")).toEqual(first);
      expect(itemOf(second.items, "monitor-editor")?.query.notes).toEqual([]);
    });

    /** @scenario "The move marks an editor-saved query that predates the query-only precondition" */
    it("reports the mark on a dry run without writing it", async () => {
      const { stored, move } = await harness({ seed: rows(), evaluators: { judge: JUDGE } });

      const report = await move(true);

      expect((await stored("monitor-editor"))?.preconditions).toEqual([]);
      expect(itemOf(report.items, "monitor-editor")?.query.notes).toEqual(["query_only_marked"]);
    });

    /** @scenario "The move marks an editor-saved query that predates the query-only precondition" */
    it("marks it on a Cloud project held for its editor flag, and settles once marked", async () => {
      const { stored, app } = await harness({
        seed: rows(),
        evaluators: { judge: JUDGE },
        isSaas: true,
        editor: false,
      });

      const outcome = await app.migrateTenant({ tenantId: "organization-1" });

      expect((await stored("monitor-editor"))?.preconditions).toEqual([QUERY_ONLY_PRECONDITION]);
      expect(outcome).toMatchObject({ status: "migrated", heldReason: "person" });
    });
  });
});
