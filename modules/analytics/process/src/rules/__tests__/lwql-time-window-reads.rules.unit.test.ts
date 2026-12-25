/**
 * @vitest-environment node
 * The one window rule: per view read, whether a lower bound on its time column reaches the scan,
 * from the bounds the walk records per block. Driven through the shipped validator.
 * @see specs/lwql/dedup-floor.feature
 */
import { describe, expect, it } from "vitest";

import { validateLangWatchQL } from "../../langwatch-ql/__tests__/lwql-validate.ts";
import { LangWatchQLCatalogShapesService } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import {
  isUnboundedWindow,
  timeWindowReads,
  unboundedReadsOnce,
} from "../langwatch-ql-diagnostics-shape.rules.ts";
import type { AcceptedLangWatchQL } from "../langwatch-ql-validation-shape.rules.ts";
import { floorLangWatchQLDedup, flooredViewName } from "../lwql-dedup-floor.rules.ts";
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
    [
      "a database-qualified bound, as view.column",
      `SELECT 1 FROM ${DATABASE}.traces WHERE ${DATABASE}.traces.OccurredAt >= ${START}`,
      ["traces.occurredat"],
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
    [
      "a bound on a WITH alias of the same name",
      `WITH now() AS OccurredAt SELECT 1 FROM traces WHERE OccurredAt >= ${START}`,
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
      "a PREWHERE bound that LIMIT 1 BY keeps out",
      `SELECT count() FROM traces PREWHERE OccurredAt >= ${START}`,
      "after-dedup",
    ],
  ])("reports a traces read with %s", (_case, sql, window) => {
    expect(windows(sql)).toEqual([{ view: "traces", window, wideColumns: [] }]);
  });

  /** @scenario "A limit refusal on a view no filter makes cheaper says to read fewer columns" */
  it.each([
    ["no condition", ""],
    ["a bare lower bound", ` WHERE CreatedAt >= ${START}`],
    ["a function of the column", ` WHERE toDate(CreatedAt) >= toDate(${START})`],
  ])("reports a prompt_versions read with %s as one no condition shortens", (_case, where) => {
    expect(windows(`SELECT ConfigData FROM prompt_versions${where}`)).toEqual([
      { view: "prompt_versions", window: "no-effect", wideColumns: ["ConfigData"] },
    ]);
  });

  /** @scenario "Each view read says whether its window reaches the scan" */
  it("reports a bounded traces read as reaching the scan through its keyed floor", () => {
    expect(windows(`SELECT count() FROM traces WHERE OccurredAt >= ${START}`)).toEqual([
      { view: "traces", window: "reaches-scan", wideColumns: [] },
    ]);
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
    ).toEqual([{ view: "traces", window: "reaches-scan", wideColumns: ["Attributes"] }]);
  });

  /** @scenario "A spans bound only in PREWHERE applies after the whole-history read" */
  it.each([
    ["only in PREWHERE", "after-dedup", "PREWHERE"],
    ["in WHERE", "reaches-scan", "WHERE"],
  ])("reports a spans read bounded %s as %s", (_case, window, clause) => {
    expect(windows(`SELECT count() FROM spans ${clause} StartTime >= ${START}`)).toEqual([
      { view: "spans", window, wideColumns: [] },
    ]);
  });
});

/** The window a view's read reports, and whether the floor rewrite sends it to its twin. */
function agreementOf(sql: string, view: string) {
  const floored = floorLangWatchQLDedup({
    sql,
    database: DATABASE,
    views: LWQL_VIEW_CATALOG,
    keyedFloor: true,
  });
  return {
    window: windows(sql, { keyedFloor: true }).find((read) => read.view === view)?.window,
    isFloored: floored.includes(`${flooredViewName(view)}(`),
  };
}

