import type { AnalyticsSeries } from "@langwatch/analytics-contract";
/**
 * Tests for ClickHouse analytics column pruning: queries select only the
 * columns they need, avoiding wide reads like ComputedInput/ComputedOutput.
 * @see specs/analytics/clickhouse-column-pruning.feature
 */
import { beforeEach, describe, expect, it } from "vitest";

import { buildTimeseriesQuery } from "../clickhouse.aggregation-builder.mapper.ts";
import { fieldMappings, TRACE_IDENTITY_COLUMNS } from "../clickhouse.field-mappings.mapper.ts";
import { resetParamCounter } from "../clickhouse.filter-translator.mapper.ts";

/**
 * Splits a SELECT list into items; parenthesised groups and quoted strings
 * are emptied first (innermost-out) so `split(",")` can't tear a call in
 * half, while emptying — not removing — keeps `AS SpanAttributes` distinct.
 */
function selectListItems(selectList: string): string[] {
  let flattened = selectList.replace(/'[^']*'/g, "''");
  let previous = "";
  while (flattened !== previous) {
    previous = flattened;
    flattened = flattened.replace(/\([^()]*\)/g, "()");
  }
  return flattened.split(",").map((item) => item.trim());
}

describe("column-pruning", () => {
  beforeEach(() => {
    resetParamCounter();
  });

  // The whole-map assertions below are only as trustworthy as the split they
  // rely on, so pin it here rather than inferring it from a passing assertion.
  describe("given a SELECT list is split into items", () => {
    it("keeps a reconstructed map as one item", () => {
      expect(selectListItems("TraceId, map('k', SpanAttributes['k']) AS SpanAttributes")).toEqual([
        "TraceId",
        "map() AS SpanAttributes",
      ]);
    });

    it("keeps it as one item when the key contains parentheses", () => {
      expect(
        selectListItems(
          "TraceId, map('tool(args)', SpanAttributes['tool(args)']) AS SpanAttributes",
        ),
      ).toEqual(["TraceId", "map() AS SpanAttributes"]);
    });

    it("still surfaces a whole-map projection in any position", () => {
      expect(selectListItems("SpanAttributes, TraceId, DurationMs")).toContain("SpanAttributes");
    });
  });

  const baseInput = {
    projectId: "test-project",
    startDate: new Date("2024-01-01T00:00:00Z"),
    endDate: new Date("2024-01-02T00:00:00Z"),
    previousPeriodStartDate: new Date("2023-12-31T00:00:00Z"),
    timeScale: 60,
  };

  describe("when pruning columns in the trace dedup subquery", () => {
    describe("when requesting trace_count metric", () => {
      /** @scenario Trace dedup subquery selects only columns required by the query */
      it("does not use SELECT * in the dedup subquery", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "metadata.trace_id" as AnalyticsSeries["metric"],
              aggregation: "cardinality" as const,
            },
          ],
        });

        // The dedup subquery should not contain SELECT *
        expect(result.sql).not.toMatch(/SELECT\s+\*\s+FROM\s+trace_summaries/);
      });

      it("selects identity columns needed for deduplication", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "metadata.trace_id" as AnalyticsSeries["metric"],
              aggregation: "cardinality" as const,
            },
          ],
        });

        // Identity columns must always be present
        expect(result.sql).toContain("TenantId");
        expect(result.sql).toContain("TraceId");
        expect(result.sql).toContain("OccurredAt");
        expect(result.sql).toContain("UpdatedAt");
      });

      it("does not include wide payload columns like ComputedInput", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "metadata.trace_id" as AnalyticsSeries["metric"],
              aggregation: "cardinality" as const,
            },
          ],
        });

        // Wide columns should never appear in analytics queries
        expect(result.sql).not.toContain("ComputedInput");
        expect(result.sql).not.toContain("ComputedOutput");
      });
    });

    describe("when requesting total_cost grouped by metadata.user_id", () => {
      /** @scenario Dedup subquery includes groupBy columns when grouping is active */
      it("includes the column mapped to metadata.user_id", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "performance.total_cost" as AnalyticsSeries["metric"],
              aggregation: "sum" as const,
            },
          ],
          groupBy: "metadata.user_id",
        });

        // The Attributes map column must be present for user_id access
        expect(result.sql).toContain("Attributes");
      });

      it("includes the column mapped to total_cost", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "performance.total_cost" as AnalyticsSeries["metric"],
              aggregation: "sum" as const,
            },
          ],
          groupBy: "metadata.user_id",
        });

        expect(result.sql).toContain("TotalCost");
      });
    });

    describe("when requesting trace_count filtered by metadata.labels", () => {
      /** @scenario Dedup subquery includes filter columns when filters are active */
      it("includes the column mapped to metadata.labels", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "metadata.trace_id" as AnalyticsSeries["metric"],
              aggregation: "cardinality" as const,
            },
          ],
          filters: {
            "metadata.labels": { "langwatch.labels": ["label-1"] },
          },
        });

        expect(result.sql).toContain("Attributes");
      });
    });
  });

  describe("when pruning unused columns from a metric query", () => {
    describe("when a summary query references only a subset of trace columns", () => {
      // Mirrors the metadata-cardinality + cost summary shape that exceeded the
      // per-query memory limit in prod: it reads only TraceId, two Attributes
      // map keys and TotalCost, so the wide unused columns must not be scanned.
      const summary = () =>
        buildTimeseriesQuery({
          ...baseInput,
          timeScale: "full" as const,
          series: [
            {
              metric: "metadata.trace_id" as AnalyticsSeries["metric"],
              aggregation: "cardinality" as const,
            },
            {
              metric: "metadata.user_id" as AnalyticsSeries["metric"],
              aggregation: "cardinality" as const,
            },
            {
              metric: "performance.total_cost" as AnalyticsSeries["metric"],
              aggregation: "sum" as const,
            },
          ],
        });

      it("keeps the columns the query reads", () => {
        const { sql } = summary();
        expect(sql).toContain("TotalCost");
        expect(sql).toContain("Attributes");
      });

      it("drops wide and unused columns the query never references", () => {
        const { sql } = summary();
        for (const column of [
          "NonBilledCost",
          "Models",
          "ErrorMessage",
          "AnnotationIds",
          "TokensPerSecond",
          "TimeToFirstTokenMs",
        ]) {
          expect(sql, `expected ${column} to be pruned`).not.toContain(column);
        }
      });
    });

    describe("when an evaluation score chart is filtered by a metadata value", () => {
      const scoreChart = () =>
        buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "evaluations.evaluation_score" as AnalyticsSeries["metric"],
              aggregation: "avg" as const,
              key: "evaluator-1",
            },
          ],
          filters: {
            "traces.origin": ["application"],
            "metadata.value": { env: ["prod"] },
          },
        });

      /** @scenario A metadata value filter reads only the Attributes keys it names */
      it("carries a narrow map of the literal and parameterised keys", () => {
        const { sql } = scoreChart();
        expect(sql).toContain("map('langwatch.origin', Attributes['langwatch.origin'], ");
        for (const suffix of ["canonical", "lw", "bare"]) {
          const param = `{customMeta_0_${suffix}:String}`;
          expect(sql).toContain(`${param}, Attributes[${param}]`);
        }
      });

      it("does not select the whole Attributes map", () => {
        const { sql } = scoreChart();
        expect(sql).not.toMatch(/,\s*Attributes\s+FROM\s+trace_summaries/);
      });

      it("keeps the latest version with argMax, reading trace_summaries once", () => {
        const { sql } = scoreChart();
        expect(sql).toContain("argMax(__latest_row, __version)");
        expect(sql).not.toContain("sipHash128");
        expect(sql.match(/FROM trace_summaries/g)).toHaveLength(1);
      });
    });

    describe("when a query needs no metadata grouping or filtering", () => {
      /** @scenario A pure numeric metric does not read the wide Attributes map */
      it("does not read the Attributes map", () => {
        const { sql } = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "performance.total_cost" as AnalyticsSeries["metric"],
              aggregation: "sum" as const,
            },
          ],
        });

        expect(sql).toContain("TotalCost");
        expect(sql).not.toContain("Attributes");
      });
    });
  });

  describe("when pruning columns in the evaluation runs subquery", () => {
    describe("when referencing an evaluation metric", () => {
      /** @scenario Evaluation runs subquery selects only needed evaluation columns */
      it("does not use SELECT * in the evaluation_runs subquery", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "evaluations.evaluation_score" as AnalyticsSeries["metric"],
              aggregation: "avg" as const,
            },
          ],
        });

        // The evaluation_runs subquery should use explicit columns
        expect(result.sql).not.toMatch(/SELECT\s+\*\s+FROM\s+evaluation_runs/);
      });

      it("selects columns needed for JOIN key and referenced metric", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "evaluations.evaluation_score" as AnalyticsSeries["metric"],
              aggregation: "avg" as const,
            },
          ],
        });

        // Must have join key columns and the Score column
        expect(result.sql).toContain("TenantId");
        expect(result.sql).toContain("TraceId");
        expect(result.sql).toContain("Score");
      });
    });

    describe("when grouping by evaluations.evaluation_passed", () => {
      /** @scenario Evaluation runs subquery adapts columns to groupBy field */
      it("includes the Passed column", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "metadata.trace_id" as AnalyticsSeries["metric"],
              aggregation: "cardinality" as const,
            },
          ],
          groupBy: "evaluations.evaluation_passed",
          groupByKey: "test-evaluator",
        });

        expect(result.sql).toContain("Passed");
      });
    });
  });

  describe("when pruning columns in the stored spans JOIN", () => {
    describe("when grouping by metadata.span_type", () => {
      /** @scenario Stored spans JOIN selects only needed span columns */
      it("does not include wide span columns like Input and Output", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "metadata.trace_id" as AnalyticsSeries["metric"],
              aggregation: "cardinality" as const,
            },
          ],
          groupBy: "metadata.span_type",
        });

        expect(result.sql).not.toContain("ss.Input");
        expect(result.sql).not.toContain("ss.Output");
      });

      /** @scenario Stored spans JOIN materializes only the referenced SpanAttributes key */
      it("projects a narrow SpanAttributes map instead of the whole column", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "metadata.trace_id" as AnalyticsSeries["metric"],
              aggregation: "cardinality" as const,
            },
          ],
          groupBy: "metadata.span_type",
        });

        // The JOIN subquery reconstructs a map of only the referenced key so the
        // wide SpanAttributes values never reach the join buffer.
        expect(result.sql).toContain(
          "map('langwatch.span.type', SpanAttributes['langwatch.span.type']) AS JoinedSpanAttributes",
        );
        // The bare whole-map column is never selected into the subquery, in
        // any position. Checked against the extracted SELECT list rather than
        // the raw SQL, so a mid-list `SpanAttributes,` cannot slip through the
        // way an end-of-list-only pattern would.
        const storedSpansSelect = /SELECT\s+(?<list>[\s\S]*?)\s+FROM stored_spans/.exec(result.sql)
          ?.groups?.list;
        expect(storedSpansSelect).toBeDefined();
        const selectedItems = selectListItems(storedSpansSelect!);
        expect(selectedItems).not.toContain("SpanAttributes");
        // Outer accesses still resolve against the reconstructed map.
        expect(result.sql).toContain("ss.JoinedSpanAttributes['langwatch.span.type']");
      });
    });

    describe("when grouping by events.event_type", () => {
      /** @scenario Stored spans JOIN adapts columns to event-based grouping */
      it("includes the Events.Name column", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "metadata.trace_id" as AnalyticsSeries["metric"],
              aggregation: "cardinality" as const,
            },
          ],
          groupBy: "events.event_type",
        });

        expect(result.sql).toContain("Events.Name");
      });
    });

    describe("when requesting performance.tokens_per_second", () => {
      /** @scenario Tokens per second metric reads the pre-aggregated trace column */
      it("reads the pre-aggregated TokensPerSecond column", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "performance.tokens_per_second" as AnalyticsSeries["metric"],
              aggregation: "avg" as const,
            },
          ],
        });

        // The metric resolves from the pre-aggregated ts.TokensPerSecond column
        // (metric-translator), so that column must survive the dedup pruning.
        expect(result.sql).toContain("TokensPerSecond");
      });
    });
  });

  describe("when pruning columns for sentiment metrics", () => {
    describe("when requesting sentiment.thumbs_up_down", () => {
      it("does not include wide span columns like Input and Output", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "sentiment.thumbs_up_down" as AnalyticsSeries["metric"],
              aggregation: "sum" as const,
            },
          ],
        });

        expect(result.sql).not.toContain("ss.Input");
        expect(result.sql).not.toContain("ss.Output");
      });

      it("references Events.Name for thumbs up/down detection", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "sentiment.thumbs_up_down" as AnalyticsSeries["metric"],
              aggregation: "sum" as const,
            },
          ],
        });

        expect(result.sql).toContain("Events.Name");
      });
    });
  });

  describe("when pruning columns for threads metrics", () => {
    describe("when requesting threads.average_duration_per_thread", () => {
      it("does not use SELECT * in the trace_summaries subquery", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "threads.average_duration_per_thread" as AnalyticsSeries["metric"],
              aggregation: "avg" as const,
            },
          ],
        });

        expect(result.sql).not.toMatch(/SELECT\s+\*\s+FROM\s+trace_summaries/);
      });

      it("accesses Attributes only via key extraction for conversation id", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "threads.average_duration_per_thread" as AnalyticsSeries["metric"],
              aggregation: "avg" as const,
            },
          ],
        });

        expect(result.sql).toContain("Attributes['gen_ai.conversation.id']");
      });
    });
  });

  describe("when checking query correctness after pruning", () => {
    describe("when building a timeseries query for trace_count", () => {
      /** @scenario Pruned query generates syntactically valid SQL */
      /** @scenario Pruned query resolves all column references from pruned sources */
      it("generates syntactically valid SQL", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "metadata.trace_id" as AnalyticsSeries["metric"],
              aggregation: "cardinality" as const,
            },
          ],
        });

        // Basic SQL structure checks
        expect(result.sql).toContain("SELECT");
        expect(result.sql).toContain("FROM");
        expect(result.sql).toContain("WHERE");
        expect(result.sql).toContain("GROUP BY");
        // Should not have stray commas or empty column lists
        expect(result.sql).not.toMatch(/SELECT\s*,/);
        expect(result.sql).not.toMatch(/,\s*FROM/);
      });
    });

    describe("when building a CTE query for arrayJoin grouping", () => {
      /** @scenario Pruned CTE query for arrayJoin grouping preserves metric accuracy */
      it("selects only needed columns in the CTE inner query", () => {
        const result = buildTimeseriesQuery({
          ...baseInput,
          series: [
            {
              metric: "metadata.trace_id" as AnalyticsSeries["metric"],
              aggregation: "cardinality" as const,
            },
          ],
          groupBy: "metadata.labels",
        });

        // CTE should have identity columns plus metric/group columns
        expect(result.sql).toContain("TraceId");
        expect(result.sql).toContain("period");
        expect(result.sql).toContain("group_key");
        // Should not have SELECT *
        expect(result.sql).not.toMatch(/SELECT\s+\*\s+FROM\s+trace_summaries/);
      });
    });
  });

  describe("when guarding fieldMappings column coverage", () => {
    it("ensures all trace_summaries field mappings reference columns in the identity set or known metric/groupBy columns", () => {
      const traceSummaryMappings = Object.entries(fieldMappings).filter(
        ([, mapping]) => mapping.table === "trace_summaries",
      );

      // Every column referenced by a trace_summaries field mapping must be
      // a column that analytics queries know about. This catches the case where
      // someone adds a new metric but forgets to add its column to the
      // pruned column list.
      const knownColumns = new Set([
        // Identity columns (always included)
        ...TRACE_IDENTITY_COLUMNS,
        // All columns referenced by trace_summaries mappings should be known
        "TenantId",
        "TraceId",
        "OccurredAt",
        "UpdatedAt",
        "CreatedAt",
        "TotalCost",
        "TotalDurationMs",
        "TimeToFirstTokenMs",
        "TotalPromptTokenCount",
        "TotalCompletionTokenCount",
        "TokensPerSecond",
        "ContainsErrorStatus",
        "ErrorMessage",
        "TraceName",
        "TopicId",
        "SubTopicId",
        "AnnotationIds",
        "Models",
        // Map column (used via Attributes['key'])
        "Attributes",
      ]);

      for (const [fieldName, mapping] of traceSummaryMappings) {
        // Extract the base column name (before any Map access)
        const baseColumn = mapping.column.split("[")[0]!;
        expect(
          knownColumns.has(baseColumn),
          `Field "${fieldName}" references column "${baseColumn}" which is not in the known analytics columns set. ` +
            `If you added a new metric, add its column to TRACE_IDENTITY_COLUMNS or the known columns in this test.`,
        ).toBe(true);
      }
    });

    it("ensures all stored_spans field mappings reference known span columns", () => {
      const spanMappings = Object.entries(fieldMappings).filter(
        ([, mapping]) => mapping.table === "stored_spans",
      );

      const knownSpanColumns = new Set([
        "TenantId",
        "TraceId",
        "SpanId",
        "SpanAttributes",
        "StartTime",
        "EndTime",
        "DurationMs",
        "Events.Name",
        "Events.Timestamp",
        "Events.Attributes",
        "StatusCode",
      ]);

      for (const [fieldName, mapping] of spanMappings) {
        const baseColumn = mapping.column.split("[")[0]!;
        // Handle quoted column names like "Events.Name"
        const cleanColumn = baseColumn.replace(/"/g, "");
        expect(
          knownSpanColumns.has(cleanColumn),
          `Field "${fieldName}" references span column "${cleanColumn}" which is not in the known span columns set.`,
        ).toBe(true);
      }
    });

    it("ensures all evaluation_runs field mappings reference known evaluation columns", () => {
      const evalMappings = Object.entries(fieldMappings).filter(
        ([, mapping]) => mapping.table === "evaluation_runs",
      );

      const knownEvalColumns = new Set([
        "TenantId",
        "TraceId",
        "EvaluationId",
        "EvaluatorId",
        "EvaluatorName",
        "EvaluatorType",
        "Score",
        "Passed",
        "Label",
        "Status",
        "IsGuardrail",
        "UpdatedAt",
      ]);

      for (const [fieldName, mapping] of evalMappings) {
        expect(
          knownEvalColumns.has(mapping.column),
          `Field "${fieldName}" references evaluation column "${mapping.column}" which is not in the known evaluation columns set.`,
        ).toBe(true);
      }
    });
  });
});
