/**
 * The spend comparison counts conversations exactly through a grouping that can spill (ADR-009).
 */

import { describe, expect, it } from "vitest";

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

describe("given the spend comparison", () => {
  /** @scenario "The spend comparison keeps exact counts in a shape that bounds its memory" */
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
});
