/**
 * @vitest-environment node
 * Every catalog view floors a bounded read or its entry says why not, and each clause of the rule
 * names itself when a view breaks it.
 * @see specs/lwql/dedup-floor.feature
 */
import { describe, expect, it } from "vitest";

import type { LangWatchQLViewDefinition } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { historyBoundOf, LWQL_POSTGRES_HISTORY_EXEMPTION } from "../lwql-history-bound.rules.ts";
import { LWQL_VIEW_CATALOG, pickLwqlViewByName } from "../lwql-view-catalog.rules.ts";
import type {
  LangWatchQLHistoryBoundClause,
  LangWatchQLHistoryExemption,
} from "../lwql-view-dedup-shape.rules.ts";

const viewNamed = (name: string): LangWatchQLViewDefinition => {
  const view = pickLwqlViewByName(name);
  if (view === undefined) throw new Error(`no catalog view "${name}"`);
  return view;
};

/** The ClickHouse views whose own entry carries an exemption matching `matches`, sorted. */
const exemptNames = (matches: (exemption: LangWatchQLHistoryExemption) => boolean) =>
  LWQL_VIEW_CATALOG.filter((view) => {
    const exemption = view.dedup.historyExemption;
    return view.postgres === undefined && exemption !== undefined && matches(exemption);
  })
    .map(({ name }) => name)
    .toSorted();

describe("given every catalog view", () => {
  /** @scenario "Every deduplicated view floors a bounded read or says why it cannot" */
  it("breaks no clause of the history-bound rule", () => {
    const broken = LWQL_VIEW_CATALOG.flatMap((view) =>
      historyBoundOf(view).broken.map((clause) => `${view.name}: ${clause}`),
    );

    expect(broken).toEqual([]);
  });

  /** @scenario "Every deduplicated view floors a bounded read or says why it cannot" */
  it("owes rows read on exactly the keyed floors and three named others", () => {
    // Floored but not keyed: restatements' Day prunes no granule of a table ordered by key, the
    // tool results' twin joins every body of its traces, however early, and the session events'
    // join reads a declarations copy whose every granule holds a session of the window.
    const named = ["coding_session_events", "coding_tool_results", "governance_cost_restatements"];
    const keyed = LWQL_VIEW_CATALOG.filter((view) => view.dedup.floorKind === "keyed")
      .map(({ name }) => name)
      .toSorted();
    const owing = exemptNames(
      (exemption) => exemption.kind === "debt" && exemption.waives !== "all",
    );

    expect(owing).toEqual([...keyed, ...named].toSorted());
    expect(owing).toEqual([
      "billing_events",
      "coding_session_events",
      "coding_sessions",
      "coding_tool_results",
      "coding_trace_sessions",
      "dspy_optimizer_steps",
      "evaluations",
      "experiment_run_results",
      "gateway_request_spend",
      "governance_cost_restatements",
      "governance_security_events",
      "langy_conversation_messages",
      "legacy_log_records",
      "legacy_metric_records",
      "log_ingestion_usage",
      "metric_ingestion_usage",
      "simulations",
      "test_suite_runs",
      "trace_platform_labels",
      "traces",
    ]);
  });

  /** @scenario "Every deduplicated view floors a bounded read or says why it cannot" */
  it("lets only the coding tool results' and session events' memory grow with history", () => {
    const growing = exemptNames(
      (exemption) => exemption.kind === "debt" && exemption.waives === "rowsReadAndMemory",
    );

    expect(growing).toEqual(["coding_session_events", "coding_tool_results"]);
  });

  /** @scenario "Every deduplicated view floors a bounded read or says why it cannot" */
  it("calls bounded only the FINAL read of judgments and the aggregating rollups", () => {
    expect(exemptNames((exemption) => exemption.kind === "bounded")).toEqual([
      "evaluation_metrics_by_minute",
      "gateway_budget_totals",
      "judgments",
      "model_usage_by_minute",
      "trace_metrics_by_minute",
    ]);
  });

  /** @scenario "Every deduplicated view floors a bounded read or says why it cannot" */
  it("lists by name every view still read over its whole history", () => {
    const wholeHistory = exemptNames(
      (exemption) => exemption.kind === "debt" && exemption.waives === "all",
    );

    expect(wholeHistory).toEqual(["legacy_event_log"]);
    expect(wholeHistory).toHaveLength(1);
  });
});

