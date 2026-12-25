/**
 * One widget's state, from what each of its queries answered: the face the frame draws and the
 * notes the card's (i) carries. The rules: features/dashboards/WIDGET_STANDARD.md.
 */

import type { QueryCompleteness, QueryCompletenessState } from "@langwatch/analytics-contract";
import {
  CHART_QUERY_MAX_RETRIES,
  type ChartQueryError,
} from "@langwatch/analytics-contract/chart-frame-protocol";

import { PROJECT_GATE } from "./widget-access.ts";
import { nextMemoryRefusals } from "./widget-refresh-pause.ts";

/** The code of the one answer a missing, foreign or unreadable project gets. */
export const PROJECT_NOT_FOUND_CODE = "project_not_found";

/** What one query has answered since the frame (re)started. */
export interface WidgetQueryRecord {
  /** The latest result's report; null when that result carried none. */
  readonly completeness: QueryCompleteness | null;
  readonly hasResult: boolean;
  /** Failures since the last result, and the latest of them. */
  readonly failure?: { readonly error: ChartQueryError; readonly attempts: number };
  /** Memory refusals in a row; any other outcome starts it over (`widget-refresh-pause.ts`). */
  readonly memoryRefusals?: number;
}

/** Each query's record, by query name. */
export type WidgetQueryRecords = Readonly<Record<string, WidgetQueryRecord>>;

const UNANSWERED: WidgetQueryRecord = { completeness: null, hasResult: false };

/** A result replaces the query's report and clears its failures. */
export function recordQueryResult({
  records,
  queryName,
  completeness,
}: {
  records: WidgetQueryRecords;
  queryName: string;
  completeness: QueryCompleteness | undefined;
}): WidgetQueryRecords {
  return { ...records, [queryName]: { completeness: completeness ?? null, hasResult: true } };
}

/** An answer from an earlier visit is drawn like a result; it says nothing of memory refusals. */
export function recordEarlierResult({
  records,
  queryName,
  completeness,
}: {
  records: WidgetQueryRecords;
  queryName: string;
  completeness: QueryCompleteness | undefined;
}): WidgetQueryRecords {
  const memoryRefusals = records[queryName]?.memoryRefusals ?? 0;
  return {
    ...records,
    [queryName]: { completeness: completeness ?? null, hasResult: true, memoryRefusals },
  };
}

/**
 * A failure keeps the query's last report, so a failed refresh still draws the rows it had. One
 * that refuses the reader keeps nothing: the rows are no longer theirs to see.
 */
export function recordQueryFailure({
  records,
  queryName,
  error,
}: {
  records: WidgetQueryRecords;
  queryName: string;
  error: ChartQueryError;
}): WidgetQueryRecords {
  const last = records[queryName] ?? UNANSWERED;
  const record = error.refused ? { ...last, ...UNANSWERED } : last;
  const attempts = (record.failure?.attempts ?? 0) + 1;
  const memoryRefusals = nextMemoryRefusals({
    refusals: record.memoryRefusals ?? 0,
    code: error.code,
  });
  return { ...records, [queryName]: { ...record, failure: { error, attempts }, memoryRefusals } };
}

/** Each query's memory refusals in a row. */
export function memoryRefusalStreaks(records: WidgetQueryRecords): number[] {
  return Object.values(records).map((record) => record.memoryRefusals ?? 0);
}

/** The records with every memory-refusal streak started over, as a member's refresh does. */
export function forgetMemoryRefusals(records: WidgetQueryRecords): WidgetQueryRecords {
  return Object.fromEntries(
    Object.entries(records).map(([name, record]) => [name, { ...record, memoryRefusals: 0 }]),
  );
}

/** No query has answered since the frame (re)started, so the card has nothing to draw yet. */
export function awaitsFirstAnswer(records: WidgetQueryRecords): boolean {
  return !Object.values(records).some((record) => record.hasResult);
}

/** What all of a widget's queries together say about their data. */
export interface WidgetCompleteness {
  /** The worst state over the queries that saw traffic; no_traffic only when none did. */
  readonly state: QueryCompletenessState;
  /** Each query's report, in the order the queries first answered. */
  readonly reports: readonly QueryCompleteness[];
}

const STATE_RANK: Readonly<Record<QueryCompletenessState, number>> = {
  complete: 0,
  partial: 1,
  missing: 2,
  no_traffic: 0,
};

/** Null when no query reported, such as a widget whose queries ignore the board's period. */
export function combineCompleteness(
  reports: readonly QueryCompleteness[],
): WidgetCompleteness | null {
  if (reports.length === 0) return null;
  // A query over another window (last week, for a comparison) may be empty while this one is not.
  const withTraffic = reports.filter((report) => report.state !== "no_traffic");
  if (withTraffic.length === 0) return { state: "no_traffic", reports };
  const state = withTraffic
    .map((report) => report.state)
    .reduce((worst, next) => (STATE_RANK[next] > STATE_RANK[worst] ? next : worst));
  return { state, reports };
}

