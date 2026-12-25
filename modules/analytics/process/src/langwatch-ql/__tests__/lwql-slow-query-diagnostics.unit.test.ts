/**
 * The slow-query note: which runs earn it, and what it says about the heavy part and the fix.
 * Driven through the real validator and catalogue, like the other diagnostics.
 * @see specs/lwql/slow-queries.feature
 */
import type { LangWatchQLDiagnostic, LangWatchQLStatistics } from "@langwatch/analytics-contract";
import { DEFAULT_LWQL_RESOURCE_LIMITS } from "@langwatch/analytics-contract/langwatch-ql-limits";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLCatalogShapesService } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLDiagnosticsService } from "../../services/langwatch-ql-diagnostics.service.ts";
import { validateLangWatchQL } from "./lwql-validate.ts";

const catalogShapes = LangWatchQLCatalogShapesService.create();
const lwqlDiagnostics = LangWatchQLDiagnosticsService.create();
const DATABASE = "analytics";
const LONG_AFTER = Temporal.Instant.from("2026-06-01T00:00:00Z");

const QUICK: LangWatchQLStatistics = {
  elapsedMs: 300,
  rowsRead: 20_000,
  bytesRead: 4_000_000,
  rowsReturned: 10,
};

function diagnoseRun({
  sql,
  statistics,
}: {
  sql: string;
  statistics?: LangWatchQLStatistics;
}): readonly LangWatchQLDiagnostic[] {
  const validation = validateLangWatchQL({
    sql,
    allowedTables: catalogShapes.allowedTables({ database: DATABASE, views: LWQL_VIEW_CATALOG }),
    gatedColumns: [],
    defaultDatabase: DATABASE,
  });
  if (!validation.ok) throw new Error(`fixture SQL refused: ${validation.violations[0]?.code}`);
  return lwqlDiagnostics.diagnose({
    validation,
    database: DATABASE,
    views: LWQL_VIEW_CATALOG,
    columns: [],
    rows: [],
    now: LONG_AFTER,
    ...(statistics ? { statistics } : {}),
  });
}

function slowQueryNote(run: { sql: string; statistics?: LangWatchQLStatistics }) {
  return diagnoseRun(run).find((diagnostic) => diagnostic.code === "SLOW_QUERY");
}

const CAPTURED_INPUT_OVER_SPANS =
  "SELECT SpanName, count() AS n FROM spans " +
  "WHERE StartTime >= {dashboard_context_period_start:DateTime} " +
  "AND StartTime < {dashboard_context_period_end:DateTime} " +
  "AND match(CapturedInput, 'refund') GROUP BY SpanName";

const SPAN_NAMES_OVER_SPANS =
  "SELECT SpanName, count() AS n FROM spans " +
  "WHERE StartTime >= {dashboard_context_period_start:DateTime} " +
  "AND StartTime < {dashboard_context_period_end:DateTime} GROUP BY SpanName";

