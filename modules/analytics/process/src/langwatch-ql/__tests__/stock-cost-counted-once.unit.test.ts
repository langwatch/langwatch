/**
 * The stock cost queries of tasks#1125 take a trace's cost from its first trace_metrics row, by
 * a per-trace grouping and never by an `IN` over every trace of the window (analytics ADR-004).
 * @see specs/lwql/stock-widgets-on-trace-metrics.feature
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { COST_COUNTED_ONCE } from "./stock-cost-counted-once.ts";

const STOCK = new Map(
  (
    JSON.parse(
      readFileSync(
        fileURLToPath(new URL("./fixtures/stock-widget-queries.json", import.meta.url)),
        "utf8",
      ),
    ) as { label: string; sql: string }[]
  ).map((query) => [query.label, query.sql]),
);

/** The first row's cost, NULL included: a bare `argMin` skips a NULL and takes a later row's. */
const FIRST_ROW_COST =
  /tupleElement\(argMin(?:If)?\(tuple\((?:TotalCost|row_cost)\), (?:OccurredAt|row_ms)\b/;
const EVERY_TRACE_LOOKUP = "(TraceId, OccurredAt) IN (SELECT TraceId, min(OccurredAt)";

describe("given the stock cost queries that summed every trace_metrics row", () => {
  /** @scenario "The stock cost queries take each trace's cost from its first trace_metrics row" */
  it.each(COST_COUNTED_ONCE)("%s takes the cost of each trace's first row", (label) => {
    const sql = STOCK.get(label);

    expect(sql, label).toBeDefined();
    expect(sql).toMatch(FIRST_ROW_COST);
    expect(sql).toContain("sipHash128(TraceId)");
    expect(sql).toContain("HAVING");
    expect(sql).not.toContain(EVERY_TRACE_LOOKUP);
  });
});
