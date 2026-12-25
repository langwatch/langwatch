/**
 * Pure rules of a write to an online evaluation's query fields: the fields as they stand after
 * it, the columns it stores, and what it does to a moved query and the capped mark (ADR-235).
 */
import {
  monitorQueryLevelOf,
  storedMonitorLevel,
  type Monitor,
  type MonitorEndRule,
  type MonitorLevelInput,
  type MonitorMatchPlan,
  type MonitorQueryWrite,
} from "@langwatch/monitor-contract";

import { clearsMovedQuery } from "./monitor-move.rules.ts";
import type { MonitorQueryState } from "./monitor-query.rules.ts";

/** What a write stores beside the fields it names. */
export type MonitorQueryColumns = Readonly<{
  query?: string | null;
  endRule?: MonitorEndRule | null;
  schedule?: MonitorQueryState["schedule"];
  dailyCapUsd?: number | null;
  matchPlan?: MonitorMatchPlan | null;
  threadIdleTimeout?: number | null;
  /** Null clears the capped mark: a changed cap or check decides from the next run (ADR-275). */
  cappedUntil?: null;
}>;

/** The fields of a monitor write that its query columns are decided from. */
export type MonitorWriteQueryFields = MonitorQueryWrite & {
  checkType?: string | undefined;
  evaluatorId?: string | null | undefined;
  evaluatorLabel?: string | null | undefined;
  level?: MonitorLevelInput | undefined;
  executionMode?: Monitor["executionMode"] | undefined;
  threadIdleTimeout?: number | null | undefined;
  preconditions?: unknown;
};

/** The query fields a write may name. */
export const MONITOR_QUERY_WRITE_FIELDS = ["query", "endRule", "schedule", "dailyCapUsd"] as const;

type MonitorQueryStateField = (typeof MONITOR_QUERY_WRITE_FIELDS)[number];

/** The stored monitor a write lands on, as far as its query columns depend on it. */
export type MonitorQueryExisting = Pick<Monitor, "level" | MonitorQueryStateField> &
  Partial<
    Pick<
      Monitor,
      | "executionMode"
      | "checkType"
      | "evaluatorId"
      | "evaluatorLabel"
      | "preconditions"
      | "threadIdleTimeout"
    >
  >;

/** The query fields as they stand after a write: each one written, else the stored one. */
export function stateAfter({
  write,
  existing,
}: {
  write: MonitorWriteQueryFields;
  existing: MonitorQueryExisting | undefined;
}): MonitorQueryState {
  return {
    level: monitorQueryLevelOf(
      write.level === undefined ? (existing?.level ?? "trace") : storedMonitorLevel(write.level),
    ),
    query: write.query === undefined ? (existing?.query ?? null) : write.query,
    endRule: write.endRule === undefined ? (existing?.endRule ?? null) : write.endRule,
    schedule: write.schedule === undefined ? (existing?.schedule ?? null) : write.schedule,
    dailyCapUsd:
      write.dailyCapUsd === undefined ? (existing?.dailyCapUsd ?? null) : write.dailyCapUsd,
  };
}

/**
 * A write that changes the cap or what judges ends the mark: the new check may call no model, so
 * no run of it would. One that is still over a limit is marked again by its next stopped run.
 */
export function clearedMark({
  write,
  existing,
}: {
  write: MonitorWriteQueryFields;
  existing: MonitorQueryExisting | undefined;
}): Pick<MonitorQueryColumns, "cappedUntil"> {
  if (!existing) return {};
  const isChanged = (["dailyCapUsd", "evaluatorId", "evaluatorLabel", "checkType"] as const).some(
    (field) => write[field] !== undefined && write[field] !== (existing[field] ?? null),
  );
  return isChanged ? { cappedUntil: null } : {};
}

/**
 * Only the fields the write names, so one it leaves out stays as stored. A write that
 * sends the end rule or moves a query monitor's level sets the idle timeout from the quiet
 * minutes, null when there are none or the level is not conversation, unless it sets one itself.
 */
export function writtenColumns(input: {
  touched: readonly MonitorQueryStateField[];
  state: MonitorQueryState;
  write: MonitorWriteQueryFields;
}): MonitorQueryColumns {
  const { touched, state, write } = input;
  const quietMinutes =
    state.level === "conversation" ? (state.endRule?.quietMinutes ?? null) : null;
  const ownsIdleTimeout =
    write.threadIdleTimeout === undefined &&
    (touched.includes("endRule") ||
      (write.level !== undefined && (state.query !== null || state.endRule !== null)));
  return {
    ...(touched.includes("query") ? { query: state.query } : {}),
    ...(touched.includes("endRule") ? { endRule: state.endRule } : {}),
    ...(touched.includes("schedule") ? { schedule: state.schedule } : {}),
    ...(touched.includes("dailyCapUsd") ? { dailyCapUsd: state.dailyCapUsd } : {}),
    ...(ownsIdleTimeout ? { threadIdleTimeout: quietMinutes ? quietMinutes * 60 : null } : {}),
  };
}

/**
 * The write as stored, the query fields it touches, and those that need the editor flag: a moved
 * query that no longer is the move's mapping is cleared with or without the flag (ADR-274).
 */
export function writeAfterMove(input: {
  write: MonitorWriteQueryFields;
  existing: MonitorQueryExisting | undefined;
}): {
  write: MonitorWriteQueryFields;
  touched: MonitorQueryStateField[];
  gated: MonitorQueryStateField[];
} {
  const { existing } = input;
  const clears = clearsMovedQuery({ existing, write: input.write });
  const write = clears ? clearedMove({ write: input.write, existing }) : input.write;
  const touched = MONITOR_QUERY_WRITE_FIELDS.filter((field) => write[field] !== undefined);
  if (write.level === "batch" && existing?.level !== "batch") touched.push("query");
  // Only what the clear itself writes skips the flag; an end rule the caller sent still needs it.
  const cleared = (field: MonitorQueryStateField) =>
    field === "query" || (field === "endRule" && input.write.endRule === undefined);
  const gated = clears ? touched.filter((field) => !cleared(field)) : touched;
  return { write, touched, gated };
}

/**
 * A write that clears a moved query: the query and the end rule the move wrote go, and the idle
 * timeout stays as written or stored, since the thread path reads it again.
 */
function clearedMove(input: {
  write: MonitorWriteQueryFields;
  existing: MonitorQueryExisting | undefined;
}): MonitorWriteQueryFields {
  const { write, existing } = input;
  if (write.endRule !== undefined || !existing?.endRule) return { ...write, query: null };
  return {
    ...write,
    query: null,
    endRule: null,
    threadIdleTimeout:
      write.threadIdleTimeout === undefined
        ? (existing.threadIdleTimeout ?? null)
        : write.threadIdleTimeout,
  };
}