describe("given a LangWatchQL run that finished", () => {
  describe("when it ran past 5 seconds and read the captured input", () => {
    const note = slowQueryNote({
      sql: CAPTURED_INPUT_OVER_SPANS,
      statistics: {
        elapsedMs: 12_400,
        rowsRead: 310_000_000,
        bytesRead: 4_200_000_000,
        rowsReturned: 15,
      },
    });

    /** @scenario "The SLOW_QUERY note says how long the query took, what it read and where LangWatch stops a query" */
    it("says how long it took, what it read and where LangWatch stops a query", () => {
      expect(note?.message).toContain(
        "Slow query: the database spent 12.4 s on it and read 4.2 GB in 310,000,000 rows.",
      );
      expect(note?.message).toContain(
        "LangWatch stops a query at 60 s, 30.0 GB or 1,000,000,000 rows read",
      );
      expect(note?.meta).toMatchObject({
        elapsedMs: 12_400,
        bytesRead: 4_200_000_000,
        rowsRead: 310_000_000,
      });
    });

    /** @scenario "The SLOW_QUERY note names captured content as the heavy part and says to leave it out" */
    it("names spans.CapturedInput as the heavy part and leads its fixes with leaving it out", () => {
      expect(note?.message).toContain("The likely heavy part: it reads spans.CapturedInput");
      const tips = note?.meta?.tips as string[];
      expect(tips[0]).toContain(
        "Leave spans.CapturedInput out until other filters have narrowed the rows",
      );
      expect(note?.message).toContain(`To make it faster: 1) ${tips[0]}`);
      expect(tips).toContain("Pick a shorter time range");
    });
  });

  describe("when it was slow over spans without reading a map", () => {
    /** @scenario "A slow read of spans that touches no attribute map is pointed at span_metrics" */
    it("suggests span_metrics, once its period is checked", () => {
      const note = slowQueryNote({
        sql: SPAN_NAMES_OVER_SPANS,
        statistics: { ...QUICK, elapsedMs: 6_000 },
      });
      expect(note?.meta?.tips).toContain(
        "Read span_metrics instead of spans once you have checked it covers the period you ask for: it has the columns this query reads, without the attribute maps",
      );
    });
  });

  describe("when it was slow over a column the narrower twin does not have", () => {
    /** @scenario "A slow read of a column the narrower view lacks is not pointed at that view" */
    it("does not suggest span_metrics for spans.ServiceName", () => {
      const note = slowQueryNote({
        sql:
          "SELECT ServiceName, count() AS n FROM spans " +
          "WHERE StartTime >= {dashboard_context_period_start:DateTime} GROUP BY ServiceName",
        statistics: { ...QUICK, elapsedMs: 6_000 },
      });
      const tips = note?.meta?.tips as string[];
      expect(tips.some((tip) => tip.includes("span_metrics"))).toBe(false);
    });

    it("does not suggest trace_metrics for traces.TotalPromptTokenCount", () => {
      const note = slowQueryNote({
        sql:
          "SELECT sum(TotalPromptTokenCount) AS tokens FROM traces " +
          "WHERE OccurredAt >= {dashboard_context_period_start:DateTime}",
        statistics: { ...QUICK, elapsedMs: 6_000 },
      });
      const tips = note?.meta?.tips as string[];
      expect(tips.some((tip) => tip.includes("trace_metrics"))).toBe(false);
    });
  });

  describe("when it was slow over every column of spans", () => {
    const SLOW = { ...QUICK, elapsedMs: 6_000 };
    const RANGE = "WHERE StartTime >= {dashboard_context_period_start:DateTime}";

    /** @scenario "A slow read of every column of a view is not pointed at its narrower twin" */
    it.each([
      ["an unqualified star", `SELECT * FROM spans ${RANGE} LIMIT 10`],
      ["a qualified star", `SELECT s.* FROM spans AS s ${RANGE} LIMIT 10`],
      ["a COLUMNS matcher", `SELECT COLUMNS('Span') FROM spans ${RANGE} LIMIT 10`],
      [
        "a COLUMNS list of strings",
        `SELECT COLUMNS('SpanName', 'ServiceName') FROM spans ${RANGE} LIMIT 10`,
      ],
    ])("does not suggest span_metrics for %s", (_shape, sql) => {
      const tips = slowQueryNote({ sql, statistics: SLOW })?.meta?.tips as string[];
      expect(tips.some((tip) => tip.includes("span_metrics"))).toBe(false);
    });

    it("names the attribute maps an unqualified star reads as the heavy part", () => {
      const note = slowQueryNote({
        sql: `SELECT * FROM spans ${RANGE} LIMIT 10`,
        statistics: SLOW,
      });
      expect(note?.meta?.heavyColumns).toContainEqual({ view: "spans", column: "SpanAttributes" });
      expect(note?.message).toContain("The likely heavy part: it reads spans.");
    });

    it("still suggests span_metrics for a bare count(*), which reads no column", () => {
      const note = slowQueryNote({
        sql: `SELECT SpanName, count(*) AS n FROM spans ${RANGE} GROUP BY SpanName`,
        statistics: SLOW,
      });
      expect(note?.meta?.tips).toContainEqual(
        expect.stringContaining("Read span_metrics instead of spans"),
      );
    });

    it("keeps the twin tip for the view a qualified star does not cover", () => {
      const note = slowQueryNote({
        sql:
          "SELECT t.*, s.SpanName FROM traces AS t JOIN spans AS s ON s.TraceId = t.TraceId " +
          "WHERE t.OccurredAt >= {dashboard_context_period_start:DateTime} " +
          "AND s.StartTime >= {dashboard_context_period_start:DateTime} LIMIT 10",
        statistics: SLOW,
      });
      const tips = note?.meta?.tips as string[];
      expect(tips.some((tip) => tip.includes("trace_metrics"))).toBe(false);
      expect(tips).toContainEqual(expect.stringContaining("Read span_metrics instead of spans"));
    });
  });

  describe("when it was quick but read over a third of the byte ceiling", () => {
    /** @scenario "A quick query that read over a third of a ceiling still gets the SLOW_QUERY note" */
    it("answers with the note", () => {
      const note = slowQueryNote({
        sql: SPAN_NAMES_OVER_SPANS,
        statistics: { ...QUICK, bytesRead: DEFAULT_LWQL_RESOURCE_LIMITS.maxBytesToRead / 2 },
      });
      expect(note).toBeDefined();
    });
  });

  describe("when it was quick and read little", () => {
    /** @scenario "A quick, light query gets no SLOW_QUERY note" */
    it("answers without the note", () => {
      expect(slowQueryNote({ sql: CAPTURED_INPUT_OVER_SPANS, statistics: QUICK })).toBeUndefined();
    });

    it("answers without the note when the statement did not run", () => {
      expect(slowQueryNote({ sql: CAPTURED_INPUT_OVER_SPANS })).toBeUndefined();
    });
  });

  describe("when it was slow with no time range", () => {
    it("names the unbounded view and asks for a range on its time column", () => {
      const note = slowQueryNote({
        sql: "SELECT Model AS model, sum(CostSum) AS cost FROM model_usage_by_minute GROUP BY model",
        statistics: { ...QUICK, elapsedMs: 8_000 },
      });
      expect(note?.message).toContain("it reads model_usage_by_minute with no time range");
      expect(note?.meta?.tips).toContain(
        "Add a range on model_usage_by_minute.BucketStart, so the read covers a window, not the whole history",
      );
    });
  });

  describe("when it was slow over a view no filter makes cheaper", () => {
    /** @scenario "A slow read of a view no filter makes cheaper is not told to add a time range" */
    it("says to read fewer columns, and asks for no time range or filter", () => {
      const diagnostics = diagnoseRun({
        sql: "SELECT max(length(ConfigData)) AS longest FROM prompt_versions",
        statistics: { ...QUICK, elapsedMs: 8_000 },
      });
      const note = diagnostics.find(({ code }) => code === "SLOW_QUERY");

      expect(diagnostics.map(({ code }) => code)).not.toContain("UNBOUNDED_TIME_RANGE");
      expect(note?.meta?.tips).toEqual([
        "A time range or a filter on prompt_versions does not make this read shorter: " +
          "read fewer columns, and leave out ConfigData if you can",
      ]);
    });
  });

  describe("when it was slow over traces joined with a view no filter makes cheaper", () => {
    const JOINED =
      "SELECT count() AS n FROM traces AS t INNER JOIN prompts AS p ON p.PromptId = t.TraceId";
    const PROMPTS_TIP =
      "A time range or a filter on prompts does not make this read shorter: " +
      "choose only the columns you need";
    const FILTER_TIP =
      "Add filters that narrow the rows early, such as a model, a span type or a user";

    /** @scenario "A slow read of both kinds of view keeps the ClickHouse steps first" */
    it.each([
      [
        "a shorter time range on a bounded traces read",
        `${JOINED} WHERE t.OccurredAt >= {dashboard_context_period_start:DateTime}`,
        "Pick a shorter time range",
      ],
      [
        "a range on an unbounded traces read",
        JOINED,
        "Add a range on traces.OccurredAt, so the read covers a window, not the whole history",
      ],
    ])("keeps %s and the filter, before the prompts step", (_case, sql, rangeTip) => {
      const note = slowQueryNote({ sql, statistics: { ...QUICK, elapsedMs: 8_000 } });
      const tips = note?.meta?.tips as string[];

      expect(tips.slice(-3)).toEqual([rangeTip, FILTER_TIP, PROMPTS_TIP]);
    });
  });

  describe("when it was slow over traces bounded only through a function", () => {
    const diagnostics = diagnoseRun({
      sql:
        "SELECT count() AS n FROM traces " +
        "WHERE toDate(OccurredAt) >= toDate({dashboard_context_period_start:DateTime})",
      statistics: { ...QUICK, elapsedMs: 8_000 },
    });
    const note = diagnostics.find((diagnostic) => diagnostic.code === "SLOW_QUERY");

    /** @scenario "A slow read bounded only through a function asks for a range, as UNBOUNDED_TIME_RANGE does" */
    it("gets the unbounded note and a fix asking for a range on the time column", () => {
      expect(diagnostics.find(({ code }) => code === "UNBOUNDED_TIME_RANGE")?.meta).toEqual({
        view: "traces",
        timeColumn: "OccurredAt",
      });
      expect(note?.message).toContain("it reads traces with no time range its scan can use");
      expect(note?.meta?.tips).toContain(
        "Add a range on traces.OccurredAt, so the read covers a window, not the whole history",
      );
      expect(note?.meta?.tips).not.toContain("Pick a shorter time range");
    });
  });
});