describe("given a bound the floor rewrite does or does not carry into a twin", () => {
  const scanReaching = { window: "reaches-scan", isFloored: true };
  const afterDedup = { window: "after-dedup", isFloored: false };

  /** @scenario "A whole-history view's bound reaches the scan only on a read the floor rewrite floors" */
  it.each([
    [
      "a WHERE bound on coding_session_events",
      "coding_session_events",
      `SELECT count() FROM coding_session_events WHERE TimeUnixMs >= ${START}`,
      scanReaching,
    ],
    [
      "a WHERE bound on traces",
      "traces",
      `SELECT count() FROM traces WHERE OccurredAt >= ${START}`,
      scanReaching,
    ],
    [
      "a PREWHERE bound on coding_session_events",
      "coding_session_events",
      "SELECT Attributes['agent.name'] AS agent FROM coding_session_events " +
        `PREWHERE TimeUnixMs >= ${START}`,
      afterDedup,
    ],
    [
      "a PREWHERE bound on traces",
      "traces",
      `SELECT count() FROM traces PREWHERE OccurredAt >= ${START}`,
      afterDedup,
    ],
    [
      "a PREWHERE bound on trace_metrics",
      "trace_metrics",
      "SELECT count() FROM trace_metrics PREWHERE OccurredAt >= subtractDays(now(), 7)",
      afterDedup,
    ],
    [
      "a bound on coding_session_events, the leftmost table of a LEFT JOIN",
      "coding_session_events",
      "SELECT count() FROM coding_session_events AS e " +
        "LEFT JOIN coding_sessions AS s ON s.SessionId = e.SessionId " +
        `WHERE e.TimeUnixMs >= ${START}`,
      scanReaching,
    ],
    [
      "a bound on coding_session_events, the right side of a LEFT JOIN",
      "coding_session_events",
      "SELECT count() FROM coding_sessions AS s " +
        "LEFT JOIN coding_session_events AS e ON e.SessionId = s.SessionId " +
        `WHERE e.TimeUnixMs >= ${START}`,
      afterDedup,
    ],
    [
      "a bound on traces, the right side of a LEFT JOIN",
      "traces",
      "SELECT count() FROM spans AS s LEFT JOIN traces AS t ON t.TraceId = s.TraceId " +
        `WHERE t.OccurredAt >= ${START}`,
      afterDedup,
    ],
    [
      "a bound on coding_session_events, whose name a WITH also spells",
      "coding_session_events",
      `SELECT count() FROM coding_session_events WHERE TimeUnixMs >= ${START} AND SessionId IN ` +
        "(WITH coding_session_events AS (SELECT 's-1' AS SessionId) " +
        "SELECT SessionId FROM coding_session_events)",
      afterDedup,
    ],
    [
      "a bound on traces, whose name a WITH also spells",
      "traces",
      `SELECT count() FROM traces WHERE OccurredAt >= ${START} AND TraceId IN ` +
        "(WITH traces AS (SELECT 't-1' AS TraceId) SELECT TraceId FROM traces)",
      afterDedup,
    ],
    [
      "a bound on a coding_session_events qualifier a SELECT alias shares",
      "coding_session_events",
      `SELECT 1 AS e FROM coding_session_events AS e WHERE e.TimeUnixMs >= ${START}`,
      afterDedup,
    ],
    [
      "a bound on a traces qualifier a SELECT alias shares",
      "traces",
      `SELECT 1 AS t FROM traces AS t WHERE t.OccurredAt >= ${START}`,
      afterDedup,
    ],
    [
      "a traces read whose statement names database.traces.column",
      "traces",
      `SELECT ${DATABASE}.traces.TraceId FROM ${DATABASE}.traces WHERE OccurredAt >= ${START}`,
      afterDedup,
    ],
  ])("reports %s as the rewrite treats it", (_case, view, sql, expected) => {
    expect(agreementOf(sql, view)).toEqual(expected);
  });

  /** @scenario "A bound on a view read through ARRAY JOIN, or beside a SELECT alias named like the view, still reaches the scan" */
  it.each([
    [
      "a bare bound on trace_metrics read through ARRAY JOIN",
      "trace_metrics",
      `SELECT model FROM trace_metrics ARRAY JOIN Models AS model WHERE OccurredAt >= ${START}`,
      scanReaching,
    ],
    [
      "a bare bound on traces beside a SELECT alias named traces",
      "traces",
      `SELECT count() AS traces FROM traces WHERE OccurredAt >= ${START}`,
      scanReaching,
    ],
    [
      "a bare bound on traces whose explicit alias a SELECT alias shares",
      "traces",
      `SELECT 1 AS t FROM traces AS t WHERE OccurredAt >= ${START}`,
      afterDedup,
    ],
  ])("reports %s as the rewrite treats it", (_case, view, sql, expected) => {
    expect(agreementOf(sql, view)).toEqual(expected);
  });
});

describe("given the reads the window rule labels", () => {
  /** @scenario "UNBOUNDED_TIME_RANGE says whether the read had no condition or one the scan cannot use" */
  it.each([
    ["none", true],
    ["not-usable", true],
    ["reaches-scan", false],
    ["after-dedup", false],
    ["no-effect", false],
  ] as const)("judges a %s window unbounded: %s", (window, expected) => {
    expect(isUnboundedWindow({ window })).toBe(expected);
  });

  /** @scenario "UNBOUNDED_TIME_RANGE says whether the read had no condition or one the scan cannot use" */
  it("keeps one unbounded read per view, a read with no condition over one the scan cannot use", () => {
    const reads = timeWindowReads({
      validation: accepted(
        "SELECT count() FROM traces AS t JOIN trace_metrics AS m ON m.TraceId = t.TraceId " +
          `WHERE toDate(t.OccurredAt) >= toDate(${START}) AND m.OccurredAt >= ${START} ` +
          "AND t.TraceId IN (SELECT TraceId FROM traces)",
      ),
      database: DATABASE,
      views: LWQL_VIEW_CATALOG,
    });

    expect(
      unboundedReadsOnce({ reads }).map(({ view, window }) => ({ view: view.name, window })),
    ).toEqual([{ view: "traces", window: "none" }]);
  });
});
