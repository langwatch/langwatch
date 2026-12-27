/**
 * The open editor as Langy reads it: the draft under the API's field names, what still stops a
 * save, how many match, and what the last test answered. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import type { StatementCheckLike } from "@langwatch/analytics-client";
import type { OnlineEvaluationTestTrace } from "@langwatch/evaluation-contract";
import { readAuthoredMessage } from "@langwatch/handled-error/read-handled-error";
import {
  apiFieldOf,
  type DraftField,
  type DraftIssue,
  type EditorDraft,
  langyChangesOf,
  type MonitorEditorState,
  monitorDraftOf,
  type MonitorPreviewResult,
  type MonitorTestedRow,
} from "@langwatch/monitor-contract/draft";

import type { EditOrigin } from "./online-evaluation-edit.ts";
import type { FormIssues } from "./online-evaluation-form-issues.ts";
import type { MatchedItems } from "./online-evaluation-langy-edit.ts";

type Verdict = Omit<OnlineEvaluationTestTrace, "variables" | "costUsd">;

/** One listed trace a test ran on. */
type RowOutcome =
  | Readonly<{ status: "running" | "gone" }>
  | Readonly<{ status: "done"; trace: Verdict }>
  | Readonly<{ status: "failed"; error: unknown }>;

/** The last test of this very draft: a whole run, or one outcome for each listed trace. */
export type TestedDraft = Readonly<{
  run:
    | Readonly<{ status: "idle" | "running" }>
    | Readonly<{ status: "done"; result: Readonly<{ traces: readonly Verdict[] }> }>
    | Readonly<{ status: "failed"; error: unknown }>;
  rows: Readonly<Record<string, RowOutcome>>;
}>;

/** What the server said of the query as it is now. */
export type QueryStanding = Readonly<{ check: StatementCheckLike; isConfirmed: boolean }>;

/** The longest text of a verdict, and of a variable, Langy is given. */
const DETAILS_LENGTH = 300;
const VARIABLE_LENGTH = 500;
/** All the variables together, in bytes, so the answer stays within what a page may send. */
const VARIABLES_BYTES = 40_000;

const EMPTY_VERDICT = { passed: null, score: null, label: null, details: null } as const;

function cutTo({ text, length }: { text: string; length: number }): string {
  return text.length > length ? `${text.slice(0, length)}…` : text;
}

function bytesOf(text: string): number {
  return new TextEncoder().encode(JSON.stringify(text)).length;
}

/** The text cut to a number of bytes as sent, which another script takes more of per letter. */
function cutToBytes({ text, bytes }: { text: string; bytes: number }): string {
  let length = Math.min(text.length, VARIABLE_LENGTH);
  let cut = cutTo({ text, length });
  while (length > 0 && bytesOf(cut) > bytes) {
    length = Math.min(length - 1, Math.floor((length * bytes) / bytesOf(cut)));
    cut = cutTo({ text, length });
  }
  return cut;
}

function verdictRowOf(trace: Verdict): MonitorTestedRow {
  const { traceId, conversationId, status, passed, score, label, details } = trace;
  return {
    traceId,
    ...(conversationId === undefined ? {} : { conversationId }),
    status,
    passed,
    score,
    label,
    details: details === null ? null : cutTo({ text: details, length: DETAILS_LENGTH }),
  };
}

function failureWordsOf(error: unknown): string {
  const text = readAuthoredMessage(error) ?? "The test did not run on it.";
  return cutTo({ text, length: DETAILS_LENGTH });
}

function testedRowOf([traceId, outcome]: [string, RowOutcome]): MonitorTestedRow {
  if (outcome.status === "done") return verdictRowOf(outcome.trace);
  if (outcome.status !== "failed") return { ...EMPTY_VERDICT, traceId, status: outcome.status };
  const details = failureWordsOf(outcome.error);
  return { ...EMPTY_VERDICT, traceId, status: "error", details };
}

function testStatusOf({ run, rows }: TestedDraft): MonitorEditorState["test"]["status"] {
  if (run.status !== "idle") return run.status;
  const outcomes = Object.values(rows);
  if (outcomes.length === 0) return "not_run";
  if (outcomes.some(({ status }) => status === "running")) return "running";
  return outcomes.every(({ status }) => status === "failed") ? "failed" : "done";
}

