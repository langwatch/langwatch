/**
 * The spend comparison counts conversations exactly through a grouping that can spill, and the
 * rollout checks read evaluations from a constant bound, not the project's history (ADR-009).
 */

import { describe, expect, it } from "vitest";

import { START } from "../../templates/model/lwql-period.ts";
import { CATALOGUE_WIDGET_BUILDS } from "../index.ts";

/** A query's SQL with its whitespace collapsed, so a match does not depend on line breaks. */
function flatSqlOf({ id, query }: { id: string; query: string }): string {
  const sql = CATALOGUE_WIDGET_BUILDS[id]?.queries[query];
  if (sql === undefined) throw new Error(`no ${query} SQL for ${id}`);
  return sql.replace(/\s+/g, " ");
}

const DISTINCT_STATE = /\buniq\w*\(/;
const SPEND_QUERIES = [
  { id: "ck-kpis", query: "spend" },
  { id: "cost-verdict", query: "spend" },
];

describe("given the spend comparison and the rollout checks", () => {
  /** @scenario "The spend comparison and rollout checks keep exact counts in a shape that bounds their memory" */
  it("counts conversations as groups of their key, each trace by its first row", () => {
    for (const where of SPEND_QUERIES) {
      const sql = flatSqlOf(where);
      expect(sql, where.id).not.toMatch(DISTINCT_STATE);
      expect(sql, where.id).toContain("GROUP BY sipHash128(TraceId)");
      expect(sql, where.id).toMatch(/GROUP BY trace_conversation \)$/);
      expect(sql, where.id).toContain("countIf(in_period) AS conversations,");
      expect(sql, where.id).toContain("countIf(in_previous) AS conversations_prev,");
    }
  });

  /** @scenario "The spend comparison and rollout checks keep exact counts in a shape that bounds their memory" */
  it("bounds the checks' evaluation read below by a constant its dedup can start from", () => {
    const sql = flatSqlOf({ id: "ship-rollout", query: "checks" });
    expect(sql).not.toMatch(DISTINCT_STATE);
    const evaluations = sql.split("FROM evaluation_metrics AS e")[1] ?? "";
    expect(evaluations).toContain("e.OccurredAt >= before_start");
    expect(evaluations).toContain(`e.OccurredAt >= subtractDays(${START}, 7)`);
  });
});
