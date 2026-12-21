/**
 * Every LangWatchQL statement the product ships passes the required-window rule, so turning
 * `release_lwql_require_time_bound` on refuses no stock widget, example, skill or docs query:
 * for a member who sees everything and for one with gated content (analytics ADR-010).
 * @see specs/lwql/query-errors.feature
 * @vitest-environment node
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { LangWatchQLProtections } from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import {
  hasHistoryFloor,
  timeWindowReads,
} from "../../rules/langwatch-ql-diagnostics-shape.rules.ts";
import { LWQL_EXAMPLES } from "../../rules/langwatch-ql-examples.rules.ts";
import { timeRangeRequiredViolations } from "../../rules/langwatch-ql-time-window-hints.rules.ts";
import { flooredViewName, flooredViewNames } from "../../rules/lwql-dedup-floor.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { EVERY_CATALOGUE_PERMISSION } from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { LangWatchQLCatalogShapesService } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { validateLangWatchQL } from "./lwql-validate.ts";

const catalogShapes = LangWatchQLCatalogShapesService.create();
const database = "analytics";
const REPO_ROOT = fileURLToPath(new URL("../../../../../../", import.meta.url));

const EVERYTHING: LangWatchQLProtections = {
  catalogue: EVERY_CATALOGUE_PERMISSION,
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};
const NO_CONTENT: LangWatchQLProtections = {
  ...EVERYTHING,
  canSeeCapturedInput: false,
  canSeeCapturedOutput: false,
};

type Statement = { label: string; sql: string };

const stockWidgets: readonly Statement[] = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./fixtures/stock-widget-queries.json", import.meta.url)),
    "utf8",
  ),
);

/** Source files only: installed packages and symlinks can loop back into the tree. */
function filesUnder(root: string, keep: (path: string) => boolean): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      const skipped = entry.name.startsWith("_") || entry.name === "node_modules";
      return skipped ? [] : filesUnder(path, keep);
    }
    return entry.isFile() && keep(path) ? [path] : [];
  });
}

/** Each fenced `sql` block, and each inline code span that is a whole SELECT, of a page. */
function statementsOf(path: string): Statement[] {
  const text = readFileSync(path, "utf8");
  const label = path.slice(REPO_ROOT.length);
  const fenced = [...text.matchAll(/```sql\n([\s\S]*?)```/g)].map((match) => match[1] as string);
  const inline = [...text.matchAll(/`(SELECT [^`]+)`/g)].map((match) => match[1] as string);
  return [...fenced, ...inline].map((sql, index) => ({ label: `${label}#${index}`, sql }));
}

const pages: readonly Statement[] = [
  ...filesUnder(join(REPO_ROOT, "skills"), (path) => path.endsWith("SKILL.mdx")),
  ...filesUnder(join(REPO_ROOT, "docs", "features", "langwatchql"), (path) =>
    path.endsWith(".mdx"),
  ),
].flatMap(statementsOf);

/** The views a statement reads with no usable bound, or null when the validator refuses it. */
function unboundedReads(sql: string, protections: LangWatchQLProtections): string[] | null {
  const validation = validateLangWatchQL({
    sql,
    allowedTables: catalogShapes.allowedTables({ database, views: LWQL_VIEW_CATALOG }),
    gatedColumns: catalogShapes.gatedColumns({ protections, views: LWQL_VIEW_CATALOG }),
    // An extraction function reads content: without the caller's permissions it is refused,
    // and a refused statement would pass here unchecked.
    heldPermissions: [...catalogShapes.heldPermissions(protections)],
    defaultDatabase: database,
  });
  if (!validation.ok) return null;
  return timeRangeRequiredViolations({
    reads: timeWindowReads({ validation, database, views: LWQL_VIEW_CATALOG, keyedFloor: true }),
    gatedColumns: catalogShapes.gatedColumns({ protections, views: LWQL_VIEW_CATALOG }),
  }).map(({ view }) => view ?? "?");
}

describe.each([
  ["a member who sees everything", EVERYTHING],
  ["a member with gated content", NO_CONTENT],
] as const)("given %s", (_who, protections) => {
  const refusedBy = (statements: readonly Statement[]) =>
    statements.flatMap(({ label, sql }) => {
      const views = unboundedReads(sql, protections);
      return views && views.length > 0 ? [`${label}: ${views.join(", ")}`] : [];
    });

  /** @scenario "Every statement the product ships passes the required window" */
  it("refuses no stock widget query", () => {
    expect(stockWidgets.length).toBeGreaterThan(100);
    expect(refusedBy(stockWidgets)).toEqual([]);
  });

  /** @scenario "Every statement the product ships passes the required window" */
  it("refuses no published example", () => {
    expect(LWQL_EXAMPLES.length).toBeGreaterThan(5);
    expect(refusedBy(LWQL_EXAMPLES.map(({ title, sql }) => ({ label: title, sql })))).toEqual([]);
  });

  /** @scenario "Every statement the product ships passes the required window" */
  it("refuses no statement a skill or the LangWatchQL docs print", () => {
    const checked = pages.filter(({ sql }) => unboundedReads(sql, EVERYTHING) !== null);
    expect(checked.length).toBeGreaterThan(10);
    expect(refusedBy(pages)).toEqual([]);
  });
});

describe("given the docs' export of a week of conversations", () => {
  /** @scenario "Every statement the product ships passes the required window" */
  it("checks it for a member who may read content, and would refuse it without its bound", () => {
    const [extraction] = pages.filter(({ sql }) => sql.includes("conversation_bounded("));
    if (!extraction) throw new Error("the extraction functions page prints no export statement");
    const unbounded = extraction.sql.replace("OccurredAt >= subtractDays(now(), 7) AND ", "");

    expect(unboundedReads(extraction.sql, EVERYTHING)).toEqual([]);
    expect(unbounded).not.toBe(extraction.sql);
    expect(unboundedReads(unbounded, EVERYTHING)).toEqual(["trace_metrics"]);
  });
});

describe("given the catalogue", () => {
  /** @scenario "A read of a whole-history view with no usable lower bound is refused before it runs" */
  it("requires a window on every view with a floored twin, as the docs list them", () => {
    const required = LWQL_VIEW_CATALOG.filter(hasHistoryFloor)
      .map(({ name }) => name)
      .toSorted();

    expect(required.map(flooredViewName)).toEqual(flooredViewNames(LWQL_VIEW_CATALOG).toSorted());
    expect(required).toEqual([
      "billing_events",
      "coding_session_events",
      "coding_sessions",
      "coding_tool_results",
      "coding_trace_sessions",
      "conversations",
      "dspy_optimizer_steps",
      "evaluation_metrics",
      "evaluations",
      "experiment_items",
      "experiment_run_results",
      "gateway_budget_ledger",
      "gateway_request_spend",
      "governance_cost_restatements",
      "governance_daily_cost_rollup",
      "governance_hourly_kpis",
      "governance_security_events",
      "langy_conversation_messages",
      "langy_usage_events",
      "legacy_log_records",
      "legacy_metric_records",
      "log_ingestion_usage",
      "logs",
      "metric_ingestion_usage",
      "metric_points",
      "metric_rollups",
      "metric_series_definitions",
      "objects",
      "session_metrics",
      "simulation_metric_rollups",
      "simulation_trace_metrics",
      "simulations",
      "spans",
      "test_suite_runs",
      "trace_evaluation_checks",
      "trace_evaluation_metrics",
      "trace_metrics",
      "trace_platform_labels",
      "traces",
    ]);
  });
});