export function testOf(tested: TestedDraft): MonitorEditorState["test"] {
  const { run, rows } = tested;
  return {
    status: testStatusOf(tested),
    rows:
      run.status === "done"
        ? run.result.traces.map(verdictRowOf)
        : Object.entries(rows).map(testedRowOf),
  };
}

/** What the query's check refused, else what the form says of it. */
function queryIssuesOf({ issues, check }: { issues: FormIssues; check: StatementCheckLike }) {
  if (check.status === "invalid") return check.issues.map((issue) => issue.message);
  return issues.query ? [issues.query] : [];
}

/** What stops a save, each under the API's name of the field it is about. */
export function draftIssuesOf({
  issues,
  check,
}: {
  issues: FormIssues;
  check: StatementCheckLike;
}): DraftIssue[] {
  const { rule, quietMinutes, alsoEndsWhen } = issues.endRule ?? {};
  const byField: readonly (readonly [string, readonly (string | undefined)[]])[] = [
    ["name", [issues.name]],
    ["query", queryIssuesOf({ issues, check })],
    ["endRule", [rule, quietMinutes, alsoEndsWhen]],
    ["judge", issues.judge.map((issue) => issue.message)],
    ["sample", [issues.sample]],
    ["dailyCapUsd", [issues.dailyCap]],
    ["preconditions", [issues.conditions]],
  ];
  return byField.flatMap(([field, messages]) =>
    messages.flatMap((message) => (message ? [{ field, message }] : [])),
  );
}

function queryStatusOf({ check, isConfirmed }: QueryStanding): MonitorEditorState["query"] {
  if (isConfirmed) return "accepted";
  return check.status === "checking" || check.status === "valid" ? "checking" : "refused";
}

export function editorStateOf({
  revision,
  draft,
  origin,
  keepsEvaluator,
  variables,
  query,
  issues,
  matched,
  tested,
}: {
  revision: string;
  draft: EditorDraft;
  origin: EditOrigin | undefined;
  /** Whether an edit goes on running the evaluator it was saved with. */
  keepsEvaluator: boolean;
  /** What the judge is given; undefined until the query has parsed. */
  variables: readonly string[] | undefined;
  query: QueryStanding;
  issues: FormIssues;
  matched: MatchedItems | undefined;
  tested: TestedDraft;
}): MonitorEditorState {
  const kept = keepsEvaluator ? origin?.evaluatorId : undefined;
  const base = keepsEvaluator || origin?.evaluatorId === undefined ? origin?.base : undefined;
  const lit = Object.keys(langyChangesOf(draft)) as DraftField[];
  return {
    revision,
    monitorId: origin?.monitor.id ?? null,
    draft: {
      ...monitorDraftOf({ draft, variables, evaluatorId: kept, base }).fields,
      // The member's own text: a batch is sent with bounds the editor adds, which Langy leaves out.
      query: draft.what.query,
    },
    variables: [...(variables ?? [])],
    query: queryStatusOf(query),
    issues: draftIssuesOf({ issues, check: query.check }),
    matchedPerDay:
      matched === undefined || matched === "counting"
        ? null
        : { count: matched.perDay, isAtLeast: matched.isAtLeast },
    langyWrote: [...new Set(lit.map(apiFieldOf))],
    test: testOf(tested),
  };
}

type ListedTrace = Readonly<{
  traceId: string;
  conversationId?: string | undefined;
  variables: Readonly<Record<string, unknown>>;
}>;

function textOf(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
}

/** The listed traces with each variable as text, all of them short enough for one answer. */
export function listedForLangy(
  traces: readonly ListedTrace[],
): Extract<MonitorPreviewResult, { status: "listed" }>["traces"] {
  const cells = traces.reduce((sum, trace) => sum + Object.keys(trace.variables).length, 0);
  const bytes = Math.floor(VARIABLES_BYTES / Math.max(1, cells));
  return traces.map(({ traceId, conversationId, variables }) => ({
    traceId,
    ...(conversationId === undefined ? {} : { conversationId }),
    variables: Object.fromEntries(
      Object.entries(variables).map(([name, value]) => [
        name,
        cutToBytes({ text: textOf(value), bytes }),
      ]),
    ),
  }));
}
