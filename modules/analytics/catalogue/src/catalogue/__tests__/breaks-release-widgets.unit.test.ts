/**
 * The "Where my agent breaks" and "Release check" widgets read what their prototype
 * cards show: checked on the stored code and the LangWatchQL each one runs.
 */

import { describe, expect, it } from "vitest";

import { TABLE_ROWS } from "../../templates/model/template-widget.ts";
import { NUMBERS } from "../../templates/model/widget-code-parts.ts";
import { CATALOGUE_WIDGET_BUILDS } from "../index.ts";
import { REPEAT_COST_LABEL, REPEAT_SHARE } from "../widgets/breaks-widgets-code.ts";

function buildOf(id: string) {
  const build = CATALOGUE_WIDGET_BUILDS[id];
  if (!build) throw new Error(`no build for ${id}`);
  return { code: build.code.tsx, sql: build.queries };
}

/** A query's SQL with its whitespace collapsed, so a match does not depend on line breaks. */
function flatSqlOf({ id, query }: { id: string; query: string }): string {
  const sql = buildOf(id).sql[query];
  if (sql === undefined) throw new Error(`no ${query} SQL for ${id}`);
  return sql.replace(/\s+/g, " ");
}

describe("given the Where my agent breaks widgets", () => {
  /** @scenario "AC60 Where my agent breaks: errors per day are split by what failed first, with changes marked" */
  it("splits errored traces by type or first failing step, with the rate and changes", () => {
    const { code, sql } = buildOf("up-errors");
    expect(sql.types).toContain("StatusCode = 2");
    expect(sql.types).toContain("coalesce(nullIf(ErrorType, ''), SpanName)");
    expect(sql.types).not.toContain("SpanAttributes");
    expect(sql.types).toContain("argMin(");
    expect(sql.rate).toContain("countIf(HasError) / count()");
    expect(sql.changes).toContain("FROM prompt_versions");
    expect(sql.changes).toContain("arrayJoin(Models) AS ChangedModel");
    expect(sql.changes).not.toContain("model_usage_by_minute");
    expect(code).toContain("<ReferenceLine");
    expect(code).toContain('stackId="bars"');
  });

  /** @scenario "AC61 Where my agent breaks: failing steps show the failures that reached the user" */
  it("counts a failure as recovered when the span above it did not fail", () => {
    const { code, sql } = buildOf("up-where-fails");
    // Only failed calls look their parent up, so the joined side never holds every span.
    expect(sql.main).toContain(
      "AND StatusCode = 2\n  ) AS c ON c.TraceId = p.TraceId AND c.parent = p.SpanId",
    );
    expect(sql.main).toContain("AND p.StatusCode != 2");
    expect(sql.main).toContain("count() AS recovered");
    expect(sql.main).toContain("ORDER BY failures - recovered DESC");
    expect(sql.main).not.toContain("'tool'");
    expect(code).toContain("reached the user");
  });

  /** @scenario "AC61d Where my agent breaks: a step's name is readable on a phone" */
  it("wraps a step's whole name and says what the user saw only in the last column", () => {
    const { code } = buildOf("up-where-fails");
    const row = code.slice(code.indexOf("function FailureRows"), code.indexOf("FailureLegend"));
    const name = row.split("\n").find((line) => line.includes('"{row.step}"'));
    expect(name).toContain('overflowWrap: "anywhere"');
    expect(name).toContain("minWidth: 96");
    expect(row).not.toContain("ellipsis");
    expect(row).not.toContain("times the user saw it");
    expect(row).not.toContain("<style>");
    expect(code).toMatch(/User saw it\s*<\/div>\s*<FailureRows/);
    // The count is the last thing on the row's line, before the bar under it.
    expect(row).toMatch(/\{count\(row\.failures - row\.recovered\)\}\s*<\/span>\s*<\/div>\s*<div/);
  });

  /** @scenario "AC61b Where my agent breaks: a top-level span with nothing below it is a step" */
  it("counts a top-level span with no children as a step whose failure reached the user", () => {
    const { sql } = buildOf("up-where-fails");
    expect(sql.main).toContain("UNION ALL");
    // A top-level span with no child is found by grouping each span with its children under
    // one hash, then keeping the groups that hold a top-level span and nothing below it.
    expect(sql.main).toContain("GROUP BY sipHash128(TraceId, ifNull(ParentSpanId, SpanId))");
    expect(sql.main).toContain("HAVING top_level > 0 AND countIf(ParentSpanId IS NOT NULL) = 0");
    expect(sql.main).toContain("sum(failed) AS failures, 0 AS recovered");
    expect(buildOf("tools-error-rate").sql.main).toContain(
      "AND SpanType = 'tool'\n    AND ifNull(ParentSpanId, '') != ''",
    );
  });

  /** @scenario "AC61c Board cards: a list card is as tall as its longest list" */
  it("sizes the list cards as tables and caps their lists to fit", () => {
    for (const id of ["up-where-fails", "ship-verdict", "ship-flaky"]) {
      expect(CATALOGUE_WIDGET_BUILDS[id]?.rows, id).toBe(TABLE_ROWS);
    }
    expect(buildOf("up-where-fails").sql.main).toMatch(/LIMIT 3$/);
    expect(buildOf("ship-verdict").code).toContain(".slice(0, 4)");
    expect(buildOf("ship-flaky").code).toContain("rows.slice(0, 5)");
  });

  /** @scenario "AC62 Where my agent breaks: loops and retries are read from repeated spans" */
  it("finds loops by tool and input, retries by a later sibling after a failure", () => {
    const { code, sql } = buildOf("up-loops");
    expect(sql.daily).toContain("sipHash128(CapturedInput)");
    expect(sql.daily).toContain("GROUP BY TraceId, SpanName, input");
    expect(sql.daily).toContain("HAVING count() >= 3");
    expect(sql.daily).toContain("max(StartTime) > minIf(StartTime, StatusCode = 2)");
    expect(sql.daily).toContain(
      "GROUP BY sipHash128(TraceId, ifNull(ParentSpanId, ''), if(SpanType = 'llm', 'llm', SpanName))",
    );
    expect(sql.totals).toContain("sum(TotalCost) AS cost");
    expect(code).toContain("Cost of the repeats");
    expect(sql.daily).toContain("countIf(unpriced) AS uncosted");
    expect(sql.daily).toContain("countIf(Cost IS NULL AND StatusCode = 2) AS uncosted");
    // Retry groups are looked up by a 64-bit hash; the HAVING drops any a collision lets in.
    expect(sql.daily).toContain(
      "cityHash64(TraceId, ifNull(ParentSpanId, ''), if(SpanType = 'llm'",
    );
    expect(sql.daily).toContain("HAVING countIf(StatusCode = 2) > 0");
    // Main's LIMIT 10000 per kind kept an arbitrary 10000 repeats; every repeat now counts.
    expect(sql.daily).not.toContain("LIMIT 10000");
    // Each trace is counted by a grouping that can spill, never a distinct-count set; the one
    // gather left is the loop calls' (ADR-004 decision 8), not the repeats' (ADR-009).
    const daily = flatSqlOf({ id: "up-loops", query: "daily" });
    const steps = flatSqlOf({ id: "up-loops", query: "steps" });
    for (const query of [daily, steps]) {
      expect(query).not.toMatch(/uniq\w*\(/);
      expect(query.match(/groupArray\w*\(/g)).toEqual(["groupArray("]);
    }
    expect(daily).toContain("sum(uncosted) AS uncosted_spans");
  });

  /** @scenario "AC62a Where my agent breaks: a trace that both loops and retries counts once in the share" */
  it("counts each repeated trace once in the share, by a grouping, not the bars summed", () => {
    const { code } = buildOf("up-loops");
    const repeated = flatSqlOf({ id: "up-loops", query: "repeated" });
    // Rows cannot show how the count is held: a grouping that can spill, never a distinct-count
    // set, the loop calls' one gather, and the traffic never an IN over every trace (ADR-009).
    expect(repeated).not.toMatch(/uniq\w*\(/);
    expect(repeated.match(/groupArray\w*\(/g)).toEqual(["groupArray("]);
    expect(repeated).not.toContain("(TraceId, OccurredAt) IN");
    expect(code).toContain("repeatShare(repeated, totals)");
    expect(code).not.toContain("point.looped + point.retried");
    expect(code).toContain("Your agent did not go in circles in this period.");
  });

  /** @scenario "AC62a Where my agent breaks: a trace that both loops and retries counts once in the share" */
  it("states the repeated traces as a count and a share of the period's requests", () => {
    // oxlint-disable-next-line no-implied-eval
    const repeatShare = new Function(`${NUMBERS}\n${REPEAT_SHARE}\nreturn repeatShare;`)() as (
      repeated: { data: Record<string, unknown>[] },
      totals: { data: Record<string, unknown>[] },
    ) => { label: string; value: string };

    const totals = { data: [{ traces: "160", cost: 2 }] };

    expect(repeatShare({ data: [{ traces: "40" }] }, totals)).toEqual({
      label: "Went in circles or retried: 25.0% of requests",
      value: "40",
    });
    expect(repeatShare({ data: [{ traces: 0 }] }, totals)).toEqual({
      label: "Went in circles or retried: 0.0% of requests",
      value: "0",
    });
  });

  /** @scenario "AC215c Partial cost: the loops card cannot count priced spans" */
  it("names the unpriced repeats when their cost sums to 0", () => {
    const { code } = buildOf("up-loops");
    expect(code).toContain("costText({ sum: repeatCost, priced: true, unpriced })");
    // The stored snippet is what the card runs; evaluating it is the test.
    // oxlint-disable-next-line no-implied-eval
    const costText = new Function(`${NUMBERS}\nreturn costText;`)() as (parts: {
      sum: number;
      priced: boolean;
      unpriced: boolean;
    }) => string;
    const figure = costText({ sum: 0, priced: true, unpriced: true });
    expect(figure).toBe("$0.00, some requests not priced");
    expect(figure).not.toBe("Not priced");
    expect(figure).not.toContain("$0.00+");
  });

  /** @scenario "AC215c Partial cost: the loops card cannot count priced spans" */
  it("drops the share of spend from the repeats' label when there is no spend to divide by", () => {
    expect(buildOf("up-loops").code).toContain("label={repeatCostLabel(repeatCost, spend)}");
    // oxlint-disable-next-line no-implied-eval
    const repeatCostLabel = new Function(
      `${NUMBERS}\n${REPEAT_COST_LABEL}\nreturn repeatCostLabel;`,
    )() as (cost: unknown, spend: unknown) => string;

    expect(repeatCostLabel(0, 0)).toBe("Cost of the repeats");
    expect(repeatCostLabel(1.5, null)).toBe("Cost of the repeats");
    expect(repeatCostLabel(1, 4)).toBe("Cost of the repeats: 25.0% of spend");
  });

  /** @scenario "AC63 Where my agent breaks: tool error rate says how many tool errors the agent recovered" */
  it("reads tool spans only and shows the recovered share and the worst tool", () => {
    const { code, sql } = buildOf("tools-error-rate");
    // The calls below a parent and the failed calls that look their parent up read tool spans
    // only; a lone top-level span counts when it is a tool (step, calls, failures).
    expect(sql.main?.match(/AND SpanType = 'tool'/g)).toHaveLength(5);
    expect(sql.main).toContain("HAVING top_level > 0 AND countIf(ParentSpanId IS NOT NULL) = 0");
    expect(sql.main).not.toContain("SpanAttributes");
    expect(code).toContain("Tool calls that failed: ");
    expect(code).toContain("Agent recovered from ");
    expect(code).toContain('label="Users saw most failures"');
    expect(code).toContain("const seen = (tool) => tool.failures - tool.recovered;");
  });

  /** @scenario "AC64 Where my agent breaks: wrong tool rate reads one named judge" */
  it("reads the Tool choice evaluator and names it on its empty face", () => {
    const { code, sql } = buildOf("tools-wrong-tool");
    expect(sql.trend).toContain("EvaluatorName = 'Tool choice'");
    expect(sql.halves).toContain("EvaluatorName = 'Tool choice'");
    expect(sql.changes).toContain("FROM prompt_versions");
    expect(code).toContain('Add a check named "Tool choice"');
    expect(code).toContain('LW.navigate("onlineEvaluations", {})');
  });
});

describe("given the Release check widgets", () => {
  /** @scenario "AC65 Release check: the newest test run is compared with the runs before it" */
  it("compares the newest batch with the earlier ones beyond each scenario's flake rate", () => {
    const { code, sql } = buildOf("ship-verdict");
    expect(sql.scenarios).toContain("argMax(BatchRunId, StartedAt)");
    expect(sql.scenarios).toContain("countIf(BatchRunId != newest) AS current_runs");
    expect(sql.costs).toContain("median(duration_ms) AS typical_ms");
    expect(sql.costs).toContain("FROM simulation_trace_metrics");
    // A run with no recorded trace has no cost: missing is never $0.
    expect(sql.costs).toContain("if(c.ScenarioRunId = '', NULL, c.cost) AS cost");
    expect(sql.costs).not.toContain("ifNull(c.cost, 0)");
    expect(code).toContain("Math.min(current, 1 - current)");
    expect(code).toContain('"Tests that got worse"');
    expect(code).not.toContain("Hold the newest run");
  });

  /** @scenario "AC66 Release check: flaky tests show each scenario's last ten runs" */
  it("keeps each scenario's last ten runs oldest first and calls flaky by its interval", () => {
    const { code, sql } = buildOf("ship-flaky");
    expect(sql.main).toContain("PARTITION BY ScenarioId ORDER BY StartedAt DESC");
    expect(sql.main).toContain("recency <= 10");
    expect(sql.main).toContain("arraySort(");
    expect(code).toContain("low < 0.9 && high > 0.1");
  });

  /** @scenario "AC67 Release check: the last test runs are compared with a baseline" */
  it("lines up the last five runs of the newest suite against the run before the newest", () => {
    const { code, sql } = buildOf("ship-compare");
    expect(sql.main).toContain("argMax(ScenarioSetId, StartedAt)");
    expect(sql.main).toContain("ORDER BY started_at DESC\nLIMIT 5");
    expect(sql.main).toContain("length(s.MetCriteria)");
    expect(code).toContain("runs[Math.min(1, runs.length - 1)]");
    for (const label of ["Tests passed", "Checks met", "Cost per test", "Typical test time"]) {
      expect(code).toContain(label);
    }
  });

  /** @scenario "AC68 Release check: production is compared before and after the newest change" */
  it("compares the week after the newest change with the same days a week before", () => {
    const { code, sql } = buildOf("ship-rollout");
    expect(sql.traffic).toContain("least(addDays(changed_at, 7)");
    expect(sql.traffic).toContain("subtractDays(after_end, 7) AS before_end");
    expect(sql.checks).toContain("after_even_rate");
    expect(sql.checks).toContain("before_judged * after_passed / after_judged");
    expect(sql.traffic).toContain("AppVersion");
    // evaluation_metrics has its own Model and Version columns: projecting either name in the
    // change subqueries would make the checks query report them missing on every evaluation.
    for (const query of [sql.changes, sql.traffic, sql.checks]) {
      expect(query).not.toMatch(/\b(?:AS |SELECT )(?:Model|Version)\b/);
    }
    expect(code).toContain(
      "No new release, prompt version or model in this period, so nothing to compare.",
    );
  });

  /** @scenario "AC69 Release check: models are compared from experiments that ran them side by side" */
  it("reads experiment runs with two or more targets, named by model", () => {
    const { code, sql } = buildOf("ship-models");
    expect(sql.main).toContain("HAVING uniqExact(TargetId) >= 2");
    expect(sql.main).toContain("JSONExtractString(target, 'model')");
    expect(sql.main).toContain("ORDER BY pass_rate DESC, cost_per_row ASC");
    expect(code).toContain("As good");
  });

  /** @scenario "AC70 Release check: the test set is weighted to the topic mix of real traffic" */
  it("weights each run's topic pass rates by production's topic shares", () => {
    const { code, sql } = buildOf("rag-dataset-versions");
    expect(sql.main).not.toContain("Origin IN");
    expect(sql.main).toContain("weighted_rate");
    expect(code).toContain("With real traffic's topics");
  });

  /** @scenario "AC71 Release check: field accuracy per test run reads two named evaluators" */
  it("averages the Field precision and Field recall scores of the last 12 runs", () => {
    const { code, sql } = buildOf("ext-precision-recall");
    expect(sql.main).toContain("EvaluatorName = 'Field precision'");
    expect(sql.main).toContain("EvaluatorName = 'Field recall'");
    expect(sql.main).toContain("LIMIT 12");
    expect(code).toContain('checks \\"Field precision\\" and \\"Field recall\\"');
  });
});
