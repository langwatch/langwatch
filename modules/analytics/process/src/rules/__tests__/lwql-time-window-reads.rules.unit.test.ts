/**
 * @vitest-environment node
 * The one window rule: per view read, whether a lower bound on its time column reaches the scan,
 * from the bounds the walk records per block. Driven through the shipped validator.
 * @see specs/lwql/dedup-floor.feature
 */
import { describe, expect, it } from "vitest";

import { validateLangWatchQL } from "../../langwatch-ql/__tests__/lwql-validate.ts";
import { LangWatchQLCatalogShapesService } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { timeWindowReads } from "../langwatch-ql-diagnostics-shape.rules.ts";
import type { AcceptedLangWatchQL } from "../langwatch-ql-validation-shape.rules.ts";
import { floorLangWatchQLDedup } from "../lwql-dedup-floor.rules.ts";
import { LWQL_VIEW_CATALOG } from "../lwql-view-catalog.rules.ts";

const DATABASE = "analytics";
const START = "{dashboard_context_period_start:DateTime}";

function accepted(sql: string): AcceptedLangWatchQL {
  const validation = validateLangWatchQL({
    sql,
    allowedTables: LangWatchQLCatalogShapesService.create().allowedTables({
      database: DATABASE,
      views: LWQL_VIEW_CATALOG,
    }),
    gatedColumns: [],
    defaultDatabase: DATABASE,
  });
  if (!validation.ok) {
    throw new Error(`refused: ${validation.violations.map(({ code }) => code).join(", ")}`);
  }
  return validation;
}

const blockOf = (sql: string) => accepted(sql).blocks[0];

function windows(sql: string, { keyedFloor = false }: { keyedFloor?: boolean } = {}) {
  return timeWindowReads({
    validation: accepted(sql),
    database: DATABASE,
    views: LWQL_VIEW_CATALOG,
    keyedFloor,
  }).map(({ view, window, wideColumns }) => ({ view: view.name, window, wideColumns }));
}

describe("given the bounds a SELECT block writes", () => {
  /** @scenario "The walk records each block's scan-usable lower bounds and key equalities" */
  it.each([
    ["a parameter", `SELECT 1 FROM traces WHERE OccurredAt >= ${START}`, ["occurredat"]],
    [
      "a strict bound",
      "SELECT 1 FROM traces WHERE OccurredAt > now() - INTERVAL 7 DAY",
      ["occurredat"],
    ],
    [
      "a reversed bound",
      `SELECT 1 FROM traces AS t WHERE ${START} <= t.OccurredAt`,
      ["t.occurredat"],
    ],
    ["a PREWHERE bound", `SELECT 1 FROM traces PREWHERE OccurredAt >= ${START}`, ["occurredat"]],
    [
      "subtractDays(now(), N)",
      "SELECT 1 FROM traces WHERE OccurredAt >= subtractDays(now(), 7)",
      ["occurredat"],
    ],
  ])("records %s as a lower bound, qualifier kept", (_case, sql, bounded) => {
    expect(blockOf(sql)?.lowerBoundedColumns).toEqual(bounded);
  });

  /** @scenario "The walk records each block's scan-usable lower bounds and key equalities" */
  it.each([
    [
      "a bound inside a function",
      `SELECT 1 FROM traces WHERE toDate(OccurredAt) >= toDate(${START})`,
    ],
    ["an upper bound only", `SELECT 1 FROM traces WHERE OccurredAt < ${START}`],
    ["a bound under OR", `SELECT 1 FROM traces WHERE OccurredAt >= ${START} OR 1 = 1`],
    ["a bound that reads a column", "SELECT 1 FROM traces WHERE OccurredAt >= UpdatedAt"],
    [
      "a bound in HAVING only",
      `SELECT TraceId, max(OccurredAt) AS last FROM traces GROUP BY TraceId HAVING last >= ${START}`,
    ],
    [
      "a bound on a SELECT alias of the same name",
      `SELECT now() AS OccurredAt FROM traces WHERE OccurredAt >= ${START}`,
    ],
  ])("records no lower bound for %s", (_case, sql) => {
    expect(blockOf(sql)?.lowerBoundedColumns).toEqual([]);
  });

  /** @scenario "The walk records each block's scan-usable lower bounds and key equalities" */
  it("records an equality with a literal or a parameter, and not a membership test", () => {
    expect(
      blockOf(
        "SELECT 1 FROM coding_session_events AS s WHERE s.SessionId = {session:String} " +
          "AND TimeUnixMs > 0 AND RecordId = 'r-1' AND SessionId IN (SELECT SessionId FROM coding_sessions)",
      )?.keyEqualities,
    ).toEqual(["s.sessionid", "recordid"]);
  });
});

