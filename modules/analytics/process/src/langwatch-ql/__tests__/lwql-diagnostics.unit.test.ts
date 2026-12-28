/**
 * The advisory diagnostics: which shapes earn one, and which do not. Driven through the real
 * validator rather than through hand-built blocks.
 * @see specs/lwql/api.feature
 */

import type { LangWatchQLColumn } from "@langwatch/analytics-contract";
import { Temporal, type Instant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  type LangWatchQLDiagnostic,
  LWQL_CLEAN_DIAGNOSTICS_MEANING,
  LWQL_DIAGNOSTIC_CODES,
} from "../../rules/langwatch-ql-diagnostics-shape.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLCatalogShapesService } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLDiagnosticsService } from "../../services/langwatch-ql-diagnostics.service.ts";
import { validateLangWatchQL } from "./lwql-validate.ts";

const catalogShapes = LangWatchQLCatalogShapesService.create();
const lwqlDiagnostics = LangWatchQLDiagnosticsService.create();

const DATABASE = "analytics";

/** Nothing is withheld: these cases are about shape, never about permissions. */
const NO_GATED_COLUMNS: readonly string[] = [];

/** Well after every timestamp the fixtures use, so no period is unfinished. */
const LONG_AFTER = Temporal.Instant.from("2026-06-01T00:00:00Z");

const HOUR_MS = 60 * 60 * 1000;

/**
 * Runs the shipped validator, then the diagnostics, over a submitted statement and a result the
 * caller describes. Fails loudly on a statement the validator refuses: a typo would otherwise
 * produce an empty block list and every "no diagnostic" assertion would pass.
 */
function diagnose({
  sql,
  columns = [],
  rows = [],
  now = LONG_AFTER,
}: {
  sql: string;
  columns?: readonly LangWatchQLColumn[];
  rows?: readonly Record<string, unknown>[];
  now?: Instant;
}): readonly LangWatchQLDiagnostic[] {
  const validation = validateLangWatchQL({
    sql,
    allowedTables: catalogShapes.allowedTables({
      database: DATABASE,
      views: LWQL_VIEW_CATALOG,
    }),
    gatedColumns: NO_GATED_COLUMNS,
    defaultDatabase: DATABASE,
  });
  if (!validation.ok) {
    throw new Error(
      `the fixture SQL was refused by the validator: ${validation.violations
        .map((violation) => `${violation.code} ${violation.message}`)
        .join(" | ")}\n${sql}`,
    );
  }
  return lwqlDiagnostics.diagnose({
    validation,
    database: DATABASE,
    views: LWQL_VIEW_CATALOG,
    columns,
    rows,
    now,
  });
}

const codesOf = (diagnostics: readonly LangWatchQLDiagnostic[]) =>
  diagnostics.map((diagnostic) => diagnostic.code);

const find = (
  diagnostics: readonly LangWatchQLDiagnostic[],
  code: (typeof LWQL_DIAGNOSTIC_CODES)[number],
) => diagnostics.find((diagnostic) => diagnostic.code === code);

/** A bounded read of one dataset: the shape every control below starts from. */
const BOUNDED_TRACES =
  "SELECT TraceId, TotalDurationMs FROM analytics.traces " +
  "WHERE OccurredAt >= toDateTime64('2026-02-16 00:00:00', 3)";

/** Hourly buckets as ClickHouse's JSON encoding writes a `DateTime`. */
function hourlyBucket(isoHour: string): Record<string, unknown> {
  return { bucket: isoHour, calls: 1 };
}

const BUCKET_COLUMNS: readonly LangWatchQLColumn[] = [
  { name: "bucket", type: "DateTime" },
  { name: "calls", type: "UInt64" },
];

/** A time-bucketed query, so the result rules have something to read. */
const BUCKETED_TRACES =
  "SELECT toStartOfHour(OccurredAt) AS bucket, count() AS calls " +
  "FROM analytics.traces " +
  "WHERE OccurredAt >= toDateTime64('2026-02-20 10:00:00', 3) " +
  "GROUP BY bucket ORDER BY bucket";