/** What the frame draws in place of the widget's own code, or the code itself. */
export type WidgetFace =
  | { readonly kind: "chart"; readonly completeness: WidgetCompleteness | null }
  /** The reader may not see what a query reads: the gates they lack, such as "cost:view". */
  | { readonly kind: "no_access"; readonly missingGates: readonly string[] }
  | { readonly kind: "failed"; readonly error: ChartQueryError }
  | { readonly kind: "no_traffic"; readonly unit: string }
  | {
      readonly kind: "missing";
      readonly missing: { field: string; label: string };
      /** What the query counts, "traces" or "evaluations", for the setup view's words. */
      readonly unit: string;
    };

/** A failure counts once the frame has stopped retrying it. */
export function isFinalFailure(failure: NonNullable<WidgetQueryRecord["failure"]>): boolean {
  return failure.error.retryable !== true || failure.attempts > CHART_QUERY_MAX_RETRIES;
}

/** Every gate the queries were last refused for, sorted; empty when none was refused for access. */
function gatesRefused(records: readonly WidgetQueryRecord[]): readonly string[] {
  const gates = records.flatMap((record) => [
    ...(record.failure?.error.missingGates ?? []),
    ...(record.failure?.error.code === PROJECT_NOT_FOUND_CODE ? [PROJECT_GATE] : []),
  ]);
  return [...new Set(gates)].toSorted();
}

/**
 * The widget's face. A query refused because the reader may not see what it reads makes the
 * whole widget "no access", before anything else. A query that failed for good before it ever
 * answered fails the widget; one whose refresh failed keeps its rows. Then the report decides.
 */
export function widgetFace(records: WidgetQueryRecords): WidgetFace {
  const all = Object.values(records);
  const missingGates = gatesRefused(all);
  if (missingGates.length > 0) return { kind: "no_access", missingGates };

  const failed = all.find(
    (record) => !record.hasResult && record.failure !== undefined && isFinalFailure(record.failure),
  );
  if (failed?.failure) return { kind: "failed", error: failed.failure.error };

  const completeness = combineCompleteness(
    all.flatMap((record) => (record.completeness ? [record.completeness] : [])),
  );
  // A query with no report (outside the period, such as "has this source ever sent anything")
  // gives the widget something of its own to say, so it is not emptied.
  const allReported = all.every((record) => !record.hasResult || record.completeness !== null);
  if (completeness?.state === "no_traffic" && allReported) {
    return { kind: "no_traffic", unit: completeness.reports[0]?.unit ?? "traces" };
  }
  const missing = missingFace(completeness);
  return missing ?? { kind: "chart", completeness };
}

/** The setup view for the first field no row carries, when a query found one. */
function missingFace(completeness: WidgetCompleteness | null): WidgetFace | undefined {
  if (completeness?.state !== "missing") return undefined;
  const report = completeness.reports.find((candidate) => candidate.state === "missing");
  const field = report?.fields.find((candidate) => candidate.present === 0);
  if (!report || !field) return undefined;
  return {
    kind: "missing",
    missing: { field: field.field, label: field.label },
    unit: report.unit,
  };
}

const count = (n: number) => n.toLocaleString("en-US");
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "Total cost on 400 of 1,000 traces." for each field some rows lack. */
function fieldNotes(report: QueryCompleteness): string[] {
  const of = `of ${count(report.total)} ${report.unit}.`;
  return report.fields
    .filter((field) => field.present < report.total)
    .map((field) => `${sentence(field.label)} on ${count(field.present)} ${of}`);
}

/** "No price for my-finetune-v2 (600 traces).", when some traces have no price. */
function unpricedNotes(report: QueryCompleteness): string[] {
  if (!report.unpriced || report.unpriced.count === 0) return [];
  const traces = `${count(report.unpriced.count)} ${report.unit}`;
  return [`No price for ${report.unpriced.models.join(", ")} (${traces}).`];
}

/** The (i)'s lines for partial data, empty otherwise. */
export function completenessNotes(completeness: WidgetCompleteness | null): string[] {
  if (completeness?.state !== "partial") return [];
  const lines = completeness.reports.flatMap((report) => [
    ...fieldNotes(report),
    ...unpricedNotes(report),
  ]);
  return [...new Set(lines)];
}

/**
 * "Checked 1,000 traces in this period.": the sample under a widget whose data is whole, so the
 * (i) carries it and the card face never does. Partial data says its own totals.
 */
export function sampleNote(completeness: WidgetCompleteness | null): string | undefined {
  if (completeness?.state !== "complete") return undefined;
  const report = completeness.reports.find((candidate) => candidate.total > 0);
  return report ? `Checked ${count(report.total)} ${report.unit} in this period.` : undefined;
}

/** Whether any query found traces whose model has no price, so the (i) offers to add one. */
export function hasUnpricedCost(completeness: WidgetCompleteness | null): boolean {
  return completeness?.reports.some((report) => (report.unpriced?.count ?? 0) > 0) ?? false;
}