describe("given the PostgreSQL-resident views", () => {
  const postgres = LWQL_VIEW_CATALOG.filter((view) => view.postgres !== undefined);

  /** @scenario "The PostgreSQL views share one class exemption, their count pinned" */
  it("pins their count, so a new one is a deliberate change", () => {
    expect(postgres).toHaveLength(89);
  });

  /** @scenario "The PostgreSQL views share one class exemption, their count pinned" */
  it("gives each the one class exemption", () => {
    const others = postgres.filter(
      (view) => historyBoundOf(view).exemption !== LWQL_POSTGRES_HISTORY_EXEMPTION,
    );

    expect(others.map(({ name }) => name)).toEqual([]);
  });
});

describe("given a view that breaks one clause of the rule", () => {
  // trace_metrics passes: a stable floor on OccurredAt, a DateTime64 time column and no join.
  const base = viewNamed("trace_metrics");
  const withDedup = (dedup: Partial<LangWatchQLViewDefinition["dedup"]>) => ({
    ...base,
    dedup: { ...base.dedup, ...dedup },
  });
  const join = { table: "joined", alias: "j", on: "TRUE", sourceColumns: [] };

  /** @scenario "Each clause of the history-bound rule names itself when broken" */
  it("breaks none as the catalog holds it", () => {
    expect(historyBoundOf(base).broken).toEqual([]);
  });

  /** @scenario "Each clause of the history-bound rule names itself when broken" */
  it.each<[LangWatchQLHistoryBoundClause, string, LangWatchQLViewDefinition]>([
    ["floor-or-exemption", "no floor and no exemption", withDedup({ floorColumn: undefined })],
    ["keyed-floor-debt", "a keyed floor and no debt", withDedup({ floorKind: "keyed" })],
    ["join-select", "a join with no select", { ...base, join }],
    [
      "join-select",
      "a join whose select ignores the floor",
      {
        ...base,
        join: { ...join, select: ({ table }: { table: string }) => `SELECT * FROM ${table}` },
      },
    ],
    ["time-column", "no time column and no exemption", { ...base, timeColumn: undefined }],
    ["time-column-type", "a String time column", { ...base, timeColumn: "TraceId" }],
    [
      "debt-issue",
      "a debt with no issue",
      withDedup({
        historyExemption: { kind: "debt", reason: "r", issue: " ", waives: "rowsRead" },
      }),
    ],
    [
      "exemption-reason",
      "an exemption with no reason",
      withDedup({ historyExemption: { kind: "bounded", reason: "" } }),
    ],
    [
      "excuse-reason",
      "an excuse with no reason",
      withDedup({
        historyExemption: {
          kind: "debt",
          reason: "r",
          issue: "#1",
          waives: "rowsRead",
          excuses: [{ clause: "join-select", reason: "" }],
        },
      }),
    ],
  ])("names %s for %s", (clause, _shape, view) => {
    expect(historyBoundOf(view).broken).toEqual([clause]);
  });

  /** @scenario "Each clause of the history-bound rule names itself when broken" */
  it("lets a debt off only the clauses its excuses name", () => {
    const debt = (excuses: { clause: LangWatchQLHistoryBoundClause; reason: string }[]) => ({
      ...withDedup({
        historyExemption: { kind: "debt", reason: "r", issue: "#1", waives: "all", excuses },
      }),
      join,
      timeColumn: "TraceId",
    });

    expect(historyBoundOf(debt([])).broken).toEqual(["join-select", "time-column-type"]);
    expect(
      historyBoundOf(debt([{ clause: "join-select", reason: "no select yet" }])).broken,
    ).toEqual(["time-column-type"]);
    expect(historyBoundOf(debt([{ clause: "join-select", reason: " " }])).broken).toEqual([
      "join-select",
      "time-column-type",
      "excuse-reason",
    ]);
  });
});