describe("given a LangWatchQL query that ran", () => {
  describe("when nothing about it is suspect", () => {
    it("reports no diagnostic at all", () => {
      expect(codesOf(diagnose({ sql: BOUNDED_TRACES }))).toEqual([]);
    });

    /**
     * The documented meaning of that empty list, held against the words rather
     * than against the constant: a test that read the sentence out of the
     * module it guards could never disagree with it.
     */
    /** @scenario "Clean diagnostic status is documented as no known issue detected" */
    it("documents the empty list as no known issue detected, never as proof", () => {
      expect(LWQL_CLEAN_DIAGNOSTICS_MEANING).toContain("no known issue was detected");
      expect(LWQL_CLEAN_DIAGNOSTICS_MEANING).toContain("not proof");
      for (const overclaim of ["guarantee", "correct", "verified", "proves"]) {
        expect(
          LWQL_CLEAN_DIAGNOSTICS_MEANING.toLowerCase(),
          `the clean status claims to be ${overclaim}`,
        ).not.toContain(overclaim);
      }
    });
  });

  describe("when the result draws rows from more than one project", () => {
    const TENANT_TRACES =
      "SELECT TenantId, TraceId FROM analytics.traces " +
      "WHERE OccurredAt >= toDateTime64('2026-02-16 00:00:00', 3)";
    const TENANT_COLUMNS: readonly LangWatchQLColumn[] = [
      { name: "TenantId", type: "String" },
      { name: "TraceId", type: "String" },
    ];

    /** @scenario "A result spanning several projects carries a diagnostic naming the count" */
    it("names how many projects contributed, and how to narrow to one", () => {
      const diagnostics = diagnose({
        sql: TENANT_TRACES,
        columns: TENANT_COLUMNS,
        rows: [
          { TenantId: "project-a", TraceId: "1" },
          { TenantId: "project-b", TraceId: "2" },
          { TenantId: "project-a", TraceId: "3" },
        ],
      });

      expect(codesOf(diagnostics)).toEqual(["MULTI_PROJECT_RESULT"]);
      expect(find(diagnostics, "MULTI_PROJECT_RESULT")!.meta).toEqual({ projectCount: 2 });
      expect(find(diagnostics, "MULTI_PROJECT_RESULT")!.message).toContain("WHERE TenantId =");
    });

    /** @scenario "A result spanning several projects carries a diagnostic naming the count" */
    it("says nothing for a result confined to one project", () => {
      const diagnostics = diagnose({
        sql: TENANT_TRACES,
        columns: TENANT_COLUMNS,
        rows: [
          { TenantId: "project-a", TraceId: "1" },
          { TenantId: "project-a", TraceId: "2" },
        ],
      });

      expect(codesOf(diagnostics)).toEqual([]);
    });

    /** @scenario "A result spanning several projects carries a diagnostic naming the count" */
    it("says nothing when the project column was not selected", () => {
      expect(
        codesOf(diagnose({ sql: BOUNDED_TRACES, rows: [{ TraceId: "1" }, { TraceId: "2" }] })),
      ).toEqual([]);
    });
  });

  describe("when a join widens the grain", () => {
    it("names the repeated dataset, its measures, and the key the join left unmatched", () => {
      const diagnostics = diagnose({
        sql:
          "SELECT t.TraceId, sum(t.TotalDurationMs) AS total " +
          "FROM analytics.traces AS t " +
          "INNER JOIN analytics.spans AS s ON s.TraceId = t.TraceId " +
          "WHERE t.OccurredAt >= toDateTime64('2026-02-16 00:00:00', 3) " +
          "AND s.StartTime >= toDateTime64('2026-02-16 00:00:00', 3) " +
          "GROUP BY t.TraceId",
      });

      const fanout = find(diagnostics, "POSSIBLE_FANOUT");
      expect(codesOf(diagnostics)).toEqual(["POSSIBLE_FANOUT"]);
      expect(fanout!.meta).toMatchObject({
        view: "analytics.traces",
        multipliedByView: "analytics.spans",
        unmatchedGrainColumns: ["SpanId"],
        aggregated: true,
      });
      // The affected columns are the repeated dataset's measures — the ones
      // where the repetition changes the number rather than only the row count.
      expect(fanout!.meta!.affectedColumns).toContain("TotalDurationMs");
      expect(fanout!.meta!.affectedColumns).toContain("TotalCost");
      expect(fanout!.meta!.affectedColumns).not.toContain("TraceId");
      // One direction only: a span matches exactly one trace, so the trace side
      // multiplies nothing.
      expect(diagnostics).toHaveLength(1);
    });

    it("says nothing when the join matches the finer dataset's whole grain", () => {
      expect(
        codesOf(
          diagnose({
            sql:
              "SELECT a.SpanId, count() AS n FROM analytics.spans AS a " +
              "INNER JOIN analytics.spans AS b " +
              "ON b.TraceId = a.TraceId AND b.SpanId = a.SpanId " +
              "WHERE a.StartTime >= toDateTime64('2026-02-16 00:00:00', 3) " +
              "AND b.StartTime >= toDateTime64('2026-02-16 00:00:00', 3) " +
              "GROUP BY a.SpanId",
          }),
        ),
      ).toEqual([]);
    });

    it("reports the bare select over the same join too, saying rows rather than measures repeat", () => {
      const fanout = find(
        diagnose({
          sql:
            "SELECT t.TraceId, s.SpanName FROM analytics.traces AS t " +
            "INNER JOIN analytics.spans AS s ON s.TraceId = t.TraceId " +
            "WHERE t.OccurredAt >= toDateTime64('2026-02-16 00:00:00', 3) " +
            "AND s.StartTime >= toDateTime64('2026-02-16 00:00:00', 3)",
        }),
        "POSSIBLE_FANOUT",
      );

      expect(fanout!.meta).toMatchObject({ aggregated: false });
      expect(fanout!.message).toContain("rows are therefore repeated");
    });

    /**
     * The tenant column is equal on both sides whether or not the caller wrote it, because the
     * row policy resolves one tenant for the query. Without that, every ordinary
     * child-to-parent join would report the parent as fanning out the child.
     */
    it("treats a join that matches everything but the tenant as covered", () => {
      const diagnostics = diagnose({
        sql:
          "SELECT e.EvaluationId, t.TraceName FROM analytics.evaluations AS e " +
          "INNER JOIN analytics.traces AS t ON t.TraceId = e.TraceId " +
          "WHERE e.ScheduledAt >= toDateTime64('2026-02-16 00:00:00', 3) " +
          "AND t.OccurredAt >= toDateTime64('2026-02-16 00:00:00', 3)",
      });

      // Only one direction: evaluations repeat a trace, a trace never repeats
      // an evaluation.
      expect(diagnostics.map((diagnostic) => diagnostic.meta?.view)).toEqual(["analytics.traces"]);
    });

    it("stays quiet when the datasets are joined through a common table expression it cannot resolve", () => {
      // Documented under-reporting: the walk records the join's equalities, and
      // one side of this one names a `WITH` alias rather than a dataset. A rule
      // that guessed would be inventing the grain it reports.
      expect(
        codesOf(
          diagnose({
            sql:
              "WITH recent AS (SELECT TraceId FROM analytics.traces " +
              "WHERE OccurredAt >= toDateTime64('2026-02-16 00:00:00', 3)) " +
              "SELECT count() AS n FROM recent AS r " +
              "INNER JOIN analytics.spans AS s ON s.TraceId = r.TraceId " +
              "WHERE s.StartTime >= toDateTime64('2026-02-16 00:00:00', 3)",
          }),
        ),
      ).toEqual([]);
    });
  });

  describe("when a dataset is read with no condition on its time column", () => {
    it("names the dataset and the column that would bound the read", () => {
      const diagnostics = diagnose({
        sql: "SELECT count() AS n FROM analytics.traces",
      });

      expect(codesOf(diagnostics)).toEqual(["UNBOUNDED_TIME_RANGE"]);
      expect(find(diagnostics, "UNBOUNDED_TIME_RANGE")!.meta).toEqual({
        view: "traces",
        timeColumn: "OccurredAt",
      });
    });

    it("names the dataset as a statement does, without the database that holds it", () => {
      const diagnostics = diagnose({ sql: "SELECT count() AS n FROM analytics.traces" });

      expect(find(diagnostics, "UNBOUNDED_TIME_RANGE")!.message).toMatch(/^traces was read/);
    });

    it("reports each unbounded dataset once, and not the bounded one beside it", () => {
      const diagnostics = diagnose({
        sql:
          "SELECT count() AS n FROM analytics.traces AS t " +
          "INNER JOIN analytics.spans AS s " +
          "ON s.TraceId = t.TraceId AND s.SpanId = t.TraceId " +
          "WHERE t.OccurredAt >= toDateTime64('2026-02-16 00:00:00', 3)",
      });

      expect(
        diagnostics
          .filter((diagnostic) => diagnostic.code === "UNBOUNDED_TIME_RANGE")
          .map((diagnostic) => diagnostic.meta?.view),
      ).toEqual(["spans"]);
    });

    it("counts a condition written inside a common table expression as bounding it", () => {
      expect(
        codesOf(
          diagnose({
            sql:
              "WITH recent AS (SELECT TraceId FROM analytics.traces " +
              "WHERE OccurredAt >= toDateTime64('2026-02-16 00:00:00', 3)) " +
              "SELECT count() AS n FROM recent",
          }),
        ),
      ).toEqual([]);
    });

    it("counts a bound parameter in the condition as bounding it", () => {
      expect(
        codesOf(
          diagnose({
            sql:
              "SELECT count() AS n FROM analytics.traces " +
              "WHERE OccurredAt >= {since:DateTime64(3)}",
          }),
        ),
      ).toEqual([]);
    });
  });

  describe("when the note says which kind of unbounded read it saw", () => {
    const REWRITE =
      "Add a bare lower bound, such as WHERE OccurredAt >= {dashboard_context_period_start:DateTime}.";

    /** @scenario "UNBOUNDED_TIME_RANGE says whether the read had no condition or one the scan cannot use" */
    it("says 'no condition' and gives the rewrite for a read with none", () => {
      const note = find(
        diagnose({ sql: "SELECT count() AS n FROM analytics.traces" }),
        "UNBOUNDED_TIME_RANGE",
      );

      expect(note!.message).toBe(
        "traces was read with no condition on OccurredAt, so the read covers the whole history " +
          `this project has rather than a window of it. ${REWRITE}`,
      );
    });

    /** @scenario "UNBOUNDED_TIME_RANGE says whether the read had no condition or one the scan cannot use" */
    it.each([
      ["a function of the column", "WHERE toDate(OccurredAt) >= today() - 7"],
      ["an upper bound only", "WHERE OccurredAt <= now()"],
    ])("says 'a condition the scan cannot use' for %s", (_name, where) => {
      const note = find(
        diagnose({ sql: `SELECT count() AS n FROM analytics.traces ${where}` }),
        "UNBOUNDED_TIME_RANGE",
      );

      expect(note!.message).toBe(
        "traces was read with a condition on OccurredAt the scan cannot use, so the read covers " +
          `the whole history this project has rather than a window of it. ${REWRITE}`,
      );
      expect(note!.meta).toEqual({ view: "traces", timeColumn: "OccurredAt" });
    });

    /** @scenario "UNBOUNDED_TIME_RANGE says whether the read had no condition or one the scan cannot use" */
    it(
      "counts a session id literal on coding_session_events as bounding it " +
        "(ADR-006 2026-12-11 amendment (d))",
      () => {
        expect(
          codesOf(
            diagnose({
              sql: "SELECT count() AS n FROM analytics.coding_session_events WHERE SessionId = 'session-1'",
            }),
          ),
        ).toEqual([]);
      },
    );

    /** @scenario "UNBOUNDED_TIME_RANGE says whether the read had no condition or one the scan cannot use" */
    it("keeps the published code set", () => {
      expect([...LWQL_DIAGNOSTIC_CODES]).toEqual([
        "MULTI_PROJECT_RESULT",
        "POSSIBLE_FANOUT",
        "UNBOUNDED_TIME_RANGE",
        "MISSING_TIME_BUCKETS",
        "INCOMPLETE_COMPARISON_PERIOD",
        "SLOW_QUERY",
      ]);
    });
  });

  describe("when a time-bucketed result skips buckets inside its range", () => {
    it("counts the empty buckets and says where the gaps are", () => {
      const diagnostics = diagnose({
        sql: BUCKETED_TRACES,
        columns: BUCKET_COLUMNS,
        rows: [
          hourlyBucket("2026-02-20 10:00:00"),
          hourlyBucket("2026-02-20 11:00:00"),
          // 12:00 and 13:00 have no rows.
          hourlyBucket("2026-02-20 14:00:00"),
        ],
      });

      expect(codesOf(diagnostics)).toEqual(["MISSING_TIME_BUCKETS"]);
      expect(find(diagnostics, "MISSING_TIME_BUCKETS")!.meta).toMatchObject({
        timeColumn: "bucket",
        missingBucketCount: 2,
        bucketMs: HOUR_MS,
        gapsAfter: ["2026-02-20T11:00:00.000Z"],
      });
    });

    it("says nothing when every bucket in the range carries a row", () => {
      expect(
        codesOf(
          diagnose({
            sql: BUCKETED_TRACES,
            columns: BUCKET_COLUMNS,
            rows: [
              hourlyBucket("2026-02-20 10:00:00"),
              hourlyBucket("2026-02-20 11:00:00"),
              hourlyBucket("2026-02-20 12:00:00"),
            ],
          }),
        ),
      ).toEqual([]);
    });

    /**
     * The shape that made the grouping-key condition necessary: "first failure per trace"
     * groups by trace and returns a timestamp *aggregate*, and the ordinary spacing between two
     * unrelated traces is not a series with holes in it.
     */
    it("says nothing about a timestamp the query aggregated rather than bucketed", () => {
      expect(
        codesOf(
          diagnose({
            sql:
              "SELECT TraceId, minIf(StartTime, ifNull(StatusCode, 0) = 2) AS first_failure_at " +
              "FROM analytics.spans " +
              "WHERE StartTime >= toDateTime64('2026-02-20 00:00:00', 3) " +
              "GROUP BY TraceId ORDER BY TraceId",
            columns: [
              { name: "TraceId", type: "String" },
              { name: "first_failure_at", type: "DateTime64(3)" },
            ],
            rows: [
              { TraceId: "a", first_failure_at: "2026-02-20 10:00:01.000" },
              { TraceId: "b", first_failure_at: "2026-02-20 10:00:02.000" },
              { TraceId: "c", first_failure_at: "2026-02-20 10:05:00.000" },
            ],
          }),
        ),
      ).toEqual([]);
    });

    it("says nothing about a query that never bucketed by time", () => {
      // The same rows, from a query that groups nothing: a list of timestamps
      // is not a series, and reporting holes in it would be inventing a shape.
      expect(
        codesOf(
          diagnose({
            sql:
              "SELECT OccurredAt, TraceId FROM analytics.traces " +
              "WHERE OccurredAt >= toDateTime64('2026-02-20 10:00:00', 3)",
            columns: [
              { name: "OccurredAt", type: "DateTime64(3)" },
              { name: "TraceId", type: "String" },
            ],
            rows: [
              { OccurredAt: "2026-02-20 10:00:00.000", TraceId: "a" },
              { OccurredAt: "2026-02-20 11:00:00.000", TraceId: "b" },
              { OccurredAt: "2026-02-20 14:00:00.000", TraceId: "c" },
            ],
          }),
        ),
      ).toEqual([]);
    });
  });

  describe("when the newest bucket has not finished filling", () => {
    it("reports the comparison as unequal, naming the unfinished period", () => {
      const diagnostics = diagnose({
        sql: BUCKETED_TRACES,
        columns: BUCKET_COLUMNS,
        rows: [
          hourlyBucket("2026-02-20 10:00:00"),
          hourlyBucket("2026-02-20 11:00:00"),
          hourlyBucket("2026-02-20 12:00:00"),
        ],
        // Half an hour into the 12:00 bucket, which therefore holds half a
        // period's data against the whole periods before it.
        now: Temporal.Instant.from("2026-02-20T12:30:00Z"),
      });

      expect(codesOf(diagnostics)).toEqual(["INCOMPLETE_COMPARISON_PERIOD"]);
      expect(find(diagnostics, "INCOMPLETE_COMPARISON_PERIOD")!.meta).toMatchObject({
        reason: "unfinished_newest_period",
        periodMs: HOUR_MS,
        newestPeriodStart: "2026-02-20T12:00:00.000Z",
      });
    });

    it("says nothing once that period has closed", () => {
      expect(
        codesOf(
          diagnose({
            sql: BUCKETED_TRACES,
            columns: BUCKET_COLUMNS,
            rows: [
              hourlyBucket("2026-02-20 10:00:00"),
              hourlyBucket("2026-02-20 11:00:00"),
              hourlyBucket("2026-02-20 12:00:00"),
            ],
            now: Temporal.Instant.from("2026-02-20T13:00:00Z"),
          }),
        ),
      ).toEqual([]);
    });
  });

  describe("when the buckets are not all the same length", () => {
    it("reports the periods as unequal spans of time", () => {
      const diagnostics = diagnose({
        sql: BUCKETED_TRACES,
        columns: BUCKET_COLUMNS,
        rows: [
          hourlyBucket("2026-02-20 10:00:00"),
          hourlyBucket("2026-02-20 11:00:00"),
          hourlyBucket("2026-02-20 13:30:00"),
        ],
      });

      expect(codesOf(diagnostics)).toContain("INCOMPLETE_COMPARISON_PERIOD");
      expect(find(diagnostics, "INCOMPLETE_COMPARISON_PERIOD")!.meta).toMatchObject({
        reason: "unequal_periods",
        unevenPeriodCount: 1,
      });
    });

    /**
     * A calendar month is not a fixed number of milliseconds. Without a
     * tolerance, `toStartOfMonth` would report itself as misaligned on every
     * result that crosses February.
     */
    it("accepts calendar months, whose lengths genuinely differ", () => {
      expect(
        codesOf(
          diagnose({
            sql:
              "SELECT toStartOfMonth(OccurredAt) AS bucket, count() AS calls " +
              "FROM analytics.traces " +
              "WHERE OccurredAt >= toDateTime64('2026-01-01 00:00:00', 3) " +
              "GROUP BY bucket ORDER BY bucket",
            columns: [
              { name: "bucket", type: "Date" },
              { name: "calls", type: "UInt64" },
            ],
            rows: [
              { bucket: "2026-01-01", calls: 1 },
              { bucket: "2026-02-01", calls: 1 },
              { bucket: "2026-03-01", calls: 1 },
            ],
          }),
        ),
      ).toEqual([]);
    });
    /**
     * The drift from a whole multiple grows with the gap, so a budget fixed at one bucket's
     * worth misreads a hole as a change of period length.
     */
    it("reads a hole in a monthly series as missing months, not unequal periods", () => {
      const diagnostics = diagnose({
        sql:
          "SELECT toStartOfMonth(OccurredAt) AS bucket, count() AS calls " +
          "FROM analytics.traces " +
          "WHERE OccurredAt >= toDateTime64('2026-01-01 00:00:00', 3) " +
          "GROUP BY bucket ORDER BY bucket",
        columns: [
          { name: "bucket", type: "Date" },
          { name: "calls", type: "UInt64" },
        ],
        rows: [
          { bucket: "2026-01-01", calls: 1 },
          { bucket: "2026-02-01", calls: 1 },
          { bucket: "2026-03-01", calls: 1 },
          // April and May absent.
          { bucket: "2026-06-01", calls: 1 },
        ],
        // Past the end of June, so the newest period has closed and the
        // unfinished-period rule stays out of what this test is about.
        now: Temporal.Instant.from("2026-07-15T00:00:00Z"),
      });

      expect(codesOf(diagnostics)).toEqual(["MISSING_TIME_BUCKETS"]);
      expect(find(diagnostics, "MISSING_TIME_BUCKETS")!.meta).toMatchObject({
        timeColumn: "bucket",
        missingBucketCount: 2,
        gapsAfter: ["2026-03-01T00:00:00.000Z"],
      });
    });
  });

  describe("when several things are worth reading twice at once", () => {
    it("carries every one of them together", () => {
      const diagnostics = diagnose({
        sql:
          "SELECT toStartOfHour(t.OccurredAt) AS bucket, sum(t.TotalDurationMs) AS total " +
          "FROM analytics.traces AS t " +
          "INNER JOIN analytics.spans AS s ON s.TraceId = t.TraceId " +
          "GROUP BY bucket ORDER BY bucket",
        columns: BUCKET_COLUMNS.map((column) =>
          column.name === "calls" ? { name: "total", type: "UInt64" } : column,
        ),
        rows: [
          hourlyBucket("2026-02-20 10:00:00"),
          hourlyBucket("2026-02-20 11:00:00"),
          hourlyBucket("2026-02-20 14:00:00"),
        ],
      });

      expect(codesOf(diagnostics)).toEqual([
        "POSSIBLE_FANOUT",
        "UNBOUNDED_TIME_RANGE",
        "UNBOUNDED_TIME_RANGE",
        "MISSING_TIME_BUCKETS",
      ]);
    });
  });

  describe("when the vocabulary itself is inspected", () => {
    it("declares every code exactly once", () => {
      expect(new Set(LWQL_DIAGNOSTIC_CODES).size).toBe(LWQL_DIAGNOSTIC_CODES.length);
    });
  });
});
