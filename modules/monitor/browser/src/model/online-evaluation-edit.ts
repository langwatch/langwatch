/**
 * A saved online evaluation as the editor reads it: the parts it writes back, what an edit starts
 * from, and whether the editor can edit it at all. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import {
  structuredMonitorPreconditionsSchema,
  type MonitorWithEvaluator,
  type StructuredMonitorPreconditionsSchema,
} from "@langwatch/monitor-contract";

import {
  DEFAULT_JUDGE,
  judgeOfEvaluator,
  type JudgeBase,
  type JudgeDraft,
} from "./online-evaluation-judge.ts";

/** The parts of a saved online evaluation the editor reads and writes back, as sent. */
export type SavedMonitor = Pick<
  MonitorWithEvaluator,
  | "id"
  | "name"
  | "enabled"
  | "checkType"
  | "query"
  | "endRule"
  | "schedule"
  | "level"
  | "executionMode"
  | "evaluatorId"
  | "preconditions"
  | "preconditionsAfterQuery"
  | "mappings"
  | "matchPlan"
  | "sample"
  | "dailyCapUsd"
  | "evaluatorLabel"
  | "parameters"
> & {
  /** Times, read here only as set or not: they arrive as text over the wire. */
  autoPausedAt?: unknown;
  piiPriceConfirmedAt?: unknown;
  evaluator: Readonly<{
    id: string;
    type: string;
    config: unknown;
    engine?: unknown;
    workflowId?: string | null;
    /** The version the evaluation runs: the one its label points at, else the latest. */
    version?: number | null | undefined;
  }> | null;
};

/** What an edit starts from: the saved online evaluation and its evaluator read into the form. */
export type EditOrigin = Readonly<{
  monitor: SavedMonitor;
  evaluatorId: string;
  judge: JudgeDraft;
  base: JudgeBase;
  /** The saved conditions, written back as they are; the query decides what is judged. */
  preconditions: StructuredMonitorPreconditionsSchema["_output"];
  /** The evaluator is one the form cannot write back, so a save leaves it alone. */
  isJudgeReadOnly: boolean;
}>;

/**
 * Whether saving asks for the PII price: a new one, one turned into it or one that paused starts
 * it, and one that is on may have no yes yet.
 */
export function asksPiiPriceOnSave({
  judge,
  origin,
}: {
  judge: JudgeDraft;
  origin: EditOrigin | undefined;
}): boolean {
  if (judge.engine !== "pii") return false;
  if (!origin) return true;
  const { enabled, autoPausedAt, piiPriceConfirmedAt } = origin.monitor;
  if (!enabled) return Boolean(autoPausedAt);
  return origin.judge.engine !== "pii" || !piiPriceConfirmedAt;
}

/** What an edit needs beyond its origin: why How to judge is read-only, if it is. */
export type EditContext = Readonly<{
  origin: EditOrigin;
  judgeReadOnlyReason?: string | undefined;
}>;

/** What the editor can do with a saved evaluation: edit it, or why it cannot. */
export type EditReading =
  | Readonly<{ kind: "editable"; edit: EditContext }>
  | Readonly<{ kind: "not_here"; reason: string }>;

export function editReadingOf(monitor: SavedMonitor): EditReading {
  if (!monitor.query) {
    return {
      kind: "not_here",
      reason: "It was set up before online evaluations had a query. Edit it in the drawer.",
    };
  }
  if (monitor.executionMode !== "ON_MESSAGE") {
    return { kind: "not_here", reason: "It is a guardrail. Edit it in the drawer." };
  }
  if (!monitor.evaluatorId || !monitor.evaluator) {
    return { kind: "not_here", reason: "It runs no saved evaluator. Edit it in the drawer." };
  }
  const preconditions = structuredMonitorPreconditionsSchema.safeParse(monitor.preconditions);
  if (!preconditions.success) {
    return {
      kind: "not_here",
      reason: "Its saved conditions could not be read, so saving here could change them.",
    };
  }
  const reading = judgeOfEvaluator(monitor.evaluator);
  const base =
    reading.kind === "editable"
      ? reading.base
      : { type: monitor.evaluator.type, config: recordOf(monitor.evaluator.config) };
  const origin: EditOrigin = {
    monitor,
    evaluatorId: monitor.evaluatorId,
    judge: reading.kind === "editable" ? reading.judge : DEFAULT_JUDGE,
    base,
    preconditions: preconditions.data,
    isJudgeReadOnly: reading.kind === "read_only",
  };
  return {
    kind: "editable",
    edit: {
      origin,
      judgeReadOnlyReason: reading.kind === "read_only" ? reading.reason : undefined,
    },
  };
}

/** Whether the editor writes this evaluation in full; the rest open in the drawer. */
export function isEditableInEditor(monitor: SavedMonitor): boolean {
  const reading = editReadingOf(monitor);
  return reading.kind === "editable" && !reading.edit.origin.isJudgeReadOnly;
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