describe("given a statement's view reads", () => {
  /** @scenario "Each view read says whether its window reaches the scan" */
  it.each([
    ["no condition", "SELECT count() FROM traces", "none"],
    [
      "a condition the scan cannot use",
      `SELECT count() FROM traces WHERE toDate(OccurredAt) >= toDate(${START})`,
      "not-usable",
    ],
    [
      "a bare bound that LIMIT 1 BY keeps out",
      `SELECT count() FROM traces WHERE OccurredAt >= ${START}`,
      "after-dedup",
    ],
  ])("reports a traces read with %s", (_case, sql, window) => {
    expect(windows(sql)).toEqual([{ view: "traces", window, wideColumns: [] }]);
  });

  /** @scenario "Each view read says whether its window reaches the scan" */
  it("reports a bounded traces read as reaching the scan once the keyed floor is on", () => {
    expect(
      windows(`SELECT count() FROM traces WHERE OccurredAt >= ${START}`, { keyedFloor: true }),
    ).toEqual([{ view: "traces", window: "reaches-scan", wideColumns: [] }]);
  });

  /** @scenario "Each view read says whether its window reaches the scan" */
  it.each([
    ["spans, read with FINAL", `SELECT count() FROM spans WHERE StartTime >= ${START}`, "spans"],
    [
      "trace_metrics, floored",
      `SELECT count() FROM trace_metrics WHERE OccurredAt >= ${START}`,
      "trace_metrics",
    ],
    [
      "coding_session_events, whose join is floored",
      `SELECT count() FROM coding_session_events WHERE TimeUnixMs >= ${START}`,
      "coding_session_events",
    ],
  ])("reports %s as reaching the scan", (_case, sql, view) => {
    expect(windows(sql)).toEqual([{ view, window: "reaches-scan", wideColumns: [] }]);
  });

  /** @scenario "Each view read says whether its window reaches the scan" */
  it.each([
    ["traces", "OccurredAt"],
    ["coding_session_events", "TimeUnixMs"],
  ])(
    "reaches the scan on a database-qualified %s read only when the floor rewrite sends it to the twin",
    (view, column) => {
      const sql = `SELECT count() FROM ${DATABASE}.${view} WHERE ${column} >= ${START}`;
      const [read] = windows(sql, { keyedFloor: true });
      const isFloored =
        floorLangWatchQLDedup({
          sql,
          database: DATABASE,
          views: LWQL_VIEW_CATALOG,
          keyedFloor: true,
        }) !== sql;

      expect(isFloored).toBe(read?.window === "reaches-scan");
    },
  );

  /** @scenario "Each view read says whether its window reaches the scan" */
  it("does not count another table's same-named column as bounding traces", () => {
    expect(
      windows(
        "SELECT count() FROM trace_metrics AS m INNER JOIN traces AS t ON t.TraceId = m.TraceId " +
          `WHERE m.OccurredAt >= ${START}`,
        { keyedFloor: true },
      ),
    ).toEqual([
      { view: "trace_metrics", window: "reaches-scan", wideColumns: [] },
      { view: "traces", window: "not-usable", wideColumns: [] },
    ]);
  });

  /** @scenario "Each view read says whether its window reaches the scan" */
  it("names only the wide columns the block reads", () => {
    expect(
      windows(`SELECT Attributes['agent.name'] AS agent FROM traces WHERE OccurredAt >= ${START}`),
    ).toEqual([{ view: "traces", window: "after-dedup", wideColumns: ["Attributes"] }]);
  });
});
